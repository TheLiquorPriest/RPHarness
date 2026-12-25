import { apply } from "@earendil-works/chord/delta";
import { ROOT_CONVERSATION_ID, } from "@earendil-works/pi-durable";
import { buildContextInventory } from "../../context/window/zoom.js";
import { normalizeModelProviders } from "../../models/provider.js";
const parse = (raw) => JSON.parse(raw);
export async function materializeDoc(sql, sessionId, kind, scopeKind, ownerId, key) {
    const family = key === undefined ? 0 : 1;
    const keyValue = key ?? "";
    const [doc] = await sql `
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
    if (!doc)
        return undefined;
    const current = await materializeDocById(sql, sessionId, doc.id);
    if (current && kind === "pi.agent")
        normalizeModelProviders(current.value);
    return current?.value;
}
// Fetch base and deltas in one MVCC snapshot, even when a writer checkpoints.
export async function materializeDocById(sql, sessionId, docId) {
    const [base, ...tail] = await sql `
    SELECT version, content FROM rph_document_revisions
    WHERE session_id = ${sessionId} AND document_id = ${docId} AND seq >= (
      SELECT seq FROM rph_document_revisions
      WHERE session_id = ${sessionId} AND document_id = ${docId} AND kind = 'base'
      ORDER BY seq DESC LIMIT 1
    ) ORDER BY seq
  `;
    if (!base)
        return undefined;
    let value = parse(base.content);
    for (const rev of tail) {
        if (rev.version !== base.version)
            throw new Error("invalid_document_delta");
        value = apply(value, parse(rev.content));
    }
    return { value, version: base.version };
}
export async function loadConversationChain(sql, sessionId, conversationId) {
    const [firstRow] = await sql `
    SELECT record FROM rph_conversations WHERE session_id = ${sessionId} AND id = ${conversationId}
  `;
    if (!firstRow)
        return undefined;
    const root = parse(firstRow.record);
    const segments = [];
    let conv = root;
    let upper;
    while (conv) {
        segments.push({ conversationId: conv.id, upper });
        if (!conv.parent)
            break;
        upper = upper === undefined ? conv.parent.at : Math.min(upper, conv.parent.at);
        const parentRows = await sql `
      SELECT record FROM rph_conversations WHERE session_id = ${sessionId} AND id = ${conv.parent.conversationId}
    `;
        const parentRow = parentRows[0];
        conv = parentRow ? parse(parentRow.record) : undefined;
    }
    return { root, segments };
}
export async function queryFullWindowEntries(sql, sessionId, segments) {
    // Locate the newest head marker across the ancestry chain.
    let headLowerBound = 1;
    for (const seg of segments) {
        const rows = seg.upper === undefined
            ? await sql `
          SELECT head FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND head IS NOT NULL
          ORDER BY id DESC LIMIT 1
        `
            : await sql `
          SELECT head FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND head IS NOT NULL AND id <= ${seg.upper}
          ORDER BY id DESC LIMIT 1
        `;
        if (rows[0]) {
            headLowerBound = Number(rows[0].head);
            break;
        }
    }
    const collected = [];
    for (const seg of [...segments].reverse()) {
        if (seg.upper !== undefined && seg.upper < headLowerBound)
            continue;
        const rows = seg.upper === undefined
            ? await sql `
          SELECT record FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND id >= ${headLowerBound}
          ORDER BY id ASC
        `
            : await sql `
          SELECT record FROM rph_entries
          WHERE session_id = ${sessionId} AND conversation_id = ${seg.conversationId} AND id >= ${headLowerBound} AND id <= ${seg.upper}
          ORDER BY id ASC
        `;
        for (const r of rows)
            collected.push(parse(r.record));
    }
    return collected;
}
export async function resolveConversationId(sql, sessionId, explicit, catalogConvId) {
    if (explicit !== undefined)
        return explicit;
    if (catalogConvId !== undefined)
        return catalogConvId;
    const bindings = await materializeDoc(sql, sessionId, "rph.session.bindings", "session", 0);
    const bySession = bindings?.bySession;
    const bound = bySession?.[sessionId];
    if (typeof bound === "number")
        return bound;
    const [first] = await sql `
    SELECT id FROM rph_conversations WHERE session_id = ${sessionId} ORDER BY id ASC LIMIT 1
  `;
    return first ? Number(first.id) : ROOT_CONVERSATION_ID;
}
// Pi's latestEntryId is the newest *visible* entry. An empty child can
// inherit through several forks, each narrowing the inclusive cutoff.
export async function conversationTip(sql, sessionId, chain) {
    for (const { conversationId, upper } of chain.segments) {
        const [tip] = await sql `
      SELECT id, xmin FROM rph_entries
      WHERE session_id = ${sessionId} AND conversation_id = ${conversationId}
        ${upper === undefined ? sql `` : sql `AND id <= ${upper}`}
      ORDER BY id DESC LIMIT 1
    `;
        if (tip)
            return tip;
    }
}
// The active window may start after a reset or compaction. Load only the
// requested historical sources, respecting each ancestor's inclusive fork cut.
async function selectedEntries(sql, id, chain, ids, window) {
    const entries = new Map(window.map(entry => [entry.id, entry]));
    const missing = [...ids].filter(target => !entries.has(target));
    if (missing.length) {
        const bounds = new Map(chain.segments.map(segment => [segment.conversationId, segment.upper]));
        const rows = await sql `
      SELECT record FROM rph_entries WHERE session_id = ${id} AND id = ANY(${missing}::bigint[])
    `;
        for (const row of rows) {
            const entry = parse(row.record);
            const upper = bounds.get(entry.conversationId);
            if (bounds.has(entry.conversationId) && (upper === undefined || entry.id <= upper))
                entries.set(entry.id, entry);
        }
    }
    return entries;
}
async function windowEntry(sql, input, chain, window, id) {
    const handoff = input.action === "handoff";
    const checkpoint = handoff || input.housekeepingCheckpoint === true;
    const ids = new Set(input.entryIds);
    if (!ids.size && !handoff)
        throw new Error("entry_missing");
    const edits = [];
    const restored = [];
    const sources = [];
    const released = [];
    let note = input.text === undefined ? undefined : { role: "user", content: input.text, timestamp: Date.now() };
    if (handoff && note)
        restored.push(note);
    if (ids.size) {
        const zoom = await materializeDoc(sql, input.id, "rph.zoom", "conversation", chain.root.id);
        const removed = zoom?.removed;
        const receipts = zoom?.restored;
        const pending = [...ids].flatMap(target => receipts?.[target] ? [receipts[target]] : []);
        if (pending.length) {
            const [queued] = await sql `SELECT 1 FROM rph_submissions WHERE session_id = ${input.id}
        AND id = ANY(${pending}::bigint[]) AND status = 'queued' LIMIT 1`;
            if (queued)
                throw new Error("window_pending");
        }
        // A previous handoff can carry several originals in one window entry.
        // Cut only the selected sources, retaining its note and other messages.
        const groups = new Map();
        const members = new Map();
        const needed = new Set(ids);
        for (const entry of window) {
            if (entry.kind !== "rph.window" && entry.kind !== "rph.excise")
                continue;
            const data = entry.data;
            if (Array.isArray(data?.released))
                for (const key of data.released)
                    groups.delete(key);
            if (!entry.model?.length || !Array.isArray(data?.sources))
                continue;
            const keys = data.sources;
            members.set(entry.id, keys);
            for (const key of keys)
                groups.set(key, entry);
        }
        for (const target of ids) {
            const group = groups.get(target);
            if (group)
                for (const key of members.get(group.id))
                    needed.add(key);
        }
        const entries = await selectedEntries(sql, input.id, chain, needed, window);
        const visible = new Map(buildContextInventory([...entries.values()].sort((a, b) => a.id - b.id))
            .items.map(item => [item.entryId, item.inContext]));
        const selected = new Set([...ids].filter(target => input.action !== "bring_back" || !visible.get(target)));
        const head = window.findLast(entry => entry.head !== undefined)?.head;
        const changed = new Set();
        for (const target of selected) {
            const entry = entries.get(target);
            if (!entry || !visible.has(target))
                throw new Error("entry_missing");
            if (input.action !== "let_go") {
                if (removed?.[target] || entry.kind === "rph.window" || entry.kind === "rph.excise")
                    throw new Error("entry_retracted");
                if (!entry.model?.length)
                    throw new Error("entry_missing");
            }
            if (handoff) {
                sources.push(target);
                restored.push(...entry.model);
                continue;
            }
            const messages = input.action === "bring_back" ? entry.model : note && [note];
            if (head !== undefined && target < head) {
                if (input.action === "let_go")
                    released.push(target);
                const group = groups.get(target);
                if (group && visible.get(group.id) && !changed.has(group.id)) {
                    changed.add(group.id);
                    const kept = [];
                    if (group.data.handoffNote && group.model?.[0])
                        kept.push(group.model[0]);
                    for (const key of members.get(group.id)) {
                        if (selected.has(key) || groups.get(key) !== group)
                            continue;
                        const original = entries.get(key);
                        if (!original?.model)
                            throw new Error("entry_missing");
                        kept.push(...original.model);
                    }
                    edits.push(kept.length ? { target: group.id, action: "replace", messages: kept }
                        : { target: group.id, action: "omit" });
                }
                if (messages) {
                    sources.push(target);
                    restored.push(...messages);
                }
            }
            else {
                edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
            }
            note = undefined;
        }
        if (!checkpoint && !edits.length && !sources.length && !released.length)
            return undefined;
    }
    const data = {
        ...(checkpoint && { handoff: true }),
        ...(handoff && note && { handoffNote: true }),
        ...(released.length && { released }),
        ...(sources.length && { sources, ...(input.action !== "let_go" && { restored: true }) }),
    };
    return { id, conversationId: chain.root.id, kind: "rph.window", edits,
        ...(handoff && { head: id }), ...(restored.length && { model: restored }),
        ...(Object.keys(data).length && { data }) };
}
export async function curateWindowDirect(sql, catalog, input, ctx) {
    ctx.abortSignal?.throwIfAborted();
    return sql.begin(async (tx) => {
        const session = catalog.sql `SELECT id, conversation_id FROM rph_catalog_sessions WHERE id = ${input.id}`;
        const [meta] = await tx `
      SELECT m.next_id, m.next_seq, s.conversation_id FROM rph_durable_metadata m
      JOIN (${session}) s ON s.id = m.session_id WHERE m.session_id = ${input.id} FOR UPDATE OF m
    `;
        if (!meta) {
            const [exists] = await tx `SELECT 1 FROM rph_catalog_sessions WHERE id = ${input.id}`;
            throw new Error(exists ? "session_uninitialized" : "session_missing");
        }
        ctx.abortSignal?.throwIfAborted();
        const conv = await resolveConversationId(tx, input.id, input.conversationId, meta.conversation_id === null ? undefined : Number(meta.conversation_id));
        const chain = await loadConversationChain(tx, input.id, conv);
        if (!chain)
            throw new Error("conversation_missing");
        const tip = await conversationTip(tx, input.id, chain);
        const currentHeadId = Number(tip?.id ?? 0);
        const fullWindow = () => queryFullWindowEntries(tx, input.id, chain.segments);
        const tokens = (entries) => buildContextInventory(entries, { completeWindow: true }).tokens;
        if (input.expectedHeadEntryId !== currentHeadId) {
            return { ok: false, conflict: true, newHeadEntryId: currentHeadId, tokens: tokens(await fullWindow()) };
        }
        const newHeadEntryId = Number(meta.next_id);
        if (!Number.isSafeInteger(newHeadEntryId) || !Number.isSafeInteger(Number(meta.next_seq)))
            throw new Error("id_exhausted");
        const window = input.entryIds?.length ? await fullWindow() : [];
        const entry = await windowEntry(tx, input, chain, window, newHeadEntryId);
        if (!entry)
            return { ok: true, newHeadEntryId: currentHeadId, tokens: tokens(window) };
        ctx.abortSignal?.throwIfAborted();
        await tx `UPDATE rph_durable_metadata SET next_id = next_id + 1, next_seq = next_seq + 1
      WHERE session_id = ${input.id}`;
        await tx `INSERT INTO rph_record_ids (session_id, id, record_type) VALUES (${input.id}, ${newHeadEntryId}, 'entry')`;
        await tx `INSERT INTO rph_entries (session_id, id, conversation_id, head, commit_seq, record)
      VALUES (${input.id}, ${newHeadEntryId}, ${conv}, ${entry.head ?? null}, ${meta.next_seq}, ${JSON.stringify(entry)})`;
        const updated = await fullWindow();
        ctx.abortSignal?.throwIfAborted();
        return { ok: true, newHeadEntryId, tokens: tokens(updated) };
    });
}
const continuation = (byte) => (byte & 0xc0) === 0x80;
export async function readDocumentSlice(sql, input) {
    const maxBytes = Math.min(Math.max(1, input.maxBytes ?? 65_536), 65_536);
    const requestedOffset = Math.max(0, Math.floor(input.byteOffset));
    // PostgreSQL substring positions are int4. A text datum cannot reach 1 GiB.
    const start1Based = Math.min(requestedOffset + 1, 1_073_741_824);
    const readLen = Math.max(maxBytes, 4) + 4;
    const [row] = await sql `
    SELECT seq, octet_length(convert_to(content, 'UTF8')) AS total_bytes,
      substring(convert_to(content, 'UTF8') FROM ${start1Based} FOR ${readLen}) AS raw_bytes
    FROM rph_document_revisions
    WHERE session_id = ${input.id} AND document_id = ${input.documentId}
      ${input.seq === undefined ? sql `` : sql `AND seq = ${input.seq}`}
    ORDER BY seq DESC LIMIT 1
  `;
    if (!row)
        return null;
    const bytes = row.raw_bytes;
    let first = 0;
    while (first < bytes.length && continuation(bytes[first]))
        first++;
    let end = Math.min(bytes.length, first + maxBytes);
    while (end > first && end < bytes.length && continuation(bytes[end]))
        end--;
    // A tiny page must still consume the first scalar, which can take four bytes.
    if (end === first && first < bytes.length) {
        end++;
        while (end < bytes.length && continuation(bytes[end]))
            end++;
    }
    const byteOffset = requestedOffset + first;
    const next = byteOffset + end - first;
    const sliceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(first, end));
    return { sliceText, byteOffset, nextByteOffset: next < row.total_bytes ? next : null,
        totalBytes: row.total_bytes, seq: Number(row.seq) };
}
//# sourceMappingURL=windows.js.map