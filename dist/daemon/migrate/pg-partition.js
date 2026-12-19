import { sessionKindLabel } from "rp-harness/contracts";
import { autoTitleFromText, isRawMachineTitle, previewFromEntry } from "../../context/window/zoom.js";
import { normalizeModelProviders } from "../../models/provider.js";
import { legacyKinds } from "./pg-documents.js";
import { chunks, entryPages, insertRows, MAX_BYTES, MAX_ROWS, recordPages, revisionPages } from "./pg-pages.js";
import { partition } from "./pg-seat.js";
import { readLegacyDocs } from "./sqlite-migrator.js";
const obsoleteCheckpointKeys = ["gated", "retryNow", "deferredStartedAt", "deferredDeadline", "pollIntervalMs", "immediate"];
const LEGACY_TASK_KINDS = new Set(["rph.said", "rph.helper", "rph.end", "rph.job", "rph.work", "rph.kept"]);
function downgradeTask(task) {
    if (task.kind === "pi.generation" && task.version === 4) {
        const state = task.state;
        if (state.status === "completing" || state.status === "terminal")
            return { ...task, version: 3 };
        const checkpoint = { ...state.checkpoint };
        const gated = checkpoint.gated === true;
        for (const key of obsoleteCheckpointKeys)
            delete checkpoint[key];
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
// Chunks of conversation IDs can interleave in global entry order.
function summary() {
    let first = Infinity, last = -1;
    let firstUserText = "", preview = "";
    function observe(row) {
        const e = JSON.parse(row.record);
        if (e.kind === "pi.system" || e.kind === "rph.window" || e.kind === "rph.excise")
            return;
        const user = row.id < first && (e.kind === "pi.user" || e.model?.[0]?.role === "user");
        const recent = row.id > last && (e.kind === "pi.user" || e.kind === "pi.assistant" || e.kind === "rph.room.speech");
        if (!user && !recent)
            return;
        const text = previewFromEntry(e, 160);
        if (!text)
            return;
        if (user) {
            first = row.id;
            firstUserText = text;
        }
        if (recent) {
            last = row.id;
            preview = text.slice(0, 120);
        }
    }
    function deriveTitleAndPreview(fallback, createdAt, kind) {
        const title = isRawMachineTitle(fallback)
            ? autoTitleFromText(firstUserText, createdAt, sessionKindLabel(kind))
            : fallback;
        return { title, preview };
    }
    return { observe, deriveTitleAndPreview };
}
export async function importPartitionToPostgres(sql, sessionId, seat, options) {
    const { db } = seat;
    const { signal, isolatePartition, targetConversationId: target } = options;
    if (isolatePartition && target === undefined)
        throw new Error("missing_partition_target");
    const { ids, documents, replacements } = await partition(seat, sessionId, isolatePartition ? target : undefined);
    const { observe, deriveTitleAndPreview } = summary();
    let nextId = Math.max(seat.nextId, 2), nextSeq = Math.max(seat.nextSeq, 1);
    let sanitizedGenerations = 0, sanitizedAborted = 0;
    await sql.begin(async (tx) => {
        signal?.throwIfAborted();
        await insertRows(tx, "conversations", sessionId, ids.map(id => seat.conversations.get(id)));
        for await (const entries of entryPages(db, ids)) {
            signal?.throwIfAborted();
            for (const row of entries)
                observe(row);
            await insertRows(tx, "entries", sessionId, entries);
        }
        for await (const rows of recordPages(db, "submissions", ids.flatMap(id => seat.submissions.get(id) ?? []))) {
            signal?.throwIfAborted();
            await insertRows(tx, "submissions", sessionId, rows);
        }
        const existing = new Set(documents.filter(d => d.scope_kind === "session" && d.family && d.retired_at === null)
            .map(d => d.kind + ":" + d.key_value));
        const projected = [];
        const rewritten = [];
        const rewrittenIds = new Set();
        let pendingBytes = 0;
        async function flush() {
            await insertRows(tx, "documents", sessionId, projected);
            await insertRows(tx, "document_revisions", sessionId, rewritten);
            projected.length = rewritten.length = pendingBytes = 0;
        }
        async function base(id, { value, version }, keepHistory = false) {
            if (!keepHistory)
                normalizeModelProviders(value);
            const content = JSON.stringify(value);
            if (!keepHistory)
                rewrittenIds.add(id);
            rewritten.push({ document_id: id, seq: nextSeq++, kind: "base", version, content });
            pendingBytes += Buffer.byteLength(content);
            if (rewritten.length >= MAX_ROWS || pendingBytes >= MAX_BYTES)
                await flush();
        }
        async function project(kind, key, value) {
            if (existing.has(kind + ":" + key))
                return;
            existing.add(kind + ":" + key);
            const id = nextId++;
            const record = {
                id: id, kind, key, scope: { kind: "session" }, createdAt: nextSeq,
            };
            projected.push({ id, kind, family: 1, key_value: key, scope_kind: "session", owner_id: 0,
                created_at: nextSeq, retired_at: null, record: JSON.stringify(record) });
            await base(id, { value, version: 1 });
        }
        const tasks = ids.flatMap(id => seat.tasks.get(id) ?? []).sort((a, b) => a - b);
        for await (const rows of recordPages(db, "tasks", tasks)) {
            signal?.throwIfAborted();
            const extraEntries = [];
            const fixedTasks = [];
            for (const row of rows) {
                const task = JSON.parse(row.record);
                const fixed = downgradeTask(task);
                if ("checkpoint" in fixed.state)
                    normalizeModelProviders(fixed.state.checkpoint);
                if (task.kind === "pi.generation" && task.version === 4)
                    sanitizedGenerations++;
                if (LEGACY_TASK_KINDS.has(task.kind) && task.state.status !== "terminal") {
                    sanitizedAborted++;
                    if (task.kind === "rph.said" || task.kind === "rph.helper") {
                        await project("rph.room.inbox", `task:${task.id}`, {
                            kind: task.kind, conversationId: task.conversationId, input: task.input,
                            state: task.state, ...(task.memos ? { memos: task.memos } : {}),
                        });
                    }
                    const id = nextId++;
                    const entry = {
                        id: id, conversationId: task.conversationId,
                        kind: "rph.migrated-interrupted", data: { taskId: task.id, kind: task.kind },
                    };
                    extraEntries.push({ id, conversation_id: task.conversationId, head: null, commit_seq: nextSeq++, record: JSON.stringify(entry) });
                }
                fixedTasks.push({
                    id: fixed.id, conversation_id: fixed.conversationId, kind: fixed.kind, status: fixed.state.status,
                    abort_requested: Boolean(fixed.abortRequested), background: Boolean(fixed.background), record: JSON.stringify(fixed),
                });
            }
            await insertRows(tx, "tasks", sessionId, fixedTasks);
            await insertRows(tx, "entries", sessionId, extraEntries);
        }
        const documentIds = documents.map(doc => doc.id);
        for await (const page of recordPages(db, "documents", documentIds)) {
            signal?.throwIfAborted();
            await insertRows(tx, "documents", sessionId, page);
        }
        const candidates = documents.filter(doc => replacements.has(doc.id) || (doc.retired_at === null &&
            (doc.kind === "pi.live"
                || (isolatePartition && doc.kind === "rph.actor.state" && doc.owner_id === target)
                || legacyKinds.has(doc.kind))));
        for (const group of chunks(candidates)) {
            signal?.throwIfAborted();
            const states = await readLegacyDocs(db, group.filter(doc => !replacements.has(doc.id)).map(doc => doc.id));
            for (const doc of group) {
                const replacement = replacements.get(doc.id);
                if (replacement) {
                    await base(doc.id, replacement);
                    continue;
                }
                const { value, version } = states.get(doc.id);
                if (doc.kind === "pi.live") {
                    if (value.generation && typeof value.generation === "object" && "gate" in value.generation) {
                        delete value.generation.gate;
                        await base(doc.id, { value, version });
                    }
                }
                else if (doc.kind === "rph.actor.state") {
                    if (typeof value.id === "string" && value.id.startsWith("lead:")) {
                        if (value.name === value.id)
                            value.name = "lead";
                        value.id = "lead";
                        await base(doc.id, { value, version });
                    }
                }
                else if ((doc.kind !== "rph.said" || (Array.isArray(value.items) && value.items.length)) &&
                    (doc.kind !== "rph.helper-outcome" || value.outcome)) {
                    const kind = doc.kind === "rph.shared.head" ? "rph.room"
                        : doc.kind === "rph.standing" || doc.kind === "rph.stretch" ? "rph.actor.state" : "rph.room.inbox";
                    await project(kind, `legacy:${doc.kind}:${doc.id}`, {
                        ...value, legacySource: { id: doc.id, owner: doc.owner_id, key: doc.key_value },
                    });
                }
            }
        }
        await flush();
        const unchanged = documentIds.filter(id => !rewrittenIds.has(id));
        const active = new Set(documents.filter(d => d.retired_at === null).map(d => d.id));
        const carried = new Set();
        for await (const revisions of revisionPages(db, unchanged)) {
            signal?.throwIfAborted();
            for (const r of revisions) {
                if (r.kind === "base")
                    carried.delete(r.document_id);
                if (active.has(r.document_id) && r.content.includes('"connection:'))
                    carried.add(r.document_id);
            }
            await insertRows(tx, "document_revisions", sessionId, revisions);
        }
        for (const group of chunks([...carried])) {
            signal?.throwIfAborted();
            for (const [id, state] of await readLegacyDocs(db, group)) {
                if (normalizeModelProviders(state.value))
                    await base(id, state, true);
            }
        }
        await flush();
        signal?.throwIfAborted();
        await tx `
      INSERT INTO rph_durable_metadata (session_id, next_id, next_seq)
      VALUES (${sessionId}, ${nextId}, ${nextSeq})
      ON CONFLICT (session_id) DO UPDATE SET
        next_id = GREATEST(rph_durable_metadata.next_id, EXCLUDED.next_id),
        next_seq = GREATEST(rph_durable_metadata.next_seq, EXCLUDED.next_seq)
    `;
    });
    return { deriveTitleAndPreview, sanitizedGenerations, sanitizedAborted };
}
//# sourceMappingURL=pg-partition.js.map