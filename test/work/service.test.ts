// §5.delegation. Invented requests on the memory-seat and empty-answer
// fixtures, with actual Pi submissions and a reopened SQLite writer.
import { defineTask, type TaskId } from "@earendil-works/pi-durable";
import { joined } from "../../src/work/runtime";
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DurablePort, Log } from "../../src/contract";
import type { Ref, TrustedScope } from "../../src/contract/evidence";
import type { ExecutorScope } from "../../src/contract/executor";
import type { Command, Start, StartPiece, WorkEvent, WorkLimits, WorkReply, WorkSnapshot } from "../../src/contract/work";
import { Seats } from "../../src/durable/seats";
import { FakeClock } from "../../src/testing/rig/clock";
import { createWork } from "../../src/work/service";
import { type Dispatch, type Notice, type WorkHost } from "../../src/work/records";

const quiet = () => {};
const log: Log = { debug: quiet, info: quiet, warn: quiet, error: quiet };
const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" as const };
const owner = { user: "fixture", session: "thread" };
const path = { space: "room", branch: "draft", epoch: "1" };
const ref = (id: string, rev = "1"): Ref => ({ space: path.space, kind: "fixture", id, rev, digest: id + rev });
const scope: TrustedScope = { user: owner.user, host: "local", chat: undefined, path,
  principal: "caller", generation: "first", grant: ref("access") };
const limits: WorkLimits = { lifetime: "scoped", rightsLimit: ["read"], budgetLimit: { calls: 3, depth: 4 } };
function piece(slot: number, target = "child-" + slot): StartPiece {
  return { ...limits, slot, target, reportTo: "caller", material: [], briefRef: ref("brief") };
}
function start(op: string, ...rest: StartPiece[]): Start {
  return { op, origin: { root: ref("root") }, basis: { scope: path, sources: [], contracts: [], reads: [] },
    pieces: [piece(1), ...rest] };
}
function ok<T extends object>(reply: WorkReply<T>) {
  if (!reply.ok) throw new Error(reply.cause);
  return reply;
}
function command(view: WorkSnapshot, op: string, index?: number): Command {
  const slot = index !== undefined ? view.items[index] : undefined;
  return { op, assignment: view.assignment, piece: slot?.id, expectedRev: slot?.rev ?? view.rev };
}

const clean: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of clean.splice(0).reverse()) await close(); });

async function fixture(disk = false) {
  const clock = new FakeClock(1000);
  const dir = await mkdtemp(join(tmpdir(), "rph-work-"));
  clean.push(() => rm(dir, { recursive: true, force: true }));
  const port: DurablePort = {
    file: async () => join(dir, "rph.sqlite"), earlierSessions: async () => [],
    earlier: async () => join(dir, "unused.sqlite")
  };
  const seen: Dispatch[] = [];
  const notices: Notice[] = [];
  const stops: string[] = [];
  const recorded = new Map<string, WorkEvent>();
  const queues = new Map<string, string[]>();
  const flags = { tool: undefined as TaskId | undefined, stale: false, blocked: false, held: false, lost: false, grant: scope.grant, expires: undefined as number | undefined };
  const open = async () => {
    const seats = new Seats(disk ? port : undefined, log, settings);
    seats.clock = clock;
    const hold = () => seats.hold(owner, settings);
    const held = await hold();
    const { seat } = held;
    const conversation = (await seat.harness.conversation(await seat.conversation("fixture", seat.own), seat.own))!;
    const host: WorkHost = {
      hold, now: clock.now, cursorKey: new Uint8Array([4, 8, 7]),
      limits: { pieces: 10, observers: 5, graph: 40, rows: 8, bytes: 24000, inputBytes: 16000,
        scan: 8, minCheckMs: 5, maxCheckMs: 1000, retryMs: 20 },
      caller: async (s, _action, _input, tx) => s.host !== scope.host || s.principal === "viewer" && tx ? null : {
        session: owner.session, node: s.principal, checkpoint: "step", tool: flags.tool, work: (s as ExecutorScope).work
      },
      reserve: async (_tx, s, input, work, submission) => ({
        node: input.target, peer: input.target === "peer", expires: flags.expires, owed: false,
        executor: { ...s, chat: undefined, session: owner.session, principal: input.target, executor: input.target,
          work: { ...work, conversation: String(conversation.id), session: owner.session }, submission }
      }),
      transfer: async (_tx, s, _dispatch, to, acceptance) => acceptance.id === "accepted" ? { ...s, principal: to } : null,
      dependencies: async (_tx, node) => queues.get(node) ?? [],
      port: {
        authorize: async (_s, _edge, _action, l) => flags.blocked ? { allowed: false, reason: "revoked" }
          : { allowed: true, grant: flags.grant, limits: { ...l, rightsLimit: ["read", "write"], budgetLimit: { ...l.budgetLimit, calls: 9 } } },
        resolveRecipient: async (_s, target) => target === "absent" ? { resolved: false, reason: "missing" }
          : { resolved: true, recipient: target, generation: "first" },
        checkBasis: async () => flags.stale ? { status: "conflict", changed: [] } : { status: "current" },
        record: async (_s, event) => {
          const duplicate = recorded.has(event.id);
          recorded.set(event.id, event);
          if (flags.lost) throw new Error("lost");
          return { ...event, status: duplicate ? "duplicate" : "recorded" };
        }
      },
      admit: async (tx, d) => {
        if (flags.held) return "held";
        const requestId = d.executor.submission;
        if (!await tx.submissionByRequest(conversation.id, requestId)) {
          await conversation.admit(tx, { requestId, type: "write", entry: { kind: "fixture.work", data: { requestId } } });
          seen.push(d);
        }
        return "admitted";
      },
      deliver: async (tx, notice) => {
        if (!await tx.submissionByRequest(conversation.id, notice.id)) {
          await conversation.admit(tx, { type: "write", requestId: notice.id, entry: { kind: "fixture.notice", data: { id: notice.id } } });
          notices.push(notice);
        }
        return "admitted";
      },
      stop: async (_tx, d, target) => { stops.push(d.executor.executor + "-" + target); },
      range: async (s, r, q) => ({ generation: s.generation, scope: path, epoch: path.epoch, field: "result",
        revision: r.rev, from: q.from, to: q.to, text: r.id.slice(q.from, q.to), missing: [] })
    };
    const service = createWork(host);
    service.install(seat);
    const view = async (assignment: string) => {
      await clock.idle();
      const v = await service.work.read(scope, assignment);
      if (!("assignment" in v)) throw new Error(v.unavailable);
      return v;
    };
    const close = async () => { held.release(); await seats.close(); };
    clean.push(close);
    return { ...service, seat, view, host, close };
  };
  return { ...await open(), open, clock, flags, seen, notices, stops, recorded, queues };
}

for (const disk of [false, true]) test("reserve once, continue a pinned page, rejoin, retain exact results " + (disk ? "across SQLite reopen" : "in memory"), async () => {
  const f = await fixture(disk);
  const request = start("create", piece(2), piece(3, "absent"));
  request.join = { kind: "one", slots: [1] };
  request.notice = { changes: ["completed"], mode: "wake", recipient: scope.principal };
  const [a, b] = await Promise.all([f.work.start(scope, request), f.work.start(scope, request)]);
  const { assignment, join } = ok(a);
  expect(b).toEqual(a);
  expect(ok(a).pieces.items[2].state).toBe("refused");
  expect((await f.work.start(scope, { ...request, origin: { root: ref("changed") } })).ok).toBeFalse();
  const first = await f.view(assignment);
  expect(first.items.map(p => p.state)).toEqual(["running", "running", "refused"]);
  expect(f.seen).toHaveLength(2);
  const child = f.seen.find(d => d.input.slot === 1)!;
  const e = child.executor;
  expect(child.limits).toEqual(limits);
  const page = await f.work.read(scope, assignment, first.rev, { limit: 1 });
  if (!("items" in page) || !page.more) throw new Error("cursor");
  const forbidden = await f.work.read({ ...scope, principal: "viewer" }, assignment, first.rev, { cursor: page.next });
  expect(forbidden).toEqual({ unavailable: "stale" });
  expect(ok(await f.work.detach(scope, command(first, "detach"), join!.id)).join.state).toBe("detached");
  const next = await f.view(assignment);
  const waiting = ok(await f.work.join(scope, command(next, "again"), { kind: "named", pieces: [e.work.piece] })).join;
  expect(waiting.state).toBe("waiting");
  expect((await f.executor.settle({ ...e, submission: "other" }, e.work.piece, e.work.attempt, { state: "completed", result: ref("bad") })).ok).toBeFalse();
  const partial = ref("interim");
  ok(await f.executor.publishPartial(e, e.work.piece, partial));
  const result = ref("final");
  const settle = () => f.executor.settle(e, e.work.piece, e.work.attempt, { state: "completed", result });
  const decision = ok(await settle());
  expect(await settle()).toEqual(decision);
  const current = await f.view(assignment);
  expect(f.notices.filter(n => n.event.kind === "completed")).toHaveLength(1);
  expect(current.items[0].state).toBe("completed");
  expect(f.seen).toHaveLength(2);
  if (disk) await f.close();
  const live = disk ? await f.open() : f;
  const more = await live.work.read(scope, assignment, first.rev, { cursor: page.next });
  expect("items" in more && more.items[0].id).toBe(first.items[1].id);
  const list = await live.work.list(scope, { owner: scope.principal, origin: request.origin });
  expect(list.items[0].assignment).toBe(assignment);
  const detail = await live.work.details(scope, { assignment, rev: current.rev, section: "joins" }, {});
  expect(detail.items.map(i => i.state)).toEqual(["detached", "ready"]);
  const ready = await live.work.details(scope, { assignment, rev: current.rev, section: "ready",
    join: waiting.id, joinRev: detail.items[1].rev }, {});
  expect(ready.items.map(p => p.id)).toEqual([e.work.piece]);
  expect((await live.work.result(scope, { work: e.work, result: partial }, { from: 0, to: 3 })).provisional).toBeTrue();
  expect((await live.work.result(scope, { work: e.work, result }, { from: 0, to: 4 })).text).toBe("fina");
  expect((await live.work.result(scope, { work: { ...e.work, attempt: "fake" }, result }, { from: 0, to: 4 })).unavailable).toBe("unknown");
  expect(await live.work.start(scope, request)).toEqual(a);
  expect(f.seen).toHaveLength(2);
  expect((await live.work.check(scope, assignment, current.watermark)).items).toEqual([]);
});

test("a queued cycle with an exit, child question, first answer, steering, deadline and passive checks", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("group", piece(2))));
  const current = await f.view(assignment);
  const child = f.seen.find(d => d.input.slot === 1)!.executor;
  const [one, two] = current.items;
  f.queues.set("child-2", ["caller"]);
  const cycle = await f.work.join(scope, command(current, "cycle"), { kind: "all" });
  expect(!cycle.ok && cycle.cause).toBe("cycle");
  const waiting = ok(await f.work.join(scope, command(current, "alternative"), { kind: "any" })).join;
  expect(waiting.state).toBe("waiting");
  const question = ref("query");
  const sent = ok(await f.executor.ask(child, one.id, "caller", { request: "question", bodyRef: question, priority: "urgent" }));
  const asking = await f.view(assignment);
  expect(asking.items[0].state).toBe("waiting");
  expect(f.notices.map(n => [n.join?.interrupt, n.message?.id])).toEqual([["question", sent.message.id]]);
  const answers = await Promise.all(["a", "b"].map(op => f.work.answer(scope, command(asking, op, 0), question, ref(op))));
  expect(answers.filter(a => a.ok)).toHaveLength(1);
  const running = await f.view(assignment);
  expect(f.notices[1].message?.replyTo).toBe(sent.message.id);
  expect(running.items[0].state).toBe("running");
  const watch = ok(await f.work.subscribe(scope, command(running, "follow"),
    { recipient: "caller", mode: "passive", changes: ["steer"], checkEveryMs: 10 })).subscription;
  f.queues.clear();
  const next = await f.view(assignment);
  ok(await f.work.join(scope, command(next, "select"), { kind: "one", pieces: [two.id], until: f.clock.now() + 30 }));
  ok(await f.work.steer(scope, command(next, "urgent", 0), "child-1", ref("word"), "urgent"));
  const after = await f.view(assignment);
  expect(f.notices.at(-1)?.priority).toBe("urgent");
  expect(f.notices.filter(n => n.join)).toHaveLength(1);
  f.clock.advance(10);
  await f.clock.idle();
  expect(f.notices).toHaveLength(3);
  const tick = await f.view(assignment);
  const schedule = await f.work.details(scope, { assignment, section: "subscriptions", rev: tick.rev }, {});
  expect(schedule.items[0]?.nextDue).toBe(f.clock.now() + 10);
  expect(tick.watermark).toBe(after.watermark);
  f.clock.advance(20);
  const expired = await f.view(assignment);
  expect(f.notices.at(-1)?.join?.interrupt).toBe("deadline");
  expect(expired.items).toEqual(after.items);
  ok(await f.work.unsubscribe(scope, command(expired, "off"), watch.id));
  expect((await f.work.events(scope, assignment, "0", { scan: 1 })).through).toBe("1");
});

test("nested Stop follows ownership, fences exact peer submissions and leaves independent jobs", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("outer", piece(2, "peer"), { ...piece(3), lifetime: "job" })));
  const current = await f.view(assignment);
  const parent = f.seen.find(d => d.input.slot === 1)!.executor;
  const nested = start("nested");
  nested.origin = parent.work;
  nested.pieces[0] = { ...piece(1, "nested"), rightsLimit: ["read", "write"], reportTo: parent.executor };
  const sub = ok(await f.work.start(parent, nested));
  const child = await f.view(sub.assignment);
  expect(child.items[0].state).toBe("running");
  const inherited = f.seen.find(d => d.input.target === "nested")!;
  expect(inherited.limits.budgetLimit.depth).toBe(3);
  expect(inherited.limits.rightsLimit).toEqual(["read"]);
  const target = current.items[1].current!;
  expect((await f.work.cancel(scope, { ...command(current, "miss", 1), ...target, target: "submission", submission: "wrong" })).ok).toBeFalse();
  ok(await f.work.cancel(scope, { ...command(current, "drop", 1), ...target, target: "submission" }));
  const before = await f.view(assignment);
  const cancelled = ok(await f.work.cancel(scope, { assignment, op: "stop", expectedRev: before.rev, target: "assignment" }));
  expect(cancelled.survivors.map(s => s.piece)).toEqual([current.items[2].id]);
  expect((await f.view(sub.assignment)).items[0].state).toBe("cancelled");
  expect(f.stops.sort()).toEqual(["child-1-owned", "nested-owned", "peer-submission"]);
  expect((await f.executor.settle(parent, parent.work.piece, parent.work.attempt, { state: "completed", result: ref("late") })).ok).toBeFalse();
  expect((await f.view(assignment)).items.map(p => p.state)).toEqual(["cancelled", "cancelled", "running"]);
});

test("attempt identity, stale settlement quarantine, transfer CAS, old partial and read-only authority", async () => {
  const f = await fixture();
  const request = start("request");
  const { assignment } = ok(await f.work.start(scope, request));
  const first = await f.view(assignment);
  const original = f.seen[0].executor;
  const piece = original.work.piece;
  const partial = ref("previous");
  ok(await f.executor.publishPartial(original, piece, partial));
  f.flags.stale = true;
  const stale = await f.executor.settle(original, piece, original.work.attempt, { state: "completed", result: ref("stale") });
  expect(!stale.ok && stale.cause).toBe("stale");
  f.flags.stale = false;
  const second = await f.view(assignment);
  expect(second.items[0].freshness).toBe("stale");
  const retried = ok(await f.work.retry(scope, { ...command(second, "retry", 0), piece }, request.basis));
  expect(retried.work.attempt).not.toBe(original.work.attempt);
  const third = await f.view(assignment);
  expect(f.seen).toHaveLength(2);
  expect(f.seen[1].prior).toEqual(original.work);
  expect(f.seen[1].executor.submission).not.toBe(original.submission);
  expect((await f.executor.publishPartial(original, piece, ref("fake"))).ok).toBeFalse();
  const old = await f.work.result(scope, { work: original.work, result: partial }, { from: 0, to: 3 });
  expect(old.text).toBe("pre");
  expect(old.provisional).toBeTrue();
  const viewer = { ...scope, principal: "viewer" };
  expect((await f.work.transfer(viewer, command(third, "no", 0), "next", { ...limits, acceptance: ref("accepted") })).ok).toBeFalse();
  expect((await f.work.transfer(scope, command(first, "old", 0), "next", { ...limits, acceptance: ref("accepted") })).ok).toBeFalse();
  expect((await f.work.transfer(scope, command(third, "refused", 0), "next", { ...limits, acceptance: ref("no") })).ok).toBeFalse();
  ok(await f.work.transfer(scope, command(third, "new", 0), "next", { ...limits, acceptance: ref("accepted") }));
  const current = await f.view(assignment);
  expect((await f.work.details(scope, { assignment, section: "attempts", rev: current.rev, piece, pieceRev: current.items[0].rev }, {})).items).toHaveLength(2);
  expect((await f.work.list(viewer, { state: ["failed"], scan: 1 })).through).toBe("1");
  f.flags.blocked = true;
  expect((await f.work.result(scope, { work: original.work, result: partial }, { from: 0, to: 3 })).text).toBeUndefined();
});

test("SQLite restores only the held attempt, silent timers, lost acknowledgments and one continuation", async () => {
  const f = await fixture(true);
  f.flags.held = true;
  f.flags.lost = true;
  const request = start("delayed");
  request.join = { kind: "all" };
  const { assignment } = ok(await f.work.start(scope, request));
  const held = await f.view(assignment);
  expect(held.items[0].state).toBe("queued");
  expect(f.recorded.size).toBe(1);
  await f.close();
  f.flags.held = false;
  f.flags.lost = false;
  const reopened = await f.open();
  await f.clock.idle();
  f.clock.advance(20);
  const current = await reopened.view(assignment);
  expect(current.items[0].state).toBe("running");
  expect(f.seen).toHaveLength(1);
  expect(f.recorded.size).toBe(2);
  const e = f.seen[0].executor;
  const outcome = { state: "completed" as const, result: ref("settled") };
  const decision = ok(await reopened.executor.settle(e, e.work.piece, e.work.attempt, outcome));
  await reopened.close();
  const last = await f.open();
  expect(await last.executor.settle(e, e.work.piece, e.work.attempt, outcome)).toEqual(decision);
  await last.view(assignment);
  expect(f.notices.map(n => n.join?.state)).toEqual(["ready"]);
  expect(f.seen).toHaveLength(1);
});

test("custody expires on Pi time and a revoked grant cannot resume a paused checkpoint", async () => {
  const f = await fixture();
  f.flags.expires = 1060;
  const { assignment } = ok(await f.work.start(scope, start("temporary")));
  const first = await f.view(assignment);
  await f.seat.harness.commit(tx => f.interrupt(tx, scope, command(first, "hold", 0), "pause"), f.seat.own);
  const paused = await f.view(assignment);
  expect(paused.items[0].state).toBe("paused");
  f.flags.grant = ref("access", "2");
  expect((await f.work.resume(scope, command(paused, "revoked", 0), ref("cut"))).ok).toBeFalse();
  f.flags.grant = scope.grant;
  ok(await f.work.resume(scope, command(paused, "resume", 0), ref("cut")));
  expect((await f.view(assignment)).items[0].state).toBe("running");
  f.clock.advance(60);
  expect((await f.view(assignment)).items[0].state).toBe("interrupted");
  expect(f.stops).toEqual(["child-1-expiry"]);
  expect(f.seen).toHaveLength(1);
});

test("a Pi continuation consumes the winning revision once and effect evidence rolls back with its writer", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("begin", piece(2))));
  const initial = await f.view(assignment);
  const who = f.seen.find(d => d.input.slot === 2)!.executor;
  const waiting = Promise.withResolvers<string>();
  const wake = Promise.withResolvers<string>();
  const listener = defineTask<{ key: string }, { phase: "register" } | { phase: "resume"; join: string }, null>({
    name: "fixture.work-listener", version: 1,
    initial: () => ({ phase: "register" }),
    phases: {
      register: async (task, rt, ctx) => {
        f.flags.tool = task.id;
        let key = "";
        await rt.commit(async tx => {
          const commandApi = f.inTransaction(tx).writes;
          const result = ok(await commandApi.join(scope, command(initial, "park"), { kind: "any" }));
          key = result.join.id;
          return { status: "sleeping", signals: [joined.key(key)], checkpoint: { phase: "resume", join: key } };
        }, ctx);
        waiting.resolve(key);
      },
      resume: async (task, rt, ctx) => {
        const key = task.state.checkpoint.join!;
        const signal = await rt.readSignal(joined, key, ctx);
        await rt.commit(async tx => {
          const item = await f.continuation(tx, scope, assignment, key);
          if (signal?.kind === "value" && item.rev === signal.value.rev && item.state === "ready") wake.resolve(key);
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }, ctx);
      }
    },
    abort: async (_, rt, ctx) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx)
  });
  f.seat.addTasks([listener]);
  const conversationId = await f.seat.conversation("fixture", f.seat.own);
  const task = await f.seat.harness.commit(tx => tx.createTask(listener, { key: assignment }, {
    conversationId, ownership: { kind: "conversation" }
  }), f.seat.own);
  const key = await waiting.promise;
  const effect = ref("effect");
  await expect(f.seat.harness.commit(async tx => {
    await f.effect(tx, who, "write", 0, effect);
    throw new Error("rollback");
  }, f.seat.own)).rejects.toThrow("rollback");
  expect((await f.view(assignment)).items[1].rev).toBe(initial.items[1].rev);
  const record = () => f.seat.harness.commit(tx => f.effect(tx, who, "write", 0, effect), f.seat.own);
  expect((await record()).fresh).toBeTrue();
  expect((await record()).fresh).toBeFalse();
  await expect(f.seat.harness.commit(tx => f.effect(tx, who, "write", 0, ref("other")), f.seat.own)).rejects.toThrow("conflict");
  const result = ok(await f.executor.settle(who, who.work.piece, who.work.attempt, { state: "completed", result: ref("answer") }));
  await f.seat.harness.waitForTask(task, f.seat.own);
  expect(await wake.promise).toBe(key);
  const current = await f.view(assignment);
  expect(current.items[1].lastSeq).toBe(result.receipt.seq);
  expect((await f.work.details(scope, { assignment, rev: current.rev, section: "effects",
    piece: who.work.piece, pieceRev: current.items[1].rev }, {})).items).toEqual([effect]);
  expect(f.notices).toEqual([]);
  await expect(record()).rejects.toThrow("forbidden");
});

test("refusal detail, message receipts, bounded filtered pages and cursor rejection", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("reasons", piece(2, "absent"))));
  const initial = await f.view(assignment);
  const detail = await f.pieceDetail(scope, assignment, initial.items[1].detail);
  expect(detail?.receipt.state).toBe("refused");
  expect(detail?.reason).toBe("unavailable");
  const who = f.seen[0].executor;
  const sent = ok(await f.work.steer(scope, command(initial, "word", 0), who.executor, ref("words"), "normal"));
  await f.clock.idle();
  const c = { ...command(initial, "sent", 0), expectedRev: sent.message.rev };
  const placed = await f.seat.harness.commit(tx => f.message(tx, who, c, sent.message.id, "sent"), f.seat.own);
  expect(placed.state).toBe("sent");
  const snapshot = await f.view(assignment);
  const receipts = await f.work.details(scope, { assignment, section: "deliveries", rev: snapshot.rev,
    piece: who.work.piece, pieceRev: snapshot.items[0].rev }, {});
  expect((await f.messageDetail(scope, assignment, who.work.piece, receipts.items[0]))?.state).toBe("admitted");
  expect((await f.messageDetail(scope, assignment, who.work.piece, receipts.items[1]))?.state).toBe("sent");
  expect(await f.messageDetail(scope, assignment, initial.items[1].id, receipts.items[0])).toBeUndefined();
  await expect(f.seat.harness.commit(tx => f.message(tx, who, c, sent.message.id, "sent"), f.seat.own)).rejects.toThrow();
  const page = await f.work.events(scope, assignment, "0", { scan: 2 });
  expect(page.more).toBeTrue();
  expect((await f.work.events(scope, assignment, "1", { cursor: page.next })).unavailable).toBe("stale");
  expect((await f.work.events(scope, assignment, "0", { cursor: page.next + "x" })).unavailable).toBe("stale");
  expect((await f.work.events(scope, assignment, "0", { signal: AbortSignal.abort() })).unavailable).toBe("cancelled");
  const small = await f.work.events(scope, assignment, "0", { bytes: 800 });
  expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThanOrEqual(800);
  expect(small.gaps[0]?.reason).toBe("overloaded");
});

test("a verified existing Pi submission can be linked once without redispatch and a gap stays unknown", async () => {
  const f = await fixture(true);
  const seat = f.seat;
  const conversation = await seat.conversation("fixture", seat.own);
  const channel = (await seat.harness.conversation(conversation, seat.own))!;
  const request = "legacy-result";
  const submission = await seat.harness.commit(tx => channel.admit(tx, {
    requestId: request, type: "write", entry: { kind: "fixture.previous", data: { request } }
  }), seat.own);
  const proof = { conversation, submission, request, result: ref("prior") };
  const adopt = (key: string) => seat.harness.commit(tx =>
    f.adopt(tx, scope, start("prior"), piece(1), { ...proof, request: key }), seat.own);
  const gap = await adopt("unknown");
  expect(!gap.ok && gap.cause).toBe("unknown");
  const receipt = ok(await adopt(request));
  expect(await adopt(request)).toEqual(receipt);
  const view = await f.view(receipt.assignment);
  expect(view.items[0].state).toBe("completed");
  expect(view.items[0].result?.result).toEqual(proof.result);
  expect(f.seen).toHaveLength(0);
});

test("release keeps authorized standing and job work, preserving the original outcome of a failed join across retry", async () => {
  const f = await fixture();
  const request = start("life", { ...piece(2), lifetime: "standing" }, { ...piece(3), lifetime: "job" }, piece(4));
  request.join = { kind: "all" };
  const { assignment } = ok(await f.work.start(scope, request));
  await f.view(assignment);
  const child = f.seen.find(d => d.input.slot === 4)!.executor;
  ok(await f.executor.settle(child, child.work.piece, child.work.attempt, { state: "failed", cause: "failed" }));
  const failed = await f.view(assignment);
  const info = await f.work.details(scope, { assignment, rev: failed.rev, section: "joins" }, {});
  const item = info.items[0];
  expect(item.interrupt).toBe("failure");
  ok(await f.work.retry(scope, { ...command(failed, "again", 3), piece: child.work.piece }, request.basis));
  const restarted = await f.view(assignment);
  const prior = await f.work.details(scope, { assignment, rev: restarted.rev, section: "ready", join: item.id, joinRev: item.rev }, {});
  expect(prior.items.map(p => p.state)).toEqual(["failed"]);
  const ended = ok(await f.seat.harness.commit(tx => f.inTransaction(tx).release(scope, command(restarted, "release")), f.seat.own));
  expect(ended.survivors.map(w => w.piece)).toEqual(restarted.items.slice(1, 3).map(p => p.id));
  expect((await f.view(assignment)).items.map(p => p.state)).toEqual(["cancelled", "running", "running", "cancelled"]);
});

test("held follow coalesces on resume, unsubscribes on transfer and rejects a superseded supervisor", async () => {
  const f = await fixture();
  const request = start("held");
  request.notice = { changes: ["paused", "running"], mode: "wake", recipient: "watcher" };
  const { assignment } = ok(await f.work.start(scope, request));
  const initial = await f.view(assignment);
  const before = f.notices.length;
  await f.seat.harness.commit(tx => f.interrupt(tx, scope, command(initial, "pause", 0), "pause"), f.seat.own);
  const held = await f.view(assignment);
  expect(f.notices).toHaveLength(before);
  ok(await f.work.resume(scope, command(held, "unpause", 0), ref("cut")));
  const current = await f.view(assignment);
  expect(f.notices).toHaveLength(before + 1);
  expect(f.notices.at(-1)?.covered).toHaveLength(2);
  ok(await f.work.transfer(scope, command(current, "give", 0), "next", { ...limits, acceptance: ref("accepted") }));
  const changed = await f.view(assignment);
  expect((await f.work.details(scope, { assignment, rev: changed.rev, section: "subscriptions" }, {})).items).toEqual([]);
  expect((await f.work.steer(scope, command(changed, "old", 0), "child-1", ref("late"), "urgent")).ok).toBeFalse();
  expect(f.seen).toHaveLength(1);
});

test("historical result continuation stays signed to its reader, query, attempt and store", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("range")));
  await f.view(assignment);
  const e = f.seen[0].executor;
  const result = ref("wide");
  const target = { work: e.work, result };
  ok(await f.executor.settle(e, e.work.piece, e.work.attempt, { state: "completed", result }));
  const read = f.host.range;
  f.host.range = async (s, r, q) => q.cursor === "inner" ? read(s, r, q) :
    { ...await read(s, r, { ...q, to: 2 }), next: 2, cursor: "inner" };
  const first = await f.work.result(scope, target, { from: 0, to: 4 });
  expect(first.text).toBe("wi");
  expect(first.cursor).not.toBe("inner");
  const next = { from: 2, to: 4, cursor: first.cursor };
  expect((await f.work.result(scope, target, next)).text).toBe("de");
  expect((await f.work.result({ ...scope, principal: "viewer" }, target, next)).unavailable).toBe("stale");
  expect((await f.work.result(scope, target, { ...next, from: 1 })).unavailable).toBe("stale");
});

test("pausing an assignment updates every live piece and the private reporter stays bound to its attempt", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("cohort", piece(2))));
  const view = await f.view(assignment);
  await f.seat.harness.commit(tx => f.interrupt(tx, scope, command(view, "pause"), "pause"), f.seat.own);
  const held = await f.view(assignment);
  expect(held.items.map(s => s.state)).toEqual(["paused", "paused"]);
  ok(await f.work.resume(scope, command(held, "resume"), ref("resume-cut")));
  expect((await f.view(assignment)).items.map(s => s.state)).toEqual(["running", "running"]);
  expect(f.seen).toHaveLength(2);
  const first = f.seen[0].executor;
  const send = (who: ExecutorScope) => f.seat.harness.commit(tx => f.inTransaction(tx).report(who,
    { request: "step", kind: "progress", priority: "normal", bodyRef: ref("update") }), f.seat.own);
  const result = ok(await send(first));
  expect(await send(first)).toEqual(result);
  await expect(send({ ...first, submission: "different" })).rejects.toThrow();
  await f.clock.idle();
  expect(f.notices.map(n => n.message?.id)).toEqual([result.message.id]);
});

test("uncertain admission uses the original key and an interrupted checkpoint can still settle after resume", async () => {
  const f = await fixture();
  const admit = f.host.admit;
  f.host.admit = async (tx, dispatch) => {
    await admit(tx, dispatch);
    return "unknown";
  };
  const request = start("uncertain");
  const { assignment } = ok(await f.work.start(scope, request));
  const initial = await f.view(assignment);
  expect(initial.status).toBe("unknown");
  const e = f.seen[0].executor;
  const piece = e.work.piece;
  const c = command(initial, "recover", 0);
  expect((await f.work.retry(scope, { ...c, piece }, request.basis)).ok).toBeFalse();
  f.host.admit = admit;
  await f.seat.harness.commit(tx => f.reconcile(tx, scope, c, e.submission), f.seat.own);
  expect((await f.view(assignment)).items[0].state).toBe("running");
  const pause = () => f.executor.settle(e, piece, e.work.attempt, { state: "interrupted", cause: "input" });
  const first = ok(await pause());
  const held = await f.view(assignment);
  ok(await f.work.resume(scope, command(held, "resume", 0), ref("cut")));
  await f.clock.idle();
  expect(await pause()).toEqual(first);
  ok(await f.executor.settle(e, piece, e.work.attempt, { state: "completed", result: ref("done") }));
  expect((await f.view(assignment)).items[0].state).toBe("completed");
  expect(f.seen).toHaveLength(1);
});
