import type { Context } from "@earendil-works/chord/context";
import type { MuxChannelDoc, MuxLineageDoc, MuxMessageDoc, ReadMultiplexViewResult, StorageResolver } from "pi-multiplex";
import type { MultiplexSummary, RoomMessage, RoomSummary } from "rp-harness/contracts";
export declare function summaryOf(view: ReadMultiplexViewResult, lineage: MuxLineageDoc): MultiplexSummary;
export declare function asMessage(message: MuxMessageDoc): RoomMessage;
export declare function asRoom(channel: MuxChannelDoc, previous?: RoomSummary): RoomSummary;
export type ViewQuery = {
    id: string;
    viewerSeatId: string;
    channelId?: string;
    limit?: number;
    beforeSeq?: number;
};
export declare function project(source: StorageResolver, { id: sessionId, ...opts }: ViewQuery, ctx: Context): Promise<{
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
        parts: {
            artifactId: string;
            partId: string;
            revision: number;
            content: string;
            metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
            authorSeatId: string;
            updatedAt: number;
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
} | null>;
//# sourceMappingURL=views.d.ts.map