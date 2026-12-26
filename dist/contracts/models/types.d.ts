import type { Implementation, Static } from "@earendil-works/chord";
import type { ConversationView, EntryRecord, TaskGraph, TranscriptItem, TranscriptView, UsageState } from "@earendil-works/pi-durable";
import type { CatalogContract, SessionContract, sendInput, windowOperation } from "../chord.ts";
import type { ActorLimits, ActorSampling, Effort, HoldScopeKind, HostModelInfo, JsonObject } from "../host-types.ts";
import type { MultiplexSummarySchema } from "./schemas.ts";
import type { MuxChannelArchetype, MuxDeliveryMode, MuxArtifactDoc, MuxArtifactPartDoc, SeatFaultRecord } from "pi-multiplex/schemas";
type Catalog = Implementation<typeof CatalogContract>;
type Session = Implementation<typeof SessionContract>;
export type SessionSummary = Catalog["sessions"]["value"][number];
export type SessionKindType = SessionSummary["kind"];
export type WorkerStatusRecord = Catalog["workers"]["value"][string];
export type WorkerStateStatus = WorkerStatusRecord["status"];
export type ActorSummary = {
    id: string;
    role?: string;
    name: string;
    conversationId: number;
    standing?: boolean;
    standingPaused?: boolean;
    configGeneration?: number;
    model?: {
        provider: string;
        modelId: string;
    };
    thinkingLevel?: Effort;
    sampling?: ActorSampling;
    limits?: ActorLimits;
};
export type MultiplexSummary = Static<typeof MultiplexSummarySchema>;
export type MuxArtifactLockState = "drafting" | "locked" | "amending";
export type MuxPartReadiness = "drafting" | "anchored" | "superseded" | "released";
export type MuxLeaseInterval = {
    joinedAtSeq: number;
    partedAtSeq?: number;
};
export type MuxLeaseDoc = {
    channelId: string;
    seatId: string;
    partitionKey?: string;
    intervals: MuxLeaseInterval[];
    active: boolean;
    updatedAt: number;
};
export type WaitGraphEdgeRecord = {
    waiterNodeId: string;
    targetNodeIds: string[];
    kind: "room_listen" | "actor_join" | "delegate_wait";
    signalKey: string;
    priority: number;
    createdAt: number;
};
export type WaitGraphDoc = {
    edges: Record<string, WaitGraphEdgeRecord>;
    revision: number;
};
export type ScopedHoldRecord = {
    scope: HoldScopeKind;
    targetId?: string;
    runEpochId?: string;
    reason?: string;
    heldAt: number;
};
export type HoldsDoc = {
    runEpochId: string;
    sessionHold?: ScopedHoldRecord;
    roomHolds: Record<string, ScopedHoldRecord>;
    actorHolds: Record<string, ScopedHoldRecord>;
    revision: number;
};
export type ActiveHoldsSummary = {
    sessionHeld: boolean;
    roomHeldIds: string[];
    actorHeldIds: string[];
    standingPausedActorIds: string[];
};
export interface ScopedHoldInput {
    readonly scope: HoldScopeKind;
    readonly targetId?: string;
    readonly action: "hold" | "resume";
    readonly runEpochId?: string;
    readonly expectedExecutionRev?: string;
    readonly reason?: string;
}
export interface ScopedHoldResult {
    readonly ok: boolean;
    readonly code?: "target_changed" | "not_found";
    readonly currentExecutionRev: string;
    readonly activeHolds: ActiveHoldsSummary;
}
export type SubmissionDeliveryPhase = "waiting_to_send" | "held_at_seat" | "delivered_to_model" | "acted_on" | "withdrawn" | "rejected";
export interface EditQueuedSubmissionInput {
    readonly conversationId?: number;
    readonly actorId?: string;
    readonly requestId: string;
    readonly text: string;
}
export type EditQueuedSubmissionResult = {
    readonly ok: true;
    readonly phase: SubmissionDeliveryPhase;
} | {
    readonly ok: false;
    readonly code: "already_delivered" | "not_found";
    readonly phase?: SubmissionDeliveryPhase;
};
export interface WithdrawQueuedSubmissionInput {
    readonly conversationId?: number;
    readonly actorId?: string;
    readonly requestId: string;
}
export type WithdrawQueuedSubmissionResult = {
    readonly ok: true;
} | {
    readonly ok: false;
    readonly code: "already_delivered" | "not_found";
};
export interface WakeActorNowInput {
    readonly actorId: string;
    readonly requestId?: string;
}
export interface WakeActorNowResult {
    readonly ok: boolean;
    readonly submissionId?: number;
}
export interface WakeStandingActorsInput {
    readonly runEpochId?: string;
    readonly targets: readonly {
        readonly actorId: string;
        readonly text: string;
        readonly purpose?: string;
        readonly sliceTag?: string;
        readonly requestId?: string;
    }[];
}
export interface WakeStandingActorsResult {
    readonly woken: readonly {
        readonly actorId: string;
        readonly conversationId: number;
        readonly submissionId: number;
        readonly requestId?: string;
    }[];
}
export interface JoinStandingActorsInput {
    readonly actorIds: readonly string[];
    readonly submissionIds?: Readonly<Record<string, number>>;
    readonly mode: "any" | "all";
    readonly timeoutMs?: number;
}
export interface JoinStandingActorsResult {
    readonly status: "settled" | "timed_out" | "cycle_detected" | "faulted";
    readonly settled: readonly {
        readonly actorId: string;
        readonly conversationId: number;
        readonly submissionId?: number;
        readonly status: "done" | "unanswered" | "aborted" | "faulted";
        readonly answer?: number;
    }[];
    readonly cyclePath?: readonly string[];
    readonly brokenEdge?: {
        readonly fromNodeId: string;
        readonly toNodeId: string;
    };
}
export interface CutoffActorsInput {
    readonly sessionId?: string;
    readonly actorIds: string[];
    readonly reason?: string;
}
export interface CutoffActorsResult {
    readonly ok: boolean;
    readonly tasksAborted: number;
    readonly submissionsAborted: number;
}
export interface AbortEpochInput {
    readonly sessionId?: string;
    readonly runEpochId: string;
    readonly silent?: boolean;
}
export interface AbortEpochResult {
    readonly ok: boolean;
    readonly runEpochId: string;
    readonly tasksAborted: number;
    readonly submissionsAborted: number;
}
export interface HotSwapModelInput {
    readonly actorId: string;
    readonly expectedExecutionRev?: string;
    readonly model: {
        readonly provider: string;
        readonly modelId: string;
    };
    readonly thinkingLevel?: Effort;
    readonly sampling?: ActorSampling | null;
    readonly persistDefault?: boolean;
    readonly previewOnly?: boolean;
}
export interface HotSwapModelResult {
    readonly ok: boolean;
    readonly status: "preview" | "pending_next_call" | "applied" | "target_changed" | "expired" | "invalid_effort";
    readonly fitsContextWindow: boolean;
    readonly currentTokens: number;
    readonly targetContextWindow: number;
    readonly handleRescueTokensEstimated: number;
    readonly prefixCacheResetRequired: true;
    readonly configGeneration: number;
}
export type RphActorStreamEvent = {
    kind: "reasoning_delta";
    conversationId: string;
    callIndex: number;
    eventSeq: number;
    textDelta: string;
} | {
    kind: "reasoning_done";
    conversationId: string;
    callIndex: number;
    eventSeq: number;
    durationMs: number;
} | {
    kind: "tool_call";
    conversationId: string;
    callIndex: number;
    eventSeq: number;
    toolCallId: string;
    toolName: string;
    argsPreviewJson: string;
} | {
    kind: "tool_result";
    conversationId: string;
    callIndex: number;
    eventSeq: number;
    toolCallId: string;
    toolName: string;
    isError: boolean;
    durationMs: number;
    summaryText: string;
} | {
    kind: "room_message";
    conversationId: string;
    eventSeq: number;
    roomId: string;
    fromActorId: string;
    toActorIds?: string[];
    bodyPreview: string;
} | {
    kind: "output_delta";
    conversationId: string;
    callIndex: number;
    eventSeq: number;
    textDelta: string;
} | {
    kind: "error";
    conversationId: string;
    eventSeq: number;
    code: string;
    message: string;
    recoverable: boolean;
};
export interface ReadActorEventsInput extends ReadEventsInput {
    readonly conversationId?: string;
}
export interface ReadActorEventsResult {
    readonly events: RphActorStreamEvent[];
    readonly headEventSeq: number;
    readonly gapDetected: boolean;
}
export interface SessionStreamEvent {
    readonly eventSeq: number;
    readonly sourceId: string;
    readonly sourceSeq: number;
    readonly callId: string;
    readonly kind: "delta" | "call_state" | "structural";
    readonly at: number;
    readonly text?: string;
    readonly state?: string;
    readonly data?: JsonObject;
}
export interface ReadEventsInput {
    readonly afterEventSeq: number;
    readonly limit?: number;
}
export interface ReadEventsResult {
    readonly events: readonly SessionStreamEvent[];
    readonly headEventSeq: number;
    readonly gapDetected: boolean;
}
export interface CurateWindowDirectInput {
    readonly id: string;
    readonly conversationId?: number;
    readonly expectedHeadEntryId: number;
    readonly action: "let_go" | "bring_back" | "handoff";
    readonly entryIds?: readonly number[];
    readonly text?: string;
    readonly housekeepingCheckpoint?: boolean;
}
export interface CurateWindowDirectResult {
    readonly ok: boolean;
    readonly conflict?: boolean;
    readonly newHeadEntryId: number;
    readonly tokens: number;
}
export interface ReadDocumentSliceInput {
    readonly id: string;
    readonly documentId: number;
    readonly seq?: number;
    readonly byteOffset: number;
    readonly maxBytes?: number;
}
export interface ReadDocumentSliceResult {
    readonly sliceText: string;
    readonly byteOffset: number;
    readonly nextByteOffset: number | null;
    readonly totalBytes: number;
    readonly seq: number;
}
export type RoomSummary = {
    id: string;
    members: string[];
    observers?: string[];
    parts: Record<string, string>;
    archetype?: MuxChannelArchetype;
    revision: number;
    messageCount: number;
};
export type RoomMessage = {
    id: number;
    roomId: string;
    actorId: string;
    text: string;
    at: number;
    delivery?: MuxDeliveryMode;
    stage?: string;
};
export type RoomListenResult = {
    readonly status: "message";
    readonly messages: readonly RoomMessage[];
} | {
    readonly status: "room_idle";
    readonly channelId?: string;
    readonly idleSeats: readonly string[];
    readonly parkedOnHumanSeats: readonly string[];
    readonly faultedSeats: readonly SeatFaultRecord[];
} | {
    readonly status: "preempted";
    readonly reason: "urgent_steer" | "priority_escalation";
    readonly message: RoomMessage;
} | {
    readonly status: "cycle_detected";
    readonly cyclePath: readonly string[];
    readonly brokenEdge: {
        readonly fromNodeId: string;
        readonly toNodeId: string;
    };
};
export interface RoomListenArgs {
    readonly room?: string;
    readonly from?: string | readonly string[];
    readonly until?: number;
    readonly wakeOnQuiescence?: boolean;
}
export type PendingHumanGateBase = {
    id: string;
    runEpochId?: string;
    actorId: string;
    taskId: number;
    callId: string;
    revision: number;
    createdAt: number;
};
export type PendingQuestionView = PendingHumanGateBase & {
    kind: "question" | "artifact_hold";
    key: string;
    question: string;
    choices?: string[];
    conversationId?: number;
};
export type PendingApprovalView = PendingHumanGateBase & {
    kind: "tool_approval" | "spend_limit";
    key: string;
    tool?: string;
    args?: import("../host-types.ts").JsonValue;
    digest: string;
    baseStateRevision?: string;
    conversationId?: number;
    preview?: JsonObject;
    spendSnapshot?: {
        currentUsd: number;
        limitUsd: number;
        tokensUsed: number;
    };
};
export type HumanGateResolveOutcome = {
    readonly status: "resolved";
} | {
    readonly status: "already_answered";
} | {
    readonly status: "target_changed";
    readonly currentRevision?: string;
} | {
    readonly status: "expired";
};
export interface AnswerQuestionInput {
    readonly taskId: number;
    readonly key: string;
    readonly callId: string;
    readonly expectedRevision: number;
    readonly action: "pass_empty" | "answer";
    readonly answer?: string;
}
export interface AnswerApprovalInput {
    readonly taskId: number;
    readonly key: string;
    readonly callId: string;
    readonly expectedRevision: number;
    readonly digest: string;
    readonly decision: "approve" | "deny" | "approve_spend_limit" | "end_job";
    readonly nextSpendLimitUsd?: number;
}
export type PendingApproval = PendingApprovalView;
export type PendingQuestion = PendingQuestionView;
export type AttachmentFidelityState = "required_read" | "required_outlined" | "reference" | "missing";
export type ContextWindowItem = {
    entryId: number;
    kind: string;
    role?: string;
    tool?: string;
    inContext: boolean;
    omitted: boolean;
    tokens?: number;
    attachment?: AttachmentFidelityState;
    preview: string;
};
export type ContextInventory = {
    items: ContextWindowItem[];
    tokens?: number;
    capacity?: number;
};
export type EntryProvenance = {
    actorName?: string;
    provider?: string;
    connectionName?: string;
    model?: string;
    effort?: string;
    timestamp?: number;
    durationMs?: number;
    thinkingSummary?: string;
};
export type ReadConversationResult = {
    session: SessionSummary;
    conversationId: number;
    view: ConversationView;
    entries: EntryRecord[];
    hasEarlier: boolean;
    taskGraph: TaskGraph;
    actors: ActorSummary[];
    rooms: RoomSummary[];
    pendingApprovals: PendingApproval[];
    pendingQuestions: PendingQuestion[];
    contextInventory: ContextInventory;
    activeRun: boolean;
    provenance?: Record<string, EntryProvenance>;
    multiplexSummary?: MultiplexSummary;
};
export type StandingSummaryRead = {
    session: SessionSummary;
    conversationId: number;
    actor: {
        id: string;
        name: string;
        standing: boolean;
        stretch: number;
    };
    model?: {
        provider: string;
        modelId: string;
        connectionName?: string;
    };
    effort?: string;
    activeRun: boolean;
    contextInventory: ContextInventory;
    usage?: UsageState;
    latestEntries: EntryRecord[];
};
export type CompactionSummaryItem = {
    entryId: number;
    conversationId: number;
    head?: number;
    at: number;
    summary: string;
    tokens?: number;
    kind: string;
};
export type UsageWindowRead = {
    sessionId: string;
    conversationId: number;
    usage?: UsageState;
    contextInventory: ContextInventory;
};
export type RoomReadResult = {
    rooms: RoomSummary[];
    messages?: RoomMessage[];
};
export type ArtifactPartView = {
    artifactId: string;
    partId: string;
    revision: number;
    content: string;
    metadata?: JsonObject;
    authorSeatId: string;
    updatedAt: number;
    readiness?: MuxPartReadiness;
    basedOnArtifactRevision?: number;
    feedsFromSectionIds?: string[];
};
export type ArtifactMeta = {
    id: string;
    kind: string;
    revision: number;
    locked: boolean;
    lockState?: MuxArtifactLockState;
    lockedRevision?: number;
    draftRevision?: number;
    partReadiness?: Record<string, MuxPartReadiness>;
};
export type EffectiveObligation = {
    id: string;
    kind: string;
    mustLock?: boolean;
    before?: string[];
    when?: {
        field: string;
        op: "gt" | "gte" | "eq" | "lt" | "lte";
        value: number | string | boolean;
    };
    active: boolean;
    satisfied: boolean;
    currentRevision?: number;
    locked?: boolean;
};
export type ArtifactListView = {
    items: ArtifactMeta[];
    total: number;
    workflow: string | null;
    turnId: string | null;
    facts: Record<string, number | string | boolean>;
    obligations: EffectiveObligation[];
};
export type ArtifactReadView = ArtifactMeta & {
    text: string;
    parts?: ArtifactPartView[];
    history?: {
        revision: number;
        text: string;
    }[];
};
export type ArtifactMutationResult = {
    ok: boolean;
    item?: ArtifactMeta;
    artifact?: MuxArtifactDoc;
    part?: MuxArtifactPartDoc;
    lockState?: MuxArtifactLockState;
    lockedRevision?: number;
    draftRevision?: number;
    partReadiness?: Record<string, MuxPartReadiness>;
    currentRevision?: number;
    error?: string;
};
export type LegacySessionCandidate = SessionSummary & {
    dbPath: string;
    meta: Record<string, unknown>;
};
export type MigrationReport = {
    discovered: number;
    indexed: number;
    imported?: number;
    skipped?: number;
    errors: {
        path: string;
        code: string;
    }[];
};
export type SendInput = Static<typeof sendInput>;
export type WindowOperation = Static<typeof windowOperation>;
export type SubmissionHandle = Awaited<ReturnType<Session["submit"]>>;
export type TranscriptGap = Extract<TranscriptItem, {
    kind: "gap";
}>;
export interface RphTranscriptHandle {
    getSnapshot(): TranscriptView;
    subscribe(listener: () => void): () => void;
    loadEarlier(): Promise<TranscriptView>;
    fillGap(gap: TranscriptGap): Promise<TranscriptView>;
}
export type SessionTranscript = RphTranscriptHandle & {
    merge(view: ConversationView): TranscriptView;
};
export type SessionSnapshot = {
    id: string;
    multiplexSummary?: MultiplexSummary;
    pid: number;
    headEventSeq: number;
    view: ConversationView;
    taskGraph: TaskGraph;
    waitGraph?: WaitGraphDoc;
    holds?: HoldsDoc;
    actors: ActorSummary[];
    rooms: RoomSummary[];
    pendingApprovals: PendingApproval[];
    pendingQuestions: PendingQuestion[];
    contextInventory: ContextInventory;
    status: "connecting" | "live" | "disconnected" | "failed";
};
type Methods<T> = {
    [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]: T[K] extends (args: infer A, ctx: infer _C) => infer R ? (args: A) => R : never;
};
export interface RphSessionClient extends Methods<Session> {
    readonly transcript: RphTranscriptHandle;
    getSnapshot(): SessionSnapshot;
    subscribe(listener: () => void): () => void;
    openChild(conversationId: number, transcript?: SessionTranscript): Promise<RphSessionClient>;
    listModels?(): Promise<HostModelInfo[]>;
    close(): Promise<void>;
}
export interface RphCatalogClient extends Methods<Catalog> {
    getSnapshot(): {
        sessions: SessionSummary[];
        workers: Record<string, WorkerStatusRecord>;
        ready: boolean;
    };
    subscribe(listener: () => void): () => void;
    openSession(id: string, transcript?: SessionTranscript): Promise<RphSessionClient>;
    listModels?(ask?: {
        sessionId?: string;
        scope?: Record<string, string>;
    }): Promise<HostModelInfo[]>;
    close(): Promise<void>;
}
export declare const RAW_TITLE_RE: RegExp;
export declare function isRawMachineTitle(title?: string | null): boolean;
export declare function sessionKindLabel(kind: SessionKindType): string;
export declare function formatShortDate(timestamp?: number): string;
export type RphChatMode = "assistant" | "actor" | "studio";
export interface RphUiSlots<TNode = unknown> {
    renderComposerAccessory?(session: SessionSnapshot): TNode;
    renderInspectorPanel?(session: SessionSnapshot): TNode;
    renderToolCard?(entry: EntryRecord, session: SessionSnapshot, pairedResults?: ReadonlyMap<string, EntryRecord>): TNode;
    renderApprovalPreview?(approval: PendingApproval, session: SessionSnapshot): TNode;
    renderHeaderBadges?(session: SessionSnapshot): TNode;
    renderRoomStage?(room: RoomSummary, session: SessionSnapshot): TNode;
    renderSidebarHeader?(): TNode;
}
export interface RphChatMountOptions<TNode = unknown> {
    client: RphSessionClient;
    theme?: string | Record<string, string>;
    slots?: RphUiSlots<TNode>;
    mode?: RphChatMode;
    speakerName?: string;
    models?: readonly HostModelInfo[];
}
export type RphExecEvent = {
    type: "session_started";
    sessionId: string;
} | {
    type: "delta";
    text: string;
} | {
    type: "tool_start";
    taskId: number;
    tool: string;
    args: unknown;
} | {
    type: "tool_end";
    taskId: number;
    result: unknown;
} | {
    type: "task_graph";
    graph: TaskGraph;
} | {
    type: "approval_required";
    approval: PendingApproval;
} | {
    type: "usage";
    usage: UsageState;
} | {
    type: "done";
    text: string;
} | {
    type: "error";
    code: string;
    data?: unknown;
};
export declare const RPH_EXEC_EXIT: {
    readonly DONE: 0;
    readonly PARKED: 2;
    readonly FAILED: 3;
};
export {};
//# sourceMappingURL=types.d.ts.map