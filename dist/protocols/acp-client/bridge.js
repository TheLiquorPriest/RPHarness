// PLAN.md §4.5. Pi Durable owns entries, live deltas and sleeping tasks.
// The bridge translates ACP events and binds each permission to the worker's
// ApprovalSignal. Only the external process can continue its stdio request.
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { AssistantEntry, defineTask, LiveDoc, } from "@earendil-works/pi-durable";
import { ActorState } from "../../core/actors/state.js";
import { ApprovalSignal } from "../../daemon/workers/supervisor.js";
import { PendingApprovals, ResolvedGates } from "../../tools/room/gates.js";
import { configFingerprint } from "../mcp-client/gate.js";
import { object } from "../rpc.js";
import { cancelled } from "./protocol.js";
const PermissionTask = defineTask({
    name: "rph.acp.permission", version: 1,
    initial: () => ({ phase: "permission" }),
    phases: {
        async permission({ input }, runtime, context) {
            const answer = await runtime.readSignal(ApprovalSignal, input.key, context);
            if (!answer) {
                await runtime.commit(() => ({
                    status: "sleeping", signals: [ApprovalSignal.key(input.key)], checkpoint: { phase: "permission" },
                }), context);
                return;
            }
            const result = answer.kind === "value" && answer.value.digest === input.digest &&
                answer.value.callId === input.callId && answer.value.expectedRevision === input.revision &&
                answer.value.decision === "approve" && answer.value.approved;
            await runtime.commit(async (tx) => {
                delete (await tx.doc(PendingApprovals)).byTask[runtime.taskId];
                return { status: "terminal", outcome: { status: "completed", result } };
            }, context);
        },
    },
    async abort(_task, runtime, context) {
        await runtime.commit(async (tx) => {
            delete (await tx.doc(PendingApprovals)).byTask[runtime.taskId];
            return { status: "terminal", outcome: { status: "aborted" } };
        }, context);
    },
});
export const AcpApprovalExtension = { name: "rph.acp", tasks: [PermissionTask] };
function partial(agent) {
    return {
        role: "assistant", api: "acp", provider: "acp", model: agent, responseId: randomUUID(),
        timestamp: Date.now(), stopReason: "stop",
        content: [],
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    };
}
// One external session per conversation. Tool calls are events: copying them
// into assistant model content would ask Pi to execute the agent's work again.
export class AcpPiBridge {
    #options;
    #message;
    #last = 0;
    constructor(options) {
        this.#options = options;
        if (!options.registry.snapshot().task(PermissionTask.definition.name))
            options.registry.install(AcpApprovalExtension);
    }
    async onUpdate(event, replay = false) {
        if (event.sessionId !== this.#options.sessionId)
            throw new Error("acp_wrong_session");
        if (replay)
            return;
        const { sessionUpdate, content } = event.update;
        if ((sessionUpdate === "agent_message_chunk" || sessionUpdate === "agent_thought_chunk") &&
            object(content) && content.type === "text" && typeof content.text === "string") {
            const message = this.#message ??= partial(this.#options.agent);
            const last = message.content.at(-1);
            if (sessionUpdate === "agent_message_chunk") {
                if (last?.type === "text")
                    last.text += content.text;
                else
                    message.content.push({ type: "text", text: content.text });
            }
            else {
                if (last?.type === "thinking")
                    last.thinking += content.text;
                else
                    message.content.push({ type: "thinking", thinking: content.text });
            }
            if (performance.now() - this.#last >= (this.#options.progressMs ?? 100) || !this.#last)
                await this.#publish();
            return;
        }
        await this.#publish(event);
    }
    async #publish(event) {
        const { conversation } = this.#options;
        const message = this.#message;
        await conversation.commit(async (tx) => {
            if (message) {
                const live = await tx.doc(LiveDoc, conversation.id);
                if (live.run || (live.generation && live.generation.message?.responseId !== message.responseId))
                    throw new Error("conversation_busy");
                live.generation = { attempt: 1, message: structuredClone(message) };
            }
            if (event)
                await tx.appendEntry(conversation.id, { kind: "rph.acp.event", data: event });
        }, ctx, event ? undefined : { persistence: { kind: "deferred" } });
        if (message)
            this.#last = performance.now();
    }
    async onEnd(sessionId, stop, provenance) {
        if (sessionId !== this.#options.sessionId)
            throw new Error("acp_wrong_session");
        const message = this.#message;
        if (!message)
            return;
        const { conversation } = this.#options;
        message.stopReason = !stop ? "error" : stop.stopReason === "cancelled" ? "aborted" :
            stop.stopReason === "max_tokens" ? "length" : "stop";
        if (stop)
            message.rawStopReason = stop.stopReason;
        if (provenance) {
            message.provider = provenance.provider;
            if (provenance.model)
                message.model = provenance.model;
            message.timestamp = provenance.timestamp;
            if (provenance.effort)
                message.providerThinkingLevel = provenance.effort;
        }
        await conversation.commit(async (tx) => {
            const live = await tx.doc(LiveDoc, conversation.id);
            if (live.run || live.generation?.message?.responseId !== message.responseId)
                throw new Error("conversation_busy");
            delete live.generation;
            await tx.appendEntry(AssistantEntry, conversation.id, { model: [message] });
        }, ctx);
        this.#message = undefined;
        this.#last = 0;
    }
    async requestPermission(request, signal) {
        const { conversation, harness, sessionId, onApproval, onSettled } = this.#options;
        if (signal.aborted || sessionId !== request.sessionId)
            return cancelled();
        if (this.#message)
            await this.#publish();
        if (signal.aborted)
            return cancelled();
        const key = randomUUID();
        const digest = configFingerprint({ request, key, conversationId: conversation.id });
        const callId = request.toolCall.toolCallId;
        const pending = await conversation.commit(async (tx) => {
            const actorId = (await tx.doc(ActorState, conversation.id)).id;
            if (!actorId)
                throw new Error("actor_missing");
            const revision = ++(await tx.doc(ResolvedGates)).revision;
            const taskId = await tx.createTask(PermissionTask, { key, digest, callId, revision }, { ownership: { kind: "conversation" }, abandonOnRestart: true });
            const gate = {
                id: key, kind: "tool_approval", actorId, taskId, callId, revision, createdAt: Date.now(),
                key, digest, tool: callId, args: copyJson(request), conversationId: conversation.id,
            };
            (await tx.doc(PendingApprovals)).byTask[taskId] = gate;
            await tx.appendEntry(conversation.id, { kind: "rph.acp.event",
                data: { method: "session/request_permission", taskId, key, digest, request: gate.args } });
            return gate;
        }, ctx);
        const { taskId } = pending;
        const abort = () => {
            void harness.abortTask(taskId, ctx).catch(error => console.error("acp_permission_abort_failed", error instanceof Error ? error.name : "unknown"));
        };
        signal.addEventListener("abort", abort, { once: true });
        try {
            harness.resume();
            if (signal.aborted)
                abort();
            else
                await onApproval(pending);
            const { outcome } = (await harness.waitForTask(taskId, ctx)).state;
            if (signal.aborted || outcome.status !== "completed")
                return cancelled();
            // A single ApprovalSignal never authorizes future calls.
            const option = request.options.find(o => o.kind === (outcome.result ? "allow_once" : "reject_once"));
            if (!option)
                return cancelled();
            return { outcome: { outcome: "selected", optionId: option.optionId } };
        }
        catch (error) {
            await harness.abortTask(taskId, ctx);
            throw error;
        }
        finally {
            signal.removeEventListener("abort", abort);
            onSettled?.(pending);
        }
    }
}
//# sourceMappingURL=bridge.js.map