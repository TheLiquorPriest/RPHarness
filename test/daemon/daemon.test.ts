// PLAN §§2,4. Invented sessions exercise the shipped Chord HTTP/WS routes and
// Pi Durable subscriptions, edits, history and forks through the public contracts.
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createHost, webSocketLink, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { nodeCompression } from "@earendil-works/chord/compression";
import { CatalogContract, ConfigContract, RoomContract, SessionContract } from "rp-harness/contracts";
import { createRphDaemon } from "../../src/daemon/index.ts";

test("the catalog validates nonempty host tags and preserves them through the read plane", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "tags-"));
  try {
    const daemon = await createRphDaemon({ dataDir });
    try {
      const url = daemon.url + "/api/v2/sessions";
      const create = (kind: unknown) => fetch(url, { method: "POST", body: JSON.stringify({ kind }) });
      for (const kind of ["chat", "assistant", "job", "session", "actor", "custom-workflow", "standing"]) {
        const response = await create(kind);
        assert.equal(response.status, 201);
        const row = await response.json();
        assert.equal(row.kind, kind);
        assert.deepEqual(await (await fetch(url + "?kind=" + kind)).json(), [row]);
        const summary = await daemon.readPlane.readStandingSummary({ id: row.id }, ctx);
        assert.equal(summary?.session.kind, kind);
        assert.equal(summary?.actor.standing, kind === "actor" || kind === "standing");
      }
      for (const invalid of ["", 42, null]) assert.equal((await create(invalid)).status, 400);
      assert.equal((await fetch(url + "?kind=")).status, 400);
      await assert.rejects(daemon.catalog.createSession({ kind: "" }), /invalid_session_kind/);
      await assert.rejects(daemon.catalog.listSessions({ kind: "" }), /invalid_session_kind/);
      assert.deepEqual(daemon.status().workers, {});
    } finally { await daemon.close(); }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("the default REST and Chord catalog starts no workers until explicitly requested", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "catalog-"));
  try {
    const daemon = await createRphDaemon({ dataDir, host: "127.0.0.1", port: 0 });
    const client = createHost<Principal>({ compression: nodeCompression, onError: console.error });
    try {
      const api = daemon.url + "/api/v2";
      const page = await fetch(daemon.url + "/");
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, /\/assets\/rph-app\.js/);
      assert.match(page.headers.get("content-security-policy") ?? "", /style-src 'self' 'unsafe-inline'/);
      const asset = await fetch(daemon.url + "/assets/rph-app.js");
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get("content-type") ?? "", /javascript/);
      assert.ok((await asset.text()).length > 1000);
      const health = await fetch(api + "/health");
      assert.equal(health.status, 200);
      assert.equal((await health.json()).ok, true);
      const create = await fetch(api + "/sessions", { method: "POST", body: JSON.stringify({ title: "Cedar" }) });
      assert.equal(create.status, 201);
      const first = await create.json();
      assert.deepEqual(await (await fetch(api + "/sessions")).json(), [first]);
      await client.load([], ctx);
      client.connect(webSocketLink(new WebSocket(daemon.wsUrl)), { principal: { kind: "server" } }, ctx);
      const catalog = await client.get(CatalogContract, {}, ctx);
      assert.equal((await catalog.getSession({ id: first.id }, ctx))?.title, "Cedar");
      const second = await catalog.createSession({ kind: "custom-workflow", title: "Birch" }, ctx);
      const third = await catalog.createSession({ kind: "custom-workflow", title: "Ash" }, ctx);
      const [top] = await catalog.listSessions({ kind: "custom-workflow", limit: 1 }, ctx);
      const [next] = await catalog.listSessions({ kind: "custom-workflow", before: { id: top.id, updatedAt: top.updatedAt } }, ctx);
      assert.deepEqual(new Set([top.id, next.id]), new Set([second.id, third.id]));
      assert.equal((await catalog.updateSession({ id: third.id, title: "Fir" }, ctx)).title, "Fir");
      await catalog.archiveSession({ id: second.id }, ctx);
      assert.equal((await fetch(api + "/sessions/" + first.id + "/archive", { method: "POST" })).status, 200);
      assert.equal((await catalog.listSessions({ archived: true }, ctx)).length, 2);
      assert.equal((await fetch(api + "/sessions/" + first.id, { method: "DELETE" })).status, 200);
      assert.equal(await catalog.getSession({ id: first.id }, ctx), null);
      assert.equal(await catalog.deleteSession({ id: second.id }, ctx), true);
      assert.deepEqual(daemon.status().workers, {});
      await assert.rejects(stat(join(dataDir, "sessions")), { code: "ENOENT" });
      assert.equal((await fetch(api + "/sessions", { method: "POST", body: "{}",
        headers: { Origin: "https://elsewhere.invalid" } })).status, 403);
      const config = await client.get(ConfigContract, {}, ctx);
      await config.updateSettings({ settings: { display: "compact" } }, ctx);
      assert.deepEqual(await config.getSettings({}, ctx), { display: "compact" });
      const path = api + "/sessions/" + third.id;
      assert.equal((await fetch(path + "/retry", { method: "POST" })).status, 200);
      const ref = await client.get(SessionContract, { id: third.id }, ctx);
      assert.equal((await ref.ping({}, ctx)).pid, daemon.status().workers[third.id].pid);
      assert.equal((await fetch(path, { method: "DELETE" })).status, 200);
      await assert.rejects(stat(join(dataDir, "sessions", third.id)), { code: "ENOENT" });
      ref.release();
      config.release();
      catalog.release();
    } finally {
      await client.close(ctx);
      await daemon.close();
    }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test("WS follows Pi deltas and room commits before stopping and deleting the seat", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "session-"));
  try {
    const daemon = await createRphDaemon({ dataDir, faux: ["Riverside"], onError: console.error });
    const client = createHost<Principal>({ compression: nodeCompression, readyTimeout: 3000, onError: console.error });
    try {
      await client.load([], ctx);
      client.connect(webSocketLink(new WebSocket(daemon.wsUrl)), { principal: { kind: "server" } }, ctx);
      const catalog = await client.get(CatalogContract, {}, ctx);
      const { id } = await catalog.createSession({}, ctx);
      const ref = await client.get(SessionContract, { id }, ctx);
      const ping = await ref.ping({}, ctx);
      assert.notEqual(ping.pid, process.pid);
      assert.equal(ping.pid, ref.pid.value);
      const watch = await ref.view.watch(ctx);
      const updates: string[] = [];
      watch.start(async call => {
        if (call.kind === "value" && call.ops.length) updates.push(...call.value.entries.map(e => e.kind));
      });
      try {
        const input = { text: "At the landing", requestId: "crossing" };
        const receipt = await ref.submit(input, ctx);
        assert.deepEqual(await ref.submit(input, ctx), receipt);
        for (let i = 0; i < 200 && !updates.includes("pi.assistant"); i++) await delay(10);
        assert.ok(updates.includes("pi.assistant"));
        const page = await ref.entries({ order: "ascending" }, ctx);
        const assistant = page.items.find(e => e.kind === "pi.assistant");
        assert.ok(assistant, "expected assistant entry");
        assert.ok(page.items.some(e => e.kind === "pi.system"), "expected system tool entry");
        assert.match(JSON.stringify(assistant.model), /Riverside/);
        const entryId = assistant.id;
        const branch = await ref.fork({ entryId }, ctx);
        assert.deepEqual((await ref.entries({ ...branch, order: "ascending" }, ctx)).items, page.items);
        assert.ok(await ref.windowOp({ action: "let_go", entryIds: [entryId] }, ctx));
        assert.ok(await ref.windowOp({ action: "bring_back", entryIds: [entryId] }, ctx));
        assert.equal((await ref.entries({ limit: 1 }, ctx)).items[0].edits?.[0].action, "replace");
        const room = await client.get(RoomContract, { id, roomId: "play/lake" }, ctx);
        assert.ok(await room.addMember({ actorId: "lead" }, ctx));
        const msg = await room.postMessage({ actorId: "lead", text: "North" }, ctx);
        assert.deepEqual(await room.listMessages({}, ctx), [msg]);
        assert.equal(await room.updatePart({ part: "a", text: "draft", revision: 0 }, ctx), false);
        assert.ok(await room.removeMember({ actorId: "lead" }, ctx));
        room.release();
      } finally { await watch.stop(); }
      const rows = await daemon.pg.sql`SELECT count(*)::int AS n FROM rph_entries WHERE session_id = ${id}`;
      assert.ok(Number(rows[0]!.n) > 0);
      ref.release();
      assert.equal(await catalog.deleteSession({ id }, ctx), true);
      const afterRows = await daemon.pg.sql`SELECT count(*)::int AS n FROM rph_entries WHERE session_id = ${id}`;
      assert.equal(Number(afterRows[0]!.n), 0);
      assert.throws(() => process.kill(ping.pid, 0), { code: "ESRCH" });
      catalog.release();
    } finally {
      await client.close(ctx);
      await daemon.close();
    }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});
