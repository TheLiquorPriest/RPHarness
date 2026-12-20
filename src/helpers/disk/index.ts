// PLAN §1, 2.1.1.2. Host disk utilities built on unpatched Pi Durable's NodeExecutionEnv
// plus Node fs inode/mode helpers and a dual-runtime (Bun + Node) time-bounded regex worker.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  ExecutionEnv,
  FileChange,
  FileError,
  FileInfo as PiFileInfo,
  FileWatcher,
  Result,
  WatchTarget,
} from "@earendil-works/pi-durable/env";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import type { NodeWatchOptions } from "@earendil-works/pi-durable/env/node";

export type { ExecutionEnv, FileChange, FileSystem, FileWatcher, WatchTarget } from "@earendil-works/pi-durable/env";
export type { NodeWatchOptions } from "@earendil-works/pi-durable/env/node";
export { FileError } from "@earendil-works/pi-durable/env";

export interface FileInfo extends PiFileInfo {
  dev?: number;
  ino?: number;
}

export function machineEnv(options: { cwd?: string; watch?: NodeWatchOptions } = {}): ExecutionEnv {
  // Keep the public helpers entry browser-loadable without bundling Pi's Node host.
  const require = process.getBuiltinModule("node:module").createRequire(import.meta.url);
  const { NodeExecutionEnv }: typeof import("@earendil-works/pi-durable/env/node") =
    require("@earendil-works/pi-durable/env/node");
  const watch: NodeWatchOptions | undefined = process.platform === "darwin" && options.watch?.mode === undefined
    ? { ...options.watch, mode: "polling" }
    : options.watch;
  return new NodeExecutionEnv({ cwd: options.cwd ?? process.cwd(), watch });
}

export function sameFile(a: FileInfo, b: FileInfo): boolean {
  return a.dev === undefined || a.ino === undefined || b.dev === undefined || b.ino === undefined
    || (a.dev === b.dev && a.ino === b.ino);
}

export type Looked = { is: "file"; info: FileInfo } | { is: "folder" | "none" | "link" };

export interface HostDiskOptions {
  flushFolders: boolean;
}

export interface Turn {
  run<T>(change: () => Promise<T>): Promise<T>;
}

export interface Place {
  turns(paths: readonly string[]): Promise<Turn[]>;
  one<T>(path: string, change: () => Promise<T>): Promise<T>;
}

export interface HostDisk {
  readonly env: ExecutionEnv;
  look(root: string, parts: readonly string[]): Promise<Looked>;
  folderIdentity(path: string): Promise<string | undefined>;
  info(path: string): Promise<FileInfo | undefined>;
  bytes(path: string): Promise<Uint8Array | undefined>;
  opened(path: string): Promise<{ data: Uint8Array; info: FileInfo } | "other" | undefined>;
  text(path: string): Promise<string | undefined>;
  list(folder: string): Promise<FileInfo[] | undefined>;
  folder(path: string, mode?: number): Promise<void>;
  mode(path: string, mode: number): Promise<void>;
  replace(path: string, data: string | Uint8Array, mode?: number): Promise<void>;
  append(path: string, data: string | Uint8Array): Promise<void>;
  remove(path: string, force?: boolean): Promise<void>;
  removeFolder(path: string): Promise<void>;
  one<T>(path: string, change: () => Promise<T>): Promise<T>;
  inOrder<T>(work: (place: Place) => Promise<T>): Promise<T>;
  watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<FileWatcher>;
}

const context = BACKGROUND_CONTEXT;

function present<T>(result: Result<T, FileError>): T | undefined {
  if (!result.ok && (result.error.code === "not_found" || result.error.code === "not_directory")) return undefined;
  return getOrThrow(result);
}

async function withInode(path: string, info: PiFileInfo): Promise<FileInfo> {
  try {
    const st = await process.getBuiltinModule("node:fs/promises").lstat(path);
    return { ...info, dev: st.dev, ino: st.ino };
  } catch {
    return info;
  }
}

let lastPlace: Promise<void> = Promise.resolve();
const fileTurns = new Map<string, Promise<void>>();

async function keyOf(env: ExecutionEnv, path: string): Promise<string> {
  const found = await env.canonicalPath(path, context);
  if (found.ok) return found.value;
  if (found.error.code === "not_supported") return path;
  if (found.error.code !== "not_found") throw found.error;
  const { basename, dirname, join } = process.getBuiltinModule("node:path");
  const folder = dirname(path);
  return folder === path ? path : join(await keyOf(env, folder), basename(path));
}

function takePlace(env: ExecutionEnv): Place & { leave(): void } {
  const before = lastPlace;
  const taken = Promise.withResolvers<void>();
  lastPlace = taken.promise;
  let left = false;
  const unrun = new Set<() => void>();
  const place = {
    async turns(paths: readonly string[]): Promise<Turn[]> {
      if (left) return takePlace(env).turns(paths);
      left = true;
      let keys: string[];
      try {
        keys = await Promise.all(paths.map(async path => `${env.id}\0${await keyOf(env, path)}`));
      } catch (error) {
        void before.then(() => taken.resolve());
        throw error;
      }
      await before;
      const made = new Map<string, Turn>();
      for (const key of keys) {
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
        made.set(key, {
          async run<T>(change: () => Promise<T>): Promise<T> {
            unrun.delete(release);
            try {
              await previous;
              return await change();
            } finally {
              release();
            }
          },
        });
      }
      taken.resolve();
      return keys.map(key => made.get(key)!);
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

export function hostDisk(env: ExecutionEnv, options: HostDiskOptions = { flushFolders: false }): HostDisk {
  const { basename, dirname, join } = process.getBuiltinModule("node:path");
  const { randomUUID } = process.getBuiltinModule("node:crypto");
  const { constants } = process.getBuiltinModule("node:fs");
  const { open, chmod } = process.getBuiltinModule("node:fs/promises");
  const info = async (path: string): Promise<FileInfo | undefined> => {
    const found = present(await env.fileInfo(path, context));
    return found ? withInode(path, found) : undefined;
  };
  return {
    env,
    async look(root, parts) {
      for (let i = 1; i <= parts.length; i++) {
        const at = join(root, ...parts.slice(0, i));
        const result = await env.fileInfo(at, context);
        if (!result.ok && result.error.code === "invalid") return { is: "none" };
        const found = present(result);
        if (found === undefined) return { is: "none" };
        if (found.kind === "symlink") return { is: "link" };
        if (found.kind !== "directory") {
          return i === parts.length ? { is: "file", info: await withInode(at, found) } : { is: "none" };
        }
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
    async bytes(path) { return present(await env.readBinaryFile(path, context)); },
    async text(path) { return present(await env.readTextFile(path, context)); },
    async opened(path) {
      let handle: Awaited<ReturnType<typeof open>>;
      try {
        handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        if (code === "ELOOP" || code === "EISDIR") return "other";
        throw error;
      }
      try {
        const st = await handle.stat();
        if (!st.isFile()) return "other";
        const data = new Uint8Array(await handle.readFile());
        return {
          data,
          info: {
            name: basename(path),
            path,
            kind: "file",
            size: st.size,
            mtimeMs: st.mtimeMs,
            dev: st.dev,
            ino: st.ino,
          },
        };
      } finally {
        await handle.close();
      }
    },
    async list(folder) { return present(await env.listDir(folder, context)); },
    async folder(path, mode) {
      getOrThrow(await env.createDir(path, { recursive: true, ...(mode !== undefined ? { mode } : {}) }, context));
    },
    async mode(path, mode) {
      await chmod(path, mode);
    },
    async replace(path, data, mode) {
      const folder = dirname(path);
      const temp = join(folder, `.${randomUUID()}.tmp`);
      try {
        getOrThrow(await env.writeFile(temp, data, context));
        if (mode !== undefined) await chmod(temp, mode);
        getOrThrow(await env.flushFile(temp, context));
        getOrThrow(await env.renameFile(temp, path, context));
      } catch (error) {
        await env.remove(temp, { force: true }, context);
        throw error;
      }
      if (options.flushFolders) getOrThrow(await env.flushDir(folder, context));
    },
    async append(path, data) { getOrThrow(await env.appendFile(path, data, context)); },
    async remove(path, force = false) { getOrThrow(await env.remove(path, { force }, context)); },
    async removeFolder(path) { getOrThrow(await env.remove(path, { recursive: true, force: true }, context)); },
    one(path, change) { return takePlace(env).one(path, change); },
    async inOrder(work) {
      const place = takePlace(env);
      try { return await work(place); }
      finally { place.leave(); }
    },
    async watch(targets, onChange) { return getOrThrow(await env.watch(targets, onChange, context)); },
  };
}

// ---------------------------------------------------------------- bounded pattern search (Bun + Node)

export type PatternRun = { match: { index: number; text: string } | null } | { timedOut: true };

const WORKER_CODE = `
const { parentPort } = require("node:worker_threads");
const MAX_COMPILED = 256;
const compiled = new Map();
let shared;
parentPort.on("message", (asked) => {
  if (asked.buffer !== undefined) {
    shared = new Int32Array(asked.buffer);
    Atomics.store(shared, 3, 1);
    Atomics.notify(shared, 3);
    return;
  }
  let index = -1;
  let length = 0;
  try {
    const key = asked.flags + "/" + asked.source;
    let pattern = compiled.get(key);
    if (pattern === undefined) {
      if (compiled.size >= MAX_COMPILED) compiled.delete(compiled.keys().next().value);
      pattern = new RegExp(asked.source, asked.flags);
      compiled.set(key, pattern);
    }
    pattern.lastIndex = 0;
    const found = pattern.exec(asked.text);
    if (found !== null) {
      index = found.index;
      length = found[0].length;
    }
  } catch {
    index = -1;
  }
  Atomics.store(shared, 1, index);
  Atomics.store(shared, 2, length);
  Atomics.store(shared, 0, asked.seq);
  Atomics.notify(shared, 0);
});
`;

const READY_MS = 5_000;
const IDLE_MS = 30_000;
const ANSWERED = 0;
const INDEX = 1;
const LENGTH = 2;
const READY = 3;

let running: ReturnType<typeof startWorker> | undefined;
let runs = 0;
let inFlight = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function armIdle(): void {
  if (idleTimer !== undefined) clearTimeout(idleTimer);
  idleTimer = undefined;
  if (inFlight !== 0 || running === undefined) return;
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (inFlight === 0 && running !== undefined) {
      void running.worker.terminate();
      running = undefined;
    }
  }, IDLE_MS);
  idleTimer.unref?.();
}

function startWorker() {
  const { Worker } = process.getBuiltinModule("node:worker_threads");
  const worker = new Worker(WORKER_CODE, { eval: true });
  worker.unref();
  const buffer = new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT);
  worker.postMessage({ buffer });
  return { worker, shared: new Int32Array(buffer) };
}

export function runPattern(pattern: RegExp, text: string, ms: number): PatternRun {
  if (idleTimer !== undefined) { clearTimeout(idleTimer); idleTimer = undefined; }
  inFlight += 1;
  try {
    const now = (running ??= startWorker());
    if (Atomics.load(now.shared, READY) === 0) Atomics.wait(now.shared, READY, 0, READY_MS);
    runs += 1;
    const seq = runs;
    Atomics.store(now.shared, ANSWERED, 0);
    now.worker.postMessage({ seq, source: pattern.source, flags: pattern.flags, text });
    Atomics.wait(now.shared, ANSWERED, 0, ms);
    if (Atomics.load(now.shared, ANSWERED) !== seq) {
      void now.worker.terminate();
      running = undefined;
      return { timedOut: true };
    }
    const index = Atomics.load(now.shared, INDEX);
    return { match: index < 0 ? null : { index, text: text.slice(index, index + Atomics.load(now.shared, LENGTH)) } };
  } finally {
    inFlight -= 1;
    armIdle();
  }
}
