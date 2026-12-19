// CONTRACT-SPEC §§2,9. A fresh PostgreSQL commit stamp fences each reused
// projection. Cache keys include the viewer, channel and exact page bounds.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createPostgresStorageResolver, lineageOf } from "../../multiplex/adapter/postgres.js";
import { project, summaryOf } from "../../multiplex/adapter/views.js";
export function multiplexReads(sql) {
    async function load(args) {
        const resolver = createPostgresStorageResolver(sql);
        try {
            const lineage = await lineageOf(await resolver.open(args.id), ctx);
            if (!lineage || lineage.sessionId !== args.id)
                return null;
            const view = await project(await resolver.bind(lineage), args, ctx);
            return view && { view, summary: summaryOf(view, lineage) };
        }
        finally {
            await resolver.close();
        }
    }
    const cache = new Map();
    let retained = 0;
    function drop(key) {
        retained -= cache.get(key)?.bytes ?? 0;
        cache.delete(key);
    }
    async function read(args) {
        const { id, viewerSeatId, channelId, beforeSeq, limit } = args;
        const [stamp] = await sql `SELECT m.next_seq, m.xmin FROM rph_durable_metadata m
      JOIN rph_catalog_sessions s ON s.id = m.session_id WHERE m.session_id = ${id}`;
        if (!stamp)
            return null;
        const key = JSON.stringify([id, stamp.next_seq, stamp.xmin, viewerSeatId, channelId, beforeSeq, limit]);
        const saved = cache.get(key);
        if (saved && saved.until > Date.now())
            return saved.result;
        drop(key);
        const entry = { result: load(args), until: Infinity, bytes: 0 };
        cache.set(key, entry);
        while (cache.size > 64)
            drop(cache.keys().next().value);
        try {
            const value = await entry.result;
            if (cache.get(key) === entry && value) {
                for (const barrier of value.view.activeBarriers)
                    entry.until = Math.min(entry.until, barrier.deadlineAt ?? Infinity);
                entry.bytes = JSON.stringify(value).length * 2;
                retained += entry.bytes;
                while (retained > 4 * 1024 * 1024)
                    drop(cache.keys().next().value);
            }
            return value;
        }
        catch (error) {
            if (cache.get(key) === entry)
                drop(key);
            throw error;
        }
    }
    return read;
}
//# sourceMappingURL=multiplex.js.map