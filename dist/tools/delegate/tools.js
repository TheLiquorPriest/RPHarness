import { configure, defineDoc, defineDocFamily, defineExtension, defineSignal, defineTask, defineTool, SubmissionSettled, } from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { activeRunEpoch, ActorState, recordRunEpochSubmission, recordRunEpochTask, RunEpochRegistry } from "../../core/actors/registry.js";
import { clearDelegateWait, delegateSignalKey, registerDelegateWait, setDelegationScope } from "../../core/delegation/manager.js";
import { assertNotHelperAncestorWait, clearWaitEdge, registerWaitEdge, waitPriority, WaitGraphWakeSignal } from "../../core/rooms/wait-graph.js";
import { failure, guidanceText, result } from "../files/guidance-text.js";
const Receipt = defineDoc({
    kind: "rph.delegate.receipt", version: 1, scope: "task", checkpointWhen: () => true, initial: () => ({}),
});
const Jobs = defineDocFamily({
    kind: "rph.delegate.job", version: 1, family: true, scope: "conversation", history: "latest", fork: "initial",
    checkpointWhen: () => true, initial: job => ({ job, pending: ["start"] }),
});
async function answer(tx, record) {
    if (record.status !== "done")
        return { status: record.status, reason: record.reason };
    const entry = record.answer && await tx.entry(record.answer);
    const text = entry?.model?.flatMap(m => m.role === "assistant"
        ? m.content.flatMap(block => block.type === "text" ? [block.text] : []) : []).join("\n");
    return { status: record.status, answer: record.answer ?? null, text: text ?? "" };
}
export const DelegateTask = defineTask({
    name: "rph.delegate.background", version: 1, initial: () => ({ phase: "run" }),
    phases: {
        async run(task, runtime, ctx) {
            const state = await runtime.snapshot(Jobs, runtime.conversationId, String(task.id), ctx);
            if (!state)
                throw new Error("delegate_missing");
            const { job } = state;
            const key = state.pending[0];
            const signal = await runtime.readSignal(SubmissionSettled, key, ctx);
            if (!signal) {
                const child = key === "start" ? await runtime.conversation(job.conversationId, ctx) : undefined;
                if (key === "start" && !child)
                    throw new Error("delegate_missing");
                await runtime.commit(async (tx) => {
                    if (job.runEpochId && (await tx.doc(RunEpochRegistry)).epochs[job.runEpochId]?.silentAborted)
                        return { status: "terminal", outcome: { status: "aborted" } };
                    if (child) {
                        const options = { requestId: "delegate-" + task.id, notify: { taskId: task.id, key } };
                        const id = await child.admit(tx, task.input.prompt === undefined ? { type: "continue", ...options }
                            : { type: "input", content: task.input.prompt, ...options });
                        if (job.runEpochId)
                            await recordRunEpochSubmission(tx, job.runEpochId, child.id, id);
                    }
                    return { status: "sleeping", checkpoint: { phase: "run" }, signals: [SubmissionSettled.key(key)] };
                }, ctx);
                return;
            }
            if (signal.kind !== "value" || signal.value.conversationId !== job.conversationId)
                throw new Error("delegate_signal");
            await runtime.commit(async (tx) => {
                if (job.runEpochId && (await tx.doc(RunEpochRegistry)).epochs[job.runEpochId]?.silentAborted)
                    return { status: "terminal", outcome: { status: "aborted" } };
                const doc = await tx.doc(Jobs, runtime.conversationId, String(task.id), job);
                doc.pending.shift();
                if (doc.pending.length)
                    return { status: "sleeping", checkpoint: { phase: "run" },
                        signals: [SubmissionSettled.key(doc.pending[0])] };
                const reply = await answer(tx, signal.value);
                return { status: "terminal", outcome: { status: "completed", result: { ...job, ...reply } } };
            }, ctx);
        },
    },
    async abort(_task, runtime, ctx) {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
});
// ToolPark.wait can only join the call's own children. A small child task
// joins the independent anchors using the scheduler's native wait policy.
// Killing the waiting call cancels the join without cancelling its targets.
const DelegateJoined = defineSignal({ name: "rph.delegate.joined", version: 1, schema: obj({ taskId: int() }) });
const Join = defineTask({
    name: "rph.delegate.join", version: 1, initial: () => ({ phase: "join" }),
    phases: {
        async join(task, runtime, ctx) {
            await runtime.commit(() => ({ status: "waiting", ...task.input, checkpoint: { phase: "done" } }), ctx);
        },
        async done(task, runtime, ctx) {
            await runtime.commit(async (tx) => {
                if (!task.owner)
                    throw new Error("delegate_join_owner");
                const outcome = await tx.signal(task.owner, DelegateJoined, "join", { taskId: task.id });
                if (outcome === "invalid" || outcome === "not_found")
                    throw new Error("delegate_join_" + outcome);
                return { status: "terminal", outcome: { status: "completed", result: null } };
            }, ctx);
        },
    },
    async abort(_, runtime, ctx) {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
    },
});
async function create(api, ctx, input, background, options, parent = api.conversationId, at) {
    const { agent, role } = input;
    const config = options.configureAgent?.({ agent, role }, api.conversationId);
    return api.commit(async (tx) => {
        const receipt = await tx.doc(Receipt, api.taskId);
        if (receipt.job)
            return { ...receipt.job };
        const runEpochId = await activeRunEpoch(tx, api.conversationId);
        const taskId = background ? await tx.createTask(DelegateTask, input, {
            ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true,
        }) : api.taskId;
        const ownership = { kind: "task", taskId };
        const child = at === undefined ? await tx.createConversation({ ownership })
            : await tx.forkConversation(parent, at, { ownership });
        if (options.registerActor)
            await options.registerActor(tx, child.id, { id: "helper:" + taskId, name: agent });
        const state = await tx.doc(ActorState, child.id);
        state.id = "helper:" + taskId;
        state.name = agent;
        state.role = role;
        state.standing = false;
        await setDelegationScope(tx, parent, child.id, input.allowedPaths);
        if (runEpochId)
            await recordRunEpochTask(tx, runEpochId, taskId);
        if (config)
            await configure(tx, child.id, config);
        const job = { taskId, conversationId: child.id, agent, role, ...(runEpochId && { runEpochId }) };
        if (background)
            await tx.doc(Jobs, api.conversationId, String(taskId), job);
        receipt.job = job;
        return job;
    }, ctx);
}
export function createDelegateExtension(options) {
    const text = options.text ?? guidanceText();
    const delegate = defineTool({
        name: "delegate", description: text.tool("delegate"), structuredOutputSchema: {}, replay: "safe",
        parameters: obj({ agent: str(), role: opt(str()), prompt: str(), forkAt: opt(int()),
            allowedPaths: opt(arr(str())), wait: opt(bool()), background: opt(bool()) }),
        async execute({ agent, role = agent, prompt, forkAt, allowedPaths, wait, background = false }, api, ctx) {
            if (wait === background)
                return failure("delegate_mode");
            const job = await create(api, ctx, { agent, role, prompt, ...(allowedPaths && { allowedPaths }) }, background, options, api.conversationId, forkAt);
            await api.details(job, ctx);
            if (background)
                return result(job);
            const key = "child", signalKey = delegateSignalKey(api.taskId);
            let parked = false;
            try {
                const wake = await api.readSignal(WaitGraphWakeSignal, signalKey, ctx);
                if (wake?.kind === "value" && wake.value.kind === "cycle_detected") {
                    const child = await api.conversation(job.conversationId, ctx);
                    if (!child)
                        return failure("delegate_missing");
                    await child.abort(ctx);
                    return result({ status: wake.value.kind, cyclePath: wake.value.cyclePath, brokenEdge: wake.value.brokenEdge });
                }
                const signal = await api.readSignal(SubmissionSettled, key, ctx);
                if (signal) {
                    if (signal.kind !== "value" || signal.value.conversationId !== job.conversationId)
                        return failure("delegate_signal");
                    const reply = await api.commit(tx => answer(tx, signal.value), ctx);
                    return result({ ...job, ...reply }, reply.status !== "done");
                }
                const child = await api.conversation(job.conversationId, ctx);
                if (!child)
                    return failure("delegate_missing");
                // A cycle eviction can signal a prior waiter. Pi requires admission
                // to start in a fresh transaction before any signal write.
                const edge = await api.commit(tx => registerDelegateWait(tx, api, child.id, api.taskId), ctx);
                if (!edge.ok)
                    return result({ status: edge.status, cyclePath: edge.cyclePath, brokenEdge: edge.brokenEdge });
                await api.commit(async (tx) => {
                    const id = await child.admit(tx, { type: "input", content: prompt, requestId: "delegate-" + api.taskId,
                        notify: { taskId: api.taskId, key } });
                    if (job.runEpochId)
                        await recordRunEpochSubmission(tx, job.runEpochId, child.id, id);
                }, ctx);
                parked = true;
                return { kind: "sleep", signals: [WaitGraphWakeSignal.key(signalKey), SubmissionSettled.key(key)] };
            }
            finally {
                if (!parked)
                    await api.commit(tx => clearDelegateWait(tx, api.conversationId, api.taskId), ctx);
            }
        },
        async cancel(_, api, ctx) {
            await api.commit(tx => clearDelegateWait(tx, api.conversationId, api.taskId), ctx);
        },
    });
    const control = defineTool({
        name: "delegate_control", description: text.tool("delegate_control"), structuredOutputSchema: {},
        parameters: obj({ taskId: int(), action: oneOf(["steer", "followUp", "stop", "continue"]), text: opt(str()) }),
        async execute({ taskId, action, text: content }, api, ctx) {
            const state = await api.snapshot(Jobs, api.conversationId, String(taskId), ctx);
            if (!state)
                return failure("delegate_missing");
            const { job } = state;
            const anchor = await api.getTask(job.taskId, ctx);
            if (!anchor || anchor.conversationId !== api.conversationId)
                return failure("delegate_missing");
            if (action === "stop")
                return result({ status: await options.harness().abortTask(job.taskId, ctx) });
            if (action === "continue") {
                if (anchor.state.status !== "terminal")
                    return failure("delegate_active");
                // Pi task ownership is immutable. A new anchor continues an as-of fork.
                const at = await api.commit(tx => tx.latestEntryId(job.conversationId), ctx);
                if (!at)
                    return failure("delegate_empty");
                const start = { agent: job.agent, role: job.role, ...(content === undefined ? {} : { prompt: content }) };
                return result(await create(api, ctx, start, true, options, job.conversationId, at));
            }
            if (content === undefined)
                return failure("input_missing");
            const child = await api.conversation(job.conversationId, ctx);
            if (!child)
                return failure("delegate_missing");
            const id = await api.commit(async (tx) => {
                const current = await tx.task(job.taskId);
                if (!current || current.abortRequested || current.state.status === "terminal" ||
                    current.state.status === "completing")
                    return;
                const doc = await tx.doc(Jobs, api.conversationId, String(taskId), job);
                const key = action + "-" + api.taskId;
                const id = await child.admit(tx, { type: "input", content, whenBusy: action,
                    notify: { taskId: job.taskId, key }, requestId: key });
                if (job.runEpochId)
                    await recordRunEpochSubmission(tx, job.runEpochId, child.id, id);
                doc.pending.push(key);
                return id;
            }, ctx);
            return id === undefined ? failure("delegate_stopped") : result({ submissionId: id });
        },
    });
    const wait = defineTool({
        name: "delegate_wait", description: text.tool("delegate_wait"), replay: "safe", structuredOutputSchema: {},
        parameters: obj({ taskIds: arr(int()), policy: opt(oneOf(["any", "allSettled"])) }),
        async execute({ taskIds, policy = "allSettled" }, api, ctx) {
            const on = [...new Set(taskIds)];
            if (!on.length)
                return failure("delegate_missing");
            const state = await api.snapshot(ActorState, api.conversationId, ctx);
            const waiterNodeId = state?.id ? "actor:" + state.id : "task:" + api.taskId;
            const signalKey = "wait:" + api.taskId;
            const wake = await api.readSignal(WaitGraphWakeSignal, signalKey, ctx);
            if (api.wake || wake)
                await api.commit(tx => clearWaitEdge(tx, waiterNodeId, signalKey), ctx);
            if (wake?.kind === "value") {
                if (typeof api.checkpoint === "number")
                    await options.harness().abortTask(api.checkpoint, ctx);
                if (wake.value.kind !== "cycle_detected")
                    return failure("delegate_signal");
                return result({ status: wake.value.kind, cyclePath: wake.value.cyclePath, brokenEdge: wake.value.brokenEdge });
            }
            const tasks = await Promise.all(on.map(id => api.getTask(id, ctx)));
            if (tasks.some(t => !t || t.kind !== DelegateTask.definition.name || t.conversationId !== api.conversationId))
                return failure("delegate_missing");
            const settled = tasks.flatMap(t => t?.state.status === "terminal"
                ? [{ taskId: t.id, status: t.state.outcome.status, result: t.state.outcome.result }] : []);
            if (settled.length === on.length || (policy === "any" && settled.length)) {
                if (!api.wake)
                    await api.commit(tx => clearWaitEdge(tx, waiterNodeId, signalKey), ctx);
                return result({ settled });
            }
            if (api.wake)
                return failure("join_failed");
            const pending = on.filter(id => !settled.some(s => s.taskId === id));
            const jobs = await Promise.all(pending.map(id => api.snapshot(Jobs, api.conversationId, String(id), ctx)));
            const targets = jobs.map(record => {
                if (!record)
                    throw new Error("delegate_missing");
                return record.job.conversationId;
            });
            const registered = await api.commit(async (tx) => {
                await assertNotHelperAncestorWait(tx, api.conversationId, targets);
                return registerWaitEdge(tx, { kind: "delegate_wait", waiterNodeId, signalKey,
                    targetNodeIds: pending.map(id => "actor:helper:" + id),
                    priority: waitPriority(api.conversationId, !!state?.standing), createdAt: api.now() }, { taskId: api.taskId });
            }, ctx);
            if (!registered.ok)
                return result({ status: registered.status, cyclePath: registered.cyclePath, brokenEdge: registered.brokenEdge });
            try {
                const join = await api.createTask(Join, { on, policy }, {
                    ownership: { kind: "task", taskId: api.taskId }, key: "join",
                }, ctx);
                return { kind: "sleep", checkpoint: join, signals: [WaitGraphWakeSignal.key(signalKey), DelegateJoined.key("join")] };
            }
            catch (error) {
                await api.commit(tx => clearWaitEdge(tx, waiterNodeId, signalKey), ctx);
                throw error;
            }
        },
        async cancel(_, api, ctx) {
            const state = await api.snapshot(ActorState, api.conversationId, ctx);
            const node = state?.id ? "actor:" + state.id : "task:" + api.taskId;
            await api.commit(tx => clearWaitEdge(tx, node, "wait:" + api.taskId), ctx);
        },
    });
    return defineExtension({ name: "rph.delegation", tasks: [DelegateTask, Join], tools: [delegate, wait, control] });
}
//# sourceMappingURL=tools.js.map