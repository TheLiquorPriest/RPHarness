// PLAN §1, 2.1.1.2. Worker-side Chord V8 IPC bridge for host tools, live credentials/model
// endpoints, and 4-layer guidance roots. Secrets never touch SQLite or worker launch env.
import type { Host } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type CredentialStore,
  type Model,
} from "@earendil-works/pi-ai";
import { defineExtension, defineTool, type Extension } from "@earendil-works/pi-durable";
import {
  HostModelsContract,
  HostToolsContract,
  type HostModelInfo,
  type HostModelResolved,
  type HostToolSpec,
  type JsonObject,
  type JsonValue,
} from "rp-harness/contracts";
import { ActorState } from "../../core/index.ts";
import type { RphModels } from "../../models/index.ts";
import type { Start } from "./supervisor.ts";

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
  start: Start,
  specs: readonly HostToolSpec[],
  getHost: () => Host | undefined,
): Extension {
  const tools = specs.map(spec =>
    defineTool({
      name: spec.name,
      description: spec.description,
      parameters: spec.inputSchema,
      structuredOutputSchema: spec.outputSchema ?? {},
      ...(spec.namespace ? { namespace: { name: spec.namespace, description: spec.namespace } } : {}),
      ...(spec.deferred ? { deferred: true } : {}),
      ...(spec.replay ? { replay: spec.replay } : {}),
      async execute(args, api, ctx) {
        const host = getHost();
        if (!host) throw new Error("host_ipc_unavailable");
        const actor = await api.snapshot(ActorState, api.conversationId, ctx);
        const actorId = actor?.id ?? "lead";
        const ref = await host.get(HostToolsContract, {}, ctx);
        try {
          const res = await ref.invoke({
            sessionId: start.id,
            conversationId: api.conversationId,
            actorId,
            callId: String(api.taskId),
            tool: spec.name,
            args: (args ?? {}) as JsonObject,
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
    }),
  );
  return defineExtension({ name: "rph.host.tools", tools });
}

async function resolveHostModel(
  getHost: () => Host | undefined,
  start: Start,
  provider: string,
  modelId: string,
  signal?: AbortSignal,
): Promise<HostModelResolved | null> {
  const host = getHost();
  if (!host) return null;
  const callCtx: Context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
  const ref = await host.get(HostModelsContract, {}, callCtx);
  try {
    return await ref.resolve({
      sessionId: start.id,
      provider,
      modelId,
      ...(start.scope ? { scope: start.scope } : {}),
    }, callCtx);
  } finally {
    ref.release();
  }
}

export function createHostCredentialStore(start: Start, getHost: () => Host | undefined): CredentialStore {
  return {
    async read(provider, options) {
      const resolved = await resolveHostModel(getHost, start, provider, "", options?.signal);
      if (!resolved?.apiKey) return undefined;
      return { type: "api_key", key: resolved.apiKey };
    },
    async list(options) {
      const host = getHost();
      if (!host) return [];
      const callCtx = options?.signal ? withAbortSignal(options.signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
      const ref = await host.get(HostModelsContract, {}, callCtx);
      try {
        const providers = await ref.listProviders({ sessionId: start.id }, callCtx);
        return providers.map(providerId => ({ providerId, type: "api_key" as const }));
      } finally {
        ref.release();
      }
    },
    async modify() {
      throw new Error("host_credentials_read_only");
    },
    async delete() {
      throw new Error("host_credentials_read_only");
    },
  };
}

export interface HostModelBridge {
  register(info: HostModelInfo, keyProvider?: string): boolean;
  registerAll(list: readonly HostModelInfo[]): void;
  hydrate(ref?: { provider: string; modelId: string } | null, ctx?: Context): Promise<boolean>;
}

const normalizeProvider = (id: string) => (id === "openai-compatible" ? "openai" : id);

export function bindHostModels(models: RphModels, start: Start, getHost?: () => Host | undefined): HostModelBridge {
  const origGetModel = models.getModel.bind(models);
  const origStream = models.stream.bind(models);
  const origSimple = models.streamSimple.bind(models);
  const hydrated = new Map<string, { model: Model<Api>; targetProvider: string }>();

  function register(info: HostModelInfo, keyProvider = info.provider): boolean {
    if (!keyProvider || !info.modelId) return false;
    const targetProvider = normalizeProvider(info.targetProvider || info.provider);
    const known = origGetModel(targetProvider, info.modelId);
    const pool = models.getModels(targetProvider);
    const base = known
      ?? (info.api ? pool.find(m => m.api === info.api) : undefined)
      ?? pool.find(m => m.api === "openai-completions")
      ?? pool[0];
    if (!base) return false;
    const synthesized: Model<Api> = {
      ...base,
      id: info.modelId,
      provider: keyProvider,
      name: info.name ?? (info.connectionName ? `${info.connectionName} · ${info.modelId}` : info.modelId),
      api: (info.api as Api | undefined) ?? base.api,
      baseUrl: info.baseUrl ?? base.baseUrl,
      contextWindow: info.contextWindow ?? base.contextWindow,
      maxTokens: info.maxTokens ?? base.maxTokens,
      reasoning: info.reasoning ?? base.reasoning,
      input: info.supportsImages === true ? ["text", "image"] : info.supportsImages === false ? ["text"] : base.input,
      cost: info.cost ? { ...base.cost, ...info.cost } : base.cost,
    };
    hydrated.set(`${keyProvider}\0${info.modelId}`, { model: synthesized, targetProvider });
    return true;
  }

  function registerAll(list: readonly HostModelInfo[]): void {
    for (const info of list) register(info);
  }

  async function hydrate(ref?: { provider: string; modelId: string } | null, callCtx?: Context): Promise<boolean> {
    if (!ref?.provider || !ref?.modelId || !getHost) return false;
    const resolved = await resolveHostModel(getHost, start, ref.provider, ref.modelId, callCtx?.abortSignal);
    if (!resolved) return false;
    return register(resolved, ref.provider);
  }

  models.getModel = (provider, id) => {
    const custom = hydrated.get(`${provider}\0${id}`);
    if (custom) return { ...custom.model, estimate: models.calibration.estimate(`${provider}/${id}`) };
    return origGetModel(provider, id);
  };

  function wrap<TOpts extends { apiKey?: string; headers?: Record<string, string>; signal?: AbortSignal }>(
    invoke: (model: Model<Api>, context: Parameters<RphModels["stream"]>[1], options?: TOpts) => ReturnType<RphModels["stream"]>,
  ) {
    return (model: Model<Api>, context: Parameters<RphModels["stream"]>[1], options?: TOpts) => {
      const out = createAssistantMessageEventStream();
      void (async () => {
        try {
          const resolved = getHost ? await resolveHostModel(getHost, start, model.provider, model.id, options?.signal) : null;
          if (resolved) register(resolved, model.provider);
          const entry = hydrated.get(`${model.provider}\0${model.id}`);
          const targetProvider = normalizeProvider(resolved?.targetProvider ?? resolved?.provider ?? entry?.targetProvider ?? model.provider);
          const effectiveModel: Model<Api> = {
            ...model,
            provider: targetProvider,
            ...(resolved?.api ? { api: resolved.api as Api } : {}),
            ...(resolved?.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
            ...(resolved?.contextWindow !== undefined ? { contextWindow: resolved.contextWindow } : {}),
            ...(resolved?.maxTokens !== undefined ? { maxTokens: resolved.maxTokens } : {}),
            ...(resolved?.cost ? { cost: { ...model.cost, ...resolved.cost } } : {}),
            ...(resolved?.headers ? { headers: { ...model.headers, ...resolved.headers } } : {}),
          };
          const effectiveOptions: TOpts | undefined = resolved?.apiKey || resolved?.headers
            ? ({
                ...(options ?? {}),
                ...(resolved.apiKey && !options?.apiKey ? { apiKey: resolved.apiKey } : {}),
                ...(resolved.headers ? { headers: { ...resolved.headers, ...(options?.headers ?? {}) } } : {}),
              } as TOpts)
            : options;
          const inner = invoke(effectiveModel, context, effectiveOptions);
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

  models.stream = wrap(origStream) as RphModels["stream"];
  models.streamSimple = wrap(origSimple) as RphModels["streamSimple"];
  return { register, registerAll, hydrate };
}
