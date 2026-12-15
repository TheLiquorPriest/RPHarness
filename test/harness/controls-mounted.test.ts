// Independent owner observations over the public factory and real Pi writer.
import { normalizeContext } from "@earendil-works/pi-ai";
import { AsyncLocalStorage } from "node:async_hooks";
import { expect, spyOn, test } from "bun:test";
import type {
  AuthorityLease, AuthorityUse, Control, Environment, LiveCommand, LiveObservation, LiveSelection, OwnerCandidate,
  OwnerScope, PageRequest, StockTraceRecord, TrustedRunScope,
} from "../../src/contract";
import type { Seat } from "../../src/durable/seat";
import { JOBS } from "../../src/durable/jobs";
import type { UsageBook } from "../../src/harness/usage";
import { TraceRecorder } from "../../src/durable/trace";
import { Activity } from "../../src/durable/activity";
import { Seats } from "../../src/durable/seats";
import { beginControls, createLiveHub, endControls, runnerControls, stockControls } from "../../src/harness/stock-controls";
import { RunTrace } from "../../src/loop/trace";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { routes } from "../../src/harness/controls/routes";
import { rig, USER } from "../model/support";
import { rigAgent, user as message } from "../loop/support";
import { createHarness } from "../../src/harness";
import { putWait, readWait } from "../../src/harness/controls/waits";
import { candidateOf, digest, family } from "../../src/harness/controls/identity";
import { gate, rigModels, scriptedModel, type Answer } from "../../src/testing/rig";
import { request, stage } from "./support";

const invalid = async (): Promise<never> => { throw new Error("unexpected"); };
const reply: Answer = { pieces: [{ text: "<reply>7</reply>" }] };

async function mounted(answers: Answer[], enabled = true, files?: Record<string, string>) {
  const s = await stage({ answers: [], durable: true, files, config: "calls:\n  retryWaitSeconds: 60\n" });
  await s.harness.close();
  const req = request("round", { lead: "lead" });
  const { user, chat } = req.scope;
  const session = "job-1";
  const turn = undefined;
  const ref = { space: "harbour", kind: "grant", id: "local", rev: "r1", digest: "first" };
  const scope: TrustedRunScope = {
    user, chat, session, turn, host: s.env.id, principal: "reader", generation: "one", grant: ref,
    path: { space: ref.space, branch: "main", epoch: "epoch" },
  };
  const envTrace: StockTraceRecord[] = [];
  const first = scriptedModel(answers, { clock: s.clock, id: "one", provider: "primary" });
  const second = scriptedModel([reply], { clock: s.clock, id: "two", provider: "alternate" });
  const listed = rigModels([first, second]);
  const approvals = new Map<string, string>();
  const state = {
    account: user, allowed: true, active: new AbortController(), generation: "one", leases: 0, actors: 0, presses: 0,
    observed: undefined as LiveObservation | undefined, read: undefined as (() => Promise<string | undefined>) | undefined,
    member: undefined as LiveSelection | undefined, use: undefined as AuthorityUse | undefined, lost: false,
    before: undefined as (() => Promise<void>) | undefined,
  };
  const lease = (use: AuthorityUse, producer = false): AuthorityLease => {
    const at = state.active;
    const generation = state.generation;
    const member = state.member;
    let released = false;
    state.leases++;
    return {
      scope: use.kind === "command" ? owner(use.op) : scope,
      root: session, store: "book", actor: "worker", checkpoint: "cut", agent: member?.agent, run: member?.run,
      origin: { root: ref }, basis: { scope: scope.path, sources: [], contracts: [], reads: [] }, use,
      cursorKey: new Uint8Array(32).fill(8),
      limits: { rows: 10, bytes: 8192, scan: 50, preview: 10, chunk: 64, nodes: 64, depth: 5, documentBytes: 8192,
        pieces: 10, observers: 10, graph: 5, inputBytes: 8192, minCheckMs: 1, maxCheckMs: 10, retryMs: 5 },
      current: () => !released && !at.signal.aborted && generation === state.generation && (producer || state.allowed),
      release() { expect(released).toBe(false); released = true; state.leases--; },
      held: () => false, confirmed: () => false,
    };
  };
  const owner = (op: string): OwnerScope & TrustedRunScope => ({ ...scope, intent: { ...ref, kind: "intent", id: op } });
  const approved = (c: OwnerCandidate) => state.allowed && !state.lost && approvals.get(c.control.op) === c.argsDigest &&
    c.argsDigest === digest({ scope: c.scope, variant: c.variant, control: c.control });
  // Keep the control caller separate from the enrolled job's request authority.
  // The job's actual conversation comes from its Pi document, independent of the command.
  const producer = new AsyncLocalStorage<boolean>();
  let writer: Seat | undefined;
  const env: Environment = {
    ...s.env,
    authority: {
      inventory: at => !state.allowed || state.active.signal.aborted || at.host !== scope.host || at.user !== state.account ||
        at.principal !== scope.principal || digest(at.grant) !== digest(ref) ? "forbidden" :
        at.generation !== state.generation ? "stale" : "ready",
      producer: {
        capture: () => run => producer.run(true, run),
        record: () => producer.getStore() ? { session, role: "job", withdrawn: [], parts: [] } : undefined,
        authorize: async call => call.name === "todo" ? { approvals: [], units: [] } : undefined, recover: invalid,
      },
      async acquire() {
        if (producer.getStore()) {
          const member = state.member;
          if (!member || !member.agent.job || member.run !== member.agent.job) return;
          const job = writer && await writer.harness.snapshot(JOBS, member.run, writer.own);
          if (!job) return;
          const id = String(job.conversation);
          const attempt = scope.path.attempt ?? "attempt";
          const path = { ...scope.path, attempt };
          return { ...lease({ kind: "evidence", action: "record", target: ref }, true),
            scope: { ...scope, path }, actor: member.agent.id, basis: { scope: path, sources: [], contracts: [], reads: [] },
            origin: { assignment: "job", attempt, run: member.run, job: member.agent.job, session, conversation: id } };
        }
        if (state.use && state.allowed) return lease(state.use);
      },
      seat: () => ({ check: () => "owned", interrupted: () => false }),
    },
    owner: {
      async authorize(c, phase) {
        if (phase === "effect") await state.before?.();
        state.presses++;
        return approved(c);
      },
      live: enabled ? {
        activation: () => ({ lifetime: "active", signal: state.active.signal }),
        head: () => state.observed,
        actor(run, agent) {
          if (agent.definition !== "lead") return;
          const member: LiveSelection = { id: "lead", run, agent, kind: agent.job ? "job" : "stretch",
            ...(agent.job && { job: agent.job }), scope: { user, chat, session }, generation: scope.generation, incarnation: "first" };
          state.member = member;
          return {
            member, lease: lease({ kind: "evidence", action: "record", target: ref }, true),
            observe(read) {
              state.actors++;
              state.read = read;
              return () => { state.actors--; state.read = undefined; };
            },
            approved,
          };
        },
      } : undefined,
    },
    trace: { event: r => s.trace.event(r), delta: d => s.trace.delta(d), flush: () => s.trace.flush(),
      record: r => envTrace.push(r), stream() {} },
    approvals: { permission: async () => "auto", asked: invalid, settled: invalid },
    evidence: { validate: async () => ({ status: "current" }), publish: invalid, resolve: async () => ({ status: "resolved", sources: [] }) },
    work: { authorize: invalid, resolveRecipient: invalid, checkBasis: invalid, record: invalid },
    contracts: { connect() {}, registry: invalid, prepare: invalid, decision: invalid, finish: invalid },
  };
  let ids = 0;
  const open = () => createHarness(env, {
    ids: () => "job-" + (++ids),
    models: {
      models: () => listed,
      async agentModel(choice) {
        return choice.connectionId === "alternate" ? second.agentModel("high") : first.agentModel();
      },
    },
  });
  const h = open();
  async function observedSeat<T>(operation: () => Promise<T>) {
    const hold = Seats.prototype.hold;
    const observed = spyOn(Seats.prototype, "hold").mockImplementation(function (this: Seats, ...args) {
      const held = hold.call(this, ...args);
      if (args[0].user === user && args[0].chat === chat && args[0].session === session) {
        void held.then(({ seat }) => { writer = seat; }, () => undefined);
      }
      return held;
    });
    try { return await operation(); } finally { observed.mockRestore(); }
  }
  async function launch() {
    const job = await observedSeat(() => h.jobs!.start(req.scope, { agent: "lead", brief: "7" }));
    if ("refused" in job) throw new Error(JSON.stringify(job));
    expect(job.scope).toEqual({ user, chat, session });
    return job;
  }
  async function start() {
    const job = await launch();
    await s.trace.seen(r => r.event.kind === "job" && ["done", "failed", "cancelled", "interrupted"].includes(r.event.job.state));
    return h.jobs!.get(user, job.id);
  }
  function press(op: string, variant: LiveCommand, attempt?: string) {
    const member = state.member!;
    const kind = variant.kind === "answer" ? "player" : "agent" in variant ? "agent" : "turn" in variant ? "turn" : "target" in variant ? "job" : "key" in variant ? "session" : "run";
    const id = variant.kind === "answer" ? variant.question : "agent" in variant ? variant.agent : "turn" in variant ? variant.turn! : "key" in variant ? variant.key : member.run;
    const control: Control = { op, run: member.run, epoch: scope.path.epoch, expectedRev: ref.rev, sessionIncarnation: member.incarnation,
      ...(attempt && { attempt }) };
    approvals.set(op, candidateOf(owner(op), control, variant).argsDigest);
    const use: AuthorityUse = { kind: "command", action: variant.kind, op, target: { ...ref, kind, id } };
    state.use = use;
    state.observed = { run: member.run, turn, epoch: scope.path.epoch, rev: ref.rev, generation: scope.generation,
      sessionIncarnation: member.incarnation, members: [member], target: id, ...(attempt && { attempt }) };
    return {
      send: () => h.live.command!(owner(op), control, variant),
      read: (other = h) => { state.use = use; return other.live.receipt!(owner(op), op); },
      control, owner: owner(op),
    };
  }
  function waits(signal?: AbortSignal) {
    const { branch } = scope.path;
    state.use = { kind: "summary", target: { ...ref, kind: "waits", id: branch, rev: scope.generation,
      digest: digest(["waits", branch, scope.generation, null, null]) } };
    return h.live.waitRecords!(scope, { signal });
  }
  return { s, h, env, state, start, launch, observedSeat, press, open, waits, envTrace, first, second, scope };
}

// Drain the factory's existing trace queue deterministically without a public
// read, a timer or an extra writer.
function observeTrace() {
  let recorder: TraceRecorder | undefined;
  const record = TraceRecorder.prototype.record;
  const observed = spyOn(TraceRecorder.prototype, "record").mockImplementation(function (this: TraceRecorder, ...args) {
    recorder = this;
    return record.call(this, ...args);
  });
  return { drain: () => recorder!.settled(), restore: () => observed.mockRestore() };
}

test("a registered stretch remains active after its SQLite seat is released until the exact run retires", async () => {
  const { env, scope, s, h } = await mounted([]);
  const activity = new Activity(env.id, at => env.authority!.inventory(at));
  const seats = new Seats(env.durable, env.log, DEFAULT_SETTINGS.durable, undefined, { activity });
  seats.guardRecovery(env.authority);
  const hub = createLiveHub(env, true, () => seats, { agentModel: invalid }, () => false);
  hub.activity = activity;
  const root = { user: scope.user, chat: scope.chat!, session: scope.session };
  const held = await seats.hold(root, seats.latest);
  const run = "stretch";
  const trace = new RunTrace(hub.tee(env.trace, root), root, run, s.clock, hub.hold(run));
  const view = { run, scope: root, agents: [], started: 1, what: "stretch" as const };
  const retire = hub.started(view);
  beginControls(hub, trace, "stretch");
  try {
    await held.letGo();
    await s.clock.idle();
    expect(hub.heldNow().runs).toBe(1);
    expect(activity.snapshot(scope)).toMatchObject({ state: "busy", uncheckpointed: 1 });
    await endControls(trace);
    expect(activity.snapshot(scope).state).toBe("busy");
    const later = hub.started({ ...view, generation: "next" });
    retire();
    expect(activity.snapshot(scope)).toMatchObject({ state: "busy", uncheckpointed: 1 });
    later();
    later();
    expect(activity.snapshot(scope).state).toBe("idle");
  } finally {
    await endControls(trace);
    hub.ended(run);
    await seats.close();
    await h.close();
  }
});

test("authenticated activity follows job recovery, queue, reopen, cancellation and outstanding writes without triggering a search", async () => {
  const { h, env, scope, state, open, s } = await mounted([]);
  const { user, chat } = scope;
  const jobs = env.store.jobs;
  const list = jobs.list.bind(jobs);
  const found = gate();
  const find = gate();
  const writing = gate();
  const persist = gate();
  const telling = gate();
  const told = gate();
  let calls = 0;
  jobs.list = async (...args) => {
    calls++;
    found.open();
    await find.opened;
    return list(...args);
  };
  const trace = observeTrace();
  let current = h;
  const snapshot = () => current.activity!(scope);
  try {
    expect(snapshot().state).toBe("idle");
    expect(calls).toBe(0);
    const pressed = h.jobs!.setSwitches(user, { held: true });
    await found.opened;
    expect(snapshot().state).toBe("busy");
    expect(snapshot().state).toBe("busy");
    expect(calls).toBe(1);
    find.open();
    await pressed;
    expect(snapshot().state).toBe("idle");
    const job = await h.jobs!.start({ user, chat }, { agent: "lead", brief: "7" });
    if ("refused" in job) throw new Error(JSON.stringify(job));
    await s.clock.idle();
    expect((await h.jobs!.get(user, job.id))?.state).toBe("queued");
    expect(snapshot().state).toBe("busy");
    const closed = h.close();
    expect(snapshot().state).toBe("unknown");
    await closed;
    current = open();
    await current.jobs!.switches(user);
    expect((await current.jobs!.get(user, job.id))?.state).toBe("queued");
    expect(snapshot().state).toBe("busy");
    for (const other of [{ user: "other" }, { host: "other" }, { principal: "other" }, { generation: "later" },
      { grant: { ...scope.grant, rev: "r2" } }]) expect(current.activity!({ ...scope, ...other }).state).toBe("unknown");
    state.allowed = false;
    expect(snapshot().state).toBe("unknown");
    state.allowed = true;
    const set = jobs.set.bind(jobs);
    jobs.set = async (at, view) => {
      if (view.state === "cancelled") { writing.open(); await persist.opened; }
      return set(at, view);
    };
    env.events.job = async (_, view) => {
      if (view.state === "cancelled") { telling.open(); await told.opened; }
    };
    await current.jobs!.cancel(user, job.id);
    await Promise.all([writing.opened, telling.opened]);
    expect(snapshot()).toMatchObject({ state: "busy", pendingWrites: expect.any(Number) });
    const writingNow = snapshot();
    if (writingNow.state === "busy") expect(writingNow.pendingWrites).toBeGreaterThan(0);
    persist.open();
    expect((await current.jobs!.get(user, job.id))?.state).toBe("cancelled");
    await trace.drain();
    await s.clock.idle();
    expect(snapshot().state).toBe("busy");
    told.open();
    await s.clock.idle();
    expect(snapshot().state).toBe("idle");
    const auth = env.authority;
    env.authority = { ...auth!, inventory: () => "ready" };
    expect(snapshot().state).toBe("unknown");
    env.authority = auth;
    expect(snapshot().state).toBe("idle");
    state.active.abort();
    expect(snapshot().state).toBe("unknown");
  } finally {
    trace.restore();
    find.open(); persist.open(); told.open();
    await current.close();
  }
});

test("a standing job that never acquired a seat counts in the queue and releases on cancellation", async () => {
  const { h, scope, s, env } = await mounted([], true, { ".agents/lead.md": "---\nname: lead\nmodel: default\nstanding: true\n---\n" });
  const trace = observeTrace();
  try {
    env.events.job = undefined;
    await h.jobs!.setSwitches(scope.user, { held: true });
    const job = await h.jobs!.start({ user: scope.user, chat: scope.chat }, { agent: "lead", brief: "1" });
    if ("refused" in job) throw new Error(JSON.stringify(job));
    expect(job.key).toBe("lead");
    await trace.drain();
    expect(h.activity!(scope)).toMatchObject({ state: "busy", uncheckpointed: 1 });
    expect((await h.jobs!.cancel(scope.user, job.id))?.state).toBe("cancelled");
    await h.jobs!.get(scope.user, job.id);
    await trace.drain();
    await (h.usage as UsageBook).settled();
    await s.clock.idle();
    expect(h.activity!(scope)).toMatchObject({ state: "idle" });
  } finally { trace.restore(); await h.close(); }
});

test("a running job parked in SQLite rejoins behind its saved hold and stays counted until terminal", async () => {
  const held = gate();
  const streaming = gate();
  const x = await mounted([() => { streaming.open(); return { pieces: [{ hold: held }] }; }, reply]);
  const { scope, s } = x;
  let h = x.h;
  const trace = observeTrace();
  try {
    const job = await x.launch();
    await streaming.opened;
    await h.jobs!.setSwitches(scope.user, { held: true });
    expect(h.activity!(scope).state).toBe("busy");
    await h.close();
    held.open();
    h = x.open();
    const queued = await x.observedSeat(() => h.jobs!.get(scope.user, job.id));
    expect(queued?.state).toBe("queued");
    expect(h.activity!(scope)).toMatchObject({ state: "busy" });
    await h.jobs!.setSwitches(scope.user, { held: false });
    await s.trace.seen(r => r.event.kind === "job" && ["done", "failed", "interrupted"].includes(r.event.job.state));
    expect((await h.jobs!.get(scope.user, job.id))?.state).toBe("done");
    await trace.drain();
    await (h.usage as UsageBook).settled();
    await s.clock.idle();
    expect(h.activity!(scope)).toMatchObject({ state: "idle" });
  } finally {
    trace.restore();
    held.open();
    await h.close();
  }
});

test("a rejected job bound releases preparation and admission without leaking a Pi task", async () => {
  const { h, scope, env } = await mounted([]);
  const checking = gate();
  const reject = gate();
  env.jobBound = async () => { checking.open(); await reject.opened; throw new Error("bound"); };
  try {
    const starting = h.jobs!.start({ user: scope.user }, { agent: "lead", brief: "7" });
    await checking.opened;
    expect(h.activity!(scope).state).toBe("busy");
    reject.open();
    await expect(starting).rejects.toThrow("bound");
    expect(h.activity!(scope).state).toBe("idle");
  } finally { reject.open(); await h.close(); }
});

test("a job's usage write remains pending past its terminal record", async () => {
  const x = await mounted([reply]);
  const { h, scope, env } = x;
  const writing = gate();
  const persist = gate();
  const set = env.store.set.bind(env.store);
  env.store.set = async (at, key, value) => {
    if (key.startsWith("usage/runs/")) { writing.open(); await persist.opened; }
    return set(at, key, value);
  };
  const trace = observeTrace();
  try {
    const finished = await x.start();
    expect(finished?.state).toBe("done");
    await writing.opened;
    await trace.drain();
    const state = h.activity!(scope);
    expect(state.state).toBe("busy");
    if (state.state === "busy") expect(state.pendingWrites).toBeGreaterThan(0);
    x.state.account = "second-reader";
    expect(h.activity!(scope).state).toBe("unknown");
    expect(h.activity!({ ...scope, user: x.state.account }).state).toBe("idle");
    x.state.account = scope.user;
    expect(h.activity!(scope).state).toBe("busy");
    persist.open();
    await (h.usage as UsageBook).settled();
    expect(h.activity!(scope).state).toBe("idle");
  } finally { trace.restore(); persist.open(); await h.close(); }
});

test("a failed usage write leaves only that account uncertain and preserves the error report", async () => {
  const x = await mounted([reply]);
  const { h, scope, env } = x;
  const set = env.store.set.bind(env.store);
  env.store.set = async (at, key, value) => {
    if (key.startsWith("usage/runs/")) throw new Error("usage-fixture");
    return set(at, key, value);
  };
  try {
    expect((await x.start())?.state).toBe("done");
    await (h.usage as UsageBook).settled();
    expect(x.s.logged.some(entry => entry.level === "error" && entry.fields?.error === "usage-fixture")).toBe(true);
    expect(h.activity!(scope)).toEqual({ state: "unknown", reason: "unresolved" });
    x.state.account = "second-reader";
    expect(h.activity!({ ...scope, user: x.state.account }).state).toBe("idle");
  } finally { await h.close(); }
});

test("a failed job search stays unverified until retry and a failed switch write stays uncertain", async () => {
  const { h, env, scope } = await mounted([]);
  const list = env.store.jobs.list.bind(env.store.jobs);
  try {
    env.store.jobs.list = invalid;
    await h.jobs!.switches(scope.user);
    expect(h.activity!(scope).state).toBe("unknown");
    env.store.jobs.list = list;
    await h.jobs!.switches(scope.user);
    expect(h.activity!(scope).state).toBe("idle");
    env.store.set = invalid;
    await expect(h.jobs!.setSwitches(scope.user, { held: true })).rejects.toThrow("unexpected");
    expect(h.activity!(scope)).toEqual({ state: "unknown", reason: "unresolved" });
  } finally { await h.close(); }
});

test("a mounted owner's exact retry uses the newly approved stream once and the receipt survives reopen", async () => {
  const x = await mounted([{ pieces: [], end: "cut" }]);
  const { h, s, state } = x;
  x.scope.path.attempt = "assignment";
  try {
    const done = x.start();
    await Promise.race([s.trace.seen(r => r.event.kind === "call_failed"), done.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
    await s.clock.idle();
    const { agent, run } = state.member!;
    expect(h.activity!(x.scope).state).toBe("busy");
    const attempt = await state.read!();
    expect(attempt).toBeDefined();
    expect("holdStanding" in h.live).toBe(false);
    expect(() => h.live.running(x.scope.user)).toThrow("forbidden");
    await expect(h.live.waiting(x.scope.user)).rejects.toThrow("forbidden");
    expect(await h.live.pause(x.scope.user, run)).toBe(false);
    const change = x.press("choice", { kind: "runOn", run, agent: agent.id, on: { connection: "alternate", model: "two", effort: "high" } }, attempt);
    expect(await change.send()).toMatchObject({ receipt: { state: "pending" } });
    const retry = x.press("again", { kind: "retry", run, agent: agent.id }, attempt);
    expect((await retry.send()).value).toBe("now");
    expect((await retry.send()).value).toBe("now");
    state.use = undefined;
    expect((await done)?.state).toBe("done");
    expect(x.first.requests).toHaveLength(1);
    expect(x.second.requests).toHaveLength(1);
    expect(x.envTrace.map(r => r.event.kind)).toEqual(["tried_again", "runs_on"]);
    const sequence = [...s.trace.records.filter(r => r.run === run), ...x.envTrace].map(r => r.seq).sort((a,b) => a-b);
    expect(sequence).toEqual(sequence.map((_, i) => i + 1));
    expect(state.actors).toBe(0);
    expect(state.leases).toBe(0);
    await h.close();
    const reopened = x.open();
    try {
      expect((await retry.read(reopened))?.state).toBe("effective");
      expect((await change.read(reopened))?.state).toBe("effective");
      state.allowed = false;
      expect(await change.read(reopened)).toBeUndefined();
    } finally { await reopened.close(); }
  } finally { await h.close(); }
});

test("mounted run and job holds compose, retain a single cause and settle the same wait", async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }, { call: "todo", args: { items: [] } }] }, reply]);
  const { h, state, s } = x;
  try {
    const done = x.start();
    await s.trace.seen(r => r.event.kind === "call_started");
    const { run } = state.member!;
    const pause = x.press("pause", { kind: "pause", run });
    expect((await pause.send()).value).toBe(true);
    const target = { job: run, generation: "one", rev: "r1", run };
    const job = x.press("job", { kind: "pauseJob", target });
    state.observed!.job = target;
    expect((await job.send()).value).toBe(true);
    held.open();
    await Promise.race([s.trace.seen(r => r.event.kind === "paused"), done.then(() => { throw new Error("ended"); })]);
    await s.clock.idle();
    expect((await x.waits(AbortSignal.abort())).unavailable).toBe("cancelled");
    expect(h.activity!(x.scope).state).toBe("busy");
    const before = await x.waits();
    expect(before.items).toHaveLength(1);
    expect(before.items[0]?.reason).toEqual({ on: "hold", reason: "paused" });
    expect((await x.press("drop", { kind: "letGo", run }).send()).value).toBe(true);
    await s.clock.idle();
    expect(x.first.requests).toHaveLength(1);
    const release = x.press("release", { kind: "letGoJob", target });
    state.observed!.job = target;
    expect((await release.send()).value).toBe(true);
    expect((await done)?.state).toBe("done");
    const after = await x.waits();
    expect(after.items[0]?.id).toBe(before.items[0]?.id);
    expect(after.items[0]?.ended).toBeDefined();
    expect(state.leases).toBe(0);
  } finally { held.open(); await h.close(); }
});

test("a retained wait query cannot widen its summary or replace cancellation during acquisition", async () => {
  const x = await mounted([]);
  const { state, h, scope } = x;
  const { branch, space } = scope.path;
  state.use = { kind: "summary", target: { space, kind: "waits", id: branch, rev: scope.generation,
    digest: digest(["waits", branch, scope.generation, null, null]) } };
  try {
    const query: PageRequest = {};
    const read = h.live.waitRecords!(scope, query);
    query.fields = "all";
    expect((await read).unavailable).toBe("forbidden");
    const cancel = new AbortController();
    const request: PageRequest = { signal: cancel.signal };
    const cancelled = h.live.waitRecords!(scope, request);
    request.signal = undefined;
    cancel.abort();
    expect((await cancelled).unavailable).toBe("cancelled");
    expect(state.leases).toBe(0);
  } finally { await h.close(); }
});

test("a missing live authority cannot restore unbound aliases or write a command", async () => {
  const x = await mounted([], false);
  try {
    x.state.member = { id: "old", run: "old", incarnation: "first", agent: { id: "old", definition: "lead" }, kind: "job", generation: "one",
      scope: { user: x.scope.user, chat: x.scope.chat!, session: x.scope.session } };
    const press = x.press("none", { kind: "pause", run: "old" });
    expect((await press.send()).receipt.reason).toBe("forbidden");
    expect(await press.read()).toBeUndefined();
    expect(await x.h.live.pause(x.scope.user, "old")).toBe(false);
    expect(x.state.presses).toBe(0);
  } finally { await x.h.close(); }
});

test("changed grants, wrong actors and retained commands cannot address a newer activation", async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }, { text: "1" }] }]);
  const { state, h, s } = x;
  try {
    const done = x.start();
    await s.trace.seen(r => r.event.kind === "call_started");
    const { run, agent } = state.member!;
    const observe = state.read!;
    const attempt = await observe();
    const stale = x.press("stale", { kind: "retry", run, agent: agent.id }, attempt + "x");
    expect((await stale.send()).receipt.reason).toBe("stale");
    const other = x.press("other", { kind: "retry", run, agent: "other" }, attempt);
    expect((await other.send()).receipt.reason).toBe("forbidden");
    const press = x.press("pause", { kind: "pause", run });
    expect((await h.live.command!(press.owner, press.control, { kind: "letGo", run })).receipt.reason).toBe("forbidden");
    const checking = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    state.before = () => { checking.resolve(); return resume.promise; };
    const pending = press.send();
    await checking.promise;
    state.allowed = false;
    resume.resolve();
    expect((await pending).value).toBeNull();
    state.before = undefined;
    state.allowed = true;
    expect(await press.read()).toBeUndefined();
    const moving = x.press("moving", { kind: "pause", run });
    state.before = async () => {
      state.active.abort();
      state.active = new AbortController();
    };
    expect((await moving.send()).value).toBeNull();
    expect(await observe()).toBeUndefined();
    state.before = undefined;
    held.open();
    await done;
    expect(await observe()).toBeUndefined();
    await h.close();
    expect((await press.send()).receipt.reason).toBe("closed");
    expect(state.leases).toBe(0);
  } finally { held.open(); await h.close(); }
});

test("losing the mandate after Run On returns prevents the deferred request", async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }, { call: "todo", args: { items: [] } }] }, reply]);
  const { h, s, state } = x;
  try {
    const done = x.start();
    await s.trace.seen(r => r.event.kind === "call_started");
    const { run, agent } = state.member!;
    const change = x.press("choice", { kind: "runOn", run, agent: agent.id, on: { connection: "alternate", model: "two" } }, await state.read!());
    expect((await change.send()).receipt.state).toBe("pending");
    state.use = undefined;
    state.lost = true;
    held.open();
    await done;
    expect(x.first.requests).toHaveLength(1);
    expect(x.second.requests).toHaveLength(0);
    expect(x.envTrace).toHaveLength(0);
    expect(await change.read()).toBeUndefined();
    state.lost = false;
    expect((await change.read())?.state).toBe("refused");
  } finally { held.open(); await h.close(); }
});

test("a Stop committed for one stretch can never reach its successor on the same runner", async () => {
  const x = await mounted([]);
  const { env, state, scope, s } = x;
  const seats = new Seats(undefined, env.log, DEFAULT_SETTINGS.durable);
  seats.guardRecovery(env.authority);
  seats.settingsOf = async () => DEFAULT_SETTINGS.durable;
  const hub = createLiveHub(env, true, () => seats, { agentModel: invalid }, () => false);
  const root = { user: scope.user, chat: scope.chat!, session: scope.session };
  const held = await seats.hold(root, seats.latest);
  const { seat } = held;
  const run = "stretch";
  const trace = new RunTrace(hub.tee(env.trace, root), root, run, s.clock, hub.hold(run));
  const agent = { id: "one", key: "lead", definition: "lead" };
  const first = gate();
  const second = gate();
  hub.started({ run, scope: root, agents: [], started: 1, what: "stretch" });
  beginControls(hub, trace, "stretch");
  try {
    const conversation = await seat.conversation(agent.id, seat.own);
    const loop = await seat.loop(conversation, { fresh: true }, seat.own, () => ({ run, what: "stretch", agent, scope: root }));
    const { runner, scripted } = await rigAgent(agent, [
      { pieces: [{ hold: first }, { text: "1" }] }, { pieces: [{ hold: second }, { text: "2" }] },
    ], { trace, clock: s.clock, loop });
    await runnerControls(trace, { runner, model: scripted.agentModel(),
      connection: { id: "local", label: "local", name: "local", choice: { user: root.user, connectionId: "local", model: null } } });
    const work = runner.start({ messages: [message("1")] });
    await s.trace.seen(r => r.event.kind === "call_started");
    const stop = { kind: "stopSession", key: agent.key, incarnation: "first" } as const;
    const stale = x.press("stale", stop);
    state.observed!.members = [{ ...state.member!, id: "retired" }];
    expect((await hub.command(stale.owner, stale.control, stop)).receipt.reason).toBe("stale");
    const old = x.press("old", stop);
    const pending = Promise.withResolvers<void>();
    const allow = Promise.withResolvers<void>();
    let checks = 0;
    state.before = async () => {
      if (++checks === 2) { pending.resolve(); await allow.promise; }
    };
    const command = hub.command(old.owner, old.control, stop);
    await pending.promise;
    first.open();
    expect((await work.done).status).toBe("done");
    const next = runner.start({ messages: [message("2")] });
    try {
      await s.trace.seen(r => r.event.kind === "call_started" && r.event.call === 2);
      allow.resolve();
      expect((await command).receipt.state).toBe("pending");
      expect((await hub.command(old.owner, old.control, stop)).receipt.state).toBe("pending");
      expect(runner.working).toBe(true);
      const fresh = x.press("new", stop);
      const result = await hub.command(fresh.owner, fresh.control, stop);
      expect(result.receipt.state).toBe("effective");
      expect((await next.done).status).toBe("stopped");
      expect(await hub.command(fresh.owner, fresh.control, stop)).toEqual(result);
      expect(scripted.requests).toHaveLength(2);
    } finally { allow.resolve(); second.open(); next.stop(); await next.done; }
  } finally {
    first.open(); second.open();
    await endControls(trace);
    hub.ended(run);
    await held.letGo();
    await seats.close();
    await x.h.close();
  }
});

test("losing a player pin during answer settlement rolls back the delivery, wait and receipt", async () => {
  const x = await mounted([]);
  const { env, scope, state } = x;
  const seats = new Seats(undefined, env.log, DEFAULT_SETTINGS.durable);
  seats.settingsOf = async () => DEFAULT_SETTINGS.durable;
  const hub = createLiveHub(env, true, () => seats, { agentModel: invalid }, () => false);
  const root = { user: scope.user, chat: scope.chat!, session: scope.session };
  const held = await seats.hold(root, seats.latest);
  const { seat } = held;
  const run = "speaker";
  const agent = { id: "one", definition: "lead" };
  const ask = { id: "q", rev: "r1", call: "c", at: env.clock.now(), text: "?", state: "open", run, agent } as const;
  const delivery = family("rph.test-mounted-answer");
  try {
    state.member = { id: "who", run, agent, kind: "lead", generation: "one", scope: root, incarnation: "first" };
    await seat.harness.commit(tx => putWait(tx, scope, {
      ask, record: { id: ask.id, rev: ask.rev, run, agent, what: "turn", scope: root, since: ask.at,
        reason: { on: "player", call: ask.call, question: ask.id } },
    }, null), seat.own);
    let verified = 0;
    let revoke = true;
    stockControls(hub)!.attach({
      async answer({ tx, current }) {
        expect(current()).toBe(true);
        (await tx.doc(delivery, run, null)).wrote = true;
        return { state: "effective", value: true, pin: () => !revoke || ++verified === 1 };
      },
    });
    const variant = { kind: "answer", run, agent: agent.id, question: ask.id, call: ask.call, text: "" } as const;
    const press = x.press("answer", variant);
    expect((await hub.command(press.owner, press.control, variant)).receipt.reason).toBe("forbidden");
    expect(verified).toBe(2);
    expect((await seat.harness.snapshot(delivery, run, seat.own))?.wrote).toBeUndefined();
    expect((await readWait(seat, scope, ask.id))?.ask).toEqual(ask);
    expect(await hub.receipt(press.owner, press.control.op)).toBeUndefined();
    revoke = false;
    const result = await hub.command(press.owner, press.control, variant);
    expect(result.value).toBe(true);
    expect(structuredClone(result)).toEqual(result);
    expect(await hub.command(press.owner, press.control, variant)).toEqual(result);
    expect((await readWait(seat, scope, ask.id))?.outcome).toBe("answered");
  } finally {
    await held.letGo();
    await seats.close();
    await x.h.close();
  }
});

test("a pending route never substitutes the default if the selected connection disappears", async () => {
  const r = rig();
  try {
    const a = await r.layer.api.save(USER, { name: "First", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, "fixture-one");
    await r.layer.api.setDefault(USER, a.id);
    const b = await r.layer.api.save(USER, { name: "Other", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, "fixture-two");
    const choice = { user: USER, connectionId: a.id, model: null };
    const source = routes(r.layer, { id: a.id, label: "First", name: "First", choice }, await r.layer.agentModel(choice), () => true);
    const ref = { id: "route", space: "book", kind: "command", rev: "1", digest: "ref" };
    const command = candidateOf({
      user: USER, chat: undefined, principal: "reader", host: "fixture", grant: ref, generation: "1", intent: ref,
      path: { space: ref.space, branch: "main", epoch: "e" },
    }, { op: "change", epoch: "e", expectedRev: "1", run: "job" },
    { kind: "runOn", agent: "one", run: "job", on: { connection: b.id, effort: "off" } });
    const on = await source.prepare(command, () => true);
    expect(on).toEqual({ connection: b.id, model: "claude-opus-4-6", effort: "off" });
    const { route } = source.resolve(on!)!;
    await r.layer.api.remove(USER, b.id);
    const answer = await route.streamFn(route.model, normalizeContext({ messages: [message("1")] }));
    expect((await answer.result()).stopReason).toBe("error");
    expect(await source.prepare(command, () => true)).toBeUndefined();
    expect(r.sent).toHaveLength(0);
  } finally { await r.done(); }
});

test("loss after a committed press returns uncertain and permits only the original receipt on reauthorization", async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }, { text: "1" }] }]);
  try {
    const { s, state, h, env } = x;
    const done = x.start();
    await s.trace.seen(r => r.event.kind === "call_started");
    const { run } = state.member!;
    const press = x.press("press", { kind: "pause", run });
    const authorize = env.owner!.authorize;
    let count = 0;
    env.owner!.authorize = async (c, phase) => {
      const allowed = await authorize(c, phase);
      if (phase === "admission" && ++count === 2) state.allowed = false;
      return allowed;
    };
    expect(await press.send()).toMatchObject({ value: null, receipt: { state: "uncertain" } });
    expect(await press.read()).toBeUndefined();
    state.allowed = true;
    expect((await press.read())?.state).toBe("effective");
    expect((await press.send()).value).toBe(true);
    expect((await x.press("drop", { kind: "letGo", run }).send()).value).toBe(true);
    held.open();
    await done;
    expect(state.leases).toBe(0);
    expect(await h.live.receipt!(press.owner, press.control.op)).toBeUndefined();
  } finally { held.open(); await x.h.close(); }
});
