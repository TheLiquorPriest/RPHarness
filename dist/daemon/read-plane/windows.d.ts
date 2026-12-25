import type { Context } from "@earendil-works/chord/context";
import { type ConversationRecord, type EntryRecord, type JsonObject } from "@earendil-works/pi-durable";
import type { ISql, Sql } from "postgres";
import type { CurateWindowDirectInput, CurateWindowDirectResult, ReadDocumentSliceInput, ReadDocumentSliceResult } from "rp-harness/contracts";
import type { SessionCatalog } from "../catalog/index.ts";
export declare function materializeDoc(sql: ISql, sessionId: string, kind: string, scopeKind: "session" | "conversation" | "task", ownerId: number, key?: string): Promise<JsonObject | undefined>;
export declare function materializeDocById(sql: ISql, sessionId: string, docId: string): Promise<{
    value: JsonObject;
    version: number;
} | undefined>;
export declare function loadConversationChain(sql: ISql, sessionId: string, conversationId: number): Promise<{
    root: ConversationRecord;
    segments: Array<{
        conversationId: number;
        upper?: number;
    }>;
} | undefined>;
export declare function queryFullWindowEntries(sql: ISql, sessionId: string, segments: Array<{
    conversationId: number;
    upper?: number;
}>): Promise<EntryRecord[]>;
export declare function resolveConversationId(sql: ISql, sessionId: string, explicit?: number, catalogConvId?: number): Promise<number>;
type Chain = NonNullable<Awaited<ReturnType<typeof loadConversationChain>>>;
export declare function conversationTip(sql: ISql, sessionId: string, chain: Chain): Promise<{
    id: string;
    xmin: string;
} | undefined>;
export declare function curateWindowDirect(sql: Sql, catalog: SessionCatalog, input: CurateWindowDirectInput, ctx: Context): Promise<CurateWindowDirectResult>;
export declare function readDocumentSlice(sql: Sql, input: ReadDocumentSliceInput): Promise<ReadDocumentSliceResult | null>;
export {};
//# sourceMappingURL=windows.d.ts.map