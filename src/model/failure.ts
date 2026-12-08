// What broke a model call that failed (§13.2), and whether and when it is made again. A call is
// sorted by what its layer knew of it (the HTTP status its server answered with, that no server was
// reached, that its answer went silent, that it was never sent, the provider's own stop reason) and,
// where that says nothing, by its words: the plain words the layer gives a broken connection
// (words.ts) and the provider's own. What making it again can help is made again as the settings
// say; what it cannot help (no credit, a key refused, a request the provider calls invalid, a prompt
// past the model's window, a call never sent) never is. A request the provider refused under its own
// policy (`refused`) is made again as it is as many times as `calls.refusalRetries` says, whatever
// the other settings say: its run then goes on on the connection for refusals where one is named.
// A stop and a limit are no failures: the work ends where it stands.
//
// The wait before each try starts at `calls.retryWaitSeconds` and grows as the settings say, never
// past the longest they allow; a provider that asks for a wait (a `Retry-After` header, or "try
// again in 6s" in its words) is waited for where the settings keep to it.

import type { CallFailureKind } from "../contract";

/** The kinds of failure making a call again can help, each with its own switch. */
export const RETRIED_KINDS = ["connection", "timeout", "overloaded", "server", "other"] as const satisfies readonly CallFailureKind[];

/** What the model layer knew of a failed call besides its words. */
export interface FailureFacts {
  /** The HTTP status its server answered with. */
  status?: number;
  /** No server was reached. */
  unreached?: boolean;
  /** Its answer went silent past `calls.silentAfterSeconds`, or none began within `calls.unansweredAfterSeconds` of its being sent. */
  silent?: boolean;
  /** It was never sent: no key, a switch not on, bigger than its connection's minute. */
  unmade?: boolean;
  /** The wait its provider asked for (`Retry-After`), in milliseconds. */
  asked?: number;
  /** Its connection's own count of retries, where the connection sets one. */
  retries?: number;
  /** The provider's own reason its answer stopped (pi-ai's `rawStopReason`), where its answer gave one. */
  stop?: string;
  /** The category the provider gave a refusal, where its answer named one. */
  category?: string;
}

/** What broke a call: its kind, the HTTP status where there was one, the wait its provider asked for where it asked one, in milliseconds, and the category a provider gave its refusal. */
export interface CallFailure {
  kind: CallFailureKind;
  status?: number;
  asked?: number;
  category?: string;
}

/** A status at the head of the layer's words ("529: Overloaded"). */
const STATUS = /^(\d{3}):/;
const TOO_LONG = /prompt is too long|context[_ ]length|maximum context|context window|input is too long|too many input tokens/i;
const CREDIT = /insufficient[_ ](?:balance|quota|funds|credits?)|out of credits?|credit balance|exceeded your current quota|billing|payment required/i;
const KEY = /invalid[_ ](?:api[_ ])?key|incorrect api key|unauthori[sz]ed|authentication|sign-in couldn't be renewed|permission denied|forbidden/i;
const OVERLOADED = /overloaded|rate[_ ]limit|too many requests|slow down|at capacity|server is busy|try again later/i;
const CONNECTION = /closed or reset|connection was refused|was refused|could not be resolved|\bE(?:CONNRESET|CONNABORTED|CONNREFUSED|PIPE|NOTFOUND|AI_AGAIN)\b|socket|stream ended|ended before|premature|fetch failed|network|terminated/i;
const TIMEOUT = /timed out|timeout|went silent|gave no answer/i;
const SERVER = /internal server error|server error|bad gateway|service unavailable|\bapi_error\b/i;

/**
 * The tokens a provider's refusal of a request as too long says the request came to, where its words
 * give them: Anthropic's ("prompt is too long: 205000 tokens > 200000 maximum"), OpenAI's ("your
 * messages resulted in 130000 tokens", "you requested 140000 tokens"), Google's ("The input token
 * count (1196265) exceeds the maximum"). Undefined where they give none.
 */
export function refusedCount(words: string): number | undefined {
  const found = /(\d[\d,]*)\s*tokens?\s*>\s*\d/i.exec(words) ?? /resulted in (\d[\d,]*) tokens/i.exec(words) ?? /requested (\d[\d,]*) tokens/i.exec(words) ?? /input token count \((\d[\d,]*)\)/i.exec(words);
  const tokens = found?.[1] === undefined ? Number.NaN : Number(found[1].replaceAll(",", ""));
  return Number.isFinite(tokens) && tokens > 0 ? tokens : undefined;
}

/**
 * The most tokens a provider's refusal of a request as too long says its model takes, where its
 * words give it: Anthropic's ("205000 tokens > 200000 maximum"), OpenAI's ("This model's maximum
 * context length is 128000 tokens"), Google's ("exceeds the maximum number of tokens allowed
 * (1048576)"). Undefined where they give none.
 */
export function refusedMaximum(words: string): number | undefined {
  const found = /tokens?\s*>\s*(\d[\d,]*)/i.exec(words) ?? /maximum context length is (\d[\d,]*)/i.exec(words) ?? /maximum number of tokens allowed \((\d[\d,]*)\)/i.exec(words);
  const tokens = found?.[1] === undefined ? Number.NaN : Number(found[1].replaceAll(",", ""));
  return Number.isFinite(tokens) && tokens > 0 ? tokens : undefined;
}

/**
 * A provider's stop reasons for a request it refused under its own policy, as pi-ai keeps them
 * (`rawStopReason`): Anthropic's refusal and its stop for content its filters flagged, OpenAI's
 * content filter, and Google's stops for safety, prohibited content, its blocklist and personal data.
 */
const REFUSING_STOPS: Readonly<Record<string, true>> = { refusal: true, sensitive: true, content_filter: true, SAFETY: true, PROHIBITED_CONTENT: true, BLOCKLIST: true, SPII: true, IMAGE_SAFETY: true, IMAGE_PROHIBITED_CONTENT: true };
/** A refusal in the words pi-ai or a provider gives it, where no stop reason reached the layer: Anthropic's explanations, pi-ai's own words for each such stop, Google's prompt blocked. */
const REFUSED = /request was blocked|violat\w* (?:\S+ ){0,4}?(?:terms of service|usage polic|acceptable use)|refused to complete the request|content filtering policy|Provider stopped with: (?:sensitive|SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT)\b|Provider finish_reason: content_filter|prompt blocked:/i;
/** A wait a provider asks for in its words: "Please try again in 6.124s", "retry after 20 seconds". */
const ASKED = /(?:try again|retry)(?: (?:in|after))? (\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)\b/i;

/** The wait a provider's words ask for, in milliseconds. */
function askedIn(words: string): number | undefined {
  const found = ASKED.exec(words);
  if (found?.[1] === undefined || found[2] === undefined) return undefined;
  const n = Number(found[1]);
  const unit = found[2].toLowerCase();
  const ms = unit.startsWith("ms") || unit.startsWith("milli") ? n : unit.startsWith("m") ? n * 60_000 : n * 1000;
  return Math.ceil(ms);
}

/** The wait a failed request's response asks for before the next try, in milliseconds: `retry-after-ms`, else `retry-after` in seconds or as a date. */
export function askedWait(headers: Headers, now: number): number | undefined {
  const ms = Number(headers.get("retry-after-ms") ?? Number.NaN);
  if (Number.isFinite(ms) && ms >= 0) return Math.ceil(ms);
  const after = headers.get("retry-after")?.trim() ?? "";
  if (after === "") return undefined;
  const seconds = Number(after);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const at = Date.parse(after);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/** What a status says broke the call, given its words. */
function byStatus(status: number, words: string): CallFailureKind {
  if (status === 401 || status === 403) return "key";
  if (status === 402) return "credit";
  if (status === 408 || status === 504) return "timeout";
  if (status === 413) return "too-long";
  if (status === 429) return CREDIT.test(words) ? "credit" : "overloaded";
  if (status === 503 || status === 529) return "overloaded";
  if (status >= 500) return "server";
  return TOO_LONG.test(words) ? "too-long" : "invalid";
}

/**
 * What broke a call, by what the layer knew of it and else by its words. A refusal is known by the
 * provider's stop reason first; by its words only where its server answered no status, or 400.
 */
export function failureOf(words: string, facts: FailureFacts = {}): CallFailure {
  const said = Number(STATUS.exec(words.trim())?.[1]);
  const status = facts.status !== undefined && facts.status >= 400 ? facts.status : said >= 400 && said <= 599 ? said : undefined;
  const asked = facts.asked ?? askedIn(words);
  const refused = (facts.stop !== undefined && Object.hasOwn(REFUSING_STOPS, facts.stop)) || ((status === undefined || status === 400) && REFUSED.test(words));
  const kind: CallFailureKind = refused
    ? "refused"
    : status !== undefined
      ? byStatus(status, words)
      : facts.unmade === true
        ? "unmade"
        : facts.silent === true
          ? "timeout"
          : TOO_LONG.test(words)
            ? "too-long"
            : CREDIT.test(words)
              ? "credit"
              : KEY.test(words)
                ? "key"
                : OVERLOADED.test(words)
                  ? "overloaded"
                  : facts.unreached === true || CONNECTION.test(words)
                    ? "connection"
                    : TIMEOUT.test(words)
                      ? "timeout"
                      : SERVER.test(words)
                        ? "server"
                        : "other";
  return { kind, ...(status !== undefined ? { status } : {}), ...(asked !== undefined ? { asked } : {}), ...(refused && facts.category !== undefined ? { category: facts.category } : {}) };
}

/** How a failed call is made again, as the settings say. */
export interface RetryTerms {
  /** Times a failed call is made again (`calls.retries`), where its connection sets no count of its own. */
  retries: number;
  /** The wait before the first try, in milliseconds (`calls.retryWaitSeconds`). */
  wait: number;
  /** Each wait after the first is the one before times this (`calls.retryWaitGrowth`). */
  growth: number;
  /** The longest any wait is, in milliseconds (`calls.maxRetryWaitSeconds`). */
  most: number;
  /** A wait its provider asked for is waited for, up to `most` (`calls.retryWaitAsAsked`). */
  asked: boolean;
  /** The kinds of failure that are made again (`calls.retryOn.<kind>`): never one a try cannot help. */
  kinds: readonly CallFailureKind[];
  /** Times a request the provider refused is made again as it is (`calls.refusalRetries`), whatever its connection's count. */
  refusals: number;
}

/** The model layer's retry settings, as `calls.*` gives them (times in milliseconds). */
export interface RetrySettings {
  retries: number;
  retryWait: number;
  retryGrowth: number;
  retryMost: number;
  retryAsked: boolean;
  retryOn: Readonly<Record<(typeof RETRIED_KINDS)[number], boolean>>;
  refusalRetries: number;
}

/** The terms a failed call is made again under, from the settings. */
export function retryTermsOf(settings: RetrySettings): RetryTerms {
  return { retries: settings.retries, wait: settings.retryWait, growth: settings.retryGrowth, most: settings.retryMost, asked: settings.retryAsked, kinds: RETRIED_KINDS.filter((kind) => settings.retryOn[kind]), refusals: settings.refusalRetries };
}

/** How many times a failure is made again in all: a refusal, as `calls.refusalRetries` says; any other, its connection's own count (`own`) where it sets one, else `calls.retries`. */
export function retriesOf(terms: RetryTerms, failure: CallFailure, own?: number): number {
  return failure.kind === "refused" ? terms.refusals : (own ?? terms.retries);
}

/**
 * Whether a failure is made again under the terms, a try left (`tried` is how many tries it was made
 * again already, of `retries`): a refusal, whatever the switches; any other, where its kind is one a
 * try can help and its switch is on.
 */
export function retried(terms: RetryTerms, failure: CallFailure, tried: number, retries = retriesOf(terms, failure)): boolean {
  if (tried >= retries) return false;
  return failure.kind === "refused" || ((RETRIED_KINDS as readonly CallFailureKind[]).includes(failure.kind) && terms.kinds.includes(failure.kind));
}

/** The wait before a try, in milliseconds: `tried` tries made again before it, the wait grown that many times, the provider's asked wait where it is kept to, never past the longest. */
export function retryWait(terms: RetryTerms, tried: number, asked?: number): number {
  const grown = terms.wait * terms.growth ** tried;
  return Math.min(terms.most, terms.asked && asked !== undefined ? Math.max(grown, asked) : grown);
}
