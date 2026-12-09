// The names that moved (`4.01-definitions.md`, section 7), as the host's file port gives them
// (`FilesPort.moved`): wherever a file or a call names an old name, it is read as the new one. A
// definition's, a skill's and a family's name moves by the table's own entry; a shared window's by
// its name, or by a pattern (`campfire/*` to `play/*`, each `*` taking what the one it stands for
// matched), and one that moves to a pattern is read in patterns alone. What the host added stays out
// of a whole-file definition's reach unless its own `tools:` names it (section 8.2).

import type { FilesPort, Moved, Scope, UserScope } from "../contract/index";

/** The names that moved, read: each old name as its new one, and what was added. */
export interface Moves {
  definition(name: string): string;
  skill(name: string): string;
  family(name: string): string;
  /** A window a call names, moved only where the table moves that name to a name. */
  window(name: string): string;
  /**
   * A pattern of whom an agent may speak to (a definition's `speak`, a whole file's `speaks:`): a
   * session's (`@<definition>`, `@<definition>:<who>`) with its definition moved; a window's by the
   * table's entry for it, or by a pattern of the table's that matches it.
   */
  pattern(pattern: string): string;
  /** A `say` target as written: a session's (`@<definition>…`) with its definition moved, else a window's name as a call names it. */
  address(to: string): string;
  /** A shared window's member as written: a session's (`@<definition>…`) with its definition moved, a definition's name as the new one, `*` as it is. */
  member(who: string): string;
  /** The names a definition was kept under before it moved, for what is kept under one of them. */
  formerly(definition: string): string[];
  readonly added: { readonly tools: ReadonlySet<string>; readonly families: ReadonlySet<string> };
  /** Whether no name moved and nothing was added. */
  readonly none: boolean;
}

/** A pattern as a regular expression: `*` any run of characters, each run kept. */
function globOf(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.*)")}$`);
}

/** `to` with each `*` in it standing for the next of `runs`; as it is where the two do not count alike. */
function filled(to: string, runs: readonly string[]): string {
  const pieces = to.split("*");
  if (pieces.length - 1 !== runs.length) return to;
  return pieces.reduce((out, piece, at) => (at === 0 ? piece : `${out}${runs[at - 1] ?? ""}${piece}`), "");
}

/** The table's own entry for a name, where it has one. */
function own(table: Readonly<Record<string, string>> | undefined, name: string): string | undefined {
  return table !== undefined && Object.hasOwn(table, name) ? table[name] : undefined;
}

export function movesOf(moved: Moved | undefined): Moves {
  const definitions = moved?.definitions;
  const windows = moved?.windows;
  const patterns = Object.entries(windows ?? {}).filter(([from]) => from.includes("*"));
  const definition = (name: string): string => own(definitions, name) ?? name;
  const session = (written: string): string => {
    const body = written.slice(1);
    const colon = body.indexOf(":");
    const of = colon < 0 ? body : body.slice(0, colon);
    return of.includes("*") ? written : `@${definition(of)}${colon < 0 ? "" : body.slice(colon)}`;
  };
  const window = (name: string): string => {
    const to = own(windows, name);
    return to !== undefined && !name.includes("*") && !to.includes("*") ? to : name;
  };
  return {
    definition,
    skill: (name) => own(moved?.skills, name) ?? name,
    family: (name) => own(moved?.families, name) ?? name,
    window,
    pattern(pattern) {
      if (pattern.startsWith("@")) return session(pattern);
      const to = own(windows, pattern);
      if (to !== undefined) return to;
      for (const [from, into] of patterns) {
        const runs = globOf(from).exec(pattern);
        if (runs !== null) return filled(into, runs.slice(1));
      }
      return pattern;
    },
    address: (to) => (to.startsWith("@") ? session(to) : window(to)),
    member: (who) => (who.startsWith("@") ? session(who) : who === "*" ? who : definition(who)),
    formerly: (name) => Object.entries(definitions ?? {}).flatMap(([from, into]) => (into === name && from !== name ? [from] : [])),
    added: { tools: new Set(moved?.added?.tools ?? []), families: new Set(moved?.added?.families ?? []) },
    none: [moved?.definitions, moved?.skills, moved?.families, moved?.windows].every((table) => table === undefined || Object.keys(table).length === 0) && (moved?.added?.tools ?? []).length === 0 && (moved?.added?.families ?? []).length === 0,
  };
}

/** No name moved, and nothing was added. */
export const NO_MOVES: Moves = movesOf(undefined);

/** The names that moved for a scope, as its host's file port gives them (`FilesPort.moved`); none where it gives none. */
export async function readMoves(files: Pick<FilesPort, "moved">, scope: Scope | UserScope): Promise<Moves> {
  return files.moved === undefined ? NO_MOVES : movesOf(await files.moved(scope));
}
