// CONTRACT-SPEC §§2,9. A fresh PostgreSQL commit stamp fences each reused
// projection. Cache keys include the viewer, channel and exact page bounds.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { Sql } from "postgres";
import type { MuxLeaseDoc } from "rp-harness/contracts";
import { createPostgresStorageResolver, lineageOf } from "../../multiplex/adapter/postgres.ts";
import { project, summaryOf, type ViewQuery } from "../../multiplex/adapter/views.ts";
import { MuxLeaseDocFamily } from "../../core/rooms/leases.ts";
import { overlayStamp, resolveOverlay } from "../../multiplex/adapter/overlays.ts";

export function multiplexReads(sql: Sql) {
  async function load(args: ViewQuery) {
    const resolver = createPostgresStorageResolver(sql);
    try {
      const lineage = await lineageOf(await resolver.open(args.id), ctx);
      if (!lineage || lineage.sessionId !== args.id) return null;
      const source = await resolver.bind(lineage);
      const reader = source.get(args.id)!;
      const head = await overlayStamp(reader, ctx);
      const leases = new Map<string, MuxLeaseDoc>();
      if (args.limit !== 0) {
        // Fetch keys only for this viewer. The resolver then picks the
        // rightmost incarnation alive at each ancestor's exact fork cutoff.
        const suffix = ":" + args.viewerSeatId;
        const keys = args.channelId !== undefined ? [{ key_value: args.channelId + suffix }]
          : await sql<{ key_value: string }[]>`
            SELECT DISTINCT key_value FROM rph_documents
            WHERE session_id IN ${sql([args.id, ...lineage.ancestry.map(slice => slice.sessionId)])}
              AND scope_kind = 'session' AND owner_id = 0 AND kind = 'mux.lease' AND family = 1
              AND right(key_value, length(${suffix}::text)) = ${suffix}`;
        await Promise.all(keys.map(async ({ key_value: key }) => {
          const lease = await resolveOverlay(source, lineage, MuxLeaseDocFamily, key, ctx);
          if (!lease) return;
          if (lease.seatId !== args.viewerSeatId || lease.channelId + suffix !== key) throw new Error("lease_mismatch");
          leases.set(lease.channelId, lease);
        }));
      }
      const view = await project(source, lineage, args, ctx, leases);
      if (!view) return null;
      // A concurrent join must never be projected using the pre-join map.
      if (head !== await overlayStamp(reader, ctx)) return undefined;
      return { view, summary: summaryOf(view, lineage) };
    } finally { await resolver.close(); }
  }
  async function consistent(args: ViewQuery) {
    // Ordinary speech cannot invalidate a pinned Pi page. Retry only a
    // concurrent change to its lease or amendment data.
    for (;;) {
      const result = await load(args);
      if (result !== undefined) return result;
    }
  }
  type Result = Awaited<ReturnType<typeof consistent>>;
  const cache = new Map<string, { result: Promise<Result>; until: number; bytes: number }>();
  let retained = 0;
  function drop(key: string) {
    retained -= cache.get(key)?.bytes ?? 0;
    cache.delete(key);
  }
  async function read(args: ViewQuery) {
    const { id, viewerSeatId, channelId, beforeSeq, limit } = args;
    const [stamp] = await sql`SELECT m.next_seq, m.xmin FROM rph_durable_metadata m
      JOIN rph_catalog_sessions s ON s.id = m.session_id WHERE m.session_id = ${id}`;
    if (!stamp) return null;
    const key = JSON.stringify([id, stamp.next_seq, stamp.xmin, viewerSeatId, channelId, beforeSeq, limit]);
    const saved = cache.get(key);
    if (saved && saved.until > Date.now()) return saved.result;
    drop(key);
    const entry = { result: consistent(args), until: Infinity, bytes: 0 };
    cache.set(key, entry);
    while (cache.size > 64) drop(cache.keys().next().value!);
    try {
      const value = await entry.result;
      if (cache.get(key) === entry && value) {
        for (const barrier of value.view.activeBarriers) entry.until = Math.min(entry.until, barrier.deadlineAt ?? Infinity);
        entry.bytes = JSON.stringify(value).length * 2;
        retained += entry.bytes;
        while (retained > 4 * 1024 * 1024) drop(cache.keys().next().value!);
      }
      return value;
    } catch (error) {
      if (cache.get(key) === entry) drop(key);
      throw error;
    }
  }
  return read;
}
