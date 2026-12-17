// §5.resiliency, §5.3. Bounded host projections over Pi Durable fork-visible entries
// and documents. Cursors are opaque and bound to the reader, cut, generation and query.
import type { AgentRef, Usage } from "./common";
import type { Id, Ref, Revision, ScopeRef, Sequence, Span, TrustedRunScope } from "./evidence";
import type { SharedWindowView, TalkView } from "./harness";
import type { AgentStatus, StockTraceKind, StockTraceRecord } from "./trace";
import type { HaltCause, RunStatus } from "./turn";

export type Unavailable = "absent" | "unknown" | "unavailable" | "indexing" | "stale" | "expired" | "forbidden"
  | "removed" | "redacted" | "unreadable" | "overloaded" | "cancelled";

/** The server always caps serialized bytes and work visited, including filtered rows.
 * Caller limits can only lower those caps. Cursors bind the original query and cut. */
export interface ReadBudget {
  cursor?: string;
  bytes?: number;
  scan?: number;
  signal?: AbortSignal;
}

export interface RangeRequest extends Span, ReadBudget {}

export interface PageRequest<Position = string> extends ReadBudget {
  after?: Position;
  before?: Position;
  at?: Position;
  limit?: number;
  fields?: "all" | "line" | "none" | "summary";
  agent?: Id;
  seqs?: number[];
}

/** through is the scanned position, even when a filter omitted rows. */
export type Page<T, Position = string> = {
  generation: Id;
  scope: ScopeRef;
  epoch: Id;
  asOf: Revision;
  oldest: Position | null;
  high: Position | null;
  through: Position | null;
  items: T[];
  gaps: { from: Position; to: Position; reason: Unavailable }[];
  unavailable?: Unavailable;
} & ({ more: true; next: string } | { more: false; next?: never });

/** Resume at next on the same immutable field with the returned cursor. */
export type ReadRange = Span & {
  generation: Id;
  scope: ScopeRef;
  epoch: Id;
  revision: Revision;
  field: string;
  total?: number;
  text?: string;
  missing: Span[];
  unavailable?: Unavailable;
} & ({ next: number; cursor: string } | { next?: never; cursor?: never });

export interface TalkHead {
  /** The first line is a bounded preview. Fetch the full field by immutable ref. */
  view: Omit<TalkView, "first">;
  first: { preview: string; size: number; detail: Ref } | null;
  rev: Revision;
  /** Exact live or parked execution eligible for Stop, when proven. */
  restartFailures?: number;
  stoppable?: { run: Id; generation: Id };
  latestRun?: Id;
  previousRun?: Id;
  generation: Id;
  activitySeq: Sequence;
  workRev: Revision;
  indexState: "ready" | "preparing" | "indexing" | "unavailable" | "unknown";
}

export type TalkField = "text" | "thinking" | "arguments" | "answer";
export type TalkEntrySummary = {
  id: Id;
  revision: Revision;
  at: number;
  run?: Id;
  placement: "queued" | "steer" | "followUp" | "placed" | "unanswered" | "tooLarge" | "unknown";
  state: "pending" | "completed" | "failed" | "interrupted" | "unknown";
  excerpt?: string;
  detail: Ref;
  changes?: Ref;
  truncated?: Partial<Record<TalkField, number>>;
} & (
  | { role: "user" }
  | { role: "agent"; agent: AgentRef }
  | { role: "tool"; agent: AgentRef; tool: string; call: Id; invocation: Id | null; result: Ref | null }
);

export interface Target {
  scope: TrustedRunScope;
  run: Id;
  generation: Id;
}

export interface RunHead {
  run: Id;
  generation: Id;
  rev: Revision;
  high: number | null;
  state: "preparing" | "active" | "parked" | "ended" | "unknown";
}

export interface WindowHead {
  name: string;
  scope: ScopeRef;
  generation: Id;
  revision: Revision;
  life: SharedWindowView["life"];
}

/** A run resumption and a call resumption have distinct effects on the live view. */
export type TraceLifecycle =
  | { kind: "run_started"; run: "turn" | "job" | "talk" | "stretch" }
  | { kind: "resumed"; run: "turn" | "job" | "talk"; after: "restart" | HaltCause | "cancelled"; previousRun?: Id }
  | { kind: "paused" | "resumed"; call: number }
  | { kind: "agent_ended"; status: AgentStatus }
  | { kind: "run_ended"; status: RunStatus; released: boolean };

export type StreamField = "text" | "thinking";
// Display facts from the same authenticated trace commit. Never a result,
// a grant, tool arguments, model reasoning or authority to answer a question.
type EventOf<K extends StockTraceKind> = Extract<StockTraceRecord["event"], { kind: K }>;
export type TraceWork =
  | Pick<EventOf<"call_started">, "kind" | "model">
  | Pick<EventOf<"call_failed">, "kind" | "failure">
  | { kind: "call_ended"; stop: string; failed: boolean; hasTools: boolean; cutShort?: true }
  | { kind: "tool_started"; tool: string; operation?: string; addresses?: string[] }
  | { kind: "tool_ended"; tool: string; failed: boolean }
  | Pick<EventOf<"approval_asked">, "kind" | "callId" | "tool" | "lane" | "question">
  | (Pick<EventOf<"approval_answered">, "kind" | "callId" | "tool" | "lane" | "question"> & { go: boolean });

export type TraceSummary = {
  run: Id;
  seq: number;
  agent?: AgentRef;
  /** Exact starting call for this stint when recorded. Older indexes may omit it. */
  parent?: StockTraceRecord["parent"];
  at: number;
  call?: number;
  attempt?: number;
  usage?: Usage;
  lifecycle?: TraceLifecycle;
  work?: TraceWork;
  gist?: string;
  detail?: Ref;
  truncated?: { field: string; size: number; ref: Ref }[];
} & (
  | { kind: "tool_started" | "tool_update"; invocation: Id | null; callId: Id }
  | { kind: "tool_ended"; invocation: Id | null; callId: Id; result: Ref | null }
  | { kind: Exclude<StockTraceKind, "tool_started" | "tool_update" | "tool_ended"> }
);

export type TracePage = Page<TraceSummary, number> & { run: Id; generation: Id };
export type StreamRange = ReadRange & Omit<Target, "scope"> & { agent: Id; call: number; attempt: number; field: StreamField };

export type WindowRow =
  | { section: "members"; who: Id; as: "owner" | "reader" | "writer" }
  | { section: "parts"; name: string; order: number; version: number; detail: Ref }
  | { section: "locks"; part?: string; by: Id; at: number }
  | { section: "history"; part: string; version: number; by: Id; at: number; turn: Id; reasonRef?: Ref; detail: Ref }
  | { section: "speech"; id: Id; from: Id; at: number; turn: Id; detail: Ref }
  | { section: "children"; name: string };

export type WindowPage = Page<WindowRow> & { name: string; revision: Revision; life?: SharedWindowView["life"] };
