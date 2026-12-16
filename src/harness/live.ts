// The live view's way in (Appendix A `LiveApi`): which runs are going on now, and every event and
// piece of streaming text of the runs a page follows, as it happens. Everything a run does goes to
// the host's trace first; this hands the same to whoever subscribed, off the run's way (§14): each
// listener has its own queue, sent in turn once the trace has the item, and a listener that returns
// a promise is sent its next item when that settles, so a slow page slows no agent and no other page.
// A listener that throws is logged once, with what it follows, and goes on being sent items. One
// that has left more of a run's items untaken than that run's setting `live.backlog` allows is cut
// off: logged, dropped, and told how far behind it was (C29). Each run hands `tee` the setting as it
// read it, so a listener following a turn and a job at once is held to each run's own for that
// run's items, and a change to the setting is taken by the next run. The owner's hand on each run
// going on is here too (C-19): he pauses a run of his, lets it go, or says something to its main
// agent, and every runner of the run asks the run's hold before each request. And his hand on the
// chat's standing sessions (release 1.2.2): his words to one of them or into a shared window, his hold
// of one session apart from its run, his stop of its stretch; and which of them work in each run.
import type { CommandResult, Control, HoldReason, LiveCommand, OwnerScope, PageRequest, RetryResult, RunOnChange, TrustedScope } from "../contract";
import { liveControls } from "./controls/commands";
import type { ControlPorts } from "./controls/ports";
import { emptyPage, type WaitProjection } from "./controls/waits";
import type { AgentRef, JsonValue, LiveApi, LiveFilter, LiveItem, Log, RunScope, RunView, RunWait, StorePort, TracePort, TraceRecord, WaitView } from "../contract";
import { chatSegment, idOfSegment, keySegment } from "../keys";
import { Holds, type Activation } from "../jobs/hold";
import type { RunHold } from "../loop";
import type { OwnerWords } from "../standing/api";
import type { Activity } from "../durable/activity";
import type { Standing } from "../standing/standing";
import type { SharedWindows, WindowLife } from "../windows/api";
import { TRACE } from "./settings/trace";

/** What the hub reaches the chat's standing sessions and shared windows by (RPH 3.6 gives it, once they are made: `LiveHub.connect`). */
export interface LiveDeps {
  standing: Standing;
  /** Once shutdown begins, a release must not wake a paused run or erase its pause for the next start. */
  closing(): boolean;
  /** What waits of the user's, of one chat where it is given, as each root session's database keeps it. */
  waiting(user: string, chat?: string): Promise<WaitView[]>;
  /** The owner's holds of the user's changed, of a run (its scope) or of a standing session of a chat: the list of what waits of the database it is on is written again with them, settled once kept. */
  holdsChanged?(user: string, at: { chat?: string; session: string } | { chat: string; standing: string }): Promise<void>;
  /** The shared windows the chat holds now: those of its turn at work (in the session `at` names, where it names one), else its scenes' and its own in the session and on the line of the turn `at` names, else at its head; undefined where `at` names no session and none is known. */
  windows(user: string, chat: string, at?: Pick<OwnerWords, "session" | "turn">): Promise<SharedWindows | undefined>;
  /** The life of a window of the chat, for the record of the owner's words said into it; undefined where it is not known where `at` names, else at the chat's head (the window of a turn at work). */
  life(user: string, chat: string, window: string, at?: Pick<OwnerWords, "session" | "turn">): Promise<WindowLife | undefined>;
  /** Stops pieces tagged with `turn` (all or only work owed), immediately or before their next request (`4.45 (d)`). */
  stopTurn?(user: string, chat: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean>;
  /** Whether `user` owns job `job` (live or stored), for job-cause pause authorization. */
  ownsJob?(user: string, job: string): Promise<boolean>;
  /** Wakes the jobs queue after a turn-tag or job-cause hold is released. */
  pokeJobs?(): void;
}

export interface LiveHubOptions {
  /** §5.1. Supplied only by the trusted assembly. Paired hosts must use the owner boundary. */
  controls?: ControlPorts;
  press?(execute: ReturnType<typeof liveControls>["execute"], user: string, command: Extract<LiveCommand, { agent: string }>): Promise<boolean | RetryResult>;
  /** Where a listener that throws, or that is cut off, is reported. */
  log?: Log;
  /** Where the owner's pause of a session, and of a job's run, is kept past a restart; none: in memory alone. */
  store?: StorePort;
}

/** Where the store keeps the owner's pauses that outlast a restart: of a session of a chat, of a job's run. */
const HOLDS = "holds";

function sessionHoldKey(chat: string, key: string): string {
  return `${HOLDS}/session/${chatSegment(chat)}/${keySegment(key)}`;
}

function runHoldKey(run: string): string {
  return `${HOLDS}/run/${keySegment(run)}`;
}

function turnHoldKey(chat: string, turn: string): string {
  return `${HOLDS}/turn/${chatSegment(chat)}/${keySegment(turn)}`;
}

function jobCauseHoldKey(job: string): string {
  return `${HOLDS}/job-cause/${keySegment(job)}`;
}

/** An item a listener has yet to take, and the run it is of. */
interface Queued {
  readonly item: LiveItem;
  readonly run: string;
}

/** One subscription: what it follows, its listener, and what it has yet to take. */
interface Subscriber {
  readonly filter: LiveFilter;
  readonly listener: (item: LiveItem) => unknown;
  /** What it follows, as the log names it. */
  readonly fields: Record<string, JsonValue>;
  readonly queue: Queued[];
  /** Read pointer into `queue`, avoiding O(Q) `Array.prototype.shift()` on bursts. */
  head: number;
  /** How many of each run's items are in its queue, by the run. */
  readonly behind: Map<string, number>;
  /** Whether its queue is being sent now: a new item then waits its turn. */
  sending: boolean;
  /** Whether it has thrown before: that is logged once. */
  threw: boolean;
}

export class LiveHub implements LiveApi {
  readonly #press?: LiveHubOptions["press"];
  readonly #controls?: ReturnType<typeof liveControls>;
  readonly #pending = new Set<Promise<unknown>>();
  readonly #runs = new Map<string, Omit<RunView, "held" | "sessions">>();
  /** What each run going on waits on now, where it waits on the carry of its chat's earlier databases or on a reader of its chat's database. */
  readonly #waiting = new Map<string, RunWait>();
  /** RunView retains every agent seen. Only active members project a live pause. */
  readonly #changes = new Map<string, { signal: AbortSignal; waits: Map<string, number>; database: number; cause?: string }>();
  readonly #lifetimes = new Map<string, { inactive: Set<string>; release?: () => void }>();
  activity?: Activity;
  /** The owner's hand on each run going on (C-19). */
  readonly holds = new Holds();
  readonly #subscribers = new Set<Subscriber>();
  readonly #log: Log | undefined;
  readonly #store: StorePort | undefined;
  /** Each pause's writes to the store, one after another, by its key. */
  readonly #writes = new Map<string, Promise<void>>();
  #live: LiveDeps | undefined;
  #record: ((record: TraceRecord) => void) | undefined;
  #stream?: (scope: RunScope, delta: Parameters<TracePort["delta"]>[0]) => void;

  constructor(options: LiveHubOptions = {}) {
    const ports = options.controls;
    if (ports) this.#controls = liveControls(ports, this.holds, () => ports.closing() || this.#live?.closing() === true,
      (scope, state, pin) => this.#project(scope, state, pin), () => this.#live?.pokeJobs?.(), (promise) => this.#track(promise),
      (scope, key) => {
        if (key.kind !== "run" && key.kind !== "job") return true;
        const view = this.#runs.get(key.id);
        return !view || (view.scope.user === scope.user && view.scope.chat === scope.chat && view.generation === key.generation);
      },
      ({ scope, trace, runner }) => {
        const { run } = trace;
        const lifetime = this.#lifetimes.get(run);
        const generation = scope.generation;
        return () => {
          const view = this.#runs.get(run);
          return !!lifetime && this.#lifetimes.get(run) === lifetime && !lifetime.inactive.has(runner.agent.id)
            && view?.generation === generation && view.scope.user === trace.scope.user
            && view.scope.chat === trace.scope.chat && view.scope.session === trace.scope.session;
        };
      });
    this.#log = options.log;
    // Legacy store keys have no branch or incarnation proof. Leave those
    // historical records untouched when the paired Pi boundary is present.
    this.#press = options.press;
    this.#store = ports && !options.press ? undefined : options.store;
    const store = this.#store;
    if (store !== undefined) this.holds.loadWith((user) => this.#load(store, user));
  }

  // A page must not list the user's holds. Read just these legacy addresses
  // and never reapply a saved pause over a concurrent release. Paired holds
  // come from the existing authorized publication, never this store.
  readonly #sessionChanges = new Map<string, string>();

  async savedSessionHold(user: string, chat: string, key: string) {
    const path = sessionHoldKey(chat, key);
    if (!this.#store || this.#sessionChanges.has(JSON.stringify([user, path]))) return false;
    return (await this.#store.get({ user }, path)) !== undefined;
  }

  sessionRevision(user: string, chat: string, key: string, saved: boolean) {
    const change = this.#sessionChanges.get(JSON.stringify([user, sessionHoldKey(chat, key)]));
    if (saved && !change) this.holds.holdSession(user, chat, key);
    return change;
  }

  /** The user's pauses the store kept, put back: each session he held, each job's run. */
  async #load(store: StorePort, user: string): Promise<void> {
    for (const key of await store.list({ user }, `${HOLDS}/`)) {
      const parts = key.slice(`${HOLDS}/`.length).split("/");
      if (parts[0] === "session" && parts[1] !== undefined && parts[2] !== undefined) {
        this.sessionRevision(user, idOfSegment(parts[1]), idOfSegment(parts[2]), true);
      } else if (parts[0] === "run" && parts[1] !== undefined) this.holds.add(idOfSegment(parts[1]), "paused");
      else if (parts[0] === "turn" && parts[1] !== undefined && parts[2] !== undefined) this.holds.holdTurn(user, idOfSegment(parts[1]), idOfSegment(parts[2]));
      else if (parts[0] === "job-cause" && parts[1] !== undefined) this.holds.holdJobCause(user, idOfSegment(parts[1]));
    }
  }

  /** Keeps a pause in the store, or lets it go there, after any write of the same before: settles once it is kept or gone (or could not be, which is logged). */
  #keep(user: string, key: string, paused: boolean): Promise<void> {
    const store = this.#store;
    if (store === undefined) return Promise.resolve();
    const written = (this.#writes.get(key) ?? Promise.resolve())
      .then(() => (paused ? store.set({ user }, key, { paused: true }) : store.delete({ user }, key)))
      .catch((error: unknown) => this.#log?.warn("The owner's pause, or his letting go of it, could not be written to the host's store; a restart may undo it.", { key, error: error instanceof Error ? error.message : String(error) }));
    this.#writes.set(key, written);
    void written.finally(() => {
      if (this.#writes.get(key) === written) this.#writes.delete(key);
    });
    return written;
  }

  /** Settles once every pause told so far is kept or gone: what a close waits for, so nothing is written after it. */
  async settled(): Promise<void> {
    while (this.#writes.size || this.#pending.size) await Promise.allSettled([...this.#writes.values(), ...this.#pending]);
  }

  /** A job ended (done, failed, cancelled, interrupted, off the path): a pause of its run kept in the store goes, settled once it is gone. */
  forgetJob(user: string, run: string): Promise<void> {
    return this.#keep(user, runHoldKey(run), false);
  }

  /** The chat's standing sessions and shared windows, made after the hub (they hold its `holds`): until then, the owner's words reach none. */
  connect(live: LiveDeps): void {
    this.#live = live;
  }

  /** Connects a durable trace recorder called synchronously for every non-synthetic trace event. */
  recordWith(record: (record: TraceRecord) => void, stream?: (scope: RunScope, delta: Parameters<TracePort["delta"]>[0]) => void): void {
    this.#record = record;
    this.#stream = stream;
  }

  /**
   * A trace port that gives every record and piece to `port`, then to the subscribers whose filter
   * takes it. `backlog` is the run's own `live.backlog`, read where the run holds its settings;
   * absent, the setting's default.
   */
  tee(port: TracePort, scope: RunScope, backlog: () => number = () => TRACE.liveBacklog.default, durable = true): TracePort {
    return {
      event: (record) => {
        port.event(record);
        if (durable) this.#record?.(record);
        if (record.event.kind === "agent_started" && record.agent !== undefined) this.#joined(record.run, record.agent);
        if (record.event.kind === "agent_ended" && record.agent !== undefined) this.#lifetimes.get(record.run)?.inactive.add(record.agent.id);
        this.#send({ type: "event", record }, record.scope, record.run, backlog);
      },
      delta: (delta) => {
        port.delta(delta);
        if (durable) this.#stream?.(scope, delta);
        this.#send({ type: "delta", scope, delta }, scope, delta.run, backlog);
      },
      flush: () => port.flush(),
    };
  }

  /** A run began. */
  started(view: Omit<RunView, "held" | "sessions">): () => void {
    const previous = this.#runs.get(view.run);
    if (previous && (view.generation !== previous.generation || view.scope.user !== previous.scope.user
      || view.scope.chat !== previous.scope.chat || view.scope.session !== previous.scope.session)) this.ended(view.run);
    const saved = structuredClone(view);
    this.#runs.set(saved.run, saved);
    if (!this.#lifetimes.has(saved.run)) this.#lifetimes.set(saved.run, {
      inactive: new Set(), release: this.activity?.begin(saved.scope.user, "uncheckpointed"),
    });
    // A late retirement cannot end a new registration under the same id.
    return () => { if (this.#runs.get(saved.run) === saved) this.ended(saved.run); };
  }

  /** Pin the actual enrolled execution before accepting any control. */
  admit(run: string, scope: RunScope, generation: string, rev: string) {
    const view = this.#runs.get(run);
    if (!view || view.scope.user !== scope.user || view.scope.chat !== scope.chat || view.scope.session !== scope.session ||
      view.scope.turn !== scope.turn || (view.generation && view.generation !== generation)) return false;
    view.generation = generation;
    view.rev ??= rev;
    view.waits ??= [];
    view.asking ??= [];
    return true;
  }

  #project(scope: TrustedScope, { state: { record, ask }, change }: WaitProjection, pin: Activation): void {
    const view = this.#runs.get(record.run);
    if (!view || scope.generation !== view.generation || view.scope.user !== scope.user || view.scope.chat !== scope.chat
      || view.scope.session !== record.scope.session || view.scope.turn !== record.scope.turn) return;
    let order = this.#changes.get(record.run);
    if (pin.signal.aborted || (order && !order.signal.aborted && order.signal !== pin.signal)) return;
    if (!order || order.signal !== pin.signal) {
      order = { signal: pin.signal, waits: new Map(), database: 0 };
      this.#changes.set(record.run, order);
    }
    if ((order.waits.get(record.id) ?? 0) >= change) return;
    order.waits.set(record.id, change);
    const { reason, since } = record;
    if ((reason.on === "carry" || reason.on === "held") && change > order.database) {
      order.database = change;
      if (record.ended === undefined) {
        order.cause = record.id;
        this.waits(record.run, { ...reason, since });
      } else if (order.cause === record.id) {
        delete order.cause;
        this.waits(record.run, undefined);
      }
    }
    const waits = view.waits?.filter((w) => w.id !== record.id);
    const asking = view.asking?.filter((q) => q.id !== record.id);
    if (record.ended === undefined) {
      waits?.push(structuredClone(record));
      if (ask) asking?.push(structuredClone(ask));
    }
    if (waits) view.waits = waits;
    if (asking) view.asking = asking;
  }

  /** A run ended. */
  ended(run: string): void {
    this.#runs.delete(run);
    const lifetime = this.#lifetimes.get(run);
    this.#lifetimes.delete(run);
    this.#changes.delete(run);
    this.#waiting.delete(run);
    try { this.holds.close(run); } finally { lifetime?.release?.(); }
  }

  /** What the hub holds now: the runs going on, the listeners, and the items waiting in their queues. */
  heldNow(): { runs: number; listeners: number; waiting: number } {
    let waiting = 0;
    for (const subscriber of this.#subscribers) waiting += subscriber.queue.length;
    return { runs: this.#runs.size, listeners: this.#subscribers.size, waiting };
  }

  running(user: string): RunView[] {
    return [...this.#runs.values()].filter((view) => view.scope.user === user).map((view) => {
      const waiting = this.#waiting.get(view.run);
      const { chat, turn } = view.scope;
      const reasons = new Set<HoldReason>(view.holds);
      if (this.holds.heldFor(view.run, "paused")) reasons.add("run");
      if (this.holds.heldFor(view.run, "all")) reasons.add("user");
      if (this.holds.heldFor(view.run, "asking")) reasons.add("job");
      const bound = this.holds.boundReasons(view.run);
      if (bound) for (const reason of bound) reasons.add(reason);
      else if (chat !== undefined && turn !== undefined && (view.what === "turn" || view.what === "stretch")
        && this.holds.turnHeld(user, chat, turn)) reasons.add("turn");
      if (view.what === "job" && this.holds.jobCauseHeld(user, view.run)) reasons.add("job");
      const sessions = this.#live?.standing.atWork(view.run) ?? [];
      if (chat !== undefined) {
        for (const agent of view.agents) {
          if (this.#lifetimes.get(view.run)?.inactive.has(agent.id)) continue;
          if (agent.agentLane && this.holds.laneHeld(user, chat, agent.agentLane)) reasons.add("lane");
          if (agent.key && this.holds.sessionHeld(user, chat, agent.key)) reasons.add("session");
        }
      }
      return structuredClone({ ...view, held: reasons.size > 0, holds: [...reasons], sessions, ...(waiting ? { waiting } : {}) });
    });
  }

  /** The run waits on the carry of its chat's earlier databases, as far as it is, or on a reader of its chat's database; none: it waits on it no more. */
  waits(run: string, wait: RunWait | undefined): void {
    if (wait === undefined) this.#waiting.delete(run);
    else this.#waiting.set(run, wait);
  }

  /** The owner's hand on a run, for the runners that work in it. */
  hold(run: string): RunHold {
    return this.holds.of(run);
  }

  #track<T>(promise: Promise<T>): Promise<T> {
    this.#pending.add(promise);
    const done = () => this.#pending.delete(promise);
    void promise.then(done, done);
    return promise;
  }

  async command<C extends LiveCommand>(scope: OwnerScope, control: Control, variant: C): Promise<CommandResult<C>> {
    if (!this.#controls) throw new Error("owner_unavailable");
    return this.#track(this.#controls.execute(scope, control, variant));
  }

  async receipt(scope: OwnerScope, op: string) {
    if (this.#controls) return this.#track(this.#controls.receipt(scope, op));
  }

  async waitRecords(scope: TrustedScope, request: PageRequest) {
    return this.#controls ? this.#track(this.#controls.waitRecords(scope, request)) : emptyPage(scope, "unavailable");
  }

  async #lane(kind: "pauseLane" | "letGoLane" | "stopLane", user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope) {
    if (!control || !owner || owner.user !== user || owner.chat !== chat || !this.#controls) return false;
    const answer = await this.command(owner, control, { kind, lane });
    return answer.value === true || answer.receipt.state === "pending";
  }

  pauseLane(user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope) {
    return this.#lane("pauseLane", user, chat, lane, control, owner);
  }

  letGoLane(user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope) {
    return this.#lane("letGoLane", user, chat, lane, control, owner);
  }

  stopLane(user: string, chat: string, lane: string, control?: Control, owner?: OwnerScope) {
    return this.#lane("stopLane", user, chat, lane, control, owner);
  }

  async answer(user: string, run: string, agent: string, call: string, text: string, control?: Control, owner?: OwnerScope) {
    if (this.#press && this.#controls && !control && !owner) return (await this.#track(this.#press(this.#controls.execute, user, { kind: "answer", run, agent, call, text, question: "" }))) === true;
    if (!control || !owner || owner.user !== user || !this.#controls) return false;
    return this.#track(this.#controls.answer(owner, control, run, agent, call, text));
  }

  async retry(user: string, run: string, agent: string, control?: Control, owner?: OwnerScope): Promise<RetryResult> {
    if (this.#press && this.#controls && !control && !owner) {
      const value = await this.#track(this.#press(this.#controls.execute, user, { kind: "retry", run, agent }));
      return value === "now" || value === "again" ? value : null;
    }
    if (!control || !owner || owner.user !== user || !this.#controls) return null;
    return (await this.command(owner, control, { kind: "retry", run, agent })).value;
  }

  async runOn(user: string, run: string, agent: string, on: RunOnChange, control?: Control, owner?: OwnerScope) {
    if (this.#press && this.#controls && !control && !owner) return (await this.#track(this.#press(this.#controls.execute, user, { kind: "runOn", run, agent, on: { ...on } }))) === true;
    if (!control || !owner || owner.user !== user || !this.#controls) return false;
    const answer = await this.command(owner, control, { kind: "runOn", run, agent, on });
    return answer.value === true || answer.receipt.state === "pending";
  }

  async pause(user: string, run: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    const paused = this.#owns(user, run) && this.holds.add(run, "paused");
    // A job's run keeps its id past a restart: its pause is kept for the run that goes on, and the press answers once it is.
    if (paused && this.#runs.get(run)?.what === "job") await this.#keep(user, runHoldKey(run), true);
    // What waits names his hold too.
    if (paused) await this.#heldOn(user, run);
    return paused;
  }

  async letGo(user: string, run: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    const freed = this.#owns(user, run) && this.holds.drop(run, "paused");
    if (freed) await this.#keep(user, runHoldKey(run), false);
    if (freed) await this.#heldOn(user, run);
    return freed;
  }

  say(user: string, run: string, words: string): boolean {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    return this.#owns(user, run) && this.holds.say(run, words);
  }

  async tell(user: string, chat: string, to: string, words: string, options: OwnerWords = {}): Promise<"at-work" | "inbox" | "woken" | "window" | false> {
    const live = this.#live;
    if ((this.#controls && !this.#press) || live === undefined || live.closing() || words.trim() === "") return false;
    const at = { ...(options.session !== undefined ? { session: options.session } : {}), ...(options.turn !== undefined ? { turn: options.turn } : {}) };
    if (to.startsWith("@")) {
      const key = await live.standing.ownerKey(user, chat, to, at);
      return key === undefined ? false : await live.standing.tell(user, chat, key, words, options);
    }
    // No window is found where no session is named or known.
    const said = await (await live.windows(user, chat, at))?.say({ owner: true }, to, words);
    if (said === undefined || !("hear" in said)) return false;
    const life = (await live.life(user, chat, to, at)) ?? "turn";
    return await live.standing.tellWindow(user, chat, to, life, said.hear, words, { ...options, ...(said.weighty === true ? { weighty: true as const } : {}) });
  }

  /** Internal standing-session hold shared by `pauseSession` and the `session` tool. */
  async holdStanding(user: string, chat: string, key: string): Promise<boolean> {
    const paused = this.#live?.standing.pause(user, chat, key) ?? false;
    if (paused) {
      this.#sessionChanges.set(JSON.stringify([user, sessionHoldKey(chat, key)]), crypto.randomUUID());
      await this.#keep(user, sessionHoldKey(chat, key), true);
      await this.#live?.holdsChanged?.(user, { chat, standing: key });
    }
    return paused;
  }

  /** Internal standing-session release shared by `letGoSession` and the `session` tool. */
  async releaseStanding(user: string, chat: string, key: string): Promise<boolean> {
    const freed = this.#live?.standing.letGo(user, chat, key) ?? false;
    if (freed) {
      this.#sessionChanges.set(JSON.stringify([user, sessionHoldKey(chat, key)]), crypto.randomUUID());
      await this.#keep(user, sessionHoldKey(chat, key), false);
      await this.#live?.holdsChanged?.(user, { chat, standing: key });
    }
    return freed;
  }

  /** Internal standing-session stop shared by `stopSession` and the `session` tool. */
  async stopStanding(user: string, chat: string, key: string): Promise<boolean> {
    return (await this.#live?.standing.stop(user, chat, key)) ?? false;
  }

  async pauseSession(user: string, chat: string, key: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    return this.holdStanding(user, chat, key);
  }

  async letGoSession(user: string, chat: string, key: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    return this.releaseStanding(user, chat, key);
  }

  /** A run's hold changed: what waits on its database names it so. */
  async #heldOn(user: string, run: string): Promise<void> {
    const scope = this.#runs.get(run)?.scope;
    if (scope !== undefined) await this.#live?.holdsChanged?.(user, { ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session });
  }

  async stopSession(user: string, chat: string, key: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    return this.stopStanding(user, chat, key);
  }

  async pauseTurn(user: string, chat: string, turn: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    const paused = this.holds.holdTurn(user, chat, turn);
    if (paused) await this.#keep(user, turnHoldKey(chat, turn), true);
    return paused;
  }

  async letGoTurn(user: string, chat: string, turn: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    const freed = this.holds.letGoTurn(user, chat, turn);
    if (freed) await this.#keep(user, turnHoldKey(chat, turn), false);
    if (freed) this.#live?.pokeJobs?.();
    return freed;
  }

  async stopTurn(user: string, chat: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    return (await this.#live?.stopTurn?.(user, chat, turn, options)) ?? false;
  }

  async pauseJob(user: string, job: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    const owns = this.#owns(user, job) || ((await this.#live?.ownsJob?.(user, job)) === true);
    if (!owns || this.#live?.closing()) return false;
    const paused = this.holds.holdJobCause(user, job);
    if (paused) await this.#keep(user, jobCauseHoldKey(job), true);
    if (paused) await this.#heldOn(user, job);
    return paused;
  }

  async letGoJob(user: string, job: string): Promise<boolean> {
    if (this.#controls && !this.#press) return false;
    if (this.#live?.closing()) return false;
    const freed = this.holds.letGoJobCause(user, job);
    if (freed) await this.#keep(user, jobCauseHoldKey(job), false);
    if (freed) await this.#heldOn(user, job);
    if (freed) this.#live?.pokeJobs?.();
    return freed;
  }

  async waiting(user: string, chat?: string): Promise<WaitView[]> {
    return (await this.#live?.waiting(user, chat)) ?? [];
  }

  #owns(user: string, run: string): boolean {
    return this.#runs.get(run)?.scope.user === user;
  }

  subscribe(filter: LiveFilter, listener: (item: LiveItem) => unknown): () => void {
    if (this.#live?.closing()) return () => {};
    const fields: Record<string, JsonValue> = { user: filter.user, ...(filter.chat !== undefined ? { chat: filter.chat } : {}), ...(filter.run !== undefined ? { run: filter.run } : {}) };
    const subscriber: Subscriber = { filter, listener, fields, queue: [], head: 0, behind: new Map(), sending: false, threw: false };
    this.#subscribers.add(subscriber);
    return () => {
      this.#subscribers.delete(subscriber);
      subscriber.queue.length = 0;
      subscriber.head = 0;
      subscriber.behind.clear();
    };
  }

  #joined(run: string, agent: AgentRef): void {
    this.holds.joined(run, agent);
    this.#lifetimes.get(run)?.inactive.delete(agent.id);
    const view = this.#runs.get(run);
    if (view !== undefined && !view.agents.some((known) => known.id === agent.id)) view.agents.push(agent);
  }

  /** Puts `item` in the queue of each subscriber that follows it; the run's way goes on at once. */
  #send(item: LiveItem, scope: RunScope, run: string, backlog: () => number): void {
    for (const subscriber of this.#subscribers) {
      const { filter } = subscriber;
      if (filter.user !== scope.user || (filter.chat !== undefined && filter.chat !== scope.chat) || (filter.run !== undefined && filter.run !== run)) continue;
      const behind = (subscriber.behind.get(run) ?? 0) + 1;
      const most = backlog();
      if (behind > most) {
        this.#cut(subscriber, run, most);
        continue;
      }
      subscriber.behind.set(run, behind);
      subscriber.queue.push({ item, run });
      if (subscriber.sending) continue;
      subscriber.sending = true;
      queueMicrotask(() => void this.#sendOn(subscriber));
    }
  }

  /** Sends the subscriber its queue in turn, each item once the one before it was taken, until the queue is empty or it is dropped. */
  async #sendOn(subscriber: Subscriber): Promise<void> {
    while (subscriber.head < subscriber.queue.length && this.#subscribers.has(subscriber)) {
      const { item, run } = subscriber.queue[subscriber.head++]!;
      if (subscriber.head >= 64 && subscriber.head * 2 >= subscriber.queue.length) {
        subscriber.queue.splice(0, subscriber.head);
        subscriber.head = 0;
      }
      const left = subscriber.behind.get(run)! - 1;
      if (left === 0) subscriber.behind.delete(run);
      else subscriber.behind.set(run, left);
      const taking = this.#hand(subscriber, item);
      if (taking !== undefined) await taking;
    }
    if (subscriber.head >= subscriber.queue.length) {
      subscriber.queue.length = 0;
      subscriber.head = 0;
    }
    subscriber.sending = false;
  }

  /** Drops a subscriber that fell behind past the run's setting, logs it, and tells it how many items it had not taken. */
  #cut(subscriber: Subscriber, run: string, most: number): void {
    // What it had not taken: its queue, and the item that went past the setting.
    const behind = subscriber.queue.length - subscriber.head + 1;
    this.#subscribers.delete(subscriber);
    subscriber.queue.length = 0;
    subscriber.head = 0;
    subscriber.behind.clear();
    this.#log?.warn("A live listener fell behind and was cut off: more of a run's items were left untaken than live.backlog allows.", { ...subscriber.fields, cutAt: run, behind, backlog: most });
    // Told off the run's way too, and at once: a listener stalled on its last item still hears it.
    queueMicrotask(() => void this.#hand(subscriber, { type: "cut", behind }));
  }

  /** Hands `item` to the listener: what it returned, where that is a promise to wait for. A throw, or a promise that fails, is logged once. */
  #hand(subscriber: Subscriber, item: LiveItem): PromiseLike<unknown> | undefined {
    try {
      const taken = subscriber.listener(item);
      if (typeof taken === "object" && taken !== null && "then" in taken && typeof taken.then === "function") {
        return Promise.resolve(taken).then(undefined, (error: unknown) => this.#threw(subscriber, error));
      }
    } catch (error) {
      this.#threw(subscriber, error);
    }
    return undefined;
  }

  /** A listener threw: the page's own trouble. The run goes on and the others still hear; it is logged the first time. */
  #threw(subscriber: Subscriber, error: unknown): void {
    if (subscriber.threw) return;
    subscriber.threw = true;
    this.#log?.warn("A live listener threw; it goes on being sent the items of the runs it follows.", { ...subscriber.fields, error: error instanceof Error ? error.message : String(error) });
  }
}
