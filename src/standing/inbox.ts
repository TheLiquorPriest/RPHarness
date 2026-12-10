// How what others said to a standing session is laid out for it (`.prompts/inbox.md`): at the start
// of each of its stretches, the words that woke it and the payloads waiting on its line; for a
// turn's lead, at its first request, the words said to it while no run of it worked; and urgent
// words put before an agent at work at its next request. The words are the guidance's: this gives
// the part its fields, and where the part is missing or switched off, the words as they were said.
import { joined } from "../agents/attachments";
import type { Field, PromptPart } from "../files/api";
import type { Heard, InboxItem, Speaker } from "./api";

/** The part the inbox is laid out by. */
export const INBOX_PART = "inbox";

/** One change made to a standing session's window by another's hand (`session` `let_go` / `handoff`, or the player on the Sessions page, 4.48 (d)), shown once at its next piece of work via `inbox.md`'s `{{#hand}}` section. */
export type HandNotice = {
  id: string;
  at: number;
  owner?: true;
  by?: string;
  kind: "let_go" | "handoff";
  names?: string[];
  note?: string;
  why?: string;
};

/** One item as the inbox lays it out. */
export interface InboxEntry {
  from: Speaker;
  text: string;
  attached: readonly { name: string; text: string }[];
  wake: boolean;
  urgent: boolean;
  /** Whether its speaker waits for the answer. */
  waits: boolean;
  /** Whether this is a late answer to words the recipient waited on earlier. */
  waitedBefore?: boolean;
  window?: string;
  at: number;
}

/** Who said words, as a record and a page name them: a session's or a lead's key, a helper's handle, or `owner`. */
export function speakerId(from: Speaker): string {
  if ("owner" in from) return "owner";
  return "key" in from ? from.key : from.helper.id;
}

/** An inbox item as the inbox lays it out; `waits`, whether someone waits on it now. */
export function entryOf(item: InboxItem, waits: boolean): InboxEntry {
  return { from: item.from, text: item.text, attached: item.attached, wake: item.wake, urgent: item.urgent, waits, ...(item.window !== undefined ? { window: item.window } : {}), at: item.at };
}

/** Words heard as the inbox lays them out: nobody waits on them, carrying any attachments that came with them. */
export function heardEntry(heard: Heard): InboxEntry {
  return { from: heard.from, text: heard.text, attached: heard.attached ?? [], wake: true, urgent: heard.urgent, waits: false, ...(heard.window !== undefined ? { window: heard.window } : {}), at: heard.at };
}

function fieldsOf(entry: InboxEntry): Field {
  return {
    from: speakerId(entry.from),
    ...("owner" in entry.from ? { owner: true } : {}),
    text: entry.text,
    at: new Date(entry.at).toISOString(),
    ...(entry.urgent ? { urgent: true } : {}),
    ...(entry.waits ? { waits: true } : {}),
    ...(entry.waitedBefore ? { waited_before: true } : {}),
    ...(entry.window !== undefined ? { window: entry.window } : {}),
    attached: entry.attached.map(({ name, text }) => ({ name, text })),
  };
}

function handFieldsOf(item: HandNotice): Field {
  return {
    ...(item.owner === true ? { owner: true } : { by: item.by ?? "" }),
    ...(item.kind === "let_go" ? { let_go: true, names: item.names ?? [] } : { handoff: true, note: item.note ?? "" }),
    ...(item.why !== undefined && item.why !== "" ? { why: item.why } : {}),
  };
}

/** The entries laid out by the part: the words first, then the payloads, each oldest first, and any `{{#hand}}` notices of changes made to the session's window by another. */
export function inboxText(part: PromptPart | undefined, entries: readonly InboxEntry[], hand?: readonly HandNotice[]): string {
  const hasHand = hand !== undefined && hand.length > 0;
  if (entries.length === 0 && !hasHand) return "";
  const words = entries.filter((entry) => entry.wake);
  const payloads = entries.filter((entry) => !entry.wake);
  if (part === undefined || part.format !== "template") return joined(entries.flatMap((entry) => [entry.text, ...entry.attached.map((one) => one.text)]));
  return part.render({
    ...(words.length > 0 ? { words: { items: words.map(fieldsOf) } } : {}),
    ...(payloads.length > 0 ? { payloads: { items: payloads.map(fieldsOf) } } : {}),
    ...(hasHand ? { hand: { items: hand.map(handFieldsOf) } } : {}),
    ...(entries.some((entry) => entry.waits) ? { waited: true } : {}),
  }).text;
}
