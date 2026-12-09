// Each session's file (§11), read when something works on it (a turn, a call of the sessions API)
// and held in memory only while something does: once its lines are written and nothing holds it,
// it is let go, and the next to ask reads it again, so what is kept is what counts. Its lines are
// kept in one of two places. Without a database for its root session they are a file, written
// through the host's files port as the writer "harness", into the session's folder. With one
// (build 2: the host's `DurablePort`) they are kept in that database, beside the work of the agents
// of its root session (`SessionDatabase`), in the same lines. A file an earlier build wrote is only
// ever read: the session's first new line carries it into the database whole, once, with its own
// lines first, and the file stays as it was. Each time the session is read from its database, the
// file is compared with what was carried: what the earlier build added to it since, whole lines past
// the bytes carried, is taken in; a file changed in any other way is logged and said (`drift`), and
// the database's lines stand. Either way, one whole line per entry, in the order the
// entries are made. A write that fails is said once while it
// lasts (at its first failure, and again when a write lands), and its lines are not lost: they go
// out again, before anything newer, with the next append, and the file is kept in memory until they
// are on disk. So no entry on disk ever names a parent the file lacks, and the turns after a failed
// write still find the session whole. What is held is bounded by the user's `sessions.unwrittenMiB`:
// past it, a run whose own file cannot be written ends failed (`over`), and what it held stays held.
import { createHash } from "node:crypto";
import type { FileRead, FilesPort, JsonValue, Log, RunScope, Scope, SeatUnkept } from "../contract";
import { lineOf, parseSession, type SessionEntry, type SessionHeader, SessionLog } from "./file";

/** A session's own scope within a run's: the user, the chat where there is one (none for a job of no chat, C-23), and the session. */
export function sessionScope(scope: RunScope, session: string): RunScope {
  return scope.chat === undefined ? { user: scope.user, session } : { user: scope.user, chat: scope.chat, session };
}

/** The chat a session's first line names, where it has one. */
function chatOf(scope: RunScope): { chat?: string } {
  return scope.chat === undefined ? {} : { chat: scope.chat };
}

type Unsaved<E> = E extends SessionEntry ? Omit<E, "id" | "at"> : never;

/** The file of an earlier build a session's lines were read from, as a piece in a database names it: its path, and its size and hash as far as the database holds its lines. */
export interface CarriedFile {
  path: string;
  bytes: number;
  hash: string;
}

/** A piece of a session's lines as its root's database keeps it: whole lines; and for one taken from a file of an earlier build, that file as far as it was taken. */
export interface SessionPiece {
  lines: string;
  carried?: CarriedFile;
}

/** A carried file that no longer holds what was carried from it: its size and hash now, against what the database holds of it. Its later lines are not taken in. */
export interface CarriedDrift {
  path: string;
  carried: CarriedFile;
  bytes: number;
  hash: string;
}

/**
 * Where the sessions of a root session keep their lines, in that root session's database (build 2):
 * `src/durable/sessions.ts` keeps them there. A session's root is its own for a scene's session, a
 * talk's or a job of no turn's; its turn's session for a sub-agent's or a job's run of a turn.
 * Nothing here makes a database by reading: a root whose database is not there is passed over.
 */
export interface SessionDatabase {
  /** The root a session's lines were first kept under, whose database is there; with no root kept, the session's own where it has one; none for a session no database keeps. */
  rootOf(scope: RunScope): Promise<string | undefined>;
  /** Each piece of a session's lines its root's database keeps, in order; none where that database is not there. */
  read(scope: RunScope, root: string): Promise<SessionPiece[]>;
  /** Keeps a piece of a session's lines after every other, and the session's root with it; `carried`, the file of an earlier build the piece is taken from, as far as it is. */
  append(scope: RunScope, root: string, lines: string, carried?: CarriedFile): Promise<void>;
  /** Every session of a user's chat whose lines a database that is there keeps. */
  sessions(user: string, chat: string | undefined): Promise<string[]>;
  /** Whether something works on the database the session's lines are kept in now, so its file must be left where it is. */
  live(scope: RunScope): Promise<boolean>;
  /** Where an earlier build kept the session's root in a database of its own that its chat's could not carry yet: why (`seat_uncarried`); none where it was carried, or there was none. */
  unkept?(scope: RunScope): Promise<SeatUnkept | undefined>;
}

/** Where one session's lines go: its file, or its root session's database. */
interface Backing {
  /** Whether its lines are kept in a database. */
  readonly seated: boolean;
  append(text: string): Promise<{ written: true } | { written: false; status: string; reason: string }>;
}

/** A session's lines as its file, appended through the host's files port. */
function fileBacking(files: FilesPort, scope: RunScope, path: string): Backing {
  return {
    seated: false,
    async append(text) {
      const done = await files.write(scope, path, { op: "append", text }, "harness");
      return done.status === "written" ? { written: true } : { written: false, status: done.status, reason: done.reason };
    },
  };
}

/** A session's lines in its root session's database; `carry`, the file of an earlier build whose lines go in first, at the first append. */
function seatBacking(database: SessionDatabase, scope: RunScope, root: string, carry: { file: CarriedFile; text: string } | undefined): Backing {
  let carried = carry;
  return {
    seated: true,
    async append(text) {
      if (carried !== undefined) {
        await database.append(scope, root, carried.text, carried.file);
        carried = undefined;
      }
      await database.append(scope, root, text);
      return { written: true };
    },
  };
}

/** An entry as it is asked for: everything but its id and when, which the file gives it. */
export type NewEntry = Unsaved<SessionEntry>;

/** Why a session file could not be read: as a whole (the host's or the error's words), or some of its lines. */
export type Unreadable = { reason: string } | { lines: number[] };

export interface BookDeps {
  files: FilesPort;
  log: Log;
  /** RPH's own ids, which session entries take (`HarnessOptions.ids`). */
  ids(): string;
  now(): number;
  /** A file something changed was let go: what lists the chat's sessions is brought up to date. */
  changed?(file: SessionFile): void;
  /** Where the root sessions' databases keep sessions' lines (build 2); none: every session is its file. */
  database?: SessionDatabase;
}

/** What a file is made with: the book's, and where it tells the book of the bytes it holds and lets go, and that it was written. */
interface FileDeps extends BookDeps {
  held(bytes: number): void;
  /** A line was given to the file of `scope`: a session begun again under the id of one a forget took is a session again. */
  wrote(scope: RunScope): void;
}

/** Mebibytes, as `sessions.unwrittenMiB` counts them, in bytes. */
export const MIB = 1024 * 1024;

/** One session's file: its tree in memory, and its lines on disk. */
export class SessionFile {
  /** The session's own scope: whose, which chat, which session. */
  readonly scope: RunScope;
  /** Where it is, in the agents' view: `<session>.jsonl` in the session's folder (§5). */
  readonly path: string;
  readonly log: SessionLog;
  /** The characters of its lines held in memory: those read, and those added since. */
  chars = 0;
  header: SessionHeader | undefined;
  readonly #d: FileDeps;
  /** Whether the file has its first line on disk, or holds something that is not to be written over. */
  #begun: boolean;
  /** Whether what is on disk may end part-way through a line (a write cut off, a file that could not be read): the next line then starts a line of its own. */
  #cut: boolean;
  /** Lines not on disk yet: given while an append is under way, or of an append that failed. The next append writes them together, in the order given. */
  #queued = "";
  /** The appends under way, until the queue is empty or one fails. */
  #writing: Promise<void> | undefined;
  /** Whether something was written to it since `takeChanged` was last asked. */
  #changed = false;
  /** The host's reason, or the error's words, while its writes fail: set at the first failure, said once then, and cleared when a write lands. */
  #failure: string | undefined;
  /**
   * Why the file could not be read, where it could not: refused or failed as a whole (`reason`, the
   * host's or the error's words), or lines that do not parse (`lines`, from 1). The turn is told, and
   * goes on from what was read.
   */
  readonly unreadable: Unreadable | undefined;
  /** Where its lines are in a database and the file of an earlier build they were carried from no longer holds what was carried: how it stands now. Logged as it is read; its later lines are not taken in. */
  drift: CarriedDrift | undefined = undefined;
  /** Where its lines go. */
  readonly #backing: Backing;

  constructor(d: FileDeps, backing: Backing, scope: RunScope, path: string, header: SessionHeader | undefined, entries: readonly SessionEntry[], begun: boolean, cut: boolean, unreadable?: Unreadable) {
    this.#d = d;
    this.#backing = backing;
    this.scope = scope;
    this.path = path;
    this.header = header;
    this.log = new SessionLog(entries);
    this.#begun = begun;
    this.#cut = cut;
    this.unreadable = unreadable;
  }

  /** Whether its lines are kept in its root session's database (build 2), not in its file. */
  get seated(): boolean {
    return this.#backing.seated;
  }

  /** Its lines as its file would hold them: its first line, then each entry's, in the order they were made. */
  text(): string {
    return [...(this.header !== undefined ? [this.header] : []), ...this.log.entries].map(lineOf).join("");
  }

  /** Adds an entry: in the tree at once, on disk after every entry before it. The file is begun with its first line if it has none yet. */
  add<E extends NewEntry>(entry: E): E & { id: string; at: number } {
    const full = { ...entry, id: this.#d.ids(), at: this.#d.now() };
    const saved = full as unknown as SessionEntry;
    this.log.add(saved);
    let text = lineOf(saved);
    if (!this.#begun) {
      this.#begun = true;
      this.header = { type: "session", version: 1, id: this.scope.session, user: this.scope.user, ...chatOf(this.scope), at: full.at };
      text = lineOf(this.header) + text;
    }
    this.#write(text);
    return full;
  }

  /** Begins the file of an agent's run that is a session of its own: its first line names what it is and what started it. A file begun already is left as it is. */
  begin(run: Required<Pick<SessionHeader, "kind" | "parent" | "agent">> & Pick<SessionHeader, "key" | "laidAt" | "handle" | "ranIn">): void {
    if (this.#begun) return;
    this.#begun = true;
    this.header = { type: "session", version: 1, id: this.scope.session, user: this.scope.user, ...chatOf(this.scope), at: this.#d.now(), ...run };
    this.#write(lineOf(this.header));
  }

  /** Begins the file as a branch: its first line names where it was forked from, then the entries it starts from, written as one. */
  copy(entries: readonly SessionEntry[], from: NonNullable<SessionHeader["from"]>): void {
    this.#begun = true;
    this.header = { type: "session", version: 1, id: this.scope.session, user: this.scope.user, ...chatOf(this.scope), at: this.#d.now(), from };
    for (const entry of entries) this.log.add(entry);
    this.#write([this.header, ...entries].map(lineOf).join(""));
  }

  /** Resolves once every line given so far is written, or its failure logged. */
  async settled(): Promise<void> {
    await this.#writing;
  }

  /** Whether lines given are still not on disk: an append is under way, or one failed and its lines wait for the next. */
  get unwritten(): boolean {
    return this.#queued !== "" || this.#writing !== undefined;
  }

  /** Why its writes fail, while they do: the host's reason (a refusal's, an unapplied change's) or the error's words. */
  get failure(): string | undefined {
    return this.#failure;
  }

  /** Whether something was written to it since this was last asked: asking clears it. */
  takeChanged(): boolean {
    const was = this.#changed;
    this.#changed = false;
    return was;
  }

  /** Tries again what an append could not write, and resolves as `settled` does. */
  async flush(): Promise<void> {
    if (this.#queued !== "") this.#writing ??= this.#drain();
    await this.#writing;
  }

  #write(text: string): void {
    this.#changed = true;
    this.chars += text.length;
    this.#queued += text;
    this.#d.held(Buffer.byteLength(text, "utf8"));
    this.#d.wrote(this.scope);
    this.#writing ??= this.#drain();
  }

  /**
   * Appends what is queued, one append at a time, until nothing is, or until one fails: its lines then
   * wait, first in the queue, for the next. A failure is said at the first (warn, with the file and the
   * reason), not again while it lasts, and once more when a write lands (info, with how many lines went out late).
   */
  async #drain(): Promise<void> {
    const { log } = this.#d;
    try {
      while (this.#queued !== "") {
        const lines = this.#queued;
        this.#queued = "";
        // After a line cut off part-way, a new line first: the cut one is passed over when the file is read, and these stay whole.
        const text = this.#cut ? `\n${lines}` : lines;
        let failed: Record<string, JsonValue> | undefined;
        let reason = "";
        try {
          const done = await this.#backing.append(text);
          if (!done.written) {
            reason = done.reason;
            failed = { status: done.status, reason };
          }
        } catch (error) {
          reason = error instanceof Error ? error.message : String(error);
          failed = { error: reason };
        }
        this.#cut = failed !== undefined;
        if (failed === undefined) {
          this.#d.held(-Buffer.byteLength(lines, "utf8"));
          if (this.#failure !== undefined) log.info("The session file is written again; the lines it held went out late.", { session: this.scope.session, path: this.path, lines: lineCount(lines) });
          this.#failure = undefined;
          continue;
        }
        // Some of them may be on disk already, cut off or whole: a line read twice is the same entry, and the reader keeps it once.
        this.#queued = lines + this.#queued;
        if (this.#failure === undefined) log.warn("The session file could not be written; its lines are held, and go out with the next write that lands.", { session: this.scope.session, path: this.path, ...failed });
        this.#failure = reason;
        return;
      }
    } finally {
      this.#writing = undefined;
    }
  }
}

/** How many lines a text of whole lines holds. */
function lineCount(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}

/** A session's file while something works on it. */
export interface HeldFile {
  file: SessionFile;
  /** Done with it: once nothing holds it and its lines are written, the book lets it go. */
  release(): void;
}

interface Kept {
  file: Promise<SessionFile>;
  holds: number;
  /** The file once read. */
  read?: SessionFile;
}

/**
 * The session files something is working on, by user, chat and session, and the ones used last
 * kept read between their turns (`held`, the user's `sessions.held`): a session's next turn reads
 * nothing again, and past that many the one used least recently is let go, to be read whole when
 * next asked for. A file that could not be read is never kept: the next to ask reads it again. The
 * lines its files hold that are not on disk yet are counted, every file's, against `heldMost`.
 */
export class SessionBook {
  readonly #d: BookDeps;
  /** What each file is made with: the book's, and the count of what it holds. */
  readonly #fileDeps: FileDeps;
  readonly #files = new Map<string, Kept>();
  /** The files nothing holds now that are kept read, by key, the one used least recently first. */
  readonly #idle = new Set<string>();
  /** The sessions a forget in this process took, by user, chat and session. */
  readonly #gone = new Set<string>();
  /** How many files nothing holds are kept read between their turns (`sessions.held`), as the latest turn read the setting. */
  held = 8;
  /** The bytes of lines given to every file and not on disk yet. */
  #heldBytes = 0;
  /** The most of them held while files cannot be written (`sessions.unwrittenMiB`), in bytes, as the latest run read the setting. */
  heldMost = 64 * MIB;

  constructor(d: BookDeps) {
    this.#d = d;
    this.#fileDeps = {
      ...d,
      held: (bytes) => {
        this.#heldBytes += bytes;
      },
      wrote: (scope) => {
        if (this.#gone.size > 0) this.#gone.delete(JSON.stringify([scope.user, scope.chat ?? null, scope.session]));
      },
    };
  }

  /** Whether the lines held are past `heldMost`: a run whose own file cannot be written then stops, and ends failed. Its lines stay held. */
  get over(): boolean {
    return this.#heldBytes > this.heldMost;
  }

  /** How many session files are held in memory now, those worked on and those kept read between their turns, and the characters of their lines. */
  heldNow(): { files: number; chars: number } {
    let chars = 0;
    for (const kept of this.#files.values()) chars += kept.read?.chars ?? 0;
    return { files: this.#files.size, chars };
  }

  /**
   * The file of the session a scope names, held until released: read when nothing holds it, and the
   * same file for all that hold it at once. `root` is the root session whose database keeps its lines
   * where there is one (its own, when not given, or the root it was first kept under).
   */
  async hold(scope: RunScope, root?: string): Promise<HeldFile> {
    const key = JSON.stringify([scope.user, scope.chat ?? null, scope.session]);
    let kept = this.#files.get(key);
    if (kept === undefined) {
      kept = { file: this.#read(sessionScope(scope, scope.session), root), holds: 0 };
      this.#files.set(key, kept);
    }
    this.#idle.delete(key);
    kept.holds += 1;
    const held = kept;
    let file: SessionFile;
    try {
      file = await held.file;
      held.read = file;
    } catch (error) {
      this.#let(key, held);
      throw error;
    }
    let released = false;
    return {
      file,
      release: () => {
        if (released) return;
        released = true;
        // Told as it is let go, before the holder goes on: a listing asked next finds it.
        if (file.takeChanged()) this.#d.changed?.(file);
        this.#let(key, held);
      },
    };
  }

  /** Works on the file of the session a scope names, holding it until the work is done. */
  async with<T>(scope: RunScope, work: (file: SessionFile) => T | Promise<T>): Promise<T> {
    const { file, release } = await this.hold(scope);
    try {
      return await work(file);
    } finally {
      release();
    }
  }

  /** Lets go of the files read of the chat's sessions a forget took: the next read reads what is left of them, which is nothing. A holder now keeps its own copy until it lets go, and it is not kept after. */
  forgotten(user: string, chat: string, sessions: ReadonlySet<string>): void {
    for (const session of sessions) {
      const key = JSON.stringify([user, chat, session]);
      this.#files.delete(key);
      this.#idle.delete(key);
      this.#gone.add(key);
    }
  }

  /** Whether a forget in this process took the session: a read of it answers nothing, whether or not its chat's database could be written since. */
  gone(scope: RunScope): boolean {
    return this.#gone.has(JSON.stringify([scope.user, scope.chat ?? null, scope.session]));
  }

  /** Every session of a user's chat whose lines a database keeps; none without a database. */
  databaseSessions(user: string, chat: string | undefined): Promise<string[]> {
    return this.#d.database?.sessions(user, chat) ?? Promise.resolve([]);
  }

  /** Whether something works on the database the session's lines are kept in now; never without a database. */
  live(scope: RunScope): Promise<boolean> {
    return this.#d.database?.live(scope) ?? Promise.resolve(false);
  }

  /** Why an earlier build's database of the session's root is not carried yet; none where it is, or without a database. */
  unkept(scope: RunScope): Promise<SeatUnkept | undefined> {
    return this.#d.database?.unkept?.(scope) ?? Promise.resolve(undefined);
  }

  /** The scope's chat's other sessions whose lines a database keeps, each with its lines as its file would hold them: what a search of earlier sessions reads there. */
  async seatedSessions(scope: Scope): Promise<{ session: string; path: string; text: string }[]> {
    const database = this.#d.database;
    if (database === undefined) return [];
    const out: { session: string; path: string; text: string }[] = [];
    for (const session of await database.sessions(scope.user, scope.chat)) {
      if (session === scope.session) continue;
      const one = await this.with({ user: scope.user, chat: scope.chat, session }, (file) => (file.seated ? { session, path: file.path, text: file.text() } : undefined));
      if (one !== undefined) out.push(one);
    }
    return out;
  }

  /**
   * One holder fewer: with none left, the file is kept read among the idle ones once its lines are
   * written, unless something holds it again by then; the idle past `held` are let go, the least
   * recently used first. A file whose lines an append could not write is kept, so the next to hold it
   * finds its tree whole, and those lines go out first with the next it writes; one that could not be
   * read is let go, so the next to ask reads it again.
   */
  #let(key: string, kept: Kept): void {
    kept.holds -= 1;
    if (kept.holds > 0) return;
    const drop = (): void => {
      if (kept.holds === 0 && this.#files.get(key) === kept) this.#files.delete(key);
    };
    void kept.file.then(async (file) => {
      await file.settled();
      if (file.unwritten || kept.holds > 0 || this.#files.get(key) !== kept) return;
      if (file.unreadable !== undefined && "reason" in file.unreadable) return drop();
      this.#idle.delete(key);
      this.#idle.add(key);
      this.#trim();
    }, drop);
  }

  /** Lets go of the idle files past `held`, the least recently used first. */
  #trim(): void {
    for (const key of this.#idle) {
      if (this.#idle.size <= this.held) return;
      this.#idle.delete(key);
      const kept = this.#files.get(key);
      if (kept !== undefined && kept.holds === 0) this.#files.delete(key);
    }
  }

  /** Resolves once every line given so far, to every file, is written, or its failure logged: lines an append could not write are tried once more. */
  async settled(): Promise<void> {
    const files = await Promise.allSettled([...this.#files.values()].map((kept) => kept.file));
    await Promise.all(files.map((file) => (file.status === "fulfilled" ? file.value.flush() : undefined)));
  }

  async #read(scope: RunScope, root: string | undefined): Promise<SessionFile> {
    const { files, log, database } = this.#d;
    const places = await files.places(scope);
    const path = `${places.session}${scope.session}.jsonl`;
    // With a database for its root, the session's lines are there once it keeps any: else in a file an earlier build wrote, carried in at its first new line, or nowhere yet.
    // A read never makes a database: only a session whose root the store names (its lines were kept) is read there; one with none is read from its file, and its first new line makes its root's.
    const stored = database !== undefined ? await database.rootOf(scope) : undefined;
    const rooted = database !== undefined ? (root ?? stored ?? scope.session) : undefined;
    if (database !== undefined && stored !== undefined) {
      const pieces = await database.read(scope, stored);
      if (pieces.length > 0) {
        const now = await this.#carriedNow(scope, stored, pieces);
        const file = this.#parsed(scope, path, [...pieces.map((piece) => piece.lines), now.tail ?? ""].join(""), seatBacking(database, scope, stored, undefined));
        file.drift = now.drift;
        return file;
      }
    }
    const backing = (carry?: { file: CarriedFile; text: string }): Backing => (database !== undefined && rooted !== undefined ? seatBacking(database, scope, rooted, carry) : fileBacking(files, scope, path));
    let read: FileRead;
    try {
      read = await files.read(scope, path);
    } catch (error) {
      // Nothing of it can be known: the session goes on from nothing, the turn is told, and what is added is put after whatever the file holds, on a line of its own.
      const reason = error instanceof Error ? error.message : String(error);
      log.error("The session file could not be read; nothing of its earlier turns is known.", { session: scope.session, path, error: reason });
      return new SessionFile(this.#fileDeps, backing(), scope, path, undefined, [], true, true, { reason });
    }
    if (read.status === "missing") return new SessionFile(this.#fileDeps, backing(), scope, path, undefined, [], false, false);
    if (read.status === "refused") {
      log.error("The session file could not be read; nothing of its earlier turns is known.", { session: scope.session, path, reason: read.reason });
      return new SessionFile(this.#fileDeps, backing(), scope, path, undefined, [], true, true, { reason: read.reason });
    }
    const carry = { file: { path, bytes: Buffer.byteLength(read.text, "utf8"), hash: createHash("sha256").update(read.text, "utf8").digest("hex") }, text: read.text };
    return this.#parsed(scope, path, read.text, backing(carry));
  }

  /**
   * The file of an earlier build a session's database lines were carried from, against what was
   * carried (its last piece that names it): whole lines the file gained past the bytes carried are
   * kept in the database as a piece of their own, naming the file as far as they reach, and given
   * back (`tail`); a file whose bytes up to there are not what was carried, or that is shorter, is
   * logged and given back as `drift`. A file that is gone, or cannot be read, leaves the database's
   * lines as they are. The file is never written.
   */
  async #carriedNow(scope: RunScope, root: string, pieces: readonly SessionPiece[]): Promise<{ tail?: string; drift?: CarriedDrift }> {
    const { files, log, database } = this.#d;
    const carried = pieces.findLast((piece) => piece.carried !== undefined)?.carried;
    if (carried === undefined || database === undefined) return {};
    let read: FileRead;
    try {
      read = await files.read(scope, carried.path);
    } catch {
      return {};
    }
    if (read.status !== "read") return {};
    const bytes = Buffer.from(read.text, "utf8");
    const hashOf = (upTo: number): string => createHash("sha256").update(bytes.subarray(0, upTo)).digest("hex");
    if (bytes.length >= carried.bytes && hashOf(carried.bytes) === carried.hash) {
      // Only whole lines: a line the earlier build is still writing waits for its end.
      const end = bytes.lastIndexOf(0x0a);
      if (end + 1 <= carried.bytes) return {};
      const tail = bytes.subarray(carried.bytes, end + 1).toString("utf8");
      await database.append(scope, root, tail, { path: carried.path, bytes: end + 1, hash: hashOf(end + 1) });
      return { tail };
    }
    const drift: CarriedDrift = { path: carried.path, carried, bytes: bytes.length, hash: hashOf(bytes.length) };
    log.warn("A session file of an earlier build changed after it was carried into its database; the database's lines stand and its change is not taken in.", { session: scope.session, path: carried.path, carriedBytes: carried.bytes, bytes: drift.bytes });
    return { drift };
  }

  /** A session's file from its lines as read, its lines going to `backing` from then on. */
  #parsed(scope: RunScope, path: string, text: string, backing: Backing): SessionFile {
    const parsed = parseSession(text);
    if (parsed.unread.length > 0) this.#d.log.warn("Lines of the session file could not be read and are passed over.", { session: scope.session, path, lines: parsed.unread });
    const file = new SessionFile(this.#fileDeps, backing, scope, path, parsed.header, parsed.entries, true, text !== "" && !text.endsWith("\n"), parsed.unread.length > 0 ? { lines: parsed.unread } : undefined);
    file.chars = text.length;
    return file;
  }
}
