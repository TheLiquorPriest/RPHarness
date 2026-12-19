import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import { type MuxArtifactDoc, type MuxArtifactPartDoc } from "pi-multiplex";
import type { Sql } from "postgres";
import type { ArtifactMeta, ArtifactMutationSchema, ArtifactReadView } from "rp-harness/contracts";
import { type Multiplex } from "./index.ts";
type Mutation = Static<typeof ArtifactMutationSchema>;
export declare function listArtifacts(harness: Harness, mux: Multiplex, conv: ConversationId, ctx: Context, limit?: number): Promise<import("rp-harness/contracts").ArtifactListView>;
export declare function readArtifact(harness: Harness, mux: Multiplex, conv: ConversationId, id: string, ctx: Context, options: {
    revision?: number;
    includeHistory?: boolean;
    historyLimit?: number;
}): Promise<ArtifactReadView | null>;
export declare function changeArtifact(harness: Harness, mux: Multiplex, conversationId: ConversationId, input: Mutation, ctx: Context): Promise<{
    ok: false;
    error: "conflict_revision";
    currentRevision: number;
} | {
    ok: boolean;
    error: string;
} | {
    ok: true;
    artifact: MuxArtifactDoc;
    part?: MuxArtifactPartDoc;
    error?: undefined;
    item?: ArtifactMeta | undefined;
}>;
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