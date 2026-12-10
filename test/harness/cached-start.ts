// The cached start of a request, read from what its provider received (task 4.92): a provider reads
// from its cache the longest start of a request, in its own order of the request's parts, that it
// holds from an earlier request it was asked to keep. That order is Anthropic's tools, its system
// blocks, then its messages' blocks; OpenAI's Responses tools, instructions, then the input's items;
// a chat-completions server's tools, then its messages; Gemini's system instruction, its tools, then
// its contents. Anthropic's API keeps only what ends at a mark (`cache_control`); the others keep any
// start. Each part is read as its JSON with its marks taken out, so that parts are compared by what
// the provider hashes, and where each mark sits is kept beside it and held on its own.
//
// Whose each request is, and what happened before it, is what the stage knows, never what the bytes
// under test say: each request is the call of an agent as the trace names it (its session and the
// agent's key, or its id), in a turn, with a moment meant to change its start where the trace names
// one before it (`callsOf`). The rules, for each request:
// - `opening`: it carries its agent's opening as the agent's call before it did: the tools and the
//   system (with OpenAI's and a chat server's system messages at the head of the list). On
//   Anthropic's API, where the agent's opening is a system block of its own (the stage names its
//   size, from the call's start), the system blocks after it are the prompt's own system text, the
//   host's, and its opening ends with the opening's block.
// - `fields`: every field besides its parts and its room (the most it may write, wherever a body
//   says it), with the headers that key a provider's cache, is as in that call before.
// - `extends`: within a turn, it is the agent's call before it whole, with what came after; at a
//   moment, it is that call up to where the moment changes it: a thing let go or brought back, up to
//   the thing; a thing handed again (`replaced`), up to the thing, whose place then holds its
//   `replaced` line, which names it, with its new copy after all the call before held; a compaction, up to the end of the host's history; a handoff, up to the end of the
//   opening. A fork's first call is the call that asked for it whole.
// - `front`: an agent's first call of a later turn shares, with one of its calls of the turns before,
//   the opening and the host's history through the front, the last message it shares with the turn
//   before.
// - `history`: on Anthropic's API, one of those calls placed a mark at or past the history this turn
//   reads: the front the turn before shared with its own turn before, where the layer marks it, so
//   that each turn writes again only what the turn before added; or, after a turn with none before,
//   the history that turn was given.
// - `marks`: on Anthropic's API, a call that asks a cache has its marks on the last tool it is given
//   (not a deferred placeholder after it), on the opening's block where it is one of its own and on
//   the system's last, at the front where its turn has one (where its turn has none, at the end of
//   its own history, which the turn after it shares as its front), and on its last block; a mark
//   more is no miss. The last mark is on the request's end: the last part its shape marks (a text
//   part on chat completions, never a picture), before the assistant's prefilled start where the
//   request ends on one. Where the four the API takes are spent, the tools' mark goes, as
//   the layer lets it go: the opening's block, or the system's, stands for it.
import { expect } from "bun:test";
import type { JsonValue, TraceRecord } from "../../src/contract";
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
  parts: Part[];
  /** Whether it carries Anthropic's marks: Anthropic's Messages, chat completions in its convention, Bedrock's Converse. Its provider then keeps only what ends at a mark. */
  marks: boolean;
  /** How many of `parts` are tools, and how many the opening: the tools and the system. */
  tools: number;
  opening: number;
  /** How many of `parts` are the tools and the system's blocks: a system message in the conversation (a loaded tool's declaration) is history after them. */
  system: number;
  /** On a shape that carries Anthropic's marks, where the request ends on the assistant's prefilled start: the first of its parts. */
  prefill?: number;
  /** On a shape that carries Anthropic's marks, the request's end: the last part its shape marks (on chat completions a text part, never a picture), before a prefill. */
  end?: number;
  /** Every field besides the parts and the room, and the headers that key a provider's cache, as one text. */
  fields: string;
}

/** The keys of a body that hold its parts, or that every request sets for itself. */
const PART_KEYS: Record<string, true> = { tools: true, system: true, systemInstruction: true, instructions: true, messages: true, input: true, contents: true, stream: true };
/** The room a request asks for its answer, wherever a body says it: the window less the request, which a call may set anew. */
const ROOM_KEYS: Record<string, true> = { max_tokens: true, max_output_tokens: true, max_completion_tokens: true, maxOutputTokens: true, maxTokens: true };
/** The headers that key or route a provider's cache. */
const KEY_HEADERS = ["session-id", "x-session-id", "x-affinity"];
/** The marks a provider's cache keeps by. */
const MARK_KEYS: Record<string, true> = { cache_control: true, cachePoint: true };
/** The marks Anthropic's API takes in one request. */
const MOST_MARKS = 4;
const SYSTEM_ROLES: Record<string, true> = { system: true, developer: true };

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

/** A block of a request and whether a mark closes it: Bedrock's `cachePoint` after it, or Anthropic's `cache_control` on it. */
interface Block {
  value: JsonValue;
  marked: boolean;
}

/** A list's blocks, Bedrock's points read as the mark of the block before each. */
function pointed(list: Json): Block[] {
  const out: Block[] = [];
  for (const item of listOf(list)) {
    if (isObject(item) && isObject(item["cachePoint"])) {
      if (out.length > 0) out[out.length - 1]!.marked = true;
    } else out.push({ value: item, marked: false });
  }
  return out;
}

/** A message's content as blocks: a text given bare as one text block, none as no block. */
function contentOf(content: Json): JsonValue[] {
  return typeof content === "string" ? (content === "" ? [] : [{ type: "text", text: content }]) : listOf(content);
}

/** A request on a shape that carries Anthropic's marks, as its provider reads it: the tools, the system's blocks, then each message's blocks under its role. */
interface MarkedShape {
  tools: Block[];
  system: Block[];
  messages: { role: string; blocks: Block[] }[];
}

/** Anthropic's Messages, chat completions in its convention (its first system message the system), or Bedrock's Converse; undefined for any other request. */
function markedShape(api: Api, body: Record<string, JsonValue>): MarkedShape | undefined {
  const marked = (value: JsonValue): Block => ({ value, marked: partOf(value).marked });
  if (api === "anthropic") {
    return {
      tools: listOf(body["tools"]).map(marked),
      system: (typeof body["system"] === "string" ? [{ type: "text", text: body["system"] }] : listOf(body["system"])).map(marked),
      messages: listOf(body["messages"]).flatMap((message) => (isObject(message) ? [{ role: String(message["role"]), blocks: contentOf(message["content"]).map(marked) }] : [])),
    };
  }
  if (api === "bedrock") {
    const toolConfig = body["toolConfig"];
    return {
      tools: pointed(isObject(toolConfig) ? toolConfig["tools"] : undefined),
      system: pointed(body["system"]),
      messages: listOf(body["messages"]).flatMap((message) => (isObject(message) ? [{ role: String(message["role"]), blocks: pointed(message["content"]) }] : [])),
    };
  }
  if (api === "chat" && JSON.stringify(body).includes('"cache_control"')) {
    const all = listOf(body["messages"]);
    const first = all[0];
    const lead = isObject(first) && typeof first["role"] === "string" && Object.hasOwn(SYSTEM_ROLES, first["role"]) ? first : undefined;
    return {
      tools: listOf(body["tools"]).map(marked),
      system: lead === undefined ? [] : contentOf(lead["content"]).map(marked),
      // A message's own fields besides its content (its calls, the call it answers) go with its role, and a message with no content is one block of none.
      messages: (lead === undefined ? all : all.slice(1)).flatMap((message) => {
        if (!isObject(message)) return [];
        const { content, ...rest } = message;
        const blocks = contentOf(content).map(marked);
        return [{ role: JSON.stringify(rest), blocks: blocks.length > 0 ? blocks : [{ value: {}, marked: false }] }];
      }),
    };
  }
  return undefined;
}

/** A request read as its provider reads its start; `openingChars`, the size of its agent's opening where the stage names it: on a shape that carries Anthropic's marks, a system block of that size ends the opening. */
export function readRequest(request: Wired, openingChars?: number): Read {
  const body = JSON.parse(request.body) as Record<string, JsonValue>;
  const api = apiOf(request.url);
  const parts: Part[] = [];
  let tools = 0;
  let opening = 0;
  let system = 0;
  let prefill: number | undefined;
  let end: number | undefined;
  const shape = markedShape(api, body);
  const add = (block: Block, role: string): void => {
    const bare = JSON.stringify(without(block.value, MARK_KEYS));
    parts.push({ text: `${role}:${bare}`, marked: block.marked });
  };
  if (shape !== undefined) {
    for (const tool of shape.tools) add(tool, "tool");
    tools = parts.length;
    for (const block of shape.system) add(block, "system");
    opening = parts.length;
    system = parts.length;
    // The agent's opening as a block of its own: what follows it of the system is the prompt's.
    const own = openingChars === undefined ? -1 : shape.system.findIndex((block) => isObject(block.value) && typeof block.value["text"] === "string" && block.value["text"].length === openingChars);
    if (own >= 0 && own < shape.system.length - 1) opening = tools + own + 1;
    // The parts a mark may sit on, as pi-ai marks them on each shape.
    const markable = (block: Block): boolean => {
      if (api === "bedrock") return true;
      const type = isObject(block.value) ? block.value["type"] : undefined;
      return api === "chat" ? type === "text" : typeof type === "string" && ["text", "image", "tool_result", "tool_addition", "tool_removal"].includes(type);
    };
    for (const [at, message] of shape.messages.entries()) {
      const isPrefill = at === shape.messages.length - 1 && at > 0 && (message.role === "assistant" || message.role.startsWith('{"role":"assistant"'));
      if (isPrefill) prefill = parts.length;
      for (const block of message.blocks) {
        if (!isPrefill && markable(block)) end = parts.length;
        add(block, message.role);
      }
    }
  } else if (api === "gemini") {
    const instruction = body["systemInstruction"];
    for (const block of isObject(instruction) ? listOf(instruction["parts"]) : []) parts.push(partOf(block, "system"));
    for (const tool of listOf(body["tools"])) parts.push(partOf(tool, "tool"));
    tools = listOf(body["tools"]).length;
    opening = parts.length;
    for (const content of listOf(body["contents"])) if (isObject(content)) for (const block of listOf(content["parts"])) parts.push(partOf(block, String(content["role"])));
  } else {
    for (const tool of listOf(body["tools"])) parts.push(partOf(tool, "tool"));
    tools = parts.length;
    if (body["instructions"] !== undefined) parts.push(partOf(body["instructions"], "instructions"));
    let head = true;
    for (const item of listOf(api === "responses" ? body["input"] : body["messages"])) {
      const role = isObject(item) && typeof item["role"] === "string" ? item["role"] : undefined;
      if (head && (role === undefined || !Object.hasOwn(SYSTEM_ROLES, role))) {
        head = false;
        opening = parts.length;
      }
      parts.push(partOf(item));
    }
    if (head) opening = parts.length;
  }
  // Bedrock's tool configuration is a part of its tools and a field of its choice of tool.
  const toolConfig = body["toolConfig"];
  const settings = isObject(toolConfig) ? { ...body, toolConfig: Object.fromEntries(Object.entries(toolConfig).filter(([key]) => key !== "tools")) } : body;
  const fields = without(Object.fromEntries(Object.entries(settings).filter(([key]) => !Object.hasOwn(PART_KEYS, key))), ROOM_KEYS);
  const keyed = Object.fromEntries(KEY_HEADERS.flatMap((name) => (request.headers[name] !== undefined ? [[name, request.headers[name]]] : [])));
  return { api, marks: shape !== undefined, parts, tools, opening, system: shape !== undefined ? system : opening, ...(prefill !== undefined ? { prefill } : {}), ...(end !== undefined ? { end } : {}), fields: JSON.stringify({ url: request.url, fields, keyed }) };
}

/** How many parts two lists of parts share from their start. */
function sharedParts(a: readonly Part[], b: readonly Part[]): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n]!.text === b[n]!.text) n++;
  return n;
}

/** The name a thing of a window given by name is laid under (`given:file:plan.md` is laid as `file:plan.md`). */
function givenName(item: string): string {
  return item.startsWith("given:") ? item.slice("given:".length) : item;
}

/** The first part of `parts` that holds `text`, as JSON writes it; -1 for none. */
function holding(parts: readonly Part[], text: string): number {
  const written = JSON.stringify(text).slice(1, -1);
  return parts.findIndex((part) => part.text.includes(written));
}

/** The text carried by a single system part (Gemini's `system:{"text":...}`, Responses' `instructions:"..."`, or a message `{role, content}`). */
function systemTextOf(part: Part): string | undefined {
  const raw = part.text.startsWith("system:") ? part.text.slice("system:".length) : part.text.startsWith("instructions:") ? part.text.slice("instructions:".length) : part.text;
  const parsed = JSON.parse(raw) as Json;
  if (typeof parsed === "string") return parsed;
  if (isObject(parsed)) {
    if (typeof parsed["text"] === "string") return parsed["text"];
    if (typeof parsed["content"] === "string") return parsed["content"];
  }
  return undefined;
}

/** Where a `let-go` or `bring-back` item stands in `before.parts`, as the count of parts before it that stay shared; -1 when not found. */
function upToWindowItem(before: Read, r: Read, kind: "let-go" | "bring-back", item: string): number {
  if (kind === "bring-back") {
    if (before.parts.some((part) => part.text.includes(`At hand: ${item}`))) return before.parts.length;
    const held = holding(before.parts, item);
    if (held >= 0) return held;
  }
  if (item.startsWith("call:")) {
    const id = item.slice("call:".length);
    const key = id.split("|")[0]!;
    const call = before.parts.findIndex((part) => part.text.includes(JSON.stringify(id)) || part.text.includes(JSON.stringify(key)));
    if (call >= 0) return call + 1;
    // Gemini omits tool call ids on the wire: locate the replaced `functionResponse` whose `functionCall` precedes it.
    if (before.api === "gemini") {
      return before.parts.findIndex((part, index) => index > 0 && part.text.startsWith('user:{"functionResponse":') && before.parts[index - 1]!.text.startsWith('model:{"functionCall":') && r.parts[index] !== undefined && (r.parts[index]!.text.includes(`[Let go: ${item}`) || (r.parts[index]!.text !== part.text && holding(r.parts, item) >= 0)));
    }
    return -1;
  }
  if (item.startsWith("work:")) {
    const first = item.slice("work:".length).split("..")[0]!;
    const key = first.split("|")[0]!;
    const at = before.parts.findIndex((part) => part.text.includes(JSON.stringify(first)) || part.text.includes(JSON.stringify(key)));
    if (at >= 0) return at;
    if (before.api === "gemini") {
      const letGoAt = holding(r.parts, `[Let go: ${item}`);
      if (letGoAt >= 0 && before.parts[letGoAt]?.text.startsWith('model:{"functionCall":')) return letGoAt;
    }
    return -1;
  }
  if (item.startsWith("given:")) return holding(before.parts, givenName(item));
  if (item.startsWith("briefing:")) return holding(before.parts, `## ${item.slice("briefing:".length)}`);
  if (item === "carry") return holding(before.parts, "# Carried from earlier in this scene");
  if (item.startsWith("prompt:")) return holding(before.parts, item.slice("prompt:".length));
  return -1;
}

/** A moment meant to change the start, as the trace names it before a call. */
export type Moment =
  /** Things of the agent's window let go, or brought back: `items` are their ids (`call:<id>` for a call's result). */
  | { kind: "let-go" | "bring-back"; items: readonly string[] }
  /** Things of the agent's window handed again (a pinned file that changed): `items` are their ids (`given:<name>`); each copy before left for the `replaced` line. */
  | { kind: "replaced"; items: readonly string[] }
  /** The session's own work summarized. */
  | { kind: "compaction" }
  /** The agent's note put in place of everything after its opening block. */
  | { kind: "handoff" }
  /** The agent is a fork of `of`, made at that agent's call before it. */
  | { kind: "fork"; of: string };

/** A request as the stage knows it: the call of which agent, in which turn (from 0), whether it asked a cache, and the moment before it. */
export interface Call {
  agent: string;
  turn: number;
  cached: boolean;
  moment?: Moment;
  /** The size of its agent's opening in characters, as the call's start names it. */
  opening?: number;
}

/** What the reading of a play is given: each request's call, and for each turn its front (the last message of the host's history it shares with the turn before) and what it reads from the cache (the front the turn before shared with its own, or after a turn with none before, the history it was given); none for a turn with no turn before. */
export interface Played {
  calls: readonly Call[];
  fronts?: readonly (string | undefined)[];
  reads?: readonly (string | undefined)[];
}

/** What a play sent and what its stage says each request was. */
export interface Play extends Played {
  requests: readonly Wired[];
}

/** Holds a play's requests to their cached-start invariants. */
export function expectCachedStart(play: Play): void {
  expect(cachedStart(play.requests, play)).toEqual([]);
}

/** An agent as a request names it: its session, and its key where it has one (a lead's, a standing session's), else its id. */
function agentOf(record: TraceRecord): string {
  return `${record.scope.session ?? ""}|${record.agent?.key ?? record.agent?.id ?? ""}`;
}

/**
 * Each model call of a play, in the order the calls were made, from the stage's trace: whose call it
 * is, in which turn (`turns`, the turns' ids in the order they were played), whether it asked a
 * cache, and the moment the trace names before it: a let-go, a bring-back or a handoff of the
 * agent's window, a compaction of its session, or, at a new agent's first call, that it is a fork of
 * the agent whose `task` call asked for one.
 */
export function callsOf(records: readonly TraceRecord[], turns: readonly string[]): Call[] {
  const calls: Call[] = [];
  const at = new Map<string, number>();
  const pending = new Map<string, Moment>();
  /** The tool calls that asked for a fork, by id, and the agent that made them. */
  const forks = new Map<string, string>();
  const fallbacks = new Map<string, number>();
  const seen = new Set<string>();
  const scopedAgent = (base: string): string => {
    const count = fallbacks.get(base) ?? 0;
    return count === 0 ? base : `${base}#${count}`;
  };
  for (const record of records) {
    const event = record.event;
    const baseAgent = agentOf(record);
    const agent = scopedAgent(baseAgent);
    if (event.kind === "window" && event.action === "replaced") {
      const was = pending.get(agent);
      pending.set(agent, was?.kind === "replaced" ? { kind: "replaced", items: [...was.items, ...event.items.map((item) => item.id)] } : was ?? { kind: "replaced", items: event.items.map((item) => item.id) });
    } else if (event.kind === "window" && (event.action === "let_go" || event.action === "note" || event.action === "restore" || event.action === "handoff" || event.action === "rescued")) {
      const was = pending.get(agent);
      if (event.action === "handoff" || was?.kind === "handoff") pending.set(agent, { kind: "handoff" });
      else pending.set(agent, { kind: event.action === "restore" ? "bring-back" : "let-go", items: [...(was !== undefined && "items" in was ? was.items : []), ...event.items.map((item) => item.id)] });
    } else if (event.kind === "compacted") pending.set(agent, { kind: "compaction" });
    else if (event.kind === "call_fallback" && event.to !== undefined) {
      pending.delete(agent);
      fallbacks.set(baseAgent, (fallbacks.get(baseAgent) ?? 0) + 1);
    } else if (event.kind === "call_started") {
      const moment = pending.get(agent) ?? (!seen.has(agent) && record.parent !== undefined && forks.has(record.parent.call) ? { kind: "fork" as const, of: forks.get(record.parent.call)! } : undefined);
      pending.delete(agent);
      seen.add(agent);
      at.set(`${record.run}|${record.agent?.id ?? ""}|${event.call}`, calls.length);
      const opening = event.parts?.find((part) => part.part === "opening")?.chars;
      calls.push({ agent, turn: turns.indexOf(record.scope.turn ?? ""), cached: false, ...(moment !== undefined ? { moment } : {}), ...(opening !== undefined ? { opening } : {}) });
    } else if (event.kind === "call_ended") {
      const call = calls[at.get(`${record.run}|${record.agent?.id ?? ""}|${event.call}`) ?? -1];
      if (call !== undefined) call.cached = event.cache !== undefined && event.cache.asked !== "none";
      for (const made of event.toolCalls) if (made.name === "task" && JSON.stringify(made.args).includes('"fork":true')) forks.set(made.id, agent);
    }
  }
  return calls;
}

/** A rule a request broke. */
export interface Finding {
  rule: "opening" | "fields" | "extends" | "front" | "history" | "marks";
  /** The request, from 0, and the turn it was made in, from 0. */
  request: number;
  turn: number;
  detail: string;
}

/**
 * The rules each request of `requests` broke, read with the calls the stage says they are. Without
 * them only `marks` is held, on each request of Anthropic's API that carries a mark at all: whose a
 * request is and what came before it are the stage's to say.
 */
export function cachedStart(requests: readonly Wired[], played?: Played): Finding[] {
  const read = requests.map((request, at) => readRequest(request, played?.calls[at]?.opening));
  const findings: Finding[] = [];
  const byAgent = new Map<string, number[]>();
  if (played !== undefined && played.calls.length !== requests.length) return [{ rule: "opening", request: 0, turn: 0, detail: `the stage names ${played.calls.length} calls for ${requests.length} requests` }];
  for (const [at, r] of read.entries()) {
    const call = played?.calls[at];
    const turn = call?.turn ?? 0;
    const found = (rule: Finding["rule"], detail: string): void => {
      findings.push({ rule, request: at, turn, detail });
    };
    const frontText = played?.fronts?.[turn];
    const front = frontText === undefined ? -1 : holding(r.parts, frontText);
    if (r.marks && (call?.cached ?? r.parts.some((part) => part.marked))) {
      // The last tool the model is given (a deferred placeholder after it is not), the opening's block and the system's last, the front, the last part. Past the API's four, the tools' mark goes first: the opening's block, or the system's, stands for it.
      const tool = r.parts.slice(0, r.tools).findLastIndex((part) => !part.text.includes('"defer_loading":true'));
      // The system's last block: a system message in the conversation (a loaded tool's declaration) is history, marked as history is.
      const system = r.system - 1;
      // A turn with no front marks the end of its own history, which the turn after it shares as its front.
      const ownText = frontText === undefined && played !== undefined && played.calls.some((other) => other.turn === turn + 1) ? played.fronts?.[turn + 1] : undefined;
      const own = ownText === undefined ? -1 : holding(r.parts, ownText);
      // A request that ends on the assistant's prefilled start has its last mark on the last block before the prefill: the history the next turn shares.
      const last = r.end ?? (r.prefill ?? r.parts.length) - 1;
      const due = [...new Set([...(tool >= 0 ? [tool] : []), ...(r.opening > r.tools ? [r.opening - 1] : []), ...(system >= r.tools ? [system] : []), ...(front >= 0 ? [front] : []), ...(own >= 0 ? [own] : []), last])];
      const full = due.length > MOST_MARKS || r.parts.filter((part) => part.marked).length >= MOST_MARKS;
      const missing = due.filter((index) => r.parts[index]?.marked !== true && !(full && index === tool));
      if (missing.length > 0) found("marks", `no mark on its parts ${missing.join(", ")}, where its marks must sit (${due.join(", ")})`);
    }
    if (call === undefined || played === undefined) continue;
    const earlier = byAgent.get(call.agent) ?? [];
    byAgent.set(call.agent, [...earlier, at]);
    const moment = call.moment;
    // The call this one is held to: the agent's call before it, or for a fork's first call, the call of the agent it forks.
    const base = moment?.kind === "fork" ? (byAgent.get(moment.of) ?? []).filter((i) => i < at).at(-1) : earlier.at(-1);
    if (base === undefined) continue;
    const before = read[base]!;
    const shared = sharedParts(before.parts, r.parts);
    if (before.fields !== r.fields) found("fields", `its fields differ from request ${base}'s: ${before.fields} then ${r.fields}`);
    if (moment?.kind === "handoff" && !r.marks && call.opening !== undefined) {
      // On shapes without separate system blocks, the opening and the prompt's own system text share one system part, so dropping the prompt leaves only the opening's prefix.
      const beforeTools = r.api === "gemini" ? before.parts.slice(before.opening - before.tools, before.opening) : before.parts.slice(0, before.tools);
      const rTools = r.api === "gemini" ? r.parts.slice(r.opening - r.tools, r.opening) : r.parts.slice(0, r.tools);
      const toolsOk = beforeTools.length === rTools.length && beforeTools.every((part, i) => part.text === rTools[i]!.text);
      const beforeSys = r.api === "gemini" ? before.parts.slice(0, before.opening - before.tools) : before.parts.slice(before.tools, before.opening);
      const rSys = r.api === "gemini" ? r.parts.slice(0, r.opening - r.tools) : r.parts.slice(r.tools, r.opening);
      const beforeText = beforeSys.length === 1 ? systemTextOf(beforeSys[0]!) : undefined;
      const rText = rSys.length === 1 ? systemTextOf(rSys[0]!) : undefined;
      if (!toolsOk || beforeText === undefined || rText === undefined || rText.length !== call.opening || !beforeText.startsWith(rText)) found("opening", `its opening differs from request ${base}'s across handoff`);
      continue;
    }
    if (sharedParts(before.parts.slice(0, before.opening), r.parts.slice(0, r.opening)) !== Math.max(before.opening, r.opening)) found("opening", `its opening differs from request ${base}'s from its part ${sharedParts(before.parts, r.parts)}`);
    if (moment?.kind === "fork") {
      if (shared !== before.parts.length) found("extends", `as a fork, it is not request ${base}, the call that asked for it, whole: they part at its part ${shared}`);
      continue;
    }
    if (played.calls[base]!.turn === turn) {
      // Up to where the moment before it changes it, or whole. A call's result let go or brought back changes from the part after the call's own, which stays.
      if (moment?.kind === "replaced") {
        // Up to the first copy handed again: that part holds its `replaced` line, which names the thing, and its new copy stands after all the call before held.
        const places = moment.items.map((item) => ({ item, at: holding(before.parts, givenName(item)) }));
        const upTo = Math.min(...places.map(({ at }) => at));
        if (upTo < 0) found("extends", `request ${base} holds none of the things handed again before it`);
        else if (shared < upTo) found("extends", `it shares ${shared} parts with request ${base}, its agent's call before it, where it must share ${upTo} (a thing handed again came between)`);
        for (const { item, at } of places) {
          if (at >= 0 && holding(r.parts.slice(at, at + 1), item) < 0) found("extends", `its part ${at}, where ${item} stood in request ${base}, holds no line naming it`);
          if (holding(r.parts.slice(before.parts.length), givenName(item)) < 0) found("extends", `${item} is not handed again after all request ${base} held`);
        }
        continue;
      }
      const upTo =
        moment === undefined ? before.parts.length
        : moment.kind === "handoff" ? before.opening
        : moment.kind === "compaction" ? (frontText === undefined ? before.opening : holding(before.parts, frontText) + 1)
        : Math.min(...moment.items.map((item) => upToWindowItem(before, r, moment.kind, item)));
      if (upTo < 0) found("extends", `request ${base} holds none of the things the moment before it names`);
      else if (shared < upTo) found("extends", `it shares ${shared} parts with request ${base}, its agent's call before it, where it must share ${upTo}${moment !== undefined ? ` (a ${moment.kind} came between)` : ""}`);
      continue;
    }
    // An agent's first call of a later turn: a provider keeps what each of its earlier calls wrote while its lifetime lasts, so the start is read from whichever shares most.
    const candidates = earlier.filter((i) => played.calls[i]!.turn < turn);
    const shares = candidates.map((i) => ({ i, shared: sharedParts(read[i]!.parts, r.parts) }));
    const best = shares.reduce((a, b) => (b.shared > a.shared ? b : a), { i: base, shared });
    const through = frontText === undefined ? r.opening - 1 : front;
    if (through < 0) {
      found("front", "it holds no part with the front's text");
      continue;
    }
    if (best.shared <= through || best.shared < r.opening) {
      found("front", `it shares at most ${best.shared} parts with an earlier call of its agent (request ${best.i}), short of its opening (${r.opening}) and the front (part ${through})`);
      continue;
    }
    const readsText = played.reads?.[turn];
    if (moment !== undefined || !r.marks || readsText === undefined) continue;
    const reads = holding(r.parts, readsText);
    if (!shares.some(({ i, shared: held }) => read[i]!.parts.slice(reads, held).some((part) => part.marked))) found("history", `no earlier call of its agent (requests ${candidates.join(", ")}) placed a mark at or past the history it reads, from part ${reads}: it reads no further than the marks before it`);
  }
  return findings;
}
