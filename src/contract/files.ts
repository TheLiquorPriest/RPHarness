// The agent file tree (§5) as the host gives it: layers in load order, the three kinds of file,
// and the one rule held on writes, which is where agents may write (§5.1). Guidance is loaded from
// here, and the file tools work over it.
//
// Paths. Every path is the path an agent sees: relative, separated by "/", rooted at the chat's
// folder (§5.1: "agents see the chat folder as their root"). A leading "/" or "./" means the same
// root. The global, character and shipped levels appear under their layer's `mount`. The host
// normalizes every path before it acts on it; one that leaves the view, or that passes through a
// link, is refused (§5.1: "paths are normalized and links are not followed").
//
// A read with no chat in view (a connection's test, a sign-in, a request passed through) names only
// the user (`UserScope`): its view is the two levels every chat shares, shipped then global, under
// their mounts, and nothing of a character's or a chat's; it writes nowhere.

import type { FileChange, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";
import type { AgentRef, RunScope, Scope, UserScope } from "./common";
import type { JsonValue } from "./json";

/**
 * Pi's watch (Pi Durable's `FileSystem.watch`), its shapes as Pi has them, every path a path of the
 * view (`FilesPort.watch`): a target, a change (`paths` changed at or below each path, perhaps
 * spuriously; `overflow`, coverage was uncertain for a while, so everything watched may have
 * changed; `failed`, the watch stopped and nothing follows) and the watcher (`mode`: `native`,
 * changes reported within about two seconds, or `polling`, the files looked at again and again).
 */
export type { FileChange, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";

/** A level of the tree, farthest first: shipped < global < character < chat (§5.2). The nearer level wins a conflict. */
export type LayerLevel = "shipped" | "global" | "character" | "chat";

/**
 * The kinds of guidance that live in folders of their own at each level (§5.4). `workflows`: a
 * workflow per file (`<workflows>/<name>.md`), which an agent chooses from its index and follows,
 * or which the briefing is handed whole when a situation it names holds. `profiles`: a profile per
 * folder (`<profiles>/<slug>/`, `4.01-definitions.md`, section 3.2), its name in its `profile.yml`
 * and a `config.yml` of `connection`, `model` and `effort` in each of its folders, read at the user's
 * own level alone; a host gives it there.
 */
export type GuidanceKind = "agents" | "skills" | "rules" | "hooks" | "prompts" | "tools" | "workflows" | "profiles";

/**
 * How a skill stands before an agent (series 1.2.1's design of agents, item 5): `listed` in its index
 * of skills, for an agent that can load one; `always` its whole text in the agent's opening; `off`
 * neither, and not to be loaded; `when` not listed, loaded by name, and put before the agent by a
 * rule that names it; `brief` a few lines of the skill (its `brief:`) in every call of the agent, its
 * whole text on load. An agent's files' `skills` (a folder's `skills.yml`, a whole file's `skills:`) say which.
 */
export type SkillMode = "off" | "listed" | "always" | "when" | "brief";

/** One level of the tree, where guidance is loaded from. */
export interface Layer {
  level: LayerLevel;
  /**
   * Where the level appears in the paths agents and RPH use. `""` for the chat level, which is the
   * agents' root; for the others, the same in every host: `@shipped/`, `@global/`, `@character/`.
   */
  mount: string;
  /**
   * The folder of each kind of guidance inside the level, relative to `mount` (`.agents` at the
   * global level, `agents` at a chat's, §5). A kind the level does not hold is absent.
   */
  folders: { [kind in GuidanceKind]?: string };
  /**
   * The level's config file, relative to `mount`, where it has one: YAML (§5.4 "Config": limits,
   * permissions, which files are in force and when). The host writes it; RPH reads it like any other file.
   */
  config?: string;
}

/**
 * The three kinds of file (§5.1). `yours`: instructions, rules, skills, definitions, hooks, prompt
 * parts, config; agents read them only. `notes`: the agents' notes; agents read and write them.
 * `generated`: snapshots and indexes; agents read them, and write only in this turn's own folders.
 * Every file of a mounted level, shipped defaults included, is `yours`.
 */
export type FileKind = "yours" | "notes" | "generated";

/** The chat's own places, so RPH can say where things go and put its own files there. */
export interface Places {
  /** The notes folder (§5 `persistent-workspace/`), ending in "/". */
  notes: string;
  /** The session's folder (§5 `sessions/<session-id>/`), ending in "/": the session file and its `cache/` live in it (§11). */
  session: string;
  /** This turn's folder (§5.3), ending in "/"; absent when the scope names no turn. */
  turn?: string;
  /**
   * Every folder an agent of this scope may write in, each ending in "/": the notes, and this turn's
   * `queries/`, `scratch/`, `output/` and `cache/` (§5.1). A scope that names no turn (a job's run)
   * may also be given its session's `scratch/` (series 1.2's plan, its section 7.5), where the
   * pieces of a task share their notes; a host that gives it lists it here, and RPH assumes no place
   * it does not find here. A refusal names them (§5.1: "a plain refusal that says where notes go").
   */
  writable: string[];
  /**
   * Asked for an agent (`places(scope, agent)`): that agent's own folder, ending in "/", which lasts
   * from one turn and session to the next and is listed in `writable` too, so its writes there are
   * taken. Where the agent's definition is the new name of one that moved (`moved`) and no folder
   * stands under that new name, the folder kept under the old name, where one stands: what the agent
   * kept there is still its own. Absent: the agent has none.
   */
  own?: string;
  /**
   * Asked for an agent: where given, the only folders of the chat's level that agent's file tools
   * reach, each ending in "/" (its own among them, where it has one). The other levels stay in reach
   * as they are. Absent: the agent reaches the chat's level as every agent does.
   */
  reads?: string[];
  /**
   * Asked for an agent: folders of the chat's level, each ending in "/", that the agent's file tools
   * do not reach by any way in (a read, a find, a grep, a write), beside what `reads` says. A listing
   * of a folder above one may show that it is there, never what it holds. A host keeps another's
   * private folder out of an agent's reach so (a character's own, read only by its agent), with the
   * rest of the chat's level, its root files among them, in reach as before. Absent: none.
   */
  unreached?: string[];
  /** The folder of the chat's own shared windows (those whose life is the chat), ending in "/", which RPH writes as itself (`harness`). Absent: they are kept in the session's folder. */
  windows?: string;
}

/** Lines of a file to read: from `start` to `end`, both counted from 1 and both included. `end` absent: to the file's end. */
export interface Range {
  start: number;
  end?: number;
}

/**
 * A file read. `text` is exactly the part of the file the range covers: whole lines, each with the
 * line break that ends it in the file. `bytes`, `hash` and `lines` are the whole file's, so a reader
 * can tell whether the file changed since it last read it (§5.2: a file changed mid-session).
 */
export interface FileText {
  status: "read";
  /** The path as normalized. */
  path: string;
  level: LayerLevel;
  kind: FileKind;
  text: string;
  /** The lines `text` covers. Past the file's end, `text` is empty and `end` is `start - 1`. */
  start: number;
  end: number;
  /** The file's lines. A final line break ends the last line and does not start another. */
  lines: number;
  /** The file's size in bytes. */
  bytes: number;
  /** SHA-256 of the whole file, lower-case hex. */
  hash: string;
  /** When the file last changed, in milliseconds since 1970. */
  modified: number;
}

/** Bytes of a file to read: `length` of them from `offset`, counted from 0. Past the end: as many as there are. */
export interface ByteSpan {
  offset: number;
  length: number;
}

/** A file read as bytes: `data` is exactly the span asked (the whole file with none); `size`, `hash` and `modified` are the whole file's. */
export interface FileBytes {
  status: "bytes";
  /** The path as normalized. */
  path: string;
  level: LayerLevel;
  kind: FileKind;
  data: Uint8Array;
  /** The whole file's size in bytes. */
  size: number;
  /** SHA-256 of the whole file, lower-case hex. */
  hash: string;
  /** When the file last changed, in milliseconds since 1970. */
  modified: number;
}

/** What a read of bytes gives: the bytes, nothing there, or a refusal because the path leaves the view. */
export type FileBytesRead = FileBytes | FileMissing | Refused;

/** Nothing to read at the path: no file there, or a folder (`folder`; list it with `find`). */
export interface FileMissing {
  status: "missing";
  path: string;
  folder?: true;
}

/** What a read gives: the text, nothing there, or a refusal because the path leaves the view. */
export type FileRead = FileText | FileMissing | Refused;

/**
 * What `find` looks for. `path` is the folder to look under (the root when absent); `limit` caps
 * the hits (the host's own cap when absent): a limit above the host's own cap, `Infinity` included,
 * asks for every hit, which the host gives whole or answers as stopped at its cap (`FindStopped`).
 * Under the root, `list` shows each other level's mount as a folder, while `glob` and `grep` look
 * in the chat's own level only; under a mount, a find looks in that level only.
 */
export type FileQuery =
  | { by: "list"; path?: string; /** How many folders deep to list; 1 when absent. */ depth?: number; limit?: number; /** Resume below this path (folder paths end in /). */ after?: string }
  | { by: "glob"; /** A glob over paths below `path`: `**\/*.md`. */ pattern: string; path?: string; limit?: number }
  | {
      by: "grep";
      /** A regular expression (JavaScript syntax), or the text itself with `literal`. */
      pattern: string;
      literal?: boolean;
      ignoreCase?: boolean;
      /** Only files whose path below `path` matches this glob. */
      glob?: string;
      path?: string;
      limit?: number;
    };

/**
 * One thing `find` found. A `list` or `glob` hit is a file or a folder; a `grep` hit is one line of a
 * file, with its number and its text.
 */
export interface FileHit {
  path: string;
  type: "file" | "folder";
  level: LayerLevel;
  /** A file's kind; a folder's is the kind its files take. */
  kind: FileKind;
  /** A file's size in bytes. */
  bytes?: number;
  /** For `grep`: the line's number, from 1. */
  line?: number;
  /** For `grep`: the line's text. */
  text?: string;
}

/**
 * Why a find stopped before it had looked everywhere, each way that happened with its counts: the
 * hits reached the limit and more were there; a grep passed over the files larger than it reads;
 * a grep cut the lines it gave at its line limit; it ran out of time. The host's own bounds are
 * facts here, never words: RPH tells the agent in the words of a file, and how to narrow the search.
 */
export interface FindStopped {
  /** The hits reached `max` (the query's limit, or the host's own cap) and more were there. */
  limit?: { max: number };
  /** A grep passed over `files` files larger than `bytes` bytes, which it does not read. */
  large?: { files: number; bytes: number };
  /** A grep cut `lines` of the lines it gave to `chars` characters each. */
  cut?: { lines: number; chars: number };
  /** It ran out of the `ms` milliseconds it was given. */
  time?: { ms: number };
}

/** What a find gives: the hits, and, when it stopped before it had looked everywhere, why. A host that stops in silence fails the kit. */
export interface Found {
  status: "found";
  hits: FileHit[];
  stopped?: FindStopped;
}

/**
 * A change to one file. `write` makes or replaces it whole; `bytes` does the same with `data`, kept
 * exactly as given (a picture); `append` adds to its end, making it if it is not there; `edit` replaces
 * `old` with `new`, which must appear exactly once unless `all`; `delete` removes it.
 */
export type FileOp =
  | { op: "write"; text: string }
  | { op: "bytes"; data: Uint8Array }
  | { op: "append"; text: string }
  | { op: "edit"; old: string; new: string; all?: boolean }
  | { op: "delete" };

/**
 * Who writes. An agent writes only where `Places.writable` says. `"harness"` is RPH itself, writing
 * its own records (the session file and cache, the turn's transcripts, the released reply,
 * §5.3 and §11): it may also write in the session's folder, and nowhere else an agent may not.
 * Nobody writes a `yours` file or a mounted level through this port: those are the user's (§5.1),
 * save the owner's own press below.
 */
export type Writer = AgentRef | "harness";

/**
 * The owner's own press, made through RPH's API on his word (`rules.switch`, C-10; a tag check's
 * form, C-20): it writes the config file (`Layer.config`) of the global level, or, with a chat in
 * view, of the chat's level, and nothing else. It is no agent's write: nothing records it against a turn.
 */
export type OwnerWrite = "owner";

/** A change made. */
export interface Written {
  status: "written";
  path: string;
  kind: FileKind;
  op: FileOp["op"];
  /** The file's size after the change; 0 once deleted. */
  bytes: number;
  /** SHA-256 of the file after the change, lower-case hex; null once deleted. */
  hash: string | null;
  /** SHA-256 of the file before the change; null when it was not there. */
  before: string | null;
}

/**
 * Why a write, a read or a find was refused. `yours`: a user's file. `generated`: a generated file
 * outside this writer's folders. `mounted`: a file of the global, character or shipped level.
 * `outside`: the path leaves the view. `link`: the path passes through a link. `invalid`: not a
 * path (holding a NUL or a backslash).
 */
export type RefusalReason = "yours" | "generated" | "mounted" | "outside" | "link" | "invalid";

/**
 * A refusal: the place is not one this writer may write (or, for a read or a find, not one in the
 * view). Nothing was changed. The place is judged before the change, so a change that could not
 * apply anyway is still refused there. It carries facts, not words: RPH tells the agent in the
 * words of a file (no prompt text in code), naming where it may write.
 */
export interface Refused {
  status: "refused";
  /** The path as normalized, or as given when it leaves the view or is not a path. */
  path: string;
  reason: RefusalReason;
  /** Where this writer may write: `Places.writable`, and for RPH itself the session's folder too (`Writer`). */
  writable: string[];
}

/**
 * A change that could not apply to a place the writer may write: nothing was changed. `missing`:
 * no file to edit or delete. `folder`: the path names a folder. `no-match`: an edit's `old` is not
 * in the file (an empty `old` never is). `several`: it is there more than once and the edit did not
 * say `all` (`matches` says how often).
 */
export interface Unapplied {
  status: "unapplied";
  path: string;
  reason: "missing" | "folder" | "no-match" | "several";
  matches?: number;
}

/**
 * The names of the host's that changed (`4.01-definitions.md`, section 7), each old name to its new
 * one: a definition, a skill, a family of tools, a shared window by its name or by a pattern (`*` any
 * run of characters). Wherever a file or a call names an old one it is read as the new: a folder or a
 * whole file kept under a definition's old name is read as the new one's, a standing session kept
 * under it goes on under the new. And what the host added since its definitions could be written as
 * one file: those tools and families reach a definition written so only where its own `tools:` names
 * them, or a tool's or a family's own entry of the user's at its level or nearer does.
 */
export interface Moved {
  definitions?: Readonly<Record<string, string>>;
  skills?: Readonly<Record<string, string>>;
  families?: Readonly<Record<string, string>>;
  /**
   * A window's name or a pattern (`campfire/*`) to a name or a pattern (`play/*`). One that moves to a
   * pattern is read in patterns alone (a definition's `speak`, a whole file's `speaks:`); a call that
   * names a window is read through those that move a name to a name.
   */
  windows?: Readonly<Record<string, string>>;
  added?: { readonly tools?: readonly string[]; readonly families?: readonly string[] };
}

/**
 * A key of a level's config file that the host carried into an agent's files or a profile's folder
 * (`4.01-definitions.md`, section 8.1): the level, the key as the file writes it, each part its own
 * (`["agents", "gm", "limits", "calls"]`, `["standing", "character:mara", "profile"]`,
 * `["profiles", "Quiet nights", "lane:story", "effort"]`), and the value carried. The harness reads
 * no per-agent key of a config file: one set there that no record holds at its level with the value
 * the file holds now is reported where the file's problems are.
 */
export interface CarriedKey {
  level: LayerLevel;
  key: readonly string[];
  value: JsonValue;
}

export interface FilesPort {
  /**
   * The levels in load order, farthest first: shipped < global < character < chat (§5.2). The chat
   * level is always there, with mount `""`. For a scope that names only the user, the two levels
   * every chat shares, shipped then global, under the same mounts, and no other.
   */
  layers(scope: Scope | UserScope): Promise<Layer[]>;
  /**
   * The chat's notes, session and turn folders, and where agents of this scope may write; for a job of no chat (C-23), its session's folder at the user's level, and no chat's or turn's.
   * With `agent`, that agent's own places too (`own`, `reads`); a host that gives none answers as without it.
   */
  places(scope: RunScope, agent?: AgentRef): Promise<Places>;
  /** The names that moved for a scope, and what was added (`Moved`). Without it, no name moved and nothing was added. */
  moved?(scope: Scope | UserScope): Promise<Moved>;
  /** The keys of the scope's config files the host has carried (`CarriedKey`). Without it, none was carried. */
  carried?(scope: Scope | UserScope): Promise<CarriedKey[]>;
  /**
   * Reads a file, or the lines `range` names. With a scope that names only the user, a path at a
   * character's or a chat's level (the root among them) is refused as `outside`, `writable` empty.
   */
  read(scope: Scope | UserScope, path: string, range?: Range): Promise<FileRead>;
  /**
   * Reads a file as its bytes, exactly as they are on disk: the whole file, or the bytes `span` names.
   * The view's rules are `read`'s: a path that leaves the view is refused, nothing there or a folder
   * is `missing`, and with a scope that names only the user a path at a character's or a chat's level
   * (the root among them) is refused as `outside`, `writable` empty.
   */
  readBytes(scope: Scope | UserScope, path: string, span?: ByteSpan): Promise<FileBytesRead>;
  /**
   * Lists a folder, matches paths by a glob, or finds lines by a pattern. Hits come in the order of
   * their paths, a folder's path read with "/" after it. Links are never followed. A `path` that
   * leaves the view is refused; with a scope that names only the user, so is one at a character's or
   * a chat's level, the root among them. An invalid `pattern` rejects with a `SyntaxError`. The answer
   * gives the hits, and, when the host stopped before it had looked everywhere, why (`FindStopped`):
   * a host never gives a part as if it were the whole.
   */
  find(scope: Scope | UserScope, query: FileQuery): Promise<Found | Refused>;
  /**
   * Changes one file. A place this writer may not write is `Refused`, and nothing changes (§5.1).
   * Every write of an agent is recorded against `scope.turn` where there is one (§5.1: "notes
   * follow the turn"), so a swipe or a delete puts it back, wherever it may write, bytes as they
   * were as well as text; save what RPH keeps in an agent's own folder (`Places.own`) under its
   * `cache/`, a whole a line of the agent's points at, which RPH writes as that agent and which is
   * not the turn's: no drop or swipe takes it away. A scope that names only the user writes nowhere
   * but the global config, by the owner's own press: every other write so named is refused,
   * `writable` empty. `Written.bytes` and `hash` are of the file's bytes, whatever wrote them.
   */
  write(scope: Scope | UserScope, path: string, op: FileOp, by: Writer | OwnerWrite): Promise<Written | Refused | Unapplied>;
  /**
   * Watches files of the view, as Pi's environment watches (`WatchTarget`, `FileChange`,
   * `FileWatcher`), every path a path of the view: a target that leaves the view, passes through a
   * link or is not a path is refused, nothing watched; a change is reported by the view paths it
   * touched, only at or below a target and never of what the view does not hold; a link below a
   * target is not followed. A target may be missing, its making a change. Coverage is established
   * when the watcher is given: a change made after it is not missed while the watch stands. Without
   * it, nothing is watched and every file is found as it stands at its next read.
   */
  watch?(scope: Scope | UserScope, targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher | Refused>;
}
