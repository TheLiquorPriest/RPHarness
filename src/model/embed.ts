// Embeddings (§9.4, §10.5; C-M6): the vectors a host's search by meaning compares, made on the
// user's embedding connection (`embedding.connection`, `embedding.model`) through the layer, so no
// host calls a model to build its index. pi-ai has no embedding call, so the layer speaks each
// provider's endpoint itself: OpenAI's shape (OpenAI, Mistral, OpenAI-compatible servers) and
// Google's batch call; kinds.ts says which provider offers which. Texts go `embedding.batch` to a
// request, each as much of it as `embedding.inputTokens` lets one text be: a longer one is embedded
// from its start and said in the log, the text itself the caller's, whole, so that one long text no
// longer fails its batch on every search. Each request keeps the rules every call keeps: it follows
// no redirect, the connection's key and headers go only where they were given for (book.ts), it waits no longer than
// the provider wait, one that met no server or a 429 or 5xx is made again as a failed call is (its kind switched on, the wait as the settings say), it
// holds its connection's throttle, and no secret is in its failure words. A request the provider
// refuses for its length is not made again as it is: a batch is split in two, a text alone cut to
// half, each said in the log, until it is taken, so that nothing fails for length.
//
// The tries of one request are pi-ai's (`retryProviderRequest`, by this repository's patch of
// pi-ai): its engine makes them, and the decision and the wait it asks for are the user's settings,
// as for every call; the wait is on the layer's clock.

import type { Embedded, JsonValue, Usage } from "../contract";
import { own } from "./json";
import { MODELS } from "../harness/settings/models";
import type { Connection } from "./book";
import { providerIdOf } from "./book";
import { type CallDeps, sleepOn, throttleOf } from "./call";
import { unmadeIn } from "./unmade";
import { retryProviderRequest } from "@earendil-works/pi-ai/utils/provider-retry";
import { askedWait, type FailureFacts, failureOf, retried, retriesOf, retryTermsOf, retryWait } from "./failure";
import { isRecord } from "../contract/json";
import { type EmbeddingWire, type ProviderKind, kindOf, kinds } from "./kinds";
import { charsFor, charsTokens } from "./tokens";
import { REDIRECT_REFUSED, REDIRECT_WORDS, durationWords, errorWords, failureWords, redact, settingWords } from "./words";

type Wire = EmbeddingWire;

/** One request's end: its vectors (with the tokens its provider counted, where it did), or why none came and, where it may be made again, what was known of it. */
type Sent = { vectors: number[][]; tokens?: number } | { failed: string; again?: FailureFacts; long?: true };

/** The providers that make embeddings, by name, for words that say which to name. */
function offering(): string {
  return kinds()
    .filter((k) => k.embeddings !== undefined)
    .map((k) => k.name)
    .join(", ");
}

const STOPPED = "Making the vectors was stopped.";
/** A provider's words for what it was sent being too long, as OpenAI's, Mistral's, Ollama's and the compatible servers' refusals put it. */
const TOO_LONG = /too long|too large|too many tokens|must have less than|context length|maximum context|maximum.{0,40}tokens|token limit|exceeds?.{0,40}tokens|input length/i;
/** The same, narrowed to what a 500 may say: tokens, context or input length, never a bare "too long" or "too large". */
const TOO_LONG_500 = /context length|maximum context|too many tokens|input is too long|must have less than|input length|maximum.{0,40}tokens|token limit|exceeds?.{0,40}tokens/i;

/** A text as it is sent, and its place among the texts asked for. */
interface Piece {
  at: number;
  text: string;
}

/** The first half of a text, cut where a character ends; none where it has no half (a character alone). */
function halved(text: string): string | undefined {
  let end = Math.floor(text.length / 2);
  const high = text.charCodeAt(end - 1);
  if (end > 0 && high >= 0xd800 && high <= 0xdbff) end -= 1;
  return end > 0 ? text.slice(0, end) : undefined;
}

function isVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every((n) => typeof n === "number" && Number.isFinite(n));
}

/** The vectors an answer holds, in the order its texts were sent, or words that say what is wrong with it. */
function vectorsOf(wire: Wire, body: unknown, count: number): number[][] | string {
  const out: (number[] | undefined)[] = new Array(count).fill(undefined);
  if (wire.shape === "google") {
    const list = isRecord(body) && Array.isArray(body.embeddings) ? body.embeddings : [];
    list.forEach((entry, at) => {
      if (at < count && isRecord(entry) && isVector(entry.values)) out[at] = entry.values;
    });
  } else {
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    list.forEach((entry, i) => {
      if (!isRecord(entry)) return;
      const at = typeof entry.index === "number" ? entry.index : i;
      if (Number.isInteger(at) && at >= 0 && at < count && isVector(entry.embedding)) out[at] = entry.embedding;
    });
  }
  const made = out.filter((v): v is number[] => v !== undefined);
  return made.length === count ? made : `its answer holds ${made.length} vectors for the ${count} texts sent.`;
}

/** The tokens an OpenAI-shaped answer says it read, where it says. */
/** A body read as JSON; none where it is not. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function tokensOf(body: unknown): number | undefined {
  if (!isRecord(body) || !isRecord(body.usage)) return undefined;
  const n = body.usage.total_tokens ?? body.usage.prompt_tokens;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** A request that failed in a way a try may help: what was known of it, for the decision pi-ai's engine of tries asks (`retryProviderRequest`). */
class Again extends Error {
  readonly sent: { failed: string; again: FailureFacts };

  constructor(sent: { failed: string; again: FailureFacts }) {
    super(sent.failed);
    this.sent = sent;
  }
}

/** Where `connection`'s embedding requests go: its own address, or its provider's where it gives none. */
function addressOf(deps: Pick<CallDeps, "pi">, kind: ProviderKind, connection: Connection): string {
  const provider = deps.pi.getProvider(kind.id)?.baseUrl ?? "";
  return (connection.baseUrl ?? provider).replace(/\/+$/, "");
}

/** The embedding connection the user's settings name, by its name or its id, with its provider's way to embeddings; or words that say why it makes none. */
async function embedderOf(deps: CallDeps, named: string): Promise<{ connection: Connection; kind: ProviderKind; wire: Wire } | string> {
  const connections = await deps.book.connections();
  const connection = connections.find((c) => c.id === named) ?? connections.find((c) => c.name === named);
  const setting = settingWords(MODELS.embeddingConnection);
  if (connection === undefined) return `${setting} names "${named}", and none of your connections is called that: name one that is there.`;
  const kind = kindOf(connection.provider);
  if (kind?.embeddings === undefined) return `${setting} names the connection "${connection.name}", whose provider${kind === undefined ? "" : `, ${kind.name},`} offers no embeddings: name a connection on one that does (${offering()}).`;
  if (connection.auth === "signin") return `${setting} names the connection "${connection.name}", which is signed in to ${kind.name}, and a sign-in makes no embeddings: name a connection that has a key.`;
  return { connection, kind, wire: kind.embeddings };
}

/** The vectors of `texts` on the user's embedding connection (`ModelsApi.embed`). */
export async function embed(deps: CallDeps, texts: readonly string[], signal?: AbortSignal): Promise<Embedded> {
  // The embedding connection is the user's own, for every chat: read at the levels every chat shares.
  const settings = await deps.settings({ user: deps.user });
  const set = settings.embedding;
  const failed = async (words: string): Promise<Embedded> => ({ status: "failed", words: redact(words, await deps.book.secretValues().catch(() => []), settings) });
  if (set.connection === undefined) return { status: "none", words: `No connection is set to make embeddings, so nothing is searched by meaning. ${settingWords(MODELS.embeddingConnection)} names one.` };
  const embedder = await embedderOf(deps, set.connection);
  if (typeof embedder === "string") return failed(embedder);
  const { connection, kind, wire } = embedder;
  if (set.model === undefined) return failed(`${settingWords(MODELS.embeddingModel)} names no model to make embeddings on the connection "${connection.name}": name one of its provider's embedding models.`);
  const model = set.model;
  if (texts.length === 0) return { status: "embedded", connection: connection.name, model, vectors: [] };
  // A text longer than one text may be is sent from its start, cut where a character ends; each such text is said once, by its place among those asked for, its opening, its length and what was sent of it.
  const ratio = deps.ratioOf(connection.name) ?? settings.charsPerToken;
  const most = set.inputTokens === undefined ? undefined : Math.max(1, charsFor(set.inputTokens, ratio));
  const sent =
    most === undefined
      ? texts
      : texts.map((text, at) => {
          if (text.length <= most) return text;
          const high = text.charCodeAt(most - 1);
          const end = most > 1 && high >= 0xd800 && high <= 0xdbff ? most - 1 : most;
          const opening = text.slice(0, 60).replace(/\s+/g, " ").trim();
          deps.log(`A text was cut where it is sent for its vectors on "${connection.name}" (${model}): text ${at + 1} of ${texts.length}, beginning "${opening}", is ${text.length} characters, about ${charsTokens(text.length, ratio)} tokens, more than the ${set.inputTokens} one text may be; its first ${end} characters were embedded, and the text itself is kept whole. ${settingWords(MODELS.embeddingInputTokens)} says how much of one text is sent.`);
          return text.slice(0, end);
        });
  if (signal?.aborted === true) return failed(STOPPED);

  // Its key and headers' values are the ones its connection's auth resolves (provider.ts), or what keeps it from signing.
  const resolved = await deps.pi.getAuth(providerIdOf(connection.id), signal !== undefined ? { signal } : {});
  if (resolved === undefined) return failed(`The connection "${connection.name}" names a provider that isn't offered.`);
  const { unmade } = unmadeIn(resolved.env);
  if (unmade !== undefined) return failed(unmade.words);
  const key = connection.auth === "key" ? resolved.auth.apiKey : undefined;
  const given = Object.fromEntries(Object.entries(resolved.auth.headers ?? {}).flatMap(([name, value]) => (value === null ? [] : [[name, value]])));
  const base = addressOf(deps, kind, connection);
  const google = wire.shape === "google" ? (model.startsWith("models/") ? model : `models/${model}`) : undefined;
  // Google's API takes its key as the address's `key` parameter, the others as a bearer header.
  const url = google !== undefined ? `${base}/${google.split("/").map(encodeURIComponent).join("/")}:batchEmbedContents${key === undefined ? "" : `?key=${encodeURIComponent(key)}`}` : `${base}${wire.shape === "openai" ? wire.path : ""}`;
  const signs: Record<string, string> = key === undefined || google !== undefined ? {} : { authorization: `Bearer ${key}` };
  const headers = { "content-type": "application/json", accept: "application/json", ...signs, ...given };
  const bodyOf = (batch: readonly string[]): string => JSON.stringify(google !== undefined ? { requests: batch.map((text) => ({ model: google, content: { parts: [{ text }] } })) } : { model, input: batch });

  /**
   * One go at a request, held to the provider wait. Each that went out is a call, kept in the user's
   * day as an agent's try is, answered or not: with its provider's count of its tokens where its answer
   * gave one; else, for vectors that came, the estimate its throttle was held for, and for one that
   * failed, nothing.
   */
  const once = async (batch: readonly string[]): Promise<Sent> => {
    let went = false;
    let counted: number | undefined;
    let answered = false;
    try {
      const sent = await tried(batch, () => (went = true), (tokens) => (counted = tokens));
      answered = "vectors" in sent;
      return sent;
    } finally {
      if (went) deps.embedded?.(spentOn(counted ?? (answered ? Math.ceil(batch.reduce((n, text) => n + text.length, 0) / settings.charsPerToken) : 0)));
    }
  };

  const tried = async (batch: readonly string[], going: () => void, count: (tokens: number) => void): Promise<Sent> => {
    const wait = new AbortController();
    const timer = deps.setTimeout(() => wait.abort(new Error(`The provider didn't answer within ${durationWords(settings.providerWait)}. ${settingWords(MODELS.providerWait)} says how long to wait for it.`)), settings.providerWait);
    const ended = signal === undefined ? wait.signal : AbortSignal.any([signal, wait.signal]);
    try {
      let response: Response;
      try {
        going();
        response = await deps.fetch(url, { method: "POST", headers, body: bodyOf(batch), redirect: "error", signal: ended });
      } catch (error) {
        const said = error instanceof Error ? `${error.name} ${error.message} ${"code" in error ? String(error.code) : ""}` : String(error);
        if (REDIRECT_REFUSED.test(said)) return { failed: REDIRECT_WORDS };
        if (ended.aborted) throw error;
        // No server was reached: it may be made again.
        return { failed: errorWords(error), again: { unreached: true } };
      }
      const text = await response.text();
      // What its answer said it spent, a failure's too where its body says.
      const said = tokensOf(parsed(text));
      if (said !== undefined) count(said);
      if (!response.ok) {
        const failed = failureWords(`${response.status}: ${text}`);
        // Refused for the length of what was sent: a 413 always; a 400 or 422 whose words say so; a 500 only where its words speak of tokens, context or input length (a bare "too long" is what a timeout says). No other status counts: a 429 is a rate, and a 502, 503 or 504 is a gateway. It is not made again as it is, but made smaller (`take`).
        const status = response.status;
        if (status === 413 || ((status === 400 || status === 422) && TOO_LONG.test(text)) || (status === 500 && TOO_LONG_500.test(text))) return { failed, long: true };
        if (response.status !== 429 && (response.status < 500 || response.status > 599)) return { failed };
        const asked = askedWait(response.headers, deps.now());
        return { failed, again: { status: response.status, ...(asked !== undefined ? { asked } : {}) } };
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        // Said plainly: the parser's own words quote whatever the server sent.
        return { failed: "its answer isn't JSON." };
      }
      const vectors = vectorsOf(wire, body, batch.length);
      if (typeof vectors === "string") return { failed: vectors };
      const tokens = tokensOf(body);
      return { vectors, ...(tokens !== undefined ? { tokens } : {}) };
    } catch (error) {
      if (signal?.aborted === true) return { failed: STOPPED };
      return { failed: errorWords(wait.signal.aborted ? wait.signal.reason : error) };
    } finally {
      deps.clearTimeout(timer);
    }
  };

  const terms = retryTermsOf(settings);
  const forever = new AbortController().signal;
  // What a request spent, kept in the user's day: its provider's count of its tokens, else the estimate its throttle was held for; its cost at the price the user entered for the model, per million tokens, else none, so it is counted unpriced.
  const price = own(connection.limits, model)?.cost;
  const spentOn = (tokens: number): Usage => {
    const input = price === undefined ? undefined : (tokens * price.input) / 1_000_000;
    return { calls: 1, input: tokens, cacheRead: 0, cacheWrite: 0, output: 0, ...(input !== undefined ? { cost: { input, output: 0, cacheRead: 0, cacheWrite: 0, total: input } } : {}) };
  };
  const sizeOf = (batch: readonly Piece[]): Record<string, JsonValue> => ({ texts: batch.length, characters: batch.reduce((n, p) => n + p.text.length, 0) });

  /** One request for `batch`, in its connection's throttle, made again as a failed one is: its vectors, the words that end the call, or the words of a refusal for length. */
  const ask = async (batch: readonly Piece[]): Promise<{ vectors: number[][] } | { ended: Embedded } | { long: string }> => {
    // A place among its calls at once and room in its minute, the texts' tokens by the one count at the connection's ratio.
    const estimate = charsTokens(batch.reduce((n, p) => n + p.text.length, 0), ratio);
    const taken = await deps.throttles.take(connection.id, throttleOf(settings, connection), estimate, signal ?? forever, () => () => {});
    if (taken === undefined) return { ended: await failed(STOPPED) };
    if ("tooBig" in taken) return { ended: await failed(`These texts come to about ${taken.tooBig.value} tokens, more than the ${taken.tooBig.max} a minute the connection "${connection.name}" takes, so they were not sent. ${settingWords(MODELS.tokensPerMinute)} says how many it takes, ${settingWords(MODELS.embeddingBatch)} how many texts go at once.`) };
    let spent: number | undefined;
    try {
      const retries = Math.max(terms.refusals, connection.retries ?? terms.retries);
      let sent: Sent;
      try {
        // pi-ai's engine of tries for one request, its decision the user's: a failure is made again where its kind is switched on and a try is left, after the wait the settings give, on the layer's clock.
        sent = await retryProviderRequest(
          async () => {
            const one = await once(batch.map((p) => p.text));
            if ("failed" in one && one.again !== undefined) throw new Again({ failed: one.failed, again: one.again });
            return one;
          },
          {
            maxRetries: retries,
            ...(signal !== undefined ? { signal } : {}),
            decide: ({ error }, tried) => {
              if (!(error instanceof Again)) return undefined;
              const failure = failureOf(error.sent.failed, error.sent.again, terms);
              return retried(terms, failure, tried, retriesOf(terms, failure, connection.retries)) ? retryWait(terms, tried, failure.asked) : undefined;
            },
            sleep: sleepOn(deps),
          },
        );
      } catch (error) {
        if (error instanceof Again) return { ended: await failed(`The connection "${connection.name}" made no embeddings: ${error.sent.failed}`) };
        if (signal?.aborted === true) return { ended: await failed(STOPPED) };
        throw error;
      }
      if ("vectors" in sent) {
        spent = sent.tokens;
        return { vectors: sent.vectors };
      }
      if (sent.long === true) return { long: sent.failed };
      return { ended: await failed(`The connection "${connection.name}" made no embeddings: ${sent.failed}`) };
    } finally {
      taken.hold.settle(spent);
    }
  };

  /**
   * The vectors of `batch`, in its order. A batch the provider refuses for its length is split in two,
   * each half sent in turn: the refusal does not say which text is at fault, and may be for the whole
   * batch's size, so no text that was taken is cut. A text refused alone is cut to half from its start
   * and sent again, until it is taken; one of a single character, refused still, is no refusal for length.
   */
  const take = async (batch: readonly Piece[]): Promise<{ vectors: number[][] } | { ended: Embedded }> => {
    const answer = await ask(batch);
    if (!("long" in answer)) return answer;
    if (batch.length > 1) {
      const middle = Math.ceil(batch.length / 2);
      const halves = [batch.slice(0, middle), batch.slice(middle)];
      deps.log("A batch of texts was split in two for the embedding model, which refused it for its length.", { connection: connection.name, model, from: batch[0]!.at + 1, to: batch[batch.length - 1]!.at + 1, of: texts.length, before: sizeOf(batch), after: halves.map(sizeOf) });
      const first = await take(halves[0]!);
      if ("ended" in first) return first;
      const second = await take(halves[1]!);
      if ("ended" in second) return second;
      return { vectors: [...first.vectors, ...second.vectors] };
    }
    const only = batch[0]!;
    const kept = halved(only.text);
    if (kept === undefined) return { ended: await failed(`The connection "${connection.name}" made no embeddings: ${answer.long}`) };
    deps.log("A text was cut to half for the embedding model, which refused it for its length.", { connection: connection.name, model, place: only.at + 1, of: texts.length, beginning: only.text.slice(0, 60).replace(/\s+/g, " ").trim(), before: { characters: only.text.length }, after: { characters: kept.length } });
    return take([{ at: only.at, text: kept }]);
  };

  const vectors: number[][] = [];
  for (let from = 0; from < texts.length; from += set.batch) {
    const taken = await take(sent.slice(from, from + set.batch).map((text, i) => ({ at: from + i, text })));
    if ("ended" in taken) return taken.ended;
    vectors.push(...taken.vectors);
  }
  return { status: "embedded", connection: connection.name, model, vectors };
}
