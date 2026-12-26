// PLAN 2.1.1.10 (W1). First-class PostgreSQL implementation of Pi Durable's 15-method
// Storage contract (0 Pi patches) using pure-ESM porsager/postgres with per-session
// MVCC row locks (FOR UPDATE in commit, REPEATABLE READ READ ONLY in document).
import type { Context } from "@earendil-works/chord/context";
import { apply } from "@earendil-works/chord/delta";
import type { JsonValue } from "rp-harness/contracts";
import { acquireWorkerLease } from "./lease.ts";
import {
  StorageRequestError,
  type CommitResult,
  type ConversationId,
  type ConversationQuery,
  type ConversationRecord,
  type Cursor,
  type DocumentAddress,
  type DocumentId,
  type DocumentPoint,
  type DocumentQuery,
  type DocumentRecord,
  type EntryId,
  type EntryQuery,
  type EntryRecord,
  type Id,
  type JsonObject,
  type Page,
  type Seq,
  type Storage,
  type StorageWrite,
  type StoredDocument,
  type SubmissionId,
  type SubmissionQuery,
  type SubmissionRecord,
  type TaskId,
  type TaskQuery,
  type TaskRecord,
} from "@earendil-works/pi-durable";
import type { Sql } from "postgres";
import {
  claimOf,
  PgCommitState,
  PgPendingWrites,
  prepareDocumentActions,
  type DocumentAction,
  type PgExecutor,
} from "./commit.ts";
import {
  addressParts,
  buildPage,
  cursorAfterId,
  isCurrentOnly,
  parseJson,
  scanStart,
  scopeColumns,
} from "./rows.ts";
import { ensurePostgresDurableSchema } from "./schema.ts";

const isAliveAt = (record: DocumentRecord, at: DocumentPoint): boolean => {
  if (at === "current") return record.retiredAt === undefined;
  return record.createdAt <= at && (record.retiredAt === undefined || at < record.retiredAt);
};

export type OpenPostgresStorageOptions = {
  ownsPool?: boolean;
  /** Reserve one connection for the exclusive worker, never for passive reads. */
  workerLeasePool?: Sql;
};

export class PostgresStorage implements Storage {
  readonly sql: Sql;
  readonly sessionId: string;
  readonly #ownsPool: boolean;
  #lease?: Awaited<ReturnType<typeof acquireWorkerLease>>;
  #nextId: number;
  #closed = false;
  #closing?: Promise<void>;
  #admittedReads = 0;
  #readsDrained?: () => void;

  private constructor(sql: Sql, sessionId: string, nextId: number, ownsPool: boolean) {
    this.sql = sql;
    this.sessionId = sessionId;
    this.#nextId = nextId;
    this.#ownsPool = ownsPool;
  }

  static async open(
    sql: Sql,
    sessionId: string,
    options: OpenPostgresStorageOptions = {},
  ): Promise<PostgresStorage> {
    if (!sessionId) throw new Error("PostgresStorage requires a non-empty sessionId");
    const ownsPool = options.ownsPool ?? false;
    let lease: Awaited<ReturnType<typeof acquireWorkerLease>> | undefined;
    try {
      await ensurePostgresDurableSchema(sql);
      await sql`
        INSERT INTO rph_durable_metadata (session_id, next_id, next_seq)
        VALUES (${sessionId}, 2, 1)
        ON CONFLICT (session_id) DO NOTHING
      `;
      if (options.workerLeasePool) lease = await acquireWorkerLease(options.workerLeasePool, sessionId);
      const [meta] = await sql<{ next_id: string; next_seq: string }[]>`
        SELECT next_id, next_seq FROM rph_durable_metadata WHERE session_id = ${sessionId}
      `;
      if (!meta) throw new Error(`Durable PostgreSQL metadata is missing for session ${sessionId}`);
      const storage = new PostgresStorage(sql, sessionId, Number(meta.next_id), ownsPool);
      storage.#lease = lease;
      return storage;
    } catch (error) {
      await lease?.close();
      if (ownsPool) await sql.end({ timeout: 2 }).catch(() => {});
      throw error;
    }
  }

  async commit(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
    _context: Context,
  ): Promise<CommitResult> {
    this.#assertOpen();
    const seqs: Seq[] = [];
    let refused: { error: unknown } | undefined;
    let candidateNextId = this.#nextId;

    await this.sql.begin(async tx => {
      const [meta] = await tx<{ next_id: string; next_seq: string; worker_pid: number | null }[]>`
        SELECT next_id, next_seq, worker_pid FROM rph_durable_metadata
        WHERE session_id = ${this.sessionId}
        FOR UPDATE
      `;
      if (!meta) throw new Error(`Durable PostgreSQL metadata is missing for session ${this.sessionId}`);
      if (this.#lease && meta.worker_pid !== this.#lease.pid) throw new Error("session_worker_lease_lost");
      let nextSeq = Number(meta.next_seq);
      const state = await PgCommitState.read(tx, this.sessionId, batches);
      const pending = new PgPendingWrites(this.sessionId, this.#lease?.pid);

      for (const writes of batches) {
        const checked = await this.#checkBatch(tx, state, pending, writes);
        if (checked.kind === "refused") {
          refused = { error: checked.refused };
          break;
        }
        const seq = nextSeq++ as Seq;
        state.apply(writes, checked.actions, seq);
        pending.add(writes, checked.actions, seq, state);
        seqs.push(seq);
        candidateNextId = Math.max(candidateNextId, this.#candidateNextId(writes));
      }

      await pending.flush(tx);
      if (seqs.length > 0) {
        const nextId = Math.max(Number(meta.next_id), candidateNextId);
        await tx`
          UPDATE rph_durable_metadata
          SET next_id = ${nextId}, next_seq = ${nextSeq}
          WHERE session_id = ${this.sessionId}
        `;
      }
    });

    this.#nextId = Math.max(this.#nextId, candidateNextId);
    for (const [index, seq] of seqs.entries()) receive(index, seq);
    return refused === undefined
      ? { kind: "stored", stored: seqs.length }
      : { kind: "refused", stored: seqs.length, refused: refused.error };
  }

  async mintId<I extends Id<string>>(): Promise<I> {
    this.#assertOpen();
    if (!Number.isSafeInteger(this.#nextId)) throw new Error("ID space is exhausted");
    return (this.#nextId++) as I;
  }

  async conversation(id: ConversationId, _context: Context): Promise<ConversationRecord | undefined> {
    this.#assertOpen();
    return this.#readConversation(id);
  }

  async scanConversations(
    query: ConversationQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<ConversationRecord, Cursor>> {
    this.#assertOpen();
    const start = scanStart(query.order, cursor, "ascending");
    const clauses: string[] = ["session_id = $1"];
    const params: (string | number)[] = [this.sessionId];
    if (start.order === "ascending") {
      clauses.push(`id > $${params.length + 1}`);
      params.push(start.after ?? -1);
    } else {
      clauses.push(`id < $${params.length + 1}`);
      params.push(start.after ?? Number.MAX_SAFE_INTEGER);
    }
    if (query.ownerConversationId !== undefined) {
      clauses.push(`owner_conversation_id = $${params.length + 1}`);
      params.push(query.ownerConversationId);
    }
    if (query.ownerTaskId !== undefined) {
      clauses.push(`owner_task_id = $${params.length + 1}`);
      params.push(query.ownerTaskId);
    }
    params.push(limit + 1);
    const dir = start.order === "ascending" ? "ASC" : "DESC";
    const rows = await this.sql.unsafe<{ record: string }[]>(
      `SELECT record FROM rph_conversations WHERE ${clauses.join(" AND ")} ORDER BY id ${dir} LIMIT $${params.length}`,
      params,
    );
    return buildPage(rows.map(r => parseJson<ConversationRecord>(r.record)), limit, start.order);
  }

  entry(id: EntryId, context: Context): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
  entry(
    conversationId: ConversationId,
    id: EntryId,
    context: Context,
  ): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined>;
  entry(
    idOrConversationId: EntryId | ConversationId,
    idOrContext: EntryId | Context,
    context?: Context,
  ): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined> {
    return this.#admitRead(() => this.#readEntry(idOrConversationId, idOrContext, context));
  }

  findLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
    _context: Context,
  ): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
    return this.#admitRead(() => this.#readLatestHeadMarker(conversationId, atOrBeforeEntryId));
  }

  scanEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<EntryRecord, Cursor>> {
    return this.#admitRead(() => this.#readEntries(query, limit, cursor));
  }

  async task(id: TaskId, _context: Context): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined> {
    this.#assertOpen();
    const [row] = await this.sql<{ record: string }[]>`
      SELECT record FROM rph_tasks WHERE session_id = ${this.sessionId} AND id = ${id}
    `;
    return row ? parseJson(row.record) : undefined;
  }

  async scanTasks(
    query: TaskQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<TaskRecord<JsonValue, JsonValue, JsonValue>, Cursor>> {
    this.#assertOpen();
    const start = scanStart(query.order, cursor, "ascending");
    const clauses: string[] = ["session_id = $1"];
    const params: (string | number | boolean)[] = [this.sessionId];
    if (start.order === "ascending") {
      clauses.push(`id > $${params.length + 1}`);
      params.push(start.after ?? -1);
    } else {
      clauses.push(`id < $${params.length + 1}`);
      params.push(start.after ?? Number.MAX_SAFE_INTEGER);
    }
    if (query.conversationId !== undefined) {
      clauses.push(`conversation_id = $${params.length + 1}`);
      params.push(query.conversationId);
    }
    if (query.kind !== undefined) {
      clauses.push(`kind = $${params.length + 1}`);
      params.push(query.kind);
    }
    if (query.status !== undefined) {
      // Keep Pi's scheduler view until its abort hook drains. Public active
      // queries already see the terminal cancellation in that same commit.
      const status = `$${params.length + 1}`;
      clauses.push(query.status === "terminal"
        ? `(status = ${status} OR (status = 'cancelled' AND draining_status IS NULL))`
        : `(status = ${status} OR draining_status = ${status}${query.status === "pending" ? " OR status = 'queued'" : ""})`);
      params.push(query.status);
    }
    if (query.abortRequested !== undefined) {
      clauses.push(`abort_requested = $${params.length + 1}`);
      params.push(query.abortRequested);
    }
    if (query.background !== undefined) {
      clauses.push(`background = $${params.length + 1}`);
      params.push(query.background);
    }
    params.push(limit + 1);
    const dir = start.order === "ascending" ? "ASC" : "DESC";
    const rows = await this.sql.unsafe<{ record: string }[]>(
      `SELECT record FROM rph_tasks WHERE ${clauses.join(" AND ")} ORDER BY id ${dir} LIMIT $${params.length}`,
      params,
    );
    return buildPage(rows.map(r => parseJson<TaskRecord<JsonValue, JsonValue, JsonValue>>(r.record)), limit, start.order);
  }

  async submission(id: SubmissionId, _context: Context): Promise<SubmissionRecord | undefined> {
    this.#assertOpen();
    const [row] = await this.sql<{ record: string }[]>`
      SELECT record FROM rph_submissions WHERE session_id = ${this.sessionId} AND id = ${id}
    `;
    return row ? parseJson(row.record) : undefined;
  }

  async scanSubmissions(
    query: SubmissionQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<SubmissionRecord, Cursor>> {
    this.#assertOpen();
    const start = scanStart(query.order, cursor, "ascending");
    const clauses: string[] = ["session_id = $1"];
    const params: (string | number)[] = [this.sessionId];
    if (start.order === "ascending") {
      clauses.push(`id > $${params.length + 1}`);
      params.push(start.after ?? -1);
    } else {
      clauses.push(`id < $${params.length + 1}`);
      params.push(start.after ?? Number.MAX_SAFE_INTEGER);
    }
    if (query.conversationId !== undefined) {
      clauses.push(`conversation_id = $${params.length + 1}`);
      params.push(query.conversationId);
    }
    if (query.status !== undefined) {
      clauses.push(`status = $${params.length + 1}`);
      params.push(query.status);
    }
    params.push(limit + 1);
    const dir = start.order === "ascending" ? "ASC" : "DESC";
    const rows = await this.sql.unsafe<{ record: string }[]>(
      `SELECT record FROM rph_submissions WHERE ${clauses.join(" AND ")} ORDER BY id ${dir} LIMIT $${params.length}`,
      params,
    );
    return buildPage(rows.map(r => parseJson<SubmissionRecord>(r.record)), limit, start.order);
  }

  async submissionByRequest(
    conversationId: ConversationId,
    requestId: string,
    _context: Context,
  ): Promise<SubmissionRecord | undefined> {
    this.#assertOpen();
    const [row] = await this.sql<{ record: string }[]>`
      SELECT record FROM rph_submissions
      WHERE session_id = ${this.sessionId} AND conversation_id = ${conversationId} AND request_id = ${requestId}
      LIMIT 1
    `;
    return row ? parseJson(row.record) : undefined;
  }

  async findDocument(
    address: DocumentAddress,
    at: DocumentPoint,
    _context: Context,
  ): Promise<DocumentRecord | undefined> {
    this.#assertOpen();
    const parts = addressParts(address);
    const rows = at === "current"
      ? await this.sql<{ record: string }[]>`
          SELECT record FROM rph_documents
          WHERE session_id = ${this.sessionId}
            AND kind = ${parts.kind} AND scope_kind = ${parts.scopeKind}
            AND owner_id = ${parts.ownerId} AND family = ${parts.family} AND key_value = ${parts.keyValue}
            AND retired_at IS NULL
          ORDER BY created_at DESC LIMIT 1
        `
      : await this.sql<{ record: string }[]>`
          SELECT record FROM rph_documents
          WHERE session_id = ${this.sessionId}
            AND kind = ${parts.kind} AND scope_kind = ${parts.scopeKind}
            AND owner_id = ${parts.ownerId} AND family = ${parts.family} AND key_value = ${parts.keyValue}
            AND created_at <= ${at} AND (retired_at IS NULL OR retired_at > ${at})
          ORDER BY created_at DESC LIMIT 1
        `;
    return rows[0] ? parseJson(rows[0].record) : undefined;
  }

  async document(id: DocumentId, at: DocumentPoint, _context: Context): Promise<StoredDocument | undefined> {
    this.#assertOpen();
    return this.#admitRead(() =>
      this.sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", tx =>
        this.#materializeDocument(tx, id, at),
      ),
    );
  }

  async scanDocuments(
    query: DocumentQuery,
    limit: number,
    cursor: Cursor | undefined,
    _context: Context,
  ): Promise<Page<DocumentRecord, Cursor>> {
    this.#assertOpen();
    const scope = scopeColumns(query.scope);
    const clauses: string[] = ["session_id = $1", "scope_kind = $2", "owner_id = $3", "id > $4"];
    const params: (string | number)[] = [this.sessionId, scope.scopeKind, scope.ownerId, cursorAfterId(cursor) ?? -1];
    if (query.kind !== undefined) {
      clauses.push(`kind = $${params.length + 1}`);
      params.push(query.kind);
    }
    if (query.at === "current") {
      clauses.push("retired_at IS NULL");
    } else {
      clauses.push(`created_at <= $${params.length + 1}`);
      params.push(query.at);
      clauses.push(`(retired_at IS NULL OR retired_at > $${params.length + 1})`);
      params.push(query.at);
    }
    params.push(limit + 1);
    const rows = await this.sql.unsafe<{ record: string }[]>(
      `SELECT record FROM rph_documents WHERE ${clauses.join(" AND ")} ORDER BY id ASC LIMIT $${params.length}`,
      params,
    );
    return buildPage(rows.map(r => parseJson<DocumentRecord>(r.record)), limit);
  }

  close(_context: Context): Promise<void> {
    if (this.#closing === undefined) {
      this.#closed = true;
      this.#closing = this.#closeInternal();
    }
    return this.#closing;
  }

  async #closeInternal(): Promise<void> {
    if (this.#admittedReads > 0) {
      await new Promise<void>(resolve => { this.#readsDrained = resolve; });
    }
    try {
      await this.#lease?.close();
    } finally {
      if (this.#ownsPool) await this.sql.end({ timeout: 5 });
    }
  }

  async #admitRead<T>(read: () => Promise<T>): Promise<T> {
    this.#assertOpen();
    this.#admittedReads++;
    try {
      return await read();
    } finally {
      if (--this.#admittedReads === 0) this.#readsDrained?.();
    }
  }

  async #readConversation(id: number): Promise<ConversationRecord | undefined> {
    const [row] = await this.sql<{ record: string }[]>`
      SELECT record FROM rph_conversations WHERE session_id = ${this.sessionId} AND id = ${id}
    `;
    return row ? parseJson(row.record) : undefined;
  }

  async #readEntry(
    idOrConversationId: EntryId | ConversationId,
    idOrContext: EntryId | Context,
    context?: Context,
  ): Promise<{ readonly entry: EntryRecord; readonly commitSeq: Seq } | undefined> {
    const id = context === undefined
      ? (idOrConversationId as EntryId)
      : typeof idOrContext === "number"
        ? (idOrContext as EntryId)
        : undefined;
    if (id === undefined) throw new StorageRequestError("Storage.entry() requires an entry ID");
    let conversation: ConversationRecord | undefined;
    if (context !== undefined) {
      const conversationId = idOrConversationId as ConversationId;
      conversation = await this.#readConversation(conversationId);
      if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
    }
    const [row] = await this.sql<{ record: string; commit_seq: string }[]>`
      SELECT record, commit_seq FROM rph_entries WHERE session_id = ${this.sessionId} AND id = ${id}
    `;
    if (!row) return undefined;
    const entry = parseJson<EntryRecord>(row.record);
    if (conversation !== undefined) {
      let upperEntryId = Number.POSITIVE_INFINITY;
      while (conversation.id !== entry.conversationId) {
        if (conversation.parent === undefined) return undefined;
        upperEntryId = Math.min(upperEntryId, conversation.parent.at);
        conversation = (await this.#readConversation(conversation.parent.conversationId))!;
      }
      if (entry.id > upperEntryId) return undefined;
    }
    return { entry, commitSeq: Number(row.commit_seq) as Seq };
  }

  async #readLatestHeadMarker(
    conversationId: ConversationId,
    atOrBeforeEntryId: EntryId | undefined,
  ): Promise<(EntryRecord & { readonly head: EntryId }) | undefined> {
    let conversation = await this.#readConversation(conversationId);
    if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${conversationId}`);
    let upper: number | undefined = atOrBeforeEntryId;
    while (true) {
      const rows = upper === undefined
        ? await this.sql<{ record: string }[]>`
            SELECT record FROM rph_entries
            WHERE session_id = ${this.sessionId} AND conversation_id = ${conversation.id} AND head IS NOT NULL
            ORDER BY id DESC LIMIT 1
          `
        : await this.sql<{ record: string }[]>`
            SELECT record FROM rph_entries
            WHERE session_id = ${this.sessionId} AND conversation_id = ${conversation.id} AND head IS NOT NULL AND id <= ${upper}
            ORDER BY id DESC LIMIT 1
          `;
      if (rows[0]) return parseJson(rows[0].record);
      if (conversation.parent === undefined) return undefined;
      upper = upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
      conversation = (await this.#readConversation(conversation.parent.conversationId))!;
    }
  }

  async #readEntries(query: EntryQuery, limit: number, cursor: Cursor | undefined): Promise<Page<EntryRecord, Cursor>> {
    const { order, after } = scanStart(query.order, cursor, "descending");
    if (order === "ascending") return this.#readEntriesAscending(query, limit, after);
    let conversation = await this.#readConversation(query.conversationId);
    if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`);
    let upper: number | undefined = query.maxEntryId;
    if (after !== undefined) upper = Math.min(upper ?? Number.MAX_SAFE_INTEGER, after - 1);
    const values: EntryRecord[] = [];
    while (true) {
      const clauses = ["session_id = $1", "conversation_id = $2"];
      const params: (string | number)[] = [this.sessionId, conversation.id];
      if (query.minEntryId !== undefined) {
        clauses.push(`id >= $${params.length + 1}`);
        params.push(query.minEntryId);
      }
      if (upper !== undefined) {
        clauses.push(`id <= $${params.length + 1}`);
        params.push(upper);
      }
      params.push(limit + 1 - values.length);
      const rows = await this.sql.unsafe<{ record: string }[]>(
        `SELECT record FROM rph_entries WHERE ${clauses.join(" AND ")} ORDER BY id DESC LIMIT $${params.length}`,
        params,
      );
      values.push(...rows.map(r => parseJson<EntryRecord>(r.record)));
      if (values.length > limit || conversation.parent === undefined) break;
      upper = upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
      if (query.minEntryId !== undefined && upper < query.minEntryId) break;
      conversation = (await this.#readConversation(conversation.parent.conversationId))!;
    }
    return buildPage(values, limit, "descending");
  }

  async #readEntriesAscending(
    query: EntryQuery,
    limit: number,
    after: number | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    const segments: { conversationId: number; upper: number | undefined }[] = [];
    let conversation = await this.#readConversation(query.conversationId);
    if (conversation === undefined) throw new StorageRequestError(`Unknown conversation: ${query.conversationId}`);
    let upper: number | undefined = query.maxEntryId;
    while (true) {
      segments.push({ conversationId: conversation.id, upper });
      if (conversation.parent === undefined) break;
      upper = upper === undefined ? conversation.parent.at : Math.min(upper, conversation.parent.at);
      if (query.minEntryId !== undefined && upper < query.minEntryId) break;
      conversation = (await this.#readConversation(conversation.parent.conversationId))!;
    }
    let lower: number | undefined = query.minEntryId;
    if (after !== undefined) lower = Math.max(lower ?? after + 1, after + 1);
    const values: EntryRecord[] = [];
    for (const segment of segments.reverse()) {
      const clauses = ["session_id = $1", "conversation_id = $2"];
      const params: (string | number)[] = [this.sessionId, segment.conversationId];
      if (lower !== undefined) {
        clauses.push(`id >= $${params.length + 1}`);
        params.push(lower);
      }
      if (segment.upper !== undefined) {
        clauses.push(`id <= $${params.length + 1}`);
        params.push(segment.upper);
      }
      params.push(limit + 1 - values.length);
      const rows = await this.sql.unsafe<{ record: string }[]>(
        `SELECT record FROM rph_entries WHERE ${clauses.join(" AND ")} ORDER BY id ASC LIMIT $${params.length}`,
        params,
      );
      values.push(...rows.map(r => parseJson<EntryRecord>(r.record)));
      if (values.length > limit) break;
    }
    return buildPage(values, limit, "ascending");
  }

  async #checkBatch(
    tx: PgExecutor,
    state: PgCommitState,
    pending: PgPendingWrites,
    writes: readonly StorageWrite[],
  ): Promise<{ kind: "checked"; actions: Map<DocumentId, DocumentAction> } | { kind: "refused"; refused: unknown }> {
    let actions: Map<DocumentId, DocumentAction>;
    try {
      actions = prepareDocumentActions(writes);
      state.check(writes, actions);
    } catch (error) {
      return { kind: "refused", refused: error };
    }
    if (![...actions.values()].some(a => a.copy !== undefined)) {
      return { kind: "checked", actions };
    }
    await pending.flush(tx);
    try {
      await this.#resolveCopies(tx, actions);
    } catch (error) {
      if ((error as { name?: string })?.name === "PostgresError") throw error;
      return { kind: "refused", refused: error };
    }
    return { kind: "checked", actions };
  }

  async #materializeDocument(tx: PgExecutor, id: DocumentId, at: DocumentPoint): Promise<StoredDocument | undefined> {
    const [row] = await tx<{ record: string }[]>`
      SELECT record FROM rph_documents WHERE session_id = ${this.sessionId} AND id = ${id}
    `;
    if (!row) return undefined;
    const record = parseJson<DocumentRecord>(row.record);
    if (at !== "current" && isCurrentOnly(record)) {
      throw new StorageRequestError(`Document ${id} does not retain historical content`);
    }
    if (!isAliveAt(record, at)) return undefined;
    const upper = at === "current" ? Number.MAX_SAFE_INTEGER : at;
    const [base] = await tx<{ seq: string; kind: string; version: number; content: string }[]>`
      SELECT seq, kind, version, content FROM rph_document_revisions
      WHERE session_id = ${this.sessionId} AND document_id = ${id} AND kind = 'base' AND seq <= ${upper}
      ORDER BY seq DESC LIMIT 1
    `;
    if (!base) throw new Error(`Document ${id} is missing a required base`);
    let value = parseJson<JsonObject>(base.content);
    const tail = await tx<{ seq: string; kind: string; version: number; content: string }[]>`
      SELECT seq, kind, version, content FROM rph_document_revisions
      WHERE session_id = ${this.sessionId} AND document_id = ${id} AND seq > ${Number(base.seq)} AND seq <= ${upper}
      ORDER BY seq ASC
    `;
    for (const rev of tail) {
      if (rev.kind !== "delta" || Number(rev.version) !== Number(base.version)) {
        throw new Error(`Document ${id} crosses a stored version boundary without a base`);
      }
      value = apply(value as unknown as import("@earendil-works/chord/json").JsonValue, parseJson(rev.content)) as unknown as JsonObject;
    }
    return { record, version: Number(base.version), value, deltasSinceBase: tail.length };
  }

  async #resolveCopies(tx: PgExecutor, actions: Map<DocumentId, DocumentAction>): Promise<void> {
    for (const [id, action] of actions) {
      if (action.copy === undefined) continue;
      try {
        const stored = await this.#materializeDocument(tx, action.copy.id, action.copy.at);
        if (!stored) throw new Error(`Fork source document ${action.copy.id} cannot be read`);
        const create = action.create!;
        if (
          stored.record.scope.kind !== "conversation" ||
          create.scope.kind !== "conversation" ||
          stored.record.kind !== create.kind ||
          stored.record.key !== create.key ||
          stored.record.history !== create.history ||
          stored.record.fork !== create.fork
        ) {
          throw new Error(`Fork source document ${action.copy.id} does not match the copied record`);
        }
        action.content = { kind: "base", version: stored.version, value: stored.value };
      } catch (error) {
        if ((error as { name?: string })?.name === "PostgresError") throw error;
        throw new Error(`Document copy ${id} was rejected`, { cause: error });
      }
    }
  }

  #candidateNextId(writes: readonly StorageWrite[]): number {
    let nextId = this.#nextId;
    for (const write of writes) {
      const id = claimOf(write)?.id;
      if (id !== undefined) nextId = Math.max(nextId, id + 1);
    }
    return nextId;
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error("PostgresStorage is closed");
  }
}

export function openPostgresStorage(
  sql: Sql,
  sessionId: string,
  options?: OpenPostgresStorageOptions,
): Promise<PostgresStorage> {
  return PostgresStorage.open(sql, sessionId, options);
}
