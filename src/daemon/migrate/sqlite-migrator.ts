// PLAN §6. Read the retired v4 checkpoints before Harness.open can schedule them.
// Chord reconstructs deltas and locks the ledger. One Pi SqliteStorage.commit owns
// task indexes, inbox receipts, document bases and the migration notice entries.
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { link, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { apply } from "@earendil-works/chord/delta";
import type { JsonValue } from "@earendil-works/chord/json";
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { processLock } from "@earendil-works/chord/workers/child";
import type { DocumentId, EntryId, JsonObject, StorageWrite, TaskRecord } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import type { LegacySessionCandidate, MigrationReport } from "rp-harness/contracts";
import type { SessionCatalog } from "../catalog/index.ts";

const readOnly = { mode: "read-only" } as const;
const backupName = (path: string) => path.replace(/(?:\.sqlite)?$/, ".pre-2.1.sqlite");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

// On Bun a closed WAL database without sidecars can fail its first read with
// SQLITE_CANTOPEN. Never use immutable mode with a WAL or rollback journal.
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

async function verified(path: string) {
  const db = await openLegacyReader(path);
  try {
    const row = await db.get<{ quick_check: string }>("PRAGMA quick_check");
    if (row?.quick_check !== "ok" || !await db.get("SELECT 1 FROM durable_metadata WHERE singleton=1"))
      throw new Error("invalid_backup");
  } finally { await db.close(); }
}

export async function backupLegacySqlite(dbPath: string) {
  const backupPath = backupName(dbPath);
  const temp = backupPath + "." + randomUUID();
  const db = await openLegacyReader(dbPath);
  try {
    if (await stat(backupPath).catch(error => { if (!missing(error)) throw error; })) {
      await verified(backupPath);
      return { backupPath, created: false };
    }
    // A crash during VACUUM cannot publish a partial backup. A concurrent winner
    // keeps its original inode even if the source has changed in the meantime.
    await db.run("VACUUM INTO ?", temp);
    await verified(temp);
    try { await link(temp, backupPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await verified(backupPath);
      return { backupPath, created: false };
    }
    return { backupPath, created: true };
  } finally {
    await db.close();
    await rm(temp, { force: true });
  }
}

export async function recordMigration(dataDir: string, entries: Record<string, unknown>) {
  const file = resolve(dataDir, "rph-2.1-migration.json");
  const lock = await processLock(file, ctx);
  const temp = file + "." + randomUUID();
  try {
    const previous = JSON.parse(await readFile(file, "utf8").catch(error => {
      if (!missing(error)) throw error;
      return "{}";
    }));
    for (const [path, entry] of Object.entries(entries))
      previous[path] = { ...previous[path], ...(entry as object) };
    await writeFile(temp, JSON.stringify(previous), { mode: 0o600 });
    await rename(temp, file);
  } finally {
    try { await rm(temp, { force: true }); } finally { await lock.release(); }
  }
}

// SqliteStorage.open runs schema initialization even on a current schema. This
// read-only pass has to precede it, including for a database needing no changes.
export async function readLegacyDoc(db: SqliteExecutor, id: number) {
  const base = await db.get<{ content: string; seq: number; version: number }>(
    "SELECT content,seq,version FROM document_revisions WHERE document_id=? AND kind='base' ORDER BY seq DESC LIMIT 1", id);
  if (!base) throw new Error("missing_document_base");
  let value: JsonObject = JSON.parse(base.content);
  for (const delta of await db.all<{ content: string; version: number }>(
    "SELECT content,version FROM document_revisions WHERE document_id=? AND seq>? ORDER BY seq", id, base.seq)) {
    if (delta.version !== base.version) throw new Error("invalid_document_delta");
    value = apply(value, JSON.parse(delta.content));
  }
  return { value, version: base.version };
}

type Task = TaskRecord<JsonValue, JsonValue, JsonValue>;
type Projection = { kind: string; key: string; value: JsonObject };
type Doc = { id: DocumentId; kind: string; key_value: string; owner_id: number };
const obsolete = ["gated", "retryNow", "deferredStartedAt", "deferredDeadline", "pollIntervalMs", "immediate"];

function downgrade(task: Task): Task {
  const state = task.state;
  if (state.status === "completing" || state.status === "terminal") return { ...task, version: 3 };
  const checkpoint = { ...state.checkpoint as JsonObject };
  const gated = checkpoint.gated === true;
  for (const name of obsolete) delete checkpoint[name];
  if (gated) {
    const { attempt = 0, compacted } = checkpoint;
    return { ...task, version: 3, state: { status: "pending", checkpoint: {
      phase: "prepare", attempt, ...(compacted === undefined ? {} : { compacted }),
    } } };
  }
  return { ...task, version: 3, state: { ...state, checkpoint } };
}

async function plan(db: SqliteExecutor) {
  const tasks = await db.all<{ record: string }>(`SELECT record FROM tasks INDEXED BY tasks_by_status
    WHERE status IN ('pending','running','waiting','sleeping','completing')
    AND ((kind='pi.generation' AND json_extract(record,'$.version')=4)
      OR kind IN ('rph.said','rph.helper','rph.end','rph.job','rph.work','rph.kept'))`);
  const writes: StorageWrite[] = [];
  const interrupted: Task[] = [];
  const projections: Projection[] = [];
  let generations = 0, gates = 0, drained = 0;
  for (const row of tasks) {
    const task: Task = JSON.parse(row.record);
    if (task.kind === "pi.generation") {
      writes.push({ type: "task", value: downgrade(task) });
      generations++;
      continue;
    }
    const { memos, ...record } = task;
    writes.push({ type: "task", value: { ...record, endedAt: Date.now(), abortRequested: false,
      state: { status: "terminal", outcome: { status: "aborted", reason: "legacy_interrupted" } } } });
    interrupted.push(task);
    if (task.kind === "rph.said" || task.kind === "rph.helper") {
      projections.push({ kind: "rph.room.inbox", key: "task:" + task.id,
        value: { kind: task.kind, conversationId: task.conversationId, input: task.input,
          state: task.state as unknown as JsonValue, ...(memos ? { memos } : {}) } });
      drained++;
    }
  }

  const documents = await db.all<Doc>(`SELECT id,kind,key_value,owner_id FROM documents
    WHERE retired_at IS NULL AND kind IN ('pi.live','rph.said','rph.helper-outcome',
      'rph.inbox','rph.standing','rph.stretch','rph.shared.head')`);
  for (const doc of documents) {
    const { value, version } = await readLegacyDoc(db, doc.id);
    if (doc.kind === "pi.live") {
      const generation = value.generation;
      if (generation && typeof generation === "object" && "gate" in generation) {
        delete generation.gate;
        writes.push({ type: "document.change", id: doc.id, content: { kind: "base", version, value } });
        gates++;
      }
      continue;
    }
    if (doc.kind === "rph.said" && (!Array.isArray(value.items) || !value.items.length)) continue;
    if (doc.kind === "rph.helper-outcome" && !value.outcome) continue;
    const kind = doc.kind === "rph.shared.head" ? "rph.room"
      : ["rph.standing", "rph.stretch"].includes(doc.kind) ? "rph.actor.state" : "rph.room.inbox";
    const key = "legacy:" + doc.kind + ":" + doc.id;
    if (await db.get(`SELECT id FROM documents WHERE scope_kind='session' AND owner_id=0
      AND kind=? AND family=1 AND key_value=? AND retired_at IS NULL`, kind, key)) continue;
    if (kind === "rph.room.inbox") drained += Array.isArray(value.items) ? value.items.length : 1;
    projections.push({ kind, key, value: { ...value, legacySource: { id: doc.id, owner: doc.owner_id, key: doc.key_value } } });
  }
  return { writes, projections, interrupted, generations, gates, drained };
}

// Discovery can repair an interrupted ledger rename from this durable receipt.
export function migrationReceipt(db: SqliteExecutor) {
  return db.get<{ id: number }>(`SELECT id FROM documents WHERE kind='rph.migration'
    AND scope_kind='session' AND owner_id=0 AND family=0 AND retired_at IS NULL`);
}

// Called under the worker lock. Never recreate a lost original.
export async function prepareLegacySeat(dbPath: string, dataDir: string) {
  const db = await openLegacyReader(dbPath);
  const receipt = await migrationReceipt(db).finally(() => db.close());
  if (!receipt) return sanitizeLegacySqlite(dbPath, { forceBackup: true, dataDir });
}

export async function sanitizeLegacySqlite(dbPath: string, options: { dataDir?: string; forceBackup?: boolean } = {}) {
  const started = performance.now();
  const db = await openLegacyReader(dbPath);
  const changes = await db.transaction(plan).finally(() => db.close());
  const { generations, gates, drained, interrupted, writes, projections } = changes;
  const needed = !!(writes.length || projections.length);
  const prepared = performance.now();
  const backup = needed || options.forceBackup ? await backupLegacySqlite(dbPath) : undefined;
  const applying = performance.now();
  const report = { generations, gates, drained, aborted: interrupted.length, backupPath: backup?.backupPath };
  if (needed || (backup && options.forceBackup)) {
    const storage = await openNodeSqliteStorage(dbPath, { busyTimeoutMs: 30_000 });
    try {
      // A durable receipt lets later worker opens bypass the full-seat preflight.
      if (backup) {
        const address = { scope: { kind: "session" as const }, kind: "rph.migration" };
        const receipt = await storage.findDocument(address, "current", ctx);
        if (!receipt) projections.push({ kind: address.kind, key: "", value: { ...report, backupPath: backup.backupPath } });
      }
      for (const { kind, key, value } of projections) {
        writes.push({ type: "document.create",
          record: { id: await storage.mintId<DocumentId>(), kind, ...(key ? { key } : {}), scope: { kind: "session" } },
          content: { version: 1, kind: "base", value } });
      }
      for (const task of interrupted) {
        writes.push({ type: "entry", value: { id: await storage.mintId<EntryId>(),
          conversationId: task.conversationId, kind: "rph.migrated-interrupted",
          data: { taskId: task.id, kind: task.kind } } });
      }
      if (writes.length) {
        const result = await storage.commit([writes], () => {}, ctx);
        if (result.kind === "refused") throw result.refused;
      }
    } finally { await storage.close(ctx); }
  }
  // Time the task inspection and durable rewrite separately from snapshot
  // size and any wait for other workers to publish their migration receipts.
  const sanitizeMs = prepared - started + (performance.now() - applying);
  if (backup) await recordMigration(options.dataDir ?? dirname(dbPath), {
    [resolve(dbPath)]: { backupPath: backup.backupPath, ...(needed ? { result: report } : {}) },
  });
  return { ...report, sanitizeMs };
}

// Only the child inspects legacy databases. The daemon queues catalog writes
// and publishes the result once all messages have committed to index.sqlite.
export async function discoverAndIndexLegacy(dataDir: string, catalog: SessionCatalog,
  entry = fileURLToPath(new URL("../workers/prebuilt-worker-entry.ts", import.meta.url)), signal?: AbortSignal) {
  const result: MigrationReport = { discovered: 0, indexed: 0, errors: [] };
  const root = resolve(dataDir);
  const child = fork(entry, ["--discover", root], {
    execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const exit = once(child, "exit");
  // A cooperative stop lets an in-progress atomic ledger rename finish.
  const stop = () => { if (child.connected) child.send({ kind: "cancel" }, () => {}); };
  signal?.addEventListener("abort", stop);
  let queue = Promise.resolve(), complete = false;
  child.on("message", (item: LegacySessionCandidate | MigrationReport["errors"][number] | { done: true }) => {
    if ("done" in item) { complete = true; return; }
    if ("code" in item) { result.errors.push(item); return; }
    result.discovered++;
    queue = queue.then(async () => {
      if (signal?.aborted) return;
      if (await catalog.upsertSession(item, true)) result.indexed++;
    }).catch(() => { result.errors.push({ path: item.dbPath, code: "index_failed" }); });
  });
  try {
    if (signal?.aborted) stop();
    const [code] = await exit;
    await queue;
    if (!signal?.aborted && (code || !complete)) throw new Error("discovery_failed");
    return result;
  } finally { signal?.removeEventListener("abort", stop); }
}
