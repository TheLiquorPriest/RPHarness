import type { DocumentContent, DocumentCopySource, DocumentCreate, DocumentId, DocumentRecord, Seq, StorageWrite } from "@earendil-works/pi-durable";
import type { Sql, TransactionSql } from "postgres";
export type PgExecutor = Sql | TransactionSql;
export type RecordTable = "conversation" | "entry" | "task" | "submission" | "document";
export type DocumentAction = {
    create?: DocumentCreate;
    content?: DocumentContent;
    copy?: DocumentCopySource;
    retire: boolean;
};
export declare function claimOf(write: StorageWrite): {
    id: number;
    table: RecordTable;
} | undefined;
export declare function prepareDocumentActions(writes: readonly StorageWrite[]): Map<DocumentId, DocumentAction>;
export declare class PgCommitState {
    #private;
    constructor(recordIds: Map<number, RecordTable>, documents: Map<number, DocumentRecord>, versions: Map<number, number>, current: Map<string, number | undefined>);
    static read(tx: PgExecutor, sessionId: string, batches: readonly (readonly StorageWrite[])[]): Promise<PgCommitState>;
    check(writes: readonly StorageWrite[], actions: Map<DocumentId, DocumentAction>): void;
    apply(writes: readonly StorageWrite[], actions: Map<DocumentId, DocumentAction>, seq: Seq): void;
    document(id: DocumentId): DocumentRecord | undefined;
}
export declare class PgPendingWrites {
    #private;
    constructor(sessionId: string, workerPid?: number);
    add(writes: readonly StorageWrite[], actions: Map<DocumentId, DocumentAction>, seq: Seq, state: PgCommitState): void;
    flush(tx: PgExecutor): Promise<void>;
}
//# sourceMappingURL=commit.d.ts.map