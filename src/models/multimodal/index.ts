// CONTRACT §§4,8.1. Pi AI 1.10 dispatches chat, image and decision models.
// Its ModelTypeMap has no embeddings, so registered providers supply that
// operation while Pi still resolves their credentials, including OAuth refresh.
import { contentText, type Api, type AuthResult, type ClassifierContext, type ClassifierModel,
  type ClassifierResult, type Context, type Model, type ModelsClassifierOptions, type ModelsSimpleStreamOptions,
  type MutableModels, type Provider, type Tool, type Usage } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { compile, type Schema, type Static } from "@earendil-works/pi-schema";
import { acpThinkingLevels, isAcpModel } from "../provider.ts";
import type { HostModelInfo } from "rp-harness/contracts";

export function resolveModelInfo(model: Model<Api>) {
  const { provider, id: modelId, name, api, contextWindow, maxTokens, reasoning } = model;
  const { input, output, cacheRead, cacheWrite } = model.cost;
  const efforts = acpThinkingLevels(model) ?? getSupportedThinkingLevels(model);
  const modalities: readonly string[] = model.input;
  return {
    provider, modelId, name, api, ...(isAcpModel(model) && { transport: "acp" as const }), contextWindow, maxTokens, reasoning, efforts, defaultEffort: efforts[0],
    supportsImages: modalities.includes("image"), supportsAudio: modalities.includes("audio"),
    supportsVideo: modalities.includes("video"), cost: { input, output, cacheRead, cacheWrite },
  } satisfies HostModelInfo & { defaultEffort?: typeof efforts[number]; supportsAudio: boolean; supportsVideo: boolean };
}

export type EmbeddingModel = { provider: string; id: string; api: string; baseUrl: string };
export type EmbeddingInput = string | readonly string[];
export type EmbeddingOptions = { signal?: AbortSignal; sessionId?: string; dimensions?: number };
export type EmbeddingResult = { embeddings: readonly (readonly number[])[]; usage?: Usage };
export type EmbeddingProvider = Provider & {
  embed?(model: EmbeddingModel, input: EmbeddingInput, options: EmbeddingOptions & AuthResult): Promise<EmbeddingResult>;
};

export type ClassificationRequest<S extends Schema> = {
  context: Context;
  schema: S;
  /** Caller-supplied wording for providers using constrained tool output. */
  tool?: Pick<Tool, "name" | "description">;
};
export type Classification<S extends Schema> = { output: Static<S>; usage: Usage };

export function createMultimodal(models: MutableModels) {
  const decision = models.classify.bind(models);
  function classify(model: ClassifierModel<string>, request: ClassifierContext,
    options?: ModelsClassifierOptions): Promise<ClassifierResult>;
  function classify<S extends Schema>(model: Model<Api>, request: ClassificationRequest<S>,
    options?: ModelsSimpleStreamOptions): Promise<Classification<S>>;
  async function classify<S extends Schema>(model: Model<Api> | ClassifierModel<string>,
    request: ClassificationRequest<S> | ClassifierContext, options?: ModelsSimpleStreamOptions | ModelsClassifierOptions) {
    if (model.type === "classifier" && "questions" in request)
      return decision(model, request, options as ModelsClassifierOptions);
    if (model.type === "classifier" || !("schema" in request)) throw new TypeError("invalid_classification_request");
    const { context, schema, tool } = request;
    const validator = compile(schema);
    const input: Context = tool ? { ...context, tools: [{ ...tool, parameters: schema,
      constrainedSampling: { type: "json_schema", strict: "prefer" } }] } : context;
    // completeSimple goes through the decorated stream exactly once, including
    // host routing, calibration and the terminal usage span.
    const message = await models.completeSimple(model, input, options as ModelsSimpleStreamOptions);
    if (message.stopReason === "aborted") throw new DOMException("aborted", "AbortError");
    const calls = message.content.filter(part => part.type === "toolCall");
    let value: unknown;
    if (tool && message.stopReason === "toolUse" && calls.length === 1 && calls[0].name === tool.name && !calls[0].argumentsError) {
      value = calls[0].arguments;
    } else if (!tool && message.stopReason === "stop" && !calls.length) {
      try { value = JSON.parse(contentText(message.content)); }
      catch { throw new Error("invalid_classification_json"); }
    } else throw new Error("classification_" + message.stopReason);
    if (!validator.check(value)) throw new Error("invalid_classification_output");
    return { output: value, usage: message.usage };
  }

  async function embed(model: EmbeddingModel, input: EmbeddingInput, options: EmbeddingOptions = {}) {
    const { signal, dimensions } = options;
    signal?.throwIfAborted();
    const provider: EmbeddingProvider | undefined = models.getProvider(model.provider);
    if (!provider?.embed) throw new Error("embedding_provider_unavailable");
    const resolved = await models.getAuth(model.provider, { signal });
    if (!resolved) throw new Error("embedding_auth_unavailable");
    signal?.throwIfAborted();
    const result = await provider.embed(model, input, { ...options, ...resolved });
    signal?.throwIfAborted();
    const width = dimensions ?? result.embeddings[0]?.length;
    if (!width || result.embeddings.length !== (typeof input === "string" ? 1 : input.length) ||
        result.embeddings.some(vector => vector.length !== width || !vector.every(Number.isFinite)))
      throw new Error("invalid_embeddings");
    return result;
  }
  return { classify, embed };
}
