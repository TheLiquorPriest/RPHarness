// The names that moved (`4.01-definitions.md`, section 7), as the host's file port gives them
// (`FilesPort.moved`): wherever a file or a call names an old name, it is read as the new one. A
// definition's, a skill's and a family's name moves by the table's own entry; a shared window's by
// its name, or by a pattern (`campfire/*` to `play/*`, each `*` taking what the one it stands for
// matched), and one that moves to a pattern is read in patterns alone. A name that moved more than
// once is followed to its end (a to b and b to c: a is c). Entries that name each other in a circle
// (a to b and b to a, or longer) move none of the names in it, and the tree says the circle. What the
// host added stays out of a whole-file definition's reach unless its own `tools:` names it (section 8.2).
// An MCP server's tool named in the former form (`<server>_<tool>`) bore that name before Pi's
// (`mcp__<server>__<tool>`): that is the harness's own reckoning from his servers (`toolMovesOf`), not
// the host's table, and a name is read as one a tool bore only where no tool bears it now.

import type { FilesPort, Moved, Scope, UserScope } from "../contract/index";
import type { ToolMoves } from "./mcp";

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
  /** Every name a definition bore before, each that ends at it, the last it bore first: for what is kept under one of them. */
  formerly(definition: string): string[];
  /** Every name a skill bore before, each that ends at it, the last it bore first: for a skill kept under one of them. */
  skillFormerly(name: string): string[];
  /** Every name a window a call names bore before, each that ends at it, the last first: for a window kept under one of them. */
  windowFormerly(name: string): string[];
  /**
   * The names a tool bore before, where it is an MCP server's tool that had another (`toolMovesOf`).
   * Only where a run's tools are known is one of them read as the tool's, and only where no tool bears
   * it as its own (`Registry`).
   */
  toolFormerly(name: string): string[];
  /** Each circle of the table's entries, its names in the order the table gives them: none of them is read as moved. */
  readonly circles: readonly (readonly string[])[];
  readonly added: { readonly tools: ReadonlySet<string>; readonly families: ReadonlySet<string> };
  /** Whether no name moved by the host's table and nothing was added. */
  readonly none: boolean;
  /** Whether his files name an MCP server, so that a tool's name of the former form may be read as its name now (`tool`, `toolFormerly`). */
  readonly toolsMoved: boolean;
}

/** The sentence of a circle of the table's entries, where the tree says its problems. */
export function circleWords(names: readonly string[]): string {
  return `The names that moved name each other in a circle (${names.join(", ")}). None of them is read as moved.`;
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

/** The circles of a table: each run of its entries that comes back to a name it went through, its names in the table's order. */
function circlesOf(table: Readonly<Record<string, string>> | undefined): string[][] {
  if (table === undefined) return [];
  const order = new Map(Object.keys(table).map((key, at) => [key, at]));
  const done = new Set<string>();
  const circles: string[][] = [];
  for (const start of order.keys()) {
    const path: string[] = [];
    let at: string | undefined = start;
    while (at !== undefined && order.has(at) && !done.has(at) && !path.includes(at)) {
      path.push(at);
      const next: string = table[at] ?? at;
      at = next === at ? undefined : next;
    }
    if (at !== undefined && path.includes(at)) circles.push(path.slice(path.indexOf(at)).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)));
    for (const one of path) done.add(one);
  }
  return circles;
}

/** One table read: where each name ends, followed entry by entry through those `steps` takes, never out of a circle. */
interface Chain {
  end(name: string): { to: string; steps: number };
  /** Every name that ends at `name`, the one it bore last first: the nearest first, and of those as near, the one whose entry stands later in the table, as a table grows as names move. */
  before(name: string): string[];
  readonly circles: readonly string[][];
  readonly inCircle: ReadonlySet<string>;
}

function chainOf(table: Readonly<Record<string, string>> | undefined, steps: (from: string, to: string) => boolean = () => true): Chain {
  const circles = circlesOf(table);
  const inCircle = new Set(circles.flat());
  const end = (name: string): { to: string; steps: number } => {
    let at = name;
    let taken = 0;
    for (let to = own(table, at); to !== undefined && to !== at && !inCircle.has(at) && steps(at, to); to = own(table, at)) {
      at = to;
      taken += 1;
    }
    return { to: at, steps: taken };
  };
  const before = (name: string): string[] =>
    Object.keys(table ?? {})
      .flatMap((from, at) => {
        const ends = from === name ? undefined : end(from);
        return ends !== undefined && ends.to === name && ends.steps > 0 ? [{ from, steps: ends.steps, at }] : [];
      })
      .sort((a, b) => a.steps - b.steps || b.at - a.at)
      .map((one) => one.from);
  return { end, before, circles, inCircle };
}

/** No tool's name moved. */
const NO_TOOL_MOVES: ToolMoves = { formerly: () => [], none: true };

/** The host's table read (`moved`), and the tools' names that moved to Pi's naming (`tools`), which are the harness's own, not the host's. */
export function movesOf(moved: Moved | undefined, tools: ToolMoves = NO_TOOL_MOVES): Moves {
  const windows = moved?.windows;
  const definitions = chainOf(moved?.definitions);
  const skills = chainOf(moved?.skills);
  const families = chainOf(moved?.families);
  // A call names a window by a name, so its name moves by the entries that move a name to a name alone.
  const names = chainOf(windows, (from, to) => !from.includes("*") && !to.includes("*"));
  const patterns = Object.entries(windows ?? {}).flatMap(([from, into]): [string, string, RegExp][] => (from.includes("*") ? [[from, into, globOf(from)]] : []));
  const definition = (name: string): string => definitions.end(name).to;
  const session = (written: string): string => {
    const body = written.slice(1);
    const colon = body.indexOf(":");
    const of = colon < 0 ? body : body.slice(0, colon);
    return of.includes("*") ? written : `@${definition(of)}${colon < 0 ? "" : body.slice(colon)}`;
  };
  const window = (name: string): string => names.end(name).to;
  /** A window's pattern: by the table's own entry for it, else by a pattern of the table's that matches it, again and again, each entry once, never out of a circle. */
  const windowPattern = (start: string): string => {
    let at = start;
    const used = new Set<string>();
    while (!names.inCircle.has(at)) {
      const to = used.has(at) ? undefined : own(windows, at);
      if (to !== undefined) {
        if (to === at) break;
        used.add(at);
        at = to;
        continue;
      }
      const glob = patterns.find(([from, , pattern]) => !used.has(from) && !names.inCircle.has(from) && pattern.test(at));
      if (glob === undefined) break;
      used.add(glob[0]);
      at = filled(glob[1], glob[2].exec(at)?.slice(1) ?? []);
    }
    return at;
  };
  return {
    definition,
    skill: (name) => skills.end(name).to,
    family: (name) => families.end(name).to,
    window,
    pattern: (pattern) => (pattern.startsWith("@") ? session(pattern) : windowPattern(pattern)),
    address: (to) => (to.startsWith("@") ? session(to) : window(to)),
    member: (who) => (who.startsWith("@") ? session(who) : who === "*" ? who : definition(who)),
    formerly: (name) => definitions.before(name),
    skillFormerly: (name) => skills.before(name),
    windowFormerly: (name) => names.before(name),
    toolFormerly: (name) => tools.formerly(name),
    circles: [...definitions.circles, ...skills.circles, ...families.circles, ...names.circles],
    added: { tools: new Set(moved?.added?.tools ?? []), families: new Set(moved?.added?.families ?? []) },
    toolsMoved: !tools.none,
    none: [moved?.definitions, moved?.skills, moved?.families, windows].every((table) => table === undefined || Object.keys(table).length === 0) && (moved?.added?.tools ?? []).length === 0 && (moved?.added?.families ?? []).length === 0,
  };
}

/** A table read, with the tools' names that moved to Pi's naming besides (`toolMovesOf`). */
export function withTools(moves: Moves, tools: ToolMoves): Moves {
  return { ...moves, toolFormerly: (name) => tools.formerly(name), toolsMoved: !tools.none };
}

/** No name moved, and nothing was added. */
export const NO_MOVES: Moves = movesOf(undefined);

/** The names that moved for a scope, as its host's file port gives them (`FilesPort.moved`); none where it gives none. */
export async function readMoves(files: Pick<FilesPort, "moved">, scope: Scope | UserScope): Promise<Moves> {
  return files.moved === undefined ? NO_MOVES : movesOf(await files.moved(scope));
}
