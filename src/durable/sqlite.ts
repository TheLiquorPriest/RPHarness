// How a database of the durable layer is opened and copied: a root session's (a chat's, a job's, a
// talk's), the telemetry file beside it, and the copies made of them. Each is a `DatabaseSync` of
// `node:sqlite` that this file opens and prepares, handed to Pi's own adapter class, chord's
// `NodeSqliteDatabase` (one connection, every operation in call order behind its queue, a transaction
// holding the queue until it settles, prepared statements cached by their text, a checkpoint of the log
// at close), which pi durable's `SqliteStorage` is built over. No adapter of the harness's own stands
// between them: Pi's class is what a seat, the kit and the carry hold. Nothing of the durable layer
// opens a database through Bun's own SQLite binding; Bun's two bindings run on one SQLite library in
// the process (one `sqlite_source_id`, and a lock one holds refuses the other). It needs a Bun whose
// `node:sqlite` frees the file at `close()`, which is Bun 1.4.4 and after (`BUN_FLOOR`): in 1.4.0 to
// 1.4.3 a closed connection stayed open, its lock held and its `-wal` left, until every statement
// prepared on it was collected, and Pi's class caches the statements it prepares. A harness made with a
// place for databases on disk refuses an earlier Bun at once (`requireBunFloor`, `BunTooOld`).
//
// What stays the harness's is what Pi's open function and class cannot do, each with its case:
// - The open and what it sets (`openSeatDatabase`). Pi's open function (`openNodeSqliteDatabase`) has no
//   option for a page size, none for `synchronous` (it always runs `synchronous = NORMAL`) and none for
//   a hold, and its first statement fixes the page size at SQLite's own. Its class's constructor takes
//   a connection that is already prepared and sets nothing back (read back after the storage opened and
//   after commits). So the connection is opened here, in this order: no wait for a lock; on a new file
//   its page size and `auto_vacuum = INCREMENTAL` (a file that is there keeps its own: the forget gives
//   its room back with `incremental_vacuum`, which a file made without it takes as nothing); the hold
//   (`locking_mode = EXCLUSIVE`); WAL; the hold taken at once (`BEGIN EXCLUSIVE`); the wait for a lock
//   as the user's setting gives it; `synchronous` as the user's setting gives it; `secure_delete = ON`
//   (Pi's open leaves SQLite's own, which does not overwrite what is deleted); the checkpoint pages
//   (`durable.checkpointPages`; none: only at close).
// - The refusal by its name (`SeatHeld`, `seat_held`). Where another process holds the file, node:sqlite
//   says `ERR_SQLITE_ERROR` (`errcode` 5), a word for any SQLite fault, and Pi's open function waits its
//   busy timeout twice over before it says so (about ten seconds at its default). Here the wait is none
//   until the hold is taken, so a second process is refused at once, and by the same code whether the
//   holder is this build or an earlier one.
// - The open to read alone (`readOnly`). Pi's `mode: "read-only"` cannot open a database a clean close
//   left (no `-wal`, no `-shm`: `unable to open database file`), so a reader opens the file to write,
//   held alone as a writer is, and wraps it in the class's `"read-only"` mode: its transaction is
//   `BEGIN`, where a read-write wrapper's `BEGIN IMMEDIATE` fails under `query_only` (half of pi
//   durable's own read cases did). The seat then sets `query_only` once pi durable's storage has opened.
// - The copy between two commits (`copyInto`). Pi's class has no copy; a `VACUUM INTO` asked through its
//   own queue waits for the transaction under way and runs before the next.
// - The three copies of a file, which open the file themselves and so are not the class's to make:
//   `copyEarlier` (an earlier build's database and its log, copied byte for byte and never opened),
//   `copyDatabase` (a database nothing of this process holds, held alone while it is copied) and
//   `copyShared` (a database beside its writer).
//
// A clean close leaves only the database file. The SQLite macOS ships keeps a database's `-wal` and
// `-shm` by default (persistent WAL), which the harness's own adapter turned off with a file control on
// each connection; `node:sqlite` has none, and does not need it: Bun's node:sqlite clears persistent
// WAL itself at every open, and Pi's class folds the log into the file at close (`wal_checkpoint
// (TRUNCATE)`). The telemetry file, which a reader that may not write opens, is left as one file by a
// `journal_mode = DELETE` at its close (`seats.ts`). `test/durable/sqlite-files.test.ts` holds that a
// seat's database and the telemetry file beside it leave nothing else after a clean close, and that a
// database a killed process left is recovered at the next open.
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { SeatDatabase } from "./work-observation";

/** How a database is opened: SQLite's own pacing and safety, as the user's `durable` settings give them. */
export interface SqliteOptions {
  /** The page size a database made now is given; none: SQLite's own. One that is there keeps its own. */
  pageBytes?: number;
  /** `synchronous`: `normal` may lose the last commits to a power loss or a crash of the machine (never to one of the process); `full` syncs each commit, slower. */
  synchronous: "normal" | "full";
  /** How long a statement waits for a lock another connection holds; none: no limit. */
  busyTimeoutMs?: number;
  /** How many pages the WAL grows to before SQLite folds it into the file; none: only at close. */
  checkpointPages?: number;
  /** Opened to read alone: nothing is made, written or locked against a writer. */
  readOnly?: boolean;
  /** Read by other processes while it is written (the telemetry beside a database, which a host that only looks reads): never held alone. */
  shared?: boolean;
}

/**
 * A database another process has open (`code` `seat_held`): one process writes a root session's
 * database at a time, and a second is refused at once rather than taking the first one's work.
 */
export class SeatHeld extends Error {
  readonly code = "seat_held";
  constructor(readonly path: string) {
    super(`Another process has this session's database open, so it cannot be opened here as well: ${path}. Close the other process (an RPH running on the same folder) and try again.`);
  }
}

/**
 * The first Bun whose `node:sqlite` frees a database at `close()`. `package.json`'s `engines.bun` says
 * `>=` this, and `test/durable/bun-floor.test.ts` holds the two equal.
 */
export const BUN_FLOOR = "1.4.4";

/**
 * The Bun this runs on is below `BUN_FLOOR` (`code` `bun_too_old`), said to the person who started the
 * program: what it needs, what it runs on, and that updating Bun mends it.
 */
export class BunTooOld extends Error {
  readonly code = "bun_too_old";
  constructor(readonly have: string) {
    super(`RPH needs Bun ${BUN_FLOOR} or later to keep its databases, and this is running on Bun ${have}. Before ${BUN_FLOOR}, Bun's node:sqlite leaves a database it has closed locked, with its log beside it, and the next open is refused as if another process held it. Updating Bun (bun upgrade) mends it.`);
  }
}

/**
 * Whether a Bun version is below `BUN_FLOOR`: the three numbers are compared as numbers (1.4.10 is
 * after 1.4.4), a build's `+` suffix is not read, and a `-` suffix (a canary) puts the version before
 * its own release, as semver does. A text that is not a version is below.
 */
export function bunBelowFloor(version: string): boolean {
  const read = /^(\d+)\.(\d+)\.(\d+)(-[^+]*)?(\+.*)?$/.exec(version);
  if (read === null) return true;
  const have = [Number(read[1]), Number(read[2]), Number(read[3])];
  const need = BUN_FLOOR.split(".").map(Number);
  for (let at = 0; at < 3; at++) if (have[at] !== need[at]) return have[at]! < need[at]!;
  return read[4] !== undefined;
}

/** Throws `BunTooOld` where `version` (the Bun this runs on) is below `BUN_FLOOR`. */
export function requireBunFloor(version: string = process.versions.bun): void {
  if (bunBelowFloor(version)) throw new BunTooOld(version);
}

/**
 * A database below the schema of the pi durable this build runs on, which could not be copied
 * before pi durable moved it on (`code` `seat_copy_failed`): `path` is the database, `to` the copy
 * that was being made, `cause` what stopped it. Nothing of the database was changed, and the next
 * open tries the copy again.
 */
export class SeatCopyFailed extends Error {
  readonly code = "seat_copy_failed";
  constructor(
    readonly path: string,
    readonly to: string,
    cause: unknown,
  ) {
    super("seat_copy_failed", { cause });
  }
}

/**
 * A database below the schema of the pi durable this build runs on, opened to read alone (`code`
 * `seat_behind`): pi durable would move it on at its open, which a reader never does. `version` is
 * its schema, `current` pi durable's. Nothing of it was changed; it is read once a writer has
 * opened it.
 */
export class SeatBehind extends Error {
  readonly code = "seat_behind";
  constructor(
    readonly path: string,
    readonly version: number,
    readonly current: number,
  ) {
    super("seat_behind");
  }
}

/**
 * A database below the schema of the pi durable this build runs on, which pi durable refused to move
 * on (`code` `seat_migration_refused`): `version` is its schema, `current` pi durable's, `cause` pi
 * durable's own refusal, whole. Its migration is one transaction, so nothing of it was changed, and
 * its copy as it stood stands beside it.
 */
export class SeatMigrationRefused extends Error {
  readonly code = "seat_migration_refused";
  constructor(
    readonly path: string,
    readonly version: number,
    readonly current: number,
    cause: unknown,
  ) {
    super("seat_migration_refused", { cause });
  }
}

/** Whether SQLite refused for a lock another connection holds (`SQLITE_BUSY` or `SQLITE_LOCKED`, whatever their extended code). */
function isBusy(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("errcode" in error) || typeof error.errcode !== "number") return false;
  const primary = error.errcode & 0xff;
  return primary === 5 || primary === 6;
}

/** What is said of a file that is not there where a reader or a copy is not to make one (`DatabaseSync` makes what is missing). */
function missing(path: string): Error {
  return new Error(`unable to open database file: ${path}`);
}

/** The databases opened to read alone, which a copy lets write its file for the time it takes (`copyInto`). */
const READERS = new WeakSet<NodeSqliteDatabase>();

/**
 * Opens (and makes, with its folder) the database at `path`, as pi durable's storage takes one: Pi's
 * `NodeSqliteDatabase` over a `DatabaseSync` prepared here. One made now has pages of `pageBytes`,
 * where given, and gives back the room of what is taken out of it (`auto_vacuum = INCREMENTAL`). It is
 * held alone for as long as it is open (`locking_mode = EXCLUSIVE`, taken at once): a second process's
 * open is refused with `SeatHeld`. What it deletes is overwritten with zeros (`secure_delete`).
 * Opened `readOnly`, a database that is not there is not made; it is held alone the same, and one
 * another process holds is refused the same. Its opener makes it `query_only` once pi durable's
 * storage has opened it (which checks its schema in a transaction that changes nothing of a database
 * of this pi durable). SQLite cannot open a WAL database it may not write to once its `-wal` and
 * `-shm` are gone, as a clean close leaves it, so a reader opens it to write.
 */
export function openSeatDatabase(path: string, options: SqliteOptions): NodeSqliteDatabase {
  const readOnly = options.readOnly === true;
  if (readOnly) {
    if (!existsSync(path)) throw missing(path);
  } else mkdirSync(dirname(path), { recursive: true });
  const made = !existsSync(path);
  // Held alone from the first statement that takes the lock until it closes; asked once, at once, so a second process is told now, whichever statement meets its lock first.
  const raw = new DatabaseSync(path, { timeout: 0 });
  try {
    if (made && options.pageBytes !== undefined) raw.exec(`PRAGMA page_size = ${Math.trunc(options.pageBytes)}`);
    // Set before its first page, as its page size is: the room of what a forget takes out of it is given back as it goes (`PRAGMA incremental_vacuum`).
    if (made && !readOnly && options.shared !== true) raw.exec("PRAGMA auto_vacuum = INCREMENTAL");
    if (options.shared !== true) raw.exec("PRAGMA locking_mode = EXCLUSIVE");
    if (!readOnly) raw.exec("PRAGMA journal_mode = WAL");
    if (options.shared !== true) {
      raw.exec("BEGIN EXCLUSIVE");
      raw.exec("COMMIT");
    }
  } catch (error) {
    raw.close();
    throw isBusy(error) ? new SeatHeld(path) : error;
  }
  raw.exec(`PRAGMA busy_timeout = ${options.busyTimeoutMs ?? 2_147_483_647}`);
  raw.exec(`PRAGMA synchronous = ${options.synchronous === "full" ? "FULL" : "NORMAL"}`);
  // What is deleted is overwritten with zeros, not only unlinked, from the first delete on (a page let go as well as a row). Set here at every open, so no SQLite build's own default matters: a forget leaves no words of what it took in the file, nor what an earlier delete let go of.
  raw.exec("PRAGMA secure_delete = ON");
  raw.exec(`PRAGMA wal_autocheckpoint = ${options.checkpointPages ?? 0}`);
  const db = new SeatDatabase(raw, readOnly ? "read-only" : "read-write");
  if (readOnly) READERS.add(db);
  return db;
}

/**
 * A copy of the database as its last commit left it, written whole to `to` (`VACUUM INTO`: a plain
 * database, in rollback mode, with no `-wal` beside it), in the connection's own queue: after the
 * transaction under way, before the next, so no commit is torn and none waits longer than the copy.
 * A reader's lets the copy write its file, and changes nothing of its own.
 */
export function copyInto(db: NodeSqliteDatabase, to: string): Promise<void> {
  if (!READERS.has(db)) return db.run("VACUUM INTO ?", to);
  const copy = db.exec(`PRAGMA query_only = 0; VACUUM INTO '${to.replaceAll("'", "''")}'; PRAGMA query_only = 1`);
  return copy.catch(async (error: unknown) => {
    await db.exec("PRAGMA query_only = 1");
    throw error;
  });
}

/** An earlier build's database that changed while it was copied (a process of that build writing it): the harness's own finding, a code and its path, which the host words. */
export class EarlierChanged extends Error {
  readonly code = "seat_changed_in_copy";
  readonly path: string;

  constructor(path: string) {
    super(`The earlier database ${path} changed while it was copied.`);
    this.name = "EarlierChanged";
    this.path = path;
  }
}

/**
 * A copy of an earlier build's database at `path`, written whole to `to` without ever opening the
 * earlier file: the file, and its `-wal` and `-shm` where they stand (as a killed process leaves
 * them), are copied byte for byte beside `to`, checked unchanged by their size and time from before
 * the copy to after it, and only the copy is opened, its log folded into it and emptied, so what the
 * log held is in it. The earlier files and their folder are left as they were, byte for byte and
 * name for name, and need not be writable. Refused where they changed during the copy (a process of
 * an earlier build writing them): carried at the next open. Answers the SHA-256 of what was copied,
 * the file and its log, read from the copy (a clone on APFS shares the earlier file's blocks and not
 * their cache, so the read brings in what the carry reads next); with `hashed` false, nothing is
 * hashed (a copy looked into for its keys alone).
 */
export function copyEarlier(path: string, to: string): string;
export function copyEarlier(path: string, to: string, hashed: false): void;
export function copyEarlier(path: string, to: string, hashed = true): string | void {
  const parts = ["", "-wal", "-shm"];
  const state = (): string => JSON.stringify(parts.map((suffix) => {
    const one = statSync(`${path}${suffix}`, { throwIfNoEntry: false });
    return one === undefined ? null : [one.size, one.mtimeMs, one.ino];
  }));
  const before = state();
  for (const suffix of parts) {
    rmSync(`${to}${suffix}`, { force: true });
    if (!existsSync(`${path}${suffix}`)) continue;
    copyFileSync(`${path}${suffix}`, `${to}${suffix}`);
    // The copy is the chat's to write, whatever the earlier file's mode (a copy keeps it: one read-only is common).
    chmodSync(`${to}${suffix}`, 0o600);
  }
  // What was copied, its file and its log: the same bytes are the same database.
  const hash = hashed ? new Bun.CryptoHasher("sha256") : undefined;
  if (hash !== undefined) {
    // Read a piece at a time: the file may be larger than the memory the process may take.
    const piece = Buffer.allocUnsafe(1 << 20);
    for (const suffix of ["", "-wal"]) {
      if (!existsSync(`${to}${suffix}`)) continue;
      const fd = openSync(`${to}${suffix}`, "r");
      try {
        for (let read = readSync(fd, piece); read > 0; read = readSync(fd, piece)) hash.update(piece.subarray(0, read));
      } finally {
        closeSync(fd);
      }
    }
  }
  if (state() !== before) {
    for (const suffix of parts) rmSync(`${to}${suffix}`, { force: true });
    throw new EarlierChanged(path);
  }
  if (!existsSync(to)) throw missing(to);
  // The copy's own: its log folded in, and the copy made a file of one piece (no log of its own), which a read alone can open as `copyInto`'s copies are.
  const db = new DatabaseSync(to);
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.exec("PRAGMA journal_mode = DELETE");
  } finally {
    db.close();
  }
  return hash?.digest("hex");
}

/**
 * A copy of the database at `path`, which nothing of this process holds, written whole to `to` as
 * `copyInto` writes one: the file is opened for the copy alone, held alone while it is read (one
 * another process holds is refused with `SeatHeld`), and closed. Nothing of it is made or changed,
 * but that SQLite folds what a crash left in its `-wal` into it, as every open of it would.
 */
export function copyDatabase(path: string, to: string): void {
  if (!existsSync(path)) throw missing(path);
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    try {
      db.exec("PRAGMA locking_mode = EXCLUSIVE");
      db.exec("BEGIN EXCLUSIVE");
      db.exec("COMMIT");
    } catch (error) {
      throw isBusy(error) ? new SeatHeld(path) : error;
    }
    db.prepare("VACUUM INTO ?").run(to);
  } finally {
    db.close();
  }
}

/**
 * A copy of a database opened shared (`SqliteOptions.shared`), written whole to `to` (`VACUUM INTO`)
 * beside its writer, as its last commit left it; nothing where there is none at `path`.
 */
export function copyShared(path: string, to: string): void {
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path);
  try {
    db.prepare("VACUUM INTO ?").run(to);
  } finally {
    db.close();
  }
}
