export const MAX_ROWS = 250;
export const MAX_BYTES = 4 * 1024 * 1024;
export function* chunks(rows, size = 200) {
    for (let i = 0; i < rows.length; i += size)
        yield rows.slice(i, i + size);
}
function* batches(rows, sizeOf) {
    let bytes = 0;
    let batch = [];
    for (const row of rows) {
        const size = sizeOf(row);
        if (batch.length && (batch.length === MAX_ROWS || bytes + size > MAX_BYTES)) {
            yield batch;
            batch = [];
            bytes = 0;
        }
        batch.push(row);
        bytes += size;
    }
    if (batch.length)
        yield batch;
}
export const placeholders = (rows) => rows.map(() => "?").join(",");
export async function* entryPages(db, conversationIds) {
    for (const ids of chunks(conversationIds)) {
        let last = 0;
        while (true) {
            const page = await db.all(`SELECT id, octet_length(record) AS bytes FROM entries
         WHERE conversation_id IN (${placeholders(ids)}) AND id > ? ORDER BY id ASC LIMIT ${MAX_ROWS}`, ...ids, last);
            for (const part of batches(page, r => r.bytes)) {
                yield await db.all(`SELECT id, conversation_id, head, commit_seq, record FROM entries
           WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part.map(r => r.id));
            }
            if (page.length < MAX_ROWS)
                break;
            last = page.at(-1).id;
        }
    }
}
export async function* revisionContentPages(db, rows) {
    for (const part of batches(rows, r => r.bytes)) {
        yield await db.all(`SELECT document_id, seq, kind, version, content FROM document_revisions
       WHERE (document_id, seq) IN (VALUES ${part.map(() => "(?,?)").join(",")})
       ORDER BY document_id ASC, seq ASC`, ...part.flatMap(r => [r.document_id, r.seq]));
    }
}
export async function* revisionPages(db, documentIds) {
    for (const ids of chunks(documentIds)) {
        let remaining = ids;
        let tail;
        while (remaining.length || tail) {
            // With IN and a tuple comparison SQLite only seeks on document_id.
            // Finish the split document separately to seek on both columns on every page.
            const group = tail ? [tail.document_id] : remaining;
            const page = await db.all(`SELECT document_id, seq, octet_length(content) AS bytes FROM document_revisions
         WHERE document_id IN (${placeholders(group)}) AND seq > ?
         ORDER BY document_id, seq LIMIT ${MAX_ROWS}`, ...group, tail?.seq ?? -1);
            yield* revisionContentPages(db, page);
            if (!tail && page.length < MAX_ROWS)
                break;
            if (!tail)
                remaining = remaining.filter(id => id > page.at(-1).document_id);
            tail = page.length === MAX_ROWS ? page.at(-1) : undefined;
        }
    }
}
const columns = {
    tasks: "id, conversation_id, record",
    submissions: "id, conversation_id, request_id, status, record",
    documents: "id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record",
};
async function* recordIds(db, table, ids) {
    for (const group of chunks(ids)) {
        const page = await db.all(`SELECT id, octet_length(record) AS bytes FROM ${table} WHERE id IN (${placeholders(group)}) ORDER BY id`, ...group);
        for (const part of batches(page, r => r.bytes))
            yield part.map(r => r.id);
    }
}
export async function* documentMetadataPages(db, ids) {
    for await (const part of recordIds(db, "documents", ids)) {
        yield await db.all(`SELECT id, record FROM documents WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part);
    }
}
export async function* recordPages(db, table, ids) {
    for await (const part of recordIds(db, table, ids)) {
        yield await db.all(`SELECT ${columns[table]} FROM ${table} WHERE id IN (${placeholders(part)}) ORDER BY id`, ...part);
    }
}
function bindBytes(row) {
    let bytes = 0;
    for (const value of Object.values(row)) {
        if (value !== null)
            bytes += Buffer.byteLength(String(value), "utf8");
    }
    return bytes;
}
const recordType = { conversations: "conversation", entries: "entry", tasks: "task", submissions: "submission", documents: "document" };
export async function insertRows(tx, table, sessionId, rows) {
    for (const page of batches(rows, row => bindBytes(row) + Buffer.byteLength(sessionId))) {
        const batch = page.map(row => ({ session_id: sessionId, ...row }));
        // Pi claims each record ID with its write. Recreate those claims from the selected
        // rows instead of loading every entry's ID into a seat-wide set.
        if (table !== "document_revisions") {
            const claims = batch.map(row => ({ session_id: sessionId, id: row.id, record_type: recordType[table] }));
            await tx `INSERT INTO rph_record_ids ${tx(claims)} ON CONFLICT (session_id, id) DO NOTHING`;
        }
        await tx `INSERT INTO ${tx("rph_" + table)} ${tx(batch)} ON CONFLICT DO NOTHING`;
    }
}
//# sourceMappingURL=pg-pages.js.map