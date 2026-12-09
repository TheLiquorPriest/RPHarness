// The cached start of a request, read from what its provider received (task 4.92): a provider reads
// from its cache the longest start of a request, in its own order of the request's parts, that it
// holds from an earlier request it was asked to keep. That order is Anthropic's tools, its system
// blocks, then its messages' blocks; OpenAI's Responses tools, instructions, then the input's items;
// a chat-completions server's tools, then its messages; Gemini's system instruction, its tools, then
// its contents. Anthropic's API keeps only what ends at a mark (`cache_control`); the others keep any
// start. Each part is read as its JSON with the marks taken out, so that a mark moved changes no
// part, and whether it carries a mark is noted beside it.
//
// The rules, for each agent (its address, its model and the first line of its system text, the words
// its definition begins with):
// - `opening`: every request carries the agent's opening as its first request did: the tools and the
//   system (with OpenAI's and a chat server's system messages at the head of the list).
// - `fields`: every field of a request besides its parts and its room is as in the agent's request
//   before, where nothing meant to change it came between.
// - `extends`: a later call of the agent in the same turn is an earlier one of the turn whole, with
//   what came after it.
// - `front`: the agent's first call of a later turn shares, with one of its calls of the turns
//   before, the opening and the host's history through the front, the last message it shares with
//   the turn before.
// - `history`: on Anthropic's API, where the provider keeps only what ends at a mark, one of those
//   calls placed a mark at or past the history this turn reads: the front the turn before shared with
//   its own turn before, where the layer marks it, so that each turn writes again only what the turn
//   before added; or, after a turn with none before, the history that turn was given.
// A call after a moment meant to change the start is held, against every earlier call of its agent,
// to what that moment keeps: after a compaction, which summarizes the session's own work, the opening
// and the front; after a handoff, which puts the agent's note in place of everything after its
// opening block, the opening alone. The call after it is held to all of them again.
import type { JsonValue } from "../../src/contract";
import { type Api, apiOf } from "./wire-answers";
import type { Wired } from "./wire-record";

/** One part of a request in its provider's order: its JSON with the marks taken out, and whether it carried one. */
export interface Part {
  text: string;
  marked: boolean;
}

/** A request as its provider reads its start. */
export interface Read {
  api: Api;
  /** Whose it is: its address, its model and the first line of its system text. */
  agent: string;
  parts: Part[];
  /** How many of `parts` are the opening: the tools and the system. */
  opening: number;
  /** Every field besides the parts and the room, and the headers that key a provider's cache, as one text. */
  fields: string;
}

/** The keys of a body that hold its parts, or that every request sets for itself. */
const PART_KEYS: Record<string, true> = { tools: true, system: true, systemInstruction: true, instructions: true, messages: true, input: true, contents: true, stream: true };
/** The room a request asks for its answer: the window less the request, which every call sets anew. */
const ROOM_KEYS: Record<string, true> = { max_tokens: true, max_output_tokens: true, max_completion_tokens: true, maxOutputTokens: true };
/** The headers that key or route a provider's cache. */
const KEY_HEADERS = ["session-id", "x-session-id", "x-affinity"];
/** The marks a provider's cache keeps by. */
const MARK_KEYS: Record<string, true> = { cache_control: true, cachePoint: true };

type Json = JsonValue | undefined;

function isObject(value: Json): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `value` with the keys `out` names taken out, at every depth. */
function without(value: JsonValue, out: Record<string, true>): JsonValue {
  if (Array.isArray(value)) return value.map((item) => without(item, out));
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (Object.hasOwn(out, key) ? [] : [[key, without(item, out)]])));
}

/** A part: its JSON without its marks, under its role where it has one; it carried a mark where taking them out changed it. */
function partOf(value: JsonValue, role?: string): Part {
  const bare = JSON.stringify(without(value, MARK_KEYS));
  return { text: role === undefined ? bare : `${role}:${bare}`, marked: JSON.stringify(value) !== bare };
}

function listOf(value: Json): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

/** The text of a message's or a block's content, its first text where it is a list. */
function textOf(content: Json): string {
  if (typeof content === "string") return content;
  for (const item of listOf(content)) if (isObject(item) && typeof item["text"] === "string") return item["text"];
  return "";
}

const SYSTEM_ROLES: Record<string, true> = { system: true, developer: true };

/** A request read as its provider reads its start. */
export function readRequest(request: Wired): Read {
  const body = JSON.parse(request.body) as Record<string, JsonValue>;
  const api = apiOf(request.url);
  const parts: Part[] = [];
  let opening = 0;
  let system = "";
  if (api === "anthropic") {
    for (const tool of listOf(body["tools"])) parts.push(partOf(tool, "tool"));
    const blocks = typeof body["system"] === "string" ? [{ type: "text", text: body["system"] }] : listOf(body["system"]);
    for (const block of blocks) parts.push(partOf(block, "system"));
    system = textOf(blocks);
    opening = parts.length;
    for (const message of listOf(body["messages"])) {
      if (!isObject(message)) continue;
      const content = typeof message["content"] === "string" ? [{ type: "text", text: message["content"] }] : listOf(message["content"]);
      for (const block of content) parts.push(partOf(block, String(message["role"])));
    }
  } else if (api === "gemini") {
    const instruction = body["systemInstruction"];
    const blocks = isObject(instruction) ? listOf(instruction["parts"]) : [];
    for (const block of blocks) parts.push(partOf(block, "system"));
    system = textOf(blocks);
    for (const tool of listOf(body["tools"])) parts.push(partOf(tool, "tool"));
    opening = parts.length;
    for (const content of listOf(body["contents"])) if (isObject(content)) for (const block of listOf(content["parts"])) parts.push(partOf(block, String(content["role"])));
  } else {
    for (const tool of listOf(body["tools"])) parts.push(partOf(tool, "tool"));
    if (body["instructions"] !== undefined) {
      parts.push(partOf(body["instructions"], "instructions"));
      system = textOf(body["instructions"]);
    }
    let head = true;
    for (const item of listOf(api === "responses" ? body["input"] : body["messages"])) {
      const role = isObject(item) && typeof item["role"] === "string" ? item["role"] : undefined;
      if (head && role !== undefined && Object.hasOwn(SYSTEM_ROLES, role)) {
        if (system === "" && isObject(item)) system = textOf(item["content"]);
      } else if (head) {
        head = false;
        opening = parts.length;
      }
      parts.push(partOf(item));
    }
    if (head) opening = parts.length;
  }
  const fields = Object.fromEntries(Object.entries(body).flatMap(([key, value]) => (Object.hasOwn(PART_KEYS, key) ? [] : [[key, without(value, ROOM_KEYS)]])));
  const keyed = Object.fromEntries(KEY_HEADERS.flatMap((name) => (request.headers[name] !== undefined ? [[name, request.headers[name]]] : [])));
  return { api, agent: `${request.url} ${String(body["model"])} ${system.split("\n")[0] ?? ""}`, parts, opening, fields: JSON.stringify({ url: request.url, ...fields, ...keyed }) };
}

/** How many parts two lists of parts share from their start. */
function sharedParts(a: readonly Part[], b: readonly Part[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n]!.text === b[n]!.text) n++;
  return n;
}

/** A rule a request broke. */
export interface Finding {
  rule: "opening" | "fields" | "extends" | "front" | "history";
  /** The request, from 0, and the turn it was made in, from 0. */
  request: number;
  turn: number;
  detail: string;
}

/** A moment meant to change the start: a compaction, which keeps the host's history, or a handoff, which keeps the opening alone. */
export type Moment = "compaction" | "handoff";

/**
 * What the reading of a play is given: the turn of each request; the requests that come first after a
 * moment meant to change the start; and for each turn its front (the last message of the host's
 * history it shares with the turn before) and what it reads (the last message of the history the turn
 * before was given before that turn's own message: the front the turn before shares with its own
 * turn before, where its mark goes, or for the turn after a turn with none before, the history that
 * turn was given). None for a turn with no turn before.
 */
export interface Played {
  turns: readonly number[];
  changed?: ReadonlyMap<number, Moment>;
  fronts?: readonly (string | undefined)[];
  reads?: readonly (string | undefined)[];
}

/** The first part of `r` that holds `text`, as JSON writes it; -1 for none. */
function holding(r: Read, text: string): number {
  const written = JSON.stringify(text).slice(1, -1);
  return r.parts.findIndex((part) => part.text.includes(written));
}

/** The rules each request of `requests` broke, read with what the play says of them (none: the opening alone, by agent). */
export function cachedStart(requests: readonly Wired[], played?: Played): Finding[] {
  const read = requests.map(readRequest);
  const findings: Finding[] = [];
  const byAgent = new Map<string, number[]>();
  for (const [at, r] of read.entries()) {
    const turn = played?.turns[at] ?? 0;
    const found = (rule: Finding["rule"], detail: string): void => {
      findings.push({ rule, request: at, turn, detail });
    };
    const earlier = byAgent.get(r.agent) ?? [];
    byAgent.set(r.agent, [...earlier, at]);
    const first = earlier[0];
    if (first !== undefined) {
      const was = read[first]!.parts.slice(0, read[first]!.opening);
      const now = r.parts.slice(0, r.opening);
      const held = sharedParts(was, now);
      if (held !== was.length || held !== now.length) found("opening", `its opening differs from the agent's first request's (request ${first}) from its part ${held}`);
    }
    if (played === undefined || earlier.length === 0) continue;
    const before = earlier.at(-1)!;
    const moment = played.changed?.get(at);
    if (moment === undefined && read[before]!.fields !== r.fields) found("fields", `its fields differ from request ${before}'s: ${read[before]!.fields} then ${r.fields}`);
    const sameTurn = earlier.filter((i) => played.turns[i] === turn);
    if (sameTurn.length > 0 && moment === undefined) {
      if (!sameTurn.some((i) => sharedParts(read[i]!.parts, r.parts) === read[i]!.parts.length)) found("extends", `it extends no earlier call of its agent in its turn (requests ${sameTurn.join(", ")})`);
      continue;
    }
    if (moment === "handoff") continue;
    // A provider keeps what each earlier call wrote while its lifetime lasts: the start is read from whichever shares most.
    const candidates = moment === undefined ? earlier.filter((i) => played.turns[i]! < turn) : earlier;
    if (candidates.length === 0) continue;
    const shares = candidates.map((i) => ({ i, shared: sharedParts(read[i]!.parts, r.parts) }));
    const best = shares.reduce((a, b) => (b.shared > a.shared ? b : a));
    const frontText = played.fronts?.[turn];
    const front = frontText === undefined ? r.opening - 1 : holding(r, frontText);
    if (front < 0) {
      found("front", "it holds no part with the front's text");
      continue;
    }
    if (best.shared <= front || best.shared < r.opening) {
      found("front", `it shares at most ${best.shared} parts with an earlier call of its agent (request ${best.i}), short of its opening (${r.opening}) and the front (part ${front})`);
      continue;
    }
    const readsText = played.reads?.[turn];
    if (moment !== undefined || r.api !== "anthropic" || readsText === undefined) continue;
    const reads = holding(r, readsText);
    if (!shares.some(({ i, shared }) => read[i]!.parts.slice(reads, shared).some((part) => part.marked))) found("history", `no earlier call of its agent (requests ${candidates.join(", ")}) placed a mark at or past the history it reads, from part ${reads}: it reads no further than the marks before it`);
  }
  return findings;
}
