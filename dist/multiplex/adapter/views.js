import { readMultiplexView } from "pi-multiplex/read-plane";
import { canonicalizeActorId } from "./ids.js";
import { canReadMessage } from "../../core/rooms/leases.js";
import { ArtifactAmendments, artifactView } from "./amendments.js";
import { resolveOverlay } from "./overlays.js";
export function summaryOf(view, lineage) {
    return { seats: view.seats.length, channels: view.visibleChannels.length, activeBarriers: view.activeBarriers.length,
        lockedArtifacts: view.artifacts.filter(a => a.locked).length, disposition: lineage.disposition,
        ...(lineage.parentSessionId !== undefined && { parentSessionId: lineage.parentSessionId }),
        ...(lineage.label !== undefined && { label: lineage.label }), coordinationSummary: view.coordinationSummary };
}
export function asMessage(message) {
    const { seq: id, channelId: roomId, fromSeatId: actorId, payload, createdAt: at, delivery, stage } = message;
    const text = typeof payload === "string" ? payload
        : payload && typeof payload === "object" && "text" in payload && typeof payload.text === "string"
            ? payload.text : JSON.stringify(payload);
    return { id, roomId, actorId: canonicalizeActorId(actorId), text, at, delivery, ...(stage && { stage }) };
}
export function asRoom(channel, previous) {
    return { id: channel.id, archetype: channel.archetype, members: [...channel.members], parts: previous?.parts ?? {},
        revision: previous?.revision ?? 1, messageCount: channel.headMsgSeq };
}
export async function project(source, lineage, { id: sessionId, ...opts }, ctx, leases) {
    try {
        if (opts.limit !== 0 && !leases)
            throw new Error("viewer_leases_required");
        const view = await readMultiplexView(source, { sessionId, ...opts, ctx,
            // Pi invokes the projector on raw messages before page compaction.
            // Returning null here lets it fill the page from older eligible rows.
            projector(item) {
                if (!("seq" in item))
                    return item;
                const lease = leases?.get(item.channelId);
                return lease?.active !== false && canReadMessage(item, lease) ? item : null;
            },
        });
        const artifacts = await Promise.all(view.artifacts.map(async (artifact) => artifactView(artifact, await resolveOverlay(source, lineage, ArtifactAmendments, artifact.id, ctx))));
        const amending = artifacts.filter(a => a.lockState === "amending");
        const coordinationSummary = view.coordinationSummary.filter(line => !amending.some(a => line.startsWith("Artifact '" + a.id + "' locked")));
        for (const artifact of amending)
            coordinationSummary.push("Artifact '" + artifact.id + "' being amended");
        return { ...view, artifacts, coordinationSummary };
    }
    catch (error) {
        if (error instanceof Error && (error.message === "Unknown viewer" || error.message === "Missing lineage"))
            return null;
        throw error;
    }
}
//# sourceMappingURL=views.js.map