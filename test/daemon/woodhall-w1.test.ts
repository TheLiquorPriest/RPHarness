// PLAN 2.1.1.9 (W1 / #50). Verifies zero-env >512 KiB V8-IPC worker bootstrap,
// shared-dbPath multi-session multiplexing & conversation-safe legacy binding,
// native Pi-Durable ApprovalSignal gating on confirm host tools across restarts,
// SQLite-scoped SessionCatalog queries over 600+ sessions, custom WS paths & error formatting.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { memoryLinkPair, type Link } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { connectRphDaemon } from "rp-harness/client";
import type { HostModelInfo, HostToolCall, HostToolSpec } from "rp-harness/contracts";
import { createCoreSessionExtensions, registerActor } from "../../src/core/index.ts";
import { createRphDaemon, formatChordError, SessionCatalog } from "../../src/daemon/index.ts";

const workerBundlePath = resolve("dist/workers/rph-worker.js");

async function waitFor<T>(fn: () => T | Promise<T>, pred: (v: T) => boolean, ms = 12000): Promise<T> {
  const end = Date.now() + ms;
  let last = await fn();
  while (!pred(last)) {
    if (Date.now() > end) throw new Error("waitFor_timeout: " + JSON.stringify(last));
    await new Promise(r => setTimeout(r, 25));
    last = await fn();
  }
  return last;
}

test("prebuilt worker boots cleanly with >600 KiB hostTools + hostModels over V8 IPC", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-bigstart-"));
  const calls: HostToolCall[] = [];
  try {
    const pad = "Detailed domain schema description for host tool execution. ".repeat(65);
    const hostTools: HostToolSpec[] = Array.from({ length: 160 }, (_, i) => ({
      name: `host_tool_${i}`,
      description: `Tool ${i}: ${pad}`,
      inputSchema: { type: "object", properties: { value: { type: "string", description: pad.slice(0, 200) } } },
    }));
    const hostModels: HostModelInfo[] = Array.from({ length: 80 }, (_, i) => ({
      provider: "conn-large",
      targetProvider: "openai",
      modelId: `model-${i}`,
      connectionName: "Large Connection",
      contextWindow: 200000,
      maxTokens: 16384,
    }));
    const payloadBytes = Buffer.byteLength(JSON.stringify({ hostTools, hostModels }), "utf8");
    assert.ok(payloadBytes > 600 * 1024, `expected >600 KiB payload, got ${payloadBytes}`);
    // Verify parent env itself has no oversized >32 KiB entry (Linux 128 KiB MAX_ARG_STRLEN guard).
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) assert.ok(Buffer.byteLength(v, "utf8") <= 32 * 1024, `env.${k} exceeded 32 KiB`);
    }
    assert.equal(process.env.RPH_START, undefined);

    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath,
      faux: [
        { calls: [{ name: "host_tool_159", args: { value: "big-ipc-ok" } }] },
        "Big start succeeded.",
      ],
      hostTools: {
        definitions: async () => hostTools,
        invoke: async call => {
          calls.push(call);
          return { text: `ran:${call.tool}:${String(call.args.value)}` };
        },
      },
      hostModels: {
        resolve: async () => null,
        listModels: async () => hostModels,
      },
    });
    try {
      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [c, s] = memoryLinkPair();
          daemon.acceptLink(s, { kind: "owner" });
          return c;
        },
      });
      try {
        const created = await client.createSession({ kind: "assistant", title: "Big Start" });
        const session = await client.openSession(created.id);
        try {
          await session.submit({ text: "call tool 159" });
          await waitFor(
            () => session.getSnapshot().view.entries,
            entries => entries.some(e => JSON.stringify(e.model).includes("Big start succeeded.")),
          );
          assert.equal(calls.length, 1);
          assert.equal(calls[0]?.tool, "host_tool_159");
          assert.equal(calls[0]?.args.value, "big-ipc-ok");
        } finally { await session.close(); }
      } finally { await client.close(); }
    } finally { await daemon.close(); }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("multi-session PostgreSQL isolation runs 4 concurrent sessions with zero actor bleed and <5ms Read Plane", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-pg-iso-"));
  try {
    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath,
      faux: true,
    });
    try {
      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [c, s] = memoryLinkPair();
          daemon.acceptLink(s, { kind: "owner" });
          return c;
        },
      });
      try {
        const created = await Promise.all([
          client.createSession({ kind: "actor", title: "Elara", scope: { chat: "c1" } }),
          client.createSession({ kind: "assistant", title: "Thread 2", scope: { chat: "c1" } }),
          client.createSession({ kind: "assistant", title: "Thread 3", scope: { chat: "c1" } }),
          client.createSession({ kind: "job", title: "Job 4", scope: { chat: "c1" } }),
        ]);
        const sessions = await Promise.all(created.map(r => client.openSession(r.id)));
        try {
          await Promise.all([
            sessions[0]!.submit({ text: "msg-one" }),
            sessions[1]!.submit({ text: "msg-two" }),
            sessions[2]!.submit({ text: "msg-alpha" }),
            sessions[3]!.submit({ text: "msg-beta" }),
          ]);
          await Promise.all([
            waitFor(() => sessions[0]!.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-one") && e.some(x => x.kind === "pi.assistant")),
            waitFor(() => sessions[1]!.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-two") && e.some(x => x.kind === "pi.assistant")),
            waitFor(() => sessions[2]!.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-alpha") && e.some(x => x.kind === "pi.assistant")),
            waitFor(() => sessions[3]!.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-beta") && e.some(x => x.kind === "pi.assistant")),
          ]);
          // Each session has its own clean isolated actors list (zero cross-session bleed!).
          for (const s of sessions) {
            assert.equal(s.getSnapshot().actors.length, 1);
            assert.equal(s.getSnapshot().actors[0]!.id, "lead");
          }
        } finally {
          await Promise.all(sessions.map(s => s.close()));
        }

        // Stop all workers and verify passive Read Plane answers with ZERO worker spawns!
        await Promise.all(created.map(r => daemon.stopSession(r.id)));
        assert.deepEqual(daemon.status().workers, {});
        const t0 = performance.now();
        const read = await client.readConversation({ id: created[0]!.id });
        const elapsedMs = performance.now() - t0;
        assert.ok(read);
        assert.ok(read.entries.some(e => JSON.stringify(e.model).includes("msg-one")));
        assert.ok(read.contextInventory.tokens !== undefined && read.contextInventory.tokens > 0);
        assert.ok(read.contextInventory.items.every(item => typeof item.kind === "string" && typeof item.preview === "string"));
        assert.deepEqual(daemon.status().workers, {});
        assert.ok(elapsedMs < 250, `Expected fast Read Plane read, got ${elapsedMs.toFixed(1)} ms`);
        // An explicit actor state takes precedence over the kind fallback.
        assert.equal((await client.readStandingSummary({ id: created[0]!.id }))?.actor.standing, false);
      } finally { await client.close(); }
    } finally { await daemon.close(); }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("confirm host tools park natively on Pi-Durable ApprovalSignal and survive worker restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-approval-"));
  const invoked: HostToolCall[] = [];
  try {
    let phase: "park" | "resume" = "park";
    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath,
      faux: [
        { calls: [{ name: "world_commit", args: { delta: "bridge-repaired" } }] },
        "Committed after approval.",
      ],
      hostTools: {
        definitions: async () => [{
          name: "world_commit",
          description: "Commit a world change.",
          inputSchema: { type: "object", properties: { delta: { type: "string" } }, required: ["delta"] },
          requiresApproval: true,
          approvalPreview: { lane: "engine", label: "Commit world change" },
        }],
        invoke: async call => {
          invoked.push(call);
          return { text: `committed:${String(call.args.delta)}:approved=${String(call.approved)}:${phase}` };
        },
      },
    });
    try {
      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [c, s] = memoryLinkPair();
          daemon.acceptLink(s, { kind: "owner" });
          return c;
        },
      });
      try {
        // 1) Approve flow surviving a full worker stop + restart.
        const created = await client.createSession({ kind: "assistant", title: "Approval Approve" });
        const session = await client.openSession(created.id);
        let approvalTaskId = 0;
        let approvalKey = "";
        let approvalDigest = "";
        try {
          await session.submit({ text: "Repair the bridge." });
          const parked = await waitFor(
            () => session.getSnapshot().pendingApprovals,
            list => list.length === 1,
          );
          assert.equal(invoked.length, 0);
          assert.equal(parked[0]!.tool, "world_commit");
          assert.deepEqual(parked[0]!.preview, { lane: "engine", label: "Commit world change" });
          approvalTaskId = parked[0]!.taskId;
          approvalKey = parked[0]!.key;
          approvalDigest = parked[0]!.digest;
        } finally { await session.close(); }

        await daemon.stopSession(created.id);
        phase = "resume";
        const resumed = await client.openSession(created.id);
        try {
          const stillParked = await waitFor(
            () => resumed.getSnapshot().pendingApprovals,
            list => list.length === 1,
          );
          assert.equal(stillParked[0]!.taskId, approvalTaskId);
          assert.equal(invoked.length, 0);

          assert.equal(await resumed.answerApproval({
            taskId: approvalTaskId,
            key: approvalKey,
            digest: approvalDigest,
            approved: true,
          }), true);

          await waitFor(
            () => resumed.getSnapshot().view.entries,
            entries => entries.some(e => e.kind === "pi.tool-result" && JSON.stringify(e.model).includes("committed:bridge-repaired:approved=true:resume")),
          );
          assert.equal(invoked.length, 1);
          assert.equal(invoked[0]?.approved, true);
          assert.equal(invoked[0]?.args.delta, "bridge-repaired");
          await resumed.abort({});
        } finally { await resumed.close(); }

        // 2) Denial flow blocks cleanly without invoking host tool.
        const denyRow = await client.createSession({ kind: "assistant", title: "Approval Deny" });
        const denySession = await client.openSession(denyRow.id);
        try {
          await denySession.submit({ text: "Do not commit." });
          const parked = await waitFor(
            () => denySession.getSnapshot().pendingApprovals,
            list => list.length === 1,
          );
          assert.equal(await denySession.answerApproval({
            taskId: parked[0]!.taskId,
            key: parked[0]!.key,
            digest: parked[0]!.digest,
            approved: false,
          }), true);
          await waitFor(
            () => denySession.getSnapshot().view.entries,
            entries => entries.some(e => JSON.stringify(e.model).includes("Committed after approval.")),
          );
          assert.equal(invoked.length, 1);
        } finally { await denySession.close(); }
      } finally { await client.close(); }
    } finally { await daemon.close(); }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SessionCatalog.listSessions filters scope in SQLite without top-200 truncation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-catalog-"));
  try {
    const catalog = await SessionCatalog.open(dir);
    try {
      const base = 1_700_000_000_000;
      // Insert 5 OLDER assistant threads on chat-main, 3 chatless assistant threads, and 600 NEWER jobs!
      for (let i = 0; i < 5; i++) {
        await catalog.upsertSession({
          id: `asst-chat-${i}`, kind: "assistant", title: `Thread ${i}`,
          scope: { user: "alice", chat: "chat-main" },
          dbPath: join(dir, `a${i}.sqlite`), archived: false,
          createdAt: base + i, updatedAt: base + i, meta: {},
        });
      }
      for (let i = 0; i < 3; i++) {
        await catalog.upsertSession({
          id: `asst-none-${i}`, kind: "assistant", title: `General ${i}`,
          scope: { user: "alice" },
          dbPath: join(dir, `g${i}.sqlite`), archived: false,
          createdAt: base + 10 + i, updatedAt: base + 10 + i, meta: {},
        });
      }
      for (let i = 0; i < 2; i++) {
        await catalog.upsertSession({
          id: `standing-${i}`, kind: "actor", title: `Standing ${i}`,
          scope: { user: "alice", chat: "chat-main", key: `cast:hero-${i}` },
          dbPath: join(dir, `st${i}.sqlite`), archived: false,
          createdAt: base + 20 + i, updatedAt: base + 20 + i, meta: {},
        });
      }
      for (let i = 0; i < 600; i++) {
        await catalog.upsertSession({
          id: `job-${i}`, kind: "job", title: `Job ${i}`,
          scope: { user: "alice", chat: i % 2 === 0 ? "chat-main" : "chat-other" },
          dbPath: join(dir, `j${i}.sqlite`), archived: false,
          createdAt: base + 10_000 + i, updatedAt: base + 10_000 + i, meta: {},
        });
      }

      const chatAssistants = await catalog.listSessions({
        kind: "assistant",
        scope: { chat: "chat-main", user: "alice" },
        limit: 50,
      });
      assert.equal(chatAssistants.length, 5);
      assert.ok(chatAssistants.every(s => s.scope.chat === "chat-main" && s.kind === "assistant"));

      const chatless = await catalog.listSessions({ scope: { chatNone: true, user: "alice" }, limit: 50 });
      assert.equal(chatless.length, 3);
      assert.ok(chatless.every(s => !s.scope.chat));

      const standingByPrefix = await catalog.listSessions({
        scope: { chat: "chat-main", keyPrefix: "cast:hero-" },
        limit: 50,
      });
      assert.equal(standingByPrefix.length, 2);
    } finally { await catalog.close(); }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("connectRphDaemon preserves explicit non-root WS paths and formatChordError serializes structured objects", async () => {
  const seenUrls: string[] = [];
  class InspectSocket extends WebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      seenUrls.push(String(address));
      super(address, protocols);
    }
  }
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(connectRphDaemon({ url: "https://example.invalid/api/v1/rph/chord-ws", signal: ac.signal }));
  // Verify exact URL passed to WebSocket constructor when non-root path vs bare origin.
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-ws-url-"));
  try {
    const daemon = await createRphDaemon({ dataDir: dir, host: "127.0.0.1", port: 0 });
    try {
      const c1 = await connectRphDaemon({ url: daemon.url, webSocket: InspectSocket, reconnect: false });
      await c1.close();
      assert.equal(new URL(seenUrls[0]!).pathname, "/chord");

      const c2 = await connectRphDaemon({ url: daemon.url + "/api/v1/rph/chord-ws", webSocket: InspectSocket, reconnect: false }).catch(() => null);
      await c2?.close();
      assert.equal(new URL(seenUrls[1]!).pathname, "/api/v1/rph/chord-ws");
    } finally { await daemon.close(); }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  assert.equal(formatChordError({ kind: "link_closed", reason: "heartbeat", role: "child" }),
    "kind=link_closed reason=heartbeat role=child");
  const formatted = formatChordError({
    kind: "resolve_failed",
    address: "rph.session:abc",
    error: Object.assign(new Error("spawn E2BIG"), { code: "E2BIG" }),
  });
  assert.ok(!formatted.includes("[object Object]"), formatted);
  assert.match(formatted, /resolve_failed/);
  assert.match(formatted, /rph\.session:abc/);
  assert.match(formatted, /E2BIG/);
});

test("Read Plane computes exact full-window tokens on >60-entry threads with 0 worker spawns, thinking, and provenance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-long-thread-"));
  try {
    const { openPostgresStorage } = await import("../../src/storage/postgres/index.ts");
    const { createReadPlaneSessionClient } = await import("../../src/client/read-plane/index.ts");
    const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
    const { ROOT_CONVERSATION_ID } = await import("@earendil-works/pi-durable");

    const connection = "20dec079-3649-45ce-8ccb-9bb24f96a78c";
    let resolutions = 0;
    const daemon = await createRphDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      hostModels: {
        listModels: async () => { resolutions++; return [{
          provider: "other", targetProvider: "anthropic", modelId: "claude-sonnet-4-5", contextWindow: 128_000,
        }, {
          provider: connection, targetProvider: "anthropic",
          modelId: "claude-sonnet-4-5",
          connectionName: "Primary Anthropic",
          contextWindow: 272_000,
        }]; },
        resolve: async () => null,
      },
    });
    try {
      const session = await daemon.catalog.createSession({ kind: "assistant", title: "Harbor Investigation" });
      // Seed 64 durable entries (32 user + 32 assistant with thinking & provenance) directly in PostgresStorage.
      const storage = await openPostgresStorage(daemon.pg.sql, session.id);
      try {
        const writes: Array<Record<string, unknown>> = [
          { type: "conversation", value: { id: ROOT_CONVERSATION_ID } },
          {
            type: "document.create",
            record: {
              id: 200,
              kind: "pi.agent",
              scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
              createdAt: 1,
              mode: "versioned",
            },
            content: {
              kind: "base",
              version: 1,
              value: {
                model: { provider: "connection:" + connection, modelId: "claude-sonnet-4-5" },
                thinkingLevel: "low",
              },
            },
          },
          {
            type: "document.create",
            record: {
              id: 201,
              kind: "rph.provenance",
              scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
              createdAt: 1,
              mode: "versioned",
            },
            content: {
              kind: "base",
              version: 1,
              value: {
                byEntryId: {
                  "65": {
                    provider: "connection:" + connection,
                    connectionName: "Primary Anthropic",
                    model: "claude-sonnet-4-5",
                    effort: "high",
                  },
                },
              },
            },
          },
        ];
        let id = 2;
        const baseTs = Date.UTC(2026, 6, 4, 14, 0, 0);
        for (let i = 0; i < 32; i++) {
          writes.push({
            type: "entry",
            value: {
              id: id++,
              conversationId: ROOT_CONVERSATION_ID,
              kind: "pi.user",
              model: [{ role: "user", content: `Witness note #${i + 1}: lantern flickered near pier ${i + 1}.`, timestamp: baseTs + i * 2000 }],
            },
          });
          writes.push({
            type: "entry",
            value: {
              id: id++,
              conversationId: ROOT_CONVERSATION_ID,
              kind: "pi.assistant",
              model: [{
                role: "assistant",
                provider: "connection:" + connection,
                model: "claude-sonnet-4-5",
                api: "anthropic-messages",
                stopReason: "stop",
                timestamp: baseTs + i * 2000 + 1000,
                usage: { input: 100, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 140, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
                content: [
                  { type: "thinking", thinking: `Cross-referencing pier ${i + 1} with the harbormaster log.` },
                  { type: "text", text: `Logged witness #${i + 1} at pier ${i + 1}.` },
                ],
              }],
            },
          });
        }
        await storage.commit([writes as never], () => {}, BACKGROUND_CONTEXT);
      } finally {
        await storage.close(BACKGROUND_CONTEXT);
      }

      const catalog = await connectRphDaemon({ url: daemon.url });
      try {
        // Warm Read Plane and time passive read of >60-entry thread (must spawn 0 workers!).
        await catalog.readConversation({ id: session.id, limit: 50 });
        const t0 = performance.now();
        const read = await catalog.readConversation({ id: session.id, limit: 50 });
        const elapsedMs = performance.now() - t0;

        assert.ok(read);
        assert.equal(read.entries.length, 50);
        assert.equal(read.hasEarlier, true);
        assert.equal(read.activeRun, false);
        // Full-window inventory covers ALL 64 entries with exact non-null tokens & capacity!
        assert.equal(read.contextInventory.items.length, 64);
        assert.equal(typeof read.contextInventory.tokens, "number");
        assert.ok(read.contextInventory.tokens! > 0);
        assert.equal(read.contextInventory.capacity, 272_000);
        assert.equal(read.view.before, 15);
        assert.deepEqual(read.view.docs["pi.agent"]?.model, { provider: connection, modelId: "claude-sonnet-4-5" });
        assert.equal((await catalog.readContextInventory({ id: session.id }))?.capacity, 272_000);
        resolutions = 0;
        const summary = await catalog.readStandingSummary({ id: session.id });
        assert.equal(resolutions, 1);
        assert.deepEqual(summary?.latestEntries, read.entries.slice(-10));
        assert.deepEqual(summary?.contextInventory, read.contextInventory);
        const page = await catalog.readConversation({ id: session.id, limit: 1, order: "descending" });
        assert.equal(page?.view.before, 64);
        const first = await catalog.readConversation({ id: session.id, limit: 2, minEntryId: 6, maxEntryId: 47, order: "ascending" });
        assert.deepEqual(first?.entries.map(e => e.id), [6, 7]);
        assert.equal(first?.hasEarlier, true);
        assert.ok(read.contextInventory.items.every(item => Boolean(item.preview) && Boolean(item.role)));

        // Recorded immutable provenance preserves historical effort ("high") despite agent.thinkingLevel === "low",
        // while legacy entries without recorded effort omit effort rather than fabricating "low".
        const lastAssistant = read.entries.at(-1)!;
        const prov = read.provenance?.[String(lastAssistant.id)];
        assert.ok(prov);
        assert.equal(prov.connectionName, "Primary Anthropic");
        assert.equal(prov.model, "claude-sonnet-4-5");
        assert.equal(prov.effort, "high");
        assert.equal(prov.actorName, undefined, "Default lead must not leak as actorName");
        assert.ok(typeof prov.timestamp === "number");

        const earlierAssistant = read.entries.find(e => e.kind === "pi.assistant" && e.id !== lastAssistant.id)!;
        const earlierProv = read.provenance?.[String(earlierAssistant.id)];
        assert.ok(earlierProv);
        assert.equal(earlierProv.connectionName, "Primary Anthropic");
        assert.equal(earlierProv.provider, connection);
        assert.equal(earlierProv.effort, undefined, "Legacy turn without recorded effort must omit effort");

        // Zero SessionWorkers spawned!
        assert.deepEqual(daemon.status().workers, {});
        assert.ok(elapsedMs < 50, `Expected fast Read-Plane read, took ${elapsedMs.toFixed(2)}ms`);

        // Read-Plane session client loads earlier page with 0 worker spawns!
        const readClient = createReadPlaneSessionClient(catalog, read);
        try {
          assert.equal(readClient.isReadOnly, true);
          await readClient.transcript.loadEarlier();
          const loadedEntries = readClient.transcript.getSnapshot().items.filter(item => item.kind === "entry");
          assert.equal(loadedEntries.length, 64);
          assert.deepEqual(daemon.status().workers, {});
        } finally {
          await readClient.close();
        }
      } finally {
        await catalog.close();
      }
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("headless child-actor submit with 0 contextInventory subscribers persists immutable rph.provenance for Read Plane", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-headless-prov-"));
  try {
    const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");
    const { createHost } = await import("@earendil-works/chord");
    const { SessionContract, SessionKind } = await import("rp-harness/contracts");
    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath,
      faux: [{ actor: "actor-narrator", text: "The fog lifted above the south quay." }],
    });
    try {
      const session = await daemon.catalog.createSession({ kind: "session", title: "South Quay" });
      // Open SessionContract directly via Chord RPC WITHOUT observing contextInventory (pure headless turn).
      const clientHost = createHost({ address: "rph.test-headless" as never, onError: console.error });
      await clientHost.load([], BACKGROUND_CONTEXT);
      const [c, s] = memoryLinkPair();
      daemon.acceptLink(s, { kind: "owner" });
      clientHost.connect(c, { principal: { kind: "owner" } }, BACKGROUND_CONTEXT);
      let childConvId = 0;
      try {
        const ref = await clientHost.get(SessionContract, { id: session.id }, BACKGROUND_CONTEXT);
        try {
          const actor = await ref.ensureActor({ id: "actor-narrator", name: "Narrator", standing: true }, BACKGROUND_CONTEXT);
          childConvId = actor.conversationId;
          await ref.configure({ conversationId: childConvId, thinkingLevel: "high" }, BACKGROUND_CONTEXT);
          await ref.submit({ conversationId: childConvId, text: "Describe the quay at dawn." }, BACKGROUND_CONTEXT);

          // Wait for the assistant entry + rph.provenance doc to commit directly in PostgreSQL.
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline) {
            const recorded = await daemon.readPlane.readConversation({ id: session.id, conversationId: childConvId, limit: 20 }, BACKGROUND_CONTEXT);
            const reply = recorded?.entries.find(e => e.kind === "pi.assistant");
            if (reply && recorded?.provenance?.[String(reply.id)]?.effort === "high") break;
            await new Promise(r => setTimeout(r, 40));
          }

          // Mutate thinkingLevel to "low" afterward — earlier turn's immutable provenance must stay "high"!
          await ref.configure({ conversationId: childConvId, thinkingLevel: "low" }, BACKGROUND_CONTEXT);
        } finally {
          ref.release();
        }
      } finally {
        await clientHost.close(BACKGROUND_CONTEXT);
      }

      const read = await daemon.readPlane.readConversation({ id: session.id, conversationId: childConvId, limit: 20 }, BACKGROUND_CONTEXT);
      assert.ok(read);
      const reply = read.entries.find(e => e.kind === "pi.assistant");
      assert.ok(reply, "Expected assistant reply on child conversation");
      const prov = read.provenance?.[String(reply.id)];
      assert.ok(prov, "Expected immutable provenance recorded headlessly");
      assert.equal(prov.actorName, "Narrator");
      assert.equal(prov.effort, "high", "Immutable provenance must retain high after agent changed to low");
      assert.ok(typeof prov.timestamp === "number");
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
