// CONTRACT-SPEC §§2.2,8.2. Pi multiplex is the CAS authority. Publish the
// workflow's rewindable index and revision in the same Pi Durable transaction.
import type { Context } from "@earendil-works/chord/context";
import { defineDocFamily, type ConversationId, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import { canSeatObserve, mutateMuxArtifact, MuxSeatsDocToken, promoteArtifacts, resolveLineageDocument,
  type MuxArtifactAction, type MuxArtifactDoc, type MuxArtifactPartDoc, type MuxArtifactResult } from "pi-multiplex";
import type { Sql } from "postgres";
import type { ArtifactMeta, ArtifactMutationSchema, ArtifactReadView } from "rp-harness/contracts";
import { ActorState } from "../../core/actors/registry.ts";
import { Artifacts, WorkflowObligations, listSessionArtifacts, readSessionArtifact } from "../../tools/room/workflow.ts";
import { project } from "./views.ts";
import { seatId, type Multiplex } from "./index.ts";
import { createPostgresStorageResolver, lineageOf } from "./postgres.ts";

const Revision = defineDocFamily<{ text: string }, string>({
  scope: "conversation", history: "rewindable", fork: "asOf", version: 1, checkpointWhen: () => true,
  kind: "rph.artifact.revision", family: true, initial: text => ({ text }),
});
type Mutation = Static<typeof ArtifactMutationSchema>;
function actionOf(input: Mutation, actor: string): MuxArtifactAction {
  if (input.action === "beginAmend" || input.action === "relockAmend" || input.action === "cancelAmend") {
    throw new Error("amend_workflow_unwired");
  }
  if ("artifactId" in input) return input;
  const { id: artifactId, action, revision, expectedRevision = revision } = input;
  if (revision !== undefined && expectedRevision !== revision) throw new Error("ambiguous_revision");
  const base = { artifactId, ...(expectedRevision !== undefined && { expectedRevision }) };
  switch (action) {
    case "create": return { ...base, action, kind: input.kind, ...(input.membrane && { membrane: input.membrane }) };
    case "revise": return { ...base, action: "upsertPart", partId: "body", authorSeatId: input.authorSeatId ?? actor,
      content: input.text, ...(input.expectedPartRevision !== undefined && { expectedPartRevision: input.expectedPartRevision }) };
    case "upsertPart":
    case "editPart": {
      const part = { ...base, partId: input.partId, content: "text" in input ? input.text : input.content,
        ...(input.metadata && { metadata: input.metadata }) };
      return input.action === "editPart" ? { ...part, action: input.action, expectedPartRevision: input.expectedPartRevision,
        ...(input.authorSeatId && { authorSeatId: input.authorSeatId }) }
        : { ...part, action: input.action, authorSeatId: input.authorSeatId,
          ...(input.afterPartId && { afterPartId: input.afterPartId }),
          ...(input.expectedPartRevision !== undefined && { expectedPartRevision: input.expectedPartRevision }) };
    }
    case "releaseThrough": return { ...base, action, partId: input.partId };
    case "signOff": case "lock": return { ...base, action, seatId: input.seatId ?? actor };
    case "amend":
      if (!expectedRevision) throw new Error("revision_required");
      return { ...base, action, reason: input.reason, expectedRevision, seatId: input.seatId ?? actor };
  }
}

async function publish(tx: Tx, conversationId: ConversationId, artifact: MuxArtifactDoc, parts: MuxArtifactPartDoc[]) {
  const { id, revision, kind, locked } = artifact;
  const item: ArtifactMeta = { id, kind, revision, locked };
  const key = "artifact:" + id;
  (await tx.doc(Artifacts, conversationId)).items[key] = item;
  await tx.doc(Revision, conversationId, key + ":" + revision, parts.map(p => p.content).join("\n"));
  return item;
}

// A branch initially owns only its lineage. Read visible inherited parts from
// the same Pi projection as the idle catalog without copying revisions on fork.
async function branchArtifacts(harness: Harness, mux: Multiplex, conv: ConversationId, ctx: Context) {
  if (!mux.source || !mux.lineage.ancestry.length) return [];
  const actor = (await harness.snapshot(ActorState, conv, ctx))?.id;
  if (!actor) return [];
  return (await project(mux.source, { id: mux.id, viewerSeatId: seatId(actor), limit: 0 }, ctx))?.artifacts ?? [];
}

export async function listArtifacts(harness: Harness, mux: Multiplex, conv: ConversationId, ctx: Context, limit = 100) {
  const [list, inherited] = await Promise.all([listSessionArtifacts(harness, conv, ctx, limit),
    branchArtifacts(harness, mux, conv, ctx)]);
  if (!inherited.length) return list;
  const items = new Map(list.items.map(item => [item.id, item]));
  const local = await harness.snapshot(Artifacts, conv, ctx);
  for (const { id, kind, revision, locked } of inherited) {
    if (local?.items["artifact:" + id]) continue;
    items.set(id, { id, kind, revision, locked });
    list.total++;
  }
  list.items = [...items.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, Math.max(1, Math.min(limit, 500)));
  return list;
}

export async function readArtifact(harness: Harness, mux: Multiplex, conv: ConversationId, id: string, ctx: Context,
  options: { revision?: number; includeHistory?: boolean; historyLimit?: number }): Promise<ArtifactReadView | null> {
  const local = await readSessionArtifact(harness, conv, id, ctx, options);
  if (local) return local;
  const inherited = (await branchArtifacts(harness, mux, conv, ctx)).find(a => a.id === id);
  if (!inherited || (options.revision !== undefined && options.revision !== inherited.revision)) return null;
  const { kind, revision, locked } = inherited;
  const text = inherited.parts.map(p => p.content).join("\n");
  return { id, kind, revision, locked, text, ...(options.includeHistory && { history: [{ revision, text }] }) };
}

export async function changeArtifact(harness: Harness, mux: Multiplex, conversationId: ConversationId,
  input: Mutation, ctx: Context) {
  const actor = seatId((await harness.snapshot(ActorState, conversationId, ctx))?.id ?? "lead");
  const action = actionOf(input, actor);
  const id = action.artifactId;
  return harness.commit(async tx => {
    await mux.bind(tx, ctx);
    const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
    const author = ("seatId" in action ? action.seatId : "authorSeatId" in input ? input.authorSeatId : undefined) ?? actor;
    if (!Object.hasOwn(seats, author)) throw new Error("seat_missing");
    const existing = mux.source && await resolveLineageDocument<MuxArtifactDoc>(mux.source, mux.lineage,
      { kind: "mux.artifact", key: id }, ctx);
    if (existing && !canSeatObserve(seats[author], existing.membrane)) return { ok: false, error: "not_found" };
    if (existing && "kind" in input && input.kind !== undefined && existing.kind !== input.kind)
      return { ok: false, error: "kind_mismatch" };
    const obligations = await tx.doc(WorkflowObligations, conversationId);
    if (action.action === "create" && obligations.required.some(r => r.id === id && r.kind !== action.kind))
      return { ok: false, error: "kind_mismatch" };
    let result: MuxArtifactResult = await mutateMuxArtifact(tx, action);
    if (!result.ok) return result;
    if (!canSeatObserve(seats[author], result.artifact.membrane)) throw new Error("artifact_forbidden");
    if ("text" in input && input.text !== undefined && (action.action === "create" || action.action === "amend")) {
      result = await mutateMuxArtifact(tx, { action: "upsertPart", artifactId: id, partId: "body", content: input.text,
        authorSeatId: author, expectedRevision: result.artifact.revision });
      if (!result.ok) throw new Error(result.error);
    }
    const { artifact, part } = result;
    const parts = await Promise.all(artifact.partOrder.map(async partId => {
      if (part?.partId === partId) return part;
      const saved = mux.source && await resolveLineageDocument<MuxArtifactPartDoc>(mux.source, mux.lineage,
        { kind: "mux.artifact.part", key: id + ":" + partId }, ctx);
      if (!saved) throw new Error("artifact_part_missing");
      return saved;
    }));
    const item = canSeatObserve(seats[actor], artifact.membrane)
      ? await publish(tx, conversationId, artifact, parts) : undefined;
    return { ...result, ...(item && { item }) };
  }, ctx);
}

export async function promote(harness: Harness, mux: Multiplex, sql: Sql | undefined, conversationId: ConversationId,
  args: { fromSessionId: string; artifactIds: string[] }, ctx: Context) {
  if (!sql) throw new Error("postgres_required");
  const resolver = createPostgresStorageResolver(sql);
  try {
    const [source] = await sql`SELECT id FROM rph_catalog_sessions WHERE id = ${args.fromSessionId}`;
    if (!source) throw new Error("session_missing");
    const from = await lineageOf(await resolver.open(args.fromSessionId), ctx);
    if (!from || from.parentSessionId !== mux.id) throw new Error("invalid_parent");
    await resolver.bind(from);
    await resolver.bind(mux.lineage);
    return await harness.commit(async tx => {
      await mux.bind(tx, ctx);
      const result = await promoteArtifacts(resolver.handles, tx, { ...args, toSessionId: mux.id, ctx });
      const actor = seatId((await tx.doc(ActorState, conversationId)).id);
      const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
      for (const artifact of result) {
        if (!seats[actor] || !canSeatObserve(seats[actor], artifact.membrane)) throw new Error("artifact_forbidden");
        await publish(tx, conversationId, artifact, artifact.parts);
      }
      return result;
    }, ctx);
  } finally { await resolver.close(); }
}
