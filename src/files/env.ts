// An environment of Pi's (Pi Durable's `ExecutionEnv`) over the host's file port, made for one tool call from the call's
// own scope and agent, which writes as that agent: what Pi's own file tools (`read`, `edit`, `write`) run on when an
// agent reads or changes its tree (§5.1, §6.8). Every read and write is the port's, so the port's rights, its levels and
// its record of an agent's writes against the turn hold for every step Pi takes, and where the host narrows what the
// agent reaches at the chat's level (`Places.reads`, `Places.unreached`), the environment reaches only what it leaves.
// It has no shell.
//
// Built on Pi: the environment is Pi's interface, its errors Pi's (`FileError`, `ExecutionError`), its line scan Pi's
// (`LineScanner`), and one change of a file at a time is Pi's own queue (`withFileMutationQueue`), which reads the
// environment's `id` and `canonicalPath`: the id is the tree's (its user and chat), the same in every call and for every
// agent, and a file's canonical path is the one the port names it by, whatever spelling a call gave, so that two
// agents changing one file at once wait in one queue. The harness's own: the adapter itself, since Pi has no
// environment on a host's port; and the facts of a call (`EnvFacts`): what the port refused, what it found missing,
// what it wrote, a file's size and lines as it was opened. Pi's tools tell their failures in their own words, which no
// model reads; the file tools word the facts in the tool answers' file instead.
//
// A file opened for reading is read from the port whole once, and served from that read: Pi's reader is of the file as
// it was opened ("all calls see the same file"), and a host reads a file's bytes whole for any span of them.

import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type BinaryReader, type DirReader, err, ExecutionError, type ExecutionEnv, type FileChange, FileError, type FileErrorCode, type FileInfo, type FileWatcher, LineScanner, ok, type Result, type ShellExecResult, type TextLineReader, type WatchTarget } from "@earendil-works/pi-durable/env";
import type { AgentRef, FileMissing, FilesPort, FileOp, Refused, RunScope, Unapplied, Written } from "../contract";

/** Where the host narrows what an agent reaches at the chat's level: whether a path a call names is reached, and the refusal of one that is not. */
export interface EnvReach {
  reaches(path: string): boolean;
  refused(path: string): Refused;
}

/** A file as a call's environment opened it: its path as the port names it, its size in bytes, its lines, and its bytes. */
export interface OpenedFile {
  path: string;
  size: number;
  lines: number;
  data: Uint8Array;
}

/** What the port answered in one call's environment, in the order it answered: what the file tools word, never Pi's own words. */
export interface EnvFacts {
  /** The last refusal: a place the agent may not reach or write, with where it may write. */
  refused?: Refused;
  /** The last path found with nothing there, or a folder. */
  missing?: FileMissing;
  /** The last change that could not apply. */
  unapplied?: Unapplied;
  /** The last file opened for reading, as it was opened. */
  opened?: OpenedFile;
  /** The last file read as text whole (what an edit was matched against), with its path as the port names it. */
  text?: { path: string; text: string };
  /** Every change that went through. */
  written: Written[];
}

/** A path of the view as the environment names it: from its root, "/". */
function rooted(path: string): string {
  return path.startsWith("/") ? path : `/${path}`;
}

/** A path of the environment as the port reads it: the view's, as the call gave it, the port to judge it. */
function viewOf(path: string): string {
  return path.startsWith("/") ? path.slice(1) : path;
}

/** A file's lines as the port counts them: a final line break ends the last line and starts no other. */
function linesOf(data: Uint8Array): number {
  if (data.length === 0) return 0;
  let newlines = 0;
  for (const byte of data) if (byte === 0x0a) newlines++;
  return data[data.length - 1] === 0x0a ? newlines : newlines + 1;
}

const UTF8 = new TextDecoder();

function failed<T>(code: FileErrorCode, path: string): Result<T, FileError> {
  return err(new FileError(code, code, path));
}

/** Pi's environment on the port, for one call of `agent` in `scope`. */
export class FilesEnv implements ExecutionEnv {
  readonly id: string;
  cwd = "/";
  readonly facts: EnvFacts = { written: [] };
  readonly #files: FilesPort;
  readonly #scope: RunScope;
  readonly #agent: AgentRef;
  readonly #reach: EnvReach | undefined;

  constructor(files: FilesPort, scope: RunScope, agent: AgentRef, reach?: EnvReach) {
    this.#files = files;
    this.#scope = scope;
    this.#agent = agent;
    this.#reach = reach;
    this.id = `rph.files:${JSON.stringify([scope.user, "chat" in scope ? scope.chat : null])}`;
  }

  /** A path the host narrows the agent away from: refused as the port refuses, nothing asked of it. */
  #unreached(path: string): Result<never, FileError> | undefined {
    const at = viewOf(path);
    if (this.#reach === undefined || this.#reach.reaches(at)) return undefined;
    this.facts.refused = this.#reach.refused(at);
    return failed("permission_denied", path);
  }

  #refused(refused: Refused, path: string): Result<never, FileError> {
    this.facts.refused = refused;
    return failed("permission_denied", path);
  }

  #missing(missing: FileMissing, path: string): Result<never, FileError> {
    this.facts.missing = missing;
    return failed(missing.folder === true ? "is_directory" : "not_found", path);
  }

  async absolutePath(path: string): Promise<Result<string, FileError>> {
    return ok(rooted(path));
  }

  async joinPath(parts: string[]): Promise<Result<string, FileError>> {
    return ok(rooted(posix.join(...parts.map(viewOf))));
  }

  /** The path the port names a file by, whatever spelling the call gave: one file, one queue. */
  async canonicalPath(path: string): Promise<Result<string, FileError>> {
    const unreached = this.#unreached(path);
    if (unreached !== undefined) return unreached;
    const found = await this.#files.readBytes(this.#scope, viewOf(path), { offset: 0, length: 0 });
    if (found.status === "refused") return this.#refused(found, path);
    return ok(rooted(found.path));
  }

  async fileInfo(path: string): Promise<Result<FileInfo, FileError>> {
    const unreached = this.#unreached(path);
    if (unreached !== undefined) return unreached;
    const found = await this.#files.readBytes(this.#scope, viewOf(path), { offset: 0, length: 0 });
    if (found.status === "refused") return this.#refused(found, path);
    if (found.status === "missing") {
      if (found.folder !== true) return this.#missing(found, path);
      this.facts.missing = found;
      return ok({ name: posix.basename(found.path), path: rooted(found.path), kind: "directory", size: 0, mtimeMs: 0 });
    }
    return ok({ name: posix.basename(found.path), path: rooted(found.path), kind: "file", size: found.size, mtimeMs: found.modified });
  }

  async exists(path: string): Promise<Result<boolean, FileError>> {
    const unreached = this.#unreached(path);
    if (unreached !== undefined) return unreached;
    const found = await this.#files.readBytes(this.#scope, viewOf(path), { offset: 0, length: 0 });
    if (found.status === "refused") return this.#refused(found, path);
    return ok(found.status === "bytes" || found.folder === true);
  }

  /** The whole file's bytes as the port reads them, and its facts. */
  async #bytes(path: string): Promise<Result<OpenedFile, FileError>> {
    const unreached = this.#unreached(path);
    if (unreached !== undefined) return unreached;
    const read = await this.#files.readBytes(this.#scope, viewOf(path));
    if (read.status === "refused") return this.#refused(read, path);
    if (read.status === "missing") return this.#missing(read, path);
    const opened = { path: read.path, size: read.size, lines: linesOf(read.data), data: read.data };
    this.facts.opened = opened;
    return ok(opened);
  }

  async readBinaryFile(path: string): Promise<Result<Uint8Array, FileError>> {
    const read = await this.#bytes(path);
    return read.ok ? ok(read.value.data) : read;
  }

  async readTextFile(path: string): Promise<Result<string, FileError>> {
    const read = await this.#bytes(path);
    if (!read.ok) return read;
    const text = UTF8.decode(read.value.data);
    this.facts.text = { path: read.value.path, text };
    return ok(text);
  }

  async readTextLines(path: string, options: { maxLines?: number } | undefined): Promise<Result<string[], FileError>> {
    const read = await this.readTextFile(path);
    if (!read.ok) return read;
    const lines = read.value.split("\n");
    return ok(options?.maxLines === undefined ? lines : lines.slice(0, options.maxLines));
  }

  async openTextLineReader(path: string): Promise<Result<TextLineReader, FileError>> {
    const read = await this.readTextFile(path);
    if (!read.ok) return read;
    const text = read.value;
    let at = 0;
    return ok({
      readLine: async () => {
        if (at >= text.length) return ok(undefined);
        const end = text.indexOf("\n", at);
        const line = end < 0 ? { text: text.slice(at), terminated: false } : { text: text.slice(at, end), terminated: true };
        at = end < 0 ? text.length : end + 1;
        return ok(line);
      },
      close: async () => {},
    });
  }

  async openBinaryReader(path: string, options: { noFollow?: boolean } | undefined): Promise<Result<BinaryReader, FileError>> {
    void options;
    const read = await this.#bytes(path);
    if (!read.ok) return read;
    const opened = read.value;
    const at = rooted(opened.path);
    // The opened file's metadata: the port's read gave its time with its bytes.
    const info = await this.fileInfo(at);
    if (!info.ok) return info;
    const metadata = { ...info.value, size: opened.size };
    return ok({
      info: async () => ok(metadata),
      read: async (offset: number, length: number) => ok(opened.data.subarray(offset, offset + length)),
      scanLines: async (scan: { startLine: number; endLine?: number }) => {
        let scanner: LineScanner;
        try {
          scanner = new LineScanner(scan.startLine, scan.endLine);
        } catch {
          return failed("invalid", at);
        }
        scanner.push(opened.data);
        return ok(scanner.finish());
      },
      close: async () => {},
    });
  }

  /** A change of the port's, as this call's agent; what it did is kept with the call's facts. */
  async #write(path: string, op: FileOp): Promise<Result<void, FileError>> {
    const unreached = this.#unreached(path);
    if (unreached !== undefined) return unreached;
    const done = await this.#files.write(this.#scope, viewOf(path), op, this.#agent);
    if (done.status === "refused") return this.#refused(done, path);
    if (done.status === "unapplied") {
      this.facts.unapplied = done;
      if (done.reason === "missing") return this.#missing({ status: "missing", path: done.path }, path);
      if (done.reason === "folder") return this.#missing({ status: "missing", path: done.path, folder: true }, path);
      return failed("invalid", path);
    }
    this.facts.written.push(done);
    return ok(undefined);
  }

  writeFile(path: string, content: string | Uint8Array): Promise<Result<void, FileError>> {
    return this.#write(path, typeof content === "string" ? { op: "write", text: content } : { op: "bytes", data: content });
  }

  appendFile(path: string, content: string | Uint8Array): Promise<Result<void, FileError>> {
    return this.#write(path, { op: "append", text: typeof content === "string" ? content : UTF8.decode(content) });
  }

  async remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined): Promise<Result<void, FileError>> {
    const removed = await this.#write(path, { op: "delete" });
    if (!removed.ok && removed.error.code === "not_found" && options?.force === true) return ok(undefined);
    return removed;
  }

  /** Folders are made by the writes of the files in them. */
  async createDir(): Promise<Result<void, FileError>> {
    return ok(undefined);
  }

  async listDir(path: string): Promise<Result<FileInfo[], FileError>> {
    const unreached = this.#unreached(path.endsWith("/") ? path : `${path}/`);
    if (unreached !== undefined) return unreached;
    const found = await this.#files.find(this.#scope, { by: "list", path: viewOf(path), depth: 1 });
    if (found.status === "refused") return this.#refused(found, path);
    return ok(found.hits.filter((hit) => this.#reach === undefined || this.#reach.reaches(hit.type === "folder" ? `${hit.path.replace(/\/$/, "")}/` : hit.path)).map((hit) => ({ name: posix.basename(hit.path.replace(/\/$/, "")), path: rooted(hit.path), kind: hit.type === "folder" ? "directory" : "file", size: hit.bytes ?? 0, mtimeMs: 0 })));
  }

  async openDirReader(path: string): Promise<Result<DirReader, FileError>> {
    const listed = await this.listDir(path);
    if (!listed.ok) return listed;
    let at = 0;
    return ok({
      next: async (maxEntries: number) => {
        const entries = listed.value.slice(at, at + maxEntries);
        at += entries.length;
        return ok({ entries, done: at >= listed.value.length });
      },
      close: async () => {},
    });
  }

  async watch(targets: readonly WatchTarget[], onChange: (change: FileChange) => void): Promise<Result<FileWatcher, FileError>> {
    if (this.#files.watch === undefined) return failed("not_supported", targets[0]?.path ?? "/");
    for (const target of targets) {
      const unreached = this.#unreached(target.path);
      if (unreached !== undefined) return unreached;
    }
    const watching = await this.#files.watch(
      this.#scope,
      targets.map((target) => ({ ...target, path: viewOf(target.path) })),
      (change) => onChange(change.kind === "paths" ? { kind: "paths", paths: change.paths.map(rooted) } : change),
    );
    if ("status" in watching) return this.#refused(watching, targets[0]?.path ?? "/");
    return ok(watching);
  }

  // What the port has no means for: a file is changed whole or at its end, by its own write.
  async truncateFile(path: string): Promise<Result<void, FileError>> {
    return failed("not_supported", path);
  }
  async flushFile(path: string): Promise<Result<void, FileError>> {
    return failed("not_supported", path);
  }
  async flushDir(path: string): Promise<Result<void, FileError>> {
    return failed("not_supported", path);
  }
  async renameFile(sourcePath: string): Promise<Result<void, FileError>> {
    return failed("not_supported", sourcePath);
  }
  async setMode(path: string): Promise<Result<void, FileError>> {
    return failed("not_supported", path);
  }
  async createTempDir(): Promise<Result<string, FileError>> {
    return failed("not_supported", "/");
  }
  async createTempFile(): Promise<Result<string, FileError>> {
    return failed("not_supported", "/");
  }

  /** No shell: nothing runs a command on an agent's tree. */
  async exec(): Promise<Result<ShellExecResult, ExecutionError>> {
    return err(new ExecutionError("shell_unavailable", "shell_unavailable"));
  }

  async cleanup(_context?: Context): Promise<void> {}
}
