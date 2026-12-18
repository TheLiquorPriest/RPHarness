// PLAN 2.1.1.10 (W1). Non-destructive { readonly: true } one-way SQLite -> PostgreSQL migrator.
// Discovers index.sqlite, session.sqlite, and legacy rph.sqlite trees and imports them into
// isolated per-session_id Postgres namespaces with atomic rph_pg_migration_import receipts.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { opendir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { LegacySessionCandidate, MigrationReport } from "rp-harness/contracts";
import { ensurePostgresDurableSchema } from "../../storage/postgres/index.ts";
import type { SessionCatalog } from "../catalog/index.ts";
import { deriveTitleAndPreview, importPartitionToPostgres, readWholeSqliteSeat, type SqliteTableDump } from "./pg-partition.ts";
import { openLegacyReader, readLegacyDoc } from "./sqlite-migrator.ts";

type Metadata = {
  first?: string; title?: string; state?: string; agent?: string;
  opened?: number; started?: number; last?: number; session?: string; id?: string; chat?: string;
};

const segment = (key: string) => (key.startsWith("x--") ? Buffer.from(key.slice(3), "hex").toString() : key);

async function* walkFiles(dir: string, depth = 0): AsyncGenerator<string> {
  const contents = await opendir(dir).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  });
  if (!contents) return;
  for await (const entry of contents) {
    if (entry.name === "pg" || entry.name.startsWith(".")) continue;
    const file = join(dir, entry.name);
    if (entry.isFile()) yield file;
    else if (
      entry.isDirectory() && depth < 6 &&
      (depth === 0 || /^(host|files|chats|sessions|jobs|user|talks|store|st-.+)$/.test(entry.name)
        || /^(sessions|jobs|chats|user|talks)$/.test(basename(dir)))
    ) {
      yield* walkFiles(file, depth + 1);
    }
  }
}

export async function migrateSqliteTreeToPostgres(
  dataDir: string,
  catalog: SessionCatalog,
  signal?: AbortSignal,
): Promise<MigrationReport> {
  const root = resolve(dataDir);
  const report: MigrationReport = { discovered: 0, indexed: 0, imported: 0, skipped: 0, errors: [] };
  await ensurePostgresDurableSchema(catalog.sql);

  const indexPath = join(root, "index.sqlite");
  const importedDbPaths = new Set<string>();
  if (existsSync(indexPath)) {
    const sourceKey = `index:${indexPath}`;
    if (await catalog.hasMigrationImport(sourceKey)) {
      report.skipped = (report.skipped ?? 0) + 1;
    } else {
      try {
        const idxDb = await openLegacyReader(indexPath);
        try {
          const retired = await idxDb.all<{ id: string }>("SELECT id FROM retired_legacy").catch(() => []);
          for (const row of retired) {
            await catalog.sql`INSERT INTO rph_catalog_retired_legacy (id) VALUES (${row.id}) ON CONFLICT (id) DO NOTHING`;
          }
          const cfg = await idxDb.get<{ settings: string }>("SELECT settings FROM config WHERE id = 1").catch(() => undefined);
          if (cfg?.settings) {
            const current = await catalog.settings();
            if (Object.keys(current).length === 0) await catalog.updateSettings(JSON.parse(cfg.settings));
          }
          const rows = await idxDb.all<{
            id: string; kind: LegacySessionCandidate["kind"]; title: string; scope_json: string;
            db_path: string; archived: number; created_at: number; updated_at: number; meta_json: string;
          }>("SELECT id, kind, title, scope_json, db_path, archived, created_at, updated_at, meta_json FROM sessions").catch(() => []);

          const byDb = new Map<string, typeof rows>();
          for (const row of rows) {
            const list = byDb.get(row.db_path) ?? [];
            list.push(row);
            byDb.set(row.db_path, list);
          }
          for (const [dbPath, group] of byDb) {
            if (signal?.aborted) return report;
            importedDbPaths.add(resolve(dbPath));
            let dump: SqliteTableDump | undefined;
            if (existsSync(dbPath)) {
              try {
                const seatDb = await openLegacyReader(dbPath);
                try { dump = await readWholeSqliteSeat(seatDb); } finally { await seatDb.close(); }
              } catch { report.errors.push({ path: dbPath, code: "seat_unreadable" }); }
            }
            const isolatePartition = group.length > 1 || basename(dbPath) === "rph.sqlite";
            for (const row of group) {
              report.discovered++;
              const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
              const convId = typeof meta.conversationId === "number" ? meta.conversationId : undefined;
              let title = row.title;
              let preview = "";
              if (dump) {
                const res = await importPartitionToPostgres(catalog.sql, row.id, dump, { targetConversationId: convId, isolatePartition });
                const derived = deriveTitleAndPreview(res.entries, title, row.created_at, row.kind);
                title = derived.title;
                preview = derived.preview;
                report.imported = (report.imported ?? 0) + 1;
              }
              if (await catalog.upsertSession({
                id: row.id, kind: row.kind, title, preview, scope: JSON.parse(row.scope_json), dbPath,
                archived: Boolean(row.archived), createdAt: row.created_at, updatedAt: row.updated_at,
                ...(convId !== undefined ? { conversationId: convId } : {}), meta,
              }, true)) report.indexed++;
            }
          }
          await catalog.recordMigrationImport(sourceKey, indexPath, { sessions: rows.length });
        } finally { await idxDb.close(); }
      } catch { report.errors.push({ path: indexPath, code: "index_unreadable" }); }
    }
  }

  const metadata = new Map<string, Metadata>();
  const databases: string[] = [];
  for await (const file of walkFiles(root)) {
    if (signal?.aborted) return report;
    const base = basename(file);
    if (base === "rph.sqlite" || base === "session.sqlite") { databases.push(file); continue; }
    const parts = relative(root, file).split(sep);
    const type = parts.includes("talks") ? "talks" : parts.at(-2) === "jobs" ? "jobs" : undefined;
    if (!type || (!file.endsWith(".json") && type !== "talks")) continue;
    try {
      const value = JSON.parse(await readFile(file, "utf8")) as Metadata;
      const id = value.session ?? value.id ?? segment(basename(file, ".json").split("~").at(-1)!);
      if (type === "talks" && parts.at(-2) !== "talks" && parts.at(-2) !== "_") {
        value.chat ??= segment(parts.at(-2)!);
        metadata.set(`talks/${value.chat}/${id}`, value);
      }
      metadata.set(`${type}/${id}`, value);
    } catch { report.errors.push({ path: file, code: "metadata_unreadable" }); }
  }

  for (const dbPath of databases) {
    if (signal?.aborted) return report;
    const absPath = resolve(dbPath);
    if (importedDbPaths.has(absPath)) continue;
    const sourceKey = `seat:${absPath}`;
    if (await catalog.hasMigrationImport(sourceKey)) { report.skipped = (report.skipped ?? 0) + 1; continue; }
    try {
      const db = await openLegacyReader(absPath);
      let dump: SqliteTableDump | undefined;
      const keys: Record<string, number> = Object.create(null);
      try {
        dump = await readWholeSqliteSeat(db);
        if (dump) {
          for (const row of await db.all<{ id: number; key_value: string }>(
            "SELECT id, key_value FROM documents WHERE scope_kind='session' AND owner_id=0 AND kind='rph.key' AND retired_at IS NULL ORDER BY id",
          )) {
            const { value } = await readLegacyDoc(db, row.id);
            if (typeof value.id === "number") keys[row.key_value] = value.id;
          }
        }
      } finally { await db.close(); }
      if (!dump) continue;

      const dir = dirname(absPath);
      const name = segment(basename(dir));
      const info = await stat(absPath);
      const isNative = basename(absPath) === "session.sqlite" && basename(dirname(dir)) === "sessions";

      if (isNative) {
        const sessionId = basename(dir);
        report.discovered++;
        const res = await importPartitionToPostgres(catalog.sql, sessionId, dump, { isolatePartition: false });
        const derived = deriveTitleAndPreview(res.entries, "", Math.floor(info.birthtimeMs), "chat");
        if (await catalog.upsertSession({
          id: sessionId, kind: "chat", title: derived.title, preview: derived.preview, scope: {},
          dbPath: absPath, archived: false, createdAt: Math.floor(info.birthtimeMs), updatedAt: Math.floor(info.mtimeMs),
          meta: { migratedFrom: "session.sqlite" },
        }, true)) report.indexed++;
        report.imported = (report.imported ?? 0) + 1;
        await catalog.recordMigrationImport(sourceKey, absPath, { sessionId, imported: 1 });
        continue;
      }

      const keyEntries = Object.entries(keys);
      const distinctConvIds = new Set(keyEntries.map(([, cid]) => cid));
      const multiKeyed = distinctConvIds.size > 1 && keyEntries.some(([k]) => k.startsWith("talk:") || k.startsWith("standing:") || k.startsWith("job:"));

      if (multiKeyed) {
        const seenConv = new Set<number>();
        let splitCount = 0;
        for (const [k, convId] of keyEntries) {
          if (seenConv.has(convId)) continue;
          seenConv.add(convId);
          report.discovered++;
          const [prefix, scopePart, agentPart] = k.split(":");
          const sessionKey = agentPart && (prefix === "talk" || prefix === "agent") ? scopePart : (scopePart ?? name);
          const chatDir = basename(dirname(dir)) === "sessions" || name.startsWith("st-") ? undefined : name;
          const talk = metadata.get(`talks/${chatDir}/${sessionKey}`) ?? metadata.get(`talks/${sessionKey}`);
          const job = metadata.get(`jobs/${sessionKey}`);
          const rec = talk ?? job;
          const kind: LegacySessionCandidate["kind"] = k.startsWith("standing:") ? "standing"
            : talk || k.startsWith("talk:") ? "assistant"
            : job || k.startsWith("job:") ? "job" : "chat";
          const sessionId = "legacy-" + createHash("sha256").update(`${relative(root, absPath)}#${k}`).digest("hex").slice(0, 32);
          const chat = rec?.chat ?? chatDir;
          const createdAt = rec?.opened ?? rec?.started ?? Math.floor(info.birthtimeMs);
          const updatedAt = rec?.last ?? Math.floor(info.mtimeMs);
          const res = await importPartitionToPostgres(catalog.sql, sessionId, dump, { targetConversationId: convId, isolatePartition: true });
          const derived = deriveTitleAndPreview(res.entries, rec?.first ?? rec?.title ?? sessionKey, createdAt, kind);
          if (await catalog.upsertSession({
            id: sessionId, kind, title: derived.title, preview: derived.preview,
            scope: { ...(chat ? { chat } : {}), ...(k.startsWith("standing:") ? { key: k.slice("standing:".length) } : {}) },
            dbPath: absPath, createdAt, updatedAt, archived: rec?.state === "closed", conversationId: convId,
            meta: { legacy: true, key: k, session: sessionKey, agent: rec?.agent },
          }, true)) report.indexed++;
          report.imported = (report.imported ?? 0) + 1;
          splitCount++;
        }
        await catalog.recordMigrationImport(sourceKey, absPath, { splitSessions: splitCount });
      } else {
        report.discovered++;
        const primaryKey = Object.keys(keys).find(k => k.startsWith("standing:") || k.startsWith("talk:")) ?? Object.keys(keys)[0];
        const [prefix, scopePart, agentPart] = primaryKey?.split(":") ?? [];
        const session = agentPart && (prefix === "talk" || prefix === "agent") ? scopePart : name;
        const chatDir = basename(dirname(dir)) === "sessions" || name.startsWith("st-") ? undefined : name;
        const talk = metadata.get(`talks/${chatDir}/${session}`) ?? metadata.get(`talks/${session}`);
        const job = metadata.get(`jobs/${session}`);
        const rec = talk ?? job;
        const kind: LegacySessionCandidate["kind"] = primaryKey?.startsWith("standing:") || name.startsWith("st-") ? "standing"
          : talk || primaryKey?.startsWith("talk:") ? "assistant"
          : job || primaryKey?.startsWith("job:") ? "job" : "chat";
        const sessionId = "legacy-" + createHash("sha256").update(relative(root, absPath)).digest("hex").slice(0, 32);
        const chat = rec?.chat ?? chatDir;
        const conversationId = (talk?.agent && keys[`talk:${session}:${talk.agent}`]) || (primaryKey ? keys[primaryKey] : undefined);
        const createdAt = rec?.opened ?? rec?.started ?? Math.floor(info.birthtimeMs);
        const updatedAt = rec?.last ?? Math.floor(info.mtimeMs);
        const res = await importPartitionToPostgres(catalog.sql, sessionId, dump, { targetConversationId: conversationId, isolatePartition: false });
        const derived = deriveTitleAndPreview(res.entries, rec?.first ?? rec?.title ?? name, createdAt, kind);
        if (await catalog.upsertSession({
          id: sessionId, kind, title: derived.title, preview: derived.preview,
          scope: chat ? { chat } : {}, dbPath: absPath, createdAt, updatedAt, archived: rec?.state === "closed",
          ...(conversationId !== undefined ? { conversationId } : {}),
          meta: { legacy: true, keys, session, agent: rec?.agent, sanitizedGenerations: res.sanitizedGenerations, sanitizedAborted: res.sanitizedAborted },
        }, true)) report.indexed++;
        report.imported = (report.imported ?? 0) + 1;
        await catalog.recordMigrationImport(sourceKey, absPath, {
          sessionId, sanitizedGenerations: res.sanitizedGenerations, sanitizedAborted: res.sanitizedAborted,
        });
      }
    } catch { report.errors.push({ path: absPath, code: "seat_unreadable" }); }
  }

  return report;
}
