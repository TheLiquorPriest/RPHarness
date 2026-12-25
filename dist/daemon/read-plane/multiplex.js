// CONTRACT-SPEC §§2,9. A fresh PostgreSQL commit stamp fences each reused
// projection. Cache keys include the viewer, channel and exact page bounds.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createPostgresStorageResolver, lineageOf } from "../../multiplex/adapter/postgres.js";
import { project, summaryOf } from "../../multiplex/adapter/views.js";
import { MuxLeaseDocFamily } from "../../core/rooms/leases.js";
import { overlayStamp, resolveOverlay } from "../../multiplex/adapter/overlays.js";
export function multiplexReads(sql) {
    async function load(args) {
        const resolver = createPostgresStorageResolver(sql);
        try {
            const lineage = await lineageOf(await resolver.open(args.id), ctx);
            if (!lineage || lineage.sessionId !== args.id)
                return null;
            const source = await resolver.bind(lineage);
            const reader = source.get(args.id);
            const head = await overlayStamp(reader, ctx);
            const leases = new Map();
            if (args.limit !== 0) {
                // Fetch keys only for this viewer. The resolver then picks the
                // rightmost incarnation alive at each ancestor's exact fork cutoff.
                const suffix = ":" + args.viewerSeatId;
                const keys = args.channelId !== undefined ? [{ key_value: args.channelId + suffix }]
                    : await sql `
            SELECT DISTINCT key_value FROM rph_documents
            WHERE session_id IN ${sql([args.id, ...lineage.ancestry.map(slice => slice.sessionId)])}
              AND scope_kind = 'session' AND owner_id = 0 AND kind = 'mux.lease' AND family = 1
              AND right(key_value, length(${suffix}::text)) = ${suffix}`;
                await Promise.all(keys.map(async ({ key_value: key }) => {
                    const lease = await resolveOverlay(source, lineage, MuxLeaseDocFamily, key, ctx);
                    if (!lease)
                        return;
                    if (lease.seatId !== args.viewerSeatId || lease.channelId + suffix !== key)
                        throw new Error("lease_mismatch");
                    leases.set(lease.channelId, lease);
                }));
            }
            const view = await project(source, lineage, args, ctx, leases);
            if (!view)
                return null;
            // A concurrent join must never be projected using the pre-join map.
            if (head !== await overlayStamp(reader, ctx))
                return undefined;
            return { view, summary: summaryOf(view, lineage) };
        }
        finally {
            await resolver.close();
        }
    }
    async function consistent(args) {
        // Ordinary speech cannot invalidate a pinned Pi page. Retry only a
        // concurrent change to its lease or amendment data.
        for (;;) {
            const result = await load(args);
            if (result !== undefined)
                return result;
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
        const entry = { result: consistent(args), until: Infinity, bytes: 0 };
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