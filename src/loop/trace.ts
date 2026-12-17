// One run's trace (a turn's, a job's or a talk's): every agent of the run writes through the same
// writer, so records are numbered from 1 with no gap across all of them, and each carries the agent
// and the run it belongs to. Pi AI's Responses stream (§13.4) puts either a summary or raw reasoning
// in `thinking`; only the completed provider item kept for replay distinguishes them.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { TelemetryContext, TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { AgentOperation, AgentRef, ControlEvent, RunOutcome, RunScope, TraceEvent, TracePort, TraceRecord } from "../contract";
import { isRecord } from "../contract/json";
import { rphSpans } from "./telemetry";
import { type ConnectionRatios, ratioOn } from "../model/ratio";
import type { LoopClock, RunHold } from "./types";

/** Pi's openai-responses-shared keeps each reasoning item as JSON. Only its marked summary parts are public. */
export function thinkingSummaryOf({ api, content }: Pick<AssistantMessage, "api" | "content">): string | undefined {
  if (api !== "openai-responses" && api !== "azure-openai-responses" && api !== "openai-codex-responses") return undefined;
  let summary: string | undefined;
  for (const block of content) {
    if (block.type !== "thinking" || block.redacted || !block.thinkingSignature?.startsWith("{")) continue;
    let item: unknown;
    try {
      item = JSON.parse(block.thinkingSignature);
    } catch {
      continue;
    }
    if (!isRecord(item) || item["type"] !== "reasoning" || item["redacted"] || !Array.isArray(item["summary"])) continue;
    for (const part of item["summary"]) {
      if (!isRecord(part) || part["type"] !== "summary_text" || part["redacted"]) continue;
      const text = part["text"];
      if (typeof text !== "string" || text.trim() === "") continue;
      summary = summary === undefined ? text : `${summary}\n\n${text}`;
    }
  }
  return summary;
}

/** The agent, run and tool call that started or continued a sub-agent's work. */
export type ParentCall = NonNullable<TraceRecord["parent"]>;

/** A record of an agent's work: every record a run's writer makes names its agent. */
export type AgentRecord = TraceRecord & { agent: AgentRef };
type PublishControl = (record: Omit<AgentRecord, "event"> & { event: ControlEvent }) => void;

/** How an agent of a run is counted, as its runner keeps it: its terms, and the connection its calls go on now, by its name. It holds nothing of the runner, so keeping it keeps no agent's work alive. */
export interface Counting {
  terms: { charsPerToken: number; ratios?: ConnectionRatios };
  connection: string;
}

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
  readonly #waitForStart: boolean;
  #controls?: PublishControl;
  /** How each agent of the run is counted, by its handle, as its runner keeps it (`AgentRunner`). */
  readonly #counts = new Map<string, Counting>();
  /** What the run is, from its start record: its span's kind. */
  #kind: string | undefined;
  #previousTalk?: string;

  /** Only the seat's first claim on a surviving Pi input identifies a restart. */
  get previousTalk(): string | undefined {
    return this.#previousTalk;
  }
  /** The run's span (`rph.run`), on the telemetry of the seat its first agent's work ran on, held open until the run ends. */
  #span: { on: TelemetryContext; span: Promise<TelemetrySpan>; end(outcome: RunOutcome): void } | undefined;
  /** The run has ended: work after it (a sub-agent kept past its turn) is spanned on its own. */
  #ended = false;

  constructor(port: TracePort, scope: RunScope, run: string, clock: LoopClock, hold?: RunHold, waitForStart = false) {
    this.#waitForStart = waitForStart;
    this.port = port;
    this.scope = scope;
    this.run = run;
    this.clock = clock;
    this.hold = hold;
  }

  /** An agent of the run is counted as `counting` says, which its runner keeps up to date. */
  counts(agent: string, counting: Counting): void {
    this.#counts.set(agent, counting);
  }

  /** The characters to a token an agent of the run is counted at, as its runner counts it now (the connection it goes on, its reports' ratio), so that what its tools, its gate and its window tell it is told at its own; undefined for a handle no runner of the run counts. */
  ratioOf(agent: string): number | undefined {
    const counting = this.#counts.get(agent);
    return counting === undefined ? undefined : ratioOn(counting.terms, counting.connection);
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

  /** Keep a resumed job's events above its authenticated prefix. */
  continueAfter(high: number, controls: PublishControl) {
    this.#controls = controls;
    this.#seq = Math.max(this.#seq, high);
  }

  /** Stock control events share this run's sequence with ordinary events. */
  control(agent: AgentRef, event: ControlEvent, publish: PublishControl) {
    if (this.#waitForStart && !this.#kind) return;
    (this.#controls ?? publish)({ seq: ++this.#seq, run: this.run, scope: this.scope, at: this.clock.now(), agent, event });
  }

  event(agent: AgentRef, parent: ParentCall | undefined, event: TraceEvent): void {
    // A kept job prepares hooks, the store and attachments before there is
    // any enrolled runner. None belongs to the run that will start later.
    if (this.#waitForStart && !this.#kind && event.kind !== "run_started" && event.kind !== "job") return;
    if (event.kind === "run_started") this.#kind ??= event.run;
    else if (this.#kind === "talk" && event.kind === "resumed" && "run" in event &&
        event.run === "talk" && event.after === "restart" && agent.parent === undefined && !parent) {
      this.#previousTalk ??= event.previousRun;
    } else if (event.kind === "run_ended") {
      this.#ended = true;
      this.#span?.end(event.outcome);
    }
    this.#seq += 1;
    const record: AgentRecord = { seq: this.#seq, run: this.run, scope: this.scope, at: this.clock.now(), agent, ...(parent ? { parent } : {}), event };
    this.port.event(record);
    for (const watcher of this.#watchers) watcher(record);
  }

  /**
   * A run of an agent's work in its span (`rph.agent`), on `telemetry`, the context its seat opened Pi
   * with: under the run's span, opened on that context by the run's first such work and ended with
   * the run; on its own where the run has ended or its span is on another seat's.
   */
  async agentSpan<T>(telemetry: TelemetryContext, agent: AgentRef, operation: AgentOperation | undefined, conversation: number, work: (span: TelemetrySpan) => Promise<T>): Promise<T> {
    const parent = (await this.#runSpan(telemetry)) ?? telemetry;
    const attributes = { "agent.id": agent.id, "conversation.id": conversation, ...(operation !== undefined ? { operation } : {}) };
    return rphSpans(parent)("rph.agent", attributes, (span) => work(span));
  }

  /** The run's span on `telemetry`, opened the first time; none once the run has ended, or where it is open on another context. */
  #runSpan(telemetry: TelemetryContext): Promise<TelemetrySpan> | undefined {
    if (this.#ended) return undefined;
    if (this.#span !== undefined) return this.#span.on === telemetry ? this.#span.span : undefined;
    const opened = Promise.withResolvers<TelemetrySpan>();
    const ended = Promise.withResolvers<void>();
    const turn = this.scope.turn;
    const attributes = { "run.id": this.run, ...(this.#kind !== undefined ? { "run.kind": this.#kind as "turn" } : {}), ...(turn !== undefined ? { "turn.id": turn } : {}) };
    // chord's span ends with its callback: the callback waits on the run's end.
    void rphSpans(telemetry)("rph.run", attributes, (span) => {
      opened.resolve(span);
      return ended.promise;
    }).catch(() => undefined);
    this.#span = {
      on: telemetry,
      span: opened.promise,
      end: (outcome) => {
        const { status } = outcome;
        void opened.promise.then((made) => {
          made.setAttributes({ "run.status": status });
          // A failed run's span carries its failure's kind, as a call's does.
          if (status === "failed") made.setStatus({ status: "error", error: { name: "error", message: outcome.error?.code ?? "failed" } });
          ended.resolve();
        });
      },
    };
    return opened.promise;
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
