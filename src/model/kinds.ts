// The providers a connection can name: every chat provider pi-ai has (`builtinProviders()`) and every
// provider of classifiers alone, which writes nothing and answers rules' questions (`writes`), in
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

import type { Api, ApiKeyCredential, AuthPrompt, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider } from "@earendil-works/pi-ai/models";
import { setProviderEnvFallback } from "@earendil-works/pi-ai/utils/provider-env";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ConnectionAuth, ModelChoice, ProviderOffer } from "../contract";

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
  /** Its catalogue's address where it names values a connection's settings fill (`{CLOUDFLARE_ACCOUNT_ID}`), cut after the last of them (`settingsAddress`). */
  addressTemplate?: string;
  /** It writes: its catalogue lists chat models, or it fetches one. One that does not is a provider of classifiers alone: a connection of it answers rules' questions and no agent. */
  writes: boolean;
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

/**
 * The providers that take other sampling parameters than an API's, on that API alone: OpenRouter
 * passes all of them on to the model it routes to on its chat completions; DeepSeek takes no seed. An
 * OpenAI-compatible server takes them all on either of its APIs, as a chat application's custom
 * connection sends them (pi-ai's `samplingParams` puts each in the request as it is named). On any
 * other API of theirs, the API's own list holds: an Anthropic-compatible server takes its API's four.
 */
const BY_PROVIDER: Readonly<Record<string, Readonly<Record<string, readonly SamplingName[]>>>> = {
  openrouter: { "openai-completions": SAMPLING_NAMES },
  deepseek: { "openai-completions": ["temperature", "top_p", "frequency_penalty", "presence_penalty", "stop"] },
  "openai-compatible": { "openai-completions": SAMPLING_NAMES, "openai-responses": SAMPLING_NAMES },
};

/** The sampling parameters a call of `kind` on `api` takes: each is placed in its request. */
export function samplingTaken(kind: ProviderKind, api: Api): readonly SamplingName[] {
  const own = Object.hasOwn(BY_PROVIDER, kind.id) ? BY_PROVIDER[kind.id] : undefined;
  if (own !== undefined && Object.hasOwn(own, api)) return own[api] ?? SAMPLING_NAMES;
  return (Object.hasOwn(BY_API, api) ? BY_API[api] : undefined) ?? ["temperature"];
}

/** The providers that make embeddings, and how (embed.ts). */
const EMBEDDINGS: Readonly<Record<string, EmbeddingWire>> = {
  openai: { shape: "openai", path: "/embeddings" },
  google: { shape: "google" },
  mistral: { shape: "openai", path: "/v1/embeddings" },
  "openai-compatible": { shape: "openai", path: "/embeddings" },
};

/** Well-known embedding models by provider id, for pickers when offline or when a provider's `/models` omits them (pi-ai has no embedding catalog). */
const EMBEDDING_DEFAULTS: Readonly<Record<string, readonly ModelChoice[]>> = {
  openai: [
    { id: "text-embedding-3-large", name: "Text Embedding 3 Large" },
    { id: "text-embedding-3-small", name: "Text Embedding 3 Small" },
    { id: "text-embedding-ada-002", name: "Text Embedding Ada 002" },
  ],
  openrouter: [
    { id: "openai/text-embedding-3-large", name: "OpenAI: Text Embedding 3 Large" },
    { id: "openai/text-embedding-3-small", name: "OpenAI: Text Embedding 3 Small" },
    { id: "openai/text-embedding-ada-002", name: "OpenAI: Text Embedding Ada 002" },
  ],
  google: [
    { id: "gemini-embedding-001", name: "Gemini Embedding 001" },
    { id: "text-embedding-004", name: "Text Embedding 004" },
  ],
  mistral: [
    { id: "mistral-embed", name: "Mistral Embed" },
  ],
  voyage: [
    { id: "voyage-3-large", name: "Voyage 3 Large" },
    { id: "voyage-3", name: "Voyage 3" },
    { id: "voyage-3-lite", name: "Voyage 3 Lite" },
  ],
};

/** Well-known embedding models for a provider id; empty where none are known. */
export function embeddingDefaultsOf(providerId: string): readonly ModelChoice[] {
  return Object.hasOwn(EMBEDDING_DEFAULTS, providerId) ? (EMBEDDING_DEFAULTS[providerId] ?? []) : [];
}

/** The APIs whose client takes no fetch of its caller's: the AWS SDK's own handler sends Bedrock's calls. */
export const NO_FETCH: Readonly<Record<string, true>> = { "bedrock-converse-stream": true };

/** The APIs with a switch for one tool call per answer (call.ts sets it): Anthropic's, OpenAI's three shapes and Mistral's. Google's, Bedrock's and Radius's have none. */
const SERIAL_SWITCH: Readonly<Record<string, true>> = { "anthropic-messages": true, "openai-completions": true, "openai-responses": true, "azure-openai-responses": true, "openai-codex-responses": true, "mistral-conversations": true };

/** Whether a connection of `kind` can be held to one tool call per answer: the API of its own model, where its provider's catalogue lists it, else the one it names, else its kind's first, has a switch for it. */
export function holdsSerial(kind: ProviderKind, api: string | undefined, model: string | undefined): boolean {
  const listed = model === undefined || kind.compatible !== undefined ? undefined : table().providers.find((p) => p.id === kind.id)?.getModels().find((m) => m.id === model)?.api;
  const spoken = listed ?? api ?? kind.apis[0];
  return spoken !== undefined && Object.hasOwn(SERIAL_SWITCH, spoken);
}

/** Whether `api` is OpenAI's Responses API, as OpenAI, Azure or Codex serves it: its reasoning models take no temperature or top_p. */
export function speaksResponses(api: string): boolean {
  return api === "openai-responses" || api === "azure-openai-responses" || api === "openai-codex-responses";
}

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
  { id: "openai-compatible", name: "OpenAI-compatible", auth: ["key", "none"], apis: ["openai-completions", "openai-responses"], needsBaseUrl: true, takesAddress: true, writes: true, compatible: { borrows: "openai" }, embeddings: EMBEDDINGS["openai-compatible"] },
  { id: "anthropic-compatible", name: "Anthropic-compatible", auth: ["key", "none"], apis: ["anthropic-messages"], needsBaseUrl: true, takesAddress: true, writes: true, compatible: { borrows: "anthropic" } },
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

/** Whether a pi-ai provider classifies: it has a classifier, and its catalogue lists classifier models. */
function classifiesAlone(provider: Provider): boolean {
  try {
    return provider.classify !== undefined && (provider.getAllModels?.() ?? []).some((m) => m.type === "classifier");
  } catch {
    return false;
  }
}

/** A pi-ai provider as a kind a connection may name: one with chat models to call or a catalogue it fetches, or a provider of classifiers alone (4.94), which writes nothing; none for any other. */
function kindOfProvider(provider: Provider): ProviderKind | undefined {
  const models = catalogueOf(provider);
  const writes = models.length > 0 || provider.refreshModels !== undefined;
  if (!writes && !classifiesAlone(provider)) return undefined;
  const apis = apisOf(models);
  const auth: ConnectionAuth[] = [...(provider.auth.apiKey?.login !== undefined ? ["key" as const] : []), ...(provider.auth.oauth !== undefined ? ["signin" as const] : [])];
  if (auth.length === 0) return undefined;
  // An address of its catalogue's that names values a connection fills (Cloudflare's account and gateway), cut after the last of them.
  const named = models.find((m) => m.baseUrl.includes("{"))?.baseUrl;
  const template = named === undefined ? undefined : named.slice(0, named.lastIndexOf("}") + 1);
  const embeddings = Object.hasOwn(EMBEDDINGS, provider.id) ? EMBEDDINGS[provider.id] : undefined;
  return {
    id: provider.id,
    name: provider.name,
    auth,
    apis,
    needsBaseUrl: provider.baseUrl === undefined && models.length > 0 && models.every((m) => m.baseUrl === ""),
    takesAddress: !apis.some((api) => Object.hasOwn(NO_FETCH, api)),
    writes,
    ...(embeddings !== undefined ? { embeddings } : {}),
    ...(template !== undefined ? { addressTemplate: template } : {}),
  };
}

let made: { providers: Provider[]; kinds: ProviderKind[] } | undefined;

/** pi-ai's providers and the kinds made of them, made once for the process: their catalogues are pi-ai's as pinned. */
function table(): { providers: Provider[]; kinds: ProviderKind[] } {
  if (made !== undefined) return made;
  setProviderEnvFallback(false);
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
 * The address a connection of `provider` goes to where its catalogue's address names values the
 * connection's settings fill: that address with them filled. Undefined where it names none, or one
 * the settings leave unfilled. A key's place is this address (book.ts), so a key given for one
 * account's gateway goes to no other's until the owner's switch is on there.
 */
export function settingsAddress(provider: string, settings: Readonly<Record<string, string>> | undefined): string | undefined {
  const template = kindOf(provider)?.addressTemplate;
  if (template === undefined || settings === undefined) return undefined;
  let unfilled = false;
  const filled = template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const value = Object.hasOwn(settings, name) ? settings[name] : undefined;
    if (value === undefined || value === "") unfilled = true;
    return encodeURIComponent(value ?? "");
  });
  return unfilled ? undefined : filled;
}

/** A value a kind asks beside its key, by the name pi-ai keeps it under. */
export interface KindSetting {
  name: string;
}

/** How a connection of a kind signs with a key: what its provider's own key setup asks beside the key. */
export interface KeyWay {
  settings: readonly KindSetting[];
}

/** The layer's words for each value a provider asks beside its key, by the name pi-ai keeps it under (`ProviderSetting`). */
export const SETTING_WORDS: Readonly<Record<string, { label: string; about: string }>> = {
  CLOUDFLARE_ACCOUNT_ID: { label: "Cloudflare account ID", about: "The ID of your Cloudflare account, as its dashboard shows it. It becomes part of the address your requests go to." },
  CLOUDFLARE_GATEWAY_ID: { label: "AI Gateway ID", about: "The name of your gateway, as Cloudflare's AI Gateway page lists it. It becomes part of the address your requests go to." },
};

/** A value's words, its name where the layer has none. */
export function settingWordsOf(name: string): { label: string; about?: string } {
  return Object.hasOwn(SETTING_WORDS, name) ? (SETTING_WORDS[name] ?? { label: name }) : { label: name };
}

/** What the reading of a key setup gives each prompt: a mark that says which prompt it was. */
const MARK = "\u0000rph-setup-";

/** Ends a reading at a choice, so that each of its ways is read on its own. */
class Branch extends Error {
  constructor(readonly ways: readonly string[]) {
    super("a choice");
  }
}

/**
 * Reads what a provider's own key setup (`auth.apiKey.login`, pi-ai's only statement of what a key
 * of it needs) asks, without asking anybody and without storing anything: each prompt is answered
 * with a mark, a choice is read once for each of its ways, and the credential each way returns says
 * by its marks which prompt gave the key and which gave which value of its `env`. A way that ends
 * with a key, one secret asked and every other answer one of its values, is a way a connection may
 * sign; one that ends with none leaves the call to credentials of the machine's and is not offered,
 * nor is one that asks a second secret. Every such setup of pi-ai's makes no request (held by a test,
 * which reads each afresh by `keySetupOf`).
 */
async function readKeyWays(login: NonNullable<NonNullable<Provider["auth"]["apiKey"]>["login"]>): Promise<KeyWay[]> {
  const ways: KeyWay[] = [];
  const read = async (chosen: readonly string[]): Promise<void> => {
    const asked: { secret: boolean; mark: string }[] = [];
    let choices = 0;
    const interaction = {
      signal: new AbortController().signal,
      async prompt(p: AuthPrompt): Promise<string> {
        if (p.type === "select") {
          const at = choices;
          choices += 1;
          const way = chosen[at];
          if (way !== undefined) return way;
          throw new Branch(p.options.map((o) => o.id));
        }
        const mark = `${MARK}${asked.length}`;
        asked.push({ secret: p.type === "secret", mark });
        return mark;
      },
      notify(): void {},
    };
    let credential: ApiKeyCredential;
    try {
      credential = await login(interaction);
    } catch (error) {
      if (error instanceof Branch) for (const way of error.ways) await read([...chosen, way]);
      return;
    }
    const secrets = asked.filter((a) => a.secret);
    if (secrets.length !== 1 || credential.key !== secrets[0]?.mark) return;
    const env = credential.env ?? {};
    const settings: KindSetting[] = [];
    for (const a of asked) {
      if (a.secret) continue;
      const name = Object.keys(env).find((key) => env[key] === a.mark);
      if (name === undefined) return;
      settings.push({ name });
    }
    ways.push({ settings });
  };
  await read([]);
  return ways;
}

/**
 * How a connection of `provider` signs with a key, read afresh from its own key setup; undefined
 * where it has no way that ends with a key.
 */
export async function keySetupOf(provider: Provider): Promise<KeyWay | undefined> {
  const login = provider.auth.apiKey?.login;
  return login === undefined ? undefined : (await readKeyWays(login))[0];
}

const keyWays = new Map<string, Promise<KeyWay | undefined>>();
/** The ways read so far, by kind, once each has ended. */
const keyWaysRead = new Map<string, KeyWay | undefined>();

/**
 * How a connection of `kind` signs with a key, read from its provider's own key setup once for the
 * process; undefined where it has no way that ends with a key. A compatible server's key is given
 * as it is, with nothing beside it.
 */
export function keyWayOf(kind: ProviderKind): Promise<KeyWay | undefined> {
  if (kind.compatible !== undefined) return Promise.resolve({ settings: [] });
  const known = keyWays.get(kind.id);
  if (known !== undefined) return known;
  const provider = table().providers.find((p) => p.id === kind.id);
  const way = (provider === undefined ? Promise.resolve(undefined) : keySetupOf(provider)).then((read) => {
    keyWaysRead.set(kind.id, read);
    return read;
  });
  keyWays.set(kind.id, way);
  return way;
}

/** Reads every kind's key way, so that `settingsAsked` answers for each from then on. */
export async function readEveryKeyWay(): Promise<void> {
  await Promise.all(kinds().map(keyWayOf));
}

/** The names `kind`'s key way asks beside the key, where it has been read (`readEveryKeyWay`); undefined before. */
export function settingsAsked(kind: ProviderKind): readonly string[] | undefined {
  if (kind.compatible !== undefined) return [];
  if (!keyWaysRead.has(kind.id)) return undefined;
  return (keyWaysRead.get(kind.id)?.settings ?? []).map((s) => s.name);
}

/**
 * The names of the settings a connection of `provider` gives that its key setup asks and its
 * address does not hold. Where its address is its kind's own with them filled (`settingsAddress`,
 * `filled`), those the address names are held by it; where the connection gives its own address,
 * none is. They are handed to its provider beside the key, so they are a part of the key's place too
 * (`placeOf`). Before its key way is read, every setting its address does not hold is counted.
 */
export function askedBeside(provider: string, settings: Readonly<Record<string, string>> | undefined, filled: boolean): string[] {
  const kind = kindOf(provider);
  if (kind === undefined || settings === undefined) return [];
  const inAddress = new Set(filled ? [...(kind.addressTemplate ?? "").matchAll(/\{([^}]+)\}/g)].map((m) => m[1]) : []);
  const asked = settingsAsked(kind);
  return Object.keys(settings).filter((name) => !inAddress.has(name) && (asked === undefined || asked.includes(name)));
}

/** What the Connections page is told of a kind (`ProviderOffer`): a key offered only where its setup has a way that ends with one, and what that way asks beside it. Whether it draws or classifies is the user's pi-ai's to say (draw.ts `kindDraws`, classify.ts `kindClassifies`), which the layer adds. */
export async function offerOf(kind: ProviderKind): Promise<Omit<ProviderOffer, "draws" | "classifies">> {
  const way = kind.auth.includes("key") ? await keyWayOf(kind) : undefined;
  return {
    id: kind.id,
    name: kind.name,
    auth: kind.auth.filter((a) => a !== "key" || way !== undefined),
    apis: [...kind.apis],
    needsBaseUrl: kind.needsBaseUrl,
    embeds: kind.embeddings !== undefined,
    writes: kind.writes,
    settings: (way?.settings ?? []).map((s) => ({ name: s.name, ...settingWordsOf(s.name) })),
  };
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
