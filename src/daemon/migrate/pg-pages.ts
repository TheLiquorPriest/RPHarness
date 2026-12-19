// PLAN §6. Pi Durable's SQLite indexes locate each partition. Chord returns arrays,
// so size each page before fetching text and budget PostgreSQL binds independently.
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type { TransactionSql } from "postgres";

export const MAX_ROWS = 250;
export const MAX_BYTES = 4 * 1024 * 1024;

export type Entry = { id: number; conversation_id: number; head: number | null; commit_seq: number; record: string };
export type Revision = { document_id: number; seq: number; kind: string; version: number; content: string };
type Task = { id: number; conversation_id: number; record: string };
type Submission = { id: number; conversation_id: number; request_id: string | null; status: string; record: string };

function* chunks<T>(rows: readonly T[], size: number) {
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

const placeholders = (rows: readonly unknown[]) => rows.map(() => "?").join(",");

export async function* entryPages(db: SqliteExecutor, conversationIds: number[]) {
  for (const ids of chunks(conversationIds, 200)) {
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

export async function* revisionPages(db: SqliteExecutor, documentIds: number[]) {
  for (const ids of chunks(documentIds, 200)) {
    let remaining = ids;
    let tail: { document_id: number; seq: number } | undefined;
    while (remaining.length || tail) {
      // With IN and a tuple comparison SQLite only seeks on document_id.
      // Finish the split document separately to seek on both columns on every page.
      const group: number[] = tail ? [tail.document_id] : remaining;
      const page = await db.all<{ document_id: number; seq: number; bytes: number }>(
        `SELECT document_id, seq, octet_length(content) AS bytes FROM document_revisions
         WHERE document_id IN (${placeholders(group)}) AND seq > ?
         ORDER BY document_id, seq LIMIT ${MAX_ROWS}`, ...group, tail?.seq ?? -1,
      );
      for (const part of batches(page, r => r.bytes)) {
        yield await db.all<Revision>(
          `SELECT document_id, seq, kind, version, content FROM document_revisions
           WHERE (document_id, seq) IN (VALUES ${part.map(() => "(?,?)").join(",")})`,
          ...part.flatMap(r => [r.document_id, r.seq]),
        );
      }
      if (!tail && page.length < MAX_ROWS) break;
      if (!tail) remaining = remaining.filter(id => id > page.at(-1)!.document_id);
      tail = page.length === MAX_ROWS ? page.at(-1) : undefined;
    }
  }
}

type Records = { tasks: Task; submissions: Submission };
export async function* recordPages<K extends keyof Records>(db: SqliteExecutor, table: K, ids: number[]) {
  for (const group of chunks(ids, 200)) {
    const page = await db.all<{ id: number; bytes: number }>(
      `SELECT id, octet_length(record) AS bytes FROM ${table} WHERE id IN (${placeholders(group)}) ORDER BY id`, ...group,
    );
    for (const part of batches(page, r => r.bytes)) {
      const columns = table === "tasks" ? "id, conversation_id, record" : "id, conversation_id, request_id, status, record";
      yield await db.all<Records[K]>(
        `SELECT ${columns} FROM ${table} WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part.map(r => r.id),
      );
    }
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
