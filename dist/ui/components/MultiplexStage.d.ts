import type { CatalogClient, SessionSnapshot } from "rp-harness/client";
import type { Library } from "../desktop/StudioLayout.tsx";
import { type ChatProps } from "../hooks/useClient.ts";
import { type View } from "./multiplex.ts";
export declare function useMultiplex(session: SessionSnapshot, catalog?: CatalogClient): {
    viewer: string;
    owner: string;
    preview: boolean;
    pending: boolean;
    error: string;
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
            partReadiness?: Record<string, import("rp-harness/client").MuxPartReadiness> | undefined;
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
    } | null | undefined;
    refresh: () => void;
    choose(seat: string): void;
};
export declare function Roster({ view, viewer, choose, client, catalog, refresh }: Pick<ChatProps, "client"> & {
    view: View;
    viewer: string;
    choose(id: string): void;
    catalog: CatalogClient;
    refresh(): void;
}): import("preact").JSX.Element;
export declare function Coordination({ view, viewer, choose, holds, waitGraph, actors }: {
    view: View;
    viewer: string;
    choose(id: string): void;
    holds?: SessionSnapshot["holds"];
    waitGraph?: SessionSnapshot["waitGraph"];
    actors: SessionSnapshot["actors"];
}): import("preact").JSX.Element;
export declare function Artifacts({ view }: {
    view: View;
}): import("preact").JSX.Element | null;
export declare function Stage({ view, roomId, viewer, catalog, session, slots }: Pick<ChatProps, "session" | "slots"> & {
    view: View;
    roomId?: string;
    viewer: string;
    catalog: CatalogClient;
}): import("preact").JSX.Element;
export declare function BranchControls({ library, client, session, view, title }: Pick<ChatProps, "client" | "session"> & {
    library: Library;
    view?: View | null;
    title: string;
}): import("preact").JSX.Element;
//# sourceMappingURL=MultiplexStage.d.ts.map