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
import type { AgentRef } from "../contract";
import type { RunHold } from "../loop";

/** Why a run is held: the owner paused it; every job is held; a job reached the point it asks him about. */
export type HoldReason = "paused" | "all" | "asking";

/** One run's state: what holds it, who hears the owner, what he said and has not been heard, and who is told when it is held or let go. */
interface RunState {
  readonly reasons: Set<HoldReason>;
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

export class Holds {
  readonly #runs = new Map<string, RunState>();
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
    const agent: RunHold["agent"] = (agent, scope) => {
      const id = agent.key === undefined || scope.chat === undefined ? undefined : sessionHold(scope.user, scope.chat, agent.key);
      return id !== undefined && this.held(id) ? this.#bare(id) : undefined;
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
    if (dropped && !this.held(id)) this.close(id);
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
    if (dropped && !this.held(id)) this.close(id);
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
    if (dropped && !this.held(id)) this.close(id);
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
    return this.#runs.get(run)?.reasons.has(reason) ?? false;
  }

  /** Holds the run for `reason`: false where it already was. */
  add(run: string, reason: HoldReason): boolean {
    const state = this.#state(run);
    if (state.reasons.has(reason)) return false;
    const was = state.reasons.size > 0;
    state.reasons.add(reason);
    this.#changed(state, was);
    return true;
  }

  /** Lets the run go of `reason`: false where it was not held for it. The run goes on once nothing holds it. */
  drop(run: string, reason: HoldReason): boolean {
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
