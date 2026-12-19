// CONTRACT §8.1. Pi Telemetry owns propagation and recording. Project each
// attribute explicitly, since callers can pass objects wider than their types.
import type { ModelThinkingLevel, StopReason, Usage } from "@earendil-works/pi-ai";
import type { SpanAttributes, TelemetryContext } from "@earendil-works/pi-telemetry";

export const RPH_SPAN_NAMES = {
  MODEL_CALL: "rph.model.call",
  PROMPT_ZONES: "rph.prompt.zones",
  TOOL_CALL: "rph.tool.call",
  CODEMODE_RUN: "rph.codemode.run",
  WORKER_LEASE: "rph.worker.lease",
  MULTIPLEX_BARRIER: "rph.multiplex.barrier",
  ACP_TURN: "rph.acp.turn",
} as const;

type Seat = { sessionId: string; seatId: string };
type ModelIdentity = Seat & { provider: string; modelId: string; effort: ModelThinkingLevel };
type ModelResult = {
  inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number;
  costUsd: number; stopReason: StopReason; durationMs: number;
};
export type ModelCallAttributes = ModelIdentity & ModelResult;
type PendingCall = { pending: Promise<{ usage?: Usage; stopReason?: StopReason } | void>; signal?: AbortSignal };
export type PromptZonesAttributes = Seat & {
  zone0Tokens: number; zone1Tokens: number; zone2Tokens: number; zone3Tokens: number;
  zoneHashes: readonly string[]; cacheHitRatio: number;
};
export type ToolCallAttributes = Seat & {
  tool: string; durationMs: number; isError: boolean; replayedSteps: number;
};
export type WorkerLeaseAttributes = {
  sessionId: string; pid: number; rssMiB: number; activeChannels: number; lifecycleState: string;
};
export type BarrierAttributes = { sessionId: string; barrierId: string; waitMs: number; outcome: string };
type Context = TelemetryContext | undefined;
type SpanName = typeof RPH_SPAN_NAMES[keyof typeof RPH_SPAN_NAMES];

// Every string in this vocabulary is an identifier, digest or short code.
function code(value: string) {
  return typeof value === "string" && /^[\w.:/@+~-]+$/.test(value) &&
    !/^(?:sk-|Bearer\b|https?:\/\/|eyJ[\w-]+\.)/i.test(value) ? value : "redacted";
}

async function record(context: Context, name: SpanName, attributes: SpanAttributes, result?: ModelResult | PendingCall) {
  if (!context) return;
  const start = performance.now();
  await context.startSpan({ name, attributes }, async span => {
    if (result) {
      let fields: ModelResult;
      if ("pending" in result) {
        // Await the actual Pi result directly. A second promise chain leaves
        // terminal attributes missing when the stream consumer resumes.
        let usage: Usage | undefined;
        let stopReason: StopReason;
        try {
          const reply = await result.pending;
          usage = reply?.usage;
          stopReason = reply?.stopReason ?? "stop";
        } catch (error) {
          stopReason = result.signal?.aborted || (error instanceof Error && error.name === "AbortError") ? "aborted" : "error";
        }
        fields = { stopReason, durationMs: performance.now() - start,
          inputTokens: usage?.input ?? 0, outputTokens: usage?.output ?? 0,
          cacheReadTokens: usage?.cacheRead ?? 0, cacheWriteTokens: usage?.cacheWrite ?? 0,
          costUsd: usage?.cost.total ?? 0 };
      } else fields = result;
      const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd, stopReason, durationMs } = fields;
      span.setAttributes({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd,
        stopReason: code(stopReason), durationMs });
      if (stopReason === "error") span.setStatus({ status: "error" });
    } else if (attributes.isError === true) span.setStatus({ status: "error" });
    span.metrics?.counter(name + ".count").add(1);
  });
}

// A pending result keeps the span open while callers consume Pi's live stream.
export function recordModelCallSpan(context: Context, attributes: ModelCallAttributes): Promise<void>;
export function recordModelCallSpan(context: Context, attributes: ModelIdentity, result: PendingCall): Promise<void>;
export function recordModelCallSpan(context: Context, a: ModelIdentity | ModelCallAttributes, result?: PendingCall) {
  return record(context, RPH_SPAN_NAMES.MODEL_CALL, {
    sessionId: code(a.sessionId), seatId: code(a.seatId), provider: code(a.provider),
    modelId: code(a.modelId), effort: code(a.effort),
  }, "stopReason" in a ? a : result);
}

export function recordPromptZonesSpan(context: Context, a: PromptZonesAttributes) {
  return record(context, RPH_SPAN_NAMES.PROMPT_ZONES, {
    sessionId: code(a.sessionId), seatId: code(a.seatId), zone0Tokens: a.zone0Tokens, zone1Tokens: a.zone1Tokens,
    zone2Tokens: a.zone2Tokens, zone3Tokens: a.zone3Tokens, zoneHashes: a.zoneHashes.map(code), cacheHitRatio: a.cacheHitRatio,
  });
}

function tool(a: ToolCallAttributes) {
  return { sessionId: code(a.sessionId), seatId: code(a.seatId), tool: code(a.tool),
    durationMs: a.durationMs, isError: a.isError, replayedSteps: a.replayedSteps };
}
export function recordToolCallSpan(context: Context, a: ToolCallAttributes) {
  return record(context, RPH_SPAN_NAMES.TOOL_CALL, tool(a));
}
export function recordCodemodeRunSpan(context: Context, a: ToolCallAttributes) {
  return record(context, RPH_SPAN_NAMES.CODEMODE_RUN, tool(a));
}
export function recordWorkerLeaseSpan(context: Context, a: WorkerLeaseAttributes) {
  return record(context, RPH_SPAN_NAMES.WORKER_LEASE, {
    sessionId: code(a.sessionId), pid: a.pid, rssMiB: a.rssMiB, activeChannels: a.activeChannels,
    lifecycleState: code(a.lifecycleState),
  });
}
function barrier(a: BarrierAttributes) {
  return { sessionId: code(a.sessionId), barrierId: code(a.barrierId), waitMs: a.waitMs, outcome: code(a.outcome) };
}
export function recordMultiplexBarrierSpan(context: Context, a: BarrierAttributes) {
  return record(context, RPH_SPAN_NAMES.MULTIPLEX_BARRIER, barrier(a));
}
export function recordAcpTurnSpan(context: Context, a: BarrierAttributes) {
  return record(context, RPH_SPAN_NAMES.ACP_TURN, barrier(a));
}
