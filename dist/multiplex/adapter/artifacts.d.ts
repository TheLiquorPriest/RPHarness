import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import type { Sql } from "postgres";
import type { ArtifactMutationResult, ArtifactMutationSchema, ArtifactReadView, MuxArtifactLockState, MuxPartReadiness } from "rp-harness/contracts";
import { type Multiplex } from "./index.ts";
type ArtifactAmendmentState = {
    id: string;
    lockState: MuxArtifactLockState;
    lockedRevision: number;
    draftRevision: number;
    amendingBy?: string;
    parts: Record<string, {
        basedOnArtifactRevision?: number;
        feedsFromSectionIds?: string[];
        readiness: MuxPartReadiness;
    }>;
};
export declare const ArtifactAmendments: import("@earendil-works/pi-durable").SessionDocFamilyToken<ArtifactAmendmentState, ArtifactAmendmentState>;
type Mutation = Static<typeof ArtifactMutationSchema>;
export declare function listArtifacts(harness: Harness, mux: Multiplex, conv: ConversationId, ctx: Context, limit?: number): Promise<import("rp-harness/contracts").ArtifactListView>;
export declare function readArtifact(harness: Harness, mux: Multiplex, conv: ConversationId, id: string, ctx: Context, options: {
    revision?: number;
    includeHistory?: boolean;
    historyLimit?: number;
}): Promise<ArtifactReadView | null>;
export declare function changeArtifact(harness: Harness, mux: Multiplex, conversationId: ConversationId, input: Mutation, ctx: Context): Promise<ArtifactMutationResult>;
export declare function promote(harness: Harness, mux: Multiplex, sql: Sql | undefined, conversationId: ConversationId, args: {
    fromSessionId: string;
    artifactIds: string[];
}, ctx: Context): Promise<{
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
}[]>;
export {};
//# sourceMappingURL=artifacts.d.ts.map