// A standing session's record on its own seat (build 3, task 3.2): stretches recorded under the turns
// that caused them, each starting from the session's work as the line of its turn stands. Two
// stretches under two turns, the second from the first's work; a swiped turn's sibling from the first
// alone, and the swiped attempt shown again from its own; a stretch of an earlier turn that ran after
// a later one laid after the later one's work on its line; a flipped earlier swipe; a stretch killed
// in the middle, settled `cut` with its inbox whole when its database is opened again (this file run
// again as the process that is killed, `STANDING_CHILD`), and the same left by the build before the
// seat ran on the real model (`STANDING_EARLIER`); and a branch's first open, which copies the
// source's database and starts as it stood at the branch point. What a stretch was handed is held
// only while the work holds the input that carried it: a compaction's summary in its place, or a
// stop before it was laid, holds none of it, and a stretch stopped so gives its words back. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LiveDoc, type TaskId } from "@earendil-works/pi-durable";
import { observeWriter } from "../../src";
import type { DurablePort, JsonObject, Log, Scope } from "../../src/contract";
import { pendingStanding } from "../../src/durable/forget-intent";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { StandingRecords } from "../../src/durable/standing";
import { machineClock } from "../../src/hosts/folder/basics";
import type { KeptHeld, RequestPoint } from "../../src/loop/types";
import type { KeptWindow } from "../../src/loop/window";
import type { HandedItems, LineOf, SessionRecord } from "../../src/standing/api";
import { rigAgent, said, textOf, tool, user } from "../loop/support";
import { asEarlierBuild, modelsNamed, rewritten, type Rows, rowsOf } from "./earlier";

const KEY = "keeper:c-7";
const SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
const LOG: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const USAGE = { calls: 1, input: 10, cacheRead: 0, cacheWrite: 0, output: 5 };

function portOver(dir: string): DurablePort {
  return { file: async (owner) => ("chat" in owner ? join(dir, owner.user, owner.chat, "rph.sqlite") : join(dir, owner.user, "_", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(dir, owner.user, owner.chat ?? "_", owner.session, "rph.sqlite") };
}

function scopeOf(chat: string): Scope {
  return { user: "u-1", chat, session: "scene-1" };
}

/** The line the turns make, oldest first: each turn's place on it, or null. */
function line(...turns: string[]): LineOf {
  return async (asked) => asked.map((turn) => (turns.includes(turn) ? turns.indexOf(turn) : null));
}

/** A point that holds `state` once for its loop to keep, as a window holds what it changed. */
function keeping(state: KeptWindow): RequestPoint {
  let held: KeptHeld | undefined = { state: state as unknown as JsonObject, sizesOnly: false };
  return {
    reserve: 0,
    check: () => undefined,
    kept: () => {
      const one = held;
      held = undefined;
      return one;
    },
  };
}

/** Words given to the session under `turn` and one stretch that takes them, is handed `handed`, and answers `answer`, its window holding `window` to keep: its start, and its first request's messages after the system's, as `role:text`. */
async function stretch(record: SessionRecord, turn: string, on: LineOf, words: string, answer: string, handed: HandedItems = {}, window?: KeptWindow,
  about?: Parameters<SessionRecord["begin"]>[0]["about"]) {
  const given = await record.give({ to: KEY, from: { owner: true }, text: words, attached: [], turn, wake: true, urgent: false });
  const begun = await record.begin({ turn, cause: { run: `run-${turn}`, turn }, line: on, took: [given.id], about });
  await record.handed(begun.record.id, handed);
  const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ text: answer }] }], { loop: begun.loop, ...(window !== undefined ? { point: keeping(window) } : {}) });
  const outcome = await rig.runner.start({ messages: [user(words)] }).done;
  expect(outcome).toMatchObject({ status: "done", text: answer });
  await record.end(begun.record.id, "done", { usage: USAGE, words: answer });
  return { begun, sent: rig.scripted.requests[0]!.messages.filter((message) => message.role !== "system").map((message) => `${message.role}:${textOf(message)}`) };
}

if (process.env.STANDING_CHILD !== undefined) {
  // The process that is killed: two items given, a stretch that takes the first, a call that ran, and its next request, where it says so and waits. `STANDING_EARLIER`: as the build before the seat ran on the real model.
  if (process.env.STANDING_EARLIER !== undefined) asEarlierBuild();
  const port = portOver(process.env.STANDING_CHILD);
  const records = new StandingRecords(new Seats(port, LOG, SETTINGS), port, () => SETTINGS, LOG, machineClock);
  const record = await records.open(scopeOf("c-1"), KEY);
  const opening = process.argv[2] === "opening";
  if (opening) await stretch(record, "t1", line("t1"), "1", "2", {}, undefined, () => ({
    what: "stretch", run: "prior", scope: scopeOf("c-1"), agent: { id: "keeper-1", definition: "keeper" },
  }));
  const first = await record.give({ to: KEY, from: { owner: true }, text: "Light the lamp.", attached: [], turn: "t1", wake: true, urgent: false });
  await record.give({ to: KEY, from: { owner: true }, text: "And trim the wick.", attached: [], turn: "t1", wake: false, urgent: false });
  const begun = await record.begin({ turn: "t1", cause: { run: "run-t1", turn: "t1" }, line: line("t1"), took: [first.id] });
  if (opening) {
    process.stdout.write("asked\n");
    await new Promise(() => undefined);
  }
  const tools = [tool("note_read", async () => said("The oil is low."))];
  const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ call: "note_read", args: { note: "oil" }, id: "n-1" }] }, () => {
    process.stdout.write("asked\n");
    return new Promise(() => undefined);
  }], { loop: begun.loop, tools, point: keeping({ things: [], opened: [{ name: "log", seen: 0 }] } as KeptWindow) });
  rig.runner.start({ messages: [user("Light the lamp.")] });
} else {
  let dir: string | undefined;
  let seats: Seats | undefined;
  afterEach(async () => {
    await seats?.close();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    seats = undefined;
    dir = undefined;
  });

  async function made(log: Log = LOG): Promise<{ records: StandingRecords; port: DurablePort }> {
    dir = await mkdtemp(join(tmpdir(), "rph-standing-"));
    const port = portOver(dir);
    seats = new Seats(port, log, SETTINGS);
    return { records: new StandingRecords(seats, port, () => SETTINGS, LOG, machineClock), port };
  }

  test("a key's root session is `st-` and the key, every character outside [A-Za-z0-9_-] written `-`", async () => {
    const { records } = await made();
    expect(records.sessionOf("character:c-12")).toBe("st-character-c-12");
    expect(records.sessionOf("gm")).toBe("st-gm");
  });

  test("two stretches under two turns: the second starts from the first's work and its window, whole; the inbox keeps what no stretch took", async () => {
    const { records } = await made();
    const scope = scopeOf("c-1");
    expect(await records.exists(scope, KEY)).toBe(false);
    const record = await records.open(scope, KEY);
    expect(await records.exists(scope, KEY)).toBe(true);

    // Its window keeps a state, which comes back whole, whatever it holds.
    const one = await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.", {}, { things: [], opened: [{ name: "lamp", seen: 0 }] } as KeptWindow);
    expect(one.begun).toMatchObject({ first: true });
    expect(one.begun.since).toBeUndefined();
    expect(one.sent).toEqual(["user:Light the lamp."]);

    const two = await stretch(record, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.");
    expect(two.begun).toMatchObject({ first: false, since: "t1", sinceAt: one.begun.record.began, window: { things: [], opened: [{ name: "lamp", seen: 0 }] } });
    expect(two.begun.record).toMatchObject({ base: one.begun.record.id, replayed: [], status: "working" });
    expect(two.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Trim the wick."]);

    await record.give({ to: KEY, from: { owner: true }, text: "The gulls are back.", attached: [], turn: "t2", wake: false, urgent: false });
    expect((await record.waiting(line("t1", "t2"))).map((item) => item.text)).toEqual(["The gulls are back."]);
    expect((await record.waiting(line("t1"))).map((item) => item.text)).toEqual([]);
    expect((await record.stretches()).map((one) => [one.turn, one.status, one.words, one.took.length])).toEqual([["t1", "done", "Lit.", 1], ["t2", "done", "Trimmed.", 1]]);
  });

  test("a swiped turn's sibling starts from the first stretch alone, and the swiped attempt shown again from its own", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    const one = await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.");
    const two = await stretch(record, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.");

    const sibling = await stretch(record, "t2b", line("t1", "t2b"), "Let it burn low.", "Low.");
    expect(sibling.begun.record).toMatchObject({ base: one.begun.record.id, replayed: [] });
    expect(sibling.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Let it burn low."]);

    const again = await stretch(record, "t3", line("t1", "t2", "t3"), "Is it bright?", "Bright.");
    expect(again.begun).toMatchObject({ since: "t2" });
    expect(again.begun.record).toMatchObject({ base: two.begun.record.id, replayed: [] });
    expect(again.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Trim the wick.", "assistant:Trimmed.", "user:Is it bright?"]);
  });

  test("a stretch recorded under an earlier turn that ran after a later one is laid after the later one's work, by its own, on the later turn's line", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    const one = await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.");
    const two = await stretch(record, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.");
    // A job of turn t1, which runs now: it starts from t1's line, without t2's stretch.
    const job = await stretch(record, "t1", line("t1"), "Log the night.", "Logged.");
    expect(job.begun.record).toMatchObject({ base: one.begun.record.id, replayed: [] });
    expect(job.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Log the night."]);

    const three = await stretch(record, "t3", line("t1", "t2", "t3"), "Is it bright?", "Bright.");
    expect(three.begun.record).toMatchObject({ base: two.begun.record.id, replayed: [job.begun.record.id] });
    expect(three.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Trim the wick.", "assistant:Trimmed.", "user:Log the night.", "assistant:Logged.", "user:Is it bright?"]);
    // Its work holds them all, so the next starts from it with nothing laid again.
    const four = await stretch(record, "t4", line("t1", "t2", "t3", "t4"), "Still bright?", "Still.");
    expect(four.begun.record).toMatchObject({ base: three.begun.record.id, replayed: [] });
  });

  test("after a flipped earlier swipe, the start is where the unbroken chain ends and the later turns' stretches are laid again on it by their own work", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.");
    const two = await stretch(record, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.");
    const flipped = await stretch(record, "t1b", line("t1b"), "Leave it dark.", "Dark.");
    expect(flipped.begun).toMatchObject({ first: true });

    const three = await stretch(record, "t3", line("t1b", "t2", "t3"), "Is it bright?", "Dim.");
    expect(three.begun.record).toMatchObject({ base: flipped.begun.record.id, replayed: [two.begun.record.id] });
    expect(three.sent).toEqual(["user:Leave it dark.", "assistant:Dark.", "user:Trim the wick.", "assistant:Trimmed.", "user:Is it bright?"]);
  });

  test("urgent words a stretch heard at work are laid with its work where it heard them, once; urgent words it took that no request carried go straight after its input", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.");
    const two = await stretch(record, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.");
    // A job of t1, run now: urgent words reach it at its second request, and other urgent words it takes are carried by none.
    const given = await record.give({ to: KEY, from: { owner: true }, text: "Log the night.", attached: [], turn: "t1", wake: true, urgent: false });
    const job = await record.begin({ turn: "t1", cause: { run: "run-job", turn: "t1", job: "j-1" }, line: line("t1"), took: [given.id] });
    let urgentId = "";
    const tools = [tool("note_read", async () => {
      const urgent = await record.give({ to: KEY, from: { owner: true }, text: "The dog is loose.", attached: [], turn: "t1", wake: true, urgent: true });
      urgentId = urgent.id;
      await record.take([urgent.id], job.record.id);
      return said("The log is open.");
    })];
    const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ call: "note_read", args: { note: "log" }, id: "n-1" }] }, { pieces: [{ text: "Logged; the dog is in." }] }], { loop: job.loop, tools });
    await rig.runner.start({ messages: [user("Log the night.")] }).done;
    const lost = await record.give({ to: KEY, from: { owner: true }, text: "Mind the gate.", attached: [], turn: "t1", wake: false, urgent: true });
    await record.take([lost.id], job.record.id);
    await record.end(job.record.id, "done", { usage: USAGE, words: "Logged; the dog is in." });
    const sentAt = (request: number) => rig.scripted.requests[request]!.messages.filter((message) => message.role !== "system").map((message) => `${message.role}:${textOf(message)}`);
    expect(sentAt(1).slice(-3)).toEqual(["assistant:", "toolResult:The log is open.", "user:The dog is loose."]);
    expect((await record.stretches()).find((one) => one.id === job.record.id)?.took).toEqual([given.id, urgentId, lost.id]);

    // On t3's line the job's work is laid after t2's by its own, the urgent words where it heard them.
    const three = await stretch(record, "t3", line("t1", "t2", "t3"), "Is it bright?", "Bright.");
    expect(three.begun.record).toMatchObject({ base: two.begun.record.id, replayed: [job.record.id] });
    expect(three.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Trim the wick.", "assistant:Trimmed.", "user:Log the night.", "user:Mind the gate.", "assistant:", "toolResult:The log is open.", "user:The dog is loose.", "assistant:Logged; the dog is in.", "user:Is it bright?"]);
    // Starting from the stretch that heard them, or from one that laid them, they are there once.
    const after = await stretch(record, "t1", line("t1"), "Again?", "Again.");
    expect(after.begun.record).toMatchObject({ base: job.record.id, replayed: [] });
    expect(after.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Log the night.", "assistant:", "toolResult:The log is open.", "user:The dog is loose.", "assistant:Logged; the dog is in.", "user:Again?"]);
    const four = await stretch(record, "t4", line("t1", "t2", "t3", "t4"), "Still?", "Still.");
    expect(four.begun.record).toMatchObject({ base: three.begun.record.id });
    expect(four.sent.filter((one) => one === "user:The dog is loose.")).toHaveLength(1);
  });

  async function interrupt(earlier: boolean, opening = false) {
    const child = Bun.spawn([process.execPath, import.meta.path, ...(opening ? ["opening"] : [])], { env: { ...process.env, STANDING_CHILD: dir!, ...(earlier ? { STANDING_EARLIER: "1" } : {}) }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("asked")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("asked");
  }

  test("the guarded writer rechecks the interrupted opening before resetting it", async () => {
    const { records, port } = await made();
    await interrupt(false, true);
    const USER = "u-1", CHAT = "c-1";
    const owner = { user: USER, chat: CHAT, session: records.sessionOf(KEY) };
    const { dev, ino } = await stat(await port.file(owner), { bigint: true });
    const signal = new AbortController().signal;
    const scope = { user: USER, host: "folder", generation: "g1", principal: USER,
      grant: { space: CHAT, kind: "writer", id: "reader", rev: "one", digest: "first" } };
    const enroll = () => observeWriter(port, {
      current: () => ({ scope, chat: CHAT, session: owner.session, file: { dev, ino },
        store: "book", writer: "primary", history: [], barred: true }),
      original: () => undefined,
    }, signal);
    let held = await enroll();
    const holder = seats!;
    let opening = 0;
    let phase: "withdraw" | "missing" | "held" | "recover" = "withdraw";
    const checks: string[] = [];
    const tasks: TaskId[] = [];
    holder.guardRecovery({
      acquire: async () => undefined, inventory: () => held.writer.current() ? "ready" : "unavailable",
      seat: () => phase === "missing" ? undefined : held.writer.current() && {
        interrupted: held.writer.interrupted,
        check(key) {
          const witness = held.writer.check(key);
          const state = phase === "held" && witness === "owned" ? "held" : witness;
          if (key.kind === "generation" && key.task === tasks[0]) {
            checks.push(state);
            if (phase === "withdraw" && state === "owned") held.close();
          }
          return state;
        },
      },
    });
    const pending = () => held.pending(scope.generation, undefined, 1, 65536, signal);
    holder.beforeStandingResume = async seat => {
      opening++;
      expect(held.writer.current()).toBeDefined();
      expect(await pendingStanding(seat)).toBeUndefined();
      await expect(pending()).rejects.toThrow("unavailable");
      const conv = await seat.find("standing:" + KEY, seat.own);
      expect((await seat.about(conv!, seat.own))?.run).toBe("prior");
      const live = (await seat.harness.snapshot(LiveDoc, conv!, seat.own))?.run;
      tasks.push(live!.taskId);
      if (opening === 1) throw new Error("interrupted");
    };
    try {
      await expect(holder.hold(owner, holder.latest)).rejects.toThrow("interrupted");
      expect(checks).toEqual([]);
      for (phase of ["withdraw", "missing", "held"] as const) {
        const paused = await holder.hold(owner, holder.latest);
        const { seat } = paused;
        try {
          const conv = await seat.find("standing:" + KEY, seat.own);
          expect((await seat.harness.snapshot(LiveDoc, conv!, seat.own))?.run?.taskId).toBe(tasks[0]!);
          expect((await seat.harness.getTask(tasks[0]!, seat.own))?.state.status).not.toBe("terminal");
          expect(await seat.fromRestart(conv!, seat.own)).toBeUndefined();
          expect(await seat.parked(conv!, seat.own)).toBe(false);
          expect(await seat.runs(seat.own)).toEqual([]);
          await expect(records.open(scopeOf(CHAT), KEY)).rejects.toThrow("unresolved");
          expect(await records.stopParked(USER, CHAT, KEY)).toBe(false);
        } finally { paused.release(); await paused.close(); }
        if (phase === "withdraw") {
          expect(held.writer.current()).toBeUndefined();
          held = await enroll();
        }
      }
      phase = "recover";
      const recovered = await holder.hold(owner, holder.latest);
      const warm = await holder.hold(owner, holder.latest);
      recovered.release();
      try {
        expect(warm.seat).toBe(recovered.seat);
        expect(tasks).toEqual(Array(5).fill(tasks[0]!));
        expect(checks).toEqual(["owned", "unknown", "held", "owned", "owned"]);
        expect((await warm.seat.harness.getTask(tasks[0]!, warm.seat.own))?.state).toMatchObject({
          status: "terminal", outcome: { status: "aborted" },
        });
        expect(await pending()).toEqual({ done: true, items: [] });
      } finally { warm.release(); }
      const record = await records.open(scopeOf(CHAT), KEY);
      expect(await record.settle()).toMatchObject([{ status: "cut", took: [] }]);
      expect(await record.settle()).toEqual([]);
      expect((await record.waiting(line("t1"))).map(item => item.text)).toEqual(["Light the lamp.", "And trim the wick."]);
    } finally { held.close(); }
  });

  /** A stretch killed in the middle, by this build or (`earlier`) the one before the seat ran on the real model, its database opened again: what the stretch after it is sent, and the words logged. */
  async function cutAndGoneOn(earlier: boolean): Promise<{ sent: string[]; logged: string[]; file: string; before: Rows | undefined }> {
    const logged: string[] = [];
    const { records, port } = await made({ ...LOG, warn: (message) => void logged.push(message) });
    await interrupt(earlier);
    const file = await port.file({ user: "u-1", chat: "c-1", session: "st-keeper-c-7" });
    const before = earlier ? rowsOf(file) : undefined;
    if (earlier) expect(await modelsNamed(file)).toEqual(["rph/seat"]);

    const record = await records.open(scopeOf("c-1"), KEY);
    const [cut] = await record.settle();
    expect(cut).toMatchObject({ turn: "t1", status: "cut" });
    expect(cut!.took).toHaveLength(1);
    expect(await record.settle()).toEqual([]);
    const waiting = await record.waiting(line("t1"));
    expect(waiting.map((item) => item.text)).toEqual(["And trim the wick."]);

    const begun = await record.begin({ turn: "t1", cause: { run: "run-t1b", turn: "t1" }, line: line("t1"), took: waiting.map((item) => item.id) });
    expect(begun).toMatchObject({ first: false, since: "t1", window: { things: [], opened: [{ name: "log", seen: 0 }] } });
    expect(begun.record).toMatchObject({ base: cut!.id, took: [waiting[0]!.id] });
    const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ text: "Trimmed." }] }], { loop: begun.loop, tools: [tool("note_read", async () => said("The oil is low."))] });
    await rig.runner.start({ messages: [user("And trim the wick.")] }).done;
    await record.end(begun.record.id, "done", { usage: USAGE, words: "Trimmed." });
    expect(await record.waiting(line("t1"))).toEqual([]);
    return { sent: rig.scripted.requests[0]!.messages.filter((message) => message.role !== "system").map((message) => `${message.role}:${textOf(message)}`), logged, file, before };
  }

  const SENT = ["user:Light the lamp.", "assistant:", "toolResult:The oil is low.", "user:And trim the wick."];

  test("a stretch killed in the middle is settled `cut` when its database is opened again: its work and the item it took stand, the other waits, its window is kept", async () => {
    expect((await cutAndGoneOn(false)).sent).toEqual(SENT);
  });

  test("a stretch an earlier build left at work is ended as its database is opened, in its own words, and settled `cut` as one this build left: the next stretch goes on from its record on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const { sent, logged, file, before } = await cutAndGoneOn(true);
    expect(sent).toEqual(SENT);
    expect(logged.filter((message) => message === "A run an earlier build left at work was ended as its database was opened; the turn, job, talk or standing session it was part of goes on from its record, where it can still be gone on with.")).toHaveLength(1);
    expect(logged.filter((message) => message.startsWith("A run a restart cut off was ended"))).toEqual([]);
    await seats!.close();
    seats = undefined;
    expect(await modelsNamed(file)).toEqual(["rig/model-of-keeper-1"]);
    const changed = rewritten(before!, rowsOf(file));
    expect({ conversations: changed.conversations, entries: changed.entries, documents: changed.documents }).toEqual({ conversations: [], entries: [], documents: [] });
    // What moved is pi durable's control of the run the open ended, its ledger (its latest state alone, which gains the next stretch's spend under its model), the session's own record as it settles a stretch cut and the next takes its item, as for one this build left, and the record of the tools offered, cut at the open to those of calls still live.
    expect(new Set([...changed.document_revisions, ...changed.tasks])).toEqual(new Set(["pi.live", "pi.usage", "pi.generation", "pi.inbox", "rph.stretch", "rph.standing", "rph.tools"]));
  });

  test("a branch's first open copies the source chat's database, and its stretch starts as the source stood at the branch point", async () => {
    const { records, port } = await made();
    const source = await records.open(scopeOf("c-1"), KEY);
    const one = await stretch(source, "t1", line("t1"), "Light the lamp.", "Lit.");
    await stretch(source, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.");

    const branch = scopeOf("c-2");
    expect(await records.exists(branch, KEY)).toBe(false);
    // The host's chat says c-2 was branched from c-1.
    seats!.ancestors = async ({ chat }) => (chat === "c-2" ? ["c-1"] : []);
    const record = await records.open(branch, KEY);
    expect(existsSync(await port.file({ user: branch.user, chat: "c-2" }))).toBe(true);
    expect((await record.stretches()).length).toBe(2);

    const begun = await stretch(record, "t5", line("t1", "t5"), "Is it lit?", "Yes.");
    expect(begun.begun.record).toMatchObject({ base: one.begun.record.id, replayed: [] });
    expect(begun.sent).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Is it lit?"]);
    // The source keeps its own record, untouched by the branch.
    expect((await source.stretches()).length).toBe(2);
  });
  test("what each stretch was handed is held by the work a later stretch is laid on its line, the later over the earlier; a swipe takes it back, the turn shown again and a reopened seat bring it back; a record kept before it opens holding none", async () => {
    const { records } = await made();
    const scope = scopeOf("c-1");
    let record = await records.open(scope, KEY);
    const one = await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.", { "file:log.md": "h-log-1", "first:file:oath.md": "h-oath" });
    expect(one.begun.held).toEqual({});
    const two = await stretch(record, "t2", line("t1", "t2"), "Trim the wick.", "Trimmed.", { "file:log.md": "h-log-2" });
    expect(two.begun.held).toEqual({ "file:log.md": "h-log-1", "first:file:oath.md": "h-oath" });
    const on = await record.begin({ turn: "t3", cause: { run: "run-t3", turn: "t3" }, line: line("t1", "t2", "t3"), took: [] });
    expect(on.held).toEqual({ "file:log.md": "h-log-2", "first:file:oath.md": "h-oath" });
    await record.end(on.record.id, "done", { usage: USAGE, words: "" });
    // The second turn swiped: its sibling holds the first's alone; a line without the first holds nothing.
    const sibling = await record.begin({ turn: "t2b", cause: { run: "run-t2b", turn: "t2b" }, line: line("t1", "t2b"), took: [] });
    expect(sibling.held).toEqual({ "file:log.md": "h-log-1", "first:file:oath.md": "h-oath" });
    await record.end(sibling.record.id, "done", { usage: USAGE, words: "" });
    const fresh = await record.begin({ turn: "u1", cause: { run: "run-u1", turn: "u1" }, line: line("u1"), took: [] });
    expect(fresh).toMatchObject({ first: true, held: {} });
    await record.end(fresh.record.id, "done", { usage: USAGE, words: "" });
    // Its seat closed and opened again: the second turn shown again holds both, the later over the earlier.
    await seats?.close();
    record = await records.open(scope, KEY);
    const again = await record.begin({ turn: "t4", cause: { run: "run-t4", turn: "t4" }, line: line("t1", "t2", "t4"), took: [] });
    expect(again.held).toEqual({ "file:log.md": "h-log-2", "first:file:oath.md": "h-oath" });
    await record.end(again.record.id, "done", { usage: USAGE, words: "" });
  });

  test("what a stretch was handed is held no more once a compaction has put a summary in place of the input that carried it, though its text is unchanged; what was handed in an input the summary left is held still", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.", { "file:log.md": "h-log", "first:file:oath.md": "h-oath" });
    const given = await record.give({ to: KEY, from: { owner: true }, text: "Trim the wick.", attached: [], turn: "t2", wake: true, urgent: false });
    const two = await record.begin({ turn: "t2", cause: { run: "run-t2", turn: "t2" }, line: line("t1", "t2"), took: [given.id] });
    expect(two.held).toEqual({ "file:log.md": "h-log", "first:file:oath.md": "h-oath" });
    await record.handed(two.record.id, { "file:scene.md": "h-scene" });
    // At its first request the first stretch's work, its input with it, is summarized; its own input stays.
    const summary = user("Fixture summary: the lamp was lit.");
    const point: RequestPoint = { reserve: 0, check: (request) => (request.call === 1 ? [{ from: request.context.to, to: request.messages.length - 1, messages: [summary] }] : undefined) };
    const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ text: "Trimmed." }] }], { loop: two.loop, point });
    await rig.runner.start({ messages: [user("Trim the wick.")] }).done;
    expect(rig.scripted.requests[0]!.messages.filter((message) => message.role !== "system").map((message) => `${message.role}:${textOf(message)}`)).toEqual(["user:Fixture summary: the lamp was lit.", "user:Trim the wick."]);
    await record.end(two.record.id, "done", { usage: USAGE, words: "Trimmed." });

    const three = await record.begin({ turn: "t3", cause: { run: "run-t3", turn: "t3" }, line: line("t1", "t2", "t3"), took: [] });
    expect(three.held).toEqual({ "file:scene.md": "h-scene" });
    await record.end(three.record.id, "done", { usage: USAGE, words: "" });
  });

  test("a stretch stopped after it was handed its items and before its input was laid holds none of them, and gives the words it took back to the inbox, where the next stretch takes them", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    await stretch(record, "t1", line("t1"), "Light the lamp.", "Lit.", { "file:log.md": "h-log-1" });
    const first = await record.give({ to: KEY, from: { owner: true }, text: "Trim the wick.", attached: [], turn: "t2", wake: true, urgent: false });
    const second = await record.give({ to: KEY, from: { owner: true }, text: "The gulls are back.", attached: [], turn: "t2", wake: false, urgent: false });
    const stopped = await record.begin({ turn: "t2", cause: { run: "run-t2", turn: "t2" }, line: line("t1", "t2"), took: [first.id, second.id] });
    await record.handed(stopped.record.id, { "file:log.md": "h-log-2", "file:scene.md": "h-scene" });
    await record.end(stopped.record.id, "stopped", { usage: USAGE, words: "" });
    expect((await record.stretches()).find((one) => one.id === stopped.record.id)).toMatchObject({ status: "stopped", took: [] });
    const waiting = await record.waiting(line("t1", "t2"));
    expect(waiting.map((item) => item.text)).toEqual(["Trim the wick.", "The gulls are back."]);

    const next = await record.begin({ turn: "t2", cause: { run: "run-t2b", turn: "t2" }, line: line("t1", "t2"), took: waiting.map((item) => item.id) });
    expect(next.held).toEqual({ "file:log.md": "h-log-1" });
    expect(next.record.took).toEqual([first.id, second.id]);
    const rig = await rigAgent({ id: "keeper-1", definition: "keeper" }, [{ pieces: [{ text: "Trimmed." }] }], { loop: next.loop });
    await rig.runner.start({ messages: [user("Trim the wick.")] }).done;
    await record.end(next.record.id, "done", { usage: USAGE, words: "Trimmed." });
    expect(rig.scripted.requests[0]!.messages.filter((message) => message.role !== "system").map((message) => `${message.role}:${textOf(message)}`)).toEqual(["user:Light the lamp.", "assistant:Lit.", "user:Trim the wick."]);
    expect(await record.waiting(line("t1", "t2"))).toEqual([]);
  });

  test("1.2.2.4.12: post-turn off-turn stretches (turn === '') stay ordered after their base turn at the tip without spurious replays or forks", async () => {
    const { records } = await made();
    const record = await records.open(scopeOf("c-1"), KEY);
    const withOffTurn = (...turns: string[]): LineOf =>
      async (asked) => asked.map((turn) => (turn === "" ? -1 : turns.includes(turn) ? turns.indexOf(turn) : null));

    const t1 = await stretch(record, "t1", withOffTurn("t1"), "Turn one lamp.", "Turn one lit.");
    const off1 = await stretch(record, "", withOffTurn("t1"), "Off-turn check one.", "Off-turn one done.");
    expect(off1.begun.record).toMatchObject({ base: t1.begun.record.id, replayed: [] });
    expect(off1.begun.since).toBe("t1");
    expect(off1.sent).toEqual(["user:Turn one lamp.", "assistant:Turn one lit.", "user:Off-turn check one."]);

    const off2 = await stretch(record, "", withOffTurn("t1"), "Off-turn check two.", "Off-turn two done.");
    expect(off2.begun.record).toMatchObject({ base: off1.begun.record.id, replayed: [] });
    expect(off2.begun.since).toBe("t1");
    expect(off2.sent).toEqual([
      "user:Turn one lamp.",
      "assistant:Turn one lit.",
      "user:Off-turn check one.",
      "assistant:Off-turn one done.",
      "user:Off-turn check two.",
    ]);
    // Same conversation throughout — zero spurious forks!
    expect(off2.begun.loop.conversation).toBe(t1.begun.loop.conversation);

    // Next real turn t2 builds directly on off2 cleanly!
    const t2 = await stretch(record, "t2", withOffTurn("t1", "t2"), "Turn two lamp.", "Turn two lit.");
    expect(t2.begun.record).toMatchObject({ base: off2.begun.record.id, replayed: [] });
    expect(t2.begun.since).toBe("t1");
    expect(t2.begun.loop.conversation).toBe(t1.begun.loop.conversation);
  });
}
