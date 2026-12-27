import type { AuthOperationOptions } from "@earendil-works/pi-ai";
import { type CreateModelsOptions, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { resolveModelAuth, type SignInOptions } from "./credentials/store.ts";
import { createCalibration, type EstimateOptions } from "./estimate/calibration.ts";
import { createMultimodal, type EmbeddingProvider } from "./multimodal/index.ts";
export { MODEL_FIELD_EXHAUSTIVENESS, isAcpModel, acpThinkingLevels } from "./provider.ts";
export { resolveModelInfo, type Classification, type ClassificationRequest, type EmbeddingInput, type EmbeddingModel, type EmbeddingOptions, type EmbeddingProvider, type EmbeddingResult } from "./multimodal/index.ts";
export * from "./credentials/store.ts";
export * from "./estimate/calibration.ts";
export * from "./hotswap.ts";
export * from "./retry/refusal.ts";
export { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
export { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
export { builtinProviders } from "@earendil-works/pi-ai/providers/all";
export type RphModels = Omit<MutableModels, "setProvider"> & ReturnType<typeof createMultimodal> & {
    setProvider(provider: EmbeddingProvider): void;
    signIns(provider: string, options: SignInOptions): Promise<void>;
    resolveModelAuth(provider: string, options?: AuthOperationOptions): ReturnType<typeof resolveModelAuth>;
    calibration: ReturnType<typeof createCalibration>;
    unpricedTokens: ReadonlyMap<string, number>;
};
export type ModelOptions = Omit<CreateModelsOptions, "authContext"> & {
    telemetry?: TelemetryContext;
    sessionId?: string;
    seatId?: string;
    estimate?: EstimateOptions;
    weight?: number;
};
export declare const OPENAI_COMPATIBLE_PROVIDER = "openai-compatible";
export declare function openaiCompatibleProvider(): Provider<"openai-completions">;
export declare function createRphModels(options?: ModelOptions): RphModels;
//# sourceMappingURL=index.d.ts.map