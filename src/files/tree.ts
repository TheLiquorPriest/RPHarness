// The levels of the tree as the host gives them (`FilesPort`): which files of each kind each level
// holds, their texts, and what the levels' config files switch off, add, add to stacks and pin. The
// names of the levels, their folders and their config files are the host's; nothing here names one.

import type { FileText, FilesPort, FindStopped, Found, GuidanceKind, Layer, LayerLevel, Scope, UserScope } from "../contract/index";
import type { Problem } from "./api";
import { CONFIG_KEYS, CONFIG_SECTION } from "./api";
import { isShared, keptUnderOld } from "./folder";
import type { At } from "./header";
import { blockOf, fieldLine, isMapping, nameList, normalized, parseYaml, problemAt, valuesOf, WrittenItems } from "./header";
import { circleWords, type Moves, readMoves } from "./moved";

/** What a listing looks for: instruction files at each level's root, or the files of one kind of guidance (`examples`: the rules under `<rules>/examples/`; `manifests`: the owner's tools' manifests, `<tools>/<name>.json`, and `mcp.json`, read at the shipped and global levels only). */
export type Listing = "instructions" | "agents" | "rules" | "examples" | "skills" | "prompts" | "tools" | "manifests" | "workflows";

/** A file found at one level, by the name it goes by. */
export interface FileRef {
  name: string;
  path: string;
  level: LayerLevel;
}

/** One level's `stack.instructions` list, or one agent's list in a level's mapping, and where it is written. */
export interface InstructionsList {
  /** The agent it is for; absent: every agent whose definition reads at least one instruction file. */
  agent?: string;
  /** As written: instruction files by name (`STYLE`), or paths or globs in the agents' view (`house/*.md`). */
  entries: string[];
  /** The line each entry is written on, by its place in `entries`; undefined where its text was not found as written (the list's line stands for it). */
  lines: (number | undefined)[];
  /** The config file it is in, and the line of the list: the agent's, in a mapping, else the key's. */
  at: At;
  line?: number;
}

/** A file pinned for an agent (`stack.pins`, R-174), and where the pin is written. */
export interface Pin {
  /** Its path in the chat's view (`persistent-workspace/plan.md`, `@global/persistent-workspace/x.md`). */
  file: string;
  /** The definition it is pinned for. */
  agent: string;
  /** The config file it is in, and the line the pin is written on (the key's, where its text was not found). */
  at: At;
  line?: number;
}

/** What the levels' config files say, farthest first, nearest last. */
export interface Config {
  /** Names switched off, as `itemKey` gives them. */
  off: Set<string>;
  /** Instruction files read at every level that has one, farther first, as any level's config names them. */
  layered: Set<string>;
  /** For each situation, the instruction files the nearest config that names it adds to the briefing. */
  added: Map<string, string[]>;
  /** What each level's `stack.instructions` adds to stacks, the farthest level's first. */
  instructions: InstructionsList[];
  /** Every level's pins, the farthest level's first, each in its list's order. */
  pins: Pin[];
}

/**
 * A listing's files: the owner's, which are guidance, and those that are not (agents' notes, generated
 * files), each by name, each name's files farthest first. The agents' listing goes two deep: beside
 * its whole files, `folders` holds each folder's files (`<folder>/<file>`, an agent's own folder and a
 * folder for many agents), the owner's alone, farthest first.
 */
interface Listed {
  yours: Map<string, FileRef[]>;
  others: Map<string, FileRef[]>;
  folders: Map<string, Map<string, FileRef[]>>;
}

const KINDS: readonly GuidanceKind[] = ["agents", "skills", "rules", "hooks", "prompts", "tools", "workflows"];

/**
 * The levels a tool's manifest and `mcp.json` are read at: what runs a command or calls out is the
 * owner's own and every chat's, so a character's or a chat's tools folder holds descriptions alone.
 */
const MANIFEST_LEVELS: readonly LayerLevel[] = ["shipped", "global"];

/** The levels' order, farthest first. */
export const LEVEL_ORDER: readonly LayerLevel[] = ["shipped", "global", "character", "chat"];

/** The name `stack.off` lists and stack entries know an item by: an instruction file's own name, anything else's kind and name (`rules/consent`); a tool's manifest goes by its tool's (`tools/<name>`). */
export function itemKey(kind: Listing, name: string): string {
  if (kind === "instructions") return name;
  return `${kind === "examples" ? "rules/examples" : kind === "manifests" ? "tools" : kind}/${name}`;
}

/** The kind a folder's name is, at any level, or the kind's own word. */
function kindOfFolder(name: string, layers: readonly Layer[]): GuidanceKind | undefined {
  const word = KINDS.find((k) => k === name);
  if (word !== undefined) return word;
  for (const layer of layers) {
    for (const kind of KINDS) if (layer.folders[kind]?.replace(/\/+$/, "") === name) return kind;
  }
  return undefined;
}

/** An item as `itemKey` names it, from a `stack.off` entry or a `needs:` name however the Files page or the user wrote it: with a mount, a level's own folder name, `.md` or `/SKILL.md`. */
export function writtenKey(entry: string, layers: readonly Layer[]): string {
  let s = entry.trim().replace(/^(?:\.\/|\/)+/, "");
  const mounted = layers.find((l) => l.mount !== "" && s.startsWith(l.mount));
  if (mounted !== undefined) s = s.slice(mounted.mount.length);
  if (s.endsWith("/SKILL.md")) s = s.slice(0, -"/SKILL.md".length);
  else if (s.endsWith(".md")) s = s.slice(0, -".md".length);
  const slash = s.indexOf("/");
  if (slash > 0) {
    const kind = kindOfFolder(s.slice(0, slash), layers);
    if (kind !== undefined) return `${kind}/${s.slice(slash + 1)}`;
  }
  return s;
}

/** An item's key with a definition's or a skill's name that moved read as the new one (`agents/<old>` as `agents/<new>`), and so a definition's own wording (`rules/<old>/<name>` as `rules/<new>/<name>`). */
export function movedKey(key: string, moves: Moves): string {
  if (key.startsWith("agents/")) return `agents/${moves.definition(key.slice("agents/".length))}`;
  if (key.startsWith("skills/")) return `skills/${moves.skill(key.slice("skills/".length))}`;
  const own = /^(prompts|tools|rules)\/([^/]+)\/(.+)$/.exec(key);
  return own === null ? key : `${own[1]}/${moves.definition(own[2] ?? "")}/${own[3]}`;
}

/** Where a listing looks at one level, as a path in the agents' view; undefined when the level holds no such folder. */
function base(layer: Layer, listing: Listing): string | undefined {
  if (listing === "instructions") return layer.mount;
  const folder = layer.folders[listing === "examples" ? "rules" : listing === "manifests" ? "tools" : listing]?.replace(/\/+$/, "");
  if (folder === undefined) return undefined;
  return `${layer.mount}${folder}${listing === "examples" ? "/examples" : ""}`;
}

/** The listings whose files a definition may have its own of, one folder down: `<kind>/<definition>/<name>.md`, listed as `<definition>/<name>`. */
const WORDED: readonly Listing[] = ["prompts", "tools", "rules"];

/** The folder name no definition's own files take: `<rules>/examples/` holds the examples, and the name is kept from the other kinds as well. */
const RESERVED = "examples";

/** A file's name, from its path below the listing's folder; undefined when it is not one of the listing's files. A definition's own file is named `<definition>/<name>`. */
function nameOf(listing: Listing, rest: string): string | undefined {
  if (WORDED.includes(listing)) {
    const m = /^(?:([^/]+)\/)?([^/]+)\.md$/.exec(rest);
    if (m === null || m[1] === RESERVED) return undefined;
    return m[1] === undefined ? m[2] : `${m[1]}/${m[2]}`;
  }
  const m = (listing === "skills" ? /^([^/]+)\/SKILL\.md$/ : listing === "manifests" ? /^([^/]+)\.json$/ : /^([^/]+)\.md$/).exec(rest);
  return m?.[1];
}

/** The texts of a config item's values, in the order they are written: what finds the item's line. */
function scalars(value: unknown): string[] {
  if (typeof value === "string") return value.trim() === "" ? [] : [value.trim()];
  if (typeof value === "number" || typeof value === "boolean") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(scalars);
  return isMapping(value) ? Object.values(value).flatMap(scalars) : [];
}

/** Why a host stopped a listing or a search before its end, in a problem's words. */
export function stoppedWhy(stopped: FindStopped): string {
  const why = [...(stopped.limit !== undefined ? [`at its cap of ${stopped.limit.max} files`] : []), ...(stopped.time !== undefined ? [`when its ${stopped.time.ms} ms ran out`] : [])];
  return why.length === 0 ? "before its end" : why.join(" and ");
}

/** A file a listing found at one level: by the name it goes by, whether it is the owner's, the agent's folder it is in (the agents' listing), and the name it is kept under. */
interface LevelRef {
  ref: FileRef;
  yours: boolean;
  folder?: string;
  written: string;
}

/** Watcher stamp provider attached to a `FilesPort` by `Watches.writes`: returns a stable stamp while the scope's watches are whole, or undefined when unwatched / broken. */
export interface TreeWatchProbe {
  stamp(scope: Scope | UserScope): string | undefined;
  /** Notes a file path read into a cached Tree so writes to that path invalidate the stamp. */
  track?(scope: Scope | UserScope, path: string): void;
}

/** Watcher probes by `FilesPort`, registered by `Watches.writes` and shared onto turn/job file wrappers. */
const WATCH_PROBES = new WeakMap<FilesPort, TreeWatchProbe>();

/** Registers a watcher probe on `files` so `Tree` and `loadGuidance` can share watcher-invalidated caches. */
export function registerTreeWatches(files: FilesPort, probe: TreeWatchProbe): void {
  WATCH_PROBES.set(files, probe);
}

/** Shares `source`'s watcher probe onto a wrapper `FilesPort` (`target`) so both share the same cache. */
export function shareTreeWatches(source: FilesPort, target: FilesPort): void {
  const probe = WATCH_PROBES.get(source);
  if (probe !== undefined) WATCH_PROBES.set(target, probe);
}

/** Returns the watcher probe registered for `files`, if any. */
export function treeWatchProbe(files: FilesPort): TreeWatchProbe | undefined {
  return WATCH_PROBES.get(files);
}

/** Canonical scope key for guidance/tree caching: user-level vs chat-level (guidance never varies by session/turn). */
export function treeScopeKey(scope: Scope | UserScope): string {
  return "chat" in scope && scope.chat !== undefined ? JSON.stringify([scope.user, scope.chat]) : JSON.stringify([scope.user]);
}

/** Scope key for in-flight port-I/O coalescing: shares across sessions only when backed by a whole watcher, isolating per session when unwatched so session-gated hosts/tests never cross-block. */
function inflightScopeKey(files: FilesPort, scope: Scope | UserScope): string {
  if (treeWatchProbe(files)?.stamp(scope) !== undefined) return treeScopeKey(scope);
  return "chat" in scope && scope.chat !== undefined ? JSON.stringify([scope.user, scope.chat, scope.session]) : JSON.stringify([scope.user]);
}

/** Per-port in-flight promise coalescing map so simultaneous cold reads/finds/layers never duplicate port I/O, cleared as soon as each call settles (safe for unwatched in-memory test mocks). */
const INFLIGHT = new WeakMap<object, Map<string, Promise<unknown>>>();

function coalesce<T>(owner: object, key: string, work: () => Promise<T>): Promise<T> {
  let map = INFLIGHT.get(owner);
  if (map === undefined) {
    map = new Map();
    INFLIGHT.set(owner, map);
  }
  const existing = map.get(key) as Promise<T> | undefined;
  if (existing !== undefined) return existing;
  const promise = work().finally(() => {
    if (map.get(key) === promise) map.delete(key);
  });
  map.set(key, promise);
  return promise;
}

export class Tree {
  readonly files: FilesPort;
  readonly scope: Scope | UserScope;
  /** What went wrong reading: a refusal, or a port that failed. */
  readonly problems: Problem[] = [];
  #layers: Promise<Layer[]> | undefined;
  #moves: Promise<Moves> | undefined;
  readonly #listed = new Map<Listing, Promise<Listed>>();
  readonly #reads = new Map<string, Promise<FileText | undefined>>();
  #config: Promise<Config> | undefined;

  constructor(files: FilesPort, scope: Scope | UserScope) {
    this.files = files;
    this.scope = scope;
  }

  layers(): Promise<Layer[]> {
    this.#layers ??= coalesce(treeWatchProbe(this.files) ?? this.files, `layers\0${inflightScopeKey(this.files, this.scope)}`, () => this.files.layers(this.scope));
    return this.#layers;
  }

  /** The names that moved and what was added, as the host gives them (`FilesPort.moved`); without it, none. A circle of its entries is said among the tree's problems, once a read. */
  moves(): Promise<Moves> {
    this.#moves ??= coalesce(treeWatchProbe(this.files) ?? this.files, `moves\0${inflightScopeKey(this.files, this.scope)}`, () => readMoves(this.files, this.scope)).then((moves) => {
      for (const circle of moves.circles) this.problems.push({ path: "", message: circleWords(circle) });
      return moves;
    });
    return this.#moves;
  }

  /** The files of a listing, by name, each name's files farthest first. */
  async found(listing: Listing): Promise<Map<string, FileRef[]>> {
    return (await this.#listing(listing)).yours;
  }

  /** Each folder of the agents' folders (an agent's own, one for many agents), its files by their names, each name's farthest first. */
  async folders(): Promise<Map<string, Map<string, FileRef[]>>> {
    return (await this.#listing("agents")).folders;
  }

  /** The files a listing finds that are not the owner's (agents' notes, generated files), by name: never guidance, though a name the user wrote may find only them. */
  async notYours(listing: Listing): Promise<Map<string, FileRef[]>> {
    return (await this.#listing(listing)).others;
  }

  #listing(listing: Listing): Promise<Listed> {
    let listed = this.#listed.get(listing);
    if (listed === undefined) {
      listed = this.#list(listing);
      this.#listed.set(listing, listed);
    }
    return listed;
  }

  async #list(listing: Listing): Promise<Listed> {
    const [layers, moves] = await Promise.all([this.layers(), this.moves()]);
    // A definition's or a skill's file kept under a name that moved is the new one's, and so is a definition's own wording (`<kind>/<definition>/<name>.md`).
    const renamed = (name: string): string => {
      if (listing === "agents") return moves.definition(name);
      if (listing === "skills") return moves.skill(name);
      const slash = WORDED.includes(listing) ? name.indexOf("/") : -1;
      return slash < 0 ? name : `${moves.definition(name.slice(0, slash))}${name.slice(slash)}`;
    };
    // The name a file is kept under, as the sentence of one kept under a name that moved says it: a definition's own wording by its definition's.
    const keptAs = (name: string): string => (WORDED.includes(listing) ? (name.split("/")[0] ?? name) : name);
    const perLevel = await Promise.all(
      layers.map(async (layer): Promise<LevelRef[]> => {
        const path = base(layer, listing);
        if (path === undefined) return [];
        const found = await this.#find(layer, path, listing === "skills" || listing === "agents" || WORDED.includes(listing) ? 2 : 1);
        if (found === undefined) return [];
        const prefix = path === "" || path.endsWith("/") ? path : `${path}/`;
        const refs = found.hits.flatMap((hit): LevelRef[] => {
          if (hit.type !== "file" || !hit.path.startsWith(prefix)) return [];
          const rest = hit.path.slice(prefix.length);
          // An agents' folder's own files, two deep: an agent's own folder (`<name>/<file>`), or one for many agents.
          const nested = listing === "agents" ? /^([^/]+)\/([^/]+)$/.exec(rest) : null;
          if (nested !== null) {
            const folder = nested[1] ?? "";
            const name = isShared(folder) ? folder : renamed(folder);
            return hit.kind === "yours" ? [{ ref: { name: nested[2] ?? "", path: hit.path, level: layer.level }, yours: true, folder: name, written: folder }] : [];
          }
          const written = nameOf(listing, rest);
          if (written === undefined) return [];
          return [{ ref: { name: renamed(written), path: hit.path, level: layer.level }, yours: hit.kind === "yours", written }];
        });
        // At one level, where a file is kept under more than one name it bore, or under an old name beside one of the name it bears now, the one under the name it bore last is read, and each other is said.
        const rank = (written: string, now: string): number => {
          const was = keptAs(written);
          const is = keptAs(now);
          if (was === is) return 0;
          const at = (listing === "skills" ? moves.skillFormerly(is) : moves.formerly(is)).indexOf(was);
          return at < 0 ? Number.POSITIVE_INFINITY : at + 1;
        };
        const sameFile = (one: LevelRef, two: LevelRef): boolean => (one.folder ?? one.ref.name) === (two.folder ?? two.ref.name) && (one.folder === undefined ? two.folder === undefined : two.folder !== undefined && two.ref.name === one.ref.name);
        const kept = refs.filter((one) => {
          const now = one.folder ?? one.ref.name;
          if (one.written === now) return true;
          const read = refs.filter((two) => sameFile(one, two)).reduce((best, two) => (rank(two.written, now) < rank(best.written, now) ? two : best), one);
          if (read === one) return true;
          this.problems.push({ path: one.ref.path, level: layer.level, message: keptUnderOld(one.ref.path, keptAs(one.written), keptAs(now), read.ref.path) });
          return false;
        });
        if (listing !== "manifests" || MANIFEST_LEVELS.includes(layer.level)) return kept;
        for (const { ref } of kept) this.problems.push({ path: ref.path, level: ref.level, message: "A tool that runs a command or calls out (a `.json` manifest, or `mcp.json`) is read at the shipped and global levels only, so this file is not read. A tool's description (`.md`) is read here." });
        return [];
      }),
    );
    const listed: Listed = { yours: new Map(), others: new Map(), folders: new Map() };
    for (const refs of perLevel) {
      for (const { ref, yours, folder } of refs) {
        if (folder !== undefined) {
          const files = listed.folders.get(folder) ?? new Map<string, FileRef[]>();
          listed.folders.set(folder, files);
          files.set(ref.name, [...(files.get(ref.name) ?? []), ref]);
          continue;
        }
        const byName = yours ? listed.yours : listed.others;
        byName.set(ref.name, [...(byName.get(ref.name) ?? []), ref]);
      }
    }
    return listed;
  }

  /**
   * Every file of one level's folder, `depth` folders deep, as the owner's guidance is loaded: the
   * whole of it (R-183), a listing the host cut said and never taken as the whole, a refusal or a
   * failure said; undefined where nothing could be listed.
   */
  async #find(layer: Layer, path: string, depth: number): Promise<Found | undefined> {
    let found;
    try {
      // Every file in the folder (§5.2 "everything loaded", R-183): a find that names no limit stops
      // at the host's own cap, which is for an agent's search, not for loading the owner's guidance.
      found = await coalesce(treeWatchProbe(this.files) ?? this.files, `find\0${inflightScopeKey(this.files, this.scope)}\0${path}\0${depth}`, () =>
        this.files.find(this.scope, { by: "list", path, depth, limit: Number.POSITIVE_INFINITY }),
      );
    } catch (error) {
      this.problems.push({ path, level: layer.level, message: `The folder could not be listed: ${error instanceof Error ? error.message : String(error)}` });
      return undefined;
    }
    if (found.status === "refused") {
      this.problems.push({ path, level: layer.level, message: `The host refused to list this folder (${found.reason}).` });
      return undefined;
    }
    if (found.stopped !== undefined) this.problems.push({ path, level: layer.level, message: `The host stopped listing this folder ${stoppedWhy(found.stopped)}, so the files past where it stopped are not loaded.` });
    return found;
  }

  /**
   * The owner's files of the profiles' folder (`4.01-definitions.md`, section 3.2), read at the
   * user's own level alone: each `<slug>/profile.yml` and `<slug>/<folder>/config.yml`, by its
   * profile's folder (`slug`) and its path below it (`profile.yml`, `<folder>/config.yml`). None where
   * the host gives the level no profiles' folder.
   */
  async profileFiles(): Promise<{ slug: string; rest: string; path: string; level: LayerLevel }[]> {
    const layer = (await this.layers()).find((one) => one.level === "global");
    const folder = layer?.folders.profiles?.replace(/\/+$/, "");
    if (layer === undefined || folder === undefined) return [];
    const path = `${layer.mount}${folder}`;
    const found = await this.#find(layer, path, 3);
    if (found === undefined) return [];
    const prefix = `${path}/`;
    return found.hits.flatMap((hit) => {
      if (hit.type !== "file" || hit.kind !== "yours" || !hit.path.startsWith(prefix)) return [];
      const rest = hit.path.slice(prefix.length);
      const m = /^([^/]+)\/(profile\.yml|[^/]+\/config\.yml)$/.exec(rest);
      return m === null ? [] : [{ slug: m[1] ?? "", rest: m[2] ?? "", path: hit.path, level: layer.level }];
    });
  }

  /** A file's text; undefined when it is gone, or could not be read (a problem says why). */
  read(path: string): Promise<FileText | undefined> {
    let read = this.#reads.get(path);
    if (read === undefined) {
      read = this.#read(path);
      this.#reads.set(path, read);
    }
    return read;
  }

  async #read(path: string): Promise<FileText | undefined> {
    try {
      const probe = treeWatchProbe(this.files);
      probe?.track?.(this.scope, path);
      const read = await coalesce(probe ?? this.files, `read\0${inflightScopeKey(this.files, this.scope)}\0${path}`, () => this.files.read(this.scope, path));
      if (read.status === "read") return read;
      if (read.status === "refused") this.problems.push({ path, message: `The host refused to read this file (${read.reason}).` });
      return undefined;
    } catch (error) {
      this.problems.push({ path, message: `The file could not be read: ${error instanceof Error ? error.message : String(error)}` });
      return undefined;
    }
  }

  /** What the levels' config files switch off, add, add to stacks and pin (`stack.*`). */
  config(): Promise<Config> {
    this.#config ??= this.#readConfig();
    return this.#config;
  }

  async #readConfig(): Promise<Config> {
    // An agent a list or a pin names by a name that moved is the new one.
    const [layers, moves] = await Promise.all([this.layers(), this.moves()]);
    const config: Config = { off: new Set(), layered: new Set(), added: new Map(), instructions: [], pins: [] };
    const files = await Promise.all(layers.map((layer) => (layer.config === undefined ? undefined : this.read(`${layer.mount}${layer.config}`))));
    for (const file of files) {
      if (file === undefined) continue;
      const at = { path: file.path, level: file.level };
      const lines = normalized(file.text).split("\n");
      const parsed = parseYaml(lines, 1, at, "the config");
      if ("problem" in parsed) {
        this.problems.push(parsed.problem);
        continue;
      }
      if (parsed.value === null || parsed.value === undefined) continue;
      if (!isMapping(parsed.value)) {
        this.problems.push(problemAt(at, 1, "The config must be `name: value` lines, one setting to a line."));
        continue;
      }
      const stack = parsed.value[CONFIG_SECTION];
      if (stack === undefined || stack === null) continue;
      // The keys under `stack:` are found on their own lines where it is written as a block; where it is written on its own line, there.
      const block = blockOf(lines, CONFIG_SECTION, 1);
      const fieldAt = (key: string): number | undefined => (block === undefined ? undefined : (fieldLine(block.lines, key, block.firstLine) ?? block.field));
      const itemsOf = (key: string): WrittenItems => (block !== undefined && fieldLine(block.lines, key, block.firstLine) !== undefined ? new WrittenItems(block.lines, key, block.firstLine) : new WrittenItems(lines, CONFIG_SECTION, 1));
      if (!isMapping(stack)) {
        this.problems.push(problemAt(at, block?.field, "`stack` holds `off`, `layered`, `added`, `instructions` and `pins` as a mapping of keys: `stack: { off: [rules/perceptions-owed, WORLD] }`."));
        continue;
      }
      // `off:` and `"off":` are one key to YAML, which keeps the last: a file that writes both (as an older switch left it) switches off what each lists.
      const written = block === undefined ? [] : valuesOf(block.lines, CONFIG_KEYS.off);
      for (const off of written.length > 1 ? written : [stack[CONFIG_KEYS.off]]) {
        const offNames = nameList(off);
        if (offNames === undefined) this.problems.push(problemAt(at, fieldAt(CONFIG_KEYS.off), "`stack.off` is a list of the files switched off: `stack: { off: [rules/perceptions-owed, WORLD] }`."));
        else for (const name of offNames) config.off.add(movedKey(writtenKey(name, layers), moves));
      }

      const layered = nameList(stack[CONFIG_KEYS.layered]);
      if (layered === undefined) this.problems.push(problemAt(at, fieldAt(CONFIG_KEYS.layered), "`stack.layered` is a list of instruction files read at every level that has one, farther first: `stack: { layered: [AGENTS] }`."));
      else for (const name of layered) config.layered.add(writtenKey(name, layers));

      const instructions = stack[CONFIG_KEYS.instructions];
      if (instructions !== undefined && instructions !== null) {
        const written = itemsOf(CONFIG_KEYS.instructions);
        const line = written.field;
        const listOf = (entries: string[], listLine: number | undefined, agent?: string): InstructionsList => ({ ...(agent !== undefined ? { agent } : {}), entries, lines: entries.map((entry) => written.find(entry)), at, ...(listLine !== undefined ? { line: listLine } : {}) });
        if (isMapping(instructions)) {
          for (const [agent, value] of Object.entries(instructions)) {
            const agentLine = written.find(agent, true) ?? line;
            const entries = nameList(value);
            if (entries === undefined) this.problems.push(problemAt(at, agentLine, `\`stack.instructions\` gives \`${agent}\` something other than a list of files: \`${agent}: [STYLE, house/canon.md]\`.`));
            else config.instructions.push(listOf(entries, agentLine, moves.definition(agent)));
          }
        } else {
          const entries = nameList(instructions);
          if (entries === undefined) this.problems.push(problemAt(at, line, "`stack.instructions` is a list of files added to the stack of every agent that reads instruction files, `stack: { instructions: [STYLE, house/canon.md] }`, or such a list for each agent by name: `stack: { instructions: { gm: [house/rules.md] } }`."));
          else config.instructions.push(listOf(entries, line));
        }
      }

      const pins = stack[CONFIG_KEYS.pins];
      if (pins !== undefined && pins !== null) {
        const written = itemsOf(CONFIG_KEYS.pins);
        const line = written.field;
        if (!Array.isArray(pins)) this.problems.push(problemAt(at, line, "`stack.pins` is a list of files, each pinned for an agent: `stack: { pins: [{ file: persistent-workspace/plan.md, agent: keeper }] }`."));
        else {
          for (const [i, pin] of pins.entries()) {
            // A pin is written where the first of its values is; the search goes on past them all.
            let pinLine: number | undefined;
            for (const text of scalars(pin)) {
              const found = written.find(text);
              pinLine ??= found;
            }
            pinLine ??= line;
            const file = isMapping(pin) && typeof pin.file === "string" ? pin.file.trim() : "";
            const agent = isMapping(pin) && typeof pin.agent === "string" ? pin.agent.trim() : "";
            if (file === "" || agent === "") this.problems.push(problemAt(at, pinLine, `Pin ${i + 1} of \`stack.pins\` needs a \`file\` and an \`agent\`, as in \`{ file: persistent-workspace/plan.md, agent: keeper }\`, so it is left out.`));
            else config.pins.push({ file, agent: moves.definition(agent), at, ...(pinLine !== undefined ? { line: pinLine } : {}) });
          }
        }
      }

      const added = stack[CONFIG_KEYS.added];
      if (added === undefined || added === null) continue;
      const line = fieldAt(CONFIG_KEYS.added);
      if (!isMapping(added)) {
        this.problems.push(problemAt(at, line, "`stack.added` names, for each kind of turn, the instruction files added to its briefing: `swipe: [SWIPE]`."));
        continue;
      }
      for (const [situation, value] of Object.entries(added)) {
        const names = nameList(value);
        if (names === undefined) this.problems.push(problemAt(at, line, `\`stack.added\` gives \`${situation}\` something other than the names of instruction files: \`${situation}: [SWIPE]\`.`));
        else config.added.set(situation, names.map((n) => n.replace(/\.md$/, "")));
      }
    }
    return config;
  }
}
