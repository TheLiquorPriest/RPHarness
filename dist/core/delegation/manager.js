// PLAN §3. A Pi task owns the delegated conversation. Its first checkpoint
// admits the brief and parks atomically. Background anchors belong directly
// to the conversation, outside the ordinary cancellation tree.
import { withAbortSignal } from "@earendil-works/chord/context";
import { defineDocFamily, defineTask, SubmissionSettled } from "@earendil-works/pi-durable";
import { registerActor } from "../actors/registry.js";
const Targets = defineDocFamily({
    kind: "rph.delegate", version: 1, scope: "session", family: true, initial: seed => seed, checkpointWhen: () => true,
});
const Calls = defineDocFamily({
    kind: "rph.delegate.call", version: 1, scope: "task", family: true, initial: () => ({}), checkpointWhen: () => true,
});
const key = "settled";
export const DelegationTask = defineTask({
    name: "rph.delegate", version: 1, initial: () => ({ phase: "submit" }),
    phases: {
        async submit({ input, id }, runtime, ctx) {
            const target = await runtime.snapshot(Targets, String(id), ctx);
            const child = target && await runtime.conversation(target.conversationId, ctx);
            if (!child)
                throw new Error("delegate_missing");
            await runtime.commit(async (tx) => {
                const notify = { taskId: id, key };
                const submissionId = await child.admit(tx, input.text === undefined ? { type: "continue", notify }
                    : { type: "input", content: input.text, notify });
                return { status: "sleeping", signals: [SubmissionSettled.key(key)], checkpoint: { phase: "settle", submissionId } };
            }, ctx);
        },
        async settle({ state }, runtime, ctx) {
            const receipt = await runtime.readSignal(SubmissionSettled, key, ctx);
            if (receipt?.kind !== "value" || receipt.value.id !== state.checkpoint.submissionId)
                throw new Error("delegate_receipt");
            const { conversationId, status, answer, id } = receipt.value;
            await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed",
                    result: { conversationId, status, submissionId: id, ...(answer ? { answer } : {}) } } }), ctx);
        },
    },
    async abort(_, runtime, ctx) {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
});
export function createDelegationManager(harness) {
    async function create(tx, parentId, args, owner, source = parentId) {
        const call = owner && await tx.doc(Calls, owner, args.key ?? "delegate", null);
        if (call && call.target)
            return { ...call.target };
        const { agent, role = agent, background = false } = args;
        const input = { agent, role, ...(args.text === undefined ? {} : { text: args.text }) };
        const taskId = await tx.createTask(DelegationTask, input, {
            conversationId: parentId, ...(owner && !background ? { ownership: { kind: "task", taskId: owner } }
                : { ownership: { kind: "conversation" }, background }),
        });
        const ownership = { kind: "task", taskId };
        const { id: conversationId } = args.forkAt === undefined ? await tx.createConversation({ ownership })
            : await tx.forkConversation(source, args.forkAt, { ownership });
        await registerActor(tx, conversationId, { id: "helper:" + taskId, name: agent,
            ...(args.model ? { agent: { model: args.model } } : {}) }, false);
        const handle = { taskId, conversationId, parentId, agent, role, background };
        await tx.doc(Targets, String(taskId), handle);
        if (call)
            call.target = handle;
        return handle;
    }
    async function child(handle, ctx) {
        const target = await harness.snapshot(Targets, String(handle.taskId), ctx);
        if (target?.conversationId !== handle.conversationId || target.parentId !== handle.parentId)
            throw new Error("delegate_mismatch");
        return (await harness.conversation(handle.conversationId, ctx));
    }
    return {
        async start(parent, args, ctx) {
            const handle = await parent.commit(tx => create(tx, parent.id, args), ctx);
            harness.resume();
            return handle;
        },
        async delegate(api, args, ctx) {
            const handle = await api.commit(tx => create(tx, api.conversationId, args, api.taskId), ctx);
            await api.details({ ...handle }, ctx);
            if (handle.background)
                return handle;
            const record = await api.getTask(handle.taskId, ctx);
            return record?.state.status === "terminal" ? record.state.outcome
                : { kind: "wait", on: [handle.taskId], policy: "allSettled", checkpoint: { ...handle } };
        },
        async steer(handle, text, ctx) {
            return (await child(handle, ctx)).submit({ type: "input", content: text, whenBusy: "steer", whenIdle: "reject" }, ctx);
        },
        async followUp(handle, text, ctx) {
            return (await child(handle, ctx)).submit({ type: "input", content: text, whenBusy: "followUp" }, ctx);
        },
        async stop(handle, ctx) {
            const conversation = await child(handle, ctx);
            await harness.abortTask(handle.taskId, ctx);
            await conversation.abort(ctx);
        },
        async continue(handle, ctx, text) {
            const conversation = await child(handle, ctx);
            const [last] = (await conversation.entries({ order: "descending" }, 1, undefined, ctx)).items;
            const next = await harness.commit(tx => create(tx, handle.parentId, { ...handle, text, forkAt: last?.id }, undefined, handle.conversationId), ctx);
            harness.resume();
            return next;
        },
        async wait(handles, mode, ctx) {
            if (!handles.length)
                return [];
            const stop = new AbortController();
            const waitCtx = withAbortSignal(ctx.abortSignal ? AbortSignal.any([stop.signal, ctx.abortSignal]) : stop.signal, ctx);
            const waits = handles.map(handle => harness.waitForTask(handle.taskId, waitCtx));
            try {
                return mode === "any" ? [await Promise.race(waits)] : await Promise.all(waits);
            }
            finally {
                stop.abort();
            }
        },
    };
}
//# sourceMappingURL=manager.js.map