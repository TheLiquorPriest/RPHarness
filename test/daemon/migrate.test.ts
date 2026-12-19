// PLAN §§6, 2.1.1.10 (W1). Verifies non-destructive { readonly: true } one-way SQLite -> PostgreSQL
// migration across legacy 1.2.2 rph.sqlite (with v4->v3 task downgrade, pi.live gate strip,
// multi-conversation namespace splitting), native session.sqlite, and index.sqlite.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineDoc, defineDocFamily, Harness, LiveDoc, type JsonObject, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { SessionContract } from "rp-harness/contracts";
import { createRphDaemon, openLegacyReader } from "../../src/daemon/index.ts";

const keys = defineDocFamily<{ id: number }, number>({
  kind: "rph.key", version: 1, scope: "session", family: true, initial: id => ({ id }), checkpointWhen: () => true,
});
const left = defineDocFamily<JsonObject, null>({
  kind: "rph.said", version: 1, scope: "session", family: true, initial: () => ({ items: [] }), checkpointWhen: () => false,
});
const helper = defineDoc<JsonObject>({
  kind: "rph.helper-outcome", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true,
});

async function sha256File(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function seedLegacy(file: string) {
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const harness = await Harness.open(await openNodeSqliteStorage(file), { models, registry: createRegistry() }, ctx);
  const model = { provider: faux.provider.id, modelId: faux.models[0].id };
  const root = await harness.root(ctx, { agent: { model } });
  const conversation = await harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model } }, ctx);
  await harness.commit(async tx => {
    await tx.doc(keys, "talk:trail:guide", conversation.id);
    await tx.doc(left, "old", null);
    (await tx.doc(helper, root.id)).outcome = { text: "found" };
    const first = await tx.appendEntry(conversation.id, {
      kind: "rph.input", model: [{ role: "user", content: "folded", timestamp: 1 }],
    });
    await tx.appendEntry(conversation.id, {
      kind: "rph.window", data: { kept: ["legacy"] },
      edits: [{ action: "replace", target: first.id, messages: [{ role: "user", content: "kept", timestamp: 2 }] }],
    });
  }, ctx);
  const input = await harness.commit(tx => conversation.admit(tx,
    { type: "input", content: "crossing", requestId: "interrupted" }), ctx);
  await harness.commit(async tx => {
    const live = await tx.doc(LiveDoc, conversation.id);
    Object.assign(live, { generation: { attempt: 2, gate: { held: true } } });
    const doc = await tx.doc(left, "old", null);
    doc.items = [{ requestId: "left", data: { text: "whisper" } }];
  }, ctx);
  const generation = (await harness.snapshot(LiveDoc, conversation.id, ctx))!.run!.taskId;
  await harness.close(ctx);

  const storage = await openNodeSqliteStorage(file);
  const terminal = await storage.mintId<TaskId<null>>();
  const said = await storage.mintId<TaskId<null>>();
  const task = (await storage.task(generation, ctx))!;
  const checkpoint = {
    phase: "prepare", attempt: 2, gated: true, retryNow: true,
    deferredStartedAt: 25, deferredDeadline: 40, pollIntervalMs: 100, immediate: false,
  };
  const writes = await storage.commit([[
    { type: "task", value: { ...task, version: 4, state: { status: "sleeping", checkpoint, until: Date.now() + 100000 } } },
    { type: "task", value: { ...task, id: terminal, version: 4, memos: undefined, state: { status: "terminal", outcome: { status: "completed", result: {} } } } },
    { type: "task", value: { ...task, id: said, version: 1, kind: "rph.said", conversationId: root.id, input: { text: "promise" }, background: true, state: { status: "sleeping", checkpoint: { phase: "waiting" }, signals: [{ signal: "old", key: "signal" }] } } },
  ]], () => {}, ctx);
  assert.equal(writes.kind, "stored");
  await storage.close(ctx);
  return { generation, terminal, said, input, conversationId: conversation.id };
}

test("one-way SQLite -> PostgreSQL migrator leaves source SQLite files untouched and resumes v4 tasks cleanly", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pg-migrate-"));
  try {
    const file = join(dataDir, "sessions", "trail", "rph.sqlite");
    const { conversationId, generation } = await seedLegacy(file);
    await mkdir(join(dataDir, "talks", "lake"), { recursive: true });
    await writeFile(
      join(dataDir, "talks", "lake", "trail.json"),
      JSON.stringify({ first: "Map", agent: "guide", opened: 10, last: 20 }),
    );
    const hashBefore = await sha256File(file);

    const daemon = await createRphDaemon({ dataDir, faux: ["resumed", "answered"], onError: console.error });
    try {
      const report = await daemon.migrateLegacy();
      assert.deepEqual(report.errors, []);
      // Re-running migrateLegacy is an idempotent <1ms no-op.
      const again = await daemon.migrateLegacy();
      assert.equal(again.indexed, 0);

      const [item] = await daemon.catalog.listSessions();
      assert.equal(item.kind, "assistant");
      assert.equal(item.title, "Map");
      assert.deepEqual(item.scope, { chat: "lake" });
      assert.equal(item.conversationId, conversationId);

      // Worker-free Read Plane reads imported entries with ZERO worker spawns.
      assert.deepEqual(daemon.status().workers, {});
      const read = await daemon.readPlane.readConversation({ id: item.id }, ctx);
      assert.ok(read);
      assert.ok(read.entries.length > 0);
      assert.deepEqual(daemon.status().workers, {});

      // Opening Execution-Plane worker resumes the downgraded v4->v3 task cleanly on Postgres.
      await daemon.catalog.updateSession(item.id, { title: "Revised" });
      assert.equal((await daemon.catalog.getSession(item.id))?.title, "Revised");
      const ref = await daemon.hostInstance.get(SessionContract, { id: item.id }, ctx);
      assert.equal((await ref.ping({}, ctx)).conversationId, conversationId);
      for (const text of ["resumed", "answered"]) {
        if (text === "answered") await ref.submit({ text: "new" }, ctx);
        const received = () => JSON.stringify(ref.view.value.entries.at(-1)?.model ?? []).includes(text);
        for (let i = 0; i < 200 && !received(); i++) await delay(10);
        assert.ok(received(), text);
      }
      ref.release();

      // Verify source SQLite file was NEVER mutated (still v4, exact same SHA-256!).
      assert.equal(await sha256File(file), hashBefore);
      const db = await openLegacyReader(file);
      try {
        const row = await db.get<{ record: string }>("SELECT record FROM tasks WHERE id=?", generation);
        assert.equal(JSON.parse(row!.record).version, 4);
      } finally {
        await db.close();
      }
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("multi-conversation legacy rph.sqlite splits into isolated per-session_id Postgres namespaces", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "pg-split-"));
  try {
    async function seat(directory: string, entries: Array<[string, string]>) {
      const storage = await openNodeSqliteStorage(join(directory, "rph.sqlite"));
      const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, ctx);
      try {
        const root = await harness.root(ctx);
        const ids: number[] = [];
        for (let i = 0; i < entries.length; i++) {
          const [key, prompt] = entries[i]!;
          const conv = i === 0
            ? root
            : await harness.createConversation({ ownership: { kind: "ownerless" } }, ctx);
          await harness.commit(async tx => {
            await tx.doc(keys, key, conv.id);
            await tx.appendEntry(conv.id, {
              kind: "pi.user",
              model: [{ role: "user", content: prompt, timestamp: 1000 + i }],
            });
          }, ctx);
          ids.push(conv.id);
        }
        return ids;
      } finally {
        await harness.close(ctx);
      }
    }

    await seat(join(dataDir, "st-cedar"), [["standing:cedar", "Cedar watches the pier."]]);
    await seat(join(dataDir, "valley"), [
      ["standing:guide", "Check the new timetable."],
      ["talk:talk-aaaaaaaa-1111-2222-3333-444444444444:assistant", "How does the harbor toll work?"],
      ["talk:talk-bbbbbbbb-1111-2222-3333-444444444444:assistant", "Draft a merchant ledger summary."],
    ]);
    await mkdir(join(dataDir, "jobs"));
    await seat(join(dataDir, "sessions", "run"), [["job:run", "Audit the watchtower"]]);
    await writeFile(join(dataDir, "jobs", "35~run.json"), JSON.stringify({ started: 35, title: "Proof" }));

    const daemon = await createRphDaemon({ dataDir });
    try {
      const report = await daemon.migrateLegacy();
      assert.deepEqual(report.errors, []);
      const actors = await daemon.catalog.listSessions({ kind: "actor" });
      assert.equal(actors.length, 2);
      assert.ok(actors.some(row => row.scope.key === "guide"));
      for (const row of actors) {
        assert.equal((await daemon.readPlane.readStandingSummary({ id: row.id }, ctx))?.actor.standing, true);
      }
      const jobs = await daemon.catalog.listSessions({ kind: "job" });
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0]!.title, "Proof");

      // Multi-conversation valley/rph.sqlite split into TWO isolated assistant sessions with auto-titles!
      const assistants = await daemon.catalog.listSessions({ kind: "assistant", scope: { chat: "valley" } });
      assert.equal(assistants.length, 2);
      const titles = assistants.map(a => a.title).sort();
      assert.deepEqual(titles, ["Draft a merchant ledger summary.", "How does the harbor toll work?"]);
      assert.ok(assistants.every(a => !a.title.startsWith("talk-")));

      // Verify zero cross-session bleed via Read Plane (0 worker spawns!).
      assert.deepEqual(daemon.status().workers, {});
      const r0 = await daemon.readPlane.readConversation({ id: assistants[0]!.id }, ctx);
      const r1 = await daemon.readPlane.readConversation({ id: assistants[1]!.id }, ctx);
      assert.ok(r0 && r1);
      assert.equal(r0.entries.length, 1);
      assert.equal(r1.entries.length, 1);
      assert.notEqual(JSON.stringify(r0.entries), JSON.stringify(r1.entries));
      assert.deepEqual(daemon.status().workers, {});

      // Deleting a retired legacy session stays deleted on re-run.
      assert.ok(await daemon.catalog.deleteSession(jobs[0]!.id));
      assert.equal((await daemon.migrateLegacy()).indexed, 0);
      assert.equal((await daemon.catalog.listSessions({ kind: "job" })).length, 0);
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
