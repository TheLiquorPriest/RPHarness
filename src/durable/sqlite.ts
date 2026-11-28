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
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/pi-durable/storage/sqlite";

/** How many pages the WAL grows to before SQLite folds it into the file, as chord's own adapter has it. */
const WAL_CHECKPOINT_PAGES = 1_000;
/** How long a statement waits for a lock another connection holds, as chord's own adapter has it. */
const BUSY_TIMEOUT_MS = 5_000;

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

class BunSqliteDatabase extends Executor implements SqliteDatabase {
  readonly #line: Line;
  #closed = false;

  constructor(db: Database) {
    const line = new Line();
    super(db, new Map(), (operation) => line.run(operation));
    this.#line = line;
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.#line.run(async () => {
      this.db.exec("BEGIN IMMEDIATE");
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

/** Opens (and makes, with its folder) the database at `path`, as pi durable's storage takes one; one made now has pages of `pageBytes`, where given. */
export function openBunSqlite(path: string, pageBytes?: number): SqliteDatabase {
  mkdirSync(dirname(path), { recursive: true });
  const made = !existsSync(path);
  const db = new Database(path, { create: true });
  if (made && pageBytes !== undefined) db.exec(`PRAGMA page_size = ${Math.trunc(pageBytes)}`);
  // SQLite removes `-wal` and `-shm` itself at the last clean close, once it holds the file alone; a crash leaves them, for the next open to recover from.
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec(`PRAGMA wal_autocheckpoint = ${WAL_CHECKPOINT_PAGES}`);
  return new BunSqliteDatabase(db);
}
