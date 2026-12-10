// A root session's database as an earlier build wrote it, kept before pi durable moves it on. pi
// durable's `SqliteStorage.open` brings every database it opens to the schema of its own version,
// in one transaction (`applySqliteMigrations`, keeping the version in its `durable_schema` table):
// a forward change to a user's data, made by pi. Before it, a database below that schema is copied
// beside itself as it stands: `rph.sqlite` at schema 2 is kept as `rph.schema-2.sqlite`. The copy is
// made anew at every open that finds the database below the schema, so it is always the database as
// it stood just before the migration that moves it: one a refused migration left, after which an
// earlier build wrote on at the old schema, would be stale, and whatever else stood under the copy's
// name (an empty file, another database) would not be the copy at all.
//
// pi durable gives its own schema's version (`CURRENT_SQLITE_SCHEMA_VERSION`) and no reader of a
// database's: the version is read from the table its migrations keep, by the name pi durable keeps
// for good (its `schema.ts`: an existing name is never changed). The copy is made by SQLite through
// the database's own connection (`copyInto`, over Pi's `NodeSqliteDatabase`), which holds the file alone, and put
// in place on pi durable's own file system (`NodeExecutionEnv`): written under another name, its
// content flushed, put over whatever stood under the copy's name in one rename, and the folder
// flushed, so a crash or a power loss never leaves a part of a copy under the copy's name. A copy
// that could not be made leaves nothing of itself under the other name, as far as that can be done.
//
// A reader moves nothing on: a database below the schema, opened to read alone, is refused
// (`SeatBehind`), and is read once a writer has opened it. A copy that cannot be made or put in
// place (a folder stands under its name, the disk is full) refuses the open (`SeatCopyFailed`)
// before pi durable has touched the database.
import { basename, dirname, extname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import type { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { copyInto, SeatBehind, SeatCopyFailed } from "./sqlite";

/** The table pi durable's SQLite migrations keep their version in (no prefix: RPH gives none). */
const SCHEMA_TABLE = "durable_schema";

/** The schema version a database holds, as pi durable's migrations wrote it; none where they never ran on it (a database made now). */
export async function schemaVersion(db: NodeSqliteDatabase): Promise<number | undefined> {
  const table = await db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", SCHEMA_TABLE);
  if (table === undefined) return undefined;
  return (await db.get<{ version: number }>(`SELECT version FROM ${SCHEMA_TABLE} WHERE singleton = 1`))?.version;
}

/** Where the database at `file` is kept as it stood at schema `version`: beside it, `<stem>.schema-<version><extension>`. */
export function keptAs(file: string, version: number): string {
  const extension = extname(file);
  return join(dirname(file), `${basename(file, extension)}.schema-${version}${extension}`);
}

/**
 * Before pi durable's storage opens the database at `file` (held alone through `db`): where it is
 * below pi durable's schema, a copy of it as it stands now is put beside it, over whatever stood
 * under the copy's name; a reader is refused. Answers the schema it stands at where pi durable's
 * open is to move it on; none where it is not.
 */
export async function keepBeforeMigration(db: NodeSqliteDatabase, file: string, readOnly: boolean): Promise<number | undefined> {
  const version = await schemaVersion(db);
  if (version === undefined || version >= CURRENT_SQLITE_SCHEMA_VERSION) return undefined;
  if (readOnly) throw new SeatBehind(file, version, CURRENT_SQLITE_SCHEMA_VERSION);
  const to = keptAs(file, version);
  const files = new NodeExecutionEnv({ cwd: dirname(file) });
  // Under no caller's context: the copy is made before the seat opens, whole, and nothing that asked for the open waits on it alone.
  const context = BACKGROUND_CONTEXT;
  const making = `${to}.copying`;
  /** Whether this open writes under the other name: what it writes there is its own to take away. */
  let writing = false;
  try {
    getOrThrow(await files.remove(making, { force: true }, context));
    writing = true;
    await copyInto(db, making);
    getOrThrow(await files.flushFile(making, context));
    getOrThrow(await files.renameFile(making, to, context));
    writing = false;
    getOrThrow(await files.flushDir(dirname(to), context));
  } catch (cause) {
    // What it wrote under the other name goes with it; where even that cannot be done (a full disk may refuse it too), the next open removes it first.
    if (writing) await files.remove(making, { force: true }, context);
    throw new SeatCopyFailed(file, to, cause);
  }
  return version;
}
