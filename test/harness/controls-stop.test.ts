import { AsyncLocalStorage } from "node:async_hooks";
import { expect, spyOn, test } from "bun:test";
import type {
  AuthorityLease, AuthorityUse, Environment, Harness, LiveApi, LiveObservation, LiveSelection, OwnerCandidate,
  OwnerScope, StockTraceRecord, TrustedRunScope,
} from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { Seats } from "../../src/durable/seats";
import { createHarness } from "../../src/harness";
import { candidateOf } from "../../src/harness/controls/identity";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { beginControls, createLiveHub, endControls, publicControls, runnerControls } from "../../src/harness/stock-controls";
import { readUse, talkUse } from "../../src/harness/stock-reads";
import { RunTrace } from "../../src/loop/trace";
import { rigModels } from "../../src/testing/rig";
import { rigAgent, user } from "../loop/support";
import { CHAT, gate, stage, USER, WatchedSink } from "./support";

const invalid = async (): Promise<never> => { throw new Error("unexpected"); };

async function fixture(turn?: string) {
  const hold = gate();
  const s = await stage({ durable: true, answers: [{ pieces: [{ hold }, { text: "4" }] }] });
  await s.harness.close();
  const run = "round";
  const session = "thread";
  const ref = { space: "port", kind: "grant", id: "viewer", rev: "one", digest: "grant" };
  const root = { user: USER, chat: CHAT, session, ...(turn && { turn }) };
  const scope: TrustedRunScope = { ...root, principal: "reader", grant: ref, host: s.env.id, generation: "first",
    path: { space: ref.space, branch: "main", epoch: "one", attempt: "start", ...(turn && { turn }) } };
  const agent = { id: "lead-1", definition: "lead", ...(turn && { key: "leader" }) };
  const member: LiveSelection = { id: "first", run, agent, generation: scope.generation, scope: root,
    ...(turn ? { kind: "lead", tag: turn, incarnation: "first" } : { kind: "talk" }) };
  const state = {
    allowed: true, owned: true, parked: false, active: new AbortController(), leases: 0, enrolled: 0,
    observed: undefined as LiveObservation | undefined, conversation: undefined as string | undefined,
    before: undefined as (() => void) | undefined,
  };
  const trace: StockTraceRecord[] = [];
  const context = new AsyncLocalStorage<AuthorityUse>();
  const record = talkUse(ref.space, session, run, agent.definition, "4");
  const original = new Map<string, string>();
  const owner = (op: string): OwnerScope & TrustedRunScope => ({ ...scope, intent: { ...ref, kind: "intent", id: op } });
  const approved = (c: OwnerCandidate) => state.allowed && original.get(c.control.op) === c.argsDigest;
  const lease = (use: AuthorityUse): AuthorityLease => {
    let released = false;
    state.leases++;
    return {
      scope: use.kind === "command" ? owner(use.op) : scope,
      use, store: "book", root: session, run, agent, actor: agent.id, checkpoint: "cut",
      origin: { run, assignment: "first", attempt: "start", session,
        ...(turn ? { turn, conversation: state.conversation } : { talk: session }) },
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
        capture: () => call => context.run(record, call),
        record: () => ({ session, role: "lead", parts: [], withdrawn: [] }),
        authorize: invalid,
        recover: (op, index, call) => context.run({ kind: "recover", op, index }, call),
      },
      async acquire() { const use = context.getStore(); return use && lease(use); },
      seat: () => ({ check: () => state.owned ? "owned" : "held", interrupted: id => state.parked && id === run }),
    },
    owner: {
      async authorize(c, phase) {
        if (phase === "effect") state.before?.();
        return approved(c);
      },
      live: {
        activation: () => ({ signal: state.active.signal, lifetime: "original" }),
        head: () => state.observed,
        actor(id, actual) {
          if (id !== run || actual.id !== agent.id) return;
          return {
            member, lease: lease(record), approved,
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
  return { s, state, trace, hold, open, press, talk, head, history, run, scope, env, root, agent, member };
}

for (const parked of [false, true]) test(`the original ${parked ? "parked" : "active"} Assistant stops once on its authenticated writer`, async () => {
  const x = await fixture();
  const { hold, state, trace, head, press, open, run } = x;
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
    if (!("rev" in before)) throw new Error("missing-head");
    expect(await h.talks!.stop(x.root)).toBe(false);
    expect((await press("other", before.rev, "other").send(h.live)).receipt.state).toBe("refused");
    expect((await press("stale", before.rev + "x").send(h.live)).receipt.state).toBe("refused");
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
    const result = await stop.send(h.live);
    expect(result.receipt.state).toBe("effective");
    await talking;
    expect(trace.filter(r => r.event.kind === "run_ended")).toMatchObject([{ event: { outcome: { status: "stopped" } } }]);
    expect(await head(h)).not.toHaveProperty("stoppable");
    await h.close();
    h = open();
    expect(await stop.read(h.live)).toEqual(result.receipt);
    expect(await stop.send(h.live)).toEqual(result);
    expect(await head(h)).not.toHaveProperty("stoppable");
    expect(trace.filter(r => r.event.kind === "run_ended")).toHaveLength(1);
    const after = await x.history(h);
    expect(after.items.filter(row => row.kind === "run_ended")).toHaveLength(1);
    expect(after.items.at(-1)?.seq).toBe(trace.at(-1)?.seq);
    expect(x.s.model.requests).toHaveLength(1);
  } finally { hold.open(); await h.close(); }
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
