// RPH's model layer (STANDALONE-PLAN §13.2): every model call an agent makes, and every request
// passed through, goes straight to its provider through pi-ai, on the user's own connections. Each
// user's connections, keys and sign-ins are his alone (READINGS R-52): the layer keeps a desk for each
// user it acts for (his documents read and kept through the host by his scope, pi-ai's models over
// his sign-ins, his sign-in flows), and every way in names the user. `createModelLayer` gives:
//
// - for each agent, the model its loop runs on, the level it thinks at and the stream function
//   it calls its model through (`agentModel`, whose choice names the user the agent acts for); each
//   call is shaped from the agent's connection as it stands at the time of the call;
// - the host's way in (the contract's `ModelsApi`): the connections as the Connections page keeps
//   them, the kinds it offers (pi-ai's providers, kinds.ts), a connection's test call and its
//   models, each model's limits, the sign-ins pi-ai has (signin.ts), requests passed through, the
//   vectors of texts for a host's search by meaning (embed.ts), and pictures drawn on the
//   connection for pictures (draw.ts), each for the user it names;
// - the end of an agent session's prompt cache (`ended`), the user's session alone;
// - a turn's start (`turnStarting`): the user's connections are read again through the host, so that
//   a hand edit made since holds from the turn's first call.
//
// What the layer is handed (`ModelLayerDeps`) is everything it reaches the world through: where the
// host keeps each user's connections and their secrets, the host's switches (a connection's key and
// headers' values given for another place than it goes to wait on them, book.ts), the clock, ids,
// timers, `fetch`, the log, the environment it takes the SDKs' own settings out of, its settings
// (`calls.*`: its waits, its sizes, its retries and the prompt cache's retention) and its texts
// (texts.ts: the sign-in line, the mark of a system message sent in place, a connection's test, a
// tool answer with no text), each read as it is used so a change holds from the next call. What has
// no chat in view (a connection's test, its list of models, a sign-in, a request passed through)
// reads them at the levels every chat shares; an agent's call reads them at its chat's levels. A desk
// is kept only for a user the host answered for: one whose documents the host refused leaves none.

import type { Api, AuthResult, Model, Models, Provider } from "@earendil-works/pi-ai";
import { cleanupSessionResources, getPromptCacheTtlMs, normalizeContext } from "@earendil-works/pi-ai";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { outsideRuns } from "../loop/telemetry";
import { guardedLive } from "../loop/telemetry-guard";
import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";
import { createModels } from "@earendil-works/pi-ai/models";
import { setProviderEnvFallback } from "@earendil-works/pi-ai/utils/provider-env";
import type { ConnectionAuth, ConnectionTest, ConnectionView, DrawAsk, Drawn, Effort, JsonObject, JsonValue, ModelChoice, ModelPreviewAsk, ModelsApi, ModelsPort, Scope, SignInApi, Switchable, SwitchesPort, Usage, UserScope } from "../contract";
import type { ModelSettings } from "../harness/settings";
import { MODELS } from "../harness/settings/models";
import { promptMessages } from "../harness/prompt";
import type { Connection } from "./book";
import { Book, addressOf, providerIdOf, withoutValues } from "./book";
import type { CallDeps, CallShape } from "./call";
import { agentShapeOf, onConnection, sessionKey, shapeOf, streamFunction, termsOf } from "./call";
import { type ConnectionProvider, type Listed, NOWHERE, connectionProvider, supportsDeferred } from "./provider";
import { unmadeIn } from "./unmade";
import { embed } from "./embed";
import { type DrawCall, draw, kindDraws } from "./draw";
import { classifierCannot, classify, classifyWhole, kindClassifies } from "./classify";
import { supportedEfforts } from "./effort";
import { isRecord } from "../contract/json";
import { type ProviderKind, builtInProviders, embeddingDefaultsOf, kindOf, kinds, offerOf, settingsAddress } from "./kinds";
import { own } from "./json";
import { carriedModel } from "./carried";
import { limitsOf, reportedOf } from "./limits";
import { Warmer } from "./warm";
import { passRequest } from "./pass";
import { QuotaCooldowns } from "./cooldown";
import { Refusals } from "./refusals";
import { Throttles } from "./throttle";
import { createSignIn } from "./signin";
import type { ModelSource, NextModel, UserChoice } from "./source";
import type { Ratios } from "./ratio";
import { promptTokens } from "./tokens";
import type { ModelTexts } from "./texts";
import { REDIRECT_REFUSED, REDIRECT_WORDS, durationWords, errorWords, failureWords, redact, settingWords } from "./words";

export type { AgentChoice, AgentModel, CacheSetting, CacheShape, LayerEvent, LayerOptions, ModelEffort, ModelSource, UserChoice } from "./source";
export { callUsage, estimateOf, messageText, promptTokens, requestTokens, tokensOf } from "./tokens";
export type { CallUsage, ProviderCount, UsageEstimate, UsageField } from "./tokens";
export { inPlace, keepsSystemInPlace } from "./transcript";
export { limitsOf } from "./limits";
export { connectionNamed } from "./runs-on";
export { sessionKey } from "./call";
export { supportsDeferred } from "./provider";
export { modelTexts, type ModelTexts } from "./texts";

export interface ModelLayerDeps {
  /** Where the host keeps each user's connections and their secrets. */
  store: ModelsPort;
  now(): number;
  /** A new id: a connection's, a sign-in flow's. */
  id(): string;
  /** A new random UUID: this installation's id for OpenAI's sign-in, made once and kept. */
  uuid(): string;
  log(text: string, fields?: Record<string, JsonValue>): void;
  /** The layer's log at warn: what the user set that a call does not do. */
  warn(text: string, fields?: Record<string, JsonValue>): void;
  /** How HTTP goes out: a provider's calls, where pi-ai's client for its API takes it, and a server's list of models. */
  fetch: typeof globalThis.fetch;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** The name the app goes by where a sign-in shows one (OpenAI's page). */
  appName: string;
  /** pi-ai providers that stand in for the built-in ones of the same id: tests give pi-ai's faux provider. */
  providers?: readonly Provider[];
  /** The process's environment, `process.env` when not given: what the SDKs under pi-ai would read in it for themselves (`STEERING`) is taken out as the layer is made, and again as each call and each sign-in begins. */
  env?: Record<string, string | undefined>;
  /**
   * The layer's settings (`calls.*`) at a scope's levels, read as each is used: an agent's call reads
   * them at its chat's levels, and what has no chat in view with a scope that names only the user.
   */
  settings(scope: Scope | UserScope): Promise<ModelSettings>;
  /** The layer's texts at a scope's levels, read as each is used, at the same levels as its settings. A request passed through goes with no mark on a system message in its place. */
  texts(scope: Scope | UserScope): Promise<ModelTexts>;
  /** The host's switches: without them, a key or a header's value that waits (book.ts) is sent nowhere. */
  switches?: SwitchesPort;
  /** The ratio each of a user's connections' own reports show (`ratio.ts`), which `count` counts at; none: every count is at `tokens.charsPerToken`. */
  ratios?: Ratios;
  /** Told of what each request for a user's vectors spent, for his day's record (`UsageApi.day(user, "embeddings")`). */
  embedded?(user: string, usage: Usage): void;
  /** The host's own telemetry, which a call made for no run (a request passed through, a connection's test) is observed on; none: such a call is observed nowhere. */
  telemetry?: TelemetryContext;
}

export interface ModelLayer extends ModelSource {
  /** The host's way to the layer. */
  api: ModelsApi;
  /**
   * The level an agent of `choice` is sent: the effort it is set to, fitted to the levels its model
   * has (the nearest it has where it has none so high); null where the provider's own default stands,
   * or the choice's connection cannot be used.
   */
  sentEffort(choice: UserChoice): Promise<Effort | null>;
  /** One of the user's agent sessions ended: what pi-ai keeps for its prompt cache (Anthropic's message threads) under that session of his is let go, and no other user's. */
  ended(user: string, sessionId: string): void;
  /**
   * A turn of `user`'s starts: his connections are read again through the host (book.ts), so that a
   * hand edit made since holds from this turn's first call. Resolves with what that read had to say,
   * in words, each also in the log once: a document that can't be read (the connections read before
   * it stay in use), a saved connection left out, a connection whose key or headers' values wait to
   * be switched on at the place it now goes to. Never rejects.
   */
  turnStarting(user: string): Promise<readonly string[]>;
  /** The value of a secret his tools and servers send (C4), for their calls alone: never a page's, a trace's or a model's. */
  toolSecret(user: string, name: string): Promise<string | undefined>;
  /** His MCP servers' sign-ins as the secrets document keeps them (`SecretsDoc.servers`), by `mcp__<server>|<address>`: for the external side's sign-ins alone, never a page's, a trace's or a model's. */
  serverSignIns(user: string): ServerSignIns;
  /** The user's pi-ai models: pi-ai's providers, one for each of his connections among them (provider.ts), each holding no secret of his. The harness's own, for its seats: never handed to a host. */
  models(user: string): Models;
  /** A picture drawn for an agent (the tool `picture_draw`): on the connection for pictures of the user its scope names, under that scope's settings, its waits and tries told and its spend in pi-ai's report handed on as `call` asks. */
  draw(ask: DrawAsk, call: DrawCall, signal?: AbortSignal): Promise<Drawn>;
  /** Ends open sign-ins and waits for the documents to be written. */
  close(): Promise<void>;
}

/** One user's servers' sign-ins in the secrets document, each read and written whole. */
export interface ServerSignIns {
  load(key: string): Promise<JsonObject | undefined>;
  /** Keeps it, or (null) lets it go; written at once. */
  save(key: string, state: JsonObject | null): Promise<void>;
}

/** Mebibytes, as `calls.maxModelListMiB` counts them, in bytes. */
const MEGABYTE = 1024 * 1024;
/** Maximum time spent on best-effort live `/models` discovery for built-in providers and previews. */
const LIVE_MODELS_WAIT_CAP_MS = 8_000;
/** Provider APIs with a standard HTTP `/models` listing endpoint. */
const LIVE_MODELS_APIS = new Set<string>(["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"]);
/** Built-in providers whose default `/models` endpoint is public and can be queried without a key. */
const PUBLIC_MODELS_PROVIDERS = new Set<string>(["openrouter"]);

/** Endpoint URL for a provider's `/models` list, avoiding duplicate `/v1/v1/models` segments. */
function modelsEndpointUrl(baseUrl: string, api: string | undefined): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (api === "anthropic-messages" || api === "mistral-conversations") {
    return clean.endsWith("/v1") ? `${clean}/models` : `${clean}/v1/models`;
  }
  return `${clean}/models`;
}

/** HTTP headers for a `/models` list request; keys are always sent in headers, never query strings. */
function modelsRequestHeaders(api: string | undefined, key: string | undefined, extra: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const anthropic = api === "anthropic-messages";
  const google = api === "google-generative-ai";
  const signs: Record<string, string> =
    key === undefined
      ? {}
      : anthropic
        ? { "x-api-key": key }
        : google
          ? { "x-goog-api-key": key }
          : { authorization: `Bearer ${key}` };
  return { accept: "application/json", ...(anthropic ? { "anthropic-version": "2023-06-01" } : {}), ...signs, ...(extra ?? {}) };
}

/** Parses model entries from OpenAI, Anthropic, Google, or bare-array `/models` JSON payloads. */
function parseListedModels(body: unknown, api: string | undefined): Listed[] {
  const list: unknown[] = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.data) ? body.data : isRecord(body) && Array.isArray(body.models) ? body.models : [];
  return list.flatMap((m) => {
    if (!isRecord(m)) return [];
    if (typeof m.id === "string" && m.id !== "") {
      const name = typeof m.display_name === "string" ? m.display_name : typeof m.displayName === "string" ? m.displayName : typeof m.name === "string" ? m.name : m.id;
      return [{ id: m.id, name, reported: reportedOf(m) }];
    }
    if (api === "google-generative-ai" && typeof m.name === "string" && m.name !== "") {
      const id = m.name.startsWith("models/") ? m.name.slice("models/".length) : m.name;
      if (id === "") return [];
      const name = typeof m.displayName === "string" ? m.displayName : id;
      return [{ id, name, reported: reportedOf(m) }];
    }
    return [];
  });
}

/** A resolved target for `ModelsApi.models`: either a saved connection or an unsaved draft preview. */
interface ModelTarget {
  kind: ProviderKind;
  auth: ConnectionAuth;
  customBaseUrl: string | undefined;
  api: string | undefined;
  saved: Connection | null;
  isPreview: boolean;
  previewKey: string | undefined;
  reuseSavedSecrets: boolean;
}

/**
 * What the SDKs under pi-ai read in the environment for themselves: each could sign a call, send it
 * or a sign-in somewhere else, add to what a call carries, or write what it sent to the log. Only the
 * user's connections may decide those, so they are taken out of the environment before anything
 * reads them. Some are read today only where pi-ai passes no value of its own (a key, an address):
 * they go too, so that a pi-ai that stops passing one lets none in. pi-ai's own reads of the
 * environment (an Azure address, a Cloudflare account, a sign-in's callback host, Kimi's sign-in
 * host, a cache kept longer) are switched off as the layer is made (`setProviderEnvFallback`): they
 * read only what a call's own `env` gives.
 */
const STEERING: readonly string[] = [
  // Anthropic's SDK: headers added to every call after its key (an `x-api-key` line replaces the key), its own key, token and address, its log of requests with their headers, and its profiles and workload federation.
  "ANTHROPIC_CUSTOM_HEADERS",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_LOG",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_CONFIG_DIR",
  "ANTHROPIC_ORGANIZATION_ID",
  "ANTHROPIC_WORKSPACE_ID",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_SERVICE_ACCOUNT_ID",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_SCOPE",
  // OpenAI's SDK, which calls every provider of OpenAI's shapes: headers added to every call, the organization and project sent with each, its keys and address, its log of requests; and its Azure client's key, address and API version.
  "OPENAI_CUSTOM_HEADERS",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT_ID",
  "OPENAI_API_KEY",
  "OPENAI_ADMIN_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_LOG",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_ENDPOINT",
  "OPENAI_API_VERSION",
  // Google's SDK (Gemini's API and Vertex AI's): Vertex AI in place of the Gemini API, another address or API version, its keys, its project and location.
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_GENAI_USE_ENTERPRISE",
  "GOOGLE_GEMINI_BASE_URL",
  "GOOGLE_VERTEX_BASE_URL",
  "GOOGLE_GENAI_API_VERSION",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  // Google's auth library, which Google's SDK signs through where it has no key: the machine's credentials.
  "GOOGLE_APPLICATION_CREDENTIALS",
];

/** What the AWS SDK under Bedrock's calls reads in the environment for itself, each setting of it under this prefix: its region, profile, keys, tokens, endpoints (`AWS_ENDPOINT_URL_<SERVICE>` among them), config files and credential services. */
const STEERING_PREFIXES: readonly string[] = ["AWS_"];

/** A response's body as text, or null when it runs past `max` bytes: no more of it than that is read. */
async function cappedText(response: Response, max: number): Promise<string | null> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** One user's part of the layer (see the head of this file): his documents, the calls made on his connections over pi-ai's models with his sign-ins, his sign-in flows, and the stream function of the models made for his agents. */
interface Desk {
  book: Book;
  calls: CallDeps;
  signIn: SignInApi & { close(): void };
}

export function createModelLayer(deps: ModelLayerDeps): ModelLayer {
  const env = deps.env ?? process.env;
  /**
   * Takes out of the environment what the SDKs read in it for themselves (`STEERING`), said in the log
   * only when it finds one. A name may be set at any time, and an SDK reads it as pi-ai makes its
   * client for a request (the AWS SDK as it sends): so it runs as the layer is made, as each request
   * is handed to pi-ai (`request`, where every client of an SDK is made: a call's, after its waits, a
   * warm read's, a passed request's, a connection's test), as each payload is let go (`onPayload`,
   * the last of the layer's code before an SDK sends), as each of the layer's own requests leaves
   * (`fetch`: a listing of models, vectors, and every request an SDK sends by the layer's fetch), and
   * as each sign-in begins.
   */
  const unsteer = (): void => {
    const steering = [...STEERING.filter((name) => env[name] !== undefined), ...Object.keys(env).filter((name) => env[name] !== undefined && STEERING_PREFIXES.some((prefix) => name.startsWith(prefix))).sort()];
    for (const name of steering) delete env[name];
    // Their names alone: a value may be a credential.
    if (steering.length > 0) deps.log(`took out of the environment what would sign or steer model calls and sign-ins: ${steering.join(", ")}`);
  };
  unsteer();
  /** The layer's fetch: every request it sends by a fetch leaves through it, the environment cleaned first. */
  const fetch: typeof globalThis.fetch = Object.assign((input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    unsteer();
    return deps.fetch(input, init);
  }, deps.fetch);
  // pi-ai's own reads of the environment give only what a call's own `env` holds, for every desk (see `STEERING`).
  setProviderEnvFallback(false);
  // pi-ai loads its sign-in flows by a path a single-file bundle can't follow; these load them from the bundle. pi-ai registers all its flows at once (its other providers' too): it has no way to register two alone.
  registerLazyOAuthFlows();

  // Nothing reaches the host's telemetry but through the harness's own context (`telemetry-guard.ts`).
  // The harness hands it a context already of its own (wrapped once); one given raw, as by a test of the layer alone, waits on its sink.
  const telemetry = deps.telemetry !== undefined ? guardedLive(deps.telemetry, deps.warn, () => undefined) : undefined;

  /** Each user's desk, by the user, made the first time the layer acts for him. */
  const desks = new Map<string, Desk>();
  /** Shared per-connection long-429 quota cooldown circuit breaker, keyed by `(user, connection.id, credentialFingerprint)`. */
  const cooldowns = new QuotaCooldowns();

  /** The user's desk: his documents are first read when it is made (book.ts). */
  const deskOf = (user: string): Desk => {
    const known = desks.get(user);
    if (known !== undefined) return known;
    // A key given for another place than its connection goes to waits on the host's switches, asked for the connection at its place.
    const switchedOn = async (thing: Switchable): Promise<boolean> => deps.switches !== undefined && (await deps.switches.state(user, thing)) === "on";
    /** Each connection's provider as set, by the connection's id, with the connection it was set for (provider.ts). */
    const set = new Map<string, string>();
    /** The models agents were made on that each connection's provider lists beside its own, by the connection's id: a provider made again lists them still. */
    const named = new Map<string, Set<string>>();
    // His connections' providers follow his connections: set when one is new, replaced when it changed, deleted when it went.
    const changed = (connections: readonly Connection[]): void => {
      const now = new Set<string>();
      for (const c of connections) {
        const kind = kindOf(c.provider);
        if (kind === undefined) continue;
        now.add(c.id);
        // A provider holds no secret: it is set for the connection without its headers' values, and a value changed alone replaces none (its auth reads them at each call).
        const bare = withoutValues(c);
        const as = JSON.stringify(bare);
        if (set.get(c.id) === as) continue;
        set.set(c.id, as);
        let names = named.get(c.id);
        if (names === undefined) named.set(c.id, (names = new Set()));
        pi.setProvider(connectionProvider(calls, bare, kind, (listed, auth, signal) => serverModels(calls, listed, auth, signal), names));
      }
      for (const id of set.keys()) {
        if (now.has(id)) continue;
        set.delete(id);
        named.delete(id);
        pi.deleteProvider(providerIdOf(id));
      }
    };
    const book = new Book({ store: deps.store, scope: { user }, log: deps.log, switchedOn, changed });
    const pi = createModels({ credentials: book.credentials, authContext: NOWHERE });
    for (const provider of [...builtInProviders(), ...(deps.providers ?? [])]) pi.setProvider(provider);
    const request: CallDeps["request"] = (model, context, options) => {
      const provider = pi.getProvider(model.provider);
      if (provider === undefined) throw new Error(`The connection names a provider that isn't offered.`);
      // pi-ai makes the SDK's client before its first wait: cleaned here, nothing set after reaches it.
      unsteer();
      return provider.streamSimple(model, normalizeContext(context), options);
    };
    const calls: CallDeps = { pi, request, book, user, fetch, now: deps.now, id: deps.id, setTimeout: deps.setTimeout, clearTimeout: deps.clearTimeout, log: deps.log, warn: deps.warn, dropped: new Set(), unsteer, settings: deps.settings, texts: deps.texts, refusals: new Refusals(), cooldowns, throttles: new Throttles({ now: deps.now, setTimeout: deps.setTimeout, clearTimeout: deps.clearTimeout }), warmer: new Warmer({ now: deps.now, setTimeout: deps.setTimeout, clearTimeout: deps.clearTimeout, warn: deps.warn }), ratioOf: (connection) => deps.ratios?.of(user, connection), ...(deps.embedded !== undefined ? { embedded: (usage: Usage) => deps.embedded?.(user, usage) } : {}), ...(telemetry !== undefined ? { telemetry } : {}) };
    // A sign-in has no chat in view: its settings are the levels every chat shares.
    const signIn = createSignIn({ pi, book, id: deps.id, uuid: deps.uuid, now: deps.now, log: deps.log, unsteer, setTimeout: deps.setTimeout, clearTimeout: deps.clearTimeout, settings: () => deps.settings({ user }), appName: deps.appName });
    const desk: Desk = { book, calls, signIn };
    desks.set(user, desk);
    // A user the host refused, as one it does not serve, keeps no desk: his name holds nothing here.
    void book.answered.then((answered) => {
      if (!answered && desks.get(user) === desk) desks.delete(user);
    });
    return desk;
  };

  /** A signal the layer's own wait ends after `ms` milliseconds, with words that say what didn't come in time (`late`, given the wait in words) and name `calls.providerWaitSeconds`; and its timer's release. */
  const deadlineMs = (ms: number, late: (wait: string) => string): { signal: AbortSignal; clear(): void } => {
    const stop = new AbortController();
    const timer = deps.setTimeout(() => stop.abort(new Error(`${late(durationWords(ms))} ${settingWords(MODELS.providerWait)} says how long to wait for it.`)), ms);
    return { signal: stop.signal, clear: () => deps.clearTimeout(timer) };
  };

  /** A signal the layer's own wait ends after the provider wait (`calls.providerWaitSeconds`), with words that say what didn't come in time (`late`, given the wait in words) and name that setting; and its timer's release. */
  const deadline = (settings: ModelSettings, late: (wait: string) => string): { signal: AbortSignal; clear(): void } => deadlineMs(settings.providerWait, late);

  const viewOf = async (book: Book, c: Connection, chosen: string | null): Promise<ConnectionView> => {
    const { headers, ...shown } = c;
    return {
      ...shown,
      ...(headers !== undefined ? { headers: Object.entries(headers).map(([name, value]) => ({ name, set: value !== null })) } : {}),
      default: c.id === chosen,
      // Whether a key is set and whether it waits; never a character of it.
      key: c.auth === "key" ? { set: (await book.key(c.id)) !== undefined, waiting: await book.waiting(c) } : null,
      ...(c.auth === "signin" ? { signedIn: (await book.signin(c.provider)) !== undefined } : {}),
    };
  };

  /** Fetches a `/models` endpoint with `redirect: "error"`, a timeout, a body cap, and secret redaction on failure. */
  const fetchEndpointModels = async (
    calls: CallDeps,
    ask: { baseUrl: string; api: string | undefined; key: string | undefined; headers: Record<string, string> | undefined; maxWaitMs?: number; extraSecrets?: readonly string[]; signal?: AbortSignal },
  ): Promise<Listed[]> => {
    const settings = await calls.settings({ user: calls.user });
    const secrets = async (): Promise<string[]> => [...(await calls.book.secretValues().catch(() => [] as string[])), ...(ask.extraSecrets ?? [])];
    const wait = deadlineMs(ask.maxWaitMs ?? settings.providerWait, (ms) => `it didn't answer within ${ms}.`);
    try {
      const url = modelsEndpointUrl(ask.baseUrl, ask.api);
      const headers = modelsRequestHeaders(ask.api, ask.key, ask.headers);
      const ended = ask.signal === undefined ? wait.signal : AbortSignal.any([ask.signal, wait.signal]);
      const response = await fetch(url, { headers, redirect: "error", signal: ended });
      const text = await cappedText(response, settings.listMost * MEGABYTE);
      if (text === null) throw new Error(`${response.ok ? "" : `${response.status}: `}its answer is larger than ${settings.listMost} MB, more than is read. ${settingWords(MODELS.listMost)} says how much of it is read.`);
      if (!response.ok) throw new Error(failureWords(`${response.status}: ${text}`));
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        // Said plainly: the parser's own words quote whatever the server sent.
        throw new Error("its answer isn't JSON.");
      }
      return parseListedModels(body, ask.api);
    } catch (error) {
      const words = errorWords(wait.signal.aborted ? wait.signal.reason : error);
      throw new Error(redact(`The server didn't list its models: ${REDIRECT_REFUSED.test(words) ? REDIRECT_WORDS : words}`, await secrets(), settings));
    } finally {
      wait.clear();
    }
  };

  /**
   * A compatible server's own list of its models (`GET …/models`, Anthropic's under `/v1`), with what
   * it says of each one's limits, asked with the key and headers the connection's auth resolved
   * (provider.ts): no redirect followed, since its key and headers would go with it, and no more of it
   * read than `calls.maxModelListMiB`. A list has no chat in view: its settings are the levels every
   * chat shares.
   */
  const serverModels = async (calls: CallDeps, c: Connection, resolved: AuthResult, signal: AbortSignal): Promise<Listed[]> => {
    // What its auth found that keeps it from being signed is said in the auth's own words.
    const { unmade } = unmadeIn(resolved.env);
    if (unmade !== undefined) throw new Error(unmade.words);
    const api = c.api ?? kindOf(c.provider)?.apis[0];
    const key = c.auth === "key" ? resolved.auth.apiKey : undefined;
    const headers = Object.fromEntries(Object.entries(resolved.auth.headers ?? {}).flatMap(([name, value]) => (value === null ? [] : [[name, value]])));
    return fetchEndpointModels(calls, { baseUrl: c.baseUrl ?? "", api, key, headers, signal });
  };

  /** Resolves a saved connection (by id, name, `"default"`, or null) or an unsaved `ModelPreviewAsk` draft. */
  const resolveModelTarget = async (book: Book, connection: string | null | ModelPreviewAsk): Promise<ModelTarget> => {
    if (typeof connection === "string" || connection === null) {
      const c = await book.findConnection(connection);
      if (c === null) throw new Error(connection === null || connection === "default" ? "There is no default connection to list models for." : "That connection is no longer there: reload the page.");
      const kind = kindOf(c.provider);
      if (kind === undefined) throw new Error(`The connection "${c.name}" names a provider that isn't offered.`);
      return {
        kind,
        auth: c.auth,
        customBaseUrl: kind.takesAddress && c.auth !== "signin" ? c.baseUrl : undefined,
        api: c.api,
        saved: c,
        isPreview: false,
        previewKey: undefined,
        reuseSavedSecrets: true,
      };
    }
    const kind = kindOf(connection.provider);
    if (kind === undefined) throw new Error(`"${connection.provider}" isn't a provider that is offered.`);
    const saved = typeof connection.connection === "string" && connection.connection.trim() !== "" ? await book.findConnection(connection.connection) : null;
    const auth: ConnectionAuth = connection.auth ?? saved?.auth ?? kind.auth[0] ?? "key";
    const rawBaseUrl = typeof connection.baseUrl === "string" && connection.baseUrl.trim() !== "" ? connection.baseUrl : undefined;
    let askBaseUrl: string | undefined;
    if (rawBaseUrl !== undefined) {
      if (kind.compatible !== undefined) {
        askBaseUrl = addressOf(rawBaseUrl);
      } else {
        try {
          askBaseUrl = addressOf(rawBaseUrl);
        } catch {
          askBaseUrl = undefined;
        }
      }
    }
    // A saved connection's secret key/headers may only be reused when provider and normalized baseUrl match its stored place.
    const samePlace = saved !== null && connection.provider === saved.provider && (rawBaseUrl === undefined ? saved.baseUrl === undefined : askBaseUrl !== undefined && askBaseUrl === saved.baseUrl);
    const previewKey = typeof connection.key === "string" && connection.key.trim() !== "" ? connection.key.trim() : undefined;
    const api = typeof connection.api === "string" && connection.api !== "" ? connection.api : samePlace ? saved.api : undefined;
    return {
      kind,
      auth,
      customBaseUrl: kind.takesAddress && auth !== "signin" ? askBaseUrl : undefined,
      api,
      saved,
      isPreview: true,
      previewKey,
      reuseSavedSecrets: samePlace,
    };
  };

  /** Resolves the key and headers a target may legally send to its `/models` endpoint (never sending a waiting or mismatched secret). */
  const resolveLiveCreds = async (book: Book, target: ModelTarget): Promise<{ key: string | undefined; headers: Record<string, string> | undefined; waiting: string | undefined }> => {
    if (target.auth === "signin") return { key: undefined, headers: undefined, waiting: undefined };
    if (target.auth === "none") {
      if (target.reuseSavedSecrets && target.saved !== null) {
        const signing = await book.signing(target.saved);
        if ("waits" in signing) return { key: undefined, headers: undefined, waiting: signing.waits };
        return { key: undefined, headers: signing.headers, waiting: undefined };
      }
      return { key: undefined, headers: undefined, waiting: undefined };
    }
    if (target.previewKey !== undefined) {
      if (target.reuseSavedSecrets && target.saved !== null) {
        const signing = await book.signing(target.saved).catch(() => ({ key: undefined, headers: undefined }));
        return { key: target.previewKey, headers: "waits" in signing ? undefined : signing.headers, waiting: undefined };
      }
      return { key: target.previewKey, headers: undefined, waiting: undefined };
    }
    if (target.reuseSavedSecrets && target.saved !== null) {
      const signing = await book.signing(target.saved);
      if ("waits" in signing) return { key: undefined, headers: undefined, waiting: signing.waits };
      return { key: signing.key, headers: signing.headers, waiting: undefined };
    }
    return { key: undefined, headers: undefined, waiting: undefined };
  };

  /** Best-effort live `/models` fetch for built-in providers, embedding lists, and picture lists; returns `[]` on any error or when unauthorized. */
  const tryFetchLiveModels = async (calls: CallDeps, target: ModelTarget, catalogModels: readonly Model<Api>[]): Promise<Listed[]> => {
    if (target.auth === "signin") return [];
    const provider = calls.pi.getProvider(target.kind.id);
    const filled = target.saved !== null && target.reuseSavedSecrets ? settingsAddress(target.kind.id, target.saved.settings) : undefined;
    const baseUrl = target.customBaseUrl ?? (target.kind.compatible !== undefined ? undefined : (provider?.baseUrl ?? filled ?? catalogModels[0]?.baseUrl));
    if (baseUrl === undefined || baseUrl === "" || baseUrl.includes("{")) return [];
    const api = target.kind.id === "openrouter" && target.customBaseUrl === undefined ? "openai-completions" : (target.api ?? target.kind.apis[0]);
    if (api === undefined || !LIVE_MODELS_APIS.has(api)) return [];
    try {
      const creds = await resolveLiveCreds(calls.book, target);
      if (creds.waiting !== undefined) return [];
      const isPublic = PUBLIC_MODELS_PROVIDERS.has(target.kind.id) && target.customBaseUrl === undefined;
      if (creds.key === undefined && target.auth !== "none" && !isPublic) return [];
      const settings = await calls.settings({ user: calls.user });
      return await fetchEndpointModels(calls, {
        baseUrl,
        api,
        key: creds.key,
        headers: creds.headers,
        maxWaitMs: Math.min(settings.providerWait, LIVE_MODELS_WAIT_CAP_MS),
        ...(target.previewKey !== undefined ? { extraSecrets: [target.previewKey] } : {}),
      });
    } catch {
      return [];
    }
  };

  /**
   * The test of a connection whose provider writes nothing (it only classifies): the test's text put as a question to
   * its own model, as the classifier's part puts a rule's question, made once and kept in no cache, observed where the
   * host keeps telemetry. It answered: the model that did. It did not: the provider's own words where it gave any, else
   * what kept it from answering.
   */
  const classifierTest = async (calls: CallDeps, c: Connection, signal: AbortSignal | undefined, t0: number): Promise<ConnectionTest> => {
    const terms = await termsOf(calls, { user: calls.user });
    const part = terms.texts.classifier;
    if (part === undefined) return { ok: false, ms: deps.now() - t0, error: "A connection that only classifies is tested with .prompts/classifier.md, which is missing or switched off." };
    if (c.model === undefined || c.model === "") return { ok: false, ms: deps.now() - t0, error: `The connection "${c.name}" names no classifier model. Choose one of its classifiers for it.` };
    const timed = deadline(terms.settings, (ms) => `The provider didn't answer within ${ms}.`);
    try {
      const ended = signal === undefined ? timed.signal : AbortSignal.any([signal, timed.signal]);
      const fields = { question: terms.texts.testPrompt, about: { text: true } };
      const ask = { connection: c.id, model: c.model, name: part.name, instructions: part.instructions(fields), meansYes: part.meansYes, meansNo: part.meansNo, state: { [part.keys.text]: terms.texts.testPrompt } };
      const result = await outsideRuns(calls.telemetry, "test", (span) => classify(calls, ask, { scope: { user: calls.user }, once: true, ...(span !== undefined ? { telemetry: span } : {}) }, ended));
      if (result.status === "answered") return { ok: true, ms: deps.now() - t0, model: result.model };
      if (timed.signal.aborted) return { ok: false, ms: deps.now() - t0, error: errorWords(timed.signal.reason) };
      const failure = result.failure;
      return { ok: false, ms: deps.now() - t0, error: "said" in failure && failure.said !== undefined ? failure.said : `The classifier gave no answer (${failure.code}).` };
    } finally {
      timed.clear();
    }
  };

  const api: ModelsApi = {
    async list(user) {
      const { book, calls } = deskOf(user);
      const chosen = await book.defaultId();
      const views = await Promise.all((await book.connections()).map((c) => viewOf(book, c, chosen)));
      // Each kind as the page is told of it, with whether the user's pi-ai draws on it and classifies on it.
      return { connections: views, default: chosen, providers: await Promise.all(kinds().map(async (k) => ({ ...(await offerOf(k)), draws: kindDraws(calls, k), classifies: kindClassifies(calls, k) }))) };
    },
    async save(user, input, key, id) {
      const { book } = deskOf(user);
      // A save has no chat in view: the floor a key is held to is the levels every chat shares'.
      const { secretFloor } = await deps.settings({ user });
      const saved = await book.save(input, key, id ?? deps.id, secretFloor);
      return viewOf(book, saved, await book.defaultId());
    },
    remove: (user, id) => deskOf(user).book.remove(id),
    setDefault: (user, id) => deskOf(user).book.setDefault(id),
    async test(user, id, signal) {
      const { calls } = deskOf(user);
      const t0 = deps.now();
      // A connection whose provider writes nothing is tested by a classification: of the test's text, as the classifier's part puts a question.
      const named = await calls.book.connection(id);
      if (named !== null && kindOf(named.provider)?.writes === false) return classifierTest(calls, named, signal, t0);
      let wait: { signal: AbortSignal; clear(): void } | undefined;
      try {
        // A test has no chat in view: its terms are the levels every chat shares.
        const terms = await termsOf(calls, { user });
        const timed = deadline(terms.settings, (ms) => `The provider didn't answer within ${ms}.`);
        wait = timed;
        const ended = signal === undefined ? timed.signal : AbortSignal.any([signal, timed.signal]);
        const shape = await shapeOf(calls, { connectionId: id, model: null, effort: "off" });
        const context = normalizeContext({ messages: [{ role: "user", content: terms.texts.testPrompt, timestamp: deps.now() }] });
        // A test says how the connection stands now: it is never made again, and keeps nothing in the provider's cache.
        // Observed where the host keeps telemetry, in a span of the harness's own.
        const result = await outsideRuns(calls.telemetry, "test", (span) => onConnection(calls, shape, context, { maxTokens: terms.settings.testRoom, sampling: {}, serialTools: false, cacheRetention: "none", retries: 0, carried: {} }, terms, ended, span).result());
        if (result.stopReason !== "error" && result.stopReason !== "aborted") return { ok: true, ms: deps.now() - t0, model: result.responseModel ?? result.model };
        return { ok: false, ms: deps.now() - t0, error: timed.signal.aborted ? errorWords(timed.signal.reason) : (result.errorMessage ?? "") };
      } catch (error) {
        return { ok: false, ms: deps.now() - t0, error: errorWords(error) };
      } finally {
        wait?.clear();
      }
    },
    async models(user, connection, of) {
      const desk = deskOf(user);
      const { book, calls } = desk;
      const target = await resolveModelTarget(book, connection);
      const { kind } = target;
      if (of === "classifier") return calls.pi.getModelsOfType("classifier", kind.id).map((m) => ({ id: m.id, name: m.name }));
      if (of === "picture") {
        const merged = new Map<string, ModelChoice>(calls.pi.getModelsOfType("image", kind.id).map((m) => [m.id, { id: m.id, name: m.name }]));
        if (kind.compatible !== undefined || target.customBaseUrl !== undefined) {
          const live = await tryFetchLiveModels(calls, target, []);
          for (const item of live) if (!merged.has(item.id)) merged.set(item.id, { id: item.id, name: item.name });
        }
        return [...merged.values()];
      }
      if (of === "embedding") {
        const defaults = embeddingDefaultsOf(kind.id);
        const defaultsById = new Map(defaults.map((m) => [m.id, m]));
        const live = await tryFetchLiveModels(calls, target, calls.pi.getModels(kind.id));
        const embedLive = live.filter((m) => m.id.toLowerCase().includes("embed"));
        const otherLive = live.filter((m) => !m.id.toLowerCase().includes("embed"));
        const merged = new Map<string, ModelChoice>();
        for (const item of embedLive) {
          const fallback = defaultsById.get(item.id);
          merged.set(item.id, { id: item.id, name: fallback !== undefined && item.name === item.id ? fallback.name : item.name });
        }
        for (const item of defaults) if (!merged.has(item.id)) merged.set(item.id, item);
        for (const item of otherLive) if (!merged.has(item.id)) merged.set(item.id, { id: item.id, name: item.name });
        return [...merged.values()];
      }
      // Chat models (default / "chat"): none for a provider that writes nothing.
      if (!kind.writes) return [];
      // Resolve the same figures as a request, without probing a model or adding retired ids.
      const saved = target.reuseSavedSecrets ? target.saved : null;
      const choice = (id: string, name: string, listed?: Model<Api>, reported?: Listed["reported"]) => {
        const carried = listed === undefined ? carriedModel(kind.compatible?.borrows ?? kind.id, id) : undefined;
        const { maxTokens } = limitsOf(listed, reported ?? own(saved?.reported, id), own(saved?.limits, id), carried);
        const maxReplySource: "override" | "provider" | "catalog" = maxTokens?.from === "user" ? "override" : maxTokens?.from === "connection" ? "provider" : "catalog";
        return {
          id, name,
          ...(listed !== undefined ? { efforts: supportedEfforts(listed) } : {}),
          ...(maxTokens !== null ? { maxReply: maxTokens.tokens, maxReplySource } : {}),
        };
      };
      if (kind.compatible !== undefined) {
        const { borrows } = kind.compatible;
        const withBorrowedEfforts = (m: Listed): ModelChoice => choice(m.id, m.name, calls.pi.getModel(borrows, m.id), m.reported);
        if (!target.isPreview && target.saved !== null) {
          // A compatible server's list is its provider's, refreshed as pi-ai refreshes a dynamic provider's.
          const id = providerIdOf(target.saved.id);
          const provider = calls.pi.getProvider(id) as ConnectionProvider | undefined;
          if (provider === undefined) throw new Error("That connection is no longer there: reload the page.");
          const { errors } = await calls.pi.refresh({ providers: [id], force: true });
          const failed = errors.get(id);
          if (failed !== undefined) throw failed;
          const listed = provider.listed();
          // What the server says of each model's limits is kept with the connection, for a model pi doesn't know.
          await book.noteReported(target.saved, Object.fromEntries(listed.filter((m) => Object.keys(m.reported).length > 0).map((m) => [m.id, m.reported])));
          return listed.map(withBorrowedEfforts);
        }
        // Unsaved/edited preview of a compatible server: no baseUrl yet returns empty cleanly.
        if (target.customBaseUrl === undefined) return [];
        const creds = await resolveLiveCreds(book, target);
        if (creds.waiting !== undefined) throw new Error(creds.waiting);
        if (target.auth === "key" && creds.key === undefined) return [];
        const settings = await calls.settings({ user });
        const listed = await fetchEndpointModels(calls, {
          baseUrl: target.customBaseUrl,
          api: target.api ?? kind.apis[0],
          key: creds.key,
          headers: creds.headers,
          maxWaitMs: Math.min(settings.providerWait, LIVE_MODELS_WAIT_CAP_MS),
          ...(target.previewKey !== undefined ? { extraSecrets: [target.previewKey] } : {}),
        });
        return listed.map(withBorrowedEfforts);
      }
      // Built-in provider: gather Pi's catalogue with supported efforts, then augment with live `/models` where available.
      let catalogModels: readonly Model<Api>[];
      if (target.auth === "signin" && (await book.signin(kind.id)) !== undefined) {
        // Once signed in, a sign-in's models are its provider's as the provider's own policy gives them to that sign-in (an account's, on GitHub Copilot), its catalogue refreshed first where the provider fetches one; a refresh that failed leaves the catalogue last known, and the log says why.
        if (calls.pi.getProvider(kind.id)?.refreshModels !== undefined) {
          const { errors } = await calls.pi.refresh({ providers: [kind.id], force: true });
          const failed = errors.get(kind.id);
          if (failed !== undefined) deps.log(`${kind.name}'s list of models was not refreshed: ${redact(errorWords(failed), await book.secretValues(), await deps.settings({ user }))}`);
        }
        catalogModels = await calls.pi.getAvailable(kind.id);
      } else {
        catalogModels = calls.pi.getModels(kind.id);
      }
      const merged = new Map<string, ModelChoice>();
      const live = await tryFetchLiveModels(calls, target, catalogModels);
      const reports = new Map(live.map((item) => [item.id, item.reported]));
      for (const m of catalogModels) merged.set(m.id, choice(m.id, m.name, m, reports.get(m.id)));
      if (live.length > 0) {
        const nonChat = new Set<string>([
          ...calls.pi.getModelsOfType("image", kind.id).map((m) => m.id),
          ...calls.pi.getModelsOfType("classifier", kind.id).map((m) => m.id),
        ]);
        for (const item of live) {
          if (merged.has(item.id) || nonChat.has(item.id)) continue;
          merged.set(item.id, choice(item.id, item.name, undefined, item.reported));
        }
      }
      return [...merged.values()];
    },
    async limits(user, connectionId, model) {
      const { book, calls } = deskOf(user);
      const found = connectionId === null ? null : await book.findConnection(connectionId);
      const resolvedId = found !== null ? found.id : connectionId === "default" ? null : connectionId;
      return (await shapeOf(calls, { connectionId: resolvedId, model: model ?? null })).limits;
    },
    async count(scope, connectionId, prompt) {
      // The connection must be one the call could go on. The prompt is counted as RPH's own fit check counts a request before a provider has: its messages as pi's loop is given them, by pi-ai's estimate at the ratio that connection's own reports show, else the chat's `tokens.charsPerToken`, each picture at `tokens.pictureTokens`. No provider has counted a host's prompt, so there is no count to start from.
      const { model, connection } = await shapeOf(deskOf(scope.user).calls, { connectionId, model: null });
      const { charsPerToken, pictureTokens } = await deps.settings(scope);
      return promptTokens(promptMessages(prompt, model, 0).messages, deps.ratios?.of(scope.user, connection.name) ?? charsPerToken, pictureTokens);
    },
    embed: (user, texts, signal) => embed(deskOf(user).calls, texts, signal),
    // A host's own picture has no chat in view: its settings are the levels every chat shares, and each try that failed is said in the log, with its facts.
    draw: (user, ask, signal) =>
      draw(deskOf(user).calls, ask, {
        scope: { user },
        told: (event) => {
          if (event.kind !== "try_failed") return;
          const { kind: _kind, usage: _usage, ...facts } = event;
          deps.log("A try at drawing a picture failed.", facts);
        },
      }, signal),
    signIn: (user) => deskOf(user).signIn,
    pass: (user, request, sink, signal) => passRequest(deskOf(user).calls, request, sink, signal),
    toolSecrets: (user) => deskOf(user).book.toolSecretNames(),
    async setToolSecret(user, name, value) {
      // As a key's, the floor a secret is held to is the levels every chat shares'.
      const { secretFloor } = await deps.settings({ user });
      await deskOf(user).book.setToolSecret(name, value, secretFloor);
    },
  };

  return {
    async agentModel(choice) {
      const desk = deskOf(choice.user);
      // An agent whose connection is gone is made on the default's, as its calls go (`agentShapeOf`).
      const shape = await agentShapeOf(desk.calls, choice);
      const cacheLong = getPromptCacheTtlMs(shape.model, { cacheRetention: "long" });
      /** The model as the user's pi-ai models list it, under its connection's provider (provider.ts), which is made to list it where it did not: what a seat's conversation is configured to and pi durable finds it by; and its level. */
      const listed = (made: CallShape): NextModel => {
        const id = providerIdOf(made.connection.id);
        (desk.calls.pi.getProvider(id) as ConnectionProvider | undefined)?.lists(made.model.id);
        return { model: { ...made.model, provider: id }, thinkingLevel: made.reasoning ?? "off", ...(made.asked !== undefined ? { asked: made.asked } : {}), canDefer: supportsDeferred(desk.calls.pi, made.kind) };
      };
      // Its stream function holds the agent's choice: each call is shaped from it as the connection then stands; `next` reads the same shape ahead of the call.
      return { ...listed(shape), streamFn: streamFunction(desk.calls, { ...choice }), next: async () => listed(await agentShapeOf(desk.calls, choice)), limits: shape.limits, ...(cacheLong !== undefined ? { cacheLong } : {}) };
    },
    async sentEffort(choice) {
      const shape = await shapeOf(deskOf(choice.user).calls, choice).catch(() => undefined);
      return shape === undefined || shape.providerDefault ? null : (shape.reasoning ?? "off");
    },
    api,
    ended(user, sessionId) {
      const key = sessionKey(user, sessionId);
      // What was due to keep its cache warm is let go with it; the desk is not made for it.
      desks.get(user)?.calls.warmer?.ended(key);
      cleanupSessionResources(key);
    },
    turnStarting: (user) => deskOf(user).book.refresh(),
    toolSecret: (user, name) => deskOf(user).book.toolSecret(name),
    serverSignIns: (user) => ({ load: (key) => deskOf(user).book.serverSignIn(key), save: (key, state) => deskOf(user).book.setServerSignIn(key, state) }),
    models: (user) => deskOf(user).calls.pi,
    draw: (ask, call, signal) => draw(deskOf(call.scope.user).calls, ask, call, signal),
    classify: (ask, call, signal) => classify(deskOf(call.scope.user).calls, ask, call, signal),
    classifyWhole: (ask, call, signal) => classifyWhole(deskOf(call.scope.user).calls, ask, call, signal),
    classifierCannot: (user, ask) => classifierCannot(deskOf(user).calls, ask),
    async close() {
      for (const desk of desks.values()) {
        desk.signIn.close();
        desk.calls.warmer?.close();
      }
      await Promise.all([...desks.values()].map((desk) => desk.book.settled()));
    },
  };
}
