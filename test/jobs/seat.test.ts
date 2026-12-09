// A job on a host that gives each root session a database (build 2): its run is a task of its own
// session's database, and its agent works through a list in batches. The process is killed in the
// middle of a batch, the database left as a crash leaves it. When RPH starts again the job goes on
// where it stood, where `durable.resumeJobs` is on: the tool call it had finished is not run again,
// the call the crash cut off is answered as cut off and never run again, and when its agent asks for
// the same batches again, those that had ended are answered as they ended and only the one cut off
// is worked again; the trace says the job's run went on after the restart. Where the setting is off,
// the job is listed as interrupted and nothing of it runs. A job the host stops RPH under
// (`harness.close()`, not a crash) goes on at the next start as one killed does. The process killed
// or closed is this file, run again as a script (`JOB_CHILD`). Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Seat } from "../../src/durable/seat";
import { asEarlierBuild, modelsNamed, rewritten, rowsOf } from "../durable/earlier";
import { createFolderHost } from "../../src/hosts/folder";
import { createHarness } from "../../src/index";
import { type Answer, FakeClock, gate, type RecordedRequest, scriptedModel } from "../../src/testing/rig";
import { CHAT, said, type Stage, stage, textOf, USER } from "../harness/support";

const INDEXER = "---\nname: indexer\ndescription: Fixture indexer of the harbour's ledger.\nmodel: default\ntools: [task, note]\n---\nFixture indexer: you index what you are given.\n";
const SCOUT = "---\nname: scout\ndescription: Fixture scout of the ledger.\nmodel: default\ntools: []\n---\nFixture scout: you index one batch.\n";
const LIST = "Index every entry of the harbour's ledger, in three batches.";
const TASK = { agent: "scout", shared: "For each entry, write its subject in one line.", pieces: [1, 2, 3].map((at) => ({ brief: `Batch ${at}: entries ${at * 10} to ${at * 10 + 9}.`, name: `batch ${at}` })) };
const NOTE = { tier: "read" as const, description: "Fixture: notes where the list begins.", run: async () => said("The ledger begins at the north light.") };

/** The batch a request is a piece of, counted from 1; 0 for the job's own agent. */
function batchOf(request: RecordedRequest): number {
  const brief = request.messages
    .filter((message) => message.role === "user")
    .map(textOf)
    .join("\n");
  return [1, 2, 3].find((at) => brief.includes(`Batch ${at}:`)) ?? 0;
}

/**
 * The model's answers, by whose request it is: the job's agent notes where the list begins, gives
 * the list out in three batches, asks for them again after a call of them was cut off, and then
 * answers. A batch answers `batch(at)`, or holds where it gives none.
 */
function routed(batch: (at: number) => string | undefined): Answer[] {
  const route: Answer = (request) => {
    const at = batchOf(request);
    if (at !== 0) {
      const text = batch(at);
      return text !== undefined ? { pieces: [{ text }] } : { pieces: [{ hold: gate() }] };
    }
    const last = request.messages.filter((message: Message) => message.role === "toolResult").at(-1);
    if (last === undefined) return { pieces: [{ call: "note", args: {}, id: "n-1" }] };
    if (last.role === "toolResult" && last.toolCallId === "n-1") return { pieces: [{ call: "task", args: TASK, id: "t-1" }] };
    if (last.role === "toolResult" && last.toolCallId === "t-1") return { pieces: [{ call: "task", args: TASK, id: "t-2" }] };
    return { pieces: [{ text: "The ledger is indexed." }] };
  };
  return Array.from({ length: 30 }, () => route);
}

/** The model's answers for a job that asks: its first call spends past its ask point and notes; anything after is never to be asked for. */
function asking(): Answer[] {
  const route: Answer = (request) => (request.messages.some((message: Message) => message.role === "toolResult") ? { pieces: [{ text: "Never written." }] } : { pieces: [{ text: "Counted three bells." }, { call: "note", args: {}, id: "n-1" }], usage: { input: 800, output: 300 } });
  return Array.from({ length: 10 }, () => route);
}

/** How the killed process's job is started: over a list in batches, the same with its start saying it never goes on by itself after a restart, the same by a build that gave every conversation its seat's own model, or a job that asks at its ask point. */
type ChildKind = "batches" | "batches-interrupted" | "batches-earlier" | "asking";

if (process.env.JOB_CHILD !== undefined) {
  // The process that is killed: it starts the job and, once it is where the test wants it (two batches ended and the third under way, or the job asking and its agent held), says so and waits; with `JOB_CHILD_END=close` it closes RPH there instead, as a host stops it, and ends.
  const dir = process.env.JOB_CHILD;
  const kind = (process.env.JOB_CHILD_KIND ?? "batches") as ChildKind;
  const closes = process.env.JOB_CHILD_END === "close";
  // A build before the seat ran on the real model.
  if (kind === "batches-earlier") asEarlierBuild();
  const clock = new FakeClock();
  let third = false;
  const model = scriptedModel(
    kind === "asking"
      ? asking()
      : routed((at) => {
          if (at === 3) third = true;
          return at === 3 ? undefined : `Batch ${at} indexed.`;
        }),
    { clock },
  );
  const host = await createFolderHost({ dir, user: USER, clock, tools: { note: NOTE.run }, durable: true });
  let ended = 0;
  let told = false;
  let next = 0;
  const say = (): void => {
    if (told) return;
    told = true;
    // What the job keeps of itself is written into its database as it goes, in this process, which nothing here can watch land: a moment for it.
    setTimeout(() => {
      if (!closes) return void process.stdout.write("asked\n");
      void harness.close().then(() => {
        process.stdout.write("asked\n");
        process.exit(0);
      });
    }, 500);
  };
  const harness = createHarness(
    {
      ...host,
      trace: {
        event: (record) => {
          if (kind === "asking") {
            if (record.event.kind === "paused" && record.agent?.definition === "indexer") say();
            return;
          }
          if (record.event.kind === "agent_ended" && record.agent?.definition === "scout") ended += 1;
          if (ended >= 2 && third) say();
        },
        delta: () => {},
        flush: async () => {},
      },
    },
    { models: { agentModel: async () => model.agentModel() }, ids: () => `child-${(next += 1)}` },
  );
  await harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "indexer", brief: LIST, ...(kind === "asking" ? { limits: { askAt: 1000 } } : {}), ...(kind === "batches-interrupted" ? { afterRestart: "interrupted" as const } : {}) });
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /** The stage the job runs on, with the database of each root session, the note counting its runs, and the model's answers after the restart: the batches answered `batch`, or `answers` whole. */
  async function staged(config: string | undefined, runs: { count: number }, batch: ((at: number) => string) | Answer[]): Promise<Stage> {
    return (open = await stage({
      durable: true,
      ...(config !== undefined ? { config } : {}),
      files: { ".agents/indexer.md": INDEXER, ".agents/scout.md": SCOUT },
      tools: { note: { ...NOTE, run: async () => ((runs.count += 1), NOTE.run()) } },
      answers: Array.isArray(batch) ? batch : routed(batch),
    }));
  }

  /** The kinds of task still live in the job's own database, read once the harness is closed: none once nothing of the job may run. */
  async function liveIn(s: Stage, session: string): Promise<string[]> {
    await s.harness.close();
    const seat = await Seat.open({ file: await s.env.durable!.file({ user: USER, chat: CHAT, session }), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
    try {
      return (await seat.harness.inspect(BACKGROUND_CONTEXT)).tasks.map((task) => task.record.kind).sort();
    } finally {
      await seat.close();
    }
  }

  test("a job killed in the middle of a batch goes on when its database is opened again: no finished call or batch is run again, and only the batch cut off is worked again", async () => {
    const runs = { count: 0 };
    const s = await staged(undefined, runs, (at) => (at === 3 ? "Batch 3 indexed." : `Batch ${at} run again.`));
    expect(await killed(s.dir)).toContain("asked");

    // RPH starts again: the user's first call finds the job its database holds under way.
    await s.harness.jobs.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));

    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    expect(job).toMatchObject({ state: "done", report: "The ledger is indexed." });
    // The host learns what went on: the job's run, and its agent.
    const resumed = s.trace.of("resumed").find((record) => "agents" in record.event);
    expect(resumed?.agent?.definition).toBe("indexer");
    expect(resumed?.event).toEqual({ kind: "resumed", run: "job", agents: [resumed!.agent!.id], after: "restart" });
    // The note it had finished is not run again, and nothing of the first two batches is asked again.
    expect(runs.count).toBe(0);
    expect(s.model.requests.filter((request) => batchOf(request) === 1 || batchOf(request) === 2)).toEqual([]);
    expect(s.model.requests.filter((request) => batchOf(request) === 3).length).toBe(1);
    // Its first request again holds its work as it stood: the note's result, and the call of the batches answered as cut off.
    const first = s.model.requests[0]!;
    const results = first.messages.filter((message) => message.role === "toolResult");
    expect(results.map((message) => (message.role === "toolResult" ? message.toolCallId : ""))).toEqual(["n-1", "t-1"]);
    expect(textOf(results[0]!)).toContain("north light");
    expect(textOf(results[1]!)).not.toContain("indexed");
    // The call that asked again has every batch: the two that had ended, as they ended, and the third.
    const again = textOf(s.trace.of("tool_ended").find((record) => record.event.callId === "t-2")!.event.result);
    for (const line of ["Batch 1 indexed.", "Batch 2 indexed.", "Batch 3 indexed."]) expect(again).toContain(line);
    expect(again).not.toContain("run again");
    // Each batch under a handle of its own: the one worked again takes none the two before took.
    const handles = [...again.matchAll(/(scout-\d+) \(batch \d\) made/g)].map((match) => match[1]);
    expect(new Set(handles).size).toBe(3);
  });

  test("a job an earlier build left at work on its seat's own model goes on when its database is opened again: its run is ended at the open, the job goes on from its record on the real model, and nothing it finished runs again", async () => {
    const runs = { count: 0 };
    const s = await staged(undefined, runs, (at) => (at === 3 ? "Batch 3 indexed." : `Batch ${at} run again.`));
    expect(await killed(s.dir, "batches-earlier")).toContain("asked");
    const files = [...new Bun.Glob("files/**/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
    expect(files).toHaveLength(1);
    const before = rowsOf(files[0]!);
    // The job's agent and its three batches' scouts, every one on the seat's own model then.
    expect(await modelsNamed(files[0]!)).toEqual(["rph/seat", "rph/seat", "rph/seat", "rph/seat"]);

    await s.harness.jobs.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
    expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "The ledger is indexed." });
    // The job's own run was ended at the open, though jobs go on after a restart: the model it named is no longer there.
    expect(s.logged.filter((line) => line.message === "A run an earlier build left at work was ended as its database was opened; the turn, job, talk or standing session it was part of goes on from its record, where it can still be gone on with." && line.fields?.owner === "rph.job")).toHaveLength(1);
    expect(s.logged.filter((line) => line.message.startsWith("A run a restart cut off was ended"))).toEqual([]);
    expect(s.trace.of("resumed").find((record) => "agents" in record.event)?.event).toMatchObject({ run: "job", after: "restart" });
    expect(runs.count).toBe(0);
    expect(s.model.requests.filter((request) => batchOf(request) === 1 || batchOf(request) === 2)).toEqual([]);
    expect(s.model.requests.filter((request) => batchOf(request) === 3).length).toBe(1);
    // The job's agent went on on the real model, and the batch worked again on a scout made anew there; the two scouts whose batches had ended are not run again and name the model they ran on.
    await s.harness.close();
    expect((await modelsNamed(files[0]!)).sort()).toEqual(["rph/seat", "rph/seat", "rph/seat", `rig/${s.model.model.id}`, `rig/${s.model.model.id}`].sort());
    const changed = rewritten(before, rowsOf(files[0]!));
    // What the earlier build wrote stands, but the job's count of the same call in a row, a document of its task, let go as the job ended.
    expect({ conversations: changed.conversations, entries: changed.entries, documents: changed.documents }).toEqual({ conversations: [], entries: [], documents: ["rph.job-repeats"] });
  });

  test("a job at work when its host stops RPH (harness.close(), not a crash) is kept running, and goes on at the next start where it stood", async () => {
    const runs = { count: 0 };
    const s = await staged(undefined, runs, (at) => (at === 3 ? "Batch 3 indexed." : `Batch ${at} run again.`));
    expect(await killed(s.dir, "batches", true)).toContain("asked");
    // Until RPH starts again its record says it is at work, as it is: nothing told it ended.
    expect((await s.env.store.jobs.list({ user: USER }, {})).jobs).toMatchObject([{ state: "running" }]);

    await s.harness.jobs.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
    expect((await s.harness.jobs.list({ user: USER })).jobs[0]).toMatchObject({ state: "done", report: "The ledger is indexed." });
    expect(s.trace.of("job").map((record) => record.event.job.state)).toEqual(["queued", "running", "done"]);
    expect(s.trace.of("resumed").find((record) => "agents" in record.event)?.event).toMatchObject({ run: "job", after: "restart" });
    // Nothing it had finished is done again: the note, the first two batches.
    expect(runs.count).toBe(0);
    expect(s.model.requests.filter((request) => batchOf(request) === 1 || batchOf(request) === 2)).toEqual([]);
    expect(s.model.requests.filter((request) => batchOf(request) === 3).length).toBe(1);
  });

  test("with durable.resumeJobs off, a job killed in the middle is listed as interrupted when RPH starts again, nothing of it runs, and its task and its run are ended in its database", async () => {
    const runs = { count: 0 };
    const s = await staged("durable:\n  resumeJobs: false\n", runs, (at) => `Batch ${at} run again.`);
    expect(await killed(s.dir)).toContain("asked");

    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;

    expect(job).toMatchObject({ state: "interrupted", stoppedBy: { by: "engine", reason: "restart" } });
    expect(s.trace.of("resumed").filter((record) => "agents" in record.event)).toEqual([]);
    expect(s.model.requests).toEqual([]);
    expect(runs.count).toBe(0);
    expect(await liveIn(s, job!.scope.session)).toEqual([]);
  });

  test("a job whose start says it is interrupted after a restart is listed so, its start kept, though durable.resumeJobs is on: nothing of it runs, and its task is ended in its database", async () => {
    const runs = { count: 0 };
    const s = await staged(undefined, runs, (at) => `Batch ${at} run again.`);
    expect(await killed(s.dir, "batches-interrupted")).toContain("asked");

    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;

    expect(job).toMatchObject({ state: "interrupted", afterRestart: "interrupted", stoppedBy: { by: "engine", reason: "restart" } });
    expect(s.model.requests).toEqual([]);
    expect(runs.count).toBe(0);
    expect(await liveIn(s, job!.scope.session)).toEqual([]);
  });

  test("a job asking the owner at its ask point when RPH stops still asks after the restart, its question kept: it makes no call until he answers, and ends with what it has when he says to end", async () => {
    const runs = { count: 0 };
    const s = await staged(undefined, runs, asking());
    expect(await killed(s.dir, "asking")).toContain("asked");

    await s.harness.jobs.list({ user: USER });
    // Its agent goes on, and waits at its next call for his answer.
    await s.trace.seen((record) => record.event.kind === "paused" && record.agent?.definition === "indexer");
    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;
    expect(job).toMatchObject({ state: "asking", asks: { at: 1000, tokens: 1100 } });
    expect(s.model.requests).toEqual([]);

    expect(await s.harness.jobs.answer(USER, job!.id, { go: "end" })).toMatchObject({ state: "done", report: "Counted three bells." });
    expect(s.model.requests).toEqual([]);
    expect(runs.count).toBe(0);
  });
}

/** Runs this file as the process that is killed, over the stage's folder, with its job started as `kind` says, until it says the job is where the test wants it, then kills it; `closes`: it closes RPH there itself, as a host stops it, and the run waits for it to end. */
async function killed(dir: string, kind: ChildKind = "batches", closes = false): Promise<string> {
  const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, JOB_CHILD: dir, JOB_CHILD_KIND: kind, ...(closes ? { JOB_CHILD_END: "close" } : {}) }, stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let heard = "";
  while (!heard.includes("asked")) {
    const { value, done } = await reader.read();
    if (done) break;
    heard += new TextDecoder().decode(value);
  }
  if (!closes) child.kill(9);
  await child.exited;
  return heard;
}
