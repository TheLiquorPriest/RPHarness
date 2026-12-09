// A job's own record of its spend (task 4.87): what its own agents spent and its limits counted, with
// the highest call of each of its agents those hold, kept in one write in the user's store as each
// call ends, under a key the folder host's store takes as it is; a job a restart cut off has its
// record put right from it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Environment, JobView, JsonValue } from "../../src/contract";
import { jobSpentKey, readJobSpent } from "../../src/jobs/run";
import { type HostToolFixture, request, said, type Stage, stage, USER } from "../harness/support";
import { jobOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const LAMP: HostToolFixture = { tier: "read", description: "Fixture: checks the lamp.", run: async () => said("Fixture: lit.") };
const ANSWERS = [{ pieces: [{ call: "lamp_check", args: {}, id: "l-1" }], usage: { input: 500, output: 20 } }, { pieces: [{ text: "Fixture: the lamp is lit." }], usage: { input: 700, output: 10 } }];

async function done(s: Stage, id: string): Promise<JobView> {
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.id === id && record.event.job.state === "done");
  const [job] = (await s.harness.jobs.list({ user: USER })).jobs.filter((one) => one.id === id);
  return job!;
}

test("a job's record of its spend is kept as each of its calls ends, in one write with the calls it holds, and agrees with the job's record; the folder host keeps it under its key as it is", async () => {
  // Every write of it, as the store is asked it: the calls it says it holds are the calls its sums hold.
  const writes: JsonValue[] = [];
  const around = (env: Environment): Environment => ({ ...env, store: { ...env.store, set: (scope, key, value) => (key.startsWith("jobs/spent/") && writes.push(value), env.store.set(scope, key, value)) } });
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: LAMP }, answers: ANSWERS, around }));
  const job = await done(s, jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: check the lamp." })).id);
  await s.harness.close();
  expect(writes.map((write) => [(write as { through: Record<string, number> }).through["keeper-1"], (write as { usage: { calls: number } }).usage.calls])).toEqual([[1, 1], [2, 2]]);
  const spent = await readJobSpent(s.env.store, USER, job.id);
  expect(spent).toEqual({ usage: job.usage, counted: job.counted ?? job.usage, through: { "keeper-1": 2 } });
  expect(spent?.usage).toMatchObject({ calls: 2, input: 1_200, output: 30 });
  expect([...new Bun.Glob(`host/user/*/store/${jobSpentKey(job.id)}.json`).scanSync({ cwd: s.dir })]).toHaveLength(1);
});

test("a job a restart cut off, whose record missed its last call, is put right from its record of its spend", async () => {
  const s = (open = await stage({ durable: true, config: "durable:\n  resumeJobs: false\n", files: { ".agents/keeper.md": KEEPER }, tools: { lamp_check: LAMP }, answers: ANSWERS }));
  const job = await done(s, jobOf(await s.harness.jobs.start(request("t1").scope, { agent: "keeper", brief: "Fixture: check the lamp." })).id);
  await s.harness.close();
  // As a kill between the two writes leaves it: the job's record holds its first call alone and says it runs.
  const { ended: _ended, ...running } = job;
  await s.env.store.jobs.set(job.scope, { ...running, state: "running", usage: { calls: 1, input: 500, cacheRead: 0, cacheWrite: 0, output: 20 }, counted: { calls: 1, input: 500, cacheRead: 0, cacheWrite: 0, output: 20 } });
  await s.restart(true);
  const [found] = (await s.harness.jobs.list({ user: USER })).jobs.filter((one) => one.id === job.id);
  expect(found).toMatchObject({ state: "interrupted", usage: { calls: 2, input: 1_200, output: 30 }, counted: { calls: 2, input: 1_200, output: 30 } });
});
