// A root session's database as an earlier build wrote it, on pi durable 1.7.0 (`fixtures/pi-schema-2/`,
// made by `fixtures/make-pi-schema.ts`), opened by this build: pi durable moves it to its own schema at
// the open, and before that the harness keeps a copy of it as it stood just then, beside it, made anew
// at each such open over whatever stood under the copy's name. A copy that cannot be made or put in
// place refuses the open, changes nothing and leaves nothing of itself; a reader never moves a database on. The fixture
// is copied out before it is opened, so the committed file is never written; as it is laid, each ledger
// that names a model is given an earlier spend, so that what the next run adds to it shows. Every text is invented.
import { constants, Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { Seat } from "../../src/durable/seat";
import { SeatBehind, SeatCopyFailed, type SeatMigrationRefused } from "../../src/durable/sqlite";
import { CHARACTER, CHAT, request, stageAt } from "../harness/support";
import { FIXTURE_FILES, FIXTURE_REPLY } from "./fixtures/pi-schema-turn";
import { modelsNamed, rewritten, rowsOf } from "./earlier";

const FIXTURE = join(import.meta.dir, "fixtures", "pi-schema-2", "rph.sqlite");
/** Pi durable's tables, every row of which a copy keeps as the database held it. */
const TABLES = ["durable_schema", "durable_metadata", "record_ids", "conversations", "entries", "tasks", "submissions", "documents", "document_revisions"];
/** The ledger of the scene's conversation, the one the session's next turn goes on. */
const SCENE_LEDGER = 17;
/** The spend an earlier build kept in a ledger, on the model it ran on. */
const SPENT = { models: { "rig/scripted": { input: 1_200, output: 300, cacheRead: 800, cacheWrite: 200, totalTokens: 2_500, cost: { input: 0.0036, output: 0.0045, cacheRead: 0.00024, cacheWrite: 0.00075, total: 0.00909 } } }, tools: {} };
/** The next turn's one call, its usage as the provider gave it, on a connection with no price. */
const CALL = { input: 400, output: 100, cacheRead: 300, cacheWrite: 50 };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-pi-schema-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The fixture, copied to `folder/rph.sqlite`, every ledger that names a model holding `SPENT`. */
async function laid(folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const file = join(folder, "rph.sqlite");
  await copyFile(FIXTURE, file);
  const db = new Database(file);
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    db.query("UPDATE document_revisions SET content = ? WHERE content LIKE '%\"rig/scripted\"%' AND document_id IN (SELECT id FROM documents WHERE kind = '\"pi.usage\"')").run(JSON.stringify(SPENT));
  } finally {
    db.close();
  }
  return file;
}

/** A ledger's latest state, read once nothing holds the database. */
function ledger(file: string, id: number): unknown {
  const db = new Database(file);
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    return JSON.parse(db.query<{ content: string }, [number]>("SELECT content FROM document_revisions WHERE document_id = ? ORDER BY seq DESC LIMIT 1").get(id)!.content);
  } finally {
    db.close();
  }
}

/** Reads a database that nothing holds: its schema version and every row of pi durable's tables. */
function contents(file: string): { version: number | undefined; rows: Record<string, unknown[]> } {
  const db = new Database(file);
  // Its `-wal` and `-shm` go at the close, as the harness's own connections leave them.
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    const version = db.query<{ version: number }, []>("SELECT version FROM durable_schema WHERE singleton = 1").get()?.version;
    const rows: Record<string, unknown[]> = {};
    for (const table of TABLES) rows[table] = db.query(`SELECT * FROM ${table} ORDER BY rowid`).all();
    return { version, rows };
  } finally {
    db.close();
  }
}

function open(file: string, readOnly = false): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined, ...(readOnly ? { readOnly: true } : {}) });
}

test("a database pi durable 1.7.0 wrote is kept beside itself as it stood, then opened on this pi durable, and its session goes on", async () => {
  const before = contents(await laid(join(dir, "before")));
  expect(before.version).toBe(2);
  // The same database as this build opens it, moved to this pi durable's schema, before anything runs on it: every conversation on the seat's own model of that build.
  const opened = await laid(join(dir, "opened"));
  await (await open(opened)).close();
  const rested = rowsOf(opened);
  const named = await modelsNamed(opened);
  expect(named.length).toBeGreaterThan(1);
  expect(new Set(named)).toEqual(new Set(["rph/seat"]));
  expect(ledger(opened, SCENE_LEDGER)).toEqual(SPENT);
  // At the chat's place: a chat's database an earlier pi durable wrote.
  const folder = join(dir, "files", "chats", CHARACTER, CHAT);
  const file = await laid(folder);
  const s = await stageAt(dir, { durable: true, files: FIXTURE_FILES, answers: [{ pieces: [{ text: "<reply>She climbs back to the near ledge.</reply>" }], usage: CALL }] });
  try {
    const { outcome, sink } = await s.turn(request("t2", { lead: "chief" }));
    expect(outcome.status).toBe("released");
    expect(sink.text).toBe("She climbs back to the near ledge.");
    await s.harness.close();

    // The copy is the database as the earlier build left it, every row; the database is at this pi durable's schema.
    expect(contents(join(folder, "rph.schema-2.sqlite"))).toEqual(before);
    expect(contents(file).version).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
    // Beside them, the telemetry of the session's work on this build; the copy has none.
    expect((await readdir(folder)).filter((name) => name.startsWith("rph.")).sort()).toEqual(["rph.schema-2.sqlite", "rph.sqlite", "rph.sqlite.telemetry"]);

    // The session's conversation is the one the earlier build made: its first turn and this one are in it.
    const seat = await open(file);
    try {
      const scene = await seat.find("s1", BACKGROUND_CONTEXT);
      expect(scene).toBeDefined();
      const entries = await (await seat.harness.conversation(scene!, BACKGROUND_CONTEXT))!.entries({ order: "ascending" }, 500, undefined, BACKGROUND_CONTEXT);
      const answers = entries.items.filter((entry) => entry.kind === "pi.assistant").map((entry) => JSON.stringify(entry.model));
      const first = answers.findIndex((text) => text.includes(FIXTURE_REPLY));
      const second = answers.findIndex((text) => text.includes("She climbs back to the near ledge."));
      expect(first).toBeGreaterThanOrEqual(0);
      expect(second).toBeGreaterThan(first);
    } finally {
      await seat.close();
    }
    // The scene's conversation went on on the real model; every other, at rest, names the model it ran on. Nothing the earlier build wrote is rewritten but the scene's run state, which its run moves on.
    expect((await modelsNamed(file)).sort()).toEqual([...named.slice(1), `rig/${s.model.model.id}`].sort());
    // The ledger keeps its latest state alone: the next run's spend moves its row, and nothing of what was there goes.
    expect(rewritten(rested, rowsOf(file))).toEqual({ conversations: [], entries: [], documents: [], document_revisions: ["pi.usage", "pi.live"], tasks: [], submissions: [] });
    // The scene's ledger is the earlier spend with the call's tokens added, its cost the earlier cost, the call counted as one no price was known for.
    expect(ledger(file, SCENE_LEDGER)).toEqual({ models: { "rig/scripted": { input: 1_600, output: 400, cacheRead: 1_100, cacheWrite: 250, totalTokens: 3_350, cost: { input: 0.0036, output: 0.0045, cacheRead: 0.00024, cacheWrite: 0.00075, total: 0.00909, unpriced: 1 } } }, tools: {} });
  } finally {
    await s.close();
  }
});

test("a database moved on is not copied again when opened again; a database this pi durable made is never copied", async () => {
  const file = await laid(join(dir, "old"));
  await (await open(file)).close();
  const kept = join(dir, "old", "rph.schema-2.sqlite");
  const made = await stat(kept);
  const bytes = await readFile(kept);
  await (await open(file)).close();
  const again = await stat(kept);
  expect([again.ino, again.mtimeMs]).toEqual([made.ino, made.mtimeMs]);
  expect(await readFile(kept)).toEqual(bytes);
  expect((await readdir(join(dir, "old"))).sort()).toEqual(["rph.schema-2.sqlite", "rph.sqlite"]);

  const fresh = join(dir, "new", "rph.sqlite");
  await (await open(fresh)).close();
  await (await open(fresh)).close();
  expect(await readdir(join(dir, "new"))).toEqual(["rph.sqlite"]);
});

test("a copy that cannot be made refuses the open with seat_copy_failed and changes nothing; once its cause is gone, the database opens", async () => {
  const folder = join(dir, "s");
  const file = await laid(folder);
  const before = contents(join(dir, "s", "rph.sqlite"));
  // Something not the harness's stands where the copy is written: a folder, which is not removed.
  const blocking = join(folder, "rph.schema-2.sqlite.copying");
  await mkdir(blocking);
  await writeFile(join(blocking, "kept.txt"), "not the harness's");
  const refused = await open(file).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(SeatCopyFailed);
  expect(refused as SeatCopyFailed).toMatchObject({ code: "seat_copy_failed", path: file, to: join(folder, "rph.schema-2.sqlite") });
  expect((refused as SeatCopyFailed).cause).toBeDefined();
  expect(contents(file)).toEqual(before);
  expect((await readdir(folder)).sort()).toEqual(["rph.schema-2.sqlite.copying", "rph.sqlite"]);

  await rm(blocking, { recursive: true });
  await (await open(file)).close();
  expect(contents(join(folder, "rph.schema-2.sqlite"))).toEqual(before);
  expect(contents(file).version).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
});

test("a reader refuses a database below this pi durable's schema with seat_behind and writes nothing; once a writer has opened it, the reader reads it", async () => {
  const folder = join(dir, "s");
  const file = await laid(folder);
  const before = contents(file);
  const refused = await open(file, true).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(SeatBehind);
  expect(refused as SeatBehind).toMatchObject({ code: "seat_behind", path: file, version: 2, current: CURRENT_SQLITE_SCHEMA_VERSION });
  expect(contents(file)).toEqual(before);
  expect(await readdir(folder)).toEqual(["rph.sqlite"]);

  await (await open(file)).close();
  const reader = await open(file, true);
  try {
    expect(await reader.find("s1", BACKGROUND_CONTEXT)).toBeDefined();
  } finally {
    await reader.close();
  }
});

/** Writes to a database nothing holds, as an earlier build would. */
function written(file: string, sql: string): void {
  const db = new Database(file);
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    db.run(sql);
  } finally {
    db.close();
  }
}

test("after a refused migration and the earlier build writing on, the next open's copy is the database as it stood just before it, not the one the refusal left", async () => {
  const file = await laid(join(dir, "s"));
  const kept = join(dir, "s", "rph.schema-2.sqlite");
  const first = (contents(file).rows["documents"] as { id: number; key_value: string }[])[0]!;
  // A key with a lone surrogate: pi durable refuses to move it on, and the copy stands from that open.
  written(file, `UPDATE documents SET key_value = '"\\ud800"' WHERE id = ${first.id}`);
  expect(((await open(file).then(() => undefined, (error: unknown) => error)) as SeatMigrationRefused).code).toBe("seat_migration_refused");
  const refused = contents(kept);
  // The earlier build, gone back to, writes on at schema 2: the key mended, one document more.
  written(file, `UPDATE documents SET key_value = '${first.key_value.replaceAll("'", "''")}' WHERE id = ${first.id}`);
  written(file, "INSERT INTO record_ids (id, record_type) VALUES (900001, 'document')");
  written(file, `INSERT INTO documents (id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) SELECT 900001, kind, family, '"fixture-later"', scope_kind, owner_id, created_at, retired_at, record FROM documents WHERE id = ${first.id}`);
  const before = contents(file);
  expect(before).not.toEqual(refused);

  await (await open(file)).close();

  expect(contents(kept)).toEqual(before);
  expect(contents(file).version).toBe(CURRENT_SQLITE_SCHEMA_VERSION);
});

for (const [what, lay] of [
  ["an empty file", async (path: string) => writeFile(path, "")],
  ["another database", async (path: string) => written(path, "CREATE TABLE fixture_other (n INTEGER)")],
] as const) {
  test(`${what} under the copy's name is not taken for the copy: the copy is put over it`, async () => {
    const file = await laid(join(dir, "s"));
    const kept = join(dir, "s", "rph.schema-2.sqlite");
    await lay(kept);
    const before = contents(file);

    await (await open(file)).close();

    expect(contents(kept)).toEqual(before);
    expect((await readdir(join(dir, "s"))).sort()).toEqual(["rph.schema-2.sqlite", "rph.sqlite"]);
  });
}

test("a folder under the copy's name: the open is refused with seat_copy_failed, the database is not touched, and nothing of the copy is left", async () => {
  const folder = join(dir, "s");
  const file = await laid(folder);
  const kept = join(folder, "rph.schema-2.sqlite");
  await mkdir(kept);
  await writeFile(join(kept, "kept.txt"), "not the harness's");
  const before = contents(file);

  const refused = await open(file).then(
    () => undefined,
    (error: unknown) => error,
  );

  expect(refused).toBeInstanceOf(SeatCopyFailed);
  expect(refused as SeatCopyFailed).toMatchObject({ code: "seat_copy_failed", path: file, to: kept });
  expect(contents(file)).toEqual(before);
  // What the copy wrote under the other name went with it.
  expect((await readdir(folder)).sort()).toEqual(["rph.schema-2.sqlite", "rph.sqlite"]);
  expect(await readdir(kept)).toEqual(["kept.txt"]);
});
