import { type Schema } from "@earendil-works/chord";
import type { ConversationView, EntryRecord, Page, TaskGraph } from "@earendil-works/pi-durable";
import type { CompactionSummaryItem, ContextInventory, MigrationReport, ReadConversationResult, StandingSummaryRead, UsageWindowRead } from "./models/types.ts";
import type { HostGuidanceRoots, SessionKindTag } from "./host-types.ts";
export declare const ServerKind: import("@earendil-works/chord").HostKind<"rph.server", {}>;
export declare const SessionKind: import("@earendil-works/chord").HostKind<"rph.session", {
    readonly id: import("@earendil-works/chord").StringSchema<string>;
}>;
export declare const sessionKindTag: import("@earendil-works/chord").StringSchema<SessionKindTag>;
export declare const sessionListScope: Schema<{
    chat?: string | undefined;
    chatNone?: boolean | undefined;
    user?: string | undefined;
    keyPrefix?: string | undefined;
}>;
export declare const sessionList: Schema<{
    kind?: "actor" | "assistant" | "chat" | "job" | "session" | (string & {}) | undefined;
    archived?: boolean | undefined;
    limit?: number | undefined;
    before?: {
        updatedAt: number;
        id: string;
    } | undefined;
    scope?: {
        chat?: string | undefined;
        chatNone?: boolean | undefined;
        user?: string | undefined;
        keyPrefix?: string | undefined;
    } | undefined;
}>;
export declare const sessionCreate: Schema<{
    kind?: "actor" | "assistant" | "chat" | "job" | "session" | (string & {}) | undefined;
    title?: string | undefined;
    scope?: Record<string, string> | undefined;
}>;
export declare const sessionUpdate: Schema<{
    id: string;
    title?: string | undefined;
    scope?: Record<string, string> | undefined;
    archived?: boolean | undefined;
}>;
export declare const CatalogContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.catalog";
    params: {};
    history: [{
        version: "1";
        members: {
            state: {
                readonly sessions: Schema<{
                    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
                    title: string;
                    scope: Record<string, string>;
                    archived: boolean;
                    id: string;
                    createdAt: number;
                    updatedAt: number;
                    conversationId?: number | undefined;
                    preview?: string | undefined;
                }[]>;
                readonly workers: Schema<Record<string, {
                    status: "failed" | "running" | "starting" | "stopped";
                    pid?: number | undefined;
                    startedAt?: number | undefined;
                    error?: string | undefined;
                }>>;
                readonly ready: import("@earendil-works/chord").BooleanSchema;
            };
            methods: {
                readonly listSessions: import("@earendil-works/chord").Method<Schema<{
                    kind?: "actor" | "assistant" | "chat" | "job" | "session" | (string & {}) | undefined;
                    archived?: boolean | undefined;
                    limit?: number | undefined;
                    before?: {
                        updatedAt: number;
                        id: string;
                    } | undefined;
                    scope?: {
                        chat?: string | undefined;
                        chatNone?: boolean | undefined;
                        user?: string | undefined;
                        keyPrefix?: string | undefined;
                    } | undefined;
                }>, Schema<{
                    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
                    title: string;
                    scope: Record<string, string>;
                    archived: boolean;
                    id: string;
                    createdAt: number;
                    updatedAt: number;
                    conversationId?: number | undefined;
                    preview?: string | undefined;
                }[]>>;
                readonly getSession: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                }>, Schema<{
                    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
                    title: string;
                    scope: Record<string, string>;
                    archived: boolean;
                    id: string;
                    createdAt: number;
                    updatedAt: number;
                    conversationId?: number | undefined;
                    preview?: string | undefined;
                } | null>>;
                readonly createSession: import("@earendil-works/chord").Method<Schema<{
                    kind?: "actor" | "assistant" | "chat" | "job" | "session" | (string & {}) | undefined;
                    title?: string | undefined;
                    scope?: Record<string, string> | undefined;
                } | {
                    parentSessionId: string;
                    fork: {
                        disposition?: "live" | "rehearsal" | undefined;
                        label?: string | undefined;
                        mode: "cow";
                        forkSeq?: number | undefined;
                    } | {
                        disposition?: "live" | "rehearsal" | undefined;
                        label?: string | undefined;
                        mode: "clone";
                    };
                }>, Schema<{
                    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
                    title: string;
                    scope: Record<string, string>;
                    archived: boolean;
                    id: string;
                    createdAt: number;
                    updatedAt: number;
                    conversationId?: number | undefined;
                    preview?: string | undefined;
                }>>;
                readonly updateSession: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    title?: string | undefined;
                    scope?: Record<string, string> | undefined;
                    archived?: boolean | undefined;
                }>, Schema<{
                    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
                    title: string;
                    scope: Record<string, string>;
                    archived: boolean;
                    id: string;
                    createdAt: number;
                    updatedAt: number;
                    conversationId?: number | undefined;
                    preview?: string | undefined;
                }>>;
                readonly archiveSession: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    archived?: boolean | undefined;
                }>, Schema<{
                    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
                    title: string;
                    scope: Record<string, string>;
                    archived: boolean;
                    id: string;
                    createdAt: number;
                    updatedAt: number;
                    conversationId?: number | undefined;
                    preview?: string | undefined;
                }>>;
                readonly deleteSession: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly retryWorker: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly migrateLegacy: import("@earendil-works/chord").Method<Schema<{}>, Schema<MigrationReport>>;
                readonly readActorEvents: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: string | undefined;
                    afterEventSeq: number;
                    limit?: number | undefined;
                    id: string;
                }>, Schema<import("./index.ts").ReadActorEventsResult>>;
                readonly readConversation: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    conversationId?: number | undefined;
                    limit?: number | undefined;
                    minEntryId?: number | undefined;
                    maxEntryId?: number | undefined;
                    order?: "ascending" | "descending" | undefined;
                }>, Schema<ReadConversationResult | null>>;
                readonly readContextInventory: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    conversationId?: number | undefined;
                }>, Schema<ContextInventory | null>>;
                readonly readActors: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                }>, Schema<import("./index.ts").ActorSummary[]>>;
                readonly readRooms: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    actorId?: string | undefined;
                    roomId?: string | undefined;
                    before?: number | undefined;
                    limit?: number | undefined;
                }>, Schema<{
                    rooms: {
                        id: string;
                        members: string[];
                        observers?: string[] | undefined;
                        parts: Record<string, string>;
                        revision: number;
                        messageCount: number;
                        archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                    }[];
                    messages?: {
                        id: number;
                        roomId: string;
                        actorId: string;
                        text: string;
                        at: number;
                        delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
                        stage?: string | undefined;
                    }[] | undefined;
                }>>;
                readonly readMultiplexView: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    viewerSeatId: string;
                    channelId?: string | undefined;
                    beforeSeq?: number | undefined;
                    limit?: number | undefined;
                }>, Schema<{
                    seats: {
                        id: string;
                        name: string;
                        kind: "external" | "human" | "pi_agent";
                        conversationId?: number | undefined;
                        toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
                        lastFault?: {
                            seatId: string;
                            code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                            message: string;
                            retryable: boolean;
                            at: number;
                        } | undefined;
                        capabilities: string[];
                        status: "faulted" | "idle" | "parked" | "running";
                    }[];
                    visibleChannels: {
                        id: string;
                        archetype: "backstage" | "private" | "public" | "ruling";
                        members: string[];
                        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                        capabilitiesRequired: string[];
                        headMsgSeq: number;
                        createdAt: number;
                    }[];
                    messages: {
                        channelId: string;
                        fromSeatId: string;
                        toSeatIds?: string[] | undefined;
                        delivery: "passive" | "staged" | "steer" | "wake";
                        stage?: string | undefined;
                        payload: string | number | boolean | import("pi-multiplex").JsonValue[] | {
                            [key: string]: import("pi-multiplex").JsonValue;
                        } | null;
                        tags?: string[] | undefined;
                        seq: number;
                        createdAt: number;
                    }[];
                    artifacts: {
                        id: string;
                        kind: string;
                        revision: number;
                        locked: boolean;
                        lockedBy?: string | undefined;
                        signOffs: string[];
                        releasedThroughPart?: string | undefined;
                        partOrder: string[];
                        membrane: {
                            allowSeats?: string[] | undefined;
                            denySeats?: string[] | undefined;
                            requireCapabilities?: string[] | undefined;
                            archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                        };
                        updatedAt: number;
                        lockState?: "amending" | "drafting" | "locked" | undefined;
                        lockedRevision?: number | undefined;
                        draftRevision?: number | undefined;
                        partReadiness?: Record<string, import("./index.ts").MuxPartReadiness> | undefined;
                        parts: {
                            artifactId: string;
                            partId: string;
                            revision: number;
                            content: string;
                            metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                            authorSeatId: string;
                            updatedAt: number;
                            readiness?: "anchored" | "drafting" | "released" | "superseded" | undefined;
                            basedOnArtifactRevision?: number | undefined;
                            feedsFromSectionIds?: string[] | undefined;
                        }[];
                    }[];
                    activeBarriers: {
                        waitingSeatId: string;
                        targetSeatIds: string[];
                        mode: {
                            kind: "any";
                        } | {
                            kind: "all";
                        } | {
                            kind: "quorum";
                            count: number;
                        };
                        satisfiedBy: string[];
                        faults: Record<string, {
                            seatId: string;
                            code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                            message: string;
                            retryable: boolean;
                            at: number;
                        }>;
                        status: "cancelled" | "faulted" | "satisfied" | "timed_out" | "waiting";
                        deadlineAt?: number | undefined;
                        channelId?: string | undefined;
                        createdAt?: number | undefined;
                    }[];
                    coordinationSummary: string[];
                } | null>>;
                readonly readStandingSummary: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    conversationId?: number | undefined;
                }>, Schema<StandingSummaryRead | null>>;
                readonly listCompactions: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    conversationId?: number | undefined;
                    limit?: number | undefined;
                }>, Schema<CompactionSummaryItem[]>>;
                readonly readUsageWindow: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    conversationId?: number | undefined;
                }>, Schema<UsageWindowRead | null>>;
                readonly curateWindowDirect: import("@earendil-works/chord").Method<Schema<import("./index.ts").CurateWindowDirectInput>, Schema<import("./index.ts").CurateWindowDirectResult>>;
                readonly readDocumentSlice: import("@earendil-works/chord").Method<Schema<import("./index.ts").ReadDocumentSliceInput>, Schema<import("./index.ts").ReadDocumentSliceResult | null>>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const windowOperation: Schema<{
    conversationId?: number | undefined;
    action: "bring_back" | "handoff" | "let_go";
    entryIds?: number[] | undefined;
    text?: string | undefined;
    housekeepingCheckpoint?: boolean | undefined;
    expectedHeadEntryId?: number | undefined;
}>;
export declare const sendInput: Schema<{
    conversationId?: number | undefined;
    text: string;
    requestId?: string | undefined;
    runEpochId?: string | undefined;
    whenBusy?: "followUp" | "reject" | "steer" | undefined;
    onAbort?: "keep" | "withdraw" | undefined;
}>;
export declare const approvalAnswer: Schema<import("./index.ts").AnswerApprovalInput>;
export declare const questionAnswer: Schema<import("./index.ts").AnswerQuestionInput>;
export declare const sessionConfiguration: Schema<{
    conversationId?: number | undefined;
    model?: {
        provider: string;
        modelId: string;
    } | null | undefined;
    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | undefined;
}>;
export declare const SessionContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.session";
    params: {
        readonly id: import("@earendil-works/chord").StringSchema<string>;
    };
    history: [{
        version: "1";
        members: {
            state: {
                readonly pid: import("@earendil-works/chord").NumberSchema<number>;
                readonly headEventSeq: import("@earendil-works/chord").IntegerSchema<number>;
                readonly view: Schema<ConversationView>;
                readonly taskGraph: Schema<TaskGraph>;
                readonly waitGraph: Schema<import("./index.ts").WaitGraphDoc>;
                readonly holds: Schema<import("./index.ts").HoldsDoc>;
                readonly actors: Schema<import("./index.ts").ActorSummary[]>;
                readonly rooms: Schema<{
                    id: string;
                    members: string[];
                    observers?: string[] | undefined;
                    parts: Record<string, string>;
                    revision: number;
                    messageCount: number;
                    archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                }[]>;
                readonly multiplexSummary: Schema<{
                    seats: number;
                    channels: number;
                    activeBarriers: number;
                    lockedArtifacts: number;
                    disposition: "discarded" | "live" | "promoted" | "rehearsal";
                    parentSessionId?: string | undefined;
                    label?: string | undefined;
                    coordinationSummary: string[];
                }>;
                readonly pendingApprovals: Schema<import("./index.ts").PendingApprovalView[]>;
                readonly pendingQuestions: Schema<import("./index.ts").PendingQuestionView[]>;
                readonly contextInventory: Schema<ContextInventory>;
            };
            methods: {
                readonly ping: import("@earendil-works/chord").Method<Schema<{}>, Schema<{
                    pid: number;
                    id: string;
                    conversationId: number;
                }>>;
                readonly submit: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    text: string;
                    requestId?: string | undefined;
                    runEpochId?: string | undefined;
                    whenBusy?: "followUp" | "reject" | "steer" | undefined;
                    onAbort?: "keep" | "withdraw" | undefined;
                }>, Schema<{
                    id: number;
                    conversationId: number;
                }>>;
                readonly editQueuedSubmission: import("@earendil-works/chord").Method<Schema<import("./index.ts").EditQueuedSubmissionInput>, Schema<import("./index.ts").EditQueuedSubmissionResult>>;
                readonly withdrawQueuedSubmission: import("@earendil-works/chord").Method<Schema<import("./index.ts").WithdrawQueuedSubmissionInput>, Schema<import("./index.ts").WithdrawQueuedSubmissionResult>>;
                readonly wakeActorNow: import("@earendil-works/chord").Method<Schema<import("./index.ts").WakeActorNowInput>, Schema<import("./index.ts").WakeActorNowResult>>;
                readonly wakeActors: import("@earendil-works/chord").Method<Schema<import("./index.ts").WakeStandingActorsInput>, Schema<import("./index.ts").WakeStandingActorsResult>>;
                readonly joinActors: import("@earendil-works/chord").Method<Schema<import("./index.ts").JoinStandingActorsInput>, Schema<import("./index.ts").JoinStandingActorsResult>>;
                readonly continueRun: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    requestId?: string | undefined;
                }>, Schema<{
                    id: number;
                    conversationId: number;
                }>>;
                readonly abort: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    submissionId?: number | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly abortEpoch: import("@earendil-works/chord").Method<Schema<import("./index.ts").AbortEpochInput>, Schema<import("./index.ts").AbortEpochResult>>;
                readonly cutoffActors: import("@earendil-works/chord").Method<Schema<import("./index.ts").CutoffActorsInput>, Schema<import("./index.ts").CutoffActorsResult>>;
                readonly readActorEvents: import("@earendil-works/chord").Method<Schema<import("./index.ts").ReadActorEventsInput>, Schema<import("./index.ts").ReadActorEventsResult>>;
                readonly holdScope: import("@earendil-works/chord").Method<Schema<import("./index.ts").ScopedHoldInput>, Schema<import("./index.ts").ScopedHoldResult>>;
                readonly hotSwapModel: import("@earendil-works/chord").Method<Schema<import("./index.ts").HotSwapModelInput>, Schema<import("./index.ts").HotSwapModelResult>>;
                readonly readEvents: import("@earendil-works/chord").Method<Schema<import("./index.ts").ReadEventsInput>, Schema<import("./index.ts").ReadEventsResult>>;
                readonly entries: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    minEntryId?: number | undefined;
                    maxEntryId?: number | undefined;
                    limit?: number | undefined;
                    order?: "ascending" | "descending" | undefined;
                    cursor?: Record<string, unknown> | undefined;
                }>, Schema<Page<EntryRecord, Readonly<Record<string, import("pi-multiplex").JsonValue>>>>>;
                readonly configure: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    model?: {
                        provider: string;
                        modelId: string;
                    } | null | undefined;
                    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly ensureActor: import("@earendil-works/chord").Method<Schema<{
                    role?: string | null | undefined;
                    name?: string | undefined;
                    standing?: boolean | undefined;
                    systemPrompt?: string | undefined;
                    model?: {
                        provider: string;
                        modelId: string;
                    } | null | undefined;
                    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | null | undefined;
                    sampling?: import("./host-types.ts").ActorSampling | null | undefined;
                    limits?: import("./host-types.ts").ActorLimits | null | undefined;
                    tools?: string[] | Record<string, "deferred" | "off" | "on"> | {
                        remove: string[];
                    } | null | undefined;
                    id: string;
                    actorId?: string | undefined;
                } | {
                    role?: string | null | undefined;
                    name?: string | undefined;
                    standing?: boolean | undefined;
                    systemPrompt?: string | undefined;
                    model?: {
                        provider: string;
                        modelId: string;
                    } | null | undefined;
                    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | null | undefined;
                    sampling?: import("./host-types.ts").ActorSampling | null | undefined;
                    limits?: import("./host-types.ts").ActorLimits | null | undefined;
                    tools?: string[] | Record<string, "deferred" | "off" | "on"> | {
                        remove: string[];
                    } | null | undefined;
                    actorId: string;
                    id?: string | undefined;
                }>, Schema<{
                    id: string;
                    role?: string | undefined;
                    name: string;
                    conversationId: number;
                    standing: boolean;
                    standingPaused?: boolean | undefined;
                    configGeneration?: number | undefined;
                    model?: {
                        provider: string;
                        modelId: string;
                    } | undefined;
                    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | undefined;
                    sampling?: import("./host-types.ts").ActorSampling | undefined;
                    limits?: import("./host-types.ts").ActorLimits | undefined;
                }>>;
                readonly invalidateGuidance: import("@earendil-works/chord").Method<Schema<{
                    revision: string;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly fork: import("@earendil-works/chord").Method<Schema<{
                    disposition?: "live" | "rehearsal" | undefined;
                    label?: string | undefined;
                    mode: "cow";
                    forkSeq?: number | undefined;
                } | {
                    disposition?: "live" | "rehearsal" | undefined;
                    label?: string | undefined;
                    mode: "clone";
                } | {
                    conversationId?: number | undefined;
                    mode?: "conversation" | undefined;
                    entryId: number;
                    rebindActorId?: string | undefined;
                    actorName?: string | undefined;
                    standing?: boolean | undefined;
                }>, Schema<{
                    conversationId: number;
                    sessionId?: string | undefined;
                    disposition?: "discarded" | "live" | "promoted" | "rehearsal" | undefined;
                    label?: string | undefined;
                }>>;
                readonly registerSeat: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    name: string;
                    kind: "external" | "human" | "pi_agent";
                    conversationId?: number | undefined;
                    toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
                    lastFault?: {
                        seatId: string;
                        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                        message: string;
                        retryable: boolean;
                        at: number;
                    } | undefined;
                    capabilities?: string[] | undefined;
                    status?: "faulted" | "idle" | "parked" | "running" | undefined;
                }>, Schema<{
                    id: string;
                    name: string;
                    kind: "external" | "human" | "pi_agent";
                    conversationId?: number | undefined;
                    toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
                    lastFault?: {
                        seatId: string;
                        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                        message: string;
                        retryable: boolean;
                        at: number;
                    } | undefined;
                    capabilities: string[];
                    status: "faulted" | "idle" | "parked" | "running";
                }>>;
                readonly reportSeatFault: import("@earendil-works/chord").Method<Schema<{
                    seatId: string;
                    code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                    message: string;
                    retryable: boolean;
                    at: number;
                }>, import("@earendil-works/chord").IntegerSchema<number>>;
                readonly retrySeat: import("@earendil-works/chord").Method<Schema<{
                    seatId: string;
                }>, Schema<{
                    id: string;
                    name: string;
                    kind: "external" | "human" | "pi_agent";
                    conversationId?: number | undefined;
                    toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
                    lastFault?: {
                        seatId: string;
                        code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
                        message: string;
                        retryable: boolean;
                        at: number;
                    } | undefined;
                    capabilities: string[];
                    status: "faulted" | "idle" | "parked" | "running";
                }>>;
                readonly createChannel: import("@earendil-works/chord").Method<Schema<{
                    id: string;
                    archetype: "backstage" | "private" | "public" | "ruling";
                    members: string[];
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    capabilitiesRequired?: string[] | undefined;
                    now?: number | undefined;
                }>, Schema<{
                    id: string;
                    archetype: "backstage" | "private" | "public" | "ruling";
                    members: string[];
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    capabilitiesRequired: string[];
                    headMsgSeq: number;
                    createdAt: number;
                }>>;
                readonly drainStage: import("@earendil-works/chord").Method<Schema<{
                    stage: string;
                    seatIds?: string[] | undefined;
                    now?: number | undefined;
                    runEpochId?: string | undefined;
                }>, Schema<{
                    channelId: string;
                    fromSeatId: string;
                    toSeatIds?: string[] | undefined;
                    delivery: "passive" | "staged" | "steer" | "wake";
                    stage?: string | undefined;
                    payload: string | number | boolean | import("pi-multiplex").JsonValue[] | {
                        [key: string]: import("pi-multiplex").JsonValue;
                    } | null;
                    tags?: string[] | undefined;
                    seq: number;
                    createdAt: number;
                }[]>>;
                readonly promoteArtifacts: import("@earendil-works/chord").Method<Schema<{
                    fromSessionId: string;
                    artifactIds: string[];
                }>, Schema<{
                    id: string;
                    kind: string;
                    revision: number;
                    locked: boolean;
                    lockedBy?: string | undefined;
                    signOffs: string[];
                    releasedThroughPart?: string | undefined;
                    partOrder: string[];
                    membrane: {
                        allowSeats?: string[] | undefined;
                        denySeats?: string[] | undefined;
                        requireCapabilities?: string[] | undefined;
                        archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                    };
                    updatedAt: number;
                    parts: {
                        artifactId: string;
                        partId: string;
                        revision: number;
                        content: string;
                        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                        authorSeatId: string;
                        updatedAt: number;
                    }[];
                }[]>>;
                readonly discardBranch: import("@earendil-works/chord").Method<Schema<{}>, Schema<"discarded" | "live" | "promoted" | "rehearsal">>;
                readonly compact: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    instructions?: string | undefined;
                }>, Schema<{
                    taskId: number;
                }>>;
                readonly windowOp: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    action: "bring_back" | "handoff" | "let_go";
                    entryIds?: number[] | undefined;
                    text?: string | undefined;
                    housekeepingCheckpoint?: boolean | undefined;
                    expectedHeadEntryId?: number | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly answerApproval: import("@earendil-works/chord").Method<Schema<import("./index.ts").AnswerApprovalInput>, Schema<import("./index.ts").HumanGateResolveOutcome>>;
                readonly answerQuestion: import("@earendil-works/chord").Method<Schema<import("./index.ts").AnswerQuestionInput>, Schema<import("./index.ts").HumanGateResolveOutcome>>;
                readonly excise: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    actorId: string;
                    entryIds: number[];
                    replacement?: string | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly setWorkflow: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    workflow?: string | null | undefined;
                    turnId?: string | null | undefined;
                    required?: {
                        id: string;
                        kind: string;
                        mustLock?: boolean | undefined;
                        requiresFreshLock?: string | undefined;
                        before?: string[] | undefined;
                        when?: {
                            field: string;
                            op: "eq" | "gt" | "gte" | "lt" | "lte";
                            value: string | number | boolean;
                        } | undefined;
                    }[] | undefined;
                    facts?: Record<string, string | number | boolean> | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly listArtifacts: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    limit?: number | undefined;
                }>, Schema<{
                    items: {
                        id: string;
                        kind: string;
                        revision: number;
                        locked: boolean;
                        lockState?: "amending" | "drafting" | "locked" | undefined;
                        lockedRevision?: number | undefined;
                        draftRevision?: number | undefined;
                        partReadiness?: Record<string, import("./index.ts").MuxPartReadiness> | undefined;
                    }[];
                    total: number;
                    workflow: string | null;
                    turnId: string | null;
                    facts: Record<string, string | number | boolean>;
                    obligations: {
                        id: string;
                        kind: string;
                        mustLock?: boolean | undefined;
                        before?: string[] | undefined;
                        when?: {
                            field: string;
                            op: "eq" | "gt" | "gte" | "lt" | "lte";
                            value: string | number | boolean;
                        } | undefined;
                        active: boolean;
                        satisfied: boolean;
                        currentRevision?: number | undefined;
                        locked?: boolean | undefined;
                    }[];
                }>>;
                readonly readArtifact: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    id: string;
                    revision?: number | undefined;
                    includeHistory?: boolean | undefined;
                    historyLimit?: number | undefined;
                }>, Schema<{
                    id: string;
                    kind: string;
                    revision: number;
                    locked: boolean;
                    lockState?: "amending" | "drafting" | "locked" | undefined;
                    lockedRevision?: number | undefined;
                    draftRevision?: number | undefined;
                    partReadiness?: Record<string, import("./index.ts").MuxPartReadiness> | undefined;
                    text: string;
                    parts?: {
                        artifactId: string;
                        partId: string;
                        revision: number;
                        content: string;
                        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                        authorSeatId: string;
                        updatedAt: number;
                        readiness?: "anchored" | "drafting" | "released" | "superseded" | undefined;
                        basedOnArtifactRevision?: number | undefined;
                        feedsFromSectionIds?: string[] | undefined;
                    }[] | undefined;
                    history?: {
                        revision: number;
                        text: string;
                    }[] | undefined;
                } | null>>;
                readonly mutateArtifact: import("@earendil-works/chord").Method<Schema<{
                    conversationId?: number | undefined;
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    content: string;
                    action: "upsertPart";
                    authorSeatId: string;
                    afterPartId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    conversationId?: number | undefined;
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    content: string;
                    action: "editPart";
                    authorSeatId?: string | undefined;
                    expectedPartRevision: number;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    action: "create";
                    kind: string;
                    text?: string | undefined;
                    authorSeatId?: string | undefined;
                    membrane?: {
                        allowSeats?: string[] | undefined;
                        denySeats?: string[] | undefined;
                        requireCapabilities?: string[] | undefined;
                        archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                    } | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    action: "revise";
                    text: string;
                    authorSeatId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    action: "releaseThrough";
                    partId: string;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    action: "signOff";
                    seatId: string;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    action: "lock";
                    seatId?: string | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    action: "amend";
                    seatId?: string | undefined;
                    reason: string;
                    text?: string | undefined;
                } | {
                    conversationId?: number | undefined;
                    artifactId: string;
                    action: "beginAmend";
                    expectedLockedRevision: number;
                    actorSeatId: string;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    action: "beginAmend";
                    expectedLockedRevision: number;
                    actorSeatId: string;
                } | {
                    conversationId?: number | undefined;
                    artifactId: string;
                    action: "relockAmend";
                    expectedDraftRevision: number;
                    amendedSectionIds: string[];
                    content?: string | undefined;
                    text?: string | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    action: "relockAmend";
                    expectedDraftRevision: number;
                    amendedSectionIds: string[];
                    content?: string | undefined;
                    text?: string | undefined;
                } | {
                    conversationId?: number | undefined;
                    artifactId: string;
                    action: "cancelAmend";
                    expectedDraftRevision: number;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    action: "cancelAmend";
                    expectedDraftRevision: number;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    content: string;
                    action: "upsertPart";
                    authorSeatId: string;
                    afterPartId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    content: string;
                    action: "upsertPart";
                    authorSeatId: string;
                    afterPartId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    text: string;
                    action: "upsertPart";
                    authorSeatId: string;
                    afterPartId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    text: string;
                    action: "upsertPart";
                    authorSeatId: string;
                    afterPartId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    content: string;
                    action: "editPart";
                    authorSeatId?: string | undefined;
                    expectedPartRevision: number;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    content: string;
                    action: "editPart";
                    authorSeatId?: string | undefined;
                    expectedPartRevision: number;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    text: string;
                    action: "editPart";
                    authorSeatId?: string | undefined;
                    expectedPartRevision: number;
                } | {
                    conversationId?: number | undefined;
                    id: string;
                    kind?: string | undefined;
                    expectedRevision?: number | undefined;
                    revision?: number | undefined;
                    partId: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    basedOnArtifactRevision?: number | undefined;
                    feedsFromSectionIds?: string[] | undefined;
                    text: string;
                    action: "editPart";
                    authorSeatId?: string | undefined;
                    expectedPartRevision: number;
                } | {
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    action: "create";
                    kind: string;
                    membrane?: {
                        allowSeats?: string[] | undefined;
                        denySeats?: string[] | undefined;
                        requireCapabilities?: string[] | undefined;
                        archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                    } | undefined;
                } | {
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    partId: string;
                    content: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    action: "upsertPart";
                    authorSeatId: string;
                    afterPartId?: string | undefined;
                    expectedPartRevision?: number | undefined;
                } | {
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    partId: string;
                    content: string;
                    metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                    action: "editPart";
                    authorSeatId?: string | undefined;
                    expectedPartRevision: number;
                } | {
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    action: "releaseThrough";
                    partId: string;
                } | {
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    action: "signOff";
                    seatId: string;
                } | {
                    artifactId: string;
                    expectedRevision?: number | undefined;
                    now?: number | undefined;
                    action: "lock";
                    seatId: string;
                } | {
                    artifactId: string;
                    now?: number | undefined;
                    action: "amend";
                    reason: string;
                    expectedRevision: number;
                    seatId?: string | undefined;
                }>, Schema<{
                    ok: boolean;
                    item?: {
                        id: string;
                        kind: string;
                        revision: number;
                        locked: boolean;
                        lockState?: "amending" | "drafting" | "locked" | undefined;
                        lockedRevision?: number | undefined;
                        draftRevision?: number | undefined;
                        partReadiness?: Record<string, import("./index.ts").MuxPartReadiness> | undefined;
                    } | undefined;
                    artifact?: {
                        id: string;
                        kind: string;
                        revision: number;
                        locked: boolean;
                        lockedBy?: string | undefined;
                        signOffs: string[];
                        releasedThroughPart?: string | undefined;
                        partOrder: string[];
                        membrane: {
                            allowSeats?: string[] | undefined;
                            denySeats?: string[] | undefined;
                            requireCapabilities?: string[] | undefined;
                            archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                        };
                        updatedAt: number;
                    } | undefined;
                    part?: {
                        artifactId: string;
                        partId: string;
                        revision: number;
                        content: string;
                        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                        authorSeatId: string;
                        updatedAt: number;
                    } | undefined;
                    lockState?: "amending" | "drafting" | "locked" | undefined;
                    lockedRevision?: number | undefined;
                    draftRevision?: number | undefined;
                    partReadiness?: Record<string, import("./index.ts").MuxPartReadiness> | undefined;
                    currentRevision?: number | undefined;
                    error?: string | undefined;
                }>>;
                readonly listRoomsForActor: import("@earendil-works/chord").Method<Schema<{
                    actorId: string;
                }>, Schema<{
                    id: string;
                    members: string[];
                    observers?: string[] | undefined;
                    parts: Record<string, string>;
                    revision: number;
                    messageCount: number;
                    archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                }[]>>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const ConversationContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.conversation";
    params: {
        readonly id: import("@earendil-works/chord").StringSchema<string>;
        readonly conversationId: import("@earendil-works/chord").IntegerSchema<number>;
    };
    history: [{
        version: "1";
        members: {
            state: {
                readonly view: Schema<ConversationView>;
                readonly contextInventory: Schema<ContextInventory>;
            };
            methods: {};
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const RoomContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.room";
    params: {
        readonly id: import("@earendil-works/chord").StringSchema<string>;
        readonly roomId: import("@earendil-works/chord").StringSchema<string>;
    };
    history: [{
        version: "1";
        members: {
            state: {
                readonly room: Schema<{
                    id: string;
                    members: string[];
                    observers?: string[] | undefined;
                    parts: Record<string, string>;
                    revision: number;
                    messageCount: number;
                    archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
                }>;
            };
            methods: {
                readonly postMessage: import("@earendil-works/chord").Method<Schema<{
                    actorId: string;
                    text: string;
                    to?: string | string[] | undefined;
                    wake?: boolean | undefined;
                    urgent?: boolean | undefined;
                    delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
                    stage?: string | undefined;
                }>, Schema<{
                    id: number;
                    roomId: string;
                    actorId: string;
                    text: string;
                    at: number;
                    delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
                    stage?: string | undefined;
                }>>;
                readonly listMessages: import("@earendil-works/chord").Method<Schema<{
                    before?: number | undefined;
                    limit?: number | undefined;
                    actorId?: string | undefined;
                }>, Schema<{
                    id: number;
                    roomId: string;
                    actorId: string;
                    text: string;
                    at: number;
                    delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
                    stage?: string | undefined;
                }[]>>;
                readonly updatePart: import("@earendil-works/chord").Method<Schema<{
                    part: string;
                    text: string;
                    revision: number;
                    actorId?: string | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly addMember: import("@earendil-works/chord").Method<Schema<{
                    actorId: string;
                    partitionKey?: string | undefined;
                }>, import("@earendil-works/chord").BooleanSchema>;
                readonly removeMember: import("@earendil-works/chord").Method<Schema<{
                    actorId: string;
                }>, import("@earendil-works/chord").BooleanSchema>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const ConfigContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.config";
    params: {};
    history: [{
        version: "1";
        members: {
            state: {
                settings: Schema<Record<string, import("pi-multiplex").JsonValue>>;
                guidanceLayers: Schema<string[]>;
                providers: Schema<string[]>;
            };
            methods: {
                readonly getSettings: import("@earendil-works/chord").Method<Schema<{}>, Schema<Record<string, import("pi-multiplex").JsonValue>>>;
                readonly updateSettings: import("@earendil-works/chord").Method<Schema<{
                    settings: Record<string, import("pi-multiplex").JsonValue>;
                }>, Schema<Record<string, import("pi-multiplex").JsonValue>>>;
                readonly listProviders: import("@earendil-works/chord").Method<Schema<{}>, Schema<string[]>>;
                readonly listModels: import("@earendil-works/chord").Method<Schema<{
                    sessionId?: string | undefined;
                    scope?: Record<string, string> | undefined;
                }>, Schema<import("./host-types.ts").HostModelInfo[]>>;
                readonly listGuidance: import("@earendil-works/chord").Method<Schema<{}>, Schema<string[]>>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const HostToolsContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.host.tools";
    params: {};
    history: [{
        version: "1";
        members: {
            state: {};
            methods: {
                readonly definitions: import("@earendil-works/chord").Method<Schema<{
                    sessionId: string;
                    scope?: Record<string, string> | undefined;
                }>, Schema<import("./host-types.ts").HostToolSpec[]>>;
                readonly invoke: import("@earendil-works/chord").Method<Schema<import("./host-types.ts").HostToolCall>, Schema<import("./host-types.ts").HostToolResult>>;
                readonly onActorHeld: import("@earendil-works/chord").Method<Schema<import("./host-types.ts").HostActorHeldEvent>, import("@earendil-works/chord").BooleanSchema>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const HostModelsContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.host.models";
    params: {};
    history: [{
        version: "1";
        members: {
            state: {};
            methods: {
                readonly resolve: import("@earendil-works/chord").Method<Schema<{
                    sessionId: string;
                    provider: string;
                    modelId: string;
                    scope?: Record<string, string> | undefined;
                }>, Schema<import("./host-types.ts").HostModelResolved | null>>;
                readonly listProviders: import("@earendil-works/chord").Method<Schema<{
                    sessionId: string;
                }>, Schema<string[]>>;
                readonly listModels: import("@earendil-works/chord").Method<Schema<{
                    sessionId?: string | undefined;
                    scope?: Record<string, string> | undefined;
                }>, Schema<import("./host-types.ts").HostModelInfo[]>>;
                readonly defaultModel: import("@earendil-works/chord").Method<Schema<{
                    sessionId: string;
                    kind?: "actor" | "assistant" | "chat" | "job" | "session" | (string & {}) | undefined;
                    scope?: Record<string, string> | undefined;
                }>, Schema<import("./host-types.ts").HostModelDefault | null>>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
export declare const hostGuidanceRoots: Schema<HostGuidanceRoots>;
export declare const HostGuidanceContract: import("@earendil-works/chord").Contract<{
    kind: "remote";
    name: "rph.host.guidance";
    params: {};
    history: [{
        version: "1";
        members: {
            state: {};
            methods: {
                readonly roots: import("@earendil-works/chord").Method<Schema<{
                    sessionId: string;
                    scope?: Record<string, string> | undefined;
                }>, Schema<HostGuidanceRoots>>;
                readonly overlay: import("@earendil-works/chord").Method<Schema<{
                    sessionId: string;
                    scope?: Record<string, string> | undefined;
                    actorRole?: string | undefined;
                    knownRevision?: string | undefined;
                }>, Schema<{
                    readonly unchanged: true;
                    readonly revision: string;
                } | {
                    readonly unchanged: false;
                    readonly revision: string;
                    readonly files: Readonly<Record<string, import("./host-types.ts").HostGuidanceOverlayFile>>;
                } | null>>;
            };
            events: Record<never, never>;
        };
        ticks: import("@earendil-works/chord").TicksOf<Record<never, never>>;
        changes: never;
    }];
}>;
//# sourceMappingURL=chord.d.ts.map