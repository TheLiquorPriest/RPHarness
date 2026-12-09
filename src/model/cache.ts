// What a model call asks of its provider's cache, read from its request as the request goes out
// (series 1.2's plan, its section 4: RPH reports, for every model call, the lifetime it asked of
// the cache, and marks a call that read nothing though its agent had sent the same front before).
// The layer alone knows it: the lifetime the user's `calls.cacheRetention` gives the call; the
// marks its payload places, where its API takes marks (Anthropic's `cache_control`, on Anthropic's
// API and on others that take its convention, and Bedrock's `cachePoint`); and how long its
// provider keeps what it was asked to keep: the model's own lifetime for that tier where pi-ai
// knows one, else what the payload's own words say (a mark's `ttl`, OpenAI's
// `prompt_cache_retention`), a mark that names no lifetime keeping the one Anthropic's API gives
// such a mark. The run judges a lapse of the cache by it (`loop/runner.ts`).
//
// And where the marks go (the plan's section 5.1), on Anthropic's API, whose marks pi-ai places on
// the system prompt, the last tool and the last message where it is the user's or a system message:
// one more at the end of what the request shares with the one the session's previous turn sent
// (`fitMarks`), so that the next turn reads that front and writes only what was added to it; the
// agent's opening a system block of its own, marked, apart from the prompt's system text pi-ai lays
// in the same block, so that a request whose prompt is let go (a handoff) still reads the opening
// from the cache; the last message before a prefilled start marked, where the request ends on the
// assistant's prefill and pi-ai marks nothing of its history; the marks kept to the four the API
// takes, by letting go of those another mark stands for; and, under `auto` while the chat is in
// play, the long lifetime asked of every mark but the request's last, which moves with every call.
// pi-ai gives no option for a mark on a block of its own choosing: the payload hook, through which
// every request passes on its way out, is its means for a host to fit a body, and the marks are
// fitted there. Only Anthropic's Messages is fitted: pi-ai's marks on Bedrock's `cachePoint` and on
// a chat-completions server that takes Anthropic's (OpenRouter's for Anthropic's models) stand as
// placed, the front's mark among them, so the three are fitted together there or not at all.
import type { Api, CacheRetention, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { getPromptCacheTtlMs } from "@earendil-works/pi-ai";
import type { CacheMark } from "../contract";
import { isRecord } from "../contract/json";
import type { LayerEvent } from "./source";

/** The lifetime Anthropic's API keeps a mark that names none for: the provider's own term, not a choice of RPH's. */
const UNNAMED_MARK = "5m";

/** A lifetime as a provider's payload writes one (`5m`, `1h`, `24h`), in milliseconds; undefined for any other word. */
function durationOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const found = /^(\d+)([smh])$/.exec(value);
  if (found === null) return undefined;
  return Number(found[1]) * (found[2] === "h" ? 3_600_000 : found[2] === "m" ? 60_000 : 1_000);
}

/** The lifetime a mark on an item of a payload's list names, on the item itself or on a block of its content; the unnamed one's for a mark that names none; undefined for an item with no mark. */
function markOf(item: unknown): string | undefined {
  if (!isRecord(item)) return undefined;
  for (const key of ["cache_control", "cachePoint"]) {
    const mark = item[key];
    if (isRecord(mark)) return typeof mark["ttl"] === "string" ? mark["ttl"] : UNNAMED_MARK;
  }
  const content = item["content"];
  return Array.isArray(content) ? content.map(markOf).find((ttl) => ttl !== undefined) : undefined;
}

/** The marks Anthropic's API takes in one request: the provider's own term, not a choice of RPH's. */
const MOST_MARKS = 4;

/** What the layer does to the marks pi-ai placed, as a request goes out. */
export interface MarkFit {
  /** The texts a mark at the shared front goes by, the last whole shared message first; none: no such mark. */
  front?: readonly string[];
  /** `auto` while the chat is in play: every mark but the request's last asks the long lifetime pi-ai gave it, and the last one the short. */
  tailShort?: boolean;
  /** The agent's opening as pi-ai lays it at the head of the system prompt: a system block that starts with it and holds more is parted after it, the opening's block marked. None: the system stands as pi-ai laid it. */
  opening?: string;
}

/** A message's content as blocks: a text given bare is made the one block it is, so that it can carry a mark. */
function blocksOf(message: unknown, make: boolean): Record<string, unknown>[] {
  if (!isRecord(message)) return [];
  const content = message["content"];
  if (typeof content === "string" && make) {
    const block = { type: "text", text: content };
    message["content"] = [block];
    return [block];
  }
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/** Whether a block, or a message's bare text, ends with `text`. */
function endsWith(item: unknown, text: string): boolean {
  return typeof item === "string" ? item.endsWith(text) : isRecord(item) && item["type"] === "text" && typeof item["text"] === "string" && item["text"].endsWith(text);
}

/**
 * Fits the marks of a request to Anthropic's API, in place, as `fit` says; any other API's request
 * is left as it is, and so is one pi-ai placed no mark in (no lifetime was asked). The mark at the
 * shared front goes on the first block of the request that ends with one of `fit.front`'s texts,
 * tried in order: the earliest such block lies within what is shared, whatever else repeats the
 * text later. A mark is made as pi-ai made its own, lifetime included. Past the API's four, the
 * tools' mark goes first (the system prompt's stands for it: the API reads tools, then the system
 * prompt, then the messages), then each mark of the system prompt but its last.
 */
export function fitMarks(api: string, payload: unknown, fit: MarkFit): void {
  if (api !== "anthropic-messages" || !isRecord(payload)) return;
  const system = Array.isArray(payload["system"]) ? payload["system"].filter(isRecord) : [];
  const tools = Array.isArray(payload["tools"]) ? payload["tools"].filter(isRecord) : [];
  const messages: unknown[] = Array.isArray(payload["messages"]) ? payload["messages"] : [];
  const marked = (item: Record<string, unknown>): boolean => isRecord(item["cache_control"]);
  const inMessages = (): Record<string, unknown>[] => messages.flatMap((message) => blocksOf(message, false)).filter(marked);
  const placed = [...system, ...tools, ...inMessages()].find(marked)?.["cache_control"];
  if (!isRecord(placed)) return;
  // The opening apart from what follows it in the same block (the prompt's own system text): its block ends where the opening does, and the rest, with what pi-ai put between them, begins the next, so the texts joined are the block's text as it was.
  const opening = fit.opening;
  if (opening !== undefined && opening !== "" && Array.isArray(payload["system"])) {
    const at = system.findIndex((block) => block["type"] === "text" && typeof block["text"] === "string" && block["text"].startsWith(opening) && block["text"].length > opening.length);
    const block = system[at];
    if (block !== undefined) {
      const text = block["text"] as string;
      const head = { ...block, text: opening, cache_control: { ...placed } };
      const rest = { ...block, text: text.slice(opening.length) };
      system.splice(at, 1, head, rest);
      payload["system"] = system;
    }
  }
  // A request that ends on the assistant's prefilled start: pi-ai marks only a last message that is the user's or a system message, so its history would never be read from the cache. The last block before the prefill is marked instead (past a message with no block, as the effort pi-ai sets between messages is one).
  const lastMessage = messages.at(-1);
  if (isRecord(lastMessage) && lastMessage["role"] === "assistant") {
    const before = messages.slice(0, -1).findLast((message) => blocksOf(message, false).length > 0 || (isRecord(message) && typeof message["content"] === "string" && message["content"] !== ""));
    const block = before === undefined ? undefined : blocksOf(before, true).at(-1);
    if (block !== undefined && !marked(block)) block["cache_control"] = { ...placed };
  }
  let front: Record<string, unknown> | undefined;
  for (const text of fit.front ?? []) {
    if (text === "") continue;
    const holder = messages.find((message) => isRecord(message) && (endsWith(message["content"], text) || blocksOf(message, false).some((block) => endsWith(block, text))));
    if (holder === undefined) continue;
    front = blocksOf(holder, true).find((block) => endsWith(block, text));
    break;
  }
  if (front !== undefined && !marked(front)) front["cache_control"] = { ...placed };
  // The request's last mark is the one pi-ai moves with every call; the front's stands before it.
  const last = inMessages().at(-1);
  if (fit.tailShort === true && last !== undefined && last !== front && isRecord(last["cache_control"])) {
    const { ttl: _ttl, ...short } = last["cache_control"];
    last["cache_control"] = short;
  }
  const count = (): number => [...system, ...tools].filter(marked).length + inMessages().length;
  // Past the four, what an earlier mark's prefix holds is read through a later one: the API reads the tools, then the system blocks, then the messages. The tools' mark goes first (the opening's block, or the system's, stands for it), then each system block's but the last two, then the opening's block's (the system's last stands for it), never the messages'.
  const systemMarks = system.filter(marked);
  const head = opening === undefined ? undefined : system.find((block) => block["text"] === opening && marked(block));
  const others = systemMarks.slice(0, -1).filter((block) => block !== head);
  const standIns = [...(systemMarks.length > 0 ? tools.filter(marked) : []), ...others, ...(head !== undefined && head !== systemMarks.at(-1) ? [head] : [])];
  for (const item of standIns) {
    if (count() <= MOST_MARKS) break;
    delete item["cache_control"];
  }
}

/**
 * What a request asks of its provider's cache as it goes out, from its payload as sent to `model` with `options` (`LayerEvent` `cache`);
 * `soonest`: how soon the first of what it asked to keep lapses, in milliseconds, where the layer knows it, which a warm read is timed by.
 */
export function cacheAsked(asked: CacheRetention, payload: unknown, model: Model<Api>, options: SimpleStreamOptions): Extract<LayerEvent, { kind: "cache" }> & { soonest?: number } {
  const marks: CacheMark[] = [];
  const named: number[] = [];
  const unnamed = durationOf(UNNAMED_MARK) ?? 0;
  if (isRecord(payload)) {
    const toolConfig = payload["toolConfig"];
    const lists: [CacheMark["at"], unknown][] = [
      ["system", payload["system"]],
      ["tools", payload["tools"] ?? (isRecord(toolConfig) ? toolConfig["tools"] : undefined)],
      ["messages", payload["messages"]],
    ];
    for (const [at, list] of lists) {
      if (!Array.isArray(list)) continue;
      list.forEach((item, index) => {
        const ttl = markOf(item);
        if (ttl === undefined) return;
        const ms = durationOf(ttl);
        if (ms !== undefined) named.push(ms);
        marks.push({ at, index, lifetime: ms !== undefined && ms > unnamed ? "long" : "short" });
      });
    }
    const retention = durationOf(payload["prompt_cache_retention"]);
    if (retention !== undefined) named.push(retention);
  }
  // What the request asked to keep lives as long as the longest lifetime it asked for any of it.
  const known = asked === "none" ? undefined : getPromptCacheTtlMs(model, options);
  const lifetime = asked === "none" ? undefined : (known ?? (named.length > 0 ? Math.max(...named) : undefined));
  // The first of it to lapse: the shortest lifetime a mark names, else the request's one lifetime.
  const soonest = asked === "none" ? undefined : named.length > 0 ? Math.min(...named, ...(known !== undefined && marks.length === 0 ? [known] : [])) : known;
  return { kind: "cache", asked, marks, ...(lifetime !== undefined ? { lifetime } : {}), ...(soonest !== undefined ? { soonest } : {}) };
}
