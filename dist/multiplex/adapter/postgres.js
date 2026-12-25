// CONTRACT-SPEC §2.2. Pi owns immutable ancestor slices and their sequence
// cutoffs. Every read handle borrows the daemon or worker pool for its lifetime.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { compactLineageBase, forkSessionLineage, initSessionLineage, MuxLineageDocToken } from "pi-multiplex";
import { deletePostgresSessionData, openPostgresStorage } from "../../storage/postgres/index.js";
import { MuxLeaseDocFamily } from "../../core/rooms/leases.js";
import { ArtifactAmendments } from "./amendments.js";
import { compactOverlay } from "./overlays.js";
export function createPostgresStorageResolver(sql) {
    const handles = new Map();
    async function open(id) {
        if (!handles.has(id))
            handles.set(id, await openPostgresStorage(sql, id, { ownsPool: false }));
        return handles.get(id);
    }
    async function bind(lineage, owner) {
        if (owner)
            handles.set(lineage.sessionId, owner);
        await Promise.all([lineage.sessionId, ...lineage.ancestry.map(a => a.sessionId)].map(open));
        return handles;
    }
    return { bind, open, handles, async close(except) {
            await Promise.all([...handles.values()].filter(s => s !== except).map(s => s.close(BACKGROUND_CONTEXT)));
            handles.clear();
        } };
}
export async function lineageOf(storage, ctx) {
    const record = await storage.findDocument({ scope: { kind: "session" }, kind: "mux.lineage", key: "header" }, "current", ctx);
    return record && MuxLineageDocToken.parse((await storage.document(record.id, "current", ctx))?.value);
}
export async function clonePostgresSession(catalog, source, id, input, ctx) {
    const copied = await catalog.cloneSession(source, { id, scope: source.scope, title: input.label });
    if (!copied)
        throw new Error("session_changed");
    try {
        const storage = await openPostgresStorage(catalog.sql, id);
        const writer = createSession(storage);
        try {
            const previous = await lineageOf(storage, ctx);
            await writer.commit(async (tx) => {
                const next = { sessionId: id, disposition: input.disposition ?? "live", ...(input.label && { label: input.label }) };
                if (!previous)
                    return initSessionLineage(tx, next);
                const doc = await tx.doc(MuxLineageDocToken, "header", null);
                Object.assign(doc, next, { createdAt: Date.now() });
                if (input.label === undefined)
                    delete doc.label;
            }, ctx);
        }
        finally {
            await writer.close(BACKGROUND_CONTEXT);
        }
        return (await catalog.getSession(id));
    }
    catch (error) {
        await catalog.deleteSession(id);
        throw error;
    }
}
// Publish the catalog row last. Readers cannot observe an incomplete CoW child.
export async function forkPostgresSession(catalog, parentSessionId, input, ctx) {
    const source = await catalog.getSession(parentSessionId);
    if (!source)
        throw new Error("session_missing");
    const id = crypto.randomUUID();
    if (input.mode === "clone")
        return clonePostgresSession(catalog, source, id, input, ctx);
    const { sql } = catalog;
    const [row] = await sql `SELECT next_seq - 1 AS seq FROM rph_durable_metadata WHERE session_id = ${parentSessionId}`;
    if (!row)
        throw new Error("session_uninitialized");
    const forkSeq = input.forkSeq ?? Number(row.seq);
    if (forkSeq > Number(row.seq))
        throw new Error("invalid_fork_seq");
    const resolver = createPostgresStorageResolver(sql);
    try {
        const parent = await lineageOf(await resolver.open(parentSessionId), ctx);
        if (!parent || parent.sessionId !== parentSessionId || parent.disposition === "discarded")
            throw new Error("invalid_parent");
        const child = await resolver.open(id);
        const writer = createSession(child, { documentRetentionMs: 0 });
        const now = Date.now();
        try {
            const lineage = await writer.commit(tx => forkSessionLineage(tx, { parentSessionId, sessionId: id,
                parentAncestry: parent.ancestry, forkSeq, disposition: input.disposition ?? "rehearsal",
                ...(input.label !== undefined && { label: input.label }), now }), ctx);
            if (lineage.ancestry.length > 8) {
                await resolver.bind(lineage);
                await writer.commit(async (tx) => {
                    await compactOverlay(tx, resolver.handles, lineage, MuxLeaseDocFamily, ctx);
                    await compactOverlay(tx, resolver.handles, lineage, ArtifactAmendments, ctx);
                }, ctx);
                await compactLineageBase(resolver.handles, id, ctx, { session: writer, createStorage: resolver.open });
            }
        }
        finally {
            await writer.close(BACKGROUND_CONTEXT);
        }
        const summary = { id, title: input.label ?? source.title, kind: source.kind, scope: source.scope,
            archived: false, createdAt: now, updatedAt: now };
        if (!await catalog.upsertSession({ ...summary, dbPath: "", meta: { parentSessionId } }, true))
            throw new Error("session_exists");
        return summary;
    }
    catch (error) {
        await deletePostgresSessionData(sql, id);
        throw error;
    }
    finally {
        await resolver.close();
    }
}
//# sourceMappingURL=postgres.js.map