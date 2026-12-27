// PLAN §§3,6 and CONTRACT §§4, 11.2. Older host seats prefixed connection IDs. Pi ModelRefs and
// the host registry now use the bare ID, including in browser-side lookups.
import type { Api, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { HostModelInfo } from "rp-harness/contracts";

// Review the catalog projection and provider dispatch on every Pi schema change.
export const MODEL_FIELD_EXHAUSTIVENESS: Record<keyof Model<Api>, true> = {
  id: true, name: true, api: true, provider: true, baseUrl: true, input: true,
  inputLimits: true, cost: true, headers: true, rank: true, label: true, type: true,
  reasoning: true, thinkingLevelMap: true, promptCache: true, contextWindow: true,
  maxTokens: true, estimate: true, samplingParams: true, samplingParamsByThinkingLevel: true, compat: true,
};

export function canonicalProvider(provider: string): string {
  return provider.replace(/^connection:/, "");
}

export function canonicalModel<T extends { provider: string }>(model: T): T {
  const provider = canonicalProvider(model.provider);
  return provider === model.provider ? model : { ...model, provider };
}

export function matchModel(models: readonly HostModelInfo[], provider?: string, modelId?: string) {
  if (!modelId) return;
  const key = provider && canonicalProvider(provider);
  let fallback: HostModelInfo | undefined;
  let ambiguous = false;
  for (const m of models) {
    if (m.modelId !== modelId) continue;
    if (canonicalProvider(m.provider) === key) return m;
    if (!key || (m.targetProvider && canonicalProvider(m.targetProvider) === key)) {
      if (fallback) ambiguous = true;
      fallback = m;
    }
  }
  if (!ambiguous) return fallback;
}

// Only mutate freshly materialized values. Never rewrite free text, keys,
// or unrelated provider fields in user data and historical provenance.
export function normalizeModelProviders(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  let changed = false;
  const model = "model" in value && value.model;
  if (model && typeof model === "object" && "provider" in model && typeof model.provider === "string"
      && model.provider.startsWith("connection:")) {
    model.provider = canonicalProvider(model.provider);
    changed = true;
  }
  for (const child of Object.values(value)) {
    if (normalizeModelProviders(child)) changed = true;
  }
  return changed;
}

export function isAcpModel(model: { api?: string; transport?: string }) {
  return model.api === "acp" || model.transport === "acp";
}

// Prefer the exact thought_level values returned by discovery. A host that
// serialized the catalog can instead supply the corresponding Pi level map.
export function acpThinkingLevels(model: Model<Api> & { transport?: string;
  supportedThinkingLevels?: readonly ModelThinkingLevel[]; efforts?: readonly ModelThinkingLevel[] }) {
  if (isAcpModel(model)) return model.supportedThinkingLevels ?? model.efforts;
}
