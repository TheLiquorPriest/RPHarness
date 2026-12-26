import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "rp-harness/contracts";
import { type CommitResult, type ConversationId, type ConversationQuery, type ConversationRecord, type Cursor, type DocumentAddress, type DocumentId, type DocumentPoint, type DocumentQuery, type DocumentRecord, type EntryId, type EntryQuery, type EntryRecord, type Id, type Page, type Seq, type Storage, type StorageWrite, type StoredDocument, type SubmissionId, type SubmissionQuery, type SubmissionRecord, type TaskId, type TaskQuery, type TaskRecord } from "@earendil-works/pi-durable";
import type { Sql } from "postgres";
export type OpenPostgresStorageOptions = {
    ownsPool?: boolean;
    /** Reserve one connection for the exclusive worker, never for passive reads. */
    workerLeasePool?: Sql;
};
export declare class PostgresStorage implements Storage {
    #private;
    readonly sql: Sql;
    readonly sessionId: string;
    private constructor();
    static open(sql: Sql, sessionId: string, options?: OpenPostgresStorageOptions): Promise<PostgresStorage>;
    commit(batches: readonly (readonly StorageWrite[])[], receive: (index: number, seq: Seq) => void, _context: Context): Promise<CommitResult>;
    mintId<I extends Id<string>>(): Promise<I>;
    conversation(id: ConversationId, _context: Context): Promise<ConversationRecord | undefined>;
    scanConversations(query: ConversationQuery, limit: number, cursor: Cursor | undefined, _context: Context): Promise<Page<ConversationRecord, Cursor>>;
    entry(id: EntryId, context: Context): Promise<{
        readonly entry: EntryRecord;
        readonly commitSeq: Seq;
    } | undefined>;
    entry(conversationId: ConversationId, id: EntryId, context: Context): Promise<{
        readonly entry: EntryRecord;
        readonly commitSeq: Seq;
    } | undefined>;
    findLatestHeadMarker(conversationId: ConversationId, atOrBeforeEntryId: EntryId | undefined, _context: Context): Promise<(EntryRecord & {
        readonly head: EntryId;
    }) | undefined>;
    scanEntries(query: EntryQuery, limit: number, cursor: Cursor | undefined, _context: Context): Promise<Page<EntryRecord, Cursor>>;
    task(id: TaskId, _context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined>;
    scanTasks(query: TaskQuery, limit: number, cursor: Cursor | undefined, _context: Context): Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>>;
    submission(id: SubmissionId, _context: Context): Promise<SubmissionRecord | undefined>;
    scanSubmissions(query: SubmissionQuery, limit: number, cursor: Cursor | undefined, _context: Context): Promise<Page<SubmissionRecord, Cursor>>;
    submissionByRequest(conversationId: ConversationId, requestId: string, _context: Context): Promise<SubmissionRecord | undefined>;
    findDocument(address: DocumentAddress, at: DocumentPoint, _context: Context): Promise<DocumentRecord | undefined>;
    document(id: DocumentId, at: DocumentPoint, _context: Context): Promise<StoredDocument | undefined>;
    scanDocuments(query: DocumentQuery, limit: number, cursor: Cursor | undefined, _context: Context): Promise<Page<DocumentRecord, Cursor>>;
    close(_context: Context): Promise<void>;
}
export declare function openPostgresStorage(sql: Sql, sessionId: string, options?: OpenPostgresStorageOptions): Promise<PostgresStorage>;
//# sourceMappingURL=storage.d.ts.map