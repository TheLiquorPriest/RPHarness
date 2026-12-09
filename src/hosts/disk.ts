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

import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv, FileChange, FileError, FileInfo, FileWatcher, Result, WatchTarget } from "@earendil-works/pi-durable/env";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv, type NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
import { withFileMutationQueue } from "@earendil-works/pi-durable/tools";

export type { ExecutionEnv, FileChange, FileInfo, FileSystem, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";
export type { NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
export { FileError } from "@earendil-works/pi-durable/env";

/** The environment of this machine (Pi's `NodeExecutionEnv`): commands run in `cwd` (the process's own when absent), and a watch goes as `watch` says (Pi's defaults when absent). */
export function machineEnv(options: { cwd?: string; watch?: NodeWatchOptions } = {}): ExecutionEnv {
  return new NodeExecutionEnv({ cwd: options.cwd ?? process.cwd(), ...(options.watch !== undefined ? { watch: options.watch } : {}) });
}

/** What a path is, found from a root with no link followed: a file (with what was found of it), a folder, nothing, or a link at one of its parts. */
export type Looked = { is: "file"; info: FileInfo } | { is: "folder" | "none" | "link" };

export interface HostDiskOptions {
  /** Flush a folder after a file is replaced in it, so that the rename survives a power loss. */
  flushFolders: boolean;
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
  /** A file's text (UTF-8); none where nothing is there. */
  text(path: string): Promise<string | undefined>;
  /** A folder's entries, links as links; none where there is no folder. */
  list(folder: string): Promise<FileInfo[] | undefined>;
  /** Makes a folder and the folders above it; `mode` for each it makes. */
  folder(path: string, mode?: number): Promise<void>;
  /** Replaces a file whole (making it, and the folders above it): a reader meets the old file or the new one, never half of either. `mode` is a new file's. */
  replace(path: string, data: string | Uint8Array, mode?: number): Promise<void>;
  /** Adds to a file's end, making it and the folders above it. */
  append(path: string, data: string | Uint8Array): Promise<void>;
  /** Removes a file; with `force`, nothing there is no failure. */
  remove(path: string, force?: boolean): Promise<void>;
  /** Runs a change of one file after every change of it given before has settled, in this process, whatever spelling of its path each names. */
  one<T>(path: string, change: () => Promise<T>): Promise<T>;
  /** Pi's watch over these targets. */
  watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher>;
}

const context = BACKGROUND_CONTEXT;

/** A result's value; none where the path names nothing (or passes through a file). */
function present<T>(result: Result<T, FileError>): T | undefined {
  if (!result.ok && (result.error.code === "not_found" || result.error.code === "not_directory")) return undefined;
  return getOrThrow(result);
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
    async list(folder) {
      return present(await env.listDir(folder, context));
    },
    async folder(path, mode) {
      getOrThrow(await env.createDir(path, { recursive: true, ...(mode !== undefined ? { mode } : {}) }, context));
    },
    async replace(path, data, mode) {
      const folder = dirname(path);
      const temp = join(folder, `.${randomUUID()}.tmp`);
      try {
        getOrThrow(await env.writeFile(temp, data, context, mode !== undefined ? { mode } : undefined));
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
    one(path, change) {
      return withFileMutationQueue(env, path, change, context);
    },
    async watch(targets, onChange) {
      return getOrThrow(await env.watch(targets, onChange, context));
    },
  };
}
