import { type Schema } from "@earendil-works/pi-schema";
import type { ActorLimits, ActorSampling, ActorToolsSpec, Effort, HostGuidanceOverlayFile, HostGuidanceOverlayResult, HostModelAuth, HostModelCost, HostModelDefault, HostModelInfo, HostModelResolved, HostToolCall, HostToolContentBlock, HostToolResult, HostToolSpec } from "../host-types.ts";
import type { ActorSummary } from "./types.ts";
export declare function chordRecords<T>(schema: Schema<T>): Schema<T>;
export declare const ConfigStateSchema: {
    settings: Schema<Record<string, import("pi-multiplex/schemas").JsonValue>>;
    guidanceLayers: Schema<string[]>;
    providers: Schema<string[]>;
};
export declare const HostModelCostSchema: Schema<HostModelCost>;
export declare const HostModelAuthSchema: Schema<HostModelAuth>;
export declare const EffortSchema: Schema<Effort>;
export declare const HostModelInfoSchema: Schema<HostModelInfo>;
export declare const HostModelResolvedSchema: Schema<HostModelResolved>;
export declare const HostModelDefaultSchema: Schema<HostModelDefault>;
export declare const HostToolSpecSchema: Schema<HostToolSpec>;
export declare const HostToolCallSchema: Schema<HostToolCall>;
export declare const HostToolContentBlockSchema: Schema<HostToolContentBlock>;
export declare const HostToolResultSchema: Schema<HostToolResult>;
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
export declare const ArtifactMutationSchema: Schema<{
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
    id: string;
    kind?: string | undefined;
    expectedRevision?: number | undefined;
    revision?: number | undefined;
    partId: string;
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
    metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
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
export declare const ArtifactListSchema: Schema<{
    items: {
        id: string;
        kind: string;
        revision: number;
        locked: boolean;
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
    text: string;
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
        metadata?: Record<string, import("pi-multiplex/schemas").JsonValue> | undefined;
        authorSeatId: string;
        updatedAt: number;
    } | undefined;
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
    model?: {
        provider: string;
        modelId: string;
    } | undefined;
    thinkingLevel?: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh" | undefined;
    sampling?: ActorSampling | undefined;
    limits?: ActorLimits | undefined;
}>;
//# sourceMappingURL=schemas.d.ts.map