import { type Schema } from "@earendil-works/pi-schema";
import type { ActorLimits, ActorSampling, ActorToolsSpec, Effort, HoldScopeKind, HostActorHeldEvent, HostGuidanceOverlayFile, HostGuidanceOverlayResult, HostModelAcpConfig, HostModelAuth, HostModelCost, HostModelDefault, HostModelInfo, HostModelResolved, HostToolCall, HostToolContentBlock, HostToolResult, HostToolSpec } from "../host-types.ts";
import type { AbortEpochInput, AbortEpochResult, ActiveHoldsSummary, ActorSummary, AnswerApprovalInput, AnswerQuestionInput, CutoffActorsInput, CutoffActorsResult, ReadActorEventsInput, ReadActorEventsResult, RphActorStreamEvent, CurateWindowDirectInput, CurateWindowDirectResult, EditQueuedSubmissionInput, EditQueuedSubmissionResult, HoldsDoc, HotSwapModelInput, HotSwapModelResult, HumanGateResolveOutcome, JoinStandingActorsInput, JoinStandingActorsResult, MuxArtifactLockState, MuxPartReadiness, PendingApprovalView, PendingQuestionView, ReadDocumentSliceInput, ReadDocumentSliceResult, ReadEventsInput, ReadEventsResult, ScopedHoldInput, ScopedHoldRecord, ScopedHoldResult, SessionStreamEvent, SubmissionDeliveryPhase, WaitGraphDoc, WaitGraphEdgeRecord, WakeActorNowInput, WakeActorNowResult, WakeStandingActorsInput, WakeStandingActorsResult, WithdrawQueuedSubmissionInput, WithdrawQueuedSubmissionResult } from "./types.ts";
export declare function chordRecords<T>(schema: Schema<T>): Schema<T>;
export declare const ConfigStateSchema: {
    settings: Schema<Record<string, import("pi-multiplex").JsonValue>>;
    guidanceLayers: Schema<string[]>;
    providers: Schema<string[]>;
};
export declare const HostModelCostSchema: Schema<HostModelCost>;
export declare const HostModelAuthSchema: Schema<HostModelAuth>;
export declare const EffortSchema: Schema<Effort>;
export declare const HostModelAcpConfigSchema: Schema<HostModelAcpConfig>;
export declare const HostModelInfoSchema: Schema<HostModelInfo>;
export declare const HostModelResolvedSchema: Schema<HostModelResolved>;
export declare const HostModelDefaultSchema: Schema<HostModelDefault>;
export declare const HostToolSpecSchema: Schema<HostToolSpec>;
export declare const HostToolCallSchema: Schema<HostToolCall>;
export declare const HostToolContentBlockSchema: Schema<HostToolContentBlock>;
export declare const HostToolResultSchema: Schema<HostToolResult>;
export declare const RphDrainStageOptionsSchema: Schema<{
    stage: string;
    seatIds?: string[] | undefined;
    now?: number | undefined;
    runEpochId?: string | undefined;
}>;
export declare const MultiplexQuerySchema: Schema<{
    id: string;
    viewerSeatId: string;
    channelId?: string | undefined;
    beforeSeq?: number | undefined;
    limit?: number | undefined;
}>;
export declare const MultiplexSummarySchema: Schema<{
    seats: number;
    channels: number;
    activeBarriers: number;
    lockedArtifacts: number;
    disposition: "discarded" | "live" | "promoted" | "rehearsal";
    parentSessionId?: string | undefined;
    label?: string | undefined;
    coordinationSummary: string[];
}>;
export declare const SessionBranchSchema: Schema<{
    disposition?: "live" | "rehearsal" | undefined;
    label?: string | undefined;
    mode: "cow";
    forkSeq?: number | undefined;
} | {
    disposition?: "live" | "rehearsal" | undefined;
    label?: string | undefined;
    mode: "clone";
}>;
export declare const SessionForkSchema: Schema<{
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
}>;
export declare const ForkResultSchema: Schema<{
    conversationId: number;
    sessionId?: string | undefined;
    disposition?: "discarded" | "live" | "promoted" | "rehearsal" | undefined;
    label?: string | undefined;
}>;
export declare const RoomSummarySchema: Schema<{
    id: string;
    members: string[];
    observers?: string[] | undefined;
    parts: Record<string, string>;
    revision: number;
    messageCount: number;
    archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
}>;
export declare const RoomMessageSchema: Schema<{
    id: number;
    roomId: string;
    actorId: string;
    text: string;
    at: number;
    delivery?: "passive" | "staged" | "steer" | "wake" | undefined;
    stage?: string | undefined;
}>;
export declare const RoomReadResultSchema: Schema<{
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
}>;
export declare const MuxArtifactLockStateSchema: Schema<MuxArtifactLockState>;
export declare const MuxPartReadinessSchema: Schema<MuxPartReadiness>;
export declare const ArtifactMutationSchema: Schema<{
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
}>;
export declare const ArtifactPartViewSchema: Schema<{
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
}>;
export declare const RphMuxArtifactViewSchema: Schema<{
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
    partReadiness?: Record<string, MuxPartReadiness> | undefined;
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
}>;
export declare const RphReadMultiplexViewResultSchema: Schema<{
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
        partReadiness?: Record<string, MuxPartReadiness> | undefined;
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
}>;
export declare const ArtifactListSchema: Schema<{
    items: {
        id: string;
        kind: string;
        revision: number;
        locked: boolean;
        lockState?: "amending" | "drafting" | "locked" | undefined;
        lockedRevision?: number | undefined;
        draftRevision?: number | undefined;
        partReadiness?: Record<string, MuxPartReadiness> | undefined;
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
}>;
export declare const ArtifactReadSchema: Schema<{
    id: string;
    kind: string;
    revision: number;
    locked: boolean;
    lockState?: "amending" | "drafting" | "locked" | undefined;
    lockedRevision?: number | undefined;
    draftRevision?: number | undefined;
    partReadiness?: Record<string, MuxPartReadiness> | undefined;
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
}>;
export declare const ArtifactMutationResultSchema: Schema<{
    ok: boolean;
    item?: {
        id: string;
        kind: string;
        revision: number;
        locked: boolean;
        lockState?: "amending" | "drafting" | "locked" | undefined;
        lockedRevision?: number | undefined;
        draftRevision?: number | undefined;
        partReadiness?: Record<string, MuxPartReadiness> | undefined;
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
    partReadiness?: Record<string, MuxPartReadiness> | undefined;
    currentRevision?: number | undefined;
    error?: string | undefined;
}>;
export declare const HostGuidanceOverlayFileSchema: Schema<HostGuidanceOverlayFile>;
export declare const HostGuidanceOverlayResultSchema: Schema<HostGuidanceOverlayResult>;
export declare const ActorModelRefSchema: Schema<{
    provider: string;
    modelId: string;
}>;
export declare const ActorSamplingSchema: Schema<ActorSampling>;
export declare const ActorLimitsSchema: Schema<ActorLimits>;
export declare const ActorToolsSpecSchema: Schema<ActorToolsSpec>;
export declare const ActorSummarySchema: Schema<ActorSummary>;
export declare const EnsureActorInputSchema: Schema<{
    role?: string | null | undefined;
    name?: string | undefined;
    standing?: boolean | undefined;
    systemPrompt?: string | undefined;
    model?: {
        provider: string;
        modelId: string;
    } | null | undefined;
    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | null | undefined;
    sampling?: ActorSampling | null | undefined;
    limits?: ActorLimits | null | undefined;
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
    sampling?: ActorSampling | null | undefined;
    limits?: ActorLimits | null | undefined;
    tools?: string[] | Record<string, "deferred" | "off" | "on"> | {
        remove: string[];
    } | null | undefined;
    actorId: string;
    id?: string | undefined;
}>;
export declare const EnsureActorOutputSchema: Schema<{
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
    sampling?: ActorSampling | undefined;
    limits?: ActorLimits | undefined;
}>;
export declare const HoldScopeKindSchema: Schema<HoldScopeKind>;
export declare const HostActorHeldEventSchema: Schema<HostActorHeldEvent>;
export declare const WaitGraphEdgeRecordSchema: Schema<WaitGraphEdgeRecord>;
export declare const WaitGraphDocSchema: Schema<WaitGraphDoc>;
export declare const ScopedHoldRecordSchema: Schema<ScopedHoldRecord>;
export declare const HoldsDocSchema: Schema<HoldsDoc>;
export declare const ActiveHoldsSummarySchema: Schema<ActiveHoldsSummary>;
export declare const ScopedHoldInputSchema: Schema<ScopedHoldInput>;
export declare const ScopedHoldResultSchema: Schema<ScopedHoldResult>;
export declare const SubmissionDeliveryPhaseSchema: Schema<SubmissionDeliveryPhase>;
export declare const EditQueuedSubmissionInputSchema: Schema<EditQueuedSubmissionInput>;
export declare const EditQueuedSubmissionResultSchema: Schema<EditQueuedSubmissionResult>;
export declare const WithdrawQueuedSubmissionInputSchema: Schema<WithdrawQueuedSubmissionInput>;
export declare const WithdrawQueuedSubmissionResultSchema: Schema<WithdrawQueuedSubmissionResult>;
export declare const WakeActorNowInputSchema: Schema<WakeActorNowInput>;
export declare const WakeActorNowResultSchema: Schema<WakeActorNowResult>;
export declare const WakeStandingActorsInputSchema: Schema<WakeStandingActorsInput>;
export declare const WakeStandingActorsResultSchema: Schema<WakeStandingActorsResult>;
export declare const JoinStandingActorsInputSchema: Schema<JoinStandingActorsInput>;
export declare const JoinStandingActorsResultSchema: Schema<JoinStandingActorsResult>;
export declare const CutoffActorsInputSchema: Schema<CutoffActorsInput>;
export declare const CutoffActorsResultSchema: Schema<CutoffActorsResult>;
export declare const AbortEpochInputSchema: Schema<AbortEpochInput>;
export declare const AbortEpochResultSchema: Schema<AbortEpochResult>;
export declare const PendingQuestionViewSchema: Schema<PendingQuestionView>;
export declare const PendingApprovalViewSchema: Schema<PendingApprovalView>;
export declare const HumanGateResolveOutcomeSchema: Schema<HumanGateResolveOutcome>;
export declare const AnswerQuestionInputSchema: Schema<AnswerQuestionInput>;
export declare const AnswerApprovalInputSchema: Schema<AnswerApprovalInput>;
export declare const HotSwapModelInputSchema: Schema<HotSwapModelInput>;
export declare const HotSwapModelResultSchema: Schema<HotSwapModelResult>;
export declare const RphActorStreamEventSchema: Schema<RphActorStreamEvent>;
export declare const ReadActorEventsInputSchema: Schema<ReadActorEventsInput>;
export declare const CatalogActorEventsInputSchema: Schema<{
    conversationId?: string | undefined;
    afterEventSeq: number;
    limit?: number | undefined;
    id: string;
}>;
export declare const ReadActorEventsResultSchema: Schema<ReadActorEventsResult>;
export declare const SessionStreamEventSchema: Schema<SessionStreamEvent>;
export declare const ReadEventsInputSchema: Schema<ReadEventsInput>;
export declare const ReadEventsResultSchema: Schema<ReadEventsResult>;
export declare const CurateWindowDirectInputSchema: Schema<CurateWindowDirectInput>;
export declare const CurateWindowDirectResultSchema: Schema<CurateWindowDirectResult>;
export declare const ReadDocumentSliceInputSchema: Schema<ReadDocumentSliceInput>;
export declare const ReadDocumentSliceResultSchema: Schema<ReadDocumentSliceResult>;
//# sourceMappingURL=schemas.d.ts.map