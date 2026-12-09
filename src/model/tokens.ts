// Token counts per model call: what a call sent (and how much of it the provider read from its cache,
// and wrote to it), and what it wrote (and how much of that was reasoning), read from the usage pi-ai
// reports for the answer. A count the provider never reports is an estimate, flagged as one. What a
// call wrote to the cache is no estimate: it is there only where the provider reports writes
// (Anthropic's API always does, any other when it wrote some). Calls are counted in tokens alone:
// nothing here prices them.
//
// The one count (4.86): every estimate the harness makes is pi-ai's (`utils/estimate`), at the
// characters to a token the count is made at (a connection's ratio where a connection is at hand,
// else `tokens.charsPerToken`), a picture at exactly `tokens.pictureTokens` whatever those characters.
// The ratio is heard on the characters pi-ai's estimate counts (`promptChars`), so the estimate at it
// comes out at the provider's count. Nothing outside this file divides characters by a ratio, or
// multiplies tokens by one.
//
// pi-ai's `input` leaves out what was read from the cache and written to it, and its `output` holds
// the reasoning; a call's tokens in here are the whole of what was sent.

import type { Api, AssistantMessage, ImageContent, Message, Model, TextContent } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai";
import { type EstimateOptions, estimateCharsTokens, estimateMessageChars, estimateMessageTokens, estimateTextAndImageContentTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

/** pi-ai's estimate at `charsPerToken`, a picture counted as exactly `pictureTokens` tokens whatever the characters to a token: what a model given to pi-ai carries as its `estimate`, so that pi-ai and Pi Durable count as the harness does. */
export function estimateAt(charsPerToken: number, pictureTokens: number): EstimateOptions {
  return { charsPerToken, imageTokens: pictureTokens };
}

/** A text's tokens, by pi-ai's estimate at `charsPerToken`: whole tokens, rounded up. */
export function tokensOf(text: string, charsPerToken: number): number {
  return estimateTextTokens(text, { charsPerToken });
}

/** The tokens of a text known by its length alone (a file's size, a sum of a request's parts), by pi-ai's estimate at `charsPerToken`. */
export function charsTokens(chars: number, charsPerToken: number): number {
  return estimateCharsTokens(chars, { charsPerToken });
}

/** The most characters of text that pi-ai's estimate at `charsPerToken` counts as `tokens` at most: what a room in tokens holds of a text. */
export function charsFor(tokens: number, charsPerToken: number): number {
  return Math.max(0, Math.floor(tokens * charsPerToken));
}

/** A tool's answer as a request counts it (its texts and its reports as parts of text, each picture at `pictureTokens`), by pi-ai's estimate at `charsPerToken`. */
export function contentTokens(content: readonly (TextContent | ImageContent)[], charsPerToken: number, pictureTokens: number): number {
  return estimateTextAndImageContentTokens([...content], estimateAt(charsPerToken, pictureTokens));
}

/** How far a provider's own count of a request it refused (`counted`, where it said one) stands past this count of it (`tokens`): what `scaledTokens` corrects a count by. 1 where it said none, or no more than this count. */
export function refusedScale(counted: number | undefined, tokens: number): number {
  return counted !== undefined && tokens > 0 && counted > tokens ? counted / tokens : 1;
}

/** A count corrected by what a provider said of a request it refused as too long: it counted the request at `scale` times this count (a scale of 1 or less: no more than this count), so `tokens` of this count come to this many by its. */
export function scaledTokens(tokens: number, scale: number): number {
  return Math.ceil(tokens * Math.max(1, scale));
}

/** What a message says, as a window's thing or a summary's material holds it: its text, its thinking, each call as its name and arguments, and a system message's text and sections. */
export function messageText(m: Message): string {
  switch (m.role) {
    case "system":
      return [contentText(m.content), ...Object.values(m.sections ?? {}).filter((s): s is string => s !== null)].join("\n");
    case "user":
    case "toolResult":
      return contentText(m.content);
    case "assistant":
      return m.content.map((b) => (b.type === "text" ? b.text : b.type === "thinking" ? b.thinking : `${b.name} ${JSON.stringify(b.arguments)}`)).join("\n");
  }
}

/** A call's prompt by pi-ai's estimate: every message at `charsPerToken`, the tools its system messages declare as their JSON, each picture as `pictureTokens`. */
export function promptTokens(messages: readonly Message[], charsPerToken: number, pictureTokens: number): number {
  const at = estimateAt(charsPerToken, pictureTokens);
  let tokens = 0;
  for (const m of messages) tokens += estimateMessageTokens(m, at);
  return tokens;
}

/** A request's characters as pi-ai's estimate counts them, a picture as none, and whether it holds a picture, which no characters stand for: for a connection's ratio (`ratio.ts`). */
export function promptChars(messages: readonly Message[]): { chars: number; pictures: boolean } {
  let chars = 0;
  let pictures = false;
  for (const m of messages) {
    chars += estimateMessageChars(m, { imageChars: 0 });
    if ((m.role === "user" || m.role === "toolResult") && Array.isArray(m.content) && m.content.some((part) => part.type === "image")) pictures = true;
  }
  return { chars, pictures };
}

/** A provider's count of a request it was sent: the messages as they went, and the tokens it reported they came to (what it read from its cache and wrote to it included). */
export interface ProviderCount {
  messages: readonly Message[];
  tokens: number;
}

/**
 * A request's prompt as estimated before it is sent: the one count of a request's size. Where a
 * provider counted an earlier request this one goes on from (every message that request was sent
 * still here, the very same, in its place), it starts from that count and estimates only what was
 * added since; else every message is estimated. Every size the harness gives of a request (the
 * room it asks for a reply, the rescue's weighing, the window's ledger and what a change spares)
 * is this count.
 *
 * pi-ai's `estimateContextTokens` is not this count and stands in no number of the harness's: it
 * starts from the newest answer's whole usage, its output included, so after an answer whose
 * reasoning the provider counted and did not return, it stands that much above what is sent next
 * (5,997 tokens above, for 6,000 of reasoning, in 4.86's second reading's probe `q6-room-count`).
 * pi-ai fits a reply's room by it (`clampMaxTokensToContext`) after the harness has asked its own,
 * and Pi Durable's threshold reads it: each can only make a reply's room, or the work held before a
 * compaction, smaller than this count would, never let a request past its window.
 */
export function requestTokens(messages: readonly Message[], charsPerToken: number, pictureTokens: number, counted?: ProviderCount): number {
  const goesOn = counted !== undefined && counted.messages.length > 0 && counted.messages.length <= messages.length && counted.messages.every((m, at) => messages[at] === m);
  if (!goesOn) return promptTokens(messages, charsPerToken, pictureTokens);
  return counted.tokens + promptTokens(messages.slice(counted.messages.length), charsPerToken, pictureTokens);
}

/** A call's own estimate, for whatever its provider doesn't report: the prompt, the answer and its reasoning. */
export interface UsageEstimate {
  in: number;
  out: number;
  reasoningOut: number;
}

/** What a call sent and what came back, estimated. */
export function estimateOf(sent: readonly Message[], answer: AssistantMessage, charsPerToken: number, pictureTokens: number): UsageEstimate {
  let text = "";
  let reasoning = "";
  for (const b of answer.content) {
    if (b.type === "thinking") reasoning += b.thinking;
    else text += b.type === "text" ? b.text : `${b.name}${JSON.stringify(b.arguments)}`;
  }
  return { in: promptTokens(sent, charsPerToken, pictureTokens), out: tokensOf(text, charsPerToken), reasoningOut: tokensOf(reasoning, charsPerToken) };
}

export type UsageField = "in" | "cachedIn" | "out" | "reasoningOut";

/** One call's tokens: `in` (of which `cachedIn` read from the cache, `cacheWrite` written to it) and `out` (of which `reasoningOut` reasoning). */
export interface CallUsage {
  in: number;
  cachedIn: number;
  cacheWrite?: number;
  out: number;
  reasoningOut: number;
  /** The counts the provider didn't report, which hold the estimate. */
  estimated: UsageField[];
}

/**
 * A call's tokens from pi-ai's report of its answer, by the API it went through (see the head of
 * this file); `estimate` fills each count the provider didn't report, listed in `estimated`. An
 * answer whose usage is all nought had none reported at all (a server that sends no usage): its
 * counts are all the estimate's.
 */
export function callUsage(answer: AssistantMessage, model: Pick<Model<Api>, "api">, estimate: UsageEstimate): CallUsage {
  const { usage } = answer;
  const estimated: UsageField[] = [];
  const guess = (field: UsageField, value: number): number => {
    estimated.push(field);
    return value;
  };
  if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) {
    return { in: guess("in", estimate.in), cachedIn: guess("cachedIn", 0), out: guess("out", estimate.out + estimate.reasoningOut), reasoningOut: guess("reasoningOut", estimate.reasoningOut), estimated };
  }
  return {
    in: usage.input + usage.cacheRead + usage.cacheWrite,
    cachedIn: usage.cacheRead,
    ...(model.api === "anthropic-messages" || usage.cacheWrite > 0 ? { cacheWrite: usage.cacheWrite } : {}),
    out: usage.output,
    reasoningOut: usage.reasoning ?? guess("reasoningOut", estimate.reasoningOut),
    estimated,
  };
}
