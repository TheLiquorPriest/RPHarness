// §5.delegation. Existing folder and Seat fixtures, with an invented host
// operation and Team roster. Pi owns admission, running, settlement and boot.
import { afterEach, expect, test } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthorityLease, AuthorityLimits, AuthorityUse, Ref, Start, TrustedRunScope, WorkAction, WorkEvent, WorkLimits, WorkOrigin } from "../../src/contract";
import type { ExecutorScope } from "../../src/contract/executor";
import type { ConversationId } from "@earendil-works/pi-durable";
import { SeatWork } from "../../src/durable/work";
import { Seats } from "../../src/durable/seats";
import { digest as textDigest } from "../../src/evidence/storage";
import { createEvidence } from "../../src/evidence/service";
import { createStockWork, type StockWorkDeps } from "../../src/harness/stock-work";
import { createFolderHost, type FolderController } from "../../src/hosts/folder";
import { FakeClock } from "../../src/testing/rig/clock";
import { digest, same, heads } from "../../src/work/records";
import { RunTrace, type LoopTool } from "../../src/loop";
import { workTools } from "../../src/tools/work";
import { rigAgent, TraceRecorder, user } from "../loop/support";

const limits: AuthorityLimits = {
  rows: 5, bytes: 16384, scan: 32, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 4096, minCheckMs: 100, maxCheckMs: 500, retryMs: 500,
};
const ceilings: WorkLimits = { lifetime: "scoped", rightsLimit: ["start"], budgetLimit: { calls: 2 } };
const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" as const };
const path = { space: "room", branch: "draft", epoch: "one" };
const ref = (id: string): Ref => ({ space: path.space, kind: "fixture", id, rev: "one", digest: textDigest(id) });
const origin = { root: ref("root") };
const basis = { scope: path, sources: [], contracts: [], reads: [] };
const input: Start = { origin, basis, op: "create", pieces: [
  { ...ceilings, slot: 1, target: "child", reportTo: "parent", briefRef: ref("brief"), material: [ref("sheet")] }
] };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture(disk = false) {
  const clock = new FakeClock(1000);
  const dir = await mkdtemp(join(tmpdir(), "rph-work-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const reports: unknown[] = [];
  let controller!: FolderController;
  const env = await createFolderHost({
    dir, user: "fixture", clock,
    log: { debug() {}, info() {}, warn(...args) { reports.push(args); }, error(...args) { reports.push(args); } },
    authority: {
      key: new Uint8Array(32).fill(1), connect(value) { controller = value; }, limits: () => limits,
      registry: () => ({ rev: "r", actions: [], roles: [], predicates: [] }),
      async hold() { return { current: () => true, release() {} }; },
      async inventory() { return; }, async receipt() { return; }
    }
  });
  cleanup.push(() => env.close());
  const folder = { ...env, authority: { ...env.authority! }, evidence: { ...env.evidence! } };
  const party = (name: string): TrustedRunScope => ({ user: "fixture", chat: undefined, session: name + "-session",
    host: env.id, path, principal: name, generation: name + "-first", grant: ref(name + "-grant") });
  const scope = party("parent");
  const owner = { user: scope.user, session: "root", chat: undefined };
  const store = "store";
  const context = new AsyncLocalStorage<{ scope: TrustedRunScope; use: AuthorityUse; origin: WorkOrigin;
    checkpoint: string; executor?: ExecutorScope }>();
  const flags = { held: false, expired: false, reject: false, missing: false, lost: false, peer: false, expires: undefined as number | undefined,
    invalidate: false, leases: 0, ready: [] as number[], pending: [] as number[], custody: "first" };
  const events = new Map<string, WorkEvent>();
  env.authority!.acquire = async () => {
    const c = context.getStore();
    if (!c) return;
    let live = true;
    flags.leases++;
    return { ...c, actor: c.scope.principal, basis, store, root: owner.session, limits,
      ...(c.use.kind === "work" && c.use.action === "subscribe" && {
        agent: { id: "parent", definition: "keeper" }, run: "run-1"
      }),
      cursorKey: new Uint8Array(32).fill(9), held: () => false, confirmed: () => false,
      current: () => live && !flags.invalidate && context.getStore() === c,
      release() { if (live) flags.leases--; live = false; }
    } satisfies AuthorityLease;
  };
  env.evidence!.resolve = async (s, refs) => ({ status: "resolved", sources: refs.map(source => ({
    source, mode: "required", unit: "utf16", size: source.id.length
  })) });
  env.evidence!.validate = async () => ({ status: "current" });
  env.work = {
    async authorize(s, edge, action, limits) {
      if (!Object.hasOwn(s, "chat") || edge.target !== "child" || !same(edge.basis, basis) ||
        (flags.expired && action === "admit")) return { allowed: false, reason: "revoked" };
      return { allowed: true, grant: s.grant, limits };
    },
    async resolveRecipient(s, actor) {
      if (!Object.hasOwn(s, "chat")) throw new Error("scope");
      return { resolved: true, recipient: actor, generation: party(actor).generation };
    },
    async checkBasis(s, b) { return same(b, basis) ? { status: "current" } : { status: "conflict", changed: [] }; },
    async record(s, e) {
      const duplicate = events.has(e.id);
      events.set(e.id, e);
      if (flags.lost) return { ...e, id: "other", status: "recorded" };
      return { ...e, status: duplicate ? "duplicate" : "recorded" };
    }
  };

  const members = new Map<string, ConversationId>();
  const call = <T>(action: WorkAction, run: () => Promise<T>, s = scope, from: WorkOrigin = origin, checkpoint = "invocation") =>
    context.run({ use: { kind: "work", action, target: ref("child") }, scope: s, origin: from, checkpoint }, run);

  const recover = <T>(op: string, run: () => Promise<T>, checkpoint = "invocation") =>
    context.run({ scope, checkpoint, use: { kind: "recover", op, index: 0 }, origin }, run);

  async function open() {
    let seats: Seats;
    const deps: StockWorkDeps = {
      seats: () => seats, settings: async () => settings,
      writer: async () => ({ user: scope.user, chat: undefined, root: owner.session, store, retryMs: limits.retryMs }),
      request: () => context.getStore()?.use,
      async ready(seat, conversation, input) { flags.ready.push(input); },
      async producer(seat, writer, phase, run) {
        const { packet, reporting, key } = phase;
        const executor = packet?.type === "dispatch" && reporting ? packet.dispatch.executor : undefined;
        const source = packet?.type === "record" ? party(packet.scope.principal)
          : packet?.type === "notice" && reporting ? party(packet.notice.recipient) : executor ? party(executor.executor) : scope;
        const use: AuthorityUse = packet?.type === "record" ?
          { kind: "evidence", action: "record", target: { ...ref(packet.event.id), rev: packet.event.rev, digest: digest(packet.event) } } :
          { kind: "work", target: ref(packet?.type === "notice" ? packet.notice.recipient : "child"), action: packet?.type === "notice" ? "deliver" :
            packet?.type === "dispatch" ? reporting ? "settle" : "admit" :
              packet?.type === "stop" || packet?.type === "expire" ? "cancel" : "effect" };
        const from = packet?.type === "record" ? packet.event.work : executor?.work ?? origin;
        await context.run({ use, scope: source, origin: from, checkpoint: key, executor }, () => run(source, use));
      },
      edge: (_binding, _edge, run) => run(),
      async invocation(binding, seat, s, action, data, tx) {
        if (flags.reject || binding.lease.use.kind !== "work" || binding.lease.use.target.id !== "child") return;
        return { node: s.principal, executor: context.getStore()?.executor, task: seat.current()?.api.taskId };
      },
      async member(binding, tx, actor) {
        const conversation = members.get(actor);
        if (conversation === undefined) return;
        return { actor, conversation, key: actor, node: actor, scope: party(actor), custody: ref(flags.custody),
          limits: ceilings, peer: flags.peer, owed: false, status: flags.held ? "held" : "ready", expires: flags.expires };
      },
      async charge() { return true; },
      async acceptance(binding, tx, call, to, acceptance) { return acceptance.id === "accepted" ? party(to) : undefined; },
      async material(binding, tx, recipient, refs) {
        return refs.slice(0, flags.missing ? 1 : refs.length).map(source => ({ name: source.id, text: source.id,
          source: { source, mode: "required", size: source.id.length, unit: "utf16" } }));
      },
      async speaker() { return { owner: true }; },
      async notice() { return "update"; },
      async queue(binding, tx, node) {
        const id = members.get(node);
        if (id && await tx.conversation(id)) return id;
      },
      async pending(binding, tx, node, ids) { flags.pending.push(...ids); return []; },
      evidence(binding) {
        const evidence = createEvidence({
          port: env.evidence!, hold: () => binding.hold(seats, settings), store: () => store,
          allows: () => binding.current(), current: binding.current, confirms: () => false,
          lineage: () => [], limits: () => limits, cursorKey: binding.lease.cursorKey, now: clock.now
        });
        return {
          parts: tx => evidence.transaction(binding.lease.scope, tx),
          field: (tx, producer, result, text) => evidence.transaction(scope, tx).field(result, "result", text),
          range: (s, r, q) => evidence.api.range(s, r, "result", q)
        };
      }
    };
    const stock = createStockWork(env, deps)!;
    seats = new Seats(disk ? env.durable : undefined, env.log, settings, stock.open);
    seats.clock = clock;
    const held = await seats.hold(owner, settings);
    const { seat } = held;
    let closed = false;
    const close = async () => { if (closed) return; closed = true; held.release(); await seats.close(); };
    cleanup.push(close);
    for (const id of ["child", "parent", "next"]) members.set(id, await seat.conversation(id, seat.own));
    const child = members.get("child")!;
    const start = async () => {
      const reply = await call("start", () => stock.work.start(scope, input));
      if (!reply.ok) throw new Error(reply.cause);
      return reply;
    };
    const view = async (assignment: string) => {
      await clock.idle();
      const result = await call("read", () => stock.work.read(scope, assignment));
      if (!("assignment" in result)) throw new Error(result.unavailable);
      return result;
    };
    return { seat, seats, child, stock, start, view, close, deps };
  }
  return { ...await open(), env, controller, folder, open, scope, owner, members, party, clock, events, reports, flags, call, recover };
}

test("a child conversation number cannot select a different memory writer", async () => {
  const original = await fixture();
  const other = await fixture();
  expect(original.child).toBe(other.child);
  let active: SeatWork | undefined;
  const unused = async (): Promise<never> => { throw Error("unexpected"); };
  await rigAgent({ id: "child", definition: "helper" }, [], {
    loop: await original.seat.loop(original.child, { fresh: true }, original.seat.own),
    evidence: { begin: unused, admit: unused, attach(work) { if (work instanceof SeatWork) active = work; } },
  });
  expect(active?.onSeat(original.seat)).toBe(true);
  expect(active?.onSeat(other.seat)).toBe(false);
  await original.close();
  expect(active?.onSeat(original.seat)).toBe(false);
});

for (const disk of [false, true]) test("one Pi receipt reports the exact admitted run " + (disk ? "after SQLite reopen" : "in memory"), async () => {
  const f = await fixture(disk);
  expect(typeof f.seat.harness.interruptGenerationRetry).toBe("function");
  const created = await f.start();
  expect(await f.start()).toEqual(created);
  const request = created.pieces.items[0].current!.submission;
  const active = await f.view(created.assignment);
  expect(f.reports).toEqual([]);
  expect(active.items[0].state).toBe("running");
  const link = await f.seat.harness.commit(tx => tx.submissionByRequest(f.child, request), f.seat.own);
  expect(link?.status).toBe("placed");
  expect(f.flags.ready).toEqual([link!.id]);
  if (disk) await f.close();
  const g = disk ? await f.open() : f;
  const { seat, child, stock } = g;
  const work = await seat.harness.commit(async tx => (await heads.get(tx, created.assignment))!.slots[0].placement!.executor.work, seat.own);
  const s = f.party("child");
  const run = await f.call("admit", () => stock.withService(s, "admit", op =>
    seat.harness.commit(tx => op.rejoin(tx, child, link!.id), seat.own)), s, work, link!.notify!.key);
  expect(run?.request).toBe(request);
  expect(run?.parts.map(part => part.material.source)).toEqual([ref("brief"), ref("sheet")]);
  const agent = await rigAgent({ id: "child", definition: "helper" }, [{ pieces: [{ text: "green" }] }],
    { clock: f.clock, loop: await seat.loop(child, { fresh: false }, seat.own) });
  await f.clock.settle(agent.runner.start({ resume: true }).done);
  const final = await g.view(created.assignment);
  expect(f.reports).toEqual([]);
  expect(agent.scripted.requests).toHaveLength(1);
  expect(JSON.stringify(agent.scripted.requests[0].messages)).toContain("brief");
  expect(JSON.stringify(agent.scripted.requests[0].messages)).toContain("sheet");
  expect(final.items[0].state).toBe("completed");
  const result = final.items[0].result!;
  const range = await f.call("result", () => stock.work.result(f.scope, result, { from: 0, to: 5 }));
  expect(range.text).toBe("green");
  expect(await g.start()).toEqual(created);
  await f.clock.idle();
  expect([...f.events.values()].filter(event => event.kind === "completed")).toHaveLength(1);
  expect(f.flags.leases).toBe(0);
});

test("held handoff survives a generation-free boot and checks custody and the original grant before dispatch", async () => {
  const f = await fixture(true);
  f.flags.held = true;
  f.flags.lost = true;
  const { assignment } = await f.start();
  const queued = (await f.view(assignment)).items[0];
  expect(queued.state).toBe("queued");
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  await f.close();
  f.flags.held = false;
  f.flags.lost = false;
  const g = await f.open();
  f.clock.advance(limits.retryMs);
  await f.clock.idle();
  const c = { assignment, op: "release", piece: queued.id, expectedRev: queued.rev };
  await f.call("admit", () => g.stock.withService(f.scope, "admit", ({ service, seat }) =>
    seat.harness.commit(tx => service.wake(tx, f.scope, c, queued.current!.submission), seat.own)));
  expect((await g.view(assignment)).items[0].state).toBe("running");
  expect((await g.seat.liveGeneration(g.child, g.seat.own))?.inputs).toHaveLength(1);
  expect(f.events.size).toBe(2);
  expect(f.reports).toEqual([]);
});

test("a stale edge releases a queued wait without starting work", async () => {
  const f = await fixture();
  f.flags.held = true;
  const { assignment } = await f.start();
  const queued = (await f.view(assignment)).items[0];
  f.flags.expired = true;
  await f.call("effect", () => f.stock.withService(f.scope, "effect", ({ service, seat }) =>
    seat.harness.commit(tx => service.recheck(tx, f.scope, assignment), seat.own)));
  expect((await f.view(assignment)).items[0].state).toBe("interrupted");
  expect(await f.seat.harness.commit(tx => tx.submissionByRequest(f.child, queued.current!.submission), f.seat.own)).toBeUndefined();
  expect(f.reports).toEqual([]);
});

test("missing material is refused once and a recovery lease can only confirm the exact operation", async () => {
  const f = await fixture();
  f.flags.missing = true;
  const created = await f.start();
  expect(created.pieces.items[0].state).toBe("refused");
  f.flags.missing = false;
  expect(await f.start()).toEqual(created);
  expect(await f.recover("create", () => f.stock.recover(f.scope, "create", 0))).toMatchObject({ state: "committed" });
  expect(await f.recover("create", () => f.stock.recover(f.scope, "create", 0), "wrong")).toBeUndefined();
  await expect(f.recover("create", () => f.stock.work.start(f.scope, input))).rejects.toThrow();
  await expect(f.stock.work.start(f.scope, input)).rejects.toThrow();
  const missing = structuredClone(f.scope);
  Reflect.deleteProperty(missing, "chat");
  await expect(f.call("start", () => f.stock.work.start(missing, input))).rejects.toThrow();
  await expect(f.call("start", () => f.stock.work.start(f.party("next"), input))).rejects.toThrow();
  expect(() => createStockWork({ ...f.env, work: undefined }, f.deps)).toThrow();
  expect(createStockWork({ ...f.env, work: undefined, authority: undefined }, f.deps)).toBeUndefined();
  f.flags.reject = true;
  const denied = await f.call("start", () => f.stock.work.start(f.scope, { ...input, op: "new" }));
  expect(denied.ok).toBe(false);
  await f.clock.idle();
  expect(f.flags.leases).toBe(0);
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  expect(f.reports).toEqual([]);
});

test("Stop leaves a placed peer input intact and withdraws only the exact queued submission", async () => {
  const f = await fixture();
  f.flags.peer = true;
  const first = await f.start();
  const active = (await f.view(first.assignment)).items[0];
  const next = await f.call("start", () => f.stock.work.start(f.scope, { ...input, op: "second" }));
  if (!next.ok) throw new Error(next.cause);
  const queued = (await f.view(next.assignment)).items[0];
  const receipt = (request: string) => f.seat.harness.commit(tx => tx.submissionByRequest(f.child, request), f.seat.own);
  expect((await receipt(queued.current!.submission))?.status).toBe("queued");
  const cancel = (piece: typeof active) => f.call("cancel", () => f.stock.work.cancel(f.scope, {
    op: "cancel-" + piece.id, assignment: piece.assignment, expectedRev: piece.rev, target: "submission", ...piece.current!
  }));
  expect((await cancel(queued)).ok).toBe(true);
  expect((await cancel(active)).ok).toBe(true);
  await f.clock.idle();
  expect((await receipt(queued.current!.submission))?.status).toBe("unanswered");
  expect((await receipt(active.current!.submission))?.status).toBe("placed");
  expect(f.reports).toEqual([]);
});

test("a live queue contributes exact pending identities and an urgent delivery admits once", async () => {
  const f = await fixture();
  const { assignment } = await f.start();
  const live = await f.view(assignment);
  const join = await f.call("join", () => f.stock.work.join(f.scope, { assignment, op: "wait", expectedRev: live.rev }, { kind: "all" }));
  expect(join.ok).toBe(true);
  expect(f.flags.pending).toContain((await f.seat.liveGeneration(f.child, f.seat.own))!.inputs[0]);
  const current = (await f.view(assignment)).items[0];
  const steer = () => f.call("steer", () => f.stock.work.steer(f.scope, {
    assignment, piece: current.id, op: "change", expectedRev: current.rev }, "child", ref("delta"), "urgent"));
  const sent = await steer();
  if (!sent.ok) throw new Error(sent.cause);
  expect(await steer()).toEqual(sent);
  await f.clock.idle();
  const delivery = await f.seat.harness.commit(tx => tx.submissionByRequest(f.child, sent.message.id), f.seat.own);
  expect(delivery?.status).toBe("queued");
  expect(f.reports).toEqual([]);
});

test("an owned stop aborts the one generation and later settlement cannot replace cancellation", async () => {
  const f = await fixture();
  const { assignment } = await f.start();
  const slot = (await f.view(assignment)).items[0];
  const command = { assignment, op: "end", piece: slot.id, expectedRev: slot.rev, target: "piece" as const };
  expect((await f.call("cancel", () => f.stock.work.cancel(f.scope, command))).ok).toBe(true);
  const final = await f.view(assignment);
  expect(final.items[0].state).toBe("cancelled");
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  expect(f.reports).toEqual([]);
});

test("a changed custodian cannot take an old admission even after supervisor transfer", async () => {
  const f = await fixture();
  const { assignment } = await f.start();
  const slot = (await f.view(assignment)).items[0];
  const command = { assignment, op: "change", piece: slot.id, expectedRev: slot.rev };
  const transfer = await f.call("transfer", () => f.stock.work.transfer(f.scope, command, "next", { ...ceilings, acceptance: ref("accepted") }));
  expect(transfer.ok).toBe(true);
  const { seat, child, stock } = f;
  const work = await seat.harness.commit(async tx => (await heads.get(tx, assignment))!.slots[0].placement!.executor.work, seat.own);
  const s = f.party("child");
  const id = (await seat.liveGeneration(child, seat.own))!.inputs[0];
  const key = await seat.harness.commit(async tx => (await tx.submission(id))!.notify!.key, seat.own);
  const rejoin = (checkpoint = key) => f.call("admit", () => stock.withService(s, "admit", op =>
    seat.harness.commit(tx => op.rejoin(tx, child, id), seat.own)), s, work, checkpoint);
  expect(await rejoin("other")).toBeUndefined();
  expect((await rejoin())?.request).toBe(slot.current!.submission);
  f.flags.custody = "second";
  expect(await rejoin()).toBeUndefined();
  f.flags.custody = "first";
  f.flags.expired = true;
  expect(await rejoin()).toBeUndefined();
  expect(f.reports).toEqual([]);
});

test("expiry interrupts the admitted attempt and releases its run without starting another", async () => {
  const f = await fixture();
  f.flags.expires = f.clock.now() + 500;
  const { assignment } = await f.start();
  expect((await f.view(assignment)).items[0].state).toBe("running");
  f.clock.advance(500);
  expect((await f.view(assignment)).items[0].state).toBe("interrupted");
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  expect(f.flags.ready).toHaveLength(1);
  expect(f.reports).toEqual([]);
});

test("a blocked join follows a changed queue under the owning writer", async () => {
  const f = await fixture();
  const { assignment } = await f.start();
  const view = await f.view(assignment);
  const result = await f.call("join", () => f.stock.work.join(f.scope, {
    assignment, expectedRev: view.rev, op: "wait"
  }, { kind: "all" }));
  if (!result.ok) throw new Error(result.cause);
  expect(result.join.state).toBe("waiting");
  f.deps.pending = async () => ["parent"];
  const { seat, scope, stock } = f;
  await f.call("effect", () => stock.withService(scope, "effect", op =>
    seat.harness.commit(tx => op.service.queueChanged(tx, scope, "child"), seat.own)));
  const resumed = await f.call("join", () => stock.withService(scope, "join", op =>
    seat.harness.commit(tx => op.service.continuation(tx, scope, assignment, result.join.id), seat.own)));
  expect(resumed.interrupt).toBe("cycle");
  await f.clock.idle();
  expect(f.reports).toEqual([]);
});

test("a real folder lease opens its own chatless SQLite root and expiry closes access", async () => {
  const f = await fixture();
  const access = { kind: "work", action: "list", target: ref("child") } as const;
  const grant = await f.controller.enroll({
    user: f.owner.user, chat: undefined, session: "nested", root: "separate", space: path.space, principal: "reader",
    generation: "first", grant: "test", revision: "one", expires: 1500, checkpoint: "step", origin,
    files: [], workflows: [], access
  });
  let seats: Seats;
  const stock = createStockWork(f.folder, { ...f.deps, seats: () => seats, request: () => access,
    writer: async () => ({ user: f.owner.user, chat: undefined, root: "separate", store: grant.store, retryMs: limits.retryMs })
  })!;
  seats = new Seats(f.folder.durable, f.folder.log, settings, stock.open);
  seats.clock = f.clock;
  cleanup.push(() => seats.close());
  await grant.run(async scope => {
    const result = await stock.work.list(scope, { owner: "reader" });
    expect(result.unavailable).toBe("unknown");
    expect(result.generation).toBe("first");
    await expect(stock.work.list({ ...scope, session: "other" } as TrustedRunScope, {})).rejects.toThrow();
    f.clock.advance(500);
    await expect(stock.work.list(scope, {})).rejects.toThrow();
  });
});

test("an admitted Pi tool commits a subscription with the original operation and checkpoint", async () => {
  const f = await fixture();
  const { assignment } = await f.start();
  const view = await f.view(assignment);
  const { stock, clock, seat, scope } = f;
  const work = { assignment, attempt: "caller", session: scope.session, run: "run-1" };
  const unused = (): never => { throw new Error("unused"); };
  const name = "work_watch";
  const seen: string[] = [];
  const texts = new Map([[name, { description: name, arguments: {} }]]);
  const declaration = workTools({ texts }).find(t => t.name === name)!;
  const watch: LoopTool = { ...declaration, run: async (args, ctx) => f.call("subscribe", () =>
    stock.withService(scope, "subscribe", async op => {
      const tool = workTools({ texts, host: scope.host, joined: stock.joined, limits,
        words: async () => key => key, refusal: stock.refusal,
        async bind(call) {
          return op.bind(call, { authorize: async phase => {
            seen.push(phase);
            return { kind: "supervise" };
          }, seal: unused, open: unused, inspect: unused, steer: unused, answer: unused, transfer: unused, cut: unused });
        }
      }).find(t => t.name === name)!;
      return tool.run(args, { ...ctx, admission: { scope, work, invocation: "invocation", op: "watch-once",
        basis, approvals: [], intents: [], fences: [] } });
    }), scope, work) };
  const conversation = f.members.get("parent")!;
  const recorder = new TraceRecorder();
  const trace = new RunTrace(recorder, scope, "run-1", clock);
  const agent = await rigAgent({ id: "parent", definition: "keeper" }, [
    { pieces: [{ call: name, args: { assignment, rev: view.rev, mode: "passive", changes: ["completed"] } }] },
    { pieces: [{ text: "green" }] }
  ], { loop: await seat.loop(conversation, { fresh: true }, seat.own), clock, trace, tools: [watch] });
  await clock.settle(agent.runner.start({ messages: [user("green")] }).done);
  expect(seen).toEqual(["admit", "write", "return"]);
  const current = await f.view(assignment);
  const watches = await f.call("details", () => stock.work.details(scope, {
    assignment, rev: current.rev, section: "subscriptions"
  }, {}));
  expect(watches.items).toHaveLength(1);
  expect(f.reports).toEqual([]);
});

test("a settled interruption cannot relaunch its old request and a retry pins a new attempt", async () => {
  const f = await fixture();
  const { assignment } = await f.start();
  const slot = (await f.view(assignment)).items[0];
  const live = await f.seat.liveGeneration(f.child, f.seat.own);
  await f.seat.harness.abortTask(live!.taskId, f.seat.own);
  const interrupted = (await f.view(assignment)).items[0];
  expect(interrupted.state).toBe("interrupted");
  const command = { assignment, op: "resume", piece: slot.id, expectedRev: interrupted.rev };
  expect((await f.call("resume", () => f.stock.work.resume(f.scope, command, ref("cut")))).ok).toBe(false);
  const retry = await f.call("retry", () => f.stock.work.retry(f.scope, { ...command, op: "retry" }, basis));
  expect(retry.ok).toBe(true);
  const after = (await f.view(assignment)).items[0];
  expect(after.state).toBe("running");
  expect(after.current?.attempt).not.toBe(slot.current?.attempt);
  expect(after.current?.submission).not.toBe(slot.current?.submission);
  expect(f.reports).toEqual([]);
});

test("losing the operation pin inside the writer rolls back the reservation and receipt", async () => {
  const f = await fixture();
  f.deps.charge = async () => { f.flags.invalidate = true; return true; };
  await expect(f.start()).rejects.toThrow();
  f.flags.invalidate = false;
  await f.clock.idle();
  expect(f.events.size).toBe(0);
  expect(await f.recover("create", () => f.stock.recover(f.scope, "create", 0))).toBeUndefined();
  expect(await f.seat.liveGeneration(f.child, f.seat.own)).toBeUndefined();
  expect(f.reports).toEqual([]);
});

test("a paused reporter retains the original answer until resume", async () => {
  const f = await fixture(true);
  const { assignment } = await f.start();
  const { stock, scope, seat, child, clock } = f;
  const slot = (await f.view(assignment)).items[0];
  const command = { assignment, piece: slot.id, op: "pause", expectedRev: slot.rev };
  await f.call("effect", () => stock.withService(scope, "effect", op =>
    seat.harness.commit(tx => op.service.interrupt(tx, scope, command, "pause"), seat.own)));
  const agent = await rigAgent({ id: "child", definition: "helper" }, [{ pieces: [{ text: "green" }] }],
    { clock, loop: await seat.loop(child, { fresh: false }, seat.own) });
  await clock.settle(agent.runner.start({ resume: true }).done);
  const paused = (await f.view(assignment)).items[0];
  expect(paused.state).toBe("paused");
  await f.close();
  const next = await f.open();
  const reply = await f.call("resume", () => next.stock.work.resume(scope,
    { ...command, op: "resume", expectedRev: paused.rev }, ref("cut")));
  expect(reply.ok).toBe(true);
  const completed = (await next.view(assignment)).items[0];
  expect(completed.state).toBe("completed");
  expect(completed.current).toEqual(slot.current);
  expect(f.flags.ready).toHaveLength(1);
  expect(f.reports).toEqual([]);
});

test("adopting an existing Pi queue preserves the original submission and Stop targets that receipt", async () => {
  const f = await fixture();
  const { child, seat, stock, scope } = f;
  const handle = await seat.harness.conversation(child, seat.own);
  const request = "prior";
  const submission = await seat.harness.commit(tx => handle!.admit(tx, {
    type: "input", requestId: request, content: "sheet", startsRun: false
  }), seat.own);
  const adopt = () => f.call("admit", () => stock.withService(scope, "admit", op =>
    seat.harness.commit(tx => op.service.adopt(tx, scope, { origin, basis }, input.pieces[0],
      { conversation: child, request, submission }), seat.own)));
  const reply = await adopt();
  if (!reply.ok) throw new Error(reply.cause);
  expect(await adopt()).toEqual(reply);
  const slot = (await f.view(reply.assignment)).items[0];
  expect(slot.current?.submission).toBe(request);
  await f.call("cancel", () => stock.work.cancel(scope, {
    assignment: slot.assignment, piece: slot.id, target: "piece", op: "stop", expectedRev: slot.rev
  }));
  await f.clock.idle();
  expect((await seat.harness.commit(tx => tx.submission(submission), seat.own))?.status).toBe("unanswered");
  expect(f.reports).toEqual([]);
});
