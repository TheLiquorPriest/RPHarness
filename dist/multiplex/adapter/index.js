// CONTRACT-SPEC §§2,8. Bind Pi's transaction to the immutable ancestor
// handles before accessing the roster. Pi conversations remain local to a branch.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AgentDoc, InboxDoc, LiveDoc, configure } from "@earendil-works/pi-durable";
import { bindLineage, discardBranch, initSessionLineage, MuxLineageDocToken, MuxSeatsDocToken, registerSeat, reportSeatFault, resolveLineageDocument, updateSeatStatus } from "pi-multiplex";
import { clearWaitEdge, Waiters, WaitGraph } from "../../core/rooms/wait-graph.js";
import { notifyQuiescence, reconcileRoomDeliveries, RoomDelivery } from "../../core/rooms/engine.js";
import { Actors, ActorState, registerActor } from "../../core/actors/registry.js";
import { createPostgresStorageResolver } from "./postgres.js";
import { seatTurns } from "./turns.js";
import { project, summaryOf } from "./views.js";
// Pi reserves ':' inside composite mailbox keys. Legacy actors can contain it.
export function seatId(id) {
    return id.includes(":") || id.startsWith("actor%") ? "actor%" + encodeURIComponent(id) : id;
}
export function actorIdOf(key) {
    return key.startsWith("actor%") ? decodeURIComponent(key.slice(6)) : key;
}
export async function openMultiplex(harness, actors, rootId, rootActor, ctx, options) {
    const existing = await harness.snapshot(MuxLineageDocToken, "header", ctx);
    const id = options?.id ?? existing?.sessionId ?? crypto.randomUUID();
    const turns = seatTurns(id, rootId);
    const lineage = !existing ? await harness.commit(tx => initSessionLineage(tx, { sessionId: id }), ctx)
        : existing.sessionId === id ? existing : await harness.commit(async (tx) => {
            // SessionCatalog.cloneSession also serves hosts that clone directly.
            const header = await tx.doc(MuxLineageDocToken, "header", null);
            header.sessionId = id;
            return { ...existing, sessionId: id };
        }, ctx);
    const postgres = options?.sql && createPostgresStorageResolver(options.sql);
    const source = postgres ? await postgres.bind(lineage, options.storage) : options?.storage;
    if (postgres)
        harness.subscribeClose(() => { void postgres.close(options?.storage); });
    const bind = async (tx, callCtx) => {
        if (source)
            await bindLineage(tx, source, callCtx);
    };
    const inherited = source && lineage.ancestry.length && !await harness.snapshot(MuxSeatsDocToken, "roster", ctx)
        ? await resolveLineageDocument(source, lineage, { kind: "mux.seats", key: "roster" }, ctx) : undefined;
    const active = new Set();
    async function sync(callCtx, only) {
        await harness.commit(async (tx) => {
            await bind(tx, callCtx);
            const roster = await tx.doc(MuxSeatsDocToken, "roster", inherited ?? { seats: {}, waitSeq: 0 });
            const listed = (await tx.doc(Actors)).byId;
            const targets = only ? [listed["actor:" + only]] : Object.values(listed);
            if (!only)
                await Promise.all(targets.map(async (actor) => {
                    const id = actor.conversationId;
                    if ((await tx.doc(LiveDoc, id)).run)
                        active.add(id);
                }));
            for (const actor of targets) {
                if (!actor)
                    continue;
                const key = seatId(actor.id);
                const current = roster.seats[key];
                if (!current) {
                    await registerSeat(tx, { id: key, name: actor.name, kind: "pi_agent", conversationId: actor.conversationId });
                }
                else if (current.kind !== "pi_agent")
                    throw new Error("seat_kind_mismatch");
                else if (current.conversationId !== actor.conversationId || current.name !== actor.name) {
                    current.conversationId = actor.conversationId;
                    current.name = actor.name;
                    await updateSeatStatus(tx, key, current.status, current.lastFault);
                }
            }
        }, callCtx);
    }
    if (lineage.disposition !== "discarded") {
        await sync(ctx);
        await harness.commit(async (tx) => {
            await bind(tx, ctx);
            // Host waits end with their caller. Only live Pi tasks can resume
            // a parked tool after the session has been reopened.
            const { edges } = await tx.doc(WaitGraph);
            const { byNode } = await tx.doc(Waiters);
            for (const node of Object.keys(edges)) {
                const id = byNode[node]?.taskId;
                const task = id && await tx.task(id);
                if (!task || task.state.status === "terminal" || task.state.status === "completing")
                    await clearWaitEdge(tx, node);
            }
            await reconcileRoomDeliveries(tx);
            await notifyQuiescence(tx);
        }, ctx);
    }
    // Pi publishes many streaming changes per run. Mirror only transitions,
    // checking again on the session line in case another run has already begun.
    let closed = false;
    let checkingGates = false;
    const settled = new Set();
    const watched = new Set(["rph.pending-questions", "rph.pending-approvals", "rph.holds",
        ActorState.definition.kind, InboxDoc.definition.kind]);
    const changes = harness.observeCommits({
        advance({ changes }) {
            for (const change of changes) {
                if (change.type === "task" && change.value.state.status === "terminal" &&
                    (change.value.kind === RoomDelivery.definition.name || change.value.kind === "rph.delegate" ||
                        change.value.kind === "pi.tool" && change.value.state.outcome.status !== "completed"))
                    settled.add(change.value.id);
            }
            if (!checkingGates && (settled.size || changes.some(c => c.type === "document" && c.kind === "change" &&
                watched.has(c.record.kind)))) {
                checkingGates = true;
                queueMicrotask(() => {
                    checkingGates = false;
                    const finished = [...settled];
                    settled.clear();
                    if (!closed)
                        void harness.commit(async (tx) => {
                            if (finished.length) {
                                await reconcileRoomDeliveries(tx, finished);
                                const { byNode } = await tx.doc(Waiters);
                                for (const [node, waiter] of Object.entries(byNode)) {
                                    if (waiter.taskId && finished.includes(waiter.taskId))
                                        await clearWaitEdge(tx, node);
                                }
                            }
                            await notifyQuiescence(tx);
                        }, BACKGROUND_CONTEXT)
                            .catch(error => { if (!closed)
                            console.error(error); });
                });
            }
            for (const change of changes) {
                if (change.type !== "document" || change.kind !== "change" || change.record.kind !== LiveDoc.definition.kind)
                    continue;
                const conv = change.conversationId;
                const running = Boolean(change.value.run);
                if (!conv || running === active.has(conv))
                    continue;
                if (running)
                    active.add(conv);
                else
                    active.delete(conv);
                queueMicrotask(() => {
                    if (closed)
                        return;
                    void harness.commit(async (tx) => {
                        if ((await tx.doc(MuxLineageDocToken, "header", null)).disposition === "discarded")
                            return;
                        const key = seatId((await tx.doc(ActorState, conv)).id);
                        const record = (await tx.doc(MuxSeatsDocToken, "roster", null)).seats[key];
                        if (record?.conversationId !== conv || record.status === "faulted")
                            return;
                        if (Boolean((await tx.doc(LiveDoc, conv)).run) !== running)
                            return;
                        await bind(tx, BACKGROUND_CONTEXT);
                        if (record.status === (running ? "idle" : "running"))
                            await updateSeatStatus(tx, key, running ? "running" : "idle");
                        if (!running)
                            await notifyQuiescence(tx);
                    }, BACKGROUND_CONTEXT).catch(error => { if (!closed)
                        console.error(error); });
                });
            }
        },
        end() { closed = true; },
    });
    harness.subscribeClose(() => { closed = true; changes.detach(); });
    const registry = { ...actors,
        async ensure(actor, context) {
            const current = (await harness.snapshot(MuxSeatsDocToken, "roster", context))?.seats[seatId(actor.id)];
            if (current && current.kind !== "pi_agent")
                throw new Error("seat_kind_mismatch");
            const result = await actors.ensure(actor, context);
            if (!current || current.conversationId !== result.id || actor.name !== undefined)
                await sync(context, actor.id);
            return result;
        },
        async fork(parent, at, context, actor, rebind) {
            const result = await actors.fork(parent, at, context, actor, rebind);
            if (actor)
                await sync(context, actor.id);
            return result;
        },
    };
    async function register(input, context) {
        return harness.commit(async (tx) => {
            await bind(tx, context);
            const { id: key, kind, name } = input;
            if (key !== seatId(key))
                throw new Error("invalid_seat_id");
            if (kind !== "pi_agent") {
                const seat = await registerSeat(tx, input);
                return { ...seat, capabilities: [...seat.capabilities] };
            }
            const listed = (await tx.doc(Actors)).byId["actor:" + key];
            if (input.conversationId !== undefined && input.conversationId !== listed?.conversationId)
                throw new Error("actor_mismatch");
            const model = (await tx.doc(AgentDoc, rootId)).model;
            const conversationId = listed?.conversationId ??
                (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
            if (!listed) {
                if (model)
                    await configure(tx, conversationId, { model });
                await registerActor(tx, conversationId, { id: key, name });
            }
            const seat = await registerSeat(tx, { ...input, conversationId });
            return { ...seat, capabilities: [...seat.capabilities] };
        }, context);
    }
    async function fault(input, context) {
        const count = await harness.commit(async (tx) => {
            await bind(tx, context);
            const finished = await reportSeatFault(tx, input);
            if (!finished.length)
                await notifyQuiescence(tx);
            await turns.finish(tx, input.seatId);
            return finished.length;
        }, context);
        // A faulted barrier has already signalled its task. Pi forbids a second
        // task read after that write. Check surviving multi-peer waits next.
        if (count)
            await harness.commit(notifyQuiescence, context);
        return count;
    }
    async function retrySeat(key, context) {
        return harness.commit(async (tx) => {
            await bind(tx, context);
            const { seats } = await tx.doc(MuxSeatsDocToken, "roster", null);
            if (!Object.hasOwn(seats, key))
                throw new Error("seat_missing");
            const seat = await updateSeatStatus(tx, key, "idle");
            await notifyQuiescence(tx);
            return { ...seat, capabilities: [...seat.capabilities] };
        }, context);
    }
    async function summary(context) {
        if (!source)
            throw new Error("storage_missing");
        const view = await project(source, lineage, { id, viewerSeatId: seatId(rootActor), limit: 0 }, context);
        if (!view)
            throw new Error("missing_multiplex_view");
        return summaryOf(view, (await harness.snapshot(MuxLineageDocToken, "header", context)));
    }
    return { id, source, lineage, bind, register, fault, retrySeat, summary, turns, actors: registry,
        async discard(context) {
            if (!lineage.parentSessionId)
                throw new Error("root_branch");
            return harness.commit(async (tx) => {
                const discarded = await discardBranch(tx, id);
                await turns.finish(tx);
                return discarded.disposition;
            }, context);
        },
    };
}
//# sourceMappingURL=index.js.map