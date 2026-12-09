// The folder host's ways with the disk, each through Pi's environment (`HostDisk`, `src/hosts/disk.ts`):
// JSON and JSON lines read, files written whole so a reader never meets half of one, appends kept in
// order, and the hashes the contract names.

import { createHash } from "node:crypto";
import type { HostDisk, Turn } from "../disk";

/** SHA-256 of a text's UTF-8, or of raw bytes, lower-case hex: a file's hash (`FileText.hash`). */
export function sha256(data: string | Uint8Array): string {
  return typeof data === "string" ? createHash("sha256").update(data, "utf8").digest("hex") : createHash("sha256").update(data).digest("hex");
}

/** A text's hash in a prompt's layout (`TextHash`): the first 32 hex digits of its SHA-256. */
export function textHash(text: string): string {
  return sha256(text).slice(0, 32);
}

/** A JSON file's value; undefined when there is no file. A file that is not JSON rejects with words that name it. */
export async function readJson(disk: HostDisk, path: string): Promise<unknown> {
  const text = await disk.text(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`${path} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Writes a value as JSON, whole (`HostDisk.replace`): a reader meets the old file or the new one, never half of either. `mode` is the one asked (0o600 for a secret; 0o644 where none is), less the process's mask. */
export async function writeJson(disk: HostDisk, path: string, value: unknown, mode?: number): Promise<void> {
  await disk.replace(path, `${JSON.stringify(value, null, 2)}\n`, mode);
}

/**
 * Lines appended to files, each file's in the order given, without the caller waiting: each line
 * takes its place as it is given and appends in its file's turn (`HostDisk.one`). A line that
 * cannot be written is reported to `failed`, and the lines after it still go. A line whose caller
 * waits for it (`append`) and a file written again without some of its lines (`rewrite`) take the
 * same turns, so none is lost between them.
 *
 * An append costs about a sixth more than it did on Node's own calls, for two things of Pi's that
 * stay as they are: the queue resolves the file's canonical path at each call (a `realpath`, about
 * 38 µs), and Pi's `appendFile` makes the file's folder at each call. No cache is kept around the
 * queue: its key is what makes two spellings of one file take turns.
 */
export class Appender {
  readonly #disk: HostDisk;
  readonly #failed: (path: string, error: unknown) => void;
  /** The lines given and the files being written again, not yet done. */
  readonly #pending = new Set<Promise<unknown>>();

  constructor(disk: HostDisk, failed: (path: string, error: unknown) => void) {
    this.#disk = disk;
    this.#failed = failed;
  }

  line(path: string, value: unknown): void {
    void this.append(path, value).catch((error: unknown) => this.#failed(path, error));
  }

  /** Appends one line in the file's order: in its turn taken now, or in `turn`, one a door took for it. Rejects where it cannot be written. */
  append(path: string, value: unknown, turn?: Turn): Promise<void> {
    const text = `${JSON.stringify(value)}\n`;
    const write = () => this.#disk.append(path, text);
    return this.#track(turn !== undefined ? turn.run(write) : this.#disk.one(path, write));
  }

  /**
   * Writes the file again whole, in its turn (`HostDisk.replace`), with only the lines `keep` keeps
   * (each parsed), and answers those it left out; a file that is not there, or that loses none, is
   * left as it is. A line that is not JSON is kept as it stands.
   */
  rewrite(path: string, keep: (value: unknown) => boolean): Promise<unknown[]> {
    return this.#track(
      this.#disk.one(path, async () => {
        const text = await this.#disk.text(path);
        if (text === undefined) return [];
        const kept: string[] = [];
        const left: unknown[] = [];
        for (const line of text.split("\n")) {
          if (line.trim() === "") continue;
          let value: unknown;
          try {
            value = JSON.parse(line) as unknown;
          } catch {
            kept.push(line);
            continue;
          }
          if (keep(value)) kept.push(line);
          else left.push(value);
        }
        if (left.length > 0) await this.#disk.replace(path, kept.map((line) => `${line}\n`).join(""));
        return left;
      }),
    );
  }

  /** Holds a write among those `flush` waits for until it settles, whatever it came to. */
  #track<T>(written: Promise<T>): Promise<T> {
    const settled: Promise<unknown> = written.then(
      () => this.#pending.delete(settled),
      () => this.#pending.delete(settled),
    );
    this.#pending.add(settled);
    return written;
  }

  /** Resolves once every line given so far is written, and every file being written again is. */
  async flush(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all([...this.#pending]);
  }
}

/** The lines of a JSON-lines file, each parsed; none when there is no file. A line that is not JSON rejects with words that name the file and the line. */
export async function readLines(disk: HostDisk, path: string): Promise<unknown[]> {
  const text = await disk.text(path);
  if (text === undefined) return [];
  const values: unknown[] = [];
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    if (line.trim() === "") continue;
    try {
      values.push(JSON.parse(line) as unknown);
    } catch (error) {
      throw new Error(`${path} line ${i + 1} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return values;
}

/**
 * An id the host puts in a path (a chat's, a session's, a turn's): letters, digits, `.`, `_` and
 * `-`, not starting with a dot, at most 128 long. Anything else is refused with words that say so,
 * since it could reach outside the folder.
 */
export function safeId(what: string, id: string): string {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(id)) throw new Error(`The folder host cannot keep a ${what} with the id ${JSON.stringify(id)}: an id here is letters, digits, ".", "_" and "-", not starting with ".", at most 128 long.`);
  return id;
}
