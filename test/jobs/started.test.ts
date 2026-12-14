// A job an agent of another job started counts into that job's limits whenever that job's run is
// under way, so a chain of jobs spends no more than the first one may: after a restart that cut
// both off and both went on, the starter first or the started job first, and after the owner
// carried the started job on while its starter ran. While the starter's run is not under way the
// started job's calls count into none of it, but a new job still checks its starter's allowance
// before its first call. Every name and text is invented.
import { expect, test } from "bun:test";
import type { JobLimits, JobView } from "../../src/contract";
import { type Answer, type Gate, gate, type RecordedRequest } from "../../src/testing/rig";
import { type HostToolFixture, request, type Stage, stage, USER } from "../harness/support";
import { whose } from "../standing/support";

function def(name: string, tools: string, standing = false): string {
  return `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\n${standing ? "standing: true\n" : ""}tools: [${tools}]\n---\nFixture ${name}: walk where you are sent.\n`;
}

const FILES = { ".agents/scout.md": def("scout", "job_start"), ".agents/mapper.md": def("mapper", "lamp_check, chart") };
const SCOPE = request("t1").scope;
const OVER: Partial<Record<JobView["state"], true>> = { done: true, failed: true, cancelled: true, "off-path": true, interrupted: true };
const START = { pieces: [{ call: "job_start", args: { agent: "mapper", brief: "Fixture brief: map the shore." } as never, id: "s-1" }] } satisfies Answer;

const call = (tool: string, id: string): Answer => ({ pieces: [{ call: tool, args: {} as never, id }] });
const words = (text: string): Answer => ({ pieces: [{ text }] });
const held = (hold: Gate, text: string): Answer => ({ pieces: [{ hold }, { text }] });

/** The tools the mapper holds: a lamp check, and a chart that waits for `charted` before it answers. */
function tools(charted: Promise<void>): Record<string, HostToolFixture> {
  const said = (text: string) => ({ content: [{ type: "text" as const, text }] });
  return {
    lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => said("Fixture: the lamp is lit.") },
    chart: {
      tier: "read",
      description: "Fixture: charts the shore.",
      run: async () => {
        await charted;
        return said("Fixture: the shore is charted.");
      },
    },
  };
}

/** Each fixture's answers in turn, by the words its definition opens with. */
function by(scripts: { scout: Answer[]; mapper: Answer[] }, asked: RecordedRequest[]): Answer[] {
  const next = { scout: 0, mapper: 0 };
  const answer: Answer = (r) => {
    asked.push(r);
    const name = whose(r).includes("Fixture mapper:") ? "mapper" : "scout";
    const script = scripts[name][next[name]];
    next[name] += 1;
    if (script === undefined) throw new Error(`Fixture ${name} was asked more than its script holds.`);
    return typeof script === "function" ? script(r) : script;
  };
  return Array(64).fill(answer);
}

/** Waits until the agents of `definition` have called their model `n` times, over every run. */
function calling(s: Stage, definition: string, n: number): Promise<unknown> {
  return s.trace.seen(() => s.trace.of("call_started").filter((record) => record.agent?.definition === definition).length >= n);
}

/** Waits until the job `id` has ended `count` times. */
function over(s: Stage, id: string, count = 1): Promise<unknown> {
  return s.trace.seen(() => s.trace.of("job").filter((record) => record.event.job.id === id && OVER[record.event.job.state] === true).length >= count);
}

/** Starts the scout's job, the owner's own, with `limits` in place of the settings'. */
async function scoutStarted(s: Stage, limits: JobLimits, afterRestart?: "interrupted"): Promise<string> {
  const job = await s.harness.jobs.start(SCOPE, { agent: "scout", brief: "Fixture brief: start a mapper.", limits, ...(afterRestart !== undefined ? { afterRestart } : {}) });
  if ("refused" in job) throw new Error(`The job was refused: ${job.refused}`);
  return job.id;
}

/** The job the scout's agent started. */
async function mapperOf(s: Stage, scout: string): Promise<string> {
  const mapper = (await s.harness.jobs.list({ user: USER })).jobs.find((view) => view.id !== scout);
  if (mapper === undefined) throw new Error("The scout started no job.");
  return mapper.id;
}

const mapperAsked = (asked: readonly RecordedRequest[]): number => asked.filter((r) => whose(r).includes("Fixture mapper:")).length;

for (const standing of [false, true]) for (const { active, calls, spent } of [
  { active: false, calls: 1, spent: 1 },
  { active: false, calls: 2, spent: 2 },
  { active: false, calls: 3, spent: 2 },
  { active: true, calls: 1, spent: 1 },
  { active: true, calls: 2, spent: 1 },
]) {
  test(`the ${standing ? "standing " : ""}mapper's first call when the scout ${active ? "is still working" : "finished first"} and has spent ${spent} of ${calls} calls`, async () => {
    // One place keeps the mapper queued until the scout ends. With two, a tool of the very
    // answer that started the mapper holds the scout until the mapper ends, even at its limit.
    const charted = gate();
    const asked: RecordedRequest[] = [];
    const s = await stage({
      durable: true,
      config: `jobs:\n  atOnce: ${active ? 2 : 1}\n`,
      files: { ".agents/scout.md": def("scout", "job_start, chart"), ".agents/mapper.md": def("mapper", "lamp_check, chart", standing) },
      tools: tools(charted.opened),
      answers: by({
        scout: active ? [{ pieces: [...START.pieces, { call: "chart", args: {} as never, id: "s-2" }] }] : [START, words("Fixture scout: finished.")],
        mapper: [words("Fixture mapper: mapped.")],
      }, asked),
    });
    const scout = await scoutStarted(s, { calls });
    try {
      await s.trace.seen(() => s.trace.of("job").some(({ event }) => event.job.agent === "mapper" && event.job.state === "done"));
      const mapper = await mapperOf(s, scout);
      const jobs = s.trace.of("job").map(({ event }) => event.job);
      const queued = jobs.findIndex((job) => job.id === mapper && job.state === "queued");
      const began = jobs.findIndex((job) => job.id === mapper && job.state === "running");
      const ended = jobs.findIndex((job) => job.id === scout && job.state === "done");
      expect(queued).toBeGreaterThanOrEqual(0);
      expect(began).toBeGreaterThan(queued);
      if (active) {
        expect(ended).toBe(-1);
        expect(await s.harness.jobs.get(USER, scout)).toMatchObject({ state: "running" });
      } else {
        expect(ended).toBeGreaterThan(queued);
        expect(ended).toBeLessThan(began);
      }
      const child = await s.harness.jobs.get(USER, mapper);
      expect(child?.key).toBe(standing ? "mapper" : undefined);
      expect(child?.owed).not.toBe(true);
      if (spent === calls) {
        expect(mapperAsked(asked)).toBe(0);
        const limit = { limit: "calls", per: "job", max: calls, value: spent } as const;
        if (standing) expect(s.trace.of("agent_ended").find(({ agent }) => agent?.key === "mapper")?.event.limit).toEqual(limit);
        expect(child).toMatchObject({ usage: { calls: 0 }, limit, stoppedBy: { by: "engine", reason: "limit" } });
      } else {
        expect(mapperAsked(asked)).toBe(1);
        expect(child).toMatchObject({ usage: { calls: 1 }, report: "Fixture mapper: mapped." });
        expect(child?.limit).toBeUndefined();
        expect(child?.stoppedBy).toBeUndefined();
      }
    } finally {
      charted.open();
    }
    await over(s, scout);
    expect(await s.harness.jobs.get(USER, scout)).toMatchObject({ usage: { calls: spent }, counted: { calls: active ? calls : spent } });
  });
}

test("a job its agent started, both cut off by a restart and both gone on with, the starter first: the started job's calls count into the starter's limits again, and it stops at them", async () => {
  const charted = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: FILES,
    tools: tools(charted.opened),
    answers: by(
      {
        scout: [START, held(gate(), "Fixture scout: never said."), held(gate(), "Fixture scout: never said.")],
        mapper: [call("lamp_check", "m-1"), held(gate(), "Fixture mapper: never said."), call("chart", "m-2"), call("lamp_check", "m-3"), call("lamp_check", "m-4"), call("lamp_check", "m-5"), words("Fixture mapper: mapped.")],
      },
      asked,
    ),
  });
  const scout = await scoutStarted(s, { calls: 8 });
  // Both at work when RPH stops: the scout's second call and the mapper's second.
  await calling(s, "scout", 2);
  await calling(s, "mapper", 2);
  const mapper = await mapperOf(s, scout);

  await s.restart(true);
  // The user's first call finds both under way in their databases: the scout goes on first, the oldest, then the mapper, whose chart waits until the scout's run is under way.
  await s.harness.jobs.list({ user: USER });
  await calling(s, "scout", 3);
  const before = asked.length;
  charted.open();
  await over(s, mapper);

  // The mapper's calls after the restart count into the scout's eight with the scout's own: it stops at them, short of its script.
  expect(await s.harness.jobs.get(USER, mapper)).toMatchObject({ state: "done", limit: { limit: "calls", per: "job", max: 8, value: 8 } });
  expect(mapperAsked(asked.slice(before))).toBeLessThan(4);
});

test("a job its agent started, gone on with after a restart before its starter: its calls count into none of the starter's while the starter's run is not under way, and into its limits once the owner goes on with it", async () => {
  const charted = gate();
  const asked: RecordedRequest[] = [];
  const s = await stage({
    durable: true,
    files: FILES,
    tools: tools(charted.opened),
    answers: by(
      {
        scout: [START, held(gate(), "Fixture scout: never said."), held(gate(), "Fixture scout: never said.")],
        mapper: [call("lamp_check", "m-1"), held(gate(), "Fixture mapper: never said."), call("chart", "m-2"), words("Fixture mapper: mapped.")],
      },
      asked,
    ),
  });
  // The scout's start says it does not go on by itself after a restart.
  const scout = await scoutStarted(s, { calls: 20 }, "interrupted");
  await calling(s, "scout", 2);
  await calling(s, "mapper", 2);
  const mapper = await mapperOf(s, scout);

  await s.restart(true);
  // The mapper goes on by itself and makes a call; the scout is kept interrupted, its run not under way.
  await s.harness.jobs.list({ user: USER });
  await calling(s, "mapper", 3);
  await s.trace.seen(() => s.trace.of("tool_started").some((record) => record.event.tool === "chart"));
  const kept = await s.harness.jobs.get(USER, scout);
  expect(kept?.state).toBe("interrupted");
  const counted = kept?.counted?.calls ?? 0;

  // The owner goes on with the scout: once its run is under way, the mapper's next call counts into its limits.
  expect(await s.harness.jobs.resume(USER, scout)).toMatchObject({ id: scout });
  await calling(s, "scout", 3);
  charted.open();
  await over(s, mapper);

  // Its record holds its own call made going on and the mapper's last, and not the mapper's call made while it was not under way.
  expect((await s.harness.jobs.get(USER, scout))?.counted?.calls).toBe(counted + 2);
});

test("a job its agent started, stopped at its own limit and carried on by the owner while its starter runs, counts into the starter's limits again", async () => {
  const go = gate();
  const s = await stage({
    // A job an agent starts may make one call; the owner's start of the scout stands in place of the setting.
    config: "jobs:\n  run:\n    calls: 1\n",
    files: FILES,
    tools: tools(Promise.resolve()),
    answers: by(
      {
        scout: [START, held(gate(), "Fixture scout: never said.")],
        mapper: [{ pieces: [{ hold: go }, { call: "lamp_check", args: {} as never, id: "m-1" }] }, call("lamp_check", "m-2"), words("Fixture mapper: mapped.")],
      },
      [],
    ),
  });
  const scout = await scoutStarted(s, { calls: 20 });
  // The scout's second call is under way before the mapper's first ends.
  await calling(s, "scout", 2);
  go.open();
  const mapper = await mapperOf(s, scout);
  await over(s, mapper);
  expect(await s.harness.jobs.get(USER, mapper)).toMatchObject({ state: "done", limit: { limit: "calls", per: "job", max: 1 } });
  // The scout's two calls and the mapper's one.
  expect((await s.harness.jobs.get(USER, scout))?.counted?.calls).toBe(3);

  expect(await s.harness.jobs.carryOn(USER, mapper, { calls: 2 })).toMatchObject({ id: mapper });
  await over(s, mapper, 2);
  // Its two calls carried on count into the scout's limits as they did before.
  expect((await s.harness.jobs.get(USER, scout))?.counted?.calls).toBe(5);
});
