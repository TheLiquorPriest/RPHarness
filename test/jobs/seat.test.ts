// A job on a host that gives each root session a database (build 2): its run is a task of its own
// session's database, and its agent works through a list in batches. The process is killed in the
// middle of a batch, the database left as a crash leaves it. When RPH starts again the job goes on
// where it stood, where `durable.resumeJobs` is on: the tool call it had finished is not run again,
// the call the crash cut off is answered as cut off and never run again, and when its agent asks for
// the same batches again, those that had ended are answered as they ended and only the one cut off
// is worked again; the trace says the job's run went on after the restart. Where the setting is off,
// the job is listed as interrupted and nothing of it runs. The process killed is this file, run
// again as a script (`JOB_CHILD`). Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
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

if (process.env.JOB_CHILD !== undefined) {
  // The process that is killed: it starts the job, and once two batches have ended and the third is under way, says so and waits.
  const dir = process.env.JOB_CHILD;
  const clock = new FakeClock();
  let third = false;
  const model = scriptedModel(
    routed((at) => {
      if (at === 3) third = true;
      return at === 3 ? undefined : `Batch ${at} indexed.`;
    }),
    { clock },
  );
  const host = await createFolderHost({ dir, user: USER, clock, tools: { note: NOTE.run }, durable: true });
  let ended = 0;
  let told = false;
  let next = 0;
  const harness = createHarness(
    {
      ...host,
      trace: {
        event: (record) => {
          if (record.event.kind === "agent_ended" && record.agent?.definition === "scout") ended += 1;
          if (ended < 2 || !third || told) return;
          told = true;
          // What the two batches ended with is written into the job's task as each ends, in this process's database, which nothing here can watch land: a moment for it.
          setTimeout(() => void process.stdout.write("asked\n"), 500);
        },
        delta: () => {},
        flush: async () => {},
      },
    },
    { models: { agentModel: async () => model.agentModel() }, ids: () => `child-${(next += 1)}` },
  );
  await harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "indexer", brief: LIST });
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /** The stage the job runs on, with the database of each root session, the note counting its runs, and the batches answered `batch` after the restart. */
  async function staged(config: string | undefined, runs: { count: number }, batch: (at: number) => string): Promise<Stage> {
    return (open = await stage({
      durable: true,
      ...(config !== undefined ? { config } : {}),
      files: { ".agents/indexer.md": INDEXER, ".agents/scout.md": SCOUT },
      tools: { note: { ...NOTE, run: async () => ((runs.count += 1), NOTE.run()) } },
      answers: routed(batch),
    }));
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

  test("with durable.resumeJobs off, a job killed in the middle is listed as interrupted when RPH starts again, and nothing of it runs", async () => {
    const runs = { count: 0 };
    const s = await staged("durable:\n  resumeJobs: false\n", runs, (at) => `Batch ${at} run again.`);
    expect(await killed(s.dir)).toContain("asked");

    const [job] = (await s.harness.jobs.list({ user: USER })).jobs;

    expect(job).toMatchObject({ state: "interrupted", stoppedBy: { by: "engine", reason: "restart" } });
    expect(s.trace.of("resumed").filter((record) => "agents" in record.event)).toEqual([]);
    expect(s.model.requests).toEqual([]);
    expect(runs.count).toBe(0);
  });
}

/** Runs this file as the process that is killed, over the stage's folder, until it says the third batch is under way, then kills it. */
async function killed(dir: string): Promise<string> {
  const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, JOB_CHILD: dir }, stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  let heard = "";
  while (!heard.includes("asked")) {
    const { value, done } = await reader.read();
    if (done) break;
    heard += new TextDecoder().decode(value);
  }
  child.kill(9);
  await child.exited;
  return heard;
}
