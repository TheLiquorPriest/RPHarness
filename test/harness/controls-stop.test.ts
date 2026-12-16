import { mkdir, open as create, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { initializeWriter, observeWriter } from "../../src";
import { AsyncLocalStorage } from "node:async_hooks";
import { expect, spyOn, test } from "bun:test";
import type {
  AuthorityLease, AuthorityUse, Environment, Harness, LiveApi, LiveObservation, LiveSelection, OwnerCandidate,
  OwnerScope, StockTraceRecord, TrustedRunScope,
} from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { TraceRecorder } from "../../src/durable/trace";
import { Seats } from "../../src/durable/seats";
import { createHarness } from "../../src/harness";
import { digest } from "../../src/harness/authority";
import { candidateOf } from "../../src/harness/controls/identity";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { beginControls, createLiveHub, endControls, publicControls, runnerControls } from "../../src/harness/stock-controls";
import { readUse, talkUse } from "../../src/harness/stock-reads";
import { RunTrace } from "../../src/loop/trace";
import { rigModels } from "../../src/testing/rig";
import { rigAgent, user } from "../loop/support";
import { CHAT, gate, stage, USER, WatchedSink } from "./support";

const invalid = async (): Promise<never> => { throw new Error("unexpected"); };

async function fixture(turn?: string, joined?: "chat" | "chatless") {
  const hold = gate();
  const s = await stage({ durable: true, answers: [
    { pieces: [{ hold }, { text: "4" }] },
    ...(joined ? [{ pieces: [{ text: "5" }] }, { pieces: [{ text: "6" }] }] : []),
  ] });
  await s.harness.close();
  const run = "round";
  const session = "thread";
  const ref = { space: "port", kind: "grant", id: "viewer", rev: "one", digest: "grant" };
  const root = joined === "chatless" ? { user: USER, chat: undefined, session, turn: undefined }
    : { user: USER, chat: CHAT, session, ...(turn && { turn }) };
  const scope: TrustedRunScope = { ...root, principal: "reader", grant: ref, host: s.env.id, generation: "first",
    path: { space: ref.space, branch: "main", epoch: "one", attempt: "start", ...(turn && { turn }) } };
  const agent = { id: "lead-1", definition: "lead", ...(turn && { key: "leader" }) };
  const member: LiveSelection = { id: "first", run, agent, generation: scope.generation, scope: root,
    ...(turn ? { kind: "lead", tag: turn, incarnation: "first" } : { kind: "talk" }) };
  const state = {
    allowed: true, owned: true, parked: false, active: new AbortController(), leases: 0, enrolled: 0,
    observed: undefined as LiveObservation | undefined, conversation: undefined as string | undefined,
    before: undefined as ((c: OwnerCandidate) => void | Promise<void>) | undefined,
    shelf: "shelf",
  };
  const trace: StockTraceRecord[] = [];
  const context = new AsyncLocalStorage<AuthorityUse>();
  const record = talkUse(ref.space, session, run, agent.definition, "4");
  const records = [record, talkUse(ref.space, "neighbour", "second", agent.definition, "5"),
    talkUse(ref.space, session, "next", agent.definition, "6")];
  const catalog = { ...scope, session: "catalog", grant: { ...ref, id: "catalog" } };
  const owners = new Map<string, OwnerScope & TrustedRunScope>();
  const original = new Map<string, string>();
  const owner = (op: string): OwnerScope & TrustedRunScope => ({ ...scope, intent: { ...ref, kind: "intent", id: op } });
  const approved = (c: OwnerCandidate) => state.allowed && original.get(c.control.op) === c.argsDigest;
  const lease = (use: AuthorityUse): AuthorityLease => {
    let released = false;
    state.leases++;
    const listing = use.kind === "summary" && use.target.kind === "talk-heads";
    const closing = use.kind === "command" && use.action === "closeTalk";
    const item = use.kind === "evidence" ? use.target : record.target;
    const selected = use.kind === "command" ? owners.get(use.op) ?? owner(use.op) :
      listing ? catalog : { ...scope, session: item.id };
    const shelf = state.shelf;
    return {
      scope: selected, use, root: selected.session, checkpoint: "cut",
      store: joined === "chatless" ? listing ? "shelf" : selected.session : "book",
      ...(joined === "chatless" && shelf && (use.kind === "evidence" || use.kind === "command") &&
        { catalog: { scope: catalog, root: catalog.session, store: shelf } }),
      ...(closing || listing ? { actor: scope.principal, origin: { root: selected.grant } } : {
        run: item.rev, agent, actor: agent.id,
        origin: { run: item.rev, assignment: "first", attempt: "start", session: item.id,
          ...(turn ? { turn, conversation: state.conversation } : { talk: item.id }) },
      }),
      basis: { scope: scope.path, sources: [], contracts: [], reads: [] },
      cursorKey: new Uint8Array(32).fill(1),
      limits: { rows: 30, bytes: 32768, scan: 100, preview: 32, chunk: 128, nodes: 128, depth: 10, documentBytes: 32768,
        pieces: 10, observers: 10, graph: 5, inputBytes: 32768, minCheckMs: 1, maxCheckMs: 10, retryMs: 5 },
      current: () => !released && (use.kind !== "command" || state.allowed),
      release() { expect(released).toBe(false); released = true; state.leases--; },
      held: () => false, confirmed: () => false,
    };
  };
  const env: Environment = {
    ...s.env,
    authority: {
      inventory: () => "ready",
      producer: {
        capture: () => {
          const held = context.getStore() ?? record;
          return call => context.run(held, call);
        },
        record: () => {
          const held = context.getStore();
          return { session: held?.kind === "evidence" ? held.target.id : session, role: "lead", parts: [], withdrawn: [] };
        },
        authorize: invalid,
        recover: (op, index, call) => context.run({ kind: "recover", op, index }, call),
      },
      async acquire() { const use = context.getStore(); return use && lease(use); },
      seat: () => ({ check: () => state.owned ? "owned" : "held", interrupted: id => state.parked && id === run }),
    },
    owner: {
      async authorize(c, phase) {
        if (phase === "effect") await state.before?.(c);
        return approved(c);
      },
      live: {
        activation: () => ({ signal: state.active.signal, lifetime: "original" }),
        head: () => state.observed,
        actor(id, actual) {
          const entry = records.find(r => r.target.rev === id);
          if (!entry || actual.id !== agent.id) return;
          return {
            member: id === run ? member : { ...member, id, run: id, scope: { ...root, session: entry.target.id } },
            lease: lease(entry), approved,
            observe() { state.enrolled++; return () => { state.enrolled--; }; },
          };
        },
      },
    },
    trace: { event: r => s.trace.event(r), delta: d => s.trace.delta(d), flush: () => s.trace.flush(),
      record: r => trace.push(r), stream() {} },
    approvals: { permission: async () => "auto", asked: invalid, settled: invalid },
    evidence: { validate: async () => ({ status: "current" }), publish: invalid, resolve: async () => ({ status: "resolved", sources: [] }) },
    work: { authorize: invalid, resolveRecipient: invalid, checkBasis: invalid, record: invalid },
    contracts: { connect() {}, registry: invalid, prepare: invalid, decision: invalid, finish: invalid },
  };
  const open = () => createHarness(env, { models: { models: () => rigModels([s.model]), agentModel: async () => s.model.agentModel() } });
  const head = (h: Harness) => context.run(readUse(ref.space, "talk-head", session, scope.generation), () => h.talks!.head!(scope));
  const history = (h: Harness) => context.run(readUse(ref.space, "trace-page", run, scope.generation),
    () => h.watches.tracePage!({ scope, run, generation: scope.generation }, {}));
  const talk = (h: Harness) => context.run(record, () => h.talk!(root, agent.definition, "4", new WatchedSink()));
  const more = (h: Harness, message: "5" | "6") => {
    const entry = records[message === "5" ? 1 : 2]!;
    return context.run(entry, () => h.talk!({ ...root, session: entry.target.id }, agent.definition, message, new WatchedSink()));
  };
  const list = (h: Harness) => context.run(readUse(ref.space, "talk-heads", catalog.path.branch, catalog.path.epoch),
    () => h.talks!.heads!(USER, { scope: catalog, chat: catalog.chat ?? null }, { limit: 2 }));
  const close = (op: string, rev: string) => {
    const control = { op, expectedRev: rev, epoch: scope.path.epoch, attempt: scope.path.attempt };
    const target = { id: session, rev, generation: scope.generation, run: null };
    const variant = { kind: "closeTalk", target } as const;
    const use = { kind: "command", action: variant.kind, op, target: { ...ref, kind: "talk", id: session, rev } } as const;
    const signed = { ...scope, intent: { ...ref, kind: "command", id: op, rev, digest: digest([scope, control, variant]) } };
    owners.set(op, signed);
    original.set(op, candidateOf(signed, control, variant).argsDigest);
    return {
      send: (h: Harness) => context.run(use, () => h.talks!.closeThread!(signed, control, target)),
      read: (h: Harness) => context.run(use, () => h.talks!.closeReceipt!(signed, op)),
    };
  };
  const press = (op: string, rev: string, selected = session) => {
    const control = { op, run, epoch: scope.path.epoch, expectedRev: rev, attempt: scope.path.attempt,
      ...(turn && { turn, sessionIncarnation: member.incarnation }) };
    const variant = turn ? { kind: "stopSession", key: agent.key!, incarnation: member.incarnation! } as const
      : { kind: "stopTalk", session: selected, run, generation: scope.generation, rev } as const;
    const id = turn ? agent.key! : selected;
    const use = { kind: "command", action: variant.kind, op, target: { ...ref, id, rev, kind: turn ? "session" : "talk" } } as const;
    original.set(op, candidateOf(owner(op), control, variant).argsDigest);
    state.observed = { target: id, members: state.parked ? [] : [member], run, attempt: control.attempt, epoch: control.epoch,
      generation: scope.generation, rev, ...(turn && { turn, sessionIncarnation: member.incarnation }) };
    return {
      send: (api: LiveApi) => context.run(use, () => api.command!(owner(op), control, variant)),
      read: (api: LiveApi) => context.run(use, () => api.receipt!(owner(op), op)),
    };
  };
  return { s, state, trace, hold, open, press, talk, head, history, run, scope, env, root, agent, member, more, list, close };
}

for (const mode of ["chat", "chatless"] as const) for (const parked of [false, true])
test(`Close and Stop keep separate receipts on an exact ${mode} ${parked ? "parked" : "active"} thread`, async () => {
  const x = await fixture(undefined, mode);
  const { state, run, scope, press, close } = x;
  let h = x.open();
  const head = async () => {
    const value = await x.head(h);
    if (!("rev" in value)) throw new Error(value.unavailable);
    return value;
  };
  const rows = async () => {
    const page = await x.list(h);
    expect(page.items).toHaveLength(2);
    return new Map(page.items.map(item => [item.view.session, item]));
  };
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const talking = x.talk(h);
  try {
    await Promise.race([x.s.model.received(1), talking.then(() => { throw new Error("missing-request"); })]);
    await x.more(h, "5");
    if (parked) {
      await h.close();
      await talking;
      state.parked = true;
      h = x.open();
    }
    const before = await head();
    expect(before.stoppable).toEqual({ run, generation: scope.generation });
    const sibling = (await rows()).get("neighbour")!;
    expect(sibling).toMatchObject({ latestRun: "second", view: { state: "open" } });
    const pending = press("waiting", before.rev);
    let checks = 0;
    state.before = async c => {
      if (c.control.op === "waiting" && ++checks === 2) {
        entered.resolve();
        await resume.promise;
      }
    };
    const stopping = pending.send(h.live);
    await Promise.race([entered.promise, stopping.then(() => { throw new Error("missing-reservation"); })]);
    expect((await pending.read(h.live))?.state).toBe("pending");
    const closing = close("close", before.rev);
    await expect(closing.send(h).then(() => { throw new Error("disconnect"); })).rejects.toThrow("disconnect");
    const closed = await closing.read(h);
    expect(closed).toMatchObject({ requested: "closeTalk", state: "effective", observed: before.rev });
    resume.resolve();
    expect((await stopping).receipt.state).toBe("pending");
    state.before = undefined;
    const current = await head();
    expect(current.rev).not.toBe(before.rev);
    expect(current.view.state).toBe("closed");
    expect(current.stoppable).toEqual(before.stoppable);
    expect((await rows()).get(scope.session)).toEqual(current);
    expect((await press("stale", before.rev).send(h.live)).receipt.state).toBe("refused");
    expect((await close("old", before.rev).send(h)).state).toBe("refused");
    if (mode === "chatless") {
      state.shelf = "wrong";
      await expect(closing.read(h)).rejects.toThrow("forbidden");
      expect((await press("wrong", current.rev).send(h.live)).receipt.state).toBe("refused");
      state.shelf = "";
      expect((await press("missing", current.rev).send(h.live)).receipt.state).toBe("refused");
      state.shelf = "shelf";
      expect(await head()).toEqual(current);
    }
    expect(x.trace.filter(r => r.run === run && r.event.kind === "run_ended")).toHaveLength(0);
    const stop = press("stop", current.rev);
    await expect(stop.send(h.live).then(() => { throw new Error("disconnect"); })).rejects.toThrow("disconnect");
    expect((await rows()).get(scope.session)).toEqual(await head());
    await talking;
    const receipt = await stop.read(h.live);
    expect(receipt).toMatchObject({ requested: "stopTalk", state: "effective", observed: current.rev });
    await h.close();
    h = x.open();
    const terminal = await head();
    expect(terminal.view.state).toBe("closed");
    expect(terminal.stoppable).toBeUndefined();
    const catalog = await rows();
    expect(catalog.get("neighbour")).toEqual(sibling);
    expect(catalog.get(scope.session)).toEqual(terminal);
    expect(await stop.read(h.live)).toEqual(receipt);
    expect(await closing.read(h)).toEqual(closed);
    if (mode === "chatless") {
      state.shelf = "wrong";
      expect(await stop.read(h.live)).toBeUndefined();
      expect((await stop.send(h.live)).receipt.state).toBe("refused");
      state.shelf = "shelf";
    }
    expect((await pending.send(h.live)).receipt.state).toBe("pending");
    state.parked = false;
    await x.more(h, "6");
    const next = await head();
    expect(next).toMatchObject({ latestRun: "next", view: { state: "open" } });
    expect(receipt).toEqual((await stop.send(h.live)).receipt);
    expect(await closing.send(h)).toEqual(closed!);
    expect(await head()).toEqual(next);
    expect((await rows()).get(scope.session)).toEqual(next);
    expect((await x.history(h)).items.filter(row => row.kind === "run_ended")).toHaveLength(1);
    expect(x.trace.filter(r => r.run === run && r.event.kind === "run_ended")).toHaveLength(1);
    expect(x.s.model.requests).toHaveLength(3);
  } finally {
    resume.resolve();
    x.hold.open();
    await h.close();
    await talking;
  }
  expect(state.leases).toBe(0);
});

test("a parked Stop waits for the selected chatless Close projection and cannot redeliver on recovery", async () => {
  const x = await fixture(undefined, "chatless");
  let h = x.open();
  const talking = x.talk(h);
  try {
    await Promise.race([x.s.model.received(1), talking.then(() => { throw new Error("missing-request"); })]);
    await x.more(h, "5");
    await h.close();
    await talking;
    x.state.parked = true;
    h = x.open();
    const before = await x.head(h);
    if (!("rev" in before)) throw new Error("missing-head");
    const closing = x.close("close", before.rev);
    let checks = 0;
    x.state.before = () => { if (++checks === 2) throw new Error("interrupted"); };
    await expect(closing.send(h)).rejects.toThrow("interrupted");
    x.state.before = undefined;
    await h.close();
    h = x.open();
    expect((await closing.read(h))?.state).toBe("pending");
    const local = await x.head(h);
    if (!("rev" in local)) throw new Error("missing-head");
    expect(local.view.state).toBe("closed");
    const listed = async () => (await x.list(h)).items.find(row => row.view.session === x.scope.session);
    expect(await listed()).toEqual(before);
    const stale = x.press("stale-catalog", local.rev);
    expect((await stale.send(h.live)).receipt.state).toBe("pending");
    expect(await x.head(h)).toEqual(local);
    expect(await listed()).toEqual(before);
    expect((await closing.send(h)).state).toBe("effective");
    expect(await listed()).toEqual(local);
    expect((await stale.send(h.live)).receipt.state).toBe("pending");
    expect(x.trace.some(row => row.run === x.run && row.event.kind === "run_ended")).toBe(false);
    expect((await x.press("fresh", local.rev).send(h.live)).receipt.state).toBe("effective");
    const final = await x.head(h);
    if (!("rev" in final)) throw new Error("missing-head");
    expect(await listed()).toEqual(final);
    expect(x.trace.filter(row => row.run === x.run && row.event.kind === "run_ended")).toHaveLength(1);
  } finally { x.hold.open(); await h.close(); await talking; }
  expect(x.state.leases).toBe(0);
});

for (const parked of [false, true]) test(`the original ${parked ? "parked" : "active"} Assistant stops once on its authenticated writer`, async () => {
  const x = await fixture();
  const { hold, state, trace, head, press, open, run } = x;
  const port = x.env.durable!;
  let physical: Awaited<ReturnType<typeof observeWriter>> | undefined;
  let last: Parameters<NonNullable<typeof physical>["writer"]["check"]>[0] | undefined;
  if (!parked) {
    const file = await port.file({ user: USER, chat: CHAT });
    await mkdir(dirname(file), { recursive: true });
    await (await create(file, "wx", 0o600)).close();
    const { dev, ino } = await stat(file, { bigint: true });
    const { host, user, principal, generation, grant, session } = x.scope;
    const hold = { current: () => ({ scope: { host, user, principal, generation, grant }, chat: CHAT, session,
      store: "book", writer: "owner", attempt: "start", earlier: false, history: [], barred: true, file: { dev, ino } }), original: () => undefined };
    await initializeWriter(port, hold, state.active.signal);
    const { writer } = physical = await observeWriter(port, hold, state.active.signal);
    x.env.authority!.seat = owner => owner.user === USER && owner.chat === CHAT && owner.session === session ? {
      interrupted: writer.interrupted,
      check(key) {
        last = key;
        expect(writer.check({ ...key, task: key.task + 1 })).toBe("unknown");
        return state.owned ? writer.check(key) : "held";
      },
    } : undefined;
  }
  // Deliver the recorder's prefix with the terminal event. The live Stop
  // must work even when the run_started projection has not reached Pi.
  const record = TraceRecorder.prototype.record;
  const prefix: (() => void)[] = [];
  const delayed = !parked && spyOn(TraceRecorder.prototype, "record").mockImplementation(function (this: TraceRecorder, row) {
    if (row.run === run && row.event.kind !== "run_ended") {
      prefix.push(() => record.call(this, row));
      return;
    }
    for (const publish of prefix.splice(0)) publish();
    record.call(this, row);
  });
  let h = open();
  try {
    const talking = x.talk(h);
    await Promise.race([x.s.model.received(1), talking.then(() => { throw new Error("missing-request"); })]);
    expect(state.enrolled).toBe(1);
    if (parked) {
      await h.close();
      await talking;
      expect(trace.some(r => r.event.kind === "run_ended")).toBe(false);
      state.parked = true;
      h = open();
    }
    const before = await head(h);
    expect(before).toMatchObject({ stoppable: { run, generation: x.scope.generation } });
    if (delayed) {
      expect(prefix.length).toBeGreaterThan(0);
      expect(before).toMatchObject({ view: { run } });
    }
    if (!("rev" in before)) throw new Error("missing-head");
    expect(await h.talks!.stop(x.root)).toBe(false);
    expect((await press("other", before.rev, "other").send(h.live)).receipt.state).toBe("refused");
    expect((await press("stale", before.rev + "x").send(h.live)).receipt.state).toBe("refused");
    if (delayed) {
      const replaced = press("replaced", before.rev);
      state.observed = { ...state.observed!, members: [{ ...x.member, id: "replacement" }] };
      expect((await replaced.send(h.live)).receipt.state).toBe("refused");
      state.allowed = false;
      expect((await press("withdrawn", before.rev).send(h.live)).receipt.state).toBe("refused");
      state.allowed = true;
    }
    expect(trace.some(r => r.event.kind === "run_ended")).toBe(false);
    const held = press("held", before.rev);
    let effects = 0;
    state.before = () => { if (++effects === 2) state.owned = false; };
    expect((await held.send(h.live)).receipt.state).toBe("pending");
    state.before = undefined;
    state.owned = true;
    expect((await held.send(h.live)).receipt.state).toBe("pending");
    expect(trace.some(r => r.event.kind === "run_ended")).toBe(false);
    expect(await head(h)).toEqual(before);
    const stop = press("approved", before.rev);
    if (physical) expect(physical.writer.check(last!)).toBe("unknown");
    const result = await stop.send(h.live);
    if (physical) expect(physical.writer.check(last!)).toBe("unknown");
    expect(result.receipt.state).toBe("effective");
    await talking;
    expect(prefix).toHaveLength(0);
    expect(trace.filter(r => r.event.kind === "run_ended")).toMatchObject([{ event: { outcome: { status: "stopped" } } }]);
    expect(await head(h)).not.toHaveProperty("stoppable");
    await h.close();
    h = open();
    expect(await stop.read(h.live)).toEqual(result.receipt);
    expect(await stop.send(h.live)).toEqual(result);
    expect(await head(h)).not.toHaveProperty("stoppable");
    expect(trace.filter(r => r.event.kind === "run_ended")).toHaveLength(1);
    const after = await x.history(h);
    expect(after.items.filter(row => row.kind === "run_started")).toHaveLength(1);
    expect(after.items.filter(row => row.kind === "run_ended")).toHaveLength(1);
    expect(after.items.at(-1)?.seq).toBe(trace.at(-1)?.seq);
    const stopped = await head(h);
    if (!("rev" in stopped)) throw new Error("missing-head");
    expect(stopped.view.state).toBe("open");
    expect((await x.close("before-stop", before.rev).send(h)).state).toBe("refused");
    expect((await x.close("after-stop", stopped.rev).send(h)).state).toBe("effective");
    expect(await stop.read(h.live)).toEqual(result.receipt);
    expect(x.s.model.requests).toHaveLength(1);
  } finally {
    if (delayed) delayed.mockRestore();
    for (const publish of prefix.splice(0)) publish();
    hold.open();
    await h.close();
    physical?.close();
  }
  expect(state.leases).toBe(0);
});

for (const supported of [true, false]) test(`a turn lead ${supported ? "requires confirmed cancellation before delivery" : "refuses an absent adapter"}`, async () => {
  const x = await fixture("tag");
  const { env, s, state, root, run, member, agent, hold, press } = x;
  const seats = new Seats(undefined, env.log, DEFAULT_SETTINGS.durable);
  seats.guardRecovery(env.authority);
  seats.settingsOf = async () => DEFAULT_SETTINGS.durable;
  const order: string[] = [];
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let retained: (() => boolean) | undefined;
  const readings: string[] = [];
  if (supported) env.owner!.live!.cancelLead = async ({ candidate, lead, current, selected }) => {
    const { op } = candidate.control;
    order.push(op);
    retained = current;
    if (!current() || lead.tag !== "tag" || lead.scope.turn !== "tag" || selected.length !== 1 || selected[0]?.id !== member.id)
      throw new Error("wrong-turn");
    const stored = await api.receipt!(candidate.scope, op);
    readings.push(stored?.state ?? "missing");
    if (op === "reject") return;
    if (op === "wrong") return { confirmedTurn: run, cancelled: true };
    if (op === "error") throw new Error("disconnected");
    if (op === "lost") state.allowed = false;
    if (op === "changed") state.observed = { ...state.observed!, generation: "other" };
    if (op === "fresh") { entered.resolve(); await release.promise; }
    return { confirmedTurn: "tag", cancelled: true };
  };
  const hub = createLiveHub(env, true, () => seats, { agentModel: invalid }, () => false);
  const api = publicControls(hub);
  const held = await seats.hold(root, seats.latest);
  const { seat } = held;
  const trace = new RunTrace(hub.tee(env.trace, root), root, run, s.clock, hub.hold(run));
  hub.started({ run, scope: root, agents: [], started: 1, what: "turn" });
  beginControls(hub, trace, "turn");
  try {
    const conversation = await seat.conversation(agent.id, seat.own);
    state.conversation = String(conversation);
    const loop = await seat.loop(conversation, { fresh: true }, seat.own, () => ({ run, what: "turn", agent, scope: root }));
    const { runner, scripted } = await rigAgent(agent, [{ pieces: [{ hold }, { text: "4" }] }],
      { session: root.session, trace, clock: s.clock, loop });
    await runnerControls(trace, { runner, model: scripted.agentModel(),
      connection: { id: "local", label: "local", name: "local", choice: { user: root.user, connectionId: "local", model: null } },
      turn: { current: selected => selected.has(runner), stop: () => order.push("stop") } });
    const work = runner.start({ messages: [user("4")] });
    try {
      await Promise.race([scripted.received(1), work.done.then(() => { throw new Error("missing-lead"); })]);
      if (!supported) {
        expect((await press("absent", "one").send(api)).receipt.state).toBe("refused");
        expect(runner.working).toBe(true);
        expect(order).toEqual([]);
      } else {
        for (const op of ["reject", "wrong", "error", "lost", "changed"]) {
          const action = press(op, "one");
          expect((await action.send(api)).receipt.state).toBe(op === "lost" ? "uncertain" : "pending");
          state.allowed = true;
          expect(retained?.()).toBe(false);
          expect((await action.send(api)).receipt.state).toBe("pending");
          expect(runner.working).toBe(true);
        }
        const action = press("fresh", "one");
        const command = action.send(api);
        await Promise.race([entered.promise, command.then(() => { throw new Error("missing-adapter"); })]);
        expect(runner.working).toBe(true);
        expect((await action.send(api)).receipt.state).toBe("pending");
        expect(retained?.()).toBe(true);
        release.resolve();
        const result = await command;
        expect(result.receipt.state).toBe("effective");
        expect((await work.done).status).toBe("stopped");
        expect(await action.send(api)).toEqual(result);
        expect(await action.read(api)).toEqual(result.receipt);
        expect(retained?.()).toBe(false);
        expect(order).toEqual(["reject", "wrong", "error", "lost", "changed", "fresh", "stop"]);
        expect(readings).toEqual(Array(6).fill("pending"));
      }
    } finally { release.resolve(); hold.open(); work.stop(); await work.done; }
  } finally {
    await endControls(trace);
    hub.ended(run);
    await held.letGo();
    await seats.close();
  }
  expect(state.leases).toBe(0);
});

test("parked Stop cannot widen a replaced task, placement or run and rechecks the owner on the final writer", async () => {
  const x = await fixture();
  let h = x.open();
  const original = Seat.prototype.stop;
  const guards: string[] = [];
  let change = "";
  const probe = spyOn(Seat.prototype, "stop").mockImplementation(function (this: Seat, conversation, context, exact) {
    if (!exact) throw new Error("unbound-stop");
    guards.push(change);
    const target = { ...exact };
    if (change === "task") target.task = (exact.task + 1) as typeof target.task;
    if (change === "placement") target.submission = (exact.submission + 1) as typeof target.submission;
    if (change === "run") target.run = "replacement";
    if (change === "late") target.matches = async tx => {
      const same = await exact.matches(tx);
      x.state.allowed = false;
      return same;
    };
    return original.call(this, conversation, context, target);
  });
  try {
    const talking = x.talk(h);
    await Promise.race([x.s.model.received(1), talking.then(() => { throw new Error("missing-request"); })]);
    await h.close();
    await talking;
    x.state.parked = true;
    h = x.open();
    const before = await x.head(h);
    if (!("rev" in before)) throw new Error("missing-head");
    for (change of ["task", "placement", "run", "late"]) {
      const stop = x.press(change, before.rev);
      const result = await stop.send(h.live);
      expect(result.receipt.state).toBe(change === "late" ? "uncertain" : "pending");
      x.state.allowed = true;
      await h.close();
      h = x.open();
      expect((await stop.read(h.live))?.state).toBe("pending");
      expect((await stop.send(h.live)).receipt.state).toBe("pending");
      expect(await x.head(h)).toEqual(before);
      expect(x.trace.some(r => r.event.kind === "run_ended")).toBe(false);
    }
    change = "original";
    expect((await x.press(change, before.rev).send(h.live)).receipt.state).toBe("effective");
    expect(guards).toEqual(["task", "placement", "run", "late", "original"]);
    expect(x.trace.filter(r => r.event.kind === "run_ended")).toHaveLength(1);
  } finally { probe.mockRestore(); x.hold.open(); await h.close(); }
  expect(x.state.leases).toBe(0);
});
