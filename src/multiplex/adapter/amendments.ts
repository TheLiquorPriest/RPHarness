// CONTRACT-SPEC §§2.2,2.7. Pi multiplex v1 locks the entire artifact.
// Stage named edits separately until the whole pass can commit through
// mutateMuxArtifact. Cancellation never rewrites the locked parts.
import { arr, int, map, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { muxFamily, MuxArtifactActionSchema, MuxArtifactPartDocSchema, type MuxArtifactDoc,
  type MuxArtifactView } from "pi-multiplex";
import { MuxArtifactLockStateSchema, MuxPartReadinessSchema, type ArtifactMeta } from "rp-harness/contracts";

const partState = obj({ basedOnArtifactRevision: opt(int({ minimum: 1 })), feedsFromSectionIds: opt(arr(str())),
  readiness: MuxPartReadinessSchema });
const amendment = obj({
  id: str(), lockState: MuxArtifactLockStateSchema, lockedRevision: int(), draftRevision: int(),
  amendingBy: opt(str()), parts: map(partState),
  draft: opt(obj({ edits: arr(MuxArtifactActionSchema), order: arr(str()),
    changed: map(MuxArtifactPartDocSchema), metadata: map(partState) })),
});
export type ArtifactAmendmentState = Static<typeof amendment>;
export const ArtifactAmendments = muxFamily("rph.artifact.amendment", amendment);

export function initialState(id: string, artifact?: MuxArtifactDoc): ArtifactAmendmentState {
  const released = artifact?.releasedThroughPart ? artifact.partOrder.indexOf(artifact.releasedThroughPart) : -1;
  return { id, lockState: artifact?.locked ? "locked" : "drafting",
    lockedRevision: artifact?.locked ? artifact.revision : 0, draftRevision: artifact?.revision ?? 1,
    parts: Object.fromEntries((artifact?.partOrder ?? []).map((key, i) =>
      [key, { readiness: i <= released ? "released" : artifact?.locked ? "anchored" : "drafting" }])) };
}

export function lockInfo({ lockState, lockedRevision, draftRevision }: ArtifactAmendmentState) {
  return { locked: lockState === "locked", lockState, lockedRevision, draftRevision };
}

export function readiness(state: ArtifactAmendmentState) {
  return Object.fromEntries(Object.entries({ ...state.parts, ...state.draft?.metadata }).map(([id, part]) => [id, part.readiness]));
}

export function artifactMeta(artifact: MuxArtifactDoc, state = initialState(artifact.id, artifact)): ArtifactMeta {
  return { id: artifact.id, kind: artifact.kind, revision: artifact.revision + (state.draft?.edits.length ?? 0),
    ...lockInfo(state), partReadiness: readiness(state) };
}

export function artifactView(artifact: MuxArtifactView, state = initialState(artifact.id, artifact)) {
  const partOrder = state.draft?.order ?? artifact.partOrder;
  const saved = new Map(artifact.parts.map(part => [part.partId, part]));
  const parts = partOrder.map(id => {
    const part = state.draft?.changed[id] ?? saved.get(id);
    if (!part) throw new Error("artifact_part_missing");
    return { ...part, ...(state.draft?.metadata[id] ?? state.parts[id]) };
  });
  const view = { ...artifact, ...artifactMeta(artifact, state), partOrder, parts };
  if (!view.locked) delete view.lockedBy;
  if (state.draft?.edits.length) view.signOffs = [];
  return view;
}
