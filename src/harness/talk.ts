// A talk with an agent (§13.4; build 2's design, §2 "talk"; build 3's Assistant): the user writes to
// an agent outside any turn, and its answer streams to the host's sink as it is written, its thinking
// with it. A thread is a talk session of its own (`scope.session`, which the host picks), of a chat or
// of no chat (kept at the user's level as a job of no chat is), with a database of its own on pi
// durable: each agent talked to in it has one conversation there, which keeps its work from one
// message to the next and through a restart. A talk is there only where the host gives each root
// session a database, since nothing else would keep a thread.
//
// Each message that finds the thread's agent idle is a run of its own (`what: "talk"` in the live
// view, `run_started` with `run: "talk"` in the trace), made as a job's run is, with the user's limits
// on a job's run and the jobs' day; but it is no job: no job's hooks run for it, its agent has no
// brief (what its definition gives it is its fixed context, the user's messages are its work), and
// its session stays open after it. A message to a thread whose agent is at work goes into that work
// as `talk.whileBusy` says, a steer at its next call or a follow-up once it would end, and its answer
// is part of the answer the run's own sink is given; one the work ended before taking is a run of its
// own after, its answer to that message's sink.
//
// The harness keeps a record of each thread in the host's store (who it talks with, when it opened and
// was last at work, whether it is closed, its first line), so the user's threads are listed without
// opening any thread's database. A thread is read from the work its database keeps, not from its
// session's lines: the work holds the thinking, each call's arguments whole and how each message
// given at work joined it, which the lines do not.
import type { CarryProgress, AgentRef, Harness, JsonObject, JsonValue, ReplySink, RunScope, StorePort, TalkEntry, TalksApi, TalkView, Usage, UserScope } from "../contract";
import { backfillTalk, beginTalk, interruptedHead, pauseTakeover, noteRun, TalkIndex, talkPosition, talkReads, type TalkWriter } from "../durable/talk-index";
import { interruptedTrace, parkRun } from "../durable/trace-index";
import { capacity, charge, position, source, type ReadHost } from "../durable/read-index";
import { stockControls } from "./stock-controls";
import { terminalPort } from "./controls/talk";
import type { StockReads, TalkProducer } from "./stock-reads";
import { type Seat, unclaimedAnswer } from "../durable/seat";
import { failedOpen, type HeldSeat, type Seats } from "../durable/seats";
import { seatFailureWords, unkeptOf } from "../durable/unkept";
import type { Uncarried } from "../durable/carry";
import { errorWords } from "../model/words";
import { addUsage, emptyUsage, RunTrace } from "../loop";
import { CUT_RESULTS, entriesOf, INPUT, ownInput, PASSED, passedOf, QUEUED, resultOf, VIEW } from "../durable/view";
import { loadGuidance } from "../files";
import { type JobCore, prepareJob } from "../jobs/run";
import type { AgentOutcome } from "../loop";
import type { RuleMemory } from "../files/api";
import type { Joins } from "../loop/types";
import { standingClosingOf } from "../sessions/api";
import type { OpeningMark } from "./opening";
import { readSettings } from "./settings";
import { lines } from "./means";
import { userMessage } from "./prompt";
import { chatSegment, idOfSegment, keySegment } from "../keys";
import { type EntryRecord, UserEntry } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";

export interface TalksDeps {
  stock?: StockReads;
  index?: { writer: TalkWriter; host: ReadHost; live: Parameters<typeof talkReads>[1] };
  /** What a job's run is made with: a talk's is made the same way. */
  core: JobCore;
  seats: Seats;
  /** The connections read again before a run begins, as before a turn. */
  starting(user: string): Promise<unknown>;
}

type TalkOptions = Parameters<NonNullable<Harness["talk"]>>[5];

interface Recovery {
  run: string;
  conversation: number;
  current(): boolean;
  pin?: NonNullable<Awaited<ReturnType<Seat["pendingTalk"]>>> & { latest?: string };
}

/** A thread at work, its delivery gate and its stop. */
interface Thread {
  recovery?: Recovery;
  producer?: TalkProducer;
  tell?(text: string, as: Joins): boolean;
  /** Settles once every message given to its agent at work is stored, so a crash after cannot lose it. */
  stored?(): Promise<void>;
  /** Settles once its agent is made, or once it could not be. */
  made: Promise<void>;
  done: Promise<void>;
  /** The original admission, through the producer's final catalog write and release. */
  settled: Promise<void>;
  /** Stops its run: the host's signal for the message that began it, or `TalksApi.stop`. */
  stop: AbortController;
  /** The run going on now (`RunView.run`). */
  run?: string;
  /** The sink of the newest message given to its agent at work: a run its work ended before taking is answered there. */
  late?: ReplySink;
  /** RPH stopped in order: its run is left where it stands, parked in its database, and its message told `closed`. Set while its seat is held. */
  leave?(parks: Map<Seat, Promise<void>[]>): Promise<void>;
  /** The admitted run's final record and the close that keeps its writer until publication. */
  publish?(): Promise<void>;
  leaving?: Promise<void>;
  /** It was left so: nothing more of it runs here. */
  left?: boolean;
  /** Its agent's conversation on the thread's seat, once known: what a stop of a run a close left keeps to be ended. */
  conversation?: number;
  /** The newest run of it begun here, kept after it ends: the run a close left, which a stop then names. */
  begun?: string;
  stopped?: string;
}

/** What the store keeps of a thread. */
type TalkRecord = {
  agent: string;
  /** Every agent talked with in it, the first first: each has its conversation there. */
  agents: string[];
  opened: number;
  last: number;
  state: "open" | "closed";
  first: string;
  /** Last sequence published during shutdown, after the Pi writer had closed. */
  parked?: { run: string; through: number };
  /** What its rules remembered after its last message (a `RuleMemory`, as the store keeps it): each message is a turn of the thread to them, so `repeat: once per session` and `after N turns` hold across its messages. */
  rules?: JsonObject;
  /** What each agent's opening block was made from at the last message a request of it carried (an `OpeningMark` by the agent, as the store keeps it): the next message's run tells the agent when that changed. */
  openings?: Record<string, JsonObject>;
};

/** Where the store keeps the user's threads, by chat (`_` for those of no chat). */
const RECORDS = "talks";

/** A thread's record's key: its chat (`_` for none) and its session, each a key segment (`keySegment`), so a host's ids of any shape make a key its store takes. */
export function recordKey(scope: RunScope): string {
  return `${RECORDS}/${chatSegment(scope.chat)}/${keySegment(scope.session)}`;
}

/** Takes the records of the chat's threads of `sessions` out of the host's store (a forget of them): their words go with them. With `plan`, only counts them. Answers how many it takes or would take. */
export async function forgetTalks(store: StorePort, user: string, chat: string, sessions: ReadonlySet<string>, plan: boolean): Promise<number> {
  let count = 0;
  for (const session of sessions) {
    const key = recordKey({ user, chat, session });
    if ((await store.get({ user }, key)) === undefined) continue;
    count += 1;
    if (!plan) await store.delete({ user }, key);
  }
  return count;
}

/** Where a thread is: its user, its chat (none for a thread of no chat) and its session. */
function threadKey(scope: RunScope): string {
  return JSON.stringify([scope.user, scope.chat ?? null, scope.session]);
}

/** A thread's record as the store keeps it; undefined where there is none, or what is there is not one. */
export function recordOf(value: JsonValue | undefined, strict = false): TalkRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { agent, agents, opened, last, state, first, rules, openings } = value;
  if (typeof agent !== "string" || !Array.isArray(agents) || typeof opened !== "number" || typeof last !== "number" || (state !== "open" && state !== "closed") || typeof first !== "string") return undefined;
  if (strict && (agent !== agents[0] || !agents.every(one => typeof one === "string" && one.length))) return;
  // Its rules' memory is written only by the rules' own `memory()`: taken as it was written, where it is there.
  const memory = typeof rules === "object" && rules !== null && !Array.isArray(rules) && typeof rules["turns"] === "number" ? rules : undefined;
  // Its agents' openings, each kept whole as its run made it: those that hold a snapshot.
  const marks = typeof openings === "object" && openings !== null && !Array.isArray(openings) ? Object.fromEntries(Object.entries(openings).flatMap(([name, mark]) => (isMark(mark) ? [[name, mark] as const] : []))) : undefined;
  const tail = value["parked"];
  const parked = tail && typeof tail === "object" && !Array.isArray(tail) && typeof tail["run"] === "string" &&
    typeof tail["through"] === "number" && Number.isSafeInteger(tail["through"]) && tail["through"] > 0
    ? { run: tail["run"], through: tail["through"] } : undefined;
  return { agent, ...(parked ? { parked } : {}), agents: agents.filter((one): one is string => typeof one === "string"), opened, last, state, first, ...(memory !== undefined ? { rules: memory } : {}), ...(marks !== undefined ? { openings: marks } : {}) };
}

/** Whether what a thread's record keeps of an agent's opening is one a run can compare with: a snapshot of parts, and the skills' index where it held one. */
function isMark(value: JsonValue | undefined): value is JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { snapshot, skills } = value;
  return typeof snapshot === "object" && snapshot !== null && !Array.isArray(snapshot) && Array.isArray(snapshot["parts"]) && (skills === undefined || typeof skills === "string");
}

/** A thread's scope from its user, its chat and its session. */
function threadScope(user: string, chat: string | undefined, session: string): RunScope {
  return chat !== undefined ? { user, chat, session } : { user, session };
}

/** The first line of a message, as a list of threads shows it. */
export function firstLine(message: string): string {
  return message.trimStart().split("\n", 1)[0]?.trimEnd() ?? "";
}

/** The talks of the harness, by thread. */
export class Talks {
  readonly #d: TalksDeps;
  readonly #threads = new Map<string, Thread>();
  /** Order arrivals before any asynchronous store or settings read, without serializing replies. */
  readonly #admissions = new Map<string, Promise<void>>();
  readonly #recovering = new Map<string, symbol>();
  #closing = false;
  /** The threads RPH's close left, by their keys: a stop of one during the close is kept for the next open. */
  readonly #leftThreads = new Map<string, Thread>();
  readonly #running = new Set<Promise<void>>();

  constructor(deps: TalksDeps) {
    this.#d = deps;
    if (deps.stock) stockControls(deps.core.hub)?.registerTalk({
      thread: scope => this.#threads.get(threadKey(scope)),
      idle: scope => !this.#closing && !this.#admissions.has(threadKey(scope)) && !this.#threads.has(threadKey(scope)),
      name: talkKey,
    });
    deps.seats.parkedThrough = async ({ scope, run }) => {
      const parked = (await this.#record(scope))?.parked;
      return parked?.run === run ? parked.through : 0;
    };
    deps.seats.endTalk = (about, dead, status, seq) => {
      const { env, hub } = deps.core;
      const usage = emptyUsage();
      for (const call of dead?.calls ?? []) addUsage(usage, call.usage);
      hub.tee(terminalPort(env.trace, deps.seats), about.scope).event({ run: about.run, scope: about.scope, agent: about.agent, seq, at: env.clock.now(),
        event: { kind: "run_ended", outcome: { status, released: false, usage } } });
    };
    if (deps.stock) Object.assign(this.api, deps.stock.talks((scope, run, generation) => {
      const thread = this.#threads.get(threadKey(scope));
      if (!thread && deps.stock?.parked(scope, run, generation)) return "parked";
      if (thread?.run !== run || !thread.producer || thread.left || thread.producer.scope.generation !== generation ||
          source(scope) !== source(thread.producer.scope)) return "unknown";
      try { thread.producer.check(); return "active"; } catch { return "unknown"; }
    }, deps.core.sessions));
    else if (deps.index) Object.assign(this.api, talkReads(deps.index.host, deps.index.live, true));
    const stock = deps.stock;
    if (stock || deps.index) this.api.backfill = async (scope, signal) => {
      const key = threadKey(scope);
      if (this.#closing || this.#threads.has(key) || this.#admissions.has(key)) return "unavailable";
      const batch = Promise.withResolvers<void>();
      this.#admissions.set(key, batch.promise);
      try {
        const select: Parameters<StockReads["backfill"]>[2] = async limits => {
          const raw = await deps.core.env.store.get({ user: scope.user }, recordKey(scope));
          if (charge(raw, capacity(limits), signal) < 0) throw new RangeError("talk-budget");
          const record = recordOf(raw, true);
          if (!record) return;
          if (record.agents.length > limits.scan) throw new RangeError("talk-budget");
          return (seat, owner, writer) => backfillTalk(seat, scope, owner, this.#view(scope, record), record.agents,
            writer, talkEntries, agent => talkKey(scope, agent), signal);
        };
        if (stock) return await stock.backfill(scope, signal, select);
        if (signal?.aborted) return "cancelled";
        const { writer, host } = deps.index!;
        const held = await host.hold(scope);
        try {
          if (!writer.writable(scope, held.seat)) return "forbidden";
          const project = await select(writer.limits(scope));
          const head = await project?.(held.seat, scope.grant.digest, writer);
          return head?.indexState === "preparing" ? "indexing" : head?.indexState ?? "unknown";
        } finally { await held.letGo(); }
      } catch (error) {
        return signal?.aborted ? "cancelled" : error instanceof RangeError ? "overloaded" :
          error instanceof Error && error.message === "forbidden" ? "forbidden" : "unavailable";
      } finally {
        if (this.#admissions.get(key) === batch.promise) this.#admissions.delete(key);
        batch.resolve();
      }
    };
  }

  /** How many threads have a run going on. */
  get size(): number {
    return this.#threads.size;
  }

  /**
   * The user's message to `agent` in the thread `scope.session`: a run of the thread, its answer to
   * `sink`; or, where the thread's agent is at work, a message into that work as `talk.whileBusy`
   * says, settled once it is stored.
   */
  async talk(scope: RunScope, agent: string, message: string, sink: ReplySink, signal?: AbortSignal, options?: TalkOptions): Promise<void> {
    if (this.#d.seats.readOnly) {
      sink.error({ code: "closed", agent });
      return;
    }
    if (this.#d.stock) {
      const { user, chat, session, turn } = scope;
      if (chat === undefined && turn !== undefined) throw new Error("forbidden");
      scope = chat === undefined ? { user, session } : { user, chat, session, ...(turn !== undefined && { turn }) };
      options = options && { ...options };
    }
    const key = threadKey(scope);
    const before = this.#admissions.get(key);
    const next = Promise.withResolvers<void>();
    this.#admissions.set(key, next.promise);
    const admitted = () => {
      if (this.#admissions.get(key) === next.promise) this.#admissions.delete(key);
      next.resolve();
    };
    const execute = async (producer?: TalkProducer) => {
      if (before !== undefined) await before;
      producer?.check();
      const { run } = await this.#admit(key, scope, agent, message, sink, next.promise, signal, options, producer);
      if (!producer) admitted();
      if (!run) return;
      try {
        await run;
      } finally {
        this.#running.delete(run);
        if (!producer) await this.#worked(scope);
      }
      if (producer && !this.#closing) await this.#worked(scope, producer);
    };
    const stock = this.#d.stock;
    try {
      if (stock) await stock.produce(scope, agent, message, options?.purpose, execute);
      else await execute();
    } finally {
      if (before) await before;
      admitted();
    }
  }

  async #admit(key: string, scope: RunScope, agent: string, message: string | Recovery, sink: ReplySink, settled: Promise<void>, signal?: AbortSignal, options?: TalkOptions, producer?: TalkProducer): Promise<{ run?: Promise<void> }> {
    if (typeof message === "string" && !this.#closing && !producer) await this.#written(scope, agent, message);
    for (;;) {
      if (this.#closing) {
        sink.error({ code: "closed", agent });
        return {};
      }
      const thread = this.#threads.get(key);
      if (thread === undefined) break;
      if (typeof message !== "string") return {};
      // A separate enrolled run cannot steer or continue an earlier grant.
      if (producer) {
        await thread.done;
        producer.check();
        continue;
      }
      await thread.made;
      if (!this.#closing && this.#threads.get(key) === thread && thread.tell !== undefined) {
        const as = (await this.#settings(scope)).talk.whileBusy;
        // Its work may have ended while the settings were read: it then takes no message.
        if (!this.#closing && this.#threads.get(key) === thread && thread.tell?.(message, as) === true) {
          thread.late = sink;
          await thread.stored!();
          options?.stored?.();
          return {};
        }
      }
      // Its work ended between: the message is a run of its own once that run is done.
      await thread.done;
    }
    const made = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const stop = new AbortController();
    if (signal !== undefined) {
      if (signal.aborted) stop.abort(signal.reason);
      else signal.addEventListener("abort", () => stop.abort(signal.reason), { once: true });
    }
    const thread: Thread = { producer, recovery: typeof message === "string" ? undefined : message, made: made.promise, done: done.promise, settled, stop };
    this.#threads.set(key, thread);
    const run = this.#run(scope, agent, message, sink, thread, made.resolve, options).finally(() => {
      made.resolve();
      if (this.#threads.get(key) === thread) this.#threads.delete(key);
      done.resolve();
    });
    this.#running.add(run);
    return { run };
  }

  /** The user's settings as the thread reads them: its chat's levels, or the shipped and global ones for a thread of no chat. */
  #settings(scope: RunScope | UserScope) {
    const { env } = this.#d.core;
    return readSettings(loadGuidance(env.files, scope as RunScope), env, scope);
  }

  /** The thread's record, written as a message comes: made with its first, opened again where it was closed. */
  async #written(scope: RunScope, agent: string, message: string, producer?: TalkProducer): Promise<boolean> {
    const { env } = this.#d.core;
    const now = env.clock.now();
    let existing = false, reopened = false;
    await env.store.update({ user: scope.user }, recordKey(scope), (current) => {
      producer?.check();
      const kept = recordOf(current);
      existing = kept !== undefined;
      if (producer && kept && kept.agents.length + Number(!kept.agents.includes(agent)) > producer.writer.limits(producer.scope).scan) throw new RangeError("talk-budget");
      if (kept === undefined) return { agent, agents: [agent], opened: now, last: now, state: "open", first: firstLine(message) } satisfies TalkRecord;
      reopened = kept.state === "closed";
      return { ...kept, agents: kept.agents.includes(agent) ? kept.agents : [...kept.agents, agent], last: now, state: "open" } satisfies TalkRecord;
    });
    if (reopened && scope.chat !== undefined) {
      producer?.check();
      // Its session's closing by the owner is taken back, as his Reopen takes it back.
      await this.#d.core.sessions.reopenSession({ user: scope.user, chat: scope.chat, session: scope.session });
    }
    return existing;
  }

  /** The thread was at work: its record says when it last was. */
  async #worked(scope: RunScope, producer?: TalkProducer): Promise<void> {
    const now = this.#d.core.env.clock.now();
    await this.#d.core.env.store.update({ user: scope.user }, recordKey(scope), (current) => {
      producer?.check();
      const kept = recordOf(current);
      return kept !== undefined ? { ...kept, last: now } : current;
    });
    await this.#refreshHead(scope, producer);
    await producer?.mirror();
  }

  async #refreshHead(scope: RunScope, producer?: TalkProducer) {
    const writer = producer?.writer ?? this.#d.index?.writer;
    if (!writer || this.#closing || this.#d.seats.readOnly) return;
    const bound = writer.scope(scope);
    const held = producer ? undefined : await this.#d.index!.host.hold(bound);
    try {
      const seat = producer?.seat() ?? held!.seat;
      const record = await this.#record(scope);
      if (!record || this.#closing) return;
      await seat.harness.commit(async tx => {
        if (seat.readOnly || !writer.writable(bound, seat)) throw new Error("talk-authority");
        await beginTalk(tx, bound, this.#view(scope, record), writer.limits(bound), undefined, record.agents);
        producer?.check();
      }, seat.own);
    } finally { held?.release(); }
  }

  async #run(scope: RunScope, agent: string, message: string | Recovery, sink: ReplySink, thread: Thread, made: () => void, options?: TalkOptions): Promise<void> {
    const { producer } = thread;
    const purpose = options?.purpose;
    const { core, seats } = this.#d;
    const { env } = core;
    await this.#d.starting(scope.user);
    const guidance = loadGuidance(env.files, scope);
    const settings = await readSettings(guidance, env, scope);
    let held: HeldSeat;
    // How far the carry of the chat's earlier databases was while the thread waited on it: its run has no record before it begins, so its first run tells it.
    const carried: CarryProgress[] = [];
    try {
      const unwatch = scope.chat !== undefined ? seats.watch(scope.user, scope.chat, (progress) => void carried.push(progress)) : () => undefined;
      held = await (producer ? producer.hold(settings.durable, thread.stop.signal)
        : seats.hold({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session }, settings.durable, "work")).finally(unwatch);
    } catch (error) {
      // A copy not made, a record behind or one pi durable would not move on: the talk fails in its line. Any other failure goes as it did.
      const notices = lines(await guidance.part("tool-notices").catch(() => undefined));
      const said = seatFailureWords(error, (name, fields) => notices?.line(name, fields));
      // Its session's database could not be opened, so no run of the talk began: one is told on its own trace, which began, said why and ended so.
      if (!producer && !thread.recovery && failedOpen(error) !== undefined) {
        const run = core.ids();
        const trace = new RunTrace(core.hub.tee(env.trace, scope, () => settings.liveBacklog), scope, run, env.clock);
        const as: AgentRef = { id: agent, definition: agent };
        trace.event(as, undefined, { kind: "run_started", run: "talk", lead: agent });
        trace.event(as, undefined, { kind: "session", session: scope.session, change: "unkept", ...(scope.turn !== undefined ? { turn: scope.turn } : {}), ...unkeptOf(error) });
        trace.event(as, undefined, { kind: "run_ended", outcome: { status: "failed", released: false, error: { code: "failed", detail: said ?? errorWords(error) }, usage: emptyUsage() } });
      }
      if (said === undefined) throw error;
      sink.error({ code: "failed", detail: said });
      return;
    }
    let finishIndex: (() => Promise<void>) | undefined;
    const park = async () => {
      const run = thread.run;
      await finishIndex?.();
      await seats.beforeClose?.(held.seat, scope);
      const writer = thread.producer?.writer ?? this.#d.index?.writer;
      if (writer && run) {
        const bound = writer.scope(scope, run);
        await held.seat.harness.commit(async tx => {
          if (!held.seat.readOnly && writer.writable(bound, held.seat)) await parkRun(tx, bound, run);
          else if (producer) throw new Error("talk-authority");
          producer?.check();
        }, held.seat.own);
        await producer?.mirror();
      }
      if (producer) {
        await thread.publish?.();
        producer.check();
      }
    };
    thread.leave = async parks => {
      thread.left = true;
      producer?.sealTrace();
      if (!producer) this.#leftThreads.set(threadKey(scope), thread);
      const pending = park();
      const peers = parks.get(held.seat) ?? [];
      if (producer) {
        peers.push(pending);
        parks.set(held.seat, peers);
      }
      try {
        await pending;
      } finally {
        // A chat can share its physical writer. Only wait for its other
        // checkpoints here, never for replies that need close to cancel Pi.
        if (peers.length > 1) await Promise.allSettled(peers);
        await held.close();
      }
    };
    try {
      const { seat } = held;
      // The talk's own steps on its seat run under the seat's own context: each is owed whole (its message stored before anything runs, what it owes read), and a stop of the thread stops its run, which the runner's signal ends.
      const context = seat.own;
      // Its agent's one conversation in the thread, its work as the conversation keeps it.
      producer?.check();
      const recovery = thread.recovery;
      const conversation = recovery ? await seat.find(talkKey(scope, agent), context) : await seat.conversation(talkKey(scope, agent), context);
      if (conversation === undefined || recovery && (conversation !== recovery.conversation || !recovery.current())) return;
      thread.conversation = conversation;
      let existing = false;
      if (producer) {
        try { await producer.claim(conversation, thread.stop.signal); }
        catch (error) {
          if (!thread.left) throw error;
          sink.error({ code: "closed", agent });
          return;
        }
        if (typeof message !== "string") throw new Error("talk-authority");
        existing = await this.#written(scope, agent, message, producer);
      }
      const writer = thread.producer?.writer ?? this.#d.index?.writer;
      if (writer) {
        const bound = writer.scope(scope);
        const record = await this.#record(scope);
        if (!record || seat.readOnly || !writer.writable(bound, seat)) throw new Error("talk-authority");
        if (recovery) {
          if (record.state !== "open" || !record.agents.includes(agent) || !seat.hasParkedRun(recovery.run)) return;
          const pin = await seat.harness.commit(async tx => {
            const head = await interruptedHead(tx, bound, conversation, agent, recovery.run);
            if (!head || !await interruptedTrace(tx, bound, recovery.run, agent, false) ||
                head.latestRun !== recovery.run && !await interruptedTrace(tx, bound, head.latestRun!, agent, true)) return;
            const input = await seat.pendingTalk(tx, conversation, scope, agent, recovery.run, writer.limits(bound).scan);
            if (!input || !recovery.current() || thread.stop.signal.aborted || thread.left) return;
            const failures = await seat.takeover(tx, conversation, bound.generation, input.phase);
            if (failures) {
              if (head.latestRun !== recovery.run) await parkRun(tx, bound, head.latestRun!);
              await pauseTakeover(tx, bound, recovery.run, failures);
              return;
            }
            return { ...input, latest: head.latestRun };
          }, context);
          if (!pin || !recovery.current() || thread.stop.signal.aborted || thread.left) return;
          recovery.pin = pin;
        }
        const { publish, follow } = recovery ? { publish: undefined, follow: true } : await seat.harness.commit(async tx => {
          if (seat.readOnly || !writer.writable(bound, seat)) throw new Error("talk-authority");
          const reopened = await beginTalk(tx, bound, this.#view(scope, record), writer.limits(bound), producer?.run,
            record.agents, producer && agent, producer && { writer: producer.owner, sessions: this.#d.core.sessions, existing });
          producer?.check();
          return reopened;
        }, context);
        publish?.();
        if (producer) {
          if (follow) for (const name of record.agents) {
            if (name === agent) continue;
            producer.check();
            const member = await seat.find(talkKey(scope, name), context);
            if (member !== undefined) await new TalkIndex(seat, bound, member, name, writer, talkEntries).follow()();
          }
          await producer.mirror();
        }
        if (follow) finishIndex = new TalkIndex(seat, bound, conversation, agent, writer, talkEntries).follow();
      }
      thread.stored = () => seat.queued(conversation, context, true);
      // The message is the thread's before anything runs: a stop, a failure or a crash before a run takes it leaves it there, read as unanswered, and the thread's next run takes it first.
      producer?.check();
      if (typeof message === "string") {
        await seat.give(conversation, userMessage(message, env.clock.now()), context);
        options?.stored?.();
      }
      if ((await guidance.definition(agent, { ways: ["talk"], ...(purpose !== undefined ? { purpose } : {}) })) === undefined) {
        sink.error({ code: "no-definition", agent });
        return;
      }
      // A run takes what the thread was given and no run took, this message first; then, for as long as one that got to work ends owing an answer (it ended, at its end or at a limit, before taking what was given to it meanwhile), another, answered where the newest of that was given. A run stopped, or failed, is not followed: what it left unanswered is read so, and the next message's run takes it.
      let answer: ReplySink | undefined = sink;
      // What the open of the chat's database could not carry of its earlier databases, told by this talk's first run where it was the first to ask.
      const untold = held.untold?.() ?? [];
      const goesOn = (): boolean => !thread.stop.signal.aborted && thread.left !== true;
      while (answer !== undefined && goesOn()) {
        const worked = await this.#once(scope, agent, answer, thread, seat, conversation, made, untold.splice(0), carried.splice(0), purpose);
        thread.recovery = undefined;
        answer = !producer && worked && goesOn() && (await seat.owed(conversation, context)) ? (thread.late ?? answer) : undefined;
        thread.late = undefined;
      }
    } finally {
      thread.leave = undefined;
      try {
        if (producer && thread.leaving) await thread.leaving;
        else if (!thread.left) {
          await finishIndex?.();
          await producer?.flush();
        }
      } finally {
        if (!producer) held.release();
      }
    }
  }

  /** One run of the thread, from what it was given that no run took; whether it got to work (made a call) and ended neither stopped nor failed. */
  async #once(scope: RunScope, agent: string, sink: ReplySink, thread: Thread, seat: Seat, conversation: Awaited<ReturnType<Seat["conversation"]>>, made: () => void, untold: Uncarried[], carried: CarryProgress[], purpose?: string): Promise<boolean> {
    const { producer } = thread;
    producer?.check();
    const base = this.#d.core;
    const core = producer ? { ...base, env: new Proxy(base.env, {
      get: (env, name) => name === "trace" ? producer.trace : Reflect.get(env, name, env),
    }) } : base;
    const id = producer?.run ?? core.ids();
    const recovery = thread.recovery;
    const check = () => !this.#closing && !thread.left && !thread.stop.signal.aborted &&
      this.#threads.get(threadKey(scope)) === thread && !!recovery?.current();
    const compare = async (tx: import("@earendil-works/pi-durable").Tx, promote = false) => {
      if (!recovery) return;
      const writer = this.#d.index!.writer;
      const bound = writer.scope(scope);
      const pin = await seat.pendingTalk(tx, conversation, scope, agent, recovery.run, writer.limits(bound).scan, promote);
      if (!pin || pin.input !== recovery.pin?.input || pin.task !== recovery.pin.task || pin.queued !== recovery.pin.queued ||
          !writer.writable(bound, seat) || !check()) throw new Error("talk-authority");
    };
    const loop = await seat.loop(conversation, {
      fresh: false,
      claimTalk: recovery && (async tx => {
        const head = await interruptedHead(tx, this.#d.index!.writer.scope(scope), conversation, agent, recovery.run, id);
        if (!head || head.latestRun !== id || head.previousRun !== recovery.run) throw new Error("talk-authority");
        await compare(tx, true);
      }),
      readyTalk: producer && (async tx => {
        const check = () => {
          if (this.#threads.get(threadKey(scope)) !== thread || thread.left || thread.stop.signal.aborted ||
              thread.run !== id || thread.begun !== id || thread.conversation !== conversation ||
              producer.seat() !== seat) throw new Error("talk-authority");
          producer.check();
        };
        check();
        await noteRun(tx, producer.scope, { run: id, generation: producer.scope.generation, state: "active",
          writer: producer.owner, agent, conversation });
        check();
      }),
      resumedTalk(previousRun) {
        trace.event(lead, undefined, { kind: "resumed", run: "talk", after: "restart", agents: [lead.id], previousRun });
        if (recovery) {
          thread.recovery = undefined;
          made();
        }
      },
    }, seat.own, () => ({ run: id, what: "talk", scope, agent: { id: agent, definition: agent } }));
    // Its rules go on from what they remembered after the thread's last message, this message one more turn of it.
    const record = await this.#record(scope);
    const writer = thread.producer?.writer ?? this.#d.index?.writer;
    if (writer && record) {
      const bound = writer.scope(scope, id);
      if (seat.readOnly || !writer.writable(bound, seat)) throw new Error("talk-authority");
      const old = !producer && await seat.fromRestart(conversation, seat.own) ? await seat.about(conversation, seat.own) : undefined;
      if (recovery && (!check() || record.state !== "open" || old?.run !== recovery.run)) return false;
      await seat.harness.commit(async tx => {
        if (seat.readOnly || !writer.writable(bound, seat)) throw new Error("talk-authority");
        const head = old?.what === "talk" && await interruptedHead(tx, bound, conversation, agent, old.run);
        if (recovery && (!head || recovery.pin?.latest !== head.latestRun)) throw new Error("talk-authority");
        let predecessor: string | undefined;
        if (old && head && head.latestRun !== old.run && await interruptedTrace(tx, bound, head.latestRun!, agent, true)) {
          await parkRun(tx, bound, head.latestRun!);
          predecessor = old.run;
        } else if (recovery && head && head.latestRun !== recovery.run) throw new Error("talk-authority");
        await compare(tx);
        await beginTalk(tx, bound, this.#view(scope, record), writer.limits(bound), id, record.agents, agent, undefined, undefined, predecessor);
        producer?.check();
      }, seat.own);
    }
    const kept = record?.rules as unknown as RuleMemory | undefined;
    const memory: RuleMemory = kept !== undefined ? { ...kept, turns: kept.turns + 1 } : { turns: 1, fired: {}, held: [] };
    // Its agent is told where what its opening block is made from changed since the thread's last message, and what it is made from now is kept for the next.
    const last = record?.openings?.[agent] as unknown as OpeningMark | undefined;
    const opening: { now?: OpeningMark } = {};
    const opened = {
      ...(last !== undefined ? { last } : {}),
      made: (now: OpeningMark): void => {
        opening.now = now;
      },
    };
    const prepared = await prepareJob(core, { id, scope, call: { agent, brief: "", attach: [] }, spend: await core.usage.spend(scope.user), talk: { loop, loops: seat.teamLoops(scope.session), memory, opened, ...(untold.length > 0 ? { untold } : {}), ...(carried.length > 0 ? { carried } : {}), ...(purpose !== undefined ? { purpose } : {}) } });
    if (producer && thread.left) {
      sink.error({ code: "closed", agent });
      return false;
    }
    if (!("run" in prepared)) {
      const said = "content" in prepared ? prepared.content.map((part) => (part.type === "text" ? part.text : "")).join("") : prepared.blocked.reason;
      const failed = new RunTrace(core.hub.tee(core.env.trace, scope), scope, id, core.env.clock);
      const as = producer?.agent ?? { id: agent, definition: agent };
      failed.event(as, undefined, { kind: "run_started", run: "talk", lead: agent });
      failed.event(as, undefined, { kind: "run_ended", outcome: {
        status: "failed", released: false, error: { code: "failed", detail: said }, usage: emptyUsage(),
      } });
      sink.error({ code: "failed", detail: said });
      return false;
    }
    const hit = prepared.day.reached(prepared.agent)[0];
    if (hit !== undefined) {
      prepared.trace.event(prepared.agent, undefined, { kind: "run_started", run: "talk", lead: agent });
      prepared.trace.event(prepared.agent, undefined, { kind: "limit", hit });
      prepared.trace.event(prepared.agent, undefined, { kind: "run_ended", outcome: { status: "limit", released: false, limit: hit, usage: emptyUsage() } });
      sink.error({ code: "limit", limit: hit });
      return false;
    }
    const { agent: lead, trace } = prepared;
    producer?.attach(lead, conversation);
    thread.run = id;
    thread.begun = id;
    thread.tell = (text, as) => prepared.tell?.(text, as) ?? false;
    // A message that comes before its agent is at work waits for it to start, then goes into its work.
    let through = 0;
    let called = false;
    trace.watch((record) => {
      through = record.seq;
      if (producer && record.event.kind === "call_started" && record.agent.id === lead.id) called = true;
      if (!recovery && record.event.kind === "agent_started" && record.agent.id === lead.id) made();
    });
    // Its answer and its thinking reach the sink as they are written; a stretch of thinking is headed again after a piece of answer came between.
    let thinking: { call: number } | undefined;
    trace.watchText((who, _call, text) => {
      if (who.id !== lead.id) return;
      thinking = undefined;
      sink.content(text);
    });
    trace.watchThinking((who, call, text) => {
      if (who.id !== lead.id || sink.thinking === undefined) return;
      const first = thinking?.call !== call;
      thinking = { call };
      sink.thinking({ agent: lead, text, first });
    });
    let terminal = false;
    const endRun = (outcome: import("../contract").RunOutcome) => {
      if (terminal || thread.left) return;
      terminal = true;
      trace.event(lead, undefined, { kind: "run_ended", outcome });
      if (outcome.status === "stopped") thread.stopped = id;
    };
    let worked = false;
    const save = async () => {
      const remembered = prepared.ruleMemory?.();
      // What its opening was made from is kept once a request carried it: a run that made no call told the agent nothing, and the next tells it again.
      const now = called ? opening.now : undefined;
      const parked = thread.left && through > 0 ? { run: id, through } : undefined;
      if (remembered !== undefined || now !== undefined || parked) {
        await core.env.store.update({ user: scope.user }, recordKey(scope), (current) => {
          if (producer && producer.seat() !== seat) throw new Error("talk-authority");
          producer?.check();
          const record = recordOf(current);
          if (!record && producer) throw new Error("talk-authority");
          if (record === undefined) return current;
          return { ...record, ...(parked ? { parked } : {}), ...(remembered !== undefined ? { rules: remembered as unknown as JsonObject } : {}), ...(now !== undefined ? { openings: { ...record.openings, [agent]: now as unknown as JsonObject } } : {}) };
        });
      }
    };
    // Normal completion and shutdown can overlap a pending store update.
    // Reuse that write and keep its grant until the physical close ends.
    let saved: Promise<void> | undefined;
    const publish = () => saved ??= save();
    if (producer) thread.publish = publish;
    try {
      const end = await prepared.run(thread.stop.signal, { text: () => undefined, spent: () => undefined, wrote: () => undefined });
      // Refused for its size as its first request was about to go: the message it was to take stays the thread's as it was given, is passed over so that no later run takes it, and is read as not sent, with the sizes; the next message is weighed on its own.
      const refused = end.outcome.tooLarge;
      if (refused !== undefined) await seat.passOver(conversation, { size: refused.start, room: refused.room }, seat.own);
      // Left by RPH's orderly stop: the host is told the application stopped and the thread's run goes on at its next message.
      if (thread.left === true) sink.error({ code: "closed", agent: lead.definition });
      else {
        const status = end.outcome.status;
        const success = status === "done" || status === "asked";
        endRun({ status: success ? "released" : status, released: success, usage: end.usage,
          ...(end.limit ? { limit: end.limit } : {}),
          ...(status === "failed" ? { error: { code: end.outcome.failure === "model" ? "provider" : "failed", detail: end.outcome.error } } : {}) });
        told(sink, lead, end.outcome, end.usage);
      }
      called = end.usage.calls > 0;
      worked = called && end.outcome.status !== "failed" && end.outcome.status !== "stopped";
    } finally {
      endRun({ status: thread.stop.signal.aborted ? "stopped" : "failed", released: false, usage: emptyUsage() });
      thread.tell = undefined;
      thread.run = undefined;
      if (!producer || !thread.left) await publish();
    }
    return worked;
  }

  /** The thread as a page lists it, from its record and what goes on in it now. */
  #view(scope: RunScope, record: TalkRecord): TalkView {
    const run = this.#threads.get(threadKey(scope))?.run;
    return {
      session: scope.session,
      ...(scope.chat !== undefined ? { chat: scope.chat } : {}),
      agent: record.agent,
      opened: record.opened,
      last: record.last,
      state: record.state,
      ...(run !== undefined ? { run } : {}),
      first: record.first,
    };
  }

  async #record(scope: RunScope): Promise<TalkRecord | undefined> {
    return recordOf(await this.#d.core.env.store.get({ user: scope.user }, recordKey(scope)));
  }

  /** The user's threads, as the host pages through them. */
  readonly api: TalksApi = {
    recover: async ({ user, chat, session, turn }, run, agent, sink, current) => {
      const { index, seats, core } = this.#d;
      if (!index || !seats.records || seats.readOnly || this.#closing || turn !== undefined || !current()) return;
      const scope = threadScope(user, chat, session);
      const key = threadKey(scope);
      if (this.#threads.has(key) || this.#admissions.has(key)) return;
      const next = Promise.withResolvers<void>();
      this.#admissions.set(key, next.promise);
      const token = Symbol();
      this.#recovering.set(key, token);
      const release = () => {
        if (this.#admissions.get(key) === next.promise) this.#admissions.delete(key);
        next.resolve();
      };
      try {
        const record = await this.#record(scope);
        if (record?.state !== "open" || !record.agents.includes(agent)) return;
        const conversation = await seats.records.interruptedTalk(scope, run, agent, index.writer.limits(index.writer.scope(scope)).scan);
        const recovery = { run, current: () => this.#recovering.get(key) === token && current() && core.hub.holds.reasonOf(run) !== "paused" };
        if (!conversation || this.#closing || !recovery.current()) return;
        const admitted = await this.#admit(key, scope, agent, { ...recovery, conversation }, sink, next.promise);
        if (!admitted.run) return;
        const thread = this.#threads.get(key);
        release();
        try { await admitted.run; }
        finally { this.#running.delete(admitted.run); }
        if (thread?.begun && !this.#closing) await this.#worked(scope);
      } finally {
        if (this.#recovering.get(key) === token) this.#recovering.delete(key);
        release();
      }
    },
    list: async (user, where, page) => {
      const chat = where.chat ?? undefined;
      const prefix = `${RECORDS}/${chatSegment(chat)}/`;
      const limit = page?.limit ?? (await this.#settings(chat !== undefined ? { user, chat, session: "any" } : { user })).talk.page;
      const records: { scope: RunScope; record: TalkRecord }[] = [];
      for (const key of await this.#d.core.env.store.list({ user }, prefix)) {
        const kept = recordOf(await this.#d.core.env.store.get({ user }, key));
        if (kept !== undefined) records.push({ scope: threadScope(user, chat, idOfSegment(key.slice(prefix.length))), record: kept });
      }
      // Newest opened first; a thread's place never moves, so a page starts where the last one ended.
      records.sort((a, b) => b.record.opened - a.record.opened || (a.scope.session < b.scope.session ? -1 : a.scope.session > b.scope.session ? 1 : 0));
      const from = page?.after !== undefined ? records.findIndex((one) => one.scope.session === page.after) + 1 : 0;
      const shown = records.slice(from, from + limit);
      const next = from + limit < records.length ? shown.at(-1)?.scope.session : undefined;
      return { talks: shown.map(({ scope, record }) => this.#view(scope, record)), ...(next !== undefined ? { next } : {}) };
    },

    get: async (scope) => {
      const record = await this.#record(scope);
      return record !== undefined ? this.#view(scope, record) : undefined;
    },

    read: async (scope, page) => {
      const record = await this.#record(scope);
      if (record === undefined) return { entries: [] };
      const settings = await this.#settings(scope);
      const held = await this.#d.seats.hold({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session }, settings.durable);
      const entries: TalkEntry[] = [];
      const order = record.agents.length > 1 ? new Map<string, string>() : undefined;
      try {
        for (const [ordinal, agent] of record.agents.entries()) {
          const id = await held.seat.find(talkKey(scope, agent), held.seat.own);
          if (id === undefined) continue;
          const conversation = await held.seat.harness.conversation(id, held.seat.own);
          if (conversation === undefined) continue;
          entries.push(...talkEntries(await entriesOf(conversation, held.seat.own), agent, !!order, this.#threads.has(threadKey(scope)),
            await held.seat.inbox(id, held.seat.own), order && { ordinal, order }));
        }
      } finally {
        held.release();
      }
      // Merge by Pi placement, including where an old view took queued
      // input. Provider and user timestamps are independent clocks.
      if (order) entries.sort((a, b) => order.get(a.id)! < order.get(b.id)! ? -1 : order.get(a.id)! > order.get(b.id)! ? 1 : 0);
      const limit = page?.limit ?? settings.talk.entriesPage;
      const end = page?.before !== undefined ? Math.max(0, entries.findIndex((entry) => entry.id === page.before)) : entries.length;
      const start = Math.max(0, end - limit);
      return { entries: entries.slice(start, end), ...(start > 0 ? { before: entries[start]!.id } : {}) };
    },

    stop: async (scope) => {
      if (this.#d.stock) return false;
      if (this.#d.seats.readOnly) return false;
      const owner = { user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session };
      this.#recovering.delete(threadKey(scope));
      const thread = this.#threads.get(threadKey(scope)) ?? this.#leftThreads.get(threadKey(scope));
      // One RPH's close is leaving, or left, parked: the stop is kept for the next open, which ends the run before anything can take it up. One whose agent never got to its conversation had no run to keep; one the close is done with is stopped in its database, below.
      const kept = thread?.left === true && thread.conversation !== undefined && thread.begun !== undefined && (await this.#d.seats.records?.stopAtOpen(owner, thread.conversation, thread.begun)) === true;
      if (thread !== undefined && (thread.left !== true || kept)) {
        thread.stop.abort(new Error("Stopped."));
        const unclaimed = thread.recovery && !thread.left;
        await thread.done;
        if (!unclaimed) return true;
      }
      if (thread?.left === true && thread.conversation === undefined) return false;
      // Once the harness has closed nothing is at work, and no database is opened to look.
      if (this.#d.seats.ended) return false;
      // No run of it in this process: one a restart left parked is stopped where its database keeps it, and so is one going on there.
      const record = await this.#record(scope);
      if (record === undefined) return false;
      const settings = await this.#settings(scope);
      const held = await this.#d.seats.hold(owner, settings.durable);
      try {
        let stopped = false;
        for (const agent of record.agents) {
          const id = await held.seat.find(talkKey(scope, agent), held.seat.own);
          if (id !== undefined && (await held.seat.stop(id, held.seat.own))) stopped = true;
        }
        return stopped;
      } finally {
        await held.letGo();
      }
    },

    close: async (scope) => {
      if (this.#d.stock) throw new Error("forbidden");
      if (this.#d.seats.readOnly || this.#closing) throw new Error("closed");
      this.#recovering.delete(threadKey(scope));
      const now = this.#d.core.env.clock.now();
      const closed = recordOf(
        await this.#d.core.env.store.update({ user: scope.user }, recordKey(scope), (current) => {
          const kept = recordOf(current);
          return kept !== undefined ? { ...kept, state: "closed", last: now } : current;
        }),
      );
      if (closed === undefined) throw new Error(`There is no talk thread ${scope.session}: no message opened it.`);
      // Its session closes as the owner's close does, so his Sessions page says the same.
      if (scope.chat !== undefined) {
        const loaded = await this.#d.core.sessions.read(scope);
        if (standingClosingOf(loaded.log) === undefined && loaded.header !== undefined) {
          await this.#d.core.sessions.closeSession({ user: scope.user, chat: scope.chat, session: scope.session }, { by: "user" });
        }
      }
      await this.#refreshHead(scope);
      return this.#view(scope, closed);
    },
  };

  /**
   * RPH stops: every thread's run is left where it stands, as a restart leaves it, never stopped: its
   * seat is closed, which cuts a model call under way and leaves its run parked in its database, and
   * its message is told `closed`; the thread's next message takes the run up. One not yet seated is
   * stopped. Only the leaving is waited for, never an answer.
   */
  async close(): Promise<void> {
    this.#closing = true;
    const parks = new Map<Seat, Promise<void>[]>();
    for (const thread of this.#threads.values()) {
      if (thread.stop.signal.aborted) continue;
      if (thread.leave !== undefined) {
        const leaving = thread.leaving ??= thread.leave(parks);
        const producer = thread.producer;
        if (producer) void leaving.catch(() => this.#d.seats.activity?.uncertain(producer.scope.user));
      }
      else thread.stop.abort(new Error("RPH stopped."));
    }
    while (this.#running.size > 0) await Promise.allSettled([...this.#running]);
    // Protected admissions include the final projection, flush and lease release.
    if (this.#d.stock) await Promise.allSettled([...this.#admissions.values()]);
  }
}

/**
 * The key of an agent's conversation in a thread: in its chat's database, by the thread and the
 * agent, since a chat's talks share it; in the thread's own database, for a talk of no chat, by the
 * agent alone, as it has been kept there since build 2.
 */
export function talkKey(scope: { chat?: string; session: string }, agent: string): string {
  return scope.chat !== undefined ? `talk:${scope.session}:${agent}` : `talk:${agent}`;
}

/** A message's text: its text parts, joined. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "object" && part !== null && part.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
}

function timeOf(message: { timestamp?: unknown }): number {
  return typeof message.timestamp === "number" ? message.timestamp : 0;
}

/**
 * A thread's entries from its agent's conversation, in the order of its work: the user's messages
 * (each placed by Pi where the work took it: a talk's message at its run's start, one given at work
 * as a steer or a follow-up where it joined), each answer whole with its thinking, and each tool call
 * with its answer, which pi durable's own words are left out of. One given that no run took yet is
 * Pi's still (`queued`, in the order given) and is read after them. One passed over (`PASSED`, the
 * edit that left it out of the context) is read where it stands, as not sent to the agent
 * (`tooLarge`, with the size its start's request came to and the room it had): no run takes it. An
 * earlier build's records are read as that build kept them: each message given as data
 * (`rph.queued`), read where the work took it, at the record of the work that first holds it, which
 * comes before the request that carries it; one no run took yet where it was given. The run's fixed
 * context and an empty start are none of the thread's. What the user said last that nothing of the
 * agent's followed is marked `unanswered` while the thread has no run going (it was stopped before
 * its run's first call, or the run failed or reached a limit first); the thread's next run takes it,
 * with it in view. `named`: the ids carry the agent, where a thread has more than one.
 */
export function talkEntries(records: readonly EntryRecord[], agent: string, named: boolean, going: boolean,
  queued: readonly { id: number | string; message: Message; as: string }[] = [],
  merge?: { ordinal: number; order: Map<string, string> }): TalkEntry[] {
  const ref: AgentRef = { id: agent, definition: agent };
  const idOf = (entry: EntryRecord, i: number): string => `${named ? `${agent}:` : ""}${entry.id}.${i}`;
  const out: TalkEntry[] = [];
  const calls = new Map<string, Extract<TalkEntry, { kind: "tool" }>>();
  // Each message given, by its id, and the record of the work that first took it.
  const given = new Map<string, TalkEntry>();
  const takenAt = new Map<string, number>();
  const passed = passedOf(records);
  // Each entry passed over by an edit, with what its start's request came to and the room it had.
  const passedOver = new Map<number, { size: number; room: number }>();
  for (const entry of records) {
    const data = entry.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    if (entry.kind === PASSED && typeof data["size"] === "number" && typeof data["room"] === "number") for (const edit of entry.edits ?? []) passedOver.set(edit.target as number, { size: data["size"], room: data["room"] });
    if (entry.kind !== VIEW || !Array.isArray(data["placed"])) continue;
    for (const id of data["placed"]) if (typeof id === "string" && !takenAt.has(id)) takenAt.set(id, entry.id);
  }
  const asOf = (as: unknown): Partial<TalkEntry & { kind: "user" }> => (as === "follow-up" ? { followUp: true as const } : as === "steer" ? { steer: true as const } : {});
  for (const entry of records) {
    const start = out.length;
    if (entry.kind === INPUT) {
      const data = typeof entry.data === "object" && entry.data !== null && !Array.isArray(entry.data) ? entry.data : {};
      if (!ownInput(entry)) continue;
      const notSent = passedOver.get(entry.id);
      (entry.model ?? []).forEach((message, i) => {
        if (message.role !== "user" || (Array.isArray(message.content) && message.content.length === 0)) return;
        out.push({ id: idOf(entry, i), at: timeOf(message), kind: "user", text: textOf(message.content), ...asOf(data["as"]), ...(notSent !== undefined ? { tooLarge: notSent } : {}) });
      });
    } else if (entry.kind === UserEntry.kind) {
      // What was followed up, taken back from Pi's queue as an answer's continuation: Pi places it as a user's message of its own.
      (entry.model ?? []).forEach((message, i) => {
        if (message.role !== "user" || (Array.isArray(message.content) && message.content.length === 0)) return;
        out.push({ id: idOf(entry, i), at: timeOf(message), kind: "user", text: textOf(message.content), followUp: true });
      });
    } else if (entry.kind === QUEUED) {
      const data = entry.data;
      if (typeof data !== "object" || data === null || Array.isArray(data) || typeof data["id"] !== "string") continue;
      const message = data["message"] as unknown as Message | undefined;
      if (typeof message !== "object" || message === null || !("role" in message) || message.role !== "user") continue;
      const as = data["as"];
      const taken = takenAt.has(data["id"]);
      const notSent = passed.get(data["id"]);
      const read: TalkEntry = { id: idOf(entry, 0), at: timeOf(message), kind: "user", text: textOf(message.content), ...(as === "follow-up" ? { followUp: true as const } : as === "message" ? {} : { steer: true as const }), ...(notSent !== undefined ? { tooLarge: notSent } : {}) };
      // Taken: read where the work took it. Not (yet), or passed over: where it was given.
      if (taken) given.set(data["id"], read);
      else out.push(read);
    } else if (entry.kind === VIEW) {
      const data = entry.data;
      const placed = typeof data === "object" && data !== null && !Array.isArray(data) && Array.isArray(data["placed"]) ? data["placed"] : [];
      for (const id of placed) {
        if (typeof id !== "string" || takenAt.get(id) !== entry.id) continue;
        const read = given.get(id);
        if (read !== undefined) out.push(read);
      }
    } else if (entry.kind === "pi.assistant") {
      const message = entry.model?.[0];
      // The seat's own answer for a request no run made (one a close cut, sent again at the open) is no answer of the agent's.
      if (message?.role !== "assistant" || unclaimedAnswer(message)) continue;
      const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      const thinking = message.content.map((part) => (part.type === "thinking" ? part.thinking : "")).join("");
      // A call stopped before anything of its answer came wrote nothing and answered nothing: pi durable keeps it for what it spent, and the thread reads as though it was not made.
      if (message.stopReason === "aborted" && message.content.length === 0) continue;
      const failed = message.stopReason === "error" || message.stopReason === "aborted";
      if (text !== "" || thinking !== "" || failed) out.push({ id: idOf(entry, 0), at: timeOf(message), kind: "agent", agent: ref, text, ...(thinking !== "" ? { thinking } : {}), ...(failed ? { error: true as const } : {}) });
      message.content.forEach((part, i) => {
        if (part.type !== "toolCall") return;
        const call: Extract<TalkEntry, { kind: "tool" }> = { id: idOf(entry, i + 1), at: timeOf(message), kind: "tool", agent: ref, call: part.id, tool: part.name, arguments: part.arguments as JsonValue, answer: "" };
        calls.set(part.id, call);
        out.push(call);
      });
    } else if (entry.kind === "pi.tool-result") {
      const result = resultOf(entry);
      const call = result !== undefined ? calls.get(result.toolCallId) : undefined;
      if (result === undefined || call === undefined) continue;
      call.answer = CUT_RESULTS.has(result) ? "" : textOf(result.content);
      if (result.isError || CUT_RESULTS.has(result)) call.error = true;
    }
    if (merge) for (let i = start; i < out.length; i++)
      merge.order.set(out[i]!.id, talkPosition(entry.id, merge.ordinal, i - start));
  }
  // What was given that no run took yet is Pi's still: read after everything, in the order given.
  const at = out.at(-1)?.at ?? 0;
  for (const [i, one] of queued.entries()) if (one.message.role === "user") {
    const id = `${named ? `${agent}:` : ""}q.${one.id}`;
    if (merge) merge.order.set(id, "1" + position(Number(one.id)) + position(i));
    out.push({ id, at, kind: "user", text: textOf(one.message.content), ...asOf(one.as) });
  }
  // What the user said last that nothing of the agent's followed, with no run going: no run answered it. One passed over is no run's to answer.
  if (!going) {
    for (let at = out.length - 1; at >= 0; at -= 1) {
      const entry = out[at]!;
      if (entry.kind !== "user") break;
      if (entry.tooLarge === undefined) out[at] = { ...entry, unanswered: true };
    }
  }
  return out;
}

/** How a talk's run ended, as its sink is told. */
function told(sink: ReplySink, lead: AgentRef, outcome: AgentOutcome, usage: Usage): void {
  if (outcome.status === "done" || outcome.status === "asked") sink.finish(usage);
  else if (outcome.status === "stopped") sink.error({ code: "stopped", agent: lead.definition });
  else if (outcome.status === "limit") sink.error({ code: "limit", ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}), agent: lead.definition });
  else sink.error({ code: outcome.failure === "model" ? "provider" : "failed", ...(outcome.error !== undefined ? { detail: outcome.error } : {}), agent: lead.definition });
}
