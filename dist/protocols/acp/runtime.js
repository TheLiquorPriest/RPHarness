// CONTRACT §§6.3, 10.4, 11.1–11.5. Pi Durable owns the generation, its
// child ToolTasks, the transcript and the rewindable session pointer. The
// external ACP process owns only the continuation behind that pointer.
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { AgentDoc, defineDoc } from "@earendil-works/pi-durable";
import { McpError } from "@earendil-works/pi-mcp";
import { MuxSeatsDocToken, reportSeatFault } from "pi-multiplex";
import { ActorState } from "../../core/actors/state.js";
import { onConfigGenerationChange } from "../../models/hotswap.js";
import { canonicalProvider, isAcpModel } from "../../models/provider.js";
import { seatId } from "../../multiplex/adapter/ids.js";
import { AcpPiBridge, acpMessage } from "../acp-client/bridge.js";
import { configOption, createAgyAcpConfig } from "../acp-client/client.js";
import { cancelled } from "../acp-client/protocol.js";
import { AcpSeatDriver, faultCode } from "../acp-driver/driver.js";
import { createRegistrySeatDispatcher } from "../acp-driver/seat-mcp.js";
import { configFingerprint } from "../mcp-client/gate.js";
import { acpModelCatalog } from "./discovery.js";
import { ensureAcpIsolatedDirs } from "./isolation.js";
import { AcpSchemaError, actorPrompt, structuredTurn } from "./prompt.js";
import { AcpPromptSemaphore } from "./semaphore.js";
export const AcpSessionDoc = defineDoc({
    kind: "rph.acp.session", scope: "conversation", version: 1, history: "rewindable", fork: "asOf",
    initial: () => ({}), checkpointWhen: () => true,
});
export class AcpActorRuntime {
    #options;
    #semaphore;
    #warm = new Map();
    #running = new Map();
    #closing;
    constructor(options) {
        this.#options = options;
        this.#semaphore = options.semaphore ?? new AcpPromptSemaphore(options.maxConcurrentAcpPrompts);
    }
    streamTurn(input) {
        const stream = createAssistantMessageEventStream();
        const { conversationId: id, resolved } = input;
        const message = acpMessage(resolved.modelId, resolved.provider);
        const running = { stop: new AbortController(), drained: Promise.withResolvers() };
        const signal = input.signal ? AbortSignal.any([input.signal, running.stop.signal]) : running.stop.signal;
        const events = input.onStreamEvent ?? this.#options.onStreamEvent;
        const run = async () => {
            if (this.#closing || this.#running.has(id))
                throw new Error("acp_unavailable");
            this.#running.set(id, running);
            signal.throwIfAborted();
            stream.push({ type: "start", partial: message });
            const stop = await this.#run(input, signal, stream, message);
            const reason = stop.stopReason === "max_tokens" || stop.stopReason === "max_turn_requests" ? "length" : "stop";
            const result = { ...message, stopReason: reason, rawStopReason: stop.stopReason,
                ...(stop.provenance.model && { responseModel: stop.provenance.model }),
                ...(stop.provenance.effort && { providerThinkingLevel: stop.provenance.effort }) };
            stream.push({ type: "done", reason, message: result });
        };
        void run().catch(error => {
            const code = signal.aborted ? "cancelled" : faultCode(error);
            const reason = code === "cancelled" ? "aborted" : "error";
            stream.push({ type: "error", reason, error: { ...message, stopReason: reason, errorMessage: code } });
            if (reason === "aborted")
                this.#options.log?.info("acp.session.cancelled", { conversationId: id });
            else {
                const event = { kind: "error", conversationId: String(id), code, message: code, recoverable: true };
                events?.(event);
            }
        }).finally(() => {
            stream.end();
            if (this.#running.get(id) === running)
                this.#running.delete(id);
            running.drained.resolve();
        });
        return stream;
    }
    async #fault(id, fault) {
        if (this.#options.onFault)
            return this.#options.onFault(fault);
        const { harness } = this.#options;
        const current = await harness.snapshot(MuxSeatsDocToken, "roster", ctx);
        if (current?.seats[fault.seatId]?.conversationId !== id)
            return;
        await harness.commit(async (tx) => {
            const roster = await tx.doc(MuxSeatsDocToken, "roster", null);
            if (roster.seats[fault.seatId]?.conversationId !== id)
                return;
            const code = fault.code === "schema_invalid" || fault.code === "policy_refusal" || fault.code === "invalid_effort"
                ? "execution_error" : fault.code;
            await reportSeatFault(tx, { ...fault, code });
        }, ctx);
    }
    async #select(warm, modelId, effort) {
        const { driver, connectionId } = warm;
        const info = driver.sessionInfo;
        const catalog = acpModelCatalog(info, { connectionId });
        const model = catalog.find(item => item.id === modelId || Object.values(item.variantModelIds).includes(modelId));
        const variant = effort && model?.variantModelIds[effort];
        if (effort && model && Object.keys(model.variantModelIds).length && !variant)
            throw new Error("invalid_effort");
        const selector = configOption(info, "model");
        if (variant || model?.id !== modelId || !selector) {
            await driver.setModel(variant ?? modelId);
        }
        else {
            // Base IDs belong to the model selector. Some peers only expose set_model.
            try {
                await driver.setConfigOption(selector.id, model.id);
            }
            catch (error) {
                if (!(error instanceof McpError) || error.code === -32800 || faultCode(error) !== "execution_error")
                    throw error;
                await driver.setModel(model.id);
            }
        }
        if (variant || effort === undefined)
            return;
        // Selecting a base can replace or remove the previous model's selector.
        const thought = configOption(driver.sessionInfo, "thought_level");
        if (!thought) {
            if (model && !model.supportedThinkingLevels.includes(effort))
                throw new Error("invalid_effort");
            return;
        }
        const choices = thought.options.map(option => option.value);
        const value = effort === "off" && choices.includes("none") ? "none" : effort;
        if (!choices.includes(value)) {
            if (thought.currentValue === value || (effort === "off" && thought.currentValue === "none"))
                return;
            throw new Error("invalid_effort");
        }
        await driver.setConfigOption(thought.id, value);
    }
    #watch(id, provider, driver) {
        const { harness, log } = this.#options;
        return onConfigGenerationChange(id, generation => {
            // A generation in progress keeps its original selection. Its successor
            // reads the new binding before dispatch, including changes of provider.
            if (this.#running.has(id))
                return;
            void harness.snapshot(ActorState, id, ctx).then(async (actor) => {
                if (actor?.configGeneration !== generation || this.#running.has(id) || this.#warm.get(id)?.driver !== driver)
                    return;
                if (!actor.model || canonicalProvider(actor.model.provider) !== canonicalProvider(provider)) {
                    await this.closeConversation(id);
                    return;
                }
                await this.hotSwapConversation(id, actor.model.modelId, actor.thinkingLevel);
            }).catch(error => {
                const code = faultCode(error);
                if (log)
                    log.error("acp.selection_failed", { conversationId: id, code });
                else
                    console.error("acp.selection_failed", code);
            });
        }, harness);
    }
    async #run(input, signal, stream, message) {
        const { harness, registry, gate: gates, onApproval, onSettled, log } = this.#options;
        const { conversationId: id, parentTaskId, resolved } = input;
        const config = resolved.acp ??
            (isAcpModel(resolved) ? { connectionId: canonicalProvider(resolved.provider) } : undefined);
        const root = config?.rootDir ?? this.#options.rootDir;
        if (!config || !root)
            throw new Error("acp_config_missing");
        const { connectionId, binaryPath, extraArgs } = config;
        const gate = typeof gates === "function" ? gates(connectionId) : gates;
        const [conversation, actor, agent, saved, parent, isolatedDirs] = await Promise.all([
            harness.conversation(id, ctx), harness.snapshot(ActorState, id, ctx), harness.snapshot(AgentDoc, id, ctx),
            harness.snapshot(AcpSessionDoc, id, ctx), harness.getTask(parentTaskId, ctx), ensureAcpIsolatedDirs(root, connectionId),
        ]);
        signal.throwIfAborted();
        if (!conversation || parent?.conversationId !== id || parent.abortRequested || parent.state.status !== "running")
            throw new Error("acp_parent_inactive");
        const seat = seatId(actor?.id || String(id));
        const settings = createAgyAcpConfig({ isolatedDirs, binaryPath, extraArgs });
        const approval = gate.require(settings);
        const digest = configFingerprint(settings);
        const effort = actor?.thinkingLevel ?? agent?.thinkingLevel ?? input.thinkingLevel;
        if (effort !== undefined && resolved.efforts?.length && !resolved.efforts.includes(effort))
            throw new Error("invalid_effort");
        const schema = input.structuredOutputSchema ?? config.structuredOutputSchema;
        const structured = schema !== undefined ? structuredTurn(schema) : undefined;
        const turn = new AbortController();
        let prompting = false;
        let permit;
        const dispatcher = createRegistrySeatDispatcher({
            canInvoke: () => prompting, actorRole: actor?.role ?? actor?.id,
            yieldPermit: work => {
                if (!prompting || !permit)
                    throw new Error("acp_parent_inactive");
                return permit.suspend(work);
            },
            registry, harness, conversationId: id, parentTaskId, signal: AbortSignal.any([signal, turn.signal]),
            structuredOutputSchema: schema, onStructuredOutput: structured?.submit,
            onToolsChanged: () => this.#warm.get(id)?.driver.toolsChanged(),
        });
        const prior = saved?.acpConnectionId === connectionId ? saved.acpSessionId : undefined;
        const forkFrom = prior && saved?.ownerConversationId !== id ? prior : undefined;
        const sessionId = forkFrom ? undefined : prior;
        let warm = this.#warm.get(id);
        const startup = new AbortController();
        const abortSetup = () => {
            startup.abort();
            if (warm)
                void warm.driver.close().catch(() => log?.error("acp.close_failed", { conversationId: id }));
        };
        let binding = { lost: new AbortController() };
        try {
            signal.addEventListener("abort", abortSetup, { once: true });
            if (warm && (warm.connectionId !== connectionId || warm.digest !== digest || warm.driver.closed)) {
                warm.unsubscribe();
                this.#warm.delete(id);
                await warm.driver.close();
                warm = undefined;
            }
            signal.throwIfAborted();
            if (!warm) {
                const driver = await AcpSeatDriver.mountSeat({
                    seatId: seat, config: settings, gate, dispatcher, runDir: isolatedDirs.baseDir, signal: startup.signal,
                    sessionId, forkFrom, recoverMissingSession: true, transport: this.#options.transport, drainMs: this.#options.drainMs,
                    callbacks: {
                        onUpdate: (update, replay) => binding.bridge?.onUpdate(update, replay),
                        onEnd: (key, stop, info) => binding.bridge?.onEnd(key, stop, info),
                        requestPermission: async (request, abort) => binding.bridge?.requestPermission(request, abort) ?? cancelled(),
                    },
                    onFault: fault => {
                        binding.fault = fault;
                        binding.lost.abort(new Error(fault.code));
                        const failed = this.#warm.get(id);
                        if (failed?.binding === binding)
                            failed.unsubscribe();
                        if (fault.code !== "cancelled")
                            return this.#fault(id, fault);
                    },
                });
                warm = { driver, connectionId, binding, digest, unsubscribe: this.#watch(id, resolved.provider, driver) };
                this.#warm.set(id, warm);
            }
            else {
                binding = warm.binding;
                delete binding.fault;
                await warm.selection;
                await warm.driver.reattach(dispatcher, sessionId, forkFrom);
            }
            const { driver } = warm;
            signal.throwIfAborted();
            log?.info("acp.session.ready", { connectionId, conversationId: id, attachment: driver.attachment });
            let prompt = actorPrompt(input.context, driver.attachment === "new");
            signal.removeEventListener("abort", abortSetup);
            const waiting = AbortSignal.any([signal, approval, binding.lost.signal]);
            for (let attempt = 0;; attempt++) {
                permit = await this.#semaphore.acquirePrompt(connectionId, waiting, config.maxConcurrentPrompts);
                waiting.throwIfAborted();
                signal.addEventListener("abort", abortSetup, { once: true });
                await this.#select(warm, resolved.modelId, effort);
                // A queued or rejected selection has not seeded the new session yet.
                // Recheck ownership at dispatch before moving the durable pointer.
                if (attempt === 0)
                    await harness.commit(async (tx) => {
                        const owner = await tx.task(parentTaskId);
                        waiting.throwIfAborted();
                        if (owner?.conversationId !== id || owner.state.status !== "running" || owner.abortRequested)
                            throw new Error("acp_parent_inactive");
                        const state = await tx.doc(AcpSessionDoc, id);
                        state.acpConnectionId = connectionId;
                        state.acpSessionId = driver.sessionId;
                        state.ownerConversationId = id;
                    }, ctx);
                signal.removeEventListener("abort", abortSetup);
                waiting.throwIfAborted();
                log?.info("acp.model.selected", { connectionId, conversationId: id, modelId: resolved.modelId,
                    ...(effort && { effort }) });
                const start = message.content.length;
                binding.bridge = new AcpPiBridge({
                    harness, registry, conversation, sessionId: driver.sessionId, agent: resolved.modelId, stream, message,
                    parentTaskId, callIndex: (input.callIndex ?? 0) + attempt, onSettled, yieldPermit: permit.suspend,
                    onApproval: onApproval ?? (pending => log?.info("acp.approval.pending", { conversationId: id, taskId: pending.taskId })),
                    onStreamEvent: input.onStreamEvent ?? this.#options.onStreamEvent,
                });
                prompting = true;
                const stop = await driver.prompt(prompt, signal);
                prompting = false;
                permit.release();
                permit = undefined;
                signal.throwIfAborted();
                if (stop.stopReason === "cancelled")
                    throw new DOMException("acp_cancelled", "AbortError");
                if (stop.stopReason === "refusal")
                    throw new Error("policy_refusal");
                if (!structured)
                    return stop;
                const text = message.content.slice(start).flatMap(part => part.type === "text" ? [part.text] : []).join("");
                const value = structured.output(text);
                if (value !== undefined) {
                    input.onStructuredOutput?.(value);
                    message.content = message.content.filter(part => part.type !== "text");
                    message.content.push({ type: "text", text: JSON.stringify(value) });
                    return stop;
                }
                if (attempt >= 1)
                    throw new AcpSchemaError();
                prompt = structured.repair();
            }
        }
        catch (error) {
            const code = faultCode(error);
            if (!signal.aborted && !binding.fault && code !== "cancelled")
                await this.#fault(id, { seatId: seat, code, message: code, at: Date.now(), retryable: true });
            if (binding.fault && !signal.aborted)
                throw new Error(binding.fault.code);
            throw error;
        }
        finally {
            permit?.release();
            prompting = false;
            turn.abort();
            await dispatcher.drain();
            signal.removeEventListener("abort", abortSetup);
            delete binding.bridge;
            if (warm?.driver.closed) {
                warm.unsubscribe();
                this.#warm.delete(id);
                await warm.driver.close();
            }
        }
    }
    async hotSwapConversation(id, modelId, effort) {
        const warm = this.#warm.get(id);
        if (!warm || warm.driver.closed || this.#running.has(id))
            return false;
        const selection = (warm.selection ?? Promise.resolve()).then(() => this.#select(warm, modelId, effort));
        warm.selection = selection;
        try {
            await selection;
            return true;
        }
        finally {
            if (warm.selection === selection)
                delete warm.selection;
        }
    }
    async cancelConversation(id) {
        const running = this.#running.get(id);
        if (!running)
            return;
        running.stop.abort();
        await running.drained.promise;
    }
    async closeConversation(id) {
        await this.cancelConversation(id);
        const warm = this.#warm.get(id);
        warm?.unsubscribe();
        this.#warm.delete(id);
        await warm?.driver.close();
    }
    close() {
        return this.#closing ??= Promise.resolve().then(async () => {
            const ids = new Set([...this.#running.keys(), ...this.#warm.keys()]);
            const results = await Promise.allSettled([...ids].map(id => this.closeConversation(id)));
            const failed = results.find(result => result.status === "rejected");
            if (failed)
                throw failed.reason;
        });
    }
}
//# sourceMappingURL=runtime.js.map