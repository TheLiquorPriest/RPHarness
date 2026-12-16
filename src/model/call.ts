// One model call, from RPH straight to its provider through pi-ai: the connection it goes on and how
// it signs, the model and what pi-ai knows of it with its limits (limits.ts), the effort, the room
// it may write in, the sampling parameters its provider takes, the prompt cache, and the transcript
// with each system message kept where it stands (transcript.ts). Its answer streams as pi-ai's
// events, the shape pi's loop reads from a stream function (`StreamFn`); a request passed through
// (pass.ts) reads the same events.
//
// A stream function's contract holds here: nothing throws. A call that can't be made, a failed one
// and a stopped one each end the stream with an error event, in words: a failure in the provider's
// own words with its status first, a stop with the reason "aborted", and never a secret the layer
// holds. A call that failed before any piece of its answer came is made again by pi-ai's engine for a
// whole call (`retryAssistantCall`, its decision and its wait the user's, the wait on the layer's
// clock), as many times as its connection says (`calls.retries` where it says nothing), after a wait
// that starts at `calls.retryWaitSeconds` and grows each time, unless its caller says it makes it
// again itself: an agent's run does, each try an attempt of Pi Durable's run of its conversation,
// which its runner decides (`onFailedAttempt`), counting each try as a call against its limits and
// going on from what of the reply was shown, whenever in the call it broke. For it the layer makes
// the call once, and its failed answer carries what the layer knew of the failure (`FACTS`: the status, that no server was
// reached, that its answer went silent, that it was never sent, the provider's own stop reason, and
// for a refusal on Anthropic's API the category its stream gave, which pi-ai's answer does not carry:
// it is read from the provider's own events as pi-ai hands them over, `onProviderStreamEvent`; the
// status and an asked wait come by pi-ai's `onResponse`, but for Google's asked wait, which pi-ai
// hands over without its headers and the call's own fetch reads). pi-ai's own retries stay off, and its
// clients' own wait for a response's headers is as long as a timer can be: a call is ended by its
// watch for silence and its caller's signal. As each request goes out, the run is told what it asked
// of the provider's cache (cache.ts).
//
// Every request carries everything it is about, so that what an agent was sent can be read back
// whole: Anthropic's message threads, where pi-ai sends a later request only what is new and the
// server keeps the rest, are off unless the connection turns them on.
//
// A call goes through pi-ai's `Models` to its connection's provider (provider.ts), whose auth gives it
// its key and its headers' values, or what keeps it from being signed (unmade.ts), and which makes
// the call here (`makeCall`).
//
// What leaves with a call goes only where its connection says: the call follows no redirect, since
// its key and headers would go with it to an address nobody gave them for, and neither a key nor a
// header the loop passes in its options is sent. A key and headers' values given for another place
// than the connection now goes to wait for the host's switches (book.ts), and the call isn't made
// until then. Every kind's calls go out through the layer's own fetch but Bedrock's, whose client
// takes none: a Bedrock connection takes no address but its catalogue's (book.ts, kinds.ts).
// A stream that goes silent once its answer has begun is ended after `calls.silentAfterSeconds`
// (`silenceWatch`), in words that say so and name that setting. A call is made under its terms, read
// as it is made at its agent's chat's levels, or, with no chat in view, at the levels every chat
// shares: the layer's settings, and its texts (texts.ts). On an Anthropic sign-in the line pi-ai puts
// at the head of the system prompt is replaced by the file's, or taken out where the file gives none;
// a tool answer with no text is given the file's words for it. The session a call names to pi-ai, and
// so to the provider's cache, is the user's session alone (`sessionKey`).
//
// An agent's tools go natively, or as text (tools-text.ts) where its definition says so, or where
// its model's connection refused native tools within `calls.toolRefusalMinutes`: a call refused for
// its native tools is made again at once with them as text. A call whose transcript ends on the
// model's own message (a preset's prefill) is sent so that its provider continues it: on Anthropic's
// API that message goes last as it is; on DeepSeek it is marked `prefix: true` and goes to DeepSeek's
// prefix path, as Lumiverse's own DeepSeek provider sends it; anywhere else it goes as sent.
//
// Each call is held to its connection's throttle (throttle.ts) before it is sent: a place among its
// calls at once, then room in its minute for its estimate (its prompt at the ratio its run counts its connection at, else `tokens.charsPerToken`, and
// its room), each waited for, the agent's run told of the wait; its spend corrects the estimate once
// it ends. A call bigger than its connection's whole minute is not made, and the agent's run is told
// that limit. An agent whose connection is gone runs on the default connection, and its run is told
// of the stand-in (`agentShapeOf`).

import { createHash } from "node:crypto";

import type { WireEvidence } from "../evidence/request";
import type { StreamFn } from "./source";
import type { AnthropicMessagesCompat, Api, AssistantMessage, Context, ModelsSimpleStreamOptions, AssistantMessageEvent, AssistantMessageEventStream, CacheRetention, Message, Model, ModelThinkingLevel, MutableModels, OpenAICompletionsCompat, OpenAIResponsesCompat, SimpleStreamOptions, ThinkingBudgets, ThinkingLevel, ToolChoice, TranscriptContext } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream, getCurrentTools, isContextOverflow } from "@earendil-works/pi-ai";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { judged } from "../loop/telemetry-guard";
import { DEFAULT_THINKING_BUDGETS, MIN_ANSWER_TOKENS, clampReasoning } from "@earendil-works/pi-ai/api/simple-options";
import { clampThinkingLevel } from "@earendil-works/pi-ai/models";
import { retryAssistantCall } from "@earendil-works/pi-ai/utils/retry";
import type { CallFailureKind, JsonObject, JsonValue, ModelLimits, Scope, ToolsAs, UnmadeCode, Usage, UserScope } from "../contract";
import type { ModelSettings } from "../harness/settings";
import { MODELS } from "../harness/settings/models";
import type { Book, Connection } from "./book";
import { providerIdOf } from "./book";
import { isRecord } from "../contract/json";
import { isTokenCount, own } from "./json";
import { cacheAsked, fitMarks, type MarkFit } from "./cache";
import type { ProviderKind, Sampling, SamplingName } from "./kinds";
import { NO_FETCH, SAMPLING_NAMES, addressFor, kindOf, samplingTaken, speaksResponses, unlistedModel } from "./kinds";
import { carriedModel } from "./carried";
import { limitsOf } from "./limits";
import { cooldownKeyOf, type QuotaCooldowns } from "./cooldown";
import type { Refusals } from "./refusals";
import type { AgentChoice, CacheSetting, LayerEvent, LayerOptions, ModelEffort, UserChoice } from "./source";
import type { Hold, Throttle, Throttles } from "./throttle";
import { askedWait, type CallFailure, type FailureFacts, failureOf, retried, retriesOf, retryTermsOf, retryWait, withFacts, cutToFitOf } from "./failure";
import { emptyStopFailure } from "./empty-stop";
import { supportsDeferred } from "./provider";
import { estimateAt, promptTokens } from "./tokens";
import type { ModelTexts } from "./texts";
import { asText, refusesTools, withWrittenCalls } from "./tools-text";
import { levelBelow, refusesEffort } from "./effort";
import { addressed, answered, compatSays, holdsAddress, inPlace, inTurns, keepsSystemInPlace } from "./transcript";
import { declaredFor } from "./tool-changes";
import { REDIRECT_REFUSED, REDIRECT_WORDS, durationWords, errorWords, failureWords, networkWords, redact, settingWords } from "./words";
import type { Warmer } from "./warm";
import { type Unmade, UnmadeCall } from "./unmade";

export interface CallDeps {
  /** The user's pi-ai models: pi-ai's providers, one for each of his connections among them (provider.ts). */
  pi: MutableModels;
  /** Sends one request of a call to pi-ai's own provider of its model's provider id (a kind's, never a connection's), its key and headers already in `options`. */
  request(model: Model<Api>, context: Context, options: SimpleStreamOptions): AssistantMessageEventStream;
  book: Book;
  /** The user the calls are made for: a scope that names him alone reads the levels every chat shares. */
  user: string;
  /** How HTTP goes out, where pi-ai's client for the API takes it. */
  fetch: typeof globalThis.fetch;
  now(): number;
  /** A new id, for a call read back from an answer's text. */
  id(): string;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** The layer's log, at info: what a call did that is no failure and should not run silent (a text cut where it is sent for its vectors, a batch or a text refused for its length made smaller). `fields` carry the facts of the line, never a text. */
  log(text: string, fields?: Record<string, JsonValue>): void;
  /** The layer's log at warn: what the user set that a call does not do (a sampling value its connection's API does not take, a setting its provider does not ask). */
  warn(text: string, fields?: Record<string, JsonValue>): void;
  /** Each sampling value and setting already said not to reach its connection, by the connection's id and the name: each is said once for the life of the layer. */
  dropped: Set<string>;
  /** Takes out of the environment what the SDKs under pi-ai read in it for themselves (index.ts), as each payload is let go, the last of the layer's code before an SDK sends. */
  unsteer(): void;
  /** The model layer's settings at a scope's levels, read as each call is made. */
  settings(scope: Scope | UserScope): Promise<ModelSettings>;
  /** The model layer's texts at a scope's levels, read as each call is made. */
  texts(scope: Scope | UserScope): Promise<ModelTexts>;
  /** Which of the user's connections' models refused native tools, and when. */
  refusals: Refusals;
  /** Shared per-connection long-429 quota cooldown circuit breaker, keyed by `(user, connection.id, credentialFingerprint)`. */
  cooldowns?: QuotaCooldowns;
  /** The user's connections' throttles: their last minute and their calls at once. */
  throttles: Throttles;
  /** The user's warm reads (warm.ts), set as each request of an agent goes out; absent: none is made. */
  warmer?: Warmer;
  /** The characters to a token a connection of the user's own calls show (`model/ratio.ts`), by its name; undefined where it has reported none, and a count is then made at `tokens.charsPerToken`. */
  ratioOf(connection: string): number | undefined;
  /** Told of what each request for vectors spent (embed.ts), for the user's day; absent: told nowhere. */
  embedded?(usage: Usage): void;
  /** The host's own telemetry (`Environment.telemetry`), which a call made for no run is observed on; absent: none is. */
  telemetry?: TelemetryContext;
}

/** What a call is made under, read at its scope's levels as it is made: the layer's settings and its texts. */
export interface CallTerms {
  settings: ModelSettings;
  texts: ModelTexts;
}

/**
 * The sleep before a try, for pi-ai's engines of tries (`RetryCallbacks.sleep`, `ProviderRetry.sleep`):
 * `ms` on the layer's clock, rejecting with the signal's reason the moment it aborts.
 */
export function sleepOn(deps: Pick<CallDeps, "setTimeout" | "clearTimeout">): (ms: number, signal: AbortSignal | undefined) => Promise<void> {
  return (ms, signal) => {
    if (signal?.aborted === true) return Promise.reject(signal.reason);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const abort = (): void => {
      deps.clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = deps.setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
    return promise;
  };
}

/** A call's terms at a scope's levels, as they stand now. */
export async function termsOf(deps: Pick<CallDeps, "settings" | "texts">, scope: Scope | UserScope): Promise<CallTerms> {
  const [settings, texts] = await Promise.all([deps.settings(scope), deps.texts(scope)]);
  return { settings, texts };
}

/** The session a call names to pi-ai and the provider's cache: the user's session, never another user's of the same id, and never his name. */
export function sessionKey(user: string, session: string): string {
  return createHash("sha256").update(JSON.stringify([user, session])).digest("hex");
}

/** What a call goes to and how its model is asked to think, known before anything is sent. */
export interface CallShape {
  connection: Connection;
  kind: ProviderKind;
  /** The model with what pi-ai knows of it, at the address the connection gives, with its limits as resolved. */
  model: Model<Api>;
  limits: ModelLimits;
  /** The level the model is asked to think at; undefined where it is asked not to think, or left to its provider. */
  reasoning: ThinkingLevel | undefined;
  /** The level the choice set (its effort, or the connection's own), before it was fitted to the levels the model has; absent where the provider's own default stands. */
  asked?: ModelThinkingLevel;
  /** The effort is the provider's own default: no switch is sent, and its model may think. */
  providerDefault: boolean;
  /** The connection the agent named is no longer there, and the call goes on the default connection (`used`, by name) with that one's own model. */
  standIn?: { named: string; used: string };
}

/** A try of a call that failed, as it is told (`CallAsk.tried`): the facts of the line said for it, never a word of the provider's. */
export interface FailedTry {
  connection: string;
  model: string;
  failure: CallFailureKind;
  status?: number;
  /** The tries made, this one among them. */
  tries: number;
  /** The times the call is made again in all, for a failure of this kind. */
  retries: number;
  retried: boolean;
  /** The wait before the next try, in milliseconds, where it is made again. */
  wait?: number;
  /** The wait its provider asked for, in milliseconds. */
  asked?: number;
}

/** What a call asks of its model beyond its messages. */
export interface CallAsk {
  evidence?: WireEvidence;
  /** The room its answer is asked to keep within, its reasoning included; absent: the model's longest reply. */
  maxTokens?: number;
  /** The level the model is asked to think at; absent: not at all, or the provider's own default where the shape leaves it to the provider. */
  reasoning?: ThinkingLevel;
  thinkingBudgets?: ThinkingBudgets;
  sampling: Sampling;
  toolChoice?: ToolChoice;
  /** One tool call per answer at most. */
  serialTools: boolean;
  /** What pi-ai is asked: one lifetime of every mark it places, or none. Under the user's `auto` it is the long one while the chat is in play, the short one otherwise, and `marks` fits the rest. */
  cacheRetention: CacheRetention;
  /** How the marks pi-ai places are fitted as the request goes out (cache.ts): a mark at the shared front, and under `auto` the short lifetime for the mark that moves. Absent: they stand as placed. */
  marks?: MarkFit;
  /** The agent's opening, as its requests lay it at the head of the system prompt (`CacheShape.opening`): what Bedrock's turns keep in the system where the first message's line is deleted. */
  opening?: string;
  /** A warm read of the request is set as it goes out: whether the agent's work is still under way when it is due, and the user's margin where he names one, in milliseconds; `when`, the settings it is judged by as they stand when it falls due (`Warmable.when`). Absent: none is made. */
  warm?: { working(): boolean; margin?: number; by?: string; when(): Promise<"off" | "always" | { least: number }> };
  /** The agent session the call belongs to: its calls share the provider's prompt cache. */
  sessionId?: string;
  /** How the agent's tools are offered; absent: `auto`. */
  toolsAs?: ToolsAs;
  /** Whether the call asks the provider for an async deferred answer (`4.111`); omitted when off or unsupported. */
  deferred?: SimpleStreamOptions["deferred"];
  /** How many times a call that failed before any piece of its answer came is made again here; absent: the connection's own count, else `calls.retries`. An agent's run, whose tries are Pi Durable's attempts, sets 0. */
  retries?: number;
  /** What the loop's options carry to pi-ai as they are. */
  carried: Pick<SimpleStreamOptions, "identity" | "transport" | "maxRetryDelayMs" | "timeoutMs" | "metadata" | "onResponse" | "onProviderStreamEvent" | "onPayload">;
  /** Where the agent's run is told of a wait for the connection's throttle, or of the limit it cannot be made within; absent: nobody is told. */
  heard?(event: LayerEvent): void;
  /** Where each try that failed is told as it fails, with its facts, the stop of the call left out; absent: nobody is told. */
  tried?(failed: FailedTry): void;
  /** The characters to a token the agent's run counts its connection at, which the throttle's estimate is made at; absent: `tokens.charsPerToken`. */
  ratio?: number;
}

/** A connection's throttle as the user's settings give it, each figure by the connection's id, else its name; its calls at once its own, else every connection's. */
export function throttleOf(settings: ModelSettings, connection: Connection): Throttle {
  const set = settings.throttles.connections;
  const own = [connection.id, connection.name].flatMap((key) => (Object.hasOwn(set, key) ? [set[key]] : []));
  const requestsPerMinute = own.find((t) => t?.requestsPerMinute !== undefined)?.requestsPerMinute;
  const tokensPerMinute = own.find((t) => t?.tokensPerMinute !== undefined)?.tokensPerMinute;
  const atOnce = own.find((t) => t?.atOnce !== undefined)?.atOnce ?? settings.throttles.atOnce;
  return { ...(requestsPerMinute !== undefined ? { requestsPerMinute } : {}), ...(tokensPerMinute !== undefined ? { tokensPerMinute } : {}), ...(atOnce !== undefined ? { atOnce } : {}) };
}

/**
 * How long a call's prompts are kept, as the user's settings say it: its agent's own, as its files
 * set it for its run (`cacheRetention`, which the agent's choice carries), else its connection's,
 * by the connection's id or its name (`connections.<connection>.cacheRetention`), else every call's
 * (`calls.cacheRetention`).
 */
export function retentionOf(settings: ModelSettings, connection: Connection, own: CacheSetting | undefined): CacheSetting {
  if (own !== undefined) return own;
  const set = settings.cacheRetentions;
  for (const key of [connection.id, connection.name]) {
    const named = Object.hasOwn(set, key) ? set[key] : undefined;
    if (named !== undefined && named !== null) return named;
  }
  return settings.cacheRetention;
}

/**
 * Whether an eligible background call asks for a deferred answer (`4.111`): its agent's own
 * setting (`config.yml` `deferred`), else its connection's (`connections.<connection>.deferred`),
 * else `calls.deferred`.
 */
export function deferredSettingOf(settings: ModelSettings, connection: Pick<Connection, "id" | "name">, own: "on" | "off" | undefined): boolean {
  if (own !== undefined) return own === "on";
  const set = settings.deferredConnections;
  for (const key of [connection.id, connection.name]) {
    const named = Object.hasOwn(set, key) ? set[key] : undefined;
    if (named !== undefined && named !== null) return named === "on";
  }
  return settings.deferred;
}

/** What a keyless call carries as its key: pi-ai's OpenAI and Anthropic clients need one, and a server that asks for none ignores it. */
export const NO_KEY = "none";

/**
 * The model a call goes to: its provider's catalogue entry where it lists the model, at the address
 * the connection gives where it gives one. A compatible server's model borrows how it reasons, what
 * it takes in and its limits from the catalogue that lists it under the same name (a proxy serves
 * another provider's models); nobody's is a model of unknown limits. `listed` is pi's entry, where
 * pi lists the model; `carried`, where it does not, an earlier catalogue's (carried.ts), which then
 * shapes the call whole, as pi's own entry would.
 */
function modelFor(pi: MutableModels, kind: ProviderKind, connection: Connection, id: string): { model: Model<Api>; listed: Model<Api> | undefined; carried: Model<Api> | undefined } {
  if (kind.compatible !== undefined) {
    const { borrows } = kind.compatible;
    const api = connection.api ?? kind.apis[0];
    const baseUrl = connection.baseUrl ?? "";
    const listed = pi.getModel(borrows, id);
    const carried = listed !== undefined ? undefined : carriedModel(borrows, id);
    const lent = listed ?? carried;
    if (lent === undefined) return { model: unlistedModel(id, api, kind.id, baseUrl), listed: undefined, carried: undefined };
    const { compat, ...rest } = lent;
    // A definition's compatibility flags belong to its API: a server speaking another keeps its own.
    return { model: { ...rest, ...(lent.api === api && compat !== undefined ? { compat } : {}), api, provider: kind.id, baseUrl }, listed, carried };
  }
  const listed = pi.getModel(kind.id, id);
  const carried = listed === undefined ? carriedModel(kind.id, id) : undefined;
  // A model no catalogue lists speaks the connection's API, else the one most of its provider's models speak, at that API's address.
  const api = connection.api ?? kind.apis[0];
  const model = listed ?? carried ?? unlistedModel(id, api, kind.id, addressFor(pi.getProvider(kind.id), api));
  return { model: connection.baseUrl !== undefined ? { ...model, baseUrl: connection.baseUrl } : model, listed, carried };
}

/** An effort as the level asked of the model; null: the provider's own default. `auto` and `inherit` are the connection's own effort. */
function askedLevel(effort: ModelEffort | undefined, connection: Connection): ModelThinkingLevel | null {
  if (effort === undefined || effort === "inherit" || effort === "auto") return connection.effort ?? null;
  return effort;
}

/**
 * A model as a connection reaches it (`modelFor`), with its figures as resolved (limits.ts): its
 * window, its longest reply, what it takes in and its price, which pi-ai fits a call's room to and
 * prices it by; and the compatibility flags the connection sends it with. What one call asks beyond
 * that (its effort) is the call's own (`shapeOf`).
 */
export function modelOn(pi: MutableModels, kind: ProviderKind, connection: Connection, id: string): { model: Model<Api>; limits: ModelLimits } {
  const { model: found, listed, carried } = modelFor(pi, kind, connection, id);
  const limits = limitsOf(listed, own(connection.reported, id), own(connection.limits, id), carried);
  // pi-ai fits a call's room to the window, and an Anthropic call's to the longest reply, by these two: they are the limits as resolved, 0 where nobody knows one. It takes pictures where someone said it does.
  // It prices the call by the model's price: a catalogue's whole (its tiers with it), else the one the user entered or the server listed.
  const priced = limits.cost === null || limits.cost.from === "pi" || limits.cost.from === "earlier" ? found.cost : { input: limits.cost.input, output: limits.cost.output, cacheRead: limits.cost.cacheRead, cacheWrite: limits.cost.cacheWrite };
  let model: Model<Api> = { ...found, contextWindow: limits.contextWindow?.tokens ?? 0, maxTokens: limits.maxTokens?.tokens ?? 0, input: limits.pictures?.takes === true ? ["text", "image"] : ["text"], cost: priced };
  // On OpenAI's two APIs a system message may stand anywhere, as a chat application's custom connection sends it, and a compatible server is sent the `system` role every server knows, not OpenAI's newer `developer`. Both APIs' flags have these fields.
  // Kept over pi-ai's own flag: the user's prompt is laid in the order he gave it, a system message in the middle among it, and that order is what a request holds. pi-ai's other ways put words of its own before it ("System note:") or move it to the front, which changes what the user laid and the cached start of the request on six kinds of connection.
  // What it costs: where pi-ai knows a listed model takes no system message in the middle (`deepseek-v4-pro`), it is sent one in place all the same.
  if (model.api === "openai-completions" || model.api === "openai-responses") model = { ...model, compat: { ...(model.compat as OpenAICompletionsCompat | OpenAIResponsesCompat | undefined), supportsMidConvoSystemMessages: true, ...(kind.compatible !== undefined ? { supportsDeveloperRole: false } : {}) } };
  // Every request carries everything (see the head of this file); a connection that turns threads on gets pi-ai's own default, which is Anthropic's own endpoint alone.
  if (model.api === "anthropic-messages" && connection.messageThreads !== true) model = { ...model, compat: { ...(model.compat as AnthropicMessagesCompat | undefined), supportsMessageThreads: false } };
  return { model, limits };
}

/** The shape of a call on a choice (`CallShape`). Rejects in words that say what to do when its connection can't be used. */
export async function shapeOf(deps: Pick<CallDeps, "pi" | "book">, choice: AgentChoice): Promise<CallShape> {
  const connection = await deps.book.connection(choice.connectionId);
  if (connection === null) throw new Error(choice.connectionId === null ? "There is no default connection: add one on the Connections page, or pick one for this agent." : "This call's connection is no longer there: pick another on the Connections page.");
  const kind = kindOf(connection.provider);
  if (kind === undefined) throw new Error(`The connection "${connection.name}" names a provider that isn't offered.`);
  // A provider of classifiers alone answers rules' questions and no agent: refused by its code, which a host words.
  if (!kind.writes) throw new UnmadeCall({ code: "writes_none", data: { connection: connection.name, provider: kind.id }, words: `The connection "${connection.name}" only classifies. It answers rules' questions and writes nothing, so it cannot do this work: name a connection that writes.` });
  const id = choice.model ?? connection.model;
  if (id === undefined || id === "") throw new Error(`The connection "${connection.name}" names no model, and neither does this agent: pick one on the Connections page or in the agent's settings.`);
  const { model, limits } = modelOn(deps.pi, kind, connection, id);
  const asked = askedLevel(choice.effort, connection);
  if (asked === null) {
    // The provider's own default: pi-ai sends no switch for a level it has no value for.
    return { connection, kind, model: { ...model, thinkingLevelMap: { ...model.thinkingLevelMap, off: null } }, limits, reasoning: undefined, providerDefault: true };
  }
  const level = clampThinkingLevel(model, asked);
  return { connection, kind, model, limits, reasoning: level === "off" ? undefined : level, asked, providerDefault: false };
}

/** An owner selection must resolve without a connection stand-in. */
export const exactRoute = Symbol("exactRoute");

/**
 * The shape of an agent's call. Where the connection its definition names is no longer there, the
 * default connection stands in, with the default's own model, as today's build ran it (LumiAH
 * provider.ts:925-957); with no default either, it rejects in words that say so.
 */
export async function agentShapeOf(deps: Pick<CallDeps, "pi" | "book">, choice: AgentChoice): Promise<CallShape> {
  if (exactRoute in choice) return shapeOf(deps, choice);
  if (choice.connectionId === null || (await deps.book.connection(choice.connectionId)) !== null) return shapeOf(deps, choice);
  const standIn = await deps.book.connection(null);
  if (standIn === null) throw new Error(`The connection "${choice.connectionId}" this agent runs on is no longer there, and there is no default connection to run it on instead: add one, or pick another for this agent, on the Connections page.`);
  return { ...(await shapeOf(deps, { ...choice, connectionId: null, model: null })), standIn: { named: choice.connectionId, used: standIn.name } };
}

/** The unit `calls.toolRefusalMinutes` is in. */
const MINUTE_MS = 60_000;

/** DeepSeek's own host: a call there that continues the model's message goes to its prefix path, a beta of DeepSeek's. */
const DEEPSEEK_HOST = "api.deepseek.com";

/** A DeepSeek model at its prefix path where it is at DeepSeek's own address, as Lumiverse's DeepSeek provider sends a prefix; a proxy's address, or one already on the path, as it is. */
function onPrefixPath(model: Model<Api>): Model<Api> {
  const url = URL.parse(model.baseUrl);
  return url?.hostname === DEEPSEEK_HOST ? { ...model, baseUrl: `${url.origin}/beta` } : model;
}

/** Sets payload fields from `values`, by the payload's own name for each, leaving out any value that isn't there. */
function setAll(payload: Record<string, unknown>, values: Partial<Record<string, unknown>>, names: Readonly<Record<string, string>>): void {
  for (const [ours, theirs] of Object.entries(names)) if (values[ours] !== undefined) payload[theirs] = values[ours];
}

/** The same name for each sampling parameter: OpenAI's shapes carry each as it is named (pi-ai's `samplingParams`). */
const AS_NAMED: Readonly<Record<string, string>> = Object.fromEntries(SAMPLING_NAMES.map((name) => [name, name]));

/**
 * The sampling parameters a request of `api` carries as it goes, read where pi-ai and `changePayload`
 * put each; undefined for an API the layer does not know the request of (a test's faux one).
 */
function samplingSent(api: string, payload: unknown): Set<SamplingName> | undefined {
  const at = (record: unknown, names: Readonly<Record<string, string>>): Set<SamplingName> => new Set((Object.keys(names) as SamplingName[]).filter((name) => isRecord(record) && record[names[name] ?? name] !== undefined));
  if (!isRecord(payload)) return undefined;
  switch (api) {
    case "anthropic-messages":
      return at(payload, { temperature: "temperature", top_p: "top_p", top_k: "top_k", stop: "stop_sequences" });
    case "openai-completions":
    case "openai-responses":
    case "azure-openai-responses":
    case "openai-codex-responses":
      return at(payload, AS_NAMED);
    case "google-generative-ai":
    case "google-vertex":
      return at(payload.config, { temperature: "temperature", top_p: "topP", top_k: "topK", seed: "seed", stop: "stopSequences" });
    case "mistral-conversations":
      return at(payload, { temperature: "temperature", top_p: "topP", seed: "randomSeed", stop: "stop", frequency_penalty: "frequencyPenalty", presence_penalty: "presencePenalty" });
    case "bedrock-converse-stream":
      return at(payload.inferenceConfig, { temperature: "temperature", top_p: "topP", stop: "stopSequences" });
    case "pi-messages":
      return at(payload.options, { temperature: "temperature" });
    default:
      return undefined;
  }
}

/** What a call does to the request pi-ai built before it is sent: the sampling parameters its API names its own way, one tool per answer, the fields a passed request sent, the sign-in line, DeepSeek's prefix mark, and pictures given by address sent by it. */
interface PayloadChanges {
  sampling: Partial<Record<SamplingName, unknown>>;
  serial: boolean;
  /** The provider's own default effort: pi-ai's switch for Gemini's thinking is taken away, so Gemini decides. */
  providerDefault: boolean;
  thinking: boolean;
  /** Nobody knows how long a reply the model can write and the call asked for no room: the cap pi-ai fills in on its own (one token, for a model with no limit) is taken out, so the provider's own default stands. */
  uncapped: boolean;
  /** A call on an Anthropic sign-in, where pi-ai puts its line first in the system prompt (on no other request): the line that stands in its place, or none where it is undefined. */
  signin?: { line: string | undefined };
  /** A call to DeepSeek whose transcript ends on the model's own message: that message is marked for DeepSeek to continue it, carrying the thinking it continues only where it has some, as Lumiverse sends one. */
  prefix: boolean;
  /** The transcript holds a picture given by its web address (`PICTURE_ADDRESS`): each is sent by that address. */
  addresses: boolean;
  /** On Bedrock's Converse, how its conversation is laid in turns (transcript.ts `inTurns`): the user's first message where it would begin with the assistant's words, read as the request goes, and the agent's opening. */
  turns?: { first(): Promise<string | undefined>; opening: string | undefined };
}

/**
 * A thinking budget a body carries beside its reply's ceiling, fitted to the call's `room` by the
 * body's shape alone, whatever kind of connection sends it: the budget held back to the room less
 * what the answer keeps (`answerLeast`), and given way where that leaves less than the least room
 * for thinking (`least`, `calls.thinkingLeastTokens`). What was done, or undefined where the body was
 * left as it was. The shapes of pi-ai's bodies that carry thinking beside a ceiling, each and how it
 * is fitted:
 * - Anthropic's Messages (`thinking.budget_tokens` beside `max_tokens`; adaptive thinking,
 *   `thinking.type` "adaptive" with `output_config.effort`, has no budget): pi-ai puts the budget on
 *   top of the ceiling it is given, so the ceiling is the room and the budget held back; under the
 *   least the body goes without thinking.
 * - Bedrock's Converse (`additionalModelRequestFields.thinking.budget_tokens` beside
 *   `inferenceConfig.maxTokens`, as for a Claude model that thinks to a budget; or adaptive, or
 *   `reasoning_effort` and `reasoning.effort` for other models): as Anthropic's, its interleaved
 *   thinking's beta flag taken out with its thinking.
 * - Google's and Vertex's (`config.thinkingConfig.thinkingBudget` within `config.maxOutputTokens`,
 *   -1 for as much as the model likes; or `thinkingLevel`): the budget held back to the ceiling less
 *   the answer's least, a budget left to the model made that; under the least, pi-ai's own form of
 *   no thinking (`thinkingBudget` 0).
 * - Chat completions (a budget field, `thinking_token_budget`, `thinking_budget` or
 *   `thinking_budget_tokens`, or one in `chat_template_kwargs`, beside `max_tokens` or
 *   `max_completion_tokens`; and the effort forms: `reasoning_effort`, `reasoning`, `enable_thinking`,
 *   `thinking`): pi-ai holds the budget to the ceiling less `minAnswerTokens`, which the call gives it
 *   as the answer's least.
 * - OpenAI's Responses, Azure's and Codex's (`reasoning.effort` beside `max_output_tokens`), Mistral's
 *   (`promptMode` "reasoning" or `reasoningEffort` beside `maxTokens`) and Radius's (`options`'s
 *   `reasoningEffort` beside `maxTokens`): an effort with no budget, nothing to hold back.
 * Where the room leaves less than the least room for thinking beside the answer's least, the call
 * goes without thinking before its body is made (`fitted` in `makeCall`), on every shape, and pi-ai
 * makes each body's own form of no thinking, so nothing else in it asks for thinking. A shape added
 * that carries a budget beside its ceiling is named here, so its calls are fitted too.
 */
function fitBudget(payload: unknown, room: number, answerLeast: number, least: number): "held" | "without" | undefined {
  if (!isRecord(payload)) return undefined;
  const thinkingOf = (holder: unknown): Record<string, unknown> | undefined => (isRecord(holder) && isRecord(holder.thinking) && holder.thinking.type === "enabled" && typeof holder.thinking.budget_tokens === "number" ? holder.thinking : undefined);
  const converse = isRecord(payload.inferenceConfig) ? payload.inferenceConfig : undefined;
  const fields = isRecord(payload.additionalModelRequestFields) ? payload.additionalModelRequestFields : undefined;
  const beside: { ceiling: Record<string, unknown>; key: string; holder: Record<string, unknown> } | undefined =
    thinkingOf(payload) !== undefined && typeof payload.max_tokens === "number" ? { ceiling: payload, key: "max_tokens", holder: payload } : converse !== undefined && fields !== undefined && thinkingOf(fields) !== undefined && typeof converse.maxTokens === "number" ? { ceiling: converse, key: "maxTokens", holder: fields } : undefined;
  const thinking = beside === undefined ? undefined : thinkingOf(beside.holder);
  if (beside !== undefined && thinking !== undefined) {
    if ((beside.ceiling[beside.key] as number) <= room) return undefined;
    beside.ceiling[beside.key] = room;
    const held = Math.min(thinking.budget_tokens as number, room - answerLeast);
    if (held >= least) {
      thinking.budget_tokens = held;
      return "held";
    }
    delete beside.holder.thinking;
    // Interleaved thinking's beta asks for thinking too: it goes with it.
    if (Array.isArray(beside.holder.anthropic_beta)) {
      const kept = beside.holder.anthropic_beta.filter((flag) => typeof flag !== "string" || !flag.startsWith("interleaved-thinking"));
      if (kept.length > 0) beside.holder.anthropic_beta = kept;
      else delete beside.holder.anthropic_beta;
    }
    return "without";
  }
  // Google's: the budget lies within the ceiling; one left to the model (-1) is held as one too.
  const config = isRecord(payload.config) ? payload.config : undefined;
  const google = config !== undefined && isRecord(config.thinkingConfig) && typeof config.thinkingConfig.thinkingBudget === "number" && config.thinkingConfig.thinkingBudget !== 0 ? config.thinkingConfig : undefined;
  if (config !== undefined && google !== undefined) {
    const holds = Math.min(typeof config.maxOutputTokens === "number" ? config.maxOutputTokens : room, room) - answerLeast;
    const budget = google.thinkingBudget as number;
    if (budget > 0 && budget <= holds) return undefined;
    if (holds < least) {
      config.thinkingConfig = { thinkingBudget: 0 };
      return "without";
    }
    google.thinkingBudget = holds;
    return "held";
  }
  return undefined;
}

function changePayload(api: string, payload: unknown, changes: PayloadChanges): unknown {
  if (!isRecord(payload)) return undefined;
  const { sampling, serial, providerDefault, thinking, uncapped, signin, prefix, addresses } = changes;
  if (addresses) addressed(payload);
  const hasTools = Array.isArray(payload.tools) && payload.tools.length > 0;
  switch (api) {
    case "anthropic-messages":
      // Anthropic takes no top_p or top_k while its model thinks.
      if (!thinking) setAll(payload, sampling, { top_p: "top_p", top_k: "top_k" });
      setAll(payload, sampling, { stop: "stop_sequences" });
      if (serial && hasTools) payload.tool_choice = { ...(isRecord(payload.tool_choice) ? payload.tool_choice : { type: "auto" }), disable_parallel_tool_use: true };
      // pi-ai puts its own line first on an Anthropic sign-in's request (it signs the request as Claude Code's): the file's stands in its place.
      if (signin !== undefined && Array.isArray(payload.system) && isRecord(payload.system[0])) {
        if (signin.line !== undefined) payload.system[0] = { ...payload.system[0], text: signin.line };
        else payload.system.shift();
        if (payload.system.length === 0) delete payload.system;
      }
      break;
    case "openai-codex-responses":
      // Codex's API takes no sampling parameters but a temperature from pi-ai's options: its top_p is set here.
      setAll(payload, sampling, { top_p: "top_p" });
      changeOpenAI(payload, uncapped, serial && hasTools, prefix);
      break;
    case "openai-completions":
    case "openai-responses":
    case "azure-openai-responses":
      changeOpenAI(payload, uncapped, serial && hasTools, prefix);
      break;
    case "google-generative-ai":
    case "google-vertex": {
      const config = isRecord(payload.config) ? payload.config : {};
      setAll(config, sampling, { top_p: "topP", top_k: "topK", seed: "seed", stop: "stopSequences" });
      if (providerDefault) delete config.thinkingConfig;
      if (uncapped) delete config.maxOutputTokens;
      payload.config = config;
      break;
    }
    case "mistral-conversations":
      if (uncapped) delete payload.maxTokens;
      setAll(payload, sampling, { top_p: "topP", seed: "randomSeed", stop: "stop", frequency_penalty: "frequencyPenalty", presence_penalty: "presencePenalty" });
      if (serial && hasTools) payload.parallelToolCalls = false;
      break;
    case "bedrock-converse-stream": {
      // Bedrock's inference settings; its API has no switch for one tool call per answer, which a save refuses (book.ts).
      const inference = isRecord(payload.inferenceConfig) ? payload.inferenceConfig : {};
      setAll(inference, sampling, { top_p: "topP", stop: "stopSequences" });
      if (uncapped) delete inference.maxTokens;
      payload.inferenceConfig = inference;
      break;
    }
    case "pi-messages":
      // Radius's API carries pi-ai's own options, a temperature its one sampling parameter.
      if (uncapped && isRecord(payload.options)) delete payload.options.maxTokens;
      break;
  }
  return payload;
}

/** What a call does to a request on one of OpenAI's shapes (chat completions, and the Responses API as OpenAI, Azure and Codex serve it): the cap pi-ai filled in taken out, one tool call per answer, DeepSeek's prefix mark. */
function changeOpenAI(payload: Record<string, unknown>, uncapped: boolean, serial: boolean, prefix: boolean): void {
  if (uncapped) for (const cap of ["max_tokens", "max_completion_tokens", "max_output_tokens"]) delete payload[cap];
  if (serial) payload.parallel_tool_calls = false;
  if (prefix && Array.isArray(payload.messages)) {
    const last: unknown = payload.messages.at(-1);
    if (isRecord(last) && last.role === "assistant") {
      last.prefix = true;
      if (last.reasoning_content === "") delete last.reasoning_content;
    }
  }
}

/** What a failed call says, in plain words. */
export function failedWith(message: AssistantMessage): string {
  return failureWords(message.errorMessage ?? "The model's answer ended in an error, with no words for it.");
}

/** A call's watch for silence: told of each request sent, of each sign of life, of the answer's beginning, and let go when the call ends. */
interface SilenceWatch {
  sent(): void;
  alive(): void;
  begun(): void;
  stop(): void;
}

/** The longest a timer waits in one go: a longer delay overflows to almost none, so a longer wait is taken in turns. */
const LONGEST_TIMER = 2_147_483_647;

/**
 * Watches a call for a dead provider, and calls `silent` with what it found: `unanswered`, once a
 * request has gone `first` with no first piece of its answer (none at all where `first` is none:
 * `calls.unansweredAfterSeconds` set to no limit); `silent`, once an answer that has begun has gone
 * `ms` with nothing from its server (`calls.silentAfterSeconds`). The first wait is told only the
 * answer's beginning, a piece of text, of thinking or of a tool call, since a provider that took the
 * request and says nothing of it is a dead call however long it is kept open. From the answer's
 * beginning on, anything from the server is life: any byte of the response (a ping or a keep-alive
 * that pi-ai never passes on among them) and any event pi-ai makes of it.
 */
function silenceWatch(deps: CallDeps, ms: number | undefined, first: number | undefined, silent: (found: "unanswered" | "silent", ms: number) => void): SilenceWatch {
  let started = false;
  let last = 0;
  let sentAt = 0;
  let timer: unknown;
  let waiting: unknown;
  const check = (): void => {
    if (ms === undefined) return;
    const quiet = deps.now() - last;
    if (quiet >= ms) silent("silent", ms);
    else timer = deps.setTimeout(check, Math.min(ms - quiet, LONGEST_TIMER));
  };
  const unanswered = (): void => {
    if (first === undefined || started) return;
    const waited = deps.now() - sentAt;
    if (waited >= first) silent("unanswered", first);
    else waiting = deps.setTimeout(unanswered, Math.min(first - waited, LONGEST_TIMER));
  };
  return {
    sent() {
      if (started || first === undefined) return;
      deps.clearTimeout(waiting);
      sentAt = deps.now();
      waiting = deps.setTimeout(unanswered, Math.min(first, LONGEST_TIMER));
    },
    alive() {
      last = deps.now();
    },
    begun() {
      if (started) return;
      started = true;
      deps.clearTimeout(waiting);
      if (ms === undefined) return;
      last = deps.now();
      timer = deps.setTimeout(check, Math.min(ms, LONGEST_TIMER));
    },
    stop() {
      deps.clearTimeout(timer);
      deps.clearTimeout(waiting);
    },
  };
}

/** What a call's latest request met: the status its server answered with, that no server was reached, or a redirect refused. */
interface Wire {
  evidence?: "blocked" | "uncertain";
  discard?: () => void;
  status?: number;
  unreached?: boolean;
  /** The server answered with a redirect, which is never followed: the call wasn't made. */
  redirected?: boolean;
  /** The wait a failed request's response asked for before the next try, in milliseconds. */
  asked?: number;
  /** The category an Anthropic answer gave its refusal, from the `stop_details` of its `message_delta` event, which pi-ai's answer does not carry. */
  category?: string;
}

/**
 * The status a call's latest response answered with: as `onResponse` handed it over, else as pi-ai
 * put it on the answer's diagnostics where a client tells no hook of a failed response (Bedrock's,
 * whose SDK throws before its response reaches the hook: `bedrock_response_failure`).
 */
function statusOf(wire: Wire, ending: AssistantMessage | undefined): number | undefined {
  if (wire.status !== undefined) return wire.status;
  for (const diagnostic of ending?.diagnostics ?? []) {
    const status = diagnostic.details?.status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/**
 * Notes on `wire` the status of each response and the wait a failed one asked for, as pi-ai's
 * `onResponse` hands them over, before the caller's own hook hears them. pi-ai hands Google's failed
 * responses over with their status and no headers: their asked wait is read by the call's own fetch
 * (`callFetch`).
 */
function responseHook(wire: Wire, now: () => number, theirs: SimpleStreamOptions["onResponse"]): NonNullable<SimpleStreamOptions["onResponse"]> {
  return async (response, model) => {
    wire.status = response.status;
    const asked = response.status >= 400 ? askedWait(new Headers(response.headers), now()) : undefined;
    if (asked !== undefined) wire.asked = asked;
    await theirs?.(response, model);
  };
}

/** Notes on `wire` the category of an Anthropic refusal, from the provider's own events as pi-ai's `onProviderStreamEvent` hands them over, before the caller's own hook hears them. */
function eventHook(wire: Wire, theirs: SimpleStreamOptions["onProviderStreamEvent"]): NonNullable<SimpleStreamOptions["onProviderStreamEvent"]> {
  return (event, model) => {
    if (isRecord(event) && event.type === "message_delta" && isRecord(event.delta) && isRecord(event.delta.stop_details)) {
      const category = event.delta.stop_details.category;
      if (typeof category === "string" && category !== "") wire.category = category;
    }
    theirs?.(event, model);
  };
}

/**
 * The fetch a call's client goes out through: it follows no redirect, notes on `wire` a redirect
 * refused and a server never reached, and hands each piece of the response to `alive` as it passes.
 * With `now`, it notes the wait a failed response asked for too, where pi-ai hands its headers over to
 * no hook (Google's API).
 */
export function callFetch(fetch: typeof globalThis.fetch, wire: Wire, alive: () => void, now?: () => number, evidence?: WireEvidence): typeof globalThis.fetch {
  const watched = async (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    let response: Response;
    const bodySent = init?.body;
    if (evidence) {
      if (wire.evidence) throw new Error(wire.evidence);
      try { await evidence.check(bodySent); }
      catch (error) { wire.evidence = "blocked"; throw error; }
    }
    let pending: Promise<Response> | undefined;
    try {
      pending = fetch(input, { ...init, redirect: "error" });
      if (evidence) {
        void pending.catch(() => undefined);
        try { await evidence.transport(bodySent); }
        catch (error) {
          // Fetch already owns this attempt. Dispose even a late response and
          // never turn a failed checkpoint into a provider retry.
          wire.evidence = "uncertain";
          void pending.then(result => result.body?.cancel()).catch(() => undefined);
          throw error;
        }
      }
      response = await pending;
    } catch (error) {
      if (wire.evidence) throw error;
      if (pending && evidence) {
        // A rejected transport promise after dispatch cannot establish that
        // nothing reached the peer. Do not retry this attempt as unmade.
        wire.evidence = "uncertain";
        throw error;
      }
      const said = error instanceof Error ? `${error.name} ${error.message} ${"code" in error ? String(error.code) : ""}` : String(error);
      const redirected = REDIRECT_REFUSED.test(said);
      if (redirected) wire.redirected = true;
      wire.unreached = init?.signal?.aborted !== true && !redirected;
      throw error;
    }
    const asked = now !== undefined && response.status >= 400 ? askedWait(response.headers, now()) : undefined;
    if (asked !== undefined) wire.asked = asked;
    if (response.body === null) return response;
    const discard = evidence ? new AbortController() : undefined;
    if (discard) wire.discard = () => discard.abort();
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(piece, out) {
          alive();
          out.enqueue(piece);
        },
      }),
      discard ? { signal: discard.signal } : undefined,
    );
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return Object.assign(watched, { preconnect: fetch.preconnect });
}

/** An answer that ended before anything of it came: the call couldn't be made, or was stopped first. */
export function emptyAnswer(model: Model<Api>, stopReason: "error" | "aborted", words: string, at: number): AssistantMessage {
  return { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason, errorMessage: words, timestamp: at };
}

/** The answer a call ends on where it threw before it was made: one its connection could not make says why by its code too (`UnmadeCall`). */
export function thrownAnswer(model: Model<Api>, error: unknown, aborted: boolean, at: number): AssistantMessage {
  const made = emptyAnswer(model, aborted ? "aborted" : "error", errorWords(error), at);
  return error instanceof UnmadeCall ? { ...made, diagnostics: [{ type: error.unmade.code, timestamp: at, details: error.unmade.data }] } : made;
}

/** Ends `out` with an answer that ended in an error or a stop. */
export function endWith(out: AssistantMessageEventStream, error: AssistantMessage): void {
  out.push({ type: "error", reason: error.stopReason === "aborted" ? "aborted" : "error", error });
}

/** The words for a stop the caller's signal made, where it gave its own reason. */
function stopWords(signal: AbortSignal | undefined): string {
  return signal?.reason instanceof Error && signal.reason.message !== "" ? signal.reason.message : "The call was stopped.";
}

const STOPPED = Symbol("stopped");

/**
 * Makes one call (see the head of this file) under its terms as its caller read them, its events
 * pushed to `out` as they come: whatever happens, `out` ends with a `done` or an `error` event.
 */
export async function makeCall(deps: CallDeps, shape: CallShape, context: TranscriptContext, ask: CallAsk, terms: CallTerms, signal: AbortSignal | undefined, out: AssistantMessageEventStream, signed: Given): Promise<void> {
  const { settings, texts } = terms;
  const { connection, kind, model, limits } = shape;
  // Ends a call that went silent, beside the caller's own signal, with words that say so.
  const quiet = new AbortController();
  let watch: SilenceWatch | undefined;
  /**
   * Takes the call's listener off its signal. The signal joins the caller's, which outlives the call (an agent's run makes many), and a
   * signal keeps every listener it was given until it ends: one left on it would keep this whole call, its prompt among it, for as long.
   */
  let unhook: (() => void) | undefined;
  /** Its hold on its connection's throttle, and what it spent as its provider reported it, which the hold settles with. */
  let hold: Hold | undefined;
  let spent: number | undefined;
  /** The request's size as its provider counted it (what it sent, read and wrote to the cache), where its answer has come: what a warm read of it is reckoned on. */
  let reported: number | undefined;
  const spending = (answer: AssistantMessage): void => {
    const { input, cacheRead, cacheWrite, output } = answer.usage;
    if (input + cacheRead + cacheWrite + output > 0) spent = input + cacheRead + cacheWrite + output;
    if (input + cacheRead + cacheWrite > 0) reported = input + cacheRead + cacheWrite;
  };
  const secrets = (): Promise<string[]> => deps.book.secretValues().catch(() => []);
  /** Pi's verdict on the answer the latest try ended with, as pi-ai gave it, before any of its words are rewritten or cut (`isContextOverflow`, given the model's window): a request too long for its model. Handed on with the facts (`FailureFacts.overflow`). */
  let overflow = false;
  /** The latest try's answer was one its provider cut to fit (`cutToFitOf`): judged too long whatever its words. */
  let cutToFit = false;
  const judge = (answer: AssistantMessage): void => {
    overflow = cutToFit || (answer.stopReason === "error" && isContextOverflow(answer, model.contextWindow > 0 ? model.contextWindow : undefined));
  };
  /** How an answer that ended in an error or a stop goes on: in the words of whatever ended it. */
  const failure = async (message: AssistantMessage): Promise<AssistantMessage> => {
    if (signal?.aborted === true) return { ...message, content: [...message.content], stopReason: "aborted", errorMessage: message.errorMessage ?? stopWords(signal) };
    // The silence's own words, which hold no secret.
    if (quiet.signal.aborted) return { ...message, content: [...message.content], stopReason: "error", errorMessage: errorWords(quiet.signal.reason) };
    // A redirect is never followed: the call wasn't made, and its answer says so by its code too.
    if (wire.redirected === true) return { ...message, content: [...message.content], stopReason: "error", errorMessage: `The call wasn't made: ${REDIRECT_WORDS}`, diagnostics: [...(message.diagnostics ?? []), { type: "redirected" satisfies UnmadeCode, timestamp: deps.now() }] };
    return { ...message, content: [...message.content], stopReason: "error", errorMessage: redact(failedWith(message), await secrets(), settings) };
  };
  /** What its latest request met; and whether a request went out at all, so a failure before one is a call never made. */
  const wire: Wire = {};
  let sending = false;
  /** What the layer knew of the latest request's failure besides its words: with `ending`, the answer it ended in, its provider's stop reason, and for a refusal the category its provider gave. */
  const factsOf = (ending?: AssistantMessage): FailureFacts => {
    const stop = ending?.rawStopReason;
    const category = stop === "refusal" ? wire.category : undefined;
    return {
      ...(statusOf(wire, ending) !== undefined ? { status: statusOf(wire, ending) } : {}),
      ...(wire.unreached === true ? { unreached: true } : {}),
      ...(quiet.signal.aborted ? { silent: true } : {}),
      ...(!sending || wire.redirected === true || wire.evidence === "blocked" ? { unmade: true } : {}),
      ...(wire.asked !== undefined ? { asked: wire.asked } : {}),
      ...(connection.retries !== undefined ? { retries: connection.retries } : {}),
      ...(stop !== undefined ? { stop } : {}),
      ...(category !== undefined ? { category } : {}),
      ...(overflow ? { overflow: true } : {}),
      ...(cutToFit ? { cutToFit: true } : {}),
    };
  };
  /** An answer that ends in a failure carries what the layer knew of it (`FACTS`, `withFacts`), by which its run sorts it and decides whether to make it again: kept with the answer wherever it is kept, so a decision read later from the record of a run's tries reads it too. */
  const withItsFacts = (ending: AssistantMessage): AssistantMessage => {
    if (ending.stopReason !== "error") return ending;
    if (wire.evidence) ending = { ...ending, errorMessage: "", diagnostics: [
      { type: "rph.evidence", timestamp: deps.now(), details: { state: wire.evidence } },
    ] };
    return withFacts(ending, factsOf(ending), deps.now());
  };
  try {
    if (signal?.aborted === true) return endWith(out, emptyAnswer(model, "aborted", stopWords(signal), deps.now()));
    // Its run is told the call is priced, where anybody knows the model's price: the cost pi-ai reckons of it is then a cost, not a nothing.
    if (limits.cost !== null) ask.heard?.({ kind: "priced", price: model.cost });
    // A call its connection could not sign is not made: its provider's auth said why (unmade.ts).
    if (signed.unmade !== undefined) throw new UnmadeCall(signed.unmade);
    const { apiKey, headers } = signed;
    // Shared per-connection long-429 quota cooldown circuit breaker: fail fast without hitting the network while the active credential's cooldown stands.
    const cooldownKey = cooldownKeyOf(deps.user, connection.id, signed);
    const cooled = deps.cooldowns?.active(cooldownKey, deps.now());
    if (cooled !== undefined) {
      const now = deps.now();
      const remaining = Math.max(1, cooled.until - now);
      const words = cooled.words !== "" ? cooled.words : "429: Rate limit exceeded.";
      ask.tried?.({ connection: connection.name, model: model.id, failure: "credit", status: 429, tries: 0, retries: 0, retried: false, asked: remaining });
      const answer = withFacts(emptyAnswer(model, "error", words, now), { status: 429, asked: remaining, unmade: true, ...(connection.retries !== undefined ? { retries: connection.retries } : {}) }, now);
      return endWith(out, answer);
    }
    // Every count of the call is made at the ratio its run counts it at, else its connection's own reports', else `tokens.charsPerToken`.
    const ratio = ask.ratio ?? deps.ratioOf(connection.name) ?? settings.charsPerToken;
    // A call never asks more room than its model can write; with no room asked, the model's longest reply, where anybody knows it.
    const most = limits.maxTokens?.tokens;
    const room = ask.maxTokens !== undefined ? Math.min(ask.maxTokens, most ?? Number.POSITIVE_INFINITY) : most;
    if (room === undefined && model.api === "anthropic-messages") throw new Error(`Nobody has said how long a reply "${model.id}" can write, and Anthropic's API must be told: enter it for the connection "${connection.name}" on the Connections page.`);
    // A level asked is the nearest the model has; none asked is no thinking, or the provider's own default where the agent's effort leaves it to the provider.
    // A level its provider refused for this model within the set time is passed over for the next one down it has, and the agent's run is told (effort.ts).
    const asked = ask.reasoning === undefined ? undefined : clampThinkingLevel(model, ask.reasoning);
    const refusedAt = (at: ModelThinkingLevel): string => JSON.stringify([connection.id, model.id, at]);
    let level = asked;
    while (level !== undefined && level !== "off" && deps.refusals.stands(refusedAt(level), deps.now(), settings.effortRefusalMinutes * MINUTE_MS)) level = levelBelow(model, level);
    let reasoning = level === undefined || level === "off" ? undefined : level;
    const leftToProvider = ask.reasoning === undefined && shape.providerDefault;
    // The APIs whose adapters take sampling parameters as pi-ai's `samplingParams`.
    const openAI = model.api === "openai-completions" || model.api === "openai-responses" || model.api === "azure-openai-responses";
    // The numbers of thinking tokens the user set, the connection's own over the general ones: given to pi-ai only where he set one.
    const set = budgetsOf(settings, connection);
    // An Anthropic model that thinks to a budget gets the budget on top of the room it was asked for; the budget is taken out of the room instead, so the call writes no more than it was allowed.
    // Undefined where the room holds less than the least room for thinking (`calls.thinkingLeastTokens`) beside what the answer keeps (`calls.answerLeastTokens`): the thinking then gives way (`fitted`). Every other kind whose body carries a budget beside its ceiling is fitted on that body as it goes (`fitBudget`).
    const leastThinking = settings.thinkingLeastTokens;
    const budgetAt = (thinksAt: ThinkingLevel | undefined): Pick<SimpleStreamOptions, "maxTokens" | "thinkingBudgets"> | undefined => {
      const budgetLevel = clampReasoning(thinksAt);
      if (room !== undefined && thinksAt !== undefined && budgetLevel !== undefined && model.api === "anthropic-messages" && !compatSays(model, "forceAdaptiveThinking")) {
        const own = set[budgetLevel];
        // A number the user set is sent as he set it where the room holds it beside what the answer keeps, under the least or not; where the room holds less of it, as much as it holds; where that is under the least, the call goes as with no number set.
        const answer = settings.answerLeastTokens;
        if (own !== undefined) {
          const holds = room - answer;
          if (own <= holds) return { maxTokens: room - own, thinkingBudgets: { [budgetLevel]: own } };
          if (holds >= leastThinking) return { maxTokens: room - holds, thinkingBudgets: { [budgetLevel]: holds } };
        }
        const thinking = Math.min(ask.thinkingBudgets?.[budgetLevel] ?? DEFAULT_THINKING_BUDGETS[budgetLevel] ?? leastThinking, room - answer);
        if (thinking >= leastThinking) return { maxTokens: room - thinking, thinkingBudgets: { [budgetLevel]: thinking } };
        return undefined;
      }
      // Elsewhere pi-ai is given the numbers the user set (Google's API takes them), and keeps its own for the rest.
      return { ...(room === undefined ? {} : { maxTokens: room }), ...(Object.keys(set).length > 0 ? { thinkingBudgets: set } : {}) };
    };
    // A call whose room holds less than the least room for thinking beside its answer's least goes without thinking, its whole room the answer's: never with pi-ai's own budget on top of the room. Said once for the connection's model in its log, with that least.
    const withoutThinking = (): void => {
      const said = JSON.stringify([connection.id, model.id, "thinking"]);
      if (deps.dropped.has(said)) return;
      deps.dropped.add(said);
      deps.warn("A call went without thinking: its room leaves no thinking budget its provider takes once the answer's least is kept.", { connection: connection.name, model: model.id, ...(room !== undefined ? { room } : {}), answerLeastTokens: settings.answerLeastTokens, thinkingLeastTokens: leastThinking });
    };
    // On every kind, a budget or an effort shares the reply's ceiling with the answer: where the room leaves less than the least room for thinking beside the answer's least, the thinking gives way.
    const leaves = (thinksAt: ThinkingLevel | undefined): boolean => thinksAt === undefined || room === undefined || room - settings.answerLeastTokens >= leastThinking;
    const fitted = (thinksAt: ThinkingLevel | undefined): { reasoning: ThinkingLevel | undefined; budget: Pick<SimpleStreamOptions, "maxTokens" | "thinkingBudgets"> } => {
      const budget = budgetAt(thinksAt);
      if (budget !== undefined && leaves(thinksAt)) return { reasoning: thinksAt, budget };
      withoutThinking();
      return { reasoning: undefined, budget: room === undefined ? {} : { maxTokens: room } };
    };
    const first = fitted(reasoning);
    reasoning = first.reasoning;
    const budget = first.budget;

    // The sampling parameters its provider takes; the rest are left out. OpenAI's reasoning models refuse a temperature or a top_p.
    const taken: Partial<Record<SamplingName, unknown>> = {};
    for (const name of samplingTaken(kind, model.api)) if (ask.sampling[name] !== undefined) taken[name] = ask.sampling[name];
    if (speaksResponses(model.api) && model.reasoning) {
      delete taken.temperature;
      delete taken.top_p;
    }
    const { temperature, ...rest } = taken;
    // The tools loaded by search as this call's own model takes them (tool-changes.ts), whichever model its agent loaded them on.
    const given = answered(declaredFor(context.messages, model), texts.emptyAnswer, texts.picturesAnswer);
    /** The transcript as sent, its tools native or as text. */
    const sent = (toolsText: boolean): Message[] => inPlace(toolsText ? asText(given, texts.toolsText) : given, keepsSystemInPlace(model), texts.markNote);
    // Tools go as text where the agent's definition says so, or where its model's connection refused native tools within the set time.
    const offersTools = getCurrentTools(context.messages).length > 0;
    const refusal = JSON.stringify([connection.id, model.id]);
    let toolsAsText = offersTools && (ask.toolsAs === "text" || (ask.toolsAs !== "native" && deps.refusals.stands(refusal, deps.now(), settings.toolRefusalMinutes * MINUTE_MS)));
    let messages = sent(toolsAsText);
    // A transcript that ends on the model's own message: DeepSeek is asked to continue it, on its prefix path.
    const prefix = kind.id === "deepseek" && context.messages.at(-1)?.role === "assistant";
    // The model as pi-ai is given it carries the count the harness makes (the connection's characters to a token as the call goes, a picture at `tokens.pictureTokens`), so pi-ai fits the reply's room to the request as the harness counts it.
    const counted: Model<Api> = { ...model, estimate: estimateAt(ratio, settings.pictureTokens) };
    const sentTo = prefix ? onPrefixPath(counted) : counted;
    // Under the provider's own default its model may think, so what thinking refuses is left out then too.
    const changes: PayloadChanges = {
      sampling: openAI ? {} : rest,
      serial: ask.serialTools,
      providerDefault: leftToProvider,
      thinking: reasoning !== undefined || leftToProvider,
      uncapped: room === undefined,
      ...(connection.auth === "signin" && kind.id === "anthropic" && model.api === "anthropic-messages" ? { signin: { line: texts.signinLine } } : {}),
      prefix,
      addresses: holdsAddress(context.messages),
      ...(model.api === "bedrock-converse-stream" ? { turns: { first: texts.firstMessage, opening: ask.opening } } : {}),
    };
    const watching = silenceWatch(deps, settings.silentAfter, settings.unansweredAfter, (found, waited) =>
      quiet.abort(
        new Error(
          found === "silent"
            ? `The model went silent: nothing came from its server for ${durationWords(waited)} after its answer began, so the stream was ended. ${settingWords(MODELS.silentAfter)} says how long an answer may go silent.`
            : `The model gave no answer: nothing of one came for ${durationWords(waited)} after the call was sent, so the call was ended. ${settingWords(MODELS.unansweredAfter)} says how long a call may wait for its answer to begin.`,
        ),
      ),
    );
    watch = watching;
    const ended = signal === undefined ? quiet.signal : AbortSignal.any([signal, quiet.signal]);
    const theirs = ask.carried.onPayload;
    /** The request as it goes out: pi-ai's, changed as the call needs, replaced where the caller's own hook replaces it, its thinking budget fitted to the call's room by its shape, and its cache marks fitted. */
    const shaped = async (payload: unknown, sent: Model<Api>, how: PayloadChanges): Promise<unknown> => {
      const changed = changePayload(model.api, payload, how) ?? payload;
      // Bedrock's conversation in turns: the notices' file is read here, for this API alone.
      if (how.turns !== undefined && isRecord(changed)) inTurns(changed, await how.turns.first(), how.turns.opening);
      const going = (await theirs?.(changed, sent)) ?? changed;
      if (room !== undefined && fitBudget(going, room, settings.answerLeastTokens, leastThinking) === "without") withoutThinking();
      if (ask.marks !== undefined) fitMarks(model.api, going, ask.marks);
      // An SDK may read the environment as it sends (the AWS SDK resolves its settings then): what would steer the request is taken out as it is let go.
      deps.unsteer();
      // A sampling value set that is not in the request as it goes (its connection's API takes none of it, or its model refuses it as it is asked) was not sent: said once for the connection and the value's name.
      const placed = samplingSent(model.api, going);
      const unsaid = placed === undefined ? [] : (Object.keys(ask.sampling) as SamplingName[]).filter((name) => ask.sampling[name] !== undefined && !placed.has(name) && !deps.dropped.has(JSON.stringify([connection.id, name])));
      if (unsaid.length > 0) {
        for (const name of unsaid) deps.dropped.add(JSON.stringify([connection.id, name]));
        deps.warn("A sampling value is set that its connection's API or its model does not take; it is not sent.", { connection: connection.name, api: model.api, names: unsaid });
      }
      return going;
    };
    const deferred = ask.deferred !== undefined && ask.deferred !== false && supportsDeferred(deps.pi, kind) ? ask.deferred : undefined;
    // The SDK owns transport on Bedrock. Strip any inherited fetch too, including on a warm read.
    let evidence = ask.evidence;
    let prepared = false;
    const transport = (given: SimpleStreamOptions, trace: Wire, alive: () => void, observe = () => evidence): SimpleStreamOptions => {
      const { fetch: _fetch, ...options } = given;
      // A provider continuation can restore history outside the verified
      // ContextView or rewrite the body after onPayload.
      if (observe()) options.disableContinuation = true;
      if (Object.hasOwn(NO_FETCH, model.api)) return options;
      const clock = model.api === "google-generative-ai" ? deps.now : undefined;
      const fetch = callFetch(deps.fetch, trace, alive, clock);
      if (!observe()) return { ...options, fetch };
      const observed: typeof fetch = Object.assign(
        (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
          callFetch(deps.fetch, trace, alive, clock, observe())(input, init),
        { preconnect: fetch.preconnect },
      );
      return { ...options, fetch: observed };
    };
    const options: SimpleStreamOptions = {
      ...transport(ask.carried, wire, watching.alive),
      ...(deferred !== undefined ? { deferred } : {}),
      signal: ended,
      onResponse: responseHook(wire, deps.now, async (response, model) => {
        try { await evidence?.response(response.status); }
        catch (error) { wire.evidence = "uncertain"; wire.discard?.(); throw error; }
        finally { delete wire.discard; }
        await ask.carried.onResponse?.(response, model);
      }),
      // Anthropic's API names a refusal's category in its stream, which pi-ai's answer does not carry: its events are read for it.
      onProviderStreamEvent: eventHook(wire, ask.carried.onProviderStreamEvent),
      ...budget,
      // The user's margins of a reply's room and the answer's room beside its thinking, in place of pi-ai's own numbers.
      contextMargin: { tokens: settings.roomMarginTokens, share: settings.roomMarginShare, leastReply: settings.roomMarginLeastReply },
      minAnswerTokens: settings.answerLeastTokens,
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(typeof temperature === "number" ? { temperature } : {}),
      ...(openAI && Object.keys(rest).length > 0 ? { samplingParams: rest } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(headers !== undefined ? { headers } : {}),
      ...(signed.env !== undefined ? { env: signed.env } : {}),
      ...(signed.identity !== undefined ? { identity: signed.identity } : {}),
      // pi-ai's clients wait ten minutes for a response's headers unless told otherwise; a call here waits on its own watch for silence, and its caller's signal.
      timeoutMs: ask.carried.timeoutMs ?? LONGEST_TIMER,
      // Codex's API prefers a websocket, which goes past the layer's own fetch: its calls go as a stream of events over it, so that a redirect is refused and its life is read by its bytes as every call's is.
      ...(model.api === "openai-codex-responses" ? { transport: "sse" as const } : {}),
      ...(ask.toolChoice !== undefined && !toolsAsText ? { toolChoice: ask.toolChoice } : {}),
      cacheRetention: ask.cacheRetention,
      ...(ask.sessionId !== undefined ? { sessionId: sessionKey(deps.user, ask.sessionId) } : {}),
      maxRetries: 0,
      // The caller sees the request as it is sent, after the changes, and may replace it; the cache's marks are fitted last. What it asks of the provider's cache is told to the agent's run as it goes, and a warm read of it is set.
      onPayload: async (payload, sent) => {
        const going = await shaped(payload, sent, changes);
        if (evidence) {
          try {
            if (prepared) evidence = await evidence.repeat();
            await evidence.payload(going, sent.api);
            if (Object.hasOwn(NO_FETCH, model.api)) await evidence.check();
            prepared = true;
          } catch (error) { wire.evidence = "blocked"; throw error; }
        }
        const { soonest, ...asks } = cacheAsked(ask.cacheRetention, going, sentTo, options);
        ask.heard?.(asks);
        if (soonest !== undefined && deferred === undefined) warmed(soonest);
        return going;
      },
    };
    /**
     * Sets the warm read of the request that just went out (warm.ts): the same request, asked for one token, shaped as this one
     * was, with a place of its own in the connection's throttle and a fetch of its own, so that nothing of it touches the call.
     */
    const warmed = (soonest: number): void => {
      const { warm, heard, sessionId } = ask;
      if (deps.warmer === undefined || warm === undefined || heard === undefined || sessionId === undefined) return;
      deps.warmer.sent({
        session: sessionKey(deps.user, sessionId),
        ...(warm.by !== undefined ? { by: warm.by } : {}),
        soonest,
        ...(warm.margin !== undefined ? { margin: warm.margin } : {}),
        model: sentTo,
        priced: limits.cost !== null,
        options,
        working: warm.working,
        when: warm.when,
        size: () => (reported !== undefined ? { tokens: reported, counted: "reported" as const } : { tokens: promptTokens(messages, ratio, settings.pictureTokens), counted: "estimated" as const }),
        heard,
        read: async (reading) => {
          if (deps.cooldowns?.active(cooldownKey, deps.now()) !== undefined) return emptyAnswer(model, "aborted", `The warm read was not made: the connection "${connection.name}" is cooling down after a quota limit.`, deps.now());
          const taken = await deps.throttles.take(connection.id, throttleOf(settings, connection), promptTokens(messages, ratio, settings.pictureTokens) + 1, reading.signal ?? new AbortController().signal, () => () => undefined);
          if (taken === undefined || "tooBig" in taken) return emptyAnswer(model, "aborted", `The warm read was not made: the connection "${connection.name}" had no room for it.`, deps.now());
          let used: number | undefined;
          try {
            // The one-token cap stands even where the call itself asked for no room and its cap was taken out.
            const warmEvidence = await ask.evidence?.repeat(true);
            const warmWire: Wire = {};
            const answer = await deps.request(sentTo, { messages }, {
              ...transport(reading, warmWire, () => undefined, () => warmEvidence),
              onResponse: async (response, model) => {
                try { await warmEvidence?.response(); }
                catch (error) { warmWire.discard?.(); throw error; }
                await ask.carried.onResponse?.(response, model);
              },
              onProviderStreamEvent: ask.carried.onProviderStreamEvent,
              onPayload: async (payload, sent) => {
                const going = await shaped(payload, sent, { ...changes, uncapped: false });
                await warmEvidence?.payload(going);
                if (Object.hasOwn(NO_FETCH, model.api)) await warmEvidence?.check();
                return going;
              },
            }).result();
            const { input, cacheRead, cacheWrite, output } = answer.usage;
            if (input + cacheRead + cacheWrite + output > 0) used = input + cacheRead + cacheWrite + output;
            return answer.stopReason === "error" ? { ...answer, errorMessage: redact(failedWith(answer), await secrets(), settings) } : answer;
          } finally {
            taken.hold.settle(used);
          }
        },
      });
    };
    // The call goes at a lower level than it asked, where its provider refused that one: its budget with it, and the agent's run is told.
    const lowered = (to: ModelThinkingLevel): void => {
      level = to;
      const at = fitted(to === "off" ? undefined : to);
      reasoning = at.reasoning;
      changes.thinking = reasoning !== undefined || leftToProvider;
      delete options.reasoning;
      delete options.thinkingBudgets;
      Object.assign(options, at.budget, reasoning !== undefined ? { reasoning } : {});
      if (asked !== undefined) ask.heard?.({ kind: "effort_lowered", connection: connection.name, model: model.id, asked, sent: to });
    };
    if (asked !== undefined && level !== undefined && level !== asked) lowered(level);

    // Its connection's throttle: a place among its calls at once, then room in its minute, each waited for; the agent's run is told of each wait. A call bigger than the whole minute is not made, and the run is told that limit.
    const waited = (wait: "minute" | "place"): (() => void) => {
      const since = deps.now();
      ask.heard?.({ kind: "connection_wait", connection: connection.name, for: wait });
      return () => ask.heard?.({ kind: "connection_wait", connection: connection.name, for: wait, ms: deps.now() - since });
    };
    const throttled = await deps.throttles.take(connection.id, throttleOf(settings, connection), promptTokens(messages, ratio, settings.pictureTokens) + (budget.maxTokens ?? 0), ended, waited);
    if (throttled === undefined) return endWith(out, await failure(emptyAnswer(model, "aborted", stopWords(signal), deps.now())));
    if ("tooBig" in throttled) {
      const { max, value } = throttled.tooBig;
      ask.heard?.({ kind: "limit", hit: { limit: "tokensPerMinute", per: "connection", max, value, connection: connection.name } });
      throw new Error(`This call comes to about ${value} tokens, more than the ${max} a minute the connection "${connection.name}" takes, so it was not made. ${settingWords(MODELS.tokensPerMinute)} says how many it takes.`);
    }
    hold = throttled.hold;

    // The stream ends the moment the signal or the silence does, whether or not pi-ai's own end has come yet.
    const { promise: stopped, resolve: stop } = Promise.withResolvers<typeof STOPPED>();
    if (ended.aborted) stop(STOPPED);
    else {
      const onEnded = (): void => stop(STOPPED);
      ended.addEventListener("abort", onEnded, { once: true });
      unhook = () => ended.removeEventListener("abort", onEnded);
    }
    /** Ends `out` with `ending`, the silence's wait let go first, so that nothing of the call waits once its answer has ended. */
    const close = (ending: AssistantMessage): void => {
      watching.stop();
      spending(ending);
      endWith(out, withItsFacts(ending));
    };
    /** The answer as the failed call it is where its provider cut its request to fit (`cutToFitOf`), noted so for the facts it carries; none for any other. */
    const cutOf = (answer: AssistantMessage): AssistantMessage | undefined => {
      const cut = cutToFitOf(answer, model.contextWindow);
      if (cut !== undefined) cutToFit = true;
      return cut;
    };
    /** One go at the call: `out` ended, or the failure of a go that received nothing, which may be made again. */
    const attempt = async (): Promise<AssistantMessage | undefined> => {
      // Each try is judged on its own answer.
      overflow = false;
      cutToFit = false;
      watching.sent();
      const events = deps.request(sentTo, { messages }, options);
      const iterator = events[Symbol.asyncIterator]();
      /** The answer as far as it came. */
      let partial: AssistantMessage | undefined;
      // pi-ai's `start` is held until something of the answer comes, so that a call made again never begins its answer twice.
      let start: AssistantMessageEvent | undefined;
      let received = false;
      const receive = (): void => {
        if (received) return;
        received = true;
        if (start !== undefined) out.push(start);
      };
      for (;;) {
        const next = await Promise.race([iterator.next(), stopped]);
        if (next === STOPPED) {
          void iterator.return?.();
          close(await failure(partial ?? emptyAnswer(model, "aborted", stopWords(signal), deps.now())));
          return undefined;
        }
        if (next.done === true) break;
        const event = next.value;
        watching.alive();
        // The answer has begun: a piece of text, of thinking or of a tool call, or a tool call given whole.
        if (event.type === "toolcall_start" || ((event.type === "text_delta" || event.type === "thinking_delta" || event.type === "toolcall_delta") && event.delta !== "")) watching.begun();
        // An answer that stopped empty for a reason its upstream calls a failure is the failed call it is (empty-stop.ts), and so is one its provider cut to fit (`cutToFitOf`).
        const failed = event.type === "error" ? event.error : event.type === "done" ? (emptyStopFailure(event.message) ?? cutOf(event.message)) : undefined;
        if (failed !== undefined) {
          if (!received) return failed;
          judge(failed);
          close(await failure(failed));
          return undefined;
        }
        if ("partial" in event) partial = event.partial;
        if (event.type === "start" && !received) {
          start = event;
          continue;
        }
        receive();
        if (event.type === "done") {
          watching.stop();
          // Tools as text: the calls the answer's text holds are made its calls.
          const answer = toolsAsText && event.message.stopReason !== "deferred" ? withWrittenCalls(event.message, context.messages, deps.id) : event.message;
          spending(answer);
          out.push(answer === event.message ? event : { ...event, reason: "toolUse", message: answer });
          return undefined;
        }
        out.push(event);
      }
      const answered = await events.result();
      const result = emptyStopFailure(answered) ?? cutOf(answered) ?? answered;
      if (result.stopReason === "error" || result.stopReason === "aborted") {
        if (!received) return result;
        judge(result);
        close(await failure(result));
        return undefined;
      }
      receive();
      watching.stop();
      spending(result);
      out.end(toolsAsText && result.stopReason !== "deferred" ? withWrittenCalls(result, context.messages, deps.id) : result);
      return undefined;
    };

    /** One go at the call, its resends at once with tools as text or at a lower effort inside it, which are no tries: `out` ended, or the failure of a go that received nothing. */
    const go = async (): Promise<AssistantMessage | undefined> => {
      delete wire.status;
      delete wire.unreached;
      delete wire.asked;
      delete wire.redirected;
      delete wire.category;
      const failed = await attempt();
      if (failed === undefined || wire.evidence) return failed;
      // The try ended: the wait for its answer to begin ends with it, so nothing waits on a request no longer out; the next try starts its own.
      watching.stop();
      // A provider that refuses native tools is sent the same call at once with them as text, and its model is offered them so until the set time has passed.
      if (offersTools && !toolsAsText && ask.toolsAs !== "native" && refusesTools(failed.errorMessage)) {
        deps.refusals.note(refusal, deps.now());
        toolsAsText = true;
        messages = sent(true);
        delete options.toolChoice;
        return go();
      }
      // A provider that refuses the thinking level asked is sent the same call at once at the next level down its model has, `off` at the last; the refused level is passed over until the set time has passed.
      if (level !== undefined && level !== "off" && !ended.aborted && refusesEffort(failed.errorMessage)) {
        deps.refusals.note(refusedAt(level), deps.now());
        lowered(levelBelow(model, level));
        return go();
      }
      // Pi's verdict on the answer the try ended with, as pi-ai gave it: a request too long for its model, whatever its status.
      judge(failed);
      return failed;
    };

    const again = retryTermsOf(settings);
    /** The failure the latest try ended in, where it did; pi-ai's engine is told only that it failed. */
    let last: AssistantMessage | undefined;
    /** The tries made, and whether the latest one that failed was told. */
    let tries = 0;
    let told = false;
    const tell = (broke: CallFailure, retries: number, wait: number | undefined): void => {
      told = true;
      ask.tried?.({ connection: connection.name, model: model.id, failure: broke.kind, ...(broke.status !== undefined ? { status: broke.status } : {}), tries, retries, retried: wait !== undefined, ...(wait !== undefined ? { wait } : {}), ...(broke.asked !== undefined ? { asked: broke.asked } : {}) });
    };
    // Its status is the one its response gave (`Wire.status`), else the one its words lead with; a refusal is made again as `calls.refusalRetries` says, any other as its connection's count says, else `calls.retries`; a run that makes it again itself said 0.
    const brokeOf = (failed: AssistantMessage): { broke: CallFailure; retries: number } => {
      const broke = failureOf(failureWords(failed.errorMessage ?? ""), factsOf(failed), again);
      return { broke, retries: ask.retries ?? retriesOf(again, broke, connection.retries) };
    };
    sending = true;
    // pi-ai's engine of tries for a whole call, its decision the user's.
    const settled = await retryAssistantCall<{ stopReason: "stop" | "error" | "aborted" }>(
      async () => {
        tries += 1;
        told = false;
        last = await go();
        return { stopReason: last === undefined ? "stop" : "error" };
      },
      { enabled: true, maxRetries: ask.retries ?? Math.max(again.refusals, connection.retries ?? again.retries), baseDelayMs: again.wait },
      ended,
      {
        decide: (_failed, attempt) => {
          if (last === undefined || ended.aborted || wire.evidence) return undefined;
          const tried = attempt - 1;
          const { broke, retries } = brokeOf(last);
          const wait = retried(again, broke, tried, retries) ? retryWait(again, tried, broke.asked) : undefined;
          tell(broke, retries, wait);
          return wait;
        },
        sleep: sleepOn(deps),
      },
    );
    if (settled.stopReason === "stop") return;
    // A stop during the wait before a try.
    if (settled.stopReason === "aborted" || last === undefined) return endWith(out, await failure(emptyAnswer(model, "aborted", stopWords(signal), deps.now())));
    // The last try, where pi-ai's engine had no try left to ask about it.
    const { broke, retries } = brokeOf(last);
    if (!told && !ended.aborted) tell(broke, retries, undefined);
    const endedAnswer = await failure(last);
    if (!ended.aborted && broke.status === 429 && broke.kind === "credit" && broke.asked !== undefined && broke.asked > again.most) {
      deps.cooldowns?.note(cooldownKey, deps.now(), broke.asked, endedAnswer.errorMessage ?? "");
    }
    return endWith(out, withItsFacts(endedAnswer));
  } catch (error) {
    if (signal?.aborted === true) return endWith(out, emptyAnswer(model, "aborted", stopWords(signal), deps.now()));
    // Whatever words leave here, no key, token or header's value the layer holds is in them; a connection that broke is said in plain words.
    const made = emptyAnswer(model, "error", networkWords(errorWords(error)), deps.now());
    // A call its connection could not sign says why by its code too.
    const thrown = error instanceof UnmadeCall ? { ...made, diagnostics: [{ type: error.unmade.code, timestamp: made.timestamp, details: error.unmade.data }] } : made;
    judge(thrown);
    endWith(out, withItsFacts({ ...thrown, errorMessage: redact(thrown.errorMessage ?? "", await secrets(), settings) }));
  } finally {
    watch?.stop();
    unhook?.();
    hold?.settle(spent);
    // A call that ended before its request went out was no call; its run hears so before it reads the end.
    if (!sending) ask.heard?.({ kind: "call_unmade" });
  }
}

/** The numbers of thinking tokens the user set for a connection's calls, by level: its own (by its id, then its name) over the general ones; a level with none set is left out. */
function budgetsOf(settings: ModelSettings, connection: Connection): ThinkingBudgets {
  const byConnection = settings.connectionThinkingBudgets;
  const own = [connection.id, connection.name].flatMap((key) => (Object.hasOwn(byConnection, key) ? [byConnection[key]] : []));
  const out: ThinkingBudgets = {};
  for (const level of ["minimal", "low", "medium", "high"] as const) {
    const value = own.map((o) => o?.[level]).find((v) => v !== null && v !== undefined) ?? settings.thinkingBudgets[level];
    if (value !== null && value !== undefined) out[level] = value;
  }
  return out;
}

/** The sampling a stream function's options ask for, by its usual names: `temperature`, and the rest in `samplingParams`. */
function samplingOf(options: SimpleStreamOptions): Sampling {
  const out: Sampling = {};
  const params = options.samplingParams ?? {};
  for (const name of SAMPLING_NAMES) {
    const value = name === "temperature" && options.temperature !== undefined ? options.temperature : params[name];
    if (name === "stop") {
      const stop = typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : [];
      if (stop.length > 0) out.stop = stop;
    } else if (typeof value === "number" && Number.isFinite(value)) Object.assign(out, { [name]: value });
  }
  return out;
}

/**
 * What pi-ai is asked to keep a call's prompts for, how its marks are fitted and whether a warm
 * read of it is set (series 1.2's plan, its section 5.1), from the user's settings and what the
 * agent's run knows (`LayerOptions.cache`). The setting is the definition's own, else, for an agent
 * that makes one call (`CacheShape.oneCall`), none; else the connection's, else every call's
 * (`retentionOf`). Under `auto` pi-ai is asked the long lifetime
 * while the chat is in play and the mark that moves with every call is given the short one, and
 * the short one of everything otherwise. With a lifetime asked and `calls.cacheFront` on, the
 * request takes a mark at its shared front; with `calls.cacheWarm` on and a run that says whether
 * its agent still works, a warm read is set as it goes out, judged when it falls due by the settings `now` reads then.
 */
export function cacheOf(cache: LayerOptions["cache"], own: CacheSetting | undefined, connection: Connection, settings: ModelSettings, now: () => Promise<ModelSettings> = async () => settings): Pick<CallAsk, "cacheRetention" | "marks" | "warm"> {
  const set = own === undefined && cache?.oneCall === true ? "none" : retentionOf(settings, connection, own);
  const long = set === "auto" && cache?.inPlay === true;
  const cacheRetention: CacheRetention = set === "auto" ? (long ? "long" : "short") : set;
  if (cacheRetention === "none") return { cacheRetention };
  const front = settings.cacheFront ? cache?.front : undefined;
  const marks: MarkFit = { ...(front !== undefined && front.length > 0 ? { front } : {}), ...(long ? { tailShort: true } : {}), ...(cache?.opening !== undefined && cache.opening !== "" ? { opening: cache.opening } : {}) };
  const working = settings.cacheWarm ? cache?.working : undefined;
  const margin = settings.cacheWarmMargin;
  const when = async (): Promise<"off" | "always" | { least: number }> => {
    const then = await now();
    return !then.cacheWarm ? "off" : then.cacheWarmWhen === "pays" ? { least: then.cacheWarmMinSaving } : "always";
  };
  // The marks are fitted on every request that asks a cache: a request that ends on a prefill is marked before it whatever else is asked.
  return { cacheRetention, marks, ...(working !== undefined ? { warm: { working, ...(margin !== undefined && margin !== null ? { margin } : {}), ...(cache?.by !== undefined ? { by: cache.by } : {}), when } } : {}) };
}

/**
 * What pi-ai's `Models` gave a call on a connection's provider beside its request's options: the key
 * and headers the connection's auth resolved, the `env` it goes on with, the identity, and where the
 * connection could not sign it, what its auth found (unmade.ts), in place of a key.
 */
export interface Given {
  apiKey?: string;
  headers?: SimpleStreamOptions["headers"];
  env?: Record<string, string>;
  identity?: SimpleStreamOptions["identity"];
  unmade?: Unmade;
}

/** What pi's loop asks of a call, from the options it hands its stream function and the agent's choice; the prompt cache is kept as the user's settings say (`cacheOf`). */
export function askOf(options: SimpleStreamOptions & LayerOptions & { evidence?: WireEvidence }, choice: UserChoice, shape: CallShape, settings: ModelSettings, now: () => Promise<ModelSettings>): CallAsk {
  const { identity, transport, maxRetryDelayMs, timeoutMs, metadata, onResponse, onProviderStreamEvent, onPayload } = options;
  const carried = Object.fromEntries(Object.entries({ identity, transport, maxRetryDelayMs, timeoutMs, metadata, onResponse, onProviderStreamEvent, onPayload }).filter(([, v]) => v !== undefined)) as CallAsk["carried"];
  return {
    ...(isTokenCount(options.maxTokens) ? { maxTokens: options.maxTokens } : {}),
    ...(options.reasoning !== undefined ? { reasoning: options.reasoning } : {}),
    ...(options.thinkingBudgets !== undefined ? { thinkingBudgets: options.thinkingBudgets } : {}),
    sampling: samplingOf(options),
    ...(options.toolChoice !== undefined ? { toolChoice: options.toolChoice } : {}),
    serialTools: shape.connection.serialTools === true,
    ...cacheOf(options.cache, choice.cacheRetention, shape.connection, settings, now),
    ...(options.cache?.opening !== undefined ? { opening: options.cache.opening } : {}),
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ...(choice.toolsAs !== undefined ? { toolsAs: choice.toolsAs } : {}),
    ...(options.heard !== undefined ? { heard: options.heard } : {}),
    ...(options.retries !== undefined ? { retries: options.retries } : {}),
    ...(options.deferred !== undefined && options.deferred !== false
      ? { deferred: options.deferred }
      : options.deferred !== false && options.deferEligible === true && deferredSettingOf(settings, shape.connection, choice.deferred)
        ? { deferred: settings.deferredWindow !== null && settings.deferredWindow !== undefined ? { window: settings.deferredWindow } : true }
        : {}),
    ...(options.ratio !== undefined ? { ratio: options.ratio() } : {}),
    carried,
    ...(options.evidence ? { evidence: options.evidence } : {}),
  };
}

/**
 * pi's stream function over the layer's calls (see the head of this file), for one agent's choice:
 * the call is shaped from it as the connection stands at the time of the call, so a key, a model or a
 * limit changed since takes effect at once, and made under the terms at its agent's chat's levels as
 * they stand then. It goes through pi-ai's `Models` to its connection's provider (provider.ts), which
 * signs it and makes it.
 */
export function streamFunction(deps: CallDeps, choice: UserChoice): StreamFn {
  return (model, context, given = {}) => {
    // The runner's own options ride beside pi-ai's (`LayerOptions`).
    const options: SimpleStreamOptions & LayerOptions = given;
    const out = createAssistantMessageEventStream();
    void (async () => {
      try {
        const scope = choice.scope ?? { user: choice.user };
        const terms = await termsOf(deps, scope);
        // The shape last, and confirmed against the connections as the book holds them after its last await, with nothing awaited between that and the request: a connection removed while the call was made ready is met as one removed before it.
        let shape = await agentShapeOf(deps, choice);
        const exact = (choice as UserChoice & { [exactRoute]?: (model: string, effort: string) => boolean })[exactRoute];
        if (exact) {
          if (!deps.book.holds(shape.connection.id) || shape.connection.id !== choice.connectionId ||
              shape.model.id !== model.id || !exact(shape.model.id, shape.reasoning ?? "off")) throw new Error("request_lost");
        } else while (!deps.book.holds(shape.connection.id)) shape = await agentShapeOf(deps, choice);
        if (shape.standIn !== undefined) options.heard?.({ kind: "connection_stand_in", ...shape.standIn });
        await forward(onConnection(deps, shape, context, askOf(options, choice, shape, terms.settings, () => deps.settings(scope)), terms, options.signal, options.telemetry), out);
      } catch (error) {
        endWith(out, thrownAnswer(model, error, options.signal?.aborted === true, deps.now()));
      }
    })();
    return out;
  };
}

/**
 * A call made on its connection's provider through pi-ai's `Models`, which asks the connection's auth for its key and headers and hands the call to the provider's stream (provider.ts);
 * observed by pi-ai under `telemetry` (`pi.ai.request`, the connection as its provider), where the call is made in a span.
 */
export function onConnection(deps: Pick<CallDeps, "pi" | "now">, shape: CallShape, context: TranscriptContext, ask: CallAsk, terms: CallTerms, signal: AbortSignal | undefined, telemetry?: SimpleStreamOptions["telemetry"]): AssistantMessageEventStream {
  // The kind of the failure its last try ended in, as the layer judged it: what pi-ai's span of the call carries for its failure, never its words.
  let failed: CallFailureKind | undefined;
  const judgedAsk: CallAsk = {
    ...ask,
    tried: (told) => {
      failed = told.failure;
      ask.tried?.(told);
    },
  };
  const call: ConnectionCall = { shape, ask: judgedAsk, terms };
  const observed = judged(telemetry, () => failed ?? "other");
  const options: ModelsSimpleStreamOptions & Record<string, unknown> = { ...(signal !== undefined ? { signal } : {}), ...(observed !== undefined ? { telemetry: observed } : {}), [CONNECTION_CALL]: call };
  const answer = deps.pi.streamSimple({ ...shape.model, provider: providerIdOf(shape.connection.id) }, context, options);
  const out = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of answer) {
      // pi-ai ended it before the connection's stream had it (stopped while its key was asked for): it was no call, its run hears so before it reads the end, and a stop is said in the stop's own words.
      if (event.type === "error" && call.reached !== true) {
        ask.heard?.({ kind: "call_unmade" });
        if (signal?.aborted === true) return endWith(out, emptyAnswer(shape.model, "aborted", stopWords(signal), deps.now()));
      }
      out.push(event);
    }
    out.end(await answer.result());
  })();
  return out;
}

/** What a call through `Models` carries for its connection's stream, under `CONNECTION_CALL` in its options: the shape, the ask and the terms the layer made of it. */
export interface ConnectionCall {
  shape: CallShape;
  ask: CallAsk;
  terms: CallTerms;
  /** Set once the connection's stream has the call: from then on, the call itself says whether it was made. */
  reached?: true;
}

/** The key of a request's options a `ConnectionCall` rides under: the layer's own, which pi-ai passes on and no provider reads. */
export const CONNECTION_CALL = "rphConnectionCall";

/** Each event of `from` pushed to `out` as it comes, and `out` ended with its result. */
async function forward(from: AssistantMessageEventStream, out: AssistantMessageEventStream): Promise<void> {
  for await (const event of from) out.push(event);
  out.end(await from.result());
}
