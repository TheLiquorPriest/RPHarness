// A talk with an agent on the seat (build 2's design, §8 S8): the user's message runs the agent in
// its thread, its answer reaching the sink as it is written; a message while it works goes into its
// work at its next call; the next message goes on from the thread's work, after a restart too; each
// message is a run of the live view's and the trace's as a talk, and the thread a talk session that
// stays open. A talk in memory lasts for this harness. Every text is invented.
import { afterEach, expect, spyOn, test } from "bun:test";
import { rigModels } from "../../src/testing/rig";
import { anthropicStream, anthropicTurn } from "../model/support";
import { randomBytes } from "node:crypto";
import { renameSync } from "node:fs";
import { copyFile, rename, stat, unlink } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { observeWriter } from "../../src/durable/inventory";
import { localScope, inspectEarlierTalk, reserveEarlierTalk, type EarlierTalkCall } from "../../src";
import { rootKey } from "../../src/durable/sessions";
import { Seat } from "../../src/durable/seat";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { lastCut } from "../../src/sessions/forget";
import { createFolderHost, type FolderController, type FolderHost, type FolderEnrollment } from "../../src/hosts/folder";
import { Budget, delivery, Documents, effect, key, partition, snapshot } from "../../src/evidence/storage";
import type { Operation } from "../../src/evidence/operations";
import { EvidenceTransaction } from "../../src/evidence/transaction";
import { createStockEvidence } from "../../src/harness/stock-evidence";
import { evidenceTarget, stockProducer } from "../../src/harness/stock-producer";
import { artifactTarget } from "../../src/harness/authority-artifacts";
import { readUse, talkIndexUse, talkUse } from "../../src/harness/stock-reads";
import { chatSegment, keySegment } from "../../src/keys";
import { createHarness } from "../../src/harness";
import { AsyncLocalStorage } from "node:async_hooks";
import { artifactUnit } from "../../src/harness/stock-contract-tools";
import { definitionRef, hash } from "../../src/artifacts/declarations";
import { digest, same } from "../../src/harness/authority";
import { windowUnit } from "../../src/windows/checkpoint";
import type { ContractFacet, ProducerPort, WindowDirectoryEntry as Entry, WindowPlan } from "rp-harness/contract";
import type { AuthorityLease, AuthorityPort, AuthorityUse, DeliveryOutbox, DeliveryPacket, TrustedRunScope, FenceDecision, Receipt, Ref, RunScope, ToolAdmission, WorkRef } from "../../src/contract";
import { fauxAssistantMessage, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { stamp } from "../../src/durable/spent";
import { Seats } from "../../src/durable/seats";
import { isStoredSessionDoc, SESSION_DOC } from "../../src/durable/session-record";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { talkEntries } from "../../src/harness/talk";
import { beginTalk, noteRun, TalkIndex, talkReads } from "../../src/durable/talk-index";
import { CHAT, gate, type Stage, type StageOptions, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you answer the user about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

for (const fixed of [false, true]) for (const chat of [CHAT, undefined]) test(`earlier talk comparison requires the closed thread and its independent run links (${chat ?? "chatless"}${fixed ? ", fixed" : ""})`, async () => {
  const marker = "F-314159";
  const keeper = fixed ? KEEPER.replace("tools:", "given: [file:@global/notes/a.md]\ntools:") : KEEPER;
  const s = open = await stage({ durable: true, files: { ".agents/keeper.md": keeper, "notes/a.md": marker },
    answers: [{ pieces: [{ text: "A" }] }, { pieces: [{ text: "B" }] }] });
  const { user, session } = THREAD;
  const scope = { user, session, ...(chat ? { chat } : {}) };
  const { store, durable } = s.env;
  const path = await durable!.file(chat ? { user, chat } : { user, session });
  const old = join(s.dir, "earlier.sqlite");
  const sample = async () => {
    const { dev, ino, ctimeNs, mtimeNs, size } = await stat(path, { bigint: true });
    return { dev, ino, ctimeNs, mtimeNs, size };
  };
  const select = async () => {
    const { dev, ino } = await sample();
    return { user, session, chat, file: { dev, ino }, limits: { scan: 192, bytes: 524288 } };
  };
  // The host observed both events as they happened, independently of
  // any later reads from the thread's database.
  const accepts = (call: EarlierTalkCall) => {
    const records = s.trace.records.filter(r => r.run === call.run);
    const start = records.find(r => r.event.kind === "call_started")?.event;
    const ends = records.filter(r => r.event.kind === "call_ended");
    const end = ends[0];
    return ends.length === 1 && start?.kind === "call_started" && end?.event.kind === "call_ended" &&
      end.scope.user === user && end.scope.chat === chat && end.scope.session === session &&
      !end.event.cutShort && !end.event.error && same(call, {
        run: end.run, agent: end.agent?.id, definition: end.agent?.definition, call: end.event.call,
        connection: start.connection, model: end.event.model, stop: end.event.stop, usage: end.event.usage,
      });
  };
  const compare = (selection: Awaited<ReturnType<typeof select>>, signal = new AbortController().signal) =>
    inspectEarlierTalk(s.env, { current: () => selection, accepts }, signal);
  const first = new WatchedSink(), second = new WatchedSink();
  await s.harness.talk!(scope, "keeper", "  one\nline", first);
  expect(JSON.stringify(s.model.requests[0]!.messages).includes(marker)).toBe(fixed);
  expect(await compare(await select())).toBe("unavailable");
  await s.harness.close();
  const initial = await compare(await select());
  expect(initial).toMatchObject({ kind: "unverified", exchanges: [{ question: "  one\nline", answer: first.text }] });
  await copyFile(path, old);
  await s.restart(true);
  await s.harness.talk!(scope, "keeper", "two", second);
  const ordinary = (await s.harness.talks!.read(scope)).entries;
  await s.harness.close();
  const before = await sample();
  const selected = await select();
  const opened = spyOn(Seat, "open");
  const tasks = spyOn(SqliteStorage.prototype, "scanTasks");
  const commits = spyOn(SqliteStorage.prototype, "commit");
  try {
    const result = await compare(selected);
    if (initial === "unavailable" || result === "unavailable") throw new Error("unavailable");
    expect(result).toEqual({ kind: "unverified", observation: expect.stringMatching(/^[a-f0-9]{64}$/), exchanges: [
      { question: "  one\nline", answer: first.text }, { question: "two", answer: second.text },
    ] });
    expect(initial.observation).not.toBe(result.observation);
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(result.exchanges.flatMap(e => [e.question, e.answer])).toEqual(ordinary.map(e => e.kind === "tool" ? "" : e.text));
    const inspect = (verify: typeof accepts) => inspectEarlierTalk(s.env, { current: () => selected, accepts: verify }, new AbortController().signal);
    expect(await inspect(call => accepts({ ...call, definition: "other" }))).toBe("unavailable");
    expect(await inspect(call => accepts({ ...call, usage: { ...call.usage, output: call.usage.output + 1 } }))).toBe("unavailable");
    let checked = 0;
    expect(await inspect(call => ++checked === 1 && accepts(call))).toBe("unavailable");
    expect(checked).toBe(2);
    const moved = { ...selected };
    expect(await inspectEarlierTalk(s.env, { current: () => moved, accepts(call) {
      moved.session = "other";
      return accepts(call);
    } }, new AbortController().signal)).toBe("unavailable");
    expect(await compare({ ...selected, user: "other" })).toBe("unavailable");
    expect(await compare({ ...selected, session: "other" })).toBe("unavailable");
    expect(await compare({ ...selected, limits: { ...selected.limits, scan: 4 } })).toBe("unavailable");
    expect(await compare({ ...selected, limits: { ...selected.limits, bytes: 64 } })).toBe("unavailable");
    expect(await compare(selected, AbortSignal.abort())).toBe("unavailable");
    const read = store.get;
    let current = true;
    store.get = async (owner, key) => {
      const value = await read(owner, key);
      if (key.startsWith("usage/runs/")) current = false;
      return value;
    };
    try {
      expect(await inspectEarlierTalk(s.env, { current: () => current ? selected : undefined, accepts }, new AbortController().signal)).toBe("unavailable");
      expect(current).toBe(false);
    } finally { store.get = read; }
    const root = rootKey(chat, session);
    await store.set({ user }, root, "other");
    expect(await compare(selected)).toBe("unavailable");
    await store.set({ user }, root, session);
    const talk = `talks/${chatSegment(chat)}/${keySegment(session)}`;
    const record = await read({ user }, talk);
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("missing");
    await store.set({ user }, talk, { ...record, parked: null });
    expect(await compare(selected)).toBe("unavailable");
    await store.set({ user }, talk, record);
    const pending = `durable/runs/${chatSegment(chat)}/${chat ? "_" : keySegment(session)}`;
    await store.set({ user }, pending, [{}]);
    expect(await compare(selected)).toBe("unavailable");
    await store.delete({ user }, pending);
    const runs = await store.list({ user }, "usage/runs/");
    expect(runs).toHaveLength(2);
    const usage = await read({ user }, runs[0]!);
    await store.delete({ user }, runs[0]!);
    expect(await compare(selected)).toBe("unavailable");
    await store.set({ user }, runs[0]!, usage!);
    expect(await compare(selected)).toEqual(result);
    expect(await sample()).toEqual(before);
    for (const suffix of ["-wal", "-shm", "-journal"]) expect(await Bun.file(path + suffix).exists()).toBe(false);
    const displaced = join(s.dir, "moved.sqlite");
    expect(await inspect(call => {
      renameSync(path, displaced);
      return accepts(call);
    })).toBe("unavailable");
    await rename(displaced, path);
    const source = new DatabaseSync(pathToFileURL(path).href + "?mode=ro&immutable=1", { readOnly: true });
    let last, brief;
    try {
      brief = source.prepare(`SELECT b.id FROM entries b JOIN entries a ON a.id = b.id - 1
        WHERE json_extract(a.record, '$.kind') = 'pi.system' AND a.commit_seq = b.commit_seq AND
        json_type(b.record, '$.data.fixed') = 'true' AND instr(b.record, ?) > 0`).get(marker);
      last = source.prepare("SELECT id, record FROM entries WHERE json_extract(record, '$.kind') = 'pi.assistant' ORDER BY id DESC LIMIT 1").get();
    } finally { source.close(); }
    expect(!!brief).toBe(fixed);
    if (brief) {
      const change = (assignment: string, offset = 0) => {
        const db = new DatabaseSync(path);
        try { expect(db.prepare(`UPDATE entries SET ${assignment} WHERE id = ? + ?`).run(brief.id, offset).changes).toBe(1); }
        finally { db.close(); }
      };
      change("id = id + 1000, record = json_set(record, '$.id', id + 1000)");
      expect(await compare(selected)).toBe("unavailable");
      change("id = id - 1000, record = json_set(record, '$.id', id - 1000)", 1000);
      for (const [alter, restore] of [
        ["commit_seq = commit_seq + 1", "commit_seq = commit_seq - 1"],
        ["record = json_set(record, '$.kind', 'other')", "record = json_set(record, '$.kind', 'rph.input')"],
        ["record = json_set(record, '$.data', json_object('as', 'message'))", "record = json_set(record, '$.data', json_object('fixed', json('true')))"],
        ["record = json_set(record, '$.data.laid', json('true'))", "record = json_remove(record, '$.data.laid')"],
        ["record = json_set(record, '$.data.fixed', 1)", "record = json_set(record, '$.data.fixed', json('true'))"],
        ["record = json_set(record, '$.model[0].role', 'assistant')", "record = json_set(record, '$.model[0].role', 'user')"],
        ["record = json_set(record, '$.model[0].content', json_array(json_extract(record, '$.model[0].content')))",
          "record = json_set(record, '$.model[0].content', json_extract(record, '$.model[0].content[0]'))"],
        ["record = json_set(record, '$.model[0].frame', 1)", "record = json_remove(record, '$.model[0].frame')"],
        ["record = json_set(record, '$.edits', json_array())", "record = json_remove(record, '$.edits')"],
      ] as const) {
        change(alter);
        expect(await compare(selected)).toBe("unavailable");
        change(restore);
        expect(await compare(selected)).toMatchObject({ kind: "unverified", exchanges: result.exchanges });
      }
    }
    // Change only the last stored answer. Earlier pairs may not escape
    // when the remainder disagrees with the completed call or was hidden.
    if (!last || typeof last.record !== "string" || typeof last.id !== "number") throw new Error("missing");
    const { id } = last;
    const original = JSON.parse(last.record);
    const reply = original.model[0];
    const replace = (record: string) => {
      const db = new DatabaseSync(path);
      try { db.prepare("UPDATE entries SET record = ? WHERE id = ?").run(record, id); }
      finally { db.close(); }
    };
    for (const change of [
      { content: [{ type: "text", text: "C" }] },
      { content: [{ type: "thinking", thinking: "C" }, ...reply.content] },
      { content: [{ type: "toolCall" }, ...reply.content] },
      { content: [...reply.content, { type: "image" }] },
      { stopReason: "length" }, { stopReason: "aborted" }, { errorMessage: "C" },
    ]) {
      replace(JSON.stringify({ ...original, model: [{ ...reply, ...change }] }));
      expect(await compare(selected)).toBe("unavailable");
    }
    replace(last.record);
    expect(await compare(selected)).toMatchObject({ kind: "unverified", exchanges: result.exchanges });
    // Remove just the run-to-conversation join. The conversation key,
    // placement, host keys, turns, submissions and answers still agree.
    const db = new DatabaseSync(path);
    try {
      expect(db.prepare("DELETE FROM documents WHERE kind = 'rph.trace-run'").run().changes).toBe(2);
    } finally { db.close(); }
    expect(await compare(selected)).toBe("unavailable");
    // Even a freshly sampled location cannot make the previous cut agree
    // with the host's record of the second exchange.
    await rename(path, join(s.dir, "latest.sqlite"));
    await rename(old, path);
    expect(await compare(selected)).toBe("unavailable");
    expect(await compare(await select())).toBe("unavailable");
    expect(opened).not.toHaveBeenCalled();
    expect(tasks).not.toHaveBeenCalled();
    expect(commits).not.toHaveBeenCalled();
  } finally { opened.mockRestore(); tasks.mockRestore(); commits.mockRestore(); }
});

for (const chat of [CHAT, undefined]) test(`earlier talk comparison excludes serving writers until explicit release (${chat ?? "chatless"})`, async () => {
  const s = open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "A" }] }] });
  const { user, session } = THREAD;
  const scope = { user, session, ...(chat ? { chat } : {}) };
  await s.harness.talk!(scope, "keeper", "one", new WatchedSink());
  const port = s.env.durable!;
  const path = await port.file(chat ? { user, chat } : { user, session });
  const { dev, ino } = await stat(path, { bigint: true });
  const selection = { user, chat, session, file: { dev, ino }, limits: { scan: 192, bytes: 524288 } };
  let live = true, redirect = false;
  const env = { durable: { ...port, file: async (owner: Parameters<typeof port.file>[0]) =>
    redirect ? join(s.dir, "other.sqlite") : port.file(owner) } };
  const reserve = (signal = new AbortController().signal) =>
    reserveEarlierTalk(env, { current: () => live ? selection : undefined }, signal);
  expect(await reserve()).toBeUndefined();
  await s.harness.close();
  expect(await reserveEarlierTalk(env, { current: () => ({ ...selection, file: { dev, ino: ino + 1n } }) },
    new AbortController().signal)).toBeUndefined();
  const seats = new Seats(port, s.env.log, DEFAULT_SETTINGS.durable);
  const openWriter = () => seats.hold(chat ? { user, chat, session: "other" } : scope, seats.latest);
  try {
    const abort = new AbortController();
    const held = await reserve(abort.signal);
    if (!held) throw new Error("unavailable");
    try {
      expect(Object.keys(held).sort()).toEqual(["current", "recheck", "release"]);
      expect(await held.recheck()).toBe(true);
      await expect(openWriter()).rejects.toMatchObject({ code: "seat_held" });
      abort.abort();
      expect(held.current()).toBe(false);
      expect(await held.recheck()).toBe(false);
      await expect(openWriter()).rejects.toMatchObject({ code: "seat_held" });
      expect(await reserve()).toBeUndefined();
    } finally { held.release(); }
    const successor = await reserve();
    if (!successor) throw new Error("unavailable");
    try {
      held.release();
      expect(successor.current()).toBe(true);
      redirect = true;
      expect(await successor.recheck()).toBe(false);
      redirect = false;
      expect(successor.current()).toBe(false);
      await expect(openWriter()).rejects.toMatchObject({ code: "seat_held" });
    } finally { successor.release(); }
    const withdrawn = await reserve();
    if (!withdrawn) throw new Error("unavailable");
    try {
      live = false;
      expect(withdrawn.current()).toBe(false);
      live = true;
      expect(await withdrawn.recheck()).toBe(false);
      await expect(openWriter()).rejects.toMatchObject({ code: "seat_held" });
    } finally { withdrawn.release(); }
    const changed = await reserve();
    if (!changed) throw new Error("unavailable");
    try {
      await Bun.write(path + "-journal", "");
      expect(changed.current()).toBe(false);
      await unlink(path + "-journal");
      expect(await changed.recheck()).toBe(false);
    } finally { changed.release(); }
    const writer = await openWriter();
    try { expect(await reserve()).toBeUndefined(); }
    finally { await writer.letGo(); }
  } finally { await seats.close(); }
});

test("a talk runs the agent in its thread: its answer streams to the sink, a message while it works joins its work, and the next message goes on from the thread, after a restart too", async () => {
  let s: Stage;
  let steered: Promise<void> | undefined;
  const late = new WatchedSink();
  s = open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    modelAsked: async (asked) => {
      // While its first call is out, the user writes again.
      if (asked === 1) steered = s.harness.talk!(THREAD, "keeper", "Fixture: and the fog bell?", late);
    },
    answers: [
      { pieces: [{ text: "Checking the log." }, { call: "todo", args: { items: [{ text: "read the lamp log" }] } }] },
      { pieces: [{ text: "The lamp was lit at dusk; the fog bell rang twice." }] },
      { pieces: [{ text: "Yes, the keeper wrote it down." }] },
      { pieces: [{ text: "Three nights, all logged." }] },
    ],
  });
  expect(s.harness.talk).toBeDefined();

  const first = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit last night?", first);
  await steered;
  expect(first.text).toBe("Checking the log.The lamp was lit at dusk; the fog bell rang twice.");
  expect(first.finished).toHaveLength(1);
  expect(late.text).toBe("");
  // The second request carried the message written while the first call was out.
  expect(JSON.stringify(s.model.requests[1]!.messages)).toContain("Fixture: and the fog bell?");

  const second = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: did anyone see it?", second);
  expect(second.text).toBe("Yes, the keeper wrote it down.");
  const carried = JSON.stringify(s.model.requests[2]!.messages);
  expect(carried).toContain("Fixture: was the lamp lit last night?");
  expect(carried).toContain("The lamp was lit at dusk; the fog bell rang twice.");
  expect(carried).toContain("Fixture: did anyone see it?");

  // Each message was a run of its own, a talk's, in the live view and the trace.
  const runs = s.trace.records.filter((record) => record.event.kind === "run_started");
  expect(runs.map((record) => (record.event.kind === "run_started" ? record.event.run : undefined))).toEqual(["talk", "talk"]);
  expect(s.trace.of("run_ended").map(r => r.run)).toEqual(runs.map(r => r.run));
  const view = await s.harness.sessions.get(THREAD);
  expect(view).toMatchObject({ kind: "talk", state: "open", turns: 2 });

  // Started again, the thread goes on from its work.
  await s.restart(true);
  const third = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many nights?", third);
  expect(third.text).toBe("Three nights, all logged.");
  const after = JSON.stringify(s.model.requests[3]!.messages);
  expect(after).toContain("Fixture: was the lamp lit last night?");
  expect(after).toContain("Yes, the keeper wrote it down.");
  expect(after).toContain("Fixture: how many nights?");
  expect(s.trace.of("resumed").filter((r) => "run" in r.event && r.event.run === "talk")).toEqual([]);

  {
    const scope = localScope(s.env.id, THREAD);
    const talks = s.harness.talks!;
    expect(await talks.backfill!({ ...scope, generation: "other" })).toBe("forbidden");
    expect(await talks.backfill!(scope)).toBe("ready");
    expect(await talks.head!(scope)).toMatchObject({ indexState: "ready" });
    expect((await talks.heads!(scope.user, { chat: scope.chat ?? null, scope }, {})).items).toHaveLength(1);
    const firstPage = await talks.page!(scope, { limit: 1 });
    expect(firstPage.more).toBe(true);
    const entry = firstPage.items[0]!;
    expect((await talks.entryRange!(scope, entry.id, "text", entry.revision, 0, 40)).text).toBe(third.text);
    expect((await s.harness.evidence!.range(scope, entry.detail, "text", { from: 0, to: 40 })).text).toBe(third.text);
    const target = { scope, run: runs[1]!.run, generation: scope.generation };
    const watches = s.harness.watches!;
    expect((await watches.runHeads!(scope, target.run, {})).items[0]?.state).toBe("ended");
    const records = await watches.tracePage!(target, {});
    const ended = records.items.find(row => row.kind === "call_ended")!;
    expect((await watches.streamRange!(target, ended.agent!.id, ended.call!, ended.attempt!, "text", 0, 80)).text).toBe(second.text);
  }
  const viewAtClose = (await s.harness.talks!.get(THREAD))!;
  const ordinary = await s.harness.talks!.read(THREAD);
  await s.harness.close();
  const seats = new Seats(s.env.durable, s.env.log, DEFAULT_SETTINGS.durable);
  const scope = { ...THREAD, host: "fixture", principal: USER, generation: "g", path: { space: "fixture", branch: "b", epoch: "e" },
    grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const limits = { scan: 3, bytes: 8192, rows: 10, chunk: 8, preview: 4 };
  const held = await seats.hold(THREAD, seats.latest);
  try {
    const seat = held.seat;
    const id = (await seat.find("talk:talk-1:keeper", seat.own))!;
    await seat.harness.commit(tx => beginTalk(tx, scope, viewAtClose, limits), seat.own);
    let issued: string | undefined;
    const index = new TalkIndex(seat, scope, id, "keeper", {
      scope: () => scope, limits: () => limits, writable: () => true,
      invocation: (_scope, conversation, assistant, call) => {
        const identity = JSON.stringify([conversation, assistant, call]);
        if (!issued) { issued = identity; return null; }
        return issued === identity ? "proof" : null;
      },
    }, talkEntries);
    await index.follow()();
    const reads = talkReads({ allowed: () => true, hold: () => seats.hold(THREAD, seats.latest), limits: () => limits,
      signingKey: crypto.getRandomValues(new Uint8Array(32)) }, () => "unknown");
    const entries = [];
    let cursor: string | undefined;
    do {
      const page = await reads.page(scope, { cursor });
      entries.push(...page.items);
      cursor = page.next;
    } while (cursor);
    expect(entries.map(entry => entry.id)).toEqual(ordinary.entries.map(entry => "keeper:" + entry.id));
    const tool = entries.find(entry => entry.role === "tool")!;
    expect(tool).toMatchObject({ state: "completed", role: "tool", tool: "todo", invocation: "proof" });
    expect(tool.result).not.toBeNull();
    expect((await reads.entryRange(scope, tool.id, "arguments", tool.revision, 0, 8)).text).toContain("items");
    expect(entries.filter(entry => entry.role === "user")).toHaveLength(4);
    expect(entries.some(entry => entry.placement === "steer")).toBe(true);
  } finally {
    held.release();
    await seats.close();
  }
});

test("bounded talk replay tracks each conversation independently and leaves a stable cut on an idle sweep", async () => {
  const s = open = await stage({ durable: false, answers: [] });
  const seats = new Seats(undefined, s.env.log, DEFAULT_SETTINGS.durable);
  const scope = { ...THREAD, host: "fixture", principal: USER, generation: "g", path: { space: "fixture", branch: "b", epoch: "e" },
    grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const view = { agent: "a", session: THREAD.session, chat: CHAT, opened: 1, last: 5, first: "one", state: "open" as const };
  const limits = { scan: 1, rows: 10, bytes: 8192, chunk: 8, preview: 4 };
  const writer = { scope: () => scope, writable: () => true, limits: () => limits };
  const reads = talkReads({ allowed: () => true, hold: () => seats.hold(THREAD, seats.latest), limits: () => ({ ...limits, scan: 10 }),
    signingKey: crypto.getRandomValues(new Uint8Array(32)) }, () => "active");
  const held = await seats.hold(THREAD, seats.latest);
  try {
    const { seat } = held;
    const a = await seat.conversation("talk:talk-1:a", seat.own);
    const b = await seat.conversation("talk:talk-1:b", seat.own);
    const run = { run: "r", generation: "g", high: 1, rev: "1" };
    const answer = fauxAssistantMessage([fauxThinking("inner"), fauxToolCall("todo", {}, { id: "first" }),
      fauxToolCall("todo", {}, { id: "second" })], { timestamp: 1 });
    stamp(answer, 5, { run: "r", agent: { id: "b", definition: "b" }, call: 1, connection: "c", model: "m" });
    await seat.harness.commit(async tx => {
      await beginTalk(tx, scope, view, limits, "r", ["a", "b"], "b");
      await noteRun(tx, scope, { ...run, state: "active" });
      await tx.appendEntry(a, { kind: "rph.input", model: [{ role: "user", content: "one", timestamp: 5 }] });
      await tx.appendEntry(b, { kind: "rph.input", model: [{ role: "user", content: "two", timestamp: 5 }] });
      await tx.appendEntry(b, { kind: "pi.assistant", model: [answer] });
    }, seat.own);
    const first = new TalkIndex(seat, scope, a, "a", writer, talkEntries);
    const second = new TalkIndex(seat, scope, b, "b", writer, talkEntries);
    await expect(first.batch(AbortSignal.abort())).rejects.toThrow();
    expect(await first.batch()).toBe(false);
    expect(await reads.head(scope)).toMatchObject({ indexState: "indexing" });
    expect((await reads.page(scope, {})).unavailable).toBe("indexing");
    for (let i = 0; i < 3; i++) expect(await second.batch()).toBe(true);
    expect(await second.batch()).toBe(false);
    const cut = await reads.head(scope);
    const catalog = await reads.heads(USER, { scope, chat: CHAT }, {});
    expect(cut).toMatchObject({ indexState: "ready", stoppable: { run: "r", generation: "g" } });
    const before = await reads.page(scope, {});
    expect(before.items.map(item => item.state)).toEqual(["interrupted", "completed", "completed", "pending", "pending"]);
    const thinking = before.items[2]!;
    expect(thinking).toMatchObject({ role: "agent", agent: { id: "b" }, truncated: { thinking: 5 } });
    expect((await reads.entryRange(scope, thinking.id, "thinking", thinking.revision, 0, 5)).text).toBe("inner");
    expect((await reads.entryRange(scope, thinking.id, "thinking", "", 0, 5)).unavailable).toBe("forbidden");
    expect(await second.batch()).toBe(false);
    await seat.harness.commit(tx => beginTalk(tx, scope, view, limits, "r", ["a", "b"], "b"), seat.own);
    expect(await reads.head(scope)).toEqual(cut);
    expect(await reads.heads(USER, { scope, chat: CHAT }, {})).toEqual(catalog);
    await seat.harness.commit(tx => noteRun(tx, scope, { ...run, state: "ended" }), seat.own);
    const ended = (await reads.page(scope, {})).items;
    expect(ended[0]).toMatchObject({ placement: "unanswered" });
    expect(ended.slice(3)).toMatchObject([{ call: "first", invocation: null, result: null, state: "unknown" },
      { call: "second", invocation: null, result: null, state: "unknown" }]);
    await seat.harness.commit(async tx => {
      await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage([], { stopReason: "aborted", timestamp: 6 })] });
    }, seat.own);
    await first.follow()();
    expect((await reads.page(scope, {})).items[0]?.placement).toBe("unanswered");
    await seat.harness.commit(async tx => {
      await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage("reply", { timestamp: 7 })] });
    }, seat.own);
    await first.follow()();
    expect((await reads.page(scope, {})).items[0]?.state).toBe("completed");
    await seat.harness.commit(async tx => {
      await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage([fauxToolCall("todo", { body: "x".repeat(10000) })])] });
    }, seat.own);
    expect(await first.batch()).toBe(false);
    expect((await reads.page(scope, {})).unavailable).toBe("overloaded");
    limits.bytes = 16384;
    limits.chunk = 1024;
    await first.follow()();
    expect((await reads.page(scope, {})).items.at(-1)).toMatchObject({ role: "tool", state: "unknown", invocation: null });
    await seat.harness.commit(async tx => { await tx.appendEntry(a, { kind: "rph.view", data: { placed: ["old"] } }); }, seat.own);
    await first.follow()();
    expect((await reads.page(scope, {})).unavailable).toBe("unknown");
    // Both members see the same Pi entry through the fork. Visit the
    // second member first and split the shared position across pages.
    const forked = { ...scope, session: "forked" };
    const shared = await seat.conversation("talk:forked:a", seat.own);
    const input = await seat.harness.commit(tx => tx.appendEntry(shared,
      { kind: "rph.input", model: [{ role: "user", content: "one", timestamp: 3 }] }), seat.own);
    const branch = await seat.harness.commit(async tx => {
      await beginTalk(tx, forked, { ...view, session: forked.session }, limits, undefined, ["a", "b"]);
      return tx.forkConversation(shared, input.id, { ownership: { kind: "ownerless" } });
    }, seat.own);
    await new TalkIndex(seat, forked, branch.id, "b", writer, talkEntries).follow()();
    await new TalkIndex(seat, forked, shared, "a", writer, talkEntries).follow()();
    const tie = await reads.page(forked, { limit: 1 });
    expect(tie.items[0]?.id).toBe("a:" + input.id + ".0");
    expect((await reads.page(forked, { limit: 1, cursor: tie.next })).items[0]?.id).toBe("b:" + input.id + ".0");
  } finally {
    held.release();
    await seats.close();
  }
});

test("a host with no place for databases can read talks on its memory seat", async () => {
  const s = (open = await stage({ durable: false, answers: [] }));
  expect(await s.harness.talks!.list(THREAD.user, { chat: THREAD.chat })).toEqual({ talks: [] });
});

async function protectedTalk(answers: StageOptions["answers"], fetch?: StageOptions["fetch"],
  paired?: { install(host: FolderHost): void; files: Record<string, string> }) {
  let controller!: FolderController;
  let host: FolderHost | undefined;
  let production: ReturnType<typeof createHarness> | undefined;
  const s = open = await stage({ durable: true, fetch, files: { "Ledger.md": "Amber", ".agents/keeper.md": fetch ? KEEPER.replace("[todo]", "[tool_search, tool_use]") : KEEPER, ...paired?.files }, around: env => host ?? env,
    answers });
  const space = "shelf";
  const generation = "g1";
  const { session, user, chat } = THREAD;
  const pin = { current: true };
  const seen: string[][] = [];
  const key = randomBytes(32);
  const reopen = async (observer?: AuthorityPort["seat"]) => {
    const previous = host;
    const active = host = await createFolderHost({ dir: s.dir, clock: s.clock, user, durable: true, authority: {
      key, connect(value) { controller = value; },
      registry: () => paired ? { rev: "one", actions: ["record"], roles: ["editor"], predicates: ["beatCount"] } :
        { rev: "one", actions: [], roles: [], predicates: [] },
      limits: () => ({ rows: 30, bytes: 65536, scan: paired ? 192 : 64, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 65536,
        pieces: 8, observers: 4, graph: 20, inputBytes: 2048, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 }),
      async hold() { return { current: () => pin.current, release() {} }; },
      async inventory(_, files) { seen.push([...files]); return { current: () => pin.current, release() {} }; },
    } });
    if (observer) active.authority!.seat = observer;
    paired?.install(active);
    try {
      await (production ?? s.harness).close();
      return production = createHarness(active, fetch ? { fetch } : { models: {
        agentModel: async () => s.model.agentModel("off"), models: () => rigModels([s.model]), ended() {},
      } });
    } finally { await previous?.close(); }
  };
  const expires = s.clock.now() + 100000;
  const input = (grant: string, access: FolderEnrollment["access"]): FolderEnrollment => ({
    user, chat, session, root: session, space, principal: "owner", generation, grant, revision: "r1", expires,
    checkpoint: "step", origin: { assignment: "thread", attempt: "first" },
    workflows: [], files: [], access,
  });
  return { s, space, generation, input, reopen, pin, seen, get active() { return host!; },
    enroll: (input: FolderEnrollment) => controller.enroll(input),
    sender(input: FolderEnrollment) {
      const enrolled: import("../../src/hosts/folder/authority-producer").FolderProducerEnrollment = {
        ...input, origin: { assignment: "thread", attempt: "first", session: input.session, talk: input.session, run: input.run },
        producer: { session: input.session, role: "lead", withdrawn: [], parts: [], reads: [] },
      };
      return controller.enroll(enrolled);
    },
    async close() {
      try { await (production ?? s.harness).close(); } finally { await host?.close(); }
    },
  };
}

function threadAccess(fixture: Awaited<ReturnType<typeof protectedTalk>>, chat: string | undefined) {
  const { generation, space, enroll } = fixture;
  const { user, session } = THREAD;
  const where = { user, chat, session };
  const input = (grant: string, access: FolderEnrollment["access"], id = session): FolderEnrollment =>
    ({ ...fixture.input(grant, access), chat, turn: undefined, session: id, root: id });
  const shelf = chat ? session : "catalog";
  const catalog = () => enroll(input("shelf", readUse(space, "talk-head", shelf, generation), shelf));
  const withCatalog = async <T>(call: () => Promise<T>) => {
    if (chat) return call();
    const port = fixture.active.authority!;
    const acquire = port.acquire.bind(port);
    return (await catalog()).run(async () => {
      const held = (await acquire())!;
      port.acquire = async () => {
        const source = await acquire();
        if (!source) return;
        return { ...source, catalog: { scope: held.scope, root: held.root, store: held.store },
          current: () => held.current() && source.current() };
      };
      try { return await call(); }
      finally { port.acquire = acquire; held.release(); }
    });
  };
  return { where, input, shelf, catalog, withCatalog };
}

for (const chat of [CHAT, undefined]) test(`an owner rebuilds old ${chat ? "chat" : "chatless"} history in placement order across restarts`, async () => {
  const f = await protectedTalk([]);
  const { s, generation, space } = f;
  const { where, input, shelf, withCatalog } = threadAccess(f, chat);
  const { user, session } = where;
  const observers = new Map<string, Awaited<ReturnType<typeof observeWriter>>>();
  try {
    await s.env.store.update({ user }, `talks/${chatSegment(chat)}/${keySegment(session)}`, () => ({
      agent: "keeper", agents: ["keeper", "second"], opened: 1, last: 90, state: "open", first: "one",
    }));
    const seats = new Seats(s.env.durable, s.env.log, DEFAULT_SETTINGS.durable);
    try {
      if (!chat) await (await seats.hold({ user, session: shelf }, seats.latest)).letGo();
      const held = await seats.hold(where, seats.latest);
      try {
        const { seat } = held;
        const prefix = chat ? "talk:" + session + ":" : "talk:";
        const a = await seat.conversation(prefix + "keeper", seat.own);
        const b = await seat.conversation(prefix + "second", seat.own);
        await seat.harness.commit(async tx => {
          await tx.appendEntry(a, { kind: "rph.input", model: [{ role: "user", content: "one", timestamp: 90 }] });
          await tx.appendEntry(a, { kind: "rph.queued", data: { id: "q", as: "steer",
            message: { role: "user", content: "two", timestamp: 90 } } });
          await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage("A", { timestamp: 1 })] });
          await tx.appendEntry(b, { kind: "rph.input", model: [{ role: "user", content: "three", timestamp: 90 }] });
          await tx.appendEntry(a, { kind: "rph.view", data: { placed: ["q"] } });
          await tx.appendEntry(b, { kind: "pi.assistant", model: [fauxAssistantMessage("B", { timestamp: 1 })] });
          for (let i = 0; i < 64; i++) await tx.appendEntry(a, { kind: "rph.view", data: { placed: ["q"] } });
          await tx.appendEntry(a, { kind: "pi.assistant", model: [fauxAssistantMessage("C", { timestamp: 2 })] });
          await tx.appendEntry(a, { kind: "rph.queued", data: { id: "p", as: "message",
            message: { role: "user", content: "four", timestamp: 80 } } });
          await tx.appendEntry(a, { kind: "rph.passed", data: { ids: ["p"], size: 10, room: 1 } });
        }, seat.own);
        await seat.give(b, { role: "user", content: "five", timestamp: 3 }, seat.own);
      } finally { await held.letGo(); }
    } finally { await seats.close(); }
    const ordinary = await s.harness.talks!.read(where);
    const order = ["one", "A", "three", "two", "B", "C", "four", "five"];
    expect(ordinary.entries.map(row => row.kind !== "tool" && row.text)).toEqual(order);
    let h = await f.reopen(owner => observers.get(owner.session)?.writer);
    const enroll = () => f.enroll(input("build", talkIndexUse(space, session, generation)));
    let owner = await enroll();
    const disk = f.active.durable!;
    for (const ticket of chat ? [owner] : [owner, await threadAccess(f, chat).catalog()]) {
      const { scope, store } = ticket;
      const file = await disk.file(chat ? { user, chat } : { user, session: scope.session });
      const { dev, ino } = await stat(file, { bigint: true });
      const enrollment = { scope, store, chat, session: scope.session, file: { dev, ino }, writer: "original", history: [], barred: true };
      observers.set(scope.session, await observeWriter(disk, { current: () => enrollment, original: () => undefined },
        new AbortController().signal));
    }
    const port = f.active.authority!;
    const acquire = port.acquire.bind(port);
    port.acquire = async () => {
      const lease = await acquire();
      if (!lease) return;
      const observed = observers.get(lease.scope.session)!;
      return { ...lease, current: () => observed.writer.current()?.store === lease.store && lease.current() };
    };
    const batch = (signal?: AbortSignal) => withCatalog(() => owner.run(scope => h.talks!.backfill!(scope, signal)));
    const read = () => f.enroll(input("page", readUse(space, "talk-page", session, generation)));
    let page = await read();
    const fetch = (cursor?: string) => page.run(scope => h.talks!.page!(scope, { limit: 2, cursor }));
    const tasks = spyOn(SqliteStorage.prototype, "scanTasks");
    const rows = spyOn(SqliteStorage.prototype, "scanEntries");
    const writes = spyOn(SqliteStorage.prototype, "commit");
    try {
      expect(await page.run(scope => h.talks!.backfill!(scope))).toBe("forbidden");
      if (!chat) expect(await owner.run(scope => h.talks!.backfill!(scope))).toBe("forbidden");
      expect(await batch(AbortSignal.abort())).toBe("cancelled");
      expect(await fetch()).toMatchObject({ unavailable: "unknown", items: [] });
      expect([tasks.mock.calls.length, rows.mock.calls.length, writes.mock.calls.length]).toEqual([0, 0, 0]);
      expect(await batch()).toBe("indexing");
      expect(rows.mock.calls.length).toBe(64);
      expect(await fetch()).toMatchObject({ unavailable: "indexing", items: [] });
      observers.get(session)!.close();
      expect(await batch()).toBe("forbidden");
    } finally { tasks.mockRestore(); rows.mockRestore(); writes.mockRestore(); }
    h = await f.reopen();
    owner = await enroll();
    if (chat) {
      const other = await f.enroll({ ...input("other-owner", talkIndexUse(space, session, generation)), principal: "other" });
      expect(await other.run(scope => h.talks!.backfill!(scope))).toBe("unavailable");
    }
    expect(await batch()).toBe("indexing");
    expect(await batch()).toBe("ready");
    const head = await f.enroll(input("head", readUse(space, "talk-head", session, generation)));
    const status = await head.run(scope => h.talks!.head!(scope));
    expect(status).toMatchObject({ indexState: "ready" });
    expect(status).not.toHaveProperty("latestRun");
    expect(status).not.toHaveProperty("stoppable");
    page = await read();
    const end = await fetch();
    expect(end.items).toMatchObject([{ placement: "tooLarge" }, { placement: "queued" }]);
    expect(end.next).toBeDefined();
    expect((await fetch(end.next + "x")).unavailable).toBe("stale");
    const otherPage = await f.enroll(input("other-page", readUse(space, "talk-page", session, generation)));
    expect((await otherPage.run(scope => h.talks!.page!(scope, { limit: 2, cursor: end.next }))).unavailable).toBe("stale");
    h = await f.reopen();
    page = await read();
    let cursor = end.next;
    const all = [...end.items];
    for (let i = 0; i < 3; i++) {
      const more = await fetch(cursor);
      expect(more.items).toHaveLength(2);
      all.unshift(...more.items);
      cursor = more.next;
    }
    expect(cursor).toBeUndefined();
    expect(all.map(row => row.id)).toEqual(ordinary.entries.map(row => row.id));
    expect(all.map(row => row.excerpt)).toEqual(order);
    expect(all[3]).toMatchObject({ placement: "steer", state: "completed" });
    expect(s.model.requests).toHaveLength(0);
  } finally {
    for (const observer of observers.values()) observer.close();
    await f.close();
  }
});

test("a stored thread record cannot create a history store or adopt unrelated content", async () => {
  const f = await protectedTalk([]);
  const { session, user } = THREAD;
  try {
    const h = await f.reopen();
    const file = await f.active.durable!.file({ user, chat: CHAT });
    const owner = await f.enroll(f.input("build", talkIndexUse(f.space, session, f.generation)));
    const batch = () => owner.run(scope => h.talks!.backfill!(scope));
    expect(await batch()).toBe("unknown");
    await f.active.store.update({ user }, `talks/${chatSegment(CHAT)}/${keySegment(session)}`, () => ({
      agent: "keeper", agents: ["keeper"], opened: 1, last: 2, state: "open", first: "one",
    }));
    expect(await batch()).toBe("unavailable");
    expect(await Bun.file(file).exists()).toBe(false);
    await Bun.write(file, "other");
    expect(await batch()).toBe("unavailable");
    expect(await Bun.file(file).text()).toBe("other");
    expect(f.s.model.requests).toHaveLength(0);
  } finally { await f.close(); }
});

test("a signed continuation of an unindexed talk leaves catch-up to its owner and keeps older pages at their cut", async () => {
  const f = await protectedTalk(["A", "B", "C"].map(text => ({ pieces: [{ text }] })));
  const { session } = THREAD;
  const { space, generation } = f;
  const { input, where } = threadAccess(f, CHAT);
  try {
    await f.s.harness.talk!(where, "keeper", "one", new WatchedSink());
    const old = await f.s.harness.talks!.read(where);
    const h = await f.reopen();
    const send = async (run: string, message: string) => {
      const ticket = await f.sender({ ...input(run, talkUse(space, session, run, "keeper", message)), run,
        agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
      await ticket.run(() => h.talk!(where, "keeper", message, new WatchedSink()));
    };
    await send("next", "two");
    const view = await h.talks!.get(where);
    expect(view).toBeDefined();
    expect((await h.talks!.list(where.user, { chat: CHAT })).talks).toContainEqual(view!);
    expect((await h.talks!.read(where)).entries.length).toBeGreaterThan(old.entries.length);
    const page = await f.enroll(input("page", readUse(space, "talk-page", session, generation)));
    const read = (cursor?: string) => page.run(scope => h.talks!.page!(scope, { limit: 2, cursor }));
    expect(await read()).toMatchObject({ items: [], unavailable: "indexing" });
    const build = await f.enroll(input("build", talkIndexUse(space, session, generation)));
    const cancel = new AbortController();
    const original = SqliteStorage.prototype.scanEntries;
    const spy = spyOn(SqliteStorage.prototype, "scanEntries").mockImplementation(async function (this: SqliteStorage, ...args) {
      const result = await original.apply(this, args);
      cancel.abort();
      return result;
    });
    try {
      expect(await build.run(scope => h.talks!.backfill!(scope, cancel.signal))).toBe("cancelled");
    } finally { spy.mockRestore(); }
    expect(await read()).toMatchObject({ items: [], unavailable: "indexing" });
    expect(await build.run(scope => h.talks!.backfill!(scope))).toBe("ready");
    const recent = await read();
    expect(recent.items.map(row => row.excerpt)).toEqual(["two", "B"]);
    expect(recent.next).toBeDefined();
    await send("last", "three");
    expect((await read()).items.map(row => row.excerpt)).toEqual(["three", "C"]);
    const prior = await read(recent.next);
    expect(prior.asOf).toBe(recent.asOf);
    expect(prior.items.map(row => row.id)).toEqual(old.entries.map(row => "keeper:" + row.id));
    expect(prior.items.map(row => row.excerpt)).toEqual(["one", "A"]);
  } finally { await f.close(); }
});

for (const chat of [CHAT, undefined]) test(`an enrolled ${chat ? "chat" : "chatless"} Close owns one head and leaves its reply running`, async () => {
  const wait = gate();
  let revoke: (() => Promise<void>) | undefined;
  let effects = 0;
  let interruptAt = 0;
  const fixture = await protectedTalk([
    { pieces: [{ text: "Amber" }, { hold: wait }, { text: " light" }] }, { pieces: [{ text: "Green" }] },
    ...(!chat ? [{ pieces: [{ text: "Blue" }] }] : []),
  ], undefined, { files: {}, install(host) {
    const owner = host.owner!;
    const authorize = owner.authorize.bind(owner);
    owner.authorize = async (candidate, phase) => {
      const ok = await authorize(candidate, phase);
      if (phase === "effect") {
        effects++;
        if (effects === interruptAt) throw new Error("interrupted");
        await revoke?.();
      }
      return ok;
    };
  } });
  const { generation, space, reopen, enroll } = fixture;
  const { user, session } = THREAD;
  const { where, input, shelf, catalog, withCatalog } = threadAccess(fixture, chat);
  let h = await reopen();
  const send = async (run: string, message: string, sink: WatchedSink) => {
    const sender = await fixture.sender({ ...input(run, talkUse(space, session, run, "keeper", message)), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    return withCatalog(() => sender.run(() => h.talk!(where, "keeper", message, sink)));
  };
  const head = async () => {
    const read = await enroll(input("head", readUse(space, "talk-head", session, generation)));
    const result = await read.run(scope => h.talks!.head!(scope));
    if ("unavailable" in result) throw new Error(result.unavailable);
    return result;
  };
  const listed = async (state: "open" | "closed") => {
    const { scope: selected } = await catalog();
    const read = await enroll(input("list", readUse(space, "talk-heads", selected.path.branch, selected.path.epoch), shelf));
    const page = await read.run(scope => h.talks!.heads!(user, { scope, chat: chat ?? null }, { limit: 1 }));
    expect(page.items.map(row => row.view)).toMatchObject([{ session, state }]);
    if (chat) {
      expect(await h.sessions.get({ user, chat, session })).toMatchObject({ kind: "talk", state, ...(state === "closed" && { by: "user" }) });
      expect((await h.sessions.list(user, chat)).sessions.find(row => row.id === session)).toMatchObject({ state });
    }
  };
  const inspect = async (closed: boolean, count = 1) => {
    await h.close();
    const seats = new Seats(fixture.active.durable, fixture.active.log, DEFAULT_SETTINGS.durable);
    const held = await seats.hold(where, seats.latest);
    try {
      const { seat } = held;
      const doc = await seat.harness.snapshot(SESSION_DOC, session, seat.own);
      if (!isStoredSessionDoc(doc)) throw new Error("session");
      expect(doc.closings).toHaveLength(count);
      expect(doc.closings.every(c => c.by === "user")).toBe(true);
      expect(doc.closings.filter(c => !doc.reopened[c.id])).toHaveLength(closed ? 1 : 0);
    } finally { await held.letGo(); await seats.close(true); }
  };
  const press = async (op: string, rev: string, principal = "owner") => {
    const target = { id: session, generation, rev, run: null };
    const grant = await enroll({ ...input(op + principal, { kind: "command", action: "closeTalk", op,
      target: { space, kind: "talk", id: session, rev, digest: rev } }), principal });
    const control = { op, expectedRev: rev, epoch: grant.scope.path.epoch, attempt: grant.scope.path.attempt! };
    const variant = { kind: "closeTalk" as const, target };
    const enter = <T>(call: (scope: typeof grant.scope & { intent: Ref }) => Promise<T>) =>
      withCatalog(() => grant.press(variant, control, c => call({ ...grant.scope, intent: c.scope.intent })));
    return {
      grant,
      submit: () => enter(scope => h.talks!.closeThread!(scope, control, target)),
      recover: () => enter(scope => h.talks!.closeReceipt!(scope, op)),
      async denied() {
        await enter(async scope => {
          await expect(h.talks!.closeThread!({ ...scope, user: "other" }, control, target)).rejects.toThrow("forbidden");
          await expect(h.talks!.closeThread!(scope, control, { ...target, generation: "other" })).rejects.toThrow("forbidden");
          await expect(h.talks!.closeThread!(scope, { ...control, op: "other" }, target)).rejects.toThrow("forbidden");
          await expect(h.talks!.closeReceipt!(scope, "other")).rejects.toThrow("forbidden");
          // @ts-expect-error owner Close is never a live command, including at runtime
          await expect(h.live.command!(scope, control, variant)).rejects.toThrow("live_variant");
        });
      },
    };
  };
  const sink = new WatchedSink();
  const work = send("first", "Lantern", sink);
  try {
    await Promise.race([sink.until(() => sink.text === "Amber"), work.then(() => { throw new Error("no reply"); })]);
    await expect(h.talks!.close(where)).rejects.toThrow("forbidden");
    const first = await head();
    expect(first.view).toMatchObject({ state: "open", run: "first" });
    const original = await press("close", first.rev);
    await original.denied();
    expect(await original.recover()).toBeUndefined();
    const withdrawn = await press("withdrawn", first.rev);
    revoke = () => withdrawn.grant.revoke();
    await expect(withdrawn.submit()).rejects.toThrow("forbidden");
    revoke = undefined;
    await expect(withdrawn.recover()).rejects.toThrow("forbidden");
    const switched = await press("switched", first.rev);
    const port = fixture.active.authority!;
    const acquire = port.acquire.bind(port);
    port.acquire = async () => {
      const lease = await acquire();
      return lease && lease.use.kind === "command" ? { ...lease, store: "another" } : lease;
    };
    try { expect((await switched.submit()).state).toBe("refused"); }
    finally { port.acquire = acquire; }
    expect((await head()).view.state).toBe("open");
    await expect(original.submit().then(() => { throw new Error("lost"); })).rejects.toThrow("lost");
    const receipt = await original.recover();
    if (!receipt) throw new Error("missing receipt");
    expect(receipt).toMatchObject({ requested: "closeTalk", op: "close", target: session, generation,
      state: "effective", observed: first.rev, affected: [session] });
    const calls = effects;
    expect(await original.submit()).toEqual(receipt);
    expect(effects).toBe(calls);
    const other = await press("close", first.rev, "other");
    if (chat) expect(await other.recover()).toBeUndefined();
    else await expect(other.recover()).rejects.toThrow("forbidden");
    expect((await head()).view).toMatchObject({ state: "closed", run: "first" });
    wait.open();
    await work;
    expect(sink.text).toBe("Amber light");
    await listed("closed");
    await inspect(true);
    h = await reopen();
    const again = await press("close", first.rev);
    expect(await again.recover()).toEqual(receipt);
    await listed("closed");
    const latest = new WatchedSink();
    await send("second", "Beacon", latest);
    expect(latest.text).toBe("Green");
    const second = await head();
    expect(second.view.state).toBe("open");
    expect(await again.submit()).toEqual(receipt);
    const stale = await press("stale", first.rev);
    expect(await stale.submit()).toMatchObject({ state: "refused", reason: "stale" });
    expect((await head()).rev).toBe(second.rev);
    await listed("open");
    const read = await enroll(input("entries", readUse(space, "talk-page", session, generation)));
    const page = await read.run(scope => h.talks!.page!(scope, { limit: 1 }));
    expect(page).toMatchObject({ more: true, items: [{ role: "agent", excerpt: "Green" }] });
    await again.grant.revoke();
    await expect(again.recover()).rejects.toThrow("forbidden");
    if (!chat) {
      // Cut the second store before it publishes. A later message has
      // already reopened by the time the original projection is retried.
      const interrupted = await press("cut", second.rev);
      interruptAt = effects + 2;
      await expect(interrupted.submit()).rejects.toThrow("interrupted");
      expect(await interrupted.recover()).toMatchObject({ state: "pending", observed: second.rev });
      expect((await head()).view.state).toBe("closed");
      await inspect(true, 2);
      h = await reopen();
      const pending = await press("cut", second.rev);
      expect(await pending.recover()).toMatchObject({ state: "pending" });
      const after = new WatchedSink();
      await send("third", "Pier", after);
      expect(after.text).toBe("Blue");
      const newest = await head();
      expect(await pending.submit()).toMatchObject({ state: "effective", observed: second.rev });
      expect(await pending.recover()).toMatchObject({ state: "effective" });
      expect(await head()).toEqual(newest);
      await listed("open");
    }
    await inspect(false, chat ? 1 : 2);
  } finally {
    wait.open();
    await work.catch(() => {});
    await fixture.close();
  }
});

test("an existing generation stays parked through an unknown writer and a replacement hold", async () => {
  const fixture = await protectedTalk([{ pieces: [{ hold: gate() }] }, { pieces: [{ text: "Green" }] }]);
  const { s, space, input, reopen } = fixture;
  const parked = s.harness.talk!(THREAD, "keeper", "Lantern", new WatchedSink());
  await s.trace.seen(r => r.event.kind === "call_started");
  let authority: "owned" | "held" | "unknown" = "unknown";
  let armed = Promise.withResolvers<void>();
  let until = Promise.withResolvers<void>();
  let stored = 0;
  const sink = new WatchedSink();
  try {
    const h = await reopen(owner => owner.session === THREAD.session && owner.chat === THREAD.chat && owner.user === THREAD.user ? {
      check: key => key.kind === "generation" && key.conversation > 0 && key.task > 0 ? authority : "unknown",
      until() { armed.resolve(); return until.promise; },
      interrupted: () => false,
    } : undefined);
    await parked;
    const run = "take";
    const sender = await fixture.sender({ ...input(run, talkUse(space, THREAD.session, run, "keeper", "Beacon")), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    const send = (signal?: AbortSignal) => sender.run(() =>
      h.talk!(THREAD, "keeper", "Beacon", sink, signal, { stored() { stored++; } }));
    await expect(send()).rejects.toThrow("forbidden");
    expect(stored).toBe(0);
    authority = "held";
    // Only the observer bound to this opening can grant the parked task.
    fixture.active.authority!.seat = () => ({ check: () => "owned", interrupted: () => false });
    const abort = new AbortController();
    const cancelled = send(abort.signal);
    await Promise.race([armed.promise, cancelled.then(() => { throw new Error("advanced"); })]);
    abort.abort();
    await expect(cancelled).rejects.toThrow();
    expect(stored).toBe(0);
    armed = Promise.withResolvers<void>();
    const work = send();
    const early = work.then(() => { throw new Error("advanced"); });
    await Promise.race([armed.promise, early]);
    const first = until;
    armed = Promise.withResolvers<void>();
    until = Promise.withResolvers<void>();
    first.resolve();
    await Promise.race([armed.promise, early]);
    expect(stored).toBe(0);
    expect(s.model.requests).toHaveLength(1);
    authority = "owned";
    until.resolve();
    await work;
    expect(stored).toBe(1);
    expect(s.model.requests).toHaveLength(2);
    expect(sink.text).toBe("Green");
    await expect(send()).rejects.toThrow("forbidden");
    expect(stored).toBe(1);
    expect(s.model.requests).toHaveLength(2);
  } finally {
    authority = "owned";
    until.resolve();
    await fixture.close();
  }
});

test("shutdown closes artifact and talk admission and drains an existing generation without lifting its hold", async () => {
  const fixture = await protectedTalk([{ pieces: [{ hold: gate() }] }]);
  const { s, space, generation, input, reopen, enroll } = fixture;
  try {
    const parked = s.harness.talk!(THREAD, "keeper", "Lantern", new WatchedSink());
    await s.trace.seen(r => r.event.kind === "call_started");
    const armed = Promise.withResolvers<void>();
    const hold = Promise.withResolvers<void>();
    const h = await reopen(() => ({
      check: () => "held", until() { armed.resolve(); return hold.promise; }, interrupted: () => false,
    }));
    await parked;
    const run = "held";
    const sender = await fixture.sender({ ...input(run, talkUse(space, THREAD.session, run, "keeper", "Beacon")), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    const artifacts = await enroll(input("list", { kind: "artifact", action: "list", target: artifactTarget(space, generation, "list", [{}]) }));
    const sink = new WatchedSink();
    let stored = false;
    const waiting = sender.run(() => h.talk!(THREAD, "keeper", "Beacon", sink, undefined, { stored() { stored = true; } }));
    await Promise.race([armed.promise, waiting.then(() => { throw new Error("advanced"); })]);
    await artifacts.run(async scope => {
      expect((await h.artifacts!.list(scope, {})).items).toEqual([]);
      const close = h.close();
      const late = new WatchedSink();
      await h.talk!(THREAD, "keeper", "Beacon", late);
      expect(late.errors.map(error => error.code)).toEqual(["closed"]);
      await expect(h.artifacts!.list(scope, {})).rejects.toThrow("forbidden");
      await close;
    });
    await waiting;
    expect(sink.errors.map(error => error.code)).toEqual(["closed"]);
    expect(stored).toBe(false);
    expect(s.model.requests).toHaveLength(1);
    await expect(sender.run(async () => true)).rejects.toThrow("forbidden");
  } finally { await fixture.close(); }
});

for (const chat of [CHAT, undefined]) for (const mode of ["original", "withdrawn", "replaced"]) test(
  `a protected ${chat ? "chat" : "chatless"} reply parks on shutdown only with its original writer (${mode})`, async () => {
    const revoke = mode !== "original";
    const wait = gate();
    const f = await protectedTalk([{ pieces: [{ text: "Green" }] },
      { pieces: [{ text: "Amber" }, { hold: wait }, { text: " light" }] }, { pieces: [{ text: "Blue" }] }]);
    const { space, generation } = f;
    const { user, session } = THREAD;
    const { where, input, withCatalog, catalog, shelf } = threadAccess(f, chat);
    const run = "inflight";
    const send = (id: string) => f.sender({ ...input(id, talkUse(space, session, id, "keeper", "Beacon")), run: id,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    let observed: Awaited<ReturnType<typeof observeWriter>> | undefined;
    try {
      const initial = await f.reopen();
      const first = await send("seed");
      await withCatalog(() => first.run(() => initial.talk!(where, "keeper", "Beacon", new WatchedSink())));
      const h = await f.reopen(owner => owner.session === session ? observed?.writer : undefined);
      const ticket = await send(run);
      const disk = f.active.durable!;
      const { dev, ino } = await stat(await disk.file(chat ? { user, chat } : { user, session }), { bigint: true });
      const enrollment = { scope: ticket.scope, chat, session, file: { dev, ino }, store: ticket.store,
        writer: "original", history: [], barred: true };
      const owner = observed = await observeWriter(disk, { current: () => enrollment, original: () => undefined }, new AbortController().signal);
      const identity = owner.writer.current();
      expect(identity).toBeDefined();
      const port = f.active.authority!;
      const acquire = port.acquire.bind(port);
      let lost = false;
      port.acquire = async () => {
        const lease = await acquire();
        if (!lease) return;
        return { ...lease, current: () => {
          if (!same(owner.writer.current() ?? null, identity)) lost = true;
          return !lost && lease.current();
        } };
      };
      let closing = false;
      const parked: unknown[] = [];
      const update = f.active.store.update.bind(f.active.store);
      f.active.store.update = (scope, name, fn) => update(scope, name, current => {
        const leaving = closing && name.startsWith("talks/");
        if (leaving && mode === "replaced") enrollment.writer = "other";
        const result = fn(current);
        if (leaving && result && typeof result === "object" && !Array.isArray(result)) parked.push(result.parked);
        return result;
      });
      const kinds: string[] = [];
      const record = f.active.trace.record!;
      f.active.trace.record = row => {
        if (row.run === run) kinds.push(row.event.kind);
        record(row);
      };
      const sink = new WatchedSink();
      let placed = 0;
      const post = withCatalog(() => ticket.run(() => h.talk!(where, "keeper", "Beacon", sink, undefined,
        { stored() { placed++; } })));
      await Promise.race([sink.until(() => sink.text === "Amber"), post.then(() => { throw new Error("no reply"); })]);
      closing = true;
      if (mode === "withdrawn") owner.close();
      const shutdown = h.close();
      const late = new WatchedSink();
      await h.talk!(where, "keeper", "Beacon", late);
      expect(late.errors.map(error => error.code)).toEqual(["closed"]);
      const [reply, drain] = await Promise.allSettled([post, shutdown]);
      expect(drain.status).toBe("fulfilled");
      expect(wait.isOpen).toBe(false);
      expect(placed).toBe(1);
      expect(f.s.model.requests).toHaveLength(2);
      expect(kinds).toEqual(["run_started", "agent_started", "call_started"]);
      expect(lost).toBe(revoke);
      expect(reply.status).toBe(revoke ? "rejected" : "fulfilled");
      if (revoke) {
        expect(parked).toEqual([]);
        return;
      }
      expect(owner.writer.current()).toEqual(identity);
      expect(sink.errors.map(error => error.code)).toEqual(["closed"]);
      expect(parked).toEqual([{ run, through: kinds.length }]);
      owner.close();
      const tasks = new Set<number>();
      const next = await f.reopen(selected => selected.session !== session || !observed ? undefined : {
        ...observed.writer,
        check(task) {
          const proof = observed!.writer.check(task);
          if (task.kind === "generation" && proof === "owned") tasks.add(task.task);
          return proof;
        },
      });
      observed = await observeWriter(f.active.durable!, { current: () => enrollment, original: () => undefined }, new AbortController().signal);
      const history = await f.enroll({ ...input("history", readUse(space, "run-heads", run, generation)), run });
      const heads = await history.run(scope => next.watches.runHeads!(scope, run, { limit: 2 }));
      expect(heads.items).toMatchObject([{ run, generation, state: "parked", high: kinds.length }]);
      const trace = await f.enroll({ ...input("trace", readUse(space, "trace-page", run, generation)), run });
      const cut = await trace.run(scope => next.watches.tracePage!({ scope, run, generation }, {}));
      expect(kinds).toEqual(cut.items.map(row => row.kind));
      const head = await f.enroll(input("head", readUse(space, "talk-head", session, generation)));
      const direct = await head.run(scope => next.talks!.head!(scope));
      const { scope: selected } = await catalog();
      const list = await f.enroll(input("list", readUse(space, "talk-heads", selected.path.branch, selected.path.epoch), shelf));
      const page = await list.run(scope => next.talks!.heads!(user, { scope, chat: chat ?? null }, { limit: 2 }));
      expect(page.items).toMatchObject([{ view: { session, state: "open" }, indexState: "ready" }]);
      expect(direct).toMatchObject({ view: page.items[0]!.view, rev: page.items[0]!.rev, latestRun: run });
      expect(f.s.model.requests).toHaveLength(2);
      const continuation = await send("later");
      const answer = new WatchedSink();
      await withCatalog(() => continuation.run(() => next.talk!(where, "keeper", "Beacon", answer)));
      expect(tasks.size).toBe(1);
      expect(answer.text).toBe("Blue");
      expect(f.s.model.requests).toHaveLength(3);
    } finally {
      wait.open();
      observed?.close();
      await f.close();
    }
  },
);

test("two protected threads finish their checkpoints before the shared chat writer closes", async () => {
  const wait = gate();
  const f = await protectedTalk([{ pieces: [{ hold: wait }] }, { pieces: [{ hold: wait }] }]);
  const h = await f.reopen();
  const parked: string[] = [];
  const closed: number[] = [];
  const close = Seat.prototype.close;
  const spy = spyOn(Seat.prototype, "close").mockImplementation(function (this: Seat) {
    if (this.chat === CHAT) closed.push(parked.length);
    return close.call(this);
  });
  try {
    const send = async (session: string) => {
      const sender = await f.sender({ ...f.input(session, talkUse(f.space, session, session, "keeper", "Beacon")),
        session, root: session, run: session, agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
      await sender.run(() => h.talk!({ ...THREAD, session }, "keeper", "Beacon", new WatchedSink()));
    };
    const work = Promise.all([send("one"), send("two")]);
    await Promise.race([f.s.model.received(2), work.then(() => { throw new Error("no reply"); })]);
    const update = f.active.store.update.bind(f.active.store);
    f.active.store.update = async (scope, name, fn) => {
      const result = await update(scope, name, fn);
      if (name.startsWith("talks/") && result && typeof result === "object" && !Array.isArray(result)) {
        const tail = result.parked;
        if (tail && typeof tail === "object" && !Array.isArray(tail) && typeof tail.run === "string") parked.push(tail.run);
      }
      return result;
    };
    await Promise.all([h.close(), work]);
    expect(parked.sort()).toEqual(["one", "two"]);
    expect(closed).toEqual([2]);
    expect(wait.isOpen).toBe(false);
    expect(f.s.model.requests).toHaveLength(2);
  } finally {
    spy.mockRestore();
    wait.open();
    await f.close();
  }
});

for (const chat of [CHAT, undefined]) test(`a bounded ${chat ? "chat" : "chatless"} trace keeps its physical writer`, async () => {
  const f = await protectedTalk([{ pieces: [{ text: "Amber" }] }]);
  const { space, generation } = f;
  const { user, session } = THREAD;
  const { where, input, withCatalog } = threadAccess(f, chat);
  const run = "recorded";
  let observed: Awaited<ReturnType<typeof observeWriter>> | undefined;
  try {
    const initial = await f.reopen();
    const sender = await f.sender({ ...input(run, talkUse(space, session, run, "keeper", "Beacon")), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    await withCatalog(() => sender.run(() => initial.talk!(where, "keeper", "Beacon", new WatchedSink())));
    const h = await f.reopen(() => observed?.writer);
    const history = await f.enroll({ ...input("history", readUse(space, "run-heads", run, generation)), run });
    const disk = f.active.durable!;
    const locate = disk.file.bind(disk);
    let redirect: string | undefined;
    disk.file = owner => redirect ? Promise.resolve(redirect) : locate(owner);
    const file = await disk.file(chat ? { user, chat } : { user, session });
    const { dev, ino } = await stat(file, { bigint: true });
    const signal = new AbortController().signal;
    const enrollment = { scope: history.scope, chat, session, file: { dev, ino }, store: history.store,
      writer: "original", history: [], barred: true };
    const owner = await observeWriter(disk, { current: () => enrollment, original: () => undefined }, signal);
    observed = owner;
    const identity = owner.writer.current();
    expect(identity).toBeDefined();
    const authority = f.active.authority!;
    const acquire = authority.acquire.bind(authority);
    let lost = false;
    authority.acquire = async () => {
      const lease = await acquire();
      if (!lease) return;
      return { ...lease, current: () => {
        if (!same(owner.writer.current() ?? null, identity)) lost = true;
        return !lost && lease.current();
      } };
    };
    const heads = (signal?: AbortSignal) => history.run(scope => h.watches.runHeads!(scope, run, { limit: 1, signal }));
    const other = await observeWriter(disk, { current: () => enrollment, original: () => undefined }, signal);
    const foreign = await observeWriter({ ...disk }, { current: () => enrollment, original: () => undefined }, signal);
    await expect(observeWriter(disk, { current: () => ({ ...enrollment, file: { dev, ino: ino + 1n } }),
      original: () => undefined }, signal)).rejects.toThrow();
    const alternative = join(f.s.dir, "other.sqlite");
    expect((await h.sessions.copyStore(chat ? { user, chat } : { user, session }, alternative)).copied).toBe(true);
    const opened: Seat[] = [];
    const closed: Seat[] = [];
    let afterClose: (() => void) | undefined;
    let during: (() => Promise<void>) | undefined;
    let closing: (() => Promise<void>) | undefined;
    const open = Seat.open.bind(Seat);
    const tasks = spyOn(SqliteStorage.prototype, "scanTasks");
    const documents = spyOn(SqliteStorage.prototype, "scanDocuments");
    const writes = spyOn(SqliteStorage.prototype, "commit");
    const spy = spyOn(Seat, "open").mockImplementation(async options => {
      const seat = await open(options);
      opened.push(seat);
      if (seat.readOnly) {
        const close = seat.close.bind(seat);
        seat.close = async () => {
          try { await closing?.(); } finally { await close(); closed.push(seat); afterClose?.(); }
        };
        await during?.();
      }
      return seat;
    });
    try {
      const stamp = () => Promise.all([file, file + "-wal"].map(async path => {
        if (!await Bun.file(path).exists()) return;
        const { dev, ino, size, ctimeNs, mtimeNs } = await stat(path, { bigint: true });
        return { dev, ino, size, ctimeNs, mtimeNs };
      }));
      const before = await stamp();
      const list = await f.enroll(input("list", { kind: "artifact", action: "list",
        target: artifactTarget(space, generation, "list", [{}]) }));
      const activate = () => list.run(scope => h.artifacts!.list(scope, {}));
      await history.run(async scope => {
        redirect = alternative;
        try {
          const count = opened.length;
          expect((await h.watches.runHeads!(scope, run, { limit: 1 })).items).toEqual([]);
          expect(opened).toHaveLength(count);
        } finally { redirect = undefined; }
      });
      const entered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const draining = Promise.withResolvers<void>();
      const drain = Promise.withResolvers<void>();
      during = () => { entered.resolve(); return finish.promise; };
      closing = () => { draining.resolve(); return drain.promise; };
      const reading = heads();
      const physicalOnly = () => {
        expect(owner.writer.current()).toEqual(identity);
        expect(other.writer.current()).toBeUndefined();
        expect(foreign.writer.current()).toBeUndefined();
        expect(owner.writer.check({ task: 1, conversation: 1, kind: "generation" })).toBe("unknown");
        expect(owner.writer.interrupted(run)).toBe(false);
      };
      try {
        await Promise.race([entered.promise, reading.then(() => { throw new Error("early"); })]);
        physicalOnly();
        expect(opened[0]?.readOnly).toBe(true);
        expect(() => opened[0]!.harness).toThrow("unavailable");
        expect(Object.keys(opened[0]!.reader)).toEqual(["snapshot"]);
        await expect(owner.pending(generation, undefined, 1, 65536, signal)).rejects.toThrow();
        await expect(activate()).rejects.toThrow();
        expect(opened).toHaveLength(1);
        await expect(h.sessions.copyStore(chat ? { user, chat } : { user, session },
          join(f.s.dir, "busy.sqlite"))).rejects.toThrow();
        finish.resolve();
        await draining.promise;
        physicalOnly();
      } finally { finish.resolve(); drain.resolve(); }
      expect((await reading).items).toMatchObject([{ run, state: "ended" }]);
      during = closing = undefined;
      expect(lost).toBe(false);
      expect(closed).toHaveLength(1);
      expect(await stamp()).toEqual(before);
      expect(tasks).not.toHaveBeenCalled();
      expect(documents).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      expect(await owner.pending(generation, undefined, 1, 65536, signal)).toEqual({ items: [], done: true });
      const events = await f.enroll({ ...input("events", readUse(space, "trace-page", run, generation)), run });
      const page = await events.run(scope => h.watches.tracePage!({ scope, generation, run }, { limit: 1 }));
      expect(page.items).toHaveLength(1);
      expect(page.more).toBe(true);
      expect((await history.run(scope => h.watches.runHeads!(scope, run, { bytes: 1 }))).unavailable).toBe("overloaded");
      expect((await heads(AbortSignal.abort())).unavailable).toBe("cancelled");
      const interrupted = new AbortController();
      const cleanup = Promise.withResolvers<void>();
      afterClose = cleanup.resolve;
      during = async () => interrupted.abort();
      expect(await heads(interrupted.signal)).toMatchObject({ items: [], unavailable: "cancelled" });
      await cleanup.promise;
      during = afterClose = undefined;
      expect(closed).toHaveLength(opened.length);
      const cancel = new AbortController();
      closing = async () => cancel.abort();
      expect(await heads(cancel.signal)).toMatchObject({ items: [], unavailable: "cancelled" });
      expect(closed).toHaveLength(opened.length);
      closing = async () => { f.pin.current = false; };
      try {
        expect(await heads()).toMatchObject({ items: [], unavailable: "forbidden" });
        expect(closed).toHaveLength(opened.length);
      } finally { f.pin.current = true; closing = undefined; }
      during = () => events.revoke();
      try {
        const denied = await events.run(scope => h.watches.tracePage!({ scope, generation, run }, { limit: 1 }));
        expect(denied.items).toEqual([]);
        expect(denied.unavailable).toBe("forbidden");
        expect(closed).toHaveLength(opened.length);
      } finally { during = undefined; }
      if (chat) {
        await f.active.store.set({ user }, lastCut(chat), { id: "retired" });
        expect((await heads()).items).toEqual([]);
        expect(closed).toHaveLength(opened.length);
        await f.active.store.delete({ user }, lastCut(chat));
      }
      expect((await heads()).items).toHaveLength(1);
      expect(await stamp()).toEqual(before);
      expect(tasks).not.toHaveBeenCalled();
      expect(writes).not.toHaveBeenCalled();
      expect(opened.every(seat => seat.readOnly)).toBe(true);
      await activate();
      const n = opened.length;
      expect(opened.at(-1)?.readOnly).toBe(false);
      const warm = await stamp();
      expect((await heads()).items).toMatchObject([{ run, state: "ended" }]);
      expect(await stamp()).toEqual(warm);
      expect(opened).toHaveLength(n);
      expect(tasks).toHaveBeenCalled();
      expect(owner.writer.current()).toEqual(identity);
      owner.close();
      expect((await heads()).items).toEqual([]);
      expect(lost).toBe(true);
      expect(f.s.model.requests).toHaveLength(1);
    } finally {
      spy.mockRestore();
      tasks.mockRestore();
      documents.mockRestore();
      writes.mockRestore();
      foreign.close();
      other.close();
    }
  } finally {
    observed?.close();
    await f.close();
  }
});

test("factory reads an enrolled talk on the live writer and on a reopened observer with fresh grants", async () => {
  const fixture = await protectedTalk([{ pieces: [{ text: "Amber" }, { text: " light" }] }, { pieces: [{ text: "Violet" }] },
    { pieces: [{ text: "Blue" }] }, { pieces: [{ hold: gate() }] }]);
  const { s, space, generation, input, reopen, pin, seen, enroll } = fixture;
  const { session, user, chat } = THREAD;
  const run = "first";
  const message = "Beacon";
  try {
    let h = await reopen();
    expect(h.artifacts).toBeDefined();
    expect(h.contracts).toBeDefined();
    expect(h.activity).toBeDefined();
    const sink = new WatchedSink();
    await expect(h.talk!(THREAD, "keeper", message, sink)).rejects.toThrow("forbidden");
    const sender = await fixture.sender({ ...input("sender", talkUse(space, session, run, "keeper", message)), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    await sender.run(async () => {
      await expect(h.talk!(THREAD, "keeper", "other", sink)).rejects.toThrow("forbidden");
      await h.talk!(THREAD, "keeper", message, sink);
    });
    expect(sink.text).toBe("Amber light");
    await sender.run(async () => {
      await expect(h.talk!(THREAD, "keeper", message, sink)).rejects.toThrow();
    });
    expect(s.model.requests).toHaveLength(1);
    const head = await enroll(input("head", readUse(space, "talk-head", session, generation)));
    expect((await head.barrier(scope => h.activity!(scope))).state).toBe("idle");
    await head.run(async scope => {
      expect(await h.talks!.head!(scope)).toMatchObject({ latestRun: run, indexState: "ready" });
      expect(await h.talks!.page!(scope, {})).toMatchObject({ unavailable: "forbidden" });
      expect(await h.talks!.head!({ ...scope, principal: "other" })).toMatchObject({ unavailable: "forbidden" });
    });
    const catalog = await enroll(input("catalog", readUse(space, "talk-heads", head.scope.path.branch, head.scope.path.epoch)));
    expect((await catalog.run(scope => h.talks!.heads!(user, { scope, chat: chat! }, {}))).items).toHaveLength(1);
    expect((await head.barrier(scope => h.activity!(scope))).state).toBe("idle");
    expect(seen[0]?.length).toBeGreaterThan(0);
    const closed = h;
    h = await reopen();
    expect(await closed.talks!.head!(head.scope)).toMatchObject({ unavailable: "unavailable" });
    await expect(head.run(scope => h.talks!.head!(scope))).rejects.toThrow("forbidden");
    const page = await enroll(input("page", readUse(space, "talk-page", session, generation)));
    const newest = await page.run(scope => h.talks!.page!(scope, { limit: 1 }));
    expect(newest).toMatchObject({ more: true, items: [{ role: "agent", excerpt: "Amber light" }] });
    expect(await page.run(scope => h.talks!.page!(scope, { signal: AbortSignal.abort() }))).toMatchObject({ unavailable: "cancelled" });
    const earlier = await page.run(scope => h.talks!.page!(scope, { limit: 1, cursor: newest.next }));
    expect(earlier.items[0]?.role).toBe("user");
    const { id, revision } = newest.items[0]!;
    const detail = await enroll(input("field", readUse(space, "talk-entry", id, revision, "text", session)));
    expect(await detail.run(scope => h.talks!.entryRange!(scope, id, "text", revision, 0, 11))).toMatchObject({ text: "Amber light" });
    const events = await enroll({ ...input("trace", readUse(space, "trace-page", run, generation)), run });
    const detailRef = await events.run(async scope => {
      const target = { scope, run, generation };
      const rows = await h.watches.tracePage!(target, {});
      expect(rows.items.filter(row => row.kind === "run_ended")).toHaveLength(1);
      expect(await h.watches.tracePage!({ ...target, generation: "other" }, {})).toMatchObject({ unavailable: "forbidden" });
      return rows.items.find(row => row.kind === "call_ended")!.detail!;
    });
    const access = readUse(space, "trace-detail", run, generation, "text", detailRef);
    const grant = await enroll({ ...input("detail", access), run });
    await grant.run(async scope => {
      const span = { from: 0, to: 11 };
      expect(await h.evidence!.range(scope, detailRef, "text", span)).toMatchObject({ text: "Amber light" });
      expect((await h.evidence!.range(scope, detailRef, "event", span)).unavailable).toBe("forbidden");
      expect((await h.evidence!.range(scope, { ...detailRef, rev: "other" }, "text", span)).unavailable).toBe("forbidden");
    });
    const history = await enroll({ ...input("heads", readUse(space, "run-heads", run, generation)), run });
    expect((await history.run(scope => h.watches.runHeads!(scope, run, {}))).items[0]?.state).toBe("ended");
    const stream = await enroll({ ...input("stream", readUse(space, "stream", run, generation, "text", ["keeper-1", 1, 1])), run });
    expect(await stream.run(scope => h.watches.streamRange!({ scope, run, generation }, "keeper-1", 1, 1, "text", 0, 11))).toMatchObject({ text: "Amber light" });
    await page.run(async scope => {
      await page.revoke();
      expect(await h.talks!.page!(scope, {})).toMatchObject({ unavailable: "forbidden" });
    });
    const chatless = (name: string, grant: string, access: FolderEnrollment["access"]): FolderEnrollment => ({
      ...input(grant, access), session: name, root: name, chat: undefined, turn: undefined,
    });
    const owners: string[] = [];
    h = await reopen(owner => {
      owners.push(owner.session);
      return {
        check: key => owner.user === user && owner.chat === undefined && ["one", "two"].includes(owner.session) &&
          key.kind === "generation" && key.conversation > 0 && key.task > 0 && pin.current ? "owned" : "unknown",
        interrupted: () => false,
      };
    });
    const shelf = await enroll(chatless("catalog", "shelf", readUse(space, "talk-head", "catalog", generation)));
    const listInput = chatless("catalog", "list", readUse(space, "talk-heads", shelf.scope.path.branch, generation));
    const active = fixture.active;
    const acquire = active.authority!.acquire.bind(active.authority);
    for (const name of ["one", "two"]) {
      const grant = await fixture.sender({ ...chatless(name, name, talkUse(space, name, name, "keeper", message)), run: name,
        agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
      const send = () => grant.run(() => h.talk!({ user, session: name }, "keeper", message, new WatchedSink()));
      await expect(send()).rejects.toThrow("forbidden");
      const attempt = (refuse: boolean) => shelf.run(async () => {
        const catalog = (await acquire())!;
        let mismatch = true;
        active.authority!.acquire = async () => {
          const source = await acquire();
          if (!source) return;
          return { ...source, catalog: { scope: { ...catalog.scope, principal: mismatch ? "other" : catalog.scope.principal },
            root: catalog.root, store: catalog.store }, current: () => source.current() && catalog.current() };
        };
        try {
          await expect(send()).rejects.toThrow("forbidden");
          mismatch = false;
          if (refuse) {
            const port = active.durable!;
            const file = port.file;
            port.file = owner => {
              if ("session" in owner && owner.session === "catalog") throw new Error("catalog-refused");
              return file(owner);
            };
            try { await expect(send()).rejects.toThrow("catalog-refused"); }
            finally { port.file = file; }
            return;
          }
          await send();
          catalog.release();
          await expect(send()).rejects.toThrow("forbidden");
        } finally {
          active.authority!.acquire = acquire;
          catalog.release();
        }
      });
      if (name === "one") {
        await attempt(true);
        expect((await shelf.barrier(scope => h.activity!(scope))).state).toBe("idle");
      }
      await attempt(false);
    }
    expect(owners).toEqual(expect.arrayContaining(["one", "two", "catalog"]));
    let interrupted = false;
    const next = "parked";
    const observer: AuthorityPort["seat"] = owner => owner.chat === chat && owner.session === session && owner.user === user ? {
      check: key => key.kind === "generation" && pin.current ? "owned" : "unknown",
      interrupted: id => id === next && interrupted && pin.current,
    } : undefined;
    h = await reopen(observer);
    const list = await enroll(listInput);
    const aggregate = await list.run(scope => h.talks!.heads!(user, { chat: null, scope }, {}));
    expect(aggregate.items.map(row => row.view.session).sort()).toEqual(["one", "two"]);
    expect(aggregate.items.every(row => row.indexState === "ready")).toBe(true);
    expect((await list.barrier(scope => h.activity!(scope))).state).toBe("idle");
    expect(seen.at(-1)!.length).toBeGreaterThanOrEqual(4);
    const parked = await fixture.sender({ ...input("parked", talkUse(space, session, next, "keeper", message)), run: next,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    const started = Promise.withResolvers<void>();
    const record = fixture.active.trace.record!;
    const delivered: number[] = [];
    fixture.active.trace.record = value => {
      record(value);
      if (value.run === next) {
        delivered.push(value.seq);
        if (value.event.kind === "call_started") started.resolve();
      }
    };
    const talking = parked.run(() => h.talk!(THREAD, "keeper", message, new WatchedSink()));
    await Promise.race([started.promise, talking.then(() => { throw new Error("missing-start"); })]);
    h = await reopen(observer);
    await talking;
    const freshHead = await enroll(input("head", readUse(space, "talk-head", session, generation)));
    const resumed = await enroll({ ...input("retained", readUse(space, "trace-page", next, generation)), run: next });
    const cut = await resumed.run(scope => h.watches.tracePage!({ scope, run: next, generation }, {}));
    expect(cut.items.some(row => row.kind === "run_ended")).toBe(false);
    expect(cut.items.map(row => row.seq)).toEqual(delivered.slice(0, cut.items.length));
    expect(cut.items.find(row => row.kind === "call_started")).toBeDefined();
    expect(await freshHead.run(scope => h.talks!.head!(scope))).not.toHaveProperty("stoppable");
    interrupted = true;
    expect(await freshHead.run(scope => h.talks!.head!(scope))).toMatchObject({ stoppable: { run: next, generation } });
    expect(await h.talks!.stop(THREAD)).toBe(false);
    await expect(h.watches.runRecords(user, { chat, session, run: next })).rejects.toThrow("forbidden");
    await freshHead.barrier(scope => {
      pin.current = false;
      expect(h.activity!(scope)).toMatchObject({ state: "unknown" });
    });
    pin.current = true;
    expect(() => createHarness({ ...fixture.active, evidence: undefined })).toThrow("forbidden");
    expect((await h.talks!.read(THREAD)).entries.length).toBeGreaterThan(0);
    await expect(sender.run(() => h.talk!(THREAD, "keeper", message, sink))).rejects.toThrow("forbidden");
  } finally {
    await fixture.close();
  }
});

test("the factory binds signed talk requests and nested tool calls to the active Pi generation", async () => {
  const sent: unknown[] = [];
  const fetch = Object.assign(async (_: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    const turn = sent.length === 1
      ? { tool: { id: "action1", name: "tool_use", input: { name: "todo", args: { items: [] } } } }
      : { text: "Green" };
    return new Response(anthropicStream(anthropicTurn(turn)), { headers: { "content-type": "text/event-stream" } });
  }, { preconnect() {} });
  const f = await protectedTalk([], fetch);
  try {
    const { space, input, enroll, reopen } = f;
    const h = await reopen();
    const saved = await h.models.save(USER, { provider: "anthropic", name: "Fixture", auth: "key", model: "claude-sonnet-4-5" }, "fixture-only");
    await h.models.setDefault(USER, saved.id);
    const { session } = THREAD;
    const run = "morning";
    const enrolled: import("../../src/hosts/folder/authority-producer").FolderProducerEnrollment = {
      ...input("writer", talkUse(space, session, run, "keeper", "Beacon")), run, files: ["@global/Ledger.md"],
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }],
      origin: { assignment: "thread", attempt: "first", session, talk: session, run },
      producer: { session, role: "lead", parts: [], withdrawn: [], reads: ["tool_use", "todo"] },
    };
    const sink = new WatchedSink();
    const { producer, ...unsigned } = enrolled;
    for (const value of [{ ...unsigned, grant: "absent" },
      { ...enrolled, grant: "root", origin: { root: { space, kind: "request", id: "leaf", rev: "first", digest: "leaf" } } },
      { ...enrolled, grant: "role", producer: { ...producer, role: "writer" } }]) {
      const missing = await enroll(value);
      await expect(missing.run(() => h.talk!(THREAD, "keeper", "Beacon", sink))).rejects.toThrow("forbidden");
    }
    expect(sent).toHaveLength(0);
    const ticket = await enroll(enrolled);
    const bridge = f.active.authority!.producer!;
    const authorize = bridge.authorize.bind(bridge);
    const seen: import("../../src/contract").ToolAdmission[] = [];
    const emitted: unknown[] = [];
    const record = f.active.trace.record!;
    f.active.trace.record = value => { emitted.push(structuredClone(value)); return record(value); };
    const verified = new Map<string, { identity: string; argsDigest: string }[]>();
    bridge.authorize = async (call, admission, proof) => {
      if (!proof) throw new Error("missing-proof");
      expect(Object.keys(proof).sort()).toEqual(["argsDigest", "identity"]);
      expect(proof.argsDigest).toBe(hash(call.gateArgs === undefined ? [call.args] : [call.args, call.gateArgs]));
      expect(call).not.toHaveProperty("identity");
      expect(call).not.toHaveProperty("argsDigest");
      if (call.parent) {
        expect(call.parent).toBe(seen[0]!.invocation);
        expect(call.gateArgs).toBeDefined();
      }
      const facts = verified.get(call.op) ?? [];
      facts.push({ ...proof });
      verified.set(call.op, facts);
      // The host cannot substitute its copy for the original Pi fact.
      proof.identity = proof.argsDigest = "changed";
      const result = await authorize(call, admission);
      if (result && admission) seen.push(admission);
      return result;
    };
    await ticket.run(() => h.talk!(THREAD, "keeper", "Beacon", sink));
    expect(sink.text).toBe("Green");
    expect(sent).toHaveLength(2);
    expect(emitted.length).toBeGreaterThan(0);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(verified.size).toBe(2);
    expect(seen[1]!.parent).toBe(seen[0]!.invocation);
    expect(seen[1]!.op).not.toBe(seen[0]!.op);
    expect(verified.get(seen[0]!.op)![0]!.identity).not.toBe(verified.get(seen[1]!.op)![0]!.identity);
    for (const row of seen) {
      expect(JSON.stringify(sent)).not.toContain(row.op);
      expect(JSON.stringify(sent)).not.toContain(row.invocation);
    }
    const recipient = "keeper-1";
    const work = seen[0]!.work;
    const target = evidenceTarget({ scope: ticket.scope, actor: recipient }, "coverage", [work, recipient, null]);
    const query = { work, recipient };
    expect((await h.evidence!.coverage(ticket.scope, query)).unavailable).toBe("forbidden");
    const next = await reopen();
    const coverage = await enroll({ ...unsigned, grant: "history", access: { kind: "evidence", action: "coverage", target } });
    const request = await coverage.run(async scope => {
      const history = await next.evidence!.coverage(scope, query);
      expect(history.items.map(row => row.status)).toEqual(["offered", "unknown", "offered", "unknown"]);
      expect(history.items.every(row => row.source.digest === ticket.basis.sources[0]!.digest)).toBe(true);
      expect((await next.evidence!.coverage(scope, { ...query, recipient: "other" })).unavailable).toBe("forbidden");
      expect((await next.evidence!.coverage(scope, { ...query, work: { ...work, attempt: "other" } })).unavailable).toBe("forbidden");
      await coverage.revoke();
      expect((await next.evidence!.coverage(scope, query)).unavailable).toBe("forbidden");
      return history.items.at(-1)!.request;
    });
    await next.close();
    const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
    const hold = await seats.hold(THREAD, seats.latest);
    try {
      const read = snapshot(hold.seat, new Budget({ scan: 8, bytes: 65536 }));
      const rows = await Promise.all(seen.slice(0, 2).map(a => read<Operation>(effect, key(ticket.store, "operation", a.op))));
      expect(rows.every(row => row?.phase === "closed" && row.fact.custody && row.answer?.actual)).toBe(true);
      for (const row of rows) {
        const { identity, argsDigest } = row!.fact;
        const passes = seen.filter(admission => admission.op === row!.admission.op);
        expect(verified.get(row!.admission.op)).toEqual(Array(1 + passes.length).fill({ identity, argsDigest }));
        if (!row!.fact.parent) expect(passes.length).toBeGreaterThan(1);
        for (const digest of [identity, argsDigest]) {
          expect(JSON.stringify([sent, emitted, row!.admission, sink])).not.toContain(digest);
        }
      }
      const root = partition(ticket.scope, ticket.store);
      const id = key(root, "request", ticket.scope.path, ticket.scope.generation, work, recipient, request);
      const claim = await read<{ results: { entry: number; op: string }[]; entries: number[] }>(delivery, id);
      expect(claim!.results.map(item => item.op)).toEqual([seen[0]!.op]);
      expect(claim!.entries).toContain(claim!.results[0]!.entry);
    } finally {
      await hold.letGo();
      await seats.close(true);
    }
  } finally { await f.close(); }
});

for (const schedule of ["live", "SQLite reopen", "fresh grant", "missing source", "missing operation",
  "wrong invocation", "changed custody", "changed answer", "changed history", "live drift"] as const)
test(`a protected Talk keeps prior tool results as history across posts: ${schedule}`, async () => {
  const sent: string[] = [];
  const fetch = Object.assign(async (_: unknown, init?: RequestInit) => {
    sent.push(String(init?.body));
    const turn = sent.length % 2 || schedule === "live drift" && sent.length === 2
      ? { tool: { id: "action" + sent.length, name: "tool_search", input: { words: "slot" } } }
      : { text: "Green" };
    return new Response(anthropicStream(anthropicTurn(turn)), { headers: { "content-type": "text/event-stream" } });
  }, { preconnect() {} });
  const f = await protectedTalk([], fetch);
  const admissions = new Map<string, ToolAdmission>();
  const requests: string[] = [];
  const claim = EvidenceTransaction.prototype.claim;
  const claims = spyOn(EvidenceTransaction.prototype, "claim").mockImplementation(async function (this: EvidenceTransaction, ...args) {
    if (requests.length === 2 && schedule !== "live drift") {
      const [op] = admissions.keys();
      await expect(this.operation(op!)).rejects.toThrow("forbidden");
      await expect(this.recovering(op!)).rejects.toThrow("forbidden");
      await expect(this.dispatch(op!)).rejects.toThrow("forbidden");
    }
    requests.push(args[1]);
    return claim.apply(this, args);
  });
  let changed = false;
  let original: string | undefined;
  const put = Documents.prototype.put;
  const writes = spyOn(Documents.prototype, "put").mockImplementation(async function (this: Documents, token, id, value, replace) {
    // The third request carries the first result and adds a second.
    // Change the original operation before a fourth request can use it.
    if (schedule === "live drift" && token === effect && value && typeof value === "object" && "admission" in value) {
      if (sent.length === 1) original = id;
      if (sent.length === 3 && !changed) {
        const doc = await this.tx.doc(effect, original!, null);
        const row: Operation = JSON.parse(doc.value);
        expect(row.fact.call).toBe("action1");
        row.fact.identity = key("other");
        doc.value = JSON.stringify(row);
        changed = true;
      }
    }
    // Faults in private storage before the next request reads the result.
    if (token === effect && sent.length === 3 && value && typeof value === "object") {
      if ("answer" in value && "admission" in value) {
        const row = value as Operation;
        if (schedule === "missing operation") {
          changed = true;
          (await this.tx.doc(effect, id, null)).value = "";
          return true;
        }
        if (schedule === "changed custody") { changed = true; value = { ...row, fact: { ...row.fact, custody: "other" } }; }
        if (schedule === "changed answer") { changed = true; value = { ...row, answer: { ...row.answer, visible: "other" } }; }
      } else if (schedule === "wrong invocation" && "invocation" in value && "op" in value && !("fact" in value)) {
        changed = true;
        value = { ...value, invocation: [...admissions.values()][0]!.invocation };
      }
    }
    return put.call(this, token, id, value, replace);
  });
  try {
    let h = await f.reopen();
    const saved = await h.models.save(USER, { provider: "anthropic", name: "Fixture", auth: "key", model: "claude-sonnet-4-5" }, "fixture-only");
    await h.models.setDefault(USER, saved.id);
    const { session } = THREAD;
    let shared: AuthorityLease["scope"] | undefined;
    const send = async (run: string, message: string) => {
      const enrolled: import("../../src/hosts/folder/authority-producer").FolderProducerEnrollment = {
        ...f.input(run, talkUse(f.space, session, run, "keeper", message)), run, checkpoint: "step-" + run,
        files: ["@global/Ledger.md"], agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }],
        origin: { assignment: "thread", attempt: "first", session, talk: session, run },
        producer: { session, role: "lead", parts: [], withdrawn: [], reads: ["tool_search"] },
      };
      const ticket = await f.enroll(enrolled);
      const scope = schedule === "fresh grant" ? ticket.scope : shared ??= ticket.scope;
      expect({ ...ticket.scope, grant: scope.grant }).toEqual(scope);
      // A paired host keeps one thread grant. Translate only that grant at the
      // fixture boundary, retaining the folder's separate signed enrollments.
      const port = f.active.authority!;
      const acquire = port.acquire.bind(port);
      port.acquire = async () => {
        const lease = await acquire();
        if (lease && same(lease.scope, ticket.scope)) return { ...lease, scope };
        return lease;
      };
      const evidence = f.active.evidence!;
      const { validate, resolve } = evidence;
      evidence.validate = (s, basis) => validate(same(s, scope) ? ticket.scope : s, basis);
      evidence.resolve = async (s, refs, recipient) => {
        const material = await resolve(same(s, scope) ? ticket.scope : s, refs, recipient);
        if (run === "evening" && schedule === "missing source" && material.status === "resolved" && material.sources.length) {
          changed = true;
          return { status: "missing" };
        }
        return material;
      };
      const producer = port.producer!;
      const authorize = producer.authorize.bind(producer);
      producer.authorize = async (call, admission, proof) => {
        if (admission && !same(admission.scope, scope)) return;
        const plan = await authorize(call, admission && { ...admission, scope: ticket.scope }, proof);
        if (plan && admission) admissions.set(admission.op, admission);
        return plan;
      };
      const sink = new WatchedSink();
      try {
        await ticket.run(() => h.talk!(THREAD, "keeper", message, sink));
      } finally {
        port.acquire = acquire;
        evidence.validate = validate;
        evidence.resolve = resolve;
        producer.authorize = authorize;
      }
      if (changed) {
        expect(sink.errors).toEqual([{ agent: "keeper", code: "failed", detail: "stale" }]);
        expect(sink.text).toBe("");
      } else {
        expect(sink.errors).toEqual([]);
        expect(sink.text).toBe("Green");
      }
      return ticket;
    };
    const first = await send("morning", "Beacon");
    expect(sent[1]).toContain('"tool_use_id":"action1"');
    if (schedule === "live drift") {
      expect(changed).toBe(true);
      expect(sent).toHaveLength(3);
      expect(requests).toHaveLength(4);
      expect(admissions.size).toBe(3);
      await h.close();
      const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
      const hold = await seats.hold(THREAD, seats.latest);
      try {
        const read = snapshot(hold.seat, new Budget({ scan: 3, bytes: 65536 }));
        const { scope, work } = [...admissions.values()][0]!;
        const claims = await Promise.all(requests.slice(1).map(request => read<{ results: { op: string }[] }>(delivery,
          key(partition(scope, first.store), "request", scope.path, scope.generation, work, "keeper-1", request))));
        const [a, b] = admissions.keys();
        expect(claims.map(c => c?.results.map(r => r.op))).toEqual([[a], [a, b], undefined]);
      } finally {
        await hold.letGo();
        await seats.close(true);
      }
      return;
    }
    expect(sent).toHaveLength(2);
    if (schedule === "changed history") {
      await h.close();
      const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
      const hold = await seats.hold(THREAD, seats.latest);
      try {
        const { seat } = hold;
        await seat.harness.commit(async tx => {
          const [op] = admissions.keys();
          const doc = await tx.doc(effect, key(first.store, "operation", op), null);
          const row: Operation = JSON.parse(doc.value);
          row.fact.identity = key("other");
          doc.value = JSON.stringify(row);
        }, seat.own);
        changed = true;
      } finally {
        await hold.letGo();
        await seats.close(true);
      }
    }
    if (schedule === "SQLite reopen" || schedule === "changed history") h = await f.reopen();
    const second = await send("evening", "Harbor");
    expect(second.store).toBe(first.store);
    if (schedule !== "live" && schedule !== "SQLite reopen" && schedule !== "fresh grant") {
      expect(changed).toBe(true);
      expect(sent).toHaveLength(schedule === "missing source" || schedule === "changed history" ? 2 : 3);
      return;
    }
    expect(sent).toHaveLength(4);
    expect(sent[2]).toContain('"tool_use_id":"action1"');
    expect(sent[3]).toContain('"tool_use_id":"action3"');
    expect(admissions.size).toBe(2);
    expect(new Set(requests).size).toBe(4);
    await h.close();
    const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
    const hold = await seats.hold(THREAD, seats.latest);
    try {
      const read = snapshot(hold.seat, new Budget({ scan: 8, bytes: 65536 }));
      const root = partition(first.scope, first.store);
      const rows = await Promise.all([...admissions.keys()].map(op => read<Operation>(effect, key(first.store, "operation", op))));
      expect(rows.map(r => r!.admission.work.run)).toEqual(["morning", "evening"]);
      expect(rows[0]!.fact.custody).not.toBe(rows[1]!.fact.custody);
      expect(rows[0]!.admission.invocation).not.toBe(rows[1]!.admission.invocation);
      const history = await Promise.all(requests.map((request, i) => {
        const { work, scope } = rows[i < 2 ? 0 : 1]!.admission;
        const id = key(root, "request", scope.path, scope.generation, work, "keeper-1", request);
        return read<{ conversation: number; entries: number[]; results: { entry: number; op: string }[] }>(delivery, id);
      }));
      expect(new Set(history.map(c => c!.conversation)).size).toBe(1);
      expect(history.map(c => c!.results.map(r => r.op))).toEqual([[], [rows[0]!.admission.op], [], [rows[1]!.admission.op]]);
      expect(history[2]!.entries).toContain(history[1]!.results[0]!.entry);
    } finally {
      await hold.letGo();
      await seats.close(true);
    }
  } finally { claims.mockRestore(); writes.mockRestore(); await f.close(); }
});

for (const change of ["revocation", "identity", "argsDigest", "denial"] as const)
test(`a signed producer change after planning bars dispatch and closes the Pi reservation on ${change}`, async () => {
  let requests = 0;
  const fetch = Object.assign(async () => {
    requests++;
    if (requests > 1) return new Response(anthropicStream(anthropicTurn({ text: "Green" })), { headers: { "content-type": "text/event-stream" } });
    return new Response(anthropicStream(anthropicTurn({
      tool: { id: "action1", name: "tool_search", input: { words: "slot" } },
    })), { headers: { "content-type": "text/event-stream" } });
  }, { preconnect() {} });
  const f = await protectedTalk([], fetch);
  try {
    const h = await f.reopen();
    const saved = await h.models.save(USER, { provider: "anthropic", name: "Fixture", auth: "key", model: "claude-sonnet-4-5" }, "fixture-only");
    await h.models.setDefault(USER, saved.id);
    const { session } = THREAD;
    const run = "evening";
    const enrolled: import("../../src/hosts/folder/authority-producer").FolderProducerEnrollment = {
      ...f.input("expired", talkUse(f.space, session, run, "keeper", "Beacon")), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }],
      origin: { assignment: "thread", attempt: "first", session, talk: session, run },
      producer: { session, role: "lead", parts: [], withdrawn: [], reads: ["tool_search"] },
    };
    const grant = await f.enroll(enrolled);
    const bridge = f.active.authority!.producer!;
    const authorize = bridge.authorize.bind(bridge);
    let op: string | undefined;
    const corrupt = change === "identity" || change === "argsDigest";
    const insert = EvidenceTransaction.prototype.invocation;
    const reservation = spyOn(EvidenceTransaction.prototype, "invocation").mockImplementation(function (this: EvidenceTransaction, row) {
      return insert.call(this, corrupt ? { ...row, fact: { ...row.fact, [change]: hash("changed") } } : row);
    });
    let dispatches = 0;
    bridge.authorize = async (call, admission, proof) => {
      if (!proof) throw new Error("missing-proof");
      op = call.op;
      const plan = await authorize(call, admission);
      if (plan && admission) {
        dispatches++;
        if (change === "denial") return;
        await grant.revoke();
      }
      return plan;
    };
    const sink = new WatchedSink();
    try {
      await grant.run(() => h.talk!(THREAD, "keeper", "Beacon", sink)).catch(error => {
        expect(error.message).toMatch(/forbidden|talk-authority/);
      });
    } finally { reservation.mockRestore(); }
    expect(dispatches).toBe(corrupt ? 0 : 1);
    expect(requests).toBe(change === "revocation" ? 1 : 2);
    expect(op).toBeDefined();
    expect(sink.text).toBe(change === "revocation" ? "" : "Green");
    await h.close();
    const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
    const hold = await seats.hold(THREAD, seats.latest);
    try {
      const read = snapshot(hold.seat, new Budget({ scan: 4, bytes: 65536 }));
      const row = await read<Operation>(effect, key(grant.store, "operation", op));
      expect(row?.phase).toBe("closed");
      expect(row?.answer).toBeUndefined();
    } finally {
      await hold.letGo();
      await seats.close(true);
    }
  } finally { await f.close(); }
});

for (const carried of [false, true])
test(`the authenticated job registry commits exact ${carried ? "nested" : "direct"} window and artifact destinations once and reopens their original receipts`, async () => {
  const session = THREAD.session;
  const run = "morning";
  const agent = { id: "keeper-1", definition: "keeper" };
  const schema = { version: 1, storage: "window" as const, parts: [{ key: "row", type: "text" as const }] };
  const name = "ledger";
  const condition = { version: 1, storage: "window" as const,
    parts: [{ key: "beat", repeat: "bNN", type: "text" as const, min: 1 }] };
  const header = { version: 1, definitions: { group: schema, sequence: condition }, uses: [{
    id: "chosen", definition: "sequence@1", window: "selection", scope: "work", role: "editor", require: "locked",
    fresh: "pinned", when: { field: "beatCount", op: "gt", value: 1 }, before: ["record"],
  }] };
  const approval = { space: "shelf", id: "edit", kind: "approval", rev: "first", digest: hash("edit") };
  let bindingRev = "";
  let decision: FenceDecision | undefined;
  let finishes = 0;
  let lost = false;
  let withheld = false;
  let drift = "";
  const pins: boolean[] = [];
  const rights = { window: "start", window_write: "start", artifact_list: "start", artifact_read: "start",
    artifact_history: "start", artifact_diff: "start", contract_check: "start", artifact_create: "start",
    artifact_revise: "start", artifact_lock: "start", artifact_amend: "start", artifact_sign: "start",
    artifact_share: "start", artifact_bind: "start", contract_rebind: "start" };
  const lane = (action: string) => ({ actions: [action], lane: "books" });
  const registration = { rights, policy: { window_write: lane("record"), artifact_create: lane("create"),
    artifact_revise: lane("revise"), artifact_lock: lane("lock"), artifact_amend: lane("amend"),
    artifact_sign: lane("sign"), artifact_share: lane("share"), artifact_bind: lane("bind"), contract_rebind: lane("rebind") } };
  const nested = new AsyncLocalStorage<AuthorityUse>();
  const operations = new Map<string, ToolAdmission>();
  const planned = new Map<string, { identity: string; argsDigest: string; intent: string }>();
  const prepared: string[] = [];
  const plans = new Map<string, WindowPlan>();
  const sent: string[] = [];
  const make = { name, life: "scene" as const, parts: [{ name: "row", text: "one" }] };
  const write = { window: name, part: "row", text: "two" };
  const steps: { name: string; input: Record<string, unknown> }[] = [
    { name: "contract_check", input: { mode: "resolve", name: "roster" } },
    { name: "window", input: { make } },
    carried ? { name: "tool_use", input: { name: "window_write", args: write } } : { name: "window_write", input: write },
  ];
  let expected: string | null = null;
  let readHead!: () => Promise<string>;
  const fetch = Object.assign(async (_: unknown, init?: RequestInit) => {
    sent.push(String(init?.body));
    if (sent.length === 3) expected = await readHead();
    const step = steps.shift();
    const turn = step ? { tool: { ...step, id: "action" + sent.length } } : { text: "Green" };
    return new Response(anthropicStream(anthropicTurn(turn)), { headers: { "content-type": "text/event-stream" } });
  }, { preconnect() {} });
  let held: AuthorityLease | undefined;
  let readable = true;
  let entries: Entry[] = [
    { target: { id: "book", name, membership: "one", access: "one", life: "scene", state: "active" },
      aliases: [], children: [], rights: ["create", "read", "revise"], members: [{ who: "keeper", as: "owner" }] },
  ];
  const install = (host: FolderHost) => {
    const authority = host.authority!;
    const acquire = authority.acquire.bind(authority);
    authority.acquire = async () => {
      const lease = await acquire();
      const use = nested.getStore();
      return lease && use ? { ...lease, use, held: fence => fence.id === decision?.fence &&
        fence.bindingRev === bindingRev && decision.state === "unresolved" } : lease;
    };
    const producer = authority.producer!;
    const recover = producer.recover;
    producer.recover = (op, index, fn) => nested.run({ kind: "recover", op, index }, () => recover(op, index, fn));
    producer.effect = (use, fn) => nested.run(use, fn);
    producer.aborted = async intent => drift === intent.op && intent.target === "other";
    const peer = host.contracts!;
    peer.prepare = async (scope, intent, action, proof) => {
      if (action !== "record" || proof.bindingRev !== bindingRev || decision) throw new Error("conflict");
      if (planned.get(intent.op)?.intent !== intent.argsDigest || operations.has(intent.op)) throw new Error("unbound");
      prepared.push(intent.op);
      const { op, index, basis } = intent;
      const id = key(scope, intent, action, proof.bindingRev);
      decision = { state: "unresolved", fence: id };
      return { prepared: true, fence: { id, op, index, scope: scope.path, action, bindingRev, basis, grant: scope.grant,
        pinned: [] }, checks: [] };
    };
    peer.decision = async () => decision;
    peer.finish = async (_, op, index, d) => {
      if (d.state !== "committed" || decision?.fence !== d.fence ||
        d.receipt.op !== op || d.receipt.index !== index) throw new Error("conflict");
      finishes++;
      return decision = structuredClone(d);
    };
    const facet: ContractFacet = {
      registration,
      current() {
        const g = held;
        if (!g?.current()) return;
        return { ...g, entries, use: nested.getStore() ?? g.use, field: () => readable,
          writable: () => true, visible: () => readable,
          pin(t, _, fence, acquire) {
            if (t.id !== "line" || !fence || !acquire && decision?.fence !== fence) return false;
            pins.push(acquire);
            return true;
          },
          permits(admission, phase) {
            if (phase === "effect" && !drift && plans.get(admission.op)?.id === "other") {
              drift = admission.op;
              entries = structuredClone(entries);
              entries.find(e => e.target.id === "other")!.members[0]!.who = "visitor";
            }
            return same(admission, operations.get(admission.op));
          },
          window(op, index) {
            const plan = plans.get(op);
            if (plan && plan.index === index) return { plan };
          } };
      },
      async enter(use, fn) {
        if (use.kind === "detail" && use.field === "read" && decision?.state === "unresolved") {
          withheld = true;
          throw new Error("forbidden");
        }
        const value = await nested.run(use, fn);
        if (!lost && use.kind === "artifact" && use.action === "create") {
          lost = true;
          throw new Error("unresolved");
        }
        return value;
      },
    };
    Object.assign(producer, { contractTools: facet } satisfies Pick<ProducerPort, "contractTools">);
    producer.authorize = async (call, admission, proof) => {
      if (carried && call.name === "tool_use" && call.from === "rph") return { approvals: [], units: [] };
      if (!held?.current() || call.requiredRight !== "start" || call.from !== "rph") return;
      const { scope } = held;
      const { op } = call;
      if (admission) operations.set(op, admission);
      if (call.name === "contract_check" || call.name === "artifact_list") return { approvals: [], units: [] };
      if (call.name === "artifact_create" && call.actions?.includes("create"))
        return { approvals: [], units: [artifactUnit(scope, op, call.name, call.args, "create")] };
      if (call.name === "window" && same(call.args, { make: { name: "other", life: "scene" } })) {
        const plan: WindowPlan = { actionId: "record", expected: null, index: 0, id: "other", sources: [],
          action: { kind: "make", by: agent, name: "other", made: { life: "scene", parts: [], members: [] } } };
        plans.set(op, plan);
        return { approvals: [], units: [windowUnit(scope, op, plan)] };
      }
      const action: WindowPlan["action"] | undefined = call.name === "window" && same(call.args, { make }) ?
        { kind: "make", by: agent, name, made: { life: make.life, parts: make.parts, members: [] } } :
        call.name === "window_write" && same(call.args, write) ?
          { kind: "write", by: agent, name, part: write.part, change: { text: write.text } } : undefined;
      if (!action) return;
      const plan: WindowPlan = { actionId: "record", action, expected, index: 0, id: "book", sources: [] };
      plans.set(op, plan);
      const unit = windowUnit(scope, op, plan);
      if (action.kind !== "write") return { approvals: [], units: [unit] };
      if (!proof || proof.argsDigest !== hash(call.gateArgs === undefined ? [call.args] : [call.args, call.gateArgs])) return;
      const target = { target: unit.target, action: unit.action, local: true, bindingRev };
      const intent = hash([proof.identity, proof.argsDigest, unit.resolved, target, hash([[approval]])]);
      if (!admission) planned.set(op, { ...proof, intent });
      else if (!same(planned.get(op), { ...proof, intent }) || admission.intents[0]?.argsDigest !== intent) return;
      return { approvals: [approval], units: [{ ...unit, local: true, bindingRev }] };
    };
  };
  const f = await protectedTalk([], fetch, { install, files: {
    ".agents/keeper.md": KEEPER.replace("[todo]", carried ? "[contract_check, window, tool_search, tool_use, artifact_create, artifact_list]" :
      "[contract_check, window, window_write, artifact_create, artifact_list]"),
    ".workflows/roster.md": "---\ncontracts: " + JSON.stringify(header) + "\n---\n",
  } });
  try {
    const localTools = await f.s.harness.definitions.tools(THREAD);
    expect(localTools.some(t => t.name === "artifact_create")).toBe(true);
    expect(localTools.some(t => t.name === "window_write")).toBe(true);
    const h = await f.reopen();
    const listed = await h.definitions.tools(THREAD);
    for (const name of Object.keys(rights)) expect(listed.filter(t => t.name === name && t.from === "rph")).toHaveLength(1);
    const saved = await h.models.save(USER, { provider: "anthropic", name: "Fixture", auth: "key", model: "claude-sonnet-4-5" }, "fixture-only");
    await h.models.setDefault(USER, saved.id);
    const input: import("../../src/hosts/folder/authority-producer").FolderProducerEnrollment = {
      ...f.input("writer", talkUse(f.space, session, run, "keeper", "Beacon")), run, files: ["@global/Ledger.md"],
      workflows: ["roster"], agent, rights: [{ right: "start", state: "yes" }],
      origin: { assignment: "thread", attempt: "first", session, talk: session, run },
      producer: { session, role: "lead", parts: [], withdrawn: [], reads: [], proofs: [approval] },
    };
    const initial = await f.enroll({ ...input, grant: "initial" });
    const work = input.origin as WorkRef;
    const { path } = initial.scope;
    const preparation = await f.enroll({ ...input, grant: "select", checkpoint: hash(["absent", path, work]) });
    const { scope, basis } = preparation;
    const workflow = basis.contracts[0]!;
    const sheet = definitionRef(workflow, "sequence", condition);
    entries.push({ ...entries[0]!, target: { ...entries[0]!.target, id: "line", name: "selection", artifact: "beats" },
      rights: ["read", "create", "pin", "release"], definition: { ref: sheet, schema: condition } });
    const checkpoint = await preparation.run(() => under(async () => {
      function request<T>(action: "create" | "resolve" | "rebind", args: unknown[], fn: () => Promise<T>) {
        const target = artifactTarget(f.space, scope.generation, action, args);
        return nested.run({ kind: "artifact", action, target }, fn);
      }
      const resolution = await request("resolve", [workflow], () => h.contracts!.resolve(scope, workflow));
      if (resolution.status !== "resolved") throw new Error(resolution.status);
      const create = { artifact: "beats", definition: sheet, expectedRev: null, basis, op: "seed",
        parts: [{ key: "b01", value: "day", sources: basis.sources }] };
      const made = await request("create", [create], () => h.artifacts!.create(scope, create));
      if (!made.ok) throw new Error(made.status);
      const ref = made.receipt.changes[0]!;
      const selection: import("../../src/contract").Selection = { work, workflow, basis, comparison: basis.sources[0]!, contractDigest: resolution.digest,
        state: "declared" as const, requirements: [{ state: "bound" as const, use: "chosen", artifact: ref }] };
      const selected = await request("rebind", ["choose", null, selection],
        () => h.contracts!.rebind(scope, "choose", null, selection));
      if (!selected.ok) throw new Error(selected.status);
      bindingRev = selected.bindingRev;
      return hash([path, work, bindingRev, "beatCount", "chosen", ref, ["b01"]]);
    }));
    input.checkpoint = checkpoint;
    const ticket = await f.enroll(input);
    const definition = definitionRef(ticket.basis.contracts[0]!, "group", schema);
    entries.push({ ...entries[0]!, target: { ...entries[0]!.target, id: "sheet", name: "outline", artifact: "group" },
      definition: { ref: definition, schema } });
    entries.push({ ...entries[0]!, target: { ...entries[0]!.target, id: "other", name: "other" }, members: [{ who: "keeper", as: "owner" }] });
    steps.push({ name: "artifact_create", input: { artifact: "group", definition,
      parts: [{ key: "row", value: "amber", sources: ticket.basis.sources }] } }, { name: "artifact_list", input: {} },
      { name: "window", input: { make: { name: "other", life: "scene" } } });
    const sink = new WatchedSink();
    async function under<T>(fn: () => Promise<T>) {
      held = await f.active.authority!.acquire();
      try { return await fn(); } finally { held?.release(); held = undefined; }
    }
    const head = async (api: typeof h) => {
      if (!ticket.scope.chat) throw new Error("chat");
      const value = await api.windows.head!(ticket.scope, name);
      if (!("revision" in value)) throw new Error(value.unavailable);
      return value.revision;
    };
    readHead = () => head(h);
    await ticket.run(() => under(() => h.talk!(THREAD, "keeper", "Beacon", sink)));
    expect(sink.text).toBe("Green");
    expect(sent).toHaveLength(7);
    expect(sent[0]).toContain("artifact_create");
    expect(sent[1]).toContain("resolved");
    expect(withheld).toBe(true);
    expect(lost).toBe(true);
    expect(sent[4]).toContain("uncertain");
    expect(sent[5]).toContain("group");
    expect(pins).toEqual([true, true, false, false]);
    expect(finishes).toBe(1);
    const writes = [...operations.values()].filter(a => a.intents.length);
    expect(writes).toHaveLength(4);
    const bound = writes.find(a => a.fences.length)!;
    expect(prepared).toEqual([bound.op]);
    expect(!!bound.parent).toBe(carried);
    expect(planned.size).toBe(1);
    for (const digest of Object.values(planned.get(bound.op)!)) expect(sent.join("")).not.toContain(digest);
    expect(drift).toBe(writes[3]!.op);
    for (const a of writes) expect(sent.join("")).not.toContain(a.op);
    const next = await f.reopen();
    const resumed = await f.enroll(input);
    await resumed.run(() => under(async () => {
      const current = await head(next);
      expect(current).not.toBe(expected);
      if (!ticket.scope.chat || !expected) throw new Error("unresolved");
      const previous = await next.windows.page!(ticket.scope, name, expected, "parts", {});
      const page = await next.windows.page!(ticket.scope, name, current, "parts", {});
      const first = previous.items[0];
      const second = page.items[0];
      if (first?.section !== "parts" || second?.section !== "parts") throw new Error("unresolved");
      const range = (row: typeof first) => next.evidence!.range(ticket.scope, row.detail, "text", { from: 0, to: 3 });
      expect((await range(first)).text).toBe("one");
      expect((await range(second)).text).toBe("two");
      expect(await next.windows.read(THREAD, "other")).toBeUndefined();
      expect((await next.windows.read(THREAD, name))?.parts[0]?.versions.map(v => v.text)).toEqual(["one", "two"]);
      const target = artifactTarget(f.space, ticket.scope.generation, "list", [{}]);
      const list = await nested.run({ kind: "artifact", action: "list", target }, () => next.artifacts!.list(ticket.scope, {}));
      expect(list.items.map(a => a.artifact).sort()).toEqual(["beats", "group"]);
      readable = false;
      expect((await range(first)).text).toBeUndefined();
      expect(await next.windows.read(THREAD, name)).toBeUndefined();
      readable = true;
      const prior = registration.rights.window;
      registration.rights.window = "other";
      expect(await next.windows.read(THREAD, name)).toBeUndefined();
      registration.rights.window = prior;
      await resumed.revoke();
      expect(await next.windows.read(THREAD, name)).toBeUndefined();
    }));
    await next.close();
    const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
    const hold = await seats.hold(THREAD, seats.latest);
    try {
      const read = snapshot(hold.seat, new Budget({ scan: 32, bytes: 65536 }));
      for (const a of writes) {
        const row = await read<Operation>(effect, key(ticket.store, "operation", a.op));
        expect(row?.phase).toBe("closed");
        const stored = await read<{ receipt: Receipt }>(effect, key(ticket.store, "intent", a.op, 0));
        if (a.op === drift) {
          expect(stored?.receipt.state).toBe("refused");
          continue;
        }
        if (a.fences.length) expect(same(decision, { state: "committed", fence: a.fences[0]!.id, receipt: stored!.receipt })).toBe(true);
        expect(stored?.receipt).toMatchObject({ state: "committed", op: a.op, index: 0, attempt: "first",
          destinationRef: row!.targets[0]!.target });
      }
    } finally { hold.release(); await seats.close(); }
  } finally { await f.close(); }
});

test("consecutive chat and chatless Talk requests use their own SQLite conversation and Pi view", async () => {
  const f = await protectedTalk([{ pieces: [{ text: "Amber" }] }, { pieces: [{ text: "Blue" }] }]);
  const { space, generation, input, enroll } = f;
  try {
    const h = await f.reopen(owner => ({
      check: key => owner.user === USER && key.kind === "generation" && key.conversation > 0 && key.task > 0 ? "owned" : "unknown",
      interrupted: () => false,
    }));
    const authority = f.active.authority!;
    const acquire = authority.acquire.bind(authority);
    const send = async ({ chat, session }: RunScope, run: string, message: string) => {
      const grant = await f.sender({ ...input(run, talkUse(space, session, run, "keeper", message)), run,
        session, root: session, ...(chat === undefined ? { chat, turn: undefined } : { chat }), agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
      const sink = new WatchedSink();
      await grant.run(() => h.talk!({ user: USER, chat, session }, "keeper", message, sink));
      expect(sink.errors).toEqual([]);
      return sink.text;
    };
    expect(await send(THREAD, "first", "Beacon")).toBe("Amber");
    const shelf = await enroll({ ...input("shelf", readUse(space, "talk-head", "catalog", generation)),
      session: "catalog", root: "catalog", chat: undefined, turn: undefined });
    await shelf.run(async () => {
      const catalog = (await acquire())!;
      const release = Promise.withResolvers<void>();
      const order: string[] = [];
      const store = f.active.store;
      const set = store.set.bind(store);
      let held = false;
      store.set = async (scope, key, value) => {
        if (key.startsWith("durable/roots/") && value === "alone") {
          held = true;
          await release.promise;
        }
        return set(scope, key, value);
      };
      // Stop the real recorder inside its root write. Release it when the
      // second Pi work reaches the start marker, without a timer or retry.
      const watch = Seats.prototype.watchTalkStart;
      const join = spyOn(Seats.prototype, "watchTalkStart").mockImplementation(function (this: Seats, ...args) {
        const start = watch.apply(this, args);
        if (!start) return;
        return { ...start, async ready() {
          if (held) order.push("held");
          release.resolve();
          await start.ready();
          order.push("committed");
        } };
      });
      const record = f.active.trace.record!;
      f.active.trace.record = item => {
        if (item.event.kind === "call_started") {
          order.push("request");
          release.resolve();
        }
        record(item);
      };
      authority.acquire = async () => {
        const source = await acquire();
        if (source) return { ...source, catalog: { scope: catalog.scope, root: catalog.root, store: catalog.store },
          current: () => source.current() && catalog.current() };
      };
      try {
        expect(await send({ user: USER, session: "alone" }, "second", "Harbor")).toBe("Blue");
        expect(order).toEqual(["held", "committed", "request"]);
      } finally {
        release.resolve();
        join.mockRestore();
        store.set = set;
        f.active.trace.record = record;
        authority.acquire = acquire;
        catalog.release();
      }
    });
    expect(f.s.model.requests).toHaveLength(2);
    expect(JSON.stringify(f.s.model.requests[1]!.messages)).not.toContain("Beacon");
    await h.close();
    const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
    const hold = await seats.hold({ user: USER, session: "alone" }, seats.latest);
    try {
      const { seat } = hold;
      const id = await seat.find("talk:keeper", seat.own);
      const conversation = await seat.harness.conversation(id!, seat.own);
      const view = await conversation!.context(seat.own);
      expect(view.entries.map(e => e.kind).slice(0, 3)).toEqual(["rph.turn", "pi.system", "rph.input"]);
      expect(view.contributions[0]).toEqual([]);
      expect(view.entries.filter(e => e.kind === "rph.turn")).toHaveLength(1);
    } finally {
      await hold.letGo();
      await seats.close(true);
    }
  } finally { await f.close(); }
});

test("a failed protected Talk start writes no request even when the recorder fails before Pi starts", async () => {
  const f = await protectedTalk([]);
  try {
    const h = await f.reopen();
    const run = "missing";
    const sender = await f.sender({ ...f.input(run, talkUse(f.space, THREAD.session, run, "keeper", "Beacon")), run,
      agent: { id: "keeper-1", definition: "keeper" }, rights: [{ right: "start", state: "yes" }] });
    const store = f.active.store;
    const set = store.set.bind(store);
    let rejected = false;
    store.set = async (scope, key, value) => {
      if (key.startsWith("durable/roots/") && value === THREAD.session) {
        rejected = true;
        throw new Error("private-fixture-failure");
      }
      return set(scope, key, value);
    };
    const sink = new WatchedSink();
    try { await sender.run(() => h.talk!(THREAD, "keeper", "Beacon", sink)); }
    finally { store.set = set; }
    expect(rejected).toBe(true);
    expect(f.s.model.requests).toHaveLength(0);
    expect(sink.text).toBe("");
    expect(sink.errors).toMatchObject([{ detail: "stale" }]);
  } finally { await f.close(); }
});

test("the private delivery outbox requires the exact signed head and reopens after a lost stage acknowledgement", async () => {
  let outbox!: DeliveryOutbox;
  const access = new AsyncLocalStorage<{ lease: AuthorityLease; packet?: DeliveryPacket }>();
  const attempts: string[] = [];
  let action = "lost";
  let revoke = async () => {};
  const install = (host: FolderHost) => {
    const authority = host.authority!;
    const acquire = authority.acquire.bind(authority);
    // Pin the original signed writer and the independent operation together.
    authority.acquire = async () => {
      const original = await acquire();
      const permit = access.getStore()?.lease;
      if (!original || !permit) return original;
      return { ...original, use: permit.use, current: () => original.current() && permit.current() };
    };
    host.evidence!.connectOutbox = handle => { outbox = handle; };
    host.evidence!.publish = async (scope, event) => {
      const permit = access.getStore();
      if (!permit?.lease.current() || !permit.packet || !same(event, permit.packet.event) ||
        permit.packet.delivery.recipient !== permit.lease.actor || event.audience.includes(scope.principal)) throw new Error("forbidden");
      const packet = permit.packet;
      const { id, seq, sourceStore, generation } = event;
      let duplicate = false;
      // The destination fixture retains the event and its original stage together.
      await host.store.update(scope, "fixture/" + key(sourceStore, id), old => {
        if (!permit.lease.current() || old && old !== JSON.stringify(packet)) throw new Error("conflict");
        duplicate = !!old;
        return JSON.stringify(packet);
      });
      attempts.push((duplicate ? "duplicate-" : "recorded-") + packet.delivery.status);
      if (action === "lost") throw new Error("interrupted");
      if (action === "revoke") await revoke();
      return { id, seq: action === "wrong-seq" ? "0" : seq, generation, sourceStore, status: duplicate ? "duplicate" : "recorded",
        deliveryDigest: action === "absent" ? undefined : action === "different" ? digest(event) : digest(packet) };
    };
  };
  const fetch = Object.assign(async (_: unknown, init?: RequestInit) => {
    const sent = JSON.parse(String(init?.body)).messages;
    expect(sent[0].content).toBe("Amber");
    return new Response(anthropicStream(anthropicTurn({ text: "Green" })), { headers: { "content-type": "text/event-stream" } });
  }, { preconnect() {} });
  const f = await protectedTalk([], fetch, { files: {}, install });
  try {
    const h = await f.reopen();
    expect(h.evidence).not.toHaveProperty("flush");
    const saved = await h.models.save(USER, { provider: "anthropic", name: "Fixture", auth: "key", model: "claude-sonnet-4-5" }, "fixture-only");
    await h.models.setDefault(USER, saved.id);
    const { session } = THREAD;
    const run = "delivery";
    const agent = { id: "keeper-1", definition: "keeper" };
    const origin = { assignment: "thread", attempt: "first", session, talk: session, run };
    const use = talkUse(f.space, session, run, "keeper", "Beacon");
    const base = { ...f.input("seed", use), run, agent, origin, rights: [{ right: "start", state: "yes" }], files: ["@global/Ledger.md"] };
    const seed = await f.sender(base);
    const seats = new Seats(f.active.durable, f.active.log, DEFAULT_SETTINGS.durable);
    const stock = createStockEvidence({ env: f.active, producer: stockProducer(f.active, () => false).producer,
      seats, settings: () => DEFAULT_SETTINGS.durable });
    const part = await seed.run(async scope => stock.record(scope, use.target, async ({ seat, service }) => {
      const sources = await f.active.evidence!.resolve(scope, seed.basis.sources, agent.id);
      if (sources.status !== "resolved") throw new Error("unknown");
      const material = sources.sources[0]!;
      const id = await seat.conversation("talk:" + session + ":keeper", seat.own);
      return service.commit(scope, async (w, tx) => {
        const entry = await tx.appendEntry(id, { kind: "rph.input", model: [{ role: "user", content: "Amber", timestamp: 1 }] });
        await w.part(id, entry.id, "body", material, "Amber");
        const span = { from: 0, to: 5 };
        return { call: 1, fallback: false, role: "user" as const, id: "leaf", material,
          position: { message: 1, block: 0, entry: entry.id, span, part: "body", digest: material.source.digest, form: "whole" as const },
          wire: { path: ["messages", 0, "content"], span } };
      });
    })).finally(() => seats.close(true));
    const writer: import("../../src/hosts/folder/authority-producer").FolderProducerEnrollment = {
      ...base, grant: "writer", producer: { session, role: "lead", parts: [part], withdrawn: [], reads: [] },
    };
    let ticket = await f.enroll(writer);
    const sink = new WatchedSink();
    await ticket.run(() => h.talk!(THREAD, "keeper", "Beacon", sink));
    expect(sink.errors).toEqual([]);
    expect(sink.text).toBe("Green");
    const query = evidenceTarget({ scope: ticket.scope, actor: agent.id }, "coverage", [origin, agent.id, null]);
    let n = 0;
    const under = async <T>(use: Extract<AuthorityUse, { kind: "evidence" }>, fn: (s: TrustedRunScope) => Promise<T>, packet?: DeliveryPacket) => {
      const permit = await f.enroll({ ...base, grant: "action-" + (++n), access: use });
      const run = async () => {
        const lease = (await f.active.authority!.acquire())!;
        revoke = permit.revoke;
        try { return await ticket.run(scope => access.run({ lease, packet }, () => fn(scope))); }
        finally { lease.release(); }
      };
      return packet ? permit.publish(packet.event, run) : permit.run(run);
    };
    const read = { kind: "evidence" as const, action: "coverage" as const, target: query };
    const pending = () => under(read, outbox.pending);
    const send = (packet: DeliveryPacket) => under({ kind: "evidence", action: "publish", target: {
      space: f.space, kind: "delivery", id: packet.event.id, rev: packet.event.rev,
      digest: digest(packet.event), part: digest(packet),
    } }, outbox.flush, packet);
    await expect(ticket.run(outbox.flush)).rejects.toThrow("forbidden");
    await expect(under(read, outbox.flush)).rejects.toThrow("forbidden");
    const other = await f.enroll({ ...base, grant: "another", access: read });
    await expect(other.run(outbox.pending)).rejects.toThrow("forbidden");
    const owner = await f.enroll({ ...base, agent: undefined, rights: undefined, grant: "owner", access: { ...read,
      target: evidenceTarget({ scope: ticket.scope, actor: ticket.scope.principal }, "coverage", [origin, ticket.scope.principal, null]) } });
    await expect(owner.run(outbox.pending)).rejects.toThrow("forbidden");
    const first = (await pending())!;
    expect(first.delivery.status).toBe("offered");
    expect(first.task).toBeGreaterThan(0);
    expect(first.input).toBeGreaterThan(0);
    expect(first.event.audience).toEqual([agent.id]);
    await expect(send({ ...first, event: { ...first.event, audience: [ticket.scope.principal] } })).rejects.toThrow("forbidden");
    await expect(send({ ...first, delivery: { ...first.delivery, recipient: ticket.scope.principal } })).rejects.toThrow("forbidden");
    await expect(send({ ...first, task: first.task + 1 })).rejects.toThrow("forbidden");
    await expect(send({ ...first, input: first.input + 1 })).rejects.toThrow("forbidden");
    for (const change of [{ sourceStore: "other" }, { generation: "other" }, { work: { ...origin, attempt: "other" } }]) {
      await expect(send({ ...first, event: { ...first.event, ...change } })).rejects.toThrow("forbidden");
    }
    expect(attempts).toEqual([]);
    await expect(send(first)).rejects.toThrow("interrupted");
    const closed = outbox;
    const reopened = await f.reopen();
    ticket = await f.enroll(writer);
    await expect(under(read, closed.pending)).rejects.toThrow("forbidden");
    expect(await pending()).toEqual(first);
    for (action of ["absent", "different", "wrong-seq", "revoke"]) {
      await expect(send(first)).rejects.toThrow();
      expect(await pending()).toEqual(first);
    }
    action = "accept";
    expect(await send(first)).toBe(1);
    const second = (await pending())!;
    expect(second.delivery.status).toBe("admitted");
    expect(second.delivery.id).toBe(first.delivery.id);
    expect(second.event.id).not.toBe(first.event.id);
    await expect(send(first)).rejects.toThrow("forbidden");
    expect(await send(second)).toBe(1);
    for (const status of ["request-visible", "transport", "response"] as const) {
      const packet = (await pending())!;
      expect(packet.delivery.status).toBe(status);
      expect(await send(packet)).toBe(1);
    }
    expect(await pending()).toBeUndefined();
    expect(attempts).toEqual(["recorded-offered", ...Array(5).fill("duplicate-offered"),
      "recorded-admitted", "recorded-request-visible", "recorded-transport", "recorded-response"]);

    // The next genuine request has no binding for its reference. The offer
    // survives, but no observer may promote the unproved stage or skip it.
    base.run = origin.run = "unmapped";
    ticket = await f.sender({ ...base, grant: "unmapped", access: talkUse(f.space, session, base.run, "keeper", "Dawn") });
    const later = new WatchedSink();
    await ticket.run(() => reopened.talk!(THREAD, "keeper", "Dawn", later));
    expect(later.errors).toEqual([]);
    read.target = evidenceTarget({ scope: ticket.scope, actor: agent.id }, "coverage", [origin, agent.id, null]);
    const offered = (await pending())!;
    expect(offered.delivery.status).toBe("offered");
    expect(await send(offered)).toBe(1);
    await expect(pending()).rejects.toThrow("unknown");
    await expect(send(offered)).rejects.toThrow("forbidden");
    await expect(pending()).rejects.toThrow("unknown");
  } finally { await f.close(); }
});
