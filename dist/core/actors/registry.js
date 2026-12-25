import { AgentDoc, configure, defineDoc, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { withAbortSignal } from "@earendil-works/chord/context";
import { assertNotHelperAncestorWait, hostWait, waitPriority } from "../rooms/wait-graph.js";
import { Actors, ActorState, configureSeat, isActorToolMap } from "./state.js";
export { Actors, ActorState } from "./state.js";
const rewind = { version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
    checkpointWhen: () => true };
export const Todo = defineDoc({
    ...rewind, kind: "rph.todo", initial: () => ({ work: null, items: [] }),
});
export const Workflow = defineDoc({
    ...rewind, kind: "rph.workflow", initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
});
const CORE_EXT_NAMES = ["rph.context", "rph.retry", "rph.core", "rph.seat.tools", "rph.actor.runtime", "rph.holds", "rph.spend"];
async function ensureConversationDocs(tx, conversationId) {
    // A saved Pi allowlist predating the core would otherwise select Pi's
    // default summary prose. Preserve tool choices while retaining the hooks.
    const agent = await tx.doc(AgentDoc, conversationId);
    if (Array.isArray(agent.extensions)) {
        for (const name of CORE_EXT_NAMES)
            if (!agent.extensions.includes(name))
                agent.extensions.push(name);
    }
    else if (agent.extensions?.remove?.some(name => CORE_EXT_NAMES.includes(name))) {
        agent.extensions.remove = agent.extensions.remove.filter(name => !CORE_EXT_NAMES.includes(name));
    }
    await tx.doc(Todo, conversationId);
    await tx.doc(Workflow, conversationId);
}
/**
 * Conversation-safe root binding for both single-session databases and carried-forward
 * multi-conversation legacy seats. Preserves any existing actor identity on `conversationId`
 * (zero `actor_mismatch`) and never overwrites a sibling conversation's `"actor:lead"` slot.
 */
export async function ensureRootActor(tx, conversationId, actor, models) {
    const actors = await tx.doc(Actors);
    const state = await tx.doc(ActorState, conversationId);
    if (state.id) {
        const existingKey = "actor:" + state.id;
        const listed = actors.byId[existingKey];
        await registerActor(tx, conversationId, { ...actor, id: state.id }, !listed || listed.conversationId === conversationId, false, models);
        return state.id;
    }
    const primaryKey = "actor:" + actor.id;
    const primary = actors.byId[primaryKey];
    if (!primary || primary.conversationId === conversationId) {
        await registerActor(tx, conversationId, actor, true, false, models);
        return actor.id;
    }
    // Another conversation already holds `actor.id` (e.g. `"lead"` on a shared legacy DB).
    // Bind this conversation under a conversation-scoped actor ID without clobbering siblings.
    const scopedId = `${actor.id}:${conversationId}`;
    await registerActor(tx, conversationId, {
        ...actor,
        id: scopedId,
        name: actor.name ?? actor.id,
    }, true, false, models);
    return scopedId;
}
export async function registerActor(tx, conversationId, actor, listed = true, rebind = false, models) {
    if (!actor.id || actor.id.includes("/") || actor.id.includes("+"))
        throw new Error("actor_id");
    // Named actors are the room roster. Historical branches and task-owned
    // helpers stay addressable via Pi ancestry and TaskGraph without growing
    // the roster (or rewriting it on each fork).
    const actors = listed ? await tx.doc(Actors) : undefined;
    const key = "actor:" + actor.id;
    const existing = actors?.byId[key];
    if (existing && existing.conversationId !== conversationId && !rebind)
        throw new Error("actor_exists");
    const state = await tx.doc(ActorState, conversationId);
    if (state.id && state.id !== actor.id && !rebind)
        throw new Error("actor_mismatch");
    state.name = actor.name ?? (state.id ? state.name : actor.id);
    state.id = actor.id;
    state.standing = actor.standing ?? state.standing ?? false;
    if (actor.role === null)
        delete state.role;
    else if (actor.role !== undefined)
        state.role = actor.role;
    if (actor.sampling === null)
        delete state.sampling;
    else if (actor.sampling !== undefined)
        state.sampling = actor.sampling;
    const hadTurnLimit = state.limits?.maxTurns !== undefined;
    if (actor.limits === null)
        delete state.limits;
    else if (actor.limits !== undefined)
        state.limits = actor.limits;
    const replaceTurns = actor.limits === null || actor.limits?.maxTurns !== undefined ||
        (actor.limits !== undefined && hadTurnLimit);
    await configureSeat(models, tx, conversationId, {
        ...actor.agent,
        ...(actor.thinkingLevel !== undefined && { thinkingLevel: actor.thinkingLevel }),
        ...(replaceTurns && { maxTurns: actor.limits?.maxTurns ?? null }),
    }, listed);
    // Pi's configure takes tool registrations, while the host supplies names.
    // Project exclusions onto Pi's enabled set as well as the invocation guard.
    if (actor.tools !== undefined) {
        const agent = await tx.doc(AgentDoc, conversationId);
        if (actor.tools === null) {
            delete state.tools;
            delete agent.tools;
        }
        else {
            state.tools = actor.tools;
            const tools = actor.tools;
            if (isActorToolMap(tools))
                agent.tools = { remove: Object.keys(tools).filter(name => tools[name] === "off") };
            else
                agent.tools = Array.isArray(tools) ? [...tools] : { remove: [...tools.remove] };
        }
    }
    await ensureConversationDocs(tx, conversationId);
}
export function createActorRegistry(harness, root, models) {
    async function ensure(actor, ctx) {
        const id = await harness.commit(async (tx) => {
            const existing = (await tx.doc(Actors)).byId["actor:" + actor.id];
            if (existing) {
                await registerActor(tx, existing.conversationId, actor, true, false, models);
                return existing.conversationId;
            }
            const id = actor.id === "lead" ? root.id : (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
            if (id !== root.id) {
                const model = (await tx.doc(AgentDoc, root.id)).model;
                if (model)
                    await configure(tx, id, { model });
            }
            await registerActor(tx, id, actor, true, false, models);
            return id;
        }, ctx);
        return (await harness.conversation(id, ctx));
    }
    async function find(id, ctx) {
        const actor = (await harness.snapshot(Actors, ctx))?.byId["actor:" + id];
        return actor && harness.conversation(actor.conversationId, ctx);
    }
    async function ensureRoot(actor, ctx) {
        return harness.commit(tx => ensureRootActor(tx, root.id, actor, models), ctx);
    }
    return { ensure, ensureRoot, find,
        async standing(tx, actorId) {
            const actor = (await tx.doc(Actors)).byId["actor:" + actorId];
            if (!actor)
                throw new Error("actor_missing");
            const id = actor.conversationId;
            const state = await tx.doc(ActorState, id);
            if (state.id !== actorId || !state.standing)
                throw new Error("actor_not_standing");
            return id;
        },
        async stretch(actorId, ctx) {
            const actor = await find(actorId, ctx);
            if (!actor)
                throw new Error("actor_missing");
            return actor.commit(async (tx) => {
                const state = await tx.doc(ActorState, actor.id);
                if (!state.standing)
                    throw new Error("actor_not_standing");
                return tx.appendEntry(actor.id, { kind: "rph.stretch", data: { actorId, stretch: ++state.stretch } });
            }, ctx);
        },
        async fork(parent, at, ctx, actor, rebind = false) {
            return parent.fork(at, { ownership: { kind: "ownerless" },
                init: (tx, id) => registerActor(tx, id, actor ?? { id: "branch:" + id }, !!actor, rebind, models) }, ctx);
        },
    };
}
export const RunEpochRegistry = defineDoc({
    kind: "rph.run-epochs", version: 1, scope: "session", initial: () => ({ epochs: {} }), checkpointWhen: () => true,
});
const Holds = defineDoc({
    kind: "rph.holds", version: 1, scope: "session", checkpointWhen: () => true,
    initial: () => ({ runEpochId: "", actorHolds: {}, roomHolds: {}, revision: 0 }),
});
// Look up dispatch ancestry by active input, without scanning historical epochs.
const InputEpochs = defineDoc({
    kind: "rph.input-epochs", version: 1, scope: "conversation", history: "latest", fork: "initial",
    initial: () => ({ byInput: {} }), checkpointWhen: () => true,
});
async function epochFor(tx, id, abort = false) {
    if (!id || Object.hasOwn(Object.prototype, id))
        throw new Error("invalid_run_epoch");
    const { epochs } = await tx.doc(RunEpochRegistry);
    if (!epochs[id])
        epochs[id] = { tasks: [], submissions: [], updatedAt: Date.now() };
    const epoch = epochs[id];
    if (!abort && epoch.silentAborted !== undefined)
        throw new Error("epoch_aborted");
    epoch.updatedAt = Date.now();
    return epoch;
}
export async function recordRunEpochTask(tx, runEpochId, taskId) {
    const epoch = await epochFor(tx, runEpochId);
    if (!epoch.tasks.includes(taskId))
        epoch.tasks.push(taskId);
}
export async function recordRunEpochSubmission(tx, runEpochId, conversationId, submissionId) {
    const conv = conversationId;
    const epoch = await epochFor(tx, runEpochId);
    const { byInput } = await tx.doc(InputEpochs, conv);
    if (byInput[submissionId] && byInput[submissionId] !== runEpochId)
        throw new Error("submission_epoch_mismatch");
    const run = (await tx.doc(LiveDoc, conv)).run;
    const pending = new Set([...run?.inputs ?? [], ...(await tx.doc(InboxDoc, conv)).items.map(i => i.id)]);
    for (const key of Object.keys(byInput))
        if (!pending.has(Number(key)))
            delete byInput[key];
    if (pending.has(submissionId))
        byInput[submissionId] = runEpochId;
    if (!epoch.submissions.some(s => s.submissionId === submissionId))
        epoch.submissions.push({ conversationId, submissionId });
    if (run?.inputs.includes(submissionId))
        await recordRunEpochTask(tx, runEpochId, run.taskId);
}
export async function activeRunEpoch(tx, conversationId) {
    const run = (await tx.doc(LiveDoc, conversationId)).run;
    if (!run)
        return;
    const { byInput } = await tx.doc(InputEpochs, conversationId);
    for (const id of run.inputs)
        if (byInput[id])
            return byInput[id];
}
export async function wakeStandingActors(harness, actors, input, ctx) {
    const { runEpochId } = input;
    // Pi permits one admission per Tx. Check the live binding again inside
    // each admission so an intervening fork cannot receive a stale delivery.
    const woken = await Promise.all(input.targets.map(async ({ actorId, text, purpose, sliceTag, requestId }) => {
        for (;;) {
            ctx.abortSignal?.throwIfAborted();
            const conversation = await actors.find(actorId, ctx);
            if (!conversation)
                throw new Error("actor_missing");
            const receipt = await harness.commit(async (tx) => {
                const conversationId = await actors.standing(tx, actorId);
                if (conversation.id !== conversationId)
                    return;
                const data = { actorId, ...(runEpochId !== undefined && { runEpochId }),
                    ...(purpose !== undefined && { purpose }), ...(sliceTag !== undefined && { sliceTag }) };
                const submissionId = await conversation.admit(tx, { type: "input", content: text, requestId,
                    whenBusy: "followUp", entry: { kind: "rph.actor.wake", data } });
                if (runEpochId !== undefined)
                    await recordRunEpochSubmission(tx, runEpochId, conversationId, submissionId);
                return { actorId, conversationId, submissionId, ...(requestId !== undefined && { requestId }) };
            }, ctx);
            if (receipt)
                return receipt;
        }
    }));
    return { woken };
}
function joined(actorId, conversationId, record) {
    if (!record)
        return { actorId, conversationId, status: "done" };
    if (record.conversationId !== conversationId)
        throw new Error("submission_mismatch");
    const status = record.status === "done" ? "done" : record.reason === "aborted" ? "aborted"
        : record.reason === "faulted" || record.reason === "orphaned" ? "faulted" : "unanswered";
    return { actorId, conversationId, submissionId: record.id, status, ...(record.answer && { answer: record.answer }) };
}
export async function joinStandingActors(harness, actors, input, ctx, options = {}) {
    const settled = [];
    const pending = [];
    const ids = new Set(input.actorIds);
    const deadline = input.timeoutMs === undefined ? undefined : Date.now() + input.timeoutMs;
    const waiter = options.waiterConversationId;
    const result = await hostWait(harness, ctx, async (tx, signalKey) => {
        const state = waiter && await tx.doc(ActorState, waiter);
        const waiterNodeId = options.waiterNodeId ?? (state?.id ? "actor:" + state.id : "task:" + signalKey);
        const targets = [];
        for (const actorId of ids) {
            const conversationId = await actors.standing(tx, actorId);
            targets.push(conversationId);
            const explicit = input.submissionIds?.[actorId];
            const submissionId = (explicit ?? (await tx.doc(LiveDoc, conversationId)).run?.inputs.at(-1));
            const record = submissionId && await tx.submission(submissionId);
            if (submissionId && (!record || record.conversationId !== conversationId))
                throw new Error("submission_mismatch");
            if (record && (record.status === "placed" || record.status === "queued"))
                pending.push({ actorId, conversationId, submissionId: record.id });
            else
                settled.push(joined(actorId, conversationId, record || undefined));
        }
        if (waiter)
            await assertNotHelperAncestorWait(tx, waiter, targets);
        return { waiterNodeId, signalKey, kind: "actor_join", priority: waiter ? waitPriority(waiter, !!state?.standing) : 100,
            targetNodeIds: input.mode === "any" && settled.length ? [] : pending.map(p => "actor:" + p.actorId), createdAt: Date.now() };
    }, async (cycle, release) => {
        const stop = new AbortController();
        const waitCtx = withAbortSignal(ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, stop.signal]) : stop.signal, ctx);
        let timer;
        try {
            if (!pending.length || (input.mode === "any" && settled.length))
                return "settled";
            const waits = pending.map(async ({ actorId, conversationId, submissionId }) => {
                const submission = await harness.submission(submissionId, waitCtx);
                if (!submission)
                    throw new Error("submission_missing");
                const record = await submission.wait(waitCtx);
                if (!stop.signal.aborted) {
                    settled.push(joined(actorId, conversationId, record));
                    if (input.mode === "all" && settled.length < ids.size)
                        await release("actor:" + actorId);
                }
                return "settled";
            });
            const complete = input.mode === "any" ? Promise.race(waits) : Promise.all(waits).then(() => "settled");
            const timeout = new Promise(resolve => {
                if (deadline !== undefined)
                    timer = setTimeout(() => resolve("timed_out"), Math.max(0, deadline - Date.now()));
            });
            return await Promise.race([cycle, complete, timeout]);
        }
        finally {
            clearTimeout(timer);
            stop.abort();
        }
    });
    if (typeof result !== "string")
        return { status: "cycle_detected", cyclePath: result.cyclePath,
            brokenEdge: result.brokenEdge, settled };
    return { status: result === "settled" && settled.some(s => s.status === "faulted") ? "faulted" : result, settled };
}
export async function abortRunEpoch(harness, input, ctx) {
    const { runEpochId } = input;
    const { tasks, submissionsAborted } = await harness.commit(async (tx) => {
        const epoch = await epochFor(tx, runEpochId, true);
        epoch.silentAborted = input.silent !== false;
        const holds = await tx.doc(Holds);
        const matches = (hold) => (hold.runEpochId ?? holds.runEpochId) === runEpochId;
        let changed = holds.runEpochId === runEpochId;
        if (holds.sessionHold && matches(holds.sessionHold)) {
            delete holds.sessionHold;
            changed = true;
        }
        for (const group of [holds.roomHolds, holds.actorHolds]) {
            for (const key of Object.keys(group))
                if (matches(group[key])) {
                    delete group[key];
                    changed = true;
                }
        }
        if (holds.runEpochId === runEpochId)
            holds.runEpochId = "";
        if (changed)
            holds.revision++;
        const ids = new Set(epoch.tasks);
        const queued = [];
        // Pi hands a live run from generation to generation. Follow the exact
        // placed inputs, never abort a newer run just because it uses that seat.
        for (const { conversationId, submissionId } of epoch.submissions) {
            const conv = conversationId, id = submissionId;
            const record = await tx.submission(id);
            if (!record || record.conversationId !== conv)
                throw new Error("submission_mismatch");
            if (record.status === "queued")
                queued.push({ conv, id });
            if (record.status === "placed") {
                const run = (await tx.doc(LiveDoc, conv)).run;
                if (run?.inputs.includes(id))
                    ids.add(run.taskId);
            }
        }
        const tasks = [];
        for (const id of ids) {
            const task = await tx.task(id);
            if (task && !task.abortRequested && task.state.status !== "terminal" && task.state.status !== "completing")
                tasks.push(task.id);
        }
        // Withdraw while holding the same commit as the epoch fence so no
        // boundary can place a queued input between selection and cancellation.
        for (const { conv, id } of queued) {
            const { items } = await tx.doc(InboxDoc, conv);
            const index = items.findIndex(item => item.id === id);
            if (index < 0)
                throw new Error("submission_queue_mismatch");
            items.splice(index, 1);
            tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
        }
        return { tasks, submissionsAborted: queued.length };
    }, ctx);
    const aborted = await Promise.all(tasks.map(id => harness.abortTask(id, ctx)));
    return { ok: true, runEpochId, tasksAborted: aborted.filter(status => status === "marked").length, submissionsAborted };
}
//# sourceMappingURL=registry.js.map