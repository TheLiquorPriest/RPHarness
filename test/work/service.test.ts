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
import { digest, heads, type Dispatch, type Notice, type WorkHost } from "../../src/work/records";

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
  const boot: ((seat: Awaited<ReturnType<WorkHost["hold"]>>["seat"]) => void)[] = [];
  const strict = (s: TrustedScope) => {
    if (!Object.hasOwn(s, "chat") || s.chat !== undefined) throw new Error("scope");
    return s;
  };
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
        scan: 8, rawBytes: 500000, rawReads: 250, activeBytes: 128000, minCheckMs: 5, maxCheckMs: 1000, retryMs: 20 },
      preflight: async s => strict(s).host === scope.host && s.principal !== "viewer",
      caller: async (s, _action, _input, tx) => strict(s).host !== scope.host || s.principal === "viewer" && tx ? null : {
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
        authorize: async (s, _edge, _action, l) => !strict(s) || flags.blocked ? { allowed: false, reason: "revoked" }
          : { allowed: true, grant: flags.grant, limits: { ...l, rightsLimit: ["read", "write"], budgetLimit: { ...l.budgetLimit, calls: 9 } } },
        resolveRecipient: async (s, target) => !strict(s) || target === "absent" ? { resolved: false, reason: "missing" }
          : { resolved: true, recipient: target, generation: "first" },
        checkBasis: async s => !strict(s) || flags.stale ? { status: "conflict", changed: [] } : { status: "current" },
        record: async (s, event) => {
          strict(s);
          const duplicate = recorded.has(event.id);
          recorded.set(event.id, event);
          if (flags.lost) throw new Error("lost");
          return { ...event, status: duplicate ? "duplicate" : "recorded" };
        }
      },
      admit: async (tx, d) => {
        strict(d.executor);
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
    for (const register of boot) register(seat);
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
  return { ...await open(), boot, open, clock, flags, seen, notices, stops, recorded, queues };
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
  expect(tick.rev).toBe(after.rev);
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
  const stillHeld = await reopened.view(assignment);
  expect(stillHeld.items[0].state).toBe("queued");
  await reopened.seat.harness.commit(tx => reopened.wake(tx, scope, command(stillHeld, "admit", 0),
    stillHeld.items[0].current!.submission), reopened.seat.own);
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
  const admitted = await f.view(assignment);
  const history = await f.work.details(scope, { assignment, section: "deliveries", rev: admitted.rev,
    piece: who.work.piece, pieceRev: admitted.items[0].rev }, {});
  expect(history.items[0].rev).toBe(sent.message.rev);
  expect(f.notices[0].message?.rev).toBe(history.items[1].rev);
  const c = { ...command(initial, "sent", 0), expectedRev: history.items[1].rev };
  const placed = await f.seat.harness.commit(tx => f.message(tx, who, c, sent.message.id, "sent"), f.seat.own);
  expect(placed.state).toBe("sent");
  const snapshot = await f.view(assignment);
  const receipts = await f.work.details(scope, { assignment, section: "deliveries", rev: snapshot.rev,
    piece: who.work.piece, pieceRev: snapshot.items[0].rev }, {});
  expect(new Set(receipts.items.map(r => r.rev)).size).toBe(3);
  const stages = await Promise.all(receipts.items.map(ref => f.messageDetail(scope, assignment, who.work.piece, ref)));
  expect(stages.map(m => m?.state)).toEqual(["queued", "admitted", "sent"]);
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
  f.host.admit = async (tx, dispatch, supervisor) => {
    await admit(tx, dispatch, supervisor);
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

test("chatless scopes and packet actors survive reopen, missing trust never opens a writer", async () => {
  const f = await fixture(true);
  const { chat, ...missing } = scope;
  let holds = 0;
  const hold = f.host.hold;
  f.host.hold = s => { holds++; return hold(s); };
  expect((await f.work.start(missing as TrustedScope, start("missing"))).ok).toBeFalse();
  expect((await f.work.start({ ...scope, principal: "viewer" }, start("observe"))).ok).toBeFalse();
  expect(await f.work.read(missing as TrustedScope, "absent")).toEqual({ unavailable: "forbidden" });
  expect(holds).toBe(0);
  const { assignment } = ok(await f.work.start(scope, start("parent")));
  await f.view(assignment);
  const parent = f.seen[0].executor;
  const nested = start("nested");
  nested.origin = parent.work;
  nested.pieces[0] = { ...piece(1, "nested"), reportTo: parent.principal };
  f.flags.held = true;
  const sub = ok(await f.work.start(parent, nested));
  const last = await f.view(sub.assignment);
  await f.close();
  const reopened = await f.open();
  f.clock.advance(100);
  await f.clock.idle();
  expect(f.seen).toHaveLength(1);
  f.flags.held = false;
  await reopened.seat.harness.commit(tx => reopened.wake(tx, parent, command(last, "wake", 0),
    last.items[0].current!.submission), reopened.seat.own);
  await f.clock.idle();
  const e = f.seen[1].executor;
  expect(Object.hasOwn(e, "chat")).toBeTrue();
  const body = ref("select");
  const asking = ok(await reopened.executor.ask(e, e.work.piece, parent.principal,
    { request: "ask", priority: "urgent", bodyRef: body }));
  const question = await reopened.view(sub.assignment);
  const player = { ...scope, principal: "player" };
  const authorize = reopened.host.port.authorize;
  reopened.host.port.authorize = async (s, edge, action, limits) =>
    action === "deliver" && edge.recipient === e.principal && s.principal !== player.principal
      ? { allowed: false, reason: "sender" } : authorize(s, edge, action, limits);
  const answer = command(question, "choice", 0);
  const answered = ok(await reopened.work.answer(player, answer, body, ref("choice")));
  expect(await reopened.work.answer(player, answer, body, ref("choice"))).toEqual(answered);
  await f.clock.idle();
  expect(f.notices.map(n => n.message?.from)).toEqual([e.principal, player.principal]);
  expect(f.notices.at(-1)?.message?.replyTo).toBe(asking.message.id);
  expect(f.recorded.size).toBeGreaterThan(3);
});

test("split custody indexes only current owners, protects membership and preserves a sibling follow", async () => {
  const f = await fixture();
  const request = start("mixed", piece(2), piece(3, "absent"));
  request.notice = { recipient: "observer", mode: "wake", changes: ["completed"] };
  const { assignment } = ok(await f.work.start(scope, request));
  const first = await f.view(assignment);
  const next = { ...scope, principal: "next" };
  const grant = f.host.port.authorize;
  let moved = false;
  f.host.port.authorize = async (s, edge, action, limits) => {
    if (s.principal === next.principal && edge.target !== "child-2" ||
      s.principal === scope.principal && moved && edge.target === "child-2" || edge.target === "absent")
      return { allowed: false, reason: "other" };
    return grant(s, edge, action, limits);
  };
  ok(await f.work.transfer(scope, command(first, "change", 1), next.principal, { ...limits, acceptance: ref("accepted") }));
  moved = true;
  const lookup = await f.work.list(next, { owner: next.principal, origin: request.origin, session: owner.session });
  expect(lookup.items.map(i => i.assignment)).toEqual([assignment]);
  const visible = await f.work.read(next, assignment);
  if (!("items" in visible)) throw new Error("visibility");
  expect(visible.high).toBe("1");
  expect(visible.items.map(i => i.id)).toEqual([first.items[1].id]);
  const previous = await f.view(assignment);
  expect(previous.high).toBe("2");
  expect(previous.items.map(i => i.state)).toEqual(["running", "refused"]);
  const partial = await f.work.events(next, assignment, "0", { limit: 1 });
  expect(partial.high).toBe("3");
  const rest = await f.work.events(next, assignment, "0", { cursor: partial.next });
  expect([...partial.items, ...rest.items].map(row => row.kind)).toEqual(["queued", "running", "transfer"]);
  const oldEvents = await f.work.events(scope, assignment, "0", {});
  expect(oldEvents.high).toBe("3");
  expect(oldEvents.items.some(row => row.work.piece === first.items[1].id)).toBeFalse();
  expect((await f.pieceDetail(scope, assignment, previous.items[1].detail))?.receipt.state).toBe("refused");
  const named = { kind: "one" as const, pieces: [visible.items[0].id] as [string] };
  const c = command(visible, "named");
  expect((await f.work.join(scope, c, named)).ok).toBeFalse();
  const selected = ok(await f.work.join(next, c, named));
  expect(selected.join.pending).toBe(1);
  expect(await f.work.join(next, c, named)).toEqual(selected);
  const now = await f.view(assignment);
  const section = { assignment, rev: now.rev, section: "joins" as const };
  expect((await f.work.details(scope, section, {})).high).toBeNull();
  expect((await f.work.details(next, section, {})).items.map(j => j.id)).toEqual([selected.join.id]);
  const stale = command(visible, "steer", 0);
  expect((await f.work.steer(scope, stale, "child-2", ref("word"), "normal")).ok).toBeFalse();
  ok(await f.work.steer(next, stale, "child-2", ref("word"), "normal"));
  await f.clock.idle();
  for (const { executor: e } of f.seen)
    ok(await f.executor.settle(e, e.work.piece, e.work.attempt, { state: "completed", result: ref(e.executor) }));
  await f.clock.idle();
  expect(f.notices.filter(n => n.recipient === "observer").map(n => n.event.work.piece)).toEqual([first.items[0].id]);
  const e = f.seen.find(d => d.input.slot === 2)!.executor;
  const result = { work: e.work, result: ref(e.executor) };
  expect((await f.work.result(next, result, { from: 0, to: 2 })).text).toBe("ch");
  expect((await f.work.result(scope, result, { from: 0, to: 2 })).unavailable).toBe("forbidden");
});

test("a denied nested release rolls back its parent and an interrupted queue closes the last exit", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("root", piece(2))));
  const initial = await f.view(assignment);
  const nested = start("nested");
  const e = f.seen[0].executor;
  nested.origin = e.work;
  nested.pieces[0] = { ...piece(1, "descendant"), reportTo: e.executor };
  ok(await f.work.start(e, nested));
  await f.clock.idle();
  const grant = f.host.port.authorize;
  f.host.port.authorize = async (s, edge, action, l) => action === "effect" && edge.target === "descendant"
    ? { allowed: false, reason: "denied" } : grant(s, edge, action, l);
  await expect(f.seat.harness.commit(tx => f.inTransaction(tx).release(scope, command(initial, "release")), f.seat.own))
    .rejects.toThrow("forbidden");
  expect((await f.view(assignment)).rev).toBe(initial.rev);
  expect(f.stops).toEqual([]);
  f.queues.set("child-1", [scope.principal]);
  const wait = ok(await f.work.join(scope, command(initial, "any"), { kind: "any" }));
  const current = await f.view(assignment);
  const caller = f.host.caller;
  f.host.caller = async (...args) => ({ ...(await caller(...args))!, node: "other" });
  const duplicate = await f.work.join(scope, command(current, "second"), { kind: "one", pieces: [current.items[1].id] });
  expect(!duplicate.ok && duplicate.cause).toBe("busy");
  f.host.caller = caller;
  f.queues.set("child-2", [scope.principal]);
  await f.seat.harness.commit(tx => f.queueChanged(tx, scope, "child-2"), f.seat.own);
  await f.clock.idle();
  expect(f.notices.map(n => [n.join?.id, n.join?.interrupt])).toEqual([[wait.join.id, "cycle"]]);
  expect(f.notices[0].join?.cycle).toBeDefined();
});

test("a cancelled late hold releases once, raw reads and state are capped, final authority fences the range", async () => {
  const f = await fixture();
  const hold = f.host.hold;
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof hold>>>();
  const requested = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const controller = new AbortController();
  const held = await hold(scope);
  let releases = 0;
  f.host.hold = async () => { requested.resolve(); return pending.promise; };
  const result = f.work.list(scope, { signal: controller.signal });
  await requested.promise;
  controller.abort();
  expect((await result).unavailable).toBe("cancelled");
  pending.resolve({ ...held, release() { releases++; held.release(); released.resolve(); } });
  await released.promise;
  expect(releases).toBe(1);
  f.host.hold = hold;
  const request = start("raw");
  request.pieces[0].material = Array.from({ length: 100 }, (_, i) => ref("material-" + i));
  f.host.limits.activeBytes = 500;
  expect((await f.work.start(scope, request)).ok).toBeFalse();
  f.host.limits.activeBytes = 8000;
  const { assignment } = ok(await f.work.start(scope, request));
  await f.view(assignment);
  expect(f.seen[0].input.material).toEqual(request.pieces[0].material);
  const state = await f.seat.harness.snapshot(heads.token, digest([assignment]), f.seat.own);
  expect(state?.data).not.toContain("material-99");
  f.host.limits.rawBytes = 100;
  expect(await f.work.read(scope, assignment)).toEqual({ unavailable: "overloaded" });
  f.host.limits.rawBytes = 500000;
  f.host.limits.rawReads = 1;
  expect(await f.work.read(scope, assignment)).toEqual({ unavailable: "overloaded" });
  f.host.limits.rawReads = 250;
  const e = f.seen[0].executor;
  const part = ref("partial");
  ok(await f.executor.publishPartial(e, e.work.piece, part));
  const range = f.host.range;
  f.host.range = async (...args) => {
    const result = await range(...args);
    f.flags.blocked = true;
    return result;
  };
  const denied = await f.work.result(scope, { work: e.work, result: part }, { from: 0, to: 2 });
  expect(denied.unavailable).toBe("forbidden");
  expect(denied.text).toBeUndefined();
});

for (const reason of ["revoked", "unavailable", "transfer", "input", "retry"] as const)
  test("a parked Pi checkpoint terminates once on " + reason + " and preserves its terminal sibling", async () => {
    const disk = reason === "revoked" || reason === "unavailable";
    const f = await fixture(disk);
    if (reason === "unavailable") f.flags.expires = f.clock.now() + 40;
    const request = start("park", piece(2));
    const { assignment } = ok(await f.work.start(scope, request));
    await f.clock.idle();
    const [a, b] = [1, 2].map(n => f.seen.find(d => d.input.slot === n)!.executor);
    ok(await f.executor.settle(a, a.work.piece, a.work.attempt, { state: "completed", result: ref("kept") }));
    const initial = await f.view(assignment);
    const observed: { state: string; interrupt?: string; ready?: number }[] = [];
    let joinId = "";
    const listener = defineTask<{}, { phase: "park" } | { phase: "resume"; id: string }, null>({
      name: "fixture.sleeping", version: 1, initial: () => ({ phase: "park" }),
      phases: {
        park: async (task, rt, ctx) => {
          f.flags.tool = task.id;
          await rt.commit(async tx => {
            const reply = ok(await f.inTransaction(tx).writes.join(scope, command(initial, "parked"), { kind: "all" }));
            joinId = reply.join.id;
            return { status: "sleeping", checkpoint: { phase: "resume", id: joinId }, signals: [joined.key(joinId)] };
          }, ctx);
        },
        resume: async (task, rt, ctx) => {
          const key = task.state.checkpoint.id;
          const signal = await rt.readSignal(joined, key, ctx);
          await rt.commit(async tx => {
            const value = await f.continuation(tx, scope, assignment, key);
            if (signal?.kind === "value" && signal.value.rev === value.rev) observed.push(value);
            return { status: "terminal", outcome: { status: "completed", result: null } };
          }, ctx);
        }
      },
      abort: async (_, rt, ctx) => rt.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx)
    });
    f.boot.push(seat => seat.addTasks([listener]));
    f.seat.addTasks([listener]);
    const conversationId = await f.seat.conversation("fixture", f.seat.own);
    await f.seat.harness.commit(tx => tx.createTask(listener, {}, { ownership: { kind: "conversation" }, conversationId,
      background: true, abandonOnRestart: false }), f.seat.own);
    const parked = await f.view(assignment);
    expect(joinId).not.toBe("");
    expect(observed).toEqual([]);
    if (disk) await f.close();
    const live = disk ? await f.open() : f;
    if (reason === "revoked") {
      f.flags.blocked = true;
      await live.seat.harness.commit(tx => live.recheck(tx, scope, assignment), live.seat.own);
    } else if (reason === "unavailable") f.clock.advance(40);
    else if (reason === "transfer") {
      ok(await live.work.transfer(scope, command(parked, "give", 1), "next", { ...limits, acceptance: ref("accepted") }));
    } else if (reason === "retry") {
      await live.seat.harness.commit(async tx => {
        const commands = live.inTransaction(tx);
        ok(await commands.executor.settle(b, b.work.piece, b.work.attempt, { state: "failed", cause: "input" }));
        const state = (await heads.get(tx, assignment))!;
        ok(await commands.writes.retry(scope, { assignment, piece: b.work.piece, expectedRev: state.slots[1].view.rev,
          op: "again" }, request.basis));
      }, live.seat.own);
    } else {
      const interrupt = () => live.seat.harness.commit(tx =>
        live.interrupt(tx, scope, command(parked, "new-input"), "input"), live.seat.own);
      await interrupt();
      await expect(interrupt()).rejects.toThrow("conflict");
    }
    await f.clock.idle();
    expect(observed).toHaveLength(1);
    expect(observed[0].state).toBe("interrupted");
    const hidden = ["revoked", "transfer", "retry"].includes(reason);
    expect(observed[0].interrupt).toBe(hidden ? "revoked" : reason);
    expect(observed[0].ready).toBe(hidden ? undefined : 1);
    f.flags.blocked = false;
    await live.seat.harness.commit(tx => live.recheck(tx, scope, assignment), live.seat.own);
    expect((await live.view(assignment)).items[0]).toEqual(initial.items[0]);
    expect(observed).toHaveLength(1);
    expect(f.notices).toEqual([]);
  });

test("a terminal answer remains addressed to the original instruction with immutable admission evidence", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("instructions", piece(2))));
  const initial = await f.view(assignment);
  const [a, b] = [1, 2].map(n => f.seen.find(d => d.input.slot === n)!.executor);
  const steer = ok(await f.work.steer(scope, command(initial, "ask", 0), a.principal, ref("instruction"), "normal"));
  await f.clock.idle();
  const input = { request: "answer", kind: "answer" as const, priority: "urgent" as const,
    bodyRef: ref("body"), replyTo: steer.message.id };
  await expect(f.seat.harness.commit(tx => f.inTransaction(tx).report(b, input), f.seat.own)).rejects.toThrow("submission");
  const answer = await f.seat.harness.commit(async tx => {
    const commands = f.inTransaction(tx);
    const answer = ok(await commands.report(a, input));
    ok(await commands.executor.settle(a, a.work.piece, a.work.attempt, { state: "completed", result: ref("final") }));
    return answer;
  }, f.seat.own);
  const current = await f.view(assignment);
  expect(f.notices.map(n => n.message?.id)).toEqual([steer.message.id, answer.message.id]);
  expect(f.notices[1].message?.replyTo).toBe(steer.message.id);
  expect(current.items[0].state).toBe("completed");
  const history = await f.work.details(scope, { assignment, section: "deliveries", rev: current.rev,
    piece: a.work.piece, pieceRev: current.items[0].rev }, {});
  const rows = await Promise.all(history.items.map(r => f.messageDetail(scope, assignment, a.work.piece, r)));
  expect(rows.map(m => m?.state)).toEqual(["queued", "admitted", "queued", "admitted"]);
});

test("transferring an open question supersedes the prior version, preserving its author and replacing custody", async () => {
  const f = await fixture();
  const { assignment } = ok(await f.work.start(scope, start("move")));
  await f.view(assignment);
  const e = f.seen[0].executor;
  const question = ref("question");
  const first = ok(await f.executor.ask(e, e.work.piece, scope.principal, { request: "which", bodyRef: question, priority: "urgent" }));
  const initial = await f.view(assignment);
  const priorSection = { assignment, section: "deliveries" as const, rev: initial.rev, piece: e.work.piece, pieceRev: initial.items[0].rev };
  const next = { ...scope, principal: "next" };
  ok(await f.work.transfer(scope, command(initial, "move-owner", 0), next.principal, { ...limits, acceptance: ref("accepted") }));
  const moved = await f.view(assignment);
  expect((await f.work.list(scope, { owner: scope.principal })).high).toBeNull();
  expect((await f.work.list(next, { owner: next.principal })).items.map(i => i.assignment)).toEqual([assignment]);
  expect(f.notices.map(n => [n.recipient, n.message?.from])).toEqual([["caller", e.principal], ["next", e.principal]]);
  const prior = await f.work.details(scope, priorSection, {});
  expect(prior.items).toHaveLength(2);
  expect((await f.messageDetail(scope, assignment, e.work.piece, prior.items[1]))?.state).toBe("admitted");
  const current = await f.work.details(next, { ...priorSection, rev: moved.rev, pieceRev: moved.items[0].rev }, {});
  const states = await Promise.all(current.items.map(r => f.messageDetail(next, assignment, e.work.piece, r)));
  expect(states.map(m => m?.state)).toEqual(["queued", "admitted", "superseded", "queued", "admitted"]);
  expect(states[2]?.id).toBe(first.message.id);
  expect(states[3]?.replyTo).toBe(first.message.id);
  expect(new Set(current.items.map(r => r.rev)).size).toBe(5);
  expect((await f.work.answer(scope, command(initial, "late", 0), question, ref("a"))).ok).toBeFalse();
  const answer = ok(await f.work.answer(next, command(moved, "answer", 0), question, ref("b")));
  expect(answer.message.replyTo).toBe(states[3]?.id);
});

test("a silent interval preserves operator CAS and only an exact checkpoint absorbs a follow", async () => {
  const f = await fixture();
  const request = start("interval");
  request.notice = { recipient: scope.principal, changes: ["completed"], mode: "wake", checkEveryMs: 5 };
  const { assignment } = ok(await f.work.start(scope, request));
  const before = await f.view(assignment);
  f.clock.advance(25);
  await f.clock.idle();
  expect(f.notices).toEqual([]);
  const caller = f.host.caller;
  f.host.caller = async (...args) => ({ ...(await caller(...args))!, checkpoint: "independent" });
  ok(await f.work.subscribe(scope, command(before, "follow"), request.notice));
  f.host.caller = caller;
  const now = await f.view(assignment);
  ok(await f.work.join(scope, command(now, "join"), { kind: "all" }));
  const e = f.seen[0].executor;
  ok(await f.executor.settle(e, e.work.piece, e.work.attempt, { state: "completed", result: ref("done") }));
  await f.clock.idle();
  expect(f.notices.map(n => [n.mode, n.checkpoint]).sort()).toEqual([["join", "step"], ["wake", "independent"]]);
});

test("a held submission neither polls nor dispatches after Stop", async () => {
  const f = await fixture();
  f.flags.held = true;
  const admit = f.host.admit;
  let calls = 0;
  f.host.admit = async (...args) => { calls++; return admit(...args); };
  const { assignment } = ok(await f.work.start(scope, start("hold")));
  const queued = await f.view(assignment);
  f.clock.advance(500);
  await f.clock.idle();
  expect(calls).toBe(1);
  f.flags.held = false;
  ok(await f.work.cancel(scope, { assignment, expectedRev: queued.rev, op: "stop", target: "assignment" }));
  const stopped = await f.view(assignment);
  await expect(f.seat.harness.commit(tx => f.wake(tx, scope, command(stopped, "resume", 0),
    queued.items[0].current!.submission), f.seat.own)).rejects.toThrow();
  expect(f.seen).toEqual([]);
  expect(calls).toBe(1);
});
