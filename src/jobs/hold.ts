// §5.1. The Pi Durable beforeTurn gate reads these holds via Runner. A committed
// owner hold composes with legacy and internal reasons on the same gate.
// The owner's hand on the runs going on (§14 Live, §13.5 Jobs; C-19): a run held makes no further
// request, in any of its agents, until it is let go, and what the owner says to a run is heard by its
// main agent at its next request as his words. A run is held for one of three reasons that stand
// apart: the owner paused it, every job is held (the Jobs page's switch), or a job reached the point
// it asks the owner about. Held for one, let go of that one, it stays held for the others. Nothing
// here decides anything by itself: each change is the owner's press, or a job's own start naming an
// ask point; the runner only waits where it is told to. Beside the runs, the owner holds one standing
// session of a chat apart (release 1.2.2): its agent waits before each request, in whatever run its
// stretch counts to, while the rest of the run goes on. A piece of a session's work runs in a run of
// its own, which is held too while a run of the turn it is tagged with is held.
import type { AgentRef, RunScope } from "../contract";
import type { RunHold } from "../loop";

/** Why a run is held: the owner paused it; every job is held; a job reached the point it asks him about. */
export type HoldReason = "paused" | "all" | "asking";

/** One run's state: what holds it, who hears the owner, what he said and has not been heard, and who is told when it is held or let go. */
interface RunState {
  readonly reasons: Set<HoldReason | "owner">;
  /** The run's main agent: the first agent that appeared in it, which hears the owner. */
  main: string | undefined;
  readonly said: string[];
  /** Settles when the run is held or let go, and is replaced then. */
  changed: PromiseWithResolvers<void>;
  readonly watchers: Set<(held: boolean) => void>;
}

/** Settles when `signal` aborts; `off` takes the listener away once the wait is over, so waiting leaves none behind. */
function aborted(signal: AbortSignal): { promise: Promise<void>; off(): void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  const onAbort = (): void => resolve();
  if (signal.aborted) resolve();
  else signal.addEventListener("abort", onAbort, { once: true });
  return { promise, off: () => signal.removeEventListener("abort", onAbort) };
}

/** What a standing session's hold is kept by, apart from every run's id. */
function sessionHold(user: string, chat: string, key: string): string {
  return `session ${JSON.stringify([user, chat, key])}`;
}

/** What a turn-tag hold is kept by, apart from every run's id (`LiveApi.pauseTurn`). */
export function turnHold(user: string, chat: string, turn: string): string {
  return `turn ${JSON.stringify([user, chat, turn])}`;
}

/** What a job-cause hold is kept by, apart from every run's id (`LiveApi.pauseJob`). */
export function jobCauseHold(user: string, job: string): string {
  return `job-cause ${JSON.stringify([user, job])}`;
}

export type HoldSelector =
  | { kind: "lane" | "turn"; chat: string; id: string }
  | { kind: "session"; chat: string; id: string; incarnation: string }
  | { kind: "run"; id: string; generation: string }
  | { kind: "job"; id: string; generation: string };

/** The host aborts this binding synchronously before reusing the live address.
 * lifetime is stable across a restart of the same branch and selector. */
export interface Activation {
  readonly lifetime: string;
  readonly signal: AbortSignal;
}

interface Publication {
  address: string;
  signal: AbortSignal;
  revision: number;
  held: boolean;
  pending: Set<number>;
  retire(): void;
}

function laneHold(user: string, chat: string, lane: string): string {
  return `lane ${JSON.stringify([user, chat, lane])}`;
}

function liveAlias(user: string, selector: HoldSelector) {
  switch (selector.kind) {
    case "lane": return laneHold(user, selector.chat, selector.id);
    case "session": return sessionHold(user, selector.chat, selector.id);
    case "turn": return turnHold(user, selector.chat, selector.id);
    case "job": return jobCauseHold(user, selector.id);
    case "run": return selector.id;
  }
}

export class Holds {
  readonly #runs = new Map<string, RunState>();
  readonly #also = new Map<string, () => readonly string[]>();

  /** Read the same effective bindings that gate a job or a tagged piece. */
  boundReasons(run: string): ("turn" | "job" | "run")[] | undefined {
    return this.#also.get(run)?.().filter((id) => this.held(id)).map((id) =>
      id.startsWith("turn ") ? "turn" : id.startsWith("job-cause ") ? "job" : "run");
  }

  // Only the active publication owns the legacy gate. The Pi address includes
  // the lifetime, branch and full selector. Old completions retain their own
  // publication object and cannot acquire a replacement's gate.
  readonly #owners = new Map<string, Publication>();

  #bind(user: string, selector: HoldSelector, address: string, signal: AbortSignal) {
    const id = liveAlias(user, selector);
    if (signal.aborted) throw new Error("hold_retired");
    const active = this.#owners.get(id);
    if (active) {
      if (active.address !== address || active.signal !== signal) throw new Error("hold_binding");
      return active;
    }
    const publication: Publication = {
      address, signal, revision: -1, held: false, pending: new Set(),
      retire: () => {
        signal.removeEventListener("abort", publication.retire);
        if (this.#owners.get(id) !== publication) return;
        this.#owners.delete(id);
        this.drop(id, "owner");
      },
    };
    this.#owners.set(id, publication);
    signal.addEventListener("abort", publication.retire, { once: true });
    return publication;
  }

  /** A pending pause blocks the existing request gate before Pi can publish
   * its commit. A release cannot wake work until the commit has succeeded. */
  publication(user: string, selector: HoldSelector, address: string, signal: AbortSignal) {
    const id = liveAlias(user, selector);
    const state = this.#bind(user, selector, address, signal);
    const active = () => !signal.aborted && this.#owners.get(id) === state;
    const refresh = () => {
      if (state.held || state.pending.size) this.add(id, "owner");
      else this.drop(id, "owner");
    };
    const publish = (revision: number, held: boolean) => {
      if (!active() || revision <= state.revision) return false;
      state.revision = revision;
      state.held = held;
      for (const n of state.pending) if (n <= revision) state.pending.delete(n);
      refresh();
      return true;
    };
    return {
      active, publish,
      stage(revision: number, held: boolean) {
        if (!active() || revision <= state.revision) throw new Error("hold_retired");
        if (held) {
          state.pending.add(revision);
          refresh();
        }
        return (committed: boolean) => {
          if (committed) return publish(revision, held);
          if (active() && state.pending.delete(revision)) refresh();
          return false;
        };
      },
    };
  }

  laneHeld(user: string, chat: string, lane: string): boolean {
    return this.held(laneHold(user, chat, lane));
  }

  #agentIds(agent: AgentRef, scope: RunScope): string[] {
    if (scope.chat === undefined) return [];
    const ids: string[] = [];
    if (agent.key !== undefined) ids.push(sessionHold(scope.user, scope.chat, agent.key));
    if (agent.agentLane !== undefined) ids.push(laneHold(scope.user, scope.chat, agent.agentLane));
    return ids;
  }

  /** What loads a user's holds kept past a restart, where something keeps them (the live hub's store); each user's load, once. */
  #load: ((user: string) => Promise<void>) | undefined;
  readonly #loaded = new Map<string, Promise<void>>();

  /** Gives what loads a user's holds kept past a restart (the owner's pause of a session, of a job). */
  loadWith(load: (user: string) => Promise<void>): void {
    this.#load = load;
  }

  /** Settles once the user's holds kept past a restart are in, loaded at the first ask: asked before an agent of his makes its first request. */
  ready(user: string): Promise<void> {
    const load = this.#load;
    if (load === undefined) return Promise.resolve();
    let loaded = this.#loaded.get(user);
    if (loaded === undefined) {
      loaded = load(user);
      this.#loaded.set(user, loaded);
    }
    return loaded;
  }

  /**
   * The hold of one run, for the runner that works in it: a run that is not held or has gone is simply
   * not held. Its agent with a key is held apart too where the owner held that session. `also`, the
   * runs whose hold holds it as well, asked each time (the run of the turn a piece of a session's
   * work is tagged with, while that turn's run is open); what the owner says goes to its own run alone.
   */
  of(run: string, also?: () => readonly string[]): RunHold {
    if (also) this.#also.set(run, also);
    const agent: RunHold["agent"] = (agent, scope) => {
      const own = this.#agentIds(agent, scope);
      if (!own.some((id) => this.held(id))) return undefined;
      const ids = () => [...own, run, ...(also?.() ?? [])];
      const holds = this;
      return {
        get held() { return ids().some((id) => holds.held(id)); },
        reason: "paused",
        until: (signal) => this.#untilNone(ids, signal),
        said: () => [],
      };
    };
    if (also === undefined) return this.#bare(run, agent);
    const holds = this;
    const ids = (): string[] => [run, ...also()];
    return {
      get held(): boolean {
        return ids().some((id) => holds.held(id));
      },
      get reason(): HoldReason | undefined {
        for (const id of ids()) {
          const reason = holds.reasonOf(id);
          if (reason !== undefined) return reason;
        }
        return undefined;
      },
      until: (signal: AbortSignal) => holds.#untilNone(ids, signal),
      said: (who: AgentRef) => holds.#taken(run, who),
      agent,
    };
  }

  #bare(id: string, agent?: RunHold["agent"]): RunHold {
    const holds = this;
    return {
      get held(): boolean {
        return holds.held(id);
      },
      get reason(): HoldReason | undefined {
        return holds.reasonOf(id);
      },
      until: (signal: AbortSignal) => holds.#until(id, signal),
      said: (who: AgentRef) => holds.#taken(id, who),
      ...(agent !== undefined ? { agent } : {}),
    };
  }

  /** Why the run is held, the owner's pause first, then every job held, then a job's ask; none where it is not held. */
  reasonOf(run: string): HoldReason | undefined {
    const reasons = this.#runs.get(run)?.reasons;
    if (reasons === undefined) return undefined;
    if (reasons.has("owner")) return "paused";
    return (["paused", "all", "asking"] as const).find((reason) => reasons.has(reason));
  }

  /** Holds one standing session of a chat apart (`LiveApi.pauseSession`): false where it was held already. */
  holdSession(user: string, chat: string, key: string): boolean {
    return this.add(sessionHold(user, chat, key), "paused");
  }

  /** Lets the owner's hold of one standing session go: false where there was none. */
  letGoSession(user: string, chat: string, key: string): boolean {
    const id = sessionHold(user, chat, key);
    const dropped = this.drop(id, "paused");
    if (dropped && !this.held(id) && !this.#owners.has(id)) this.close(id);
    return dropped;
  }

  /** Whether the owner holds one standing session now. */
  sessionHeld(user: string, chat: string, key: string): boolean {
    return this.held(sessionHold(user, chat, key));
  }

  /** Holds every piece tagged with `turn` in `chat` (`LiveApi.pauseTurn`): false where held already. */
  holdTurn(user: string, chat: string, turn: string): boolean {
    return this.add(turnHold(user, chat, turn), "paused");
  }

  /** Lets the hold of `turn` in `chat` go: false where there was none. */
  letGoTurn(user: string, chat: string, turn: string): boolean {
    const id = turnHold(user, chat, turn);
    const dropped = this.drop(id, "paused");
    if (dropped && !this.held(id) && !this.#owners.has(id)) this.close(id);
    return dropped;
  }

  /** Whether `turn` in `chat` is held now. */
  turnHeld(user: string, chat: string, turn: string): boolean {
    return this.held(turnHold(user, chat, turn));
  }

  /** Holds a job's run and every piece it caused (`LiveApi.pauseJob`): false where held already. */
  holdJobCause(user: string, job: string): boolean {
    return this.add(jobCauseHold(user, job), "paused");
  }

  /** Lets the hold of a job's run and every piece it caused go: false where there was none. */
  letGoJobCause(user: string, job: string): boolean {
    const id = jobCauseHold(user, job);
    const dropped = this.drop(id, "paused");
    if (dropped && !this.held(id) && !this.#owners.has(id)) this.close(id);
    return dropped;
  }

  /** Whether a job's run and every piece it caused are held now. */
  jobCauseHeld(user: string, job: string): boolean {
    return this.held(jobCauseHold(user, job));
  }

  /** Whether the run is held, for any reason. */
  held(run: string): boolean {
    return (this.#runs.get(run)?.reasons.size ?? 0) > 0;
  }

  /** Whether the run is held for this reason. */
  heldFor(run: string, reason: HoldReason): boolean {
    const reasons = this.#runs.get(run)?.reasons;
    return !!reasons && (reasons.has(reason) || (reason === "paused" && reasons.has("owner")));
  }

  /** Holds the run for `reason`: false where it already was. */
  add(run: string, reason: HoldReason | "owner"): boolean {
    const state = this.#state(run);
    if (state.reasons.has(reason)) return false;
    const was = state.reasons.size > 0;
    state.reasons.add(reason);
    this.#changed(state, was);
    return true;
  }

  /** Lets the run go of `reason`: false where it was not held for it. The run goes on once nothing holds it. */
  drop(run: string, reason: HoldReason | "owner"): boolean {
    const state = this.#runs.get(run);
    if (state === undefined || !state.reasons.delete(reason)) return false;
    this.#changed(state, true);
    return true;
  }

  /** The owner's words to the run's main agent, heard at its next request; false for none. */
  say(run: string, words: string): boolean {
    if (words.trim() === "") return false;
    this.#state(run).said.push(words);
    return true;
  }

  /** An agent appeared in the run: the first is its main agent. */
  joined(run: string, agent: AgentRef): void {
    const state = this.#state(run);
    state.main ??= agent.id;
  }

  /** The run ended: nothing of it is kept, and a runner still waiting on it is let go. */
  close(run: string): void {
    this.#owners.get(run)?.retire();
    this.#also.delete(run);
    const state = this.#runs.get(run);
    if (state === undefined) return;
    this.#runs.delete(run);
    state.reasons.clear();
    state.changed.resolve();
  }

  /** Tells `told` each time the run becomes held or is let go of its last reason, until the returned function is called. */
  watch(run: string, told: (held: boolean) => void): () => void {
    const state = this.#state(run);
    state.watchers.add(told);
    return () => state.watchers.delete(told);
  }

  #state(run: string): RunState {
    let state = this.#runs.get(run);
    if (state === undefined) {
      state = { reasons: new Set(), main: undefined, said: [], changed: Promise.withResolvers<void>(), watchers: new Set() };
      this.#runs.set(run, state);
    }
    return state;
  }

  /** The run was held or let go: whoever waits is woken, and whoever watches is told when it went from one state to the other. */
  #changed(state: RunState, was: boolean): void {
    const woken = state.changed;
    state.changed = Promise.withResolvers<void>();
    woken.resolve();
    const now = state.reasons.size > 0;
    if (now !== was) for (const told of [...state.watchers]) told(now);
  }

  async #until(run: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      const state = this.#runs.get(run);
      if (state === undefined || state.reasons.size === 0 || signal.aborted) return;
      const stop = aborted(signal);
      try {
        await Promise.race([state.changed.promise, stop.promise]);
      } finally {
        stop.off();
      }
    }
  }

  /** Settles once none of the runs `ids` names now is held, or `signal` aborts. */
  async #untilNone(ids: () => readonly string[], signal: AbortSignal): Promise<void> {
    for (;;) {
      const held = ids().flatMap((id) => {
        const state = this.#runs.get(id);
        return state !== undefined && state.reasons.size > 0 ? [state.changed.promise] : [];
      });
      if (held.length === 0 || signal.aborted) return;
      const stop = aborted(signal);
      try {
        await Promise.race([...held, stop.promise]);
      } finally {
        stop.off();
      }
    }
  }

  #taken(run: string, agent: AgentRef): string[] {
    const state = this.#runs.get(run);
    if (state === undefined || state.said.length === 0) return [];
    state.main ??= agent.id;
    return state.main === agent.id ? state.said.splice(0) : [];
  }
}
