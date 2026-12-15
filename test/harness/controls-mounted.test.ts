// Independent owner observations over the public factory and real Pi writer.
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { LEAD_FILE } from "../lead-file";
import type { ProducerPort } from "../../src/contract/producer";
import type { SpeechProducer } from "../../src/harness/stock-speech";
import { normalizeContext } from "@earendil-works/pi-ai";
import { expect, test, spyOn, onTestFinished } from "bun:test";
import type {
  AuthorityLease, AuthorityUse, Control, Environment, LiveCommand, LiveObservation, LiveSelection, OwnerCandidate,
  OwnerScope, PageRequest, StockTraceRecord, TrustedRunScope,
} from "../../src/contract";
import { PLAYER_SIGNAL } from "../../src/agents/say";
import { Team } from "../../src/agents/team";
import { EvidenceTransaction } from "../../src/evidence/transaction";
import { Seat } from "../../src/durable/seat";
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

async function mounted(answers: Answer[], enabled = true, speech = false) {
  const job = answers.length > 0;
  const s = await stage({ answers: [], durable: true,
    ...(speech && { shipped: { ".agents/lead.md": LEAD_FILE.replace("tools: [", 'speaks: ["@player"]\ntools: [say, ') } }),
    config: "calls:\n  retryWaitSeconds: 60\n" });
  await s.harness.close();
  const req = request("round", { lead: "lead" });
  const { user, chat } = req.scope;
  const session = "job-1";
  const turn = undefined;
  const ref = { space: "harbour", kind: "grant", id: "local", rev: "r1", digest: "first" };
  const scope: TrustedRunScope = {
    user, chat, session, turn, host: s.env.id, principal: "reader", generation: "one", grant: ref,
    path: { space: ref.space, branch: "main", epoch: "epoch", ...(job && { attempt: "first" }) },
  };
  const envTrace: StockTraceRecord[] = [];
  const first = scriptedModel(answers, { clock: s.clock, id: "one", provider: "primary" });
  const second = scriptedModel([reply], { clock: s.clock, id: "two", provider: "alternate" });
  const listed = rigModels([first, second]);
  const approvals = new Map<string, string>();
  const state = {
    allowed: true, active: new AbortController(), generation: "one", leases: 0, actors: 0, presses: 0,
    observed: undefined as LiveObservation | undefined, read: undefined as (() => Promise<string | undefined>) | undefined,
    member: undefined as LiveSelection | undefined, use: undefined as AuthorityUse | undefined, lost: false,
    expires: undefined as number | undefined, revoked: false, incarnation: "first", confirmed: true,
    before: undefined as (() => Promise<void>) | undefined,
  };
  const opened = Promise.withResolvers<Seat>();
  const reopened = Promise.withResolvers<Seat>();
  let firstOpen = true;
  let conversation: string | undefined;
  if (job) {
    const open = Seat.open.bind(Seat);
    const observer = spyOn(Seat, "open").mockImplementation(options => open({ ...options, onAgentConversation(info) {
      if (info.scope.session === session) conversation = String(info.conversation);
      options.onAgentConversation?.(info);
    } }).then(seat => {
      (firstOpen ? opened : reopened).resolve(seat);
      firstOpen = false;
      return seat;
    }));
    onTestFinished(() => { observer.mockRestore(); });
  }
  const basis = { scope: scope.path, sources: [], contracts: [], reads: [] };
  const destination = { ...ref, kind: "player", id: "asked" };
  const record = { kind: "evidence", action: "record", target: ref } as const;
  const work = (m: LiveSelection) => ({ assignment: "task", attempt: scope.path.attempt!, session, job: m.job,
    conversation, run: m.run });
  const context = new AsyncLocalStorage<AuthorityUse>();
  const admitted = new Set<string>();
  const producer: ProducerPort & { speech: SpeechProducer } = {
    capture: () => run => context.run(record, run),
    record: () => ({ session, role: "job", parts: [], withdrawn: [] }),
    async authorize(call) {
      if (call.name === "todo" && (!speech || call.from === "rph")) return { approvals: [], units: [] };
      if (!speech || call.name !== "say" || call.from !== "rph") return;
      admitted.add(call.op);
      return { approvals: [], units: [{ kind: "say", action: "say", target: destination, resolved: call.args }] };
    },
    recover: (op, index, run) => context.run({ kind: "recover", op, index }, run),
    refused: async () => false,
    speech: {
      select({ run, agent, call, op }) {
        const member = state.member;
        if (!member || member.run !== run || member.agent.id !== agent || call !== "question" || !admitted.has(op)) return;
        return { scope, member, scan: 50, what: "job", root: session, store: "book", checkpoint: "cut", work: work(member),
          basis, record: ref, destination, expires: state.expires, current: () => member === state.member && !state.lost,
          approve: material => !state.revoked && material.target === "@player" && material.content === digest("Q") && !material.attachments.length };
      },
    },
  };
  const lease = (use: AuthorityUse, producer = false): AuthorityLease => {
    const at = state.active;
    const generation = state.generation;
    const member = state.member;
    let released = false;
    state.leases++;
    return {
      scope: use.kind === "command" ? owner(use.op) : scope,
      root: session, store: "book", actor: job && member ? member.agent.id : "worker", checkpoint: "cut", agent: member?.agent, run: member?.run,
      origin: job && member ? work(member) : { root: ref }, basis, use,
      cursorKey: new Uint8Array(32).fill(8),
      limits: { rows: 10, bytes: job ? 65536 : 8192, scan: 50, preview: 10, chunk: 64, nodes: 64, depth: 5, documentBytes: 8192,
        pieces: 10, observers: 10, graph: 5, inputBytes: 8192, minCheckMs: 1, maxCheckMs: 10, retryMs: 5 },
      current: () => !released && !at.signal.aborted && generation === state.generation && (producer || state.allowed),
      release() { expect(released).toBe(false); released = true; state.leases--; },
      held: () => false, confirmed: (intent, receipt) => speech && state.confirmed && admitted.has(intent.op) && receipt.op === intent.op &&
        receipt.state === "committed" && digest(receipt.destinationRef) === digest(destination),
    };
  };
  const owner = (op: string): OwnerScope & TrustedRunScope => ({ ...scope, intent: { ...ref, kind: "intent", id: op } });
  const approved = (c: OwnerCandidate) => state.allowed && !state.lost && approvals.get(c.control.op) === c.argsDigest &&
    c.argsDigest === digest({ scope: c.scope, variant: c.variant, control: c.control });
  const env: Environment = {
    ...s.env,
    authority: {
      inventory: () => "ready",
      ...(job && { producer }),
      async acquire() {
        const active = context.getStore();
        if (active) return lease(active, true);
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
            ...(agent.job && { job: agent.job }), scope: { user, chat, session }, generation: scope.generation, incarnation: state.incarnation };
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
    evidence: { validate: async () => ({ status: "current" }), publish: invalid, resolve: job ? async () => ({ status: "resolved", sources: [] }) : invalid },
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
  async function start() {
    const job = await h.jobs!.start(req.scope, { agent: "lead", brief: "7" });
    if ("refused" in job) throw new Error(JSON.stringify(job));
    expect(job.scope).toEqual({ user, chat, session });
    await s.trace.seen(r => r.event.kind === "job" && ["done", "failed", "cancelled", "interrupted"].includes(r.event.job.state));
    return h.jobs!.get(user, job.id);
  }
  function press(op: string, variant: LiveCommand, attempt = scope.path.attempt, rev = ref.rev, other = h) {
    const member = state.member!;
    const kind = variant.kind === "answer" ? "player" : "agent" in variant ? "agent" : "turn" in variant ? "turn" : "target" in variant ? "job" : "key" in variant ? "session" : "run";
    const id = variant.kind === "answer" ? variant.question : "agent" in variant ? variant.agent : "turn" in variant ? variant.turn! : "key" in variant ? variant.key : member.run;
    const control: Control = { op, run: member.run, epoch: scope.path.epoch, expectedRev: rev, sessionIncarnation: member.incarnation,
      ...(attempt && { attempt }) };
    approvals.set(op, candidateOf(owner(op), control, variant).argsDigest);
    const use: AuthorityUse = { kind: "command", action: variant.kind, op, target: { ...ref, kind, id, rev } };
    state.use = use;
    state.observed = { run: member.run, turn, epoch: scope.path.epoch, rev, generation: scope.generation,
      sessionIncarnation: member.incarnation, members: [member], target: id, ...(attempt && { attempt }) };
    return {
      send: () => other.live.command!(owner(op), control, variant),
      read: (other = h) => { state.use = use; return other.live.receipt!(owner(op), op); },
      control, owner: owner(op),
    };
  }
  function waits(signal?: AbortSignal, other = h) {
    const { branch } = scope.path;
    state.use = { kind: "summary", target: { ...ref, kind: "waits", id: branch, rev: scope.generation,
      digest: digest(["waits", branch, scope.generation, null, null]) } };
    return other.live.waitRecords!(scope, { signal });
  }
  return { s, h, env, state, start, press, open, opened, reopened, waits, envTrace, first, second, scope };
}

test("a mounted owner's exact retry uses the newly approved stream once and the receipt survives reopen", async () => {
  const x = await mounted([{ pieces: [], end: "cut" }]);
  const { h, s, state } = x;
  x.scope.path.attempt = "assignment";
  try {
    const done = x.start();
    await Promise.race([s.trace.seen(r => r.event.kind === "call_failed"), done.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
    await s.clock.idle();
    const { agent, run } = state.member!;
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
    const stale = x.press("stale", { kind: "retry", run, agent: agent.id }, digest(["stale", attempt]));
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

test("the stock job speaker commits the approved player delivery on the enrolled seat", async () => {
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q" } }] }, reply], true, true);
  try {
    const job = await x.start();
    expect(x.s.trace.of("spoke").map(t => t.event)).toEqual([{ kind: "spoke", callId: "question", text: "Q",
      to: "@player", urgent: false, wake: false, wait: false }]);
    expect(x.s.trace.of("tool_ended")).toMatchObject([{ event: { clean: true } }]);
    expect(job?.state).toBe("done");
  } finally { await x.h.close(); }
});

test("losing the speaker after finish rolls back its receipt and question", async () => {
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q", wait: true } }] }, reply], true, true);
  const finish = EvidenceTransaction.prototype.finish;
  const revoke = spyOn(EvidenceTransaction.prototype, "finish").mockImplementation(async function (this: EvidenceTransaction, ...args) {
    const receipt = await finish.apply(this, args);
    x.state.lost = true;
    return receipt;
  });
  const reads = spyOn(EvidenceTransaction.prototype, "recoveryReceipt");
  try {
    await x.start();
    expect(x.state.lost).toBe(true);
    x.state.lost = false;
    expect((await x.waits()).items).toHaveLength(0);
    expect(x.s.trace.of("spoke")).toHaveLength(0);
    const receipts = await Promise.all(reads.mock.results.map(r => r.value as ReturnType<EvidenceTransaction["recoveryReceipt"]>));
    expect(receipts.length).toBeGreaterThan(1);
    expect(receipts.every(r => r.state === "pending")).toBe(true);
  } finally { revoke.mockRestore(); reads.mockRestore(); await x.h.close(); }
});

for (const disposition of ["live", "reopen", "cancel", "lost-reply", "opening", "repark", "revoked", "changed-right",
  "stale-actor", "unconfirmed", "wrong-signal", "unbacked", "expiry"] as const)
test(`the stock job speaker settles the original player question on ${disposition}`, async () => {
  const follow: Answer[] = disposition === "repark" ? [{ pieces: [{ call: "todo", id: "other", args: { items: [] } }] }] : [];
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q", wait: true } }] }, ...follow, reply], true, true);
  const { h, s, state, scope } = x;
  let reopened: typeof h | undefined;
  if (disposition === "expiry") state.expires = s.clock.now() + 500;
  const opening = Promise.withResolvers<import("@earendil-works/pi-durable").TaskId>();
  const interrupted = disposition === "opening" || disposition === "repark";
  const finish = spyOn(EvidenceTransaction.prototype, "finish");
  const replay = spyOn(EvidenceTransaction.prototype, "replayReceipt");
  onTestFinished(() => { finish.mockRestore(); replay.mockRestore(); });
  if (interrupted) {
    const player = Team.prototype.player;
    const cut = spyOn(Team.prototype, "player").mockImplementation(async function (this: Team, ctx) {
      const caller = await player.call(this, ctx);
      if (!caller) return;
      cut.mockRestore();
      const project = caller.projected;
      caller.projected = async task => {
        await project?.(task);
        opening.resolve(task);
        if (!ctx.signal.aborted) await new Promise<void>(resolve => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
      };
      return caller;
    });
    onTestFinished(() => cut.mockRestore());
  }
  try {
    const done = x.start();
    await Promise.race([s.trace.seen(r => r.event.kind === "spoke"), done.then(job => { throw Error(JSON.stringify(job)); })]);
    const seat = await x.opened.promise;
    const [wait] = (await x.waits()).items;
    expect(wait).toMatchObject({ reason: { on: "player", call: "question" }, work: { assignment: "task" } });
    const asleep = Promise.withResolvers<import("@earendil-works/pi-durable").TaskId>();
    const parked = (graph: import("@earendil-works/pi-durable").TaskGraph) => {
      const task = Object.values(graph.tasks).find(t => t.kind === "pi.tool" &&
        t.state.status === "sleeping" && t.state.signals?.some(signal => signal.key === wait!.id));
      if (task) asleep.resolve(task.id);
    };
    async function sleeping(seat: Seat) {
      const observe = await seat.harness.observeTaskGraph({
        advance(value) { if (value.kind === "value") parked(value.value); },
        end() {},
      }, seat.own);
      parked(observe.value);
      try { return await Promise.race([asleep.promise, done.then(() => { throw Error("ended"); })]); }
      finally { observe.detach(); }
    }
    const task = interrupted ? await opening.promise : await sleeping(seat);
    if (interrupted) {
      const current = await seat.harness.commit(tx => tx.task(task), seat.own);
      expect(current?.state.checkpoint).toMatchObject({ phase: "execute" });
      expect(current?.state.checkpoint).not.toHaveProperty("checkpoint");
    }
    const { agent, run } = state.member!;
    const command = { kind: "answer", run, agent: agent.id, call: "question", question: wait!.id, text: "" } as const;
    if (disposition === "expiry" || disposition === "wrong-signal" || disposition === "unbacked") {
      if (disposition === "expiry") s.clock.advance(500);
      else await seat.harness.signal(task, PLAYER_SIGNAL, wait!.id, {
        id: wait!.id, rev: disposition === "unbacked" ? wait!.rev : "wrong",
      }, seat.own);
      await done;
      expect(x.envTrace.filter(r => r.event.kind === "player_answered")).toHaveLength(0);
      expect((await x.waits()).items[0]?.ended).toBeDefined();
      expect((await x.press("stale", command, scope.path.attempt, wait!.rev).send()).receipt.state).toBe("refused");
      expect(s.trace.of("spoke")).toHaveLength(1);
      return;
    }
    if (disposition === "live") {
      await seat.harness.signal(task, PLAYER_SIGNAL, "other", { id: wait!.id, rev: wait!.rev }, seat.own);
      expect((await seat.harness.commit(tx => tx.task(task), seat.own))?.state.status).toBe("sleeping");
      expect((await x.press("yes", { ...command, text: "result" }, scope.path.attempt, wait!.rev).send()).receipt.state).toBe("effective");
      await done;
      expect(x.envTrace.filter(r => r.event.kind === "player_answered").map(r => r.event))
        .toEqual([{ kind: "player_answered", call: "question", text: "result" }]);
      expect(s.trace.of("tool_ended")).toMatchObject([{ event: { clean: true } }]);
      return;
    }
    if (disposition === "cancel") {
      await h.jobs!.cancel(scope.user, run);
      await done;
      expect((await x.waits()).items[0]?.ended).toBeDefined();
      expect((await x.press("late", command, scope.path.attempt, wait!.rev).send()).receipt.state).toBe("refused");
      return;
    }
    await h.close();
    reopened = x.open();
    if (disposition === "repark") {
      expect((await reopened.jobs!.get(scope.user, run))?.state).toBe("running");
      expect(await sleeping(await x.reopened.promise)).toBe(task);
      expect(s.trace.of("spoke")).toHaveLength(1);
    }
    const press = (op: string) => x.press(op, command, scope.path.attempt, wait!.rev, reopened);
    state.lost = true;
    expect((await press("lost").send()).receipt.state).toBe("refused");
    state.lost = false;
    const replaced = press("replaced");
    state.observed!.members = [{ ...state.member!, incarnation: "second" }];
    expect((await replaced.send()).receipt.state).toBe("refused");
    expect((await x.press("stale", command, scope.path.attempt, "old", reopened).send()).receipt.state).toBe("refused");
    const original = press("original");
    if (disposition === "lost-reply") {
      const authorize = x.env.owner!.authorize;
      let reads = 0;
      x.env.owner!.authorize = async (candidate, phase) => {
        const ok = await authorize(candidate, phase);
        if (phase === "admission" && ++reads === 2) state.allowed = false;
        return ok;
      };
      expect((await original.send()).receipt.state).toBe("uncertain");
      expect(await original.read(reopened)).toBeUndefined();
      state.allowed = true;
      expect((await original.read(reopened))?.state).toBe("effective");
    } else expect((await original.send()).receipt.state).toBe("effective");
    expect((await original.send()).receipt.state).toBe("effective");
    expect((await press("duplicate").send()).receipt.state).toBe("refused");
    state.revoked = disposition === "revoked";
    if (disposition === "changed-right") {
      const file = join(s.dir, "files", "defaults", ".agents", "lead.md");
      await Bun.write(file, (await Bun.file(file).text()).replace('speaks: ["@player"]', "speaks: []"));
    }
    if (disposition === "stale-actor") state.incarnation = "second";
    if (disposition === "unconfirmed") state.confirmed = false;
    const denied = state.revoked || disposition === "changed-right" || disposition === "stale-actor" || !state.confirmed;
    if (disposition !== "repark") expect((await reopened.jobs!.get(scope.user, run))?.state).toBe("running");
    await s.trace.seen(r => r.event.kind === "job" && ["done", "failed", "interrupted"].includes(r.event.job.state));
    expect((await reopened.jobs!.get(scope.user, run))?.state).toBe("done");
    expect(x.envTrace.filter(r => r.event.kind === "player_answered").map(r => r.event))
      .toEqual(denied ? [] : [{ kind: "player_answered", call: "question", text: "" }]);
    const calls = disposition === "repark" ? ["question", "other"] : ["question"];
    expect(s.trace.of("tool_started").map(t => t.event.callId)).toEqual(calls);
    expect(s.trace.of("tool_ended").map(t => [t.event.callId, t.event.clean])).toEqual(calls.map(id => [id, !denied]));
    expect(x.first.requests).toHaveLength(calls.length + 1);
    expect(s.trace.of("spoke")).toHaveLength(1);
    expect(finish).toHaveBeenCalledTimes(1);
    if (!denied) {
      const receipt = await finish.mock.results[0]!.value;
      // Each continuation verifies the receipt, then the final producer result verifies it again.
      expect(replay).toHaveBeenCalledTimes(disposition === "repark" ? 3 : 2);
      for (const result of replay.mock.results) expect(await result.value).toEqual(receipt);
    }
    const ended = (await x.waits(undefined, reopened)).items;
    expect(ended).toHaveLength(1);
    expect(ended[0]?.ended).toBeDefined();
  } finally { await h.close(); await reopened?.close(); }
});
