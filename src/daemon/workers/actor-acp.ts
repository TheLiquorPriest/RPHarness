// CONTRACT §§6.3, 10.4, 11.1–11.5. Pi Durable owns generation identity,
// cancellation and nested tools. Pi AI's stream API has no task identity
// or local ACP transport, so bind the two at the invocation signal.
import { createAssistantMessageEventStream, type Api, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { defineExtension, GenerationTask, hook, type ConversationId, type TaskId } from "@earendil-works/pi-durable";
import type { HostModelAcpConfig, HostModelResolved, Log } from "rp-harness/contracts";
import { credentialFingerprint, providerCircuitBreaker, resolveModelInfo, type RphModels } from "../../models/index.ts";
import { acpThinkingLevels, canonicalProvider, isAcpModel } from "../../models/provider.ts";
import { normalizeCrossProviderThinking } from "../../prompts/zones/requests.ts";
import { AcpActorRuntime, createAgyAcpConfig, ensureAcpIsolatedDirs, OwnerGate,
  type AcpActorRuntimeOptions } from "../../protocols/acp/index.ts";
import { acpMessage } from "../../protocols/acp-client/bridge.ts";
import { recordModelCallSpan } from "../../telemetry/index.ts";
import type { createSessionEventStream } from "./event-stream.ts";
import type { AcpStreamHandler, HostModelBridge } from "./host-bridge.ts";
import type { Start } from "./supervisor.ts";

type Seat = { id: string; thinkingLevel?: ModelThinkingLevel };
type Generation = { models: RphModels; conversationId: ConversationId; parentTaskId: TaskId; seat?: Seat };
const generations = new WeakMap<AbortSignal, Generation>();

export function createAcpGenerationExtension(models: RphModels, seat?: (signal: AbortSignal) => Seat | undefined) {
  return defineExtension({ name: "rph.acp.generation", hooks: [hook(GenerationTask, {
    beforeRequest(_, api, ctx) {
      if (ctx.abortSignal) generations.set(ctx.abortSignal, {
        models, conversationId: api.conversationId, parentTaskId: api.taskId, seat: seat?.(ctx.abortSignal),
      });
    },
  })] });
}

type Options = Pick<AcpActorRuntimeOptions, "registry" | "harness" | "log" | "onFault" | "onApproval" | "onSettled"> & {
  start: Pick<Start, "id" | "dataDir">;
  models: RphModels;
  hostModels?: HostModelBridge;
  eventStream: Pick<ReturnType<typeof createSessionEventStream>, "emitActorEvent">;
};

export interface SessionAcpBridge {
  streamAcp: AcpStreamHandler;
  cancelConversations(ids: Iterable<ConversationId>): Promise<void>;
  closeConversation(id: ConversationId): Promise<void>;
  close(): Promise<void>;
}

function workerLog(sessionId: string): Log {
  const write = (level: string): Log["info"] => (event, fields) => {
    process.stderr.write(JSON.stringify({ level, event, sessionId, ...fields }) + "\n");
  };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

// Only a model supplied by the worker's configured models port can choose
// the local transport. A submitted ModelRef carries no executable settings.
function standalone(model: Model<Api> & { acp?: HostModelAcpConfig }): HostModelResolved {
  return { ...resolveModelInfo(model), api: "acp", transport: "acp",
    acp: model.acp ?? { connectionId: canonicalProvider(model.provider) } };
}

function bindStandalone(models: RphModels, streamAcp: AcpStreamHandler) {
  const { stream, streamSimple } = models;
  const dispatch: RphModels["stream"] = (model, context, options) => isAcpModel(model)
    ? streamAcp(standalone(model), model, context, options) : stream.call(models, model, context, options);
  const simple: RphModels["streamSimple"] = (model, context, options) => isAcpModel(model)
    ? streamAcp(standalone(model), model, context, options) : streamSimple.call(models, model, context, options);
  models.stream = dispatch;
  models.streamSimple = simple;
  return () => {
    if (models.stream === dispatch) models.stream = stream;
    if (models.streamSimple === simple) models.streamSimple = streamSimple;
  };
}

type Approval = { source: string; gate: OwnerGate; ready: Promise<void>; revoke(): void };
type Active = { parentTaskId: TaskId; cancelled: boolean; drained: PromiseWithResolvers<void> };

export function createSessionAcpBridge(options: Options): SessionAcpBridge {
  const { start, registry, harness, models, hostModels, eventStream, log = workerLog(start.id) } = options;
  const approvals = new Map<string, Approval>();
  const active = new Map<ConversationId, Active>();
  let closing: Promise<void> | undefined;

  // Reuse the approval across seats and model changes, never across a
  // change of launch settings. A late setup cannot revoke its replacement.
  function approve({ connectionId, rootDir = start.dataDir, binaryPath, extraArgs }: HostModelAcpConfig) {
    const source = JSON.stringify([rootDir, binaryPath ?? "agy", extraArgs ?? []]);
    const current = approvals.get(connectionId);
    if (current?.source === source) return current;
    current?.revoke();
    const gate = new OwnerGate();
    let grant: { name: string; digest: string } | undefined;
    const ready = ensureAcpIsolatedDirs(rootDir, connectionId).then(isolatedDirs => {
      if (closing || approvals.get(connectionId)?.gate !== gate) throw new Error("acp_revoked");
      const config = createAgyAcpConfig({ isolatedDirs, binaryPath, extraArgs });
      grant = { name: config.name, digest: gate.enable(config) };
    }).catch(error => {
      if (approvals.get(connectionId)?.gate === gate) approvals.delete(connectionId);
      throw error;
    });
    const approval = { source, gate, ready, revoke() { if (grant) gate.revoke(grant.name, grant.digest); } };
    approvals.set(connectionId, approval);
    return approval;
  }

  const runtime = new AcpActorRuntime({
    rootDir: start.dataDir, registry, harness, log,
    gate(connectionId) {
      const approval = approvals.get(connectionId);
      if (!approval || closing) throw new Error("connection_disabled");
      return approval.gate;
    },
    // Without an override the runtime verifies the seat still belongs to
    // the conversation before publishing the fault to multiplex.
    onFault: options.onFault,
    onApproval: options.onApproval ?? (pending => log.info("acp.approval.pending",
      { conversationId: pending.conversationId ?? null, taskId: pending.taskId })),
    onSettled: options.onSettled ?? (pending => log.info("acp.approval.settled",
      { conversationId: pending.conversationId ?? null, taskId: pending.taskId })),
    onStreamEvent(event) {
      const turn = active.get(Number(event.conversationId) as ConversationId);
      if (turn) eventStream.emitActorEvent(event, "task:" + turn.parentTaskId);
    },
  });

  const streamAcp: AcpStreamHandler = (resolved, model, context, request) => {
    const out = createAssistantMessageEventStream();
    const signal = request?.signal;
    const generation = signal && generations.get(signal);
    const run = async () => {
      if (!generation || generation.models !== models) throw new Error("acp_generation_missing");
      const { conversationId, parentTaskId, seat } = generation;
      if (closing || active.has(conversationId)) throw new Error("acp_unavailable");
      const turn: Active = { parentTaskId, cancelled: false, drained: Promise.withResolvers<void>() };
      active.set(conversationId, turn);
      try {
        const reasoning = request && "reasoning" in request ? request.reasoning : undefined;
        const thinkingLevel = seat?.thinkingLevel ?? MODEL_THINKING_LEVELS.find(level => level === reasoning);
        if (request?.telemetry) void recordModelCallSpan(request.telemetry, {
          sessionId: start.id, seatId: seat?.id ?? String(conversationId), provider: resolved.provider,
          modelId: resolved.modelId, effort: thinkingLevel ?? "off",
        }, { pending: out.result(), signal }).catch(() => log.error("acp.span_failed", { conversationId }));
        signal?.throwIfAborted();
        const fault = providerCircuitBreaker.check(resolved.provider, credentialFingerprint());
        if (fault) throw new Error(fault.code);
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
        for await (const event of inner) out.push(event);
      } finally {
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
        if (generation?.models === models) eventStream.emitActorEvent({
          kind: "error", conversationId: String(generation.conversationId), code, message: code, recoverable: true,
        }, "task:" + generation.parentTaskId);
      }
    }).finally(() => out.end());
    return out;
  };

  const detach = hostModels ? hostModels.setAcpStreamHandler(streamAcp) : bindStandalone(models, streamAcp);
  async function cancelConversations(ids: Iterable<ConversationId>) {
    await Promise.all([...new Set(ids)].map(async id => {
      const turn = active.get(id);
      if (turn) turn.cancelled = true;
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
        try { await runtime.close(); }
        finally {
          await Promise.all([...active.values()].map(turn => turn.drained.promise));
          for (const approval of approvals.values()) approval.revoke();
          approvals.clear();
          detach();
        }
      });
    },
  };
}
