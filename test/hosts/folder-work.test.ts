// §5.delegation. The same folder controller authenticates interactive and Pi-owned calls.
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SubmissionId } from "@earendil-works/pi-durable";
import type { AuthorityLimits, Start, WorkAction, WorkLimits } from "../../src/contract";
import { Seats } from "../../src/durable/seats";
import { createEvidence } from "../../src/evidence/service";
import { sameScope } from "../../src/harness/authority";
import { createStockWork } from "../../src/harness/stock-work";
import { createFolderHost, type FolderController, type FolderEnrollment } from "../../src/hosts/folder";
import { folderWork, workTarget } from "../../src/hosts/folder/authority-work";
import { KIT_SEED } from "../../src/testing/kit/seed";
import { FakeClock } from "../../src/testing/rig/clock";
import { domain, heads, memos, messages, same } from "../../src/work/records";
import { rigAgent } from "../loop/support";
import { layFolderSeed } from "./folder-kit";

const limits: AuthorityLimits = {
  rows: 5, bytes: 16384, scan: 32, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 8192, minCheckMs: 100, maxCheckMs: 500, retryMs: 500,
};
const ceilings: WorkLimits = { lifetime: "scoped", rightsLimit: [], budgetLimit: { calls: 2 } };
const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" as const };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture(disk: boolean, chat?: string) {
  const clock = new FakeClock(1000);
  const key = randomBytes(32);
  const dir = await mkdtemp(join(tmpdir(), "folder-work-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  await layFolderSeed(KIT_SEED, dir);
  const { user } = KIT_SEED.scope;
  const owner = { user, chat, session: "root" };
  const root = { space: "room", kind: "request", id: "root", rev: "one", digest: "one" };
  const base: FolderEnrollment = {
    user, chat, session: "parent-session", root: owner.session, principal: "parent", space: root.space,
    grant: "seed", generation: "g1", revision: "r1", expires: 100000, checkpoint: "check",
    origin: { root }, files: ["@global/TURN.md", "@global/ALL-AGENTS.md"], workflows: [], access: { kind: "summary", target: root },
  };
  const executor = { ...base, session: "child-session", principal: "child" };
  const reports: unknown[] = [];
  const flags = { held: false, lose: false };
  const recorded = new Map<string, string[]>();
  let serial = 0;
  async function open(restart = false, retired?: Awaited<ReturnType<FolderController["enroll"]>>) {
    let controller!: FolderController;
    const host = await createFolderHost({
      dir, user, clock, durable: true,
      log: { debug() {}, info() {}, warn(...args) { reports.push(args); }, error(...args) { reports.push(args); } },
      authority: {
        key, connect(c) { controller = c; }, limits: () => limits,
        registry: () => ({ rev: "r", actions: [], roles: [], predicates: [] }),
        async hold(i) {
          if (i.user !== user || i.chat !== chat || i.root !== owner.session ||
            !(i.principal === "parent" && i.session === base.session || i.principal === "child" && i.session === executor.session)) return;
          let live = true;
          return { current: () => live && clock.now() < i.expires, release() { live = false; } };
        },
        async inventory() { return; },
      },
    });
    cleanup.push(() => host.close());
    const record = host.work!.record;
    host.work!.record = async (s, event) => {
      const ack = await record(s, event);
      recorded.set(event.id, [...recorded.get(event.id) ?? [], ack.status]);
      return flags.lose ? { ...ack, id: "lost" } : ack;
    };
    const seed = await controller.enroll(base);
    const [briefRef, delta] = seed.basis.sources;
    const start: Start = { op: "launch", origin: base.origin, basis: seed.basis, pieces: [
      { ...ceilings, slot: 1, target: "child", reportTo: "parent", briefRef, material: [delta] }
    ] };
    const request = { command: start, args: null };
    const launch: FolderEnrollment = { ...base, grant: "launch", delegation: {
      recipient: { id: "child", definition: "narrator" }, generation: "g1", limits: ceilings,
    }, access: { kind: "work", action: "start", target: workTarget(root.space, "child", base.revision, "start", request) } };
    const grant = await controller.enroll(launch);
    const original = grant.scope.grant;
    const ready = Promise.withResolvers<SubmissionId>();
    const settled = Promise.withResolvers<void>();
    const dispatched = Promise.withResolvers<void>();
    const delivery = Promise.withResolvers<void>();
    const reported = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<void>();
    const running = Promise.withResolvers<void>();
    const expired = Promise.withResolvers<void>();
    let seats: Seats;
    const app = folderWork(controller, {
      ...(!disk && { memory: seed }),
      seats: () => seats, settings: async () => settings,
      async availability(_binding, tx, _key, id) {
        return await tx.conversation(id) ? { status: flags.held ? "held" : "ready" } : undefined;
      },
      async ready(_seat, _conversation, id) { ready.resolve(id); },
      async charge(binding, tx, member, r) {
        return !r.prior && !r.existing && same(r.limits, ceilings) && same(member.limits, ceilings) &&
          !await memos.get(tx, domain(binding.lease.scope), base.principal, start.op);
      },
      async pending() { return []; },
      async notice() { return; },
      evidence(binding) {
        const e = createEvidence({
          port: host.evidence!, hold: () => binding.hold(seats, settings), store: () => binding.lease.store,
          allows: s => binding.current() && (sameScope(s, grant.scope) || sameScope(s, binding.lease.scope)),
          current: binding.current, confirms: () => false, lineage: () => [], limits: () => limits,
          cursorKey: binding.lease.cursorKey, now: clock.now,
        });
        return {
          parts: tx => e.transaction(binding.lease.scope, tx),
          field: (tx, _producer, result, text) => e.transaction(grant.scope, tx).field(result, "result", text),
          range: (s, r, q) => e.api.range(s, r, "result", q),
        };
      },
    });
    const producer = app.deps.producer;
    app.deps.producer = async (...args) => {
      const phase = args[2];
      await producer(...args);
      if (phase.packet?.type === "dispatch") (phase.reporting ? settled : dispatched).resolve();
      if (phase.packet?.type === "notice") (phase.reporting ? reported : delivery).resolve();
      if (phase.packet?.type === "record" && phase.packet.event.kind === "queued") receipt.resolve();
      if (phase.packet?.type === "record" && phase.packet.event.kind === "running") running.resolve();
      if (phase.packet?.type === "expire") expired.resolve();
    };
    const stock = createStockWork(host, app.deps)!;
    seats = new Seats(disk ? host.durable : undefined, host.log, settings, stock.open);
    seats.clock = clock;
    const held = await seats.hold(owner, settings);
    const { seat } = held;
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      held.release();
      await seats.close();
      await host.close();
    };
    cleanup.push(close);
    const child = await seat.conversation("child", seat.own);
    const roster = {
      supervisor: { key: "parent", node: "parent", conversation: await seat.conversation("parent", seat.own), speaker: { owner: true as const } },
      executor: { key: "child", node: "child", conversation: child, peer: false, owed: false },
    };
    const access = (action: WorkAction, input: unknown) => ({ kind: "work" as const, action,
      target: workTarget(root.space, "child", base.revision, action, input, original) });
    const custody = retired ?? await controller.enroll({ ...executor, grant: "custody", access: access("admit", roster) });
    const life = await controller.enroll({ ...base, files: [], grant: "life", expires: 200000,
      access: access("effect", custody.scope.grant) });
    if (!restart) await app.register(grant, custody, life, roster, start);
    const ticket = (action: WorkAction, input: unknown, checkpoint = "request-" + serial) =>
      controller.enroll({ ...action === "admit" && !(input && typeof input === "object" && "c" in input) ? executor : base,
        checkpoint, grant: "ticket-" + ++serial, access: access(action, input) });
    const begin = async () => {
      const response = await app.run(grant, original, request, s => stock.work.start(s, start));
      if (!response.ok) throw new Error(response.cause);
      return response;
    };
    const view = async (id: string) => {
      const query = ["read", id];
      const result = await app.run(await ticket("read", query), original, query, s => stock.work.read(s, id));
      if (!("assignment" in result)) throw new Error(result.unavailable);
      return result;
    };
    return { host, controller, app, seat, stock, child, ticket, begin, view, close, ready, settled, reports, clock,
      start, request, delta, original, grant, custody, life, roster, launch, open, flags, recorded, dispatched,
      delivery, reported, receipt, running, expired, base, access, dir };
  }
  return open();
}

for (const disk of [false, true]) test("folder delegation survives independent Pi placement and reporting " +
  (disk ? "on a reopened chat writer" : "in memory"), async () => {
  const f = await fixture(disk, disk ? KIT_SEED.scope.chat : undefined);
  const created = await f.begin();
  expect(await f.app.recover(f.life, f.original, f.stock.recover)).toMatchObject({ op: f.start.op, state: "committed" });
  const id = await f.ready.promise;
  const { assignment } = created;
  const submission = created.pieces.items[0].current!.submission;
  expect((await f.view(assignment)).items[0].state).toBe("running");
  if (disk) await f.close();
  const g = disk ? await f.open(true) : f;
  const { app, child, seat, original, stock } = g;
  const link = await seat.harness.commit(tx => tx.submissionByRequest(child, submission), seat.own);
  expect(link?.status).toBe("placed");
  const admission = { assignment, submission, conversation: child, id };
  const wrong = await g.ticket("admit", admission, "another-checkpoint");
  await expect(app.run(wrong, original, admission, async () => true)).rejects.toThrow("forbidden");
  const ticket = await g.ticket("admit", admission, link!.notify!.key);
  const run = await app.run(ticket, original, admission, s => stock.withService(s, "admit", op =>
    seat.harness.commit(tx => op.rejoin(tx, child, id), seat.own)));
  expect(run?.request).toBe(submission);
  expect(run?.parts.map(p => p.material.source)).toEqual(g.start.basis.sources);
  const agent = await rigAgent({ id: "child", definition: "helper" }, [{ pieces: [{ text: "green" }] }],
    { clock: g.clock, loop: await seat.loop(child, { fresh: false }, seat.own) });
  await g.clock.settle(agent.runner.start({ resume: true }).done);
  await g.settled.promise;
  const final = await g.view(assignment);
  expect(final.items[0].state).toBe("completed");
  const target = final.items[0].result!;
  const range = await app.run(await g.ticket("result", target), original, target,
    s => stock.work.result(s, target, { from: 0, to: 5 }));
  expect(range.text).toBe("green");
  expect(await g.begin()).toEqual(created);
  expect(g.reports).toEqual([]);
});

test("a parked dispatch and a lost event acknowledgement rejoin the original chatless SQLite writer", async () => {
  const f = await fixture(true);
  f.flags.held = f.flags.lose = true;
  const { assignment } = await f.begin();
  await Promise.all([f.receipt.promise, f.dispatched.promise]);
  const queued = (await f.view(assignment)).items[0];
  expect(queued.state).toBe("queued");
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  await f.close();
  f.flags.held = f.flags.lose = false;
  const g = await f.open(true);
  g.clock.advance(limits.retryMs);
  await g.receipt.promise;
  expect([...g.recorded.values()]).toContainEqual(["recorded", "duplicate"]);
  const c = { assignment, op: "wake", piece: queued.id, expectedRev: queued.rev };
  const key = queued.current!.submission;
  const input = { c, key };
  await g.app.run(await g.ticket("admit", input), g.original, input,
    s => g.stock.withService(s, "admit", ({ seat, service }) =>
      seat.harness.commit(tx => service.wake(tx, s, c, key), seat.own)));
  const id = await g.ready.promise;
  expect((await g.seat.liveGeneration(g.child, g.seat.own))?.inputs).toEqual([id]);
  expect((await g.view(assignment)).items[0].state).toBe("running");
  expect(g.reports).toEqual([]);
});

test("the independent lifecycle holder can unwind revoked custody after restart but cannot launch", async () => {
  const f = await fixture(true);
  f.flags.held = true;
  const { assignment } = await f.begin();
  await Promise.all([f.receipt.promise, f.dispatched.promise]);
  await f.custody.revoke();
  await f.close();
  f.flags.held = false;
  const g = await f.open(true, f.custody);
  await g.app.recheck(g.life, g.original, assignment, g.stock);
  await g.dispatched.promise;
  const state = await g.seat.harness.commit(tx => heads.get(tx, assignment), g.seat.own);
  expect(state?.slots[0].view.state).toBe("interrupted");
  expect(state?.slots[0].view.freshness).toBe("stale");
  expect(await g.seat.liveGeneration(g.child, g.seat.own)).toBeUndefined();
  await expect(g.view(assignment)).rejects.toThrow("forbidden");
  expect(await g.app.recover(g.life, g.original, g.stock.recover)).toMatchObject({ op: g.start.op, state: "committed" });
  expect(g.reports).toEqual([]);
});

test("the exact sender, material and recipient drive Pi delivery and its report", async () => {
  const f = await fixture(false);
  const { assignment } = await f.begin();
  await f.ready.promise;
  const slot = (await f.view(assignment)).items[0];
  const command = { assignment, piece: slot.id, op: "change", expectedRev: slot.rev };
  const request = { command, args: ["child", f.delta, "urgent"] };
  const ticket = await f.ticket("steer", request);
  const send = () => f.app.run(ticket, f.original, request, s => f.stock.work.steer(s, command, "child", f.delta, "urgent"));
  const sent = await send();
  if (!sent.ok) throw new Error(sent.cause);
  await f.delivery.promise;
  expect(await send()).toEqual(sent);
  const other = await f.ticket("steer", request, "different-checkpoint");
  const replay = await f.app.run(other, f.original, request, s => f.stock.work.steer(s, command, "child", f.delta, "urgent"));
  expect(replay.ok).toBe(false);
  const { seat, child } = f;
  const delivery = await seat.harness.commit(tx => tx.submissionByRequest(child, sent.message.id), seat.own);
  expect(delivery?.status).toBe("queued");
  const agent = await rigAgent({ id: "child", definition: "helper" }, [
    { pieces: [{ text: "green" }] }, { pieces: [{ text: "blue" }] }
  ], { clock: f.clock, loop: await seat.loop(child, { fresh: false }, seat.own) });
  await f.clock.settle(agent.runner.start({ resume: true }).done);
  await f.reported.promise;
  expect((await seat.harness.commit(tx => messages.get(tx, sent.message.id), seat.own))?.state).toBe("sent");
  expect(f.reports).toEqual([]);
});

test("folder authority rejects swapped roles, payloads, assignments and edges while keeping the original grant", async () => {
  const f = await fixture(false);
  const { app, grant, original, stock, custody, life, roster, start, request, host, controller } = f;
  const forged = { ...roster, executor: { ...roster.executor, conversation: roster.supervisor.conversation } };
  await expect(app.register(grant, custody, life, forged, start)).rejects.toThrow("forbidden");
  await expect(app.register(grant, custody, life, roster, { ...start, op: "other" })).rejects.toThrow("forbidden");
  await expect(app.run(custody, original, request, async () => true)).rejects.toThrow();
  await expect(grant.run(s => stock.work.start(s, start))).rejects.toThrow();
  const mismatch = await app.run(grant, original, request, s => stock.work.start(s, { ...start, op: "other" }));
  expect(mismatch.ok).toBe(false);
  expect(await app.recover(life, original, stock.recover)).toBeUndefined();
  const { assignment } = await f.begin();
  await f.ready.promise;
  const slot = (await f.view(assignment)).items[0];
  const query = ["read", assignment];
  const ticket = await f.ticket("read", query);
  expect(ticket.scope.grant.digest).not.toBe(original.digest);
  const stale = await controller.enroll({ ...f.base, grant: "later", generation: "g2", access: f.access("read", query) });
  await expect(app.run(stale, original, query, async () => true)).rejects.toThrow();
  await expect(app.run(ticket, { ...original, digest: "wrong" }, query, async () => true)).rejects.toThrow();
  await expect(app.run(ticket, original, ["read", "other"], async () => true)).rejects.toThrow();
  await expect(app.recover(grant, original, stock.recover)).rejects.toThrow();
  await expect(app.recheck(life, original, "other", stock)).rejects.toThrow();
  const access = { origin: start.origin, basis: start.basis, target: "child", submission: slot.current! };
  await app.run(ticket, original, query, s => stock.withService(s, "read", async ({ binding }) => {
    const edge = { kind: "authorize", action: "read", scope: s, edge: access } as const;
    const authorize = () => host.work!.authorize(s, access, "read", ceilings);
    expect((await authorize()).allowed).toBe(false);
    const right = await app.deps.edge(binding, edge, authorize);
    const state = await f.seat.harness.commit(tx => heads.get(tx, assignment), f.seat.own);
    expect(right.allowed && right.grant).toEqual(state!.slots[0].grant!);
    expect((await app.deps.edge(binding, edge, () => host.work!.authorize(s, access, "cancel", ceilings))).allowed).toBe(false);
    await expect(app.deps.edge(binding, { ...edge, action: "admit" }, authorize)).rejects.toThrow();
    await expect(app.deps.edge(binding, { ...edge, edge: { ...access, target: "other" } }, authorize)).rejects.toThrow();
    await expect(app.deps.edge(binding, { ...edge, edge: { ...access,
      submission: { ...slot.current!, generation: "later" } } }, authorize)).rejects.toThrow();
    await expect(app.deps.edge(binding, { kind: "material", scope: s, recipient: "child", refs: [f.delta] },
      () => host.evidence!.resolve(s, [f.delta], "child"))).rejects.toThrow();
  }));
  expect(await host.authority!.acquire()).toBeUndefined();
  expect(app.deps.request()).toBeUndefined();
  await ticket.revoke();
  await expect(app.run(ticket, original, query, async () => true)).rejects.toThrow();
  await writeFile(join(f.dir, "files", "TURN.md"), "2");
  await expect(f.view(assignment)).rejects.toThrow();
});

test("revoking a live grant in the Pi writer cannot publish the reservation", async () => {
  const f = await fixture(false);
  const charge = f.app.deps.charge;
  let charged = false;
  f.app.deps.charge = async (...args) => {
    const allowed = await charge(...args);
    charged = allowed;
    await f.grant.revoke();
    return allowed;
  };
  await expect(f.begin()).rejects.toThrow();
  expect(charged).toBe(true);
  expect(await f.app.recover(f.life, f.original, f.stock.recover)).toBeUndefined();
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  expect(f.recorded.size).toBe(0);
});

test("the reporter retains the original attempt but cannot publish a result under revoked authority", async () => {
  const f = await fixture(false);
  const { assignment } = await f.begin();
  const { seat, child } = f;
  await Promise.all([f.ready.promise, f.dispatched.promise, f.receipt.promise, f.running.promise]);
  const agent = await rigAgent({ id: "child", definition: "helper" }, [{ pieces: [{ text: "green" }] }],
    { clock: f.clock, loop: await seat.loop(child, { fresh: false }, seat.own) });
  const producer = f.app.deps.producer;
  f.app.deps.producer = async (...args) => {
    if (args[2].reporting) await f.grant.revoke();
    await producer(...args);
  };
  await f.clock.settle(agent.runner.start({ resume: true }).done);
  await f.settled.promise;
  const state = await seat.harness.commit(tx => heads.get(tx, assignment), seat.own);
  expect(state?.slots[0].view.state).toBe("interrupted");
  expect(state?.slots[0].view.result).toBeUndefined();
  expect(await f.app.recover(f.life, f.original, f.stock.recover)).toMatchObject({ op: f.start.op, state: "committed" });
  expect(f.reports).toEqual([]);
});

test("the lifecycle pin outlives expired dispatch without extending it", async () => {
  const f = await fixture(false);
  f.flags.held = true;
  const { assignment } = await f.begin();
  await Promise.all([f.receipt.promise, f.dispatched.promise]);
  f.clock.advance(f.launch.expires - f.clock.now());
  await f.expired.promise;
  const state = await f.seat.harness.commit(tx => heads.get(tx, assignment), f.seat.own);
  expect(state?.slots[0].reason).toBe("expired");
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  await expect(f.begin()).rejects.toThrow();
  expect(await f.app.recover(f.life, f.original, f.stock.recover)).toMatchObject({ op: f.start.op, state: "committed" });
  expect(f.reports).toEqual([]);
});

test("only a live original task can bind its packet, phase, writer and event", async () => {
  const f = await fixture(false);
  const produce = f.app.deps.producer;
  const rejected: string[] = [];
  let entered = false;
  const enter = async () => { entered = true; };
  f.app.deps.producer = async (seat, writer, phase, run) => {
    const { packet } = phase;
    if (packet?.type === "dispatch") {
      await produce(seat, { ...writer, root: "another" }, phase, enter).catch(() => rejected.push("root"));
      await produce(seat, { ...writer, store: "another" }, phase, enter).catch(() => rejected.push("store"));
      await produce(seat, writer, { ...phase, reporting: true }, enter).catch(() => rejected.push("report"));
      const swapped = structuredClone(packet);
      swapped.dispatch.grant.digest = "another";
      await produce(seat, writer, { ...phase, packet: swapped }, enter).catch(() => rejected.push("grant"));
    }
    if (packet?.type === "record" && packet.event.kind === "queued") {
      const swapped = structuredClone(packet);
      swapped.event.audience = ["other"];
      await produce(seat, writer, { ...phase, packet: swapped }, enter).catch(() => rejected.push("audience"));
    }
    await produce(seat, writer, phase, run);
  };
  await f.begin();
  await Promise.all([f.receipt.promise, f.dispatched.promise]);
  expect(rejected.sort()).toEqual(["audience", "grant", "report", "root", "store"]);
  expect(entered).toBe(false);
  expect(f.reports).toEqual([]);
});
