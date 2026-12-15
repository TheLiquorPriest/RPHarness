// A talk thread's run when its host stops RPH (`harness.close()`): the run is left where it stands,
// mid-call, parked in its database as a restart leaves it, its message told the application stopped
// (`closed`), and the close does not wait for its answer. At the next start the message, stored
// before the run, reads as unanswered, and the thread's next message's run takes it up. Every text is
// invented.
import { afterEach, expect, test } from "bun:test";
import { stat } from "node:fs/promises";
import type { RunScope } from "../../src/contract";
import { LiveDoc, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import { RunRecords } from "../../src/durable/runs";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { emitDeadTrace } from "../../src/harness/usage";
import { createHarness, observeWriter } from "../../src/index";
import { scriptedModel } from "../../src/testing/rig";
import { CHAT, gate, type Stage, stage, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper: you answer about the lighthouse.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

test("a talk's run mid-call when the host stops RPH is left parked, its message told the application stopped, and the close returns without its answer: at the next start its message reads unanswered, and the next message's run takes it up", async () => {
  // The model never answers the first call: only a stop ends it.
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: gate() }, { text: "Never written." }] }] }));
  const first = new WatchedSink();
  const talking = s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", first);
  while (s.model.requests.length === 0) await new Promise((done) => setImmediate(done));
  await s.harness.close();
  await talking;
  expect(first.errors.map((error) => error.code)).toEqual(["closed"]);
  expect(s.trace.of("run_ended")).toHaveLength(0);

  const model = scriptedModel([{ pieces: [{ text: "Both: the lamp is lit and the bell rang." }] }], { clock: s.clock });
  let next = 0;
  const again = createHarness(s.env, { models: { agentModel: async () => model.agentModel() }, ids: () => `again-${(next += 1)}` });
  try {
    const read = (await again.talks!.read(THREAD)).entries;
    expect(read.filter((entry) => entry.kind === "user")).toMatchObject([{ text: "Fixture: is the lamp lit?", unanswered: true }]);
    const sink = new WatchedSink();
    await again.talk!(THREAD, "keeper", "Fixture: and the bell?", sink);
    expect(sink.text).toBe("Both: the lamp is lit and the bell rang.");
    const asked = model.requests.at(-1)!.messages.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => (part.type === "text" ? part.text : "")).join("")));
    expect(asked).toEqual(expect.arrayContaining(["Fixture: is the lamp lit?", "Fixture: and the bell?"]));
  } finally {
    await again.close();
  }
});

test("a saved Stop survives unknown and held writers and ends only the interrupted generation once", async () => {
  const s = open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: gate() }] }] });
  const talking = s.harness.talk!(THREAD, "keeper", "Light", new WatchedSink());
  await s.trace.seen(r => r.event.kind === "call_started");
  const run = s.trace.of("run_started")[0]!.run;
  await s.harness.close();
  await talking;
  const ended: string[] = [];
  let conversation!: ConversationId;
  let task!: TaskId;
  for (const state of ["save", "unknown", "held", "owned", "again"] as const) {
    const records = new RunRecords(s.host.store, s.host.log, s.host.durable);
    const seats = new Seats(s.host.durable, s.host.log, DEFAULT_SETTINGS.durable, undefined, { records });
    const port = s.host.durable!;
    const { dev, ino } = await stat(await port.file({ user: USER, chat: CHAT }), { bigint: true });
    const account = { user: USER, host: "harbour", generation: "g1", principal: "keeper",
      grant: { space: CHAT, kind: "writer", id: "keeper", rev: "one", digest: "first" } };
    const signal = new AbortController().signal;
    const authority = {
      current: () => ({ scope: account, chat: CHAT, session: THREAD.session, store: "book", writer: "primary",
        history: [], file: { dev, ino }, barred: true }),
      original: () => undefined,
    };
    const observed = await observeWriter(port, authority, signal);
    seats.guardRecovery({
      acquire: async () => undefined, inventory: () => "ready",
      seat: owner => state === "owned" ? observed.writer.current() && {
        interrupted: observed.writer.interrupted,
        check(key) {
          expect(observed.writer.check({ ...key, task: key.task + 1 })).toBe("unknown");
          return observed.writer.check({ ...key });
        },
      } : ({
        check(key) {
          if (owner.user !== USER || owner.chat !== CHAT || owner.session !== THREAD.session ||
              key.kind !== "generation" || key.conversation !== conversation || key.task !== task) return "unknown";
          if (state === "save") return "unknown";
          return state === "again" ? "owned" : state;
        },
        interrupted: id => id === run,
      }),
    });
    seats.talkAborted = async (_, about, _dead, status, settle) => {
      await settle();
      expect(about.run).toBe(run);
      ended.push(status);
    };
    try {
      if (state === "owned") {
        let tries = 0;
        seats.beforeStandingResume = async () => {
          expect(observed.writer.current()).toBeDefined();
          await expect(observed.pending("g1", undefined, 1, 65536, signal)).rejects.toThrow("unavailable");
          if (++tries === 1) throw new Error("interrupted");
        };
        await expect(seats.hold(THREAD, seats.latest)).rejects.toThrow("interrupted");
        expect((await records.stopsOf(THREAD)).get(conversation)?.has(run)).toBe(true);
        expect(ended).toEqual([]);
        expect(observed.writer.interrupted(run)).toBe(false);
        expect((await records.waiting(USER, CHAT, () => false)).some(entry => entry.run === run)).toBe(true);
        expect(observed.writer.check({ task, conversation, kind: "generation" })).toBe("unknown");
      }
      const held = await seats.hold(THREAD, seats.latest);
      const { seat } = held;
      try {
        const found = await seat.find(`talk:${THREAD.session}:keeper`, seat.own);
        expect(found).toBeDefined();
        const live = (await seat.harness.snapshot(LiveDoc, found!, seat.own))?.run;
        if (state === "save") {
          conversation = found!;
          task = live!.taskId;
          expect(await records.stopAtOpen(THREAD, conversation, run)).toBe(true);
        } else if (state === "unknown" || state === "held") {
          expect(live?.taskId).toBe(task);
          expect(ended).toEqual([]);
          expect(() => seats.claimRecovery(seat, conversation, () => true)).toThrow("seat-authority");
        } else {
          expect(observed.writer.check({ task, conversation, kind: "generation" })).toBe("unknown");
          expect(await observed.pending("g1", undefined, 1, 65536, signal)).toEqual({ done: true, items: [] });
          await expect(observed.pending("g1", { op: run, index: 0 }, 1, 65536, signal)).rejects.toThrow();
          await expect(observeWriter({ ...port }, authority, signal)).rejects.toThrow();
          expect(live).toBeUndefined();
          expect((await seat.harness.getTask(task, seat.own))?.state).toMatchObject({ status: "terminal", outcome: { status: "aborted" } });
          expect(ended).toEqual(["stopped"]);
        }
        expect((await records.stopsOf(THREAD)).get(conversation)?.has(run) ?? false).toBe(state !== "owned" && state !== "again");
      } finally { await held.letGo(); }
    } finally {
      observed.close();
      expect(observed.writer.current()).toBeUndefined();
      await seats.close(true);
      await records.close();
    }
  }
  expect(s.model.requests).toHaveLength(1);
});

test("an interrupted request starts its host suffix beyond the published recovery cut", () => {
  const sequence: number[] = [];
  emitDeadTrace({ run: "retained", scope: THREAD, agent: { id: "keeper-1", definition: "keeper" }, calls: [], answers: [],
    afterSeq: 39, cut: { call: 4, at: "text", takenUp: false } }, [], record => sequence.push(record.seq), 123);
  expect(sequence).toEqual([40]);
});

test("two Stops after reopening end a parked talk once and leave a durable terminal after the prior sequence", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ hold: gate() }] }, { pieces: [{ text: "Fixture reply" }] }] }));
  const talk = s.harness.talk!(THREAD, "keeper", "Fixture lantern", new WatchedSink());
  await s.trace.seen(r => r.event.kind === "call_started");
  const run = s.trace.of("run_started")[0]!.run;
  await s.restart(true);
  await talk;
  const prior = Math.max(...s.trace.records.filter(r => r.run === run).map(r => r.seq));
  expect(s.trace.of("run_ended")).toHaveLength(0);
  const stopped = await Promise.all([s.harness.talks!.stop(THREAD), s.harness.talks!.stop(THREAD)]);
  expect(stopped.filter(Boolean)).toHaveLength(1);
  const ends = s.trace.of("run_ended").filter(r => r.run === run);
  expect(ends).toHaveLength(1);
  expect(ends[0]?.event).toMatchObject({ outcome: { status: "stopped" } });
  expect(ends[0]!.seq).toBeGreaterThan(prior);
  await s.restart(true);
  const records = await s.harness.watches.runRecords(USER, { chat: CHAT, session: THREAD.session, run });
  expect(records.filter(r => r.event.kind === "run_ended")).toEqual(ends);
  const recovered = s.trace.records.filter(r => r.run === run && r.seq > prior);
  expect(recovered.map(r => r.seq)).toEqual(recovered.map((_, i) => prior + i + 1));
  expect(records.filter(r => r.seq > prior).map(r => [r.seq, r.event.kind])).toEqual(recovered.map(r => [r.seq, r.event.kind]));
  expect(s.trace.records.filter(r => r.run === run).map(r => r.seq)).toEqual(s.trace.records.filter(r => r.run === run).map((_, i) => i + 1));
  expect(records.every((record, i) => !i || record.seq > records[i - 1]!.seq)).toBe(true);
  expect(await s.harness.talks!.stop(THREAD)).toBe(false);
  expect(s.trace.of("run_ended").filter(r => r.run === run)).toHaveLength(1);
  const retry = new WatchedSink();
  await s.harness.talk!(THREAD, "keeper", "Fixture retry", retry);
  expect(retry.text).toBe("Fixture reply");
  const terminal = s.trace.of("run_ended").filter(r => r.run !== run);
  expect(terminal).toHaveLength(1);
  expect(terminal[0]?.event).toMatchObject({ outcome: { status: "released", released: true } });
  expect(s.trace.of("run_ended").filter(r => r.run === run)).toHaveLength(1);
});
