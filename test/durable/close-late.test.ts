// What is asked of the harness once its close has begun (task 4.89): a turn, a talk, a message to a
// standing session, a job's start and the take-up of a parked job start nothing, and each caller is
// told the harness is closed, in the form it is told that today; once the close has resolved nothing
// opens a database: a read is refused as closed (`HarnessClosed`), a stop answers that nothing is at
// work. A stop asked during the close answers once its database is closed again, two at once alike. A
// step that never lets go of its database holds the close only `durable.closeStepSeconds`: the
// database is closed under it, and the log says so once. And whatever the close ends, every database
// is free to another process once it has resolved. Every name and text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Environment, ReplyError, RunScope, StorePort } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { HarnessClosed } from "../../src/harness/closed";
import { CHAT, gate, request, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { runsUnderWay } from "./earlier";
import { lockedToAnother } from "./locks";

/** What of `keys` the chat's database under `dir` holds a conversation for, and `rph.job` where it holds a job's task: read alone once nothing holds it. */
async function begunIn(dir: string, keys: readonly string[]): Promise<string[]> {
  const [file] = [...new Bun.Glob("files/chats/*/*/rph.sqlite").scanSync({ cwd: dir, absolute: true })];
  if (file === undefined) return [];
  const seat = await Seat.open({ file, readOnly: true, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const out: string[] = [];
    for (const key of keys) if ((await seat.find(key, BACKGROUND_CONTEXT)) !== undefined) out.push(key);
    if ((await seat.harness.inspect(BACKGROUND_CONTEXT)).tasks.some((task) => task.record.kind === "rph.job")) out.push("rph.job");
    return out;
  } finally {
    await seat.close();
  }
}

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you look after the lamp.\n";
const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: []\n---\nFixture warden: you keep the gate.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/warden.md": WARDEN };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };

/** A model call nobody answers, and a promise settled once `n` were made. */
function silent(n = 1): { answer: () => Promise<never>; all: Promise<void> } {
  let made = 0;
  const all = Promise.withResolvers<void>();
  return {
    answer: () => {
      if ((made += 1) === n) all.resolve();
      return new Promise<never>(() => undefined);
    },
    all: all.promise,
  };
}

/** A stage with a talk at work in a model call nobody answers, so its close has a database to close. */
async function atWork(options: { config?: string; around?: (env: Environment) => Environment } = {}): Promise<Stage> {
  const model = silent();
  const s = await stage({ durable: true, files: FILES, answers: Array(8).fill(model.answer), ...options });
  void s.harness.talk!({ ...THREAD, session: "talk-0" }, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
  await model.all;
  return s;
}

for (const delay of [0, 10, 30]) {
  test(`work asked ${delay} ms into the close starts nothing, and each caller is told the harness is closed: a turn and a talk as the close tells one it left, a message to a session and a job's start refused as closed; the close ends, and every database is free`, async () => {
    const s = await atWork();
    try {
      const closing = s.harness.close();
      if (delay > 0) await Bun.sleep(delay);
      const turnSink = new WatchedSink();
      const turn = await s.harness.answer({ ...request("t7", { lead: "keeper" }), scope: { ...request("t7").scope, session: "s7" } }, turnSink, new AbortController().signal);
      expect(turn).toMatchObject({ status: "failed", released: false, error: { code: "closed" } });
      expect(turnSink.errors.map((error: ReplyError) => error.code)).toEqual(["closed"]);
      const talkSink = new WatchedSink();
      await s.harness.talk!({ ...THREAD, session: "talk-7" }, "keeper", "Fixture: and now?", talkSink);
      expect(talkSink.errors.map((error: ReplyError) => error.code)).toEqual(["closed"]);
      const told = await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?").then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(told).toBeInstanceOf(HarnessClosed);
      expect(told).toMatchObject({ code: "harness_closed", entry: "live.tell" });
      const started = await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s8" }, { agent: "keeper", brief: "Fixture: count the lamps." }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(started).toMatchObject({ code: "harness_closed", entry: "jobs.start" });
      await expect(s.harness.talks!.close(THREAD)).rejects.toMatchObject({ code: "harness_closed", entry: "talks.close" });
      const { scope } = request("t7");
      await expect(s.harness.turnLeft(scope)).rejects.toMatchObject({ code: "harness_closed", entry: "turnLeft" });
      await expect(s.harness.turnShown(scope)).rejects.toMatchObject({ code: "harness_closed", entry: "turnShown" });
      await expect(s.harness.sessions.open(scope)).rejects.toMatchObject({ code: "harness_closed", entry: "sessions.open" });
      await expect(s.harness.sessions.forget(scope)).rejects.toMatchObject({ code: "harness_closed", entry: "sessions.forget" });
      await expect(s.harness.sessions.letGo(USER, CHAT, "warden", [])).rejects.toMatchObject({ code: "harness_closed", entry: "sessions.letGo" });
      await expect(s.harness.windows.carry(scope, request("t8").scope)).rejects.toMatchObject({ code: "harness_closed", entry: "windows.carry" });
      await closing;
      expect(lockedToAnother(s.dir)).toEqual([]);
      // Nothing of the work refused was begun: the chat's database holds no conversation of it, and no job.
      expect(await begunIn(s.dir, ["s7", "talk:talk-7:keeper", "standing:warden"])).toEqual([]);
    } finally {
      await s.close();
    }
  }, 30_000);
}

test("a parked job is not taken up by a list asked once the close has begun: the list answers as the store keeps it, no database is opened, and the next start takes the job up whole", async () => {
  let hang = true;
  let runs = 0;
  const route = (r: { messages: { role: string }[] }) => {
    if (r.messages.some((message) => message.role === "toolResult")) return hang ? new Promise<never>(() => undefined) : { pieces: [{ text: "Fixture: the lamp is lit." }] };
    return { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] };
  };
  const keeper = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
  const s = await stage({ durable: true, files: { ".agents/keeper.md": keeper }, tools: { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ((runs += 1), { content: [{ type: "text", text: `Fixture: checked, run ${runs}.` }] }) } }, answers: Array(12).fill(route) });
  try {
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture: check the lamp." });
    while (s.model.requests.length < 2) await Bun.sleep(5);
    // The close parks the job in its database; the harness made again over the folder closes before anything took it up.
    const after = await s.restart(true);
    const closing = after.close();
    const listed = await after.jobs.list({ user: USER });
    await closing;
    expect(listed.jobs.map((job) => job.state)).toEqual(["running"]);
    expect(lockedToAnother(s.dir)).toEqual([]);
    expect(runs).toBe(1);
    // The next start takes it up whole: the call it had made is not made again.
    hang = false;
    const next = await s.restart(true);
    let state = "running";
    while (state === "running" || state === "queued") {
      await s.clock.idle();
      state = (await next.jobs.list({ user: USER })).jobs[0]?.state ?? "none";
      await Bun.sleep(1);
    }
    expect(state).toBe("done");
    expect(runs).toBe(1);
  } finally {
    await s.close();
  }
}, 30_000);

test("once the close has resolved nothing opens a database: a read of a talk is refused as closed, a talk's stop and a session's stop answer that nothing is at work, a turn is told the application stopped and a job's start is refused; every database stays free", async () => {
  const model = silent(2);
  const s = await stage({ durable: true, files: FILES, answers: Array(8).fill(model.answer) });
  try {
    void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
    await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
    await model.all;
    await s.harness.close();
    expect(lockedToAnother(s.dir)).toEqual([]);
    const read = await s.harness.talks!.read(THREAD).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(read).toBeInstanceOf(HarnessClosed);
    expect(read).toMatchObject({ code: "harness_closed", entry: "database" });
    expect(lockedToAnother(s.dir)).toEqual([]);
    expect(await s.harness.talks!.stop(THREAD)).toBe(false);
    expect(lockedToAnother(s.dir)).toEqual([]);
    expect(await s.harness.live.stopSession(USER, CHAT, "warden")).toBe(false);
    expect(lockedToAnother(s.dir)).toEqual([]);
    expect((await s.harness.answer({ ...request("t9", { lead: "keeper" }), scope: { ...request("t9").scope, session: "s9" } }, new WatchedSink(), new AbortController().signal)).error).toMatchObject({ code: "closed" });
    expect(await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s8" }, { agent: "keeper", brief: "Fixture: count the lamps." }).catch((error: unknown) => error)).toMatchObject({ code: "harness_closed" });
    expect(lockedToAnother(s.dir)).toEqual([]);
    expect(await begunIn(s.dir, ["s9"])).toEqual([]);
  } finally {
    await s.close();
  }
}, 30_000);

for (const what of ["talk", "piece"] as const) {
  for (const two of [false, true]) {
    test(`${two ? "two stops" : "a stop"} of a ${what}'s run asked as the close begins, the store refusing every write of a stop, ${two ? "each answer" : "answers"} once its database is closed again`, async () => {
      const refusing = (store: StorePort): StorePort =>
        new Proxy(store, {
          get(target, prop, receiver) {
            const inner = Reflect.get(target, prop, receiver);
            if (typeof inner !== "function") return inner;
            if (prop !== "set") return inner.bind(target);
            return async (...args: unknown[]) => {
              if (String(args[1]).startsWith("durable/stops/")) throw new Error("Fixture: the store is down.");
              return (inner as (...a: unknown[]) => Promise<unknown>).apply(target, args);
            };
          },
        });
      const model = silent();
      const s = await stage({ durable: true, files: FILES, around: (env: Environment) => ({ ...env, store: refusing(env.store) }), answers: Array(4).fill(model.answer) });
      try {
        if (what === "talk") void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
        else await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
        await model.all;
        const closing = s.harness.close();
        const stop = (): Promise<boolean> => (what === "talk" ? s.harness.talks!.stop(THREAD) : s.harness.live.stopSession(USER, CHAT, "warden"));
        const stops = two ? [stop(), stop()] : [stop()];
        const locked: string[][] = [];
        // Each answer is read, with what another process finds, as it comes.
        const answers = await Promise.all(stops.map((one) => one.then((answered) => (locked.push(lockedToAnother(s.dir)), answered))));
        await closing;
        expect(answers.filter((answered) => answered)).toHaveLength(1);
        expect(locked).toEqual(stops.map(() => []));
      } finally {
        await s.close();
      }
    }, 30_000);
  }
}

const LEFT_UNDER = "A close stopped waiting for a step on a chat's database and closed the database under it.";

test("a step that never lets go of its database holds the close no longer than durable.closeStepSeconds: the database is closed under it, the log says so once for that database, and another process can open it", async () => {
  const s = await stage({ durable: true, config: "durable:\n  closeStepSeconds: 1\n", files: FILES, answers: [{ pieces: [{ text: "Fixture: lit." }] }] });
  const find = Seat.prototype.find;
  const reading = gate();
  const editing = gate();
  let hang = false;
  // A read whose step never settles, as a host's store whose write never returns would leave one.
  Seat.prototype.find = function (this: Seat, ...args: Parameters<typeof find>) {
    if (!hang) return find.apply(this, args);
    if (args[0].startsWith("talk:")) reading.open();
    if (args[0].startsWith("session:")) editing.open();
    return new Promise<never>(() => undefined);
  };
  try {
    await s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
    hang = true;
    void s.harness.talks!.read(THREAD);
    // A host edit admitted before close can be stuck on the same seat, still reading its input.
    void s.harness.sessions.compact(request("t1").scope);
    await Promise.all([reading.opened, editing.opened]);
    const began = performance.now();
    await s.harness.close();
    const took = performance.now() - began;
    expect(took).toBeGreaterThanOrEqual(900);
    expect(took).toBeLessThan(5_000);
    expect(s.logged.filter((line) => line.message === LEFT_UNDER).map((line) => ({ level: line.level, fields: line.fields }))).toEqual([{ level: "warn", fields: { user: USER, chat: CHAT, seconds: 1 } }]);
    expect(lockedToAnother(s.dir)).toEqual([]);
  } finally {
    Seat.prototype.find = find;
    await s.close();
  }
}, 30_000);

test("a take-up a list began just before the close, of a parked job that does not go on (durable.resumeJobs off), ends its task in its database as a step the close waits for: the job is kept as interrupted, nothing is logged as failed, and its database is free with no run left", async () => {
  const route = (r: { messages: { role: string }[] }) => (r.messages.some((message) => message.role === "toolResult") ? new Promise<never>(() => undefined) : { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] });
  const keeper = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
  const s = await stage({ durable: true, files: { ".agents/keeper.md": keeper }, tools: { lamp_check: { tier: "read", description: "Fixture: checks the lamp.", run: async () => ({ content: [{ type: "text", text: "Fixture: checked." }] }) } }, answers: Array(6).fill(route) });
  try {
    await s.harness.jobs.start({ user: USER, chat: CHAT, session: "s1" }, { agent: "keeper", brief: "Fixture: check the lamp." });
    while (s.model.requests.length < 2) await Bun.sleep(5);
    await s.harness.close();
    // The next start does not let a job go on by itself: the one parked is to be ended.
    await Bun.write(`${s.dir}/files/config.yml`, "durable:\n  resumeJobs: false\n");
    const after = await s.restart(true);
    const listing = after.jobs.list({ user: USER });
    await after.close();
    await listing;
    expect(s.logged.filter((line) => line.level === "error").map((line) => line.message)).toEqual([]);
    expect((await s.env.store.jobs.list({ user: USER }, {})).jobs.map((job) => job.state)).toEqual(["interrupted"]);
    const [file] = [...new Bun.Glob("**/rph.sqlite").scanSync({ cwd: s.dir, absolute: true })];
    expect(lockedToAnother(s.dir)).toEqual([]);
    expect(runsUnderWay(file!)).toBe(0);
  } finally {
    await s.close();
  }
}, 30_000);
