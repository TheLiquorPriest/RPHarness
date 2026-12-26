import { drainStage, MuxBarrierDocFamily, MuxMessageDocFamily, MuxStageDocFamily, resolveLineageDocument } from "pi-multiplex";
import { canonicalizeActorId } from "../../multiplex/adapter/index.js";
import { canReadMessage, leaseOf } from "./leases.js";
import { Waiters } from "./wait-graph.js";
export async function drainLeasedStage(tx, mux, input, seats, ctx) {
    const { byNode } = await tx.doc(Waiters);
    const eligible = async (m, recipient) => {
        for (const seat of [m.fromSeatId, recipient]) {
            const lease = await leaseOf(tx, m.channelId, seat, mux, ctx);
            if (!lease.active || !canReadMessage(m, lease) || m.seq < lease.intervals.at(-1).joinedAtSeq)
                return false;
        }
        return true;
    };
    // Narrow only parked barriers for this drain. Do not rewrite the queues
    // ahead of Pi, which would corrupt the preimage used by older forks.
    const restore = [];
    for (const seatId of input.seatIds ?? Object.keys(seats)) {
        const wait = byNode["actor:" + canonicalizeActorId(seatId)]?.room;
        if (!wait)
            continue;
        const key = input.stage + ":" + seatId;
        const queue = mux.source ? await resolveLineageDocument(mux.source, mux.lineage, { kind: "mux.stage", key }, ctx)
            : await tx.doc(MuxStageDocFamily, key, { seatId, stage: input.stage, pendingMessageKeys: [], updatedAt: Date.now() });
        if (!queue?.pendingMessageKeys.length)
            continue;
        const barrier = await tx.doc(MuxBarrierDocFamily, wait.barrierId, null);
        const targets = [...barrier.targetSeatIds];
        const allowed = new Set();
        for (const key of queue.pendingMessageKeys) {
            const message = mux.source ? await resolveLineageDocument(mux.source, mux.lineage, { kind: "mux.message", key }, ctx)
                : await tx.doc(MuxMessageDocFamily, key, null);
            if (!message)
                throw new Error("room_message_missing");
            if (message.channelId === wait.channelId && targets.includes(message.fromSeatId) &&
                await eligible(message, seatId))
                allowed.add(message.fromSeatId);
        }
        barrier.targetSeatIds = [...allowed];
        restore.push(() => { barrier.targetSeatIds = targets; });
    }
    const drained = await drainStage(tx, input);
    for (const reset of restore)
        reset();
    const batch = [];
    for (const message of drained) {
        const toSeatIds = [];
        for (const recipient of message.toSeatIds ?? [])
            if (await eligible(message, recipient))
                toSeatIds.push(recipient);
        if (toSeatIds.length)
            batch.push({ ...message, toSeatIds });
    }
    return batch;
}
//# sourceMappingURL=stages.js.map