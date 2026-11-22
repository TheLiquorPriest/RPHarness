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
// the system prompt, the last tool and the last message: one more at the end of what the request
// shares with the one the session's previous turn sent (`fitMarks`), so that the next turn reads
// that front and writes only what was added to it; the marks kept to the four the API takes, by
// letting go of those another mark stands for; and, under `auto` while the chat is in play, the
// long lifetime asked of every mark but the request's last, which moves with every call.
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
  const systemMarks = system.filter(marked);
  const standIns = [...(systemMarks.length > 0 ? tools.filter(marked) : []), ...systemMarks.slice(0, -1)];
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
