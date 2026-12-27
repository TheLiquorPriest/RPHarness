// CONTRACT §§8.2, 11.1–11.2. Worker-side Chord V8 IPC bridge for host tools, live credentials/model
// endpoints and revisioned guidance. Supports multi-session multiplexing over one shared Harness
// and reads native Pi-Durable ApprovalSignal verdicts before invoking confirm-lane host tools.
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isChordError } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { defineExtension, defineTool, GenerationTask, hook } from "@earendil-works/pi-durable";
import { HostGuidanceContract, HostModelsContract, HostToolsContract, } from "rp-harness/contracts";
import { ActorState } from "../../core/index.js";
import { OPENAI_COMPATIBLE_PROVIDER } from "../../models/index.js";
import { acpThinkingLevels, canonicalModel, canonicalProvider, isAcpModel } from "../../models/provider.js";
import { attachRoleProjections, projectToolForRole } from "../../tools/projection.js";
import { ApprovalSignal } from "./supervisor.js";
async function fetchOverlay(host, ask, ctx) {
    // A call on a Chord hold waits through loading but rejects as soon as the
    // optional facet is unserved. A get would wait for a future publication.
    const ref = host.hold(HostGuidanceContract, {}, ctx);
    try {
        return await ref.overlay(ask, ctx);
    }
    catch (error) {
        if (isChordError(error, "unavailable") && error.message === HostGuidanceContract.name + " is not served here")
            return null;
        throw error;
    }
    finally {
        ref.release();
    }
}
export function createHostGuidanceOverlay(bridge) {
    const snapshots = new Map();
    const pending = new Map();
    let generation = 0;
    async function refresh(actorRole, ctx = BACKGROUND_CONTEXT) {
        const sessionId = await bridge.resolveSessionId(undefined, ctx);
        const scope = bridge.scopeFor(sessionId);
        const scopeKey = scope && Object.keys(scope).sort().map(name => [name, scope[name]]);
        const key = JSON.stringify([sessionId, scopeKey, actorRole ?? "*"]);
        const host = bridge.getHost(sessionId);
        if (!host) {
            pending.delete(key);
            snapshots.delete(key);
            return null;
        }
        const version = generation;
        const prior = snapshots.get(key);
        const knownRevision = prior?.revision;
        const current = pending.get(key);
        const request = current?.ctx === ctx ? current.request : fetchOverlay(host, {
            sessionId, ...(scope && { scope }), ...(actorRole && { actorRole }), ...(knownRevision && { knownRevision }),
        }, ctx);
        pending.set(key, { ctx, request });
        try {
            const reply = await request;
            if (version !== generation)
                return refresh(actorRole, ctx);
            if (!reply) {
                if (pending.get(key)?.request === request)
                    snapshots.delete(key);
                return null;
            }
            const snapshot = reply.unchanged ? prior : reply;
            if (!snapshot || snapshot.revision !== reply.revision)
                throw new Error("guidance_overlay_revision");
            if (pending.get(key)?.request === request)
                snapshots.set(key, snapshot);
            return { snapshot, reply };
        }
        finally {
            if (pending.get(key)?.request === request)
                pending.delete(key);
        }
    }
    return {
        async fetch({ actorRole, knownRevision }, ctx) {
            const current = await refresh(actorRole, ctx);
            if (!current)
                return null;
            // A file tool may have fetched a newer map than the resolver holds.
            return knownRevision === current.snapshot.revision ? current.reply : current.snapshot;
        },
        async getFiles(actorRole, ctx) {
            return (await refresh(actorRole, ctx))?.snapshot.files ?? null;
        },
        invalidate() {
            generation++;
            snapshots.clear();
            pending.clear();
            return true;
        },
        isActive: () => snapshots.size > 0,
    };
}
function defaultBridgeContext(start, getHost) {
    return {
        dataDir: start.dataDir,
        resolveSessionId: () => start.id,
        scopeFor: () => start.scope,
        getHost: () => getHost?.(),
    };
}
function emptyUsage() {
    return {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
}
function errorMessage(model, error) {
    return {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: emptyUsage(),
        stopReason: "error",
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now(),
    };
}
export function createHostToolsExtension(startOrBridge, specs, getHost, extensionName = "rph.host.tools") {
    const bridge = "resolveSessionId" in startOrBridge
        ? startOrBridge
        : defaultBridgeContext(startOrBridge, getHost);
    const tools = specs.map(spec => attachRoleProjections(defineTool({
        name: spec.name,
        description: spec.description,
        parameters: spec.inputSchema,
        structuredOutputSchema: spec.outputSchema ?? {},
        ...(spec.namespace ? { namespace: { name: spec.namespace, description: spec.namespace } } : {}),
        ...(spec.deferred ? { deferred: true } : {}),
        ...(spec.replay ? { replay: spec.replay } : {}),
        async execute(args, api, ctx) {
            const sessionId = await bridge.resolveSessionId(api.conversationId, ctx);
            const host = bridge.getHost(sessionId);
            if (!host)
                throw new Error("host_ipc_unavailable");
            const actor = await api.snapshot(ActorState, api.conversationId, ctx);
            const actorId = actor?.id ?? "lead";
            const signal = await api.readSignal(ApprovalSignal, "approval-" + api.taskId, ctx);
            const approved = signal?.kind === "value" && signal.value.approved === true;
            const ref = await host.get(HostToolsContract, {}, ctx);
            try {
                const res = await ref.invoke({
                    sessionId,
                    conversationId: api.conversationId,
                    actorId,
                    callId: api.callId ?? String(api.taskId),
                    tool: spec.name,
                    args: (args ?? {}),
                    ...(approved ? { approved: true } : {}),
                }, ctx);
                const output = res.output
                    ? [...res.output]
                    : res.text !== undefined
                        ? [{ type: "text", text: res.text }]
                        : [];
                const details = res.details || res.receipt
                    ? { ...(res.details ?? {}), ...(res.receipt !== undefined ? { receipt: res.receipt } : {}) }
                    : undefined;
                const structuredOutput = res.isError
                    ? res.structuredOutput
                    : res.structuredOutput !== undefined
                        ? res.structuredOutput
                        : res.receipt !== undefined
                            ? { ...(res.text !== undefined ? { text: res.text } : {}), receipt: res.receipt }
                            : res.text !== undefined
                                ? { text: res.text }
                                : {};
                return {
                    ...(res.isError ? { isError: true } : {}),
                    output,
                    ...(details !== undefined ? { details } : {}),
                    ...(structuredOutput !== undefined ? { structuredOutput } : {}),
                };
            }
            finally {
                ref.release();
            }
        },
    }), spec.roleProjections));
    // Pi serializes declarations into system deltas, stripping registration
    // identity. Resolve them by name within this extension on each request.
    const byName = new Map(tools.filter((_, i) => specs[i].roleProjections).map(tool => [tool.name, tool]));
    const projection = hook(GenerationTask, {
        async beforeRequest(request, api, ctx) {
            const actor = await api.snapshot(ActorState, api.conversationId, ctx);
            const role = actor?.role ?? actor?.id;
            if (!role)
                return;
            function project(declaration) {
                const tool = byName.get(declaration.name);
                if (!tool)
                    return declaration;
                const projected = projectToolForRole(tool, role);
                return projected === tool ? declaration :
                    { ...declaration, description: projected.description, parameters: projected.parameters };
            }
            return {
                ...request,
                ...(request.tools && { tools: request.tools.map(project) }),
                messages: request.messages.map(message => message.role === "system" && message.toolsAdded
                    ? { ...message, toolsAdded: message.toolsAdded.map(project) } : message),
            };
        },
    });
    return defineExtension({ name: extensionName, tools, hooks: byName.size ? [projection] : [] });
}
async function resolveHostModel(bridge, provider, modelId, signal, sessionIdHint) {
    const sessionId = sessionIdHint ?? await bridge.resolveSessionId();
    const host = bridge.getHost(sessionId);
    if (!host)
        return null;
    const callCtx = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
    const scope = bridge.scopeFor(sessionId);
    const ref = await host.get(HostModelsContract, {}, callCtx);
    try {
        return await ref.resolve({
            sessionId,
            provider: canonicalProvider(provider),
            modelId,
            ...(scope ? { scope } : {}),
        }, callCtx);
    }
    finally {
        ref.release();
    }
}
// Pi's login callback is synchronous. Publish the complete installation ID
// atomically when two workers start a device flow at the same time.
export function getDeviceId(dataDir) {
    if (!dataDir)
        throw new Error("device_directory_missing");
    const path = join(dataDir, "device-id");
    const read = () => {
        const id = readFileSync(path, "utf8").trim();
        if (!id)
            throw new Error("device_id_empty");
        return id;
    };
    try {
        return read();
    }
    catch (error) {
        if (error.code !== "ENOENT")
            throw error;
    }
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const temp = path + "." + id;
    writeFileSync(temp, id, { mode: 0o600, flag: "wx" });
    try {
        linkSync(temp, path);
        return id;
    }
    catch (error) {
        if (error.code !== "EEXIST")
            throw error;
        return read();
    }
    finally {
        unlinkSync(temp);
    }
}
// Keep the discriminated credential intact up to Pi's request boundary.
// Older hosts can also supply Pi's already resolved transport fields.
function modelAuth(info) {
    if (info.auth)
        return info.auth;
    if (info.authKind === "none")
        return { kind: "none" };
    if (info.authKind === "env" && info.env)
        return { kind: "env", env: info.env };
    if (info.authKind === "oauth") {
        if (!info.apiKey)
            throw new Error("oauth_access_unavailable");
        return { kind: "oauth", provider: info.targetProvider ?? info.provider, accessToken: info.apiKey };
    }
    if (info.apiKey !== undefined)
        return { kind: "api_key", apiKey: info.apiKey };
    if (info.env)
        return { kind: "env", env: info.env };
}
async function requestAuth(models, info, target) {
    const credential = modelAuth(info);
    let { headers, baseUrl } = info;
    let apiKey;
    if (credential?.kind === "api_key")
        apiKey = credential.apiKey;
    if (credential?.kind === "oauth") {
        const oauth = models.getProvider(credential.provider)?.auth.oauth;
        const auth = await oauth?.toAuth({ type: "oauth", access: credential.accessToken,
            refresh: credential.refreshToken ?? "", expires: credential.expiresAt ?? 0,
            accountId: credential.accountId, deviceId: credential.deviceId });
        apiKey = auth?.apiKey ?? credential.accessToken;
        baseUrl ??= auth?.baseUrl;
        if (auth?.headers)
            headers = { ...auth.headers, ...headers };
    }
    if (credential?.kind === "none" && target === OPENAI_COMPATIBLE_PROVIDER) {
        // Pi's OpenAI client requires a key even for local servers. Suppress
        // the SDK's generated Authorization header on the actual request.
        apiKey = "unused";
        headers = { ...headers, Authorization: null };
    }
    const env = credential?.kind === "env" ? credential.env : info.auth ? undefined : info.env;
    return { auth: { apiKey, headers, baseUrl }, env, source: credential?.kind };
}
const DEFAULT_COMPAT_CONTEXT_WINDOW = 128_000;
const DEFAULT_COMPAT_MAX_TOKENS = 4_096;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
function hostModel(info, keyProvider, api, baseUrl) {
    return {
        id: info.modelId,
        provider: keyProvider,
        name: info.name ?? (info.connectionName ? `${info.connectionName} · ${info.modelId}` : info.modelId),
        api,
        baseUrl,
        reasoning: info.reasoning ?? false,
        input: info.supportsImages === true ? ["text", "image"] : ["text"],
        cost: info.cost ? { ...ZERO_COST, ...info.cost } : { ...ZERO_COST },
        contextWindow: info.contextWindow ?? DEFAULT_COMPAT_CONTEXT_WINDOW,
        maxTokens: info.maxTokens ?? DEFAULT_COMPAT_MAX_TOKENS,
    };
}
export function bindHostModels(models, startOrBridge, getHost) {
    const bridge = "resolveSessionId" in startOrBridge
        ? startOrBridge
        : defaultBridgeContext(startOrBridge, getHost);
    const origGetModel = models.getModel.bind(models);
    const getAuth = models.getAuth.bind(models);
    const resolveAuth = models.resolveModelAuth.bind(models);
    const login = models.login.bind(models);
    let installation;
    const deviceId = () => installation ??= getDeviceId(bridge.dataDir ?? "");
    models.login = (provider, kind, interaction, options) => login(provider, kind, interaction, kind === "oauth" ? { ...options, getDeviceId: options?.getDeviceId ?? deviceId } : options);
    models.resolveModelAuth = async (provider, options) => {
        const resolved = await resolveHostModel(bridge, provider, "", options?.signal);
        return resolved ? modelAuth(resolved) : resolveAuth(provider, options);
    };
    const requests = new WeakMap();
    const attempts = new WeakMap();
    let streamAcp;
    const origStream = models.stream.bind(models);
    const origSimple = models.streamSimple.bind(models);
    const hydrated = new Map();
    function register(info, keyProvider = info.provider) {
        keyProvider = canonicalProvider(keyProvider);
        if (!keyProvider || !info.modelId)
            return false;
        const rawTarget = canonicalProvider(info.targetProvider || info.provider);
        const saved = hydrated.get(`${keyProvider}\0${info.modelId}`);
        const acp = isAcpModel(info);
        const reuse = saved?.targetProvider === rawTarget &&
            !(isAcpModel(saved.model) && info.transport !== undefined && !acp);
        const known = reuse ? saved.model : origGetModel(rawTarget, info.modelId);
        const provider = acp ? undefined : models.getProvider(rawTarget);
        // A provider with a single wire protocol can route an unlisted model.
        // Only the exact catalog entry may supply capabilities, limits or price.
        const protocols = !known || (info.api && info.api !== known.api)
            ? new Set(provider?.getModels().map(m => m.api)) : undefined;
        const api = acp ? "acp" : info.api ?? known?.api ?? (rawTarget === OPENAI_COMPATIBLE_PROVIDER
            ? "openai-completions" : protocols?.size === 1 ? protocols.values().next().value : undefined);
        if (!api)
            return false;
        const targetProvider = api === "openai-completions" && protocols && !protocols.has(api)
            ? OPENAI_COMPATIBLE_PROVIDER : rawTarget;
        const base = known?.api === api ? known : hostModel(info, keyProvider, api, provider?.baseUrl ?? "");
        const levels = info.efforts ?? acpThinkingLevels(base);
        const synthesized = {
            ...base,
            id: info.modelId,
            provider: keyProvider,
            name: info.name ?? (info.connectionName ? `${info.connectionName} · ${info.modelId}` : info.modelId),
            api,
            ...(api === "acp" && { transport: "acp", ...(levels && { supportedThinkingLevels: [...levels] }) }),
            contextWindow: info.contextWindow ?? base.contextWindow,
            maxTokens: info.maxTokens ?? base.maxTokens,
            reasoning: api === "acp" && levels?.length ? levels.some(level => level !== "off") :
                info.reasoning ?? levels?.some(level => level !== "off") ?? base.reasoning,
            ...(levels?.length && { thinkingLevelMap: Object.fromEntries(MODEL_THINKING_LEVELS.map(level => [level, levels.includes(level) ? base.thinkingLevelMap?.[level] ?? level : null])) }),
            input: info.supportsImages === true ? ["text", "image"] : info.supportsImages === false ? ["text"] : base.input,
            cost: info.cost ? { ...base.cost, ...info.cost } : base.cost,
        };
        hydrated.set(`${keyProvider}\0${info.modelId}`, { model: synthesized, targetProvider });
        return true;
    }
    function registerAll(list) {
        for (const info of list)
            register(info);
    }
    async function hydrate(ref, callCtx, sessionId) {
        if (!ref?.provider || !ref?.modelId)
            return false;
        const resolved = await resolveHostModel(bridge, ref.provider, ref.modelId, callCtx?.abortSignal, sessionId);
        if (!resolved)
            return false;
        return register(resolved, ref.provider);
    }
    models.getModel = (provider, id) => {
        provider = canonicalProvider(provider);
        const custom = hydrated.get(`${provider}\0${id}`);
        if (custom)
            return { ...custom.model, estimate: models.calibration.estimate(`${provider}/${id}`) };
        return origGetModel(provider, id);
    };
    models.getAuth = async (input, options) => {
        if (typeof input !== "string" && isAcpModel(input))
            return undefined;
        if (typeof input !== "string" && requests.has(input))
            return requests.get(input);
        const provider = typeof input === "string" ? input : input.provider;
        const id = typeof input === "string" ? "" : input.id;
        const resolved = await resolveHostModel(bridge, provider, id, options?.signal);
        if (resolved && isAcpModel(resolved))
            return undefined;
        if (resolved)
            return requestAuth(models, resolved, resolved.targetProvider ?? resolved.provider);
        return typeof input === "string" ? getAuth(input, options) : getAuth(input, options);
    };
    function wrap(invoke) {
        return (model, context, options) => {
            const out = createAssistantMessageEventStream();
            void (async () => {
                try {
                    const resolved = await resolveHostModel(bridge, model.provider, model.id, options?.signal);
                    const registered = resolved && register(resolved, model.provider);
                    const entry = hydrated.get(`${canonicalProvider(model.provider)}\0${model.id}`);
                    if (entry && !registered)
                        throw new Error("host_model_unavailable");
                    const targetProvider = entry?.targetProvider ?? canonicalProvider(resolved?.targetProvider ?? model.provider);
                    // A live resolution can change transport under the same model ID.
                    // Do not carry the previous descriptor's ACP marker to a Pi request.
                    const effectiveModel = { ...(entry?.model ?? model), estimate: model.estimate, provider: targetProvider };
                    if (resolved && options?.signal)
                        attempts.set(options.signal, {
                            provider: model.provider, modelId: model.id, fallback: resolved.fallback && canonicalModel(resolved.fallback),
                        });
                    let inner;
                    if ((resolved && isAcpModel(resolved)) || isAcpModel(effectiveModel)) {
                        // A public catalog entry alone never authorizes a local process.
                        if (!resolved)
                            throw new Error("host_model_unavailable");
                        if (!streamAcp)
                            throw new Error("acp_unavailable");
                        inner = streamAcp(resolved, effectiveModel, context, options);
                    }
                    else {
                        if (resolved)
                            requests.set(effectiveModel, await requestAuth(models, resolved, targetProvider));
                        inner = invoke(effectiveModel, context, options);
                    }
                    for await (const event of inner)
                        out.push(event);
                    out.end();
                }
                catch (error) {
                    out.push({ type: "error", reason: "error", error: errorMessage(model, error) });
                    out.end();
                }
            })();
            return out;
        };
    }
    models.stream = wrap(origStream);
    models.streamSimple = wrap(origSimple);
    return { register, registerAll, hydrate, getDeviceId: deviceId,
        setAcpStreamHandler(handler) {
            if (streamAcp)
                throw new Error("acp_already_bound");
            streamAcp = handler;
            return () => { if (streamAcp === handler)
                streamAcp = undefined; };
        },
        signIns: (provider, options) => models.signIns(provider, { ...options, getDeviceId: deviceId }),
        attempt: signal => signal && attempts.get(signal) };
}
//# sourceMappingURL=host-bridge.js.map