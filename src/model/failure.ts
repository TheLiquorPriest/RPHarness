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
//
// Pi's list of the limits no try helps (pi-ai's `isProviderLimitError`) is read beside the
// product's own words for a call refused for want of credit.
//
// What the layer knew of a failure rides on the failed answer itself, as a diagnostic (pi-ai's place
// for a code and its data on an answer, `FACTS`): wherever the answer is kept, its facts are kept with
// it, so a run's decision about its next try (Pi's `onFailedAttempt`, `loop/runner.ts`) sorts each
// earlier try of the row as it sorts the one that just failed. The engines that make the tries are
// Pi's: Pi Durable's attempts for a conversation's call, pi-ai's two for every other; what is here is
// the policy they are given.

import type { CallFailureKind } from "../contract";
import { type AssistantMessage, isContextOverflow } from "@earendil-works/pi-ai";
import { isProviderLimitError } from "@earendil-works/pi-ai/utils/retry";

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
  /** Pi's verdict on the answer the call ended with (`isContextOverflow`, given the model's window): a request too long for its model. */
  overflow?: boolean;
  /** Its provider cut its request to fit and stopped at its length with nothing written (`cutToFitOf`): too long, with no words of its own. */
  cutToFit?: boolean;
}

/**
 * An answer its provider cut its request to fit and stopped at its length with nothing written (Pi's
 * verdict with the model's window, `isContextOverflow`): no answer, but a request too long for its
 * model, ended as the failed call it is, with no words of its own, so that whoever makes the call
 * sorts it as too long (`FailureFacts.cutToFit`). None for any other answer.
 */
export function cutToFitOf(answer: AssistantMessage, contextWindow: number): AssistantMessage | undefined {
  if (answer.stopReason !== "length" || answer.content.some((part) => part.type === "toolCall" || (part.type === "text" && part.text.trim() !== ""))) return undefined;
  if (!isContextOverflow(answer, contextWindow > 0 ? contextWindow : undefined)) return undefined;
  return { ...answer, content: [...answer.content], stopReason: "error", errorMessage: "" };
}

/** The code of the diagnostic a failed answer carries its facts under (`withFacts`): the layer's own, read by nobody but the harness. */
export const FACTS = "rph.callFacts";

/** The answer with what the layer knew of its failure on it (`FACTS`), in place of any it carried before. */
export function withFacts<M extends { diagnostics?: { type: string; timestamp: number; details?: object }[] }>(answer: M, facts: FailureFacts, at: number): M {
  const kept = (answer.diagnostics ?? []).filter((diagnostic) => diagnostic.type !== FACTS);
  return { ...answer, diagnostics: [...kept, { type: FACTS, timestamp: at, details: { ...facts } }] };
}

/** What the layer knew of the failure a failed answer ended in, as it carries it (`withFacts`); none where it carries none. */
export function factsOn(answer: { diagnostics?: readonly { type: string; details?: object }[] }): FailureFacts | undefined {
  const details = answer.diagnostics?.find((diagnostic) => diagnostic.type === FACTS)?.details;
  return details === undefined ? undefined : (details as FailureFacts);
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
const CREDIT = /insufficient[_ ](?:balance|quota|funds|credits?)|out of credits?|credit balance|exceeded your current quota|billing|payment required/i;
const KEY = /invalid[_ ](?:api[_ ])?key|incorrect api key|unauthori[sz]ed|authentication|sign-in couldn't be renewed|permission denied|forbidden/i;
const OVERLOADED = /overloaded|rate[_ ]limit|too many requests|slow down|at capacity|server is busy|try again later/i;
const CONNECTION = /closed or reset|connection was refused|was refused|could not be resolved|\bE(?:CONNRESET|CONNABORTED|CONNREFUSED|PIPE|NOTFOUND|AI_AGAIN)\b|socket|stream ended|ended before|premature|fetch failed|network|terminated/i;
const TIMEOUT = /timed out|timeout|went silent|gave no answer/i;
const SERVER = /internal server error|server error|bad gateway|service unavailable|\bapi_error\b/i;

/** What marks the groups of three of a number in a provider's words: a comma, a point, an apostrophe, an underscore, or white space of any kind, alone or in a run. */
const MARK = String.raw`(?:[,.'\u2019_]|\s+)`;
/**
 * A number in a provider's words (`n`): its digits whole, or written in groups of three, each group
 * after the first marked (`numberOf` holds the marks to one kind). Digits that run on, or that go on
 * after a mark in groups that are not of three ("131.07", "200 00"), are no such number, and nothing
 * is read of them. One that begins with three digits or fewer unbroken could be a later group of a
 * longer one: where digits stand before it, parted from it only by marks or white space ("1, 200"),
 * it is not read for certain, and nothing is read. One that begins with four or more is no group of
 * another, and is read whatever stands before it ("[1, 129024]").
 */
const N = String.raw`(?:(?<!\d|\d[,.'\u2019_\s]+)(?=\d{1,3}(?!\d))|(?<!\d)(?=\d{4}))(?<n>\d{1,3}(?:${MARK}\d{3})+|\d+)(?!\d|[,.'\u2019_\s]+\d)`;
/**
 * The tokens a refusal says the request came to, by the provider's words as pi-ai's own list of
 * them gives them (`utils/overflow.js`): Anthropic's, OpenAI's and OpenRouter's (the messages alone,
 * wherever the sentence names them, where it parts them from the answer's room), Google's, xAI's, Mistral's, the OpenAI-compatible
 * servers', Poolside's, Together AI's, GitHub Copilot's, Kimi's and DS4's.
 */
const COUNTS = [
  String.raw`${N}\s*tokens?\s*>\s*\d`,
  String.raw`resulted in ${N} tokens`,
  String.raw`${N} in the messages`,
  String.raw`${N} of text input`,
  String.raw`requested (?:about )?${N} tokens`,
  String.raw`input token count \(${N}\)`,
  String.raw`(?:prompt|request) contains ${N} tokens`,
  String.raw`input length \(?${N}\)? exceeds`,
  String.raw`input \(${N} tokens\) is longer`,
  String.raw`prompt token count of ${N}`,
  String.raw`\(requested: ${N}\)`,
  String.raw`prompt has ${N} tokens?`,
].map((source) => new RegExp(source, "i"));
/** The most tokens a refusal says the model takes, by the same providers' words, and DashScope's most input. */
const MAXIMA = [
  String.raw`tokens?\s*>\s*${N}`,
  String.raw`maximum context length (?:is |of |\()${N}`,
  String.raw`maximum number of tokens allowed \(${N}\)`,
  String.raw`maximum prompt length is ${N}`,
  String.raw`maximum allowed input length of ${N}`,
  String.raw`context length \(${N} tokens\)`,
  String.raw`exceeds the limit of ${N}`,
  String.raw`exceeded model token limit: ${N}`,
  String.raw`configured context size is ${N}`,
  String.raw`too large for model with ${N} maximum context length`,
  String.raw`range of input length should be \[\d+, *${N}\]`,
].map((source) => new RegExp(source, "i"));
/** How far past its most a refusal says the request went, where that is what it gives: Ollama's. */
const PAST = new RegExp(String.raw`exceeded (?:max )?context length by ${N} tokens?`, "i");

/** The first number one of `patterns` finds in `words`. */
function numberIn(words: string, patterns: readonly RegExp[]): number | undefined {
  for (const pattern of patterns) {
    const found = pattern.exec(words)?.groups?.["n"];
    if (found === undefined) continue;
    // Groups parted by marks that differ are no number read for certain: none is.
    const tokens = numberOf(found);
    return tokens !== undefined && tokens > 0 ? tokens : undefined;
  }
  return undefined;
}

/** A number as written (`N`), where every mark between its groups is of one kind: one and the same mark, or white space throughout. */
function numberOf(written: string): number | undefined {
  const marks = written.match(/\D+/g) ?? [];
  const space = marks.every((mark) => /^\s+$/.test(mark));
  if (!space && marks.some((mark) => mark !== marks[0])) return undefined;
  const tokens = Number(written.replace(/\D/g, ""));
  return Number.isFinite(tokens) ? tokens : undefined;
}

/**
 * What a provider's refusal of a request as too long says of it, where its words say it: the tokens
 * the request came to (`count`), the most its model takes (`maximum`), and how far past that the
 * request went (`past`, where that is all it gives). Each is absent where the words give none.
 */
export function refusedTokens(words: string): { count?: number; maximum?: number; past?: number } {
  const count = numberIn(words, COUNTS);
  const maximum = numberIn(words, MAXIMA);
  const past = numberIn(words, [PAST]);
  return { ...(count !== undefined ? { count } : {}), ...(maximum !== undefined ? { maximum } : {}), ...(past !== undefined ? { past } : {}) };
}

/**
 * A provider's stop reasons for a request it refused under its own policy, as pi-ai keeps them
 * (`rawStopReason`): Anthropic's refusal and its stop for content its filters flagged, OpenAI's
 * content filter, and Google's stops for safety, prohibited content, its blocklist and personal data.
 */
const REFUSING_STOPS: Readonly<Record<string, true>> = { refusal: true, sensitive: true, content_filter: true, SAFETY: true, PROHIBITED_CONTENT: true, BLOCKLIST: true, SPII: true, IMAGE_SAFETY: true, IMAGE_PROHIBITED_CONTENT: true };
/** A refusal in the words pi-ai or a provider gives it, where no stop reason reached the layer: Anthropic's explanations, pi-ai's own words for each such stop, Google's prompt blocked. */
const REFUSED = /request was blocked|violat\w* (?:\S+ ){0,4}?(?:terms of service|usage polic|acceptable use)|refused to complete the request|content filtering policy|Provider stopped with: (?:sensitive|SAFETY|PROHIBITED_CONTENT|BLOCKLIST|SPII|IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT)\b|Provider finish_reason: content_filter|prompt blocked:/i;
/**
 * The units a wait is said in, as Go prints a duration ("6m0s", "1m26.4s", "436ms") or in words ("1
 * minute", "30 seconds", "2 hours"); each runs to the end of its word, so that "5 months" is none.
 */
const UNIT_NAMES = "milliseconds?|ms|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s";
/** One part of a wait said in a sentence: a number, a fraction on it where there is one, and its unit. */
const WAIT_PART = String.raw`(\d+(?:\.\d+)?)\s*(${UNIT_NAMES})(?![a-zµ])`;
const PART = String.raw`\d+(?:\.\d+)?\s*(?:${UNIT_NAMES})(?![a-zµ])`;
/** A wait a provider asks for in its words, one part or a run of them: "Please try again in 6.124s", "in 6m0s", "retry after 1 minute 30 seconds". */
const ASKED = new RegExp(String.raw`(?:try again|retry)(?: (?:in|after))? (${PART}(?:(?:\s*,\s*|\s+and\s+|\s*)${PART})*)`, "i");
/** Each unit's milliseconds, largest first: a run names each unit once, the larger before the smaller, as Go and a sentence both do. */
const UNITS: readonly { test: RegExp; ms: number }[] = [
  { test: /^(?:hours?|hrs?|h)$/, ms: 3_600_000 },
  { test: /^(?:minutes?|mins?|m)$/, ms: 60_000 },
  { test: /^(?:seconds?|secs?|s)$/, ms: 1000 },
  { test: /^(?:milliseconds?|ms)$/, ms: 1 },
];
/** Google's own way of saying the wait in its error's body: the `retryDelay` of its `RetryInfo`, a duration in seconds ("23s", "0.5s"). */
const RETRY_DELAY = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/;
/** ChatGPT's own way of saying when a usage limit ends: `resets_in_seconds` in its error's body. */
const RESETS_IN = /"resets_in_seconds"\s*:\s*(\d+(?:\.\d+)?)/;

/**
 * The wait a provider's words ask for, in milliseconds: said in a sentence, one part or a run of them
 * summed, or in the fields of its error's body that Google and ChatGPT say it in. A run that names a
 * unit twice, or a smaller one before a larger, is not read for certain: no wait.
 */
function askedIn(words: string): number | undefined {
  const delay = RETRY_DELAY.exec(words)?.[1] ?? RESETS_IN.exec(words)?.[1];
  if (delay !== undefined) return Math.ceil(Number(delay) * 1000);
  const run = ASKED.exec(words)?.[1];
  if (run === undefined) return undefined;
  let ms = 0;
  let rank = -1;
  for (const part of run.matchAll(new RegExp(WAIT_PART, "gi"))) {
    const at = UNITS.findIndex((unit) => unit.test.test((part[2] ?? "").toLowerCase()));
    if (at <= rank) return undefined;
    rank = at;
    ms += Number(part[1]) * (UNITS[at]?.ms ?? 0);
  }
  return Math.ceil(ms);
}

/**
 * The two phrases of pi-ai's list of limits no try helps that name no limit of their own, taken out of
 * a provider's words before pi-ai is asked. Google says its per-minute quota, which ends within a
 * minute, as "Quota exceeded for quota metric '… requests per minute'", and a quota that asks a short
 * wait speaks of the plan's "billing details": either alone would sort a busy provider as one out of
 * credit, which no try helps. The named limits of the list (a plan's, a subscription's, a
 * workspace's, `insufficient_quota`, z.ai's code 1308) are read as they are.
 */
const GENERIC_LIMIT_WORDS = /quota exceeded|billing/gi;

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

/** What a status says broke the call, given its words; a limit asked to be waited out within the longest wait kept (`within`) is a busy provider, while a 429 asking longer than the longest wait kept (`longAsked`) or short-circuited by an active quota cooldown (`unmade`) is credit. */
function byStatus(status: number, words: string, within: boolean, longAsked = false, unmade = false): CallFailureKind {
  if (status === 401 || status === 403) return "key";
  if (status === 402) return "credit";
  if (status === 408 || status === 504) return "timeout";
  if (status === 413) return "too-long";
  if (status === 429) return (CREDIT.test(words) && !within) || longAsked || unmade ? "credit" : "overloaded";
  if (status === 503 || status === 529) return "overloaded";
  if (status >= 500) return "server";
  return "invalid";
}

/**
 * What broke a call, by what the layer knew of it and else by its words. A refusal is known by the
 * provider's stop reason first; by its words only where its server answered no status, or 400. A
 * request too long for its model is known by Pi's verdict on its answer (`FailureFacts.overflow`),
 * whatever its status: the one judge of it, which the run goes by when it makes room and sends it
 * again. A usage, quota, plan or billing limit is `credit`, which no try helps: one pi-ai's own list
 * names (`isProviderLimitError`, by this repository's patch of pi-ai; its generic phrases taken out,
 * `GENERIC_LIMIT_WORDS`), on any status but a server's fault, or one the product's own words name on
 * a 429. Where the provider asks a wait within the longest the user's settings keep to (`terms`:
 * `calls.maxRetryWaitSeconds` where `calls.retryWaitAsAsked` is on), such a limit on a 429 or with no
 * status is a busy provider, waited for and tried again. Without `terms`, no wait is kept to.
 */
export function failureOf(words: string, facts: FailureFacts = {}, terms?: Pick<RetryTerms, "asked" | "most">): CallFailure {
  const said = Number(STATUS.exec(words.trim())?.[1]);
  const status = facts.status !== undefined && facts.status >= 400 ? facts.status : said >= 400 && said <= 599 ? said : undefined;
  const asked = facts.asked ?? askedIn(words);
  const refused = (facts.stop !== undefined && Object.hasOwn(REFUSING_STOPS, facts.stop)) || ((status === undefined || status === 400) && REFUSED.test(words));
  const within = asked !== undefined && terms?.asked === true && asked <= terms.most;
  const longAsked = status === 429 && asked !== undefined && terms?.asked === true && asked > terms.most;
  const named = (status === undefined || status < 500) && isProviderLimitError(words.replace(GENERIC_LIMIT_WORDS, ""));
  const kind: CallFailureKind = refused
    ? "refused"
    : facts.overflow === true
      ? "too-long"
      : named
        ? within && (status === undefined || status === 429)
          ? "overloaded"
          : "credit"
        : status !== undefined
          ? byStatus(status, words, within, longAsked, facts.unmade === true)
          : facts.unmade === true
            ? "unmade"
            : facts.silent === true
              ? "timeout"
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

/** The wait its provider asked for, as a try waits it (`calls.retryWaitAsAsked`, never past `calls.maxRetryWaitSeconds`); undefined where it asked none or the settings keep to none. */
export function askedWaitOf(terms: RetryTerms, asked: number | undefined): number | undefined {
  return terms.asked && asked !== undefined ? Math.min(terms.most, asked) : undefined;
}

/** The wait before a try, in milliseconds: `tried` tries made again before it, the wait grown that many times, the provider's asked wait where it is kept to, never past the longest. */
export function retryWait(terms: RetryTerms, tried: number, asked?: number): number {
  const grown = terms.wait * terms.growth ** tried;
  return Math.min(terms.most, terms.asked && asked !== undefined ? Math.max(grown, asked) : grown);
}
