import { arr, bool, int, num, obj, opt, str } from "@earendil-works/pi-schema";
import { muxFamily } from "pi-multiplex";
import { seatId as mailboxSeatId } from "../../multiplex/adapter/ids.js";
import { preserveOverlay, resolveOverlay } from "../../multiplex/adapter/overlays.js";
export const MuxLeaseDocFamily = muxFamily("mux.lease", obj({
    channelId: str(), seatId: str(), partitionKey: opt(str()), active: bool(), updatedAt: num(),
    intervals: arr(obj({ joinedAtSeq: int({ minimum: 1 }), partedAtSeq: opt(int({ minimum: 0 })) })),
}));
const prefix = "partition:";
export function partitionTags(lease) {
    return lease.partitionKey === undefined ? {} : { tags: [prefix + lease.partitionKey] };
}
export function partitionOf(message) {
    return message.tags?.find(tag => tag.startsWith(prefix))?.slice(prefix.length);
}
export function inLease(seq, partitionKey, lease) {
    return partitionKey === lease?.partitionKey && (!lease || lease.intervals.some(iv => seq >= iv.joinedAtSeq && (iv.partedAtSeq == null || seq <= iv.partedAtSeq)));
}
export function canReadMessage(message, lease) {
    return inLease(message.seq, partitionOf(message), lease);
}
export function filterMessagesByLease(messages, lease, partitionKey) {
    return messages.filter(m => inLease(m.id, partitionKey, lease));
}
export async function leaseOf(tx, channelId, seatId, mux, ctx, joining = false) {
    seatId = mailboxSeatId(seatId);
    const key = channelId + ":" + seatId;
    const inherited = mux?.source && mux.lineage.ancestry.length && ctx
        ? await resolveOverlay(mux.source, mux.lineage, MuxLeaseDocFamily, key, ctx, true) : undefined;
    // A member predating interval tracking held a lease from sequence one.
    const lease = await tx.doc(MuxLeaseDocFamily, key, inherited ?? {
        channelId, seatId, intervals: joining ? [] : [{ joinedAtSeq: 1 }], active: !joining, updatedAt: Date.now(),
    });
    if (lease.channelId !== channelId || lease.seatId !== seatId)
        throw new Error("lease_mismatch");
    return lease;
}
export async function changeLease(tx, lease, head, join, partitionKey) {
    await preserveOverlay(tx, MuxLeaseDocFamily.definition.kind, lease.channelId + ":" + lease.seatId, lease);
    if (lease.active) {
        const interval = lease.intervals.at(-1);
        if (!interval || interval.partedAtSeq !== undefined)
            throw new Error("lease_not_open");
        interval.partedAtSeq = head;
    }
    else if (!join)
        throw new Error("lease_not_open");
    if (join) {
        lease.intervals.push({ joinedAtSeq: head + 1 });
        if (partitionKey !== undefined)
            lease.partitionKey = partitionKey;
        else
            delete lease.partitionKey;
    }
    lease.active = join;
    lease.updatedAt = Date.now();
}
export async function peersInPartition(tx, channelId, seat, candidates, mux, ctx) {
    const lease = await leaseOf(tx, channelId, seat, mux, ctx);
    if (!lease.active)
        throw new Error("room_member_required");
    const peers = await Promise.all(candidates.map(peer => leaseOf(tx, channelId, peer, mux, ctx)));
    return { lease, peers: peers.filter(p => p.active && p.partitionKey === lease.partitionKey).map(p => p.seatId) };
}
//# sourceMappingURL=leases.js.map