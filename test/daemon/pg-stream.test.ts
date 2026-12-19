// PLAN §6. Invented shared Pi Durable seats exercise the real SQLite reader,
// PostgreSQL statement boundaries, document routing and retry receipts.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { migrateSqliteTreeToPostgres, SessionCatalog } from "../../src/daemon/index.ts";

async function fixture(run: (catalog: SessionCatalog, file: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "pg-stream-"));
  try {
    const file = join(root, "rph.sqlite");
    const index = await openNodeSqliteDatabase(join(root, "index.sqlite"));
    try {
      await index.exec("CREATE TABLE sessions(id, kind, title, scope_json, db_path, archived, created_at, updated_at, meta_json)");
      for (const [session, id] of [["north", 1], ["south", 10]]) {
        await index.run("INSERT INTO sessions VALUES (?, 'chat', '', '{}', ?, 0, 1, 2, ?)",
          session, file, JSON.stringify({ conversationId: id }));
      }
    } finally { await index.close(); }
    const catalog = await SessionCatalog.open(root);
    try { await run(catalog, file); } finally { await catalog.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function seed(file: string, large = false) {
  await (await openNodeSqliteStorage(file)).close(ctx);
  const db = await openNodeSqliteDatabase(file);
  const entries: string[] = [], revisions: string[] = [];
  try {
    await db.transaction(async tx => {
      await tx.run("UPDATE durable_metadata SET next_id='1000', next_seq=1000");
      for (const id of [1, 10]) {
        await tx.run("INSERT INTO conversations VALUES (?, NULL, NULL, ?)", id, JSON.stringify({ id }));
      }
      async function doc(id: number, kind: string, key: string, value: object, owner = 0) {
        const scope = owner ? { kind: "conversation", conversationId: owner } : { kind: "session" };
        await tx.run("INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, 1, NULL, ?)",
          id, kind, Number(!!key), key, scope.kind, owner, JSON.stringify({ id, kind, key, scope, createdAt: 1 }));
        await tx.run("INSERT INTO document_revisions VALUES (?, 1, 'base', 1, ?)", id, JSON.stringify(value));
      }
      await doc(11, "rph.key", "talk:north:guide", { id: 1 });
      await doc(12, "rph.key", "talk:south:guide", { id: 10 });
      await doc(13, "rph.said", "1:turn", { items: [{ data: { session: "south", text: "north only" } }] });
      await doc(14, "rph.said", "opaque", { items: [] });
      await tx.run("INSERT INTO document_revisions VALUES (14, 2, 'delta', 1, ?)",
        JSON.stringify([["s", ["items"], [{ data: { conversationId: 10, text: "south only" } }]]]));
      await doc(15, "rph.actors", "", { byId: {
        "actor:lead": { id: "lead", name: "Pine", conversationId: 1 },
        "actor:lead:10": { id: "lead:10", name: "Reed", conversationId: 10 },
      } });
      await doc(16, "rph.rooms", "", { byId: {
        "room:a": { id: "a", members: ["lead"] }, "room:b": { id: "b", members: ["lead:10"] },
      } });
      await doc(17, "rph.room.inbox", "actor:10", { received: 1 });
      await doc(18, "rph.inbox", "parcel", { sessionId: "north", text: "only north" });
      await doc(19, "rph.window", "", { seq: 1 }, 1);
      await doc(20, "rph.todo", "", { work: null }, 1);
      await doc(21, "rph.room.inbox", "legacy:rph.said:13", {
        legacySource: { id: 13, key: "1:turn", owner: 0 }, items: [{ data: { session: "south", text: "north only" } }],
      });
      await doc(22, "rph.shared.head", "opaque-head", { value: { cut: { scope: { sessionId: "south" } } } });
      revisions.push(JSON.stringify({ seq: 1 }));
      for (let i = 0; i < (large ? 260 : 2); i++) {
        const text = large && i >= 1 && i <= 3 ? "界".repeat(720000) : "line " + i;
        const id = 100 + i;
        const record = JSON.stringify({ id, conversationId: 1, kind: i ? "pi.assistant" : "pi.user", data: { text } });
        await tx.run("INSERT INTO entries VALUES (?, 1, NULL, ?, ?)", id, i + 2, record);
        entries.push(record);
        const content = JSON.stringify({ seq: i + 2, text });
        await tx.run("INSERT INTO document_revisions VALUES (19, ?, 'base', 1, ?)", i + 2, content);
        revisions.push(content);
      }
      await tx.run("INSERT INTO entries VALUES (500, 10, NULL, 600, ?)",
        JSON.stringify({ id: 500, conversationId: 10, kind: "pi.user", data: { text: "other" } }));
      for (const table of ["documents", "entries", "conversations"]) {
        await tx.run(`INSERT INTO record_ids SELECT id, ? FROM ${table}`, table === "entries" ? "entry" : table.slice(0, -1));
      }
    });
  } finally { await db.close(); }
  return { entries, revisions };
}

test("shared SQLite partitions isolate legacy documents and preserve paged UTF-8 history in bounded inserts", () =>
  fixture(async (catalog, file) => {
    const { entries, revisions } = await seed(file, true);
    const { sql } = catalog;
    await sql`CREATE TABLE batches (source text, n int, bytes int)`;
    for (const [table, column] of [["rph_entries", "record"], ["rph_document_revisions", "content"]]) {
      await sql.unsafe(`CREATE FUNCTION measure_${table}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO batches SELECT TG_TABLE_NAME, count(*), sum(octet_length(${column})) FROM inserted;
          RETURN NULL;
        END $$`);
      await sql.unsafe(`CREATE TRIGGER measure AFTER INSERT ON ${table} REFERENCING NEW TABLE AS inserted
        FOR EACH STATEMENT EXECUTE FUNCTION measure_${table}()`);
    }
    const report = await migrateSqliteTreeToPostgres(catalog.dataDir, catalog);
    assert.deepEqual(report.errors, []);
    assert.equal(report.indexed, 2);
    for (const table of ["rph_entries", "rph_document_revisions"]) {
      const batches = await sql`SELECT n, bytes FROM batches WHERE source = ${table}`;
      assert.ok(batches.filter(b => b.bytes >= 2000000).length >= 3);
      assert.ok(batches.every(b => b.n <= 250 && b.bytes <= 4 * 1024 * 1024));
    }
    assert.deepEqual((await sql`SELECT record FROM rph_entries WHERE session_id='north' ORDER BY id`).map(r => r.record), entries);
    assert.deepEqual((await sql`SELECT content FROM rph_document_revisions WHERE document_id=19 ORDER BY seq`).map(r => r.content), revisions);
    assert.equal((await catalog.getSession("north"))?.title, "line 0");
    assert.equal((await catalog.getSession("north"))?.preview, "line 259");
    assert.equal((await sql`SELECT seq FROM rph_document_revisions WHERE document_id=20`).length, 1);
    assert.equal((await catalog.getSession("south"))?.preview, "other");
    assert.equal((await sql`SELECT id FROM rph_documents WHERE kind='rph.key'`).length, 0);
    for (const session of ["north", "south"]) {
      const rows = await sql`SELECT d.kind, d.key_value, r.content FROM rph_documents d JOIN rph_document_revisions r
        ON d.session_id=r.session_id AND d.id=r.document_id WHERE d.session_id=${session} AND d.kind <> 'rph.window' ORDER BY d.id, r.seq`;
      const north = session === "north";
      const said = rows.filter(r => r.kind === "rph.said");
      assert.deepEqual(said.map(r => r.key_value), north ? ["1:turn"] : ["opaque", "opaque"]);
      assert.ok(said.at(-1)!.content.includes(session + " only"));
      assert.ok(!rows.some(r => r.content.includes(north ? "south only" : "north only")));
      assert.equal(rows.filter(r => r.key_value.startsWith("legacy:rph.said:")).length, 1);
      assert.equal(rows.some(r => r.key_value === "actor:10"), !north);
      assert.equal(rows.some(r => r.key_value === "parcel"), north);
      assert.equal(rows.some(r => r.key_value === "opaque-head"), !north);
      const actors = JSON.parse(rows.find(r => r.kind === "rph.actors")!.content).byId;
      assert.deepEqual(Object.keys(actors), ["actor:lead"]);
      assert.equal(actors["actor:lead"].conversationId, north ? 1 : 10);
      assert.deepEqual(Object.keys(JSON.parse(rows.find(r => r.kind === "rph.rooms")!.content).byId), [north ? "room:a" : "room:b"]);
    }
    assert.equal((await migrateSqliteTreeToPostgres(catalog.dataDir, catalog)).imported, 0);
    assert.equal((await catalog.listSessions()).length, 2);
  }));

test("corrupt existing seat and failed PostgreSQL write leave no shells or receipts and retry after repair", () =>
  fixture(async (catalog, file) => {
    const migrate = () => migrateSqliteTreeToPostgres(catalog.dataDir, catalog);
    async function failedAttempt() {
      assert.deepEqual((await migrate()).errors, [{ path: file, code: "seat_unreadable" }]);
      assert.equal((await catalog.listSessions()).length, 0);
      assert.equal((await catalog.listMigrationImports()).length, 0);
      assert.equal((await catalog.sql`SELECT id FROM rph_entries`).length, 0);
    }
    await writeFile(file, "broken");
    await failedAttempt();
    await rm(file);
    await seed(file);
    await catalog.sql`ALTER TABLE rph_document_revisions ADD CONSTRAINT reject_import CHECK (false)`;
    await failedAttempt();
    await catalog.sql`ALTER TABLE rph_document_revisions DROP CONSTRAINT reject_import`;
    const repaired = await migrate();
    assert.deepEqual(repaired.errors, []);
    assert.equal(repaired.indexed, 2);
    assert.equal((await catalog.getSession("north"))?.preview, "line 1");
    assert.ok(await catalog.hasMigrationImport("index:" + join(catalog.dataDir, "index.sqlite")));
    assert.equal((await migrate()).imported, 0);
  }));

test("retry skips a completed seat while an unopened session remains a catalog entry", () =>
  fixture(async (catalog, file) => {
    const root = catalog.dataDir;
    await seed(file);
    const broken = join(root, "other.sqlite");
    await writeFile(broken, "broken");
    const path = join(root, "index.sqlite");
    const index = await openNodeSqliteDatabase(path);
    try {
      for (const [id, db] of [["other", broken], ["unopened", join(root, "missing.sqlite")]]) {
        await index.run("INSERT INTO sessions VALUES (?, 'chat', '', '{}', ?, 0, 1, 2, '{}')", id, db);
      }
    } finally { await index.close(); }
    const first = await migrateSqliteTreeToPostgres(root, catalog);
    assert.deepEqual(first.errors, [{ path: broken, code: "seat_unreadable" }]);
    assert.equal(first.imported, 2);
    assert.ok(await catalog.getSession("unopened"));
    assert.equal(await catalog.getSession("other"), undefined);
    assert.equal(await catalog.hasMigrationImport("index:" + path), false);
    await rm(broken);
    await seed(broken);
    const retry = await migrateSqliteTreeToPostgres(root, catalog);
    assert.deepEqual(retry.errors, []);
    assert.equal(retry.imported, 1);
    assert.equal((await catalog.listSessions()).length, 4);
    assert.ok(await catalog.hasMigrationImport("index:" + path));
  }));

test("more than 200 owned conversations retain global title and preview order and a single oversized row", () =>
  fixture(async (catalog, file) => {
    await seed(file);
    const db = await openNodeSqliteDatabase(file);
    const text = "large " + "z".repeat(4 * 1024 * 1024);
    try {
      await db.transaction(async tx => {
        for (let id = 600; id <= 800; id++) {
          await tx.run("INSERT INTO conversations VALUES (?, 1, NULL, ?)", id, JSON.stringify({ id, owner: { conversationId: 1 } }));
          await tx.run("INSERT INTO record_ids VALUES (?, 'conversation')", id);
        }
        for (const [id, conversationId, content] of [[99, 800, "first"], [900, 1, text]] as const) {
          await tx.run("INSERT INTO entries VALUES (?, ?, NULL, ?, ?)", id, conversationId, id,
            JSON.stringify({ id, conversationId, kind: "pi.user", data: { text: content } }));
          await tx.run("INSERT INTO record_ids VALUES (?, 'entry')", id);
        }
      });
    } finally { await db.close(); }
    assert.deepEqual((await migrateSqliteTreeToPostgres(catalog.dataDir, catalog)).errors, []);
    const summary = await catalog.getSession("north");
    assert.equal(summary?.title, "first");
    assert.equal(summary?.preview, text.slice(0, 120));
    const [entry] = await catalog.sql`SELECT record FROM rph_entries WHERE session_id='north' AND id=900`;
    assert.equal(JSON.parse(entry!.record).data.text, text);
    assert.equal((await catalog.sql`SELECT id FROM rph_conversations WHERE session_id='north'`).length, 202);
  }));
