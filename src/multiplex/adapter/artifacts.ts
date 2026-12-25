// CONTRACT-SPEC §§2.2,2.7,8.2. Pi multiplex is the CAS authority. Publish the
// workflow's rewindable index and revision in the same Pi Durable transaction.
import type { Context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { defineDocFamily, type ConversationId, type Harness, type Tx } from "@earendil-works/pi-durable";
import { compile, type Static } from "@earendil-works/pi-schema";
import { canSeatObserve, mutateMuxArtifact, MuxArtifactActionSchema, MuxArtifactDocFamily, MuxArtifactPartDocFamily, MuxSeatsDocToken, promoteArtifacts, resolveLineageDocument, resolveLineageDocumentsByKind,
  type MuxArtifactAction, type MuxArtifactDoc, type MuxArtifactPartDoc, type MuxArtifactResult } from "pi-multiplex";
import type { Sql } from "postgres";
import type { ArtifactMeta, ArtifactMutationResult, ArtifactMutationSchema, ArtifactReadView } from "rp-harness/contracts";
import { resolveEffectiveActorId, resolveEffectiveActorIdInTx } from "../../core/actors/registry.ts";
import { Artifacts, WorkflowObligations, listSessionArtifacts, readSessionArtifact } from "../../tools/room/workflow.ts";
import { ArtifactAmendments, artifactMeta, artifactView, initialState, lockInfo, readiness,
  type ArtifactAmendmentState } from "./amendments.ts";
export { ArtifactAmendments } from "./amendments.ts";
import { preserveOverlay, resolveOverlay } from "./overlays.ts";
import { seatId, type Multiplex } from "./index.ts";
import { createPostgresStorageResolver, lineageOf } from "./postgres.ts";

const Revision = defineDocFamily<{ text: string }, string>({
  scope: "conversation", history: "rewindable", fork: "asOf", version: 1, checkpointWhen: () => true,
  kind: "rph.artifact.revision", family: true, initial: text => ({ text }),
});
// A Harness without a Storage resolver can snapshot the artifact keys from
// Pi's session catalog, even for a seat with no conversation index yet.
type Keys = { artifacts: string[] };
const Catalog = defineDocFamily<Keys, Keys>({
  kind: "mux.index", scope: "session", version: 1, family: true, initial: seed => seed, checkpointWhen: () => true,
});
type Mutation = Static<typeof ArtifactMutationSchema>;
type Amend = Extract<Mutation, { action: "beginAmend" | "relockAmend" | "cancelAmend" }>;
function actionOf(input: Exclude<Mutation, Amend>, actor: string): MuxArtifactAction {
  if ("artifactId" in input) {
    // Only pass native action fields to Pi's closed schema.
    if (input.action !== "upsertPart" && input.action !== "editPart") return input;
    const { artifactId, partId, content, metadata, expectedRevision, now, authorSeatId, expectedPartRevision } = input;
    const base = { artifactId, partId, content, ...(metadata && { metadata }),
      ...(expectedRevision !== undefined && { expectedRevision }), ...(now !== undefined && { now }) };
    return input.action === "editPart"
      ? { ...base, action: input.action, expectedPartRevision: input.expectedPartRevision, ...(authorSeatId && { authorSeatId }) }
      : { ...base, action: input.action, authorSeatId: input.authorSeatId,
        ...(input.afterPartId !== undefined && { afterPartId: input.afterPartId }),
        ...(expectedPartRevision !== undefined && { expectedPartRevision }) };
  }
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
  state: ArtifactAmendmentState) {
  const item = artifactMeta(artifact, state);
  const key = "artifact:" + artifact.id;
  (await tx.doc(Artifacts, conversationId)).items[key] = item;
  if (state.lockState !== "amending") {
    await tx.doc(Revision, conversationId, key + ":" + artifact.revision, parts.map(p => p.content).join("\n"));
  }
  return item;
}

async function viewerSeat(harness: Harness, conv: ConversationId, ctx: Context) {
  const [effectiveId, roster] = await Promise.all([resolveEffectiveActorId(harness, conv, ctx),
    harness.snapshot(MuxSeatsDocToken, "roster", ctx)]);
  return effectiveId ? roster?.seats[seatId(effectiveId)] : undefined;
}

export async function listArtifacts(harness: Harness, mux: Multiplex, conv: ConversationId, ctx: Context, limit = 100) {
  const source = mux.source;
  const [seat, docs] = await Promise.all([viewerSeat(harness, conv, ctx),
    source ? resolveLineageDocumentsByKind<MuxArtifactDoc>(source, mux.lineage, "mux.artifact", ctx)
      : harness.snapshot(Catalog, "catalog", ctx).then(catalog => Promise.all((catalog?.artifacts ?? []).map(async id => {
        const doc = await harness.snapshot(MuxArtifactDocFamily, id, ctx);
        if (!doc) throw new Error("artifact_missing");
        return doc;
      })))]);
  // List metadata only. No part content is needed to evaluate a lock.
  const shared = new Map<string, ArtifactMeta | null>();
  await Promise.all(docs.map(async doc => {
    const visible = seat && canSeatObserve(seat, doc.membrane);
    shared.set(doc.id, visible ? artifactMeta(doc, source
      ? await resolveOverlay(source, mux.lineage, ArtifactAmendments, doc.id, ctx)
      : await harness.snapshot(ArtifactAmendments, doc.id, ctx)) : null);
  }));
  return listSessionArtifacts(harness, conv, ctx, limit, shared);
}

export async function readArtifact(harness: Harness, mux: Multiplex, conv: ConversationId, id: string, ctx: Context,
  options: { revision?: number; includeHistory?: boolean; historyLimit?: number }): Promise<ArtifactReadView | null> {
  const doc = mux.source ? await resolveLineageDocument<MuxArtifactDoc>(mux.source, mux.lineage,
    { kind: "mux.artifact", key: id }, ctx) : await harness.snapshot(MuxArtifactDocFamily, id, ctx);
  if (!doc) return readSessionArtifact(harness, conv, id, ctx, options);
  const seat = await viewerSeat(harness, conv, ctx);
  if (!seat || !canSeatObserve(seat, doc.membrane)) return null;
  const state = mux.source ? await resolveOverlay(mux.source, mux.lineage, ArtifactAmendments, id, ctx)
    : await harness.snapshot(ArtifactAmendments, id, ctx);
  const meta = artifactMeta(doc, state);
  if (options.revision !== undefined && options.revision !== meta.revision) {
    const past = await readSessionArtifact(harness, conv, id, ctx, options);
    if (!past) return null;
    return { id, kind: past.kind, revision: past.revision, text: past.text, locked: false,
      ...(past.history && { history: past.history }) };
  }
  const parts = await Promise.all(doc.partOrder.map(async partId => {
    const key = id + ":" + partId;
    const part = mux.source ? await resolveLineageDocument<MuxArtifactPartDoc>(mux.source, mux.lineage,
      { kind: "mux.artifact.part", key }, ctx) : await harness.snapshot(MuxArtifactPartDocFamily, key, ctx);
    if (!part || part.artifactId !== id || part.partId !== partId) throw new Error("artifact_part_missing");
    return part;
  }));
  const view = artifactView({ ...doc, parts }, state);
  const text = view.parts.map(p => p.content).join("\n");
  if (!options.includeHistory) return { ...meta, text, parts: view.parts };
  const saved = await readSessionArtifact(harness, conv, id, ctx, options);
  const history = saved?.history?.filter(h => h.revision < meta.revision) ?? [];
  history.push({ revision: meta.revision, text });
  return { ...meta, text, parts: view.parts, history: history.slice(-Math.max(1, Math.min(options.historyLimit ?? 25, 100))) };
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
  const draft = state.draft && ArtifactAmendments.parse(copyJson(state)).draft;
  delete state.amendingBy;
  delete state.draft;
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
  const changed = new Set(input.amendedSectionIds);
  const editedInPass = new Set<string>();
  for (const edit of draft?.edits ?? []) {
    if (edit.artifactId !== artifactId || (edit.action !== "upsertPart" && edit.action !== "editPart"))
      throw new Error("invalid_draft_edit");
    current = await apply(tx, { ...edit, expectedRevision: current.artifact.revision });
    changed.add(edit.partId);
    editedInPass.add(edit.partId);
  }
  if (draft) Object.assign(state.parts, draft.metadata);
  if (content !== undefined) {
    current = await apply(tx, { action: "upsertPart", artifactId, partId: "body", authorSeatId: seatId,
      content, expectedRevision: current.artifact.revision });
    changed.add("body");
    editedInPass.add("body");
    state.parts.body ??= { readiness: "drafting" };
  }
  const locked = await apply(tx, { action: "lock", artifactId, seatId, expectedRevision: current.artifact.revision });
  state.lockedRevision = state.draftRevision = locked.artifact.revision;
  for (const [id, part] of Object.entries(state.parts)) {
    if (editedInPass.has(id)) {
      part.basedOnArtifactRevision = state.lockedRevision;
      part.readiness = "anchored";
    } else if (changed.has(id) || part.feedsFromSectionIds?.some(section => changed.has(section))) {
      part.readiness = "superseded";
    } else if (part.readiness !== "released" && part.readiness !== "superseded") {
      part.readiness = "anchored";
    }
  }
  return { artifact: locked.artifact, part: current.part };
}

type Edit = Extract<MuxArtifactAction, { action: "upsertPart" | "editPart" }>;
const validateAction = compile(MuxArtifactActionSchema);
function dependencies(input: Mutation, old?: ArtifactAmendmentState["parts"][string]) {
  const based = ("basedOnArtifactRevision" in input ? input.basedOnArtifactRevision : undefined) ?? old?.basedOnArtifactRevision;
  const feeds = ("feedsFromSectionIds" in input ? input.feedsFromSectionIds : undefined) ?? old?.feedsFromSectionIds;
  return { ...(based !== undefined && { basedOnArtifactRevision: based }), ...(feeds && { feedsFromSectionIds: [...feeds] }) };
}

// The draft owns only changed parts. Keep the ordered CAS actions as well,
// so Pi validates every intermediate edit and order when the pass commits.
async function stageEdit(tx: Tx, input: Mutation, edit: Edit, artifact: MuxArtifactDoc,
  state: ArtifactAmendmentState, mux: Multiplex, ctx: Context) {
  if (!validateAction.check(edit)) throw new MutationRejected({ ok: false, error: "invalid_draft_edit" });
  const { partId, artifactId } = edit;
  if (Object.hasOwn(Object.prototype, partId)) throw new MutationRejected({ ok: false, error: "invalid_part" });
  state.draft ??= { edits: [], order: [...artifact.partOrder], changed: {}, metadata: {} };
  const { edits, order, changed, metadata } = state.draft;
  let old: MuxArtifactPartDoc | undefined = changed[partId];
  if (!old && order.includes(partId)) {
    const key = artifactId + ":" + partId;
    old = mux.source ? await resolveLineageDocument<MuxArtifactPartDoc>(mux.source, mux.lineage,
      { kind: "mux.artifact.part", key }, ctx) : await tx.doc(MuxArtifactPartDocFamily, key, null);
    if (!old) throw new Error("artifact_part_missing");
  }
  if (!old && edit.action === "editPart") throw new MutationRejected({ ok: false, error: "not_found" });
  const revision = old?.revision ?? 0;
  if (edit.expectedPartRevision !== undefined && edit.expectedPartRevision !== revision) conflict(revision);
  if (edit.action === "upsertPart" && (!old || edit.afterPartId !== undefined)) {
    const after = edit.afterPartId;
    const released = artifact.releasedThroughPart ? order.indexOf(artifact.releasedThroughPart) : -1;
    if ((after !== undefined && (!order.includes(after) || after === partId || order.indexOf(after) < released)) ||
        (old && order.indexOf(partId) <= released)) throw new MutationRejected({ ok: false, error: "invalid_order" });
    if (old) order.splice(order.indexOf(partId), 1);
    order.splice(after === undefined ? order.length : order.indexOf(after) + 1, 0, partId);
  }
  const updatedAt = edit.now ?? Date.now();
  const part = MuxArtifactPartDocFamily.parse(copyJson({ ...old, partId, artifactId, content: edit.content,
    authorSeatId: edit.authorSeatId ?? old?.authorSeatId, revision: revision + 1, updatedAt,
    ...(edit.metadata && { metadata: edit.metadata }) }));
  changed[partId] = part;
  metadata[partId] = { ...dependencies(input, metadata[partId] ?? state.parts[partId]), readiness: "drafting" };
  edits.push({ ...edit, now: updatedAt, expectedPartRevision: revision });
  state.draftRevision++;
  return { artifact, part };
}

async function mutate(tx: Tx, input: Exclude<Mutation, Amend>, actor: string, author: string,
  existing: MuxArtifactDoc | undefined, state: ArtifactAmendmentState, mux: Multiplex, ctx: Context) {
  const action = actionOf(input, actor);
  const { artifactId, expectedRevision } = action;
  const revision = (existing?.revision ?? 0) + (state.draft?.edits.length ?? 0);
  if (expectedRevision !== undefined && expectedRevision !== revision) conflict(revision);
  if ("partId" in action && Object.hasOwn(Object.prototype, action.partId))
    throw new MutationRejected({ ok: false, error: "invalid_part" });
  if (state.lockState === "amending") {
    if (existing && (action.action === "editPart" || action.action === "upsertPart"))
      return stageEdit(tx, input, action, existing, state, mux, ctx);
    throw new MutationRejected({ ok: false, error: "amending" });
  }
  let releasing: string[] = [];
  if (action.action === "releaseThrough" && existing) {
    releasing = existing.partOrder.slice(0, existing.partOrder.indexOf(action.partId) + 1);
    if (releasing.some(id => state.parts[id]?.readiness === "superseded"))
      throw new MutationRejected({ ok: false, error: "part_superseded", partReadiness: readiness(state) });
  }
  // Pi v1 locks the whole record. Mutating a downstream part or release
  // boundary takes a short CAS amendment, preserving the logical base lock.
  const locked = existing?.locked && (action.action === "releaseThrough" || input.action === "upsertPart" ||
    input.action === "editPart" || (action.action === "lock" && Object.values(state.parts).some(p => p.readiness === "superseded")));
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
  if (locked && action.action !== "lock") {
    if (action.action === "releaseThrough") for (const seatId of existing.signOffs)
      current = await apply(tx, { action: "signOff", artifactId, seatId, expectedRevision: current.artifact.revision });
    current = await apply(tx, { action: "lock", artifactId, seatId: existing.lockedBy ?? author,
      expectedRevision: current.artifact.revision });
  }
  const { artifact } = current;
  if (action.action === "lock") {
    state.lockState = "locked";
    state.lockedRevision = state.draftRevision = artifact.revision;
    for (const part of Object.values(state.parts)) if (part.readiness !== "released") part.readiness = "anchored";
  } else if (action.action === "amend") state.lockState = "drafting";
  if (state.lockState === "drafting") state.draftRevision = artifact.revision;
  if (part) {
    const old = state.parts[part.partId];
    const info = dependencies(input, old);
    const anchored = state.lockState === "locked" && "basedOnArtifactRevision" in input &&
      input.basedOnArtifactRevision === state.lockedRevision;
    state.parts[part.partId] = { ...info,
      readiness: anchored ? "anchored" : old?.readiness === "superseded" ? "superseded" : "drafting" };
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
      const effectiveId = await resolveEffectiveActorIdInTx(tx, conversationId);
      const actor = effectiveId ? seatId(effectiveId) : "";
      const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
      const author = ("actorSeatId" in input ? input.actorSeatId : "seatId" in input ? input.seatId
        : "authorSeatId" in input ? input.authorSeatId : undefined) ?? actor;
      if (!author || !Object.hasOwn(seats, author)) throw new Error("seat_missing");
      const existing = mux.source ? await resolveLineageDocument<MuxArtifactDoc>(mux.source, mux.lineage,
        { kind: "mux.artifact", key: id }, ctx) : local ? MuxArtifactDocFamily.parse(copyJson(await tx.doc(MuxArtifactDocFamily, id, null))) : undefined;
      if (!existing && input.action !== "create") return { ok: false, error: "not_found" };
      if (existing && !canSeatObserve(seats[author], existing.membrane)) return { ok: false, error: "not_found" };
      if (existing && "kind" in input && input.kind !== undefined && existing.kind !== input.kind)
        return { ok: false, error: "kind_mismatch" };
      const obligations = await tx.doc(WorkflowObligations, conversationId);
      if (input.action === "create" && obligations.required.some(r => r.id === id && r.kind !== input.kind))
        return { ok: false, error: "kind_mismatch" };
      const inherited = mux.source && mux.lineage.ancestry.length
        ? await resolveOverlay(mux.source, mux.lineage, ArtifactAmendments, id, ctx, true) : undefined;
      const state = await tx.doc(ArtifactAmendments, id, inherited ?? initialState(id, existing));
      if (existing) await preserveOverlay(tx, ArtifactAmendments.definition.kind, id, state);
      const { artifact, part } = input.action === "beginAmend" || input.action === "relockAmend" || input.action === "cancelAmend"
        ? await amend(tx, input, existing!, state) : await mutate(tx, input, actor, author, existing, state, mux, ctx);
      if (!canSeatObserve(seats[author], artifact.membrane)) throw new Error("artifact_forbidden");
      const parts = state.lockState === "amending" ? [] : await Promise.all(artifact.partOrder.map(async partId => {
        const key = id + ":" + partId;
        // Read the transaction's final part, including all edits applied
        // during a relock. An inherited part may still have no local row.
        const inherited = mux.source && mux.lineage.ancestry.length
          ? await resolveLineageDocument<MuxArtifactPartDoc>(mux.source, mux.lineage, { kind: "mux.artifact.part", key }, ctx)
          : undefined;
        return MuxArtifactPartDocFamily.parse(copyJson(await tx.doc(MuxArtifactPartDocFamily, key, inherited ?? null)));
      }));
      const item = seats[actor] && canSeatObserve(seats[actor], artifact.membrane)
        ? await publish(tx, conversationId, artifact, parts, state) : undefined;
      const { locked, ...lock } = lockInfo(state);
      const projected = { ...artifact, locked, revision: artifact.revision + (state.draft?.edits.length ?? 0),
        partOrder: [...state.draft?.order ?? artifact.partOrder] };
      if (!locked) delete projected.lockedBy;
      if (state.draft?.edits.length) projected.signOffs = [];
      return { ok: true, artifact: projected, ...(part && { part }), ...(item && { item }), ...lock, partReadiness: readiness(state) };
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
      const effectiveId = await resolveEffectiveActorIdInTx(tx, conversationId);
      const actor = effectiveId ? seatId(effectiveId) : "";
      const result = await promoteArtifacts(resolver.handles, tx, { ...args, toSessionId: mux.id, ctx });
      const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
      for (const artifact of result) {
        if (!actor || !seats[actor] || !canSeatObserve(seats[actor], artifact.membrane)) throw new Error("artifact_forbidden");
        const sourceState = await resolveOverlay(resolver.handles, from, ArtifactAmendments, artifact.id, ctx);
        if (sourceState?.lockState === "amending") throw new Error("amending");
        const state = await tx.doc(ArtifactAmendments, artifact.id, initialState(artifact.id, artifact));
        if (state.lockState === "amending") throw new Error("amending");
        await preserveOverlay(tx, ArtifactAmendments.definition.kind, artifact.id, state);
        Object.assign(state, sourceState ?? initialState(artifact.id, artifact));
        await publish(tx, conversationId, artifact, artifact.parts, state);
      }
      return result;
    }, ctx);
  } finally { await resolver.close(); }
}
