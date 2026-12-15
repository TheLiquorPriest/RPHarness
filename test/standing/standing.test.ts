// A standing session's life, with a fake record and a fake team: what wakes it, what it is given,
// one stretch at a time, waits and their early ends, listen, causes, the owner's controls, and a
// session kept under a definition's old name. Every name here is invented.
import { describe, expect, test } from "bun:test";
import type { AgentRef, JsonValue, LimitHit, Moved, Scope, StorePort, TraceEvent, TraceRecord } from "../../src/contract";
import { movesOf } from "../../src/files/moved";
import { Holds } from "../../src/jobs/hold";
import { Budget, emptyUsage } from "../../src/loop/budget";
import type { AgentRunner } from "../../src/loop/runner";
import { RunTrace } from "../../src/loop/trace";
import type { AgentOutcome } from "../../src/loop/types";
import type { BegunStretch, CauseRun, InboxItem, LineOf, PieceBond, SessionRecord, SessionRecords, StretchInput, StretchRecord } from "../../src/standing/api";
import { type OwnerRun, Standing } from "../../src/standing/standing";
import { Activity } from "../../src/durable/activity";
import { Seats } from "../../src/durable/seats";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const USER = "u1";
const CHAT = "c1";

function deferred<T>() {
  return Promise.withResolvers<T>();
}

/** Lets every step already queued run, with no timer: each await yields to the queued microtasks. */
async function settle(): Promise<void> {
  for (let i = 0; i < 500; i += 1) await null;
}

/** A record kept in memory, as `SessionRecord` says. */
class FakeRecord implements SessionRecord {
  readonly items: (InboxItem & { taken?: string })[] = [];
  readonly kept: StretchRecord[] = [];
  #n = 0;
  constructor(
    readonly key: string,
    readonly session: string,
    /** What the store does before it keeps words given (one that throws: the words cannot be given). */
    readonly giving?: (key: string) => void,
    /** What the store does before it begins a stretch (one that throws: its database cannot be opened). */
    readonly beginning?: (key: string) => void,
    /** What the store does before its stretches are read (one that throws: its database cannot be opened). */
    readonly reading?: (key: string) => void,
  ) {}
  async give(item: Omit<InboxItem, "id" | "at">): Promise<InboxItem> {
    this.giving?.(this.key);
    const full = { ...item, id: `${this.key}#${++this.#n}`, at: this.#n };
    this.items.push(full);
    return full;
  }
  async waiting(line: LineOf): Promise<InboxItem[]> {
    const open = this.items.filter((item) => item.taken === undefined);
    const places = await line(open.map((item) => item.turn));
    return open.filter((_, at) => places[at] !== null);
  }
  async take(ids: readonly string[], stretch: string): Promise<void> {
    for (const item of this.items) if (ids.includes(item.id)) item.taken ??= stretch;
  }
  async begin(start: { turn: string; cause: StretchRecord["cause"]; took: readonly string[] }): Promise<BegunStretch> {
    this.beginning?.(this.key);
    const base = this.kept.at(-1);
    const record: StretchRecord = { id: `${this.key}/s${this.kept.length + 1}`, turn: start.turn, cause: start.cause, ...(base !== undefined ? { base: base.id } : {}), replayed: [], took: [...start.took], status: "working", began: this.kept.length + 1 };
    this.kept.push(record);
    return { record, loop: (() => undefined) as never, loops: (() => undefined) as never, first: base === undefined, held: {}, fired: [], ...(base !== undefined ? { since: base.turn, sinceAt: base.began } : {}) };
  }
  async handed(): Promise<void> {}
  async fired(): Promise<void> {}
  /** How many times this process let go of it. */
  letGos = 0;
  async letGo(): Promise<void> {
    this.letGos += 1;
  }
  async end(stretch: string, status: StretchRecord["status"], end: { words: string }): Promise<void> {
    const record = this.kept.find((one) => one.id === stretch)!;
    record.status = status;
    record.words = end.words;
    record.ended = 99;
  }
  async leave(): Promise<void> {}
  async stopLeft(): Promise<boolean> {
    return false;
  }
  async stretches(): Promise<StretchRecord[]> {
    this.reading?.(this.key);
    return this.kept;
  }
  async settle(): Promise<StretchRecord[]> {
    return [];
  }
}

/** What a stretch's agent does, given its input: its last words, once `done` settles. */
type Script = (made: { input: string; key: string; handle: string; steered: string[]; woke: StretchInput["woke"] }) => Promise<string>;

type Rig = ReturnType<typeof rig>;

/**
 * `played`: what the host does before it answers a name (a lookup that takes its time, or fails); the host finds nobody for any name but Mara, and gives Mara as nearest to Nobody.
 * `gone`: whether a definition is gone when it is asked for (each ask counted), as one taken away between a member's lookup and its words.
 * `giving`: what a record does before it keeps words given to it.
 * `beginning`: what a record does before it begins a stretch.
 * `reading`: what a record does before its stretches are read.
 * `bound`: what binds each stretch's own run (`OwnerRun.bound`); none where absent.
 * `ended`: what the host does as a stretch's agent's work has ended whole, before the stretch goes on: a stop there lands after its work ended.
 * `moved`: the host's names that moved; a definition is asked for by its new name.
 */
function rig(options: { activity?: Activity; retire?: () => Promise<void>; line?: boolean; played?: (plays: string) => Promise<void>; gone?: (name: string) => boolean; giving?: (key: string) => void; beginning?: (key: string) => void; reading?: (key: string) => void; bound?: () => PieceBond | undefined; ended?: (key: string) => void; moved?: Moved } = {}) {
  const moves = movesOf(options.moved);
  const records = new Map<string, FakeRecord>();
  const events: TraceRecord[] = [];
  const host: TraceEvent[][] = [];
  const inputs: StretchInput[] = [];
  const scripts = new Map<string, Script>();
  const steered = new Map<string, string[]>();
  const values = new Map<string, JsonValue>();
  const store: StorePort = {
    get: async (_s, key) => values.get(key),
    set: async (_s, key, value) => void values.set(key, value),
    update: async (_s, key, change) => {
      const next = change(values.get(key));
      if (next === undefined) values.delete(key);
      else values.set(key, next);
      return next;
    },
    delete: async (_s, key) => void values.delete(key),
    list: async (_s, prefix) => [...values.keys()].filter((key) => key.startsWith(prefix)),
    jobs: {} as never,
  };
  const port = { event: (record: TraceRecord) => void events.push(record), delta: () => undefined, flush: async () => undefined };
  const clock = { now: () => 1, setTimeout: () => 0 as never, clearTimeout: () => undefined };
  const holds = new Holds();
  let ids = 0;
  const team = (run: () => CauseRun) => ({
    make: async (input: StretchInput) => {
      inputs.push(input);
      const ref: AgentRef = { id: input.handle, definition: input.definition, key: input.key };
      const mine: string[] = [];
      steered.set(input.handle, mine);
      let working = false;
      /** A stop reached its work while it was under way: it ends stopped, as a runner's does. */
      let stopped = false;
      /** The limit it was told, before its first request where the rig binds its pieces. */
      let halted: LimitHit | undefined;
      const runner = {
        get working() {
          return working;
        },
        start: ({ message }: { message: string }) => {
          working = true;
          const script = scripts.get(input.key) ?? (async () => `${input.key} answers`);
          const work = (): Promise<AgentOutcome> =>
            script({ input: message, key: input.key, handle: input.handle, steered: mine, woke: input.woke }).then((text): AgentOutcome => {
              working = false;
              const outcome: AgentOutcome = { agent: ref, status: stopped ? "stopped" : "done", text, usage: emptyUsage() };
              if (!stopped) options.ended?.(input.key);
              return outcome;
            });
          // Bound, its first request is made after its start returns, as a runner's is: a limit told at once ends it there, before that request.
          const limited = (hit: LimitHit): AgentOutcome => {
            working = false;
            return { agent: ref, status: "limit", limit: hit, text: "", usage: emptyUsage() };
          };
          const done = options.bound === undefined ? work() : Promise.resolve().then(() => (halted !== undefined ? limited(halted) : work()));
          return {
            done,
            stop: () => {
              if (working) stopped = true;
            },
          };
        },
        limit: (hit: LimitHit) => {
          halted ??= hit;
        },
        tell: (text: string) => {
          mine.push(text);
          return true;
        },
        windowSize: () => ({ tokens: 10, results: 0 }),
        modelWindow: () => 100,
      } as unknown as AgentRunner;
      void run;
      return { ref, runner, given: [], missing: [], sent: [], handed: "", items: {} };
    },
    over: async () => undefined,
  });
  const causeRun = (id: string, turn?: string): CauseRun & { stop: AbortController } => {
    const stop = new AbortController();
    const run: CauseRun & { stop: AbortController } = {
      ids: { run: id, ...(turn !== undefined ? { turn } : {}) },
      scope: { user: USER, chat: CHAT, session: "scene", ...(turn !== undefined ? { turn } : {}) },
      trace: new RunTrace(port, { user: USER, chat: CHAT, session: "scene" }, id, clock, holds.of(id)),
      signal: stop.signal,
      team: () => team(() => run),
      stop,
    };
    return run;
  };
  const ended: string[] = [];
  /** The ids of the runs of their own the stretches were run by. */
  const owners = new Set<string>();
  const opened: string[] = [];
  const sessionRecords: SessionRecords = {
    sessionOf: (key) => `st-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`,
    exists: async (_s, key) => records.has(key),
    open: async (scope, key) => {
      opened.push(key);
      let record = records.get(key);
      if (record === undefined) records.set(key, (record = new FakeRecord(key, scope.session, options.giving, options.beginning, options.reading)));
      return record;
    },
    stopParked: async () => false,
  };
  const standing = new Standing({
    activity: options.activity,
    chat: options.line === true ? { line: async (scope, turns) => turns.map((turn) => (turn === "t2" && scope.turn === "t2b" ? null : turn === "t1" ? 0 : turn === scope.turn ? 1 : null)) } : {},
    names: {
      played: async (_s, plays) => {
        await options.played?.(plays);
        return plays === "Mara" || plays === "c-12" ? { id: "c-12", name: "Mara" } : undefined;
      },
      near: async (_s, _definition, plays) => (plays === "Nobody" ? ["Mara"] : []),
    },
    store,
    now: () => 5,
    ids: () => `i${++ids}`,
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
    records: sessionRecords,
    guidance: () => ({
      definition: async (asked: string) => {
        const name = moves.definition(asked);
        return options.gone?.(name) === true ? undefined : name === "gm" || name === "character" || name === "head" || name === "warden" || name === "beacon" ? ({ standing: true } as never) : name === "author" ? ({} as never) : undefined;
      },
      part: async () => undefined,
      moved: async () => moves,
    }),
    head: async () => ({ session: "scene", turn: "t1" }),
    ownerRun: async (scope, _key, _definition, piece) => {
      owners.add(piece.id);
      const run = causeRun(piece.id, scope.turn) as CauseRun as OwnerRun;
      run.end = async () => { ended.push(run.ids.run); if (options.retire) await options.retire(); };
      run.bound = options.bound ?? (() => undefined);
      return run;
    },
    hostWord: (_scope, list) => void host.push([...list]),
    holds,
  });
  const scope: Scope = { user: USER, chat: CHAT, session: "scene", turn: "t1" };
  const lead: AgentRef = { id: "author", definition: "author", key: "author" };
  const helper: AgentRef = { id: "author.1", definition: "scout" };
  const ofKind = <K extends TraceEvent["kind"]>(kind: K) => events.filter((record) => record.event.kind === kind).map((record) => ({ ...record, event: record.event as Extract<TraceEvent, { kind: K }> }));
  return { standing, records, sessionRecords, opened, events, host, inputs, scripts, steered, causeRun, scope, lead, helper, ofKind, holds, ended, owners, values };
}

/** A record already kept under `key` before the rig's first words, as a session of an earlier build would have left it. */
function keptUnder(r: Rig, key: string): void {
  r.records.set(key, new FakeRecord(key, `st-${key}`));
}

function words(r: Rig, to: string, text: string, more: Partial<Parameters<Standing["say"]>[0]> = {}) {
  return r.standing.say({ scope: r.scope, from: { key: "author", agent: r.lead }, to, text, attached: [], wait: false, wake: true, urgent: false, signal: new AbortController().signal, ...more });
}

/** The failure of a hold of the database at `file`, which does not open, as the seats meet one. */
async function failedHold(file: string): Promise<unknown> {
  const seats = new Seats({ file: async () => file, earlierSessions: async () => [], earlier: async () => file, readOnly: true }, { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }, { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" }, async () => {
    throw new Error("Fixture: the disk is gone.");
  });
  return seats.hold({ user: USER, chat: CHAT, session: "st-gm" }, seats.latest).then(
    () => undefined,
    (error: unknown) => error,
  );
}

test("standing admission before opening and detached retirement are counted only for their owner", async () => {
  const activity = new Activity("fixture", () => "ready");
  const at = { host: "fixture", user: USER, generation: "1", principal: "owner", grant: { space: "fixture", id: "g", rev: "1", kind: "grant", digest: "d" } };
  const lookup = deferred<void>();
  const retired = deferred<void>();
  const r = rig({ activity, played: () => lookup.promise, retire: () => retired.promise });
  try {
    const pending = r.standing.tell(USER, CHAT, "character:Mara", "1");
    await settle();
    expect(r.opened).toHaveLength(0);
    expect(activity.snapshot(at).state).toBe("busy");
    expect(activity.snapshot({ ...at, user: "else" }).state).toBe("idle");
    lookup.resolve();
    expect(await pending).toBe("woken");
    await settle();
    expect(r.ended).toHaveLength(1);
    expect(activity.snapshot(at).state).toBe("busy");
    retired.resolve();
    await settle();
    expect(activity.snapshot(at).state).toBe("idle");
    expect(await r.standing.tell(USER, CHAT, "missing", "2")).toBe(false);
    expect(activity.snapshot(at).state).toBe("idle");
  } finally {
    lookup.resolve(); retired.resolve();
    await r.standing.close();
  }
});

describe("a standing session's life", () => {

  test("a listing reads each session and holds none: none is live after it, listed twice; one woken is live while its stretch runs, and not once it settles", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const keys = ["character:c-12", "gm", "head"];
    for (const key of keys) expect(await words(r, key, "a note", { cause, wake: false })).toMatchObject({ kind: "given", became: "inbox" });
    await settle();
    // Given its words and at rest, each is held no more, and its chat's database is not let go for it: it stays open for durable.idleSeconds, as after any work of the chat.
    expect(keys.map((key) => r.records.get(key)!.letGos)).toEqual([0, 0, 0]);
    const opened = r.opened.length;
    for (let round = 0; round < 2; round += 1) {
      const views = await r.standing.views(USER, CHAT);
      expect(views.map((view) => [view.key, view.live ?? false, view.state, view.waiting.payloads]).sort()).toEqual(keys.map((key) => [key, false, "idle", 1]));
    }
    // Each listing opened each record for its read, as none was held, and let it go after.
    expect(r.opened.length).toBe(opened + 6);
    expect(keys.map((key) => r.records.get(key)!.letGos)).toEqual([2, 2, 2]);

    const hold = deferred<string>();
    r.scripts.set("gm", async () => await hold.promise);
    expect(await words(r, "gm", "go", { cause })).toMatchObject({ became: "woken" });
    await settle();
    const working = await r.standing.views(USER, CHAT);
    expect(working.map((view) => [view.key, view.live ?? false]).sort()).toEqual([["character:c-12", false], ["gm", true], ["head", false]]);
    expect(working.find((view) => view.key === "gm")?.state).toBe("working");
    hold.resolve("done");
    await cause.settled();
    await settle();
    expect((await r.standing.views(USER, CHAT)).every((view) => view.live === undefined)).toBe(true);
  });
  test("waking words begin a stretch; a payload waits for the next, which takes both", async () => {
    const r = rig();
    const run = r.causeRun("run1", "t1");
    const cause = r.standing.cause(run);
    expect(await words(r, "gm", "a note", { cause, wake: false })).toMatchObject({ kind: "given", became: "inbox" });
    await settle();
    expect(r.inputs).toHaveLength(0);
    expect(await words(r, "gm", "what now?", { cause })).toMatchObject({ kind: "given", became: "woken" });
    await cause.settled();
    expect(r.inputs).toHaveLength(1);
    expect(r.inputs[0]).toMatchObject({ key: "gm", handle: "gm", stretch: { first: true }, woke: { from: { key: "author" } } });
    const began = r.ofKind("stretch_began")[0]!.event.stretch;
    expect(began.took).toEqual({ words: 1, payloads: 1 });
    expect(r.ofKind("heard").map((one) => one.event.taken)).toEqual(["start", "start"]);
    // Its last words come back to the lead that did not wait, into its store between its runs.
    expect(r.values.get("standing/c1/author/inbox")).toMatchObject([{ text: "gm answers", wake: false }]);
  });

  test("a stretch whose session's database cannot be opened does not begin, and the trace of the run whose words woke it says so", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rph-standing-"));
    try {
      const file = join(dir, "st-gm", "rph.sqlite");
      const failure = await failedHold(file);
      const r = rig({
        beginning: () => {
          throw failure;
        },
      });
      const cause = r.standing.cause(r.causeRun("run1", "t1"));
      expect(await words(r, "gm", "what now?", { cause })).toMatchObject({ kind: "given", became: "woken" });
      await settle();
      expect(r.ofKind("stretch_began")).toEqual([]);
      expect(r.ofKind("session").map((one) => [one.agent?.id, one.event])).toEqual([["gm", { kind: "session", session: "st-gm", change: "unkept", key: "gm", turn: "t1", code: "seat_unopened", path: file, cause: "Fixture: the disk is gone." }]]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a listing of two sessions, one whose database cannot be opened: both are listed, that one from what the process knows of it, with why", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rph-standing-"));
    try {
      const file = join(dir, "st-gm", "rph.sqlite");
      const failure = await failedHold(file);
      let failing = false;
      const r = rig({
        reading: (key) => {
          if (failing && key === "gm") throw failure;
        },
      });
      const cause = r.standing.cause(r.causeRun("run1", "t1"));
      for (const key of ["gm", "head"]) expect(await words(r, key, "a note", { cause, wake: false })).toMatchObject({ kind: "given", became: "inbox" });
      await settle();
      failing = true;
      const views = await r.standing.views(USER, CHAT);
      expect(views.map((view) => [view.key, view.unkept]).sort()).toEqual([
        ["gm", { code: "seat_unopened", path: file, cause: "Fixture: the disk is gone." }],
        ["head", undefined],
      ]);
      expect(views.find((view) => view.key === "gm")).toMatchObject({ session: "st-gm", stretches: 0, waiting: { words: 0, payloads: 0 } });
      expect(views.find((view) => view.key === "head")).toMatchObject({ waiting: { words: 0, payloads: 1 } });
      // An open that succeeds again lists it whole, with no `unkept`.
      failing = false;
      expect((await r.standing.views(USER, CHAT)).find((view) => view.key === "gm")).toMatchObject({ waiting: { payloads: 1 } });
      expect((await r.standing.views(USER, CHAT)).find((view) => view.key === "gm")?.unkept).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a say that waits is answered by the stretch's last words; the second stretch in a run has its own handle", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    expect(await words(r, "gm", "first", { cause, wait: true })).toMatchObject({ kind: "answered", by: "gm", status: "done", words: "gm answers" });
    expect(await words(r, "gm", "second", { cause, wait: true })).toMatchObject({ kind: "answered", by: "gm" });
    expect(r.inputs.map((input) => input.handle)).toEqual(["gm", "gm-2"]);
    expect(r.inputs[1]!.stretch).toMatchObject({ first: false, since: "t1" });
  });

  test("one stretch at a time: words to it at work wait, and urgent words go before it", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const hold = deferred<string>();
    let stretches = 0;
    r.scripts.set("gm", async () => {
      stretches += 1;
      return stretches === 1 ? await hold.promise : "second";
    });
    await words(r, "gm", "go", { cause });
    await settle();
    expect(await words(r, "gm", "later", { cause })).toMatchObject({ became: "inbox" });
    expect(await words(r, "gm", "now!", { cause, urgent: true })).toMatchObject({ became: "at-work" });
    expect(r.steered.get("gm")!.join("")).toContain("now!");
    expect(r.ofKind("heard").at(-1)!.event).toMatchObject({ taken: "request", text: "now!" });
    hold.resolve("first");
    await cause.settled();
    expect(r.inputs.map((input) => input.handle)).toEqual(["gm", "gm-2"]);
  });

  test("a wait ends early where the one waited on asks back, and the answer goes into its wait", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    let asked: unknown;
    r.scripts.set("gm", async (made) => {
      asked = await r.standing.say({ scope: r.scope, cause, from: { key: "gm", agent: { id: made.handle, definition: "gm", key: "gm" } }, to: "author", text: "which door?", attached: [], wait: true, wake: true, urgent: false, signal: new AbortController().signal });
      return "took the left door";
    });
    const lead = r.standing.lead({ ...r.scope, turn: "t1" }, r.lead, { tell: () => false } as unknown as AgentRunner, cause);
    expect(await words(r, "gm", "open a door", { cause, wait: true })).toEqual({ kind: "asked", by: "gm", words: "which door?" });
    const answer = await words(r, "gm", "the left", { cause, wait: true });
    expect(asked).toEqual({ kind: "asked", by: "author", words: "the left" });
    expect(answer).toMatchObject({ kind: "answered", by: "gm", words: "took the left door" });
    lead.end();
  });

  test("a wait into a window answers each woken member, and ends early on a member's question there", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const window = { window: "campfire", hear: ["character:c-12", "gm"] };
    expect(await words(r, window as never, "round one", { cause, wait: true })).toMatchObject({ kind: "window", window: "campfire", answers: [{ by: "character:c-12" }, { by: "gm" }] });
    r.scripts.set("gm", async (made) => {
      await r.standing.say({ scope: r.scope, cause, from: { key: "gm", agent: { id: made.handle, definition: "gm", key: "gm" } }, to: { window: "campfire", hear: ["author"] }, text: "who goes first?", attached: [], wait: true, wake: true, urgent: false, signal: new AbortController().signal });
      return "done";
    });
    const lead = r.standing.lead({ ...r.scope, turn: "t1" }, r.lead, { tell: () => false } as unknown as AgentRunner, cause);
    expect(await words(r, window as never, "round two", { cause, wait: true })).toEqual({ kind: "asked", by: "gm", words: "who goes first?", window: "campfire" });
    lead.end();
  });

  for (const clock of ["still", "moving"] as const) {
    test(`a wait into a window holds every member it finds, however long a name takes to find and however soon another answers (a ${clock} clock)`, async () => {
      const gate = deferred<void>();
      // The moving clock is real time on purpose: a lookup and a stretch that each wait on timers, the stretch's the shorter.
      const sleep = (ms: number) => Bun.sleep(ms);
      const r = rig({ played: async (plays) => (plays !== "Mara" ? undefined : clock === "still" ? gate.promise : sleep(60)) });
      if (clock === "moving") r.scripts.set("gm", async () => (await sleep(30), "gm answers"));
      const cause = r.standing.cause(r.causeRun("run1", "t1"));
      const said = words(r, { window: "campfire", hear: ["gm", "character:Mara", "head"] } as never, "round one", { cause, wait: true });
      if (clock === "still") {
        // All that can run while the second member's name is being found runs: a member given the words then would be done by now.
        await settle();
        gate.resolve();
      }
      const got = await said;
      expect(got).toMatchObject({ kind: "window", window: "campfire" });
      expect(got.kind === "window" ? got.answers.map((one) => [one.by, one.words]) : []).toEqual([
        ["gm", "gm answers"],
        ["character:c-12", "character:c-12 answers"],
        ["head", "head answers"],
      ]);
    });
  }

  test("a window's member whose name finds nobody is given nothing and makes no session; the others are given the words and answer, and the speaker is told of it with the nearest names", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const got = await words(r, { window: "campfire", hear: ["gm", "character:Nobody", "head"] } as never, "round one", { cause, wait: true });
    expect(got).toEqual({
      kind: "window",
      window: "campfire",
      answers: [
        { by: "gm", stretch: "gm/s1", status: "done", words: "gm answers" },
        { by: "head", stretch: "head/s1", status: "done", words: "head answers" },
      ],
      nobody: [{ who: "character:Nobody", near: ["Mara"] }],
    });
    expect(r.inputs.map((input) => input.key)).toEqual(["gm", "head"]);
    expect([...r.records.keys()]).toEqual(["gm", "head"]);
    // Words not waited for are told of it too.
    expect(await words(r, { window: "campfire", hear: ["gm", "character:Nobody"] } as never, "round two", { cause })).toMatchObject({ kind: "given", nobody: [{ who: "character:Nobody", near: ["Mara"] }] });
  });

  test("words into a window whose every name finds nobody are answered with those names alone, and nobody is waited on", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const got = await words(r, { window: "campfire", hear: ["character:Nobody", "character:Ghost"] } as never, "round one", { cause, wait: true });
    expect(got).toEqual({ kind: "off", why: "no-session", nobody: [{ who: "character:Nobody", near: ["Mara"] }, { who: "character:Ghost" }] });
    expect(r.inputs).toEqual([]);
    expect(r.records.size).toBe(0);
  });

  /** Each of `names` found the first `found` times its definition is asked for, and gone after: found at its lookup, gone when given the words. */
  function goneAfter(found: Record<string, number>): (name: string) => boolean {
    const asked = new Map<string, number>();
    return (name) => {
      if (found[name] === undefined) return false;
      asked.set(name, (asked.get(name) ?? 0) + 1);
      return asked.get(name)! > found[name]!;
    };
  }

  test(
    "a wait reports every member lost between lookup and delivery without waiting",
    async () => {
      // `character:c-12` is asked for at its lookup twice (its name, then its target), the others once.
      const r = rig({ gone: goneAfter({ gm: 1, head: 1, character: 2 }) });
      const cause = r.standing.cause(r.causeRun("run1", "t1"));
      expect(await words(r, { window: "campfire", hear: ["gm", "character:c-12", "head"] } as never, "round one", { cause, wait: true })).toEqual({ kind: "off", why: "no-session", nobody: [{ who: "gm" }, { who: "character:c-12" }, { who: "head" }] });
      expect(r.inputs).toEqual([]);
    },
    1000,
  );

  test("a wait into a window with one member gone between its lookup and its words is answered by the others", async () => {
    const r = rig({ gone: goneAfter({ head: 1 }) });
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const got = await words(r, { window: "campfire", hear: ["gm", "character:c-12", "head"] } as never, "round one", { cause, wait: true });
    expect(got.kind === "window" ? got.answers.map((one) => one.by) : got).toEqual(["gm", "character:c-12"]);
    expect(got.nobody).toEqual([{ who: "head" }]);
    expect(r.inputs.map((input) => input.key)).toEqual(["gm", "character:c-12"]);
  });

  test("a passive delivery or a stored lead receives one item and is never a window producer", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const note = { window: "campfire", hear: ["head", "head"] };
    expect(await words(r, "head", "one", { cause, wake: false, wait: true })).toMatchObject({ kind: "given", became: "inbox" });
    expect(await words(r, "", "two", { to: note, cause, wake: false, wait: true })).toMatchObject({ kind: "given", became: "inbox" });
    expect(r.records.get("head")?.items.map((item) => item.text)).toEqual(["one", "two"]);
    expect(await words(r, "", "three", { to: { ...note, hear: ["author"] }, from: { helper: r.helper }, cause, wait: true })).toEqual({ kind: "window", window: "campfire", answers: [] });
    expect(r.inputs).toEqual([]);
  });

  test("a reverse question ends the wait without waking the same peer twice", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const ask = (key: string, other: string) => words(r, "", key, {
      cause, wait: true, from: { key, agent: { id: key, definition: key, key } }, to: { window: "fire", hear: [other] },
    });
    const seen: unknown[] = [];
    r.scripts.set("gm", async () => { seen.push(await ask("gm", "head")); return "one"; });
    r.scripts.set("head", async () => { seen.push(await ask("head", "gm")); return "two"; });
    await words(r, "gm", "begin", { cause, wait: true });
    await settle();
    expect(seen).toContainEqual({ kind: "asked", by: "head", words: "head", window: "fire" });
    expect(seen).toContainEqual({ kind: "window", window: "fire", answers: [] });
    expect(r.records.get("gm")?.items.filter((item) => item.answer)).toMatchObject([{ text: "two", wake: false }]);
    expect(r.inputs.map((input) => input.key)).toEqual(["gm", "head"]);
  });

  test("a rejected reverse delivery cannot become another admission or a later window listen", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    r.sessionRecords.interruptParkedSay = async (_user, _chat, match) => {
      if (match.target === "head") match.rejected?.();
      return [];
    };
    expect(await words(r, "head", "A", { cause, wait: true })).toMatchObject({ kind: "off" });
    const sent = await words(r, "", "B", {
      cause, wait: true, to: { window: "fire", hear: ["gm", "head"] },
    });
    expect(sent).toMatchObject({ kind: "window", answers: [{ by: "gm" }], nobody: [{ who: "head" }] });
    expect(r.inputs.map(input => input.key)).toEqual(["gm"]);
    const who = { key: "head", agent: { id: "h", definition: "head", key: "head" } };
    expect(await r.standing.listen({ scope: r.scope, who, windows: ["fire"], signal: new AbortController().signal })).toEqual([]);
  });

  test("a denied delivery drops only that peer before it takes a wake", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const sent = await words(r, "", "one", {
      cause, wait: true, to: { window: "fire", hear: ["gm", "head", "gm"] },
      authorize: async ({ key }) => key === "gm",
    });
    expect(sent).toMatchObject({ kind: "window", answers: [{ by: "gm" }], nobody: [{ who: "head" }] });
    expect(r.inputs.map((input) => input.key)).toEqual(["gm"]);
  });

  test("words to be waited on that cannot be given are taken back: the speaker gets the error, nothing is left waiting, and each session is at rest and answers later words", async () => {
    let failing = true;
    const r = rig({
      played: async (plays) => {
        if (failing && plays === "Ghost") throw new Error("Fixture: the host cannot look names up.");
      },
      giving: (key) => {
        if (failing && key === "head") throw new Error("Fixture: the store cannot keep words.");
      },
    });
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    // A lookup that throws, into a window; words to one session that cannot be kept; into a window, one member's words that cannot be kept.
    await expect(words(r, { window: "campfire", hear: ["gm", "character:Ghost"] } as never, "round one", { cause, wait: true })).rejects.toThrow("Fixture: the host cannot look names up.");
    await expect(words(r, "head", "a word", { cause, wait: true })).rejects.toThrow("Fixture: the store cannot keep words.");
    await expect(words(r, { window: "campfire", hear: ["gm", "head"] } as never, "round two", { cause, wait: true })).rejects.toThrow("Fixture: the store cannot keep words.");
    await settle();
    // Nobody is waited on: the sessions are at rest, and were let go.
    expect((await r.standing.views(USER, CHAT)).map((view) => [view.key, view.live ?? false, view.state]).sort()).toEqual([
      ["gm", false, "idle"],
      ["head", false, "idle"],
    ]);
    failing = false;
    expect(await words(r, "head", "a word again", { cause, wait: true })).toMatchObject({ kind: "answered", by: "head", words: "head answers" });
    const got = await words(r, { window: "campfire", hear: ["gm", "head"] } as never, "round three", { cause, wait: true });
    expect(got.kind === "window" ? got.answers.map((one) => one.by) : got).toEqual(["gm", "head"]);
  });

  test("listen: with from, with neither while a stretch it woke works, and with until", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const first = deferred<void>();
    const last = deferred<string>();
    r.scripts.set("gm", async (made) => {
      const say = (text: string) => r.standing.say({ scope: r.scope, cause, from: { key: "gm", agent: { id: made.handle, definition: "gm", key: "gm" } }, to: "author", text, attached: [], wait: false, wake: true, urgent: false, signal: new AbortController().signal });
      await say("halfway");
      await first.promise;
      await say("almost");
      return await last.promise;
    });
    const lead = r.standing.lead({ ...r.scope, turn: "t1" }, r.lead, { tell: () => false } as unknown as AgentRunner, cause);
    await words(r, "gm", "go", { cause });
    await settle();
    const listen = (more: object) => r.standing.listen({ scope: r.scope, who: { key: "author", agent: r.lead }, signal: new AbortController().signal, ...more });
    expect((await listen({ from: ["gm"] })).map((one) => one.text)).toEqual(["halfway"]);
    // Nothing waits, and the stretch its words woke works: it waits for the next words.
    const next = listen({});
    first.resolve();
    expect((await next).map((one) => one.text)).toEqual(["almost"]);
    const until = listen({ until: ["gm"] });
    last.resolve("finished");
    expect((await until).map((one) => one.text)).toEqual(["finished"]);
    // Nothing waits and nothing it woke works: at once, empty.
    expect(await listen({})).toEqual([]);
    expect(r.ofKind("heard").filter((one) => one.event.taken === "listen")).toHaveLength(3);
    lead.end();
  });

  test("a cause is settled only after the stretch of a session its sessions woke", async () => {
    const r = rig();
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    const hold = deferred<string>();
    r.scripts.set("gm", async (made) => {
      await r.standing.say({ scope: r.scope, from: { key: "gm", agent: { id: made.handle, definition: "gm", key: "gm" } }, to: "character:c-12", text: "you're up", attached: [], wait: false, wake: true, urgent: false, signal: new AbortController().signal });
      return "passed it on";
    });
    r.scripts.set("character:c-12", async () => await hold.promise);
    await words(r, "gm", "go", { cause });
    let settled = false;
    void cause.settled().then(() => (settled = true));
    await settle();
    expect(settled).toBe(false);
    hold.resolve("did it");
    await settle();
    expect(settled).toBe(true);
    expect(r.inputs.map((input) => input.woke?.from)).toMatchObject([{ key: "author" }, { key: "gm" }]);
  });

  test("stop, turnLeft, pause and let go", async () => {
    const r = rig();
    const run = r.causeRun("run1", "t1");
    const cause = r.standing.cause(run);
    const hold = deferred<string>();
    r.scripts.set("gm", async () => await hold.promise);
    await words(r, "gm", "go", { cause });
    await settle();
    expect(r.standing.pause(USER, CHAT, "gm")).toBe(true);
    // At work once, under the run of its own it is run by, and not under the run whose words woke it.
    const own = r.ofKind("stretch_began")[0]!.run;
    expect(r.standing.atWork(own)).toMatchObject([{ key: "gm", agent: "gm", state: "paused" }]);
    expect(r.standing.atWork("run1")).toEqual([]);
    expect(r.holds.of("run1").agent?.({ id: "gm", definition: "gm", key: "gm" }, run.scope)?.held).toBe(true);
    expect(r.standing.letGo(USER, CHAT, "gm")).toBe(true);
    expect(r.standing.atWork(own)).toMatchObject([{ state: "working" }]);
    expect(await r.standing.stop(USER, CHAT, "gm")).toBe(true);
    hold.resolve("cut short");
    await cause.settled();
    expect(r.records.get("gm")!.kept[0]!.status).toBe("stopped");
    expect(await r.standing.stop(USER, CHAT, "gm")).toBe(false);
    // A turn that left the path stops what it caused; its words stay.
    const second = deferred<string>();
    r.scripts.set("gm", async () => await second.promise);
    await words(r, "gm", "again", { cause });
    await settle();
    await r.standing.turnLeft(r.scope);
    second.resolve("x");
    await cause.settled();
    expect(r.records.get("gm")!.kept[1]!.status).toBe("stopped");
    expect(r.records.get("gm")!.items.map((item) => item.text)).toEqual(["go", "again"]);
  });

  test("a stretch whose agent's work had ended whole when a stop reached it, before its record was written, is recorded as its work ended", async () => {
    let stopped: boolean | undefined;
    const r = rig({
      // The owner's stop lands once the work has ended, before the stretch goes on to its record.
      ended: (key) => {
        // The stop reaches the stretch at once; its answer settles after.
        void r.standing.stop(USER, CHAT, key).then((answer) => {
          stopped = answer;
        });
      },
    });
    expect(await r.standing.tell(USER, CHAT, "gm", "go", {})).toBe("woken");
    await settle();
    expect(stopped).toBe(true);
    expect(r.records.get("gm")!.kept.map((one) => one.status)).toEqual(["done"]);
  });

  test("the owner's words: a run of their own to an idle session, a window, and a lead between its runs", async () => {
    const r = rig();
    expect(await r.standing.tell(USER, CHAT, (await r.standing.ownerKey(USER, CHAT, "@character:Mara"))!, "look up", {})).toBe("woken");
    await settle();
    expect(r.inputs[0]).toMatchObject({ key: "character:c-12", plays: { id: "c-12", name: "Mara" } });
    expect(r.inputs[0]!.woke).toBeUndefined();
    const kinds = r.events.filter((record) => r.owners.has(record.run)).map((record) => record.event.kind);
    expect(kinds[0]).toBe("run_started");
    expect(kinds[1]).toBe("spoke");
    expect(kinds).toContain("stretch_began");
    expect(kinds.at(-1)).toBe("run_ended");
    expect(r.ofKind("run_ended")[0]!.event.outcome).toMatchObject({ status: "no-reply", released: false });
    expect(r.ended).toHaveLength(1);
    expect(await r.standing.tell(USER, CHAT, "character:c-12", "a thought", { wake: false })).toBe("inbox");
    expect(r.host.at(-1)![0]).toMatchObject({ kind: "spoke", from: "owner", wake: false });
    expect(await r.standing.tellWindow(USER, CHAT, "campfire", "turn", ["gm"], "quiet now")).toBe("window");
    expect(r.host.at(-1)!.map((event) => event.kind)).toEqual(["spoke", "window_changed"]);
    expect(await r.standing.ownerKey(USER, CHAT, "@nobody")).toBeUndefined();
    // Words to the lead while no run of it works wait for its next run on its line.
    expect(await r.standing.tell(USER, CHAT, "author", "remember the boat")).toBe("inbox");
    const cause = r.standing.cause(r.causeRun("run2", "t1"));
    const lead = r.standing.lead({ ...r.scope, turn: "t1" }, r.lead, { tell: () => false } as unknown as AgentRunner, cause);
    expect((await lead.waiting()).map((heard) => heard.text)).toEqual(["remember the boat"]);
    expect(await lead.waiting()).toEqual([]);
    lead.end();
  });

  test("a piece whose run is made after the run that binds it was stopped, while that run is open, ends stopped before its agent works", async () => {
    const r = rig({ bound: () => ({ run: "run1", limits: new Budget("turn", {}), stopped: () => true, timeUp: () => undefined }) });
    let worked = false;
    r.scripts.set("gm", async () => {
      worked = true;
      return "never said";
    });
    expect(await r.standing.tell(USER, CHAT, "gm", "go", {})).toBe("woken");
    await settle();
    expect(worked).toBe(false);
    expect(r.records.get("gm")!.kept.map((one) => one.status)).toEqual(["stopped"]);
  });

  test("a piece whose run is made after the time of the run that binds it ran out, while that run is open, ends at that limit before its agent's first request", async () => {
    const hit: LimitHit = { limit: "time", per: "turn", max: 60_000, value: 60_000 };
    const r = rig({ bound: () => ({ run: "run1", limits: new Budget("turn", {}), stopped: () => false, timeUp: () => hit }) });
    let worked = false;
    r.scripts.set("gm", async () => {
      worked = true;
      return "never said";
    });
    expect(await r.standing.tell(USER, CHAT, "gm", "go", {})).toBe("woken");
    await settle();
    expect(worked).toBe(false);
    expect(r.records.get("gm")!.kept.map((one) => one.status)).toEqual(["limit"]);
  });

  test("routing: a standing definition by what it plays; none for the caller's own key or a name nobody knows", async () => {
    const r = rig();
    const character: AgentRef = { id: "c", definition: "character", key: "character:c-12" };
    expect(await r.standing.route(r.scope, "character", "Mara", r.lead)).toEqual({ key: "character:c-12", plays: { id: "c-12", name: "Mara" } });
    expect(await r.standing.route(r.scope, "character", "c-12", character)).toBeUndefined();
    expect(await r.standing.route(r.scope, "character", "Nobody", r.lead)).toBeUndefined();
    expect(await r.standing.route(r.scope, "scout", undefined, r.lead)).toBeUndefined();
    expect(await r.standing.route(r.scope, "gm", undefined, r.helper)).toEqual({ key: "gm" });
  });

  test("a session kept under a definition's old name goes on there, reached by the old name and the new, and its stretch runs the new definition; with none kept, the new name's key", async () => {
    const r = rig({ moved: { definitions: { keeper: "warden" } } });
    keptUnder(r, "keeper");
    expect(await r.standing.resolve(r.scope, "warden", undefined)).toEqual({ key: "keeper" });
    expect(await r.standing.resolve(r.scope, "keeper", undefined)).toEqual({ key: "keeper" });
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    expect(await words(r, "keeper", "Fixture words: the lamp?", { cause, wait: true })).toMatchObject({ kind: "answered", by: "keeper", status: "done" });
    expect(r.inputs.map((input) => [input.key, input.definition])).toEqual([["keeper", "warden"]]);
    // Nothing kept under either name: the session is the new name's.
    const fresh = rig({ moved: { definitions: { keeper: "warden" } } });
    expect(await fresh.standing.resolve(fresh.scope, "keeper", undefined)).toEqual({ key: "warden" });
  });

  test("a window's member written by a name that moved reaches the session kept under the old name, whichever name the window gives; with none kept, the new name's", async () => {
    const heard = async (hear: string, kept: boolean) => {
      const r = rig({ moved: { definitions: { keeper: "warden" } } });
      if (kept) keptUnder(r, "keeper");
      const cause = r.standing.cause(r.causeRun("run1", "t1"));
      const got = await words(r, { window: "lamp", hear: [hear] } as never, "Fixture words: the lamp?", { cause, wait: true });
      return [got.kind === "window" ? got.answers.map((one) => one.by) : got, r.inputs.map((input) => [input.key, input.definition])];
    };
    expect(await heard("warden", true)).toEqual([["keeper"], [["keeper", "warden"]]]);
    expect(await heard("keeper", true)).toEqual([["keeper"], [["keeper", "warden"]]]);
    expect(await heard("keeper", false)).toEqual([["warden"], [["warden", "warden"]]]);
  });

  test("a session kept under a name that moved twice goes on there, reached by every name of it, and its stretch runs the last name's definition", async () => {
    const r = rig({ moved: { definitions: { keeper: "warden", warden: "beacon" } } });
    keptUnder(r, "keeper");
    for (const asked of ["beacon", "warden", "keeper"]) expect(await r.standing.resolve(r.scope, asked, undefined)).toEqual({ key: "keeper" });
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    expect(await words(r, { window: "lamp", hear: ["beacon"] } as never, "Fixture words: the lamp?", { cause, wait: true })).toMatchObject({ kind: "window", answers: [{ by: "keeper" }] });
    expect(r.inputs.map((input) => [input.key, input.definition])).toEqual([["keeper", "beacon"]]);
  });

  test("a session kept under a definition's old name is listed by the definition it runs as, under the key it is kept by", async () => {
    const r = rig({ moved: { definitions: { keeper: "warden" } } });
    keptUnder(r, "keeper");
    const cause = r.standing.cause(r.causeRun("run1", "t1"));
    expect(await words(r, "warden", "Fixture words: the lamp?", { cause, wait: true })).toMatchObject({ kind: "answered", by: "keeper", status: "done" });
    expect((await r.standing.views(USER, CHAT)).map((view) => [view.key, view.definition])).toEqual([["keeper", "warden"]]);
  });

  test("a session kept under a definition's old name whose database cannot be opened is told as the definition it runs as, under the key it is kept by", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rph-standing-"));
    try {
      const file = join(dir, "st-keeper", "rph.sqlite");
      const failure = await failedHold(file);
      const r = rig({ moved: { definitions: { keeper: "warden" } } });
      r.records.set(
        "keeper",
        new FakeRecord("keeper", "st-keeper", undefined, () => {
          throw failure;
        }),
      );
      const cause = r.standing.cause(r.causeRun("run1", "t1"));
      expect(await words(r, "warden", "Fixture words: the lamp?", { cause })).toMatchObject({ kind: "given", became: "woken" });
      await settle();
      expect(r.ofKind("stretch_began")).toEqual([]);
      expect(r.ofKind("session").map((one) => [one.agent?.id, one.agent?.definition, one.event])).toEqual([["keeper", "warden", { kind: "session", session: "st-keeper", change: "unkept", key: "keeper", turn: "t1", code: "seat_unopened", path: file, cause: "Fixture: the disk is gone." }]]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
