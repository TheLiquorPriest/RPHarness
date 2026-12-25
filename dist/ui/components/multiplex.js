import { cleanDisplayName, formatTimestamp } from "./entry-helpers.js";
export const seatKinds = { pi_agent: "AI Agent", human: "Human", external: "External (ACP)" };
export const channelKinds = { public: "Public", private: "Private Whisper", backstage: "Backstage", ruling: "Artifact / Ruling" };
function actorSeatId(id) {
    return id.includes(":") || id.startsWith("actor%") ? "actor%" + encodeURIComponent(id) : id;
}
export function defaultSeat(session) {
    const actor = session.actors.find(a => a.conversationId === session.view.conversation.id);
    return actorSeatId(actor?.id ?? "lead");
}
export function seatName(seat) {
    return cleanDisplayName(seat?.name) ?? (seat ? seatKinds[seat.kind] : "Participant");
}
export function channelName(room) {
    const label = room.metadata?.name ?? room.metadata?.title;
    const name = cleanDisplayName(typeof label === "string" ? label : undefined);
    if (name)
        return name;
    const words = cleanDisplayName(room.id)?.replace(/[-_]+/g, " ");
    return words && /^[\p{L} ]+$/u.test(words)
        ? words.replace(/(^| )\p{L}/gu, c => c.toUpperCase())
        : channelKinds[room.archetype];
}
export function roomSummary(channel) {
    return { id: channel.id, archetype: channel.archetype, members: channel.members,
        messageCount: channel.headMsgSeq, parts: {}, revision: 1 };
}
export function messageText(message) {
    const { payload } = message;
    if (typeof payload === "string")
        return payload;
    if (payload && typeof payload === "object" && "text" in payload && typeof payload.text === "string")
        return payload.text;
    return JSON.stringify(payload);
}
export function stageMessages(view) {
    const seats = new Map(view.seats.map(s => [s.id, s]));
    const channels = new Map(view.visibleChannels.map(c => [c.id, c]));
    return view.messages.flatMap(m => {
        const channel = channels.get(m.channelId);
        if (!channel)
            return [];
        const sender = seats.get(m.fromSeatId);
        return [{ key: JSON.stringify([m.channelId, m.seq]), name: seatName(sender), kind: sender?.kind,
                channel, text: messageText(m), timestamp: formatTimestamp(m.createdAt) }];
    });
}
export function artifactSegments(a) {
    const parts = a.partOrder.length;
    const released = a.releasedThroughPart ? a.partOrder.indexOf(a.releasedThroughPart) + 1 : 0;
    return [a.locked ? "Locked" : "In progress", "Revision " + a.revision,
        parts + (parts === 1 ? " part" : " parts"), a.signOffs.length + " signed off",
        ...(released ? [released + " released"] : [])];
}
export function artifactInfo(a) {
    return artifactSegments(a).join(" · ");
}
const faults = {
    auth_expired: "Sign-in expired", quota_exceeded: "Usage limit reached", process_exited: "Stopped unexpectedly",
    transport_lost: "Connection lost", cancelled: "Cancelled", execution_error: "Couldn’t finish",
};
export function seatHealth(view) {
    const reported = new Map(view.activeBarriers.flatMap(b => Object.values(b.faults)).map(f => [f.seatId, f]));
    return view.seats.map(seat => {
        const fault = reported.get(seat.id);
        return fault ? { ...seat, status: "faulted", lastFault: fault } : seat;
    });
}
export function seatStatus(seat) {
    if (seat.status === "faulted")
        return seat.lastFault ? faults[seat.lastFault.code] : "Unavailable";
    return { idle: "Idle", running: "Working…", parked: "Waiting" }[seat.status];
}
export function coordination(view, live) {
    const seats = new Map(seatHealth(view).map(s => [s.id, s]));
    const channels = new Map(view.visibleChannels.map(c => [c.id, c]));
    const waitSeat = (nodeId) => {
        if (nodeId.startsWith("task:"))
            return;
        return seats.get(nodeId.startsWith("actor:") ? actorSeatId(nodeId.slice(6)) : nodeId);
    };
    const lines = [];
    if (live?.holds?.sessionHold)
        lines.push("Session held");
    for (const roomId of Object.keys(live?.holds?.roomHolds ?? {})) {
        const channel = channels.get(roomId);
        if (channel)
            lines.push(channelName(channel) + " held");
    }
    for (const actorId of Object.keys(live?.holds?.actorHolds ?? {})) {
        const seat = seats.get(actorSeatId(actorId));
        if (seat)
            lines.push(seatName(seat) + " held");
    }
    for (const actor of live?.actors ?? []) {
        if (!actor.standingPaused)
            continue;
        const seat = seats.get(actorSeatId(actor.id));
        if (seat)
            lines.push(seatName(seat) + " paused");
    }
    const waiting = new Set();
    for (const b of view.activeBarriers) {
        if (b.status !== "waiting" || (b.channelId !== undefined && !channels.has(b.channelId)) || !seats.has(b.waitingSeatId)
            || !b.targetSeatIds.every(id => seats.has(id)))
            continue;
        const pending = b.targetSeatIds.filter(id => !b.satisfiedBy.includes(id) && !b.faults[id]);
        if (!pending.length)
            continue;
        const targets = pending.map(id => seatName(seats.get(id)));
        const remaining = b.mode.kind === "quorum" ? b.mode.count - b.satisfiedBy.length : undefined;
        const who = remaining ? remaining + " of " + targets.join(", ") : targets.join(b.mode.kind === "any" ? " or " : " and ");
        waiting.add(b.waitingSeatId);
        lines.push(seatName(seats.get(b.waitingSeatId)) + " is waiting on " + who);
    }
    for (const edge of Object.values(live?.waitGraph?.edges ?? {})) {
        const waiter = waitSeat(edge.waiterNodeId);
        if (!waiter || waiting.has(waiter.id) || !edge.targetNodeIds.length)
            continue;
        const targets = edge.targetNodeIds.map(waitSeat);
        if (targets.some(target => !target))
            continue;
        waiting.add(waiter.id);
        lines.push(seatName(waiter) + " is waiting on " + targets.map(seatName).join(" and "));
    }
    for (const seat of seats.values()) {
        if (seat.status === "idle" || (seat.status === "parked" && waiting.has(seat.id)))
            continue;
        lines.push(seatName(seat) + " · " + seatStatus(seat));
    }
    // Pi's stock lines include raw artifact IDs and unnormalized seat names.
    // Present those records above and in the artifact drawer. Retain human summaries.
    for (const summary of view.coordinationSummary) {
        if (!/^(Seat |Artifact '|All seats idle)/.test(summary) && cleanDisplayName(summary) &&
            !view.artifacts.some(a => summary.includes(a.id)))
            lines.push(summary);
    }
    const locked = view.artifacts.filter(a => a.locked).length;
    if (locked)
        lines.push(locked === 1 ? "1 locked artifact" : locked + " locked artifacts");
    return lines.length ? [...new Set(lines)] : ["All participants ready"];
}
export function cacheStatus(inventory) {
    return inventory.zones?.map(z => {
        const label = cleanDisplayName(z.name)?.replaceAll("_", " ") ?? ["Static", "Session", "Working set", "Latest turn"][z.zone];
        return label + (z.cached === true ? " · Cache locked" : z.cached === false ? " · Not cached" : "");
    }) ?? [];
}
export function lineage(summary) {
    const disposition = summary?.disposition ?? (summary?.parentSessionId ? "rehearsal" : "live");
    const label = {
        rehearsal: "Rehearsal", live: "Live", promoted: "Promoted", discarded: "Discarded",
    }[disposition];
    return { disposition, parent: summary?.parentSessionId, label,
        pillLabel: label + (disposition === "live" ? " branch" : " fork") };
}
export async function forkRehearsal(catalog, client, title) {
    const fork = { mode: "cow", disposition: "rehearsal", label: "Rehearsal: " + title.replace(/^Rehearsal: /, "") };
    const { id, multiplexSummary } = client.getSnapshot();
    if (multiplexSummary)
        return (await catalog.createSession({ parentSessionId: id, fork })).id;
    // A brand new session needs its first worker to initialize Pi's lineage.
    const result = await client.fork(fork);
    if (!result.sessionId)
        throw Error("Couldn’t open the rehearsal.");
    return result.sessionId;
}
export async function promote(catalog, parent, fromSessionId, artifacts) {
    const target = await catalog.openSession(parent);
    try {
        const artifactIds = artifacts.map(a => a.id);
        const promoted = await target.promoteArtifacts({ fromSessionId, artifactIds });
        if (promoted.length !== artifactIds.length)
            throw Error("Some artifacts couldn’t be promoted.");
    }
    finally {
        await target.close();
    }
}
export async function retrySeat(catalog, client, seatId) {
    return client.retrySeat ? client.retrySeat({ seatId }) : catalog.retryWorker({ id: client.getSnapshot().id });
}
//# sourceMappingURL=multiplex.js.map