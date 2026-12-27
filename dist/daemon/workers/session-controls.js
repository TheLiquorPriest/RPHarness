// CONTRACT §§8.4–8.7, 10.5, 11.3. Use Pi Durable's indexed request lookup, inbox and
// admission transaction. No queue decision survives a trip off the session line.
import { isChordError } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, createContextKey, withContextValue } from "@earendil-works/chord/context";
import { GenerationTask, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { HostToolsContract } from "rp-harness/contracts";
import { Admission, applyScopedHold, isActorHeldInTx, observeFailedRuns, releaseSubmissionEpoch } from "../../core/actors/holds.js";
import { cutoffActors } from "../../core/actors/cancellation.js";
import { abortRunEpoch } from "../../core/actors/registry.js";
import { Actors } from "../../core/actors/state.js";
import { executeHotSwapModel } from "../../models/hotswap.js";
import { guardProviderAuth } from "../../models/retry/refusal.js";
import { canonicalizeActorId } from "../../multiplex/adapter/ids.js";
import { resolvePendingApproval, resolvePendingQuestion } from "../../tools/room/gates.js";
async function queued(tx, root, input) {
    const { actorId, conversationId, requestId } = input;
    const named = actorId === undefined ? undefined : (await tx.doc(Actors)).byId["actor:" + canonicalizeActorId(actorId)];
    if (actorId !== undefined && (!named || (conversationId !== undefined && named.conversationId !== conversationId)))
        return "not_found";
    const id = (conversationId ?? named?.conversationId ?? root.id);
    const record = await tx.submissionByRequest(id, requestId);
    if (!record || record.type !== "input")
        return "not_found";
    if (record.status === "placed") {
        const { run, generation } = await tx.doc(LiveDoc, id);
        const admission = await tx.doc(Admission, id);
        if (!run || run.turns || !run.inputs.includes(record.id) || admission.claimed === run.inputs[0] ||
            admission.stopping === run.taskId || (generation?.attempt ?? 1) > 1 || generation?.message)
            return "already_delivered";
        return { kind: "placed", id, run, admission, record };
    }
    if (record.status !== "queued")
        return record.entry === undefined ? "not_found" : "already_delivered";
    const { items } = await tx.doc(InboxDoc, id);
    const index = items.findIndex(item => item.id === record.id);
    const item = items[index];
    if (!item || item.mode === "write") {
        const { run } = await tx.doc(LiveDoc, id);
        return run?.inputs.includes(record.id) ? "already_delivered" : "not_found";
    }
    return { kind: "queued", id, items, item, index };
}
async function hostTools(host, ctx) {
    try {
        return await host.get(HostToolsContract, {}, ctx);
    }
    catch (error) {
        if (isChordError(error, "unavailable") &&
            (error.reason === "undeclared" || error.message.includes("not served"))) {
            console.warn("actor_hold_notification_unavailable", { reason: error.reason });
            return undefined;
        }
        throw error;
    }
}
export function createSessionControls(deps) {
    const { harness, root, actors, sessionId, acp } = deps;
    observeFailedRuns(harness);
    guardProviderAuth(deps.models, harness, deps.mux);
    // Use the generation marks from this exact stop transaction. Looking up
    // actors or epoch inputs separately can cancel a successor on the same
    // seat, miss a task-owned child, or stop a run on a rejected request.
    async function stop(ctx, operation) {
        if (!acp)
            return operation(ctx);
        const request = createContextKey("rph.acp.stop");
        let drain;
        const observer = harness.observeCommits({
            advance({ changes }, context) {
                if (!context.value(request))
                    return;
                const ids = new Set();
                for (const change of changes) {
                    if (change.type === "task" && change.value.abortRequested && change.value.kind === GenerationTask.definition.name)
                        ids.add(change.value.conversationId);
                }
                // Pi observers must return before an abort can call back into the
                // session. Join the transport drain alongside Pi's own task drain.
                if (ids.size) {
                    drain = Promise.resolve().then(() => acp.cancelConversations(ids)).catch(error => ({ error }));
                }
            },
            end() { observer.detach(); },
        });
        try {
            return await operation(withContextValue(request, true, ctx));
        }
        finally {
            observer.detach();
            const failure = await drain;
            if (failure)
                throw failure.error;
        }
    }
    return {
        abortEpoch(input, ctx) {
            if (input.sessionId !== undefined && input.sessionId !== sessionId)
                throw new Error("session_mismatch");
            return stop(ctx, context => abortRunEpoch(harness, input, context));
        },
        cutoffActors(input, ctx) {
            if (input.sessionId !== undefined && input.sessionId !== sessionId)
                throw new Error("session_mismatch");
            return stop(ctx, context => cutoffActors(harness, input, context));
        },
        editQueuedSubmission(input, ctx) {
            return harness.commit(async (tx) => {
                const target = await queued(tx, root, input);
                if (target === "not_found")
                    return { ok: false, code: target };
                if (target === "already_delivered")
                    return { ok: false, code: target, phase: "delivered_to_model" };
                const { held } = await isActorHeldInTx(tx, target.id);
                if (target.kind === "placed") {
                    const original = (await tx.entry(target.record.entry))?.model?.[0];
                    if (original?.role !== "user")
                        throw new Error("submission_entry_mismatch");
                    target.admission.refresh = target.run.taskId;
                    await tx.appendEntry(target.id, { kind: "rph.window", edits: [{ target: target.record.entry,
                                action: "replace", messages: [{ ...original, content: input.text }] }] });
                }
                else
                    target.item.content = input.text;
                return { ok: true, phase: held ? "held_at_seat" : "waiting_to_send" };
            }, ctx);
        },
        async withdrawQueuedSubmission(input, ctx) {
            let stop;
            const result = await harness.commit(async (tx) => {
                const target = await queued(tx, root, input);
                if (typeof target === "string")
                    return { ok: false, code: target };
                const submissionId = target.kind === "placed" ? target.record.id : target.item.id;
                if (target.kind === "placed") {
                    const { run, admission, record, id } = target;
                    const others = await Promise.all(run.inputs.filter(entry => entry !== submissionId).map(entry => tx.submission(entry)));
                    if (others.some(input => input?.type === "input")) {
                        run.inputs.splice(run.inputs.indexOf(submissionId), 1);
                        admission.refresh = run.taskId;
                    }
                    else {
                        // Fence a concurrent resume before releasing any hold. Pi aborts
                        // just the generation that owned this last user input.
                        stop = admission.stopping = run.taskId;
                    }
                    await releaseSubmissionEpoch(tx, submissionId);
                    await tx.appendEntry(id, { kind: "rph.excise", edits: [{ target: record.entry, action: "omit" }] });
                }
                else {
                    target.items.splice(target.index, 1);
                    await releaseSubmissionEpoch(tx, submissionId);
                }
                tx.settleSubmission(submissionId, { status: "unanswered", reason: "aborted" });
                return { ok: true };
            }, ctx);
            if (stop !== undefined)
                await harness.abortTask(stop, BACKGROUND_CONTEXT);
            return result;
        },
        async wakeActorNow({ actorId, requestId }, ctx) {
            const conversation = await actors.find(actorId, ctx);
            if (!conversation)
                return { ok: false };
            return harness.commit(async (tx) => {
                const { id } = conversation;
                if ((await tx.doc(Actors)).byId["actor:" + canonicalizeActorId(actorId)]?.conversationId !== id ||
                    (await isActorHeldInTx(tx, id)).held || (await tx.doc(LiveDoc, id)).run)
                    return { ok: false };
                if (requestId !== undefined) {
                    const existing = await tx.submissionByRequest(id, requestId);
                    if (existing && existing.type !== "continue")
                        return { ok: false };
                }
                if (!(await tx.doc(InboxDoc, id)).items.length) {
                    // A passive room write to an idle seat is already placed. It is
                    // absent from InboxDoc and still owes a turn until the next answer.
                    const latest = await tx.latestEntryId(id);
                    const tail = latest && await tx.entry(latest);
                    const message = tail && tail.model?.at(-1);
                    if (!message || (message.role !== "user" && message.role !== "toolResult"))
                        return { ok: false };
                }
                const submissionId = await conversation.admit(tx, { type: "continue", requestId });
                return { ok: true, submissionId };
            }, ctx);
        },
        async holdScope(input, ctx) {
            if (input.targetId && (input.scope === "actor" || input.scope === "standing_actor"))
                input = { ...input, targetId: canonicalizeActorId(input.targetId) };
            let tools;
            let acquired;
            try {
                return await applyScopedHold(harness, input, ctx, {
                    sessionId,
                    async onActorHeld(event, callCtx) {
                        const host = deps.getHost?.();
                        if (!host)
                            return;
                        acquired = await (tools ??= hostTools(host, callCtx));
                        if (acquired && !await acquired.onActorHeld(event, callCtx))
                            throw new Error("actor_hold_not_accepted");
                    },
                });
            }
            finally {
                acquired?.release();
            }
        },
        hotSwapModel(input, ctx) {
            return executeHotSwapModel(deps, input, ctx);
        },
        answerApproval(input, ctx) {
            return resolvePendingApproval(harness, input, ctx);
        },
        answerQuestion(input, ctx) {
            return resolvePendingQuestion(harness, input, ctx);
        },
    };
}
//# sourceMappingURL=session-controls.js.map