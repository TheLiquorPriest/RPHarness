// The door (release 3.2.2's means, section 2.1; its context, sections 5.1 and 5.10): what stands in a
// context for a thing larger than `results.doorTokens` (or `results.door.<tool>` for one tool's
// answers): one line, in the words of `.prompts/tool-notices.md`, and a short outline of the thing
// under it. The outline is what the text shows of its shape, found without reading it for sense:
// its headings, with the line each stands at and how many lines it heads; for a JSON text, each key
// of its mapping with how many items it holds, or the first line of each item of its list; else the
// first line of each part between blank lines, with how many lines the part holds. At most
// `results.doorOutlineLines` of them are laid, and `door_outline_more` says how many were left out.
// Each line of it is held to `results.doorOutlineLineChars` characters, and what a call asked to an
// even share of the door's own characters; and a line with its outline that is not smaller than
// the thing is not laid: the thing goes whole. The line and the outline are the gate's (a tool's
// answer), the team's (a thing attached, a reader's source) and the window's (an answer the rescue
// turns into its line).
import type { AgentRef, JsonObject, JsonValue } from "../contract";
import type { LoopTool, ToolGate } from "../loop/types";
import type { WindowDeps } from "../loop/window";
import type { Guidance } from "../files/api";
import type { Words } from "../tools/kit";
import type { PullSizes } from "../tools/pull";
import type { Settings } from "./settings";
import { charsFor, charsTokens } from "../model/tokens";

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

/** How the door is laid: the door in tokens, the most lines of outline (none: all), the most characters of one line of it (none: each whole), and the characters to a token the size is told at. */
export interface DoorTerms {
  tokens: number;
  outlineLines: number | null;
  outlineLineChars: number | null;
  ratio: number;
}

/** The characters what a call asked is held to: an even share of the door's own characters. */
export function lineChars(terms: DoorTerms): number {
  return Math.max(1, Math.floor(charsFor(terms.tokens, terms.ratio) / Math.max(1, terms.outlineLines ?? 1)));
}

/** The outline's lines as the words lay them (`door_outline`, each `door_outline_item`, then `door_outline_more`): none where the text shows no shape. */
export function outlineLines(words: Words, text: string, terms: DoorTerms): string[] {
  const items = outlineOf(text);
  if (items.length === 0) return [];
  const most = terms.outlineLines ?? items.length;
  const shown = items.slice(0, most);
  const each = terms.outlineLineChars;
  const lines = shown.map((item) => words("door_outline_item", { ...(item.line !== undefined ? { line: item.line } : {}), text: each === null ? item.text : heldTo(item.text, each), ...(item.count !== undefined ? { count: item.count } : {}) }));
  const left = items.length - shown.length;
  return [words("door_outline"), ...lines, ...(left > 0 ? [words("door_outline_more", { left })] : [])].filter((line): line is string => line !== undefined && line !== "");
}

/** Whether a text of `chars` characters is past a door of `tokens`, by the one count at `ratio`. */
export function pastDoor(chars: number, tokens: number, ratio: number): boolean {
  return charsTokens(chars, ratio) > tokens;
}

/** A tool's door in tokens: its own where one is set or shipped (`results.door.<tool>`; none: laid whole), else the door for every tool (`results.doorTokens`); undefined: its answers are laid whole. */
export function doorOf(settings: Pick<Settings, "doorTokens" | "doors">, tool: string): number | undefined {
  const set = Object.hasOwn(settings.doors, tool) ? settings.doors[tool] : undefined;
  if (set === undefined || !Object.hasOwn(set, "tokens")) return settings.doorTokens ?? undefined;
  return set.tokens ?? undefined;
}

/** The sizes a reading tool tells an agent at (`SizesOf`): a part held to `tools.partTokens` and to its tool's door, at `ratio`. */
export function pullSizes(settings: Pick<Settings, "partTokens" | "doorTokens" | "doors">, tool: string, ratio: number): PullSizes {
  return { partTokens: Math.min(settings.partTokens, doorOf(settings, tool) ?? Number.POSITIVE_INFINITY), charsPerToken: ratio };
}

/** The rescue a window of an agent's is opened with (`WindowDeps.rescue`): the door's line its gate makes for an answer of the agent's, with the file it names, and what its gate says of the answers so turned. */
export function rescueOf(gate: ToolGate, agent: AgentRef): NonNullable<WindowDeps["rescue"]> {
  return { line: async (call, text, scale) => gate.door?.({ agent, ...call }, text, scale), told: async (items) => gate.rescued?.(items) };
}

/** What an agent's gate goes by of that agent (`GateDeps`): the ratio it is counted at, the tools it holds or reaches, and whether its own schema of a tool has an argument. */
export interface GateOwn {
  ratio(): number;
  reaches(tool: string): boolean;
  takes(tool: string, argument: string): Promise<boolean>;
}

/** Whether a schema names an argument among its properties. */
function hasArgument(tool: Pick<LoopTool, "parameters">, argument: string): boolean {
  const properties = tool.parameters["properties"];
  return typeof properties === "object" && properties !== null && !Array.isArray(properties) && Object.hasOwn(properties, argument);
}

/**
 * An agent's own, as its gate goes by it: `ratio`; its tools as they were declared to it (`tools`:
 * as its definition words them, each argument its tool file leaves out gone from its schema; a
 * session opened before, as it opened); and each it reaches through `tool_use` (`reachable`), as the
 * run holds it (`find`) less the arguments its own file of that tool leaves out (`leaves`), as
 * `tool_search` hands it. Whether it takes an argument is whether that schema has it.
 */
export function ownOf(ratio: () => number, tools: readonly LoopTool[], reachable: (tool: string) => boolean, find: (tool: string) => LoopTool | undefined, leaves: (tool: string) => Promise<readonly string[]>): GateOwn {
  const declared = (tool: string): LoopTool | undefined => tools.find((one) => one.name === tool);
  return {
    ratio,
    reaches: (tool) => declared(tool) !== undefined || reachable(tool),
    takes: async (tool, argument) => {
      const held = declared(tool);
      if (held !== undefined) return hasArgument(held, argument);
      const found = reachable(tool) ? find(tool) : undefined;
      return found !== undefined && hasArgument(found, argument) && !(await leaves(tool)).includes(argument);
    },
  };
}

/** The arguments an agent's own file of a tool leaves out of what it is handed (`leaves_out:`), as `guidance` reads as that agent's definition. */
export async function leavesOf(guidance: Pick<Guidance, "tool">, tool: string): Promise<readonly string[]> {
  const file = await guidance.tool(tool);
  return file?.format === "template" ? (file.leavesOut?.names ?? []) : [];
}

