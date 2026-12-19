import { readMultiplexView } from "pi-multiplex/read-plane";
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
    return { id, roomId, actorId, text, at, delivery, ...(stage && { stage }) };
}
export function asRoom(channel, previous) {
    return { id: channel.id, archetype: channel.archetype, members: [...channel.members], parts: previous?.parts ?? {},
        revision: previous?.revision ?? 1, messageCount: channel.headMsgSeq };
}
export async function project(source, { id: sessionId, ...opts }, ctx) {
    try {
        return await readMultiplexView(source, { sessionId, ...opts, ctx });
    }
    catch (error) {
        if (error instanceof Error && (error.message === "Unknown viewer" || error.message === "Missing lineage"))
            return null;
        throw error;
    }
}
//# sourceMappingURL=views.js.map