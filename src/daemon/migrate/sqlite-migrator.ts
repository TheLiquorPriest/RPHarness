// PLAN §§6, 2.1.1.10. Strictly read-only SQLite reader used by the one-way SQLite -> PostgreSQL
// migrator. Source SQLite files are never mutated or deleted (RULES.md "The user's data").
import { stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { apply } from "@earendil-works/chord/delta";
import type { JsonValue as ChordJsonValue } from "@earendil-works/chord/json";
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import type { JsonObject } from "@earendil-works/pi-durable";

const readOnly = { mode: "read-only" } as const;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

// On Bun a closed WAL database without sidecars can fail its first read with
// SQLITE_CANTOPEN. Never use immutable mode when a WAL or rollback journal exists.
export async function openLegacyReader(path: string) {
  const db = await openNodeSqliteDatabase(path, readOnly);
  try {
    await db.get("PRAGMA schema_version");
    return db;
  } catch (error) {
    await db.close();
    if ((error as { errcode?: number }).errcode !== 14) throw error;
    for (const suffix of ["-wal", "-journal"]) {
      if (await stat(path + suffix).catch(e => { if (!missing(e)) throw e; })) throw error;
    }
    return openNodeSqliteDatabase(pathToFileURL(path).href + "?immutable=1", readOnly);
  }
}

export async function readLegacyDoc(db: SqliteExecutor, id: number): Promise<{ value: JsonObject; version: number }> {
  const base = await db.get<{ content: string; seq: number; version: number }>(
    "SELECT content,seq,version FROM document_revisions WHERE document_id=? AND kind='base' ORDER BY seq DESC LIMIT 1",
    id,
  );
  if (!base) throw new Error("missing_document_base");
  let value = JSON.parse(base.content) as JsonObject;
  // A single long-lived document can itself have a multi-GB delta history.
  let seq = base.seq;
  while (true) {
    const delta = await db.get<{ content: string; seq: number; version: number }>(
      "SELECT content,seq,version FROM document_revisions WHERE document_id=? AND seq>? ORDER BY seq LIMIT 1",
      id, seq,
    );
    if (!delta) break;
    if (delta.version !== base.version) throw new Error("invalid_document_delta");
    value = apply(value as unknown as ChordJsonValue, JSON.parse(delta.content)) as unknown as JsonObject;
    seq = delta.seq;
  }
  return { value, version: base.version };
}
