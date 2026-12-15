// What a host's ports do on the disk, each step a call of Pi's environment (Pi Durable's `ExecutionEnv`): the
// environment of this machine as the harness makes it (`machineEnv`: Pi's `NodeExecutionEnv`), and the few operations a
// file port needs that Pi gives as parts and not as one call (`hostDisk`). On another machine a host passes another
// environment of Pi's and nothing else changes. Exported for hosts (`rp-harness/helpers`), so that the folder host's
// ports and RPE's stand on the same thing.
//
// Built on Pi: every read, write, listing, flush, rename and watch is Pi's. The harness's own are only compositions Pi
// has no one call for, each Pi's own pattern: a whole file replaced so that a reader meets the old or the new and never
// half (a file written beside it, flushed, renamed over it, its folder flushed, as Pi's JSONL storage replaces one); a
// path walked from a root with no link followed (Pi's `fileInfo` at each part). A folder's identity is Pi's own
// (`FileInfo.dev` and `ino`), and its canonical path only where an environment cannot tell its identity. One change of a file at a time is Pi's own queue
// (`withFileMutationQueue`), the one its `write` and `edit` tools take turns in.
//
// The harness's own, beside Pi's queue: the order changes are asked in (`Place`). Pi's queue runs the calls on one file
// in the order their keys resolve (each a `realpath` on the disk), not the order they were made, and a door of a host
// finds its file first (a user's folder, a chat's, a path through a view), which takes its own time; either lets a
// change asked later run first. A place is taken in the order of asking, before anything is awaited, and a file's
// turn is taken in the order of places; Pi's queue then runs each change in its turn.

import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv, FileChange, FileError, FileInfo, FileWatcher, Result, WatchTarget } from "@earendil-works/pi-durable/env";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv, type NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
import { withFileMutationQueue } from "@earendil-works/pi-durable/tools";

export type { ExecutionEnv, FileChange, FileInfo, FileSystem, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";
export type { NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
export { FileError } from "@earendil-works/pi-durable/env";

/** Pi's environment on this machine. On macOS, opening and closing native watches can block the calling thread in FSEvents. */
export function machineEnv(options: { cwd?: string; watch?: NodeWatchOptions } = {}): ExecutionEnv {
  const watch: NodeWatchOptions | undefined = process.platform === "darwin" && options.watch?.mode === undefined ? { ...options.watch, mode: "polling" } : options.watch;
  return new NodeExecutionEnv({ cwd: options.cwd ?? process.cwd(), watch });
}

/** Whether two looks at a file found the same file on its disk (Pi's `FileInfo.dev` and `ino`); an environment that cannot tell a file's identity cannot tell them apart. */
export function sameFile(a: FileInfo, b: FileInfo): boolean {
  return a.dev === undefined || a.ino === undefined || b.dev === undefined || b.ino === undefined || (a.dev === b.dev && a.ino === b.ino);
}

/** What a path is, found from a root with no link followed: a file (with what was found of it), a folder, nothing, or a link at one of its parts. */
export type Looked = { is: "file"; info: FileInfo } | { is: "folder" | "none" | "link" };

export interface HostDiskOptions {
  /** Flush a folder after a file is replaced in it, so that the rename survives a power loss. */
  flushFolders: boolean;
}

/** A file's turn among its changes, taken in a place: its change runs after every change of the file whose place came before, whatever spelling of its path each named. Run once. */
export interface Turn {
  run<T>(change: () => Promise<T>): Promise<T>;
}

/** A place in the order a host's files are changed, taken as a change is asked and before anything is awaited: the changes it takes turns for come after every change asked before it, and before every change asked after it. */
export interface Place {
  /** This place's turn in each file's changes (a file named twice is one turn), and the place left: until then no later place takes a turn. A file's turn not run is given up when the place's door ends (`HostDisk.inOrder`). */
  turns(paths: readonly string[]): Promise<Turn[]>;
  /** One file's change in this place: its turn, and its change run in it. */
  one<T>(path: string, change: () => Promise<T>): Promise<T>;
}

/**
 * A host's work on the disk. Every path is absolute. A failure throws Pi's `FileError` with the system's own words
 * and its error as `cause`; nothing is swallowed, and nothing is written but at the path given and, for a whole
 * replacement, a file beside it that is gone when the call ends.
 */
export interface HostDisk {
  readonly env: ExecutionEnv;
  /** What `parts` below `root` is, each part that exists looked at itself (never through a link); `root` itself is not looked at. */
  look(root: string, parts: readonly string[]): Promise<Looked>;
  /** A folder's identity on its disk (its device and number, Pi's `FileInfo.dev` and `ino`; its canonical path where the environment cannot tell them), not following a link; none where nothing is there or it is no folder. */
  folderIdentity(path: string): Promise<string | undefined>;
  /** What is at a path, not following a link; none where nothing is there. */
  info(path: string): Promise<FileInfo | undefined>;
  /** A file's bytes, whole; none where nothing is there. Its size and time are `look`'s or `info`'s. */
  bytes(path: string): Promise<Uint8Array | undefined>;
  /** A file's bytes, whole, read from the file opened at the path (a link as its last part not followed), with what that opened file is (Pi's reader's `info`): what a caller compares with what it looked at (`sameFile`) to know the bytes are of that file. `other` where a link or a folder stands at the path; none where nothing is there. */
  opened(path: string): Promise<{ data: Uint8Array; info: FileInfo } | "other" | undefined>;
  /** A file's text (UTF-8); none where nothing is there. */
  text(path: string): Promise<string | undefined>;
  /** A folder's entries, links as links; none where there is no folder. */
  list(folder: string): Promise<FileInfo[] | undefined>;
  /** Makes a folder and the folders above it; `mode` for each it makes. */
  folder(path: string, mode?: number): Promise<void>;
  /** Sets what is at a path to `mode`, whatever it was (Pi's `setMode`). */
  mode(path: string, mode: number): Promise<void>;
  /** Replaces a file whole (making it, and the folders above it): a reader meets the old file or the new one, never half of either. It is made with the mode asked (`0o644` where none is), less the process's mask, as the line made it, whatever mode the file it replaces had. In the file's turn (`one`, `Place`). */
  replace(path: string, data: string | Uint8Array, mode?: number): Promise<void>;
  /** Adds to a file's end, making it and the folders above it. In the file's turn (`one`, `Place`). */
  append(path: string, data: string | Uint8Array): Promise<void>;
  /** Removes a file; with `force`, nothing there is no failure. In the file's turn (`one`, `Place`). */
  remove(path: string, force?: boolean): Promise<void>;
  /** Removes a folder and everything in it (Pi's `remove`, recursive); nothing there is no failure. In no file's turn: the files in it take none. */
  removeFolder(path: string): Promise<void>;
  /** Runs a change of one file in a place taken now: after every change of that file asked before, in this process, whatever spelling of its path each names, and before every change asked after. */
  one<T>(path: string, change: () => Promise<T>): Promise<T>;
  /** Runs a door's work in a place taken now, for a door that finds its files before it changes them: the place is left, and every turn it took and did not run given up, when the work ends. The work awaits no change asked after it was called. */
  inOrder<T>(work: (place: Place) => Promise<T>): Promise<T>;
  /** Pi's watch over these targets. */
  watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher>;
}

const context = BACKGROUND_CONTEXT;

/** A result's value; none where the path names nothing (or passes through a file). */
function present<T>(result: Result<T, FileError>): T | undefined {
  if (!result.ok && (result.error.code === "not_found" || result.error.code === "not_directory")) return undefined;
  return getOrThrow(result);
}

/** The last place taken in this process: the next waits for it to take its turns. */
let lastPlace: Promise<void> = Promise.resolve();
/** Each file's last turn, by its environment and its key. */
const fileTurns = new Map<string, Promise<void>>();

/** A file's key, as Pi's queue keys it: its canonical path; for one not made yet, its folder's key and its name. */
async function keyOf(env: ExecutionEnv, path: string): Promise<string> {
  const found = await env.canonicalPath(path, context);
  if (found.ok) return found.value;
  if (found.error.code === "not_supported") return path;
  if (found.error.code !== "not_found") throw found.error;
  const folder = dirname(path);
  return folder === path ? path : join(await keyOf(env, folder), basename(path));
}

/** A place taken now; `leave` lets the places after it go on, and gives up every turn it took and did not run. */
function takePlace(env: ExecutionEnv): Place & { leave(): void } {
  const before = lastPlace;
  const taken = Promise.withResolvers<void>();
  lastPlace = taken.promise;
  let left = false;
  const unrun = new Set<() => void>();
  const place = {
    async turns(paths: readonly string[]): Promise<Turn[]> {
      // A place takes its turns once: a door that asks for more turns after asks them in a place of its own.
      if (left) return takePlace(env).turns(paths);
      left = true;
      let keys: string[];
      try {
        keys = await Promise.all(paths.map(async (path) => `${env.id}\0${await keyOf(env, path)}`));
      } catch (error) {
        void before.then(() => taken.resolve());
        throw error;
      }
      await before;
      const made = new Map<string, Turn>();
      for (const [at, key] of keys.entries()) {
        if (made.has(key)) continue;
        const previous = fileTurns.get(key) ?? Promise.resolve();
        const done = Promise.withResolvers<void>();
        const tail = previous.then(() => done.promise);
        fileTurns.set(key, tail);
        void tail.then(() => {
          if (fileTurns.get(key) === tail) fileTurns.delete(key);
        });
        const release = (): void => done.resolve();
        unrun.add(release);
        const path = paths[at]!;
        made.set(key, {
          async run<T>(change: () => Promise<T>): Promise<T> {
            unrun.delete(release);
            try {
              await previous;
              return await withFileMutationQueue(env, path, change, context);
            } finally {
              release();
            }
          },
        });
      }
      taken.resolve();
      return keys.map((key) => made.get(key)!);
    },
    async one<T>(path: string, change: () => Promise<T>): Promise<T> {
      const [turn] = await place.turns([path]);
      return turn!.run(change);
    },
    leave(): void {
      if (!left) {
        left = true;
        void before.then(() => taken.resolve());
      }
      for (const release of unrun) release();
      unrun.clear();
    },
  };
  return place;
}

export function hostDisk(env: ExecutionEnv, options: HostDiskOptions): HostDisk {
  const info = async (path: string): Promise<FileInfo | undefined> => present(await env.fileInfo(path, context));
  return {
    env,
    async look(root, parts) {
      for (let i = 1; i <= parts.length; i++) {
        const result = await env.fileInfo(join(root, ...parts.slice(0, i)), context);
        // Neither a file, a folder nor a link (a pipe, a socket): Pi answers `invalid`, and there is nothing at the path to read or list.
        if (!result.ok && result.error.code === "invalid") return { is: "none" };
        const found = present(result);
        if (found === undefined) return { is: "none" };
        if (found.kind === "symlink") return { is: "link" };
        if (found.kind !== "directory") return i === parts.length ? { is: "file", info: found } : { is: "none" };
      }
      return { is: "folder" };
    },
    async folderIdentity(path) {
      const found = await info(path);
      if (found?.kind !== "directory") return undefined;
      if (found.dev !== undefined && found.ino !== undefined) return `${found.dev}:${found.ino}`;
      return present(await env.canonicalPath(path, context));
    },
    info,
    async bytes(path) {
      return present(await env.readBinaryFile(path, context));
    },
    async text(path) {
      return present(await env.readTextFile(path, context));
    },
    async opened(path) {
      const result = await env.openBinaryReader(path, { noFollow: true }, context);
      if (!result.ok && (result.error.code === "invalid" || result.error.code === "is_directory")) return "other";
      const reader = present(result);
      if (reader === undefined) return undefined;
      try {
        const info = getOrThrow(await reader.info(context));
        // Read to its end, which a file grown since its size was taken is past: asked one byte more than the size, a read that fills what it asked was not the last.
        const chunks: Uint8Array[] = [];
        let at = 0;
        for (let asked = info.size + 1; ; asked = Math.max(asked, 65_536)) {
          const chunk = getOrThrow(await reader.read(at, asked, context));
          chunks.push(chunk);
          at += chunk.byteLength;
          if (chunk.byteLength < asked) break;
        }
        return { data: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks), info };
      } finally {
        await reader.close(context);
      }
    },
    async list(folder) {
      return present(await env.listDir(folder, context));
    },
    async folder(path, mode) {
      getOrThrow(await env.createDir(path, { recursive: true, ...(mode !== undefined ? { mode } : {}) }, context));
    },
    async mode(path, mode) {
      getOrThrow(await env.setMode(path, mode, context));
    },
    async replace(path, data, mode) {
      const folder = dirname(path);
      const temp = join(folder, `.${randomUUID()}.tmp`);
      try {
        // The mode asked, less the process's mask, as the line made it: under a mask of 022 a file asked 0o644 is 0644, and one asked 0o600 is 0600.
        getOrThrow(await env.writeFile(temp, data, context, { mode: mode ?? 0o644 }));
        getOrThrow(await env.flushFile(temp, context));
        getOrThrow(await env.renameFile(temp, path, context));
      } catch (error) {
        await env.remove(temp, { force: true }, context);
        throw error;
      }
      if (options.flushFolders) getOrThrow(await env.flushDir(folder, context));
    },
    async append(path, data) {
      getOrThrow(await env.appendFile(path, data, context));
    },
    async remove(path, force = false) {
      getOrThrow(await env.remove(path, { force }, context));
    },
    async removeFolder(path) {
      getOrThrow(await env.remove(path, { recursive: true, force: true }, context));
    },
    one(path, change) {
      return takePlace(env).one(path, change);
    },
    async inOrder(work) {
      const place = takePlace(env);
      try {
        return await work(place);
      } finally {
        place.leave();
      }
    },
    async watch(targets, onChange) {
      return getOrThrow(await env.watch(targets, onChange, context));
    },
  };
}
