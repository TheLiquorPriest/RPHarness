// PLAN $$3,6. Invented carried-forward documents, checkpoints and atomic branches.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SessionCatalog } from "../../src/daemon/catalog/index.ts";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { repairAgentProviders } from "../../src/daemon/migrate/pg-providers.ts";
import { materializeDocById } from "../../src/daemon/read-plane/index.ts";

test("startup repairs active base + delta, nested actor and pending checkpoint exactly once, branches atomically", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "provider-repair-"));
  const catalog = await SessionCatalog.open(dataDir);
  const { sql, pg } = catalog;
  const start = async (boot: number) => {
    if (!boot) return createRphDaemon({ dataDir, pg, listen: false, workerMode: "prebuilt", workerBundlePath: resolve("dist/workers/rph-worker.js") });
    const bundled: typeof import("../../src/daemon/index.ts") = await import(resolve("dist/rph-server.js"));
    return bundled.createRphDaemon({ dataDir, pg, listen: false });
  };
  try {
    const source = await catalog.createSession({ scope: { user: "reader", chat: "one" }, kind: "session" });
    const { id } = source;
    await sql`INSERT INTO rph_durable_metadata VALUES (${id}, 1000, 10)`;
    await sql`INSERT INTO rph_conversations VALUES (${id}, 1, NULL, NULL, '{"id":1}'), (${id}, 2, 1, 8,
      '{"id":2,"parent":{"conversationId":1,"at":3},"owner":{"conversationId":1,"taskId":8}}')`;
    await sql`INSERT INTO rph_entries VALUES (${id}, 3, 1, NULL, 1, '{"id":3,"conversationId":1,"kind":"pi.user"}')`;
    const model = { provider: "connection:harbor", modelId: "tide" };
    const docs = ["pi.agent", "rph.actors", "rph.rooms", "rph.window", "rph.provenance", "pi.live",
      "rph.pending-questions", "rph.artifact.revision", "rph.room.inbox", "pi.agent"];
    for (const [i, kind] of docs.entries()) {
      const conversation = [0, 3, 4, 5, 9].includes(i);
      const scope = conversation ? { kind: "conversation", conversationId: 1 } : { kind: "session" };
      const record = { id: i + 20, kind, scope, createdAt: 1 };
      const data = [{ model: { ...model, provider: "old" } }, { byId: { lead: { model } } }, { byId: {} }, { seq: 1 },
        { byEntryId: {} }, { run: {} }, { byTask: {} }, { note: "connection:harbor" }, { received: 7, waiters: { stale: {} } }, { model }][i];
      await sql`INSERT INTO rph_documents VALUES (${id}, ${i + 20}, ${kind}, 0, '', ${scope.kind}, ${conversation ? 1 : 0},
        1, ${i === 9 ? 3 : null}, ${JSON.stringify(record)})`;
      await sql`INSERT INTO rph_document_revisions VALUES (${id}, ${i + 20}, 1, 'base', 1, ${JSON.stringify(data)})`;
    }
    await sql`INSERT INTO rph_document_revisions VALUES (${id}, 20, 2, 'delta', 1,
      '[["s",["model","provider"],"connection:harbor"],["s",["thinkingLevel"],"max"]]')`;
    await sql`INSERT INTO rph_tasks VALUES (${id}, 8, 1, 'pi.generation', 'pending', false, false,
      ${JSON.stringify({ id: 8, state: { status: "pending", checkpoint: { model } } })})`;
    const doc = async (session: string, n: number) => (await materializeDocById(sql, session, String(n)))?.value;
    for (let boot = 0; boot < 2; boot++) {
      const daemon = await start(boot);
      try {
        assert.equal(daemon.status().workerMode, "prebuilt");
        assert.deepEqual(await doc(id, 20), { model: { ...model, provider: "harbor" }, thinkingLevel: "max" });
        assert.deepEqual(await doc(id, 21), { byId: { lead: { model: { ...model, provider: "harbor" } } } });
        assert.deepEqual(await doc(id, 29), { model });
        assert.equal(JSON.parse((await sql`SELECT record FROM rph_tasks`)[0]!.record).state.checkpoint.model.provider, "harbor");
        assert.equal(Number((await sql`SELECT next_seq FROM rph_durable_metadata`)[0]!.next_seq), 12);
        assert.equal((await sql`SELECT seq FROM rph_document_revisions WHERE document_id = 20`).length, 3);
        assert.equal(await repairAgentProviders(sql), 0);
      } finally { await daemon.close(); }
    }
    await sql`CREATE TABLE rph_artifacts (session_id text, id int, conversation_id int, path text, created_at int,
      updated_at int, current_version int, meta_json text)`;
    await sql`CREATE TABLE rph_artifact_versions (session_id text, artifact_id int, version int, content text, created_at int, meta_json text)`;
    await sql`INSERT INTO rph_artifacts VALUES (${id}, 1, 1, 'scene', 1, 1, 1, '{}')`;
    await sql`INSERT INTO rph_artifact_versions VALUES (${id}, 1, 1, 'blue', 1, '{}')`;
    const target = { id: "branch", title: "Branch", scope: { ...source.scope, chat: "two" } };
    assert.equal(await catalog.cloneSession({ ...source, scope: target.scope }, target), false);
    assert.equal(await catalog.cloneSession(source, target), true);
    assert.equal(await catalog.cloneSession(source, target), false);
    assert.deepEqual((await catalog.getSession("branch"))?.scope, target.scope);
    for (const n of [20, 21, 22, 23, 24, 27, 29]) assert.deepEqual(await doc("branch", n), await doc(id, n));
    assert.deepEqual(await doc("branch", 28), { received: 7, waiters: {} });
    for (const n of [25, 26]) assert.equal(await doc("branch", n), undefined);
    assert.equal((await sql`SELECT 1 FROM rph_tasks WHERE session_id = 'branch'`).length, 0);
    assert.equal((await sql`SELECT 1 FROM rph_record_ids WHERE session_id = 'branch'`).length, 11);
    assert.equal((await sql`SELECT 1 FROM rph_artifacts WHERE session_id = 'branch'`).length, 1);
    assert.equal((await sql`SELECT content FROM rph_artifact_versions WHERE session_id = 'branch'`)[0]?.content, "blue");
    assert.deepEqual(JSON.parse((await sql`SELECT record FROM rph_conversations WHERE session_id = 'branch' AND id = 2`)[0]!.record),
      { id: 2, parent: { conversationId: 1, at: 3 } });
    await sql`ALTER TABLE rph_artifact_versions ADD CHECK (session_id <> 'rollback')`;
    await assert.rejects(catalog.cloneSession(source, { ...target, id: "rollback" }), /check constraint/);
    assert.equal(await catalog.getSession("rollback"), undefined);
    assert.equal((await sql`SELECT 1 FROM rph_document_revisions WHERE session_id = 'rollback'`).length, 0);
  } finally {
    await catalog.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
