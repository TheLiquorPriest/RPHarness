// A root session's database on Bun's own SQLite (build 2's design, §3): chord's portable facade
// (`SqliteDatabase`), which pi durable's `SqliteStorage` is built over, kept as chord's own Node
// adapter keeps it: one connection, every operation in call order behind one queue, a transaction
// holding the queue until it settles, prepared statements cached by their text, WAL with
// `synchronous = NORMAL`, and a checkpoint of the WAL into the file at close. A database made now
// is given its page size before anything is written to it, WAL included: SQLite fixes the size
// with the first page it writes, and a database that is there keeps its own. Its WAL and shared
// memory files are SQLite's own to remove when the last connection closes cleanly: the SQLite macOS
// ships keeps them by default (persistent WAL), so that is turned off on every connection, and a
// clean close leaves the database file alone.
import { constants, Database, type Statement } from "bun:sqlite";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/pi-durable/storage/sqlite";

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

function isBusy(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "SQLITE_BUSY" || code === "SQLITE_LOCKED" || (error instanceof Error && /database is locked|SQLITE_BUSY/i.test(error.message));
}

/** Runs operations in call order: one waits for every operation before it, an asynchronous one until it settles. */
class Line {
  #tail: Promise<unknown> = Promise.resolve();
  #pending = 0;

  run<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.#pending === 0) {
      try {
        const done = operation();
        if (!(done instanceof Promise)) return Promise.resolve(done);
        return this.#hold(done);
      } catch (error) {
        return Promise.reject(error);
      }
    }
    this.#pending += 1;
    const done = this.#tail.then(operation);
    return this.#release(done);
  }

  #hold<T>(done: Promise<T>): Promise<T> {
    this.#pending += 1;
    return this.#release(done);
  }

  #release<T>(done: Promise<T>): Promise<T> {
    const settled = done.finally(() => {
      this.#pending -= 1;
    });
    this.#tail = settled.then(
      () => undefined,
      () => undefined,
    );
    return settled;
  }
}

class Executor implements SqliteExecutor {
  constructor(
    protected readonly db: Database,
    protected readonly statements: Map<string, Statement>,
    private readonly gate: (operation: () => unknown) => Promise<unknown>,
  ) {}

  exec(sql: string): Promise<void> {
    return this.gate(() => {
      this.db.exec(sql);
    }) as Promise<void>;
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.gate(() => {
      this.statement(sql).run(...params);
    }) as Promise<void>;
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.gate(() => Number(this.statement(sql).run(...params).changes)) as Promise<number>;
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.gate(() => (this.statement(sql).get(...params) as T | null) ?? undefined) as Promise<T | undefined>;
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.gate(() => this.statement(sql).all(...params) as T[]) as Promise<T[]>;
  }

  protected statement(sql: string): Statement {
    let statement = this.statements.get(sql);
    if (statement === undefined) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
}

export class BunSqliteDatabase extends Executor implements SqliteDatabase {
  readonly #line: Line;
  #closed = false;
  /** Whether nothing is changed from now on: a transaction then only reads, and takes no write lock. */
  #queryOnly = false;

  constructor(db: Database) {
    const line = new Line();
    super(db, new Map(), (operation) => line.run(operation));
    this.#line = line;
  }

  /** Nothing of the database is changed from now on (`query_only`): a statement that would change it fails. */
  queryOnly(): void {
    this.db.exec("PRAGMA query_only = 1");
    this.#queryOnly = true;
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.#line.run(async () => {
      this.db.exec(this.#queryOnly ? "BEGIN" : "BEGIN IMMEDIATE");
      const scope = { active: true };
      const inside = new Executor(this.db, this.statements, async (operation) => {
        if (!scope.active) throw new Error("A transaction's handle was used after the transaction ended.");
        return operation();
      });
      try {
        const result = await callback(inside);
        scope.active = false;
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        scope.active = false;
        try {
          this.db.exec("ROLLBACK");
        } catch (rollback) {
          throw new AggregateError([error, rollback], "A transaction failed and could not be rolled back.");
        }
        throw error;
      }
    });
  }

  /**
   * A copy of the database as its last commit left it, written whole to `to` (`VACUUM INTO`: a plain
   * database, in rollback mode, with no `-wal` beside it), in this connection's line: after the
   * transaction under way, before the next, so no commit is torn and none waits longer than the copy.
   * A reader's lets the copy write its file, and changes nothing of its own.
   */
  copyInto(to: string): Promise<void> {
    return this.#line.run(() => {
      if (this.#queryOnly) this.db.exec("PRAGMA query_only = 0");
      try {
        this.db.run("VACUUM INTO ?", [to]);
      } finally {
        if (this.#queryOnly) this.db.exec("PRAGMA query_only = 1");
      }
    });
  }

  close(): Promise<void> {
    return this.#line.run(() => {
      if (this.#closed) return;
      this.#closed = true;
      for (const statement of this.statements.values()) statement.finalize();
      this.statements.clear();
      try {
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        this.db.close();
      }
    });
  }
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
  // The copy's own: its log folded in, and the copy made a file of one piece (no log of its own), which a read alone can open as `copyInto`'s copies are.
  const db = new Database(to, { readwrite: true, create: false });
  try {
    db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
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
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
    db.exec("PRAGMA busy_timeout = 0");
    try {
      db.exec("PRAGMA locking_mode = EXCLUSIVE");
      db.exec("BEGIN EXCLUSIVE");
      db.exec("COMMIT");
    } catch (error) {
      throw isBusy(error) ? new SeatHeld(path) : error;
    }
    db.run("VACUUM INTO ?", [to]);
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
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.run("VACUUM INTO ?", [to]);
  } finally {
    db.close();
  }
}

/**
 * Opens (and makes, with its folder) the database at `path`, as pi durable's storage takes one; one
 * made now has pages of `pageBytes`, where given, and gives back the room of what is taken out of it
 * (`auto_vacuum = INCREMENTAL`). It is held alone for as long as it is open
 * (`locking_mode = EXCLUSIVE`, taken at once): a second process's open is refused with `SeatHeld`.
 * What it deletes is overwritten with zeros (`secure_delete`).
 * Opened `readOnly`, a database that is not there is not made; it is held alone the same, and one
 * another process holds is refused the same. Its opener makes it `queryOnly` once pi durable's
 * storage has opened it (which checks its schema in a transaction that changes nothing of a
 * database of this pi durable). SQLite cannot open a WAL database it may not write to once its
 * `-wal` and `-shm` are gone, as a clean close leaves it, so a reader opens it to write.
 */
export function openBunSqlite(path: string, options: SqliteOptions): BunSqliteDatabase {
  const readOnly = options.readOnly === true;
  if (!readOnly) mkdirSync(dirname(path), { recursive: true });
  const made = !existsSync(path);
  const db = new Database(path, { readwrite: true, create: !readOnly });
  // SQLite removes `-wal` and `-shm` itself at the last clean close, once it holds the file alone; a crash leaves them, for the next open to recover from.
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  // Held alone from the first statement that takes the lock until it closes; asked once, at once, so a second process is told now, whichever statement meets its lock first.
  db.exec("PRAGMA busy_timeout = 0");
  try {
    if (made && options.pageBytes !== undefined) db.exec(`PRAGMA page_size = ${Math.trunc(options.pageBytes)}`);
    // Set before its first page, as its page size is: the room of what a forget takes out of it is given back as it goes (`PRAGMA incremental_vacuum`).
    if (made && !readOnly && options.shared !== true) db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    if (options.shared !== true) db.exec("PRAGMA locking_mode = EXCLUSIVE");
    if (!readOnly) db.exec("PRAGMA journal_mode = WAL");
    if (options.shared !== true) {
      db.exec("BEGIN EXCLUSIVE");
      db.exec("COMMIT");
    }
  } catch (error) {
    db.close();
    throw isBusy(error) ? new SeatHeld(path) : error;
  }
  db.exec(`PRAGMA busy_timeout = ${options.busyTimeoutMs ?? 2_147_483_647}`);
  db.exec(`PRAGMA synchronous = ${options.synchronous === "full" ? "FULL" : "NORMAL"}`);
  // What is deleted is overwritten with zeros, not only unlinked, from the first delete on (a page let go as well as a row). Set here at every open, so no SQLite build's own default matters: a forget leaves no words of what it took in the file, nor what an earlier delete let go of.
  db.exec("PRAGMA secure_delete = ON");
  db.exec(`PRAGMA wal_autocheckpoint = ${options.checkpointPages ?? 0}`);
  return new BunSqliteDatabase(db);
}
