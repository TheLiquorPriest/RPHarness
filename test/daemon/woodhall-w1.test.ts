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

const workerBundlePath = resolve("dist/rph-worker.js");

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

test("shared rph.sqlite multiplexes multiple sessions in one worker with conversation-safe binding", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-w1-shared-db-"));
  const sharedDb = join(dir, "rph.sqlite");
  try {
    // Seed a legacy-like multi-conversation SQLite DB with existing non-lead actor on conv 1 and conv 2.
    const core = createCoreSessionExtensions();
    const storage = await openNodeSqliteStorage(sharedDb, { busyTimeoutMs: 30_000 });
    let conv1Id = 0;
    let conv2Id = 0;
    try {
      const h = await Harness.open(storage, core.options, ctx);
      try {
        const root = await h.root(ctx);
        conv1Id = root.id;
        conv2Id = await h.commit(async tx => {
          await registerActor(tx, root.id, { id: "character:elara", name: "Elara", standing: true }, true);
          const second = await tx.createConversation({ ownership: { kind: "ownerless" } });
          await registerActor(tx, second.id, { id: "lead", name: "lead" }, true);
          return second.id;
        }, ctx);
      } finally { await h.close(ctx); }
    } finally { core.close(); }

    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath,
      faux: true,
    });
    try {
      const now = Date.now();
      await daemon.catalog.upsertSession({
        id: "shared-keyed-1", kind: "standing", title: "Elara", scope: { chat: "c1" },
        dbPath: sharedDb, conversationId: conv1Id, archived: false, createdAt: now, updatedAt: now,
        meta: { legacy: true },
      });
      await daemon.catalog.upsertSession({
        id: "shared-keyed-2", kind: "assistant", title: "Thread 2", scope: { chat: "c1" },
        dbPath: sharedDb, conversationId: conv2Id, archived: false, createdAt: now, updatedAt: now,
        meta: { legacy: true },
      });
      await daemon.catalog.upsertSession({
        id: "shared-unkeyed-a", kind: "assistant", title: "Unkeyed A", scope: { chat: "c1" },
        dbPath: sharedDb, archived: false, createdAt: now, updatedAt: now, meta: { legacy: true },
      });
      await daemon.catalog.upsertSession({
        id: "shared-unkeyed-b", kind: "job", title: "Unkeyed B", scope: { chat: "c1" },
        dbPath: sharedDb, archived: false, createdAt: now, updatedAt: now, meta: { legacy: true },
      });

      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [c, s] = memoryLinkPair();
          daemon.acceptLink(s, { kind: "owner" });
          return c;
        },
      });
      try {
        // Open all 4 sessions sharing the same rph.sqlite concurrently!
        const [s1, s2, sA, sB] = await Promise.all([
          client.openSession("shared-keyed-1"),
          client.openSession("shared-keyed-2"),
          client.openSession("shared-unkeyed-a"),
          client.openSession("shared-unkeyed-b"),
        ]);
        try {
          const pings = await Promise.all([s1.ping({}), s2.ping({}), sA.ping({}), sB.ping({})]);
          // All 4 share ONE single OS worker process!
          assert.equal(new Set(pings.map(p => p.pid)).size, 1);
          // Keyed conversations stay exact; unkeyed sessions never collide on ROOT_CONVERSATION_ID!
          assert.equal(pings[0]!.conversationId, conv1Id);
          assert.equal(pings[1]!.conversationId, conv2Id);
          assert.equal(new Set(pings.map(p => p.conversationId)).size, 4);

          // Concurrent turns on all 4 sessions execute cleanly with zero SQLITE_BUSY or cross-bleed.
          await Promise.all([
            s1.submit({ text: "msg-one" }),
            s2.submit({ text: "msg-two" }),
            sA.submit({ text: "msg-alpha" }),
            sB.submit({ text: "msg-beta" }),
          ]);
          await Promise.all([
            waitFor(() => s1.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-one") && e.some(x => x.kind === "pi.assistant")),
            waitFor(() => s2.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-two") && e.some(x => x.kind === "pi.assistant")),
            waitFor(() => sA.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-alpha") && e.some(x => x.kind === "pi.assistant")),
            waitFor(() => sB.getSnapshot().view.entries, e => JSON.stringify(e).includes("msg-beta") && e.some(x => x.kind === "pi.assistant")),
          ]);
          // Verify original actor identity on conv1 was preserved (no actor_mismatch / overwrite).
          const actors = s1.getSnapshot().actors;
          assert.ok(actors.some(a => a.id === "character:elara" && a.conversationId === conv1Id));
          assert.ok(actors.some(a => a.id === "lead" && a.conversationId === conv2Id));
        } finally {
          await Promise.all([s1.close(), s2.close(), sA.close(), sB.close()]);
        }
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
          id: `standing-${i}`, kind: "standing", title: `Standing ${i}`,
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
