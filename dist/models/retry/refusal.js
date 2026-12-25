// CONTRACT §§4.2,8.7. Extend Pi's provider classification (A1)
// and durable attempt decision (D1a). Pi schedules retries and compaction.
import { createHash } from "node:crypto";
import { isProviderLimitError, isRetryableAssistantError, retryDelayMs } from "@earendil-works/pi-ai/utils/retry";
import { getOverflowPatterns, isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { AgentDoc, DEFAULT_RETRY_POLICY, defineDocFamily, defineExtension, GenerationTask, hook, LiveDoc } from "@earendil-works/pi-durable";
import { MuxSeatsDocToken, reportSeatFault } from "pi-multiplex";
import { stopGeneration } from "../../core/actors/holds.js";
import { ActorState, configureSeat } from "../../core/actors/state.js";
import { seatId } from "../../multiplex/adapter/index.js";
import { onConfigGenerationChange } from "../hotswap.js";
// One immutable document per failed attempt. A fallback never reads or
// rewrites the payloads of earlier requests, even on a long-lived seat.
export const RefusalReceiptDoc = defineDocFamily({
    kind: "rph.refusal.receipts", version: 1, scope: "conversation", family: true,
    history: "latest", fork: "initial", initial: receipt => receipt, checkpointWhen: () => true,
});
const refusal = /\brefusal\b|policy[_ -]refusal|request (?:was )?refused|refused to (?:complete|answer)|reverse engineering or duplicating model outputs|content[_ -]?(?:filter|policy)|safety[_ -]?(?:block|policy|filter)|blocked by (?:the )?(?:safety|policy)|\b(?:safety|sensitive|prohibited_content|blocklist)\b/i;
const rate = /\b429\b|rate[ _-]?limit|too many requests|throttling(?:exception| error)|rate increased too quickly/i;
const quota = /\b402\b|quota[_ -]exceeded|insufficient[_ -]quota|billing[_ -]hard[_ -]limit|credit balance (?:is )?too low/i;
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
    if (quota.test(error))
        return "quota_exceeded";
    if (expired.test(error) || error.includes("auth_expired"))
        return "auth_expired";
    if (isProviderLimitError(error))
        return "other";
    if (rate.test(error))
        return "rate_limited";
    if ((reply && isContextOverflow(reply)) || overflowPatterns.some(pattern => pattern.test(error)) ||
        /context[_ -]overflow|maximum context length/i.test(error))
        return "context_overflow";
    if (refusal.test(error))
        return "policy_refusal";
    if ((reply && isRetryableAssistantError(reply)) || network.test(error))
        return "transient_network";
    return "other";
}
export function classifyFailure(message) {
    if (message.stopReason === "aborted")
        return "aborted";
    const code = classifyProviderFailure(message);
    if (code === "auth_expired" || code === "quota_exceeded")
        return code;
    if (isProviderLimitError(message.errorMessage ?? ""))
        return "limit";
    switch (code) {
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
export function credentialFingerprint(raw) {
    const value = typeof raw === "string" ? raw : JSON.stringify(raw ?? null, (_, field) => field && typeof field === "object" && !Array.isArray(field)
        ? Object.fromEntries(Object.keys(field).sort().map(key => [key, field[key]])) : field);
    return createHash("sha256").update(value).digest("hex").slice(0, 24);
}
export class ProviderCircuitBreaker {
    windowMs;
    providers = new Map();
    constructor(windowMs = 15_000) {
        this.windowMs = windowMs;
    }
    check(provider, fingerprint) {
        const entry = this.providers.get(provider)?.get(fingerprint);
        if (!entry || entry.until > Date.now())
            return entry;
        this.reset(provider, fingerprint);
    }
    trip(provider, fingerprint, code, message, windowMs = this.windowMs) {
        const group = this.providers.get(provider) ?? new Map();
        const now = Date.now();
        for (const [key, entry] of group)
            if (entry.until <= now)
                group.delete(key);
        const fault = { provider, credentialFingerprint: fingerprint, code, message: clean(message), until: now + windowMs };
        group.set(fingerprint, fault);
        this.providers.set(provider, group);
        return fault;
    }
    reset(provider, fingerprint) {
        const group = this.providers.get(provider);
        if (fingerprint !== undefined)
            group?.delete(fingerprint);
        if (fingerprint === undefined || !group?.size)
            this.providers.delete(provider);
    }
}
export const providerCircuitBreaker = new ProviderCircuitBreaker();
function account(provider, auth, apiKey) {
    const material = apiKey ?? auth?.auth.apiKey ?? (auth && { env: auth.env, headers: auth.auth.headers });
    return { provider, credentialFingerprint: credentialFingerprint(material) };
}
const attempts = new WeakMap();
const guarded = new WeakSet();
const guardedSessions = new WeakSet();
const multiplex = new WeakMap();
// Pi's getAuth is the last common step before provider dispatch, including
// live host connections. It sees the actual credential after token rotation.
// Pi turns a rejection here into a terminal setup error without sending HTTP.
export function guardProviderAuth(models, harness, mux) {
    if (harness)
        guardedSessions.add(harness);
    if (mux && harness)
        multiplex.set(harness, mux);
    if (guarded.has(models))
        return;
    guarded.add(models);
    const resolve = models.getAuth.bind(models);
    models.getAuth = async (input, options) => {
        if (typeof input === "string")
            return resolve(input, options);
        let auth;
        try {
            auth = await resolve(input, options);
        }
        catch (error) {
            if (options?.signal)
                attempts.set(options.signal, account(input.provider, undefined, options.apiKey));
            throw error;
        }
        const key = account(input.provider, auth, options?.apiKey);
        const refused = providerCircuitBreaker.check(key.provider, key.credentialFingerprint);
        if (options?.signal)
            attempts.set(options.signal, { ...key, refused });
        if (refused)
            throw new Error(refused.code);
        return auth;
    };
}
async function publishFault(harness, policy, api, ctx, fault) {
    const { provider, credentialFingerprint, code, message } = fault;
    const notify = async () => {
        const [actor, roster] = await Promise.all([api.snapshot(ActorState, api.conversationId, ctx),
            api.snapshot(MuxSeatsDocToken, "roster", ctx)]);
        const key = actor?.id && seatId(actor.id);
        if (!key)
            return;
        if (roster?.seats[key]?.conversationId !== api.conversationId)
            return;
        const record = { seatId: key, code, message, retryable: true, at: api.now() };
        const mux = multiplex.get(harness);
        if (mux)
            await mux.fault(record, ctx);
        else
            await harness.commit(tx => reportSeatFault(tx, record), ctx);
    };
    await Promise.all([notify(), Promise.resolve().then(() => policy.onCircuitTripped?.({ provider, credentialFingerprint, code, message }))]);
}
// Pi's built-in retry checkpoint sleeps until an absolute deadline even
// after an early wake. Wait before handing back a zero-delay retry so Pi
// prepares a fresh request with the new AgentDoc immediately after a swap.
async function backoff(harness, api, ctx, gen, delayMs, error) {
    if (delayMs > 0 && Number.isFinite(delayMs)) {
        const { promise, resolve } = Promise.withResolvers();
        const wake = () => resolve();
        const off = onConfigGenerationChange(api.conversationId, next => { if (next !== gen)
            wake(); }, harness);
        const from = api.now();
        const timer = setTimeout(wake, delayMs);
        ctx.abortSignal?.addEventListener("abort", wake, { once: true });
        try {
            ctx.abortSignal?.throwIfAborted();
            const waiting = await harness.commit(async (tx) => {
                const live = await tx.doc(LiveDoc, api.conversationId);
                const actor = await tx.doc(ActorState, api.conversationId);
                if ((actor.configGeneration ?? 0) !== gen || live.run?.taskId !== api.taskId || !live.generation)
                    return false;
                live.generation.retry = { from, at: from + delayMs, error };
                return true;
            }, ctx);
            if (waiting)
                await promise;
            ctx.abortSignal?.throwIfAborted();
        }
        finally {
            clearTimeout(timer);
            off();
            ctx.abortSignal?.removeEventListener("abort", wake);
        }
    }
    return { retry: true, delayMs: 0 };
}
export function createRetryExtension(getHarness, policy = {}) {
    // The worker may replay these hooks only after a failed host attempt.
    // Prefer the account observed by Pi over another resolution in that case.
    const requests = new WeakMap();
    return defineExtension({ name: "rph.retry", hooks: [hook(GenerationTask, {
                async beforeRequest(request, api, ctx) {
                    const [actor, live] = await Promise.all([api.snapshot(ActorState, api.conversationId, ctx),
                        api.snapshot(LiveDoc, api.conversationId, ctx)]);
                    const gen = actor?.configGeneration ?? 0;
                    const known = ctx.abortSignal && attempts.get(ctx.abortSignal);
                    // Pi pins the request's model before these hooks. The live agent may
                    // already have been swapped while the old request was in flight.
                    const ref = live?.generation?.model ?? (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
                    const model = ref && !known && !guardedSessions.has(getHarness()) && api.models.getModel(ref.provider, ref.modelId);
                    const key = known ?? (model ? account(model.provider, await api.models.getAuth(model, { signal: ctx.abortSignal })) : undefined);
                    requests.set(api, { gen, model: ref, account: key, ...(policy.fallback && { payload: request }) });
                    // A replay has already been refused by getAuth. Let onFailedAttempt
                    // deliver its receipt once and return the non-retrying decision.
                    if (!known && key) {
                        const fault = providerCircuitBreaker.check(key.provider, key.credentialFingerprint);
                        if (fault) {
                            try {
                                await publishFault(getHarness(), policy, api, ctx, fault);
                            }
                            finally {
                                await stopGeneration(getHarness(), api.taskId, ctx);
                            }
                        }
                    }
                    return undefined;
                },
                beforeProviderRequest({ model, payload }, api) {
                    const request = requests.get(api);
                    if (request && policy.fallback && payload !== undefined) {
                        request.model ??= { provider: model.provider, modelId: model.id };
                        request.payload = payload;
                    }
                },
                async onFailedAttempt({ attempt, message, overflow }, api, ctx) {
                    if (!message)
                        return { retry: false };
                    const request = requests.get(api);
                    const observed = ctx.abortSignal && attempts.get(ctx.abortSignal);
                    const auth = observed ?? request?.account ?? account(message.provider, undefined);
                    const open = observed?.refused ?? providerCircuitBreaker.check(auth.provider, auth.credentialFingerprint);
                    const kind = classifyFailure(message);
                    const fault = open ?? (kind === "auth_expired" || kind === "quota_exceeded"
                        ? providerCircuitBreaker.trip(auth.provider, auth.credentialFingerprint, kind, kind, policy.circuitWindowMs)
                        : undefined);
                    if (fault) {
                        try {
                            await publishFault(getHarness(), policy, api, ctx, fault);
                        }
                        catch (error) {
                            // Pi falls back to its own retries when a hook throws. Preserve the
                            // stop decision and surface only the failure class, never credentials.
                            console.error("circuit_notification_failed", error instanceof Error ? error.name : "unknown");
                        }
                        return { retry: false };
                    }
                    if (overflow)
                        return;
                    const actor = await api.snapshot(ActorState, api.conversationId, ctx);
                    const gen = request?.gen ?? actor?.configGeneration ?? 0;
                    const pinned = request?.model ?? (await api.snapshot(LiveDoc, api.conversationId, ctx))?.generation?.model;
                    if ((actor?.configGeneration ?? 0) !== gen || (pinned && actor?.model &&
                        (actor.model.provider !== pinned.provider || actor.model.modelId !== pinned.modelId))) {
                        return { retry: true, delayMs: 0 };
                    }
                    const delayMs = typeof policy.delayMs === "function" ? policy.delayMs(attempt) : policy.delayMs ?? 0;
                    const retry = (ms = delayMs, generation = gen) => backoff(getHarness(), api, ctx, generation, ms, kind);
                    const nativeRetry = () => {
                        const settings = "settings" in api ? api.settings.retry : DEFAULT_RETRY_POLICY;
                        return settings.enabled && attempt <= settings.maxRetries && isRetryableAssistantError(message)
                            ? retry(retryDelayMs(settings, attempt)) : { retry: false };
                    };
                    if (kind === "refusal" || kind === "rate_limit") {
                        const retries = kind === "refusal" ? policy.refusalRetries : policy.retries;
                        if (retries !== undefined && attempt <= retries)
                            return retry();
                        const fallback = policy.fallback;
                        if (!fallback && kind === "rate_limit" && retries === undefined)
                            return nativeRetry();
                        if (!fallback || !api.models.getModel(fallback.provider, fallback.modelId))
                            return { retry: false };
                        const { provider, modelId } = pinned ?? { provider: message.provider, modelId: message.model };
                        if (provider === fallback.provider && modelId === fallback.modelId)
                            return { retry: false };
                        const key = api.taskId + ":" + attempt;
                        const receipt = {
                            timestamp: api.now(), attempt, reason: kind === "refusal" ? "policy_refusal" : "rate_limited",
                            provider, modelId, fallbackProvider: fallback.provider, fallbackModelId: fallback.modelId,
                            errorMessage: clean(message.errorMessage ?? message.rawStopReason ?? ""),
                            ...(request?.payload !== undefined && { preservedRequest: preserve(request.payload) }),
                        };
                        const switched = await getHarness().commit(async (tx) => {
                            const current = (await tx.doc(AgentDoc, api.conversationId)).model;
                            const state = await tx.doc(ActorState, api.conversationId);
                            if (current?.provider !== provider || current.modelId !== modelId || (state.configGeneration ?? 0) !== gen)
                                return;
                            await tx.doc(RefusalReceiptDoc, api.conversationId, key, receipt);
                            await configureSeat(api.models, tx, api.conversationId, { model: fallback });
                            return state.configGeneration;
                        }, ctx);
                        if (switched === undefined)
                            return { retry: false };
                        await policy.onReceipt?.(receipt, key);
                        return retry(delayMs, switched);
                    }
                    if (kind === "retryable" && isRetryableAssistantError(message)) {
                        if (policy.retries === undefined)
                            return nativeRetry();
                        if (attempt <= policy.retries)
                            return retry();
                    }
                    return { retry: false };
                },
            })] });
}
//# sourceMappingURL=refusal.js.map