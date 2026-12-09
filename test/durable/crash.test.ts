// A crash in the middle of a tool call, and the process after it (the review of the seat, its
// finding 1): the run the crash cut off is one nothing takes up (a turn's, a talk's, a job's while
// jobs do not go on after a restart). When its database is opened again it is ended at once, before
// anything else runs, and logged; so the scene's next turn is answered, the thread's next message
// is, the job's database closes, and the harness closes. A run the build before the seat ran on the
// real model left at work is ended so in its own words, its turn or its thread goes on from its record
// on the real model, a turn that build halted goes on so too, and nothing that build wrote is
// rewritten but pi durable's control of the run. The process killed is this file run again, killed
// with SIGKILL while its tool runs (or, for the halted turn, ended once RPH is closed). Every text is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunScope } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { asEarlierBuild, modelsNamed, rewritten, rowsOf } from "./earlier";
import { CHAT, type HostToolFixture, request, type Stage, stageAt, USER, WatchedSink } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const ENDED = "A run a restart cut off was ended when its database was opened again: nothing takes it up after a restart.";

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

type Shape = "turn" | "talk" | "job" | "halted";

/** No wait between tries and no try again of a refusal, so one refusal halts the turn. */
const ONCE = "calls:\n  retryWaitSeconds: 0\n  refusalRetries: 0\n";
const REFUSED = { pieces: [{ thinking: "Fixture thought." }], end: { error: "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.", stop: "refusal" } };
/** The words the open logs a run an earlier build left at work with. */
const EARLIER_ENDED = "A run an earlier build left at work was ended as its database was opened; the turn, job, talk or standing session it was part of goes on from its record, where it can still be gone on with.";

if (process.env.CRASH_CHILD !== undefined) {
  // The process that is killed: it starts the shape's run, which calls the tool that never finishes; `halted`: a turn refused once, which halts, and the process closes RPH and ends. `CRASH_EARLIER`: as the build before the seat ran on the real model.
  const shape = process.env.CRASH_SHAPE as Shape;
  if (process.env.CRASH_EARLIER !== undefined) asEarlierBuild();
  const s = await stageAt(process.env.CRASH_CHILD, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, answers: [shape === "halted" ? REFUSED : CALLS], ...(shape === "halted" ? { config: ONCE } : {}) });
  if (shape === "halted") {
    const { outcome } = await s.turn(request("t1", { lead: "keeper" }));
    if (outcome.status !== "failed") throw new Error(`The halted turn ended ${outcome.status}.`);
    await s.harness.close();
    process.stdout.write("asked\n");
  } else if (shape === "turn") void s.turn(request("t1", { lead: "keeper" }));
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

  test("a turn cut off in a tool call by a crash is ended when the scene's database is opened again, and logged; the scene's next turn is answered and the harness closes", async () => {
    const s = await after(await crashed("turn"), { answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    const turn = s.turn(request("t2", { lead: "keeper", parent: "t1" }));
    expect(await settles(turn)).toBe(true);
    expect((await turn).outcome.status).toBe("released");
    expect(s.logged.filter((line) => line.message === ENDED)).toHaveLength(1);
    expect(await settles(s.close())).toBe(true);
  });

  test("a talk's run cut off in a tool call by a crash is ended when the thread's database is opened again, and logged; the thread's next message is answered and the harness closes", async () => {
    const s = await after(await crashed("talk"), { answers: [{ pieces: [{ text: "Lit since dusk." }] }] });
    const sink = new WatchedSink();
    expect(await settles(s.harness.talk!(THREAD, "keeper", "Fixture: and now?", sink))).toBe(true);
    expect(sink.text).toBe("Lit since dusk.");
    expect(s.logged.filter((line) => line.message === ENDED)).toHaveLength(1);
    expect(await settles(s.close())).toBe(true);
  });

  test("after a crash, the thread shows no run, the cut-off run is seen ended, a stop with no signal left stops it once, and the thread's next message is answered", async () => {
    const s = await after(await crashed("talk"), { answers: [{ pieces: [{ text: "Lit since dusk." }] }] });
    // Its record outlived the process; no run of it goes on in this one.
    expect(await s.harness.talks!.get(THREAD)).toMatchObject({ session: "talk-1", agent: "keeper", state: "open", first: "Fixture: is the lamp lit?" });
    expect((await s.harness.talks!.get(THREAD))?.run).toBeUndefined();
    expect(await settles(s.harness.talks!.stop(THREAD))).toBe(true);
    expect(s.logged.filter((line) => line.message === ENDED)).toHaveLength(1);
    expect(await s.harness.talks!.stop(THREAD)).toBe(false);
    // The call it was in reads as cut off.
    const calls = (await s.harness.talks!.read(THREAD)).entries.filter((entry) => entry.kind === "tool");
    expect(calls).toEqual([expect.objectContaining({ tool: "lamp_check", error: true })]);
    const sink = new WatchedSink();
    expect(await settles(s.harness.talk!(THREAD, "keeper", "Fixture: and now?", sink))).toBe(true);
    expect(sink.text).toBe("Lit since dusk.");
    expect(await settles(s.close())).toBe(true);
  });

  test("a job's run cut off in a tool call by a crash, with jobs left to go on by the owner's word, is ended when the job's database is opened again, as a job's; the job is listed as interrupted and the harness closes", async () => {
    const dir = await crashed("job");
    // The job's is the one database the crash left.
    const files = [...new Bun.Glob("files/**/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
    expect(files).toHaveLength(1);
    // Opened as the harness opens it with durable.resumeJobs off: its run is ended there, not woken.
    const owners: (string | undefined)[] = [];
    const seat = await Seat.open({ file: files[0]!, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, takenUp: () => false, ended: (_conversation, kind) => owners.push(kind), report: () => undefined });
    expect(owners).toEqual(["rph.job"]);
    expect(await settles(seat.close())).toBe(true);
    const s = await after(dir, { answers: [], config: "durable:\n  resumeJobs: false\n" });
    try {
      const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
      expect(job?.state).toBe("interrupted");
    } finally {
      expect(await settles(s.close())).toBe(true);
    }
  });

  /** The one database of a root session the crash left under `dir`, by the session's name. */
  function databaseOf(dir: string, session: string): string {
    const [file] = [...new Bun.Glob(`files/**/sessions/${session}/rph.sqlite`).scanSync({ cwd: dir, absolute: true })];
    if (file === undefined) throw new Error(`No database of ${session} under ${dir}.`);
    return file;
  }

  test("a turn an earlier build left at work is ended when the scene's database is opened again, in its own words; the turn goes on from its record on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const dir = await crashed("turn", true);
    const file = databaseOf(dir, "s1");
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
      expect(rewritten(before, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["pi.live", "pi.usage"], tasks: ["pi.generation", "pi.tool"], submissions: ["continue"] });
    } finally {
      await s.close();
    }
  });

  test("a turn an earlier build halted goes on from its record on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const dir = await crashed("halted", true);
    const file = databaseOf(dir, "s1");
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
      // What the earlier build wrote stands; what moved is the run state, whose failure the run gone on with cleared, the ledger, which keeps its latest state alone and gains the spend of the run gone on with under its model, and the record of the tools offered, cut at the open to those of calls still live.
      expect(rewritten(before, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["rph.tools", "pi.live", "pi.usage"], tasks: [], submissions: [] });
    } finally {
      await s.close();
    }
  });

  test("a talk's run an earlier build left at work is ended when the thread's database is opened again, in its own words; the thread's next message is answered on the real model, and nothing the earlier build wrote is rewritten", async () => {
    const dir = await crashed("talk", true);
    const file = databaseOf(dir, "talk-1");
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
      // What the earlier build wrote stands: its transcript, its conversations, its documents' kept revisions; what moved is pi durable's control of the run the open ended (its run state, its tasks, its submission), and the ledger, which keeps its latest state alone and gains the spend of the run gone on with under its model.
      expect(rewritten(before, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["pi.live", "pi.usage"], tasks: ["pi.generation", "pi.tool"], submissions: ["continue"] });
    } finally {
      await s.close();
    }
  });
}
