// CONTRACT §§6.3, 10.4, 11.1–11.5. Pi Durable owns generation identity,
// cancellation and nested tools. Pi AI's stream API has no task identity
// or local ACP transport, so bind the two at the invocation signal.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import { credentialFingerprint, providerCircuitBreaker, resolveModelInfo } from "../../models/index.js";
import { acpThinkingLevels, canonicalProvider, isAcpModel } from "../../models/provider.js";
import { normalizeCrossProviderThinking } from "../../prompts/zones/requests.js";
import { AcpActorRuntime, createAgyAcpConfig, ensureAcpIsolatedDirs, OwnerGate } from "../../protocols/acp/index.js";
import { acpMessage } from "../../protocols/acp-client/bridge.js";
import { recordModelCallSpan } from "../../telemetry/index.js";
const generations = new WeakMap();
export function createAcpGenerationExtension(models, seat) {
    return defineExtension({ name: "rph.acp.generation", hooks: [hook(GenerationTask, {
                beforeRequest(_, api, ctx) {
                    if (ctx.abortSignal)
                        generations.set(ctx.abortSignal, {
                            models, conversationId: api.conversationId, parentTaskId: api.taskId, seat: seat?.(ctx.abortSignal),
                        });
                },
            })] });
}
function workerLog(sessionId) {
    const write = (level) => (event, fields) => {
        process.stderr.write(JSON.stringify({ level, event, sessionId, ...fields }) + "\n");
    };
    return { info: write("info"), warn: write("warn"), error: write("error") };
}
// Only a model supplied by the worker's configured models port can choose
// the local transport. A submitted ModelRef carries no executable settings.
function standalone(model) {
    return { ...resolveModelInfo(model), api: "acp", transport: "acp",
        acp: model.acp ?? { connectionId: canonicalProvider(model.provider) } };
}
function bindStandalone(models, streamAcp) {
    const { stream, streamSimple } = models;
    const dispatch = (model, context, options) => isAcpModel(model)
        ? streamAcp(standalone(model), model, context, options) : stream.call(models, model, context, options);
    const simple = (model, context, options) => isAcpModel(model)
        ? streamAcp(standalone(model), model, context, options) : streamSimple.call(models, model, context, options);
    models.stream = dispatch;
    models.streamSimple = simple;
    return () => {
        if (models.stream === dispatch)
            models.stream = stream;
        if (models.streamSimple === simple)
            models.streamSimple = streamSimple;
    };
}
export function createSessionAcpBridge(options) {
    const { start, registry, harness, models, hostModels, eventStream, log = workerLog(start.id) } = options;
    const approvals = new Map();
    const active = new Map();
    let closing;
    // Reuse the approval across seats and model changes, never across a
    // change of launch settings. A late setup cannot revoke its replacement.
    function approve({ connectionId, rootDir = start.dataDir, binaryPath, extraArgs }) {
        const source = JSON.stringify([rootDir, binaryPath ?? "agy", extraArgs ?? []]);
        const current = approvals.get(connectionId);
        if (current?.source === source)
            return current;
        current?.revoke();
        const gate = new OwnerGate();
        let grant;
        const ready = ensureAcpIsolatedDirs(rootDir, connectionId).then(isolatedDirs => {
            if (closing || approvals.get(connectionId)?.gate !== gate)
                throw new Error("acp_revoked");
            const config = createAgyAcpConfig({ isolatedDirs, binaryPath, extraArgs });
            grant = { name: config.name, digest: gate.enable(config) };
        }).catch(error => {
            if (approvals.get(connectionId)?.gate === gate)
                approvals.delete(connectionId);
            throw error;
        });
        const approval = { source, gate, ready, revoke() { if (grant)
                gate.revoke(grant.name, grant.digest); } };
        approvals.set(connectionId, approval);
        return approval;
    }
    const runtime = new AcpActorRuntime({
        rootDir: start.dataDir, registry, harness, log,
        gate(connectionId) {
            const approval = approvals.get(connectionId);
            if (!approval || closing)
                throw new Error("connection_disabled");
            return approval.gate;
        },
        // Without an override the runtime verifies the seat still belongs to
        // the conversation before publishing the fault to multiplex.
        onFault: options.onFault,
        onApproval: options.onApproval ?? (pending => log.info("acp.approval.pending", { conversationId: pending.conversationId ?? null, taskId: pending.taskId })),
        onSettled: options.onSettled ?? (pending => log.info("acp.approval.settled", { conversationId: pending.conversationId ?? null, taskId: pending.taskId })),
        onStreamEvent(event) {
            const turn = active.get(Number(event.conversationId));
            if (turn)
                eventStream.emitActorEvent(event, "task:" + turn.parentTaskId);
        },
    });
    const streamAcp = (resolved, model, context, request) => {
        const out = createAssistantMessageEventStream();
        const signal = request?.signal;
        const generation = signal && generations.get(signal);
        const run = async () => {
            if (!generation || generation.models !== models)
                throw new Error("acp_generation_missing");
            const { conversationId, parentTaskId, seat } = generation;
            if (closing || active.has(conversationId))
                throw new Error("acp_unavailable");
            const turn = { parentTaskId, cancelled: false, drained: Promise.withResolvers() };
            active.set(conversationId, turn);
            try {
                const reasoning = request && "reasoning" in request ? request.reasoning : undefined;
                const thinkingLevel = seat?.thinkingLevel ?? MODEL_THINKING_LEVELS.find(level => level === reasoning);
                if (request?.telemetry)
                    void recordModelCallSpan(request.telemetry, {
                        sessionId: start.id, seatId: seat?.id ?? String(conversationId), provider: resolved.provider,
                        modelId: resolved.modelId, effort: thinkingLevel ?? "off",
                    }, { pending: out.result(), signal }).catch(() => log.error("acp.span_failed", { conversationId }));
                signal?.throwIfAborted();
                const fault = providerCircuitBreaker.check(resolved.provider, credentialFingerprint());
                if (fault)
                    throw new Error(fault.code);
                const config = resolved.acp ?? { connectionId: canonicalProvider(resolved.provider) };
                const approval = approve(config);
                await approval.ready;
                signal?.throwIfAborted();
                if (closing || turn.cancelled || approvals.get(config.connectionId) !== approval)
                    throw new DOMException("acp_cancelled", "AbortError");
                const inner = runtime.streamTurn({
                    conversationId, parentTaskId, signal, thinkingLevel, structuredOutputSchema: config.structuredOutputSchema,
                    resolved: { ...resolved, api: "acp", transport: "acp", acp: config,
                        efforts: resolved.efforts ?? acpThinkingLevels(model) },
                    context: { ...context, messages: normalizeCrossProviderThinking(context.messages, resolved.provider) },
                });
                for await (const event of inner)
                    out.push(event);
            }
            finally {
                active.delete(conversationId);
                turn.drained.resolve();
            }
        };
        void run().catch(error => {
            const aborted = signal?.aborted || closing || (error instanceof Error && error.name === "AbortError");
            const reason = aborted ? "aborted" : "error";
            const code = aborted ? "cancelled" : error instanceof Error &&
                ["acp_generation_missing", "acp_unavailable", "auth_expired", "quota_exceeded"].includes(error.message)
                ? error.message : "acp_setup_failed";
            out.push({ type: "error", reason, error: { ...acpMessage(resolved.modelId, resolved.provider),
                    stopReason: reason, errorMessage: code } });
            if (!aborted) {
                log.error("acp.request.failed", { code, conversationId: generation?.conversationId ?? null });
                if (generation?.models === models)
                    eventStream.emitActorEvent({
                        kind: "error", conversationId: String(generation.conversationId), code, message: code, recoverable: true,
                    }, "task:" + generation.parentTaskId);
            }
        }).finally(() => out.end());
        return out;
    };
    const detach = hostModels ? hostModels.setAcpStreamHandler(streamAcp) : bindStandalone(models, streamAcp);
    async function cancelConversations(ids) {
        await Promise.all([...new Set(ids)].map(async (id) => {
            const turn = active.get(id);
            if (turn)
                turn.cancelled = true;
            await runtime.cancelConversation(id);
            await turn?.drained.promise;
        }));
    }
    return {
        streamAcp, cancelConversations,
        async closeConversation(id) {
            await cancelConversations([id]);
            await runtime.closeConversation(id);
        },
        close() {
            return closing ??= Promise.resolve().then(async () => {
                try {
                    await runtime.close();
                }
                finally {
                    await Promise.all([...active.values()].map(turn => turn.drained.promise));
                    for (const approval of approvals.values())
                        approval.revoke();
                    approvals.clear();
                    detach();
                }
            });
        },
    };
}
//# sourceMappingURL=actor-acp.js.map