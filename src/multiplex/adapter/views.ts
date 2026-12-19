// CONTRACT-SPEC §§2,8–9. Use the same seat projection for Chord, HTTP and
// the idle session overview. Pi filters before producing channel head counts.
import type { Context } from "@earendil-works/chord/context";
import { readMultiplexView } from "pi-multiplex/read-plane";
import type { MuxChannelDoc, MuxLineageDoc, MuxMessageDoc, ReadMultiplexViewResult,
  StorageResolver } from "pi-multiplex";
import type { MultiplexSummary, RoomMessage, RoomSummary } from "rp-harness/contracts";

export function summaryOf(view: ReadMultiplexViewResult, lineage: MuxLineageDoc): MultiplexSummary {
  return { seats: view.seats.length, channels: view.visibleChannels.length, activeBarriers: view.activeBarriers.length,
    lockedArtifacts: view.artifacts.filter(a => a.locked).length, disposition: lineage.disposition,
    ...(lineage.parentSessionId !== undefined && { parentSessionId: lineage.parentSessionId }),
    ...(lineage.label !== undefined && { label: lineage.label }), coordinationSummary: view.coordinationSummary };
}

export function asMessage(message: MuxMessageDoc): RoomMessage {
  const { seq: id, channelId: roomId, fromSeatId: actorId, payload, createdAt: at, delivery, stage } = message;
  const text = typeof payload === "string" ? payload
    : payload && typeof payload === "object" && "text" in payload && typeof payload.text === "string"
      ? payload.text : JSON.stringify(payload);
  return { id, roomId, actorId, text, at, delivery, ...(stage && { stage }) };
}

export function asRoom(channel: MuxChannelDoc, previous?: RoomSummary): RoomSummary {
  return { id: channel.id, archetype: channel.archetype, members: [...channel.members], parts: previous?.parts ?? {},
    revision: previous?.revision ?? 1, messageCount: channel.headMsgSeq };
}

export type ViewQuery = { id: string; viewerSeatId: string; channelId?: string; limit?: number; beforeSeq?: number };
export async function project(source: StorageResolver, { id: sessionId, ...opts }: ViewQuery, ctx: Context) {
  try {
    return await readMultiplexView(source, { sessionId, ...opts, ctx });
  } catch (error) {
    if (error instanceof Error && (error.message === "Unknown viewer" || error.message === "Missing lineage")) return null;
    throw error;
  }
}
