// Chunked append-only trace storage (`TRACE_CHUNK`, 128 records per page) and fast readRun/readTurn
// without full deep-clone overhead, including legacy pre-4.14 inline `TRACE_RUN.records`
// compatibility and persistence across seat reopen. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Activity } from "../../src/durable/activity";
import type { JobState, TraceRecord } from "../../src/contract";
import { Seats } from "../../src/durable/seats";
import { type StoredRunTrace, TRACE_CHUNK, TRACE_CHUNK_SIZE, TRACE_RUN, TraceRecorder } from "../../src/durable/trace";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { createFolderHost } from "../../src/hosts/folder";

const dirs: string[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function makeRecord(run: string, seq: number, turn: string): TraceRecord {
  return {
    run,
    seq,
    at: 1_700_000_000_000 + seq * 10,
    scope: { user: "reader", chat: "c-1", session: "s-1", turn },
    agent: { id: "lead-1", definition: "lead" },
    event:
      seq % 3 === 0
        ? {
            kind: "tool_ended",
            callId: `call-${seq}`,
            tool: "file_read",
            result: { content: [{ type: "text", text: `Fixture payload for seq ${seq}` }] },
            clean: true,
            endedRun: false,
            ms: 12,
          }
        : {
            kind: "tool_started",
            callId: `call-${seq}`,
            tool: "file_read",
            args: { path: `fixture/file-${seq}.md` },
          },
  };
}

async function seedChat(dir: string, chat: string): Promise<void> {
  const folder = join(dir, "host", "chats", chat);
  await mkdir(folder, { recursive: true });
  await Bun.write(join(folder, "chat.json"), JSON.stringify({ character: "harbour", user: "reader" }));
}

test("separate unseated trace batches retire only the exact terminal job and leave open-seat history intact", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-trace-jobs-"));
  dirs.push(dir);
  await seedChat(dir, "c-1");
  const host = await createFolderHost({ dir, user: "reader", durable: true });
  const owner = { user: "reader", chat: "c-1", session: "s-1" };
  const activity = new Activity("fixture", () => "ready");
  const scope = { ...owner, host: "fixture", principal: "p", generation: "g",
    grant: { space: "room", kind: "grant", id: "reader", rev: "1", digest: "d" } };
  const seats = new Seats(host.durable, host.log, DEFAULT_SETTINGS.durable, undefined, { activity });
  const recorder = new TraceRecorder({ seats, store: host.store, log: host.log });
  cleanups.push(async () => {
    recorder.close();
    await seats.close();
    await host.close();
  });
  function job(run: string, seq: number, state: JobState, turn = "turn", id = run): TraceRecord {
    const record = makeRecord(run, seq, turn);
    return { ...record, event: { kind: "job", job: { id, scope: record.scope, state, startedBy: "user",
      started: 1, usage: emptyUsage(), agent: "lead", brief: "1" } } };
  }
  const unrelated = job("other", 1, "held");
  const differentTurn = job("first", 2, "queued", "other");
  const mismatch = job("other", 2, "cancelled", "turn", "first");
  const wrongSession = { ...job("other", 3, "done"), scope: { ...owner, session: "else", turn: "turn" } };
  const separate = makeRecord("first", 5, "turn");
  recorder.record(job("first", 1, "queued"));
  recorder.record(separate);
  recorder.record(unrelated);
  recorder.record(differentTurn);
  const earlier = recorder.flush(owner);
  recorder.record(mismatch);
  recorder.record(wrongSession);
  recorder.record(job("first", 3, "cancelled"));
  const terminal = recorder.flush(owner);
  const later = job("first", 4, "queued");
  recorder.record(later);
  await Promise.all([earlier, terminal]);
  expect(activity.snapshot(scope)).toMatchObject({ state: "busy", pendingWrites: 6 });

  const held = await seats.hold(owner, seats.latest, "work");
  try {
    const kept = [job("open", 1, "queued"), job("open", 2, "cancelled")];
    for (const record of kept) recorder.record(record);
    await recorder.flush(owner);
    const read = (run: string) => recorder.readRun(owner.user, { ...owner, run }, { traffic: true });
    expect(await read("open")).toEqual(kept);
    expect(await read("other")).toEqual([unrelated, mismatch, wrongSession]);
    expect(await read("first")).toEqual([differentTurn, later, separate]);
    expect(activity.snapshot(scope)).toMatchObject({ state: "idle" });
  } finally { held.release(); }
});

test("chunked trace storage spans multiple 128-record pages, reads identically via readTurn and readRun(from), and survives restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-trace-chunks-"));
  dirs.push(dir);
  await seedChat(dir, "c-1");
  const host = await createFolderHost({ dir, user: "reader" });
  const owner = { user: "reader", chat: "c-1", session: "s-1" };
  const turn = "t-chunks";
  const run = "run-chunks-1";
  const total = TRACE_CHUNK_SIZE * 2 + 44; // 300 records -> 3 chunks (128, 128, 44)

  const openRecorder = () => {
    const seats = new Seats(host.durable, host.log, DEFAULT_SETTINGS.durable);
    const recorder = new TraceRecorder({ seats, store: host.store, log: host.log });
    seats.onSeatOpened = (o) => recorder.notifySeatOpened(o);
    seats.beforeClose = (seat, o) => recorder.flushOnSeat(seat, o);
    return { seats, recorder };
  };

  // Writer session: emit 300 records onto an open seat.
  const first = openRecorder();
  cleanups.push(async () => {
    first.recorder.close();
    await first.seats.close();
  });
  const held = await first.seats.hold(owner, first.seats.latest, "work");
  for (let seq = 1; seq <= total; seq += 1) {
    first.recorder.record(makeRecord(run, seq, turn));
  }
  await first.recorder.flush(owner);

  // Inspect stored durable docs: TRACE_RUN holds compact chunk metadata, TRACE_CHUNK holds 3 pages.
  const runDoc = (await held.seat.harness.snapshot(TRACE_RUN, run, held.seat.own)) as unknown as StoredRunTrace;
  expect(runDoc.records).toEqual([]);
  expect(runDoc.chunks).toEqual([
    { minSeq: 1, maxSeq: 128, count: 128 },
    { minSeq: 129, maxSeq: 256, count: 128 },
    { minSeq: 257, maxSeq: 300, count: 44 },
  ]);
  const chunkKeys = await held.seat.keysOf(TRACE_CHUNK.definition.kind);
  expect(chunkKeys).toEqual([`${run}:0`, `${run}:1`, `${run}:2`]);

  // readTurn, readRun, readRun({ from }), and traffic: false all return exact expected records.
  const allTurn = await first.recorder.readTurn({ user: "reader", chat: "c-1", session: "s-1", turn });
  expect(allTurn).toHaveLength(total);
  expect(allTurn[0]!.seq).toBe(1);
  expect(allTurn.at(-1)!.seq).toBe(total);

  const fromTail = await first.recorder.readRun("reader", { chat: "c-1", session: "s-1", run }, { from: 260 });
  expect(fromTail).toHaveLength(total - 260 + 1);
  expect(fromTail[0]!.seq).toBe(260);
  expect(fromTail.at(-1)!.seq).toBe(300);

  // Stripping traffic must not mutate the underlying snapshot records.
  const noTraffic = await first.recorder.readRun("reader", { chat: "c-1", session: "s-1", run }, { traffic: false, from: 298 });
  expect(noTraffic).toHaveLength(3);
  expect(noTraffic[2]!.event).toMatchObject({ kind: "tool_ended", result: { content: [] } });
  const withTraffic = await first.recorder.readRun("reader", { chat: "c-1", session: "s-1", run }, { traffic: true, from: 298 });
  expect(withTraffic[2]!.event).toMatchObject({ kind: "tool_ended", result: { content: [{ type: "text", text: "Fixture payload for seq 300" }] } });

  held.release();
  await first.recorder.settled();
  first.recorder.close();
  await first.seats.close();
  cleanups.pop();

  // Reopen in a fresh Seats + TraceRecorder (simulating process restart) and verify identical reads.
  const second = openRecorder();
  cleanups.push(async () => {
    second.recorder.close();
    await second.seats.close();
  });
  const afterRestartTurn = await second.recorder.readTurn({ user: "reader", chat: "c-1", session: "s-1", turn });
  expect(afterRestartTurn).toHaveLength(total);
  expect(afterRestartTurn.map((r) => r.seq)).toEqual(Array.from({ length: total }, (_, i) => i + 1));

  const afterRestartFrom = await second.recorder.readRun("reader", { chat: "c-1", session: "s-1", run }, { from: 128 });
  expect(afterRestartFrom).toHaveLength(total - 128 + 1);
  expect(afterRestartFrom[0]!.seq).toBe(128);
  expect(afterRestartFrom.at(-1)!.seq).toBe(300);
});

test("legacy pre-4.14 inline TRACE_RUN records and new chunked records read back seamlessly in order", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-trace-legacy-"));
  dirs.push(dir);
  await seedChat(dir, "c-1");
  const host = await createFolderHost({ dir, user: "reader" });
  const owner = { user: "reader", chat: "c-1", session: "s-1" };
  const turn = "t-legacy";
  const run = "run-legacy-1";

  const seats = new Seats(host.durable, host.log, DEFAULT_SETTINGS.durable);
  const recorder = new TraceRecorder({ seats, store: host.store, log: host.log });
  seats.onSeatOpened = (o) => recorder.notifySeatOpened(o);
  seats.beforeClose = (seat, o) => recorder.flushOnSeat(seat, o);
  cleanups.push(async () => {
    recorder.close();
    await seats.close();
  });

  const held = await seats.hold(owner, seats.latest, "work");
  // Seed legacy pre-4.14 inline records directly in TRACE_RUN.
  await held.seat.harness.commit(async (tx) => {
    const doc = (await tx.doc(TRACE_RUN, run, null)) as unknown as StoredRunTrace;
    doc.v = 1;
    doc.run = run;
    doc.scope = { user: "reader", chat: "c-1", session: "s-1", turn };
    doc.turn = turn;
    doc.records = [makeRecord(run, 1, turn), makeRecord(run, 2, turn)];
  }, held.seat.own);

  // Append new chunked records via TraceRecorder.
  recorder.record(makeRecord(run, 3, turn));
  recorder.record(makeRecord(run, 4, turn));
  await recorder.flush(owner);

  const all = await recorder.readRun("reader", { chat: "c-1", session: "s-1", run });
  expect(all.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
  const fromThree = await recorder.readRun("reader", { chat: "c-1", session: "s-1", run }, { from: 3 });
  expect(fromThree.map((r) => r.seq)).toEqual([3, 4]);
  held.release();
});

import { emptyUsage } from "../../src/loop";
import { appendStream, appendTraces, parkRun, traceDetail, traceReads } from "../../src/durable/trace-index";
import { beginTalk, matchesTalkStop, TalkIndex, talkReads } from "../../src/durable/talk-index";
import { talkEntries } from "../../src/harness/talk";
import { aliasField, get, key, Read, type ReadHost, source, writeField } from "../../src/durable/read-index";
import type { TrustedRunScope } from "../../src/contract";

test("scoped Pi pages pin the cut, seek past filtered gaps and retain independent stream offsets on reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-trace-index-"));
  dirs.push(dir);
  await seedChat(dir, "c-1");
  const host = await createFolderHost({ dir, user: "reader" });
  const owner = { user: "reader", chat: "c-1", session: "s-1" };
  const path = { space: "room", branch: "b", epoch: "e" };
  const scope: TrustedRunScope = { ...owner, host: "fixture", principal: "p", generation: "g", path,
    grant: { space: "room", kind: "grant", id: "reader", rev: "1", digest: "d" } };
  const limits = { scan: 5, rows: 4, chunk: 16, preview: 8, bytes: 4096 };
  let seats = new Seats(host.durable, host.log, DEFAULT_SETTINGS.durable);
  cleanups.push(() => seats.close());
  const read: ReadHost = {
    hold: () => seats.hold(owner, seats.latest),
    allowed: s => s.principal === scope.principal,
    limits: () => limits, signingKey: crypto.getRandomValues(new Uint8Array(32)),
  };
  const watches = traceReads(read);
  const talks = talkReads(read, () => "unknown");
  const run = "r";
  const target = { scope, run, generation: "g" };
  const held = await seats.hold(owner, seats.latest, "work");
  const seat = held.seat;
  const trace = (seq: number) => ({ scope, limits, record: { run, seq, scope: owner, path, generation: "g", at: 10,
    event: { kind: "paused" as const, call: seq } } });
  const piece = { run, scope: owner, path, generation: "g", agent: "a", call: 1, attempt: 1, at: 1, fromSeq: 1, toSeq: 2 };
  try {
    const ingest = Array.from({ length: 80 }, (_, i) => trace(i * 2 + 1));
    await expect(seat.harness.commit(tx => appendTraces(tx, ingest), seat.own)).rejects.toThrow("trace-budget");
    for (let i = 0; i < ingest.length; i += limits.scan) {
      await seat.harness.commit(tx => appendTraces(tx, ingest.slice(i, i + limits.scan)), seat.own);
    }
    await seat.harness.commit(async tx => {
      await appendStream(tx, scope, { ...piece, text: "world", textAt: 6, thinking: "wait", thinkingAt: 0 }, limits);
      for (let i = 0; i < 43; i++) {
        const session = "s-" + i;
        await beginTalk(tx, { ...scope, session }, { session, chat: owner.chat, opened: 100, last: 101, state: "open", agent: "a", first: "🙂".repeat(24) }, limits);
      }
    }, seat.own);
    const immutable = key("complete");
    const alias = key("alias");
    await seat.harness.commit(async tx => {
      await writeField(tx, immutable, "abcde", 3);
      await aliasField(tx, immutable, alias);
    }, seat.own);
    const snapshot = seat.harness.snapshot.bind(seat.harness);
    let paused = true;
    seat.harness.snapshot = new Proxy(snapshot, { async apply(fn, context, args) {
      const result = await Reflect.apply(fn, context, args);
      if (paused && args[1] === alias) {
        paused = false;
        await seat.harness.commit(tx => writeField(tx, immutable, "X", 3, 2, false), seat.own);
      }
      return result;
    } });
    try {
      const mixed = await new Read(read, scope, {}).range(alias, "text", undefined, 0, 5);
      expect(mixed.unavailable).toBe("unreadable");
      expect(mixed.text).toBeUndefined();
      expect(await get(seat, key(immutable, 0))).toMatchObject({ text: "abc" });
      expect((await new Read(read, scope, {}).range(immutable, "text", undefined, 0, 5)).unavailable).toBe("unreadable");
    } finally { seat.harness.snapshot = snapshot; }
    await expect(seat.harness.commit(tx => appendStream(tx, scope, { ...piece, text: "a".repeat(5000), textAt: 0 }, limits), seat.own)).rejects.toThrow("stream-budget");
    await expect(seat.harness.commit(tx => appendTraces(tx, [trace(200)], AbortSignal.abort()), seat.own)).rejects.toThrow();
    await expect(seat.harness.commit(tx => appendTraces(tx, [{ ...trace(201), scope: { ...scope, path: { ...path, branch: "" } } }]), seat.own)).rejects.toThrow("trace-scope");
    const execution = "talk-current";
    const view = { session: scope.session, chat: scope.chat, opened: 100, last: 101, state: "open" as const, agent: "a", first: "🙂".repeat(24) };
    await seat.harness.commit(tx => beginTalk(tx, scope, view, limits, execution), seat.own);
    let allowed = true;
    const recorder = new TraceRecorder({ seats, store: host.store, log: host.log,
      writable: (issuer, current, proof) => allowed && issuer === scope && current === seat && (!proof || proof(issuer, current)),
      project: record => {
      const { event, ...common } = record;
      if (event.kind === "run_started" || event.kind === "run_ended" || event.kind === "paused") return { scope, limits, record: { ...common, path, generation: "g", event } };
    } });
    const active = talkReads(read, () => "active");
    const parked = talkReads(read, () => "parked");
    const start = { ...trace(1).record, run: execution, event: { kind: "run_started" as const, run: "talk" as const, lead: "a" } };
    expect(() => recorder.record({ ...start, scope: { ...owner, session: "else" } })).toThrow("trace-projection");
    expect(() => recorder.stream(scope, { ...piece, generation: "else", text: "abc", textAt: 0 }, limits)).toThrow("stream-scope");
    recorder.record(start);
    await recorder.flush(owner);
    expect(await active.head(scope)).toMatchObject({ view: { run: execution }, stoppable: { run: execution, generation: "g" } });
    const live = { ...target, run: execution };
    const parent = { run: execution, agent: "a", call: "second-visit" };
    const helper = { id: "b", definition: "reader", parent: "a" };
    recorder.record({ ...trace(2).record, run: execution, agent: helper, parent });
    await recorder.flush(owner);
    const committed = await watches.tracePage(live, { fields: "none" });
    expect(committed.high).toBe(2);
    expect(committed.items[0]?.parent).toBeUndefined();
    expect(committed.items[1]).toMatchObject({ seq: 2, agent: helper, parent });
    expect(committed.items[1]?.detail).toBeUndefined();
    await seat.harness.commit(tx => parkRun(tx, scope, execution), seat.own);
    expect((await watches.runHeads(scope, execution, {})).items[0]?.state).toBe("parked");
    const resting = await parked.head(scope);
    expect(resting).toMatchObject({ stoppable: { run: execution, generation: "g" } });
    if (!("view" in resting)) throw new Error("park");
    expect(resting.view.run).toBeUndefined();
    const command = { kind: "stopTalk" as const, session: scope.session, run: execution, generation: scope.generation, rev: resting.rev };
    expect(await seat.harness.commit(tx => matchesTalkStop(tx, scope, command), seat.own)).toBe(true);
    for (const wrong of [{ generation: "else" }, { run: "else" }, { rev: "else" }, { session: "else" }]) {
      expect(await seat.harness.commit(tx => matchesTalkStop(tx, scope, { ...command, ...wrong }), seat.own)).toBe(false);
    }
    recorder.record({ ...start, seq: 3, event: { kind: "run_ended", outcome: { status: "stopped", released: false, usage: emptyUsage() } } });
    await recorder.flush(owner);
    let currentGrant = true;
    recorder.stream(scope, { ...piece, text: "gone", textAt: 0, attempt: 5 }, limits, () => currentGrant);
    recorder.stream(scope, { ...piece, text: "kept", textAt: 0, attempt: 6 }, limits, () => true);
    currentGrant = false;
    await recorder.flush(owner);
    expect((await watches.streamRange(target, "a", 1, 5, "text", 0, 4)).unavailable).toBe("unknown");
    expect((await watches.streamRange(target, "a", 1, 6, "text", 0, 4)).text).toBe("kept");
    recorder.stream(scope, { ...piece, text: "revoked", textAt: 0, attempt: 4 }, limits, () => true);
    allowed = false;
    await recorder.flush(owner);
    expect((await watches.streamRange(target, "a", 1, 4, "text", 0, 7)).unavailable).toBe("unknown");
    recorder.close();
    const ended = await parked.head(scope);
    if ("view" in ended) expect(ended.stoppable).toBeUndefined();
    expect(await seat.harness.commit(tx => matchesTalkStop(tx, scope, command), seat.own)).toBe(false);
    expect((await watches.runHeads(scope, execution, {})).items[0]?.state).toBe("ended");
    const conversation = await seat.conversation("talk:s-1:a", seat.own);
    const index = new TalkIndex(seat, scope, conversation, "a", { scope: () => scope, limits: () => limits, writable: () => true }, talkEntries);
    const finish = index.follow();
    await seat.give(conversation, { role: "user", content: "one", timestamp: 100 }, seat.own);
    await seat.give(conversation, { role: "user", content: "two", timestamp: 100 }, seat.own);
    await finish();
    expect((await talks.page(scope, {})).items.map(row => row.excerpt)).toEqual(["one", "two"]);
    // A read-only broker must not borrow a mutable Seat or close the writer.
    const observer = new Seats({ ...host.durable!, readOnly: true }, host.log, DEFAULT_SETTINGS.durable);
    try {
      await expect(observer.hold(owner, observer.latest)).rejects.toBeDefined();
      expect(observer.size).toBe(0);
    } finally { await observer.close(true); }
    // An independent grant can use the authenticated writer's existing hold for a bounded snapshot.
    const reader = traceReads({ ...read, hold: async () => (await seats.holdIfOpen(owner))!,
      allowed: (s, current, access) => s.principal === "observer" && current === seat && access === "summary" });
    const observed = { ...target, scope: { ...scope, principal: "observer" } };
    expect((await reader.tracePage(observed, { limit: 1 })).items[0]?.seq).toBe(1);
    expect((await reader.tracePage(observed, { fields: "all" })).unavailable).toBe("forbidden");
    const delayed = Promise.withResolvers<typeof held>();
    const cancel = new AbortController();
    const aborted = traceReads({ ...read, hold: () => delayed.promise }).tracePage(target, { signal: cancel.signal });
    cancel.abort();
    expect((await aborted).unavailable).toBe("cancelled");
    const released = Promise.withResolvers<void>();
    delayed.resolve({ ...held, release: () => released.resolve() });
    await released.promise;
    expect((await watches.tracePage(target, { bytes: 32 })).unavailable).toBe("overloaded");
    const partial = await watches.streamRange(target, "a", 1, 1, "text", 0, 11);
    expect(partial.missing).toEqual([{ from: 0, to: 6 }]);
    expect(partial.next).toBe(6);
    expect((await watches.streamRange(target, "a", 1, 1, "text", 6, 11, { cursor: partial.cursor })).text).toBe("world");
    expect((await watches.streamRange(target, "a", 1, 1, "text", 7, 11, { cursor: partial.cursor })).unavailable).toBe("stale");
    await seat.harness.commit(async tx => {
      await appendStream(tx, scope, { ...piece, text: "hello wo", textAt: 0 }, limits);
      await appendStream(tx, scope, { ...piece, text: "hello wo", textAt: 0 }, limits);
      await appendStream(tx, scope, { ...piece, attempt: 3, text: "hello wo", textAt: 0 }, limits);
      await appendStream(tx, scope, { ...piece, attempt: 3, text: "foo", textAt: 2 }, limits);
    }, seat.own);
    expect((await watches.streamRange(target, "a", 1, 1, "text", 6, 11, { cursor: partial.cursor })).unavailable).toBe("stale");
    expect((await watches.streamRange(target, "a", 1, 3, "text", 0, 8)).unavailable).toBe("unreadable");
  } finally {
    held.release();
  }
  const query = { after: 120, seqs: [133, 139] };
  const first = await watches.tracePage(target, query);
  expect(first).toMatchObject({ items: [], through: 129, high: 159, more: true });
  const another = await seats.hold(owner, seats.latest, "work");
  try {
    await another.seat.harness.commit(tx => appendTraces(tx, [trace(130), trace(170)]), another.seat.own);
  } finally {
    another.release();
  }
  await seats.close();
  seats = new Seats({ ...host.durable!, readOnly: true }, host.log, DEFAULT_SETTINGS.durable);
  const resumed = await watches.tracePage(target, { ...query, cursor: first.next });
  expect(resumed.items.map(row => row.seq)).toEqual([133, 139]);
  expect(resumed.high).toBe(159);
  const ref = resumed.items[0]!.detail!;
  const span = { from: 0, to: 10 };
  const historical = { ...target, scope: { ...scope, generation: "current" } };
  const restricted: ReadHost = { ...read, allowed: (s, _seat, _access, execution) =>
    s.generation === "current" && execution?.run === run && execution.generation === "g" };
  expect((await traceDetail(restricted, historical, ref, "event", span)).text).toBeDefined();
  for (const bad of [{ generation: "" }, { run: "" }, { scope: { ...scope, path: { ...path, branch: "" } } }]) {
    expect((await traceDetail(read, { ...target, ...bad }, ref, "event", span)).unavailable).toBe("forbidden");
  }
  expect((await traceDetail(read, target, { ...ref, part: "else" }, "event", span)).unavailable).toBe("forbidden");
  expect((await traceDetail(read, target, ref, "else", span)).unavailable).toBe("forbidden");
  expect((await watches.tracePage(target, { after: 20, before: 19 })).unavailable).toBe("unavailable");
  expect((await watches.tracePage(target, { ...query, cursor: first.next + "!" })).unavailable).toBe("stale");
  expect((await watches.tracePage({ ...target, scope: { ...scope, grant: { ...scope.grant, rev: "2" } } }, { ...query, cursor: first.next })).unavailable).toBe("stale");
  expect(Buffer.from(first.next!, "base64url").toString()).not.toContain("0000000000000129");
  expect((await watches.tracePage(target, { ...query, after: 119, cursor: first.next })).unavailable).toBe("stale");
  expect((await watches.tracePage({ ...target, generation: "old" }, {})).unavailable).toBe("unknown");
  expect((await watches.tracePage({ ...target, scope: { ...scope, principal: "other" } }, {})).unavailable).toBe("forbidden");
  expect((await watches.tracePage(target, { signal: AbortSignal.abort() })).unavailable).toBe("cancelled");
  expect((await watches.runHeads(scope, run, {})).items[0]?.high).toBe(170);
  expect((await watches.streamRange(target, "a", 1, 1, "text", 0, 11)).text).toBe("hello world");
  expect((await watches.streamRange(target, "a", 1, 1, "thinking", 0, 4)).text).toBe("wait");
  expect((await watches.streamRange(target, "a", 1, 2, "text", 0, 2)).unavailable).toBe("unknown");
  const descending = await talks.heads(owner.user, { scope, chat: owner.chat }, {});
  expect(descending.more).toBe(true);
  const forward = { cursor: descending.next };
  expect((await new Read(read, scope, forward).page(key("heads", source(scope)), forward)).unavailable).toBe("stale");
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await talks.heads(owner.user, { scope, chat: owner.chat }, { cursor });
    for (const head of page.items) seen.add(head.view.session);
    cursor = page.next;
  } while (cursor && seen.size <= 43);
  expect(seen.size).toBe(43);
  const head = await talks.head(scope);
  if (!("first" in head) || !head.first) throw new Error("head");
  expect(head.first.preview).toBe("🙂".repeat(4));
  expect((await talks.entryRange(scope, "first", "text", head.first.detail.rev, 12, 26)).text).toBe("🙂".repeat(7));
});
