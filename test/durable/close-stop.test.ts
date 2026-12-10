// RPH's orderly stop racing the owner's stop of a run (task 4.89): a turn's, a talk's or a piece's run
// at work in a tool call or a model call, the harness's close begun, and the owner's stop asked 0 to 50 ms into it.
// From the close's first step to its last his stop wins: started again, nothing waits to be taken up,
// a turn is not offered parked, and a stop that answers true leaves no run parked. One asked once the
// close is done comes after it, and the run stays parked, as the close left it. A stop the store
// will not keep stops the run in its database instead, and a turn is told stopped only once one of the
// two is done. Every text is invented.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Environment, RunScope, StorePort, TurnOutcome } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { CHAT, type HostToolFixture, request, stage, USER, WatchedSink } from "../harness/support";
import { runsUnderWay } from "./earlier";

/** The chat's database under `dir`, which every session of the chat is kept in. */
function chatDatabase(dir: string): string | undefined {
  return [...new Bun.Glob("files/chats/*/*/rph.sqlite").scanSync({ cwd: dir, absolute: true })][0];
}

/** Of the conversations `keys` name, whether the chat's database holds a run under way of each, read alone once nothing holds it. */
async function underWay(file: string, keys: readonly string[]): Promise<boolean[]> {
  const seat = await Seat.open({ file, readOnly: true, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const tasks = (await seat.harness.inspect(BACKGROUND_CONTEXT)).tasks;
    const out: boolean[] = [];
    for (const key of keys) {
      const conversation = await seat.find(key, BACKGROUND_CONTEXT);
      out.push(conversation !== undefined && tasks.some((task) => task.record.kind === "pi.generation" && task.record.conversationId === conversation && task.record.state.status !== "terminal"));
    }
    return out;
  } finally {
    await seat.close();
  }
}

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [lamp_check]\n---\nFixture keeper: you look after the lamp.\n";
const WARDEN = "---\nname: warden\ndescription: Fixture warden.\nmodel: default\nstanding: true\ntools: [lamp_check]\n---\nFixture warden: you keep the gate.\n";
const FILES = { ".agents/keeper.md": KEEPER, ".agents/warden.md": WARDEN };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const DELAYS = [0, 1, 2, 3, 5, 8, 12, 20, 35, 50];

for (const [what, point] of [["turn", "tool"], ["turn", "model"], ["talk", "tool"], ["talk", "model"], ["piece", "tool"], ["piece", "model"]] as const) {
  test(`the owner's stop of a ${what}'s run in its ${point} call, asked 0 to 50 ms into RPH's close, wins while the close goes on: started again, nothing waits${what === "turn" ? " and the turn is not offered parked" : ", and a stop that answered true left nothing parked"}`, async () => {
    for (const delay of DELAYS) {
      const asked = Promise.withResolvers<void>();
      const hangs: HostToolFixture = {
        tier: "read",
        description: "Fixture: checks the lamp.",
        run: () => {
          asked.resolve();
          return new Promise(() => undefined);
        },
      };
      const silent = (): Promise<never> => {
        asked.resolve();
        return new Promise<never>(() => undefined);
      };
      const s = await stage({ durable: true, files: FILES, tools: { lamp_check: hangs }, answers: [point === "tool" ? { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] } : silent] });
      try {
        const stop = new AbortController();
        let going: Promise<TurnOutcome> | undefined;
        if (what === "turn") going = s.harness.answer(request("t1", { lead: "keeper" }), new WatchedSink(), stop.signal);
        else if (what === "talk") void s.harness.talk!(THREAD, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
        else await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
        await asked.promise;
        let closed = false;
        const closing = s.harness.close().then(() => {
          closed = true;
        });
        if (delay > 0) await Bun.sleep(delay);
        const during = !closed;
        let answered: boolean | undefined;
        if (what === "turn") stop.abort();
        else answered = what === "talk" ? await s.harness.talks!.stop(THREAD) : await s.harness.live.stopSession(USER, CHAT, "warden");
        await closing;
        const outcome = await going;
        await s.restart(true);
        const waiting = await s.harness.live.waiting(USER, CHAT);
        const where = `${what} in its ${point} call, ${delay} ms, ${during ? "during" : "after"} the close`;
        if (what === "turn") {
          const resumable = await s.harness.resumable(request("t1").scope);
          // What waits and what is offered agree, whenever the stop came.
          expect({ where, parked: resumable?.parked === true }).toEqual({ where, parked: waiting.length > 0 });
          if (during) expect({ where, waiting, parked: resumable?.parked === true }).toEqual({ where, waiting: [], parked: false });
          // It ends stopped, or, where its answer had already said the application stopped, as that said: never failed for the closing.
          expect({ where, ended: outcome?.status === "stopped" ? "stopped" : outcome?.error?.code }).toEqual({ where, ended: outcome?.status === "stopped" ? "stopped" : "closed" });
          if (outcome?.status === "stopped") expect({ where, cause: resumable?.cause }).toEqual({ where, cause: "stopped" });
          // A stop that won after the turn had answered that the application stopped: offered as he left it, stopped.
          if (resumable !== undefined && waiting.length === 0) expect({ where, cause: resumable.cause }).toEqual({ where, cause: "stopped" });
        } else {
          if (during) expect({ where, answered }).toEqual({ where, answered: true });
          if (answered === true) expect({ where, waiting }).toEqual({ where, waiting: [] });
        }
      } finally {
        await s.close();
      }
    }
  }, 120_000);
}

test("the owner's stop of a turn's run, asked 0 to 50 ms into RPH's close while the store refuses every write of a stop, stops the run in its database instead: told stopped only where it is stopped, and what waits and what is offered agree", async () => {
  for (const point of ["tool", "model"] as const) {
    for (const delay of DELAYS) {
      const asked = Promise.withResolvers<void>();
      const hangs: HostToolFixture = {
        tier: "read",
        description: "Fixture: checks the lamp.",
        run: () => {
          asked.resolve();
          return new Promise(() => undefined);
        },
      };
      const silent = (): Promise<never> => {
        asked.resolve();
        return new Promise<never>(() => undefined);
      };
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
      const s = await stage({ durable: true, files: FILES, tools: { lamp_check: hangs }, around: (env: Environment) => ({ ...env, store: refusing(env.store) }), answers: [point === "tool" ? { pieces: [{ call: "lamp_check", args: {}, id: "l-1" }] } : silent] });
      try {
        const stop = new AbortController();
        const going = s.harness.answer(request("t1", { lead: "keeper" }), new WatchedSink(), stop.signal);
        await asked.promise;
        const closing = s.harness.close();
        if (delay > 0) await Bun.sleep(delay);
        stop.abort();
        await closing;
        const outcome = await going;
        await s.restart(true);
        const waiting = await s.harness.live.waiting(USER, CHAT);
        const resumable = await s.harness.resumable(request("t1").scope);
        const where = `turn in its ${point} call, ${delay} ms`;
        expect({ where, parked: resumable?.parked === true }).toEqual({ where, parked: waiting.length > 0 });
        // Told stopped only where his stop won: nothing waits, and it is offered as stopped.
        if (outcome.status === "stopped") expect({ where, waiting, cause: resumable?.cause }).toEqual({ where, waiting: [], cause: "stopped" });
        else expect({ where, ended: outcome.error?.code }).toEqual({ where, ended: "closed" });
        if (resumable !== undefined && waiting.length === 0) expect({ where, cause: resumable.cause }).toEqual({ where, cause: "stopped" });
      } finally {
        await s.close();
      }
    }
  }
}, 120_000);

test("the owner's stop of a piece's run, asked 0 to 50 ms into RPH's close while the store refuses every write of the list of runs, wins all the same: one that answers true leaves no run in its session's database", async () => {
  for (const delay of DELAYS) {
    const asked = Promise.withResolvers<void>();
    const silent = (): Promise<never> => {
      asked.resolve();
      return new Promise<never>(() => undefined);
    };
    const refusing = (store: StorePort): StorePort =>
      new Proxy(store, {
        get(target, prop, receiver) {
          const inner = Reflect.get(target, prop, receiver);
          if (typeof inner !== "function") return inner;
          if (prop !== "set") return inner.bind(target);
          return async (...args: unknown[]) => {
            if (String(args[1]).startsWith("durable/runs/")) throw new Error("Fixture: the store is down.");
            return (inner as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });
    const s = await stage({ durable: true, files: FILES, around: (env: Environment) => ({ ...env, store: refusing(env.store) }), answers: [silent] });
    try {
      await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: is the gate shut?");
      await asked.promise;
      const closing = s.harness.close();
      if (delay > 0) await Bun.sleep(delay);
      const answered = await s.harness.live.stopSession(USER, CHAT, "warden");
      await closing;
      await s.restart(true);
      const file = chatDatabase(s.dir);
      // Its database is opened, so a stop kept for its open has ended the run.
      await s.harness.live.tell(USER, CHAT, "@warden", "Fixture words: and now?", { wake: false });
      await s.harness.close();
      const where = `${delay} ms`;
      if (answered) expect({ where, left: runsUnderWay(file!) }).toEqual({ where, left: 0 });
    } finally {
      await s.close();
    }
  }
}, 120_000);

for (const what of ["turn", "talk", "piece"] as const) {
  test(`five ${what}s stopped at once 0 to 50 ms into RPH's close, the store refusing every write of a stop: each is told what became of its run, stopped where his stop ended it and left parked only where it did not`, async () => {
    const wardens = Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`.agents/warden${i}.md`, WARDEN.replace("name: warden", `name: warden${i}`)]));
    for (const delay of DELAYS) {
      let asked = 0;
      const all = Promise.withResolvers<void>();
      const silent = (): Promise<never> => {
        if ((asked += 1) === 5) all.resolve();
        return new Promise<never>(() => undefined);
      };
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
      const s = await stage({ durable: true, files: { ...FILES, ...wardens }, around: (env: Environment) => ({ ...env, store: refusing(env.store) }), answers: Array(5).fill(silent) });
      try {
        const five = [0, 1, 2, 3, 4];
        const stops = five.map(() => new AbortController());
        const turns: Promise<TurnOutcome>[] = [];
        // Whether a turn's chat was told its end before his stop was asked: a stop after it still ends its run, and the turn then reads as one he stopped.
        const toldFirst = five.map(() => false);
        const sinks = five.map((i) => {
          const sink = new WatchedSink();
          const told = sink.error.bind(sink);
          sink.error = (error) => {
            toldFirst[i] = true;
            told(error);
          };
          return sink;
        });
        if (what === "turn") for (const i of five) turns.push(s.harness.answer({ ...request(`t${i}`, { lead: "keeper" }), scope: { ...request(`t${i}`).scope, session: `s${i}` } }, sinks[i]!, stops[i]!.signal));
        else if (what === "talk") for (const i of five) void s.harness.talk!({ ...THREAD, session: `talk-${i}` }, "keeper", "Fixture: is the lamp lit?", new WatchedSink());
        else for (const i of five) await s.harness.live.tell(USER, CHAT, `@warden${i}`, "Fixture words: is the gate shut?");
        await all.promise;
        const closing = s.harness.close();
        if (delay > 0) await Bun.sleep(delay);
        const answered: boolean[] = [];
        const before = [...toldFirst];
        if (what === "turn") for (const stop of stops) stop.abort();
        else answered.push(...(await Promise.all(five.map((i) => (what === "talk" ? s.harness.talks!.stop({ ...THREAD, session: `talk-${i}` }) : s.harness.live.stopSession(USER, CHAT, `warden${i}`))))));
        await closing;
        // Each run is read in the chat's database the moment the close has resolved, before anything waits on the turns' ends: a database the close left held is a failure, whatever a turn's end did after.
        const file = chatDatabase(s.dir);
        const keys = five.map((i) => (what === "turn" ? `s${i}` : what === "talk" ? `talk:talk-${i}:keeper` : `standing:warden${i}`));
        const left = file !== undefined ? await underWay(file, keys) : five.map(() => false);
        const outcomes = await Promise.all(turns);
        for (const i of five) {
          const parked = left[i]!;
          const told = what === "turn" ? outcomes[i]!.status : answered[i] ? "stopped" : "not stopped";
          const where = `${what} ${i}, ${delay} ms`;
          // Stopped where his stop ended its run, never where it stays; left parked (closed) only where it stays, or where it was told so before he stopped it.
          const late = what === "turn" && before[i] === true && !parked;
          expect({ where, told, parked }).toEqual({ where, told: parked || late ? (what === "turn" ? "failed" : "not stopped") : "stopped", parked });
          if (what === "turn" && (parked || late)) expect({ where, code: outcomes[i]!.error?.code }).toEqual({ where, code: "closed" });
          // The chat is told as the outcome says.
          if (what === "turn") expect({ where, chat: sinks[i]!.errors.map((error) => error.code) }).toEqual({ where, chat: [outcomes[i]!.status === "stopped" ? "stopped" : "closed"] });
        }
        if (what === "turn") {
          await s.restart(true);
          for (const i of five) {
            const where = `turn ${i}, ${delay} ms`;
            const offered = await s.harness.resumable({ ...request(`t${i}`).scope, session: `s${i}` });
            const ended = !left[i];
            // What is offered for it is what is offered for a turn he stopped, wherever his stop ended its run, or for one left parked.
            expect({ where, cause: offered?.cause, parked: offered?.parked }).toEqual({ where, ...(ended ? { cause: "stopped", parked: false } : { cause: "restart", parked: true }) });
          }
        }
      } finally {
        await s.close();
      }
    }
  }, 180_000);
}
