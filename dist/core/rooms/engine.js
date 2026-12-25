import { defineDoc, defineDocFamily, defineTask, LiveDoc } from "@earendil-works/pi-durable";
import { addChannelMember, canSeatObserveChannel, canSeatObserveMessage, createChannel, drainStage, MuxBarrierDocFamily, MuxChannelDocFamily, MuxCursorDocFamily, MuxMessageDocFamily, MuxStageDocFamily, MuxSeatsDocToken, MuxWaitSignal, parkSeatTurn, postChannelMessage, removeChannelMember, resolveLineageDocument, resolveLineageDocumentsByKind, updateSeatStatus, waitForMessages } from "pi-multiplex";
import { asMessage, asRoom, project } from "../../multiplex/adapter/views.js";
import { actorIdOf, seatId } from "../../multiplex/adapter/index.js";
import { resolveAttachments, recordEvidence } from "../../context/index.js";
import { activeRunEpoch, Actors, ActorState, recordRunEpochSubmission, recordRunEpochTask, RunEpochRegistry } from "../actors/registry.js";
import { assertNotHelperAncestorWait, cancelBarrier, clearWaitEdge, registerWaitEdge, signalWaiters, Waiters, WaitGraph, WaitGraphWakeSignal, waitPriority } from "./wait-graph.js";
const session = { version: 1, scope: "session", checkpointWhen: () => true };
const family = { ...session, family: true };
export const MuxLeaseDocFamily = defineDocFamily({
    ...family, kind: "mux.lease", initial: seed => seed,
});
export function filterMessagesByLease(messages, lease) {
    return messages.filter(m => !lease || lease.intervals.some(iv => m.id >= iv.joinedAtSeq && (iv.partedAtSeq == null || m.id <= iv.partedAtSeq)));
}
function leaseOf(tx, channelId, seatId) {
    // A member predating interval tracking held its original lease from sequence one.
    return tx.doc(MuxLeaseDocFamily, channelId + ":" + seatId, {
        channelId, seatId, intervals: [{ joinedAtSeq: 1 }], active: true, updatedAt: Date.now(),
    });
}
// Read just the common gate identity. The gate tools own the full records,
// including their private arguments and approval decisions.
function gate(kind) {
    return defineDoc({
        ...session, kind, initial: () => ({ byTask: {} }),
    });
}
const approvals = gate("rph.pending-approvals"), questions = gate("rph.pending-questions");
async function quiescence(tx) {
    const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
    const human = new Set([...Object.values((await tx.doc(approvals)).byTask),
        ...Object.values((await tx.doc(questions)).byTask)].map(g => g.conversationId).filter(Boolean));
    const live = new Map();
    return async (channelId, targets) => {
        const idleSeats = [], parkedOnHumanSeats = [], faultedSeats = [];
        for (const id of targets) {
            const seat = seats[id];
            if (!seat)
                throw new Error("seat_missing");
            if (seat.status === "faulted") {
                if (!seat.lastFault)
                    throw new Error("seat_fault_missing");
                faultedSeats.push({ ...seat.lastFault });
            }
            else if (seat.conversationId && human.has(seat.conversationId))
                parkedOnHumanSeats.push(id);
            else {
                const conv = seat.conversationId;
                if (conv && !live.has(conv))
                    live.set(conv, !!(await tx.doc(LiveDoc, conv)).run);
                if (conv && seat.kind === "pi_agent" ? live.get(conv) : seat.status !== "idle")
                    return;
                idleSeats.push(id);
            }
        }
        return { channelId, idleSeats, parkedOnHumanSeats, faultedSeats };
    };
}
export async function notifyQuiescence(tx) {
    const graph = await tx.doc(WaitGraph);
    const nodes = Object.values(graph.edges).filter(edge => edge.kind === "room_listen");
    if (!nodes.length)
        return;
    const { byNode } = await tx.doc(Waiters);
    const check = await quiescence(tx);
    const { byId } = await tx.doc(Rooms);
    const deliveries = [];
    for (const { waiterNodeId, signalKey } of nodes) {
        const waiter = byNode[waiterNodeId];
        if (!waiter?.taskId || !waiter.room)
            continue;
        const { taskId, room } = waiter;
        // A matching message already won the race, even if the tool has not resumed.
        const barrier = await tx.doc(MuxBarrierDocFamily, room.barrierId, null);
        if (barrier.status !== "waiting") {
            await clearWaitEdge(tx, waiterNodeId, signalKey);
            continue;
        }
        const channel = byId["room:" + room.channelId];
        const member = channel && visibleRoom(channel, barrier.waitingSeatId);
        if (member && !room.wakeOnQuiescence)
            continue;
        const peers = member ? room.seatIds.filter(id => visibleRoom(channel, id)) : [];
        const status = await check(room.channelId, peers);
        if (!status)
            continue;
        deliveries.push({ taskId, signalKey, payload: { kind: "room_idle", ...status } });
        await clearWaitEdge(tx, waiterNodeId);
    }
    await signalWaiters(tx, deliveries);
}
async function clearDeliveredWaits(tx, recipients) {
    const { byNode } = await tx.doc(Waiters);
    for (const recipient of recipients) {
        const node = "actor:" + actorIdOf(recipient);
        const room = byNode[node]?.room;
        if (room && (await tx.doc(MuxBarrierDocFamily, room.barrierId, null)).status !== "waiting")
            await clearWaitEdge(tx, node);
    }
}
export const Rooms = defineDoc({
    ...session, kind: "rph.rooms", initial: () => ({ byId: {} }),
});
const Speech = defineDocFamily({ ...family, kind: "rph.room.message", initial: seed => seed });
const Part = defineDocFamily({ ...family, kind: "rph.room.part", initial: text => ({ text }) });
export const RoomInbox = defineDocFamily({
    ...family, kind: "rph.room.inbox", initial: () => ({ received: 0 }),
});
export { MuxWaitSignal as RoomSpeechSignal };
const inboxKey = (id) => "actor:" + id;
const complete = { status: "terminal", outcome: { status: "completed", result: null } };
export const RoomDelivery = defineTask({
    name: "rph.room.delivery", version: 1, initial: () => ({ phase: "deliver" }),
    phases: {
        async deliver({ input, state }, runtime, ctx) {
            const { recipientSeatId, runEpochId, message, content, evidence, wake, urgent } = input;
            const recipient = state.checkpoint.recipient ?? input.recipient;
            const conversation = await runtime.conversation(recipient, ctx);
            if (!conversation)
                throw new Error("actor_missing");
            await runtime.commit(async (tx) => {
                if (runEpochId && (await tx.doc(RunEpochRegistry)).epochs[runEpochId]?.silentAborted)
                    return { status: "terminal", outcome: { status: "aborted" } };
                if (recipientSeatId) {
                    const current = (await tx.doc(Actors)).byId["actor:" + actorIdOf(recipientSeatId)];
                    if (!current)
                        throw new Error("actor_missing");
                    if (current.conversationId !== recipient)
                        return { status: "running", checkpoint: { phase: "deliver", recipient: current.conversationId } };
                    const lease = await leaseOf(tx, message.roomId, recipientSeatId);
                    if (!filterMessagesByLease([message], lease).length)
                        throw new Error("room_member_required");
                }
                const inbox = await tx.doc(RoomInbox, inboxKey(recipient), null);
                const { id, actorId, roomId } = message;
                const data = { roomId, id, actorId, ...(runEpochId && { runEpochId }), text: message.text, urgent, evidence,
                    ...(evidence.length ? { attachment: evidence[0].state } : {}) };
                const entry = { kind: "rph.room.speech", data };
                const receipt = await conversation.admit(tx, wake
                    ? { type: "input", entry, content, whenBusy: urgent ? "steer" : "followUp", onAbort: "keep",
                        ...(message.delivery === "steer" && { whenIdle: "reject" }) }
                    : { type: "write", entry: { ...entry, model: [{ role: "user", content, timestamp: message.at }] } });
                if (runEpochId)
                    await recordRunEpochSubmission(tx, runEpochId, recipient, receipt);
                inbox.received++;
                await recordEvidence(tx, recipient, String(receipt), evidence);
                return complete;
            }, ctx);
        },
    },
    async abort(_, runtime, ctx) {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
});
function knot(id) {
    const match = /^play\/([^/]+)\/([^/]+)$/.exec(id);
    if (!match)
        return undefined;
    return match[2].includes("+") ? match[2].split("+") : [match[1], match[2]];
}
export function visibleRoom(room, actor) {
    return (room.observers ?? room.members).includes(actor);
}
export function emptyRoom(id) {
    return { id, members: [], parts: {}, revision: 0, messageCount: 0 };
}
function requireMember(doc, actor) {
    if (!visibleRoom(doc, actor))
        throw new Error("room_member_required");
}
export function createRoomEngine(harness, actors, mux, guidance, limits = {}) {
    async function change(ctx, fn) {
        return harness.commit(async (tx) => {
            await mux.bind(tx, ctx);
            return fn(tx, (await tx.doc(Rooms)).byId, (await tx.doc(MuxSeatsDocToken, "roster", null)).seats);
        }, ctx);
    }
    function index(byId, seats, channel) {
        const key = "room:" + channel.id;
        const doc = asRoom(channel, byId[key]);
        doc.revision = (byId[key]?.revision ?? 0) + 1;
        doc.observers = channel.members.filter(id => canSeatObserveChannel(seats[id], channel));
        byId[key] = doc;
    }
    async function initialize(ctx) {
        const existing = Object.values((await harness.snapshot(Rooms, ctx)).byId);
        const inherited = mux.lineage.ancestry.length && mux.source && !existing.length
            ? await resolveLineageDocumentsByKind(mux.source, mux.lineage, "mux.channel", ctx) : [];
        if (inherited.length)
            await change(ctx, async (_, byId, seats) => {
                for (const channel of inherited)
                    index(byId, seats, channel);
            });
        // Keep the original room intact until its immutable speech has been
        // imported. The committed channel head resumes a partial import exactly.
        for (const room of existing) {
            if (room.archetype)
                continue;
            const { id, messageCount } = room;
            const saved = await harness.snapshot(MuxChannelDocFamily, id, ctx);
            const members = room.members.map(seatId);
            const channel = saved ?? await change(ctx, tx => createChannel(tx, { id, members,
                archetype: knot(id) ? "private" : "public" }));
            for (let start = channel.headMsgSeq + 1; start <= messageCount; start += 32) {
                const page = await Promise.all(Array.from({ length: Math.min(32, messageCount - start + 1) }, (_, i) => harness.snapshot(Speech, "room:" + id + ":" + (start + i), ctx)));
                await change(ctx, async (tx) => {
                    for (const old of page) {
                        if (!old)
                            throw new Error("room_message_missing");
                        const fromSeatId = seatId(old.actorId);
                        const former = !members.includes(fromSeatId);
                        if (former)
                            await addChannelMember(tx, id, fromSeatId);
                        await postChannelMessage(tx, { channelId: id, fromSeatId, delivery: "passive", payload: old.text, now: old.at });
                        if (former)
                            await removeChannelMember(tx, id, fromSeatId);
                    }
                });
            }
            await change(ctx, async (_, byId, seats) => {
                index(byId, seats, { ...channel, headMsgSeq: messageCount });
                byId["room:" + id].revision = room.revision;
            });
        }
    }
    async function create(input, ctx) {
        return change(ctx, async (tx, byId, seats) => {
            const channel = await createChannel(tx, input);
            for (const key of channel.members)
                await leaseOf(tx, channel.id, key);
            index(byId, seats, channel);
            return channel;
        });
    }
    async function view(id, actor, ctx) {
        const room = (await harness.snapshot(Rooms, ctx))?.byId["room:" + id];
        if (!room)
            throw new Error("room_missing");
        requireMember(room, seatId(actor));
        return room;
    }
    async function messages(id, actor, ctx, before, limit = 50) {
        const room = await view(id, actor, ctx);
        const viewerSeatId = seatId(actor);
        const lease = await harness.snapshot(MuxLeaseDocFamily, id + ":" + viewerSeatId, ctx);
        if (!lease && mux.source) {
            const result = await project(mux.source, { id: mux.id, viewerSeatId, channelId: id, limit,
                ...(before !== undefined && { beforeSeq: before }) }, ctx);
            if (!result?.visibleChannels.length)
                throw new Error("room_member_required");
            return result.messages.map(asMessage);
        }
        const seat = (await harness.snapshot(MuxSeatsDocToken, "roster", ctx)).seats[viewerSeatId];
        // Projected multiplex pages renumber gaps. Use immutable source sequences
        // for lease comparisons and skip entire gaps between membership intervals.
        const page = [];
        const queues = new Map();
        const intervals = lease?.intervals ?? [{ joinedAtSeq: 1 }];
        for (let i = intervals.length - 1; i >= 0 && page.length < limit; i--) {
            const interval = intervals[i];
            let end = Math.min(room.messageCount, (before ?? Infinity) - 1, interval.partedAtSeq ?? Infinity);
            while (end >= interval.joinedAtSeq && page.length < limit) {
                const count = Math.min(32, end - interval.joinedAtSeq + 1, limit - page.length);
                const rows = await Promise.all(Array.from({ length: count }, (_, offset) => {
                    const key = id + ":" + (end - offset);
                    return mux.source ? resolveLineageDocument(mux.source, mux.lineage, { kind: "mux.message", key }, ctx)
                        : harness.snapshot(MuxMessageDocFamily, key, ctx);
                }));
                for (const m of rows) {
                    if (!m || !canSeatObserveMessage(seat, m))
                        continue;
                    if (m.delivery === "staged" && m.stage && m.fromSeatId !== viewerSeatId) {
                        const key = m.stage + ":" + viewerSeatId;
                        if (!queues.has(key)) {
                            const queue = mux.source ? await resolveLineageDocument(mux.source, mux.lineage, { kind: "mux.stage", key }, ctx) : await harness.snapshot(MuxStageDocFamily, key, ctx);
                            queues.set(key, new Set(queue?.pendingMessageKeys));
                        }
                        if (queues.get(key).has(id + ":" + m.seq))
                            continue;
                    }
                    page.push(asMessage(m));
                }
                end -= count;
            }
        }
        return filterMessagesByLease(mux.source ? page : page.reverse(), lease);
    }
    async function addMember(id, actorId, ctx, options) {
        const allowed = knot(id);
        if (allowed && !allowed.includes(actorId))
            throw new Error("room_member_required");
        const key = seatId(actorId);
        const roster = await harness.snapshot(MuxSeatsDocToken, "roster", ctx);
        if (!roster?.seats[key])
            await actors.ensure({ id: actorId }, ctx);
        return change(ctx, async (tx, byId, seats) => {
            const current = byId["room:" + id];
            if (current?.members.includes(key)) {
                const lease = await leaseOf(tx, id, key);
                if (options?.partitionKey !== undefined && lease.partitionKey !== options.partitionKey) {
                    lease.partitionKey = options.partitionKey;
                    lease.updatedAt = Date.now();
                }
                return false;
            }
            const channel = current ? await addChannelMember(tx, id, key)
                : await createChannel(tx, { id, archetype: allowed ? "private" : "public", members: [key] });
            const lease = await tx.doc(MuxLeaseDocFamily, id + ":" + key, {
                channelId: id, seatId: key, intervals: [], active: false, updatedAt: Date.now(),
            });
            // A first-time member has no readable backlog. Seed Pi's cursor at
            // the join boundary. Existing cursors keep earlier unread intervals.
            if (!lease.intervals.length)
                await tx.doc(MuxCursorDocFamily, key + ":" + id, {
                    channelId: id, seatId: key, lastReadSeq: channel.headMsgSeq, updatedAt: Date.now(),
                });
            lease.intervals.push({ joinedAtSeq: channel.headMsgSeq + 1 });
            lease.active = true;
            lease.updatedAt = Date.now();
            if (options?.partitionKey !== undefined)
                lease.partitionKey = options.partitionKey;
            else
                delete lease.partitionKey;
            index(byId, seats, channel);
            return true;
        });
    }
    async function deliver(tx, seats, message, recipients, content, evidence, urgent = false, runEpochId) {
        const tasks = [];
        const roster = (await tx.doc(Actors)).byId;
        for (const key of recipients) {
            const seat = seats[key];
            if (seat.status === "faulted" || key === message.fromSeatId)
                continue;
            if (seat.kind !== "pi_agent") {
                if (message.delivery === "staged") {
                    const turn = await parkSeatTurn(tx, { targetSeatId: key, kind: "turn_input",
                        prompt: message.payload, metadata: { channelId: message.channelId, seq: message.seq } });
                    await mux.turns.park(tx, message.channelId, turn);
                }
                continue;
            }
            const recipient = roster["actor:" + actorIdOf(key)]?.conversationId;
            if (!recipient)
                throw new Error("actor_missing");
            const task = await tx.createTask(RoomDelivery, { recipient, recipientSeatId: key,
                ...(runEpochId && { runEpochId }), message: asMessage(message), content,
                wake: message.delivery !== "passive", urgent: urgent || message.delivery === "steer", evidence }, { conversationId: recipient, ownership: { kind: "conversation" }, background: true });
            if (runEpochId)
                await recordRunEpochTask(tx, runEpochId, task);
            tasks.push(task);
        }
        return tasks;
    }
    async function wait(tasks, ctx) {
        for (const task of await Promise.all(tasks.map(task => harness.waitForTask(task, ctx)))) {
            if (task.state.outcome.status !== "completed")
                throw new Error("room_delivery_failed");
        }
    }
    async function ensureLocal(recipients, ctx) {
        if (!mux.lineage.ancestry.length)
            return;
        const roster = (await harness.snapshot(MuxSeatsDocToken, "roster", ctx)).seats;
        for (const key of recipients) {
            const id = actorIdOf(key);
            if (roster[key]?.kind === "pi_agent" && !await actors.find(id, ctx))
                await actors.ensure({ id, name: roster[key].name }, ctx);
        }
    }
    async function say(actorId, speech, ctx) {
        const direct = [...new Set(Array.isArray(speech.to) ? speech.to : [speech.to])];
        const members = [...new Set([actorId, ...direct])].sort();
        const id = speech.room ?? (speech.to === "*" ? "play/default" : "play/default/" + members.join("+"));
        if (!speech.room && speech.to !== "*") {
            await change(ctx, async (tx, byId, seats) => {
                if (byId["room:" + id])
                    return;
                if (members.some(member => !seats[seatId(member)]))
                    throw new Error("actor_missing");
                index(byId, seats, await createChannel(tx, { id, members: members.map(seatId), archetype: "private" }));
            });
        }
        const before = await view(id, actorId, ctx);
        const sender = seatId(actorId);
        const recipients = speech.to === "*" ? (before.observers ?? before.members).filter(m => m !== sender) : direct.map(seatId);
        for (const to of recipients)
            requireMember(before, to);
        const delivery = speech.delivery ?? (speech.wake === false ? "passive" : "wake");
        if (delivery !== "staged")
            await ensureLocal(recipients, ctx);
        const attached = await resolveAttachments(guidance, speech.attach ?? [], limits);
        const at = Date.now();
        const content = await guidance.prompt("inbox", { words: { items: [{
                        from: actorId, text: speech.text, window: id, urgent: speech.urgent || delivery === "steer", at, attached,
                    }] } });
        const { message, tasks } = await change(ctx, async (tx, byId, seats) => {
            const room = byId["room:" + id];
            const senderConv = seats[sender]?.conversationId;
            const runEpochId = senderConv && await activeRunEpoch(tx, senderConv);
            if (runEpochId && (await tx.doc(RunEpochRegistry)).epochs[runEpochId]?.silentAborted)
                throw new Error("epoch_aborted");
            const preempt = [];
            if (delivery === "steer" || speech.urgent) {
                const graph = await tx.doc(WaitGraph);
                const { byNode } = await tx.doc(Waiters);
                for (const to of recipients) {
                    if (to === sender)
                        continue;
                    const node = "actor:" + actorIdOf(to);
                    const edge = graph.edges[node], taskId = byNode[node]?.taskId;
                    if (edge?.kind !== "room_listen" || !taskId)
                        continue;
                    // Disarm the ordinary mailbox signal before advancing the channel.
                    preempt.push({ signalKey: edge.signalKey, taskId });
                    await clearWaitEdge(tx, node);
                }
            }
            if (delivery === "steer") {
                for (const to of recipients) {
                    const seat = seats[to];
                    if (seat.kind !== "pi_agent" || !seat.conversationId || seat.status === "faulted")
                        continue;
                    const running = (await tx.doc(LiveDoc, seat.conversationId)).run;
                    if (running && seat.status === "idle")
                        await updateSeatStatus(tx, to, "running");
                    if (!running && seat.status === "running")
                        await updateSeatStatus(tx, to, "idle");
                }
            }
            const result = await postChannelMessage(tx, { channelId: id, fromSeatId: sender, toSeatIds: recipients,
                delivery, ...(speech.stage !== undefined && { stage: speech.stage }), payload: speech.text, now: at });
            await signalWaiters(tx, preempt.map(waiter => ({ ...waiter, payload: { kind: "preempted",
                    reason: delivery === "steer" ? "urgent_steer" : "priority_escalation", message: asMessage(result.message) } })));
            await clearDeliveredWaits(tx, recipients);
            if (seats[sender].kind !== "pi_agent" && seats[sender].status === "parked") {
                await mux.turns.finish(tx, sender, id, speech.text);
            }
            for (const turn of result.turns)
                await mux.turns.park(tx, id, turn);
            room.messageCount = result.message.seq;
            room.revision++;
            if (content === undefined)
                throw new Error("room_guidance_missing");
            const admitted = delivery === "passive" ? recipients : result.admissions.map(a => a.seatId);
            const tasks = await deliver(tx, seats, result.message, admitted, content, attached.map(item => item.evidence), speech.urgent, runEpochId);
            return { message: asMessage(result.message), tasks };
        });
        await wait(tasks, ctx);
        return message;
    }
    async function drain(input, ctx) {
        if (mux.lineage.ancestry.length)
            await ensureLocal(input.seatIds ??
                Object.keys((await harness.snapshot(MuxSeatsDocToken, "roster", ctx)).seats), ctx);
        const { batch, tasks } = await change(ctx, async (tx, _, seats) => {
            const batch = await drainStage(tx, input);
            const tasks = [];
            await clearDeliveredWaits(tx, [...new Set(batch.flatMap(m => m.toSeatIds ?? []))]);
            for (const message of batch) {
                const content = await guidance.prompt("inbox", { words: { items: [{ from: message.fromSeatId,
                                text: asMessage(message).text, window: message.channelId, at: message.createdAt, attached: [] }] } });
                if (content === undefined)
                    throw new Error("room_guidance_missing");
                tasks.push(...await deliver(tx, seats, message, message.toSeatIds, content, []));
            }
            return { batch, tasks };
        });
        await wait(tasks, ctx);
        return batch;
    }
    async function listen(args, api, ctx) {
        const state = await api.snapshot(ActorState, api.conversationId, ctx);
        if (!state?.id)
            throw new Error("actor_missing");
        const key = seatId(state.id), waiterNodeId = "actor:" + state.id, signalKey = "wait:" + api.taskId;
        const from = typeof args.from === "string" ? [args.from] : args.from;
        const requested = from && [...new Set(from.map(seatId))];
        // Signal delivery may precede the durable park if execution was interrupted.
        const wake = await api.readSignal(WaitGraphWakeSignal, signalKey, ctx);
        return api.commit(async (tx) => {
            await mux.bind(tx, ctx);
            await clearWaitEdge(tx, waiterNodeId, signalKey);
            if (wake?.kind === "value") {
                const value = wake.value;
                switch (value.kind) {
                    case "room_idle": return { status: value.kind, channelId: value.channelId, idleSeats: value.idleSeats,
                        parkedOnHumanSeats: value.parkedOnHumanSeats, faultedSeats: value.faultedSeats };
                    case "preempted": return { status: value.kind, reason: value.reason, message: value.message };
                    case "cycle_detected": return { status: value.kind, cyclePath: value.cyclePath, brokenEdge: value.brokenEdge };
                }
            }
            if (args.until !== undefined && args.until <= api.now())
                return;
            const rooms = (await tx.doc(Rooms)).byId;
            const id = args.room ?? Object.values(rooms).find(r => visibleRoom(r, key) &&
                (!requested || requested.every(peer => visibleRoom(r, peer))))?.id;
            if (!id || !rooms["room:" + id])
                throw new Error("room_missing");
            const room = rooms["room:" + id];
            requireMember(room, key);
            const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
            const targets = requested ?? (room.observers ?? room.members).filter(peer => peer !== key && (seats[peer]?.kind === "pi_agent" || seats[peer]?.kind === "external"));
            for (const peer of targets)
                requireMember(room, peer);
            const conversations = targets.flatMap(peer => seats[peer]?.conversationId ? [seats[peer].conversationId] : []);
            await assertNotHelperAncestorWait(tx, api.conversationId, conversations);
            const lease = await leaseOf(tx, id, key);
            if (!lease.active)
                throw new Error("room_member_required");
            // Unfiltered listens can also receive human speech. Only autonomous
            // peers keep the room live while nobody has spoken.
            const sources = requested ?? (room.observers ?? room.members).filter(peer => peer !== key);
            const read = () => waitForMessages(tx, { seatId: key, channelId: id, mode: { kind: "any" },
                fromSeats: sources, taskId: api.taskId, now: api.now(),
                ...(args.until !== undefined && { timeoutMs: Math.max(0, args.until - api.now()) }) });
            let result = sources.length ? await read() : undefined;
            if (result?.status === "ready") {
                const messages = filterMessagesByLease(result.messages.map(asMessage), lease);
                if (messages.length)
                    return { status: "message", messages };
                // Pi advanced the cursor over an earlier, invisible interval.
                result = await read();
            }
            const check = args.wakeOnQuiescence !== false ? await quiescence(tx) : undefined;
            const idle = await check?.(id, targets);
            if (idle) {
                if (result?.status === "parked")
                    await cancelBarrier(tx, result.barrier.id);
                return { status: "room_idle", ...idle };
            }
            if (!result)
                throw new Error("room_no_peers");
            if (result.status === "faulted")
                throw new Error("seat_fault");
            if (result.status !== "parked")
                throw new Error("room_cursor_not_advanced");
            const registered = await registerWaitEdge(tx, { kind: "room_listen", waiterNodeId, signalKey,
                targetNodeIds: targets.map(peer => "actor:" + actorIdOf(peer)), createdAt: api.now(),
                priority: waitPriority(api.conversationId, state.standing) }, { taskId: api.taskId,
                room: { barrierId: result.barrier.id, channelId: id, seatIds: [...targets], wakeOnQuiescence: args.wakeOnQuiescence !== false } });
            if (!registered.ok) {
                await cancelBarrier(tx, result.barrier.id);
                return { status: registered.status, cyclePath: registered.cyclePath, brokenEdge: registered.brokenEdge };
            }
            return { ...result.park, signals: [WaitGraphWakeSignal.key(signalKey), ...result.park.signals ?? []] };
        }, ctx).catch(async (error) => {
            // A rejected check rolled back its cleanup alongside the mailbox read.
            if (api.wake)
                await api.commit(tx => clearWaitEdge(tx, waiterNodeId, signalKey), ctx);
            throw error;
        });
    }
    return { addMember, create, initialize, view, messages, say, listen, drain,
        removeMember: (id, actor, ctx) => change(ctx, async (tx, byId, seats) => {
            const key = seatId(actor);
            if (!byId["room:" + id]?.members.includes(key))
                return false;
            const channel = await removeChannelMember(tx, id, key);
            const lease = await leaseOf(tx, id, key);
            const interval = lease.intervals.at(-1);
            if (!lease.active || !interval || interval.partedAtSeq !== undefined)
                throw new Error("lease_not_open");
            interval.partedAtSeq = channel.headMsgSeq;
            lease.active = false;
            lease.updatedAt = Date.now();
            index(byId, seats, channel);
            await notifyQuiescence(tx);
            if (seats[key].kind !== "pi_agent")
                await mux.turns.finish(tx, key, id);
            return true;
        }),
        updatePart: (id, actor, part, text, revision, ctx) => change(ctx, async (tx, byId) => {
            const doc = byId["room:" + id];
            requireMember(doc, seatId(actor));
            if (doc.revision !== revision || !part || Object.hasOwn(Object.prototype, part))
                return false;
            doc.parts[part] = text;
            doc.revision++;
            await tx.doc(Part, JSON.stringify([id, part, revision + 1]), text);
            return true;
        }),
        async partAt(id, actor, part, revision, ctx) {
            await view(id, actor, ctx);
            return (await harness.snapshot(Part, JSON.stringify([id, part, revision]), ctx))?.text;
        },
    };
}
//# sourceMappingURL=engine.js.map