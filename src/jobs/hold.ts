// The owner's hand on the runs going on (§14 Live, §13.5 Jobs; C-19): a run held makes no further
// request, in any of its agents, until it is let go, and what the owner says to a run is heard by its
// main agent at its next request as his words. A run is held for one of three reasons that stand
// apart: the owner paused it, every job is held (the Jobs page's switch), or a job reached the point
// it asks the owner about. Held for one, let go of that one, it stays held for the others. Nothing
// here decides anything by itself: each change is the owner's press, or a job's own start naming an
// ask point; the runner only waits where it is told to. Beside the runs, the owner holds one standing
// session of a chat apart (release 1.2.2), or one lane of a chat (every agent of it whose `agentLane`
// is that lane: a standing session, a one-off helper, a job's agent): such an agent waits before each
// request, in whatever run it works in, while the rest of the run goes on. An agent held by its
// session's pause and its lane's both stays held until both are let go.
import type { AgentRef, RunOnChange, RunScope } from "../contract";
import type { RunHold, RunsOn } from "../loop";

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

/** What the owner's hold of one lane of a chat is kept by, apart from every run's and every session's. */
function laneHold(user: string, chat: string, lane: string): string {
  return `lane ${JSON.stringify([user, chat, lane])}`;
}

export class Holds {
  readonly #runs = new Map<string, RunState>();
  /** The waits of agents to make a failed call again, each cut short by the owner's press, by the run and the agent's handle. */
  readonly #retries = new Map<string, () => void>();
  /** What the owner changed an agent of a run to run on for the rest of the run, by the run, then by the agent's key or, where it has none, its handle; with how many times he changed it. */
  readonly #runsOn = new Map<string, Map<string, { change: RunOnChange; version: number }>>();
  /** Finds what an agent runs on once the owner changed it, from what it runs on now: the model layer's, given once there is one (`LiveHub.connect`). */
  moves: ((scope: RunScope, change: RunOnChange, current: RunsOn) => Promise<RunsOn>) | undefined;

  /** The hold of one run, for the runner that works in it: a run that is not held or has gone is simply not held. Its agent is held apart too where the owner held its session (by its key) or its lane; its wait to make a failed call again is his to cut short; what it runs on is his to change. */
  of(run: string): RunHold {
    return this.#bare(run, {
      agent: (agent, scope) => {
        if (scope.chat === undefined) return undefined;
        const ids = [...(agent.key !== undefined ? [sessionHold(scope.user, scope.chat, agent.key)] : []), ...(agent.agentLane !== undefined ? [laneHold(scope.user, scope.chat, agent.agentLane)] : [])];
        return ids.some((id) => this.held(id)) ? this.#any(ids) : undefined;
      },
      retrying: (agent, now) => {
        const key = JSON.stringify([run, agent.id]);
        this.#retries.set(key, now);
        return () => {
          if (this.#retries.get(key) === now) this.#retries.delete(key);
        };
      },
      runsOn: (agent, scope) => {
        const changed = this.#runsOn.get(run)?.get(agent.key ?? agent.id);
        const moves = this.moves;
        if (changed === undefined || moves === undefined) return undefined;
        return { version: changed.version, change: changed.change, on: (current) => moves(scope, changed.change, current) };
      },
    });
  }

  /** The owner changed what an agent of the run runs on (`LiveApi.runOn`), by its key or handle (`who`): each field he left out stays as his last change of it set it, but a connection changed without a model runs on its own model. */
  runOn(run: string, who: string, change: RunOnChange): void {
    let agents = this.#runsOn.get(run);
    if (agents === undefined) this.#runsOn.set(run, (agents = new Map()));
    const was = agents.get(who);
    const { model: _model, ...kept } = was?.change ?? {};
    agents.set(who, { change: { ...(change.connection !== undefined ? kept : was?.change), ...change }, version: (was?.version ?? 0) + 1 });
  }

  /** The owner's press to make an agent's failed call again now (`LiveApi.retry`): its wait ends. False where it waits for no such call. */
  retryNow(run: string, agent: string): boolean {
    const now = this.#retries.get(JSON.stringify([run, agent]));
    if (now === undefined) return false;
    now();
    return true;
  }

  /** A hold that stands while any of `ids` holds: the agent goes on once each is let go. The owner's words are said to a run, never to a session or a lane. */
  #any(ids: readonly string[]): RunHold {
    const holds = this;
    return {
      get held(): boolean {
        return ids.some((id) => holds.held(id));
      },
      until: async (signal: AbortSignal) => {
        for (;;) {
          const id = ids.find((one) => holds.held(one));
          if (id === undefined || signal.aborted) return;
          await holds.#until(id, signal);
        }
      },
      said: () => [],
    };
  }

  #bare(id: string, extra: Pick<RunHold, "agent" | "retrying" | "runsOn"> = {}): RunHold {
    const holds = this;
    return {
      get held(): boolean {
        return holds.held(id);
      },
      until: (signal: AbortSignal) => holds.#until(id, signal),
      said: (who: AgentRef) => holds.#taken(id, who),
      ...extra,
    };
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

  /** Holds one lane of a chat (`LiveApi.pauseLane`): false where it was held already. */
  holdLane(user: string, chat: string, lane: string): boolean {
    return this.add(laneHold(user, chat, lane), "paused");
  }

  /** Lets the owner's hold of one lane go: false where there was none. */
  letGoLane(user: string, chat: string, lane: string): boolean {
    const id = laneHold(user, chat, lane);
    const dropped = this.drop(id, "paused");
    if (dropped && !this.held(id)) this.close(id);
    return dropped;
  }

  /** Whether the owner holds one lane of a chat now. */
  laneHeld(user: string, chat: string, lane: string): boolean {
    return this.held(laneHold(user, chat, lane));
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
    this.#runsOn.delete(run);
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

  #taken(run: string, agent: AgentRef): string[] {
    const state = this.#runs.get(run);
    if (state === undefined || state.said.length === 0) return [];
    state.main ??= agent.id;
    return state.main === agent.id ? state.said.splice(0) : [];
  }
}
