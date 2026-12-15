// Resumable watches, paginated transcripts, live state, task graph, and durable run records for a
// host (`Harness.watches`, task 4.95): a host reads and follows Pi Durable's conversation views,
// live document, paginated fork-aware entries, task graph, and RPH's durable trace records without
// importing `@earendil-works/pi-durable` or reading transcript files by filename.

import type { TrustedRunScope } from "./evidence";
import type { LiveItem } from "./harness";
import type { JsonObject, JsonValue } from "./json";
import type { TraceRecord } from "./trace";
import type { Page, PageRequest, ReadBudget, RunHead, StreamField, StreamRange, Target, TracePage } from "./reads";

/** Identifies a seat by its chat (or a root session of no chat). */
export interface WatchSeatTarget {
  user: string;
  chat?: string;
  session?: string;
}

/** Targets a conversation on a seat by its numeric Pi conversation ID. */
export interface ConversationByIdTarget extends WatchSeatTarget {
  conversation: number;
}

/** Targets an agent's conversation on a seat by run ID and optional agent handle (defaults to the run's lead agent). */
export interface ConversationByRunTarget extends WatchSeatTarget {
  run: string;
  agent?: string;
}

/** Addresses a conversation either by numeric ID or by `(run, agent?)`. */
export type ConversationTarget = ConversationByIdTarget | ConversationByRunTarget;

/** Controls which entries a conversation watch's initial snapshot carries (`ConversationWindow`). */
export interface ConversationWindow {
  /** Inclusive entry ID to start the initial window at (e.g. `lastSeenEntryId + 1` on resume). */
  from?: number;
  /** Minimum entries kept in the rolling window (default 50). */
  min?: number;
  /** Maximum entries before the oldest are spliced back down to `min` (default `2 * min`). */
  max?: number;
}

/** Target + optional window for `WatchesApi.watchConversation`. */
export type WatchConversationTarget = ConversationTarget & {
  window?: ConversationWindow;
};

/** Options for `WatchesApi.watchConversation`. */
export interface WatchConversationOptions {
  window?: ConversationWindow;
}

/** Structural identity and fork/task ownership of a conversation. */
export interface ConversationRecordView {
  readonly id: number;
  readonly parent?: {
    readonly conversationId: number;
    readonly at: number;
  };
  readonly owner?: {
    readonly conversationId: number;
    readonly taskId: number;
  };
}

/** One entry in a conversation's fork-aware transcript (`EntryRecord`). */
export interface ConversationEntryRecord {
  readonly id: number;
  readonly conversationId: number;
  readonly kind: string;
  readonly model?: readonly JsonObject[];
  readonly data?: JsonValue;
  readonly head?: number;
  readonly edits?: readonly JsonObject[];
  readonly byTaskId?: number;
}

/** Active tool call slot in `pi.live.tools`. */
export interface LiveToolSlotView {
  readonly callId: string;
  readonly name: string;
  readonly status: "pending" | "running" | "sleeping" | "waiting" | "done";
  readonly output?: string;
  readonly droppedBytes?: number;
  readonly droppedLines?: number;
  readonly details?: JsonValue;
  readonly diagnostics?: readonly {
    readonly severity: "info" | "warn" | "error";
    readonly message: string;
    readonly code?: string;
  }[];
  readonly taskId?: number;
  readonly unoffered?: true;
  readonly entry?: number;
}

/** Nested tool call slot in `pi.live.nestedTools`. */
export interface LiveNestedToolSlotView {
  readonly callId: string;
  readonly name: string;
  readonly status: "pending" | "running" | "sleeping" | "waiting" | "done";
  readonly output?: string;
  readonly droppedBytes?: number;
  readonly droppedLines?: number;
  readonly details?: JsonValue;
  readonly diagnostics?: readonly {
    readonly severity: "info" | "warn" | "error";
    readonly message: string;
    readonly code?: string;
  }[];
  readonly parentCallId: string;
  readonly parentTaskId: number;
  readonly taskId: number;
  readonly arguments: JsonObject;
  readonly summary?: {
    readonly isError: boolean;
    readonly durationMs?: number;
    readonly usage?: JsonObject;
    readonly error?: string;
  };
}

/** Live compaction status in `pi.live.compactions`. */
export interface LiveCompactionStatusView {
  readonly taskId: number;
  readonly trigger: "manual" | "threshold" | "overflow";
  readonly blocking: boolean;
  readonly attempt: number;
  readonly retry?: {
    readonly at: number;
    readonly error: string;
  };
}

/** Newest compaction failure in `pi.live.compactionFailure`. */
export interface LiveCompactionFailureView {
  readonly taskId: number;
  readonly trigger: "manual" | "threshold" | "overflow";
  readonly error: string;
}

/** Why the newest run ended without an answer (`pi.live.runFailure`). */
export interface LiveRunFailureView {
  readonly taskId: number;
  readonly inputs: readonly number[];
  readonly reason: string;
  readonly detail?: string;
  readonly first?: number;
}

/** Active run control in `pi.live.run`. */
export interface LiveRunView {
  readonly taskId: number;
  readonly inputs: readonly number[];
  readonly turns: number;
  readonly first?: number;
  readonly afterRun?: {
    readonly tasks?: readonly number[];
  };
  readonly yield?: {
    readonly answer: number;
    readonly tasks: readonly number[];
  };
}

/** Content part of an in-flight partial assistant message in `pi.live.generation.message`. */
export type LiveAssistantContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thinking"; readonly thinking: string }
  | { readonly type: "toolCall"; readonly id: string; readonly name: string; readonly arguments: JsonObject }
  | { readonly type: string; readonly [key: string]: JsonValue | undefined };

/** Partial assistant message streamed into `pi.live.generation.message`. */
export interface LiveAssistantMessage {
  readonly role: "assistant";
  readonly content: readonly LiveAssistantContent[];
  readonly stopReason?: string;
  readonly errorMessage?: string;
  readonly timestamp?: number;
  readonly model?: string;
  readonly provider?: string;
  readonly api?: string;
  readonly usage?: JsonObject;
}

/** In-flight generation attempt state in `pi.live.generation`. */
export interface LiveGenerationView {
  readonly attempt: number;
  readonly model?: {
    readonly provider: string;
    readonly modelId: string;
  };
  readonly message?: LiveAssistantMessage;
  readonly retry?: {
    readonly at: number;
    readonly error: string;
  };
  readonly deferred?: {
    readonly pollAt: number;
  };
  readonly gate?: "sleeping";
}

/** A conversation's live state document (`docs["pi.live"]`). */
export interface ConversationLiveState {
  readonly run?: LiveRunView;
  readonly generation?: LiveGenerationView;
  readonly tools?: readonly LiveToolSlotView[];
  readonly nestedTools?: readonly LiveNestedToolSlotView[];
  readonly compactions?: readonly LiveCompactionStatusView[];
  readonly compactionFailure?: LiveCompactionFailureView;
  readonly runFailure?: LiveRunFailureView;
}

/** Structural view of one conversation (`ConversationView`). */
export interface ConversationViewSnapshot {
  readonly conversation: ConversationRecordView;
  readonly entries: readonly ConversationEntryRecord[];
  readonly before?: number;
  readonly docs: Readonly<Record<string, JsonObject>> & {
    readonly "pi.live"?: ConversationLiveState;
  };
}

/** Query options for `WatchesApi.transcript`. */
export interface TranscriptQuery {
  /** Maximum entries to return per page (default 50). */
  limit?: number;
  /** Opaque continuation cursor returned by a previous `TranscriptPage.next`. */
  cursor?: string;
  /** Entry ID scan order (default `"descending"`, matching `Conversation.entries`). */
  order?: "ascending" | "descending";
  /** Inclusive lower bound on entry ID. */
  minEntryId?: number;
  /** Inclusive upper bound on entry ID. */
  maxEntryId?: number;
  /** Optional entry kinds to filter by (e.g. `["pi.assistant", "pi.tool-result"]`). */
  kinds?: readonly string[];
}

/** One page of a conversation's fork-aware transcript. */
export interface TranscriptPage {
  /** Resolved conversation ID when found. */
  readonly conversation?: number;
  readonly entries: readonly ConversationEntryRecord[];
  readonly next?: string;
}

/** A live task's durable state in `TaskGraphSnapshot`. */
export type TaskGraphStateView =
  | { readonly status: "pending" | "running"; readonly phase: string }
  | { readonly status: "waiting"; readonly phase: string; readonly on: readonly number[]; readonly policy: "failFast" | "allSettled" | "any" }
  | { readonly status: "sleeping"; readonly phase: string; readonly until?: number; readonly signals?: readonly { readonly signal: string; readonly key: string }[] }
  | { readonly status: "completing"; readonly outcome: "completed" | "failed" | "aborted" | "orphaned" | "faulted" };

/** Why a task cannot run under the current registry. */
export type TaskGraphBlockedReason = "missing_task" | "task_too_old" | "migration_failed";

/** One live task node in `TaskGraphSnapshot`. */
export interface TaskGraphNodeView {
  readonly id: number;
  readonly kind: string;
  readonly conversationId: number;
  readonly owner?: number;
  readonly background: boolean;
  readonly abortRequested: boolean;
  readonly state: TaskGraphStateView;
  readonly blocked?: TaskGraphBlockedReason;
  readonly conversations: readonly number[];
}

/** Snapshot of every live task on a seat (`TaskGraph`). */
export interface TaskGraphSnapshot {
  readonly tasks: Readonly<Record<string, TaskGraphNodeView>>;
}

/** Filter and resume cursors for `WatchesApi.watchTrace`. */
export interface TraceWatchFilter {
  user: string;
  chat?: string;
  session?: string;
  turn?: string;
  run?: string;
  /** Per-run last seen `seq` cursor; only records with `seq > (after[run] ?? 0)` are replayed and streamed. */
  after?: Readonly<Record<string, number>>;
}

/** Options for reading durable run or turn trace records. */
export interface TraceReadOptions {
  /**
   * Whether to include full traffic (`call_ended` text/thinking/toolCalls.args, `tool_started` args,
   * `tool_ended` result content/reports/error). Default `true`; `false` returns lightweight records
   * with empty traffic fields matching `TurnTrace.kept`.
   */
  traffic?: boolean;
}

/** Active watch handle; call `stop()` or `close()` to unsubscribe and release seat holds. */
export interface WatchSubscription {
  stop(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Resumable watches, paginated transcripts, task graph, and durable run trace records for a host
 * (`Harness.watches`, task 4.95).
 */
export interface WatchesApi {
  /** Discover generations for one exact run, including earlier resumed executions. */
  runHeads?(scope: TrustedRunScope, run: string, request: PageRequest): Promise<Page<RunHead>>;
  tracePage?(target: Target, request: PageRequest<number>): Promise<TracePage>;
  streamRange?(target: Target, agent: string, call: number, attempt: number, field: StreamField, from: number, to: number, budget?: ReadBudget): Promise<StreamRange>;
  /**
   * Attaches to Pi Durable's structural view (`ConversationView`) for a conversation, delivering the
   * initial snapshot and every subsequent revision in order. Re-opening with `window: { from: lastEntryId + 1 }`
   * resumes seamlessly from SQLite without missing any entry.
   */
  watchConversation(
    target: WatchConversationTarget,
    listener: (view: ConversationViewSnapshot) => unknown,
    options?: WatchConversationOptions,
  ): Promise<WatchSubscription>;

  /**
   * Watches a conversation's live document (`docs["pi.live"]`), emitting the current state immediately
   * upon attach/resume (including parked/recovering runs after a restart) and every subsequent update
   * including deferred progress commits.
   */
  watchLive(target: ConversationTarget, listener: (live: ConversationLiveState) => unknown): Promise<WatchSubscription>;

  /**
   * Reads a conversation's fork-aware transcript by pages via `Conversation.entries()`, addressed either
   * by conversation ID or by `(run, agent?)`.
   */
  transcript(target: ConversationTarget, query?: TranscriptQuery): Promise<TranscriptPage>;

  /**
   * Watches Pi Durable's `TaskGraph` on a chat's seat (`{ user, chat }`) or a no-chat root session's
   * seat (`{ user, session }`), emitting the initial snapshot and every subsequent commit transition.
   */
  watchTaskGraph(target: WatchSeatTarget, listener: (graph: TaskGraphSnapshot) => unknown): Promise<WatchSubscription>;

  /**
   * Returns all durable `TraceRecord`s for a run in `seq` order even if the clock goes back, in any process
   * (including `durable.readOnly: true` after the writer has closed).
   */
  runRecords(user: string, target: { chat?: string; session?: string; run: string }, options?: TraceReadOptions): Promise<TraceRecord[]>;

  /**
   * Returns all durable `TraceRecord`s for every run belonging to or tagged with `scope.turn`, in
   * run-local sequence and recorded writer order, in any process (including `durable.readOnly: true`).
   */
  turnRecords(scope: { user: string; chat: string; session?: string; turn: string }, options?: TraceReadOptions): Promise<TraceRecord[]>;

  /**
   * Replays committed `TraceRecord`s matching `filter` with `seq > (after?.[run] ?? 0)` and
   * seamlessly continues streaming live `event` and `delta` items with zero duplicates or gaps and
   * `LiveHub` backlog protection.
   */
  watchTrace(filter: TraceWatchFilter, listener: (item: LiveItem) => unknown): Promise<WatchSubscription>;
}
