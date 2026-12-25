import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily } from "@earendil-works/pi-durable";
import { int, obj } from "@earendil-works/pi-schema";
import { muxFamily } from "pi-multiplex";
const Clock = muxFamily("rph.mux.clock", obj({ count: int({ minimum: 0 }) }));
const Head = muxFamily("rph.mux.head", obj({}));
const captured = new WeakMap();
const Previous = defineDocFamily({
    kind: "rph.mux.previous", scope: "session", version: 1, family: true, initial: seed => seed,
    checkpointWhen: () => true,
});
const scope = { kind: "session" };
const address = (kind, key) => ({ scope, kind, key });
export async function overlayStamp(storage, ctx) {
    return (await storage.findDocument(address(Head.definition.kind, "head"), "current", ctx))?.id;
}
export async function preserveOverlay(tx, kind, key, value) {
    const id = JSON.stringify([kind, key]);
    const keys = captured.get(tx) ?? new Set();
    if (keys.has(id))
        return;
    keys.add(id);
    if (keys.size === 1) {
        captured.set(tx, keys);
        await tx.retireDoc(Head, "head");
        await tx.doc(Head, "head", {});
    }
    const clock = await tx.doc(Clock, id, { count: 0 });
    await tx.doc(Previous, id + ":" + ++clock.count, copyJson(value));
}
function storeFor(source, sessionId) {
    const store = typeof source === "function" ? source(sessionId) : "get" in source ? source.get(sessionId) : source;
    if (!store)
        throw new Error("lineage_storage_missing");
    return store;
}
async function historical(store, kind, key, at, ctx) {
    const id = JSON.stringify([kind, key]);
    const clock = await store.findDocument(address(Clock.definition.kind, id), "current", ctx);
    if (!clock)
        return;
    let lo = 1, hi = Clock.parse((await store.document(clock.id, "current", ctx))?.value).count;
    let previous;
    while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const record = await store.findDocument(address(Previous.definition.kind, id + ":" + mid), "current", ctx);
        if (!record)
            throw new Error("lineage_history_missing");
        if (record.createdAt > at) {
            previous = record;
            hi = mid - 1;
        }
        else
            lo = mid + 1;
    }
    if (previous) {
        const doc = await store.document(previous.id, "current", ctx);
        if (!doc)
            throw new Error("lineage_value_missing");
        return doc.value;
    }
}
export async function resolveOverlay(source, lineage, token, key, ctx, parentsOnly = false) {
    const kind = token.definition.kind;
    const start = parentsOnly ? lineage.ancestry.length - 1 : lineage.ancestry.length;
    for (let i = start; i >= 0; i--) {
        const slice = lineage.ancestry[i];
        const store = storeFor(source, slice?.sessionId ?? lineage.sessionId);
        const record = await store.findDocument(address(kind, key), slice ? slice.maxSeq : "current", ctx);
        if (!record)
            continue;
        // Read current first. A racing newer write cannot replace it without
        // also adding the matching preimage in that same commit.
        const current = await store.document(record.id, "current", ctx);
        const prior = slice && await historical(store, kind, key, slice.maxSeq, ctx);
        return token.parse(prior ?? current?.value);
    }
}
// Ordinary forks write only a header. When Pi collapses an overlong chain
// it copies only its own families, so retain these two in the child as well.
export async function compactOverlay(tx, source, lineage, token, ctx) {
    const seen = new Set();
    for (const { sessionId, maxSeq } of [...lineage.ancestry].reverse()) {
        const storage = storeFor(source, sessionId);
        let cursor;
        do {
            const page = await storage.scanDocuments({ scope, kind: token.definition.kind, at: maxSeq }, 64, cursor, ctx);
            await Promise.all(page.items.map(async ({ key }) => {
                if (!key || seen.has(key))
                    return;
                seen.add(key);
                const value = await resolveOverlay(source, lineage, token, key, ctx, true);
                if (!value)
                    throw new Error("lineage_value_missing");
                await tx.doc(token, key, value);
            }));
            cursor = page.next;
        } while (cursor);
    }
}
//# sourceMappingURL=overlays.js.map