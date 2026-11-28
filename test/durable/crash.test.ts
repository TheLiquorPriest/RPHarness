// A crash in the middle of a tool call, and the process after it (the review of the seat, its
// finding 1): the run the crash cut off is one nothing takes up (a turn's, a talk's, a job's while
// jobs do not go on after a restart). When its database is opened again it is ended at once, before
// anything else runs, and logged; so the scene's next turn is answered, the thread's next message
// is, the job's database closes, and the harness closes. The process killed is this file run again,
// killed with SIGKILL while its tool runs. Every text is invented.
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunScope } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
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

type Shape = "turn" | "talk" | "job";

if (process.env.CRASH_CHILD !== undefined) {
  // The process that is killed: it starts the shape's run, which calls the tool that never finishes.
  const shape = process.env.CRASH_SHAPE as Shape;
  const s = await stageAt(process.env.CRASH_CHILD, { durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: HANGS }, answers: [CALLS] });
  if (shape === "turn") void s.turn(request("t1", { lead: "keeper" }));
  else if (shape === "talk") void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
  else void s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: check the lamp." });
} else {
  /** Runs the shape in a process of its own until its tool runs, then kills it, and gives the folder it left. */
  async function crashed(shape: Shape): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-crash-"));
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, CRASH_CHILD: dir, CRASH_SHAPE: shape }, stdout: "pipe", stderr: "inherit" });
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
}
