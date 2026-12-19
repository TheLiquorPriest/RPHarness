import { type Context } from "@earendil-works/chord/context";
import { type Storage } from "@earendil-works/pi-durable";
import { type MuxLineageDoc } from "pi-multiplex";
import type { Sql } from "postgres";
import type { Static } from "@earendil-works/pi-schema";
import type { SessionBranchSchema, SessionSummary } from "rp-harness/contracts";
import type { SessionCatalog } from "../../daemon/catalog/index.ts";
type Branch = Static<typeof SessionBranchSchema>;
export declare function createPostgresStorageResolver(sql: Sql): {
    bind: (lineage: MuxLineageDoc, owner?: Storage) => Promise<Map<string, Storage>>;
    open: (id: string) => Promise<Storage>;
    handles: Map<string, Storage>;
    close(except?: Storage): Promise<void>;
};
export declare function lineageOf(storage: Storage, ctx: Context): Promise<{
    sessionId: string;
    parentSessionId?: string | undefined;
    forkSeq?: number | undefined;
    ancestry: {
        sessionId: string;
        maxSeq: number;
    }[];
    disposition: "discarded" | "live" | "promoted" | "rehearsal";
    label?: string | undefined;
    baseCheckpointSessionId?: string | undefined;
    createdAt: number;
} | undefined>;
export declare function clonePostgresSession(catalog: SessionCatalog, source: SessionSummary, id: string, input: Branch, ctx: Context): Promise<{
    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
    title: string;
    scope: Record<string, string>;
    archived: boolean;
    id: string;
    createdAt: number;
    updatedAt: number;
    conversationId?: number | undefined;
    preview?: string | undefined;
}>;
export declare function forkPostgresSession(catalog: SessionCatalog, parentSessionId: string, input: Branch, ctx: Context): Promise<{
    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
    title: string;
    scope: Record<string, string>;
    archived: boolean;
    id: string;
    createdAt: number;
    updatedAt: number;
    conversationId?: number | undefined;
    preview?: string | undefined;
} | {
    id: `${string}-${string}-${string}-${string}-${string}`;
    title: string;
    kind: "actor" | "assistant" | "chat" | "job" | "session" | (string & {});
    scope: Record<string, string>;
    archived: boolean;
    createdAt: number;
    updatedAt: number;
}>;
export {};
//# sourceMappingURL=postgres.d.ts.map