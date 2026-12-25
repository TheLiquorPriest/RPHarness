// CONTRACT-SPEC §§2.2,2.7,8.2. Pi multiplex is the CAS authority. Publish the
// workflow's rewindable index and revision in the same Pi Durable transaction.
import type { Context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type ConversationId, type Harness, type Tx } from "@earendil-works/pi-durable";
import { type Static } from "@earendil-works/pi-schema";
import { canSeatObserve, mutateMuxArtifact, MuxArtifactDocFamily, MuxArtifactPartDocFamily, MuxSeatsDocToken, promoteArtifacts, resolveLineageDocument,
  type MuxArtifactAction, type MuxArtifactDoc, type MuxArtifactPartDoc, type MuxArtifactResult } from "pi-multiplex";
import type { Sql } from "postgres";
import type { ArtifactMeta, ArtifactMutationResult, ArtifactMutationSchema, ArtifactReadView, MuxArtifactLockState, MuxPartReadiness } from "rp-harness/contracts";
import { ActorState } from "../../core/actors/registry.ts";
import { Artifacts, WorkflowObligations, listSessionArtifacts, readSessionArtifact } from "../../tools/room/workflow.ts";
import { project } from "./views.ts";
import { seatId, type Multiplex } from "./index.ts";
import { createPostgresStorageResolver, lineageOf } from "./postgres.ts";

type ArtifactAmendmentState = {
  id: string;
  lockState: MuxArtifactLockState;
  lockedRevision: number;
  draftRevision: number;
  amendingBy?: string;
  parts: Record<string, { basedOnArtifactRevision?: number; feedsFromSectionIds?: string[]; readiness: MuxPartReadiness }>;
};
export const ArtifactAmendments = defineDocFamily<ArtifactAmendmentState, ArtifactAmendmentState>({
  kind: "rph.artifact.amendment", version: 1, scope: "session", family: true, initial: seed => seed, checkpointWhen: () => true,
});

const Revision = defineDocFamily<{ text: string }, string>({
  scope: "conversation", history: "rewindable", fork: "asOf", version: 1, checkpointWhen: () => true,
  kind: "rph.artifact.revision", family: true, initial: text => ({ text }),
});
type Mutation = Static<typeof ArtifactMutationSchema>;
type Amend = Extract<Mutation, { action: "beginAmend" | "relockAmend" | "cancelAmend" }>;
function actionOf(input: Exclude<Mutation, Amend>, actor: string): MuxArtifactAction {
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

async function publish(tx: Tx, conversationId: ConversationId, artifact: MuxArtifactDoc, parts: MuxArtifactPartDoc[],
  state?: ArtifactAmendmentState) {
  const { id, revision, kind, locked } = artifact;
  const item: ArtifactMeta = { id, kind, revision, locked, ...(state && lockInfo(state)) };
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

function lockInfo({ lockState, lockedRevision, draftRevision }: ArtifactAmendmentState) {
  return { lockState, lockedRevision, draftRevision };
}

function readiness(state: ArtifactAmendmentState) {
  return Object.fromEntries(Object.entries(state.parts).map(([id, part]) => [id, part.readiness]));
}

function initialState(id: string, artifact?: MuxArtifactDoc): ArtifactAmendmentState {
  const released = artifact?.releasedThroughPart ? artifact.partOrder.indexOf(artifact.releasedThroughPart) : -1;
  return { id, lockState: artifact?.locked ? "locked" : "drafting",
    lockedRevision: artifact?.locked ? artifact.revision : 0, draftRevision: artifact?.revision ?? 1,
    parts: Object.fromEntries((artifact?.partOrder ?? []).map((key, i) =>
      [key, { readiness: i <= released ? "released" : artifact?.locked ? "anchored" : "drafting" }])) };
}

// A failed second or later Pi action must roll back the entire transaction,
// including the intermediate unlock and the amendment audit entry.
class MutationRejected extends Error {
  constructor(readonly result: ArtifactMutationResult) { super(result.error); }
}
async function apply(tx: Tx, action: MuxArtifactAction) {
  const result: MuxArtifactResult = await mutateMuxArtifact(tx, action);
  if (!result.ok) throw new MutationRejected(result);
  return result;
}
function conflict(currentRevision: number): never {
  throw new MutationRejected({ ok: false, error: "conflict_revision", currentRevision });
}

async function amend(tx: Tx, input: Amend, artifact: MuxArtifactDoc, state: ArtifactAmendmentState) {
  const artifactId = artifact.id;
  if (input.action === "beginAmend") {
    if (state.lockState !== "locked" || !artifact.locked) throw new MutationRejected({ ok: false, error: "not_locked" });
    if (input.expectedLockedRevision !== state.lockedRevision) conflict(state.lockedRevision);
    state.lockState = "amending";
    state.amendingBy = input.actorSeatId;
    state.draftRevision = state.lockedRevision + 1;
    return { artifact };
  }
  if (state.lockState !== "amending" || !state.amendingBy)
    throw new MutationRejected({ ok: false, error: "not_amending" });
  if (input.expectedDraftRevision !== state.draftRevision) conflict(state.draftRevision);
  const seatId = state.amendingBy;
  delete state.amendingBy;
  state.lockState = "locked";
  if (input.action === "cancelAmend") {
    state.draftRevision = state.lockedRevision;
    return { artifact };
  }
  const content = input.content ?? input.text;
  if (input.content !== undefined && input.text !== undefined && input.content !== input.text)
    throw new MutationRejected({ ok: false, error: "ambiguous_content" });
  let current = await apply(tx, { action: "amend", artifactId, expectedRevision: artifact.revision,
    seatId, reason: "relockAmend" });
  if (content !== undefined) {
    current = await apply(tx, { action: "upsertPart", artifactId, partId: "body", authorSeatId: seatId,
      content, expectedRevision: current.artifact.revision });
  }
  const locked = await apply(tx, { action: "lock", artifactId, seatId, expectedRevision: current.artifact.revision });
  state.lockedRevision = state.draftRevision;
  const changed = new Set(input.amendedSectionIds);
  for (const [id, part] of Object.entries(state.parts)) {
    if (id === "body" && content !== undefined) continue;
    const overlaps = part.feedsFromSectionIds?.some(section => changed.has(section)) ??
      (changed.size > 0 && part.basedOnArtifactRevision !== undefined && part.basedOnArtifactRevision < state.lockedRevision);
    if (overlaps) part.readiness = "superseded";
    else if (part.readiness !== "superseded" && part.readiness !== "released") part.readiness = "anchored";
  }
  if (content !== undefined) state.parts.body = { readiness: "anchored", basedOnArtifactRevision: state.lockedRevision };
  return { artifact: locked.artifact, part: current.part };
}

async function mutate(tx: Tx, input: Exclude<Mutation, Amend>, actor: string, author: string,
  existing: MuxArtifactDoc | undefined, state: ArtifactAmendmentState) {
  const action = actionOf(input, actor);
  const { artifactId, expectedRevision } = action;
  if (state.lockState === "amending") throw new MutationRejected({ ok: false, error: "amending" });
  if (expectedRevision !== undefined && expectedRevision !== (existing?.revision ?? 0)) conflict(existing?.revision ?? 0);
  let releasing: string[] = [];
  if (action.action === "releaseThrough" && existing) {
    releasing = existing.partOrder.slice(0, existing.partOrder.indexOf(action.partId) + 1);
    if (releasing.some(id => state.parts[id]?.readiness === "superseded"))
      throw new MutationRejected({ ok: false, error: "part_superseded", partReadiness: readiness(state) });
  }
  // Pi v1 locks the whole record. Mutating a downstream part or release
  // boundary takes a short CAS amendment, preserving the logical base lock.
  const locked = existing?.locked && (action.action === "releaseThrough" || input.action === "upsertPart" || input.action === "editPart");
  let current;
  if (locked) {
    const open = await apply(tx, { action: "amend", artifactId, expectedRevision: existing.revision,
      seatId: author, reason: action.action });
    current = await apply(tx, { ...action, expectedRevision: open.artifact.revision });
  } else current = await apply(tx, action);
  if ("text" in input && input.text !== undefined && (action.action === "create" || action.action === "amend"))
    current = await apply(tx, { action: "upsertPart", artifactId, partId: "body", content: input.text,
      authorSeatId: author, expectedRevision: current.artifact.revision });
  const part = current.part;
  if (locked) {
    if (action.action === "releaseThrough") for (const seatId of existing.signOffs)
      current = await apply(tx, { action: "signOff", artifactId, seatId, expectedRevision: current.artifact.revision });
    current = await apply(tx, { action: "lock", artifactId, seatId: existing.lockedBy ?? author,
      expectedRevision: current.artifact.revision });
  }
  const { artifact } = current;
  if (action.action === "lock") {
    state.lockState = "locked";
    state.lockedRevision = state.draftRevision = artifact.revision;
    for (const part of Object.values(state.parts)) if (part.readiness === "drafting") part.readiness = "anchored";
  } else if (action.action === "amend") state.lockState = "drafting";
  if (state.lockState === "drafting" && action.action !== "create") state.draftRevision = artifact.revision;
  if (part) {
    const old = state.parts[part.partId];
    const basedOnArtifactRevision = "basedOnArtifactRevision" in input ? input.basedOnArtifactRevision : undefined;
    const feeds = ("feedsFromSectionIds" in input ? input.feedsFromSectionIds : undefined) ?? old?.feedsFromSectionIds;
    const anchored = state.lockState === "locked" && basedOnArtifactRevision === state.lockedRevision;
    state.parts[part.partId] = {
      ...(basedOnArtifactRevision !== undefined && { basedOnArtifactRevision }),
      ...(feeds && { feedsFromSectionIds: [...feeds] }),
      readiness: anchored ? "anchored" : old?.readiness === "superseded" ? "superseded" : "drafting",
    };
  }
  for (const id of releasing) state.parts[id].readiness = "released";
  return { artifact, part };
}

export async function changeArtifact(harness: Harness, mux: Multiplex, conversationId: ConversationId,
  input: Mutation, ctx: Context): Promise<ArtifactMutationResult> {
  const id = "artifactId" in input ? input.artifactId : input.id;
  const local = !mux.source && await harness.snapshot(MuxArtifactDocFamily, id, ctx);
  try {
    return await harness.commit(async tx => {
      await mux.bind(tx, ctx);
      const actor = seatId((await tx.doc(ActorState, conversationId)).id);
      const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
      const author = ("actorSeatId" in input ? input.actorSeatId : "seatId" in input ? input.seatId
        : "authorSeatId" in input ? input.authorSeatId : undefined) ?? actor;
      if (!Object.hasOwn(seats, author)) throw new Error("seat_missing");
      const existing = mux.source ? await resolveLineageDocument<MuxArtifactDoc>(mux.source, mux.lineage,
        { kind: "mux.artifact", key: id }, ctx) : local ? MuxArtifactDocFamily.parse(copyJson(await tx.doc(MuxArtifactDocFamily, id, null))) : undefined;
      if (!existing && input.action !== "create") return { ok: false, error: "not_found" };
      if (existing && !canSeatObserve(seats[author], existing.membrane)) return { ok: false, error: "not_found" };
      if (existing && "kind" in input && input.kind !== undefined && existing.kind !== input.kind)
        return { ok: false, error: "kind_mismatch" };
      const obligations = await tx.doc(WorkflowObligations, conversationId);
      if (input.action === "create" && obligations.required.some(r => r.id === id && r.kind !== input.kind))
        return { ok: false, error: "kind_mismatch" };
      const state = await tx.doc(ArtifactAmendments, id, initialState(id, existing));
      const { artifact, part } = input.action === "beginAmend" || input.action === "relockAmend" || input.action === "cancelAmend"
        ? await amend(tx, input, existing!, state) : await mutate(tx, input, actor, author, existing, state);
      if (!canSeatObserve(seats[author], artifact.membrane)) throw new Error("artifact_forbidden");
      const parts = await Promise.all(artifact.partOrder.map(async partId => {
        if (part?.partId === partId) return part;
        const key = id + ":" + partId;
        const saved = mux.source ? await resolveLineageDocument<MuxArtifactPartDoc>(mux.source, mux.lineage,
          { kind: "mux.artifact.part", key }, ctx) : await tx.doc(MuxArtifactPartDocFamily, key, null);
        if (!saved) throw new Error("artifact_part_missing");
        return saved;
      }));
      const item = seats[actor] && canSeatObserve(seats[actor], artifact.membrane)
        ? await publish(tx, conversationId, artifact, parts, state) : undefined;
      return { ok: true, artifact, ...(part && { part }), ...(item && { item }), ...lockInfo(state), partReadiness: readiness(state) };
    }, ctx);
  } catch (error) {
    if (error instanceof MutationRejected) return error.result;
    throw error;
  }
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
