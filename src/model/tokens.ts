// Token counts per model call: what a call sent (and how much of it the provider read from its cache,
// and wrote to it), and what it wrote (and how much of that was reasoning), read from the usage pi-ai
// reports for the answer. A count the provider never reports is an estimate, from the call's text at
// a number of characters per token, flagged as one. What a call wrote to the cache is no estimate: it
// is there only where the provider reports writes (Anthropic's API always does, any other when it
// wrote some). Calls are counted in tokens alone: nothing here prices them.
//
// pi-ai's `input` leaves out what was read from the cache and written to it, and its `output` holds
// the reasoning; a call's tokens in here are the whole of what was sent.

import type { Api, AssistantMessage, Message, Model, Tool } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai";

/** A text's tokens, estimated at the ratio the user's `tokens.charsPerToken` gives: whole tokens, rounded up. */
export function tokensOf(text: string, charsPerToken: number): number {
  return Math.ceil(text.length / charsPerToken);
}

/** What tools weigh in a call's prompt, as estimated: each one's name, description and schema. */
function toolsText(tools: readonly Tool[] | undefined): string {
  return (tools ?? []).map((t) => `${t.name} ${t.description} ${JSON.stringify(t.parameters)}`).join("\n");
}

/** A message's text as the estimate counts it: its text, its thinking, each call and result, and a system message's tools (an image counts as nothing: its tokens are the provider's to tell). */
export function messageText(m: Message): string {
  switch (m.role) {
    case "system":
      return [contentText(m.content), ...Object.values(m.sections ?? {}).filter((s): s is string => s !== null), toolsText(m.toolsAdded)].join("\n");
    case "user":
    case "toolResult":
      return contentText(m.content);
    case "assistant":
      return m.content.map((b) => (b.type === "text" ? b.text : b.type === "thinking" ? b.thinking : `${b.name} ${JSON.stringify(b.arguments)}`)).join("\n");
  }
}

/** A call's prompt as estimated before it is sent: every message, with the tools its system messages declare. */
export function promptTokens(messages: readonly Message[], charsPerToken: number): number {
  let tokens = 0;
  for (const m of messages) tokens += tokensOf(messageText(m), charsPerToken);
  return tokens;
}

/** A request's characters as the estimate counts them, and whether it holds a picture (whose tokens the estimate cannot know), for a connection's ratio (`ratio.ts`). */
export function promptChars(messages: readonly Message[]): { chars: number; pictures: boolean } {
  let chars = 0;
  let pictures = false;
  for (const m of messages) {
    chars += messageText(m).length;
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
 * A request's prompt as estimated before it is sent. Where a provider counted an earlier request
 * this one goes on from (every message that request was sent still here, the very same, in its
 * place), it starts from that count and estimates only what was added since, at the ratio; else
 * every message is estimated.
 */
export function requestTokens(messages: readonly Message[], charsPerToken: number, counted?: ProviderCount): number {
  const goesOn = counted !== undefined && counted.messages.length > 0 && counted.messages.length <= messages.length && counted.messages.every((m, at) => messages[at] === m);
  if (!goesOn) return promptTokens(messages, charsPerToken);
  return counted.tokens + promptTokens(messages.slice(counted.messages.length), charsPerToken);
}

/** A call's own estimate, for whatever its provider doesn't report: the prompt, the answer and its reasoning. */
export interface UsageEstimate {
  in: number;
  out: number;
  reasoningOut: number;
}

/** What a call sent and what came back, estimated. */
export function estimateOf(sent: readonly Message[], answer: AssistantMessage, charsPerToken: number): UsageEstimate {
  let text = "";
  let reasoning = "";
  for (const b of answer.content) {
    if (b.type === "thinking") reasoning += b.thinking;
    else text += b.type === "text" ? b.text : `${b.name} ${JSON.stringify(b.arguments)}`;
  }
  return { in: promptTokens(sent, charsPerToken), out: tokensOf(text, charsPerToken), reasoningOut: tokensOf(reasoning, charsPerToken) };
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
