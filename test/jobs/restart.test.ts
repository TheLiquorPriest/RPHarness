// What a restart does to jobs (§13.5): a job that was running is found interrupted with what it had
// said, written and spent as the process stood when it was cut off; a job that was only waiting waits
// again from its kept start. The cut-off is a second harness over the same store, found at the user's
// first call, while the first still runs: nothing it kept after the cut is the second's to read. A job
// gone on with after a restart lists what its agent still carries at the sizes they were counted at.
// Everything here is invented.
import { afterEach, describe, expect, test } from "bun:test";
import type { JobView } from "../../src/contract";
import { createHarness } from "../../src/index";
import { Ratios } from "../../src/model/ratio";
import { gate, scriptedModel } from "../../src/testing/rig";
import { CHAT, request, said, type Stage, stage, textOf, USER } from "../harness/support";
import { jobOf, userHarness } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo, note]\n---\nFixture keeper: you count what you are asked to count.\n";
const BRIEF = "Count the bells in the tower.";
const NOTE = {
  tier: "write" as const,
  lane: "engine",
  description: "Fixture: notes what it is told.",
  run: async () => said("Noted the count.\nIt stands in the ledger."),
};
const MORE = { call: "todo", args: { items: [{ text: "count the rest" }] } };

/** What the host was told of each job, in order. */
function toldJobs(s: Stage): JobView[] {
  return s.told.flatMap((told) => (told.kind === "job" ? [told.payload as JobView] : []));
}

/** Resolves once `count` jobs have ended in `state`, as the trace shows them. */
function jobEnded(s: Stage, state: JobView["state"], count = 1): Promise<void> {
  return s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.state === state).length >= count);
}

const NONE = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

describe("a job cut off by a restart", () => {
  test("a job stopped by a restart mid-run shows the calls and tokens it spent", async () => {
    const held = gate();
    const s = (open = await stage({
      files: { ".agents/keeper.md": KEEPER },
      tools: { note: NOTE },
      answers: [
        { pieces: [{ text: "Counted three so far." }, MORE], usage: { input: 100, output: 20 } },
        { pieces: [{ hold: held }, { text: "Never written." }] },
      ],
    }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    // Its second call is under way; the first has ended and been kept.
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 2);
    await s.harness.jobs!.list({ user: USER });

    const { harness } = userHarness(s, {});
    try {
      // The process the job ran in is gone as far as the second one can tell: what it kept is what it spent.
      expect(await harness.jobs!.get(USER, job.id)).toMatchObject({ state: "interrupted", report: "Counted three so far.", usage: { calls: 1, input: 100, output: 20 } });
    } finally {
      held.open();
      await harness.close();
    }
  });

  test("an interrupted job lists its latest text and every write it made before the restart", async () => {
    const held = gate();
    const s = (open = await stage({
      files: { ".agents/keeper.md": KEEPER },
      tools: { note: NOTE },
      answers: [
        { pieces: [{ text: "Counted three so far." }, { call: "note" }] },
        { pieces: [{ text: "Counted five so far." }, { call: "note" }] },
        { pieces: [{ hold: held }, { text: "Never written." }] },
      ],
    }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 3);
    await s.harness.jobs!.list({ user: USER });

    const { harness } = userHarness(s, {});
    try {
      const found = await harness.jobs!.get(USER, job.id);
      expect(found).toMatchObject({ state: "interrupted", report: "Counted five so far." });
      // Each write the job made, by tool and lane, as the tool's own answer began.
      expect(found?.wrote).toEqual([
        { tool: "note", lane: "engine", line: "Noted the count." },
        { tool: "note", lane: "engine", line: "Noted the count." },
      ]);
    } finally {
      held.open();
      await harness.close();
    }
  });

  test("the day's job tokens include a call of a job as it ends: a harness over the same store, started while that job's tool still runs, finds them spent", async () => {
    const held = gate();
    const slow = { ...NOTE, run: async () => (await held.opened, said("Noted the count.")) };
    const s = (open = await stage({
      config: "jobs:\n  tokensPerDay: 400\nlimits:\n  minAnswerTokens: 1\n",
      files: { ".agents/keeper.md": KEEPER },
      tools: { note: slow },
      answers: [{ pieces: [{ text: "Counted three so far." }, { call: "note" }], usage: { input: 350, output: 100 } }, { pieces: [{ text: "Counted four." }] }],
    }));
    await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF });
    // Its first call has ended and its tool is under way: the job has not ended, and the day already holds the call.
    await s.trace.seen((record) => record.event.kind === "tool_started" && record.event.tool === "note");

    const again = createHarness(s.env, { models: { agentModel: async () => scriptedModel([], { clock: s.clock }).agentModel() }, ids: () => "again" });
    try {
      expect(await again.jobs!.start(request("t2").scope, { agent: "keeper", brief: BRIEF })).toEqual({ refused: "day-tokens", max: 400, value: 450 });
    } finally {
      held.open();
      await again.close();
    }
  });
});

describe("a job that was waiting", () => {
  test("a queued job can read its own queue during preparation while outside readers wait for recovery", async () => {
    const entered = gate();
    const resume = gate();
    const seen: unknown[] = [];
    const s = (open = await stage({
      files: { ".agents/keeper.md": KEEPER }, tools: { note: NOTE },
      answers: [{ pieces: [{ text: "Counted seven." }] }],
      events: (events) => ({ ...events, attachments: async ({ user }) => {
        const jobs = s.harness.jobs;
        seen.push((await jobs.list({ user })).jobs[0]?.id, (await jobs.get(user, "waiting"))?.state, await jobs.switches(user));
        entered.open();
        await resume.opened;
        return [{ name: "given:queue", text: "One job." }];
      } }),
    }));
    await s.env.store.jobs.set({ user: USER }, {
      id: "waiting", agent: "keeper", brief: BRIEF, attach: ["given:queue"], state: "queued",
      scope: { user: USER, chat: CHAT, session: "job-session" }, startedBy: "user", started: 100, usage: NONE,
    });
    const { jobs } = await s.restart(false);
    const first = jobs.list({ user: USER });
    await entered.opened;
    const outside = jobs.get(USER, "waiting");
    resume.open();
    expect((await first).jobs[0]).toMatchObject({ id: "waiting", state: "running" });
    expect((await outside)?.state).toBe("running");
    expect(seen).toEqual(["waiting", "queued", { off: false, held: false }]);
    await jobEnded(s, "done");
  });

  test("a queued job found at a restart is queued again and runs when a place frees", async () => {
    const s = (open = await stage({ config: "jobs:\n  atOnce: 1\n", files: { ".agents/keeper.md": KEEPER }, tools: { note: NOTE }, answers: [] }));
    // Two jobs a process was holding for a place when it stopped: each with the start it was given.
    const waiting = (id: string, started: number, brief: string, extra: Partial<JobView> = {}): JobView => ({
      id,
      agent: "keeper",
      brief,
      state: "queued",
      scope: { user: USER, chat: CHAT, session: `job-session-${id}`, turn: "t1" },
      startedBy: "user",
      started,
      usage: NONE,
      ...extra,
    });
    await s.env.store.jobs.set({ user: USER }, waiting("waited-2", 200, "Count the lamps."));
    await s.env.store.jobs.set({ user: USER }, waiting("waited-1", 100, BRIEF, { limits: { calls: 1 }, attach: ["notes/gone.md"] }));

    const first = gate();
    const model = scriptedModel([{ pieces: [{ hold: first }, { text: "Counted seven." }, MORE] }, { pieces: [{ text: "Counted nine." }] }], { clock: s.clock });
    const { harness } = userHarness(s, { "": model });
    try {
      // The user's first call finds them: the older takes the one place, the other waits for it, and neither is told as interrupted.
      expect((await harness.jobs!.list({ user: USER })).jobs.map((job) => [job.id, job.state])).toEqual([
        ["waited-2", "queued"],
        ["waited-1", "running"],
      ]);
      expect(toldJobs(s).map((job) => [job.id, job.state])).toEqual([
        ["waited-1", "queued"],
        ["waited-2", "queued"],
        ["waited-1", "running"],
      ]);

      first.open();
      await jobEnded(s, "done", 2);
      expect(toldJobs(s).slice(3).map((job) => [job.id, job.state])).toEqual([
        ["waited-1", "done"],
        ["waited-2", "running"],
        ["waited-2", "done"],
      ]);
      // From its kept start: its brief, and the limit its start gave (one call), whose record says which.
      expect(textOf(model.requests[0]!.messages.find((message) => message.role === "user")!)).toContain(BRIEF);
      expect(textOf(model.requests[1]!.messages.find((message) => message.role === "user")!)).toContain("Count the lamps.");
      expect(await harness.jobs!.get(USER, "waited-1")).toMatchObject({ state: "done", report: "Counted seven.", limit: { limit: "calls", per: "job", max: 1, value: 1 }, limits: { calls: 1 }, attach: ["notes/gone.md"] });
      expect(await harness.jobs!.get(USER, "waited-2")).toMatchObject({ state: "done", report: "Counted nine." });
    } finally {
      first.open();
      await harness.close();
    }
  });

  test("a harness closed with a job waiting keeps it queued, and the next harness queues it again, while the one that was running stays interrupted (durable.resumeJobs off)", async () => {
    const held = gate();
    const s = (open = await stage({ config: "jobs:\n  atOnce: 1\ndurable:\n  resumeJobs: false\n", files: { ".agents/keeper.md": KEEPER }, tools: { note: NOTE }, answers: [{ pieces: [{ hold: held }, { text: "Never written." }] }] }));
    const running = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    const waiting = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: "Count the lamps." }));
    expect([running.state, waiting.state]).toEqual(["running", "queued"]);
    await s.harness.close();
    expect([(await s.env.store.jobs.get({ user: USER }, running.id))?.state, (await s.env.store.jobs.get({ user: USER }, waiting.id))?.state]).toEqual(["interrupted", "queued"]);

    const { harness } = userHarness(s, { "": scriptedModel([{ pieces: [{ text: "Counted nine." }] }], { clock: s.clock }) });
    try {
      await harness.jobs!.list({ user: USER });
      await jobEnded(s, "done");

      expect(await harness.jobs!.get(USER, waiting.id)).toMatchObject({ state: "done", report: "Counted nine." });
      expect(await harness.jobs!.get(USER, running.id)).toMatchObject({ state: "interrupted" });
    } finally {
      await harness.close();
    }
  });

  test("a job whose start says it is interrupted after a restart is not queued again: it is kept as interrupted, its start kept, and nothing of it runs (the job at work is kept as interrupted: durable.resumeJobs off)", async () => {
    const held = gate();
    const s = (open = await stage({ config: "jobs:\n  atOnce: 1\ndurable:\n  resumeJobs: false\n", files: { ".agents/keeper.md": KEEPER }, tools: { note: NOTE }, answers: [{ pieces: [{ hold: held }, { text: "Never written." }] }] }));
    const running = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: BRIEF }));
    const waiting = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: "Count the lamps.", afterRestart: "interrupted" }));
    expect([running.state, waiting.state, waiting.afterRestart]).toEqual(["running", "queued", "interrupted"]);
    await s.harness.close();

    const model = scriptedModel([{ pieces: [{ text: "Counted nine." }] }], { clock: s.clock });
    const { harness } = userHarness(s, { "": model });
    try {
      expect(await harness.jobs!.get(USER, waiting.id)).toMatchObject({ state: "interrupted", afterRestart: "interrupted", brief: "Count the lamps.", stoppedBy: { by: "engine", reason: "restart" } });
      expect(model.requests).toEqual([]);
    } finally {
      await harness.close();
    }
  });
});

describe("a job gone on with after a restart", () => {
  test("an answer its agent still carries is listed after the restart at the size it was first counted at, though its connection's ratio moved between", async () => {
    const LEDGER = `Fixture ledger: ${"the north bell was rung at noon. ".repeat(60)}`;
    const READER = "---\nname: reader\ndescription: Fixture reader of the ledger.\nmodel: default\ntools: [window, ledger]\n---\nFixture reader: you read the ledger.\n";
    /** Ratios that keep the name each call was heard under. */
    class Named extends Ratios {
      readonly names = new Set<string>();
      override heard(user: string, connection: string, chars: number, tokens: number, keep: number): void {
        this.names.add(connection);
        super.heard(user, connection, chars, tokens, keep);
      }
    }
    const ratios = new Named();
    const held = gate();
    const s = (open = await stage({
      durable: true,
      ratios,
      files: { ".agents/reader.md": READER },
      tools: { ledger: { tier: "read", description: "Fixture: reads the ledger.", run: async () => said(LEDGER) } },
      answers: [
        { pieces: [{ call: "ledger", args: {}, id: "r-1" }], usage: { input: 1_000, output: 10 } },
        { pieces: [{ call: "window", args: {}, id: "w-1" }] },
        { pieces: [{ hold: held }, { text: "Never written." }] },
        { pieces: [{ call: "window", args: {}, id: "w-2" }] },
        { pieces: [{ text: "The ledger is read." }] },
      ],
    }));
    const job = jobOf(await s.harness.jobs!.start(request("t1").scope, { agent: "reader", brief: "Read the ledger." }));
    await s.trace.seen((record) => record.event.kind === "call_started" && record.event.call === 3);
    // The model holds that call a few turns of the event loop after its run starts it.
    await s.model.received(3);
    const sizeIn = (listed: string | undefined): number => Number(/call:r-1: the result of ledger, (\d+) tokens/.exec(listed ?? "")?.[1]);
    const resultIn = (id: string): string | undefined => {
      for (const req of s.model.requests) {
        const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
        if (found !== undefined) return textOf(found);
      }
      return undefined;
    };
    const first = sizeIn(resultIn("w-1"));
    expect(first).toBeGreaterThan(100);
    // The connection's calls are now heard at ten characters a token, as they may be after the restart.
    const [connection] = [...ratios.names];
    expect(connection).toBeDefined();
    ratios.heard(USER, connection!, 10_000_000, 1_000_000, 20);

    await s.restart(true);
    await s.harness.jobs!.list({ user: USER });
    await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.id === job.id && record.event.job.state === "done"));
    expect(resultIn("w-2")).toContain("call:r-1: the result of ledger");
    expect(sizeIn(resultIn("w-2"))).toBe(first);
  }, 30_000);
});
