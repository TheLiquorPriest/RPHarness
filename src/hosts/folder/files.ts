// The folder host's file port (§5, §5.1): reads and finds over the agents' view, text and bytes, and
// writes held to where each writer may write, of text or of bytes kept as given (a picture). An
// agent's write in a turn goes in the turn's journal with the file's bytes before it (as text where
// they are UTF-8, in base64 where they are not), so the lead can drop that agent's writes (§13.4) and
// a turn that leaves the path puts its notes back as they were, wherever it may write; save what RPH
// keeps in an agent's own folder under its `cache/` (a whole its line points at), written as that
// agent, which is not the turn's. A scope that names only the user sees the shipped and global levels
// alone, and writes nowhere.
//
// Built on Pi: every read, listing, write, whole replacement, removal and turn of a file's changes is
// a call of Pi's environment through the site's disk (`HostDisk`, `src/hosts/disk.ts`); the view, the
// levels and kinds, the rights, the journal and the hashes are the port's own, since Pi has none.

import { createHash, type Hash } from "node:crypto";
import { join, relative, sep } from "node:path";
import type { AgentRef, FileBytesRead, FileChange, FileHit, FileOp, FileQuery, FileRead, FilesPort, FindStopped, Found, LayerLevel, Log, Moved, OwnerWrite, Places, Range, Refused, RunScope, Scope, Unapplied, UserScope, WatchTarget, Writer, Written } from "../../contract/index";
import { type Moves, movesOf } from "../../helpers";
import { type HostDisk, sameFile } from "../disk";
import { readJson, sha256 } from "./disk";
import { carriedDoc, type JournalLine, movedDoc } from "./shape";
import type { Site } from "./site";
import type { Located, TopView, TreeLocation } from "./view";
import { folderLayers, folderPlaces, kindOf, locate, lookAgain, MOUNTS, ownFolder, refusalFor, topView, viewPath, writableFor } from "./view";
import { hostLimits } from "./config";

/** The levels every chat shares, which a scope that names only the user sees. */
const SHARED: readonly LayerLevel[] = ["shipped", "global"];

/** Whether a scope names a chat: one that names only the user, or a job of no chat, has no chat in view. */
function namesChat(scope: RunScope | UserScope): scope is Scope {
  return "chat" in scope && typeof scope.chat === "string";
}

/** The run a scope is: a chat's, a job's of no chat (its user and session), or none for a scope that names only the user. */
function runOf(scope: RunScope | UserScope): RunScope | undefined {
  if (namesChat(scope)) return scope;
  return "session" in scope && typeof scope.session === "string" ? { user: scope.user, session: scope.session } : undefined;
}

/** Where RPH keeps in an agent's own folder what its lines point at (the wholes of what it was handed past the door): not the turn's (`FilesPort.write`). */
const OWN_KEPT = "cache/";

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true });

/** Bytes as UTF-8 text, a byte-order mark kept and what is no UTF-8 read as U+FFFD, as Node reads a file. */
function textOf(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

/** Bytes as the text they are, where they are UTF-8; undefined where they are not. */
function utf8Of(bytes: Uint8Array): string | undefined {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

/** The journal of agents' writes in a turn. */
export function journalPath(site: Site, chat: string, turn: string): string {
  return join(site.turnRecords(chat, turn), "writes.jsonl");
}

/** The part of a text a range covers, as whole lines with their breaks, and the lines it covers. A final line break ends the last line and does not start another. */
export function cut(text: string, range: Range | undefined): { text: string; start: number; end: number; lines: number } {
  const starts: number[] = text.length === 0 ? [] : [0];
  for (let i = text.indexOf("\n"); i !== -1 && i + 1 < text.length; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const lines = starts.length;
  const start = range?.start ?? 1;
  if (!Number.isInteger(start) || start < 1) throw new RangeError(`A range starts at line 1 or later, not ${start}.`);
  if (range?.end !== undefined && !Number.isInteger(range.end)) throw new RangeError(`A range ends at a whole line, not ${range.end}.`);
  const end = Math.min(range?.end ?? lines, lines);
  if (end < start) return { text: "", start, end: start - 1, lines };
  const from = starts[start - 1] ?? text.length;
  const to = end < lines ? (starts[end] ?? text.length) : text.length;
  return { text: text.slice(from, to), start, end, lines };
}

/** The order of the view's paths: a folder sorts as its name with "/" after it, so a walk in this order meets paths in the order of their whole text. */
function byPath(a: { name: string; folder: boolean }, b: { name: string; folder: boolean }): number {
  const ka = a.folder && !a.name.endsWith("/") ? `${a.name}/` : a.name;
  const kb = b.folder && !b.name.endsWith("/") ? `${b.name}/` : b.name;
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

interface Walked {
  rest: string[];
  folder: boolean;
  disk: string;
  /** A file's size in bytes, as its listing gave it. */
  bytes: number;
}

/** Everything below a folder, `depth` folders deep, in the order of their paths: no links, nothing but files and folders, and at a level's top only what `top` says is part of the view. */
async function* walk(d: HostDisk, level: LayerLevel, rest: readonly string[], disk: string, depth: number, top: TopView): AsyncGenerator<Walked> {
  const found = await d.list(disk);
  if (found === undefined) return;
  const entries: { name: string; folder: boolean; bytes: number }[] = [];
  for (const e of found) {
    if (e.kind === "symlink") continue;
    if (rest.length === 0 && !(await top(e.name))) continue;
    entries.push({ name: e.name, folder: e.kind === "directory", bytes: e.size });
  }
  entries.sort(byPath);
  for (const e of entries) {
    const below = [...rest, e.name];
    const at = join(disk, e.name);
    yield { rest: below, folder: e.folder, disk: at, bytes: e.bytes };
    if (e.folder && depth > 1) yield* walk(d, level, below, at, depth - 1, top);
  }
}

/** The files at or below a found path, in the order of their paths. */
async function* filesAt(d: HostDisk, at: Located, top: TopView): AsyncGenerator<Walked> {
  if (at.is === "file") {
    yield { rest: at.rest, folder: false, disk: at.disk, bytes: at.size ?? 0 };
    return;
  }
  for await (const e of walk(d, at.level, at.rest, at.disk, Number.POSITIVE_INFINITY, top)) if (!e.folder) yield e;
}

/**
 * A file's bytes, read only where they are of the file the look at its path found: the file opened is compared with
 * it by its identity on the disk, so that a link swapped in after the look (at the file, or at a folder of its path)
 * is not read through. `other` where it is not that file.
 */
async function bytesOf(d: HostDisk, at: Located): Promise<Uint8Array | "other" | undefined> {
  const read = await d.opened(at.disk);
  if (read === undefined || read === "other") return read;
  return at.info === undefined || sameFile(at.info, read.info) ? read.data : "other";
}

/** A file's path below the folder a find looked under; a file found itself is its own name. */
function below(at: Located, rest: readonly string[]): string {
  return at.is === "file" ? (rest.at(-1) ?? "") : rest.slice(at.rest.length).join("/");
}

function fileHit(level: LayerLevel, rest: string[], bytes: number): FileHit {
  return { path: viewPath(level, rest), type: "file", level, kind: kindOf(level, rest), bytes };
}

/** How often `old` appears in `text`, without overlaps. */
function occurrences(text: string, old: string): number {
  let n = 0;
  for (let i = text.indexOf(old); i !== -1; i = text.indexOf(old, i + old.length)) n++;
  return n;
}

/**
 * A file's SHA-256 as the host last left it, kept running with its size and time on disk, so a line
 * appended to a session file or a transcript (as RPE appends them) is hashed without reading the
 * file again. A file something else changed since reads once, and runs on from there.
 */
interface Running {
  hash: Hash;
  size: number;
  modified: number;
}

/** The running hashes of the files this host wrote, by their place on disk. */
type RunningHashes = Map<string, Running>;

/** Keeps a file's running hash as a change left it. */
async function keepRunning(d: HostDisk, running: RunningHashes, disk: string, hash: Hash): Promise<void> {
  const info = await d.info(disk);
  if (info === undefined) running.delete(disk);
  else running.set(disk, { hash, size: info.size, modified: info.mtimeMs });
}

/** Appends to a file that is there by its running hash, reading it only when something else changed it since. */
async function appendRunning(d: HostDisk, at: Located, text: string, running: RunningHashes): Promise<Written> {
  let kept = running.get(at.disk);
  if (kept === undefined || kept.size !== at.size || kept.modified !== at.modified) {
    const data = (await d.bytes(at.disk)) ?? new Uint8Array();
    kept = { hash: createHash("sha256").update(data), size: data.byteLength, modified: at.modified ?? 0 };
  }
  const before = kept.hash.copy().digest("hex");
  const next = kept.hash.copy().update(text, "utf8");
  await d.append(at.disk, text);
  await keepRunning(d, running, at.disk, next);
  return { status: "written", path: at.path, kind: at.kind, op: "append", bytes: kept.size + Buffer.byteLength(text, "utf8"), hash: next.copy().digest("hex"), before };
}

/**
 * Applies a change to a file the writer may write, and gives the result with the file's bytes before
 * it (null: none). An append whose old text nobody keeps (`keepOld` false: no turn's journal takes
 * it) runs on the file's running hash instead of reading it, and gives no old bytes. A text change
 * reads the file as UTF-8; a write of bytes keeps them exactly as given.
 */
async function apply(d: HostDisk, at: Located, op: FileOp, running: RunningHashes, keepOld: boolean): Promise<{ result: Written | Unapplied; old: Uint8Array | null }> {
  if (at.is === "folder") return { result: { status: "unapplied", path: at.path, reason: "folder" }, old: null };
  if (op.op === "append" && at.is === "file" && !keepOld) return { result: await appendRunning(d, at, op.text, running), old: null };
  const old = at.is === "file" ? ((await d.bytes(at.disk)) ?? null) : null;
  let after: string | Uint8Array | null;
  switch (op.op) {
    case "write":
      after = op.text;
      break;
    case "bytes":
      after = op.data;
      break;
    case "append":
      after = (old === null ? "" : textOf(old)) + op.text;
      break;
    case "edit": {
      const text = old === null ? null : textOf(old);
      if (text === null) return { result: { status: "unapplied", path: at.path, reason: "missing" }, old };
      const matches = op.old === "" ? 0 : occurrences(text, op.old);
      if (matches === 0) return { result: { status: "unapplied", path: at.path, reason: "no-match" }, old };
      if (matches > 1 && op.all !== true) return { result: { status: "unapplied", path: at.path, reason: "several", matches }, old };
      after = op.all === true ? text.split(op.old).join(op.new) : text.replace(op.old, () => op.new);
      break;
    }
    case "delete":
      if (old === null) return { result: { status: "unapplied", path: at.path, reason: "missing" }, old };
      after = null;
      break;
  }
  if (after === null) await d.remove(at.disk);
  else if (op.op === "append" && old !== null) await d.append(at.disk, op.text);
  else await d.replace(at.disk, after);
  const hash = after === null ? undefined : typeof after === "string" ? createHash("sha256").update(after, "utf8") : createHash("sha256").update(after);
  if (hash === undefined) running.delete(at.disk);
  else await keepRunning(d, running, at.disk, hash);
  const result: Written = {
    status: "written",
    path: at.path,
    kind: at.kind,
    op: op.op,
    bytes: after === null ? 0 : typeof after === "string" ? Buffer.byteLength(after, "utf8") : after.byteLength,
    hash: hash === undefined ? null : hash.copy().digest("hex"),
    before: old === null ? null : sha256(old),
  };
  return { result, old };
}

/** The table of names that moved as the folder host last read it from `host/moved.json`, and the file's size and time when it did. */
interface MovedKept {
  size: number;
  modified: number;
  table: Moved;
  moves: Moves;
}

/** No name moved: the table where there is no `host/moved.json`, or none that can be read as one. */
const NO_TABLE: Pick<MovedKept, "table" | "moves"> = { table: {}, moves: movesOf(undefined) };

/** The file port, on the site's disk: each file's changes take their turns (`HostDisk.one`), shared with whatever else changes the tree's files (dropping an agent's writes), so two changes to one file both land. `log`: where a host file of its own it cannot read is said. */
export function folderFiles(site: Site, log: Log): FilesPort {
  const d = site.disk;
  const running: RunningHashes = new Map();
  const movedFile = join(site.host, "moved.json");
  let movedKept: MovedKept | undefined;
  /** The words of the last failure to read the table that the log said, so that each is said once. */
  let movedSaid: string | undefined;
  const carriedFile = join(site.host, "carried.json");
  /** The words of the last failure to read `host/carried.json` that the log said, so that each is said once. */
  let carriedSaid: string | undefined;
  /** Where a scope's levels are on disk: its chat's, or, with no chat in view, the tree's folder alone. */
  async function locationOf(scope: RunScope | UserScope): Promise<TreeLocation> {
    if (namesChat(scope)) return site.location(scope);
    const run = runOf(scope);
    if (run === undefined) site.serves(scope);
    else site.check(run);
    return run === undefined ? { files: site.files } : { files: site.files, jobs: sha256(scope.user) };
  }

  /** A failure to read `host/moved.json` as the table, said in the log once. */
  function cannotRead(error: unknown): void {
    const words = error instanceof Error ? error.message : String(error);
    if (words === movedSaid) return;
    movedSaid = words;
    log.warn(words, { file: movedFile });
  }

  /**
   * The names that moved, as `host/moved.json` gives them, read again only when the file's size or
   * time changed since it was read, so a change while the host runs is seen at the next ask: none
   * where there is no such file, and none where it cannot be read as the table, which the log says.
   */
  async function movedNow(): Promise<Pick<MovedKept, "table" | "moves">> {
    let info;
    try {
      info = await d.info(movedFile);
    } catch (error) {
      movedKept = undefined;
      cannotRead(error);
      return NO_TABLE;
    }
    if (info === undefined) {
      movedKept = undefined;
      return NO_TABLE;
    }
    if (movedKept !== undefined && movedKept.size === info.size && movedKept.modified === info.mtimeMs) return movedKept;
    let table: Moved = {};
    try {
      const value = await readJson(d, movedFile);
      table = value === undefined ? {} : movedDoc(movedFile, value);
      movedSaid = undefined;
    } catch (error) {
      cannotRead(error);
    }
    movedKept = { size: info.size, modified: info.mtimeMs, table, moves: movesOf(table) };
    return movedKept;
  }

  /**
   * A run's places, with an agent's own: where its definition is the end of names that moved, and no
   * folder stands under its name, the folder kept under the name it bore last of those where one
   * stands, so that what the agent kept there is still its own.
   */
  async function placesFor(run: RunScope, agent: Pick<AgentRef, "definition"> | undefined): Promise<Places> {
    const places = folderPlaces(run, agent);
    if (places.own === undefined || agent === undefined || !namesChat(run)) return places;
    const formerly = (await movedNow()).moves.formerly(agent.definition);
    if (formerly.length === 0) return places;
    const loc = await site.location(run);
    const stands = async (folder: string): Promise<boolean> => {
      const found = await locate(d, loc, folder);
      return found.ok && found.at.is === "folder";
    };
    if (await stands(places.own)) return places;
    for (const old of formerly) {
      const kept = ownFolder(old);
      if (kept !== undefined && (await stands(kept))) return { ...places, own: kept, writable: places.writable.map((one) => (one === places.own ? kept : one)) };
    }
    return places;
  }

  async function refusal(scope: RunScope | UserScope, path: string, reason: Refused["reason"], writer: Writer | OwnerWrite | undefined): Promise<Refused> {
    const run = runOf(scope);
    if (run === undefined || writer === "owner") return { status: "refused", path, reason, writable: [] };
    const places = await placesFor(run, writer === undefined || writer === "harness" ? undefined : writer);
    return { status: "refused", path, reason, writable: writer === undefined ? places.writable : writableFor(places, writer) };
  }

  async function find(scope: Scope | UserScope, query: FileQuery): Promise<Found | Refused> {
    const loc = await locationOf(scope);
    const lookup = await locate(d, loc, query.path ?? "");
    if (!lookup.ok) return refusal(scope, lookup.path, lookup.reason, undefined);
    const at = lookup.at;
    const limits = await hostLimits(site);
    const limit = query.limit ?? limits.findLimit;
    const hits: FileHit[] = [];
    if (at.is === "none" || limit <= 0) return { status: "found", hits };
    const top = await topView(d, loc, at.level);
    // One hit past the limit is looked for, so that a find stopped at its limit knows that more were there and says so.
    const room = limit + 1;
    const found = (all: FileHit[], stopped: FindStopped = {}): Found => {
      const more = all.length > limit;
      const why: FindStopped = { ...stopped, ...(more ? { limit: { max: limit } } : {}) };
      return { status: "found", hits: more ? all.slice(0, limit) : all, ...(Object.keys(why).length > 0 ? { stopped: why } : {}) };
    };

    if (query.by === "list") {
      if (at.is === "file") return found([fileHit(at.level, at.rest, at.size ?? 0)]);
      for await (const e of walk(d, at.level, at.rest, at.disk, query.depth ?? limits.listDepth, top)) {
        if (hits.length >= room) break;
        if (query.after && viewPath(at.level, e.rest) + (e.folder ? "/" : "") <= query.after) continue;
        hits.push(e.folder ? { path: viewPath(at.level, e.rest), type: "folder", level: at.level, kind: kindOf(at.level, e.rest) } : fileHit(at.level, e.rest, e.bytes));
      }
      // The root shows where the other levels are mounted; listing a mount shows what is in it.
      if (at.level === "chat" && at.rest.length === 0) {
        for (const level of ["shipped", "global", "character"] as const) hits.push({ path: MOUNTS[level], type: "folder", level, kind: "yours" });
        hits.sort((a, b) => byPath({ name: a.path, folder: a.type === "folder" }, { name: b.path, folder: b.type === "folder" }));
      }
      return found(hits);
    }

    if (query.by === "glob") {
      const glob = new Bun.Glob(query.pattern);
      for await (const f of filesAt(d, at, top)) {
        if (hits.length >= room) break;
        if (glob.match(below(at, f.rest))) hits.push(fileHit(at.level, f.rest, f.bytes));
      }
      return found(hits);
    }

    const pattern = new RegExp(query.literal === true ? query.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : query.pattern, query.ignoreCase === true ? "i" : "");
    const only = query.glob === undefined ? undefined : new Bun.Glob(query.glob);
    /** The files over the grep's size that it passed over, and the hits whose line it cut. */
    let large = 0;
    const cutLines = new Set<FileHit>();
    for await (const f of filesAt(d, at, top)) {
      if (hits.length >= room) break;
      if (only !== undefined && !only.match(below(at, f.rest))) continue;
      if (f.bytes > limits.grepBytes) {
        large += 1;
        continue;
      }
      // Read, then looked at again from the level's folder with no link followed: a file reached through a folder swapped for a link since the walk listed it is another file than the one that path names, and is passed over.
      const read = await d.opened(f.disk);
      if (read === undefined || read === "other") continue;
      const now = await lookAgain(d, loc, at.level, f.rest);
      if (now.is !== "file" || !sameFile(now.info, read.info)) continue;
      const data = read.data;
      if (data.includes(0)) continue;
      const bytes = data.byteLength;
      const lines = textOf(data).split("\n");
      if (lines.at(-1) === "") lines.pop();
      for (const [i, line] of lines.entries()) {
        if (hits.length >= room) break;
        if (!pattern.test(line)) continue;
        const hit: FileHit = { path: viewPath(at.level, f.rest), type: "file", level: at.level, kind: kindOf(at.level, f.rest), bytes, line: i + 1, text: line.slice(0, limits.grepLine) };
        hits.push(hit);
        if (line.length > limits.grepLine) cutLines.add(hit);
      }
    }
    const cut = hits.slice(0, limit).filter((hit) => cutLines.has(hit)).length;
    return found(hits, { ...(large > 0 ? { large: { files: large, bytes: limits.grepBytes } } : {}), ...(cut > 0 ? { cut: { lines: cut, chars: limits.grepLine } } : {}) });
  }

  /**
   * Pi's watch over targets of the view, each target found as a read finds it (refused where a read
   * is), and its reports told back as view paths: a path below a target by its target's path and the
   * names below it; at a level's top, only a name the view holds there (`topView`), or held there
   * when it was last seen and now gone. Reports are told in the order they came.
   */
  async function watch(scope: Scope | UserScope, targets: readonly WatchTarget[], onChange: (change: FileChange) => void) {
    const loc = await locationOf(scope);
    const mapped: { level: LayerLevel; rest: string[]; disk: string; recursive: boolean; exclude?: WatchTarget["exclude"]; top?: { view: TopView; seen: Set<string> } }[] = [];
    for (const target of targets) {
      const lookup = await locate(d, loc, target.path);
      if (!lookup.ok) return refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      const top = at.rest.length === 0 ? await topView(d, loc, at.level) : undefined;
      // What a level's top holds in the view as the watch begins, so that a name gone from it later is told only where the view held it.
      const seen = new Set<string>();
      if (top !== undefined) for (const entry of (await d.list(at.disk)) ?? []) if (entry.kind !== "symlink" && (await top(entry.name))) seen.add(entry.name);
      mapped.push({ level: at.level, rest: at.rest, disk: at.disk, recursive: target.recursive === true, ...(target.exclude !== undefined ? { exclude: target.exclude } : {}), ...(top !== undefined ? { top: { view: top, seen } } : {}) });
    }
    /** A reported path of the disk as the view's path; none where the view does not hold it. */
    const viewOf = async (path: string): Promise<string | undefined> => {
      const target = mapped.filter((m) => path === m.disk || path.startsWith(`${m.disk}${sep}`)).sort((a, b) => b.disk.length - a.disk.length)[0];
      if (target === undefined) return undefined;
      const below = path === target.disk ? [] : relative(target.disk, path).split(sep);
      const name = below[0];
      if (target.top !== undefined && name !== undefined) {
        const now = await d.info(join(target.disk, name));
        if (now === undefined) {
          if (!target.top.seen.delete(name)) return undefined;
        } else if (now.kind !== "symlink" && (await target.top.view(name))) target.top.seen.add(name);
        else return undefined;
      }
      return viewPath(target.level, [...target.rest, ...below]);
    };
    let told = Promise.resolve();
    return d.watch(
      mapped.map((m) => ({ path: m.disk, recursive: m.recursive, ...(m.exclude !== undefined ? { exclude: m.exclude } : {}) })),
      (change) => {
        told = told.then(async () => {
          if (change.kind !== "paths") return onChange(change);
          const paths = [...new Set((await Promise.all(change.paths.map(viewOf))).filter((p): p is string => p !== undefined))].sort();
          if (paths.length > 0) onChange({ kind: "paths", paths });
        }).catch(() => onChange({ kind: "overflow" }));
      },
    );
  }

  return {
    async layers(scope) {
      if (!namesChat(scope)) {
        site.serves(scope);
        return folderLayers().filter((layer) => SHARED.includes(layer.level));
      }
      site.check(scope);
      return folderLayers();
    },

    async places(scope, agent) {
      site.check(scope);
      return placesFor(scope, agent);
    },

    async moved(scope) {
      site.serves(scope);
      return (await movedNow()).table;
    },

    /** The keys carried into the agents' files, as `host/carried.json` gives them, read at each ask: none where there is no such file, and none where it cannot be read as the record, which the log says once. */
    async carried(scope) {
      site.serves(scope);
      try {
        const value = await readJson(d, carriedFile);
        carriedSaid = undefined;
        return value === undefined ? [] : carriedDoc(carriedFile, value);
      } catch (error) {
        const words = error instanceof Error ? error.message : String(error);
        if (words !== carriedSaid) log.warn(words, { file: carriedFile });
        carriedSaid = words;
        return [];
      }
    },

    async read(scope, path, range): Promise<FileRead> {
      const lookup = await locate(d, await locationOf(scope), path);
      if (!lookup.ok) return refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.is === "none") return { status: "missing", path: at.path };
      if (at.is === "folder") return { status: "missing", path: at.path, folder: true };
      // Its time as it was found; its bytes as they are read, of the file found.
      const data = await bytesOf(d, at);
      if (data === undefined) return { status: "missing", path: at.path };
      if (data === "other") return refusal(scope, at.path, "link", undefined);
      const part = cut(textOf(data), range);
      return { status: "read", path: at.path, level: at.level, kind: at.kind, text: part.text, start: part.start, end: part.end, lines: part.lines, bytes: data.byteLength, hash: sha256(data), modified: at.modified ?? 0 };
    },

    async readBytes(scope, path, span): Promise<FileBytesRead> {
      const lookup = await locate(d, await locationOf(scope), path);
      if (!lookup.ok) return refusal(scope, lookup.path, lookup.reason, undefined);
      const at = lookup.at;
      if (at.is === "none") return { status: "missing", path: at.path };
      if (at.is === "folder") return { status: "missing", path: at.path, folder: true };
      const data = await bytesOf(d, at);
      if (data === undefined) return { status: "missing", path: at.path };
      if (data === "other") return refusal(scope, at.path, "link", undefined);
      const part = span === undefined ? data : data.subarray(span.offset, span.offset + span.length);
      return { status: "bytes", path: at.path, level: at.level, kind: at.kind, data: new Uint8Array(part), size: data.byteLength, hash: sha256(data), modified: at.modified ?? 0 };
    },

    find,

    watch,

    write(scope, path, op, by) {
      // The write takes its place as it is asked, before its file is found, so the writes of one file run in the order asked; an agent's turn's journal takes its turn in the same place.
      return d.inOrder(async (place) => {
        const loc = await locationOf(scope);
        const lookup = await locate(d, loc, path);
        if (!lookup.ok) return refusal(scope, lookup.path, lookup.reason, by);
        // The owner's own press writes the global level's config file, and, with a chat in view, the chat's; nothing else.
        if (by === "owner") {
          const configs = folderLayers().flatMap((layer) => (layer.config !== undefined && (layer.level === "global" || (layer.level === "chat" && namesChat(scope))) ? [`${layer.mount}${layer.config}`] : []));
          if (!configs.includes(lookup.at.path)) return refusal(scope, lookup.at.path, lookup.at.level === "chat" ? "yours" : "mounted", by);
          return place.one(lookup.at.disk, async () => {
            const again = await locate(d, loc, path);
            if (!again.ok) return refusal(scope, again.path, again.reason, by);
            return (await apply(d, again.at, op, running, false)).result;
          });
        }
        // With no chat in view, what is found is a level every chat shares, no one's to write through the port; save a job's own notes and session folder.
        const run = runOf(scope);
        if (run === undefined || (run.chat === undefined && lookup.at.level !== "chat")) return refusal(scope, lookup.at.path, "mounted", by);
        const places = await placesFor(run, by === "harness" ? undefined : by);
        const reason = refusalFor(lookup.at, writableFor(places, by));
        if (reason !== undefined) return refusal(scope, lookup.at.path, reason, by);
        const journal = by !== "harness" && run.turn !== undefined ? journalPath(site, run.chat, run.turn) : undefined;
        const [file, journalTurn] = await place.turns(journal === undefined ? [lookup.at.disk] : [lookup.at.disk, journal]);
        return file!.run(async () => {
          // Found again in this file's turn, so a write that waited sees what the one before it left.
          const again = await locate(d, loc, path);
          if (!again.ok) return refusal(scope, again.path, again.reason, by);
          // An agent's write in a turn keeps the file's old text in the turn's journal; any other append runs on the file's running hash. What RPH keeps in the agent's own folder under its `cache/`, written as that agent, is not the turn's: a drop or a swipe never takes away a whole a line points at.
          const journaled = journal !== undefined && !(places.own !== undefined && again.at.path.startsWith(`${places.own}${OWN_KEPT}`));
          const { result, old } = await apply(d, again.at, op, running, journaled);
          if (result.status === "written" && journaled && journalTurn !== undefined && typeof by === "object") {
            // The bytes before, as text where they are UTF-8 and in base64 where they are not, so that putting them back gives them as they were.
            const text = old === null ? null : utf8Of(old);
            const line: JournalLine = old === null || text !== undefined ? { agent: by, path: result.path, before: text ?? null, after: result.hash } : { agent: by, path: result.path, before: Buffer.from(old).toString("base64"), base64: true, after: result.hash };
            await journalTurn.run(() => d.append(journal, `${JSON.stringify(line)}\n`));
          }
          return result;
        });
      });
    },
  };
}
