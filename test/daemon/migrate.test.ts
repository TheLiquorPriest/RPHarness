// PLAN §6. Invented 1.2.2 records in Pi's real SQLite schema, including a
// Chord delta after the last base, interrupted input and immutable window history.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineDoc, defineDocFamily, Harness, LiveDoc, type JsonObject, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { SessionContract } from "rp-harness/contracts";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { backupLegacySqlite, openLegacyReader, sanitizeLegacySqlite } from "../../src/daemon/migrate/sqlite-migrator.ts";

const keys = defineDocFamily<{ id: number }, number>({ kind: "rph.key", version: 1, scope: "session",
  family: true, initial: id => ({ id }), checkpointWhen: () => true });
const left = defineDocFamily<JsonObject, null>({ kind: "rph.said", version: 1, scope: "session",
  family: true, initial: () => ({ items: [] }), checkpointWhen: () => false });

const helper = defineDoc<JsonObject>({ kind: "rph.helper-outcome", version: 1, scope: "conversation",
  history: "latest", fork: "initial", initial: () => ({}), checkpointWhen: () => true });

async function seed(file: string) {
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
    await tx.appendEntry(conversation.id, { kind: "rph.window", data: { kept: ["legacy"] },
      edits: [{ action: "replace", target: first.id, messages: [{ role: "user", content: "kept", timestamp: 2 }] }] });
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
  const checkpoint = { phase: "prepare", attempt: 2, gated: true, retryNow: true,
    deferredStartedAt: 25, deferredDeadline: 40, pollIntervalMs: 100, immediate: false };
  const writes = await storage.commit([[
    { type: "task", value: { ...task, version: 4,
      state: { status: "sleeping", checkpoint, until: Date.now() + 100000 } } },
    { type: "task", value: { ...task, id: terminal, version: 4, memos: undefined,
      state: { status: "terminal", outcome: { status: "completed", result: {} } } } },
    { type: "task", value: { ...task, id: said, version: 1, kind: "rph.said", conversationId: root.id,
      input: { text: "promise" }, background: true,
      state: { status: "sleeping", checkpoint: { phase: "waiting" }, signals: [{ signal: "old", key: "signal" }] } } },
  ]], () => {}, ctx);
  assert.equal(writes.kind, "stored");
  await storage.close(ctx);
  return { generation, terminal, said, input, conversationId: conversation.id, faux, models };
}

async function taskRow(file: string, id: number) {
  const db = await openLegacyReader(file);
  try {
    const row = await db.get<{ record: string; status: string }>("SELECT record, status FROM tasks WHERE id=?", id);
    const record = JSON.parse(row!.record);
    assert.equal(record.state.status, row!.status);
    return record;
  } finally { await db.close(); }
}

test("a safety snapshot precedes the atomic task, inbox and live document conversion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "migration-"));
  try {
    const file = join(dir, "rph.sqlite");
    const { generation, terminal, said, conversationId, input, faux, models } = await seed(file);
    const original = await taskRow(file, terminal);
    const start = performance.now();
    const { sanitizeMs, ...report } = await sanitizeLegacySqlite(file);
    console.log("sanitizer ms", sanitizeMs.toFixed(2), "with backup and ledger ms", (performance.now() - start).toFixed(2));
    const backup = join(dir, "rph.pre-2.1.sqlite");
    assert.deepEqual(report, { generations: 1, aborted: 1, gates: 1, drained: 3, backupPath: backup });
    assert.equal((await taskRow(backup, generation)).version, 4);
    assert.equal((await taskRow(backup, generation)).state.checkpoint.gated, true);
    assert.equal((await taskRow(backup, said)).state.status, "sleeping");
    assert.deepEqual(await taskRow(file, terminal), original);
    assert.equal((await taskRow(file, generation)).version, 3);
    assert.deepEqual((await taskRow(file, generation)).state, {
      status: "pending", checkpoint: { phase: "prepare", attempt: 2 },
    });
    assert.equal((await taskRow(file, said)).state.outcome.status, "aborted");
    assert.equal((await backupLegacySqlite(file)).created, false);
    assert.equal((await sanitizeLegacySqlite(file)).drained, 0);
    const ledger = JSON.parse(await readFile(join(dir, "rph-2.1-migration.json"), "utf8"));
    assert.equal(ledger[file].backupPath, backup);
    const storage = await openNodeSqliteStorage(file);
    const docs = await storage.scanDocuments({ scope: { kind: "session" }, kind: "rph.room.inbox",
      at: "current" }, 10, undefined, ctx);
    assert.equal(docs.items.length, 3);
    const payloads = await Promise.all(docs.items.map(doc => storage.document(doc.id, "current", ctx)));
    assert.match(JSON.stringify(payloads), /promise/);
    assert.match(JSON.stringify(payloads), /whisper/);
    assert.match(JSON.stringify(payloads), /found/);

    faux.setResponses([fauxAssistantMessage("resumed"), fauxAssistantMessage("continued")]);
    const harness = await Harness.open(storage, { models, registry: createRegistry() }, ctx);
    try {
      const live = await harness.snapshot(LiveDoc, conversationId, ctx);
      assert.deepEqual(live?.generation, { attempt: 2 });
      assert.doesNotMatch(JSON.stringify(await harness.inspect(ctx)), /task_too_old|missing_task/);
      const conversation = (await harness.conversation(conversationId, ctx))!;
      const context = await conversation.context(ctx);
      assert.doesNotMatch(JSON.stringify(context.messages), /folded|legacy/);
      assert.match(JSON.stringify(context.messages), /kept/);
      assert.match(JSON.stringify(context.entries), /legacy/);
      const pending = (await harness.submission(input, ctx))!;
      assert.equal((await pending.wait(ctx)).status, "done");
      const next = await conversation.submit({ type: "input", content: "return" }, ctx);
      assert.equal((await next.wait(ctx)).status, "done");
      assert.match(JSON.stringify((await conversation.context(ctx)).messages), /continued/);
    } finally { await harness.close(ctx); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a damaged backup stops all mutation and a new snapshot includes committed WAL frames", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "backup-"));
  try {
    const file = join(dataDir, "rph.sqlite");
    const backup = join(dataDir, "rph.pre-2.1.sqlite");
    const { generation } = await seed(file);
    await writeFile(backup, "damaged");
    await assert.rejects(sanitizeLegacySqlite(file));
    assert.equal((await taskRow(file, generation)).version, 4);
    assert.equal(await readFile(backup, "utf8"), "damaged");
    await rm(backup);
    const db = await openNodeSqliteDatabase(file, { walAutoCheckpointPages: 0 });
    try {
      await db.run("UPDATE tasks SET record=json_set(record,'$.state.checkpoint.attempt',7) WHERE id=?", generation);
      assert.ok((await backupLegacySqlite(file)).created);
      assert.equal((await taskRow(backup, generation)).state.checkpoint.attempt, 7);
    } finally { await db.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("discovery keeps standing, job and chat records separate without changing the databases", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "layouts-"));
  try {
    async function seat(directory: string, key: string) {
      const storage = await openNodeSqliteStorage(join(directory, "rph.sqlite"));
      const harness = await Harness.open(storage, { models: createModels(), registry: createRegistry() }, ctx);
      try {
        const root = await harness.root(ctx);
        await harness.commit(async tx => { await tx.doc(keys, key, root.id); }, ctx);
        return root.id;
      } finally { await harness.close(ctx); }
    }
    const standing = await seat(join(dataDir, "st-cedar"), "standing:cedar");
    await seat(join(dataDir, "sessions", "run"), "agent:run:editor");
    await seat(join(dataDir, "valley"), "play");
    await mkdir(join(dataDir, "jobs"));
    await writeFile(join(dataDir, "jobs", "35~run.json"), JSON.stringify({ started: 35, title: "Proof" }));
    const daemon = await createRphDaemon({ dataDir });
    try {
      const report = await daemon.migrateLegacy();
      assert.deepEqual(report.errors, []);
      assert.equal(report.discovered, 3);
      const [actor] = await daemon.catalog.listSessions({ kind: "standing" });
      assert.equal(actor.conversationId, standing);
      const [job] = await daemon.catalog.listSessions({ kind: "job" });
      assert.equal(job.title, "Proof");
      assert.equal(job.createdAt, 35);
      assert.deepEqual((await daemon.catalog.listSessions({ kind: "chat" }))[0].scope, { chat: "valley" });
      assert.deepEqual(daemon.status().workers, {});
      assert.ok(await daemon.catalog.deleteSession(job.id));
      assert.equal((await daemon.migrateLegacy()).indexed, 0);
      assert.equal((await daemon.catalog.listSessions()).length, 2);
    } finally { await daemon.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("discovery indexes legacy keys once and the worker resumes the named conversation", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "discovery-"));
  try {
    const file = join(dataDir, "sessions", "trail", "rph.sqlite");
    const { conversationId, generation } = await seed(file);
    await mkdir(join(dataDir, "talks", "lake"), { recursive: true });
    await writeFile(join(dataDir, "talks", "lake", "trail.json"),
      JSON.stringify({ first: "Map", agent: "guide", opened: 10, last: 20 }));
    const daemon = await createRphDaemon({ dataDir, faux: ["resumed", "answered"], onError: console.error });
    try {
      const report = await daemon.migrateLegacy();
      assert.equal(report.discovered, 1);
      assert.deepEqual(report.errors, []);
      const [item] = await daemon.catalog.listSessions();
      assert.equal(item.kind, "assistant");
      assert.equal(item.title, "Map");
      assert.deepEqual(item.scope, { chat: "lake" });
      assert.equal(item.conversationId, conversationId);
      assert.equal((await taskRow(file, generation)).version, 4);
      await daemon.catalog.updateSession(item.id, { title: "Revised" });
      assert.equal((await daemon.migrateLegacy()).indexed, 0);
      assert.equal((await daemon.catalog.getSession(item.id))?.title, "Revised");
      const ref = await daemon.hostInstance.get(SessionContract, { id: item.id }, ctx);
      assert.equal((await ref.ping({}, ctx)).conversationId, conversationId);
      for (const text of ["resumed", "answered"]) {
        if (text === "answered") await ref.submit({ text: "new" }, ctx);
        const received = () => JSON.stringify(ref.view.value.entries.at(-1)?.model ?? []).includes(text);
        for (let i = 0; i < 200 && !received(); i++) await delay(10);
        assert.ok(received(), text);
      }
      assert.equal((await taskRow(file, generation)).version, 3);
      ref.release();
      const ledger = join(dataDir, "rph-2.1-migration.json");
      await rm(ledger);
      assert.equal((await daemon.migrateLegacy()).indexed, 0);
      assert.equal(JSON.parse(await readFile(ledger, "utf8"))[file].result.generations, 1);
    } finally { await daemon.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
