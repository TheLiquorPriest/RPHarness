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

/** What a request asks of its provider's cache as it goes out, from its payload as sent to `model` with `options` (`LayerEvent` `cache`). */
export function cacheAsked(asked: CacheRetention, payload: unknown, model: Model<Api>, options: SimpleStreamOptions): Extract<LayerEvent, { kind: "cache" }> {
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
  const lifetime = asked === "none" ? undefined : (getPromptCacheTtlMs(model, options) ?? (named.length > 0 ? Math.max(...named) : undefined));
  return { kind: "cache", asked, marks, ...(lifetime !== undefined ? { lifetime } : {}) };
}
