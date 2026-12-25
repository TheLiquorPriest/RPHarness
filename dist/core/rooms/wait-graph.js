// CONTRACT-SPEC §§2.3–2.6. Pi Durable owns signals and task lifetimes.
// A session graph connects waits across independent tasks and conversations,
// beyond the scheduler's parent-child joins.
import { PluginError } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, defineSignal, LiveDoc, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { arr, lit, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { MuxBarrierDocFamily, MuxSeatsDocToken, SeatFaultRecordSchema } from "pi-multiplex";
import { RoomMessageSchema } from "rp-harness/contracts";
import { ActorState } from "../actors/state.js";
const session = { scope: "session", version: 1, checkpointWhen: () => true };
export const WaitGraph = defineDoc({
    ...session, kind: "rph.wait-graph", initial: () => ({ edges: {}, revision: 0 }),
});
const cycle = obj({ kind: lit("cycle_detected"), cyclePath: arr(str()),
    brokenEdge: obj({ fromNodeId: str(), toNodeId: str() }) });
const wake = union([cycle,
    obj({ kind: lit("room_idle"), channelId: opt(str()), idleSeats: arr(str()),
        parkedOnHumanSeats: arr(str()), faultedSeats: arr(SeatFaultRecordSchema) }),
    obj({ kind: lit("preempted"), reason: oneOf(["urgent_steer", "priority_escalation"]), message: RoomMessageSchema }),
]);
export const WaitGraphWakeSignal = defineSignal({ name: "rph.wait.wake", version: 1, schema: wake });
// Keep scheduler addresses and barrier bookkeeping out of the public graph.
export const Waiters = defineDoc({
    ...session, kind: "rph.waiters", initial: () => ({ byNode: {} }),
});
const Interrupted = defineDocFamily({
    ...session, kind: "rph.wait.interrupted", family: true, initial: seed => seed,
});
export function waitPriority(id, standing) {
    return id === ROOT_CONVERSATION_ID ? 100 : standing ? 50 : 10;
}
export async function assertNotHelperAncestorWait(tx, conversationId, targetConversationIds) {
    if (!targetConversationIds.length || (await tx.doc(ActorState, conversationId)).standing)
        return;
    const first = await tx.conversation(conversationId);
    if (!first?.owner)
        return;
    const seen = new Set([conversationId]);
    const targets = new Set(targetConversationIds);
    const pending = [first];
    while (pending.length) {
        const { owner, parent } = pending.pop();
        const task = owner && await tx.task(owner.taskId);
        for (const id of [owner?.conversationId, task?.conversationId, parent?.conversationId]) {
            if (!id || seen.has(id))
                continue;
            if (targets.has(id))
                throw new PluginError("helper_ancestor_wait_forbidden", "helper_ancestor_wait_forbidden");
            seen.add(id);
            const next = await tx.conversation(id);
            if (next)
                pending.push(next);
        }
    }
}
// The committed graph is acyclic. Only a path back to the new waiter can
// close a cycle. Keep parent links instead of copying the path at every hop.
function findCycle(edges, incoming, removed) {
    const start = incoming.waiterNodeId;
    const parent = new Map();
    const stack = [start];
    while (stack.length) {
        const node = stack.pop();
        const edge = node === start ? incoming : edges[node];
        if (!edge || removed.has(node))
            continue;
        for (const target of edge.targetNodeIds) {
            if (target === start) {
                const path = [start, node];
                while (path.at(-1) !== start)
                    path.push(parent.get(path.at(-1)));
                return path.reverse();
            }
            if (!parent.has(target)) {
                parent.set(target, node);
                stack.push(target);
            }
        }
    }
}
// Pi has already installed the barrier when waitForMessages returns a park.
// Cancel it on every other exit. Pi prunes cancelled barriers on its next
// mailbox advance and ignores them in the meantime.
export async function cancelBarrier(tx, id) {
    const barrier = await tx.doc(MuxBarrierDocFamily, id, null);
    if (barrier.status === "waiting")
        barrier.status = "cancelled";
    const seat = (await tx.doc(MuxSeatsDocToken, "roster", null)).seats[barrier.waitingSeatId];
    if (seat?.status === "parked" || seat?.status === "idle") {
        const run = seat.conversationId && (await tx.doc(LiveDoc, seat.conversationId)).run;
        seat.status = run ? "running" : "idle";
    }
}
export async function clearWaitEdge(tx, waiterNodeId, signalKey) {
    const graph = await tx.doc(WaitGraph);
    const edge = graph.edges[waiterNodeId];
    if (!edge || (signalKey !== undefined && edge.signalKey !== signalKey))
        return false;
    const { byNode } = await tx.doc(Waiters);
    const room = byNode[waiterNodeId]?.room;
    if (room)
        await cancelBarrier(tx, room.barrierId);
    delete byNode[waiterNodeId];
    delete graph.edges[waiterNodeId];
    graph.revision++;
    return true;
}
// Capture live drafts before a Pi mailbox advance can signal a task.
// Afterwards only the finished barriers need graph cleanup. Pi has already
// removed them from its active list and reset their parked seats to idle.
export async function prepareMailboxAdvance(tx, nodes) {
    const graph = await tx.doc(WaitGraph);
    const { byNode } = await tx.doc(Waiters);
    const roster = await tx.doc(MuxSeatsDocToken, "roster", null);
    const finish = [];
    for (const node of nodes) {
        const room = byNode[node]?.room;
        if (!room)
            continue;
        const barrier = await tx.doc(MuxBarrierDocFamily, room.barrierId, null);
        const id = barrier.waitingSeatId;
        const conv = roster.seats[id]?.conversationId;
        const running = conv && !!(await tx.doc(LiveDoc, conv)).run;
        finish.push(() => {
            if (barrier.status === "waiting")
                return;
            if (running && roster.seats[id]?.status === "idle")
                roster.seats[id].status = "running";
            delete byNode[node];
            delete graph.edges[node];
            graph.revision++;
        });
    }
    return () => { for (const clear of finish)
        clear(); };
}
export async function signalWaiters(tx, deliveries) {
    // All task reads must start before the first signal stages a table write.
    const results = await Promise.all(deliveries.map(({ taskId, signalKey, payload }) => tx.signal(taskId, WaitGraphWakeSignal, signalKey, payload)));
    for (const result of results) {
        if (result === "invalid" || result === "not_found")
            throw new Error("wait_signal_" + result);
    }
}
export async function registerWaitEdge(tx, edge, opts = {}) {
    const graph = await tx.doc(WaitGraph);
    const { byNode } = await tx.doc(Waiters);
    const id = edge.waiterNodeId;
    const previous = graph.edges[id];
    if (previous && previous.signalKey !== edge.signalKey)
        throw new Error("wait_already_active");
    const victims = new Map();
    const removed = new Set();
    // A fan-out can close multiple independent cycles. Decide all of them
    // before committing any eviction, in case the incoming wait must yield.
    for (;;) {
        const cyclePath = findCycle(graph.edges, edge, removed);
        if (!cyclePath)
            break;
        let index = 0, victim = edge;
        for (let i = 1; i < cyclePath.length - 1; i++) {
            const candidate = graph.edges[cyclePath[i]];
            if (candidate.priority < victim.priority ||
                (candidate.priority === victim.priority && candidate.createdAt > victim.createdAt)) {
                victim = candidate;
                index = i;
            }
        }
        const brokenEdge = { fromNodeId: victim.waiterNodeId, toNodeId: cyclePath[index + 1] };
        if (!index)
            return { ok: false, status: "cycle_detected", cyclePath, brokenEdge };
        removed.add(victim.waiterNodeId);
        victims.set(victim.waiterNodeId, { edge: { ...victim, targetNodeIds: [...victim.targetNodeIds] },
            payload: { kind: "cycle_detected", cyclePath, brokenEdge } });
    }
    const deliveries = [];
    const callbacks = [];
    for (const [node, { edge: victim, payload }] of victims) {
        const taskId = byNode[node]?.taskId;
        const room = byNode[node]?.room;
        if (room)
            await cancelBarrier(tx, room.barrierId);
        delete graph.edges[node];
        delete byNode[node];
        if (opts.onVictim)
            callbacks.push(() => opts.onVictim(victim, payload.cyclePath, payload.brokenEdge));
        else if (taskId)
            deliveries.push({ taskId, signalKey: victim.signalKey, payload });
        else
            await tx.doc(Interrupted, victim.signalKey, payload);
    }
    graph.edges[id] = edge;
    byNode[id] = { ...(opts.taskId && { taskId: opts.taskId }), ...(opts.room && { room: opts.room }) };
    graph.revision++;
    if (callbacks.length)
        await Promise.all(callbacks.map(fn => fn()));
    else
        await signalWaiters(tx, deliveries);
    return { ok: true };
}
// A host join has no Pi task to signal. Observe its own committed interruption
// before registration so even an immediate eviction reaches the joining call.
export async function hostWait(harness, ctx, prepare, run) {
    const signalKey = "join:" + crypto.randomUUID();
    const interrupted = Promise.withResolvers();
    let closed = false;
    const changes = harness.observeCommits({
        advance({ changes }) {
            for (const c of changes) {
                if (c.type === "document" && c.kind === "change" && c.record.kind === Interrupted.definition.kind &&
                    c.record.key === signalKey)
                    interrupted.resolve(c.value);
            }
        },
        // Pi rejects outstanding submission and task waits on session close.
        end() { closed = true; },
    });
    let node;
    try {
        const registered = await harness.commit(async (tx) => {
            const edge = await prepare(tx, signalKey);
            if (!edge.targetNodeIds.length)
                return { ok: true };
            node = edge.waiterNodeId;
            return registerWaitEdge(tx, edge);
        }, ctx);
        if (!registered.ok)
            return { kind: "cycle_detected", cyclePath: registered.cyclePath,
                brokenEdge: registered.brokenEdge };
        return await run(interrupted.promise, async (target) => {
            if (!node)
                return;
            await harness.commit(async (tx) => {
                const graph = await tx.doc(WaitGraph);
                const edge = graph.edges[node];
                if (edge?.signalKey !== signalKey || !edge.targetNodeIds.includes(target))
                    return;
                edge.targetNodeIds = edge.targetNodeIds.filter(id => id !== target);
                graph.revision++;
            }, ctx);
        });
    }
    finally {
        changes.detach();
        if (node && !closed)
            await harness.commit(async (tx) => {
                await clearWaitEdge(tx, node, signalKey);
                await tx.retireDoc(Interrupted, signalKey);
            }, BACKGROUND_CONTEXT);
    }
}
//# sourceMappingURL=wait-graph.js.map