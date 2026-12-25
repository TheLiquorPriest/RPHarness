// CONTRACT §§8.4–8.7. Use Pi Durable's indexed request lookup, inbox and
// admission transaction. No queue decision survives a trip off the session line.
import { isChordError } from "@earendil-works/chord";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { HostToolsContract } from "rp-harness/contracts";
import { applyScopedHold, isActorHeldInTx, observeFailedRuns, releaseSubmissionEpoch } from "../../core/actors/holds.js";
import { Actors } from "../../core/actors/state.js";
import { executeHotSwapModel } from "../../models/hotswap.js";
import { guardProviderAuth } from "../../models/retry/refusal.js";
import { resolvePendingApproval, resolvePendingQuestion } from "../../tools/room/gates.js";
async function queued(tx, root, input) {
    const { actorId, conversationId, requestId } = input;
    const named = actorId === undefined ? undefined : (await tx.doc(Actors)).byId["actor:" + actorId];
    if (actorId !== undefined && (!named || (conversationId !== undefined && named.conversationId !== conversationId)))
        return "not_found";
    const id = (conversationId ?? named?.conversationId ?? root.id);
    const record = await tx.submissionByRequest(id, requestId);
    if (!record || record.type !== "input")
        return "not_found";
    if (record.status !== "queued")
        return record.entry === undefined ? "not_found" : "already_delivered";
    const { items } = await tx.doc(InboxDoc, id);
    const index = items.findIndex(item => item.id === record.id);
    const item = items[index];
    if (!item || item.mode === "write") {
        const { run } = await tx.doc(LiveDoc, id);
        return run?.inputs.includes(record.id) ? "already_delivered" : "not_found";
    }
    return { id, items, item, index };
}
async function hostTools(host, ctx) {
    try {
        return await host.get(HostToolsContract, {}, ctx);
    }
    catch (error) {
        if (isChordError(error, "unavailable") &&
            (error.reason === "undeclared" || error.message.includes("not served")))
            return undefined;
        throw error;
    }
}
export function createSessionControls(deps) {
    const { harness, root, actors, sessionId } = deps;
    observeFailedRuns(harness);
    guardProviderAuth(deps.models, harness, deps.mux);
    return {
        editQueuedSubmission(input, ctx) {
            return harness.commit(async (tx) => {
                const target = await queued(tx, root, input);
                if (target === "not_found")
                    return { ok: false, code: target };
                if (target === "already_delivered")
                    return { ok: false, code: target, phase: "delivered_to_model" };
                const { held } = await isActorHeldInTx(tx, target.id);
                target.item.content = input.text;
                return { ok: true, phase: held ? "held_at_seat" : "waiting_to_send" };
            }, ctx);
        },
        withdrawQueuedSubmission(input, ctx) {
            return harness.commit(async (tx) => {
                const target = await queued(tx, root, input);
                if (typeof target === "string")
                    return { ok: false, code: target };
                const submissionId = target.item.id;
                await releaseSubmissionEpoch(tx, submissionId);
                target.items.splice(target.index, 1);
                tx.settleSubmission(submissionId, { status: "unanswered", reason: "aborted" });
                return { ok: true };
            }, ctx);
        },
        async wakeActorNow({ actorId, requestId }, ctx) {
            const conversation = await actors.find(actorId, ctx);
            if (!conversation)
                return { ok: false };
            return harness.commit(async (tx) => {
                const { id } = conversation;
                if ((await tx.doc(Actors)).byId["actor:" + actorId]?.conversationId !== id ||
                    (await isActorHeldInTx(tx, id)).held || (await tx.doc(LiveDoc, id)).run)
                    return { ok: false };
                if (requestId !== undefined) {
                    const existing = await tx.submissionByRequest(id, requestId);
                    if (existing && existing.type !== "continue")
                        return { ok: false };
                }
                else if (!(await tx.doc(InboxDoc, id)).items.length) {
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
            let tools;
            try {
                return await applyScopedHold(harness, input, ctx, {
                    sessionId,
                    async onActorHeld(event, callCtx) {
                        const host = deps.getHost?.();
                        if (!host)
                            return;
                        const ref = await (tools ??= hostTools(host, callCtx));
                        if (ref && !await ref.onActorHeld(event, callCtx))
                            throw new Error("actor_hold_not_accepted");
                    },
                });
            }
            finally {
                (await tools)?.release();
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