// CONTRACT §§8.2, 11.1–11.2. Worker-side Chord V8 IPC bridge for host tools, live credentials/model
// endpoints and revisioned guidance. Supports multi-session multiplexing over one shared Harness
// and reads native Pi-Durable ApprovalSignal verdicts before invoking confirm-lane host tools.
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isChordError, type Host } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Message,
  type Model,
  type StreamOptions,
  type Tool,
} from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import { defineExtension, defineTool, GenerationTask, hook, type Extension } from "@earendil-works/pi-durable";
import {
  HostGuidanceContract,
  HostModelsContract,
  HostToolsContract,
  type HostGuidanceOverlayAsk,
  type HostGuidanceOverlayFile,
  type HostGuidanceOverlayResult,
  type HostModelAuth,
  type HostModelInfo,
  type HostModelResolved,
  type HostToolSpec,
  type JsonObject,
  type JsonValue,
} from "rp-harness/contracts";
import { ActorState } from "../../core/index.ts";
import type { GuidanceOverlaySource } from "../../guidance/index.ts";
import { OPENAI_COMPATIBLE_PROVIDER, type RphModels, type SignInOptions } from "../../models/index.ts";
import { acpThinkingLevels, canonicalModel, canonicalProvider, isAcpModel } from "../../models/provider.ts";
import { attachRoleProjections, projectToolForRole } from "../../tools/projection.ts";
import { ApprovalSignal, type Start } from "./supervisor.ts";

export interface HostBridgeContext {
  dataDir?: string;
  resolveSessionId(conversationId?: number, ctx?: Context): Promise<string> | string;
  scopeFor(sessionId: string): Record<string, string> | undefined;
  getHost(sessionId?: string): Host | undefined;
}

export interface HostGuidanceOverlayBridge extends GuidanceOverlaySource {
  invalidate(revision?: string): boolean;
  getFiles(actorRole?: string, ctx?: Context): Promise<Readonly<Record<string, HostGuidanceOverlayFile>> | null>;
  isActive(): boolean;
}

type Snapshot = Extract<HostGuidanceOverlayResult, { unchanged: false }>;

async function fetchOverlay(host: Host, ask: HostGuidanceOverlayAsk, ctx: Context) {
  // A call on a Chord hold waits through loading but rejects as soon as the
  // optional facet is unserved. A get would wait for a future publication.
  const ref = host.hold(HostGuidanceContract, {}, ctx);
  try {
    return await ref.overlay(ask, ctx);
  } catch (error) {
    if (isChordError(error, "unavailable") && error.message === HostGuidanceContract.name + " is not served here") return null;
    throw error;
  } finally { ref.release(); }
}

export function createHostGuidanceOverlay(bridge: HostBridgeContext): HostGuidanceOverlayBridge {
  const snapshots = new Map<string, Snapshot>();
  const pending = new Map<string, { ctx: Context; request: Promise<HostGuidanceOverlayResult | null> }>();
  let generation = 0;

  async function refresh(actorRole: string | undefined, ctx = BACKGROUND_CONTEXT):
    Promise<{ snapshot: Snapshot; reply: HostGuidanceOverlayResult } | null> {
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
      if (version !== generation) return refresh(actorRole, ctx);
      if (!reply) {
        if (pending.get(key)?.request === request) snapshots.delete(key);
        return null;
      }
      const snapshot = reply.unchanged ? prior : reply;
      if (!snapshot || snapshot.revision !== reply.revision) throw new Error("guidance_overlay_revision");
      if (pending.get(key)?.request === request) snapshots.set(key, snapshot);
      return { snapshot, reply };
    } finally {
      if (pending.get(key)?.request === request) pending.delete(key);
    }
  }

  return {
    async fetch({ actorRole, knownRevision }, ctx) {
      const current = await refresh(actorRole, ctx);
      if (!current) return null;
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

function defaultBridgeContext(start: Start, getHost?: () => Host | undefined): HostBridgeContext {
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

function errorMessage(model: Model<Api>, error: unknown): AssistantMessage {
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

export function createHostToolsExtension(
  startOrBridge: Start | HostBridgeContext,
  specs: readonly HostToolSpec[],
  getHost?: () => Host | undefined,
  extensionName = "rph.host.tools",
): Extension {
  const bridge = "resolveSessionId" in startOrBridge
    ? startOrBridge
    : defaultBridgeContext(startOrBridge, getHost);
  const tools = specs.map(spec =>
    attachRoleProjections(defineTool({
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
        if (!host) throw new Error("host_ipc_unavailable");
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
            args: (args ?? {}) as JsonObject,
            ...(approved ? { approved: true } : {}),
          }, ctx);
          const output = res.output
            ? [...res.output]
            : res.text !== undefined
              ? [{ type: "text" as const, text: res.text }]
              : [];
          const details: JsonObject | undefined = res.details || res.receipt
            ? { ...(res.details ?? {}), ...(res.receipt !== undefined ? { receipt: res.receipt } : {}) }
            : undefined;
          const structuredOutput: JsonValue | undefined = res.isError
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
        } finally {
          ref.release();
        }
      },
    }), spec.roleProjections),
  );
  // Pi serializes declarations into system deltas, stripping registration
  // identity. Resolve them by name within this extension on each request.
  const byName = new Map(tools.filter((_, i) => specs[i].roleProjections).map(tool => [tool.name, tool]));
  const projection = hook(GenerationTask, {
    async beforeRequest(request: { readonly messages: readonly Message[]; readonly tools?: readonly Tool[] }, api, ctx) {
      const actor = await api.snapshot(ActorState, api.conversationId, ctx);
      const role = actor?.role ?? actor?.id;
      if (!role) return;
      function project(declaration: Tool): Tool {
        const tool = byName.get(declaration.name);
        if (!tool) return declaration;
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

async function resolveHostModel(
  bridge: HostBridgeContext,
  provider: string,
  modelId: string,
  signal?: AbortSignal,
  sessionIdHint?: string,
): Promise<HostModelResolved | null> {
  const sessionId = sessionIdHint ?? await bridge.resolveSessionId();
  const host = bridge.getHost(sessionId);
  if (!host) return null;
  const callCtx: Context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
  const scope = bridge.scopeFor(sessionId);
  const ref = await host.get(HostModelsContract, {}, callCtx);
  try {
    return await ref.resolve({
      sessionId,
      provider: canonicalProvider(provider),
      modelId,
      ...(scope ? { scope } : {}),
    }, callCtx);
  } finally {
    ref.release();
  }
}

// Pi's login callback is synchronous. Publish the complete installation ID
// atomically when two workers start a device flow at the same time.
export function getDeviceId(dataDir: string): string {
  if (!dataDir) throw new Error("device_directory_missing");
  const path = join(dataDir, "device-id");
  const read = () => {
    const id = readFileSync(path, "utf8").trim();
    if (!id) throw new Error("device_id_empty");
    return id;
  };
  try { return read(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const temp = path + "." + id;
  writeFileSync(temp, id, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temp, path);
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return read();
  } finally { unlinkSync(temp); }
}

// Keep the discriminated credential intact up to Pi's request boundary.
// Older hosts can also supply Pi's already resolved transport fields.
function modelAuth(info: HostModelResolved): HostModelAuth | undefined {
  if (info.auth) return info.auth;
  if (info.authKind === "none") return { kind: "none" };
  if (info.authKind === "env" && info.env) return { kind: "env", env: info.env };
  if (info.authKind === "oauth") {
    if (!info.apiKey) throw new Error("oauth_access_unavailable");
    return { kind: "oauth", provider: info.targetProvider ?? info.provider, accessToken: info.apiKey };
  }
  if (info.apiKey !== undefined) return { kind: "api_key", apiKey: info.apiKey };
  if (info.env) return { kind: "env", env: info.env };
}

type HostAuth = Awaited<ReturnType<RphModels["getAuth"]>>;
async function requestAuth(models: RphModels, info: HostModelResolved, target: string): Promise<HostAuth> {
  const credential = modelAuth(info);
  let { headers, baseUrl } = info;
  let apiKey: string | undefined;
  if (credential?.kind === "api_key") apiKey = credential.apiKey;
  if (credential?.kind === "oauth") {
    const oauth = models.getProvider(credential.provider)?.auth.oauth;
    const auth = await oauth?.toAuth({ type: "oauth", access: credential.accessToken,
      refresh: credential.refreshToken ?? "", expires: credential.expiresAt ?? 0,
      accountId: credential.accountId, deviceId: credential.deviceId });
    apiKey = auth?.apiKey ?? credential.accessToken;
    baseUrl ??= auth?.baseUrl;
    if (auth?.headers) headers = { ...auth.headers, ...headers };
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

export type AcpStreamHandler = (resolved: HostModelResolved, model: Model<Api>,
  context: Parameters<RphModels["stream"]>[1], options?: StreamOptions) => AssistantMessageEventStream;

export interface HostModelBridge {
  register(info: HostModelInfo, keyProvider?: string): boolean;
  registerAll(list: readonly HostModelInfo[]): void;
  hydrate(ref?: { provider: string; modelId: string } | null, ctx?: Context, sessionId?: string): Promise<boolean>;
  attempt(signal?: AbortSignal): HostAttempt | undefined;
  setAcpStreamHandler(handler: AcpStreamHandler): () => void;
  getDeviceId(): string;
  signIns(provider: string, options: Omit<SignInOptions, "getDeviceId">): Promise<void>;
}
type HostAttempt = { provider: string; modelId: string; fallback?: HostModelResolved["fallback"] };

const DEFAULT_COMPAT_CONTEXT_WINDOW = 128_000;
const DEFAULT_COMPAT_MAX_TOKENS = 4_096;
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function hostModel(info: HostModelInfo, keyProvider: string, api: Api, baseUrl: string): Model<Api> {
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

export function bindHostModels(
  models: RphModels,
  startOrBridge: Start | HostBridgeContext,
  getHost?: () => Host | undefined,
): HostModelBridge {
  const bridge = "resolveSessionId" in startOrBridge
    ? startOrBridge
    : defaultBridgeContext(startOrBridge, getHost);
  const origGetModel = models.getModel.bind(models);
  const getAuth = models.getAuth.bind(models);
  const resolveAuth = models.resolveModelAuth.bind(models);
  const login = models.login.bind(models);
  let installation: string | undefined;
  const deviceId = () => installation ??= getDeviceId(bridge.dataDir ?? "");
  models.login = (provider, kind, interaction, options) => login(provider, kind, interaction,
    kind === "oauth" ? { ...options, getDeviceId: options?.getDeviceId ?? deviceId } : options);
  models.resolveModelAuth = async (provider, options) => {
    const resolved = await resolveHostModel(bridge, provider, "", options?.signal);
    return resolved ? modelAuth(resolved) : resolveAuth(provider, options);
  };
  const requests = new WeakMap<object, HostAuth>();
  const attempts = new WeakMap<AbortSignal, HostAttempt>();
  let streamAcp: AcpStreamHandler | undefined;
  const origStream = models.stream.bind(models);
  const origSimple = models.streamSimple.bind(models);
  const hydrated = new Map<string, { model: Model<Api>; targetProvider: string }>();

  function register(info: HostModelInfo, keyProvider = info.provider): boolean {
    keyProvider = canonicalProvider(keyProvider);
    if (!keyProvider || !info.modelId) return false;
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
    if (!api) return false;
    const targetProvider = api === "openai-completions" && protocols && !protocols.has(api)
      ? OPENAI_COMPATIBLE_PROVIDER : rawTarget;
    const base = known?.api === api ? known : hostModel(info, keyProvider, api, provider?.baseUrl ?? "");
    const levels = info.efforts ?? acpThinkingLevels(base);
    const synthesized: Model<Api> = {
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
      ...(levels?.length && { thinkingLevelMap: Object.fromEntries(MODEL_THINKING_LEVELS.map(level =>
        [level, levels.includes(level) ? base.thinkingLevelMap?.[level] ?? level : null])) }),
      input: info.supportsImages === true ? ["text", "image"] : info.supportsImages === false ? ["text"] : base.input,
      cost: info.cost ? { ...base.cost, ...info.cost } : base.cost,
    };
    hydrated.set(`${keyProvider}\0${info.modelId}`, { model: synthesized, targetProvider });
    return true;
  }

  function registerAll(list: readonly HostModelInfo[]): void {
    for (const info of list) register(info);
  }

  async function hydrate(ref?: { provider: string; modelId: string } | null, callCtx?: Context, sessionId?: string): Promise<boolean> {
    if (!ref?.provider || !ref?.modelId) return false;
    const resolved = await resolveHostModel(bridge, ref.provider, ref.modelId, callCtx?.abortSignal, sessionId);
    if (!resolved) return false;
    return register(resolved, ref.provider);
  }

  models.getModel = (provider, id) => {
    provider = canonicalProvider(provider);
    const custom = hydrated.get(`${provider}\0${id}`);
    if (custom) return { ...custom.model, estimate: models.calibration.estimate(`${provider}/${id}`) };
    return origGetModel(provider, id);
  };

  models.getAuth = async (input, options) => {
    if (typeof input !== "string" && isAcpModel(input)) return undefined;
    if (typeof input !== "string" && requests.has(input)) return requests.get(input);
    const provider = typeof input === "string" ? input : input.provider;
    const id = typeof input === "string" ? "" : input.id;
    const resolved = await resolveHostModel(bridge, provider, id, options?.signal);
    if (resolved && isAcpModel(resolved)) return undefined;
    if (resolved) return requestAuth(models, resolved, resolved.targetProvider ?? resolved.provider);
    return typeof input === "string" ? getAuth(input, options) : getAuth(input, options);
  };

  function wrap<TOpts extends { signal?: AbortSignal }>(
    invoke: (model: Model<Api>, context: Parameters<RphModels["stream"]>[1], options?: TOpts) => ReturnType<RphModels["stream"]>,
  ) {
    return (model: Model<Api>, context: Parameters<RphModels["stream"]>[1], options?: TOpts) => {
      const out = createAssistantMessageEventStream();
      void (async () => {
        try {
          const resolved = await resolveHostModel(bridge, model.provider, model.id, options?.signal);
          const registered = resolved && register(resolved, model.provider);
          const entry = hydrated.get(`${canonicalProvider(model.provider)}\0${model.id}`);
          if (entry && !registered) throw new Error("host_model_unavailable");
          const targetProvider = entry?.targetProvider ?? canonicalProvider(resolved?.targetProvider ?? model.provider);
          // A live resolution can change transport under the same model ID.
          // Do not carry the previous descriptor's ACP marker to a Pi request.
          const effectiveModel = { ...(entry?.model ?? model), estimate: model.estimate, provider: targetProvider };
          if (resolved && options?.signal) attempts.set(options.signal, {
            provider: model.provider, modelId: model.id, fallback: resolved.fallback && canonicalModel(resolved.fallback),
          });
          let inner: AssistantMessageEventStream;
          if ((resolved && isAcpModel(resolved)) || isAcpModel(effectiveModel)) {
            // A public catalog entry alone never authorizes a local process.
            if (!resolved) throw new Error("host_model_unavailable");
            if (!streamAcp) throw new Error("acp_unavailable");
            inner = streamAcp(resolved, effectiveModel, context, options);
          } else {
            if (resolved) requests.set(effectiveModel, await requestAuth(models, resolved, targetProvider));
            inner = invoke(effectiveModel, context, options);
          }
          for await (const event of inner) out.push(event);
          out.end();
        } catch (error) {
          out.push({ type: "error", reason: "error", error: errorMessage(model, error) });
          out.end();
        }
      })();
      return out;
    };
  }

  models.stream = wrap<NonNullable<Parameters<RphModels["stream"]>[2]>>(origStream) as RphModels["stream"];
  models.streamSimple = wrap(origSimple) as RphModels["streamSimple"];
  return { register, registerAll, hydrate, getDeviceId: deviceId,
    setAcpStreamHandler(handler) {
      if (streamAcp) throw new Error("acp_already_bound");
      streamAcp = handler;
      return () => { if (streamAcp === handler) streamAcp = undefined; };
    },
    signIns: (provider, options) => models.signIns(provider, { ...options, getDeviceId: deviceId }),
    attempt: signal => signal && attempts.get(signal) };
}
