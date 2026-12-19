import type { Static } from "@earendil-works/chord";
import { type LegacySessionCandidate, type SessionSummary, type sessionCreate, type sessionList, type sessionUpdate } from "rp-harness/contracts";
import type { Sql, TransactionSql } from "postgres";
import { type PostgresConnectionOptions, type PostgresHandle } from "../postgres/index.ts";
export declare class SessionHasLiveBranches extends Error {
    readonly code = "session_has_live_branches";
    constructor();
}
export declare function ensurePostgresCatalogSchema(sql: Sql): Promise<void>;
export type OpenCatalogOptions = PostgresConnectionOptions & {
    pg?: PostgresHandle;
    ownsPg?: boolean;
};
export declare class SessionCatalog {
    #private;
    readonly dataDir: string;
    readonly pg: PostgresHandle;
    readonly sql: Sql;
    private listeners;
    private constructor();
    static open(dataDir: string, options?: OpenCatalogOptions): Promise<SessionCatalog>;
    onChange(listener: () => void): () => boolean;
    private changed;
    listSessions({ kind, archived, limit, before, scope }?: Static<typeof sessionList>): Promise<SessionSummary[]>;
    getSession(id: string): Promise<SessionSummary | undefined>;
    location(id: string): Promise<{
        dbPath: string;
        pgUrl: string;
        meta: Record<string, unknown>;
        conversationId?: number;
    }>;
    createSession(input?: Static<typeof sessionCreate>): Promise<SessionSummary>;
    cloneSession(source: Pick<SessionSummary, "id" | "scope">, target: {
        id: string;
        scope: Record<string, string>;
        title?: string;
    }): Promise<boolean>;
    upsertSession(value: LegacySessionCandidate, insertOnly?: boolean): Promise<boolean>;
    updateSession(id: string, patch: Omit<Static<typeof sessionUpdate>, "id">): Promise<SessionSummary>;
    touchSession(id: string, patch: {
        autoTitle?: string;
        preview?: string;
        updatedAt?: number;
        conversationId?: number;
    }): Promise<void>;
    archiveSession(id: string, archived?: boolean): Promise<SessionSummary>;
    assertDeletable(id: string, sql?: Sql | TransactionSql): Promise<void>;
    deleteSession(id: string): Promise<boolean>;
    settings(): Promise<Record<string, unknown>>;
    updateSettings(settings: Record<string, unknown>): Promise<void>;
    hasMigrationImport(sourceKey: string): Promise<boolean>;
    recordMigrationImport(sourceKey: string, sourcePath: string, summary: Record<string, unknown>): Promise<void>;
    listMigrationImports(): Promise<Array<{
        sourceKey: string;
        sourcePath: string;
        importedAt: number;
        summary: Record<string, unknown>;
    }>>;
    close(): Promise<void>;
}
//# sourceMappingURL=index.d.ts.map