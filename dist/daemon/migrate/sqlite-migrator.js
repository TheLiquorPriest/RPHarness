// PLAN §§6, 2.1.1.10. Strictly read-only SQLite reader used by the one-way SQLite -> PostgreSQL
// migrator. Source SQLite files are never mutated or deleted (RULES.md "The user's data").
import { stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { apply } from "@earendil-works/chord/delta";
import { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { chunks, placeholders, revisionContentPages } from "./pg-pages.js";
const readOnly = { mode: "read-only" };
const missing = (error) => error.code === "ENOENT";
// On Bun a closed WAL database without sidecars can fail its first read with
// SQLITE_CANTOPEN. Never use immutable mode when a WAL or rollback journal exists.
export async function openLegacyReader(path) {
    const db = await openNodeSqliteDatabase(path, readOnly);
    try {
        await db.get("PRAGMA schema_version");
        return db;
    }
    catch (error) {
        await db.close();
        if (error.errcode !== 14)
            throw error;
        for (const suffix of ["-wal", "-journal"]) {
            if (await stat(path + suffix).catch(e => { if (!missing(e))
                throw e; }))
                throw error;
        }
        return openNodeSqliteDatabase(pathToFileURL(path).href + "?immutable=1", readOnly);
    }
}
export async function readLegacyDoc(db, id) {
    const base = await db.get("SELECT content,seq,version FROM document_revisions WHERE document_id=? AND kind='base' ORDER BY seq DESC LIMIT 1", id);
    if (!base)
        throw new Error("missing_document_base");
    let value = JSON.parse(base.content);
    // A single long-lived document can itself have a multi-GB delta history.
    let seq = base.seq;
    while (true) {
        const delta = await db.get("SELECT content,seq,version FROM document_revisions WHERE document_id=? AND seq>? ORDER BY seq LIMIT 1", id, seq);
        if (!delta)
            break;
        if (delta.version !== base.version)
            throw new Error("invalid_document_delta");
        value = apply(value, JSON.parse(delta.content));
        seq = delta.seq;
    }
    return { value, version: base.version };
}
// Pi Durable materializes one document per call. For migration, find the same
// base and tail for a group before asking Chord to load any revision bodies.
export async function readLegacyDocs(db, documentIds) {
    const result = new Map();
    for (const ids of chunks([...new Set(documentIds)])) {
        const rows = await db.all(`SELECT document_id, seq, kind, version, octet_length(content) AS bytes FROM document_revisions
       WHERE document_id IN (${placeholders(ids)}) ORDER BY document_id ASC, seq ASC`, ...ids);
        const bases = new Map();
        for (const row of rows)
            if (row.kind === "base")
                bases.set(row.document_id, row);
        if (bases.size !== ids.length)
            throw new Error("missing_document_base");
        const current = rows.filter(row => {
            const base = bases.get(row.document_id);
            if (row.seq < base.seq)
                return false;
            if (row.version !== base.version)
                throw new Error("invalid_document_delta");
            return true;
        });
        for await (const page of revisionContentPages(db, current)) {
            for (const { document_id, kind, version, content } of page) {
                if (kind === "base")
                    result.set(document_id, { value: JSON.parse(content), version });
                else {
                    const doc = result.get(document_id);
                    doc.value = apply(doc.value, JSON.parse(content));
                }
            }
        }
    }
    return result;
}
//# sourceMappingURL=sqlite-migrator.js.map