// CONTRACT §11.2. The external peer owns its catalog. Project the ACP
// selectors into Pi AI models, including Pi's explicit unavailable levels.
import { AcpJail } from "../acp-client/process.ts";
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS, ModelThinkingLevelSchema } from "@earendil-works/pi-ai/providers/model-schema";
import { compile } from "@earendil-works/pi-schema";
import { AcpClient, createAgyAcpConfig } from "../acp-client/client.ts";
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

function options(info: Fields, category: string) {
  if (!Array.isArray(info.configOptions)) return [];
  const config = info.configOptions.filter(object).find(item => item.id === category || item.category === category);
  if (!Array.isArray(config?.options)) return [];
  return config.options.filter(object).flatMap(option =>
    Array.isArray(option.options) ? option.options.filter(object) : [option]);
}

function positive(...values: unknown[]) {
  return values.find((value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0)!;
}

export function acpModelCatalog(info: Fields, defaults: Pick<AcpDiscoveryOptions,
  "connectionId" | "provider" | "contextWindow" | "maxTokens">): AcpModelDescriptor[] {
  const models = new Map<string, Fields>();
  const variants = new Map<string, AcpModelDescriptor["variantModelIds"]>();
  const levels = [...new Set(options(info, "thought_level").map(item => item.value).filter(effort.check))];
  for (const item of options(info, "model")) {
    if (typeof item.value === "string" && item.value) models.set(item.value, item);
  }
  const available = object(info.models) && Array.isArray(info.models.availableModels)
    ? info.models.availableModels.filter(object) : [];
  for (const item of available) {
    const id = item.modelId;
    if (typeof id !== "string" || !id) continue;
    const base = id.slice(0, id.lastIndexOf("-"));
    const level = id.slice(id.lastIndexOf("-") + 1);
    if (!models.has(id) && models.has(base) && effort.check(level)) {
      const group = variants.get(base) ?? {};
      group[level] = id;
      variants.set(base, group);
    } else models.set(id, { ...item, ...models.get(id) });
  }
  const descriptors: AcpModelDescriptor[] = [];
  for (const [id, item] of models) {
    const variantModelIds = variants.get(id) ?? {};
    const variantLevels = MODEL_THINKING_LEVELS.filter(level => variantModelIds[level]);
    const supportedThinkingLevels = variantLevels.length ? variantLevels : levels.length ? [...levels] : ["off" as const];
    const sample = available.find(model => Object.values(variantModelIds).includes(String(model.modelId)));
    descriptors.push({
      id, name: typeof item.name === "string" && item.name ? item.name : id,
      provider: defaults.provider ?? defaults.connectionId, api: "acp", transport: "acp",
      input: ["text"], baseUrl: "", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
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
    await client.initialize();
    const models = acpModelCatalog(await client.newSession(), options);
    if (!models.length) throw new Error("acp_catalog_empty");
    return models;
  } finally {
    signal?.removeEventListener("abort", cancel);
    try { await client?.close(); }
    finally { await jail.close(); }
  }
}
