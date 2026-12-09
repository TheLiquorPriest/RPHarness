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
//   where the answer that made it stopped there, and else for a call stopped before it finished.
//
// Each is read from Pi's structure, never from Pi's words. Nothing here keeps state: the same
// context gives the same request.
import { createInitialSystemMessage, getSystemMessageText, type Message, type SystemMessage, type ToolResultMessage } from "@earendil-works/pi-ai";
import { joined } from "../agents/attachments";
import { changesText } from "../files/stack";
import type { FileChange, PromptPart } from "../files/api";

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
    let sections: Record<string, string | null> = message.sections;
    // Pi's pair for an order that changed: every section taken out, then each put back. A key put back by the next update is no part switched off.
    const values = Object.values(sections);
    const next = later.slice(at + 1).find((one) => one.role === "system");
    if (values.length > 0 && values.every((value) => value === null) && next !== undefined && sectioned(next)) sections = Object.fromEntries(Object.entries(sections).filter(([key]) => !Object.hasOwn(next.sections, key)));
    const text = updateText(sections, keyOf, notices);
    const { sections: _sections, ...rest } = message;
    const tools = (message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0;
    if (text === "" && !tools) continue;
    out.push({ ...rest, content: text });
  }
  return out;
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
