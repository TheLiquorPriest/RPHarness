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
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Context } from "@earendil-works/chord/context";
import type { Conversation, EntryRecord } from "@earendil-works/pi-durable";

/** What a start or a message of the runner's wrote: the messages, as model context. */
export const INPUT = "rph.input";
/** The work as the runner saw it, where it was not the entries' own order. */
export const VIEW = "rph.view";
/** A start of no message of its own (the agent's whole input is its fixed context): a user message of no content, so pi durable finds something to answer. Not of its work. */
export const START = "rph.start";

/** One message of a record of the work: an entry's message at its place in it, or a message whole. */
export type Item = { e: number; i: number } | { m: Message };

/** How many entries a page of a scan holds. */
const PAGE = 500;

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

/** The entries' messages in their natural order, each with its place: answers that ended whole, each call's result after its answer in the order of its calls. */
export function natural(entries: readonly EntryRecord[]): { message: Message; item: { e: number; i: number } }[] {
  const out: { message: Message; item: { e: number; i: number } }[] = [];
  const results = new Map<string, { message: ToolResultMessage; item: { e: number; i: number } }>();
  for (const entry of entries) {
    if (entry.kind !== "pi.tool-result") continue;
    const message = entry.model?.[0];
    if (message?.role === "toolResult") results.set(message.toolCallId, { message, item: { e: entry.id, i: 0 } });
  }
  for (const entry of entries) {
    const model = entry.model ?? [];
    if (entry.kind === INPUT) {
      model.forEach((message, i) => out.push({ message, item: { e: entry.id, i } }));
    } else if (entry.kind === "pi.assistant") {
      const message = model[0];
      if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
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
      const message = byId.get(item.e)?.model?.[item.i];
      if (message !== undefined) work.push(message);
    }
  }
  for (const { message } of natural(entries.slice(from + 1))) work.push(message);
  return work;
}
