// The agents' view of the folder (§5): the chat's folder as the root, the global, character and
// shipped levels mounted read-only, the three kinds of file, and where each writer may write
// (§5.1). Every path is normalized here before anything acts on it; a path that leaves the view or
// passes through a link is refused.

import { basename, dirname, join } from "node:path";
import type { AgentRef, FileKind, Layer, LayerLevel, Places, RefusalReason, RunScope, Writer } from "../../contract/index";
import type { HostDisk } from "../disk";

/** Where each mounted level appears in the agents' view. A chat folder's own entry of one of these names is not reachable. */
export const MOUNTS = { shipped: "@shipped/", global: "@global/", character: "@character/" } as const;

/** The config file of the global level and of a chat's (§5.4 "Config"). */
export const CONFIG_FILE = "config.yml";
/** The chat's notes folder (§5 `persistent-workspace/`). */
export const NOTES_FOLDER = "persistent-workspace";
/** The chat's sessions folder (§5 `sessions/`). */
export const SESSIONS_FOLDER = "sessions";
/** The agents' own folders of a chat, one by each agent's definition (`Places.own`). */
export const AGENTS_WORKSPACE = "workspace/agents";
/** The chat's own shared windows (`Places.windows`), which RPH writes as itself. */
export const WINDOWS_FOLDER = "windows";
/** A definition's name as a folder's: what a definition file's name is. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The own folder in a chat's view of an agent of the definition `name`, ending in "/"; none where the name is not one a folder may bear. */
export function ownFolder(name: string): string | undefined {
  return SAFE_NAME.test(name) ? `${AGENTS_WORKSPACE}/${name}/` : undefined;
}

/** The guidance folders of the global and shipped levels (§5). */
const GLOBAL_FOLDERS = { agents: ".agents", skills: ".skills", rules: ".rules", hooks: ".hooks", prompts: ".prompts", tools: ".tools", workflows: ".workflows" } as const;
/** The guidance folders of a character level (§5: `AGENTS.md, rules/, agents/, skills/`, and its workflows). Its other folders are chats, outside the view. */
const CHARACTER_FOLDERS = { agents: "agents", rules: "rules", skills: "skills", workflows: "workflows" } as const;
/** The folder names of `CHARACTER_FOLDERS`, for a lookup by name. */
const CHARACTER_FOLDER_NAMES: Record<string, true> = { agents: true, rules: true, skills: true, workflows: true };
/** The guidance folders of a chat (§5). */
const CHAT_FOLDERS = { agents: "agents", rules: "rules", skills: "skills", hooks: "hooks", workflows: "workflows" } as const;
/** The generated files at the top of a chat's folder (§5.1). */
const GENERATED_FILES: Record<string, true> = { "LORE-INDEX.md": true, "PROMPT-MAP.md": true };
/** The folders of a turn agents may write in (§5.1). */
const TURN_FOLDERS = ["queries", "scratch", "output", "cache"] as const;
/**
 * The global level's folders that are not part of it in the view: other chats, and the shipped
 * level, mounted on its own. They are hidden by what they are on disk, not by how a path spells
 * them: on a file system that ignores case, `CHATS` and `chatſ` are `chats`, which the disk keeps
 * under one name, its canonical path's.
 */
const GLOBAL_HIDDEN = ["chats", "defaults", "jobs"] as const;
/** Where a user's jobs of no chat keep their notes and sessions, under the tree's folder: `jobs/<user's hash>/`, its notes folder and `sessions/` all that is in view there. */
export const JOBS_FOLDER = "jobs";

/** The levels, farthest first, as every chat of the folder host has them. */
export function folderLayers(): Layer[] {
  return [
    { level: "shipped", mount: MOUNTS.shipped, folders: { ...GLOBAL_FOLDERS } },
    // The user's profiles are his own level's alone (`4.01-definitions.md`, section 3.2).
    { level: "global", mount: MOUNTS.global, folders: { ...GLOBAL_FOLDERS, profiles: ".profiles" }, config: CONFIG_FILE },
    { level: "character", mount: MOUNTS.character, folders: { ...CHARACTER_FOLDERS } },
    { level: "chat", mount: "", folders: { ...CHAT_FOLDERS }, config: CONFIG_FILE },
  ];
}

/**
 * A scope's places. Its session's and turn's ids have been checked as safe for a path. A job of no
 * chat has its user's notes and its session's folder, and no turn. A scope that names no turn (a
 * job's run) may write its session's `scratch/` beside the notes, where the pieces of a task share
 * their notes (series 1.2's plan, its section 7.5).
 */
export function folderPlaces(scope: RunScope, agent?: Pick<AgentRef, "definition">): Places {
  const notes = `${NOTES_FOLDER}/`;
  const session = `${SESSIONS_FOLDER}/${scope.session}/`;
  // An agent of a chat has a folder of its own there, by its definition, which lasts from turn to turn and session to session.
  const own = scope.chat !== undefined && agent !== undefined ? ownFolder(agent.definition) : undefined;
  const mine = own !== undefined ? { own } : {};
  if (scope.chat === undefined) return { notes, session, writable: [notes, `${session}scratch/`, ...(own !== undefined ? [own] : [])], ...mine };
  const windows = `${WINDOWS_FOLDER}/`;
  if (scope.turn === undefined) return { notes, session, writable: [notes, `${session}scratch/`, ...(own !== undefined ? [own] : [])], ...mine, windows };
  const turn = `${session}turns/${scope.turn}/`;
  return { notes, session, turn, writable: [notes, ...TURN_FOLDERS.map((f) => `${turn}${f}/`), ...(own !== undefined ? [own] : [])], ...mine, windows };
}

/** Where a writer may write: its places, and for RPH itself the session's folder and the chat's windows too (`Writer`). */
export function writableFor(places: Places, writer: Writer): string[] {
  return writer === "harness" ? [...places.writable, places.session, ...(places.windows !== undefined ? [places.windows] : [])] : places.writable;
}

/** Where a chat's levels are on disk: the tree's folder, the chat's character folder under `chats/`, and the chat's own folder in it. */
export interface ChatLocation {
  files: string;
  character: string;
  chat: string;
}

/** Where a user's jobs of no chat keep their sessions: the tree's folder, and his folder's name under `jobs/`. */
export interface JobsLocation {
  files: string;
  jobs: string;
}

/** Where the levels in view are on disk: a chat's; for a job of no chat, the shipped and global levels and its user's sessions; for a scope that names only the user, the tree's folder alone, whose shipped and global levels every chat shares. */
export type TreeLocation = ChatLocation | JobsLocation | { files: string };

/** A path in the view, found. */
export interface Located {
  /** The path as normalized, in the agents' view. */
  path: string;
  level: LayerLevel;
  /** Its segments below its level's folder. */
  rest: string[];
  /** Where it is on disk. */
  disk: string;
  kind: FileKind;
  /** What is there now. */
  is: "file" | "folder" | "none";
  /** A file's size and when it last changed, as it was found. */
  size?: number;
  modified?: number;
}

export type Lookup = { ok: true; at: Located } | { ok: false; path: string; reason: RefusalReason };

/** A file's kind by its level and its segments below the level's folder (§5.1). */
export function kindOf(level: LayerLevel, rest: readonly string[]): FileKind {
  if (level !== "chat") return "yours";
  if (rest[0] === NOTES_FOLDER) return "notes";
  if (rest[0] === SESSIONS_FOLDER) return "generated";
  if (rest.length === 1 && rest[0] !== undefined && GENERATED_FILES[rest[0]] === true) return "generated";
  return "yours";
}

/** The view path of a level's segments. */
export function viewPath(level: LayerLevel, rest: readonly string[]): string {
  return level === "chat" ? rest.join("/") : `${MOUNTS[level]}${rest.join("/")}`;
}

/** The tree's folder's identity (`HostDisk.folderIdentity`), by its path: found once, since the tree's folder stays where it is while a host runs. */
const TREES = new Map<string, Promise<string | undefined>>();

function treeIdentity(d: HostDisk, files: string): Promise<string | undefined> {
  let found = TREES.get(files);
  if (found === undefined) {
    found = d.folderIdentity(files);
    TREES.set(files, found);
    // A tree that is not there yet is looked for again.
    void found.then((at) => at === undefined && TREES.delete(files), () => TREES.delete(files));
  }
  return found;
}

/** Whether an entry right under a level's own folder, by its name as given, is part of the view. */
export type TopView = (name: string) => Promise<boolean>;

/**
 * What is part of the view right under a level's own folder. At the global level, everything but
 * the folders `GLOBAL_HIDDEN` names, matched by what they are on disk; at a character level, its
 * files and its guidance folders by their exact names, every other folder there being a chat;
 * everything at the others.
 */
export async function topView(d: HostDisk, loc: TreeLocation, level: LayerLevel): Promise<TopView> {
  const folder = levelFolder(loc, level);
  if (level === "global") {
    // The global level's folder is the tree's: a folder right under it is hidden where its identity, its canonical path (the name the disk keeps it under), is the tree's own folder's and a hidden name.
    const tree = await treeIdentity(d, loc.files);
    return async (name) => {
      const at = await d.folderIdentity(join(folder, name));
      return at === undefined || tree === undefined || dirname(at) !== tree || !(GLOBAL_HIDDEN as readonly string[]).includes(basename(at));
    };
  }
  if (level === "character") return async (name) => CHARACTER_FOLDER_NAMES[name] === true || (await d.folderIdentity(join(folder, name))) === undefined;
  return async () => true;
}

/** The segments from the tree's folder down to a level's own folder. A location with no chat has no character's or chat's level: `locate` refuses a path there before it asks. */
function levelBase(loc: TreeLocation, level: LayerLevel): string[] {
  if (level === "shipped") return ["defaults"];
  if (level === "global") return [];
  if ("jobs" in loc && level === "chat") return [JOBS_FOLDER, loc.jobs];
  if (!("chat" in loc)) throw new Error(`A view with no chat in it has no ${level} level.`);
  return level === "chat" ? ["chats", loc.character, loc.chat] : ["chats", loc.character];
}

/** A level's folder on disk. */
export function levelFolder(loc: TreeLocation, level: LayerLevel): string {
  return join(loc.files, ...levelBase(loc, level));
}

/**
 * Finds a path of the view. Refused: `invalid` (empty of meaning, a NUL, a backslash), `outside`
 * (above the root, into a part of a mounted level that is not in the view, or, with no chat in view,
 * at a character's or a chat's level, the root among them), `link` (any part of it on disk is a link).
 */
export async function locate(d: HostDisk, loc: TreeLocation, path: string): Promise<Lookup> {
  if (path.includes("\0") || path.includes("\\")) return { ok: false, path, reason: "invalid" };
  const segments: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (segments.pop() === undefined) return { ok: false, path, reason: "outside" };
      continue;
    }
    segments.push(part);
  }
  const first = segments[0];
  const level: LayerLevel = first === "@global" ? "global" : first === "@character" ? "character" : first === "@shipped" ? "shipped" : "chat";
  const rest = level === "chat" ? segments : segments.slice(1);
  const normalized = viewPath(level, rest);
  // With no chat in view there is no character's or chat's level; a job of no chat sees its user's notes and `sessions/` there, and nothing else.
  const jobSession = "jobs" in loc && level === "chat" && (rest[0] === NOTES_FOLDER || rest[0] === SESSIONS_FOLDER);
  if (!("chat" in loc) && (level === "chat" || level === "character") && !jobSession) return { ok: false, path: normalized, reason: "outside" };
  const top = rest[0];
  if (top !== undefined && !(await (await topView(d, loc, level))(top))) return { ok: false, path: normalized, reason: "outside" };

  // Links are not followed (§5.1): every part that exists, from the tree's folder down, is looked at itself.
  const parts = [...levelBase(loc, level), ...rest];
  const looked = await d.look(loc.files, parts);
  if (looked.is === "link") return { ok: false, path: normalized, reason: "link" };
  return { ok: true, at: { path: normalized, level, rest, disk: join(loc.files, ...parts), kind: kindOf(level, rest), is: looked.is, ...(looked.is === "file" ? { size: looked.info.size, modified: looked.info.mtimeMs } : {}) } };
}

/**
 * Why a writer may not write at a path, or undefined when it may: only inside one of its writable
 * folders (§5.1). A mounted level is no one's to write through the port; a generated file outside
 * the writer's folders is refused as generated; everything else outside them is the user's.
 */
export function refusalFor(at: Located, writable: readonly string[]): RefusalReason | undefined {
  if (at.level !== "chat") return "mounted";
  if (writable.some((w) => at.path.startsWith(w) && at.path.length > w.length)) return undefined;
  return at.kind === "generated" ? "generated" : "yours";
}
