// PLAN 2.1.1.10 (W1). Multi-tenant PostgreSQL schema for Pi Durable Storage.
// Every table is partitioned by session_id so independent sessions commit with
// per-session MVCC row locks and zero cross-session lock or actor contention.
import type { Sql } from "postgres";

const SCHEMA_LOCK_KEY = 7241091;

const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS rph_durable_metadata (
    session_id TEXT PRIMARY KEY,
    next_id BIGINT NOT NULL DEFAULT 2,
    next_seq BIGINT NOT NULL DEFAULT 1
  )`,
  `CREATE TABLE IF NOT EXISTS rph_record_ids (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    record_type TEXT NOT NULL CHECK (record_type IN ('conversation', 'entry', 'task', 'submission', 'document')),
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS rph_conversations (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    owner_conversation_id BIGINT,
    owner_task_id BIGINT,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS rph_conversations_by_owner_conv ON rph_conversations (session_id, owner_conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS rph_conversations_by_owner_task ON rph_conversations (session_id, owner_task_id, id)`,
  `CREATE TABLE IF NOT EXISTS rph_entries (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    head BIGINT,
    commit_seq BIGINT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS rph_entries_by_conv ON rph_entries (session_id, conversation_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS rph_entry_heads_by_conv ON rph_entries (session_id, conversation_id, id DESC) WHERE head IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS rph_tasks (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    abort_requested BOOLEAN NOT NULL,
    background BOOLEAN NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_constraint
        WHERE conrelid = 'rph_tasks'::regclass AND conname = 'rph_tasks_status_v2') THEN
      ALTER TABLE rph_durable_metadata ADD COLUMN IF NOT EXISTS worker_pid INTEGER;
      ALTER TABLE rph_tasks
        ADD COLUMN IF NOT EXISTS finished_at BIGINT,
        ADD COLUMN IF NOT EXISTS error_code TEXT,
        ADD COLUMN IF NOT EXISTS worker_lease INTEGER,
        ADD COLUMN IF NOT EXISTS draining_status TEXT,
        DROP CONSTRAINT IF EXISTS rph_tasks_status_check,
        ADD CONSTRAINT rph_tasks_status_v2 CHECK (status IN
          ('queued', 'pending', 'running', 'waiting', 'sleeping', 'completing', 'terminal', 'cancelled'));
    END IF;
  END $$`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_to_sweep ON rph_tasks (session_id, id)
    WHERE status NOT IN ('terminal', 'cancelled') OR draining_status IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_draining ON rph_tasks (session_id, draining_status, id)
    WHERE draining_status IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_by_status ON rph_tasks (session_id, status, id)`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_by_conv ON rph_tasks (session_id, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_by_kind ON rph_tasks (session_id, kind, id)`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_by_abort ON rph_tasks (session_id, abort_requested, id)`,
  `CREATE INDEX IF NOT EXISTS rph_tasks_by_bg ON rph_tasks (session_id, background, id)`,
  `CREATE TABLE IF NOT EXISTS rph_submissions (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    conversation_id BIGINT NOT NULL,
    request_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'placed', 'done', 'unanswered')),
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS rph_submissions_by_req ON rph_submissions (session_id, conversation_id, request_id)`,
  `CREATE INDEX IF NOT EXISTS rph_submissions_by_conv ON rph_submissions (session_id, conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS rph_submissions_by_status ON rph_submissions (session_id, status, id)`,
  `CREATE TABLE IF NOT EXISTS rph_documents (
    session_id TEXT NOT NULL,
    id BIGINT NOT NULL,
    kind TEXT NOT NULL,
    family SMALLINT NOT NULL CHECK (family IN (0, 1)),
    key_value TEXT NOT NULL,
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('session', 'conversation', 'task')),
    owner_id BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    retired_at BIGINT,
    record TEXT NOT NULL,
    PRIMARY KEY (session_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS rph_documents_by_addr
    ON rph_documents (session_id, kind, scope_kind, owner_id, family, key_value, created_at DESC, retired_at)`,
  `CREATE INDEX IF NOT EXISTS rph_documents_by_scope ON rph_documents (session_id, scope_kind, owner_id, id)`,
  `CREATE INDEX IF NOT EXISTS rph_documents_by_scope_kind ON rph_documents (session_id, scope_kind, owner_id, kind, id)`,
  `CREATE TABLE IF NOT EXISTS rph_document_revisions (
    session_id TEXT NOT NULL,
    document_id BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('base', 'delta')),
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (session_id, document_id, seq)
  )`,
  `CREATE INDEX IF NOT EXISTS rph_doc_revs_by_kind ON rph_document_revisions (session_id, document_id, kind, seq DESC)`,
];

const ensuredPools = new WeakSet<object>();

export async function ensurePostgresDurableSchema(sql: Sql): Promise<void> {
  if (ensuredPools.has(sql)) return;
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(${SCHEMA_LOCK_KEY})`;
    for (const ddl of DDL_STATEMENTS) {
      await tx.unsafe(ddl);
    }
  });
  ensuredPools.add(sql);
}

export async function deletePostgresSessionData(sql: Sql, sessionId: string): Promise<void> {
  await sql.begin(async tx => {
    await tx`DELETE FROM rph_document_revisions WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_documents WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_submissions WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_tasks WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_entries WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_conversations WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_record_ids WHERE session_id = ${sessionId}`;
    await tx`DELETE FROM rph_durable_metadata WHERE session_id = ${sessionId}`;
  });
}
