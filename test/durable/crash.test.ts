// A crash in the middle of a tool call, and the process after it (the review of the seat, its
// finding 1; task 4.89): the run the crash cut off (a turn's, a talk's, a job's) is not ended when its
// database is opened again: it parks before its next request, its cut call answered as cut off, and
// waits to be taken up. Nothing hangs on it: the scene's next turn lets the turn's run go and is
// answered, the thread's next message takes the talk's run up and is answered, a stop finds the
// parked run and stops it once, a job left to the owner's word is kept interrupted, and the harness
// closes. A run the build before the seat ran on the real model left at work is ended at the open in
// its own words, never parked: its turn or its thread goes on from its record on the real model, a
// turn that build halted goes on so too, and nothing that build wrote is rewritten but pi durable's
// control of the run. The process killed is this file run again, killed with SIGKILL while its tool
// runs (or, for the halted turn, ended once RPH is closed). Every text is invented.
import { expect, test } from "bun:test";
import { appendFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunScope } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { asEarlierBuild, asLineBefore, modelsNamed, rewritten, rowsOf, runsUnderWay } from "./earlier";
import { all } from "../standing/support";
import { CHAT, type HostToolFixture, type RecordedRequest, request, said, type Stage, stageAt, textOf, USER, WatchedSink } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const LET_GO = "A run left parked by a restart was ended: a new turn of its session began, and its work so far is kept.";
/** The words the open logs a run it ended with that nothing takes up (beneath a call or apart from any). */
const ENDED = "A run a restart cut off was ended as its database was opened: it ran beneath a call, or apart from any call, and no such run is taken up again.";

/** A host tool that never finishes, saying so the moment it starts. */
const HANGS: HostToolFixture = {
  tier: "read",
  description: "Fixture: checks the lamp.",
  run: () => {
    process.stdout.write("asked\n");
    return new Promise(() => undefined);
  },
};
const CALLS = { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] };

const UNFINISHED = "lamp_check was stopped before it finished. Its effects may have outlasted the interruption. Check what changed and use any result already recorded. Repeat a change only if you can verify that it never took effect. If you cannot tell, leave that change pending and say what remains uncertain.";

/** Both writes reach disk. The child dies before the second receipt can return. */
function recordingLamp(dir: string): HostToolFixture {
  return {
    ...HANGS,
    tier: "write",
    run: async (args, ctx) => {
      await appendFile(join(dir, "writes.txt"), ctx.callId + "\n");
      if (process.env.CRASH_CHILD !== undefined && ctx.callId === "l-2") return HANGS.run(args, ctx);
      return said(ctx.callId);
    },
  };
}

type Shape = "job-write" | "turn" | "talk" | "job" | "halted" | "judge" | "calling";

/** No wait between tries and no try again of a refusal, so one refusal halts the turn. */
const ONCE = "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n";
const REFUSED = { pieces: [{ thinking: "Fixture thought." }], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };
/** The words the open logs a run an earlier build left at work with. The build before is this one with the seat's model (`asEarlierBuild`), so it writes a record of what its run is, which no earlier build did: the run gone on with writes its own over it. */
const EARLIER_ENDED = "A run an earlier build left at work was ended as its database was opened; the turn, job, talk or standing session it was part of goes on from its record, where it can still be gone on with.";
/** A rule a judge asks of every reply of the keeper's: its run is one apart from any call. */
const QUESTION = "Does it promise a reward?";
const JUDGED = `---\ndescription: Fixture - a reward promised.\nagents: [keeper]\nscope: [text]\nquestion: ${QUESTION}\ninterrupt: always\n---\nFixture rule: no reward is promised here.\n`;

if (process.env.CRASH_CHILD !== undefined) {
  // The process that is killed: it starts the shape's run, which calls the tool that never finishes; `halted`: a turn refused once, which halts, and the process closes RPH and ends. `CRASH_EARLIER`: as the build before the seat ran on the real model.
  const shape = process.env.CRASH_SHAPE as Shape;
  if (process.env.CRASH_EARLIER !== undefined) asEarlierBuild();
  if (shape === "judge") {
    // The keeper answers; the judge's model call on its reply never does.
    const judged = (r: RecordedRequest) => {
      if (!all(r).includes(QUESTION)) return { pieces: [{ text: "<reply>A reward awaits whoever climbs.</reply>" }] };
      process.stdout.write("asked\n");
      return new Promise<never>(() => undefined);
    };
    const s = await stageAt(process.env.CRASH_CHILD, { durable: true, files: { ".agents/keeper.md": KEEPER, ".rules/fixture-reward.md": JUDGED }, answers: Array(5).fill(judged) });
    void s.turn(request("t1", { lead: "keeper" }));
  }
  // `calling`: the keeper's model call never answers, saying so the moment it is asked.
  const asking = () => {
    process.stdout.write("asked\n");
    return new Promise<never>(() => undefined);
  };
  const s = shape === "judge" ? undefined : await stageAt(process.env.CRASH_CHILD, {
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    tools: { lamp_check: shape === "job-write" ? recordingLamp(process.env.CRASH_CHILD) : HANGS },
    answers: shape === "job-write" ? [CALLS, { pieces: [{ call: "lamp_check", args: {}, id: "l-2" }] }] : [shape === "halted" ? REFUSED : shape === "calling" ? asking : CALLS],
    ...(shape === "halted" ? { config: ONCE } : {}),
  });
  if (s === undefined) {
    // The judge's child waits to be killed.
  } else if (shape === "halted") {
    const { outcome } = await s.turn(request("t1", { lead: "keeper" }));
    if (outcome.status !== "failed") throw new Error(`The halted turn ended ${outcome.status}.`);
    await s.harness.close();
    process.stdout.write("asked\n");
  } else if (shape === "turn" || shape === "calling") void s.turn(request("t1", { lead: "keeper" }));
  else if (shape === "talk") void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
  else void s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: check the lamp." });
} else {
  /** Runs the shape in a process of its own until its tool runs, then kills it, and gives the folder it left. */
  async function crashed(shape: Shape, earlier = false): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-crash-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, CRASH_CHILD: dir, CRASH_SHAPE: shape, ...(earlier ? { CRASH_EARLIER: "1" } : {}) }, stdout: "pipe", stderr: "inherit" });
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
    return dir;
  }

  /** Whether `work` settles within `ms`: what this file proves is that nothing hangs, so a real deadline stands in for "for good". */
  async function settles(work: Promise<unknown>, ms = 10_000): Promise<boolean> {
    const late = Promise.withResolvers<false>();
    const timer = setTimeout(() => late.resolve(false), ms);
    const settled = await Promise.race([work.then(() => true), late.promise]);
    clearTimeout(timer);
    return settled;
  }

  /** The stage over the folder the crash left, as RPH started again finds it. */
  function after(dir: string, extra: { answers: Parameters<typeof stageAt>[1]["answers"]; config?: string }): Promise<Stage> {
    return stageAt(dir, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, ...extra });
  }

  test("a turn cut off in a tool call by a crash is left parked when the scene's database is opened again; the scene's next turn lets it go, logged, is answered, and the harness closes", async () => {
    const s = await after(await crashed("turn"), { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    const turn = s.turn(request("t2", { lead: "keeper", parent: "t1" }));
    expect(await settles(turn)).toBe(true);
    expect((await turn).outcome.status).toBe("released");
    expect(s.logged.filter((line) => line.message === LET_GO)).toHaveLength(1);
    expect(await settles(s.close())).toBe(true);
  });

  test("a turn cut off in a tool call by a crash is listed as waiting to be taken up, offered to go on with its run parked, and taken up whole on resume: its cut call answered as cut off, its reply released, and nothing then waits", async () => {
    const s = await after(await crashed("turn"), { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    try {
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([expect.objectContaining({ what: "turn", scope: expect.objectContaining({ session: "s1", turn: "t1" }), agent: expect.objectContaining({ definition: "keeper" }), wait: { on: "taken-up" } })]);
      expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", whole: true, parked: true });
      const turn = s.turn(request("t1", { lead: "keeper", resume: {} }));
      expect(await settles(turn)).toBe(true);
      expect((await turn).outcome.status).toBe("released");
      const [asked] = s.model.requests;
      expect(asked!.messages.filter((message) => message.role === "toolResult").map((message) => textOf(message))).toEqual([UNFINISHED]);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
    } finally {
      expect(await settles(s.close())).toBe(true);
    }
  });

  test("a turn cut off in its model call by a crash, gone on with: the call is made again at once, said in the chat as made again after the restart and traced as restarted, outside the retries, and its reply released", async () => {
    const s = await after(await crashed("calling"), { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    try {
      const turn = s.turn(request("t1", { lead: "keeper", resume: {} }), new WatchedSink());
      expect(await settles(turn)).toBe(true);
      const { outcome, sink } = await turn;
      expect(outcome.status).toBe("released");
      expect([s.model.requests.length, s.model.requests[0]?.at]).toEqual([1, 0]);
      expect(sink.lines.map(({ line }) => line).filter((line) => line.startsWith("The application stopped while a request of"))).toEqual(["The application stopped while a request of keeper was being answered. Asking its model again."]);
      expect(s.trace.of("call_failed").map((record) => [record.event.failure, record.event.at, record.event.tries, record.event.retries, record.event.retried, record.event.wait])).toEqual([["restarted", "before", 1, 0, true, 0]]);
    } finally {
      expect(await settles(s.close())).toBe(true);
    }
  });

  test("a talk's run cut off in a tool call by a crash is taken up by the thread's next message, which it answers, and the harness closes", async () => {
    const s = await after(await crashed("talk"), { answers: [{ pieces: [{ text: "Lit since dusk." }] }] });
    const sink = new WatchedSink();
    expect(await settles(s.harness.talk!(THREAD, "keeper", "Fixture: and now?", sink))).toBe(true);
    expect(sink.text).toBe("Lit since dusk.");
    expect(await settles(s.close())).toBe(true);
  });

  test("after a crash, the thread shows no run, a stop finds the run parked in its database and stops it once, its call reads as cut off, and the thread's next message is answered", async () => {
    const s = await after(await crashed("talk"), { answers: [{ pieces: [{ text: "Lit since dusk." }] }] });
    // Its record outlived the process; no run of it goes on in this one.
    expect(await s.harness.talks!.get(THREAD)).toMatchObject({ session: "talk-1", agent: "keeper", state: "open", first: "Fixture: is the lamp lit?" });
    expect((await s.harness.talks!.get(THREAD))?.run).toBeUndefined();
    expect(await settles(s.harness.talks!.stop(THREAD))).toBe(true);
    expect(await s.harness.talks!.stop(THREAD)).toBe(false);
    // The call it was in reads as cut off.
    const calls = (await s.harness.talks!.read(THREAD)).entries.filter((entry) => entry.kind === "tool");
    expect(calls).toEqual([expect.objectContaining({ tool: "lamp_check", error: true })]);
    const sink = new WatchedSink();
    expect(await settles(s.harness.talk!(THREAD, "keeper", "Fixture: and now?", sink))).toBe(true);
    expect(sink.text).toBe("Lit since dusk.");
    expect(await settles(s.close())).toBe(true);
  });

  test("a job resumes automatically with its first receipt and one warning for the lost receipt, without repeating either write", async () => {
    const dir = await crashed("job-write");
    const s = await stageAt(dir, {
      durable: true,
      files: { ".agents/keeper.md": KEEPER },
      tools: { lamp_check: recordingLamp(dir) },
      answers: [{ pieces: [{ text: "Lit since dusk." }] }],
    });
    try {
      await s.harness.jobs.list({ user: USER });
      expect(await settles(s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done"))).toBe(true);
      expect(s.trace.of("resumed").map(({ event }) => event)).toEqual([expect.objectContaining({ run: "job", after: "restart" })]);
      expect(s.model.requests).toHaveLength(1);
      const next = s.model.requests[0]!;
      expect(next.messages.flatMap((m) => m.role === "toolResult" ? [[m.toolCallId, m.isError, textOf(m)]] : [])).toEqual([
        ["l-1", false, "l-1"],
        ["l-2", true, UNFINISHED],
      ]);
      expect(all(next).split(UNFINISHED)).toHaveLength(2);
      expect(await readFile(join(dir, "writes.txt"), "utf8")).toBe("l-1\nl-2\n");
    } finally {
      expect(await settles(s.close())).toBe(true);
    }
  });

  test("a job's run cut off in a tool call by a crash is not ended by its database's open, with jobs left to go on by the owner's word; the harness keeps the job interrupted and closes", async () => {
    const dir = await crashed("job");
    // The job's is the one database the crash left.
    const files = [...new Bun.Glob("files/**/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
    expect(files).toHaveLength(1);
    // Opened alone, nothing of the job's run is ended: a job's first agent is one a run of its own takes up.
    const ended: (string | undefined)[] = [];
    const seat = await Seat.open({ file: files[0]!, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, ended: (_conversation, kind) => ended.push(kind), report: () => undefined });
    expect(ended).toEqual([]);
    expect(await settles(seat.close())).toBe(true);
    const s = await after(dir, { answers: [], config: "durable:\n  resumeJobs: false\n" });
    try {
      const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
      expect(job?.state).toBe("interrupted");
    } finally {
      expect(await settles(s.close())).toBe(true);
    }
  });

  /** The chat's database the crash left under `dir`, which its scene and its talk threads are kept in. */
  function databaseOf(dir: string): string {
    const [file] = [...new Bun.Glob("files/chats/*/*/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
    if (file === undefined) throw new Error(`No chat's database under ${dir}.`);
    return file;
  }

  test("a turn an earlier build left at work is ended when the scene's database is opened again, in its own words; the turn goes on from its record on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const dir = await crashed("turn", true);
    const file = databaseOf(dir);
    const before = rowsOf(file);
    expect(await modelsNamed(file)).toEqual(["rph/seat"]);
    const s = await after(dir, { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart" });
    const turn = s.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(await settles(turn)).toBe(true);
    expect((await turn).outcome).toMatchObject({ status: "released", resumed: { after: "restart" } });
    expect(s.logged.filter((line) => line.message === EARLIER_ENDED)).toHaveLength(1);
    expect(s.logged.filter((line) => line.message === ENDED)).toEqual([]);
    expect(await settles(s.harness.close())).toBe(true);
    try {
      expect(await modelsNamed(file)).toEqual([`rig/${s.model.model.id}`]);
      // What the earlier build wrote stands: its transcript, its conversations, its documents' kept revisions; what moved is pi durable's control of the run the open ended (its run state, its tasks, its submission), and the ledger, which keeps its latest state alone and gains the spend of the run gone on with under its model.
      expect(rewritten(before, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["rph.about", "pi.live", "pi.usage"], tasks: ["pi.generation", "pi.tool"], submissions: ["continue"] });
    } finally {
      await s.close();
    }
  });

  test("a turn an earlier build halted goes on from its record on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const dir = await crashed("halted", true);
    const file = databaseOf(dir);
    const before = rowsOf(file);
    expect(await modelsNamed(file)).toEqual(["rph/seat"]);
    const s = await after(dir, { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }], config: ONCE });
    expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "failed" });
    const { outcome } = await s.turn(request("t1", { lead: "keeper", resume: {} }));
    expect(outcome).toMatchObject({ status: "released", resumed: { after: "failed" } });
    expect(s.logged.filter((line) => line.message === EARLIER_ENDED || line.message === ENDED)).toEqual([]);
    expect(await settles(s.harness.close())).toBe(true);
    try {
      expect(await modelsNamed(file)).toEqual([`rig/${s.model.model.id}`]);
      // What the earlier build wrote stands; what moved is the run state, whose failure the run gone on with cleared, the ledger, which keeps its latest state alone and gains the spend of the run gone on with under its model, and the record of what its run is, the record of the tools offered, cut at the open to those of calls still live.
      expect(rewritten(before, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["rph.tools", "rph.about", "pi.live", "pi.usage"], tasks: [], submissions: [] });
    } finally {
      await s.close();
    }
  });

  test("a talk's run an earlier build left at work is ended when the thread's database is opened again, in its own words; the thread's next message is answered on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const dir = await crashed("talk", true);
    const file = databaseOf(dir);
    const before = rowsOf(file);
    expect(await modelsNamed(file)).toEqual(["rph/seat"]);
    const s = await after(dir, { answers: [{ pieces: [{ text: "Lit since dusk." }] }] });
    const sink = new WatchedSink();
    expect(await settles(s.harness.talk!(THREAD, "keeper", "Fixture: and now?", sink))).toBe(true);
    expect(sink.text).toBe("Lit since dusk.");
    expect(s.logged.filter((line) => line.message === EARLIER_ENDED)).toHaveLength(1);
    expect(s.logged.filter((line) => line.message === ENDED)).toEqual([]);
    expect(await settles(s.harness.close())).toBe(true);
    try {
      expect(await modelsNamed(file)).toEqual([`rig/${s.model.model.id}`]);
      // What the earlier build wrote stands: its transcript, its conversations, its documents' kept revisions; what moved is pi durable's control of the run the open ended (its run state, its tasks, its submission), the queue that held the thread's message and its submission, which the next run placed, and the ledger, which keeps its latest state alone and gains the spend of the run gone on with under its model.
      expect(rewritten(before, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["rph.about", "pi.inbox", "pi.live", "pi.usage"], tasks: ["pi.generation", "pi.tool"], submissions: ["input", "continue"] });
    } finally {
      await s.close();
    }
  });

  test("a turn's run the build before this one left at work, with no record of what it is, is ended as the scene's database is opened, in the earlier build's words: nothing waits for it, and the turn goes on from its record", async () => {
    const dir = await crashed("turn");
    asLineBefore(dir);
    const file = databaseOf(dir);
    const s = await after(dir, { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    try {
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      expect(await s.harness.resumable(request("t1").scope)).toMatchObject({ cause: "restart", parked: false });
      expect(s.logged.filter((line) => line.message === EARLIER_ENDED)).toHaveLength(1);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      const turn = s.turn(request("t1", { lead: "keeper", resume: {} }));
      expect(await settles(turn)).toBe(true);
      expect((await turn).outcome).toMatchObject({ status: "released", resumed: { after: "restart" } });
      expect(await settles(s.harness.close())).toBe(true);
      expect(runsUnderWay(file)).toBe(0);
    } finally {
      await s.close();
    }
  });

  test("a judge's run the build before this one left at work, apart from any call and with no record of what it is, is ended as the scene's database is opened, in the earlier build's words, and is under way no more: the scene's next turn is answered", async () => {
    const dir = await crashed("judge");
    asLineBefore(dir);
    const file = databaseOf(dir);
    const answered = (r: RecordedRequest) => (all(r).includes(QUESTION) ? { pieces: [{ text: "No." }] } : { pieces: [{ text: "<reply>Fixture: the lamp is lit.</reply>" }] });
    const s = await stageAt(dir, { durable: true, files: { ".agents/keeper.md": KEEPER, ".rules/fixture-reward.md": JUDGED }, answers: Array(10).fill(answered) });
    try {
      const turn = s.turn(request("t2", { lead: "keeper", parent: "t1" }));
      expect(await settles(turn)).toBe(true);
      expect((await turn).outcome.status).toBe("released");
      // The judge's run, and the lead's beside it where it was still under way, each in the earlier build's words; none is left parked.
      expect(s.logged.filter((line) => line.message === EARLIER_ENDED).length).toBeGreaterThanOrEqual(1);
      expect(s.logged.filter((line) => line.message === ENDED)).toEqual([]);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      expect(await settles(s.harness.close())).toBe(true);
      expect(runsUnderWay(file)).toBe(0);
    } finally {
      await s.close();
    }
  });

  test("a resume of a turn whose run a crash left parked, and two new turns of its session asked in the same moment, are answered one after another: the resume takes the run up whole, each new turn is answered once the one before it has ended, nothing is let go and nothing then waits", async () => {
    const s = await after(await crashed("turn"), { answers: Array(6).fill({ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }) });
    try {
      // Asked of the harness in this order, in one go.
      const asked = [request("t1", { lead: "keeper", resume: {} }), request("t2", { lead: "keeper", parent: "t1", carry: "continuing" }), request("t3", { lead: "keeper", parent: "t2", carry: "continuing" })];
      for (const one of asked) await s.host.givePrompt(one.scope, { messages: one.prompt });
      const answered = asked.map((one) => s.harness.answer(one, new WatchedSink(), new AbortController().signal));
      expect(await settles(Promise.all(answered))).toBe(true);
      const [resumed, second, third] = await Promise.all(answered);
      expect(resumed).toMatchObject({ status: "released", resumed: { after: "restart" } });
      expect([second!.status, third!.status]).toEqual(["released", "released"]);
      expect(s.logged.filter((line) => line.message === LET_GO)).toEqual([]);
      expect(await s.harness.live.waiting(USER, CHAT)).toEqual([]);
      expect(await settles(s.harness.close())).toBe(true);
    } finally {
      await s.close();
    }
  });

  test("a turn whose run a crash left parked, gone on with and released, is offered to be gone on with no more", async () => {
    const s = await after(await crashed("turn"), { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    try {
      expect((await s.turn(request("t1", { lead: "keeper", resume: {} }))).outcome.status).toBe("released");
      expect(await s.harness.resumable(request("t1").scope)).toBeUndefined();
    } finally {
      await s.close();
    }
  });
}
