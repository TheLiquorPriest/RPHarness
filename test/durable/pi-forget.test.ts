// The removal of conversations the patch of pi durable proposes (P-forget, task 4.112), in the form of
// Pi's own tests: `Harness.forget()` over Pi's SQLite adapter, prepared as a seat opens it, Pi's storage
// suite with its new cases over that adapter and over Pi's memory storage. A removal takes a conversation and
// everything owned beneath it; a fork of it that stays reads as before, after a reopen too; nothing of another
// conversation goes; no id is minted again; work under way refuses it and removes nothing; a plan removes nothing; a
// removal whose transaction fails leaves every record as it was. A fork that stays reads every document it was
// given by its parent as before, whatever the document's fork policy, after a reopen too, and a fork of it made after
// the removal at an entry its forgotten parent wrote is given that parent's documents as of that entry. And the
// conversations that stay go on across a removal: a run's writes before and after it both stand, a watch opened
// before it hears a write after it, and a held change is kept; on Pi's SQLite adapter, prepared as a seat opens it and on Pi's memory
// storage. Nothing of what went is read through the Session after it, without a reopen; and a task that stays and
// still reads the outcome of a task of what would go, which it waited on, holds the removal. Every text is invented.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { SqliteDatabase, SqliteExecutor } from "@earendil-works/chord/sqlite";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { obj, str } from "@earendil-works/pi-schema";
import { type Conversation, type ConversationId, createRegistry, defineDoc, defineDocFamily, defineExtension, defineTask, defineTool, type EntryId, Harness, type Storage, type TaskId } from "@earendil-works/pi-durable";
import { MemoryStorage } from "@earendil-works/pi-durable/storage/memory";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { openSeatDatabase } from "../../src/durable/sqlite";

const context = BACKGROUND_CONTEXT;
let dir: string | undefined;
afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

registerStorageConformance({ describe, expect, it } as never, "Pi's SQLite adapter, prepared as a seat opens it, with forget", async (run) => {
  const where = await mkdtemp(join(tmpdir(), "rph-forget-suite-"));
  try {
    await run(await SqliteStorage.open(openSeatDatabase(join(where, "suite.sqlite"), { synchronous: "normal" })));
  } finally {
    await rm(where, { recursive: true, force: true });
  }
});
registerStorageConformance({ describe, expect, it } as never, "Pi's memory storage, with forget", async (run) => {
  await run(new MemoryStorage());
});

/** A tool that makes a conversation of its own call's and writes a note into it: a conversation owned beneath its caller's. */
const spawn = defineTool({
  name: "spawn",
  description: "Fixture: makes a helper's conversation.",
  parameters: obj({ note: str() }),
  replay: "safe",
  async execute({ note }, api, ctx) {
    const child = await api.commit((tx) => tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } }), ctx);
    await (await api.conversation(child.id, ctx))!.submit({ type: "write", entry: { kind: "fixture.note", data: { note } } }, ctx);
    return { output: [{ type: "text", text: `Fixture: made ${String(child.id)}.` }] };
  },
});

/** A task that ends at once with a result. */
const quick = defineTask<Record<string, never>, { phase: "start" }, string>({
  name: "fixture.quick",
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: { start: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "Fixture: quick's result." } }), ctx) },
  abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});
/** Where a watcher, woken from its wait, stands before it reads the outcome it waited on, and what lets it on. */
const reading = { woke: Promise.withResolvers<void>(), on: Promise.withResolvers<void>() };
/** A task that waits on `on`, a task of another conversation's, then reads its outcome and ends with its result. */
const watcher = defineTask<{ on: TaskId<string> }, { phase: "wait" } | { phase: "read" }, string>({
  name: "fixture.watcher",
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: (task, runtime, ctx) => runtime.commit(() => ({ status: "waiting", checkpoint: { phase: "read" }, on: [task.input.on], policy: "allSettled" }), ctx),
    async read(task, runtime, ctx) {
      reading.woke.resolve();
      await reading.on.promise;
      const [outcome] = await runtime.outcomes([task.input.on], ctx);
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: outcome?.status === "completed" ? outcome.result : "Fixture: none." } }), ctx);
    },
  },
  abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

/** A count of its conversation's, which `tally` adds one to in a commit of its call's. */
const Count = defineDoc<{ n: number }>({ kind: "fixture.count", version: 1, scope: "conversation", history: "latest", fork: "current", initial: () => ({ n: 0 }), checkpointWhen: () => true });
const tally = defineTool({
  name: "tally",
  description: "Fixture: counts once more.",
  parameters: obj({}),
  replay: "safe",
  async execute(_args, api, ctx) {
    const n = await api.commit(async (tx) => {
      const count = await tx.doc(Count, api.conversationId);
      count.n += 1;
      return count.n;
    }, ctx);
    tallying.get(api.conversationId)?.(n);
    return { output: [{ type: "text", text: `Fixture: tallied ${n}.` }] };
  },
});
/** Who waits to hear each conversation's tally, by its conversation. */
const tallying = new Map<ConversationId, (n: number) => void>();

/** A Harness over the database at `file`, its model answering a call of `spawn` and then text, or holding where `held` says. */
async function opened(file: string, held?: Promise<void>): Promise<Harness> {
  return openedOn(await SqliteStorage.open(openSeatDatabase(file, { synchronous: "normal" })), held);
}

/** A Harness over `storage`, as `opened` makes one, with `tally` beside `spawn`, its model asked to tally waiting where `held` says. */
async function openedOn(storage: Storage, held?: Promise<void>): Promise<Harness> {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(
    Array(40).fill(async (ctx: { messages: { role: string; content?: unknown }[] }) => {
      const last = ctx.messages.at(-1);
      if (held !== undefined && JSON.stringify(last?.content).includes("Fixture: hold")) await held;
      const tallied = ctx.messages.filter((message) => message.role === "toolResult" && JSON.stringify(message.content).includes("Fixture: tallied")).length;
      if (JSON.stringify(ctx.messages).includes("Fixture: tally twice") && tallied < 2) {
        if (tallied === 1 && held !== undefined) await held;
        return fauxAssistantMessage(fauxToolCall("tally", {}), { stopReason: "toolUse" });
      }
      if (last?.role === "toolResult") return fauxAssistantMessage("Fixture: done.");
      if (JSON.stringify(last?.content).includes("Fixture: spawn")) return fauxAssistantMessage(fauxToolCall("spawn", { note: "Fixture: a helper's note." }), { stopReason: "toolUse" });
      return fauxAssistantMessage("Fixture: answered.");
    }),
  );
  const registry = createRegistry();
  registry.install(defineExtension({ name: "fixture", tools: [spawn, tally], tasks: [quick, watcher] }));
  return Harness.open(storage, { models, registry, settings: { retry: { enabled: false }, compaction: { enabled: false } } }, context);
}

async function made(harness: Harness): Promise<Conversation> {
  return harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } } }, context);
}

async function said(conversation: Conversation, content: string): Promise<void> {
  const out = await (await conversation.submit({ type: "input", content }, context)).wait(context);
  expect(out.status).toBe("done");
}

/** Every entry the conversation sees, oldest first: its id, kind and data. */
async function seen(harness: Harness, id: ConversationId): Promise<unknown[]> {
  const conversation = (await harness.conversation(id, context))!;
  const page = await conversation.entries({ order: "ascending" }, 1000, undefined, context);
  return page.items.map((entry) => [entry.id, entry.kind, entry.data ?? null, entry.model ?? null]);
}

test("forget takes a conversation and what it owns, keeps what a fork of it sees, takes nothing of another, and mints no id of it again, across a reopen", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const file = join(dir, "chat.sqlite");
  let harness = await opened(file);
  const gone = await made(harness);
  await said(gone, "Fixture: spawn a helper.");
  await said(gone, "Fixture: and once more.");
  const owned = (await harness.commit((tx) => tx.scanConversations({}, 100), context)).items.filter((record) => record.owner?.conversationId === gone.id);
  expect(owned).toHaveLength(1);
  const goneEntries = (await gone.entries({ order: "ascending" }, 1000, undefined, context)).items;
  const forkAt = goneEntries.find((entry) => entry.kind === "pi.assistant" && JSON.stringify(entry.model).includes("Fixture: done."))!.id as EntryId;
  const fork = await gone.fork(forkAt, { ownership: { kind: "ownerless" } }, context);
  await said(fork, "Fixture: the fork goes on.");
  const other = await made(harness);
  await said(other, "Fixture: another conversation.");
  const forkBefore = await seen(harness, fork.id);
  const otherBefore = await seen(harness, other.id);
  const highest = Math.max(...goneEntries.map((entry) => Number(entry.id)));

  const planned = await harness.forget([gone.id], { plan: true }, context);
  expect(planned).toMatchObject({ status: "planned", conversations: [gone.id, owned[0]!.id], kept: [{ id: gone.id, keepThrough: forkAt }] });
  expect(await seen(harness, gone.id)).toHaveLength(goneEntries.length);

  const done = await harness.forget([gone.id], undefined, context);
  expect(done).toMatchObject({ status: "forgotten", conversations: [gone.id, owned[0]!.id], kept: [{ id: gone.id, keepThrough: forkAt }] });
  expect(done.status === "forgotten" && done.footprint.entries).toBeGreaterThan(0);
  expect(await harness.conversation(owned[0]!.id, context)).toBeUndefined();
  expect(await seen(harness, fork.id)).toEqual(forkBefore);
  expect(await seen(harness, other.id)).toEqual(otherBefore);
  await harness.close(context);

  harness = await opened(file);
  try {
    expect(await seen(harness, fork.id)).toEqual(forkBefore);
    expect(await seen(harness, other.id)).toEqual(otherBefore);
    expect((await harness.conversation(gone.id, context)) === undefined || (await seen(harness, gone.id)).every((item) => Number((item as [number])[0]) <= forkAt)).toBe(true);
    await said((await harness.conversation(fork.id, context))!, "Fixture: the fork goes on after a reopen.");
    const fresh = await made(harness);
    expect(Number(fresh.id)).toBeGreaterThan(highest);
    expect(await harness.forget([gone.id], undefined, context)).toMatchObject({ status: "forgotten", conversations: [gone.id], kept: [{ id: gone.id, keepThrough: forkAt }] });
  } finally {
    await harness.close(context);
  }
});

test("forget refuses a conversation with work under way, and removes nothing of any it was asked", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const harness = await opened(join(dir, "chat.sqlite"), held);
  try {
    const idle = await made(harness);
    await said(idle, "Fixture: an idle one.");
    const busy = await made(harness);
    const running = await busy.submit({ type: "input", content: "Fixture: hold." }, context);
    const idleBefore = await seen(harness, idle.id);
    expect(await harness.forget([idle.id, busy.id], undefined, context)).toEqual({ status: "busy", conversations: [busy.id] });
    expect(await seen(harness, idle.id)).toEqual(idleBefore);
    release();
    expect((await running.wait(context)).status).toBe("done");
    expect(await harness.forget([idle.id, busy.id], undefined, context)).toMatchObject({ status: "forgotten" });
    expect(await harness.forget([idle.id], undefined, context)).toEqual({ status: "not_found", conversations: [idle.id] });
  } finally {
    release();
    await harness.close(context);
  }
});

/** The facade with every statement that deletes entries failing, as a disk can fail in the middle of a transaction. */
function failingDeletes(db: SqliteDatabase): SqliteDatabase {
  const guard = (executor: SqliteExecutor): SqliteExecutor => ({
    exec: (sql) => executor.exec(sql),
    run: async (sql, ...params) => {
      if (sql.startsWith("DELETE FROM entries")) throw new Error("Fixture: the disk failed.");
      return executor.run(sql, ...params);
    },
    runCounted: (sql, ...params) => executor.runCounted(sql, ...params),
    get: (sql, ...params) => executor.get(sql, ...params),
    all: (sql, ...params) => executor.all(sql, ...params),
  });
  return { ...guard(db), transaction: (callback) => db.transaction((transaction) => callback(guard(transaction))), close: () => db.close() };
}

test("a removal whose transaction fails leaves every record of every conversation as it was, after a reopen too", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const file = join(dir, "chat.sqlite");
  const harness = await opened(file);
  const gone = await made(harness);
  await said(gone, "Fixture: spawn a helper.");
  const before = await seen(harness, gone.id);
  const conversations = (await harness.commit((tx) => tx.scanConversations({}, 100), context)).items;
  await harness.close(context);

  const storage = await SqliteStorage.open(failingDeletes(openSeatDatabase(file, { synchronous: "normal" })));
  await expect(storage.forget([{ id: gone.id }], context)).rejects.toThrow("Fixture: the disk failed.");
  await storage.close(context);

  const again = await opened(file);
  try {
    expect(await seen(again, gone.id)).toEqual(before);
    expect((await again.commit((tx) => tx.scanConversations({}, 100), context)).items).toEqual(conversations);
  } finally {
    await again.close(context);
  }
});

test("a read-only Harness forgets nothing", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const file = join(dir, "chat.sqlite");
  const harness = await opened(file);
  const kept = await made(harness);
  await said(kept, "Fixture: kept.");
  await harness.close(context);
  const db = openSeatDatabase(file, { synchronous: "normal", readOnly: true });
  const reader = await Harness.open(await SqliteStorage.open(db), { models: createModels(), registry: createRegistry(), readOnly: true }, context);
  try {
    await expect(reader.forget([kept.id], undefined, context)).rejects.toThrow();
  } finally {
    await reader.close(context);
  }
});

/** A document of each fork policy and history, a fork never writing one of them. */
const AS_OF = defineDoc<{ v: number }>({ kind: "fixture.as-of", version: 1, scope: "conversation", history: "rewindable", fork: "asOf", initial: () => ({ v: 0 }), checkpointWhen: () => false });
const REWOUND_CURRENT = defineDoc<{ v: number }>({ kind: "fixture.rewindable-current", version: 1, scope: "conversation", history: "rewindable", fork: "current", initial: () => ({ v: 0 }), checkpointWhen: () => false });
const LATEST_CURRENT = defineDoc<{ v: number }>({ kind: "fixture.latest-current", version: 1, scope: "conversation", history: "latest", fork: "current", initial: () => ({ v: 0 }), checkpointWhen: () => true });
const LATEST_INITIAL = defineDoc<{ v: number }>({ kind: "fixture.latest-initial", version: 1, scope: "conversation", history: "latest", fork: "initial", initial: () => ({ v: 0 }), checkpointWhen: () => true });
const POLICIES = [AS_OF, REWOUND_CURRENT, LATEST_CURRENT, LATEST_INITIAL] as const;

/** Each policy's document as `id` reads it. */
async function documentsOf(harness: Harness, id: ConversationId): Promise<(number | undefined)[]> {
  const out: (number | undefined)[] = [];
  for (const token of POLICIES) out.push((await harness.snapshot(token, id, context))?.v);
  return out;
}

/** Sets every policy's document of `id` to `v` and appends an entry, in one commit: the entry's documents are `v`. */
async function marked(harness: Harness, id: ConversationId, v: number): Promise<EntryId> {
  return harness.commit(async (tx) => {
    for (const token of POLICIES) (await tx.doc(token, id)).v = v;
    return (await tx.appendEntry(id, { kind: "fixture.mark", data: { v } })).id;
  }, context);
}

test("a fork that never wrote its parent's documents reads each, of every fork policy, as before once its parent is forgotten through the fork's entry, after a reopen too; and a fork of it made after, at an entry the parent wrote, is given the parent's documents as of that entry", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const file = join(dir, "chat.sqlite");
  let harness = await opened(file);
  const parent = await made(harness);
  const first = await marked(harness, parent.id, 1);
  await marked(harness, parent.id, 2);
  const fork = await parent.fork(first, { ownership: { kind: "ownerless" } }, context);
  const forkOfFork = await fork.fork(first, { ownership: { kind: "ownerless" } }, context);
  // asOf as of the entry; current as the parent stood when forked; initial none, until the fork makes its own.
  const given = await documentsOf(harness, fork.id);
  expect(given).toEqual([1, 2, 2, undefined]);
  expect(await documentsOf(harness, forkOfFork.id)).toEqual([1, 2, 2, undefined]);
  expect(await harness.forget([parent.id], undefined, context)).toMatchObject({ status: "forgotten", kept: [{ id: parent.id, keepThrough: first }] });
  expect(await documentsOf(harness, fork.id)).toEqual(given);
  expect(await documentsOf(harness, forkOfFork.id)).toEqual(given);
  const after = await fork.fork(first, { ownership: { kind: "ownerless" } }, context);
  expect(await documentsOf(harness, after.id)).toEqual([1, 2, 2, undefined]);
  await harness.close(context);
  harness = await opened(file);
  try {
    expect(await documentsOf(harness, fork.id)).toEqual(given);
    expect(await documentsOf(harness, forkOfFork.id)).toEqual(given);
    expect(await documentsOf(harness, after.id)).toEqual([1, 2, 2, undefined]);
    const later = await (await harness.conversation(fork.id, context))!.fork(first, { ownership: { kind: "ownerless" } }, context);
    expect(await documentsOf(harness, later.id)).toEqual([1, 2, 2, undefined]);
  } finally {
    await harness.close(context);
  }
});

describe.each([
  ["Pi's SQLite adapter, prepared as a seat opens it", async (where: string): Promise<Storage> => SqliteStorage.open(openSeatDatabase(join(where, "chat.sqlite"), { synchronous: "normal" }))],
  ["Pi's memory storage", async (): Promise<Storage> => new MemoryStorage()],
] as const)("the conversations that stay go on across a forget, on %s", (name, storageAt) => {
  test("another conversation's run that writes its document before and after a forget ends with both writes", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const harness = await openedOn(await storageAt(dir), held);
    try {
      const gone = await made(harness);
      await said(gone, "Fixture: gone soon.");
      const stays = await made(harness);
      const { promise: once, resolve: heard } = Promise.withResolvers<number>();
      tallying.set(stays.id, heard);
      const running = await stays.submit({ type: "input", content: "Fixture: tally twice." }, context);
      expect(await once).toBe(1);
      expect(await harness.forget([gone.id], undefined, context)).toMatchObject({ status: "forgotten" });
      release();
      expect((await running.wait(context)).status).toBe("done");
      expect((await harness.snapshot(Count, stays.id, context))?.n).toBe(2);
    } finally {
      release();
      await harness.close(context);
    }
  });

  test("a watch on another conversation's document opened before a forget hears a write made after it", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
    const harness = await openedOn(await storageAt(dir));
    try {
      const gone = await made(harness);
      await said(gone, "Fixture: gone soon.");
      const stays = await made(harness);
      await harness.commit(async (tx) => void ((await tx.doc(Count, stays.id)).n = 1), context);
      const watch = (await harness.watchDoc(Count, stays.id, context))!;
      const { promise: five, resolve: heard } = Promise.withResolvers<void>();
      watch.start(async (call) => {
        if (call.kind === "value" && call.value.n === 5) heard();
      });
      expect(await harness.forget([gone.id], undefined, context)).toMatchObject({ status: "forgotten" });
      await harness.commit(async (tx) => void ((await tx.doc(Count, stays.id)).n = 5), context);
      await five;
      await watch.stop();
    } finally {
      await harness.close(context);
    }
  });

  test("a held, unstored change of another conversation's document is neither lost nor undone by a forget", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
    const harness = await openedOn(await storageAt(dir));
    try {
      const gone = await made(harness);
      await said(gone, "Fixture: gone soon.");
      const stays = await made(harness);
      await harness.commit(async (tx) => void ((await tx.doc(LATEST_INITIAL, stays.id)).v = 1), context);
      await harness.commit(async (tx) => void ((await tx.doc(LATEST_INITIAL, stays.id)).v = 7), context, { persistence: { kind: "deferred", withinMs: Number.POSITIVE_INFINITY } });
      expect(await harness.forget([gone.id], undefined, context)).toMatchObject({ status: "forgotten" });
      expect((await harness.snapshot(LATEST_INITIAL, stays.id, context))?.v).toBe(7);
      await harness.commit(async (tx) => void ((await tx.doc(LATEST_INITIAL, stays.id)).v += 1), context);
      expect((await harness.snapshot(LATEST_INITIAL, stays.id, context))?.v).toBe(8);
    } finally {
      await harness.close(context);
    }
    // Stored: a database opened again reads the change made over it.
    if (name !== "Pi's memory storage") {
      const again = await opened(join(dir, "chat.sqlite"));
      try {
        const ids = (await again.commit((tx) => tx.scanConversations({}, 10), context)).items.map((record) => record.id);
        expect((await again.snapshot(LATEST_INITIAL, ids.at(-1)!, context))?.v).toBe(8);
      } finally {
        await again.close(context);
      }
    }
  });
});

test("nothing of what went is read through the Session after a forget, without a reopen: its conversation, entries, task, submission and document, each read once before", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const harness = await opened(join(dir, "chat.sqlite"));
  try {
    const gone = await made(harness);
    const submitted = await gone.submit({ type: "input", content: "Fixture: gone soon." }, context);
    expect((await submitted.wait(context)).status).toBe("done");
    await harness.commit(async (tx) => void ((await tx.doc(LATEST_CURRENT, gone.id)).v = 3), context);
    const stays = await made(harness);
    await said(stays, "Fixture: stays.");
    // Read once, so every cache that keeps one holds it.
    const before = await harness.commit(async (tx) => {
      const entries = (await tx.scanEntries({ conversationId: gone.id }, 100)).items;
      return {
        conversation: await tx.conversation(gone.id),
        entries: entries.map((entry) => entry.id),
        entry: entries[0] === undefined ? undefined : await tx.entry(entries[0].id),
        latest: await tx.latestEntryId(gone.id),
        tasks: (await tx.scanTasks({ conversationId: gone.id }, 100)).items.map((task) => task.id),
        submission: await tx.submission(submitted.id),
      };
    }, context);
    expect(before.conversation?.id).toBe(gone.id);
    expect(before.entries.length).toBeGreaterThan(0);
    expect(before.entry?.id).toBe(before.entries[0]);
    expect(before.tasks.length).toBeGreaterThan(0);
    expect(before.submission?.id).toBe(submitted.id);
    const task = before.tasks[0]!;
    expect((await harness.getTask(task, context))?.id).toBe(task);
    expect(await harness.submission(submitted.id, context)).toMatchObject({ id: submitted.id });
    expect((await harness.snapshot(LATEST_CURRENT, gone.id, context))?.v).toBe(3);
    const stayed = await seen(harness, stays.id);

    expect(await harness.forget([gone.id], undefined, context)).toMatchObject({ status: "forgotten" });
    expect(await harness.conversation(gone.id, context)).toBeUndefined();
    // As of a conversation that never was: its entries are refused as unknown, and every record reads as none.
    await expect(harness.commit((tx) => tx.scanEntries({ conversationId: gone.id }, 100), context)).rejects.toThrow(`Unknown conversation: ${gone.id}`);
    await expect(harness.commit((tx) => tx.latestEntryId(gone.id), context)).rejects.toThrow(`Unknown conversation: ${gone.id}`);
    expect(
      await harness.commit(
        async (tx) => ({
          conversation: await tx.conversation(gone.id),
          entries: await Promise.all(before.entries.map((id) => tx.entry(id))),
          tasks: (await tx.scanTasks({ conversationId: gone.id }, 100)).items,
          task: await tx.task(before.tasks[0]!),
          submission: await tx.submission(submitted.id),
        }),
        context,
      ),
    ).toEqual({ conversation: undefined, entries: before.entries.map(() => undefined), tasks: [], task: undefined, submission: undefined });
    expect(await harness.getTask(task, context)).toBeUndefined();
    expect(await harness.submission(submitted.id, context).catch(() => undefined)).toBeUndefined();
    expect(await harness.snapshot(LATEST_CURRENT, gone.id, context)).toBeUndefined();
    expect(await seen(harness, stays.id)).toEqual(stayed);
  } finally {
    await harness.close(context);
  }
});

test("a task that stays and reads the outcome of a task of another conversation it woke from waiting on holds that conversation's removal, which takes nothing; once it moved on the removal goes", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const harness = await opened(join(dir, "chat.sqlite"));
  try {
    const gone = await made(harness);
    const stays = await made(harness);
    const { waiting } = await harness.commit(async (tx) => {
      const on = await tx.createTask(quick, {}, { ownership: { kind: "conversation" }, conversationId: gone.id });
      return { waiting: await tx.createTask(watcher, { on }, { ownership: { kind: "conversation" }, conversationId: stays.id }) };
    }, context);
    // Waiting for it starts the scheduler, which runs both.
    const ended = harness.waitForTask(waiting, context);
    await reading.woke.promise;
    expect(await harness.forget([gone.id], undefined, context)).toEqual({ status: "busy", conversations: [gone.id] });
    expect((await harness.conversation(gone.id, context))?.id).toBe(gone.id);
    reading.on.resolve();
    const settled = await ended;
    expect(settled.state.outcome).toEqual({ status: "completed", result: "Fixture: quick's result." });
    expect(await harness.forget([gone.id], undefined, context)).toMatchObject({ status: "forgotten" });
  } finally {
    reading.on.resolve();
    await harness.close(context);
  }
});

/** A record of the Session's own scope, one per key, as RPH keeps a turn's or a standing session's. */
const Own = defineDocFamily<{ text: string }, null>({ kind: "fixture.own", version: 1, scope: "session", family: true, initial: () => ({ text: "" }), checkpointWhen: () => false });
/** A record of the Session's own scope, one alone. */
const Alone = defineDoc<{ text: string }>({ kind: "fixture.alone", version: 1, scope: "session", initial: () => ({ text: "" }), checkpointWhen: () => true });

/** Rows of the database at `file`, of documents of `kind` keyed `key` and of their revisions, read as stored. */
function rowsOf(file: string, kind: string, key: string): { documents: number; revisions: number } {
  const db = new DatabaseSync(file);
  try {
    const documents = (db.prepare("SELECT COUNT(*) AS n FROM documents WHERE kind = ? AND key_value = ?").get(kind, key) as { n: number }).n;
    const revisions = (db.prepare("SELECT COUNT(*) AS n FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE kind = ? AND key_value = ?)").get(kind, key) as { n: number }).n;
    return { documents, revisions };
  } finally {
    db.close();
  }
}

test("forget takes the Session's own documents it names in the same step as the conversations, every incarnation and revision, and no read finds them again, before a reopen or after; with plan it counts them and takes nothing", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  const file = join(dir, "chat.sqlite");
  let harness = await opened(file);
  const gone = await made(harness);
  await said(gone, "Fixture: a conversation that goes.");
  // Written, changed, retired and made again: two incarnations, each with revisions; another key and the singleton beside it.
  await harness.commit(async (tx) => void ((await tx.doc(Own, "gone", null)).text = "Fixture: first words."), context);
  await harness.commit(async (tx) => void ((await tx.doc(Own, "gone", null)).text = "Fixture: changed words."), context);
  await harness.commit(async (tx) => {
    await tx.retireDoc(Own, "gone");
  }, context);
  await harness.commit(async (tx) => void ((await tx.doc(Own, "gone", null)).text = "Fixture: words made again."), context);
  await harness.commit(async (tx) => {
    (await tx.doc(Own, "stays", null)).text = "Fixture: kept words.";
    (await tx.doc(Alone)).text = "Fixture: alone.";
  }, context);
  // Loaded in the Session's cache, as a read leaves it.
  expect(await harness.snapshot(Own, "gone", context)).toEqual({ text: "Fixture: words made again." });
  expect(await harness.snapshot(Alone, context)).toEqual({ text: "Fixture: alone." });
  await harness.close(context);
  expect(rowsOf(file, "fixture.own", "gone").documents).toBe(2);
  harness = await opened(file);
  expect(await harness.snapshot(Own, "gone", context)).toEqual({ text: "Fixture: words made again." });

  const documents = [{ kind: "fixture.own", key: "gone" }, { kind: "fixture.alone" }];
  const planned = await harness.forget([gone.id], { plan: true, documents }, context);
  expect(planned).toMatchObject({ status: "planned", conversations: [gone.id], footprint: { conversations: 1 } });
  expect(planned.status === "planned" && planned.footprint.documents).toBeGreaterThanOrEqual(3);
  expect(await harness.snapshot(Own, "gone", context)).toEqual({ text: "Fixture: words made again." });

  expect(await harness.forget([gone.id], { documents }, context)).toMatchObject({ status: "forgotten", conversations: [gone.id] });
  expect(await harness.snapshot(Own, "gone", context)).toBeUndefined();
  expect(await harness.snapshot(Alone, context)).toBeUndefined();
  expect(await harness.snapshot(Own, "stays", context)).toEqual({ text: "Fixture: kept words." });
  expect(await harness.conversation(gone.id, context)).toBeUndefined();
  // The address takes a new record, which is all it holds.
  await harness.commit(async (tx) => void ((await tx.doc(Own, "gone", null)).text = "Fixture: afresh."), context);
  expect(await harness.snapshot(Own, "gone", context)).toEqual({ text: "Fixture: afresh." });
  await harness.close(context);
  expect(rowsOf(file, "fixture.own", "gone")).toEqual({ documents: 1, revisions: 1 });
  expect(rowsOf(file, "fixture.alone", "")).toEqual({ documents: 0, revisions: 0 });

  harness = await opened(file);
  try {
    expect(await harness.snapshot(Own, "gone", context)).toEqual({ text: "Fixture: afresh." });
    expect(await harness.snapshot(Alone, context)).toBeUndefined();
    expect(await harness.snapshot(Own, "stays", context)).toEqual({ text: "Fixture: kept words." });
    // Documents alone, with no conversation, go too.
    expect(await harness.forget([], { documents: [{ kind: "fixture.own", key: "stays" }] }, context)).toMatchObject({ status: "forgotten", conversations: [] });
    expect(await harness.snapshot(Own, "stays", context)).toBeUndefined();
  } finally {
    await harness.close(context);
  }
});
