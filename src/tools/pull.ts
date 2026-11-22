// How much of a text a reading tool gives (plan 3.2 §7.1): the whole, as every reading tool always
// gave; a part of it, by lines; or its gist, where the record holds one. A tool asked with no `how`
// answers as it always did. An answer that is not the whole says, in one line under what it shows,
// how much that is of how much and the call that reads the rest, in the words of the tool answers'
// file (`tool-notices`: `pull_part`, `pull_past`, `pull_gist`, `pull_no_gist`). Code summarizes
// nothing: where the record holds no gist, the text's first line stands in and the line says so.
import type { JsonObject, JsonValue } from "../contract";
import { text, whole, type Words } from "./kit";

/** How much is asked for. */
export type How = "gist" | "part" | "whole";

/** The arguments a reading tool takes for how much it gives, declared beside its own. */
export const PULL_PROPERTIES = {
  how: { type: "string", enum: ["gist", "part", "whole"] },
  start: { type: "integer", minimum: 1 },
  end: { type: "integer", minimum: 1 },
} as const satisfies Readonly<Record<string, JsonObject>>;

/** What a call asks for: how much (absent: none named), and a part's lines, counted from 1, the last included. */
export interface Pull {
  how?: How;
  start?: number;
  end?: number;
}

/** How much a part holds when its call names no end, and the ratio sizes are told at (the user's `tools.partTokens` and `tokens.charsPerToken`). */
export interface PullSizes {
  partTokens: number;
  charsPerToken: number;
}

/** What a call's arguments ask for. */
export function pullOf(given: Readonly<Record<string, JsonValue>>): Pull {
  const how = text(given, "how");
  const start = whole(given, "start");
  const end = whole(given, "end");
  return { ...(how === "gist" || how === "part" || how === "whole" ? { how } : {}), ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) };
}

/** A size in tokens, as every estimate is made before a provider counts. */
export function tokensOf(chars: number, sizes: PullSizes): number {
  return Math.ceil(chars / sizes.charsPerToken);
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
export function partOf(text: string, pull: Pull, sizes: PullSizes): PartOf {
  const lines = linesOf(text);
  const from = pull.start ?? 1;
  let to = from - 1;
  if (pull.end !== undefined) to = Math.min(pull.end, lines.length);
  else {
    const room = sizes.partTokens * sizes.charsPerToken;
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
