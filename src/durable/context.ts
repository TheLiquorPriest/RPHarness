// What the request hook does to Pi's context of a conversation before a request goes out (release
// 3.2.2's patch, 4.88; its design, section 2.5), so that no word of Pi's own reaches a model and the
// opening stands where it stood:
//
// - The baseline, the first system message of the context that holds prompt sections, is laid as
//   the one plain system message of its text and its tools that the opening block is
//   (`createInitialSystemMessage`), or not at all where it holds neither: Pi writes an empty one
//   after a compaction for an agent with no instructions. Where the agent's opening comes first, it
//   is laid first, wherever Pi wrote it: after a compaction Pi writes it after its summary entry,
//   whose start may hold a prompt with system messages of its own, which Pi then does not move.
// - Each later system message that holds sections is an update of the opening after the cached
//   start: laid in its place in the words of the notices' lines (`file_changed`, `file_off`,
//   `skills_changed`, `workflows_changed`), each part changed with its whole text, where pi-ai would
//   lay it as "Updated system prompt section …" (`renderSystemMessageUpdate`). Pi's pair that takes
//   every section out and puts each back in another order is read as one update. A tool change it
//   carries goes on to pi-ai as it is.
// - A result Pi made up for a call that has none (`details.reason: "missing_result"`, Pi's
//   `MISSING_RESULT_TEXT`) is laid in the runner's words for a call cut short at the length limit,
//   where the answer that made it stopped there, and else for a call stopped before it finished; so
//   is a result Pi Durable ended itself as cut off (its diagnostics' codes, or a place an earlier
//   build's carried work marks so), and every result is laid without the block Pi Durable renders its
//   diagnostics in.
//
// Each is read from Pi's structure and the record, never from Pi's words. Nothing here keeps state:
// the same context gives the same request. `requestLaid` does all of it at once, each message laid
// with where it came from in the record, so that what the window puts in place over the request can
// be made edits of the entries (`edits.ts`).
import { createInitialSystemMessage, getSystemMessageText, type Message, type SystemMessage, type ToolResultMessage } from "@earendil-works/pi-ai";
import { joined } from "../agents/attachments";
import { changesText } from "../files/stack";
import type { FileChange, PromptPart } from "../files/api";
import { type ContextView, type EntryRecord, SystemEntry } from "@earendil-works/pi-durable";
import { CARRIED_WORK } from "./carried-work";
import { type LaidRequest, type Source, sourcesOf } from "./edits";
import { INPUT } from "./view";

/** What a key of the opening's sections stands for, for the words of its update. */
export type OpeningKey =
  /** A part of the opening that is a file's text (the definition's, the contract, a guide, an item given as the session opens): its file and its part. */
  | { kind: "part"; path: string; part: string; level: FileChange["level"] }
  /** The skills' index. */
  | { kind: "skills" }
  /** The workflows' index. */
  | { kind: "workflows" };

/** Whether a message is a system message that holds prompt sections: a baseline or an update of one. */
function sectioned(message: Message): message is SystemMessage & { sections: Record<string, string | null> } {
  return message.role === "system" && message.sections !== undefined;
}

/**
 * The baseline laid as the opening block: one plain system message of its text and its tools, or
 * none where it holds neither; `first`: laid first, wherever it stood. The context is given back as
 * it was where it holds no baseline.
 */
export function baselineLaid(messages: readonly Message[], first: boolean): Message[] {
  const at = messages.findIndex(sectioned);
  if (at < 0) return [...messages];
  const baseline = messages[at] as SystemMessage;
  const text = getSystemMessageText(baseline);
  const opening = createInitialSystemMessage(text === "" ? undefined : text, baseline.toolsAdded);
  const rest = [...messages.slice(0, at), ...messages.slice(at + 1)];
  if (opening === undefined) return rest;
  if (first) return [opening, ...rest];
  rest.splice(at, 0, opening);
  return rest;
}

/** The text of one update of the opening, each key it changes in order: a part's whole text under its line, or the line that it is off; an index under its own line. */
function updateText(sections: Readonly<Record<string, string | null>>, keyOf: (key: string) => OpeningKey | undefined, notices: PromptPart | undefined): string {
  const pieces: string[] = [];
  for (const [key, value] of Object.entries(sections)) {
    const of = keyOf(key);
    if (of === undefined) continue;
    if (of.kind === "part") {
      pieces.push(changesText([{ part: of.part, change: value === null ? "off" : "changed", path: of.path, level: of.level, ...(value !== null ? { text: value } : {}) }], notices));
      continue;
    }
    const lines = notices?.format === "lines" ? notices : undefined;
    const name = of.kind === "skills" ? "skills_changed" : "workflows_changed";
    const listed = value !== null && value !== "";
    pieces.push(joined([lines?.line(name, listed ? { listed: true } : {}) ?? "", listed ? value : ""]));
  }
  return joined(pieces);
}

/**
 * Each update of the opening after the baseline laid in its place in the notices' words, its tool
 * changes kept; one that says nothing and changes no tool is not laid. `keyOf` names what a key
 * stands for (none: a key of no part of the opening, which is passed over).
 */
export function updatesWorded(messages: readonly Message[], keyOf: (key: string) => OpeningKey | undefined, notices: PromptPart | undefined): Message[] {
  const baseline = messages.findIndex(sectioned);
  if (baseline < 0) return [...messages];
  const out: Message[] = messages.slice(0, baseline + 1);
  const later = messages.slice(baseline + 1);
  for (const [at, message] of later.entries()) {
    if (!sectioned(message)) {
      out.push(message);
      continue;
    }
    const worded = updateWorded(message, later.slice(at + 1), keyOf, notices);
    if (worded !== undefined) out.push(worded);
  }
  return out;
}

/** One update of the opening in the notices' words, its tool changes kept, `later` the messages after it; none where it says nothing and changes no tool. */
function updateWorded(message: SystemMessage & { sections: Record<string, string | null> }, later: readonly Message[], keyOf: (key: string) => OpeningKey | undefined, notices: PromptPart | undefined): Message | undefined {
  let sections: Record<string, string | null> = message.sections;
  // Pi's pair for an order that changed: every section taken out, then each put back. A key put back by the next update is no part switched off.
  const values = Object.values(sections);
  const next = later.find((one) => one.role === "system");
  if (values.length > 0 && values.every((value) => value === null) && next !== undefined && sectioned(next)) sections = Object.fromEntries(Object.entries(sections).filter(([key]) => !Object.hasOwn(next.sections, key)));
  const text = updateText(sections, keyOf, notices);
  const { sections: _sections, ...rest } = message;
  const tools = (message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0;
  if (text === "" && !tools) return undefined;
  return { ...rest, content: text };
}

/** Whether a result is one Pi made up for a call that has none. */
function madeUp(message: Message): message is ToolResultMessage {
  if (message.role !== "toolResult") return false;
  const details: unknown = message.details;
  return typeof details === "object" && details !== null && "reason" in details && details.reason === "missing_result";
}

/** The runner's words for a call with no result: cut short at the length limit, or stopped before it finished. Absent, the answer is left empty. */
export interface NoResultWords {
  cutShort?(fields: { tool: string }): string | undefined;
  unfinished?(fields: { tool: string }): string | undefined;
}

/** Each result Pi made up for a call that has none, laid in the runner's words, by how the answer that made the call ended. */
export function madeUpWorded(messages: readonly Message[], words: NoResultWords): Message[] {
  let stopped: string | undefined;
  return messages.map((message) => {
    if (message.role === "assistant") stopped = message.stopReason;
    if (!madeUp(message)) return message;
    const text = (stopped === "length" ? words.cutShort : words.unfinished)?.({ tool: message.toolName });
    return { ...message, content: text !== undefined && text !== "" ? [{ type: "text" as const, text }] : [], isError: true };
  });
}

/** The codes of Pi Durable's own ends of a call cut off before its tool finished (a crash, a stop, a run ended at an open): laid in the runner's words for a call stopped before it finished. */
const CUT_CODES: Record<string, true> = { interrupted: true, restart_limit: true, aborted: true, abandoned: true };

/** A field of an entry's data, where its data is an object. */
function fieldOf(entry: EntryRecord | undefined, name: string): unknown {
  const data = entry?.data;
  return typeof data === "object" && data !== null && !Array.isArray(data) && name in data ? data[name] : undefined;
}

/** The codes of the diagnostics Pi Durable kept with a result's entry; none where it kept none. */
function diagnosticsOf(entry: EntryRecord | undefined): string[] {
  const diagnostics = fieldOf(entry, "diagnostics");
  if (!Array.isArray(diagnostics)) return [];
  return diagnostics.flatMap((one: unknown) => (typeof one === "object" && one !== null && "code" in one && typeof one.code === "string" ? [one.code] : []));
}

/** Whether `message` stands at a place its carried entry marks as a result Pi Durable had ended as cut off (`data.cut`, as the carry of an earlier build's work writes it). */
function carriedCut(entry: EntryRecord | undefined, message: Message): boolean {
  if (entry === undefined || (entry.kind !== INPUT && entry.kind !== CARRIED_WORK)) return false;
  const cut = fieldOf(entry, "cut");
  return Array.isArray(cut) && cut.includes(entry.model?.indexOf(message) ?? -1);
}

/** A result Pi Durable kept with its diagnostics, without the block it rendered them in after the tool's own content (`<harness>…</harness>`): no word of Pi's reaches a model. */
function withoutDiagnostics(message: ToolResultMessage): ToolResultMessage {
  const last = message.content.at(-1);
  if (last?.type !== "text" || !last.text.startsWith("<harness>\n") || !last.text.endsWith("\n</harness>")) return message;
  return { ...message, content: message.content.slice(0, -1) };
}

/** How the request hook lays Pi's context of a conversation (`requestLaid`). */
export interface LayOptions {
  /** The agent's opening comes first in its requests (every agent's but the writer's, whose opening follows its prompt where it was written). */
  first: boolean;
  /** The opening's text where it is not the text of Pi's baseline; absent: the baseline's. */
  opening?: string;
  /** The runner's own opening block, laid as it is in the baseline's place (null: the runner lays none, as the writer's runner does); over `opening`. */
  openingMessage?: SystemMessage | null;
  /** What a key of the opening's sections stands for, for the words of an update. */
  keyOf(key: string): OpeningKey | undefined;
  notices: PromptPart | undefined;
  /** The runner's words for a call with no result, or one Pi Durable ended as cut off. */
  words: NoResultWords;
  /** Told of each result laid in the runner's words for a call stopped before it finished. */
  cut?(laid: ToolResultMessage): void;
}

/**
 * Pi's context of a conversation laid as its request goes out, each message with where it came from
 * in the record (`Source`): the baseline laid as the opening block, first where the agent's opening
 * comes first (`baselineLaid`), its text the runner's where it gives one; each later update of the
 * opening in the notices' words (`updatesWorded`); each result Pi made up for a call with none in the
 * runner's words (`madeUpWorded`); each result Pi Durable ended as cut off (by its diagnostics, or
 * marked so where an earlier build's work was carried) in the runner's words for a call stopped before
 * it finished, and every result without the block Pi Durable rendered its diagnostics in. Read from
 * Pi's structure and the record alone: the same context gives the same request. A system message of
 * the harness's that Pi leads its context with (Pi moves the first system message to the front where
 * only user messages come before it) is laid where its entry stands, as the runner sends it.
 */
export function requestLaid(view: ContextView, options: LayOptions): LaidRequest {
  const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
  const { messages: inOrder, sources } = whereWritten(view, sourcesOf(view));
  // The baseline: the first system entry Pi wrote in the range, after its head marker where it has one.
  const head = view.head?.id;
  const at = view.entries.findIndex((entry) => entry.kind === SystemEntry.kind && (head === undefined || entry.id > head));
  const baseline = at < 0 ? undefined : view.contributions[at]?.find((message): message is SystemMessage => message.role === "system");
  const baselineAt = baseline === undefined ? -1 : inOrder.indexOf(baseline);
  const messages: Message[] = [];
  const from: Source[] = [];
  let stopped: string | undefined;
  let openingAt = 0;
  inOrder.forEach((message, i) => {
    const source = sources[i];
    if (i === baselineAt) {
      openingAt = messages.length;
      return;
    }
    // Under the runner's own opening, every system entry of Pi's (its baseline, and what it declares of the tools later) is Pi's alone: the runner declares the tools its work loads in messages of its own.
    if (options.openingMessage !== undefined && source !== undefined && "entry" in source && entries.get(source.entry)?.kind === SystemEntry.kind) return;
    if (message.role === "assistant") stopped = message.stopReason;
    let laid: Message | undefined = message;
    if (baselineAt >= 0 && i > baselineAt && sectioned(message)) laid = updateWorded(message, inOrder.slice(i + 1), options.keyOf, options.notices);
    else if (message.role === "toolResult") {
      const entry = source !== undefined && "entry" in source ? entries.get(source.entry) : undefined;
      const codes = diagnosticsOf(entry);
      const cut = madeUp(message) ? (stopped === "length" ? "short" : "stopped") : codes.some((code) => CUT_CODES[code] === true) || carriedCut(entry, message) ? "stopped" : undefined;
      if (cut !== undefined) {
        const text = (cut === "short" ? options.words.cutShort : options.words.unfinished)?.({ tool: message.toolName });
        const worded: ToolResultMessage = { ...message, content: text !== undefined && text !== "" ? [{ type: "text", text }] : [], isError: true };
        if (cut === "stopped") options.cut?.(worded);
        laid = worded;
      } else if (codes.length > 0) laid = withoutDiagnostics(message);
    }
    if (laid === undefined) return;
    // A user message of no content (an empty continuation, a start that gave nothing) says nothing and is never sent.
    if (laid.role === "user" && (laid.content === "" || (Array.isArray(laid.content) && laid.content.length === 0))) return;
    messages.push(laid);
    from.push(source);
  });
  const text = options.opening ?? (baseline !== undefined ? getSystemMessageText(baseline) : "");
  const opening = options.openingMessage !== undefined ? (options.openingMessage ?? undefined) : createInitialSystemMessage(text === "" ? undefined : text, baseline?.toolsAdded);
  if (opening !== undefined) {
    const place = options.first ? 0 : openingAt;
    messages.splice(place, 0, opening);
    from.splice(place, 0, undefined);
  }
  return { messages, sources: from };
}

/**
 * Pi's context's messages in the order their entries stand, with their sources: a system message of
 * an entry of the harness's that Pi moved to the front (its `leadWithSystem`, where only user
 * messages came before it) goes back after the messages of the entries before its own. Pi's own
 * system entries stay where Pi lays them.
 */
function whereWritten(view: Pick<ContextView, "entries" | "messages">, sources: readonly Source[]): { messages: readonly Message[]; sources: readonly Source[] } {
  const first = view.messages[0];
  const source = sources[0];
  if (first?.role !== "system" || source === undefined || !("entry" in source)) return { messages: view.messages, sources };
  const place = new Map(view.entries.map((entry, at) => [entry.id, at]));
  const own = place.get(source.entry);
  if (own === undefined || view.entries[own]?.kind === SystemEntry.kind) return { messages: view.messages, sources };
  let before = 1;
  while (before < sources.length) {
    const next = sources[before];
    const at = next !== undefined && "entry" in next ? place.get(next.entry) : undefined;
    if (at === undefined || at >= own) break;
    before += 1;
  }
  if (before === 1) return { messages: view.messages, sources };
  return { messages: [...view.messages.slice(1, before), first, ...view.messages.slice(before)], sources: [...sources.slice(1, before), source, ...sources.slice(before)] };
}
