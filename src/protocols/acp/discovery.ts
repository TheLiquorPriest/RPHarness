// CONTRACT §11.2. The external peer owns its catalog. Project the ACP
// selectors into Pi AI models, including Pi's explicit unavailable levels.
import { AcpJail } from "../acp-client/process.ts";
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS, ModelThinkingLevelSchema } from "@earendil-works/pi-ai/providers/model-schema";
import { compile } from "@earendil-works/pi-schema";
import { AcpClient, configOption, createAgyAcpConfig } from "../acp-client/client.ts";
import type { OwnerGate } from "../mcp-client/gate.ts";
import { object, type Fields } from "../rpc.ts";
import { ensureAcpIsolatedDirs } from "./isolation.ts";

export interface AcpDiscoveryOptions {
  connectionId: string;
  rootDir: string;
  gate: OwnerGate;
  binaryPath?: string;
  extraArgs?: readonly string[];
  provider?: string;
  contextWindow?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type AcpModelDescriptor = Model<"acp"> & {
  transport: "acp";
  supportedThinkingLevels: ModelThinkingLevel[];
  supportsStructuredOutput: true;
  variantModelIds: Partial<Record<ModelThinkingLevel, string>>;
};

const effort = compile(ModelThinkingLevelSchema);

function thinkingLevel(value: unknown) {
  return value === "none" ? "off" : effort.check(value) ? value : undefined;
}

function variantOf(id: string) {
  const separator = id.lastIndexOf("-");
  if (separator < 1) return;
  const level = thinkingLevel(id.slice(separator + 1));
  if (level) return { base: id.slice(0, separator), level };
}

function positive(...values: unknown[]) {
  return values.find((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0)!;
}

export function acpModelCatalog(info: Fields, defaults: Pick<AcpDiscoveryOptions,
  "connectionId" | "provider" | "contextWindow" | "maxTokens">): AcpModelDescriptor[] {
  const models = new Map<string, Fields>();
  const variants = new Map<string, AcpModelDescriptor["variantModelIds"]>();
  const selector = configOption(info, "model");
  const levels = new Set<ModelThinkingLevel>();
  for (const item of configOption(info, "thought_level")?.options ?? []) {
    const level = thinkingLevel(item.value);
    if (level) levels.add(level);
  }
  for (const item of selector?.options ?? []) {
    if (typeof item.value === "string" && item.value) models.set(item.value, item);
  }
  const reported = object(info.models) ? info.models : {};
  const available = new Map<string, Fields>();
  const families = new Map<string, string[]>();
  for (const item of Array.isArray(reported.availableModels) ? reported.availableModels : []) {
    if (!object(item) || typeof item.modelId !== "string" || !item.modelId) continue;
    available.set(item.modelId, item);
    const variant = variantOf(item.modelId);
    if (variant) {
      const ids = families.get(variant.base) ?? [];
      ids.push(item.modelId);
      families.set(variant.base, ids);
    }
  }
  // Some peers list the base after its variants or expose only sibling ids.
  for (const [id, item] of available) {
    const variant = variantOf(id);
    const siblings = variant && families.get(variant.base);
    if (!variant || models.has(id) || !siblings) {
      models.set(id, { ...item, ...models.get(id) });
      continue;
    }
    // Without a selectable base, retain a real wire id for calls that
    // leave effort unspecified. A lone suffix can be part of a model name.
    const base = models.has(variant.base) || available.has(variant.base) ? variant.base : siblings[0];
    if (!models.has(base)) models.set(base, available.get(base)!);
    if (base === id && siblings.length === 1 && !id.endsWith("-none")) continue;
    const group = variants.get(base) ?? {};
    if (!group[variant.level] || id.endsWith("-none")) group[variant.level] = id;
    variants.set(base, group);
  }
  const current = typeof reported.currentModelId === "string" ? reported.currentModelId : selector?.currentValue;
  const active = typeof current === "string" && !models.has(current) ? variantOf(current)?.base : current;
  const prompt = object(info.agentCapabilities) && info.agentCapabilities.promptCapabilities;
  const image = object(prompt) && prompt.image === true;
  const descriptors: AcpModelDescriptor[] = [];
  for (const [id, item] of models) {
    const variantModelIds = variants.get(id) ?? {};
    const variantLevels = MODEL_THINKING_LEVELS.filter(level => variantModelIds[level]);
    // The live effort selector describes only the current model when a
    // peer also supplies its per-model list.
    const supportedThinkingLevels: ModelThinkingLevel[] = variantLevels.length ? variantLevels :
      levels.size && (!available.size || active === id) ? [...levels] : ["off"];
    const sample = available.get(Object.values(variantModelIds)[0]);
    descriptors.push({
      id, name: typeof item.name === "string" && item.name ? item.name : id,
      provider: defaults.provider ?? defaults.connectionId, api: "acp", transport: "acp",
      input: image ? ["text", "image"] : ["text"], baseUrl: "", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      supportedThinkingLevels, variantModelIds, supportsStructuredOutput: true,
      reasoning: supportedThinkingLevels.some(level => level !== "off"),
      thinkingLevelMap: Object.fromEntries(MODEL_THINKING_LEVELS.map(level =>
        [level, supportedThinkingLevels.includes(level) ? level : null])),
      // Follow the host catalog's sizing defaults when the peer omits limits.
      contextWindow: positive(item.contextWindow, sample?.contextWindow, defaults.contextWindow, 128_000),
      maxTokens: positive(item.maxTokens, sample?.maxTokens, defaults.maxTokens, 4_096),
    });
  }
  return descriptors;
}

export async function discoverAcpModels(options: AcpDiscoveryOptions): Promise<AcpModelDescriptor[]> {
  const { rootDir, connectionId, gate, signal, binaryPath, extraArgs } = options;
  signal?.throwIfAborted();
  const isolatedDirs = await ensureAcpIsolatedDirs(rootDir, connectionId);
  const config = createAgyAcpConfig({ binaryPath, extraArgs, isolatedDirs });
  gate.require(config);
  const jail = await AcpJail.open(isolatedDirs.baseDir);
  let client: AcpClient | undefined;
  const cancel = () => { void client?.close(new DOMException("acp_cancelled", "AbortError")); };
  try {
    signal?.throwIfAborted();
    client = new AcpClient(config, gate, {}, { jail });
    signal?.addEventListener("abort", cancel, { once: true });
    const { agentCapabilities } = await client.initialize();
    const models = acpModelCatalog({ ...await client.newSession(), agentCapabilities }, options);
    if (!models.length) throw new Error("acp_catalog_empty");
    return models;
  } finally {
    signal?.removeEventListener("abort", cancel);
    try { await client?.close(); }
    finally { await jail.close(); }
  }
}
