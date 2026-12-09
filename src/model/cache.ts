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
// And where the marks go (the plan's section 5.1), where pi-ai places them on the system prompt, the
// last tool (not on Bedrock) and the last message (on Anthropic's Messages and Bedrock only where it
// is the user's or a system message; on chat completions whoever's it is):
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
// fitted there, alike on the three shapes pi-ai marks: Anthropic's Messages, the chat completions
// that take its convention (OpenRouter's for Anthropic's models), and Bedrock's Converse, whose
// `cachePoint` is a block of its own after the one it closes. No other API takes a mark.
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

/** A place a mark can close in a request: a tool, a block of the system, a block of a message. */
interface Spot {
  /** Its text, where it is a text: what the front's texts are found by. */
  text: string | undefined;
  /** It is a part its shape marks, as pi-ai marks one: on Anthropic's Messages a text, a picture, a tool's result or a tool's change; on chat completions a text alone; on Bedrock any block. */
  markable: boolean;
  marked(): boolean;
  /** Marks it with `mark`, as pi-ai made its own. */
  mark(mark: Record<string, unknown>): void;
  unmark(): void;
  /** Its mark asks the short lifetime: the one named taken out. */
  shorten(): void;
}

/** A request as its marks are fitted: its tools, its system's blocks and its messages' blocks in the order its provider reads them, and pi-ai's own mark. */
interface Marked {
  placed: Record<string, unknown>;
  tools: Spot[];
  system(): Spot[];
  /** Each message by its role, its blocks read as they now stand. */
  messages: { role: unknown; spots(): Spot[] }[];
  /** The system's block `spot` parted after its first `chars` characters; the first part, marked as `mark`. */
  part(spot: Spot, chars: number, mark: Record<string, unknown>): Spot | undefined;
}

/** A mark written on the block itself (`cache_control`, Anthropic's and the chat completions that take its convention). */
function onBlock(block: Record<string, unknown>, text: string | undefined = typeof block["text"] === "string" ? block["text"] : undefined, markable = true): Spot {
  return {
    text,
    markable,
    marked: () => isRecord(block["cache_control"]),
    mark: (mark) => {
      block["cache_control"] = { ...mark };
    },
    unmark: () => {
      delete block["cache_control"];
    },
    shorten: () => {
      const mark = block["cache_control"];
      if (isRecord(mark)) {
        const { ttl: _ttl, ...short } = mark;
        block["cache_control"] = short;
      }
    },
  };
}

/** The kinds of block pi-ai marks on Anthropic's Messages; on chat completions, a text part alone. */
const MARKS_ON: Record<string, ReadonlySet<string>> = {
  "anthropic-messages": new Set(["text", "image", "tool_result", "tool_addition", "tool_removal"]),
  "openai-completions": new Set(["text"]),
};

/** A message's text parts and other blocks as spots of marks written on the block, each markable where `api`'s requests mark its kind; a text given bare stands as one spot that becomes its one block when it is marked. */
function blockSpots(message: unknown, api: string): Spot[] {
  if (!isRecord(message)) return [];
  const content = message["content"];
  if (typeof content === "string") {
    if (content === "") return [];
    return [
      {
        text: content,
        markable: true,
        marked: () => false,
        mark: (mark) => {
          message["content"] = [{ type: "text", text: content, cache_control: { ...mark } }];
        },
        unmark: () => undefined,
        shorten: () => undefined,
      },
    ];
  }
  const kinds = MARKS_ON[api];
  return Array.isArray(content) ? content.filter(isRecord).map((block) => onBlock(block, block["type"] === "text" && typeof block["text"] === "string" ? block["text"] : undefined, kinds?.has(String(block["type"])) === true)) : [];
}

/** A mark set as a block of its own after the block it closes (Bedrock's `cachePoint`), in `list`. */
function pointSpot(list: unknown[], block: Record<string, unknown>): Spot {
  const after = (): Record<string, unknown> | undefined => {
    const next = list[list.indexOf(block) + 1];
    return isRecord(next) && isRecord(next["cachePoint"]) ? next : undefined;
  };
  return {
    text: typeof block["text"] === "string" ? block["text"] : undefined,
    markable: true,
    marked: () => after() !== undefined,
    mark: (mark) => {
      if (after() === undefined) list.splice(list.indexOf(block) + 1, 0, { cachePoint: { ...mark } });
    },
    unmark: () => {
      const point = after();
      if (point !== undefined) list.splice(list.indexOf(point), 1);
    },
    shorten: () => {
      const point = after()?.["cachePoint"];
      if (isRecord(point)) delete point["ttl"];
    },
  };
}

/** Bedrock's blocks of a list, the points apart. */
function pointSpots(list: unknown): Spot[] {
  return Array.isArray(list) ? list.filter((block): block is Record<string, unknown> => isRecord(block) && !isRecord(block["cachePoint"])).map((block) => pointSpot(list, block)) : [];
}

/** A request on one of the three shapes that carry Anthropic's marks, as its marks are fitted; undefined for any other, and for one pi-ai placed no mark in. */
function markedOf(api: string, payload: Record<string, unknown>): Marked | undefined {
  const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  if (api === "anthropic-messages" || api === "openai-completions") {
    const tools = listOf(payload["tools"]).filter(isRecord);
    const all = listOf(payload["messages"]);
    // Chat completions carry the system as their first message (system or developer): its parts are the system's blocks.
    const head = api === "openai-completions" ? all.findIndex((message) => isRecord(message) && (message["role"] === "system" || message["role"] === "developer")) : -1;
    const lead = api === "openai-completions" ? (head === 0 ? all[0] : undefined) : undefined;
    const systemList = (): unknown[] => (api === "anthropic-messages" ? listOf(payload["system"]) : isRecord(lead) ? listOf(lead["content"]) : []);
    const messages = (lead === undefined ? all : all.slice(1)).map((message) => ({ role: isRecord(message) ? message["role"] : undefined, spots: () => blockSpots(message, api) }));
    const system = (): Spot[] => systemList().filter(isRecord).map((block) => onBlock(block));
    // pi-ai's own mark: on the system, a tool or a block of a message (where it made one, a system message given bare was made its one part).
    const mark = [...systemList(), ...tools, ...all.flatMap((message) => (isRecord(message) ? listOf(message["content"]) : []))].find((item) => isRecord(item) && isRecord(item["cache_control"]));
    if (!isRecord(mark) || !isRecord(mark["cache_control"])) return undefined;
    return {
      placed: mark["cache_control"],
      tools: tools.map((tool) => onBlock(tool, undefined)),
      system,
      messages,
      part: (spot, chars, made) => {
        const list = systemList();
        const block = list.find((item) => isRecord(item) && onBlock(item).text === spot.text && item["type"] === "text");
        if (!isRecord(block)) return undefined;
        const text = block["text"] as string;
        const first = { ...block, text: text.slice(0, chars), cache_control: { ...made } };
        list.splice(list.indexOf(block), 1, first, { ...block, text: text.slice(chars) });
        return onBlock(first);
      },
    };
  }
  if (api === "bedrock-converse-stream") {
    const toolConfig = payload["toolConfig"];
    const toolList = isRecord(toolConfig) ? listOf(toolConfig["tools"]) : [];
    const systemList = listOf(payload["system"]);
    const all = listOf(payload["messages"]);
    const point = [...systemList, ...all.flatMap((message) => (isRecord(message) ? listOf(message["content"]) : []))].find((item) => isRecord(item) && isRecord(item["cachePoint"]));
    if (!isRecord(point) || !isRecord(point["cachePoint"])) return undefined;
    return {
      placed: point["cachePoint"],
      tools: pointSpots(toolList),
      system: () => pointSpots(systemList),
      messages: all.map((message) => ({ role: isRecord(message) ? message["role"] : undefined, spots: () => (isRecord(message) ? pointSpots(message["content"]) : []) })),
      part: (spot, chars, made) => {
        const block = systemList.find((item) => isRecord(item) && item["text"] === spot.text);
        if (!isRecord(block)) return undefined;
        const text = block["text"] as string;
        const first = { ...block, text: text.slice(0, chars) };
        const at = systemList.indexOf(block);
        systemList.splice(at, 1, first, { cachePoint: { ...made } }, { ...block, text: text.slice(chars) });
        return pointSpot(systemList, first);
      },
    };
  }
  return undefined;
}

/**
 * Fits the marks of a request, in place, as `fit` says, on the three shapes that carry Anthropic's
 * marks: Anthropic's Messages, chat completions that take its convention (OpenRouter's for
 * Anthropic's models), and Bedrock's Converse, whose `cachePoint` closes the block before it. Any
 * other API's request is left as it is, and so is one pi-ai placed no mark in (no lifetime was
 * asked, or the model takes none). A mark is made as pi-ai made its own, lifetime included.
 * - The opening, where pi-ai lays it at the head of a system block that holds more (the prompt's
 *   own system text after it), becomes a block of its own, marked: the two texts joined are the
 *   block's as it was, what pi-ai put between them beginning the second.
 * - A request that ends on the assistant's prefilled start has its mark on the last block before the
 *   prefill: pi-ai marks no history of it on Anthropic's Messages and Bedrock, and the prefill itself
 *   on chat completions, which the next request does not share; that mark is taken off.
 * - The front's mark goes on the first block that ends with one of `fit.front`'s texts, tried in
 *   order: the earliest such block lies within what is shared, whatever else repeats the text later.
 * - The last tool is marked where pi-ai marked none of them (on Bedrock).
 * - Past the four marks the API takes, the tools' mark goes first (the opening's block, or the
 *   system's, stands for it: the API reads the tools, then the system, then the messages), then each
 *   system block's but the last two, then the opening's block's, never a message's. That is a
 *   trade: where the opening changes and the tools do not, nothing marks the tools' end, so the next
 *   request reads not even the tools from the cache. A handoff keeping the opening's cached start is
 *   worth more than the tools' read after a change of the opening, which is rare and made afresh once.
 */
export function fitMarks(api: string, payload: unknown, fit: MarkFit): void {
  if (!isRecord(payload)) return;
  const body = markedOf(api, payload);
  if (body === undefined) return;
  const opening = fit.opening;
  let head: Spot | undefined;
  if (opening !== undefined && opening !== "") {
    const whole = body.system().find((spot) => spot.text !== undefined && spot.text.startsWith(opening) && spot.text.length > opening.length);
    if (whole !== undefined) head = body.part(whole, opening.length, body.placed);
    else head = body.system().find((spot) => spot.text === opening);
  }
  // The request's end: the last part its shape marks, of its last message that has one (past a message with none, as the effort pi-ai sets between messages is), before the assistant's prefilled start where it ends on one. One mark stands there. pi-ai's mark stands for the end, but it marks only the user's message there (on Bedrock), the user's or a system message (on Anthropic's Messages), or anything but a system message (on chat completions), so it can fall on the prefill or on an earlier message that nothing after shares: every mark of pi-ai's on a message is taken off but the end's. Where pi-ai marked the end, its mark is the end's; a part it never marks (a picture, on chat completions) is never marked.
  const prefilled = body.messages.at(-1)?.role === "assistant";
  const upTo = prefilled ? body.messages.slice(0, -1) : body.messages;
  const endAt = upTo.findLastIndex((message) => message.spots().some((spot) => spot.markable));
  const endSpots = endAt < 0 ? [] : body.messages[endAt]!.spots();
  const endIndex = endSpots.findLastIndex((spot) => spot.markable);
  body.messages.forEach((message, at) => {
    message.spots().forEach((spot, index) => {
      if (at !== endAt || index !== endIndex) spot.unmark();
    });
  });
  const end = endSpots[endIndex];
  if (end !== undefined && !end.marked()) end.mark(body.placed);
  let front: Spot | undefined;
  for (const text of fit.front ?? []) {
    if (text === "") continue;
    const holder = body.messages.find((message) => message.spots().some((spot) => spot.text?.endsWith(text) === true));
    if (holder === undefined) continue;
    front = holder.spots().find((spot) => spot.text?.endsWith(text) === true);
    if (front !== undefined && !front.marked()) front.mark(body.placed);
    // Read again: a text given bare became the block its mark is on.
    front = holder.spots().find((spot) => spot.text?.endsWith(text) === true);
    break;
  }
  // The tools' mark, where pi-ai placed none (Bedrock's): the last tool closes them, as on the other shapes; past the four it is the first to give way.
  const lastTool = body.tools.at(-1);
  if (lastTool !== undefined && !body.tools.some((spot) => spot.marked())) lastTool.mark(body.placed);
  const inMessages = (): Spot[] => body.messages.flatMap((message) => message.spots()).filter((spot) => spot.marked());
  // The request's last mark is the one that moves with every call; the front's stands before it.
  const tail = inMessages().at(-1);
  if (fit.tailShort === true && tail !== undefined && tail.text !== front?.text) tail.shorten();
  const count = (): number => [...body.system(), ...body.tools].filter((spot) => spot.marked()).length + inMessages().length;
  const systemMarks = body.system().filter((spot) => spot.marked());
  const headText = head?.text;
  const others = systemMarks.slice(0, -1).filter((spot) => spot.text !== headText);
  const lastSystem = systemMarks.at(-1);
  const standIns = [...(systemMarks.length > 0 ? body.tools.filter((spot) => spot.marked()) : []), ...others, ...(head !== undefined && lastSystem !== undefined && lastSystem.text !== headText ? body.system().filter((spot) => spot.text === headText) : [])];
  for (const spot of standIns) {
    if (count() <= MOST_MARKS) break;
    spot.unmark();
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
