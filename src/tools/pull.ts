// How much of a text a reading tool gives (plan 3.2 §7.1): the whole, as every reading tool always
// gave; a part of it, by lines; or its gist, where the record holds one. A tool asked with no `how`
// answers as it always did. An answer that is not the whole says, in one line under what it shows,
// how much that is of how much and the call that reads the rest, in the words of the tool answers'
// file (`tool-notices`: `pull_part`, `pull_past`, `pull_gist`, `pull_no_gist`). Code summarizes
// nothing: where the record holds no gist, the text's first line stands in and the line says so.
// And a question asked of what a tool reads (plan 3.2 §7.4): the tool reads it whole and hands it,
// with the question, to a reader, whose answer the caller is given in place of the text.
import type { AgentRef, JsonObject, JsonValue, ReaderSource, ToolCtx } from "../contract";
import type { LoopToolResult } from "../loop/types";
import { charsFor, charsTokens } from "../model/tokens";
import { answer, text, whole, type Words } from "./kit";

/** How much is asked for. */
export type How = "gist" | "part" | "whole";

/** The arguments a reading tool takes for how much it gives, declared beside its own. */
export const PULL_PROPERTIES = {
  how: { type: "string", enum: ["gist", "part", "whole"] },
  start: { type: "integer", minimum: 1 },
  end: { type: "integer", minimum: 1 },
} as const satisfies Readonly<Record<string, JsonObject>>;

/** The argument a reading tool takes for a question a reader answers about what it reads, declared beside its own. */
export const QUESTION_PROPERTY = { question: { type: "string" } } as const satisfies Readonly<Record<string, JsonObject>>;

/** The question a call asks of what it reads, where it asks one. */
export function questionOf(given: Readonly<Record<string, JsonValue>>): string | undefined {
  const question = text(given, "question");
  return question !== undefined && question.trim() !== "" ? question : undefined;
}

/**
 * A reading tool's answer to a call that asks a question: what it read, whole and each text under
 * its name, goes to a reader with the question, and what the reader answers comes back in its
 * place, ended by `lines` (what of the call the tool could not read). Where the caller can ask no
 * reader (it is one itself), the line of the tool answers' file that says so (`question_none`).
 */
export async function readerAnswer(ctx: ToolCtx, words: Words, tool: string, question: string, sources: readonly ReaderSource[], lines: readonly (string | undefined)[] = []): Promise<LoopToolResult> {
  if (ctx.reader === undefined) return answer(words("question_none", { tool }), true);
  const answered = await ctx.reader(question, sources);
  const reports = [...(answered.reports ?? []), ...lines.filter((line): line is string => line !== undefined && line !== "")];
  return { ...answered, ...(reports.length > 0 ? { reports } : {}) };
}

/** What a call asks for: how much (absent: none named), and a part's lines, counted from 1, the last included. */
export interface Pull {
  how?: How;
  start?: number;
  end?: number;
}

/** How much a part holds when its call names no end, its line with it (the user's `tools.partTokens`, no more than its tool's door lays whole), and the ratio sizes are told at (the ratio the agent told is counted at). */
export interface PullSizes {
  partTokens: number;
  charsPerToken: number;
}

/** The sizes a tool tells an agent at: its part as the user's setting has it, held to that tool's door, and that agent's own ratio (its connection's reports within a run, `RunTrace.ratioOf`; else `tokens.charsPerToken`). */
export type SizesOf = (agent: AgentRef, tool: string) => PullSizes;

/** What a call's arguments ask for. */
export function pullOf(given: Readonly<Record<string, JsonValue>>): Pull {
  const how = text(given, "how");
  const start = whole(given, "start");
  const end = whole(given, "end");
  return { ...(how === "gist" || how === "part" || how === "whole" ? { how } : {}), ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) };
}

/** A size in tokens, by the one count at the calling agent's ratio. */
export function tokensOf(chars: number, sizes: PullSizes): number {
  return charsTokens(chars, sizes.charsPerToken);
}

/** A text's lines: a final line break ends the last line and starts no other. */
function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** A part of a text: the lines given, where they stand, and how many lines the whole has. Past the text's end `text` is empty and `to` is `from - 1`. */
export interface PartOf {
  text: string;
  from: number;
  to: number;
  lines: number;
}

/**
 * The part of `text` a call asks for: its lines `start` to `end`; where the call names no end, from
 * `start` as many whole lines as the part's size holds, and one at least.
 */
export function partOf(text: string, pull: Pull, sizes: PullSizes, reserve = 0): PartOf {
  const lines = linesOf(text);
  const from = pull.start ?? 1;
  let to = from - 1;
  if (pull.end !== undefined) to = Math.min(pull.end, lines.length);
  else {
    // Its size, less what is laid with it (`reserve`: the line under it, the head above it).
    const room = charsFor(sizes.partTokens, sizes.charsPerToken) - reserve;
    let used = 0;
    while (to < lines.length) {
      const next = (lines[to] as string).length + 1;
      // The first line is given whatever its length: a part is never empty where there is a line to give.
      if (to >= from && used + next > room) break;
      used += next;
      to++;
    }
  }
  const shown = lines.slice(from - 1, Math.max(to, from - 1));
  return { text: shown.join("\n"), from, to: from + shown.length - 1, lines: lines.length };
}

/**
 * A part, where its call names no last line, with the line laid under it (`line`, made of the part)
 * and what else is laid with it (`head`, in characters), held together to the part's size
 * (`tools.partTokens`, no more than its tool's door lays whole: `PullSizes.partTokens`): so that a
 * part read always comes whole, whatever the two settings are. The first line of a part is given
 * whatever its length.
 */
export function partWithLine(text: string, pull: Pull, sizes: PullSizes, line: (part: PartOf) => string | undefined, head = 0): { part: PartOf; note: string | undefined } {
  const first = partOf(text, pull, sizes, head);
  const note = line(first);
  if (pull.end !== undefined || note === undefined) return { part: first, note };
  // A shorter part's line is no longer than a longer one's: taken again with room for this one, the two fit.
  const part = partOf(text, pull, sizes, head + note.length + 1);
  return { part, note: line(part) };
}

/** The first line of a text that holds any words, which stands in for a gist the record does not hold. */
export function firstLine(text: string): PartOf {
  const lines = linesOf(text);
  const at = lines.findIndex((line) => line.trim() !== "");
  return at < 0 ? { text: "", from: 1, to: 0, lines: lines.length } : { text: lines[at] as string, from: at + 1, to: at + 1, lines: lines.length };
}

/**
 * The line under a part: which lines it is of how many, its size against the whole's, and the call
 * that reads the rest. None where the part is the whole text; where the lines asked for lie past
 * the text's end, the line that says how long it is.
 */
export function partLine(words: Words, tool: string, part: PartOf, chars: number, sizes: PullSizes): string | undefined {
  if (part.from <= 1 && part.to >= part.lines) return undefined;
  const whole = { tool, lines: part.lines, tokens: tokensOf(chars, sizes) };
  if (part.to < part.from) return words("pull_past", whole);
  return words("pull_part", { ...whole, from: part.from, to: part.to, shown: tokensOf(part.text.length, sizes) });
}

/** The line under a gist: that it is the record's gist, or that none is kept and the first line stands in; with the whole's size and the call that reads it. */
export function gistLine(words: Words, tool: string, kept: boolean, lines: number, chars: number, sizes: PullSizes): string | undefined {
  return words(kept ? "pull_gist" : "pull_no_gist", { tool, lines, tokens: tokensOf(chars, sizes) });
}

/** How many lines a text has, as a part counts them. */
export function lineCount(text: string): number {
  return linesOf(text).length;
}
