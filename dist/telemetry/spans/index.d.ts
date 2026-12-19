import type { ModelThinkingLevel, StopReason, Usage } from "@earendil-works/pi-ai";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
export declare const RPH_SPAN_NAMES: {
    readonly MODEL_CALL: "rph.model.call";
    readonly PROMPT_ZONES: "rph.prompt.zones";
    readonly TOOL_CALL: "rph.tool.call";
    readonly CODEMODE_RUN: "rph.codemode.run";
    readonly WORKER_LEASE: "rph.worker.lease";
    readonly MULTIPLEX_BARRIER: "rph.multiplex.barrier";
    readonly ACP_TURN: "rph.acp.turn";
};
type Seat = {
    sessionId: string;
    seatId: string;
};
type ModelIdentity = Seat & {
    provider: string;
    modelId: string;
    effort: ModelThinkingLevel;
};
type ModelResult = {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    costUsd: number;
    stopReason: StopReason;
    durationMs: number;
};
export type ModelCallAttributes = ModelIdentity & ModelResult;
type PendingCall = {
    pending: Promise<{
        usage?: Usage;
        stopReason?: StopReason;
    } | void>;
    signal?: AbortSignal;
};
export type PromptZonesAttributes = Seat & {
    zone0Tokens: number;
    zone1Tokens: number;
    zone2Tokens: number;
    zone3Tokens: number;
    zoneHashes: readonly string[];
    cacheHitRatio: number;
};
export type ToolCallAttributes = Seat & {
    tool: string;
    durationMs: number;
    isError: boolean;
    replayedSteps: number;
};
export type WorkerLeaseAttributes = {
    sessionId: string;
    pid: number;
    rssMiB: number;
    activeChannels: number;
    lifecycleState: string;
};
export type BarrierAttributes = {
    sessionId: string;
    barrierId: string;
    waitMs: number;
    outcome: string;
};
type Context = TelemetryContext | undefined;
export declare function recordModelCallSpan(context: Context, attributes: ModelCallAttributes): Promise<void>;
export declare function recordModelCallSpan(context: Context, attributes: ModelIdentity, result: PendingCall): Promise<void>;
export declare function recordPromptZonesSpan(context: Context, a: PromptZonesAttributes): Promise<void>;
export declare function recordToolCallSpan(context: Context, a: ToolCallAttributes): Promise<void>;
export declare function recordCodemodeRunSpan(context: Context, a: ToolCallAttributes): Promise<void>;
export declare function recordWorkerLeaseSpan(context: Context, a: WorkerLeaseAttributes): Promise<void>;
export declare function recordMultiplexBarrierSpan(context: Context, a: BarrierAttributes): Promise<void>;
export declare function recordAcpTurnSpan(context: Context, a: BarrierAttributes): Promise<void>;
export {};
//# sourceMappingURL=index.d.ts.map