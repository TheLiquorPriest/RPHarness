// PLAN 2.1.1.10 (W1). Multi-batch commit validation and batched PostgreSQL writes for
// Pi Durable Storage, mirroring Pi Durable's exact ID, document-incarnation and copy semantics.
import type {
  DocumentContent,
  DocumentCopySource,
  DocumentCreate,
  DocumentId,
  DocumentRecord,
  Seq,
  StorageWrite,
} from "@earendil-works/pi-durable";
import type { Cancellation } from "../../core/actors/cancellation.ts";
import type { Sql, TransactionSql } from "postgres";
import { addressColumnsKey, addressKey, addressParts, encodeJson, isCurrentOnly, parseJson } from "./rows.ts";

export type PgExecutor = Sql | TransactionSql;
export type RecordTable = "conversation" | "entry" | "task" | "submission" | "document";

export type DocumentAction = {
  create?: DocumentCreate;
  content?: DocumentContent;
  copy?: DocumentCopySource;
  retire: boolean;
};

export function claimOf(write: StorageWrite): { id: number; table: RecordTable } | undefined {
  switch (write.type) {
    case "conversation":
    case "entry":
    case "task":
    case "submission":
      return { id: write.value.id, table: write.type };
    case "document.create":
    case "document.copy":
      return { id: write.record.id, table: "document" };
    case "document.change":
    case "document.retire":
      return undefined;
  }
}

export function prepareDocumentActions(writes: readonly StorageWrite[]): Map<DocumentId, DocumentAction> {
  const actions = new Map<DocumentId, DocumentAction>();
  for (const write of writes) {
    if (
      write.type !== "document.create" &&
      write.type !== "document.copy" &&
      write.type !== "document.change" &&
      write.type !== "document.retire"
    ) continue;
    const id = (write.type === "document.create" || write.type === "document.copy" ? write.record.id : write.id) as DocumentId;
    let action = actions.get(id);
    if (!action) {
      action = { retire: false };
      actions.set(id, action);
    }
    switch (write.type) {
      case "document.create":
        if (action.create !== undefined || action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.create = write.record;
        action.content = write.content;
        break;
      case "document.copy":
        if (action.create !== undefined || action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.create = write.record;
        action.copy = write.source;
        break;
      case "document.change":
        if (action.content !== undefined || action.copy !== undefined) {
          throw new Error(`Document ${id} has more than one content command`);
        }
        action.content = write.content;
        break;
      case "document.retire":
        if (action.retire) throw new Error(`Document ${id} is retired more than once`);
        action.retire = true;
        break;
    }
  }
  return actions;
}

export class PgCommitState {
  #recordIds: Map<number, RecordTable>;
  #documents: Map<number, DocumentRecord>;
  #versions: Map<number, number>;
  #current: Map<string, number | undefined>;

  constructor(
    recordIds: Map<number, RecordTable>,
    documents: Map<number, DocumentRecord>,
    versions: Map<number, number>,
    current: Map<string, number | undefined>,
  ) {
    this.#recordIds = recordIds;
    this.#documents = documents;
    this.#versions = versions;
    this.#current = current;
  }

  static async read(
    tx: PgExecutor,
    sessionId: string,
    batches: readonly (readonly StorageWrite[])[],
  ): Promise<PgCommitState> {
    const ids = new Set<number>();
    const documentIds = new Set<number>();
    const deltaIds = new Set<number>();
    const addresses = new Map<string, ReturnType<typeof addressParts>>();

    for (const writes of batches) {
      for (const write of writes) {
        const claim = claimOf(write);
        if (claim !== undefined) ids.add(claim.id);
        switch (write.type) {
          case "document.create":
          case "document.copy":
            documentIds.add(write.record.id);
            addresses.set(addressKey(write.record), addressParts(write.record));
            break;
          case "document.change":
            documentIds.add(write.id);
            if (write.content.kind === "delta") deltaIds.add(write.id);
            break;
          case "document.retire":
            documentIds.add(write.id);
            break;
          default:
            break;
        }
      }
    }

    const recordIds = new Map<number, RecordTable>();
    if (ids.size > 0) {
      const idList = [...ids];
      const rows = await tx<{ id: string; record_type: RecordTable }[]>`
        SELECT id, record_type FROM rph_record_ids
        WHERE session_id = ${sessionId} AND id = ANY(${idList}::bigint[])
      `;
      for (const row of rows) recordIds.set(Number(row.id), row.record_type);
    }

    const documents = new Map<number, DocumentRecord>();
    if (documentIds.size > 0) {
      const docList = [...documentIds];
      const rows = await tx<{ record: string }[]>`
        SELECT record FROM rph_documents
        WHERE session_id = ${sessionId} AND id = ANY(${docList}::bigint[])
      `;
      for (const row of rows) {
        const record = parseJson<DocumentRecord>(row.record);
        documents.set(record.id, record);
      }
    }

    const versions = new Map<number, number>();
    if (deltaIds.size > 0) {
      const deltaList = [...deltaIds];
      const rows = await tx<{ document_id: string; version: number | null }[]>`
        SELECT DISTINCT ON (document_id) document_id, version
        FROM rph_document_revisions
        WHERE session_id = ${sessionId} AND document_id = ANY(${deltaList}::bigint[])
        ORDER BY document_id, seq DESC
      `;
      for (const row of rows) {
        if (row.version !== null) versions.set(Number(row.document_id), Number(row.version));
      }
    }

    const current = new Map<string, number | undefined>();
    for (const key of addresses.keys()) current.set(key, undefined);
    if (addresses.size > 0) {
      const parts = [...addresses.values()];
      const kinds = parts.map(p => p.kind);
      const scopeKinds = parts.map(p => p.scopeKind);
      const ownerIds = parts.map(p => p.ownerId);
      const families = parts.map(p => p.family);
      const keyValues = parts.map(p => p.keyValue);
      const rows = await tx<{
        id: string;
        kind: string;
        scope_kind: string;
        owner_id: string;
        family: number;
        key_value: string;
      }[]>`
        SELECT d.id, d.kind, d.scope_kind, d.owner_id, d.family, d.key_value
        FROM unnest(
          ${kinds}::text[],
          ${scopeKinds}::text[],
          ${ownerIds}::bigint[],
          ${families}::smallint[],
          ${keyValues}::text[]
        ) AS a(kind, scope_kind, owner_id, family, key_value)
        JOIN rph_documents AS d
          ON d.session_id = ${sessionId}
          AND d.kind = a.kind
          AND d.scope_kind = a.scope_kind
          AND d.owner_id = a.owner_id
          AND d.family = a.family
          AND d.key_value = a.key_value
        WHERE d.retired_at IS NULL
      `;
      for (const row of rows) {
        current.set(
          addressColumnsKey(row.kind, row.scope_kind, Number(row.owner_id), Number(row.family), row.key_value),
          Number(row.id),
        );
      }
    }

    return new PgCommitState(recordIds, documents, versions, current);
  }

  check(writes: readonly StorageWrite[], actions: Map<DocumentId, DocumentAction>): void {
    this.#checkIds(writes);
    this.#checkDocuments(actions);
  }

  apply(writes: readonly StorageWrite[], actions: Map<DocumentId, DocumentAction>, seq: Seq): void {
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim !== undefined) this.#recordIds.set(claim.id, claim.table);
    }
    for (const [id, action] of actions) {
      if (action.create !== undefined) {
        const record: DocumentRecord = {
          ...action.create,
          createdAt: seq,
          ...(action.retire ? { retiredAt: seq } : {}),
        };
        this.#documents.set(id, record);
        if (!action.retire) this.#current.set(addressKey(record), id);
      } else if (action.retire) {
        const prev = this.#documents.get(id)!;
        const record: DocumentRecord = { ...prev, retiredAt: seq };
        this.#documents.set(id, record);
        const key = addressKey(record);
        if (this.#current.get(key) === id) this.#current.set(key, undefined);
      }
      if (action.content !== undefined) this.#versions.set(id, action.content.version);
    }
  }

  document(id: DocumentId): DocumentRecord | undefined {
    return this.#documents.get(id);
  }

  #checkIds(writes: readonly StorageWrite[]): void {
    const claimed = new Map<number, RecordTable>();
    for (const write of writes) {
      const claim = claimOf(write);
      if (claim === undefined) continue;
      const { id, table } = claim;
      const existing = this.#recordIds.get(id);
      const earlier = claimed.get(id);
      if (table === "conversation" || table === "entry" || table === "document") {
        if (existing !== undefined) throw new Error(`ID ${id} already belongs to ${existing}`);
        if (earlier !== undefined) throw new Error(`ID ${id} is written more than once`);
      } else {
        if (existing !== undefined && existing !== table) throw new Error(`ID ${id} already belongs to ${existing}`);
        if (earlier !== undefined && earlier !== table) throw new Error(`ID ${id} is written as two record types`);
      }
      claimed.set(id, table);
    }
  }

  #checkDocuments(actions: Map<DocumentId, DocumentAction>): void {
    const liveCounts = new Map<string, number>();
    for (const [id, action] of actions) {
      if (action.copy !== undefined && actions.has(action.copy.id)) {
        throw new Error(`Document copy ${id} source is changed in the copy batch`);
      }
      const existing = this.#documents.get(id);
      if (action.create === undefined && existing === undefined) throw new Error(`Unknown document: ${id}`);
      if (action.create !== undefined && existing !== undefined) throw new Error(`Document ${id} already exists`);
      if (existing?.retiredAt !== undefined) throw new Error(`Document ${id} is retired`);
      if (action.content?.kind === "delta") {
        const previous = this.#versions.get(id);
        if (previous === undefined) throw new Error(`Document ${id} delta has no base`);
        if (previous !== action.content.version) throw new Error(`Document ${id} version transition requires a base`);
      }
      if (action.create === undefined && !action.retire) continue;
      const key = addressKey(action.create ?? existing!);
      let live = liveCounts.get(key);
      if (live === undefined) live = this.#current.get(key) === undefined ? 0 : 1;
      if (action.retire && existing !== undefined) live--;
      if (action.create !== undefined && !action.retire) live++;
      liveCounts.set(key, live);
    }
    for (const live of liveCounts.values()) {
      if (live > 1) throw new Error("Document address already has a current incarnation");
    }
  }
}

type RecordIdRow = { session_id: string; id: number; record_type: RecordTable };
type ConvRow = { session_id: string; id: number; owner_conversation_id: number | null; owner_task_id: number | null; record: string };
type EntryRow = { session_id: string; id: number; conversation_id: number; head: number | null; commit_seq: number; record: string };
type TaskRow = { session_id: string; id: number; conversation_id: number; kind: string; status: string; abort_requested: boolean; worker_lease: number | null; background: boolean; record: string };
type SubRow = { session_id: string; id: number; conversation_id: number; request_id: string | null; status: string; record: string };
type DocRow = { session_id: string; id: number; kind: string; family: number; key_value: string; scope_kind: string; owner_id: number; created_at: number; retired_at: number | null; record: string };
type RevRow = { session_id: string; document_id: number; seq: number; kind: string; version: number; content: string };

const CHUNK = 500;

export class PgPendingWrites {
  readonly #sessionId: string;
  #recordIds = new Map<number, RecordIdRow>();
  #conversations: ConvRow[] = [];
  #entries: EntryRow[] = [];
  readonly #workerPid?: number;
  #tasks = new Map<number, TaskRow>();
  #cancellations: Cancellation[] = [];
  #submissions = new Map<number, SubRow>();
  #documents = new Map<number, DocRow>();
  #cleared = new Set<number>();
  #revisions = new Map<number, RevRow[]>();

  constructor(sessionId: string, workerPid?: number) {
    this.#sessionId = sessionId;
    this.#workerPid = workerPid;
  }

  add(writes: readonly StorageWrite[], actions: Map<DocumentId, DocumentAction>, seq: Seq, state: PgCommitState): void {
    for (const write of writes) this.#addWrite(write, seq);
    for (const [id, action] of actions) this.#addDocument(id, action, seq, state.document(id)!);
  }

  #addWrite(write: StorageWrite, seq: Seq): void {
    const claim = claimOf(write);
    if (claim !== undefined) {
      this.#recordIds.set(claim.id, { session_id: this.#sessionId, id: claim.id, record_type: claim.table });
    }
    switch (write.type) {
      case "conversation":
        this.#conversations.push({
          session_id: this.#sessionId,
          id: write.value.id,
          owner_conversation_id: write.value.owner?.conversationId ?? null,
          owner_task_id: write.value.owner?.taskId ?? null,
          record: encodeJson(write.value),
        });
        break;
      case "entry":
        this.#entries.push({
          session_id: this.#sessionId,
          id: write.value.id,
          conversation_id: write.value.conversationId,
          head: write.value.head ?? null,
          commit_seq: seq,
          record: encodeJson(write.value),
        });
        break;
      case "task":
        this.#tasks.set(write.value.id, {
          session_id: this.#sessionId,
          id: write.value.id,
          conversation_id: write.value.conversationId,
          kind: write.value.kind,
          status: write.value.state.status,
          abort_requested: Boolean(write.value.abortRequested),
          worker_lease: write.value.state.status === "terminal" ? null : this.#workerPid ?? null,
          background: Boolean(write.value.background),
          record: encodeJson(write.value),
        });
        break;
      case "submission":
        this.#submissions.set(write.value.id, {
          session_id: this.#sessionId,
          id: write.value.id,
          conversation_id: write.value.conversationId,
          request_id: write.value.requestId ?? null,
          status: write.value.status,
          record: encodeJson(write.value),
        });
        break;
      default:
        break;
    }
  }

  #addDocument(id: DocumentId, action: DocumentAction, seq: Seq, record: DocumentRecord): void {
    if (action.create !== undefined || action.retire) {
      const parts = addressParts(record);
      this.#documents.set(id, {
        session_id: this.#sessionId,
        id: record.id,
        kind: parts.kind,
        family: parts.family,
        key_value: parts.keyValue,
        scope_kind: parts.scopeKind,
        owner_id: parts.ownerId,
        created_at: record.createdAt,
        retired_at: record.retiredAt ?? null,
        record: encodeJson(record),
      });
    }
    const content = action.content;
    if (content !== undefined) {
      if (record.kind === "rph.task-cancellation" && record.scope.kind === "session") {
        if (content.kind !== "base") throw new Error("cancellation_checkpoint_required");
        const receipt = content.value as Cancellation;
        if (receipt.taskIds.some(id => !this.#tasks.get(id)?.abort_requested)) throw new Error("cancellation_mark_missing");
        this.#cancellations.push(receipt);
      }
      if (content.kind === "base" && isCurrentOnly(record)) this.#clear(id);
      const encoded = content.kind === "base" ? encodeJson(content.value) : encodeJson(content.ops);
      let list = this.#revisions.get(id);
      if (!list) {
        list = [];
        this.#revisions.set(id, list);
      }
      list.push({
        session_id: this.#sessionId,
        document_id: id,
        seq,
        kind: content.kind,
        version: content.version,
        content: encoded,
      });
    }
    if (action.retire && isCurrentOnly(record)) this.#clear(id);
  }

  #clear(id: number): void {
    this.#cleared.add(id);
    this.#revisions.delete(id);
  }

  async flush(tx: PgExecutor): Promise<void> {
    const recRows = [...this.#recordIds.values()];
    for (let i = 0; i < recRows.length; i += CHUNK) {
      const slice = recRows.slice(i, i + CHUNK);
      await tx`INSERT INTO rph_record_ids ${tx(slice, "session_id", "id", "record_type")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    for (let i = 0; i < this.#conversations.length; i += CHUNK) {
      const slice = this.#conversations.slice(i, i + CHUNK);
      await tx`INSERT INTO rph_conversations ${tx(slice, "session_id", "id", "owner_conversation_id", "owner_task_id", "record")}`;
    }
    for (let i = 0; i < this.#entries.length; i += CHUNK) {
      const slice = this.#entries.slice(i, i + CHUNK);
      await tx`INSERT INTO rph_entries ${tx(slice, "session_id", "id", "conversation_id", "head", "commit_seq", "record")}`;
    }
    // All selected tasks were already committed when Pi scanned them. Apply
    // each receipt before coalesced writes, including a terminal abort hook
    // in the same batch. Later Pi checkpoints cannot resurrect the SQL row.
    for (const { taskIds, finishedAt, reason } of this.#cancellations) {
      await tx`
        UPDATE rph_tasks SET status = 'cancelled', finished_at = ${finishedAt}, error_code = ${reason},
          worker_lease = NULL, abort_requested = true
        WHERE session_id = ${this.#sessionId} AND id = ANY(${taskIds}::bigint[])
          AND status NOT IN ('terminal', 'cancelled')
      `;
    }
    const taskRows = [...this.#tasks.values()];
    for (let i = 0; i < taskRows.length; i += CHUNK) {
      const slice = taskRows.slice(i, i + CHUNK);
      await tx`
        INSERT INTO rph_tasks ${tx(slice, "session_id", "id", "conversation_id", "kind", "status", "abort_requested", "worker_lease", "background", "record")}
        ON CONFLICT (session_id, id) DO UPDATE SET
          conversation_id = EXCLUDED.conversation_id,
          kind = EXCLUDED.kind,
          status = CASE WHEN rph_tasks.status = 'cancelled' THEN 'cancelled' ELSE EXCLUDED.status END,
          worker_lease = CASE WHEN rph_tasks.status = 'cancelled' THEN NULL ELSE EXCLUDED.worker_lease END,
          draining_status = CASE WHEN rph_tasks.status = 'cancelled' THEN NULLIF(EXCLUDED.status, 'terminal') END,
          abort_requested = EXCLUDED.abort_requested,
          background = EXCLUDED.background,
          record = EXCLUDED.record
      `;
    }
    const subRows = [...this.#submissions.values()];
    for (let i = 0; i < subRows.length; i += CHUNK) {
      const slice = subRows.slice(i, i + CHUNK);
      await tx`
        INSERT INTO rph_submissions ${tx(slice, "session_id", "id", "conversation_id", "request_id", "status", "record")}
        ON CONFLICT (session_id, id) DO UPDATE SET
          conversation_id = EXCLUDED.conversation_id,
          request_id = EXCLUDED.request_id,
          status = EXCLUDED.status,
          record = EXCLUDED.record
      `;
    }
    const docRows = [...this.#documents.values()];
    for (let i = 0; i < docRows.length; i += CHUNK) {
      const slice = docRows.slice(i, i + CHUNK);
      await tx`
        INSERT INTO rph_documents ${tx(slice, "session_id", "id", "kind", "family", "key_value", "scope_kind", "owner_id", "created_at", "retired_at", "record")}
        ON CONFLICT (session_id, id) DO UPDATE SET
          retired_at = EXCLUDED.retired_at,
          record = EXCLUDED.record
      `;
    }
    if (this.#cleared.size > 0) {
      const clearedIds = [...this.#cleared];
      await tx`
        DELETE FROM rph_document_revisions
        WHERE session_id = ${this.#sessionId} AND document_id = ANY(${clearedIds}::bigint[])
      `;
    }
    const revRows = [...this.#revisions.values()].flat();
    for (let i = 0; i < revRows.length; i += CHUNK) {
      const slice = revRows.slice(i, i + CHUNK);
      await tx`INSERT INTO rph_document_revisions ${tx(slice, "session_id", "document_id", "seq", "kind", "version", "content")}`;
    }

    this.#recordIds.clear();
    this.#conversations.length = 0;
    this.#entries.length = 0;
    this.#tasks.clear();
    this.#cancellations.length = 0;
    this.#submissions.clear();
    this.#documents.clear();
    this.#cleared.clear();
    this.#revisions.clear();
  }
}
