import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { TransactionSql } from "postgres";
import type { Document } from "./pg-seat.ts";
export declare const MAX_ROWS = 250;
export declare const MAX_BYTES: number;
export type Entry = {
    id: number;
    conversation_id: number;
    head: number | null;
    commit_seq: number;
    record: string;
};
export type Revision = {
    document_id: number;
    seq: number;
    kind: string;
    version: number;
    content: string;
};
type RevisionSize = {
    document_id: number;
    seq: number;
    bytes: number;
};
type Task = {
    id: number;
    conversation_id: number;
    record: string;
};
type Submission = {
    id: number;
    conversation_id: number;
    request_id: string | null;
    status: string;
    record: string;
};
export declare function chunks<T>(rows: readonly T[], size?: number): Generator<T[], void, unknown>;
export declare const placeholders: (rows: readonly unknown[]) => string;
export declare function entryPages(db: SqliteExecutor, conversationIds: number[]): AsyncGenerator<Entry[], void, unknown>;
export declare function revisionContentPages(db: SqliteExecutor, rows: readonly RevisionSize[]): AsyncGenerator<Revision[], void, unknown>;
export declare function revisionPages(db: SqliteExecutor, documentIds: number[]): AsyncGenerator<Revision[], void, unknown>;
type Records = {
    tasks: Task;
    submissions: Submission;
    documents: Document;
};
export declare function documentMetadataPages(db: SqliteExecutor, ids: number[]): AsyncGenerator<Pick<Document, "id" | "record">[], void, unknown>;
export declare function recordPages<K extends keyof Records>(db: SqliteExecutor, table: K, ids: number[]): AsyncGenerator<Records[K][], void, unknown>;
type Row = Record<string, string | number | boolean | null>;
type Table = "conversations" | "entries" | "tasks" | "submissions" | "documents" | "document_revisions";
export declare function insertRows(tx: TransactionSql, table: Table, sessionId: string, rows: Row[]): Promise<void>;
export {};
//# sourceMappingURL=pg-pages.d.ts.map