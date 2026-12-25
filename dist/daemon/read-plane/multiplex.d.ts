import type { Sql } from "postgres";
import { type ViewQuery } from "../../multiplex/adapter/views.ts";
export declare function multiplexReads(sql: Sql): (args: ViewQuery) => Promise<{
    view: {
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
        artifacts: {
            lockedBy?: string | undefined;
            signOffs: string[];
            releasedThroughPart?: string | undefined;
            membrane: {
                allowSeats?: string[] | undefined;
                denySeats?: string[] | undefined;
                requireCapabilities?: string[] | undefined;
                archetype?: "backstage" | "private" | "public" | "ruling" | undefined;
            };
            updatedAt: number;
            id: string;
            kind: string;
            revision: number;
            locked: boolean;
            lockState?: import("rp-harness/contracts").MuxArtifactLockState;
            lockedRevision?: number;
            draftRevision?: number;
            partReadiness?: Record<string, import("rp-harness/contracts").MuxPartReadiness>;
            partOrder: string[];
            parts: {
                artifactId: string;
                partId: string;
                revision: number;
                content: string;
                metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
                authorSeatId: string;
                updatedAt: number;
                basedOnArtifactRevision?: number | undefined;
                feedsFromSectionIds?: string[] | undefined;
                readiness: "anchored" | "drafting" | "released" | "superseded";
            }[];
        }[];
        coordinationSummary: string[];
    };
    summary: {
        seats: number;
        channels: number;
        activeBarriers: number;
        lockedArtifacts: number;
        disposition: "discarded" | "live" | "promoted" | "rehearsal";
        parentSessionId?: string | undefined;
        label?: string | undefined;
        coordinationSummary: string[];
    };
} | null>;
//# sourceMappingURL=multiplex.d.ts.map