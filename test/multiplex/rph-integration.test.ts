// CONTRACT-SPEC §§2,8,9. Invented seats on the default PostgreSQL daemon,
// exercising actual Chord IPC, worker teardown and the HTTP read plane.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connectRphDaemon, createReadPlaneSessionClient } from "rp-harness/client";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { until } from "../core/session.ts";

async function warm(read: () => Promise<unknown>) {
  await read();
  const samples: number[] = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    await read();
    samples.push(performance.now() - start);
  }
  return samples.sort((a, b) => a - b)[4];
}

test("multiplex rooms, stage admission, CAS and isolated forks survive worker shutdown", { timeout: 30000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "rph-mux-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const daemon = await createRphDaemon({ dataDir, faux: true, onError: console.error });
  const catalog = await connectRphDaemon({ url: daemon.url });
  try {
    const { id } = await catalog.createSession({ title: "Garden" });
    const api = daemon.url + "/api/v2/sessions/";
    const read = (viewerSeatId: string, sessionId = id, channelId?: string) =>
      catalog.readMultiplexView({ id: sessionId, viewerSeatId, ...(channelId && { channelId }) });
    assert.equal(await read("lead"), null);
    assert.equal(await read("lead", "absent"), null);
    const session = await catalog.openSession(id);
    const ai = await session.registerSeat({ id: "writer", name: "Writer", kind: "pi_agent" });
    assert.ok(ai.conversationId);
    await session.registerSeat({ id: "reader", name: "Reader", kind: "human" });
    await session.registerSeat({ id: "press", name: "Press", kind: "external", capabilities: ["print"] });
    await session.ensureActor({ id: "editor", name: "Editor" });
    await session.createChannel({ id: "desk", archetype: "public", members: ["lead", "reader", "writer", "editor"] });
    await session.createChannel({ id: "hidden", archetype: "private", members: ["lead", "press"] });
    await session.createChannel({ id: "wings", archetype: "backstage", members: ["reader", "press"], capabilitiesRequired: ["print"] });
    await session.createChannel({ id: "decision", archetype: "ruling", members: ["lead", "editor"] });
    const desk = await session.openRoom("desk"), hidden = await session.openRoom("hidden");
    await hidden.postMessage({ actorId: "press", text: "proof", wake: false });
    await assert.rejects(hidden.postMessage({ actorId: "reader", text: "forbidden" }));
    await desk.postMessage({ actorId: "reader", to: "writer", text: "note", delivery: "passive" });
    await desk.postMessage({ actorId: "reader", to: "writer", text: "idle steer", delivery: "steer" });
    await desk.postMessage({ actorId: "reader", to: "writer", text: "later", delivery: "staged", stage: "publish" });
    assert.deepEqual((await read("writer", id, "desk"))?.messages.map(m => m.payload), ["note", "idle steer"]);
    const entries = async () => (await session.entries({ conversationId: ai.conversationId })).items;
    assert.equal((await entries()).length, 1);
    const drained = await session.drainStage({ stage: "publish", seatIds: ["writer"] });
    assert.deepEqual(drained.map(m => m.payload), ["later"]);
    assert.deepEqual(await session.drainStage({ stage: "publish" }), []);
    await until(async () => (await entries()).some(e => e.kind === "pi.assistant"));
    await desk.postMessage({ actorId: "lead", to: "reader", text: "ready", delivery: "wake" });
    assert.equal((await read("reader"))?.seats.find(s => s.id === "reader")?.status, "parked");
    await session.reportSeatFault({ seatId: "press", code: "transport_lost", at: Date.now(), message: "offline", retryable: true });
    assert.match(JSON.stringify((await read("press"))?.coordinationSummary), /paused/);

    const doc = "page";
    const mutate = session.mutateArtifact;
    assert.equal((await mutate({ action: "create", id: doc, kind: "draft" })).item?.revision, 1);
    for (const partId of ["a", "b"]) assert.ok((await mutate({ action: "upsertPart", id: doc, partId,
      content: partId, authorSeatId: "writer", ...(partId === "b" && { afterPartId: "a" }) })).ok);
    assert.equal((await mutate({ action: "editPart", id: doc, partId: "a", expectedPartRevision: 7,
      content: "stale" })).error, "conflict_revision");
    assert.equal((await mutate({ action: "editPart", id: doc, partId: "a", expectedPartRevision: 1,
      expectedRevision: 3, content: "first" })).part?.revision, 2);
    assert.ok((await mutate({ action: "releaseThrough", id: doc, partId: "b" })).ok);
    assert.equal((await mutate({ action: "releaseThrough", id: doc, partId: "a" })).error, "non_monotonic_release");
    assert.deepEqual((await mutate({ action: "signOff", id: doc, seatId: "editor" })).artifact?.signOffs, ["editor"]);
    const locked = await mutate({ action: "lock", id: doc, seatId: "editor", expectedRevision: 6 });
    assert.equal(locked.item?.locked, true);
    assert.equal((await mutate({ action: "revise", id: doc, text: "blocked", revision: 7 })).error, "locked");
    assert.equal((await mutate({ action: "amend", id: doc, reason: "correction", expectedRevision: 7 })).item?.locked, false);
    assert.equal((await session.readArtifact({ id: doc }))?.text, "first\nb");
    await mutate({ action: "create", id: "proof", kind: "private", membrane: { allowSeats: ["lead"] } });
    assert.deepEqual(await mutate({ action: "lock", id: "proof", seatId: "reader", expectedRevision: 77 }),
      { ok: false, error: "not_found" });
    await until(async () => session.getSnapshot().multiplexSummary?.channels === 3);

    const fork = async () => {
      const response = await fetch(api + id + "/fork", { method: "POST",
        body: JSON.stringify({ mode: "cow", disposition: "rehearsal", label: "Copy" }) });
      assert.equal(response.status, 201);
      return await response.json() as { sessionId: string; parentSessionId: string; disposition: string; label: string };
    };
    const branch = await fork();
    assert.equal(branch.parentSessionId, id);
    assert.equal(branch.disposition, "rehearsal");
    const sql = daemon.pg.sql;
    assert.deepEqual((await sql`SELECT kind FROM rph_documents WHERE session_id = ${branch.sessionId}`).map(row => row.kind), ["mux.lineage"]);
    await desk.postMessage({ actorId: "lead", text: "parent only", wake: false });
    assert.ok((await read("lead"))?.messages.some(m => m.payload === "parent only"));
    assert.doesNotMatch(JSON.stringify(await read("lead", branch.sessionId)), /parent only/);
    const preview = await session.fork({ mode: "cow", label: "Preview" });
    assert.equal(preview.disposition, "rehearsal");
    assert.ok(preview.sessionId && (await read("reader", preview.sessionId))?.visibleChannels.length);
    const clone = await session.fork({ mode: "clone", label: "Independent" });
    assert.ok(clone.sessionId);
    assert.match(JSON.stringify(await read("lead", clone.sessionId)), /parent only/);
    await desk.close();
    await hidden.close();
    await session.close();
    await daemon.stopSession(id);
    const health = async () => (await (await fetch(daemon.url + "/api/v2/health")).json() as { activeWorkers: number }).activeWorkers;
    assert.equal(await health(), 0);
    const childId = branch.sessionId;
    const url = api + childId + "/multiplex?viewerSeatId=reader";
    const value = await read("reader", childId);
    assert.deepEqual(value?.visibleChannels.map(c => c.id), ["desk"]);
    assert.doesNotMatch(JSON.stringify(value), /hidden|proof|press|wings|decision|mux\.wait:|parent only/);
    assert.deepEqual(await read("reader", childId, "hidden"), await read("reader", childId, "absent"));
    assert.equal(await read("missing", childId), null);
    const http = async () => (await fetch(url)).json();
    assert.deepEqual(await http(), value);
    const chordMs = await warm(() => read("reader", childId)), httpMs = await warm(http);
    const forkMs = await warm(fork);
    console.log({ chordMs, httpMs, forkMs });
    // Parallel suites share CPU with other PostgreSQL clusters.
    const strict = process.env.RPH_STRICT_BENCH === "1";
    const readLimitMs = strict ? 5 : 15;
    const forkLimitMs = strict ? 5 : 25;
    assert.ok(chordMs < readLimitMs && httpMs < readLimitMs && forkMs < forkLimitMs);
    const idle = await createReadPlaneSessionClient(catalog, childId);
    assert.equal(idle.getSnapshot().multiplexSummary?.label, "Copy");
    assert.equal(idle.getSnapshot().multiplexSummary?.parentSessionId, id);
    assert.equal(await health(), 0);
    const transcript = idle.transcript;
    const press = async (sessionId: string) => (await read("press", sessionId))?.seats.find(s => s.id === "press");
    assert.equal((await press(childId))?.status, "faulted");
    const retried = await idle.retrySeat({ seatId: "press" });
    assert.equal(retried.status, "idle");
    assert.equal(retried.lastFault, undefined);
    assert.deepEqual(await press(childId), retried);
    assert.equal((await press(id))?.status, "faulted");
    assert.equal(idle.getSnapshot().multiplexSummary?.parentSessionId, id);
    const revised = await idle.mutateArtifact({ action: "revise", id: doc, revision: 8, text: "branch only" });
    assert.ok(revised.ok);
    assert.equal((await idle.ensureLive()).transcript, transcript);
    assert.match(JSON.stringify(await read("reader", childId)), /branch only/);
    assert.doesNotMatch(JSON.stringify(await read("reader")), /branch only/);
    const parent = await catalog.openSession(id);
    const paused = () => parent.getSnapshot().multiplexSummary?.coordinationSummary.some(line => line.includes("paused"));
    assert.equal(paused(), true);
    await assert.rejects(parent.retrySeat({ seatId: "absent" }), /seat_missing/);
    assert.equal((await parent.retrySeat({ seatId: "press" })).status, "idle");
    await until(async () => paused() === false);
    const reopened = await parent.openRoom("desk");
    await reopened.postMessage({ actorId: "reader", to: "lead", text: "received", delivery: "passive" });
    assert.equal((await read("reader"))?.seats.find(s => s.id === "reader")?.status, "idle");
    await until(async () => !(await sql`SELECT 1 FROM rph_tasks WHERE session_id = ${id}
      AND status <> 'terminal' AND record::jsonb->>'kind' = 'rph.seat.turn' LIMIT 1`).length);
    await reopened.close();
    const other = await catalog.openSession(preview.sessionId);
    assert.equal((await other.readArtifact({ id: doc }))?.text, "first\nb");
    assert.equal((await other.listArtifacts({})).items.find(i => i.id === doc)?.revision, 8);
    await other.close();
    const promoted = await parent.promoteArtifacts({ fromSessionId: childId, artifactIds: [doc] });
    assert.equal(promoted[0].id, doc);
    assert.match((await parent.readArtifact({ id: doc }))!.text, /branch only/);
    assert.equal(await idle.discardBranch({}), "discarded");
    await assert.rejects(idle.mutateArtifact({ action: "revise", id: doc, text: "too late" }));
    await until(async () => idle.getSnapshot().multiplexSummary?.disposition === "discarded");
    await idle.close();
    await parent.close();
  } finally {
    await catalog.close();
    await daemon.close();
  }
});
