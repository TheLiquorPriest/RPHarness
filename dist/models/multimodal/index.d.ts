import { type Api, type AuthResult, type ClassifierContext, type ClassifierModel, type ClassifierResult, type Context, type Model, type ModelsClassifierOptions, type ModelsSimpleStreamOptions, type MutableModels, type Provider, type Tool, type Usage } from "@earendil-works/pi-ai";
import { type Schema, type Static } from "@earendil-works/pi-schema";
export declare function resolveModelInfo(model: Model<Api>): {
    provider: string;
    modelId: string;
    name: string;
    api: Api;
    transport?: "acp" | undefined;
    contextWindow: number;
    maxTokens: number;
    reasoning: boolean;
    efforts: readonly ("high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh")[];
    defaultEffort: "high" | "low" | "max" | "medium" | "minimal" | "off" | "xhigh";
    supportsImages: boolean;
    supportsAudio: boolean;
    supportsVideo: boolean;
    cost: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
    };
};
export type EmbeddingModel = {
    provider: string;
    id: string;
    api: string;
    baseUrl: string;
};
export type EmbeddingInput = string | readonly string[];
export type EmbeddingOptions = {
    signal?: AbortSignal;
    sessionId?: string;
    dimensions?: number;
};
export type EmbeddingResult = {
    embeddings: readonly (readonly number[])[];
    usage?: Usage;
};
export type EmbeddingProvider = Provider & {
    embed?(model: EmbeddingModel, input: EmbeddingInput, options: EmbeddingOptions & AuthResult): Promise<EmbeddingResult>;
};
export type ClassificationRequest<S extends Schema> = {
    context: Context;
    schema: S;
    /** Caller-supplied wording for providers using constrained tool output. */
    tool?: Pick<Tool, "name" | "description">;
};
export type Classification<S extends Schema> = {
    output: Static<S>;
    usage: Usage;
};
export declare function createMultimodal(models: MutableModels): {
    classify: {
        (model: ClassifierModel<string>, request: ClassifierContext, options?: ModelsClassifierOptions): Promise<ClassifierResult>;
        <S extends Schema>(model: Model<Api>, request: ClassificationRequest<S>, options?: ModelsSimpleStreamOptions): Promise<Classification<S>>;
    };
    embed: (model: EmbeddingModel, input: EmbeddingInput, options?: EmbeddingOptions) => Promise<EmbeddingResult>;
};
//# sourceMappingURL=index.d.ts.map