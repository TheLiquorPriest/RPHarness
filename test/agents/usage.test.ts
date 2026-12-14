// Usage and the live view (§13.4, Appendix A `UsageApi`, `LiveApi`): a sub-agent's calls are
// counted and shown under its own name, in the shapes the harness publishes for every agent: the
// run's usage by agent, the day's total, its window gauge, the live run's agents and its events
// and text as they come, and the progress lines its work brings. Then the day (§10.11 daily caps,
// a day being the last 24 hours): every call counts in the store as it ends, a book made again over
// the same store holds what ended, older day records count once, and a finished run's usage is kept
// in the store for as many runs as the user's setting says.
import { afterEach, describe, expect, test } from "bun:test";
import type { AgentRef, JsonValue, LiveItem, StorePort, TraceEvent, Usage } from "../../src/contract";
import { UsageBook } from "../../src/harness/usage";
import { Budget, emptyUsage } from "../../src/loop";
import type { RunCall } from "../../src/loop/types";
import { FakeClock } from "../../src/testing/rig/clock";
import { configFiles } from "../model/support";
import { CHAT, definition, PROGRESS, said, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate"] }, "Fixture lead: you run the turn.");
const GM = definition("gm", { model: "gm-model", tools: ["roll"] }, "Fixture GM.");

test("a sub-agent's calls are counted and shown under its own name", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM, ".prompts/progress.md": PROGRESS },
    tools: { roll: { tier: "read", description: "Fixture: rolls dice.", run: async () => said("4") } },
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump." }, id: "d-1" }], usage: { input: 1_000, output: 50 } },
        { pieces: [{ text: "Settled." }], usage: { input: 1_200, output: 20 } },
      ],
      "gm-model": [
        { pieces: [{ text: "Rolling." }, { call: "roll" }], usage: { input: 300, output: 15 } },
        { pieces: [{ text: "A four: the jump fails." }], usage: { input: 340, cacheRead: 300, output: 12 } },
      ],
    },
  }));
  const items: LiveItem[] = [];
  s.hub.subscribe({ user: USER, chat: CHAT }, (item) => items.push(item));

  const turn = await s.play("She leaps for the far ledge.");
  await turn.done;
  await s.usage.settled();

  const gm = { id: "gm-1", definition: "gm", parent: turn.lead.id };
  const gmUsage = { calls: 2, input: 940, cacheRead: 300, cacheWrite: 0, output: 27 };
  const leadUsage = { calls: 2, input: 2_200, cacheRead: 0, cacheWrite: 0, output: 70 };
  // The run's usage, by agent, by what each agent's calls were for and by the connection and model that served them, and its total; the user's day counts both.
  expect(await s.usage.run(USER, "t1")).toEqual({
    run: "t1",
    total: { calls: 4, input: 3_140, cacheRead: 300, cacheWrite: 0, output: 97 },
    agents: [
      { agent: gm, usage: gmUsage },
      { agent: turn.lead, usage: leadUsage },
    ],
    operations: [
      { operation: "sub", usage: gmUsage },
      { operation: "lead", usage: leadUsage },
    ],
    connections: [
      { connection: "lead-model", model: "lead-model", usage: leadUsage },
      { connection: "gm-model", model: "gm-model", usage: gmUsage },
    ],
  });
  expect(await s.usage.day(USER)).toEqual({ calls: 4, input: 3_140, cacheRead: 300, cacheWrite: 0, output: 97 });
  // Its own window gauge: what its last call was sent, against its model's room.
  expect(await s.usage.window({ user: USER, chat: CHAT, session: "s1", turn: "t1" }, "gm-1")).toEqual({ used: 640, window: 64_000, reserve: 4_000 });
  // The live run lists it beside the lead, and its events and text came under its name, tied to the lead's call.
  expect(s.hub.running(USER)[0]?.agents).toEqual([turn.lead, gm]);
  const own = items.flatMap((item) => (item.type === "event" && item.record.agent?.id === "gm-1" ? [item.record] : []));
  expect(own.map((record) => record.event.kind)).toEqual(["agent_started", "call_started", "call_ended", "tool_started", "tool_ended", "call_started", "call_ended", "agent_ended"]);
  expect(own.every((record) => record.parent?.call === "d-1")).toBe(true);
  const text = items.flatMap((item) => (item.type === "delta" && item.delta.agent === "gm-1" && item.delta.text !== undefined ? [item.delta.text] : []));
  expect(text.join("")).toBe("Rolling.A four: the jump fails.");
  // The thinking block says who is at work, in the progress file's words.
  expect(s.progress).toEqual(["Asking gm."]);
});

const HOUR = 3_600_000;
const START = Date.UTC(2026, 4, 1, 9, 30);
const scope = { user: USER, chat: CHAT, session: "s1" };
const lead: AgentRef = { id: "lead", definition: "lead" };
const keeper: AgentRef = { id: "keeper-1", definition: "keeper", job: "job-1" };

/** A store of plain values by user, as a host keeps them; job records are not asked for here. */
function memoryStore(): StorePort & { values: Map<string, JsonValue> } {
  const values = new Map<string, JsonValue>();
  const at = (user: string, key: string): string => `${user}\n${key}`;
  return {
    values,
    get: async ({ user }, key) => structuredClone(values.get(at(user, key))),
    set: async ({ user }, key, value) => void values.set(at(user, key), structuredClone(value)),
    update: async ({ user }, key, change) => {
      const next = change(structuredClone(values.get(at(user, key))));
      if (next === undefined) values.delete(at(user, key));
      else values.set(at(user, key), structuredClone(next));
      return next;
    },
    delete: async ({ user }, key) => void values.delete(at(user, key)),
    list: async ({ user }, prefix) => [...values.keys()].filter((key) => key.startsWith(at(user, prefix))).map((key) => key.slice(user.length + 1)),
    jobs: new Proxy({} as StorePort["jobs"], {
      get: () => {
        throw new Error("No job record is asked for here.");
      },
    }),
  };
}

function book(store: StorePort, clock: FakeClock, global = ""): UsageBook {
  const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
  return new UsageBook({ store, clock, log, files: configFiles({ global, chats: {} }) });
}

function spent(input: number, output: number, cacheRead = 0): Usage {
  return { calls: 1, input, cacheRead, cacheWrite: 0, output };
}

/** Plays one agent's work into the book: its start, a call that ended per usage, and, unless cut off, its end with all it spent. */
function work(usage: UsageBook, clock: FakeClock, run: string, agent: AgentRef, calls: Usage[], ended = true): void {
  let seq = 0;
  const record = (event: TraceEvent): void => usage.record({ seq: (seq += 1), run, scope, at: clock.now(), agent, event });
  record({ kind: "agent_started", definition: agent.definition, connection: "c", model: "m", session: "s1", given: [], operation: agent.job !== undefined ? "job" : "lead" });
  const total = emptyUsage();
  for (const [at, call] of calls.entries()) {
    record({ kind: "call_ended", call: at + 1, model: "m", text: "", toolCalls: [], stop: "stop", usage: call, ms: 1 });
    total.calls += call.calls;
    total.input += call.input;
    total.cacheRead += call.cacheRead;
    total.output += call.output;
  }
  if (ended) record({ kind: "agent_ended", status: "done", usage: total });
}

describe("the day", () => {
  test("only the same owed job can use its place again, on its original connection and until its original hour and minute expire", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    const hour = "usage/hours/2026-05-01T09";
    const entry = { at: START, all: 1, connections: { quay: 1 } };
    await store.set(scope, hour, { starts: [entry] });
    const first = book(store, clock);
    const caps = [{ connection: "quay", max: 3 }, { max: 3 }];
    // Same instant and line as the anonymous entry and each other. An ordinary start stays anonymous.
    expect(await first.countJob(USER, caps, ["quay"], "owed-a")).toBeUndefined();
    expect(await first.countJob(USER, caps, ["quay"])).toBeUndefined();
    await first.settled();
    clock.advance(24 * HOUR - 1);
    const again = book(store, clock);
    expect(await again.countJob(USER, caps, ["bay"], "owed-a")).toBeUndefined();
    expect(await again.countJob(USER, caps, ["quay"], "owed-b")).toMatchObject({ limit: "jobs", connection: "quay", value: 3 });
    expect(await again.countJob(USER, [{ max: 3 }], ["bay"], "owed-b")).toMatchObject({ limit: "jobs", value: 3 });
    expect(await again.jobsStarted(USER, "bay")).toBe(0);
    expect(await store.get(scope, hour)).toEqual({ starts: [entry, { ...entry, job: "owed-a" }, entry] });
    clock.advance(1);
    expect(await again.jobsStarted(USER)).toBe(0);
    expect(await again.countJob(USER, caps, ["bay"], "owed-a")).toBeUndefined();
    const last = book(store, clock);
    expect(await last.jobsStarted(USER, "quay")).toBe(0);
    expect(await last.jobsStarted(USER, "bay")).toBe(1);
    expect(await last.jobsStarted(USER)).toBe(1);
  });

  test("overlapping starts share a pending debit, reserve against the cap and leave other changes to that hour intact", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    const hour = "usage/hours/2026-05-01T09";
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const update = store.update;
    store.update = async (scope, key, change) => {
      entered.resolve();
      await release.promise;
      return update(scope, key, change);
    };
    const usage = book(store, clock);
    const caps = [{ max: 2 }];
    const first = usage.countJob(USER, caps, ["quay"], "owed-a");
    await entered.promise;
    const order: string[] = [];
    const same = usage.countJob(USER, caps, ["quay"], "owed-a").then((hit) => {
      order.push("joined");
      return hit;
    });
    const second = usage.countJob(USER, caps, ["quay"], "owed-b");
    expect(await usage.countJob(USER, caps, ["quay"], "owed-c")).toMatchObject({ limit: "jobs", value: 2 });
    await store.set(scope, hour, { other: "kept" });
    order.push("release");
    release.resolve();
    expect(await Promise.all([first, same, second])).toEqual([undefined, undefined, undefined]);
    expect(order).toEqual(["release", "joined"]);
    const entry = { at: START, all: 1, connections: { quay: 1 } };
    expect(await store.get(scope, hour)).toEqual({ other: "kept", starts: [{ ...entry, job: "owed-a" }, { ...entry, job: "owed-b" }] });
    expect(await book(store, clock).jobsStarted(USER, "quay")).toBe(2);
  });

  test("an unconfirmed debit cannot admit its job, even on a second call before restart", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    const usage = book(store, clock);
    await usage.spend(USER);
    const unavailable = async (): Promise<never> => { throw new Error("Fixture store offline."); };
    const { get, update } = store;
    store.update = store.get = unavailable;
    await expect(usage.countJob(USER, [], [], "owed")).rejects.toThrow("Fixture store offline.");
    store.get = get;
    store.update = update;
    await expect(usage.countJob(USER, [], [], "owed")).rejects.toThrow("Fixture store offline.");
    const reopened = book(store, clock);
    expect(await reopened.jobsStarted(USER)).toBe(0);
    expect(await reopened.countJob(USER, [{ max: 1 }], [], "owed")).toBeUndefined();
    expect(await book(store, clock).jobsStarted(USER)).toBe(1);
  });

  test("past the day's tokens no call of a turn or of a job is made, and the limit is named; calls older than 24 hours no longer count", async () => {
    const clock = new FakeClock(START);
    const usage = book(memoryStore(), clock);
    work(usage, clock, "t1", lead, [spent(4_000, 500)]);
    clock.advance(10 * HOUR);
    work(usage, clock, "job-1", keeper, [spent(3_000, 400, 2_000)]);
    await usage.settled();
    const spend = await usage.spend(USER);
    expect(spend.all()).toEqual({ calls: 2, input: 7_000, cacheRead: 2_000, cacheWrite: 0, output: 900 });
    expect(spend.jobs()).toEqual({ calls: 1, input: 3_000, cacheRead: 2_000, cacheWrite: 0, output: 400 });
    // A turn's chain ends in the day's cap on every agent; a job's in the jobs' own cap, then that one.
    const day = new Budget("day", { tokens: 7_000 }, undefined, { spent: spend.all, cachedWeight: 0.1 });
    const jobsDay = new Budget("day", { tokens: 1_000 }, day, { spent: spend.jobs, cachedWeight: 0.1 });
    // 7,000 sent less the 2,000 read again, those at a tenth, and 900 written: 6,100, within the cap.
    expect(new Budget("turn", {}, day).reached(lead)).toEqual([]);
    expect(new Budget("job", {}, jobsDay).reached(keeper)).toEqual([{ limit: "tokens", per: "day", max: 1_000, value: 1_600 }]);
    work(usage, clock, "t2", lead, [spent(1_000, 100)]);
    await usage.settled();
    expect(new Budget("turn", {}, day).reached(lead)).toEqual([{ limit: "tokens", per: "day", max: 7_000, value: 7_200 }]);
    // The first turn's call falls out of the window once 24 hours have passed since it.
    clock.advance(14 * HOUR);
    expect(spend.all()).toEqual({ calls: 2, input: 4_000, cacheRead: 2_000, cacheWrite: 0, output: 500 });
    expect(new Budget("turn", {}, day).reached(lead)).toEqual([]);
    expect(await usage.day(USER)).toEqual(spend.all());
  });

  test("a harness made again over the same store after a run was cut off holds the day to every call that ended", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    const first = book(store, clock);
    // Cut off: two calls ended, the agent's work never did.
    work(first, clock, "t1", lead, [spent(1_200, 80), spent(1_500, 60)], false);
    await first.settled();
    expect(await book(store, clock).day(USER)).toEqual({ calls: 2, input: 2_700, cacheRead: 0, cacheWrite: 0, output: 140 });
    // What a work spent beyond its calls that ended whole (a call a stop cut off) counts as it ends.
    const second = book(store, clock);
    let seq = 0;
    const record = (event: TraceEvent): void => second.record({ seq: (seq += 1), run: "t2", scope, at: clock.now(), agent: lead, event });
    record({ kind: "agent_started", definition: "lead", connection: "c", model: "m", session: "s1", given: [] });
    record({ kind: "agent_ended", status: "stopped", usage: spent(900, 30) });
    await second.settled();
    expect(await book(store, clock).day(USER)).toEqual({ calls: 3, input: 3_600, cacheRead: 0, cacheWrite: 0, output: 170 });
  });

  test("what a priced work spent beyond its calls that ended whole (a call a stop cut off) counts in the day with its cost, not as a call no price was known for", async () => {
    const clock = new FakeClock(START);
    const usage = book(memoryStore(), clock);
    const priced = (calls: number, input: number, output: number, total: number): Usage => ({ calls, input, cacheRead: 0, cacheWrite: 0, output, cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total } });
    let seq = 0;
    const record = (event: TraceEvent): void => usage.record({ seq: (seq += 1), run: "t1", scope, at: clock.now(), agent: lead, event });
    record({ kind: "agent_started", definition: "lead", connection: "c", model: "m", session: "s1", given: [] });
    record({ kind: "call_ended", call: 1, model: "m", text: "", toolCalls: [], stop: "stop", usage: priced(1, 1_000, 100, 0.01), ms: 1 });
    // The second call was cut off: its work's end holds it, with what it cost.
    record({ kind: "agent_ended", status: "stopped", usage: priced(2, 1_800, 130, 0.016) });
    await usage.settled();
    const day = await usage.day(USER);
    expect([day.calls, day.input, day.output]).toEqual([2, 1_800, 130]);
    expect(day.cost?.total).toBeCloseTo(0.016, 12);
    expect(day.cost?.unpriced).toBeUndefined();
  });

  test("a day record in an older form counts toward the 24 hours it falls in, once: one number in full, token parts, and the map by user for this user alone", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    await store.set({ user: USER }, "usage/days/2026-05-01", { calls: 3, input: 2_000, cacheRead: 0, cacheWrite: 0, output: 300 });
    await store.set({ user: USER }, "usage/days/2026-04-28", { calls: 9, input: 90_000, cacheRead: 0, cacheWrite: 0, output: 900 });
    await store.set({ user: USER }, "jobs/days/2026-05-01", { all: 2, connections: { quay: 1 }, tokens: { input: 500, cacheRead: 100, output: 50 } });
    await store.set({ user: USER }, "jobs/days/2026-04-30", 700);
    await store.set({ user: USER }, "jobs/days/2026-04-29", { [USER]: 400, "second-reader": 9_000 });
    const usage = book(store, clock);
    const spend = await usage.spend(USER);
    // Today's usage record counts for every agent; yesterday's job tokens (its day ends inside the 24 hours) and today's for the jobs; days gone by count nothing.
    expect(spend.all()).toEqual({ calls: 3, input: 2_000, cacheRead: 0, cacheWrite: 0, output: 300 });
    expect(spend.jobs()).toEqual({ calls: 0, input: 1_200, cacheRead: 100, cacheWrite: 0, output: 50 });
    // Read once: they leave the store, the job record's counts of jobs going into its hour's document as jobs started.
    expect([...store.values.keys()].filter((key) => key.includes("/days/"))).toEqual([]);
    expect(await book(store, clock).countJob(USER, [{ max: 2 }], [])).toMatchObject({ limit: "jobs", per: "day", max: 2, value: 2 });
    expect((await book(store, clock).spend(USER)).jobs()).toEqual(spend.jobs());
    // A map by user written before each user's values were kept apart counts his entry alone.
    const other = memoryStore();
    await other.set({ user: USER }, "jobs/days/2026-05-01", { [USER]: 400, "second-reader": 9_000 });
    expect((await book(other, clock).spend(USER)).jobs()).toEqual({ ...emptyUsage(), input: 400 });
  });

  test("a finished run's usage is answered by a harness made again; past the kept count the oldest goes", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    const first = book(store, clock, "usage:\n  keptRuns: 2\n");
    for (const run of ["t1", "t2", "t3"]) {
      first.begin(run);
      work(first, clock, run, lead, [spent(100, 10)]);
      first.end(run);
    }
    await first.settled();
    const again = book(store, clock);
    expect(await again.run(USER, "t1")).toBeUndefined();
    expect(await again.run(USER, "t3")).toEqual({ run: "t3", total: spent(100, 10), agents: [{ agent: lead, usage: spent(100, 10) }], operations: [{ operation: "lead", usage: spent(100, 10) }], connections: [] });
    expect(await again.run("second-reader", "t3")).toBeUndefined();
  });
});

describe("pictures", () => {
  test("each try of a picture counts in the day the moment it ends, a failed one too, and the agent's end counts none of them twice", async () => {
    const clock = new FakeClock(START);
    const usage = book(memoryStore(), clock);
    let seq = 0;
    const record = (event: TraceEvent): void => usage.record({ seq: (seq += 1), run: "t1", scope, at: clock.now(), agent: lead, event });
    record({ kind: "agent_started", definition: "lead", connection: "c", model: "m", session: "s1", given: [], operation: "lead" });
    // Invented: a busy provider's try, then a picture drawn and billed.
    const busy: Usage = { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const drew: Usage = { calls: 1, input: 12, cacheRead: 0, cacheWrite: 0, output: 1_024, imageOutput: 1_024, cost: { input: 0, output: 0.03, cacheRead: 0, cacheWrite: 0, total: 0.03, totalFromProvider: true } };
    record({ kind: "picture_failed", callId: "p-1", connection: "Harbour", model: "painter", failure: "overloaded", status: 429, tries: 1, retries: 2, retried: true, wait: 0, usage: busy });
    // A call that could not be made spent nothing.
    record({ kind: "picture_failed", callId: "p-0", failure: "no_key", tries: 0, retries: 0, retried: false });
    record({ kind: "picture_drawn", callId: "p-1", connection: "Harbour", model: "painter", pictures: 1, usage: drew, ms: 9_000, tries: 2 });
    record({ kind: "picture_kept", callId: "p-1", kept: [{ path: "turns/t1/output/pictures/quay-a1b2c3.png", mimeType: "image/png", bytes: 12, reply: false }] });
    await usage.settled();
    // The busy try's cost was reckoned, at nothing; the drawn one's billed: one of the two calls billed.
    expect(await usage.day(USER)).toEqual({ calls: 2, input: 12, cacheRead: 0, cacheWrite: 0, output: 1_024, imageOutput: 1_024, cost: { input: 0, output: 0.03, cacheRead: 0, cacheWrite: 0, total: 0.03, billed: 1 } });
    // The agent's own count held both tries; its end adds nothing to the day.
    record({ kind: "agent_ended", status: "done", usage: { calls: 2, input: 12, cacheRead: 0, cacheWrite: 0, output: 1_024, imageOutput: 1_024, cost: { input: 0, output: 0.03, cacheRead: 0, cacheWrite: 0, total: 0.03 } } });
    await usage.settled();
    expect((await usage.day(USER)).calls).toBe(2);
  });
});

describe("a run a restart cut off (task 4.87)", () => {
  /** A call of a run as its conversation's record holds it, on the fixture connection. */
  function made(run: string, agent: AgentRef, call: number, at: number, usage: Usage): RunCall {
    return { key: { run, agent: agent.id, call }, agent, operation: agent.job !== undefined ? "job" : "lead", connection: "Harbour", model: "m", at, usage };
  }

  test("a turn's run made up: the day gains each call it holds no spend of, at its own time and only within the last 24 hours; the run is kept with every call; a call told again, and a second make-up, count nothing more", async () => {
    const clock = new FakeClock(START);
    const store = memoryStore();
    // The process that is cut off: its first call ended and was counted; its run's book was never kept.
    const before = book(store, clock);
    work(before, clock, "t-dead", lead, [spent(100, 10)], false);
    await before.settled();
    clock.advance(2 * HOUR);
    const usage = book(store, clock);
    const calls = [made("t-dead", lead, 1, START, spent(100, 10)), made("t-dead", lead, 2, START + 60_000, spent(200, 20)), made("t-dead", lead, 3, clock.now() - 25 * HOUR, spent(400, 40))];
    expect((await usage.madeUp(USER, "t-dead", calls)).map((call) => call.key.call)).toEqual([2]);
    await usage.settled();
    expect(await usage.day(USER)).toMatchObject({ calls: 2, input: 300, output: 30 });
    expect(await usage.run(USER, "t-dead")).toMatchObject({ total: { calls: 3, input: 700, output: 70 }, agents: [{ agent: lead, usage: { calls: 3 } }], operations: [{ operation: "lead", usage: { calls: 3 } }], connections: [{ connection: "Harbour", model: "m", usage: { calls: 3 } }] });
    // Told again by the run that takes it up, under its own key: counted already.
    usage.record({ seq: 1, run: "t-dead", scope, at: START + 60_000, agent: lead, event: { kind: "call_ended", call: 2, model: "m", text: "", toolCalls: [], stop: "stop", usage: spent(200, 20), ms: 1 } });
    expect(await usage.madeUp(USER, "t-dead", calls)).toEqual([]);
    await usage.settled();
    expect(await usage.day(USER)).toMatchObject({ calls: 2, input: 300 });
    expect((await book(store, clock).run(USER, "t-dead"))?.total).toMatchObject({ calls: 3, input: 700 });
  });

  test("a job taken up under its id: the day gains only the calls past those its own record had counted, and its run's book, kept by nothing while it was cut off, gains every one, by agent and connection", async () => {
    const clock = new FakeClock(START);
    const usage = book(memoryStore(), clock);
    usage.begin("job-1");
    const calls = [1, 2, 3].map((n) => made("job-1", keeper, n, START - n, spent(n * 100, n)));
    expect((await usage.madeUp(USER, "job-1", calls, { "keeper-1": 2 })).map((call) => call.key.call)).toEqual([3]);
    // Taken up a second time in the same process, nothing is counted again.
    expect(await usage.madeUp(USER, "job-1", calls, { "keeper-1": 3 })).toEqual([]);
    work(usage, clock, "job-1", keeper, [spent(5, 5)]);
    usage.end("job-1");
    await usage.settled();
    expect(await usage.day(USER, "jobs")).toMatchObject({ calls: 2, input: 305 });
    expect(await usage.run(USER, "job-1")).toMatchObject({ total: { calls: 4, input: 605 }, agents: [{ agent: keeper, usage: { calls: 4, input: 605 } }], connections: [{ connection: "Harbour", model: "m", usage: { calls: 3, input: 600 } }] });
  });
});
