// CONTRACT §§3.2, 7.1, 8.9. Pi Durable supplies EntryRecord and ContextEdit,
// and Chord applies document deltas. Pi has no worker-free window CAS or
// byte-range document reader, so both run on the PostgreSQL storage tables.
import type { Context } from "@earendil-works/chord/context";
import { apply } from "@earendil-works/chord/delta";
import type { Message } from "@earendil-works/pi-ai";
import {
  ROOT_CONVERSATION_ID, type ContextEdit, type ConversationRecord,
  type EntryId, type EntryRecord, type JsonObject,
} from "@earendil-works/pi-durable";
import type { ISql, Sql } from "postgres";
import type {
  CurateWindowDirectInput, CurateWindowDirectResult, ReadDocumentSliceInput, ReadDocumentSliceResult,
} from "rp-harness/contracts";
import { buildContextInventory } from "../../context/window/zoom.ts";
import { normalizeModelProviders } from "../../models/provider.ts";
import type { SessionCatalog } from "../catalog/index.ts";

const parse = <T>(raw: string): T => JSON.parse(raw) as T;

export async function materializeDoc(
  sql: ISql,
  sessionId: string,
  kind: string,
  scopeKind: "session" | "conversation" | "task",
  ownerId: number,
  key?: string,
): Promise<JsonObject | undefined> {
  const family = key === undefined ? 0 : 1;
  const keyValue = key ?? "";
  const [doc] = await sql<{ id: string }[]>`
    SELECT id FROM rph_documents
    WHERE session_id = ${sessionId}
      AND kind = ${kind}
      AND scope_kind = ${scopeKind}
      AND owner_id = ${ownerId}
      AND family = ${family}
      AND key_value = ${keyValue}
      AND retired_at IS NULL
    ORDER BY created_at DESC LIMIT 1
  `;
  if (!doc) return undefined;
  const current = await materializeDocById(sql, sessionId, doc.id);
  if (current && kind === "pi.agent") normalizeModelProviders(current.value);
  return current?.value;
}

// Fetch base and deltas in one MVCC snapshot, even when a writer checkpoints.
export async function materializeDocById(sql: ISql, sessionId: string, docId: string) {
  const [base, ...tail] = await sql<{ version: number; content: string }[]>`
    SELECT version, content FROM rph_document_revisions
    WHERE session_id = ${sessionId} AND document_id = ${docId} AND seq >= (
      SELECT seq FROM rph_document_revisions
      WHERE session_id = ${sessionId} AND document_id = ${docId} AND kind = 'base'
      ORDER BY seq DESC LIMIT 1
    ) ORDER BY seq
  `;
  if (!base) return undefined;
  let value = parse<JsonObject>(base.content);
  for (const rev of tail) {
    if (rev.version !== base.version) throw new Error("invalid_document_delta");
    value = apply(value, parse(rev.content));
  }
  return { value, version: base.version };
}

export async function loadConversationChain(
  sql: ISql,
  sessionId: string,
  conversationId: number,
): Promise<{ root: ConversationRecord; segments: Array<{ conversationId: number; upper?: number }> } | undefined> {
  const [firstRow] = await sql<{ record: string }[]>`
    SELECT record FROM rph_conversations WHERE session_id = ${sessionId} AND id = ${conversationId}
  `;
  if (!firstRow) return undefined;
  const root = parse<ConversationRecord>(firstRow.record);
  const segments: Array<{ conversationId: number; upper?: number }> = [];
  let conv: ConversationRecord | undefined = root;
  let upper: number | undefined;
  while (conv) {
    segments.push({ conversationId: conv.id, upper });
    if (!conv.parent) break;
    upper = upper === undefined ? conv.parent.at : Math.min(upper, conv.parent.at);
    const parentRows: Array<{ record: string }> = await sql<{ record: string }[]>`
      SELECT record FROM rph_conversations WHERE session_id = ${sessionId} AND id = ${conv.parent.conversationId}
    `;
    const parentRow = parentRows[0];
    conv = parentRow ? parse<ConversationRecord>(parentRow.record) : undefined;
  }
  return { root, segments };
}

export async function queryFullWindowEntries(
  sql: ISql,
  sessionId: string,
  segments: Array<{ conversationId: number; upper?: number }>,
): Promise<EntryRecord[]> {
  // Locate the newest head marker across the ancestry chain.
  let headLowerBound = 1;
  for (const seg of segments) {
    const rows = seg.upper === undefined
      ? await sql<{ head: string }[]>`
          SELECT head FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND head IS NOT NULL
          ORDER BY id DESC LIMIT 1
        `
      : await sql<{ head: string }[]>`
          SELECT head FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND head IS NOT NULL AND id <= ${seg.upper}
          ORDER BY id DESC LIMIT 1
        `;
    if (rows[0]) {
      headLowerBound = Number(rows[0].head);
      break;
    }
  }
  const collected: EntryRecord[] = [];
  for (const seg of [...segments].reverse()) {
    if (seg.upper !== undefined && seg.upper < headLowerBound) continue;
    const rows = seg.upper === undefined
      ? await sql<{ record: string }[]>`
          SELECT record FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND id >= ${headLowerBound}
          ORDER BY id ASC
        `
      : await sql<{ record: string }[]>`
          SELECT record FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND id >= ${headLowerBound} AND id <= ${seg.upper}
          ORDER BY id ASC
        `;
    for (const r of rows) collected.push(parse<EntryRecord>(r.record));
  }
  return collected;
}

export async function resolveConversationId(sql: ISql, sessionId: string, explicit?: number, catalogConvId?: number): Promise<number> {
  if (explicit !== undefined) return explicit;
  if (catalogConvId !== undefined) return catalogConvId;
  const bindings = await materializeDoc(sql, sessionId, "rph.session.bindings", "session", 0);
  const bySession = bindings?.bySession as Record<string, unknown> | undefined;
  const bound = bySession?.[sessionId];
  if (typeof bound === "number") return bound;
  const [first] = await sql<{ id: string }[]>`
    SELECT id FROM rph_conversations WHERE session_id = ${sessionId} ORDER BY id ASC LIMIT 1
  `;
  return first ? Number(first.id) : ROOT_CONVERSATION_ID;
}

type Chain = NonNullable<Awaited<ReturnType<typeof loadConversationChain>>>;

// Pi's latestEntryId is the newest *visible* entry. An empty child can
// inherit through several forks, each narrowing the inclusive cutoff.
export async function conversationTip(sql: ISql, sessionId: string, chain: Chain) {
  for (const { conversationId, upper } of chain.segments) {
    const [tip] = await sql<{ id: string; xmin: string }[]>`
      SELECT id, xmin FROM rph_entries
      WHERE session_id = ${sessionId} AND conversation_id = ${conversationId}
        ${upper === undefined ? sql`` : sql`AND id <= ${upper}`}
      ORDER BY id DESC LIMIT 1
    `;
    if (tip) return tip;
  }
}

// The active window may start after a reset or compaction. Load only the
// requested historical sources, respecting each ancestor's inclusive fork cut.
async function selectedEntries(sql: ISql, id: string, chain: Chain, ids: Set<EntryId>, window: EntryRecord[]) {
  const entries = new Map(window.map(entry => [entry.id, entry]));
  const missing = [...ids].filter(target => !entries.has(target));
  if (missing.length) {
    const bounds = new Map(chain.segments.map(segment => [segment.conversationId, segment.upper]));
    const rows = await sql<{ record: string }[]>`
      SELECT record FROM rph_entries WHERE session_id = ${id} AND id = ANY(${missing}::bigint[])
    `;
    for (const row of rows) {
      const entry = parse<EntryRecord>(row.record);
      const upper = bounds.get(entry.conversationId);
      if (bounds.has(entry.conversationId) && (upper === undefined || entry.id <= upper)) entries.set(entry.id, entry);
    }
  }
  return entries;
}

async function windowEntry(
  sql: ISql, input: CurateWindowDirectInput, chain: Chain, window: EntryRecord[], id: EntryId,
): Promise<EntryRecord | undefined> {
  const handoff = input.action === "handoff";
  const checkpoint = handoff || input.housekeepingCheckpoint === true;
  const ids = new Set(input.entryIds as readonly EntryId[] | undefined);
  if (!ids.size && !handoff) throw new Error("entry_missing");
  const edits: ContextEdit[] = [];
  const restored: Message[] = [];
  const sources: EntryId[] = [];
  const released: EntryId[] = [];
  let note = input.text === undefined ? undefined : { role: "user" as const, content: input.text, timestamp: Date.now() };
  if (handoff && note) restored.push(note);

  if (ids.size) {
    const zoom = await materializeDoc(sql, input.id, "rph.zoom", "conversation", chain.root.id);
    const removed = zoom?.removed as Record<string, boolean> | undefined;
    const receipts = zoom?.restored as Record<string, number> | undefined;
    const pending = [...ids].flatMap(target => receipts?.[target] ? [receipts[target]] : []);
    if (pending.length) {
      const [queued] = await sql`SELECT 1 FROM rph_submissions WHERE session_id = ${input.id}
        AND id = ANY(${pending}::bigint[]) AND status = 'queued' LIMIT 1`;
      if (queued) throw new Error("window_pending");
    }

    // A previous handoff can carry several originals in one window entry.
    // Cut only the selected sources, retaining its note and other messages.
    const groups = new Map<EntryId, EntryRecord>();
    const members = new Map<EntryId, EntryId[]>();
    const needed = new Set(ids);
    for (const entry of window) {
      if (entry.kind !== "rph.window" && entry.kind !== "rph.excise") continue;
      const data = entry.data as JsonObject | undefined;
      if (Array.isArray(data?.released)) for (const key of data.released as EntryId[]) groups.delete(key);
      if (!entry.model?.length || !Array.isArray(data?.sources)) continue;
      const keys = data.sources as EntryId[];
      members.set(entry.id, keys);
      for (const key of keys) groups.set(key, entry);
    }
    for (const target of ids) {
      const group = groups.get(target);
      if (group) for (const key of members.get(group.id)!) needed.add(key);
    }
    const entries = await selectedEntries(sql, input.id, chain, needed, window);
    const visible = new Map(buildContextInventory([...entries.values()].sort((a, b) => a.id - b.id))
      .items.map(item => [item.entryId, item.inContext]));
    const selected = new Set([...ids].filter(target => input.action !== "bring_back" || !visible.get(target)));
    const head = window.findLast(entry => entry.head !== undefined)?.head;
    const changed = new Set<EntryId>();
    for (const target of selected) {
      const entry = entries.get(target);
      if (!entry || !visible.has(target)) throw new Error("entry_missing");
      if (input.action !== "let_go") {
        if (removed?.[target] || entry.kind === "rph.window" || entry.kind === "rph.excise") throw new Error("entry_retracted");
        if (!entry.model?.length) throw new Error("entry_missing");
      }
      if (handoff) {
        sources.push(target);
        restored.push(...entry.model!);
        continue;
      }
      const messages = input.action === "bring_back" ? entry.model : note && [note];
      if (head !== undefined && target < head) {
        if (input.action === "let_go") released.push(target);
        const group = groups.get(target);
        if (group && visible.get(group.id) && !changed.has(group.id)) {
          changed.add(group.id);
          const kept: Message[] = [];
          if ((group.data as JsonObject).handoffNote && group.model?.[0]) kept.push(group.model[0]);
          for (const key of members.get(group.id)!) {
            if (selected.has(key) || groups.get(key) !== group) continue;
            const original = entries.get(key);
            if (!original?.model) throw new Error("entry_missing");
            kept.push(...original.model);
          }
          edits.push(kept.length ? { target: group.id, action: "replace", messages: kept }
            : { target: group.id, action: "omit" });
        }
        if (messages) {
          sources.push(target);
          restored.push(...messages);
        }
      } else {
        edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
      }
      note = undefined;
    }
    if (!checkpoint && !edits.length && !sources.length && !released.length) return undefined;
  }
  const data: JsonObject = {
    ...(checkpoint && { handoff: true }),
    ...(handoff && note && { handoffNote: true }),
    ...(released.length && { released }),
    ...(sources.length && { sources, ...(input.action !== "let_go" && { restored: true }) }),
  };
  return { id, conversationId: chain.root.id, kind: "rph.window", edits,
    ...(handoff && { head: id }), ...(restored.length && { model: restored }),
    ...(Object.keys(data).length && { data }) };
}

export async function curateWindowDirect(
  sql: Sql, catalog: SessionCatalog, input: CurateWindowDirectInput, ctx: Context,
): Promise<CurateWindowDirectResult> {
  ctx.abortSignal?.throwIfAborted();
  return sql.begin(async tx => {
    const session = catalog.sql`SELECT id, conversation_id FROM rph_catalog_sessions WHERE id = ${input.id}`;
    const [meta] = await tx<{ next_id: string; next_seq: string; conversation_id: string | null }[]>`
      SELECT m.next_id, m.next_seq, s.conversation_id FROM rph_durable_metadata m
      JOIN (${session}) s ON s.id = m.session_id WHERE m.session_id = ${input.id} FOR UPDATE OF m
    `;
    if (!meta) {
      const [exists] = await tx`SELECT 1 FROM rph_catalog_sessions WHERE id = ${input.id}`;
      throw new Error(exists ? "session_uninitialized" : "session_missing");
    }
    ctx.abortSignal?.throwIfAborted();
    const conv = await resolveConversationId(tx, input.id, input.conversationId,
      meta.conversation_id === null ? undefined : Number(meta.conversation_id));
    const chain = await loadConversationChain(tx, input.id, conv);
    if (!chain) throw new Error("conversation_missing");
    const tip = await conversationTip(tx, input.id, chain);
    const currentHeadId = Number(tip?.id ?? 0);
    const fullWindow = () => queryFullWindowEntries(tx, input.id, chain.segments);
    const tokens = (entries: EntryRecord[]) => buildContextInventory(entries, { completeWindow: true }).tokens!;
    if (input.expectedHeadEntryId !== currentHeadId) {
      return { ok: false, conflict: true, newHeadEntryId: currentHeadId, tokens: tokens(await fullWindow()) };
    }
    const newHeadEntryId = Number(meta.next_id) as EntryId;
    if (!Number.isSafeInteger(newHeadEntryId) || !Number.isSafeInteger(Number(meta.next_seq))) throw new Error("id_exhausted");
    const window = input.entryIds?.length ? await fullWindow() : [];
    const entry = await windowEntry(tx, input, chain, window, newHeadEntryId);
    if (!entry) return { ok: true, newHeadEntryId: currentHeadId, tokens: tokens(window) };
    ctx.abortSignal?.throwIfAborted();
    await tx`UPDATE rph_durable_metadata SET next_id = next_id + 1, next_seq = next_seq + 1
      WHERE session_id = ${input.id}`;
    await tx`INSERT INTO rph_record_ids (session_id, id, record_type) VALUES (${input.id}, ${newHeadEntryId}, 'entry')`;
    await tx`INSERT INTO rph_entries (session_id, id, conversation_id, head, commit_seq, record)
      VALUES (${input.id}, ${newHeadEntryId}, ${conv}, ${entry.head ?? null}, ${meta.next_seq}, ${JSON.stringify(entry)})`;
    const updated = await fullWindow();
    ctx.abortSignal?.throwIfAborted();
    return { ok: true, newHeadEntryId, tokens: tokens(updated) };
  });
}

const continuation = (byte: number) => (byte & 0xc0) === 0x80;

export async function readDocumentSlice(sql: Sql, input: ReadDocumentSliceInput): Promise<ReadDocumentSliceResult | null> {
  const maxBytes = Math.min(Math.max(1, input.maxBytes ?? 65_536), 65_536);
  const requestedOffset = Math.max(0, Math.floor(input.byteOffset));
  // PostgreSQL substring positions are int4. A text datum cannot reach 1 GiB.
  const start1Based = Math.min(requestedOffset + 1, 1_073_741_824);
  const readLen = Math.max(maxBytes, 4) + 4;
  const [row] = await sql<{ seq: string; total_bytes: number; raw_bytes: Uint8Array }[]>`
    SELECT seq, octet_length(convert_to(content, 'UTF8')) AS total_bytes,
      substring(convert_to(content, 'UTF8') FROM ${start1Based} FOR ${readLen}) AS raw_bytes
    FROM rph_document_revisions
    WHERE session_id = ${input.id} AND document_id = ${input.documentId}
      ${input.seq === undefined ? sql`` : sql`AND seq = ${input.seq}`}
    ORDER BY seq DESC LIMIT 1
  `;
  if (!row) return null;
  const bytes = row.raw_bytes;
  let first = 0;
  while (first < bytes.length && continuation(bytes[first])) first++;
  let end = Math.min(bytes.length, first + maxBytes);
  while (end > first && end < bytes.length && continuation(bytes[end])) end--;
  // A tiny page must still consume the first scalar, which can take four bytes.
  if (end === first && first < bytes.length) {
    end++;
    while (end < bytes.length && continuation(bytes[end])) end++;
  }
  const byteOffset = requestedOffset + first;
  const next = byteOffset + end - first;
  const sliceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(first, end));
  return { sliceText, byteOffset, nextByteOffset: next < row.total_bytes ? next : null,
    totalBytes: row.total_bytes, seq: Number(row.seq) };
}
