// PLAN §6. Pi Durable's SQLite indexes locate each partition. Chord returns arrays,
// so size each page before fetching text and budget PostgreSQL binds independently.
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { TransactionSql } from "postgres";
import type { Document } from "./pg-seat.ts";

export const MAX_ROWS = 250;
export const MAX_BYTES = 4 * 1024 * 1024;

export type Entry = { id: number; conversation_id: number; head: number | null; commit_seq: number; record: string };
export type Revision = { document_id: number; seq: number; kind: string; version: number; content: string };
type RevisionSize = { document_id: number; seq: number; bytes: number };
type Task = { id: number; conversation_id: number; record: string };
type Submission = { id: number; conversation_id: number; request_id: string | null; status: string; record: string };

export function* chunks<T>(rows: readonly T[], size = 200) {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

function* batches<T>(rows: readonly T[], sizeOf: (row: T) => number) {
  let bytes = 0;
  let batch: T[] = [];
  for (const row of rows) {
    const size = sizeOf(row);
    if (batch.length && (batch.length === MAX_ROWS || bytes + size > MAX_BYTES)) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length) yield batch;
}

export const placeholders = (rows: readonly unknown[]) => rows.map(() => "?").join(",");

export async function* entryPages(db: SqliteExecutor, conversationIds: number[]) {
  for (const ids of chunks(conversationIds)) {
    let last = 0;
    while (true) {
      const page = await db.all<{ id: number; bytes: number }>(
        `SELECT id, octet_length(record) AS bytes FROM entries
         WHERE conversation_id IN (${placeholders(ids)}) AND id > ? ORDER BY id ASC LIMIT ${MAX_ROWS}`, ...ids, last,
      );
      for (const part of batches(page, r => r.bytes)) {
        yield await db.all<Entry>(
          `SELECT id, conversation_id, head, commit_seq, record FROM entries
           WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part.map(r => r.id),
        );
      }
      if (page.length < MAX_ROWS) break;
      last = page.at(-1)!.id;
    }
  }
}

export async function* revisionContentPages(db: SqliteExecutor, rows: readonly RevisionSize[]) {
  for (const part of batches(rows, r => r.bytes)) {
    yield await db.all<Revision>(
      `SELECT document_id, seq, kind, version, content FROM document_revisions
       WHERE (document_id, seq) IN (VALUES ${part.map(() => "(?,?)").join(",")})
       ORDER BY document_id ASC, seq ASC`,
      ...part.flatMap(r => [r.document_id, r.seq]),
    );
  }
}

export async function* revisionPages(db: SqliteExecutor, documentIds: number[]) {
  for (const ids of chunks(documentIds)) {
    let remaining = ids;
    let tail: { document_id: number; seq: number } | undefined;
    while (remaining.length || tail) {
      // With IN and a tuple comparison SQLite only seeks on document_id.
      // Finish the split document separately to seek on both columns on every page.
      const group: number[] = tail ? [tail.document_id] : remaining;
      const page = await db.all<RevisionSize>(
        `SELECT document_id, seq, octet_length(content) AS bytes FROM document_revisions
         WHERE document_id IN (${placeholders(group)}) AND seq > ?
         ORDER BY document_id, seq LIMIT ${MAX_ROWS}`, ...group, tail?.seq ?? -1,
      );
      yield* revisionContentPages(db, page);
      if (!tail && page.length < MAX_ROWS) break;
      if (!tail) remaining = remaining.filter(id => id > page.at(-1)!.document_id);
      tail = page.length === MAX_ROWS ? page.at(-1) : undefined;
    }
  }
}

type Records = { tasks: Task; submissions: Submission; documents: Document };
const columns = {
  tasks: "id, conversation_id, record",
  submissions: "id, conversation_id, request_id, status, record",
  documents: "id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record",
};

async function* recordIds(db: SqliteExecutor, table: keyof Records, ids: number[]) {
  for (const group of chunks(ids)) {
    const page = await db.all<{ id: number; bytes: number }>(
      `SELECT id, octet_length(record) AS bytes FROM ${table} WHERE id IN (${placeholders(group)}) ORDER BY id`, ...group,
    );
    for (const part of batches(page, r => r.bytes)) yield part.map(r => r.id);
  }
}

export async function* documentMetadataPages(db: SqliteExecutor, ids: number[]) {
  for await (const part of recordIds(db, "documents", ids)) {
    yield await db.all<Pick<Document, "id" | "record">>(
      `SELECT id, record FROM documents WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part,
    );
  }
}

export async function* recordPages<K extends keyof Records>(db: SqliteExecutor, table: K, ids: number[]) {
  for await (const part of recordIds(db, table, ids)) {
    yield await db.all<Records[K]>(
      `SELECT ${columns[table]} FROM ${table} WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part,
    );
  }
}

type Row = Record<string, string | number | boolean | null>;
function bindBytes(row: Row): number {
  let bytes = 0;
  for (const value of Object.values(row)) {
    if (value !== null) bytes += Buffer.byteLength(String(value), "utf8");
  }
  return bytes;
}

type Table = "conversations" | "entries" | "tasks" | "submissions" | "documents" | "document_revisions";
const recordType = { conversations: "conversation", entries: "entry", tasks: "task", submissions: "submission", documents: "document" };

export async function insertRows(tx: TransactionSql, table: Table, sessionId: string, rows: Row[]) {
  for (const page of batches(rows, row => bindBytes(row) + Buffer.byteLength(sessionId))) {
    const batch: Row[] = page.map(row => ({ session_id: sessionId, ...row }));
    // Pi claims each record ID with its write. Recreate those claims from the selected
    // rows instead of loading every entry's ID into a seat-wide set.
    if (table !== "document_revisions") {
      const claims = batch.map(row => ({ session_id: sessionId, id: row.id, record_type: recordType[table] }));
      await tx`INSERT INTO rph_record_ids ${tx(claims)} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    await tx`INSERT INTO ${tx("rph_" + table)} ${tx(batch)} ON CONFLICT DO NOTHING`;
  }
}
