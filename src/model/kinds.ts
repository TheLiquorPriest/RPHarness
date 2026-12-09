// The providers a connection can name: every chat provider pi-ai has (`builtinProviders()`), in
// pi-ai's order and under pi-ai's names, then the two compatible servers of the user's own. What
// each takes is read from pi-ai: how a connection of it may sign its calls (a key where its own
// key setup is there, `auth.apiKey.login`; a sign-in where it has one, `auth.oauth`), the APIs its
// catalogue speaks, whether it has an address of its own, and the catalogue's address for each API.
// A connection names one by its id, and its calls go through pi-ai's provider of that id.
//
// What stays the layer's own here, each for what pi-ai has nothing for:
// - the two compatible kinds: pi-ai has no provider for a server of the user's own (pi's own app
//   builds one with `createProvider` from its models.json, as `builtInProviders` does here), and a
//   compatible server's model borrows its definition from the catalogue that lists it by name;
// - which sampling parameters reach a provider (`samplingTaken`): pi-ai knows no provider's sampling
//   fields (it passes `samplingParams` as given, on OpenAI's shapes alone). They are kept by API,
//   and by provider only where a provider takes other than its API's;
// - embeddings (`EMBEDDINGS`): pi-ai has no embedding call (embed.ts);
// - whether a connection may give an address of its own: a call refuses every redirect through the
//   layer's own fetch (call.ts), so a provider whose API's client takes no fetch of its caller's
//   (`NO_FETCH`: Bedrock's, on the AWS SDK's own handler) goes to its catalogue's addresses alone.

import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ConnectionAuth, SignInProvider } from "../contract";

export function isSignInProvider(value: unknown): value is SignInProvider {
  return value === "anthropic" || value === "openai";
}

/** Sampling parameters by their usual names, as a chat application's preset sets them; each one left out is the connection's own. */
export interface Sampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
  seed?: number;
  stop?: string[];
}

export type SamplingName = keyof Sampling;

/** How a provider's embeddings are asked for: on OpenAI's shape (an `input` list, a `data` list of vectors back) at `path` under its address, or on Google's batch call. */
export type EmbeddingWire = { shape: "openai"; path: string } | { shape: "google" };

export interface ProviderKind {
  id: string;
  /** Its name, as the pages show it: pi-ai's provider's, or the product's for a compatible server. */
  name: string;
  /** How a connection of it may sign its calls, the first the one a new connection takes. */
  auth: readonly ConnectionAuth[];
  /** The APIs its catalogue speaks, the one most of its models speak first: a model the catalogue doesn't list is called with the connection's own, else that one. For a compatible server, those a connection may choose from, the first its default. */
  apis: readonly Api[];
  /** A connection of it must give its address: a compatible server, or a provider with none of its own (Azure). */
  needsBaseUrl: boolean;
  /** A connection of it may give an address in place of the provider's own (a proxy): its calls can be kept from following a redirect. */
  takesAddress: boolean;
  /** A compatible server of the user's own, with the catalogue its model is looked up in, for how it reasons, what it takes in and its limits: a proxy serves another provider's models under their own names. */
  compatible?: { borrows: string };
  /** How its embeddings are asked for, where it offers them; absent: it offers none. */
  embeddings?: EmbeddingWire;
}

export const SAMPLING_NAMES: readonly SamplingName[] = ["temperature", "top_p", "top_k", "min_p", "frequency_penalty", "presence_penalty", "repetition_penalty", "seed", "stop"];

/**
 * The sampling parameters each API takes, by the fields it has for them: any other is left out of
 * the call, never sent to fail it. Anthropic's has no penalties or seed; OpenAI's Responses API (and
 * Azure's and Codex's on its shape) takes temperature and top_p alone; chat completions take
 * OpenAI's own fields; Google's two take no penalties, which Gemini refuses on some of its models;
 * Bedrock's inference settings have temperature, top P and stop sequences; Radius's API carries a
 * temperature alone. An API not named here is given a temperature alone, which pi-ai passes itself.
 */
const BY_API: Readonly<Record<string, readonly SamplingName[]>> = {
  "anthropic-messages": ["temperature", "top_p", "top_k", "stop"],
  "openai-responses": ["temperature", "top_p"],
  "azure-openai-responses": ["temperature", "top_p"],
  "openai-codex-responses": ["temperature", "top_p"],
  "openai-completions": ["temperature", "top_p", "frequency_penalty", "presence_penalty", "seed", "stop"],
  "google-generative-ai": ["temperature", "top_p", "top_k", "seed", "stop"],
  "google-vertex": ["temperature", "top_p", "top_k", "seed", "stop"],
  "mistral-conversations": ["temperature", "top_p", "frequency_penalty", "presence_penalty", "seed", "stop"],
  "bedrock-converse-stream": ["temperature", "top_p", "stop"],
  "pi-messages": ["temperature"],
};

/** The providers that take other sampling parameters than their API's: OpenRouter passes all of them on to the model it routes to; DeepSeek takes no seed. A compatible server takes them all, as a chat application's custom connection sends them. */
const BY_PROVIDER: Readonly<Record<string, readonly SamplingName[]>> = {
  openrouter: SAMPLING_NAMES,
  deepseek: ["temperature", "top_p", "frequency_penalty", "presence_penalty", "stop"],
  "openai-compatible": SAMPLING_NAMES,
  "anthropic-compatible": SAMPLING_NAMES,
};

/** The sampling parameters a call of `kind` on `api` takes. */
export function samplingTaken(kind: ProviderKind, api: Api): readonly SamplingName[] {
  if (Object.hasOwn(BY_PROVIDER, kind.id)) return BY_PROVIDER[kind.id] ?? SAMPLING_NAMES;
  return (Object.hasOwn(BY_API, api) ? BY_API[api] : undefined) ?? ["temperature"];
}

/** The providers that make embeddings, and how (embed.ts). */
const EMBEDDINGS: Readonly<Record<string, EmbeddingWire>> = {
  openai: { shape: "openai", path: "/embeddings" },
  google: { shape: "google" },
  mistral: { shape: "openai", path: "/v1/embeddings" },
  "openai-compatible": { shape: "openai", path: "/embeddings" },
};

/** The APIs whose client takes no fetch of its caller's: the AWS SDK's own handler sends Bedrock's calls. */
const NO_FETCH: Readonly<Record<string, true>> = { "bedrock-converse-stream": true };

/** A compatible server's key, as the connection gives it; one that asks for none is still configured, so the call goes out keyless. */
function compatibleAuth(name: string): Provider["auth"] {
  return { apiKey: { name, resolve: async ({ credential }) => ({ auth: credential?.key ? { apiKey: credential.key } : {} }) } };
}

/** The two compatible servers' providers: no models of their own (each call names its model and address). */
function compatibleProviders(): Provider[] {
  return [
    createProvider({ id: "openai-compatible", name: "OpenAI-compatible", auth: compatibleAuth("OpenAI-compatible key"), models: [], api: { "openai-completions": openAICompletionsApi(), "openai-responses": openAIResponsesApi() } }),
    createProvider({ id: "anthropic-compatible", name: "Anthropic-compatible", auth: compatibleAuth("Anthropic-compatible key"), models: [], api: anthropicMessagesApi() }),
  ];
}

/** The compatible kinds, the product's own. */
const COMPATIBLE: readonly ProviderKind[] = [
  { id: "openai-compatible", name: "OpenAI-compatible", auth: ["key", "none"], apis: ["openai-completions", "openai-responses"], needsBaseUrl: true, takesAddress: true, compatible: { borrows: "openai" }, embeddings: EMBEDDINGS["openai-compatible"] },
  { id: "anthropic-compatible", name: "Anthropic-compatible", auth: ["key", "none"], apis: ["anthropic-messages"], needsBaseUrl: true, takesAddress: true, compatible: { borrows: "anthropic" } },
];

/** A pi-ai provider's chat catalogue, read as `Models` reads it: one that throws has none. */
function catalogueOf(provider: Provider): readonly Model<Api>[] {
  try {
    return provider.getModels();
  } catch {
    return [];
  }
}

/** The APIs a catalogue speaks, the one most of its models speak first (the first met among those as many). */
function apisOf(models: readonly Model<Api>[]): Api[] {
  const counts = new Map<Api, number>();
  for (const m of models) counts.set(m.api, (counts.get(m.api) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([api]) => api);
}

/** A pi-ai provider as a kind a connection may name; none for one with no chat model to call and no catalogue it fetches (a provider of classifiers alone). */
function kindOfProvider(provider: Provider): ProviderKind | undefined {
  const models = catalogueOf(provider);
  if (models.length === 0 && provider.refreshModels === undefined) return undefined;
  const apis = apisOf(models);
  const auth: ConnectionAuth[] = [...(provider.auth.apiKey?.login !== undefined ? ["key" as const] : []), ...(provider.auth.oauth !== undefined ? ["signin" as const] : [])];
  if (auth.length === 0) return undefined;
  const embeddings = Object.hasOwn(EMBEDDINGS, provider.id) ? EMBEDDINGS[provider.id] : undefined;
  return {
    id: provider.id,
    name: provider.name,
    auth,
    apis,
    needsBaseUrl: provider.baseUrl === undefined && models.length > 0 && models.every((m) => m.baseUrl === ""),
    takesAddress: !apis.some((api) => Object.hasOwn(NO_FETCH, api)),
    ...(embeddings !== undefined ? { embeddings } : {}),
  };
}

let made: { providers: Provider[]; kinds: ProviderKind[] } | undefined;

/** pi-ai's providers and the kinds made of them, made once for the process: their catalogues are pi-ai's as pinned. */
function table(): { providers: Provider[]; kinds: ProviderKind[] } {
  if (made !== undefined) return made;
  const providers = builtinProviders();
  const kinds = providers.flatMap((p) => kindOfProvider(p) ?? []);
  made = { providers, kinds: [...kinds, ...COMPATIBLE] };
  return made;
}

/** Every kind a connection may name, in the order the pages list them: pi-ai's, then the compatible servers. */
export function kinds(): readonly ProviderKind[] {
  return table().kinds;
}

export function kindOf(id: string): ProviderKind | undefined {
  return table().kinds.find((k) => k.id === id);
}

/**
 * The providers each user's models are given: every one pi-ai has, made afresh for him (a provider
 * keeps a catalogue it refreshes as its own state), and the compatible servers'.
 */
export function builtInProviders(): Provider[] {
  return [...builtinProviders(), ...compatibleProviders()];
}

/**
 * The address a model of `provider` that its catalogue doesn't list is called at, on `api`: the
 * provider's own, else the one its catalogue gives its models of that API (Cloudflare's gateway
 * has one for each), else none.
 */
export function addressFor(provider: Provider | undefined, api: Api): string {
  if (provider === undefined) return "";
  if (provider.baseUrl !== undefined) return provider.baseUrl;
  return catalogueOf(provider).find((m) => m.api === api)?.baseUrl ?? "";
}

/**
 * A model nobody's catalogue lists: it may reason, it is not known to take pictures, and its limits
 * are unknown, which pi-ai reads as 0 and fits nothing to. The layer puts in what the connection
 * reported or the user entered, where there is either (limits.ts). Its reasoning stays possible: an
 * agent's effort is its definition's, sent as asked, and a server that has none answers without it.
 */
export function unlistedModel(id: string, api: Api, provider: string, baseUrl: string): Model<Api> {
  return { id, name: id, api, provider, baseUrl, reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 0, maxTokens: 0 };
}
