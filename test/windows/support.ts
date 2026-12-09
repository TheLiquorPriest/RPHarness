// What the shared windows' tests stand on: a folder in memory, as much of the files port as the
// windows use (a write whole, an append, a read, a glob), a line of turns the test moves, and a run's
// shared windows over them. Every text is invented.
import type { AgentRef, FilesPort, FileQuery, Log, Places, Scope } from "../../src/contract";
import type { Moves } from "../../src/files/moved";
import { RunTrace } from "../../src/loop";
import type { LineOf } from "../../src/standing/api";
import { openWindows } from "../../src/windows";
import type { KeptLayout } from "../../src/windows/open";
import type { SharedWindows } from "../../src/windows/api";
import { FakeClock, TraceRecorder } from "../loop/support";

export const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
export const SESSION = "sessions/s1/";
export const PLACES = (turn: string): Places => ({ notes: "notes/", session: SESSION, turn: `${SESSION}turns/${turn}/`, writable: [] });

/** A session of a chat, the lead of the turn, and a helper, as agents of a run. */
export const GM: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };
export const MARA: AgentRef = { id: "mara-1", definition: "character", key: "character:c-1", plays: "c-1" };
export const ROOK: AgentRef = { id: "rook-1", definition: "character", key: "character:c-2", plays: "c-2" };
export const SCOUT: AgentRef = { id: "scout-1", definition: "scout" };
export const AUTHOR: AgentRef = { id: "author", definition: "author", key: "author" };

function globbed(pattern: string): RegExp {
  const source = pattern
    .split("**/")
    .map((piece) => piece.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"))
    .join("(?:.*/)?");
  return new RegExp(`^${source}$`);
}

/** A folder in memory: what is held by path, and each write the windows started, to wait on. */
export interface Folder {
  files: FilesPort;
  held: Map<string, string>;
  settled(): Promise<void>;
  track(write: Promise<unknown>): void;
}

export function folder(): Folder {
  const held = new Map<string, string>();
  const writes: Promise<unknown>[] = [];
  const files = {
    write: async (_scope: unknown, path: string, op: { op: string; text?: string }) => {
      held.set(path, op.op === "append" ? `${held.get(path) ?? ""}${op.text ?? ""}` : (op.text ?? ""));
      return { status: "written", path, kind: "generated", op: op.op, bytes: (op.text ?? "").length, hash: null, before: null };
    },
    find: async (_scope: unknown, query: FileQuery) => {
      const under = query.path ?? "";
      const match = query.by === "glob" ? globbed(query.pattern) : undefined;
      return { status: "found", hits: [...held.keys()].filter((path) => path.startsWith(under) && (match === undefined || match.test(path.slice(under.length)))).map((path) => ({ path })) };
    },
    read: async (_scope: unknown, path: string) => (held.has(path) ? { status: "read", path, text: held.get(path) } : { status: "missing", path }),
  } as unknown as FilesPort;
  return { files, held, settled: async () => void (await Promise.all(writes)), track: (write) => void writes.push(write) };
}

/** A line of turns, oldest first: a turn not on it is null. */
export function lineOf(turns: () => readonly string[]): LineOf {
  return async (asked) => asked.map((turn) => (turns().includes(turn) ? turns().indexOf(turn) : null));
}

/** The layout the tests lay a window out by: its name, each part under its name, and each line said. */
export const LAYOUT: KeptLayout = (fields) => {
  const window = fields["window"] as { name: string; parts: { name: string; text: string }[]; said?: { from: string; text: string }[] } | undefined;
  if (window === undefined) return undefined;
  return [`# ${window.name}`, ...window.parts.map((part) => `## ${part.name}\n\n${part.text}`), ...(window.said ?? []).map((line) => `${line.from}: ${line.text}`)].join("\n\n");
};

/** A run's shared windows in a turn of the chat, over `f`, on the line `turns` gives, with the trace it tells; `extra.moves`, the names that moved as the run's opener read them. */
export function windows(f: Folder, turn: string, turns: () => readonly string[], extra: { draft?: { name: string; order: number; text: string }[]; moves?: Moves } = {}): { shared: SharedWindows; recorder: TraceRecorder; trace: RunTrace; scope: Scope } {
  const scope: Scope = { user: "u1", chat: "c1", session: "s1", turn };
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, scope, `run-${turn}`, new FakeClock());
  const shared = openWindows({ files: f.files, scope, turn: PLACES(turn).turn, places: async () => PLACES(turn), line: lineOf(turns), trace, track: f.track, log: QUIET, ...(extra.draft !== undefined ? { draft: extra.draft } : {}), ...(extra.moves !== undefined ? { moves: extra.moves } : {}) }, async () => LAYOUT);
  return { shared, recorder, trace, scope };
}
