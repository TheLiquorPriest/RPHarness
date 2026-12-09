// What a seat stores of an agent's own work (build 2's design, §2), so that the work as the runner
// saw it is found again when the storage is opened again. Most of it is the conversation's own
// entries, read in their natural order: what a start or a message wrote (`rph.input`), each answer
// pi durable kept whole (`pi.assistant`, an answer that failed or was stopped left out, as the runner
// cuts it), and each call's result after the answer that made it, in the order of the calls. Where
// the runner's work is something else (a message it placed between requests, a stretch the run's
// point put something in place of, a result the window let go of), a record of the work as it then
// stood (`rph.view`) is written beside the entries, each item an entry's message by its place or a
// message whole; the work is that record, then the natural order of every entry after it. A new
// agent on a conversation (a turn's lead, a fork) writes one at its start, so it begins from its own.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, EntryRecord } from "@earendil-works/pi-durable";
import { isEmptyAnswer, type Joins } from "../loop/types";

/** What a start or a message of the runner's wrote: the messages, as model context. */
export const INPUT = "rph.input";
/** The work as the runner saw it, where it was not the entries' own order. */
export const VIEW = "rph.view";
/** A start of no message of its own (the agent's whole input is its fixed context): a user message of no content, so pi durable finds something to answer. Not of its work. */
export const START = "rph.start";
/**
 * A message given to an agent, stored the moment it is given, with an id of its own, before any
 * request carries it: one given while it works (a steer, a follow-up: a person's message to a busy
 * thread, `agent_message` to a kept agent at work; a follow-up says so, `as: "follow-up"`, a steer
 * says nothing), or a talk's message, which begins a run of its own (`as: "message"`). Data only,
 * so it is neither the conversation's context nor its natural order. Each record of the work names
 * the ids of those it holds (`placed`); one no record names went into no request yet, and goes into
 * the work first at its next run, or when the conversation is opened again.
 */
export const QUEUED = "rph.queued";
/**
 * Messages given to an agent that no run is to take (`ids`): a talk's message whose start was refused
 * for its size, as the request came to (`size`) against its model's room (`room`). Data only: each
 * stays in the conversation as it was given, and goes into no request.
 */
export const PASSED = "rph.passed";

/** One message of a record of the work: an entry's message at its place in it, or a message whole. */
export type Item = { e: number; i: number } | { m: Message };

/** How many entries a page of a scan holds. */
const PAGE = 500;
/** How many entries a read back from the newest takes at a time: the context's last message is most often in the first few. */
const PAGE_BACK = 16;

/** Every entry the conversation sees, its parent's up to where it forked included, oldest first. */
export async function entriesOf(conversation: Conversation, context: Context, after?: number): Promise<EntryRecord[]> {
  const all: EntryRecord[] = [];
  let cursor: Parameters<Conversation["entries"]>[2];
  for (;;) {
    const page = await conversation.entries({ order: "ascending", ...(after !== undefined ? { minEntryId: (after + 1) as EntryRecord["id"] } : {}) }, PAGE, cursor, context);
    all.push(...page.items);
    if (page.next === undefined) return all;
    cursor = page.next;
  }
}

function isItems(value: unknown): value is Item[] {
  return Array.isArray(value);
}

/** The codes of pi durable's own ends of a call cut off before its tool finished (a crash, a stop, a run ended at an open). */
const CUT_CODES: Record<string, true> = { interrupted: true, restart_limit: true, aborted: true, abandoned: true };

/**
 * The results pi durable wrote itself for a call cut off before its tool finished: no words of a
 * tool's, none of RPH's yet. The loop answers them in the runner's words for a call cut off.
 */
export const CUT_RESULTS = new WeakSet<object>();

/**
 * A tool result as RPH's agent reads it: what pi durable added after the tool's own content (its
 * rendered diagnostics, `<harness>…</harness>`) left out, so no word of pi durable's reaches a model;
 * one pi durable ended itself as cut off is marked for the loop's words (`CUT_RESULTS`).
 */
export function resultOf(entry: EntryRecord): ToolResultMessage | undefined {
  const message = entry.model?.[0];
  if (message?.role !== "toolResult") return undefined;
  const data = entry.data;
  const diagnostics = typeof data === "object" && data !== null && !Array.isArray(data) && Array.isArray((data as { diagnostics?: unknown }).diagnostics) ? ((data as { diagnostics: { code?: unknown }[] }).diagnostics) : [];
  if (diagnostics.length === 0) return message;
  const last = message.content.at(-1);
  const own = last?.type === "text" && last.text.startsWith("<harness>\n") && last.text.endsWith("\n</harness>") ? message.content.slice(0, -1) : message.content;
  const read: ToolResultMessage = { ...message, content: own };
  if (diagnostics.some((diagnostic) => typeof diagnostic.code === "string" && CUT_CODES[diagnostic.code] === true)) CUT_RESULTS.add(read);
  return read;
}

/**
 * The places in an input of the results pi durable had ended itself as cut off, where the input holds
 * work rebuilt elsewhere (the carry's, `cut` in its data): a rebuild marks them again (`CUT_RESULTS`),
 * as it marks those it reads from their own entries.
 */
export function cutPlaces(work: readonly AgentMessage[]): number[] {
  return work.flatMap((message, i) => (CUT_RESULTS.has(message) ? [i] : []));
}

/** An input's message at its place, marked as cut off where the input says so. */
function inputMessage(entry: EntryRecord, i: number): Message | undefined {
  const message = entry.model?.[i];
  const data = entry.data;
  const cut = typeof data === "object" && data !== null && !Array.isArray(data) && Array.isArray((data as { cut?: unknown }).cut) ? (data as { cut: unknown[] }).cut : [];
  if (message !== undefined && cut.includes(i)) CUT_RESULTS.add(message);
  return message;
}

/** An entry's message at its place, as RPH's agent reads it. */
export function messageOf(entry: EntryRecord, i: number): Message | undefined {
  return entry.kind === "pi.tool-result" && i === 0 ? resultOf(entry) : entry.kind === INPUT ? inputMessage(entry, i) : entry.model?.[i];
}

/**
 * An answer kept by pi durable that its provider cut to fit, by the entry alone (a rebuild, a
 * restart, where no window judges it): stopped at its length, no output reported, and holding nothing
 * at all, no text, no thinking, no call. Live, the runner judges it, with the window, and takes it
 * out of the work. It is never part of the work, nor given back by any record of it.
 */
export function wroteNothing(message: AssistantMessage): boolean {
  return message.stopReason === "length" && message.usage.output === 0 && message.content.every((part) => (part.type === "text" ? part.text === "" : part.type === "thinking" ? part.thinking === "" && part.redacted !== true : false));
}

/**
 * Whether pi durable's own context of a conversation ends in an answer cut to fit (`wroteNothing`):
 * the rebuilt work leaves it out, but pi durable answers no context that ends in an answer, so a run
 * that goes on from it writes a start after it (`Seat.run`). Read from the newest entry back to the
 * first that holds a message of the context.
 */
export async function endsInCut(conversation: Conversation, context: Context): Promise<boolean> {
  let cursor: Parameters<Conversation["entries"]>[2];
  for (;;) {
    const page = await conversation.entries({ order: "descending" }, PAGE_BACK, cursor, context);
    for (const entry of page.items) {
      const last = entry.model?.findLast((message) => message.role !== "system");
      // pi durable leaves an answer that failed or was cut off out of its context.
      if (last === undefined || (last.role === "assistant" && (last.stopReason === "error" || last.stopReason === "aborted"))) continue;
      return last.role === "assistant" && wroteNothing(last);
    }
    if (page.next === undefined) return false;
    cursor = page.next;
  }
}

/** The entries' messages in their natural order, each with its place: answers that ended whole and wrote something (`wroteNothing`), each call's result after its answer in the order of its calls. */
export function natural(entries: readonly EntryRecord[]): { message: Message; item: { e: number; i: number } }[] {
  const out: { message: Message; item: { e: number; i: number } }[] = [];
  const results = new Map<string, { message: ToolResultMessage; item: { e: number; i: number } }>();
  for (const entry of entries) {
    if (entry.kind !== "pi.tool-result") continue;
    const message = resultOf(entry);
    if (message !== undefined) results.set(message.toolCallId, { message, item: { e: entry.id, i: 0 } });
  }
  for (const entry of entries) {
    const model = entry.model ?? [];
    if (entry.kind === INPUT) {
      model.forEach((_, i) => {
        const message = inputMessage(entry, i);
        if (message !== undefined) out.push({ message, item: { e: entry.id, i } });
      });
    } else if (entry.kind === "pi.assistant") {
      const message = model[0];
      if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted" || wroteNothing(message)) continue;
      out.push({ message, item: { e: entry.id, i: 0 } });
      for (const part of message.content) {
        if (part.type !== "toolCall") continue;
        const result = results.get(part.id);
        if (result !== undefined) out.push(result);
      }
    }
  }
  return out;
}

/** The ids of the messages given at work that the last record of the work holds. */
export function placedOf(entries: readonly EntryRecord[]): string[] {
  const data = entries.findLast((entry) => entry.kind === VIEW)?.data;
  const placed = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as { placed?: unknown }).placed : undefined;
  return Array.isArray(placed) ? placed.filter((id): id is string => typeof id === "string") : [];
}

/** The messages given that no run is to take (`PASSED`), by id, with why: the size their start's request came to and the room it had. */
export function passedOf(entries: readonly EntryRecord[]): Map<string, { size: number; room: number }> {
  const passed = new Map<string, { size: number; room: number }>();
  for (const entry of entries) {
    const data = entry.data;
    if (entry.kind !== PASSED || typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const { ids, size, room } = data as { ids?: unknown; size?: unknown; room?: unknown };
    if (!Array.isArray(ids) || typeof size !== "number" || typeof room !== "number") continue;
    for (const id of ids) if (typeof id === "string") passed.set(id, { size, room });
  }
  return passed;
}

/**
 * The messages given to an agent that no request carried: those since its agent began afresh on
 * the conversation (the last record marked `fresh`) that the last record does not name and none was
 * passed over (`PASSED`), in the order given.
 */
export function unplaced(entries: readonly EntryRecord[]): { id: string; message: AgentMessage }[] {
  const placed = new Set([...placedOf(entries), ...passedOf(entries).keys()]);
  const from = entries.findLastIndex((entry) => entry.kind === VIEW && typeof entry.data === "object" && entry.data !== null && !Array.isArray(entry.data) && (entry.data as { fresh?: unknown }).fresh === true);
  return entries.slice(from + 1).flatMap((entry) => {
    const data = entry.data;
    if (entry.kind !== QUEUED || typeof data !== "object" || data === null || Array.isArray(data)) return [];
    const { id, message } = data as { id?: unknown; message?: unknown };
    if (typeof id !== "string" || placed.has(id)) return [];
    return typeof message === "object" && message !== null && "role" in message ? [{ id, message: message as AgentMessage }] : [];
  });
}

/** The work as it stood at the last record of it and every entry after: what an agent on this conversation goes on from. */
export function rebuilt(entries: readonly EntryRecord[]): AgentMessage[] {
  let from = -1;
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    if (entries[at]?.kind === VIEW) {
      from = at;
      break;
    }
  }
  const byId = new Map(entries.map((entry) => [entry.id as number, entry]));
  const recorded = from >= 0 ? entries[from]?.data : undefined;
  const items: Item[] = recorded !== undefined && typeof recorded === "object" && recorded !== null && "items" in recorded && isItems(recorded.items) ? recorded.items : [];
  const work: AgentMessage[] = [];
  for (const item of items) {
    if ("m" in item) work.push(item.m);
    else {
      const entry = byId.get(item.e);
      const message = entry !== undefined ? messageOf(entry, item.i) : undefined;
      if (message !== undefined) work.push(message);
    }
  }
  // A record written before the runner settled its work may name an answer stopped before anything of it came: never part of the work.
  return [...work.filter((message) => !isEmptyAnswer(message)), ...natural(entries.slice(from + 1)).map(({ message }) => message)];
}
