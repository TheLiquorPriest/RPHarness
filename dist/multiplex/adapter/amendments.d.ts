import { type Static } from "@earendil-works/pi-schema";
import { type MuxArtifactDoc, type MuxArtifactView } from "pi-multiplex";
import { type ArtifactMeta } from "rp-harness/contracts";
declare const amendment: import("@earendil-works/pi-schema").Schema<{
    id: string;
    lockState: "amending" | "drafting" | "locked";
    lockedRevision: number;
    draftRevision: number;
    amendingBy?: string | undefined;
    parts: Record<string, {
        basedOnArtifactRevision?: number | undefined;
        feedsFromSectionIds?: string[] | undefined;
        readiness: "anchored" | "drafting" | "released" | "superseded";
    }>;
    draft?: {
        edits: ({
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
        })[];
        order: string[];
        changed: Record<string, {
            artifactId: string;
            partId: string;
            revision: number;
            content: string;
            metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
            authorSeatId: string;
            updatedAt: number;
        }>;
        metadata: Record<string, {
            basedOnArtifactRevision?: number | undefined;
            feedsFromSectionIds?: string[] | undefined;
            readiness: "anchored" | "drafting" | "released" | "superseded";
        }>;
    } | undefined;
}>;
export type ArtifactAmendmentState = Static<typeof amendment>;
export declare const ArtifactAmendments: import("pi-multiplex").MuxFamily<{
    id: string;
    lockState: "amending" | "drafting" | "locked";
    lockedRevision: number;
    draftRevision: number;
    amendingBy?: string | undefined;
    parts: Record<string, {
        basedOnArtifactRevision?: number | undefined;
        feedsFromSectionIds?: string[] | undefined;
        readiness: "anchored" | "drafting" | "released" | "superseded";
    }>;
    draft?: {
        edits: ({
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
        })[];
        order: string[];
        changed: Record<string, {
            artifactId: string;
            partId: string;
            revision: number;
            content: string;
            metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
            authorSeatId: string;
            updatedAt: number;
        }>;
        metadata: Record<string, {
            basedOnArtifactRevision?: number | undefined;
            feedsFromSectionIds?: string[] | undefined;
            readiness: "anchored" | "drafting" | "released" | "superseded";
        }>;
    } | undefined;
}>;
export declare function initialState(id: string, artifact?: MuxArtifactDoc): ArtifactAmendmentState;
export declare function lockInfo({ lockState, lockedRevision, draftRevision }: ArtifactAmendmentState): {
    locked: boolean;
    lockState: "amending" | "drafting" | "locked";
    lockedRevision: number;
    draftRevision: number;
};
export declare function readiness(state: ArtifactAmendmentState): {
    [k: string]: "anchored" | "drafting" | "released" | "superseded";
};
export declare function artifactMeta(artifact: MuxArtifactDoc, state?: {
    id: string;
    lockState: "amending" | "drafting" | "locked";
    lockedRevision: number;
    draftRevision: number;
    amendingBy?: string | undefined;
    parts: Record<string, {
        basedOnArtifactRevision?: number | undefined;
        feedsFromSectionIds?: string[] | undefined;
        readiness: "anchored" | "drafting" | "released" | "superseded";
    }>;
    draft?: {
        edits: ({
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
        })[];
        order: string[];
        changed: Record<string, {
            artifactId: string;
            partId: string;
            revision: number;
            content: string;
            metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
            authorSeatId: string;
            updatedAt: number;
        }>;
        metadata: Record<string, {
            basedOnArtifactRevision?: number | undefined;
            feedsFromSectionIds?: string[] | undefined;
            readiness: "anchored" | "drafting" | "released" | "superseded";
        }>;
    } | undefined;
}): ArtifactMeta;
export declare function artifactView(artifact: MuxArtifactView, state?: {
    id: string;
    lockState: "amending" | "drafting" | "locked";
    lockedRevision: number;
    draftRevision: number;
    amendingBy?: string | undefined;
    parts: Record<string, {
        basedOnArtifactRevision?: number | undefined;
        feedsFromSectionIds?: string[] | undefined;
        readiness: "anchored" | "drafting" | "released" | "superseded";
    }>;
    draft?: {
        edits: ({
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
        })[];
        order: string[];
        changed: Record<string, {
            artifactId: string;
            partId: string;
            revision: number;
            content: string;
            metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
            authorSeatId: string;
            updatedAt: number;
        }>;
        metadata: Record<string, {
            basedOnArtifactRevision?: number | undefined;
            feedsFromSectionIds?: string[] | undefined;
            readiness: "anchored" | "drafting" | "released" | "superseded";
        }>;
    } | undefined;
}): {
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
};
export {};
//# sourceMappingURL=amendments.d.ts.map