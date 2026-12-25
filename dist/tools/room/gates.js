// CONTRACT §8.6. Pi Durable parks ToolTask before intent, or ask_user
// inside execution. Use exactly the signal tokens consumed by SessionContract.
// HookApi is read-only, so the host supplies the owning Harness for UI docs.
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { defineDoc, defineExtension, defineTool, defineTask, GenerationTask, hook, LiveDoc, ToolTask } from "@earendil-works/pi-durable";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import { ApprovalSignal, QuestionSignal } from "../../daemon/workers/supervisor.js";
import { currentRunEpoch, runGenerationGate, stopGeneration } from "../../core/actors/holds.js";
import { ActorState } from "../../core/actors/state.js";
import { failure, guidanceText, result } from "../files/guidance-text.js";
export { createWorkflowObligationsExtension } from "./workflow.js";
export const PendingApprovals = defineDoc({
    kind: "rph.pending-approvals", version: 1, scope: "session", checkpointWhen: () => true,
    initial: () => ({ byTask: {} }),
});
export const PendingQuestions = defineDoc({
    kind: "rph.pending-questions", version: 1, scope: "session", checkpointWhen: () => true,
    initial: () => ({ byTask: {} }),
});
// SessionContract facets mount before the first question. Pi's observeDoc
// is non-creating, so initialize on attachment, then follow the latest state.
export function pendingViews(harness, self, belongs, deps = []) {
    const approvals = self.follow(async (observer, ctx) => {
        await harness.commit(async (tx) => { await tx.doc(PendingApprovals); }, ctx);
        return harness.observeDoc(PendingApprovals, observer, ctx);
    });
    const questions = self.follow(async (observer, ctx) => {
        await harness.commit(async (tx) => { await tx.doc(PendingQuestions); }, ctx);
        return harness.observeDoc(PendingQuestions, observer, ctx);
    });
    const filter = (items, depValues) => belongs ? items.filter(item => belongs(item, depValues)) : items;
    return {
        pendingApprovals: self.derive([approvals, ...deps], ([doc, ...rest]) => filter(Object.values(doc.byTask), rest)),
        pendingQuestions: self.derive([questions, ...deps], ([doc, ...rest]) => filter(Object.values(doc.byTask), rest)),
    };
}
function canonical(value) {
    if (value === null || typeof value !== "object")
        return JSON.stringify(value);
    if (Array.isArray(value))
        return "[" + value.map(canonical).join(",") + "]";
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}
export function approvalDigest(tool, args, kind = "tool_approval", baseStateRevision) {
    return createHash("sha256").update(canonical({ kind, tool, args: copyJson(args),
        ...(baseStateRevision !== undefined && { baseStateRevision }) })).digest("hex");
}
export const ResolvedGates = defineDoc({
    kind: "rph.resolved-gates", version: 1, scope: "session", checkpointWhen: () => true,
    initial: () => ({ recent: [], revision: 0 }),
});
const SpendLimit = defineDoc({
    kind: "rph.spend-limit", version: 1, scope: "conversation", history: "latest", fork: "initial",
    checkpointWhen: () => true, initial: () => ({}),
});
function spendRun(epoch, submission) {
    if (epoch)
        return "epoch:" + epoch;
    if (submission === undefined)
        throw new Error("spend_run_missing");
    return "submission:" + submission;
}
async function gateBase(tx, api, key, callId) {
    const { conversationId, taskId } = api;
    const resolved = await tx.doc(ResolvedGates);
    // A wake can race a registry-triggered rerun after it read the signal.
    if (resolved.recent.some(item => item.taskId === taskId && item.key === key))
        return;
    const actorId = (await tx.doc(ActorState, conversationId)).id;
    if (!actorId)
        throw new Error("actor_missing");
    const runEpochId = await currentRunEpoch(tx, conversationId);
    return { id: key, actorId, callId, taskId, revision: ++resolved.revision, createdAt: api.now(),
        ...(runEpochId && { runEpochId }) };
}
function changed(record) {
    return { status: "target_changed", currentRevision: String(record.revision) };
}
async function resolveGate(harness, input, ctx) {
    const { key, taskId, callId, expectedRevision } = input;
    const approval = "decision" in input;
    let abort;
    const outcome = await harness.commit(async (tx) => {
        const pending = approval ? await tx.doc(PendingApprovals) : await tx.doc(PendingQuestions);
        const { recent } = await tx.doc(ResolvedGates);
        const record = pending.byTask[taskId];
        if (!record || record.key !== key || record.taskId !== taskId) {
            if (recent.some(item => item.taskId === taskId && item.key === key && item.callId === callId &&
                item.revision === expectedRevision && item.digest === (approval ? input.digest : undefined)))
                return { status: "already_answered" };
            return { status: "expired" };
        }
        if (record.callId !== callId || record.revision !== expectedRevision)
            return changed(record);
        if (approval) {
            if (!("digest" in record) || record.digest !== input.digest)
                return changed(record);
            const spend = record.kind === "spend_limit";
            if (input.decision !== "end_job" && spend !== (input.decision === "approve_spend_limit"))
                return changed(record);
            if (input.nextSpendLimitUsd !== undefined && (input.decision !== "approve_spend_limit" ||
                !Number.isFinite(input.nextSpendLimitUsd) || input.nextSpendLimitUsd < 0))
                return changed(record);
        }
        const task = await tx.task(taskId);
        const token = approval ? ApprovalSignal : QuestionSignal;
        if (!task || task.abortRequested || task.state.status === "terminal" || task.state.status === "completing" ||
            task.conversationId !== record.conversationId ||
            (task.state.status === "sleeping" && !task.state.signals?.some(s => s.signal === token.name && s.key === key))) {
            delete pending.byTask[taskId];
            return { status: "expired" };
        }
        const live = await tx.doc(LiveDoc, task.conversationId);
        const spend = record.kind === "spend_limit";
        const permission = task.kind === "rph.acp.permission";
        const binding = task.input;
        const matches = spend
            ? task.kind === SpendWait.definition.name && task.owner === live.run?.taskId
            : permission ? approval && record.kind === "tool_approval" && binding && typeof binding === "object" &&
                !Array.isArray(binding) && binding.key === key && binding.digest === input.digest &&
                binding.callId === callId && binding.revision === expectedRevision &&
                (await tx.doc(ActorState, task.conversationId)).id === record.actorId
                : record.kind === "artifact_hold" || (task.kind === ToolTask.definition.name &&
                    (live.tools?.some(slot => slot.taskId === taskId && slot.callId === callId && slot.status !== "done") ||
                        live.nestedTools?.some(slot => slot.taskId === taskId && slot.callId === callId && slot.status !== "done")));
        if (!matches) {
            delete pending.byTask[taskId];
            return { status: "expired" };
        }
        const { id, runEpochId } = record;
        const limit = spend && approval && input.decision === "approve_spend_limit"
            ? await tx.doc(SpendLimit, task.conversationId) : undefined;
        const sent = approval
            ? await tx.signal(task.id, ApprovalSignal, key, { digest: input.digest, callId, expectedRevision,
                approved: input.decision === "approve" || input.decision === "approve_spend_limit", decision: input.decision,
                ...(input.nextSpendLimitUsd !== undefined && { nextSpendLimitUsd: input.nextSpendLimitUsd }) })
            : await tx.signal(task.id, QuestionSignal, key, { action: input.action, callId, expectedRevision,
                answer: input.action === "pass_empty" ? "" : (input.answer ?? "") });
        if (sent === "invalid")
            throw new Error("invalid_gate_signal");
        delete pending.byTask[taskId];
        if (sent !== "delivered")
            return { status: "expired" };
        if (limit && approval) {
            limit.run = spendRun(runEpochId, live.run?.inputs[0]);
            if (input.nextSpendLimitUsd === undefined) {
                limit.approved = true;
                delete limit.nextSpendLimitUsd;
            }
            else {
                delete limit.approved;
                limit.nextSpendLimitUsd = input.nextSpendLimitUsd;
            }
        }
        if (approval && input.decision === "end_job" && !permission)
            abort = live.run?.taskId;
        recent.push({ id, key, taskId, callId, revision: expectedRevision, ...(approval && { digest: input.digest }) });
        if (recent.length > 500)
            recent.splice(0, recent.length - 500);
        return { status: "resolved" };
    }, ctx);
    if (abort !== undefined)
        await harness.abortTask(abort, BACKGROUND_CONTEXT);
    return outcome;
}
export function resolvePendingApproval(harness, input, ctx) {
    return resolveGate(harness, input, ctx);
}
export function resolvePendingQuestion(harness, input, ctx) {
    return resolveGate(harness, input, ctx);
}
export function createApprovalGateExtension({ harness, requiresApproval, preview, text = guidanceText() }) {
    return defineExtension({ name: "rph.approvals", hooks: [hook(ToolTask, {
                async beforeTool(call, api, ctx) {
                    const previous = await api.memo("rph.approval.digest", ctx);
                    if (previous === undefined && !await requiresApproval(call, api))
                        return;
                    const args = copyJson(call.arguments, { omitUndefinedProperties: true });
                    const previewData = await preview?.(call, api);
                    const baseStateRevision = typeof previewData?.baseStateRevision === "string" ? previewData.baseStateRevision : undefined;
                    const digest = approvalDigest(call.name, args, "tool_approval", baseStateRevision);
                    const expected = previous ?? await api.memo("rph.approval.digest", digest, ctx);
                    const key = "approval-" + api.taskId;
                    const signal = await api.readSignal(ApprovalSignal, key, ctx);
                    const waiting = digest === expected && !signal;
                    await harness().commit(async (tx) => {
                        const doc = await tx.doc(PendingApprovals);
                        if (!waiting) {
                            delete doc.byTask[api.taskId];
                            return;
                        }
                        if (doc.byTask[api.taskId])
                            return;
                        const base = await gateBase(tx, api, key, call.id);
                        if (base)
                            doc.byTask[api.taskId] = { ...base, key, kind: "tool_approval", tool: call.name, args,
                                digest, conversationId: api.conversationId, ...(previewData && { preview: previewData }),
                                ...(baseStateRevision !== undefined && { baseStateRevision }) };
                    }, ctx);
                    if (waiting)
                        return { sleep: { signals: [ApprovalSignal.key(key)] } };
                    const block = digest !== expected || signal?.kind !== "value" || signal.value.digest !== expected ||
                        (signal.value.callId !== undefined && signal.value.callId !== call.id)
                        ? "digest_mismatch" : !signal.value.approved || signal.value.decision === "end_job" ? "approval_denied" : undefined;
                    if (block)
                        return { block: await api.memo("rph.approval.block", block, ctx) };
                },
                async afterTool(_call, outcome, api, ctx) {
                    if (!outcome.isError)
                        return;
                    if ((await api.snapshot(PendingApprovals, ctx))?.byTask[api.taskId]) {
                        await harness().commit(async (tx) => { delete (await tx.doc(PendingApprovals)).byTask[api.taskId]; }, ctx);
                    }
                    if (!outcome.diagnostics?.some(item => item.code === "blocked"))
                        return;
                    const code = await api.memo("rph.approval.block", ctx);
                    if (!code)
                        return;
                    return { isError: true, output: [{ type: "text", text: text.prompt("tool-gates", {}, code) || code }] };
                },
            })] });
}
export function createAskUserTool(text = guidanceText()) {
    return defineTool({
        name: "ask_user", description: text.tool("ask_user"), replay: "safe", structuredOutputSchema: {},
        parameters: obj({ question: str(), choices: opt(arr(str())) }),
        async execute({ question, choices }, api, ctx) {
            const key = "question-" + api.taskId;
            const signal = await api.readSignal(QuestionSignal, key, ctx);
            await api.commit(async (tx) => {
                const doc = await tx.doc(PendingQuestions);
                if (signal)
                    delete doc.byTask[api.taskId];
                else if (!doc.byTask[api.taskId]) {
                    const base = await gateBase(tx, api, key, api.callId);
                    if (base)
                        doc.byTask[api.taskId] = { ...base, key, kind: "question", question,
                            conversationId: api.conversationId, ...(choices && { choices }) };
                }
            }, ctx);
            if (!signal)
                return { kind: "sleep", signals: [QuestionSignal.key(key)] };
            if (signal.kind !== "value" || (signal.value.callId !== undefined && signal.value.callId !== api.callId))
                return failure("question_expired");
            return result({ answer: signal.value.action === "pass_empty" ? "" : signal.value.answer });
        },
        async cancel(_args, api, ctx) {
            await api.commit(async (tx) => { delete (await tx.doc(PendingQuestions)).byTask[api.taskId]; }, ctx);
        },
    });
}
// Pi can sleep before tool intent. A model request instead waits on an
// owned, cancellable child whose admission and approval row commit together.
const SpendWait = defineTask({
    name: "rph.spend.wait", version: 1, initial: () => ({ phase: "check" }),
    phases: {
        async check({ input }, runtime, ctx) {
            const { taskId, conversationId } = runtime;
            const { spendSnapshot, callId } = input;
            const key = "spend-" + taskId;
            const digest = approvalDigest("spend_limit", spendSnapshot, "spend_limit");
            const signal = await runtime.readSignal(ApprovalSignal, key, ctx);
            await runtime.commit(async (tx) => {
                const { byTask } = await tx.doc(PendingApprovals);
                if (signal) {
                    delete byTask[taskId];
                    const approved = signal.kind === "value" && signal.value.callId === callId &&
                        signal.value.digest === digest && signal.value.approved && signal.value.decision === "approve_spend_limit";
                    return { status: "terminal", outcome: { status: "completed", result: approved } };
                }
                const base = byTask[taskId] ?? await gateBase(tx, runtime, key, callId);
                if (base)
                    byTask[taskId] = { ...base, key, kind: "spend_limit", tool: "spend_limit",
                        args: spendSnapshot, digest, spendSnapshot, conversationId };
                return { status: "sleeping", signals: [ApprovalSignal.key(key)], checkpoint: { phase: "check" } };
            }, ctx);
        },
    },
    async abort(_, runtime, ctx) {
        await runtime.commit(async (tx) => {
            delete (await tx.doc(PendingApprovals)).byTask[runtime.taskId];
            return { status: "terminal", outcome: { status: "aborted" } };
        }, ctx);
    },
});
export function createSpendLimitGate(getHarness, readSpend) {
    return defineExtension({ name: "rph.spend", tasks: [SpendWait], hooks: [hook(GenerationTask, {
                async beforeRequest(_, api, ctx) {
                    const harness = getHarness();
                    await runGenerationGate(harness, api.taskId, ctx, async () => {
                        const snapshot = await readSpend(api, ctx);
                        if (!snapshot)
                            return;
                        const wait = await harness.commit(async (tx) => {
                            const limit = await tx.doc(SpendLimit, api.conversationId);
                            const live = await tx.doc(LiveDoc, api.conversationId);
                            const run = spendRun(await currentRunEpoch(tx, api.conversationId), live.run?.inputs[0]);
                            // UsageDoc is cumulative for this conversation. Measure the run's
                            // spend and tokens against one durable starting point across retries.
                            if (limit.run !== run) {
                                limit.run = run;
                                limit.baseUsd = snapshot.currentUsd;
                                limit.baseTokens = snapshot.tokensUsed;
                                delete limit.nextSpendLimitUsd;
                                delete limit.approved;
                            }
                            const currentUsd = Math.max(0, snapshot.currentUsd - (limit.baseUsd ?? 0));
                            const tokensUsed = Math.max(0, snapshot.tokensUsed - (limit.baseTokens ?? 0));
                            const limitUsd = limit.nextSpendLimitUsd ?? snapshot.limitUsd;
                            if (limit.approved || currentUsd < limitUsd)
                                return;
                            const callId = `spend:${api.taskId}:${live.generation?.attempt ?? 1}`;
                            return tx.createTask(SpendWait, { callId, spendSnapshot: { currentUsd, tokensUsed, limitUsd } }, { ownership: { kind: "task", taskId: api.taskId }, abandonOnRestart: true });
                        }, ctx);
                        if (wait === undefined)
                            return;
                        const { outcome } = (await harness.waitForTask(wait, ctx)).state;
                        if (outcome.status !== "completed" || !outcome.result)
                            await stopGeneration(harness, api.taskId, ctx);
                    });
                },
            })] });
}
//# sourceMappingURL=gates.js.map