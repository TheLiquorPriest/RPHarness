// CONTRACT §§4,8.1. Pi AI 1.10 dispatches chat, image and decision models.
// Its ModelTypeMap has no embeddings, so registered providers supply that
// operation while Pi still resolves their credentials, including OAuth refresh.
import { contentText } from "@earendil-works/pi-ai";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { compile } from "@earendil-works/pi-schema";
import { acpThinkingLevels, isAcpModel } from "../provider.js";
export function resolveModelInfo(model) {
    const { provider, id: modelId, name, api, contextWindow, maxTokens, reasoning } = model;
    const { input, output, cacheRead, cacheWrite } = model.cost;
    const efforts = acpThinkingLevels(model) ?? getSupportedThinkingLevels(model);
    const modalities = model.input;
    return {
        provider, modelId, name, api, ...(isAcpModel(model) && { transport: "acp" }), contextWindow, maxTokens, reasoning, efforts, defaultEffort: efforts[0],
        supportsImages: modalities.includes("image"), supportsAudio: modalities.includes("audio"),
        supportsVideo: modalities.includes("video"), cost: { input, output, cacheRead, cacheWrite },
    };
}
export function createMultimodal(models) {
    const decision = models.classify.bind(models);
    async function classify(model, request, options) {
        if (model.type === "classifier" && "questions" in request)
            return decision(model, request, options);
        if (model.type === "classifier" || !("schema" in request))
            throw new TypeError("invalid_classification_request");
        const { context, schema, tool } = request;
        const validator = compile(schema);
        const input = tool ? { ...context, tools: [{ ...tool, parameters: schema,
                    constrainedSampling: { type: "json_schema", strict: "prefer" } }] } : context;
        // completeSimple goes through the decorated stream exactly once, including
        // host routing, calibration and the terminal usage span.
        const message = await models.completeSimple(model, input, options);
        if (message.stopReason === "aborted")
            throw new DOMException("aborted", "AbortError");
        const calls = message.content.filter(part => part.type === "toolCall");
        let value;
        if (tool && message.stopReason === "toolUse" && calls.length === 1 && calls[0].name === tool.name && !calls[0].argumentsError) {
            value = calls[0].arguments;
        }
        else if (!tool && message.stopReason === "stop" && !calls.length) {
            try {
                value = JSON.parse(contentText(message.content));
            }
            catch {
                throw new Error("invalid_classification_json");
            }
        }
        else
            throw new Error("classification_" + message.stopReason);
        if (!validator.check(value))
            throw new Error("invalid_classification_output");
        return { output: value, usage: message.usage };
    }
    async function embed(model, input, options = {}) {
        const { signal, dimensions } = options;
        signal?.throwIfAborted();
        const provider = models.getProvider(model.provider);
        if (!provider?.embed)
            throw new Error("embedding_provider_unavailable");
        const resolved = await models.getAuth(model.provider, { signal });
        if (!resolved)
            throw new Error("embedding_auth_unavailable");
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
//# sourceMappingURL=index.js.map