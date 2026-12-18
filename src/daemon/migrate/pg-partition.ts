// PLAN 2.1.1.10 (W1). Pure in-memory SQLite seat reader, legacy v4->v3 sanitizer, and
// isolated per-session_id PostgreSQL partition importer (zero mutations to source SQLite).
import { apply } from "@earendil-works/chord/delta";
import type { JsonValue as ChordJsonValue } from "@earendil-works/chord/json";
import type { SqliteExecutor } from "@earendil-works/chord/sqlite";
import type {
  ConversationRecord,
  DocumentRecord,
  EntryRecord,
  JsonObject,
  TaskRecord,
} from "@earendil-works/pi-durable";
import type { JsonValue, LegacySessionCandidate } from "rp-harness/contracts";
import type { Sql } from "postgres";
import { autoTitleFromText, isRawMachineTitle, previewFromEntry } from "../../context/window/zoom.ts";

const obsoleteCheckpointKeys = ["gated", "retryNow", "deferredStartedAt", "deferredDeadline", "pollIntervalMs", "immediate"];
const LEGACY_TASK_KINDS = new Set(["rph.said", "rph.helper", "rph.end", "rph.job", "rph.work", "rph.kept"]);
const CHUNK = 400;

export type SqliteTableDump = {
  nextId: number;
  nextSeq: number;
  recordIds: Array<{ id: number; record_type: string }>;
  conversations: Array<{ id: number; owner_conversation_id: number | null; owner_task_id: number | null; record: string }>;
  entries: Array<{ id: number; conversation_id: number; head: number | null; commit_seq: number; record: string }>;
  tasks: Array<{ id: number; conversation_id: number; kind: string; status: string; abort_requested: number; background: number; record: string }>;
  submissions: Array<{ id: number; conversation_id: number; request_id: string | null; status: string; record: string }>;
  documents: Array<{ id: number; kind: string; family: number; key_value: string; scope_kind: string; owner_id: number; created_at: number; retired_at: number | null; record: string }>;
  revisions: Array<{ document_id: number; seq: number; kind: string; version: number; content: string }>;
};

function downgradeTask(task: TaskRecord<JsonValue, JsonValue, JsonValue>): TaskRecord<JsonValue, JsonValue, JsonValue> {
  if (task.kind === "pi.generation" && task.version === 4) {
    const state = task.state;
    if (state.status === "completing" || state.status === "terminal") return { ...task, version: 3 };
    const checkpoint = { ...(state.checkpoint as JsonObject) };
    const gated = checkpoint.gated === true;
    for (const key of obsoleteCheckpointKeys) delete checkpoint[key];
    if (gated) {
      const { attempt = 0, compacted } = checkpoint;
      return {
        ...task,
        version: 3,
        state: {
          status: "pending",
          checkpoint: { phase: "prepare", attempt, ...(compacted === undefined ? {} : { compacted }) },
        },
      };
    }
    return { ...task, version: 3, state: { ...state, checkpoint } };
  }
  if (LEGACY_TASK_KINDS.has(task.kind) && task.state.status !== "terminal") {
    const { memos: _m, ...rest } = task;
    return {
      ...rest,
      endedAt: Date.now(),
      abortRequested: false,
      state: { status: "terminal", outcome: { status: "aborted", reason: "legacy_interrupted" } },
    };
  }
  return task;
}

export async function readWholeSqliteSeat(db: SqliteExecutor): Promise<SqliteTableDump | undefined> {
  const hasMeta = await db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='durable_metadata'");
  if (!hasMeta) return undefined;
  const meta = await db.get<{ next_id: string; next_seq: number }>("SELECT next_id, next_seq FROM durable_metadata WHERE singleton=1");
  if (!meta) return undefined;
  const [recordIds, conversations, entries, tasks, submissions, documents, revisions] = await Promise.all([
    db.all<SqliteTableDump["recordIds"][number]>("SELECT id, record_type FROM record_ids ORDER BY id"),
    db.all<SqliteTableDump["conversations"][number]>("SELECT id, owner_conversation_id, owner_task_id, record FROM conversations ORDER BY id"),
    db.all<SqliteTableDump["entries"][number]>("SELECT id, conversation_id, head, commit_seq, record FROM entries ORDER BY id"),
    db.all<SqliteTableDump["tasks"][number]>("SELECT id, conversation_id, kind, status, abort_requested, background, record FROM tasks ORDER BY id"),
    db.all<SqliteTableDump["submissions"][number]>("SELECT id, conversation_id, request_id, status, record FROM submissions ORDER BY id"),
    db.all<SqliteTableDump["documents"][number]>("SELECT id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record FROM documents ORDER BY id"),
    db.all<SqliteTableDump["revisions"][number]>("SELECT document_id, seq, kind, version, content FROM document_revisions ORDER BY document_id, seq"),
  ]);
  return {
    nextId: Number(meta.next_id),
    nextSeq: Number(meta.next_seq),
    recordIds,
    conversations,
    entries,
    tasks,
    submissions,
    documents,
    revisions,
  };
}

function collectOwnedConversations(dump: SqliteTableDump, rootConvId: number, allConvIds?: Set<number>): Set<number> {
  if (allConvIds) return allConvIds;
  const byId = new Map<number, ConversationRecord>();
  const childrenByOwner = new Map<number, number[]>();
  for (const row of dump.conversations) {
    const rec = JSON.parse(row.record) as ConversationRecord;
    byId.set(rec.id, rec);
    if (row.owner_conversation_id !== null) {
      const list = childrenByOwner.get(row.owner_conversation_id) ?? [];
      list.push(rec.id);
      childrenByOwner.set(row.owner_conversation_id, list);
    }
  }
  const owned = new Set<number>();
  let cur = byId.get(rootConvId);
  while (cur && !owned.has(cur.id)) {
    owned.add(cur.id);
    cur = cur.parent ? byId.get(cur.parent.conversationId) : undefined;
  }
  const queue = [rootConvId];
  while (queue.length) {
    const id = queue.shift()!;
    for (const child of childrenByOwner.get(id) ?? []) {
      if (!owned.has(child)) {
        owned.add(child);
        queue.push(child);
      }
    }
  }
  return owned;
}

function materializeFromDump(dump: SqliteTableDump, docId: number): { value: JsonObject; version: number } | undefined {
  const revs = dump.revisions.filter(r => r.document_id === docId);
  let baseIdx = -1;
  for (let i = revs.length - 1; i >= 0; i--) {
    if (revs[i]!.kind === "base") { baseIdx = i; break; }
  }
  if (baseIdx === -1) return undefined;
  const base = revs[baseIdx]!;
  let value = JSON.parse(base.content) as JsonObject;
  for (let i = baseIdx + 1; i < revs.length; i++) {
    const rev = revs[i]!;
    if (rev.version !== base.version) break;
    value = apply(value as unknown as ChordJsonValue, JSON.parse(rev.content)) as unknown as JsonObject;
  }
  return { value, version: base.version };
}

export function deriveTitleAndPreview(
  entries: readonly EntryRecord[],
  fallbackTitle: string,
  createdAt: number,
  kind: LegacySessionCandidate["kind"],
): { title: string; preview: string } {
  let firstUserText = "";
  let preview = "";
  for (const e of entries) {
    if (e.kind === "pi.system" || e.kind === "rph.window" || e.kind === "rph.excise") continue;
    const text = previewFromEntry(e, 160);
    if (!text) continue;
    if (!firstUserText && (e.kind === "pi.user" || e.model?.[0]?.role === "user")) firstUserText = text;
    if (e.kind === "pi.user" || e.kind === "pi.assistant" || e.kind === "rph.room.speech") preview = text.slice(0, 120);
  }
  const title = isRawMachineTitle(fallbackTitle)
    ? autoTitleFromText(firstUserText, createdAt, kind === "assistant" ? "Assistant Thread" : "Session")
    : fallbackTitle;
  return { title, preview };
}

export async function importPartitionToPostgres(
  sql: Sql,
  sessionId: string,
  dump: SqliteTableDump,
  options: { targetConversationId?: number; isolatePartition: boolean },
): Promise<{ entries: EntryRecord[]; sanitizedGenerations: number; sanitizedAborted: number }> {
  const allIds = options.isolatePartition ? undefined : new Set(dump.conversations.map(c => c.id));
  const convSet = options.targetConversationId !== undefined
    ? collectOwnedConversations(dump, options.targetConversationId, allIds)
    : new Set(dump.conversations.map(c => c.id));

  const conversations = dump.conversations.filter(c => convSet.has(c.id));
  const entries = dump.entries.filter(e => convSet.has(e.conversation_id));
  const parsedEntries = entries.map(e => JSON.parse(e.record) as EntryRecord);
  const submissions = dump.submissions.filter(s => convSet.has(s.conversation_id));

  let nextId = Math.max(dump.nextId, 2);
  let nextSeq = Math.max(dump.nextSeq, 1);
  let sanitizedGenerations = 0;
  let sanitizedAborted = 0;

  const extraEntries: typeof entries = [];
  const extraDocs: Array<{ kind: string; key: string; value: JsonObject }> = [];
  const tasksOut: Array<{
    session_id: string; id: number; conversation_id: number; kind: string;
    status: string; abort_requested: boolean; background: boolean; record: string;
  }> = [];
  const keptTaskIds = new Set<number>();

  for (const row of dump.tasks) {
    if (!convSet.has(row.conversation_id)) continue;
    keptTaskIds.add(row.id);
    const parsed = JSON.parse(row.record) as TaskRecord<JsonValue, JsonValue, JsonValue>;
    const fixed = downgradeTask(parsed);
    if (parsed.kind === "pi.generation" && parsed.version === 4 && fixed.version === 3) sanitizedGenerations++;
    if (LEGACY_TASK_KINDS.has(parsed.kind) && parsed.state.status !== "terminal") {
      sanitizedAborted++;
      if (parsed.kind === "rph.said" || parsed.kind === "rph.helper") {
        extraDocs.push({
          kind: "rph.room.inbox",
          key: `task:${parsed.id}`,
          value: {
            kind: parsed.kind, conversationId: parsed.conversationId, input: parsed.input,
            state: parsed.state as unknown as JsonValue, ...(parsed.memos ? { memos: parsed.memos } : {}),
          },
        });
      }
      const entryId = nextId++;
      const seq = nextSeq++;
      const interruptedEntry: EntryRecord = {
        id: entryId as EntryRecord["id"],
        conversationId: parsed.conversationId,
        kind: "rph.migrated-interrupted",
        data: { taskId: parsed.id, kind: parsed.kind },
      };
      extraEntries.push({ id: entryId, conversation_id: parsed.conversationId, head: null, commit_seq: seq, record: JSON.stringify(interruptedEntry) });
      parsedEntries.push(interruptedEntry);
    }
    tasksOut.push({
      session_id: sessionId, id: fixed.id, conversation_id: fixed.conversationId, kind: fixed.kind,
      status: fixed.state.status, abort_requested: Boolean(fixed.abortRequested),
      background: Boolean(fixed.background), record: JSON.stringify(fixed),
    });
  }

  const keptDocs = dump.documents.filter(d =>
    d.scope_kind === "session" || (d.scope_kind === "conversation" && convSet.has(d.owner_id)) || (d.scope_kind === "task" && keptTaskIds.has(d.owner_id)),
  );
  const keptDocIds = new Set(keptDocs.map(d => d.id));
  const revsOut: Array<{ session_id: string; document_id: number; seq: number; kind: string; version: number; content: string }> = [];

  for (const doc of keptDocs) {
    const docRevs = dump.revisions.filter(r => r.document_id === doc.id);
    if (doc.retired_at === null && doc.kind === "pi.live") {
      const mat = materializeFromDump(dump, doc.id);
      if (mat && mat.value.generation && typeof mat.value.generation === "object" && "gate" in mat.value.generation) {
        const cleaned = { ...mat.value, generation: { ...(mat.value.generation as JsonObject) } };
        delete (cleaned.generation as JsonObject).gate;
        revsOut.push({ session_id: sessionId, document_id: doc.id, seq: nextSeq++, kind: "base", version: mat.version, content: JSON.stringify(cleaned) });
        continue;
      }
    }
    if (doc.retired_at === null && options.isolatePartition && doc.kind === "rph.actors") {
      const mat = materializeFromDump(dump, doc.id);
      if (mat && mat.value.byId && typeof mat.value.byId === "object") {
        const filtered: Record<string, unknown> = {};
        for (const [k, rawActor] of Object.entries(mat.value.byId as Record<string, { id: string; name: string; conversationId: number }>)) {
          if (!convSet.has(rawActor.conversationId)) continue;
          if (rawActor.id.startsWith("lead:") && rawActor.conversationId === options.targetConversationId) {
            filtered["actor:lead"] = { ...rawActor, id: "lead", name: rawActor.name === rawActor.id ? "lead" : rawActor.name };
          } else filtered[k] = rawActor;
        }
        revsOut.push({ session_id: sessionId, document_id: doc.id, seq: nextSeq++, kind: "base", version: mat.version, content: JSON.stringify({ byId: filtered }) });
        continue;
      }
    }
    if (doc.retired_at === null && options.isolatePartition && doc.kind === "rph.actor.state" && doc.owner_id === options.targetConversationId) {
      const mat = materializeFromDump(dump, doc.id);
      if (mat && typeof mat.value.id === "string" && mat.value.id.startsWith("lead:")) {
        revsOut.push({
          session_id: sessionId, document_id: doc.id, seq: nextSeq++, kind: "base", version: mat.version,
          content: JSON.stringify({ ...mat.value, id: "lead", name: mat.value.name === mat.value.id ? "lead" : mat.value.name }),
        });
        continue;
      }
    }
    if (doc.retired_at === null && ["rph.said", "rph.helper-outcome", "rph.inbox", "rph.standing", "rph.stretch", "rph.shared.head"].includes(doc.kind)) {
      const mat = materializeFromDump(dump, doc.id);
      if (mat) {
        const skip = (doc.kind === "rph.said" && (!Array.isArray(mat.value.items) || mat.value.items.length === 0))
          || (doc.kind === "rph.helper-outcome" && !mat.value.outcome);
        if (!skip) {
          const targetKind = doc.kind === "rph.shared.head" ? "rph.room"
            : doc.kind === "rph.standing" || doc.kind === "rph.stretch" ? "rph.actor.state" : "rph.room.inbox";
          extraDocs.push({
            kind: targetKind, key: `legacy:${doc.kind}:${doc.id}`,
            value: { ...mat.value, legacySource: { id: doc.id, owner: doc.owner_id, key: doc.key_value } },
          });
        }
      }
    }
    for (const r of docRevs) {
      revsOut.push({ session_id: sessionId, document_id: r.document_id, seq: r.seq, kind: r.kind, version: r.version, content: r.content });
    }
  }

  const allDocsOut = keptDocs.map(d => ({ session_id: sessionId, ...d }));
  const extraRecordIds: Array<{ session_id: string; id: number; record_type: string }> = extraEntries.map(e => ({
    session_id: sessionId, id: e.id, record_type: "entry",
  }));
  for (const proj of extraDocs) {
    const exists = allDocsOut.some(
      d => d.scope_kind === "session" && d.owner_id === 0 && d.kind === proj.kind && d.family === 1 && d.key_value === proj.key && d.retired_at === null,
    );
    if (exists) continue;
    const id = nextId++;
    const seq = nextSeq++;
    const record: DocumentRecord = { id: id as DocumentRecord["id"], kind: proj.kind, key: proj.key, scope: { kind: "session" }, createdAt: seq as DocumentRecord["createdAt"] };
    allDocsOut.push({ session_id: sessionId, id, kind: proj.kind, family: 1, key_value: proj.key, scope_kind: "session", owner_id: 0, created_at: seq, retired_at: null, record: JSON.stringify(record) });
    revsOut.push({ session_id: sessionId, document_id: id, seq, kind: "base", version: 1, content: JSON.stringify(proj.value) });
    extraRecordIds.push({ session_id: sessionId, id, record_type: "document" });
  }

  const allEntries = [...entries, ...extraEntries];
  const keptEntryIds = new Set(allEntries.map(e => e.id));
  const keptSubIds = new Set(submissions.map(s => s.id));
  const recIdsOut = [
    ...dump.recordIds
      .filter(r =>
        (r.record_type === "conversation" && convSet.has(r.id)) ||
        (r.record_type === "entry" && keptEntryIds.has(r.id)) ||
        (r.record_type === "task" && keptTaskIds.has(r.id)) ||
        (r.record_type === "submission" && keptSubIds.has(r.id)) ||
        (r.record_type === "document" && keptDocIds.has(r.id)),
      )
      .map(r => ({ session_id: sessionId, id: r.id, record_type: r.record_type })),
    ...extraRecordIds,
  ];

  await sql.begin(async tx => {
    await tx`
      INSERT INTO rph_durable_metadata (session_id, next_id, next_seq)
      VALUES (${sessionId}, ${nextId}, ${nextSeq})
      ON CONFLICT (session_id) DO UPDATE SET
        next_id = GREATEST(rph_durable_metadata.next_id, EXCLUDED.next_id),
        next_seq = GREATEST(rph_durable_metadata.next_seq, EXCLUDED.next_seq)
    `;
    for (let i = 0; i < recIdsOut.length; i += CHUNK) {
      await tx`INSERT INTO rph_record_ids ${tx(recIdsOut.slice(i, i + CHUNK), "session_id", "id", "record_type")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    const convRows = conversations.map(c => ({ session_id: sessionId, ...c }));
    for (let i = 0; i < convRows.length; i += CHUNK) {
      await tx`INSERT INTO rph_conversations ${tx(convRows.slice(i, i + CHUNK), "session_id", "id", "owner_conversation_id", "owner_task_id", "record")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    const entryRows = allEntries.map(e => ({ session_id: sessionId, ...e }));
    for (let i = 0; i < entryRows.length; i += CHUNK) {
      await tx`INSERT INTO rph_entries ${tx(entryRows.slice(i, i + CHUNK), "session_id", "id", "conversation_id", "head", "commit_seq", "record")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    for (let i = 0; i < tasksOut.length; i += CHUNK) {
      await tx`INSERT INTO rph_tasks ${tx(tasksOut.slice(i, i + CHUNK), "session_id", "id", "conversation_id", "kind", "status", "abort_requested", "background", "record")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    const subRows = submissions.map(s => ({ session_id: sessionId, ...s }));
    for (let i = 0; i < subRows.length; i += CHUNK) {
      await tx`INSERT INTO rph_submissions ${tx(subRows.slice(i, i + CHUNK), "session_id", "id", "conversation_id", "request_id", "status", "record")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    for (let i = 0; i < allDocsOut.length; i += CHUNK) {
      await tx`INSERT INTO rph_documents ${tx(allDocsOut.slice(i, i + CHUNK), "session_id", "id", "kind", "family", "key_value", "scope_kind", "owner_id", "created_at", "retired_at", "record")} ON CONFLICT (session_id, id) DO NOTHING`;
    }
    for (let i = 0; i < revsOut.length; i += CHUNK) {
      await tx`INSERT INTO rph_document_revisions ${tx(revsOut.slice(i, i + CHUNK), "session_id", "document_id", "seq", "kind", "version", "content")} ON CONFLICT (session_id, document_id, seq) DO NOTHING`;
    }
  });

  return { entries: parsedEntries, sanitizedGenerations, sanitizedAborted };
}
