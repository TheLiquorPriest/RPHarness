// PLAN 2.1.1.10 (W1). Non-destructive { readonly: true } one-way SQLite -> PostgreSQL migrator.
// Discovers index.sqlite, session.sqlite, and legacy rph.sqlite trees and imports them into
// isolated per-session_id Postgres namespaces with atomic rph_pg_migration_import receipts.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { opendir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { ensurePostgresDurableSchema } from "../../storage/postgres/index.js";
import { importPartitionToPostgres } from "./pg-partition.js";
import { indexDocuments } from "./pg-documents.js";
import { withSqliteSeat } from "./pg-seat.js";
import { openLegacyReader } from "./sqlite-migrator.js";
async function seatExists(path) {
    try {
        await stat(path);
        return true;
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
        return false;
    }
}
async function indexGroup(seat, group) {
    seat.sessions = new Set(group.map(row => row.id));
    seat.index = await indexDocuments(seat);
}
function resolveConversation(seat, id, key, single) {
    const match = seat.bindings.get(id) ?? seat.keys[String(key ?? id)];
    if (match !== undefined || !single)
        return match;
    const keyed = new Set(Object.values(seat.keys));
    if (keyed.size === 1)
        return keyed.values().next().value;
    if (seat.conversations.size === 1)
        return seat.conversations.keys().next().value;
}
const segment = (key) => (key.startsWith("x--") ? Buffer.from(key.slice(3), "hex").toString() : key);
async function* walkFiles(dir, depth = 0) {
    const contents = await opendir(dir).catch(error => {
        if (error.code !== "ENOENT")
            throw error;
        return undefined;
    });
    if (!contents)
        return;
    for await (const entry of contents) {
        if (entry.name === "pg" || entry.name.startsWith("."))
            continue;
        const file = join(dir, entry.name);
        if (entry.isFile())
            yield file;
        else if (entry.isDirectory() && depth < 6 &&
            (depth === 0 || /^(host|files|chats|sessions|jobs|user|talks|store|st-.+)$/.test(entry.name)
                || /^(sessions|jobs|chats|user|talks)$/.test(basename(dir)))) {
            yield* walkFiles(file, depth + 1);
        }
    }
}
export async function migrateSqliteTreeToPostgres(dataDir, catalog, signal) {
    const root = resolve(dataDir);
    const report = { discovered: 0, indexed: 0, imported: 0, skipped: 0, errors: [] };
    await ensurePostgresDurableSchema(catalog.sql);
    const indexPath = join(root, "index.sqlite");
    const indexSeatKey = (path) => `index-seat:${indexPath}#${path}`;
    const hasIndex = existsSync(indexPath);
    const receipts = new Set((await catalog.sql `
    SELECT source_key FROM rph_pg_migration_import
  `).map(row => row.source_key));
    const importedDbPaths = new Set();
    if (hasIndex) {
        const sourceKey = `index:${indexPath}`;
        if (receipts.has(sourceKey)) {
            report.skipped = (report.skipped ?? 0) + 1;
        }
        else {
            try {
                const idxDb = await openLegacyReader(indexPath);
                try {
                    const tables = new Set((await idxDb.all("SELECT name FROM sqlite_master WHERE type='table'")).map(r => r.name));
                    const retired = tables.has("retired_legacy") ? await idxDb.all("SELECT id FROM retired_legacy") : [];
                    for (const row of retired) {
                        await catalog.sql `INSERT INTO rph_catalog_retired_legacy (id) VALUES (${row.id}) ON CONFLICT (id) DO NOTHING`;
                    }
                    const cfg = tables.has("config") ? await idxDb.get("SELECT settings FROM config WHERE id = 1") : undefined;
                    if (cfg?.settings) {
                        const current = await catalog.settings();
                        if (Object.keys(current).length === 0)
                            await catalog.updateSettings(JSON.parse(cfg.settings));
                    }
                    const rows = await idxDb.all("SELECT id, kind, title, scope_json, db_path, archived, created_at, updated_at, meta_json FROM sessions");
                    const byDb = new Map();
                    for (const row of rows) {
                        const path = resolve(row.db_path);
                        const list = byDb.get(path) ?? [];
                        list.push(row);
                        byDb.set(path, list);
                    }
                    let complete = true;
                    for (const [dbPath, group] of byDb) {
                        if (signal?.aborted)
                            return report;
                        importedDbPaths.add(dbPath);
                        const seatKey = indexSeatKey(dbPath);
                        if (receipts.has(seatKey)) {
                            report.skipped = (report.skipped ?? 0) + 1;
                            continue;
                        }
                        const isolatePartition = group.length > 1 || basename(dbPath) === "rph.sqlite";
                        async function importGroup(seat) {
                            if (seat && isolatePartition)
                                await indexGroup(seat, group);
                            for (const row of group) {
                                signal?.throwIfAborted();
                                report.discovered++;
                                const meta = JSON.parse(row.meta_json);
                                const scope = JSON.parse(row.scope_json);
                                let convId = typeof meta.conversationId === "number" ? meta.conversationId : undefined;
                                let title = row.title, preview = "";
                                if (seat && isolatePartition && convId === undefined) {
                                    convId = resolveConversation(seat, row.id, meta.key, group.length === 1);
                                }
                                // An unopened session can share an existing file without a partition.
                                if (seat && (!isolatePartition || convId !== undefined)) {
                                    const result = await importPartitionToPostgres(catalog.sql, row.id, seat, {
                                        targetConversationId: convId, isolatePartition, signal,
                                    });
                                    ({ title, preview } = result.deriveTitleAndPreview(title, row.created_at, row.kind));
                                    report.imported = (report.imported ?? 0) + 1;
                                }
                                if (await catalog.upsertSession({
                                    id: row.id, kind: row.kind, title, preview, scope, dbPath,
                                    archived: Boolean(row.archived), createdAt: row.created_at, updatedAt: row.updated_at,
                                    ...(convId !== undefined ? { conversationId: convId } : {}), meta,
                                }, true))
                                    report.indexed++;
                            }
                        }
                        try {
                            if (await seatExists(dbPath)) {
                                await withSqliteSeat(dbPath, importGroup);
                                await catalog.recordMigrationImport(seatKey, dbPath, { sessions: group.length });
                            }
                            else
                                await importGroup();
                        }
                        catch {
                            if (signal?.aborted)
                                return report;
                            complete = false;
                            report.errors.push({ path: dbPath, code: "seat_unreadable" });
                        }
                    }
                    if (complete)
                        await catalog.recordMigrationImport(sourceKey, indexPath, { sessions: rows.length });
                }
                finally {
                    await idxDb.close();
                }
            }
            catch {
                report.errors.push({ path: indexPath, code: "index_unreadable" });
                return report; // The seat paths are unknown. Do not rediscover them under new IDs.
            }
        }
    }
    const metadata = new Map();
    const databases = [];
    for await (const file of walkFiles(root)) {
        if (signal?.aborted)
            return report;
        const base = basename(file);
        if (base === "rph.sqlite" || base === "session.sqlite") {
            databases.push(file);
            continue;
        }
        const parts = relative(root, file).split(sep);
        const type = parts.includes("talks") ? "talks" : parts.at(-2) === "jobs" ? "jobs" : undefined;
        if (!type || (!file.endsWith(".json") && type !== "talks"))
            continue;
        try {
            const value = JSON.parse(await readFile(file, "utf8"));
            const id = value.session ?? value.id ?? segment(basename(file, ".json").split("~").at(-1));
            if (type === "talks" && parts.at(-2) !== "talks" && parts.at(-2) !== "_") {
                value.chat ??= segment(parts.at(-2));
                metadata.set(`talks/${value.chat}/${id}`, value);
            }
            metadata.set(`${type}/${id}`, value);
        }
        catch {
            report.errors.push({ path: file, code: "metadata_unreadable" });
        }
    }
    for (const dbPath of databases) {
        if (signal?.aborted)
            return report;
        const absPath = resolve(dbPath);
        if (importedDbPaths.has(absPath))
            continue;
        const sourceKey = `seat:${absPath}`;
        if (receipts.has(indexSeatKey(absPath)) || receipts.has(sourceKey)) {
            report.skipped = (report.skipped ?? 0) + 1;
            continue;
        }
        importedDbPaths.add(absPath);
        try {
            await withSqliteSeat(absPath, async (seat) => {
                const { keys } = seat;
                const dir = dirname(absPath);
                const name = segment(basename(dir));
                const info = await stat(absPath);
                const isNative = basename(absPath) === "session.sqlite" && basename(dirname(dir)) === "sessions";
                if (isNative) {
                    const sessionId = basename(dir);
                    report.discovered++;
                    const res = await importPartitionToPostgres(catalog.sql, sessionId, seat, { signal, isolatePartition: false });
                    const derived = res.deriveTitleAndPreview("", Math.floor(info.birthtimeMs), "chat");
                    if (await catalog.upsertSession({
                        id: sessionId, kind: "chat", title: derived.title, preview: derived.preview, scope: {},
                        dbPath: absPath, archived: false, createdAt: Math.floor(info.birthtimeMs), updatedAt: Math.floor(info.mtimeMs),
                        meta: { migratedFrom: "session.sqlite" },
                    }, true))
                        report.indexed++;
                    report.imported = (report.imported ?? 0) + 1;
                    await catalog.recordMigrationImport(sourceKey, absPath, { sessionId, imported: 1 });
                    return;
                }
                const keyEntries = Object.entries(keys);
                const distinctConvIds = new Set(keyEntries.map(([, cid]) => cid));
                const multiKeyed = distinctConvIds.size > 1 && keyEntries.some(([k]) => k.startsWith("talk:") || k.startsWith("standing:") || k.startsWith("job:"));
                if (multiKeyed) {
                    const seenConv = new Set();
                    let splitCount = 0;
                    for (const [k, convId] of keyEntries) {
                        signal?.throwIfAborted();
                        if (seenConv.has(convId))
                            continue;
                        seenConv.add(convId);
                        report.discovered++;
                        const [prefix, scopePart, agentPart] = k.split(":");
                        const sessionKey = agentPart && (prefix === "talk" || prefix === "agent") ? scopePart : (scopePart ?? name);
                        const chatDir = basename(dirname(dir)) === "sessions" || name.startsWith("st-") ? undefined : name;
                        const talk = metadata.get(`talks/${chatDir}/${sessionKey}`) ?? metadata.get(`talks/${sessionKey}`);
                        const job = metadata.get(`jobs/${sessionKey}`);
                        const rec = talk ?? job;
                        const kind = k.startsWith("standing:") ? "actor"
                            : talk || k.startsWith("talk:") ? "assistant"
                                : job || k.startsWith("job:") ? "job" : "chat";
                        const sessionId = "legacy-" + createHash("sha256").update(`${relative(root, absPath)}#${k}`).digest("hex").slice(0, 32);
                        const chat = rec?.chat ?? chatDir;
                        const createdAt = rec?.opened ?? rec?.started ?? Math.floor(info.birthtimeMs);
                        const updatedAt = rec?.last ?? Math.floor(info.mtimeMs);
                        const res = await importPartitionToPostgres(catalog.sql, sessionId, seat, { signal, targetConversationId: convId, isolatePartition: true });
                        const derived = res.deriveTitleAndPreview(rec?.first ?? rec?.title ?? sessionKey, createdAt, kind);
                        if (await catalog.upsertSession({
                            id: sessionId, kind, title: derived.title, preview: derived.preview,
                            scope: { ...(chat ? { chat } : {}), ...(k.startsWith("standing:") ? { key: k.slice("standing:".length) } : {}) },
                            dbPath: absPath, createdAt, updatedAt, archived: rec?.state === "closed", conversationId: convId,
                            meta: { legacy: true, key: k, session: sessionKey, agent: rec?.agent },
                        }, true))
                            report.indexed++;
                        report.imported = (report.imported ?? 0) + 1;
                        splitCount++;
                    }
                    await catalog.recordMigrationImport(sourceKey, absPath, { splitSessions: splitCount });
                }
                else {
                    report.discovered++;
                    const primaryKey = Object.keys(keys).find(k => k.startsWith("standing:") || k.startsWith("talk:")) ?? Object.keys(keys)[0];
                    const [prefix, scopePart, agentPart] = primaryKey?.split(":") ?? [];
                    const session = agentPart && (prefix === "talk" || prefix === "agent") ? scopePart : name;
                    const chatDir = basename(dirname(dir)) === "sessions" || name.startsWith("st-") ? undefined : name;
                    const talk = metadata.get(`talks/${chatDir}/${session}`) ?? metadata.get(`talks/${session}`);
                    const job = metadata.get(`jobs/${session}`);
                    const rec = talk ?? job;
                    const kind = primaryKey?.startsWith("standing:") || name.startsWith("st-") ? "actor"
                        : talk || primaryKey?.startsWith("talk:") ? "assistant"
                            : job || primaryKey?.startsWith("job:") ? "job" : "chat";
                    const sessionId = "legacy-" + createHash("sha256").update(relative(root, absPath)).digest("hex").slice(0, 32);
                    const chat = rec?.chat ?? chatDir;
                    const conversationId = (talk?.agent && keys[`talk:${session}:${talk.agent}`]) || (primaryKey ? keys[primaryKey] : undefined);
                    const createdAt = rec?.opened ?? rec?.started ?? Math.floor(info.birthtimeMs);
                    const updatedAt = rec?.last ?? Math.floor(info.mtimeMs);
                    const res = await importPartitionToPostgres(catalog.sql, sessionId, seat, { signal, targetConversationId: conversationId, isolatePartition: false });
                    const derived = res.deriveTitleAndPreview(rec?.first ?? rec?.title ?? name, createdAt, kind);
                    if (await catalog.upsertSession({
                        id: sessionId, kind, title: derived.title, preview: derived.preview,
                        scope: chat ? { chat } : {}, dbPath: absPath, createdAt, updatedAt, archived: rec?.state === "closed",
                        ...(conversationId !== undefined ? { conversationId } : {}),
                        meta: { legacy: true, keys, session, agent: rec?.agent, sanitizedGenerations: res.sanitizedGenerations, sanitizedAborted: res.sanitizedAborted },
                    }, true))
                        report.indexed++;
                    report.imported = (report.imported ?? 0) + 1;
                    await catalog.recordMigrationImport(sourceKey, absPath, {
                        sessionId, sanitizedGenerations: res.sanitizedGenerations, sanitizedAborted: res.sanitizedAborted,
                    });
                }
            });
        }
        catch {
            if (signal?.aborted)
                return report;
            report.errors.push({ path: absPath, code: "seat_unreadable" });
        }
    }
    // Hosts can register seats outside the tree. Check the catalog once, without
    // a PostgreSQL round trip or a filesystem lookup for each completed session.
    if (signal?.aborted)
        return report;
    const registered = await catalog.sql `
    SELECT id, kind, title, preview, scope, archived, created_at, updated_at, conversation_id, meta
    FROM rph_catalog_sessions WHERE meta->>'dbPath' LIKE '%.sqlite'
  `;
    const pending = new Map();
    for (const row of registered) {
        if (typeof row.meta.dbPath !== "string")
            continue;
        const path = resolve(row.meta.dbPath);
        if (importedDbPaths.has(path) || receipts.has(`seat:${path}#${row.id}`) ||
            receipts.has(indexSeatKey(path)) || receipts.has(`seat:${path}`))
            continue;
        const group = pending.get(path) ?? [];
        group.push(row);
        pending.set(path, group);
    }
    for (const [absPath, group] of pending) {
        if (signal?.aborted)
            return report;
        try {
            if (!await seatExists(absPath))
                continue;
            await withSqliteSeat(absPath, async (seat) => {
                const isolatePartition = group.length > 1 || basename(absPath) === "rph.sqlite";
                if (isolatePartition)
                    await indexGroup(seat, group);
                for (const row of group) {
                    signal?.throwIfAborted();
                    report.discovered++;
                    const { meta } = row;
                    const convId = row.conversation_id !== null ? Number(row.conversation_id)
                        : typeof meta.conversationId === "number" ? meta.conversationId
                            : resolveConversation(seat, row.id, meta.key, group.length === 1);
                    if (!isolatePartition || convId !== undefined) {
                        const result = await importPartitionToPostgres(catalog.sql, row.id, seat, {
                            targetConversationId: convId, isolatePartition, signal,
                        });
                        const derived = result.deriveTitleAndPreview(row.title, Number(row.created_at), row.kind);
                        await catalog.touchSession(row.id, {
                            autoTitle: derived.title, preview: derived.preview,
                            ...(convId !== undefined ? { conversationId: convId } : {}),
                        });
                        report.imported = (report.imported ?? 0) + 1;
                    }
                    await catalog.recordMigrationImport(`seat:${absPath}#${row.id}`, absPath, { sessionId: row.id });
                }
            });
        }
        catch {
            if (signal?.aborted)
                return report;
            report.errors.push({ path: absPath, code: "seat_unreadable" });
        }
    }
    return report;
}
//# sourceMappingURL=pg-migrator.js.map