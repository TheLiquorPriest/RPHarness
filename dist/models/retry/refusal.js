import { isProviderLimitError, isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { getOverflowPatterns, isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { AgentDoc, configure, defineDocFamily, defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
// One immutable document per failed attempt. A fallback never reads or
// rewrites the payloads of earlier requests, even on a long-lived seat.
export const RefusalReceiptDoc = defineDocFamily({
    kind: "rph.refusal.receipts", version: 1, scope: "conversation", family: true,
    history: "latest", fork: "initial", initial: receipt => receipt, checkpointWhen: () => true,
});
const refusal = /\brefusal\b|policy[_ -]refusal|request (?:was )?refused|refused to (?:complete|answer)|reverse engineering or duplicating model outputs|content[_ -]?(?:filter|policy)|safety[_ -]?(?:block|policy|filter)|blocked by (?:the )?(?:safety|policy)|\b(?:safety|sensitive|prohibited_content|blocklist)\b/i;
const rate = /\b429\b|rate[ _-]?limit|too many requests|throttling(?:exception| error)|rate increased too quickly/i;
const expired = /\b(?:401|403|unauthorized|unauthenticated|invalid_grant|invalid_api_key|expired_token|token_expired)\b|(?:auth|oauth|token|credential|session)[ _-]?(?:has )?expired|expired (?:access )?token|invalid (?:api key|token)|oauth refresh failed/i;
const network = /\b(?:408|500|502|503|504|520|524|525|EPIPE|ECONN\w+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b|network[_ -]?error|fetch failed|timed? out|timeout|socket hang up|connection (?:closed|lost|refused|reset)|service unavailable|overloaded/i;
const overflowPatterns = getOverflowPatterns();
function details(error) {
    if (typeof error === "string" || typeof error === "number")
        return String(error);
    if (!error || typeof error !== "object")
        return "";
    const fields = ["status", "statusCode", "code", "type", "message", "errorMessage", "rawStopReason", "name"];
    return fields.map(key => Reflect.get(error, key)).filter(value => typeof value === "string" || typeof value === "number").join(" ");
}
function assistant(value) {
    return !!value && typeof value === "object" && "role" in value && value.role === "assistant";
}
export function classifyProviderFailure(errorOrMessage, message) {
    const reply = assistant(message) ? message : assistant(errorOrMessage) ? errorOrMessage : undefined;
    if (reply?.stopReason === "aborted")
        return "other";
    const cause = errorOrMessage instanceof Error ? errorOrMessage.cause : undefined;
    const error = [details(errorOrMessage), details(message), details(cause)].join(" ").trim();
    if (isProviderLimitError(error))
        return "other";
    if (rate.test(error))
        return "rate_limited";
    if ((reply && isContextOverflow(reply)) || overflowPatterns.some(pattern => pattern.test(error)) ||
        /context[_ -]overflow|maximum context length/i.test(error))
        return "context_overflow";
    if (refusal.test(error))
        return "policy_refusal";
    if (expired.test(error))
        return "auth_expired";
    if ((reply && isRetryableAssistantError(reply)) || network.test(error))
        return "transient_network";
    return "other";
}
export function classifyFailure(message) {
    if (message.stopReason === "aborted")
        return "aborted";
    if (isProviderLimitError(message.errorMessage ?? ""))
        return "limit";
    switch (classifyProviderFailure(message)) {
        case "context_overflow": return "overflow";
        case "policy_refusal": return "refusal";
        case "rate_limited": return "rate_limit";
        case "transient_network": return "retryable";
        default: return "other";
    }
}
// Capture only request bodies, never Model, transport options, or credentials.
// Also remove auth echoed in nested tool arguments, URLs and provider errors.
const privateField = /(?:auth(?:orization)?|token|^tokens|password|secrets?|credentials?|cookies?|apiKey|signature|headers|env|^key|^access|^refresh|^deviceId)$/i;
function clean(text) {
    return text.replace(/\b(?:Bearer|Basic)\s+[^\s"']+|\bsk-[\w-]+|\beyJ[\w-]+\.[\w.-]+/gi, "[redacted]")
        .replace(/((?:api[_-]?key|token|secret|authorization|password|signature|cookie)["']?\s*[:=]\s*["']?)[^\s"',&}]+/gi, "$1[redacted]")
        .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@");
}
function preserve(payload, ancestors = new Set()) {
    if (typeof payload === "string")
        return clean(payload);
    if (typeof payload === "number" && Number.isFinite(payload) || typeof payload === "boolean")
        return payload;
    if (!payload || typeof payload !== "object" || ancestors.has(payload))
        return null;
    ancestors.add(payload);
    const copy = Array.isArray(payload) ? payload.map(item => preserve(item, ancestors)) :
        Object.fromEntries(Object.entries(payload)
            .filter(([name, value]) => value !== undefined && !privateField.test(name.replace(/[-_]/g, "")))
            .map(([name, value]) => [name, preserve(value, ancestors)]));
    ancestors.delete(payload);
    return copy;
}
export function createRetryExtension(getHarness, policy = {}) {
    // Pi passes the same task runtime to hooks of this attempt. Do not retain
    // successful turns or serialize a prompt unless there is an actual fallback.
    const requests = new WeakMap();
    return defineExtension({ name: "rph.retry", hooks: [hook(GenerationTask, {
                beforeRequest(request, api) {
                    if (policy.fallback)
                        requests.set(api, { payload: request });
                },
                beforeProviderRequest({ model, payload }, api) {
                    if (policy.fallback && payload !== undefined)
                        requests.set(api, { model: { provider: model.provider, modelId: model.id }, payload });
                },
                async onFailedAttempt({ attempt, message, overflow }, api, ctx) {
                    // Undefined keeps Pi's native one-compaction recovery and its no-cut failure.
                    if (overflow)
                        return;
                    if (!message)
                        return { retry: false };
                    const kind = classifyFailure(message);
                    const delayMs = typeof policy.delayMs === "function" ? policy.delayMs(attempt) : policy.delayMs ?? 0;
                    if (kind === "refusal" || kind === "rate_limit") {
                        const retries = kind === "refusal" ? policy.refusalRetries : policy.retries;
                        if (retries !== undefined && attempt <= retries)
                            return { retry: true, delayMs };
                        const fallback = policy.fallback;
                        if (!fallback && kind === "rate_limit" && retries === undefined)
                            return;
                        if (!fallback || !api.models.getModel(fallback.provider, fallback.modelId))
                            return { retry: false };
                        const request = requests.get(api);
                        const { provider, modelId } = request?.model ?? { provider: message.provider, modelId: message.model };
                        if (provider === fallback.provider && modelId === fallback.modelId)
                            return { retry: false };
                        const key = api.taskId + ":" + attempt;
                        const receipt = {
                            timestamp: api.now(), attempt, reason: kind === "refusal" ? "policy_refusal" : "rate_limited",
                            provider, modelId, fallbackProvider: fallback.provider, fallbackModelId: fallback.modelId,
                            errorMessage: clean(message.errorMessage ?? message.rawStopReason ?? ""),
                            ...(request && { preservedRequest: preserve(request.payload) }),
                        };
                        const switched = await getHarness().commit(async (tx) => {
                            const current = (await tx.doc(AgentDoc, api.conversationId)).model;
                            if (current?.provider !== provider || current.modelId !== modelId)
                                return false;
                            await tx.doc(RefusalReceiptDoc, api.conversationId, key, receipt);
                            await configure(tx, api.conversationId, { model: fallback });
                            return true;
                        }, ctx);
                        if (!switched)
                            return { retry: false };
                        await policy.onReceipt?.(receipt, key);
                        return { retry: true, delayMs };
                    }
                    if (kind === "retryable" && isRetryableAssistantError(message)) {
                        if (policy.retries === undefined)
                            return;
                        if (attempt <= policy.retries)
                            return { retry: true, delayMs };
                    }
                    return { retry: false };
                },
            })] });
}
//# sourceMappingURL=refusal.js.map