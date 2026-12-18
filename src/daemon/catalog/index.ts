// PLAN §§2.1,6. Chord's WAL database owns the searchable projection. Only a worker
// needs the private path or the legacy key map, never the health or listing routes.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { SqliteValue } from "@earendil-works/chord/sqlite";
import { openNodeSqliteDatabase, type NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import type { Static } from "@earendil-works/chord";
import type { LegacySessionCandidate, SessionSummary, sessionCreate, sessionList, sessionUpdate } from "rp-harness/contracts";

type Row = {
  id: string; kind: SessionSummary["kind"]; title: string; scope_json: string;
  archived: number; created_at: number; updated_at: number; conversation_id: number | null;
};
const columns = `id, kind, title, scope_json, archived, created_at, updated_at,
  json_extract(meta_json, '$.conversationId') AS conversation_id`;
function summary(row: Row): SessionSummary {
  return { id: row.id, kind: row.kind, title: row.title, scope: JSON.parse(row.scope_json),
    archived: !!row.archived, createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.conversation_id === null ? {} : { conversationId: row.conversation_id }) };
}

export class SessionCatalog {
  readonly dataDir: string;
  private readonly db: NodeSqliteDatabase;
  private listeners = new Set<() => void>();

  private constructor(dir: string, db: NodeSqliteDatabase) {
    this.dataDir = dir;
    this.db = db;
  }

  static async open(dataDir: string) {
    const db = await openNodeSqliteDatabase(resolve(dataDir, "index.sqlite"), { busyTimeoutMs: 5000 });
    try {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS sessions(
          id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, scope_json TEXT NOT NULL,
          db_path TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, meta_json TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS by_archive ON sessions(archived, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS by_kind ON sessions(kind, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS by_kind_archive ON sessions(kind, archived, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS by_chat_archive ON sessions(json_extract(scope_json, '$.chat'), archived, updated_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS by_user_chat_archive ON sessions(json_extract(scope_json, '$.user'), json_extract(scope_json, '$.chat'), archived, updated_at DESC, id DESC);
        CREATE TABLE IF NOT EXISTS retired_legacy(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, settings TEXT NOT NULL);
      `);
      return new SessionCatalog(resolve(dataDir), db);
    } catch (error) {
      await db.close();
      throw error;
    }
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const notify of this.listeners) notify();
  }

  async listSessions({ kind, archived = false, limit = 50, before, scope }: Static<typeof sessionList> = {}) {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("invalid_limit");
    const where: string[] = ["archived = ?"];
    const params: SqliteValue[] = [Number(archived)];
    if (kind) {
      where.push("kind = ?");
      params.push(kind);
    }
    if (scope?.chatNone === true) {
      where.push("(json_extract(scope_json, '$.chat') IS NULL OR json_extract(scope_json, '$.chat') = '')");
    } else if (scope?.chat !== undefined) {
      where.push("json_extract(scope_json, '$.chat') = ?");
      params.push(scope.chat);
    }
    if (scope?.user !== undefined) {
      where.push("json_extract(scope_json, '$.user') = ?");
      params.push(scope.user);
    }
    if (scope?.keyPrefix !== undefined) {
      const escaped = scope.keyPrefix.replace(/[\\%_]/g, "\\$&");
      where.push("json_extract(scope_json, '$.key') LIKE ? ESCAPE '\\'");
      params.push(escaped + "%");
    }
    if (before) {
      where.push("(updated_at, id) < (?, ?)");
      params.push(before.updatedAt, before.id);
    }
    params.push(limit);
    const rows = await this.db.all<Row>(
      `SELECT ${columns} FROM sessions WHERE ${where.join(" AND ")} ORDER BY updated_at DESC, id DESC LIMIT ?`,
      ...params,
    );
    return rows.map(summary);
  }

  async getSession(id: string) {
    const row = await this.db.get<Row>(`SELECT ${columns} FROM sessions WHERE id = ?`, id);
    return row && summary(row);
  }

  async location(id: string) {
    const row = await this.db.get<{ db_path: string; meta_json: string }>(
      "SELECT db_path, meta_json FROM sessions WHERE id = ?", id);
    if (!row) throw new Error("session_missing");
    return { dbPath: row.db_path, meta: JSON.parse(row.meta_json) as Record<string, unknown> };
  }

  async createSession(input: Static<typeof sessionCreate> = {}): Promise<SessionSummary> {
    const id = randomUUID();
    const now = Date.now();
    const value = { id, kind: input.kind ?? "chat", title: input.title ?? "", scope: input.scope ?? {},
      archived: false, createdAt: now, updatedAt: now };
    await this.upsertSession({ ...value, dbPath: resolve(this.dataDir, "sessions", id, "session.sqlite"), meta: {} });
    return value;
  }

  // Background indexing must never undo an edit, archive or deletion.
  async upsertSession(value: LegacySessionCandidate, insertOnly = false) {
    const meta = { ...value.meta, conversationId: value.conversationId };
    const changed = await this.db.runCounted(`INSERT INTO sessions
      SELECT ?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM retired_legacy WHERE id = ?)
      ON CONFLICT(id) DO ${insertOnly ? "NOTHING" : `UPDATE SET title=excluded.title, kind=excluded.kind,
        scope_json=excluded.scope_json, archived=excluded.archived, updated_at=excluded.updated_at,
        db_path=excluded.db_path, meta_json=excluded.meta_json`}`,
      value.id, value.kind, value.title, JSON.stringify(value.scope), value.dbPath,
      Number(value.archived), value.createdAt, value.updatedAt, JSON.stringify(meta), value.id);
    if (changed) this.changed();
    return !!changed;
  }

  async updateSession(id: string, patch: Omit<Static<typeof sessionUpdate>, "id">) {
    const row = await this.db.get<Row>(`UPDATE sessions SET title = coalesce(?, title),
      scope_json = coalesce(?, scope_json), archived = coalesce(?, archived), updated_at = ?
      WHERE id = ? RETURNING ${columns}`, patch.title ?? null, patch.scope ? JSON.stringify(patch.scope) : null,
      patch.archived === undefined ? null : Number(patch.archived), Date.now(), id);
    if (!row) throw new Error("session_missing");
    this.changed();
    return summary(row);
  }

  archiveSession(id: string, archived = true) {
    return this.updateSession(id, { archived });
  }

  async deleteSession(id: string) {
    const removed = await this.db.transaction(async tx => {
      await tx.run(`INSERT OR IGNORE INTO retired_legacy SELECT id FROM sessions
        WHERE id = ? AND json_extract(meta_json, '$.legacy') = 1`, id);
      return tx.runCounted("DELETE FROM sessions WHERE id = ?", id);
    });
    if (removed) this.changed();
    return !!removed;
  }

  async settings(): Promise<Record<string, unknown>> {
    const row = await this.db.get<{ settings: string }>("SELECT settings FROM config WHERE id = 1");
    return row ? JSON.parse(row.settings) : {};
  }

  async updateSettings(settings: Record<string, unknown>) {
    await this.db.run("INSERT OR REPLACE INTO config VALUES (1, ?)", JSON.stringify(settings));
  }

  close() { return this.db.close(); }
}
