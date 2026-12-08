// The door (release 3.2.2's means, section 2.1; its context, sections 5.1 and 5.10): what stands in a
// context for a thing larger than `results.doorTokens` (or `results.door.<tool>` for one tool's
// answers): one line, in the words of `.prompts/tool-notices.md`, and a short outline of the thing
// under it. The outline is what the text shows of its shape, found without reading it for sense:
// its headings, with the line each stands at and how many lines it heads; for a JSON text, each key
// of its mapping with how many items it holds, or the first line of each item of its list; else the
// first line of each part between blank lines, with how many lines the part holds. At most
// `results.doorOutlineLines` of them are laid, and `door_outline_more` says how many were left out.
// Each line of it, and what a call asked, is held to an even share of the door's own characters,
// so that what stands for a large thing is never large itself. The line and the outline are the
// gate's (a tool's answer), the team's (a thing attached, a reader's source) and the window's (an
// answer the rescue turns into its line).
import type { AgentRef, JsonObject, JsonValue, RunScope } from "../contract";
import type { RunnerOptions } from "../loop/runner";
import type { ToolGate } from "../loop/types";
import type { WindowDeps } from "../loop/window";
import type { ModelSource } from "../model/source";
import type { Words } from "../tools/kit";

/** One line of a thing's outline: the line of the text it stands at, where it has one; what it says; and what it counts, where it counts something. */
export interface OutlineItem {
  line?: number;
  text: string;
  count?: number;
}

const HEADING = /^#{1,6}\s+\S/;

/** What a text shows of its shape (see the head of this file); none where it is one part of one line. */
export function outlineOf(text: string): OutlineItem[] {
  const json = jsonOf(text);
  if (json !== undefined) return json;
  const lines = text.split("\n");
  const headings = lines.flatMap((line, at) => (HEADING.test(line) ? [at] : []));
  if (headings.length > 0) {
    return headings.map((at, index) => {
      const next = headings[index + 1] ?? lines.length;
      return { line: at + 1, text: lines[at]!.trim(), ...(next - at > 1 ? { count: next - at - 1 } : {}) };
    });
  }
  const parts: OutlineItem[] = [];
  let start: number | undefined;
  const close = (end: number): void => {
    if (start === undefined) return;
    parts.push({ line: start + 1, text: lines[start]!.trim(), ...(end - start > 1 ? { count: end - start } : {}) });
    start = undefined;
  };
  lines.forEach((line, at) => {
    if (line.trim() === "") close(at);
    else start ??= at;
  });
  close(lines.length);
  return parts.length > 1 || (parts[0]?.count ?? 1) > 1 ? parts : [];
}

/** A JSON text's outline: each key of its mapping with what its value counts, or the first line of each item of its list; undefined where the text is no JSON mapping or list. */
function jsonOf(text: string): OutlineItem[] | undefined {
  const trimmed = text.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return undefined;
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(trimmed) as JsonValue;
  } catch {
    return undefined;
  }
  const counted = (value: JsonValue | undefined): number | undefined => (Array.isArray(value) ? value.length : typeof value === "object" && value !== null ? Object.keys(value).length : undefined);
  if (Array.isArray(parsed)) return parsed.map((item) => ({ text: firstLine(typeof item === "string" ? item : JSON.stringify(item)), ...(counted(item) !== undefined ? { count: counted(item)! } : {}) }));
  if (typeof parsed !== "object" || parsed === null) return undefined;
  return Object.entries(parsed as JsonObject).map(([key, value]) => ({ text: key, ...(counted(value) !== undefined ? { count: counted(value)! } : {}) }));
}

function firstLine(text: string): string {
  const at = text.indexOf("\n");
  return (at < 0 ? text : text.slice(0, at)).trim();
}

/** A text held to `most` characters: whole where it fits, else cut at the last space that fits (at `most` where none does). */
export function heldTo(text: string, most: number): string {
  if (text.length <= most) return text;
  const cut = text.slice(0, Math.max(0, most));
  const space = cut.lastIndexOf(" ");
  return (space > 0 ? cut.slice(0, space) : cut).trimEnd();
}

/** How the door is laid: the door in tokens, the most lines of outline (none: all), and the characters to a token the size is told at. */
export interface DoorTerms {
  tokens: number;
  outlineLines: number | null;
  ratio: number;
}

/** The characters each line of an outline, and what a call asked, is held to: an even share of the door's own characters. */
export function lineChars(terms: DoorTerms): number {
  return Math.max(1, Math.floor((terms.tokens * terms.ratio) / Math.max(1, terms.outlineLines ?? 1)));
}

/** The outline's lines as the words lay them (`door_outline`, each `door_outline_item`, then `door_outline_more`): none where the text shows no shape. */
export function outlineLines(words: Words, text: string, terms: DoorTerms): string[] {
  const items = outlineOf(text);
  if (items.length === 0) return [];
  const most = terms.outlineLines ?? items.length;
  const shown = items.slice(0, most);
  const each = lineChars(terms);
  const lines = shown.map((item) => words("door_outline_item", { ...(item.line !== undefined ? { line: item.line } : {}), text: heldTo(item.text, each), ...(item.count !== undefined ? { count: item.count } : {}) }));
  const left = items.length - shown.length;
  return [words("door_outline"), ...lines, ...(left > 0 ? [words("door_outline_more", { left })] : [])].filter((line): line is string => line !== undefined && line !== "");
}

/** Whether a text of `chars` characters is past a door of `tokens`, counted at `ratio`. */
export function pastDoor(chars: number, tokens: number, ratio: number): boolean {
  return Math.ceil(chars / ratio) > tokens;
}

/** The rescue a window of an agent's is opened with (`WindowDeps.rescue`): the door's line its gate makes for an answer of the agent's, and what its gate says of the answers so turned. */
export function rescueOf(gate: ToolGate, agent: AgentRef): NonNullable<WindowDeps["rescue"]> {
  return { line: async (call, text, scale) => gate.door?.({ agent, ...call }, text, scale), told: (names) => gate.rescued?.(names) };
}

/** The count an agent's runner asks past three quarters of its model's window (`RunnerOptions.count`): the model layer's, where it gives one. */
export function countOf(models: Pick<ModelSource, "count">, scope: RunScope): Pick<RunnerOptions, "count"> {
  const count = models.count?.bind(models);
  return count === undefined ? {} : { count: (messages, on) => count(scope, on.connection, messages) };
}
