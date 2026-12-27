import { setBedrockProviderModule } from "@earendil-works/pi-ai/api/bedrock-converse-stream.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { bedrockProviderModule } from "@earendil-works/pi-ai/bedrock-provider";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { clampThinkingLevel, createModels, createProvider, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { recordModelCallSpan } from "../telemetry/spans/index.js";
import { createCredentialStore, resolveModelAuth, signIns } from "./credentials/store.js";
import { createCalibration } from "./estimate/calibration.js";
import { createMultimodal } from "./multimodal/index.js";
export { MODEL_FIELD_EXHAUSTIVENESS, isAcpModel, acpThinkingLevels } from "./provider.js";
export { resolveModelInfo } from "./multimodal/index.js";
export * from "./credentials/store.js";
export * from "./estimate/calibration.js";
export * from "./hotswap.js";
export * from "./retry/refusal.js";
export { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai/models";
export { personalizeOpenRouterCatalog } from "@earendil-works/pi-ai/providers/openrouter";
export { builtinProviders } from "@earendil-works/pi-ai/providers/all";
export const OPENAI_COMPATIBLE_PROVIDER = "openai-compatible";
export function openaiCompatibleProvider() {
    return createProvider({
        id: OPENAI_COMPATIBLE_PROVIDER,
        name: "OpenAI Compatible",
        models: [],
        auth: {
            apiKey: {
                name: "OpenAI-compatible API key",
                login: async (interaction) => {
                    interaction.signal.throwIfAborted();
                    const key = await interaction.prompt({ type: "secret", message: "Enter OpenAI-compatible API key" });
                    interaction.signal.throwIfAborted();
                    return { type: "api_key", key };
                },
                resolve: async ({ credential, signal }) => {
                    signal.throwIfAborted();
                    if (credential?.key) {
                        return { auth: { apiKey: credential.key }, source: "stored credential" };
                    }
                    return undefined;
                },
            },
        },
        api: { "openai-completions": openAICompletionsApi() },
    });
}
// Pi's default loaders look beside import.meta.url. Single-file hosts and workers
// carry the implementations in the bundle and share Pi's registry per module.
let registered = false;
function registerBundledProviders() {
    if (registered)
        return;
    registerBunOAuthFlows();
    setBedrockProviderModule(bedrockProviderModule);
    registered = true;
}
registerBundledProviders();
const compatible = openaiCompatibleProvider();
export function createRphModels(options = {}) {
    registerBundledProviders();
    const { telemetry, estimate, weight, sessionId, seatId, ...pi } = options;
    const credentials = createCredentialStore(options.credentials);
    // No implicit environment or file discovery outside the models port.
    const models = createModels({ ...pi, credentials,
        authContext: { env: async () => undefined, fileExists: async () => false } });
    models.setProvider(compatible);
    const calibration = createCalibration(estimate, weight);
    const unpricedTokens = new Map();
    function decorate(model) {
        return { ...model, estimate: calibration.estimate(model.provider + "/" + model.id) };
    }
    const list = models.getModels.bind(models);
    models.getModel = (provider, id) => {
        const model = list(provider).find(item => item.id === id);
        return model && decorate(model);
    };
    models.getModels = provider => list(provider).map(decorate);
    const available = models.getAvailable.bind(models);
    models.getAvailable = async (provider, auth) => (await available(provider, auth)).map(decorate);
    function observe(model, request, pending, effort = "off", context) {
        const key = model.provider + "/" + model.id;
        const parent = telemetry ?? request?.telemetry;
        if (parent)
            void recordModelCallSpan(parent, {
                sessionId: sessionId ?? request?.sessionId ?? "unscoped", seatId: seatId ?? "unscoped",
                provider: model.provider, modelId: model.id, effort,
            }, { pending, signal: request?.signal }).catch(() => { });
        void pending.then(result => {
            if (!result?.usage)
                return;
            const { usage, stopReason } = result;
            const count = usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
            if (count && !usage.cost.totalFromProvider && !usage.cost.total)
                unpricedTokens.set(key, (unpricedTokens.get(key) ?? 0) + count);
            if (context && stopReason !== "error" && stopReason !== "aborted" && stopReason !== "deferred")
                calibration.observe(key, normalizeContext(context).messages, usage);
        }).catch(() => { });
    }
    function watch(model, options, stream, effort, context) {
        observe(model, options, stream.result(), effort, context);
        return stream;
    }
    function track(model, options, result) {
        observe(model, options, result);
        return result;
    }
    const simple = models.streamSimple.bind(models);
    const stream = models.stream.bind(models);
    const deferred = models.streamDeferred.bind(models);
    const cancel = models.cancelDeferred.bind(models);
    const images = models.generateImages.bind(models);
    const decision = models.classify.bind(models);
    models.streamSimple = (model, context, options) => {
        const effort = clampThinkingLevel(model, options?.reasoning ?? "off");
        const reasoning = effort === "off" ? undefined : effort;
        const request = reasoning === options?.reasoning ? options : { ...options, reasoning };
        return watch(model, request, simple(model, context, request), effort, context);
    };
    models.stream = (model, context, options) => {
        const raw = options && ("reasoningEffort" in options ? options.reasoningEffort : "effort" in options ? options.effort : undefined);
        const effort = getSupportedThinkingLevels(model).find(level => level === raw);
        return watch(model, options, stream(model, context, options), effort, context);
    };
    models.streamDeferred = (model, handle, opts) => watch(model, opts, deferred(model, handle, opts));
    models.cancelDeferred = (model, handle, opts) => track(model, opts, cancel(model, handle, opts));
    models.generateImages = (model, request, opts) => track(model, opts, images(model, request, opts));
    models.classify = (model, request, opts) => track(model, opts, decision(model, request, opts));
    const { classify, embed } = createMultimodal(models);
    const observedEmbed = (model, input, opts) => track(model, opts, embed(model, input, opts));
    return Object.assign(models, { calibration, unpricedTokens, classify, embed: observedEmbed,
        signIns: (provider, opts) => signIns(models, provider, opts),
        resolveModelAuth: (provider, opts) => resolveModelAuth(models, credentials, provider, opts),
    });
}
//# sourceMappingURL=index.js.map