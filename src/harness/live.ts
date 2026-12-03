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
// of one session apart from its run, his stop of its stretch; and which of them work in each run. And
// his hand on a lane of the chat: his hold of every agent of it, and his stop of its sessions at work.
import type { AgentRef, JsonValue, LiveApi, LiveFilter, LiveItem, Log, PlayerAsk, RunOnChange, RunScope, RunView, TracePort } from "../contract";
import { Holds } from "../jobs/hold";
import type { RunHold, RunsOn } from "../loop";
import type { Standing } from "../standing/standing";
import type { SharedWindows, WindowLife } from "../windows/api";
import { TRACE } from "./settings/trace";

/** What the hub reaches the chat's standing sessions and shared windows by (RPH 3.6 gives it, once they are made: `LiveHub.connect`). */
export interface LiveDeps {
  standing: Standing;
  /** The shared windows the chat holds now: those of its turn at work, else its scenes' and its own at its head. */
  windows(user: string, chat: string): Promise<SharedWindows>;
  /** The life of a window of the chat, for the record of the owner's words said into it; undefined where it is not known at the chat's head (the window of a turn at work). */
  life(user: string, chat: string, window: string): Promise<WindowLife | undefined>;
  /** Whether the user has a connection of that name or id (`LiveApi.runOn`). */
  connection(user: string, connection: string): Promise<boolean>;
  /** What an agent runs on once the owner changed it (`LiveApi.runOn`), found from what it runs on now: a connection by its name or id, on its own model unless one is named; the model layer's. */
  moves(scope: RunScope, change: RunOnChange, current: RunsOn): Promise<RunsOn>;
}

export interface LiveHubOptions {
  /** Where a listener that throws, or that is cut off, is reported. */
  log?: Log;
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
  /** How many of each run's items are in its queue, by the run. */
  readonly behind: Map<string, number>;
  /** Whether its queue is being sent now: a new item then waits its turn. */
  sending: boolean;
  /** Whether it has thrown before: that is logged once. */
  threw: boolean;
}

/** An ask's key in its run: the asking agent's handle and its call, which `ask` keeps it by and `answer` finds it by. */
function askKey(agent: string, call: string): string {
  return JSON.stringify([agent, call]);
}

export class LiveHub implements LiveApi {
  readonly #runs = new Map<string, Omit<RunView, "held" | "sessions" | "asking">>();
  /** The asks of each run's agents waiting on the player (`say` to `@player` with `wait`), by the asking agent's handle and its call. */
  readonly #asks = new Map<string, Map<string, { ask: PlayerAsk; answered(text: string | undefined): void }>>();
  /** The shared windows each run going opened, by its run: the owner's words reach a window of any of them (`tell`). */
  readonly #shared = new Map<string, SharedWindows>();
  /** The owner's hand on each run going on (C-19). */
  readonly holds = new Holds();
  readonly #subscribers = new Set<Subscriber>();
  readonly #log: Log | undefined;
  #live: LiveDeps | undefined;

  constructor(options: LiveHubOptions = {}) {
    this.#log = options.log;
  }

  /** The chat's standing sessions and shared windows, made after the hub (they hold its `holds`): until then, the owner's words reach none. */
  connect(live: LiveDeps): void {
    this.#live = live;
    this.holds.moves = (scope, change, current) => live.moves(scope, change, current);
  }

  /**
   * A trace port that gives every record and piece to `port`, then to the subscribers whose filter
   * takes it. `backlog` is the run's own `live.backlog`, read where the run holds its settings;
   * absent, the setting's default.
   */
  tee(port: TracePort, scope: RunScope, backlog: () => number = () => TRACE.liveBacklog.default): TracePort {
    return {
      event: (record) => {
        port.event(record);
        if (record.event.kind === "agent_started" && record.agent !== undefined) this.#joined(record.run, record.agent);
        this.#send({ type: "event", record }, record.scope, record.run, backlog);
      },
      delta: (delta) => {
        port.delta(delta);
        this.#send({ type: "delta", scope, delta }, scope, delta.run, backlog);
      },
      flush: () => port.flush(),
    };
  }

  /** A run began. */
  started(view: Omit<RunView, "held" | "sessions" | "asking">): void {
    this.#runs.set(view.run, { ...view, agents: [...view.agents] });
  }

  /** The shared windows a run going opened, once it has them: the owner's words reach a window of theirs while it goes on. */
  shared(run: string, windows: SharedWindows): void {
    this.#shared.set(run, windows);
  }

  /** A run ended: an ask of it still waiting is answered with nothing, and its windows are reached through it no more. */
  ended(run: string): void {
    this.#runs.delete(run);
    this.#shared.delete(run);
    this.holds.close(run);
    const asks = this.#asks.get(run);
    this.#asks.delete(run);
    for (const { answered } of asks?.values() ?? []) answered(undefined);
  }

  /**
   * An agent of `run` puts words before the player and waits on his answer (`say` to `@player` with
   * `wait`): listed in the run's view (`RunView.asking`) until he answers (`answer`), the agent's work
   * stops (`signal`), or the run ends. His words, `""` where he says go on with none; undefined where
   * no answer came, at once where the run is not going on.
   */
  ask(run: string, ask: PlayerAsk, signal: AbortSignal): Promise<string | undefined> {
    if (!this.#runs.has(run) || signal.aborted) return Promise.resolve(undefined);
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    let asks = this.#asks.get(run);
    if (asks === undefined) this.#asks.set(run, (asks = new Map()));
    const key = askKey(ask.agent.id, ask.call);
    const onAbort = (): void => answered(undefined);
    const answered = (text: string | undefined): void => {
      signal.removeEventListener("abort", onAbort);
      if (this.#asks.get(run)?.get(key)?.answered === answered) this.#asks.get(run)?.delete(key);
      resolve(text);
    };
    asks.set(key, { ask: { ...ask, agent: { ...ask.agent }, ...(ask.attach !== undefined ? { attach: [...ask.attach] } : {}) }, answered });
    signal.addEventListener("abort", onAbort, { once: true });
    return promise;
  }

  /** What the hub holds now: the runs going on, the listeners, and the items waiting in their queues. */
  heldNow(): { runs: number; listeners: number; waiting: number } {
    let waiting = 0;
    for (const subscriber of this.#subscribers) waiting += subscriber.queue.length;
    return { runs: this.#runs.size, listeners: this.#subscribers.size, waiting };
  }

  running(user: string): RunView[] {
    return [...this.#runs.values()]
      .filter((view) => view.scope.user === user)
      .map((view) => ({ ...view, agents: [...view.agents], held: this.holds.held(view.run), sessions: this.#live?.standing.atWork(view.run) ?? [], asking: [...(this.#asks.get(view.run)?.values() ?? [])].map(({ ask }) => ({ ...ask })) }));
  }

  /** The owner's hand on a run, for the runners that work in it. */
  hold(run: string): RunHold {
    return this.holds.of(run);
  }

  pause(user: string, run: string): boolean {
    return this.#owns(user, run) && this.holds.add(run, "paused");
  }

  letGo(user: string, run: string): boolean {
    return this.#owns(user, run) && this.holds.drop(run, "paused");
  }

  say(user: string, run: string, words: string): boolean {
    return this.#owns(user, run) && this.holds.say(run, words);
  }

  answer(user: string, run: string, agent: string, call: string, text: string): boolean {
    const asked = this.#owns(user, run) ? this.#asks.get(run)?.get(askKey(agent, call)) : undefined;
    if (asked === undefined) return false;
    asked.answered(text);
    return true;
  }

  async retry(user: string, run: string, agent: string): Promise<"now" | "again" | null> {
    if (!this.#owns(user, run)) return null;
    if (this.holds.retryNow(run, agent)) return "now";
    return this.#live?.standing.again(run, agent) === true ? "again" : null;
  }

  async runOn(user: string, run: string, agent: string, on: RunOnChange): Promise<boolean> {
    const live = this.#live;
    const ref = this.#owns(user, run) ? this.#runs.get(run)?.agents.find((one) => one.id === agent) : undefined;
    if (live === undefined || ref === undefined) return false;
    if (on.connection !== undefined && !(await live.connection(user, on.connection))) return false;
    // The run may have ended while his connections were read.
    if (!this.#runs.has(run)) return false;
    this.holds.runOn(run, ref.key ?? ref.id, on);
    return true;
  }

  async tell(user: string, chat: string, to: string, words: string, options: { wake?: boolean; urgent?: boolean } = {}): Promise<"at-work" | "inbox" | "woken" | "window" | false> {
    const live = this.#live;
    if (live === undefined || words.trim() === "") return false;
    if (to.startsWith("@")) {
      const key = await live.standing.ownerKey(user, chat, to);
      return key === undefined ? false : await live.standing.tell(user, chat, key, words, options);
    }
    // The windows of the chat's turn at work, or those at its head; then those of every other run of the chat going (an off-screen job's among them): the first that holds a window of that name takes the words.
    const runs = [...this.#runs.values()].filter((view) => view.scope.user === user && view.scope.chat === chat).flatMap((view) => this.#shared.get(view.run) ?? []);
    for (const windows of new Set([await live.windows(user, chat), ...runs])) {
      const said = await windows.say({ owner: true }, to, words);
      if (!("hear" in said)) continue;
      const life = (await live.life(user, chat, to)) ?? "turn";
      return await live.standing.tellWindow(user, chat, to, life, said.hear, words, options);
    }
    return false;
  }

  pauseSession(user: string, chat: string, key: string): boolean {
    return this.#live?.standing.pause(user, chat, key) ?? false;
  }

  letGoSession(user: string, chat: string, key: string): boolean {
    return this.#live?.standing.letGo(user, chat, key) ?? false;
  }

  stopSession(user: string, chat: string, key: string): boolean {
    return this.#live?.standing.stop(user, chat, key) ?? false;
  }

  pauseLane(user: string, chat: string, lane: string): boolean {
    return this.holds.holdLane(user, chat, lane);
  }

  letGoLane(user: string, chat: string, lane: string): boolean {
    return this.holds.letGoLane(user, chat, lane);
  }

  stopLane(user: string, chat: string, lane: string): boolean {
    return this.#live?.standing.stopLane(user, chat, lane) ?? false;
  }

  #owns(user: string, run: string): boolean {
    return this.#runs.get(run)?.scope.user === user;
  }

  subscribe(filter: LiveFilter, listener: (item: LiveItem) => unknown): () => void {
    const fields: Record<string, JsonValue> = { user: filter.user, ...(filter.chat !== undefined ? { chat: filter.chat } : {}), ...(filter.run !== undefined ? { run: filter.run } : {}) };
    const subscriber: Subscriber = { filter, listener, fields, queue: [], behind: new Map(), sending: false, threw: false };
    this.#subscribers.add(subscriber);
    return () => {
      this.#subscribers.delete(subscriber);
      subscriber.queue.length = 0;
      subscriber.behind.clear();
    };
  }

  #joined(run: string, agent: AgentRef): void {
    this.holds.joined(run, agent);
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
    while (subscriber.queue.length > 0 && this.#subscribers.has(subscriber)) {
      const { item, run } = subscriber.queue.shift()!;
      const left = subscriber.behind.get(run)! - 1;
      if (left === 0) subscriber.behind.delete(run);
      else subscriber.behind.set(run, left);
      const taking = this.#hand(subscriber, item);
      if (taking !== undefined) await taking;
    }
    subscriber.sending = false;
  }

  /** Drops a subscriber that fell behind past the run's setting, logs it, and tells it how many items it had not taken. */
  #cut(subscriber: Subscriber, run: string, most: number): void {
    // What it had not taken: its queue, and the item that went past the setting.
    const behind = subscriber.queue.length + 1;
    this.#subscribers.delete(subscriber);
    subscriber.queue.length = 0;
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
