// One run's trace (a turn's, a job's or a talk's): every agent of the run writes through the same
// writer, so records are numbered from 1 with no gap across all of them, and each carries the agent
// and the run it belongs to.
import type { AgentRef, RunScope, TraceEvent, TracePort, TraceRecord } from "../contract";
import type { LoopClock, RunHold } from "./types";

/** The agent, run and tool call that started or continued a sub-agent's work. */
export type ParentCall = NonNullable<TraceRecord["parent"]>;

/** A record of an agent's work: every record a run's writer makes names its agent. */
export type AgentRecord = TraceRecord & { agent: AgentRef };

export class RunTrace {
  readonly port: TracePort;
  readonly scope: RunScope;
  readonly run: string;
  readonly clock: LoopClock;
  /** The owner's hand on the run, which every agent of it asks before each request. */
  readonly hold: RunHold | undefined;
  readonly #watchers: ((record: AgentRecord) => void)[] = [];
  readonly #thinkers: ((agent: AgentRef, call: number, thinking: string) => void)[] = [];
  readonly #writers: ((agent: AgentRef, call: number, text: string) => void)[] = [];
  #seq = 0;
  /** Each agent of the run's ratio, by its handle, as its runner counts it (`AgentRunner`). */
  readonly #ratios = new Map<string, () => number>();

  constructor(port: TracePort, scope: RunScope, run: string, clock: LoopClock, hold?: RunHold) {
    this.port = port;
    this.scope = scope;
    this.run = run;
    this.clock = clock;
    this.hold = hold;
  }

  /** An agent of the run is counted at `ratio`: the characters to a token of its connection's reports, else the user's setting (its runner's own count). */
  counts(agent: string, ratio: () => number): void {
    this.#ratios.set(agent, ratio);
  }

  /** The characters to a token an agent of the run is counted at, so that what its tools tell it is told at its own; undefined for a handle no runner of the run counts. */
  ratioOf(agent: string): number | undefined {
    return this.#ratios.get(agent)?.();
  }

  /** Also gives every record to `watcher`, after the port: the progress clock follows what agents do. */
  watch(watcher: (record: AgentRecord) => void): void {
    this.#watchers.push(watcher);
  }

  /** Also gives every piece of an agent's thinking to `watcher`, after the port, as it streams: the chat's thinking block follows it. */
  watchThinking(watcher: (agent: AgentRef, call: number, thinking: string) => void): void {
    this.#thinkers.push(watcher);
  }

  /** Also gives every piece of an agent's text to `watcher`, after the port, as it streams: a talk's answer follows it. */
  watchText(watcher: (agent: AgentRef, call: number, text: string) => void): void {
    this.#writers.push(watcher);
  }

  event(agent: AgentRef, parent: ParentCall | undefined, event: TraceEvent): void {
    this.#seq += 1;
    const record: AgentRecord = { seq: this.#seq, run: this.run, scope: this.scope, at: this.clock.now(), agent, ...(parent ? { parent } : {}), event };
    this.port.event(record);
    for (const watcher of this.#watchers) watcher(record);
  }

  /** A record of the host's word in the run, with no agent (the owner's words said to a standing session or into a window): numbered with the run's records; no watcher is given it. */
  host(event: TraceEvent): void {
    this.#seq += 1;
    this.port.event({ seq: this.#seq, run: this.run, scope: this.scope, at: this.clock.now(), event });
  }

  /** A piece of an agent's streaming text or thinking, carrying the agent's key where it has one (a standing session's, a lead's). */
  delta(agent: AgentRef, call: number, piece: { text: string } | { thinking: string }): void {
    this.port.delta({ run: this.run, agent: agent.id, call, ...piece, at: this.clock.now(), ...(agent.key !== undefined ? { key: agent.key } : {}) });
    if ("thinking" in piece) for (const watcher of this.#thinkers) watcher(agent, call, piece.thinking);
    else for (const watcher of this.#writers) watcher(agent, call, piece.text);
  }
}
