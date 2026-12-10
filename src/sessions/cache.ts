// The session's cache (§11, §5's `sessions/<session-id>/cache/`, R-111, task 4.90): what stays
// valid across a scene's turns, kept at hand so it is not rebuilt or read again each turn. RPH
// keeps the scratch files a session carries (`sessions.carried`: the scene sheet), the lore entries
// that activated for a turn's prompt and those an agent read in full (series 1.2's plan, its
// section 6.2), and the scene's prompt map; the host keeps its own files beside them (RPE: each
// on-stage character's base view, the map's drawn layer, the scene's activated lore). Agents read
// the folder and write nothing there (§5.1). Each version RPH keeps is a file of its own, named by
// what it is and its text's hash, written once, and the conversation's line-scoped Pi document
// `rph.cache` (`fork: "asOf"`) names it as the work of the turn that kept it: so a swipe, a
// regenerate, or a branch inherits the cache as it stood at the fork entry with no tree walk.
import { createHash } from "node:crypto";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { FilesPort, JsonObject, Log, Places, Scope } from "../contract";
import { readConversationCache, writeConversationCache } from "../durable/session-record";
import type { Seat } from "../durable/seat";
import type { CachedEntry, SessionLog } from "./file";

/** The cache's folder in a session's (§5). */
export const CACHE = "cache/";

/** The key a lore entry read in full is kept under. */
export function loreKey(id: string): string {
  return `lore/${id}`;
}

/** The key the scene's prompt map is kept under. */
export const PROMPT_MAP_KEY = "prompt-map";

/** The key the families whose guide a tool search gave the session's lead are kept under, as a JSON list. */
export const GUIDES_KEY = "guides-given";

/** Legacy reader: what stood in the cache on a `.jsonl` `SessionLog` path ending at `to` (used to seed `rph.cache` when continuing a Build 4 `.jsonl` session). */
export function standing(log: SessionLog, to: string | null): Map<string, CachedEntry> {
  const out = new Map<string, CachedEntry>();
  for (const entry of log.path(to)) if (entry.type === "cached" && !log.left(entry.turn)) out.set(entry.key, entry);
  return out;
}

/** A version's file name: what it is, then its text's hash, keeping the key's own ending (`scratch-scene-<hash>.md`). */
function nameOf(key: string, text: string): string {
  const base = key.replaceAll("/", "-");
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 16);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? `${base.slice(0, dot)}-${hash}${base.slice(dot)}` : `${base}-${hash}.md`;
}

export interface CacheDeps {
  files: FilesPort;
  /** The session's scope. */
  scope: Scope;
  places: Places;
  log: Log;
}

/** Pi conversation cache target for `keepCached`: the turn's conversation, seat, owned filenames set, id/clock generators. */
export interface PiCacheTarget {
  seat: Seat;
  conversationId: ConversationId;
  session: string;
  ownedFiles: Set<string>;
  ids(): string;
  now(): number;
}

/**
 * The name of the file in a session's cache folder that keeps a lore entry's text, `text` as an
 * agent that plays no character reads it (`LorePort.read`).
 */
export function keptLoreFile(id: string, text: string): string {
  return nameOf(loreKey(id), text);
}

/**
 * Keeps `text` under `key` as the work of `turn` in `rph.cache` (`CACHE_DOC`, `fork: "asOf"`),
 * unless the same text and `meta` stand there already: writes its file to `cache/` unless already
 * written before, and records the entry in `rph.cache`.
 */
export async function keepCached(target: PiCacheTarget, d: CacheDeps, turn: string, key: string, text: string, meta?: JsonObject): Promise<CachedEntry | undefined> {
  const name = nameOf(key, text);
  const standingMap = await readConversationCache(target.seat, target.conversationId);
  const now = standingMap.get(key);
  if (now?.file === name && JSON.stringify(now.meta ?? {}) === JSON.stringify(meta ?? {})) return now;
  if (!target.ownedFiles.has(name)) {
    const written = await d.files.write(d.scope, `${d.places.session}${CACHE}${name}`, { op: "write", text }, "harness");
    if (written.status !== "written") {
      d.log.warn("What the session's cache keeps could not be written; the scene goes on without it.", { session: d.scope.session, key, status: written.status });
      return undefined;
    }
    target.ownedFiles.add(name);
  }
  const entry: CachedEntry = {
    type: "cached",
    id: target.ids(),
    parent: null,
    at: target.now(),
    turn,
    key,
    file: name,
    ...(meta !== undefined ? { meta } : {}),
  };
  await writeConversationCache(target.seat, target.conversationId, target.session, entry);
  return entry;
}

/** The text a cache entry names, as its file holds it; undefined where it cannot be read. */
export async function readCached(d: CacheDeps, entry: CachedEntry): Promise<string | undefined> {
  const read = await d.files.read(d.scope, `${d.places.session}${CACHE}${entry.file}`);
  if (read.status === "read") return read.text;
  d.log.warn("A file the session's cache names could not be read; it is passed over.", { session: d.scope.session, key: entry.key, file: entry.file, status: read.status });
  return undefined;
}

/** Every file of the cache folder, by its path, with its size in bytes where the host gives one. */
export async function cacheFiles(d: CacheDeps): Promise<Map<string, number | undefined>> {
  const found = await d.files.find(d.scope, { by: "glob", pattern: "**/*", path: `${d.places.session}${CACHE}`, limit: Number.MAX_SAFE_INTEGER });
  if (found.status === "refused") return new Map();
  return new Map(found.hits.flatMap((hit) => (hit.type === "file" ? [[hit.path, hit.bytes] as const] : [])));
}

/** Every file of the cache folder (`cacheFiles`) that RPH did not keep: the host's own, by its path. */
export function hostCached(files: ReadonlyMap<string, unknown>, d: Pick<CacheDeps, "places">, ownedFiles: ReadonlySet<string>): string[] {
  const folder = `${d.places.session}${CACHE}`;
  return [...files.keys()].filter((path) => {
    if (!path.startsWith(folder)) return true;
    return !ownedFiles.has(path.slice(folder.length));
  });
}

/** Copies a session's cache folder into a branch's, the host's files with RPH's, each as it stands (§10.10). */
export async function copyCache(files: FilesPort, from: { scope: Scope; places: Places }, to: { scope: Scope; places: Places }, log: Log): Promise<void> {
  const folder = `${from.places.session}${CACHE}`;
  const found = await files.find(from.scope, { by: "glob", pattern: "**/*", path: folder, limit: Number.MAX_SAFE_INTEGER });
  if (found.status === "refused") return;
  for (const hit of found.hits) {
    if (hit.type !== "file") continue;
    const read = await files.read(from.scope, hit.path);
    if (read.status !== "read") continue;
    const written = await files.write(to.scope, `${to.places.session}${CACHE}${hit.path.slice(folder.length)}`, { op: "write", text: read.text }, "harness");
    if (written.status !== "written") log.warn("A file of the session's cache could not be copied to its branch.", { from: from.scope.session, to: to.scope.session, path: hit.path, status: written.status });
  }
}
