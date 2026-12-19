import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import { type DocumentIndex, type Replacement } from "./pg-documents.ts";
type Conversation = {
    id: number;
    owner_conversation_id: number | null;
    owner_task_id: number | null;
    record: string;
};
export type DocumentHeader = {
    id: number;
    kind: string;
    family: number;
    key_value: string;
    scope_kind: string;
    owner_id: number;
    created_at: number;
    retired_at: number | null;
};
export type Document = DocumentHeader & {
    record: string;
};
export type Seat = {
    db: SqliteExecutor;
    nextId: number;
    nextSeq: number;
    conversations: Map<number, Conversation>;
    parents: Map<number, number>;
    children: Map<number, number[]>;
    tasks: Map<number, number[]>;
    taskOwners: Map<number, number>;
    submissions: Map<number, number[]>;
    documents: DocumentHeader[];
    keys: Record<string, number>;
    bindings: Map<string, number>;
    sessions: Set<string>;
    index?: DocumentIndex;
};
export declare function withSqliteSeat(path: string, run: (seat: Seat) => Promise<void>): Promise<void>;
export declare function partition(seat: Seat, sessionId: string, target?: number): Promise<{
    ids: number[];
    documents: DocumentHeader[];
    replacements: Map<number, Replacement>;
}>;
export {};
//# sourceMappingURL=pg-seat.d.ts.map