// §5.resiliency, §5.3. Bounded host projections over Pi Durable fork-visible entries
// and documents. Cursors are opaque and bound to the reader, cut, generation and query.
import type { AgentRef, Usage } from "./common";
import type { Id, Ref, Revision, ScopeRef, Sequence, Span, TrustedRunScope } from "./evidence";
import type { SharedWindowView, TalkView } from "./harness";
import type { StockTraceEvent } from "./trace";

export type Unavailable = "absent" | "unknown" | "unavailable" | "indexing" | "stale" | "expired" | "forbidden"
  | "removed" | "redacted" | "unreadable" | "overloaded" | "cancelled";

export interface PageRequest<Position = string> {
  after?: Position;
  before?: Position;
  at?: Position;
  cursor?: string;
  limit?: number;
  bytes?: number;
  fields?: "all" | "line" | "none" | "summary";
  agent?: Id;
  seqs?: number[];
  signal?: AbortSignal;
}

/** through is the scanned position, even when a filter omitted rows. */
export interface Page<T, Position = string> {
  scope: ScopeRef;
  epoch: Id;
  asOf: Revision;
  oldest: Position | null;
  high: Position | null;
  through: Position | null;
  items: T[];
  next?: string;
  more: boolean;
  gaps: { from: Position; to: Position; reason: Unavailable }[];
  unavailable?: Unavailable;
}

export interface ReadRange extends Span {
  scope: ScopeRef;
  epoch: Id;
  revision: Revision;
  field: string;
  total?: number;
  text?: string;
  next?: number;
  missing: Span[];
  unavailable?: Unavailable;
}

export interface TalkHead {
  view: TalkView;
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
  changes: Ref[];
  truncated?: Partial<Record<TalkField, number>>;
} & (
  | { role: "user" }
  | { role: "agent"; agent: AgentRef }
  | { role: "tool"; agent: AgentRef; tool: string; call: Id; invocation?: Id }
);

export interface Target {
  scope: TrustedRunScope;
  run: Id;
  generation: Id;
}

export type StreamField = "text" | "thinking";
export interface TraceSummary {
  run: Id;
  seq: number;
  kind: StockTraceEvent["kind"];
  agent?: AgentRef;
  at: number;
  call?: number;
  attempt?: number;
  usage?: Usage;
  lifecycle?: Extract<StockTraceEvent, { kind: "run_started" | "resumed" | "paused" | "agent_ended" | "run_ended" }>;
  gist?: string;
  detail?: Ref;
  truncated?: { field: string; size: number; ref: Ref }[];
}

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
