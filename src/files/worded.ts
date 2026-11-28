// The one rule of a definition's own wording (series 1.2.1's design of agents, item 6): a prompt
// part, a tool's text or a rule of a definition's own is the file `<kind>/<definition>/<name>.md`;
// where one is in force at any level it stands over the general file of the name at any level; a
// part of lines of its own merges line by line over a general part of lines, and any other stands
// whole. RPH's `Guidance.as` reads by these functions, and a host's own reader of guidance
// (`rp-harness/helpers`) calls the same ones, so the rule is written once and the two cannot drift.

/** The name a definition's own file of `name` is listed and found by: `<definition>/<name>`. */
export function ownName(definition: string, name: string): string {
  return `${definition}/${name}`;
}

/** A part as far as the rule reads it: whether it is a part of lines or a template. */
export interface WordedPart {
  readonly format: "lines" | "template";
}

/** How a definition's agents are worded for a name: by the general file (it has none of its own in force), by its own file whole, or by its own lines over the general ones. */
export type Wording = "general" | "own" | "merged";

/** Which the rule gives, from the general part in force and the definition's own (each undefined where none is in force, or it does not read whole). */
export function wordingOf(general: WordedPart | undefined, own: WordedPart | undefined): Wording {
  if (own === undefined) return "general";
  return own.format === "lines" && general?.format === "lines" ? "merged" : "own";
}

/** A part's lines, as any reader holds them: their names in the file's order, and each line by its name. */
export interface LinesOf<T> {
  readonly names: readonly string[];
  readonly lines: ReadonlyMap<string, T>;
}

/** A definition's own lines over the general ones: each line its own file has stands, each other is the general file's; the general lines first in their order, then its own new ones. */
export function mergedLineSet<T>(general: LinesOf<T>, own: LinesOf<T>): { names: string[]; lines: Map<string, T> } {
  const lines = new Map<string, T>(general.lines);
  for (const [name, line] of own.lines) lines.set(name, line);
  return { names: [...general.names, ...own.names.filter((name) => !general.lines.has(name))], lines };
}
