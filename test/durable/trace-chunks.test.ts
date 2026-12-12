// Chunked append-only trace storage (`TRACE_CHUNK`, 128 records per page) and fast readRun/readTurn
// without full deep-clone overhead, including legacy pre-4.14 inline `TRACE_RUN.records`
// compatibility and persistence across seat reopen. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TraceRecord } from "../../src/contract";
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
