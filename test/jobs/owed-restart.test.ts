// An owed job belongs to one Pi Durable tool invocation (§13.5, 4.45 (c)). Close can fall
// between that job's admission and the parent's acknowledgement. Everything here is invented.
import { expect, test } from "bun:test";
import { gate, type Reply } from "../../src/testing/rig";
import { request, type Stage, type StageOptions, stage, textOf, USER } from "../harness/support";
import { jobOf } from "./support";

const scope = request("t1").scope;
const brief = "Count seven.";
const parent = { agent: "parent", brief: "Have the lamps counted." };
const finish = { pieces: [{ text: "Seven lamps." }] };
const ask = (wait = true): Reply => ({ pieces: [{ call: "say", id: "start-one", args: { to: "@keeper", text: brief, for: "owed", wait } }] });
const start: Reply = { pieces: [{ call: "job_start", id: "start-one", args: { agent: "keeper", brief } }] };

async function open(answers: Reply[], extra: Partial<StageOptions> = {}, ordinary = false) {
  return stage({
    durable: true,
    files: {
      ".agents/parent.md": "---\nname: parent\ndescription: Fixture parent.\nmodel: default\ntools: [job_start, say]\n---\nFixture parent.\n",
      ".agents/keeper.md": `---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n${ordinary ? "" : "standing: true\n"}tools: [todo]\n---\nFixture keeper.\n`,
    },
    config: "reply:\n  check:\n    turns: 1\n",
    answers,
    ...extra,
  });
}

function results(s: Stage, from = 0) {
  return s.model.requests.slice(from).flatMap((req) => req.messages.flatMap((m) => m.role === "toolResult" && m.toolCallId === "start-one" ? [m] : []));
}

function ended(s: Stage, id: string) {
  return s.trace.seen(({ event }) => event.kind === "job" && event.job.id === id && event.job.state === "done");
}

/** Neither a re-queued view nor a re-sent model request is another accepted job. Check the
 * durable day book, the original records, and the result actually handed back to the parent. */
async function recovered(s: Stage, parentId: string, childId: string, kind: "wait" | "cancelled" | "interrupted" | "job_start" | "given") {
  const before = s.model.requests.length;
  await s.restart(true);
  await s.harness.jobs.list({ user: USER });
  await ended(s, parentId);
  if (kind === "job_start" || kind === "given") await ended(s, childId);
  const { jobs } = await s.harness.jobs.list({ user: USER });
  expect(jobs).toHaveLength(2);
  expect(jobs.find((j) => j.id === parentId)?.state).toBe("done");
  const child = jobs.find((j) => j.id === childId)!;
  const stopped = kind === "cancelled" || kind === "interrupted";
  expect(child.state).toBe(stopped ? kind : "done");
  expect(child.owed === true).toBe(kind !== "job_start");
  expect((await s.harness.jobs.dayCount(scope)).count).toBe(2);
  if (kind !== "job_start") expect(s.trace.of("spoke").filter(({ event }) => event.callId === "start-one")).toHaveLength(1);
  const answers = results(s, before);
  expect(answers).toHaveLength(1);
  expect(answers[0]!.toolName).toBe(kind === "job_start" ? "job_start" : "say");
  if (kind !== "job_start") expect(answers[0]!.isError).toBe(stopped);
  if (kind === "wait") {
    expect(child.report).toBe("Seven lamps.");
    expect(textOf(answers[0]!)).toContain(child.report!);
  }
  const calls = s.model.requests.length;
  await s.restart(true);
  expect((await s.harness.jobs.list({ user: USER })).jobs).toEqual(jobs);
  expect(s.model.requests).toHaveLength(calls);
}

for (const mode of ["fresh", "recovered"]) {
  test.each(["pruning", "stored", "job_start"])(`${mode} parent closed at %s: one admission before close and one result across restarts`, async (cut) => {
    const held = gate();
    const pruning = gate();
    const pruned = gate();
    const stored = gate();
    const returned = gate();
    const order: string[] = [];
    let prunes = 0;
    let childId = "";
    const again = mode === "recovered";
    const s = await open([...(again ? [{ pieces: [{ hold: held }] }] : []), cut === "job_start" ? start : ask(), finish, finish, finish], {
      around: (env) => ({
        ...env,
        store: {
          ...env.store,
          jobs: {
            ...env.store.jobs,
            prune: async (user, before) => {
              if (++prunes === 2) {
                pruning.open();
                await pruned.opened;
              }
              return env.store.jobs.prune(user, before);
            },
            set: async (user, job) => {
              await env.store.jobs.set(user, job);
              if (job.agent === "keeper" && job.state === "queued" && !stored.isOpen) {
                childId = job.id;
                stored.open();
                await returned.opened;
                order.push("returned");
              }
            },
          },
        },
      }),
    }, cut === "job_start");
    const { id } = jobOf(await s.harness.jobs.start(scope, parent));
    if (again) {
      await s.model.received(1);
      await s.restart(true);
      held.open();
      await s.harness.jobs.list({ user: USER });
    }
    await pruning.opened;
    if (cut === "stored") {
      pruned.open();
      await stored.opened;
    }
    const closing = s.harness.close().then(() => order.push("closed"));
    try {
      pruned.open();
      await stored.opened;
      await s.clock.idle();
      expect(order).toEqual([]);
      expect((await s.env.store.jobs.get({ user: USER }, childId))?.state).toBe("queued");
    } finally {
      returned.open();
      await closing;
    }
    expect(order).toEqual(["returned", "closed"]);
    const first = again ? 2 : 1;
    expect(s.model.requests).toHaveLength(first);
    // At the stored cut the job already has its place. Close drains its running write,
    // but it has no live Pi task yet: recovery interrupts it, not a new try at the work.
    await recovered(s, id, childId, cut === "job_start" ? "job_start" : cut === "stored" ? "interrupted" : "wait");
    expect(s.model.requests).toHaveLength(first + (cut === "stored" ? 1 : 2));
    expect(prunes).toBe(2);
  });
}

test.each([true, false])("wait %s: close while the keeper is running rejoins that job", async (wait) => {
  const hold = gate();
  const held = { pieces: [{ hold }] };
  const s = await open([ask(wait), held, ...(wait ? [] : [held]), finish, finish, finish]);
  const { id } = jobOf(await s.harness.jobs.start(scope, parent));
  await s.model.received(wait ? 2 : 3);
  const child = (await s.harness.jobs.list({ user: USER })).jobs.find((j) => j.owed)!;
  expect(child.state).toBe("running");
  await s.harness.close();
  hold.open();
  if (!wait) expect(results(s)).toHaveLength(1);
  await recovered(s, id, child.id, wait ? "wait" : "given");
});

test.each(["done", "cancelled"])("the keeper is %s before the parent acknowledges: return its kept outcome", async (state) => {
  const hold = gate();
  const closing = gate();
  let closed: Promise<void>;
  const s = await open([ask(), state === "done" ? finish : { pieces: [{ hold }] }, finish, finish], {
    events: (events) => ({
      ...events,
      job: (where, job) => {
        // The host is told synchronously, before the waiting tool receives the outcome.
        if (job.owed && job.state === state && !closing.isOpen) {
          closed = s.harness.close();
          closing.open();
        }
        return events.job?.(where, job) ?? Promise.resolve();
      },
    }),
  });
  const { id } = jobOf(await s.harness.jobs.start(scope, parent));
  await s.model.received(2);
  if (state === "cancelled") {
    const child = (await s.harness.jobs.list({ user: USER })).jobs.find((j) => j.owed)!;
    await s.harness.jobs.cancel(USER, child.id);
    hold.open();
  }
  await closing.opened;
  await closed!;
  expect(results(s)).toEqual([]);
  const child = (await s.env.store.jobs.list({ user: USER }, {})).jobs.find((j) => j.owed)!;
  expect(child.state).toBe(state);
  await recovered(s, id, child.id, state === "done" ? "wait" : "cancelled");
  expect(s.model.requests).toHaveLength(3);
});

test("a refused request gives one error, not a child, after restart", async () => {
  const hold = gate();
  const s = await open([ask(), { pieces: [{ hold }] }, finish], { config: "jobs:\n  perDay: 1\n" });
  const { id } = jobOf(await s.harness.jobs.start(scope, parent));
  await s.model.received(2);
  await s.restart(true);
  hold.open();
  await s.harness.jobs.list({ user: USER });
  await ended(s, id);
  expect((await s.harness.jobs.list({ user: USER })).jobs.map((j) => j.id)).toEqual([id]);
  expect((await s.harness.jobs.dayCount(scope)).count).toBe(1);
  expect(results(s, 2).map((m) => m.isError)).toEqual([true]);
  expect(results(s, 2).map(textOf)).toEqual([textOf(results(s)[0]!)]);
  expect(s.trace.of("spoke").filter(({ event }) => event.callId === "start-one")).toHaveLength(1);
});

test("two parents using identical words and the same model call id each get their own job and answer", async () => {
  const s = await open([ask(), finish, finish, ask(), { pieces: [{ text: "Eight lamps." }] }, finish]);
  for (let i = 0; i < 2; i++) {
    const { id } = jobOf(await s.harness.jobs.start(scope, parent));
    await ended(s, id);
  }
  await s.restart(true);
  const children = (await s.harness.jobs.list({ user: USER })).jobs.filter((j) => j.owed);
  expect(new Set(children.map((j) => j.id)).size).toBe(2);
  expect((await s.harness.jobs.dayCount(scope)).count).toBe(4);
  expect(children.map((j) => j.report).sort()).toEqual(["Eight lamps.", "Seven lamps."]);
  expect(results(s).map(textOf)).toEqual([expect.stringContaining("Seven lamps."), expect.stringContaining("Eight lamps.")]);
});
