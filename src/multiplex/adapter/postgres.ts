// CONTRACT-SPEC §2.2. Pi owns immutable ancestor slices and their sequence
// cutoffs. Every read handle borrows the daemon or worker pool for its lifetime.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createSession, type Storage } from "@earendil-works/pi-durable";
import { compactLineageBase, forkSessionLineage, initSessionLineage, MuxLineageDocToken,
  type MuxLineageDoc } from "pi-multiplex";
import type { Sql } from "postgres";
import type { Static } from "@earendil-works/pi-schema";
import type { SessionBranchSchema, SessionSummary } from "rp-harness/contracts";
import type { SessionCatalog } from "../../daemon/catalog/index.ts";
import { deletePostgresSessionData, openPostgresStorage } from "../../storage/postgres/index.ts";
import { MuxLeaseDocFamily } from "../../core/rooms/leases.ts";
import { ArtifactAmendments } from "./amendments.ts";
import { compactOverlay } from "./overlays.ts";

type Branch = Static<typeof SessionBranchSchema>;
export function createPostgresStorageResolver(sql: Sql) {
  const handles = new Map<string, Storage>();
  async function open(id: string) {
    if (!handles.has(id)) handles.set(id, await openPostgresStorage(sql, id, { ownsPool: false }));
    return handles.get(id)!;
  }
  async function bind(lineage: MuxLineageDoc, owner?: Storage) {
    if (owner) handles.set(lineage.sessionId, owner);
    await Promise.all([lineage.sessionId, ...lineage.ancestry.map(a => a.sessionId)].map(open));
    return handles;
  }
  return { bind, open, handles, async close(except?: Storage) {
    await Promise.all([...handles.values()].filter(s => s !== except).map(s => s.close(BACKGROUND_CONTEXT)));
    handles.clear();
  } };
}

export async function lineageOf(storage: Storage, ctx: Context) {
  const record = await storage.findDocument({ scope: { kind: "session" }, kind: "mux.lineage", key: "header" }, "current", ctx);
  return record && MuxLineageDocToken.parse((await storage.document(record.id, "current", ctx))?.value);
}

export async function clonePostgresSession(catalog: SessionCatalog, source: SessionSummary, id: string,
  input: Branch, ctx: Context) {
  const copied = await catalog.cloneSession(source, { id, scope: source.scope, title: input.label });
  if (!copied) throw new Error("session_changed");
  try {
    const storage = await openPostgresStorage(catalog.sql, id);
    const writer = createSession(storage);
    try {
      const previous = await lineageOf(storage, ctx);
      await writer.commit(async tx => {
        const next = { sessionId: id, disposition: input.disposition ?? "live", ...(input.label && { label: input.label }) };
        if (!previous) return initSessionLineage(tx, next);
        const doc = await tx.doc(MuxLineageDocToken, "header", null);
        Object.assign(doc, next, { createdAt: Date.now() });
        if (input.label === undefined) delete doc.label;
      }, ctx);
    } finally { await writer.close(BACKGROUND_CONTEXT); }
    return (await catalog.getSession(id))!;
  } catch (error) {
    await catalog.deleteSession(id);
    throw error;
  }
}

// Publish the catalog row last. Readers cannot observe an incomplete CoW child.
export async function forkPostgresSession(catalog: SessionCatalog, parentSessionId: string, input: Branch, ctx: Context) {
  const source = await catalog.getSession(parentSessionId);
  if (!source) throw new Error("session_missing");
  const id = crypto.randomUUID();
  if (input.mode === "clone") return clonePostgresSession(catalog, source, id, input, ctx);
  const { sql } = catalog;
  const [row] = await sql`SELECT next_seq - 1 AS seq FROM rph_durable_metadata WHERE session_id = ${parentSessionId}`;
  if (!row) throw new Error("session_uninitialized");
  const forkSeq = input.forkSeq ?? Number(row.seq);
  if (forkSeq > Number(row.seq)) throw new Error("invalid_fork_seq");
  const resolver = createPostgresStorageResolver(sql);
  try {
    const parent = await lineageOf(await resolver.open(parentSessionId), ctx);
    if (!parent || parent.sessionId !== parentSessionId || parent.disposition === "discarded") throw new Error("invalid_parent");
    const child = await resolver.open(id);
    const writer = createSession(child, { documentRetentionMs: 0 });
    const now = Date.now();
    try {
      const lineage = await writer.commit(tx => forkSessionLineage(tx, { parentSessionId, sessionId: id,
        parentAncestry: parent.ancestry, forkSeq, disposition: input.disposition ?? "rehearsal",
        ...(input.label !== undefined && { label: input.label }), now }), ctx);
      if (lineage.ancestry.length > 8) {
        await resolver.bind(lineage);
        await writer.commit(async tx => {
          await compactOverlay(tx, resolver.handles, lineage, MuxLeaseDocFamily, ctx);
          await compactOverlay(tx, resolver.handles, lineage, ArtifactAmendments, ctx);
        }, ctx);
        await compactLineageBase(resolver.handles, id, ctx, { session: writer, createStorage: resolver.open });
      }
    } finally { await writer.close(BACKGROUND_CONTEXT); }
    const summary = { id, title: input.label ?? source.title, kind: source.kind, scope: source.scope,
      archived: false, createdAt: now, updatedAt: now };
    if (!await catalog.upsertSession({ ...summary, dbPath: "", meta: { parentSessionId } }, true)) throw new Error("session_exists");
    return summary;
  } catch (error) {
    await deletePostgresSessionData(sql, id);
    throw error;
  } finally { await resolver.close(); }
}
