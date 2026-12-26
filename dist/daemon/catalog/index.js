// PLAN §§2.1,6, 2.1.1.10. PostgreSQL SessionCatalog storing session metadata, previews,
// retired legacy tombstones, config settings, and one-way SQLite import receipts.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { apply } from "@earendil-works/chord/delta";
import { compile } from "@earendil-works/pi-schema";
import { sessionKindTag } from "rp-harness/contracts";
import { MuxLineageDocToken } from "pi-multiplex";
import { isRawMachineTitle } from "../../context/window/zoom.js";
import { deletePostgresSessionData, ensurePostgresDurableSchema } from "../../storage/postgres/index.js";
import { materializeDocById } from "../read-plane/index.js";
import { ensurePostgresConnection } from "../postgres/index.js";
const CATALOG_LOCK_KEY = 7241092;
const validKind = compile(sessionKindTag);
export class SessionHasLiveBranches extends Error {
    code = "session_has_live_branches";
    constructor() { super("session_has_live_branches"); }
}
function parseObj(val) {
    if (!val)
        return {};
    return typeof val === "string" ? JSON.parse(val) : val;
}
function toSummary(row) {
    const scope = parseObj(row.scope);
    return {
        id: row.id,
        kind: row.kind,
        title: row.title,
        scope,
        archived: Boolean(row.archived),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        ...(row.conversation_id !== null ? { conversationId: Number(row.conversation_id) } : {}),
        ...(row.preview ? { preview: row.preview } : {}),
    };
}
const CATALOG_DDL = [
    // Index candidate IDs without casting arbitrary documents (which can contain
    // JSON NULs) to jsonb or indexing unbounded labels as individual GIN keys.
    // Hash collisions only widen the candidates. Pi verifies the current header.
    `CREATE OR REPLACE FUNCTION rph_lineage_terms(text) RETURNS integer[]
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
      SELECT ARRAY(SELECT hashtext(part) FROM unnest(string_to_array($1, '"')) AS part)
    $$`,
    `CREATE INDEX IF NOT EXISTS rph_lineage_refs ON rph_document_revisions USING GIN (rph_lineage_terms(content))
    WHERE kind = 'base' AND content LIKE '%"ancestry"%'`,
    // Only carried revisions need inspection. Avoid detoasting the complete
    // document and checkpoint history on every daemon startup.
    `CREATE INDEX IF NOT EXISTS rph_carried_refs ON rph_document_revisions (session_id, document_id, seq DESC)
    WHERE content LIKE '%"connection:%'`,
    `DROP INDEX IF EXISTS rph_carried_tasks`,
    `CREATE INDEX IF NOT EXISTS rph_carried_active_tasks ON rph_tasks (session_id, id)
    WHERE status NOT IN ('terminal', 'cancelled') AND record LIKE '%"connection:%'`,
    `CREATE TABLE IF NOT EXISTS rph_catalog_sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '',
    scope JSONB NOT NULL DEFAULT '{}'::jsonb,
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    conversation_id BIGINT,
    meta JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
    `CREATE INDEX IF NOT EXISTS rph_cat_by_archive ON rph_catalog_sessions (archived, updated_at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS rph_cat_by_kind ON rph_catalog_sessions (kind, archived, updated_at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS rph_cat_by_chat ON rph_catalog_sessions ((scope->>'chat'), archived, updated_at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS rph_cat_by_user_chat ON rph_catalog_sessions ((scope->>'user'), (scope->>'chat'), archived, updated_at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS rph_cat_scope_gin ON rph_catalog_sessions USING GIN (scope)`,
    `CREATE TABLE IF NOT EXISTS rph_catalog_retired_legacy (
    id TEXT PRIMARY KEY
  )`,
    `CREATE TABLE IF NOT EXISTS rph_catalog_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
    `CREATE TABLE IF NOT EXISTS rph_pg_migration_import (
    source_key TEXT PRIMARY KEY,
    source_path TEXT NOT NULL,
    imported_at BIGINT NOT NULL,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb
  )`,
];
export async function ensurePostgresCatalogSchema(sql) {
    await sql.begin(async (tx) => {
        await tx `SELECT pg_advisory_xact_lock(${CATALOG_LOCK_KEY})`;
        for (const ddl of CATALOG_DDL)
            await tx.unsafe(ddl);
    });
}
export class SessionCatalog {
    dataDir;
    pg;
    sql;
    #ownsPg;
    listeners = new Set();
    constructor(dir, pg, ownsPg) {
        this.dataDir = dir;
        this.pg = pg;
        this.sql = pg.sql;
        this.#ownsPg = ownsPg;
    }
    static async open(dataDir, options = {}) {
        const absDir = resolve(dataDir);
        const ownsPg = options.pg ? (options.ownsPg ?? false) : true;
        const pg = options.pg ?? await ensurePostgresConnection({ ...options, dataDir: absDir });
        try {
            await ensurePostgresDurableSchema(pg.sql);
            await ensurePostgresCatalogSchema(pg.sql);
            return new SessionCatalog(absDir, pg, ownsPg);
        }
        catch (error) {
            if (ownsPg)
                await pg.close().catch(() => { });
            throw error;
        }
    }
    onChange(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    changed() {
        for (const notify of this.listeners)
            notify();
    }
    async listSessions({ kind, archived = false, limit = 50, before, scope } = {}) {
        if (!Number.isSafeInteger(limit) || limit <= 0)
            throw new RangeError("invalid_limit");
        const where = ["archived = $1"];
        const params = [Boolean(archived)];
        if (kind !== undefined) {
            if (!validKind.check(kind))
                throw new RangeError("invalid_session_kind");
            where.push(`kind = $${params.length + 1}`);
            params.push(kind);
        }
        if (scope?.chatNone === true) {
            where.push("(scope->>'chat' IS NULL OR scope->>'chat' = '')");
        }
        else if (scope?.chat !== undefined) {
            where.push(`scope->>'chat' = $${params.length + 1}`);
            params.push(scope.chat);
        }
        if (scope?.user !== undefined) {
            where.push(`scope->>'user' = $${params.length + 1}`);
            params.push(scope.user);
        }
        if (scope?.keyPrefix !== undefined) {
            const escaped = scope.keyPrefix.replace(/[\\%_]/g, "\\$&");
            where.push(`scope->>'key' LIKE $${params.length + 1} ESCAPE '\\'`);
            params.push(escaped + "%");
        }
        if (before) {
            where.push(`(updated_at, id) < ($${params.length + 1}, $${params.length + 2})`);
            params.push(before.updatedAt, before.id);
        }
        params.push(limit);
        const rows = await this.sql.unsafe(`SELECT id, kind, title, preview, scope, archived, created_at, updated_at, conversation_id
       FROM rph_catalog_sessions
       WHERE ${where.join(" AND ")}
       ORDER BY updated_at DESC, id DESC
       LIMIT $${params.length}`, params);
        return rows.map(toSummary);
    }
    async getSession(id) {
        const [row] = await this.sql `
      SELECT id, kind, title, preview, scope, archived, created_at, updated_at, conversation_id
      FROM rph_catalog_sessions
      WHERE id = ${id}
    `;
        return row ? toSummary(row) : undefined;
    }
    async location(id) {
        const [row] = await this.sql `
      SELECT conversation_id, meta FROM rph_catalog_sessions WHERE id = ${id}
    `;
        if (!row)
            throw new Error("session_missing");
        const meta = parseObj(row.meta);
        const dbPath = typeof meta.dbPath === "string" ? meta.dbPath : resolve(this.dataDir, "pg");
        return {
            dbPath,
            pgUrl: this.pg.connectionUrl,
            meta,
            ...(row.conversation_id !== null ? { conversationId: Number(row.conversation_id) } : {}),
        };
    }
    async createSession(input = {}) {
        const id = randomUUID();
        const now = Date.now();
        const value = {
            id,
            kind: input.kind ?? "chat",
            title: input.title ?? "",
            scope: input.scope ?? {},
            archived: false,
            createdAt: now,
            updatedAt: now,
        };
        await this.upsertSession({ ...value, dbPath: resolve(this.dataDir, "pg"), meta: {} });
        return value;
    }
    // Pi forks within a namespace. A host branch needs an independent namespace
    // with the same immutable IDs, ancestry and history, free of in-flight work.
    async cloneSession(source, target) {
        const { id, scope } = target;
        const from = source.id;
        if (!id || id === from || source.scope.user !== scope.user)
            return false;
        const copied = await this.sql.begin(async (tx) => {
            const [row] = await tx `
        SELECT * FROM rph_catalog_sessions WHERE id = ${from}
          AND scope = ${JSON.stringify(source.scope)}::text::jsonb FOR SHARE
      `;
            if (!row)
                return false;
            // Durable commits serialize on metadata. Take the same lock through
            // the last INSERT so a branch cannot mix two commits.
            const [meta] = await tx `SELECT next_id, next_seq FROM rph_durable_metadata WHERE session_id = ${from} FOR SHARE`;
            const now = Date.now();
            const [created] = await tx `
        INSERT INTO rph_catalog_sessions (id, kind, title, preview, scope, created_at, updated_at, conversation_id)
        VALUES (${id}, ${row.kind}, ${target.title ?? row.title}, ${row.preview}, ${JSON.stringify(scope)}::text::jsonb,
          ${now}, ${now}, ${row.conversation_id})
        ON CONFLICT DO NOTHING RETURNING id
      `;
            if (!created)
                return false;
            await tx `INSERT INTO rph_durable_metadata (session_id, next_id, next_seq)
        VALUES (${id}, ${meta?.next_id ?? 2}, ${meta?.next_seq ?? 1})`;
            await tx `INSERT INTO rph_conversations (session_id, id, record)
        SELECT ${id}, id, (record::jsonb - 'owner')::text FROM rph_conversations WHERE session_id = ${from}`;
            await tx `INSERT INTO rph_entries (session_id, id, conversation_id, head, commit_seq, record)
        SELECT ${id}, id, conversation_id, head, commit_seq, record FROM rph_entries WHERE session_id = ${from}`;
            await tx `INSERT INTO rph_documents (session_id, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record)
        SELECT ${id}, id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record
        FROM rph_documents WHERE session_id = ${from} AND scope_kind <> 'task'
          AND kind NOT IN ('pi.live', 'pi.inbox', 'rph.task-cancellation', 'rph.pending-approvals', 'rph.pending-questions', 'rph.delegate', 'rph.delegate.job')`;
            await tx `INSERT INTO rph_document_revisions (session_id, document_id, seq, kind, version, content)
        SELECT ${id}, r.document_id, r.seq, r.kind, r.version, r.content FROM rph_document_revisions r
        JOIN rph_documents d ON d.session_id = ${id} AND d.id = r.document_id WHERE r.session_id = ${from}`;
            await tx `INSERT INTO rph_record_ids (session_id, id, record_type)
        SELECT session_id, id, 'conversation' FROM rph_conversations WHERE session_id = ${id}
        UNION ALL SELECT session_id, id, 'entry' FROM rph_entries WHERE session_id = ${id}
        UNION ALL SELECT session_id, id, 'document' FROM rph_documents WHERE session_id = ${id}`;
            const mutable = await tx `SELECT id, kind FROM rph_documents WHERE session_id = ${id}
        AND retired_at IS NULL AND kind IN ('rph.session.bindings', 'rph.room.inbox')`;
            for (const doc of mutable) {
                const state = await materializeDocById(tx, id, doc.id);
                if (!state)
                    continue;
                const value = state.value;
                if (doc.kind === "rph.session.bindings") {
                    const root = row.conversation_id ?? value.bySession?.[from];
                    value.bySession = root ? { [id]: Number(root) } : {};
                    value.byConversation = root ? { [root]: id } : {};
                }
                else if (value.waiters)
                    value.waiters = {};
                else
                    continue;
                const [seq] = await tx `UPDATE rph_durable_metadata SET next_seq = next_seq + 1
          WHERE session_id = ${id} RETURNING next_seq - 1 AS n`;
                await tx `INSERT INTO rph_document_revisions (session_id, document_id, seq, kind, version, content)
          VALUES (${id}, ${doc.id}, ${seq.n}, 'base', ${state.version}, ${JSON.stringify(value)})`;
            }
            // Native artifacts are documents. Some hosts also store physical versions.
            const [tables] = await tx `SELECT to_regclass('rph_artifacts') AS artifacts, to_regclass('rph_artifact_versions') AS versions`;
            if (tables?.artifacts)
                await tx `INSERT INTO rph_artifacts
        (session_id, id, conversation_id, path, created_at, updated_at, current_version, meta_json)
        SELECT ${id}, id, conversation_id, path, created_at, updated_at, current_version, meta_json
        FROM rph_artifacts WHERE session_id = ${from}`;
            if (tables?.versions)
                await tx `INSERT INTO rph_artifact_versions (session_id, artifact_id, version, content, created_at, meta_json)
        SELECT ${id}, artifact_id, version, content, created_at, meta_json FROM rph_artifact_versions WHERE session_id = ${from}`;
            return true;
        });
        if (copied)
            this.changed();
        return copied;
    }
    // Background migration must never undo an edit, archive, or deletion.
    async upsertSession(value, insertOnly = false) {
        if (!validKind.check(value.kind))
            throw new RangeError("invalid_session_kind");
        const meta = {
            ...value.meta,
            ...(value.dbPath ? { dbPath: value.dbPath } : {}),
            ...(value.conversationId !== undefined ? { conversationId: value.conversationId } : {}),
        };
        const scopeJson = JSON.stringify(value.scope ?? {});
        const metaJson = JSON.stringify(meta);
        const convId = value.conversationId ?? null;
        const preview = value.preview ?? "";
        const parents = new Set();
        if (insertOnly && typeof value.meta.parentSessionId === "string") {
            parents.add(value.meta.parentSessionId);
            const [doc] = await this.sql `SELECT id FROM rph_documents WHERE session_id = ${value.id}
        AND kind = 'mux.lineage' AND key_value = 'header' AND scope_kind = 'session' AND retired_at IS NULL`;
            if (doc) {
                const header = MuxLineageDocToken.parse((await materializeDocById(this.sql, value.id, doc.id))?.value);
                // A compacted base is a Pi storage namespace without a catalog row.
                for (const slice of header.ancestry)
                    if (!slice.sessionId.startsWith("checkpoint-"))
                        parents.add(slice.sessionId);
            }
        }
        const required = [...parents];
        const rows = insertOnly
            ? await this.sql `
          -- CoW publishes its catalog row last. Serialize that publication
          -- with deletion of every ancestor, even across daemon processes.
          WITH ancestors AS (SELECT id FROM rph_catalog_sessions
            WHERE id = ANY(${required}::text[]) ORDER BY id FOR KEY SHARE)
          INSERT INTO rph_catalog_sessions (id, kind, title, preview, scope, archived, created_at, updated_at, conversation_id, meta)
          SELECT ${value.id}, ${value.kind}, ${value.title}, ${preview}, (${scopeJson}::text)::jsonb,
                 ${Boolean(value.archived)}, ${value.createdAt}, ${value.updatedAt}, ${convId}, (${metaJson}::text)::jsonb
          WHERE NOT EXISTS (SELECT 1 FROM rph_catalog_retired_legacy WHERE id = ${value.id})
            AND (SELECT count(*) FROM ancestors) = ${required.length}
          ON CONFLICT (id) DO NOTHING
          RETURNING id
        `
            : await this.sql `
          INSERT INTO rph_catalog_sessions (id, kind, title, preview, scope, archived, created_at, updated_at, conversation_id, meta)
          SELECT ${value.id}, ${value.kind}, ${value.title}, ${preview}, (${scopeJson}::text)::jsonb,
                 ${Boolean(value.archived)}, ${value.createdAt}, ${value.updatedAt}, ${convId}, (${metaJson}::text)::jsonb
          WHERE NOT EXISTS (SELECT 1 FROM rph_catalog_retired_legacy WHERE id = ${value.id})
          ON CONFLICT (id) DO UPDATE SET
            title = EXCLUDED.title,
            preview = CASE WHEN EXCLUDED.preview <> '' THEN EXCLUDED.preview ELSE rph_catalog_sessions.preview END,
            kind = EXCLUDED.kind,
            scope = EXCLUDED.scope,
            archived = EXCLUDED.archived,
            updated_at = EXCLUDED.updated_at,
            conversation_id = COALESCE(EXCLUDED.conversation_id, rph_catalog_sessions.conversation_id),
            meta = EXCLUDED.meta
          RETURNING id
        `;
        if (rows.length > 0) {
            this.changed();
            return true;
        }
        return false;
    }
    async updateSession(id, patch) {
        const scopeJson = patch.scope ? JSON.stringify(patch.scope) : null;
        const now = Date.now();
        const [row] = await this.sql `
      UPDATE rph_catalog_sessions
      SET title = COALESCE(${patch.title ?? null}, title),
          scope = COALESCE((${scopeJson}::text)::jsonb, scope),
          archived = COALESCE(${patch.archived ?? null}, archived),
          updated_at = ${now}
      WHERE id = ${id}
      RETURNING id, kind, title, preview, scope, archived, created_at, updated_at, conversation_id
    `;
        if (!row)
            throw new Error("session_missing");
        this.changed();
        return toSummary(row);
    }
    async touchSession(id, patch) {
        const current = await this.getSession(id);
        if (!current)
            return;
        const nextTitle = patch.autoTitle && isRawMachineTitle(current.title) ? patch.autoTitle : current.title;
        const nextPreview = patch.preview !== undefined ? patch.preview : (current.preview ?? "");
        const nextUpdated = patch.updatedAt ?? Date.now();
        const nextConvId = patch.conversationId ?? current.conversationId ?? null;
        await this.sql `
      UPDATE rph_catalog_sessions
      SET title = ${nextTitle},
          preview = ${nextPreview},
          updated_at = GREATEST(updated_at, ${nextUpdated}),
          conversation_id = COALESCE(${nextConvId}, conversation_id)
      WHERE id = ${id}
    `;
        this.changed();
    }
    archiveSession(id, archived = true) {
        return this.updateSession(id, { archived });
    }
    async assertDeletable(id, sql = this.sql) {
        // Discard and compaction can be Pi deltas. A match in a historical base
        // only picks candidates. Read each current header in the same SQL snapshot.
        const encoded = JSON.stringify(id).slice(1, -1);
        let after = "";
        for (;;) {
            const rows = await sql `
        SELECT d.session_id, ARRAY(
          SELECT r.content FROM rph_document_revisions r
          WHERE r.session_id = d.session_id AND r.document_id = d.id AND r.seq >= (
            SELECT max(seq) FROM rph_document_revisions
            WHERE session_id = d.session_id AND document_id = d.id AND kind = 'base'
          ) ORDER BY r.seq
        ) AS revisions
        FROM rph_documents d JOIN rph_catalog_sessions c ON c.id = d.session_id
        WHERE d.kind = 'mux.lineage' AND d.key_value = 'header' AND d.scope_kind = 'session'
          AND d.retired_at IS NULL AND d.session_id <> ${id} AND d.session_id > ${after}
          AND EXISTS (
            SELECT 1 FROM rph_document_revisions b
            WHERE b.session_id = d.session_id AND b.document_id = d.id AND b.kind = 'base'
              AND b.content LIKE '%"ancestry"%' AND rph_lineage_terms(b.content) @> rph_lineage_terms(${encoded})
          )
        ORDER BY d.session_id LIMIT 32
      `;
            for (const { session_id, revisions: [base, ...tail] } of rows) {
                const header = MuxLineageDocToken.parse(tail.reduce((doc, delta) => apply(doc, JSON.parse(delta)), JSON.parse(base)));
                if (header.disposition !== "discarded" &&
                    (header.parentSessionId === id || header.ancestry.some(slice => slice.sessionId === id)))
                    throw new SessionHasLiveBranches();
                after = session_id;
            }
            if (rows.length < 32)
                return;
        }
    }
    async deleteSession(id) {
        const removed = await this.sql.begin(async (tx) => {
            const [session] = await tx `SELECT id FROM rph_catalog_sessions WHERE id = ${id} FOR UPDATE`;
            if (!session)
                return false;
            await this.assertDeletable(id, tx);
            await tx `
        INSERT INTO rph_catalog_retired_legacy (id)
        SELECT id FROM rph_catalog_sessions
        WHERE id = ${id} AND COALESCE((meta->>'legacy')::boolean, false) = true
        ON CONFLICT (id) DO NOTHING
      `;
            const deleted = await tx `DELETE FROM rph_catalog_sessions WHERE id = ${id} RETURNING id`;
            return deleted.length > 0;
        });
        if (removed) {
            await deletePostgresSessionData(this.sql, id);
            this.changed();
        }
        return removed;
    }
    async settings() {
        const [row] = await this.sql `
      SELECT settings FROM rph_catalog_config WHERE id = 1
    `;
        return row ? parseObj(row.settings) : {};
    }
    async updateSettings(settings) {
        const json = JSON.stringify(settings);
        await this.sql `
      INSERT INTO rph_catalog_config (id, settings)
      VALUES (1, (${json}::text)::jsonb)
      ON CONFLICT (id) DO UPDATE SET settings = EXCLUDED.settings
    `;
    }
    async hasMigrationImport(sourceKey) {
        const [row] = await this.sql `
      SELECT source_key FROM rph_pg_migration_import WHERE source_key = ${sourceKey}
    `;
        return Boolean(row);
    }
    async recordMigrationImport(sourceKey, sourcePath, summary) {
        const json = JSON.stringify(summary);
        await this.sql `
      INSERT INTO rph_pg_migration_import (source_key, source_path, imported_at, summary)
      VALUES (${sourceKey}, ${sourcePath}, ${Date.now()}, (${json}::text)::jsonb)
      ON CONFLICT (source_key) DO UPDATE SET
        source_path = EXCLUDED.source_path,
        imported_at = EXCLUDED.imported_at,
        summary = EXCLUDED.summary
    `;
    }
    async listMigrationImports() {
        const rows = await this.sql `
      SELECT source_key, source_path, imported_at, summary FROM rph_pg_migration_import ORDER BY imported_at DESC
    `;
        return rows.map(r => ({
            sourceKey: r.source_key,
            sourcePath: r.source_path,
            importedAt: Number(r.imported_at),
            summary: parseObj(r.summary),
        }));
    }
    async close() {
        if (this.#ownsPg)
            await this.pg.close();
    }
}
//# sourceMappingURL=index.js.map