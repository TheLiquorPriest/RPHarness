import { openLegacyReader, readLegacyDocs } from "./sqlite-migrator.js";
import { indexDocuments } from "./pg-documents.js";
function addTo(map, key, value) {
    const list = map.get(key);
    if (list)
        list.push(value);
    else
        map.set(key, [value]);
}
async function readSeat(db) {
    const meta = await db.get("SELECT next_id, next_seq FROM durable_metadata WHERE singleton=1");
    if (!meta)
        throw new Error("missing_durable_metadata");
    const seat = {
        db, nextId: Number(meta.next_id), nextSeq: Number(meta.next_seq),
        conversations: new Map(), parents: new Map(), children: new Map(),
        tasks: new Map(), taskOwners: new Map(), submissions: new Map(),
        keys: Object.create(null), bindings: new Map(), sessions: new Set(),
        documents: await db.all("SELECT id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at FROM documents ORDER BY id"),
    };
    for (const table of ["tasks", "submissions"]) {
        for (const row of await db.all(`SELECT id, conversation_id FROM ${table} ORDER BY id`)) {
            addTo(seat[table], row.conversation_id, row.id);
            if (table === "tasks")
                seat.taskOwners.set(row.id, row.conversation_id);
        }
    }
    for (const row of await db.all("SELECT id, owner_conversation_id, owner_task_id, record FROM conversations ORDER BY id")) {
        const { parent } = JSON.parse(row.record);
        seat.conversations.set(row.id, row);
        if (parent)
            seat.parents.set(row.id, parent.conversationId);
        const owner = row.owner_conversation_id ?? (row.owner_task_id === null ? undefined : seat.taskOwners.get(row.owner_task_id));
        if (owner !== undefined)
            addTo(seat.children, owner, row.id);
    }
    const keys = seat.documents.filter(doc => doc.scope_kind === "session" && doc.kind === "rph.key" && doc.retired_at === null);
    const values = await readLegacyDocs(db, keys.map(doc => doc.id));
    for (const doc of keys) {
        const { value } = values.get(doc.id);
        if (typeof value.id === "number")
            seat.keys[doc.key_value] = value.id;
    }
    return seat;
}
export async function withSqliteSeat(path, run) {
    const db = await openLegacyReader(path);
    try {
        await db.transaction(async (snapshot) => run(await readSeat(snapshot)));
    }
    finally {
        await db.close();
    }
}
export async function partition(seat, sessionId, target) {
    if (target === undefined)
        return { ids: [...seat.conversations.keys()], documents: seat.documents, replacements: new Map() };
    if (!seat.conversations.has(target))
        throw new Error("missing_target_conversation");
    const owned = new Set();
    let parent = target;
    while (parent !== undefined && !owned.has(parent)) {
        owned.add(parent);
        parent = seat.parents.get(parent);
    }
    const queue = [target];
    for (const id of queue) {
        for (const child of seat.children.get(id) ?? []) {
            if (owned.has(child))
                continue;
            owned.add(child);
            queue.push(child);
        }
    }
    seat.index ??= await indexDocuments(seat);
    return { ids: [...owned], ...seat.index.select(sessionId, target, owned) };
}
//# sourceMappingURL=pg-seat.js.map