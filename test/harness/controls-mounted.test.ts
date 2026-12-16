// Independent owner observations over the public factory and real Pi writer.
import { join } from "node:path";
import { LEAD_FILE } from "../lead-file";
import type { SpeechProducer } from "rp-harness/contract";
import { AsyncLocalStorage } from "node:async_hooks";
import { normalizeContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, spyOn, test } from "bun:test";
import type {
  AgentRef, ApprovalAsk, ApprovalSettled, ApprovalTarget, AuthorityLease, AuthorityUse, Control, Environment, JobView, LiveCommand, LiveObservation, LiveSelection, OwnerCandidate,
  OwnerScope, PageRequest, ProducerJob, ProducerJobStart, StockTraceRecord, TrustedRunScope,
} from "../../src/contract";
import { PLAYER_SIGNAL } from "../../src/agents/say";
import { Team } from "../../src/agents/team";
import { EvidenceTransaction } from "../../src/evidence/transaction";
import { Seat } from "../../src/durable/seat";
import { jobSpentKey, type JobSpent } from "../../src/jobs/run";
import { readUse } from "../../src/harness/stock-reads";
import type { UsageBook } from "../../src/harness/usage";
import { TraceRecorder } from "../../src/durable/trace";
import { Activity } from "../../src/durable/activity";
import { Seats } from "../../src/durable/seats";
import { beginControls, createLiveHub, endControls, publicControls, runnerControls, stockControls } from "../../src/harness/stock-controls";
import { createStockEvidence } from "../../src/harness/stock-evidence";
import { stockProducer } from "../../src/harness/stock-producer";
import { RunTrace } from "../../src/loop/trace";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { routes } from "../../src/harness/controls/routes";
import { rig, USER } from "../model/support";
import { rigAgent, user as message } from "../loop/support";
import { createHarness } from "../../src/harness";
import { putWait, readWait } from "../../src/harness/controls/waits";
import { candidateOf, digest, family } from "../../src/harness/controls/identity";
import { gate, rigModels, scriptedModel, type Answer } from "../../src/testing/rig";
import { request, said, stage } from "./support";

const invalid = async (): Promise<never> => { throw new Error("unexpected"); };
const reply: Answer = { pieces: [{ text: "<reply>7</reply>" }] };

test("a local lead asks the player and accepts an answer from the owner", async () => {
  const s = await stage({ durable: true,
    shipped: { ".agents/lead.md": LEAD_FILE.replace("tools: [", 'speaks: ["@player"]\ntools: [say, ') },
    answers: [{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q", wait: true } }] }, reply] });
  const req = request("round", { lead: "lead" });
  const done = s.turn(req);
  await Promise.race([s.trace.seen(r => r.event.kind === "spoke"), done.then(r => { throw Error(JSON.stringify(r.outcome)); })]);
  await s.clock.idle();
  const live = s.harness.live;
  for (let i = 0; i < 100 && !live.running(req.scope.user)[0]?.asking?.length; i++) await Bun.sleep(2);
  const { run, asking } = live.running(req.scope.user)[0]!;
  const ask = asking![0]!;
  expect(await live.answer!("other", run, ask.agent.id, ask.call, "9")).toBe(false);
  expect(await live.answer!(req.scope.user, run, ask.agent.id, ask.call, "7")).toBe(true);
  expect((await done).outcome.status).toBe("released");
});

async function mounted(answers: Answer[], enabled = true, confirm = false, files?: Record<string, string>, speech = false) {
  const questions: ApprovalAsk[] = [];
  const settlements: ApprovalSettled[] = [];
  const writes: string[] = [];
  const approvedCalls: string[] = [];
  const s = await stage({ answers: [], durable: true, files,
    ...(speech && { shipped: { ".agents/lead.md": LEAD_FILE.replace("tools: [", 'speaks: ["@player"]\ntools: [say, ') } }),
    ...(confirm && {
    files: { ...files, ".agents/lead/tools.yml": 'tools:\n  ledger_open: "held"\n' },
    tools: { ledger_open: { tier: "write", lane: "engine", description: "ledger_open",
      run: async () => { writes.push("7"); return said("7"); } } },
  }), config: "calls:\n  retryWaitSeconds: 60\n" });
  await s.harness.close();
  const req = request("round", { lead: "lead" });
  const { user, chat } = req.scope;
  let selected: Assignment | undefined;
  const turn = undefined;
  const ref = { space: "harbour", kind: "grant", id: "local", rev: "r1", digest: "first" };
  const scope: TrustedRunScope = {
    user, chat, session: req.scope.session, turn, host: s.env.id, principal: "reader", generation: "one", grant: ref,
    path: { space: ref.space, branch: "main", epoch: "epoch", attempt: "assignment" },
  };
  const envTrace: StockTraceRecord[] = [];
  const first = scriptedModel(answers, { clock: s.clock, id: "one", provider: "primary" });
  const second = scriptedModel([reply], { clock: s.clock, id: "two", provider: "alternate" });
  const listed = rigModels([first, second]);
  const approvals = new Map<string, string>();
  const state = {
    stretch: undefined as string | undefined,
    assigned: 0, unassigned: 0, withdrawn: new Set<string>(),
    assigning: undefined as ((request: string) => Promise<void>) | undefined,
    chatless: false, unbound: false, withdraw: false, replacement: false, substituted: false, lostOpening: false, released: 0,
    history: undefined as string | undefined, account: user, unavailable: false, allowed: true, commandActor: undefined as string | undefined, active: new AbortController(), generation: "one", leases: 0, actors: 0, presses: 0,
    observed: undefined as LiveObservation | undefined, read: undefined as (() => Promise<string | undefined>) | undefined,
    member: undefined as LiveSelection | undefined, use: undefined as AuthorityUse | undefined, lost: false,
    expires: undefined as number | undefined, revoked: false, incarnation: "first", confirmed: true, confirmations: 0,
    before: undefined as (() => Promise<void>) | undefined,
    verify: undefined as (() => boolean) | undefined,
  };
  const producing = new AsyncLocalStorage<AuthorityUse>();
  const openings: ProducerJob[] = [];
  const stretch = { kind: "evidence", action: "record", target: ref } as const;
  const initial = { agent: "lead", brief: "7" };
  function grant(run: string, inputDigest: string) {
    return { kind: "evidence", action: "record", target: {
      ...ref, kind: "job", id: run, rev: run, digest: inputDigest,
    } } as const;
  }
  type Assignment = { scope: TrustedRunScope; agent: AgentRef & { job: string }; request: string;
    record: ReturnType<typeof grant>; conversation?: string };
  const issuing = new AsyncLocalStorage<{ request: string; requestDigest: string; inputDigest: string; claimed: boolean }>();
  const assigned = new AsyncLocalStorage<Assignment>();
  const retained = new Map<string, Assignment>();
  const roots = new Map<string, string | undefined>([[req.scope.session, chat]]);
  const observed = new Set<string>();
  const issue = <T>(run: () => Promise<T>, input: object = initial, source: object = req.scope,
    request: string = crypto.randomUUID()) => issuing.run({
      request, requestDigest: digest([source, input]), inputDigest: digest(input), claimed: false,
    }, run);
  function restore<T>(job: string, run: () => Promise<T>, input: object = initial) {
    const original = retained.get(job);
    if (!original || state.withdrawn.has(original.request)) throw new Error("forbidden");
    return assigned.run({ ...original, record: grant(job, digest(input)), conversation: undefined }, run);
  }
  const opened = Promise.withResolvers<Seat>();
  const reopened = Promise.withResolvers<Seat>();
  if (speech) {
    const open = Seat.open.bind(Seat);
    let firstOpen = true;
    const observer = spyOn(Seat, "open").mockImplementation(options => open(options).then(seat => {
      (firstOpen ? opened : reopened).resolve(seat);
      firstOpen = false;
      return seat;
    }));
    onTestFinished(() => observer.mockRestore());
  }
  const destination = { ...ref, kind: "player", id: "asked" };
  const admitted = new Set<string>();
  const basis = { scope: scope.path, sources: [], contracts: [], reads: [] };
  const speaker: SpeechProducer = {
    select({ run, agent, call, op }) {
      const member = state.member;
      if (!selected || selected.agent.job !== run || !member || member.run !== run || member.agent.id !== agent || call !== "question" || !admitted.has(op)) return;
      const { scope: { session }, conversation, record } = selected;
      return { scope, member, scan: 50, what: "job", root: session, store: "book", checkpoint: "cut",
        work: { assignment: "task", attempt: scope.path.attempt!, session, job: member.job, conversation, run },
        basis, record: record.target, destination, expires: state.expires, current: () => member === state.member && !state.lost,
        approve: material => !state.revoked && material.target === "@player" && material.content === digest("Q") && !material.attachments.length };
    },
  };
  const lease = (use: AuthorityUse, producer = false): AuthorityLease => {
    const at = state.active;
    const generation = state.generation;
    const assignedJob = producer ? assigned.getStore() : selected;
    const lead = assignedJob?.agent;
    const member = producer && lead ? { agent: lead, run: lead.job } : state.member;
    const issued = assignedJob?.scope ?? scope;
    const { session } = issued;
    let released = false;
    state.leases++;
    return {
      scope: use.kind === "command" ? owner(use.op) : state.history ? { ...issued, generation } : issued,
      root: session, store: "book", actor: (!producer && state.commandActor) || member?.agent.id || lead?.id || scope.principal, checkpoint: "cut", agent: member?.agent, run: member?.run ?? state.history,
      origin: { assignment: speech ? "task" : assignedJob?.request ?? "work", attempt: "assignment", run: member?.run ?? lead?.job, session,
        job: member?.agent.job ?? (!member && use.kind === "command" && use.action === "cancelJob" ? lead?.job : undefined),
        conversation: !member || member.agent.job ? assignedJob?.conversation : state.stretch }, basis, use,
      cursorKey: new Uint8Array(32).fill(8),
      limits: { rows: 10, bytes: speech ? 65536 : 8192, scan: 50, preview: 10, chunk: 64, nodes: 64, depth: 5, documentBytes: 8192,
        pieces: 10, observers: 10, graph: 5, inputBytes: 8192, minCheckMs: 1, maxCheckMs: 10, retryMs: 5 },
      current: () => !released && !at.signal.aborted && generation === state.generation && (producer || state.allowed),
      release() { expect(released).toBe(false); released = true; state.leases--; },
      held: () => false,
      confirmed(intent, receipt) {
        state.confirmations++;
        return speech && state.confirmed && admitted.has(intent.op) && receipt.op === intent.op &&
          receipt.state === "committed" && digest(receipt.destinationRef) === digest(destination);
      },
    };
  };
  const owner = (op: string): OwnerScope & TrustedRunScope => ({ ...scope, intent: { ...ref, kind: "intent", id: op } });
  const approved = (c: OwnerCandidate) => state.allowed && !state.lost && approvals.get(c.control.op) === c.argsDigest &&
    c.argsDigest === digest({ scope: c.scope, variant: c.variant, control: c.control });
  const ended: JobView[] = [];
  let completion = gate();
  async function finished(match: (job: JobView) => boolean) {
    while (!ended.some(match)) await completion.opened;
  }
  const env: Environment = {
    ...s.env,
    events: { ...s.env.events, async job(at, job) {
      if (job.ended !== undefined) {
        ended.push(job);
        completion.open();
        completion = gate();
      }
      await s.env.events.job?.(at, job);
    } },
    authority: {
      inventory: at => !state.allowed || state.active.signal.aborted || at.host !== scope.host || at.user !== state.account ||
        at.principal !== scope.principal || digest(at.grant) !== digest(ref) ? "forbidden" :
        at.generation !== state.generation ? "stale" : state.unavailable ? "unavailable" : "ready",
      producer: {
        ...(speech && { speech: speaker }),
        ...(enabled && {
          async assignJob(input: ProducerJobStart, signal: AbortSignal) {
            const permit = issuing.getStore();
            if (!permit || permit.claimed || input.requestDigest !== permit.requestDigest || roots.has(input.session)) return;
            permit.claimed = true;
            await state.assigning?.(permit.request);
            const issued: TrustedRunScope = state.chatless
              ? { ...scope, session: input.session, chat: undefined, turn: undefined }
              : { ...scope, session: input.session };
            roots.set(input.session, issued.chat);
            let released = false;
            state.assigned++;
            return {
              current: () => !released && !signal.aborted && !state.withdrawn.has(permit.request),
              async enter(agent: AgentRef, bind: () => Promise<void>) {
                if (agent.job !== input.run || agent.definition !== initial.agent) throw new Error("forbidden");
                const original = { agent: { ...agent, job: input.run }, scope: issued, request: permit.request,
                  record: grant(input.run, permit.inputDigest) };
                return state.unbound ? bind() : assigned.run(original, bind);
              },
              release() {
                expect(released).toBe(false);
                released = true;
                state.unassigned++;
                if (!retained.has(input.run)) roots.delete(input.session);
              },
            };
          },
          async job(input: ProducerJob, signal: AbortSignal) {
            const original = assigned.getStore();
            if (!original || digest(input.agent) !== digest(original.agent) || input.run !== original.agent.job ||
              digest(input.scope) !== digest(original.scope)) return;
            openings.push(input);
            let released = false;
            return {
              current: () => !released && !signal.aborted && !state.withdraw,
              async enter(register: () => Promise<void>) {
                const placed = { ...original, conversation: state.substituted ? "other" : String(input.conversation) };
                await assigned.run(placed, () => producing.run(placed.record, register));
                if (state.lostOpening) throw new Error("lost");
                retained.set(input.run, placed);
                selected = placed;
                scope.session = placed.scope.session;
              },
              release() { expect(released).toBe(false); released = true; state.released++; },
            };
          },
        }),
        capture() {
          const bound = producing.getStore() ?? (state.stretch ? stretch : undefined);
          const original = assigned.getStore();
          if (!bound) return;
          return run => original ? assigned.run(original, () => producing.run(bound, run)) : producing.run(bound, run);
        },
        record: () => producing.getStore() ? { session: assigned.getStore()?.scope.session ?? scope.session,
          role: state.member?.kind === "stretch" ? "stretch" : "job", parts: [], withdrawn: [] } : undefined,
        async authorize(call) {
          if (!producing.getStore()) return;
          if (call.name === "todo" && (!speech || call.from === "rph")) return { approvals: [], units: [] };
          if (speech && call.name === "say" && call.from === "rph") {
            admitted.add(call.op);
            return { approvals: [], units: [{ kind: "say", action: "say", target: destination, resolved: call.args }] };
          }
          const target = questions[0]?.target;
          if (target && call.name === "ledger_open" && call.permission?.answer?.go === true && digest(call.args) === target.argsDigest) {
            approvedCalls.push(target.id);
            // No separate authority to execute a write in this fixture.
            return undefined;
          }
        },
        recover: (op, index, run) => producing.run({ kind: "recover", op, index }, run),
      },
      async acquire() {
        const producer = producing.getStore();
        if (producer) {
          const held = lease(producer, true);
          return state.replacement ? { ...held, checkpoint: "replacement" } : held;
        }
        const original = assigned.getStore();
        if (original && env.owner?.live) return lease(original.record, true);
        if (state.use && state.allowed) return lease(state.use);
      },
      seat(owner) {
        if (owner.user !== user || !roots.has(owner.session) || roots.get(owner.session) !== owner.chat) return;
        observed.add(owner.session);
        return { check: () => roots.has(owner.session) ? "owned" : "unknown", interrupted: () => false };
      },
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
          const original = assigned.getStore();
          if (agent.job && (!original || digest(agent) !== digest(original.agent) || run !== original.agent.job)) return;
          const session = original?.scope.session ?? scope.session;
          const member: LiveSelection = { id: "lead", run, agent, kind: agent.job ? "job" : "stretch",
            ...(agent.job && { job: agent.job }), scope: { user, chat, session }, generation: scope.generation, incarnation: state.incarnation };
          state.member = member;
          return {
            member, lease: lease(original?.record ?? stretch, true),
            observe(read) {
              state.actors++;
              state.read = read;
              return () => { state.actors--; state.read = undefined; };
            },
            approved: candidate => approved(candidate) && (state.verify?.() ?? true),
          };
        },
      } : undefined,
    },
    trace: { event: r => s.trace.event(r), delta: d => s.trace.delta(d), flush: () => s.trace.flush(),
      record(r) {
        if (r.agent?.job && (assigned.getStore()?.agent.job !== r.run || !producing.getStore())) throw Error("forbidden");
        envTrace.push(r);
      }, stream() {} },
    approvals: {
      permission: async () => confirm ? "confirm" : "auto",
      asked: async (_, ask) => { questions.push(ask); return undefined; },
      settled: async (_, _id, how) => { settlements.push(how); },
    },
    evidence: { validate: async () => ({ status: "current" }), publish: invalid, resolve: async () => ({ status: "resolved", sources: [] }) },
    work: { authorize: invalid, resolveRecipient: invalid, checkBasis: invalid, record: invalid },
    contracts: { connect() {}, registry: invalid, prepare: invalid, decision: invalid, finish: invalid },
  };
  const open = () => createHarness(env, {
    models: {
      models: () => listed,
      async agentModel(choice) {
        return choice.connectionId === "alternate" ? second.agentModel("high") : first.agentModel();
      },
    },
  });
  const h = open();
  async function launch() {
    const job = await issue(() => h.jobs!.start(req.scope, { agent: "lead", brief: "7" }));
    if ("refused" in job) throw new Error(JSON.stringify(job));
    expect(job.scope).toEqual({ user, chat, session: retained.get(job.id)!.scope.session });
    return job;
  }
  async function start() {
    const job = await launch();
    await finished(view => view.id === job.id && ["done", "failed", "cancelled", "interrupted"].includes(view.state));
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
  function jobPress(op: string, variant: Extract<LiveCommand, { kind: "answerJob" | "cancelJob" | "pauseJob" | "letGoJob" }>) {
    const { target } = variant;
    const { run, rev, job } = target;
    const control: Control = { op, expectedRev: rev, epoch: scope.path.epoch, attempt: scope.path.attempt, ...(run && { run }) };
    approvals.set(op, candidateOf(owner(op), control, variant).argsDigest);
    const use: AuthorityUse = { kind: "command", op, action: variant.kind, target: { ...ref, kind: "job", rev, id: job } };
    const head = { epoch: control.epoch, attempt: control.attempt, run: run ?? undefined, rev, generation: scope.generation, members: state.member ? [state.member] : [],
      target: job, job: target };
    return (other = h) => {
      state.use = use;
      state.observed = head;
      return other.live.command!(owner(op), control, variant);
    };
  }
  function approve(op: string, target: ApprovalTarget, go = false) {
    const member = state.member!;
    const { run, rev, id } = target;
    const control: Control = { op, run, expectedRev: rev, epoch: scope.path.epoch, attempt: scope.path.attempt };
    const answer = go ? { go: true } as const : { go: false } as const;
    approvals.set(op, candidateOf(owner(op), control, { kind: "approval", target, answer }).argsDigest);
    state.use = { kind: "command", op, action: "approval", target: { ...ref, kind: "approval", rev, id } };
    state.observed = { run, rev, epoch: scope.path.epoch, generation: scope.generation, members: [member],
      attempt: scope.path.attempt, target: id, approval: target };
    return () => h.approvals.decide!(owner(op), control, target, answer);
  }
  function waits(signal?: AbortSignal, other = h) {
    const { branch } = scope.path;
    state.use = { kind: "summary", target: { ...ref, kind: "waits", id: branch, rev: scope.generation,
      digest: digest(["waits", branch, scope.generation, null, null]) } };
    return other.live.waitRecords!(scope, { signal });
  }
  return { s, h, env, state, owner, start, finished, launch, issue, restore, retained, roots, observed, openings, press, jobPress, approve, questions, settlements, approvedCalls, writes, open, opened, reopened, destination, waits, envTrace, first, second, scope };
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
  const { h, env, scope, state, open, s, jobPress, issue, restore, envTrace } = await mounted([]);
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
    const job = await issue(() => h.jobs!.start({ user, chat }, { agent: "lead", brief: "7" }), undefined, { user, chat });
    if ("refused" in job) throw new Error(JSON.stringify(job));
    await s.clock.idle();
    expect((await h.jobs!.get(user, job.id))?.state).toBe("queued");
    expect(snapshot().state).toBe("busy");
    const closed = h.close();
    expect(snapshot().state).toBe("unknown");
    await closed;
    current = open();
    await restore(job.id, () => current.jobs!.switches(user));
    const recovered = await current.jobs!.get(user, job.id);
    expect(recovered?.state).toBe("queued");
    expect(recovered?.target?.run).toBeNull();
    expect(recovered?.target?.rev).not.toBe(job.target?.rev);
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
    const stale = jobPress("original", { kind: "cancelJob", target: job.target! });
    expect((await stale(current)).receipt.state).toBe("refused");
    expect(snapshot().state).toBe("busy");
    const cancelling = jobPress("recovered", { kind: "cancelJob", target: recovered!.target! })(current);
    await Promise.race([Promise.all([writing.opened, telling.opened]), cancelling.then(r => { throw new Error(r.receipt.state); })]);
    state.unavailable = true;
    expect(snapshot()).toEqual({ state: "unknown", reason: "unavailable" });
    state.unavailable = false;
    state.account = "second-reader";
    expect(snapshot().state).toBe("unknown");
    expect(current.activity!({ ...scope, user: state.account }).state).toBe("idle");
    state.account = user;
    expect(snapshot()).toMatchObject({ state: "busy", pendingWrites: expect.any(Number) });
    const writingNow = snapshot();
    if (writingNow.state === "busy") expect(writingNow.pendingWrites).toBeGreaterThan(0);
    persist.open();
    expect(await cancelling).toMatchObject({ receipt: { state: "effective" }, value: { state: "cancelled" } });
    expect((await current.jobs!.get(user, job.id))?.state).toBe("cancelled");
    expect(envTrace).toEqual([]);
    expect(s.trace.records.filter(record => record.run === job.id)).toEqual([]);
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
    find.open(); persist.open(); told.open();
    await current.close();
  }
});

test("a standing job that never acquired a seat counts in the queue and releases on cancellation", async () => {
  const files = { ".agents/lead.md": "---\nname: lead\nmodel: default\nstanding: true\n---\n" };
  // Direct cancellation is still supported by an unpaired host.
  const plain = await stage({ answers: [], durable: true, files });
  const { user, chat } = request("round").scope;
  await plain.harness.jobs!.setSwitches(user, { held: true });
  const queued = await plain.harness.jobs!.start({ user, chat }, { agent: "lead", brief: "1" });
  if ("refused" in queued) throw new Error(JSON.stringify(queued));
  expect(queued.key).toBe("lead");
  expect((await plain.harness.jobs!.cancel(user, queued.id))?.state).toBe("cancelled");
  await plain.harness.close();

  const { h, scope, s, env } = await mounted([], true, false, files);
  const trace = observeTrace();
  try {
    env.events.job = undefined;
    await h.jobs!.setSwitches(scope.user, { held: true });
    const turn = request("round").scope;
    const queuedWrite = gate();
    const keep = env.store.jobs.set.bind(env.store.jobs);
    env.store.jobs.set = async (at, job) => {
      await keep(at, job);
      if (job.state === "queued") queuedWrite.open();
    };
    const job = await h.jobs!.owe(turn, { agent: "lead", brief: "1" });
    if ("refused" in job) throw new Error(JSON.stringify(job));
    expect(job.key).toBe("lead");
    // Isolate the unseated trace from the job and usage writes.
    await queuedWrite.opened;
    await (h.usage as UsageBook).settled();
    await trace.drain();
    await s.clock.idle();
    expect(h.activity!(scope)).toMatchObject({ state: "busy", uncheckpointed: 1, pendingWrites: 1 });
    // A standing piece has no Pi task to enroll for cancelJob. Losing
    // its turn cancels it through the host's normal off-path transition.
    expect(job.target).toBeUndefined();
    await expect(h.jobs!.cancel(scope.user, job.id)).rejects.toThrow("forbidden");
    const settled = gate();
    const original = env.events.settled;
    env.events.settled = async at => { await original?.(at); if (at.turn === turn.turn) settled.open(); };
    await h.turnLeft(turn);
    await settled.opened;
    expect((await h.jobs!.get(scope.user, job.id))?.state).toBe("off-path");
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
    const queued = await x.restore(job.id, () => h.jobs!.get(scope.user, job.id));
    expect(queued?.state).toBe("queued");
    expect(x.openings).toHaveLength(2);
    expect(x.openings[1]).toEqual({ ...x.openings[0]!, resumed: true });
    expect(h.activity!(scope)).toMatchObject({ state: "busy" });
    await h.jobs!.setSwitches(scope.user, { held: false });
    await x.finished(job => ["done", "failed", "interrupted"].includes(job.state));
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
  const { h, scope, env, issue, state } = await mounted([]);
  state.chatless = true;
  const checking = gate();
  const reject = gate();
  env.jobBound = async () => { checking.open(); await reject.opened; throw new Error("bound"); };
  try {
    const starting = issue(() => h.jobs!.start({ user: scope.user }, { agent: "lead", brief: "7" }), undefined, { user: scope.user });
    await Promise.race([checking.opened, starting]);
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
    x.state.unavailable = true;
    expect(h.activity!(scope)).toEqual({ state: "unknown", reason: "unavailable" });
    x.state.unavailable = false;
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

async function storedFailure(x: Awaited<ReturnType<typeof mounted>>, run: string) {
  const row = await x.env.store.get({ user: x.scope.user }, jobSpentKey(run)) as unknown as JobSpent;
  return row?.failedCall;
}

const failedAnswer: Answer = { pieces: [{ text: "hidden-answer" }], end: { error: "400: hidden-provider-body" } };

test("failed job evidence survives the enrolled writer and SQLite reopen", async () => {
  const x = await mounted([failedAnswer]);
  const { h, state, s, envTrace } = x;
  const job = await x.start().finally(() => h.close());
  expect(job?.state).toBe("failed");
  expect(state.actors).toBe(0);
  expect(state.leases).toBe(0);
  expect(s.trace.of("call_ended")).toHaveLength(1);
  expect(envTrace.map(r => r.event.kind)).toEqual(["run_started", "agent_started", "call_started", "call_ended", "call_failed", "agent_ended", "run_ended"]);
  expect(JSON.stringify(envTrace)).not.toContain("hidden-");
  const run = job!.id;
  const generation = x.scope.generation;
  const member = state.member!;
  state.member = undefined;
  state.history = run;
  state.generation = "later";
  const scope = { ...x.scope, generation: state.generation };
  const reopened = x.open();
  try {
    const failure = (await storedFailure(x, run))!;
    expect(failure).toMatchObject({ run, generation, member: member.id, agent: member.agent.id, call: 1,
      attempt: 1, error: "invalid", path: scope.path });
    expect(envTrace.every(r => r.revision === failure.execution)).toBe(true);
    expect(job!.target).toEqual({ job: run, run, generation, rev: digest(failure) });
    expect(await reopened.jobs!.get(scope.user, run)).toMatchObject({ state: "failed", target: job!.target! });
    state.use = readUse(scope.path.space, "run-heads", run, scope.generation);
    const heads = await reopened.watches.runHeads!(scope, run, { limit: 1 });
    expect(heads.items).toMatchObject([{ run, generation, state: "ended", high: failure.terminal.seq, rev: failure.terminal.rev }]);
    const read = (seq: number, agent = failure.agent, selected = generation) => {
      state.use = readUse(scope.path.space, "trace-page", run, selected);
      return reopened.watches.tracePage!({ scope, run, generation: selected },
        { after: seq - 1, at: seq, limit: 1, fields: "summary", agent, seqs: [seq] });
    };
    for (const [kind, mark] of [["call_ended", failure.ended], ["call_failed", failure.failed]] as const) {
      const page = await read(mark.seq);
      expect(page.gaps).toEqual([]);
      expect(page.items).toMatchObject([{ kind, run, seq: mark.seq, agent: member.agent, call: failure.call,
        attempt: failure.attempt, detail: { rev: mark.rev, digest: mark.rev } }]);
      expect(JSON.stringify(page)).not.toContain("hidden-");
    }
    expect((await read(failure.ended.seq, "other")).items).toEqual([]);
    const current = scope.path;
    const changed = { ...scope, path: { ...current, attempt: "superseded" } };
    const wrong = await reopened.watches.tracePage!({ scope: changed, run, generation }, { limit: 1 });
    expect(wrong.items).toEqual([]);
    expect((await read(failure.ended.seq, failure.agent, scope.generation)).items).toEqual([]);
    state.allowed = false;
    expect((await read(failure.ended.seq)).unavailable).toBe("forbidden");
    expect(state.leases).toBe(0);
  } finally { await reopened.close(); }
});

test("two identical owner starts keep separate assignments when registration completes out of order", async () => {
  const x = await mounted([reply]);
  const { h, state, scope, retained, s } = x;
  const reached = gate();
  const proceed = gate();
  try {
    await h.jobs!.setSwitches(scope.user, { held: true });
    const source = request("round").scope;
    const input = { agent: "lead", brief: "7" };
    state.assigning = async request => {
      if (request === "first") { reached.open(); await proceed.opened; }
    };
    const start = (request: string) => x.issue(() => h.jobs!.start(source, input), input, source, request);
    const pending = start("first");
    await Promise.race([reached.opened, pending]);
    const second = await start("second");
    proceed.open();
    const first = await pending;
    if ("refused" in first || "refused" in second) throw new Error("job");
    expect(first.id).not.toBe(second.id);
    expect(first.scope.session).not.toBe(second.scope.session);
    for (const [job, request] of [[first, "first"], [second, "second"]] as const) {
      expect(job.state).toBe("queued");
      expect(retained.get(job.id)).toMatchObject({ request, scope: job.scope, agent: { job: job.id } });
    }
    state.withdrawn.add("first");
    await h.jobs!.setSwitches(scope.user, { held: false });
    for (const job of [first, second]) {
      await x.finished(view => view.id === job.id);
    }
    expect((await h.jobs!.get(scope.user, first.id))?.state).toBe("failed");
    expect((await h.jobs!.get(scope.user, second.id))?.state).toBe("done");
    expect(x.first.requests).toHaveLength(1);
    expect(x.envTrace.filter(r => r.event.kind === "run_started").map(r => r.run)).toEqual([second.id]);
  } finally { proceed.open(); await h.close(); }
  expect(state.assigned).toBe(2);
  expect(state.unassigned).toBe(2);
  expect(state.released).toBe(2);
  expect(state.leases).toBe(0);
});

test("a kept job opens each new execution on its own placement and confirms only that failure after reopen", async () => {
  const x = await mounted([failedAnswer, { pieces: [], end: { error: "401: hidden-second" } }, failedAnswer]);
  const { scope, state, s, openings, envTrace } = x;
  const first = await x.start().finally(() => x.h.close());
  const run = first!.id;
  let last = first!;
  let high = 0;
  let previous = "";
  let h = x.open();
  try {
    for (const [index, error] of (["invalid", "key", "invalid"] as const).entries()) {
      if (index) {
        const old = last.target!.rev;
        state.use = undefined;
        const result = await x.restore(run, () => h.jobs!.resume(scope.user, run), { agent: "lead", brief: "7", previous: last.target, resume: {} });
        expect(result).toMatchObject({ id: run, state: "running" });
        await x.finished(job => job.state === "failed" && job.target?.rev !== old && job.target?.rev !== first!.target!.rev);
        await h.close();
        h = x.open();
      }
      last = (await h.jobs!.get(scope.user, run))!;
      expect(last.state).toBe("failed");
      expect(openings).toHaveLength(index + 1);
      expect(state.released).toBe(openings.length);
      expect(state.assigned).toBe(1);
      expect(state.unassigned).toBe(1);
      const placed = openings[index]!;
      expect(placed).toMatchObject({ scope, run, agent: state.member!.agent, resumed: false });
      expect(x.observed.has(placed.scope.session)).toBe(true);
      expect(openings.slice(0, index).every(o => o.conversation !== placed.conversation && o.task !== placed.task)).toBe(true);
      const rows = envTrace.filter(row => row.seq > high);
      expect(rows.map(row => row.event.kind)).toEqual([
        "run_started", ...(index ? ["resumed" as const] : []), "agent_started", "call_started", "call_ended", "call_failed", "agent_ended", "run_ended",
      ]);
      expect(rows.map(r => r.seq)).toEqual(rows.map((_, i) => high + i + 1));
      const failed = rows.at(-3)!;
      if (failed.event.kind !== "call_failed") throw new Error("call_failed");
      const execution = failed.revision;
      expect(execution).not.toBe(previous);
      expect(rows.every(row => row.revision === execution)).toBe(true);
      expect(failed.event.failure).toBe(error);
      const { generation, path } = scope;
      state.use = readUse(path.space, "run-heads", run, generation);
      const heads = await h.watches.runHeads!(scope, run, { limit: 1 });
      high = rows.at(-1)!.seq;
      expect(heads.items).toMatchObject([{ state: "ended", high }]);
      const terminal = { seq: high, rev: heads.items[0]!.rev };
      const agent = placed.agent.id;
      state.use = readUse(path.space, "trace-page", run, generation);
      async function read(row: StockTraceRecord) {
        const { seq } = row;
        const page = await h.watches.tracePage!({ run, scope, generation },
          { after: seq - 1, at: seq, seqs: [seq], agent, limit: 1, scan: 1 });
        expect(page.high).toBe(high);
        expect(page.items).toMatchObject([{ kind: row.event.kind, seq, agent: placed.agent, attempt: row.attempt }]);
        return { seq, rev: page.items[0]!.detail!.rev };
      }
      const proof = { run, generation, path, execution, member: state.member!.id, agent, call: failed.event.call,
        attempt: failed.attempt, error, terminal, ended: await read(rows.at(-4)!), failed: await read(failed) };
      expect(last.target!.rev).toBe(digest(proof));
      if (index) {
        expect(last.target!.rev).not.toBe(first!.target!.rev);
        expect(digest({ ...proof, execution: previous })).not.toBe(last.target!.rev);
      }
      previous = execution!;
      expect(state.leases).toBe(0);
    }
  } finally { await h.close(); }
});

for (const mode of ["missing", "wrong-start", "wrong-source", "unbound", "withdraw", "replacement", "substituted", "lostOpening"] as const)
test(`a kept job cannot use a ${mode} opening`, async () => {
  const x = await mounted([reply]);
  const { h, state, scope } = x;
  try {
    const start = () => h.jobs!.start(request("round").scope, { agent: "lead", brief: "7" });
    const early = mode === "missing" || mode === "wrong-start" || mode === "wrong-source";
    if (!early) state[mode] = true;
    const begun = mode === "missing" ? start() : mode === "wrong-start" ?
      x.issue(start, { agent: "lead", brief: "other" }) : mode === "wrong-source" ?
      x.issue(start, undefined, request("other").scope) : x.issue(start);
    await expect(begun).rejects.toThrow(mode === "lostOpening" ? "lost" : "forbidden");
    expect(state.assigned).toBe(early ? 0 : 1);
    expect(x.openings).toHaveLength(early || mode === "unbound" ? 0 : 1);
    expect(state.released).toBe(x.openings.length);
    expect(state.unassigned).toBe(state.assigned);
    expect(x.roots.size).toBe(1);
    expect(x.first.requests).toEqual([]);
    expect(x.envTrace).toEqual([]);
    expect(state.leases).toBe(0);
    expect(h.activity!(scope).state).toBe("idle");
  } finally { await h.close(); }
});

test("a start grant cannot reopen the failed execution even with the same job and agent", async () => {
  const x = await mounted([failedAnswer, reply]);
  const failed = await x.start().finally(() => x.h.close());
  const next = x.open();
  try {
    await expect(x.restore(failed!.id, () => next.jobs!.resume(x.scope.user, failed!.id))).rejects.toThrow("forbidden");
    expect(x.openings).toHaveLength(1);
    expect(x.first.requests).toHaveLength(1);
    expect((await next.jobs!.get(x.scope.user, failed!.id))?.target).toEqual(failed!.target);
    expect(x.state.leases).toBe(0);
  } finally { await next.close(); }
});

test("withdrawal after admission prevents a queued job's first request and releases the registration", async () => {
  const x = await mounted([reply]);
  const { h, scope, state } = x;
  try {
    await h.jobs!.setSwitches(scope.user, { held: true });
    const job = await x.launch();
    expect(state.released).toBe(0);
    state.withdraw = true;
    await h.jobs!.setSwitches(scope.user, { held: false });
    await x.finished(view => view.id === job.id && view.state === "failed");
    expect((await h.jobs!.get(scope.user, job.id))?.state).toBe("failed");
    expect(x.first.requests).toHaveLength(0);
    expect(x.envTrace).toEqual([]);
  } finally { await h.close(); }
  expect(state.released).toBe(1);
  expect(state.leases).toBe(0);
});

test("a resumed job without enrollment cannot inherit its earlier failed job evidence", async () => {
  const x = await mounted([failedAnswer, failedAnswer]);
  const job = await x.start().finally(() => x.h.close());
  expect(job?.target?.rev).toBe(digest(await storedFailure(x, job!.id)));
  x.env.owner = { ...x.env.owner!, live: undefined };
  delete x.env.authority!.producer!.job;
  delete x.env.authority!.producer!.assignJob;
  const next = x.open();
  try {
    const result = await next.jobs!.resume(x.scope.user, job!.id);
    expect(result).toMatchObject({ id: job!.id, state: "running" });
    expect(result).not.toHaveProperty("target");
    await x.s.trace.seen(r => r.event.kind === "job" && r.event.job.state === "failed" && !r.event.job.target);
    expect(await storedFailure(x, job!.id)).toBeUndefined();
    expect(x.envTrace.filter(r => r.event.kind === "call_failed")).toHaveLength(1);
  } finally { await next.close(); }
});

test("an actor on a different assignment cannot publish failed job evidence", async () => {
  const x = await mounted([failedAnswer]);
  const live = x.env.owner!.live!;
  const actor = live.actor.bind(live);
  const changed = spyOn(live, "actor").mockImplementation((run, agent) => {
    const enrolled = actor(run, agent);
    if (!enrolled || "root" in enrolled.lease.origin) return enrolled;
    const origin = { ...enrolled.lease.origin, assignment: "replacement" };
    return { ...enrolled, lease: { ...enrolled.lease, origin } };
  });
  try {
    const job = await x.start();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(job?.state).toBe("failed");
    expect(x.envTrace).toEqual([]);
    expect(x.first.requests).toHaveLength(0);
    expect(await storedFailure(x, job!.id)).toBeUndefined();
    expect(x.state.leases).toBe(0);
  } finally { changed.mockRestore(); await x.h.close(); }
});

test("a missing trace commit cannot confirm failed job evidence", async () => {
  const x = await mounted([failedAnswer]);
  const original = TraceRecorder.prototype.record;
  const drop = spyOn(TraceRecorder.prototype, "record").mockImplementation(function (this: TraceRecorder, record) {
    if (record.event.kind !== "call_failed") original.call(this, record);
  });
  try {
    const job = await x.start();
    expect(job?.state).toBe("failed");
    expect(x.envTrace.filter(r => r.event.kind === "call_failed")).toHaveLength(1);
    expect(await storedFailure(x, job!.id)).toBeUndefined();
    const { scope, state } = x;
    const { seq, run, generation } = x.envTrace.find(row => row.event.kind === "call_failed")!;
    state.use = readUse(scope.path.space, "trace-page", run, generation);
    const page = await x.h.watches.tracePage!({ scope, run, generation }, { after: seq - 1, limit: 2, fields: "none" });
    expect(page.gaps).toEqual([{ from: seq, to: seq + 1, reason: "unknown" }]);
    expect(page.items.map(row => row.kind)).toEqual(["agent_ended", "run_ended"]);
    expect(x.state.leases).toBe(0);
  } finally { drop.mockRestore(); await x.h.close(); }
});

test("a replaced activation cannot seal failed job evidence after a call starts", async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }], end: { error: "400: hidden-provider-body" } }]);
  const { state, h, s } = x;
  try {
    const done = x.start();
    await s.trace.seen(r => r.event.kind === "call_started");
    await x.first.received(1);
    expect(x.envTrace.map(r => r.event.kind)).toEqual(["run_started", "agent_started", "call_started"]);
    state.active.abort();
    state.active = new AbortController();
    held.open();
    const job = await done;
    expect(job?.state).toBe("failed");
    expect(await storedFailure(x, job!.id)).toBeUndefined();
    expect(x.envTrace.map(r => r.event.kind)).toEqual(["run_started", "agent_started", "call_started"]);
    expect(state.leases).toBe(0);
  } finally { held.open(); await h.close(); }
});

test("a missing terminal spend write cannot confirm failed job evidence", async () => {
  const x = await mounted([failedAnswer]);
  const { env, h } = x;
  const store = env.store.set.bind(env.store);
  let rejected: JobSpent["failedCall"];
  env.store.set = async (at, key, value) => {
    if (key.startsWith("jobs/spent/") && (value as unknown as JobSpent)?.failedCall) {
      rejected = (value as unknown as JobSpent).failedCall;
      throw new Error("unavailable");
    }
    return store(at, key, value);
  };
  try {
    const job = await x.start();
    expect(job?.state).toBe("failed");
    expect(rejected).toBeDefined();
    expect(job!.target!.rev).not.toBe(digest(rejected));
    expect(await storedFailure(x, job!.id)).toBeUndefined();
  } finally { await h.close(); }
});

test("failed job evidence selects the failed retry and excludes the earlier cut", async () => {
  const x = await mounted([{ pieces: [], end: "cut" }, failedAnswer]);
  const { h, s, state } = x;
  try {
    const done = x.start();
    await s.trace.seen(r => r.event.kind === "call_failed");
    await s.clock.idle();
    const { run, agent } = state.member!;
    const retry = x.press("again", { kind: "retry", run, agent: agent.id }, await state.read!());
    expect((await retry.send()).value).toBe("now");
    state.use = undefined;
    const job = await done;
    expect(job?.state).toBe("failed");
    const ends = x.envTrace.filter(r => r.event.kind === "call_ended");
    const failed = x.envTrace.filter(r => r.event.kind === "call_failed");
    expect(ends).toHaveLength(2);
    expect(failed).toHaveLength(2);
    const proof = (await storedFailure(x, run))!;
    expect(proof).toMatchObject({ run, execution: ends[1]!.revision, error: "invalid",
      ended: { seq: ends[1]!.seq }, failed: { seq: failed[1]!.seq }, attempt: ends[1]!.attempt });
    expect(job!.target!.rev).toBe(digest(proof));
    expect(state.leases).toBe(0);
  } finally { await h.close(); }
});

test("a mounted owner's exact retry uses the newly approved stream once and the receipt survives reopen", async () => {
  const x = await mounted([{ pieces: [], end: "cut" }]);
  const { h, s, state } = x;
  try {
    const done = x.start();
    await Promise.race([s.trace.seen(r => r.event.kind === "call_failed"), done.then(outcome => { throw new Error(JSON.stringify(outcome)); })]);
    await s.clock.idle();
    const { agent, run } = state.member!;
    expect(h.activity!(x.scope).state).toBe("busy");
    const attempt = await state.read!();
    expect(attempt).toBeDefined();
    expect("holdStanding" in h.live).toBe(false);
    expect(h.live.running(x.scope.user).some(v => v.run === run)).toBe(true);
    expect(h.live.running("another-user")).toEqual([]);
    expect(await h.live.waiting(x.scope.user)).toBeArray();
    h.live.subscribe({ user: x.scope.user }, () => {})();
    expect(await h.live.pause(x.scope.user, run)).toBe(false);
    expect((await x.press("pause", { kind: "pause", run }).send()).value).toBe(true);
    expect((await x.press("held", { kind: "retry", run, agent: agent.id }, attempt).send()).value).toBeNull();
    expect(await state.read!()).toBe(attempt);
    expect((await x.press("release", { kind: "letGo", run }).send()).value).toBe(true);
    state.commandActor = "retired";
    expect((await x.press("retired", { kind: "retry", run, agent: agent.id }, attempt).send()).value).toBeNull();
    state.commandActor = undefined;
    await x.first.received(1);
    const change = x.press("choice", { kind: "runOn", run, agent: agent.id, on: { connection: "alternate", model: "two", effort: "high" } }, attempt);
    expect(await change.send()).toMatchObject({ receipt: { state: "pending" } });
    const retry = x.press("again", { kind: "retry", run, agent: agent.id }, attempt);
    expect((await retry.send()).value).toBe("now");
    expect((await retry.send()).value).toBe("now");
    state.use = undefined;
    expect((await done)?.state).toBe("done");
    expect(x.first.requests).toHaveLength(1);
    expect(x.second.requests).toHaveLength(1);
    expect(await storedFailure(x, run)).toBeUndefined();
    const calls = x.envTrace.filter(r => r.event.kind === "call_started");
    expect(calls).toHaveLength(2);
    expect(x.envTrace.filter(r => r.revision).map(r => r.event.kind)).toEqual([
      "run_started", "agent_started", "call_started", "call_ended", "call_failed", "call_started", "call_ended", "agent_ended", "run_ended",
    ]);
    expect(calls[0]!.revision).toBeDefined();
    expect(calls[1]!.revision).toBe(calls[0]!.revision);
    expect(x.envTrace.filter(r => r.event.kind === "call_ended")).toHaveLength(2);
    const controls = x.envTrace.filter(r => !r.revision);
    expect(controls.map(r => r.event.kind)).toEqual(["tried_again", "runs_on"]);
    const sequence = [...s.trace.records.filter(r => r.run === run), ...controls].map(r => r.seq).sort((a,b) => a-b);
    expect(sequence).toEqual(sequence.map((_, i) => i + 1));
    expect(x.envTrace.map(row => row.seq)).toEqual(sequence);
    expect(state.actors).toBe(0);
    expect(state.leases).toBe(0);
    await h.close();
    const reopened = x.open();
    try {
      state.use = readUse(x.scope.path.space, "trace-page", run, x.scope.generation);
      for (const { seq, event } of controls) {
        const page = await reopened.watches.tracePage!({ run, scope: x.scope, generation: x.scope.generation },
          { after: seq - 1, at: seq, limit: 1, scan: 1 });
        expect(page.gaps).toEqual([]);
        expect(page.items).toMatchObject([{ seq, kind: event.kind, agent }]);
      }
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
    const target = (await h.jobs!.get(x.scope.user, run))!.target!;
    const job = x.jobPress("job", { kind: "pauseJob", target });
    expect((await job()).value).toBe(true);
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
    const release = x.jobPress("release", { kind: "letGoJob", target });
    expect((await release()).value).toBe(true);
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
    await x.first.received(1);
    const observe = state.read!;
    const attempt = await observe();
    const invalid = x.press("invalid", { kind: "retry", run, agent: agent.id }, attempt + "x");
    expect((await invalid.send()).receipt.state).toBe("refused");
    const stale = x.press("stale", { kind: "retry", run, agent: agent.id }, "a".repeat(64));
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
    await x.first.received(1);
    const change = x.press("choice", { kind: "runOn", run, agent: agent.id, on: { connection: "alternate", model: "two" } }, await state.read!());
    expect((await change.send()).receipt.state).toBe("pending");
    state.use = undefined;
    state.lost = true;
    held.open();
    await done;
    expect(x.first.requests).toHaveLength(1);
    expect(x.second.requests).toHaveLength(0);
    expect(x.envTrace.map(r => r.event.kind)).toEqual(["run_started", "agent_started", "call_started", "call_ended",
      "tool_started", "todo", "tool_ended", "agent_ended", "run_ended"]);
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
    state.stretch = String(conversation);
    const loop = await seat.loop(conversation, { fresh: true }, seat.own, () => ({ run, what: "stretch", agent, scope: root }));
    const service = createStockEvidence({ env, seats, settings: () => seats.latest,
      producer: stockProducer(env, () => false).producer });
    const options = { agent, operation: "stretch" as const, session: root.session, trace };
    const evidence = service.runner(() => seat)(options, loop);
    const { runner, scripted } = await rigAgent(agent, [
      { pieces: [{ hold: first }, { text: "1" }] }, { pieces: [{ hold: second }, { text: "2" }] },
    ], { ...options, evidence, clock: s.clock, loop });
    await runnerControls(trace, { runner, model: scripted.agentModel(),
      connection: { id: "local", label: "local", name: "local", choice: { user: root.user, connectionId: "local", model: null } } });
    const work = runner.start({ messages: [message("1")] });
    await s.trace.seen(r => r.event.kind === "call_started");
    const api = publicControls(hub);
    const stop = { kind: "stopSession", key: agent.key, incarnation: "first" } as const;
    const stale = x.press("stale", stop);
    state.observed!.members = [{ ...state.member!, id: "retired" }];
    expect((await api.command!(stale.owner, stale.control, stop)).receipt.reason).toBe("stale");
    const old = x.press("old", stop);
    const pending = Promise.withResolvers<void>();
    const allow = Promise.withResolvers<void>();
    let checks = 0;
    state.before = async () => {
      if (++checks === 2) { pending.resolve(); await allow.promise; }
    };
    const command = api.command!(old.owner, old.control, stop);
    await pending.promise;
    first.open();
    expect((await work.done).status).toBe("done");
    const next = runner.start({ messages: [message("2")] });
    try {
      await s.trace.seen(r => r.event.kind === "call_started" && r.event.call === 2);
      await scripted.received(2);
      allow.resolve();
      expect((await command).receipt.state).toBe("pending");
      expect((await api.command!(old.owner, old.control, stop)).receipt.state).toBe("pending");
      expect(runner.working).toBe(true);
      const fresh = x.press("new", stop);
      const result = await api.command!(fresh.owner, fresh.control, stop);
      expect(result.receipt.state).toBe("effective");
      expect((await next.done).status).toBe("stopped");
      expect(await api.command!(fresh.owner, fresh.control, stop)).toEqual(result);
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

for (const go of [false, true]) test(`the paired approvals writer delivers go=${go} once to the original parked task`, async () => {
  const x = await mounted([{ pieces: [{ call: "ledger_open", args: { value: "hidden-argument" }, id: "write" }] }, reply], true, true, {
    ".rules/hidden-start.md": "---\ndescription: hidden-description\ntitle: hidden-title\nagents: [lead]\nat: run-start\nfact: todo.open < 1\n---\nhidden-body\n",
  });
  const { s, h, questions, settlements, scope, state, envTrace } = x;
  const pending: StockTraceRecord["event"]["kind"][] = ["run_started", "agent_started", "rule_fired", "call_started", "call_ended", "tool_started", "approval_asked"];
  async function compare(reader: typeof h, kinds: StockTraceRecord["event"]["kind"][], phase: "active" | "ended") {
    const { run, agent } = state.member!;
    const { generation, path } = scope;
    const expected = kinds.map((kind, i) => ({ seq: i + 1, kind }));
    const [fired] = s.trace.of("rule_fired");
    expect(fired?.event.firing).toMatchObject({ rule: "hidden-start", title: "hidden-title", moment: "run-start",
      agent, action: "remind", fact: { name: "todo.open" } });
    expect(JSON.stringify(x.first.requests[0]?.messages)).toContain("hidden-body");
    expect(envTrace.map(({ seq, event }) => ({ seq, kind: event.kind }))).toEqual(expected);
    const redacted: StockTraceRecord["event"] = { kind: "rule_fired", firing: null };
    const live = envTrace.find(row => row.event.kind === "rule_fired")!;
    expect(live.event).toEqual(redacted);
    expect(live).toMatchObject({ seq: fired!.seq, at: fired!.at, agent, run, generation });
    expect(envTrace[0]?.revision).toBeDefined();
    expect(envTrace.every(row => row.run === run && row.agent?.id === agent.id && row.revision === envTrace[0]?.revision)).toBe(true);
    expect(envTrace.map(row => row.seq)).toEqual(s.trace.records.filter(row => row.run === run).map(row => row.seq));
    expect(JSON.stringify(envTrace)).not.toContain("hidden-");
    const previous = state.use;
    state.use = readUse(path.space, "run-heads", run, generation);
    const heads = await reader.watches.runHeads!(scope, run, { limit: 1 });
    expect(heads.items).toMatchObject([{ run, generation, state: phase, high: kinds.length }]);
    state.use = readUse(path.space, "trace-page", run, generation);
    for (let after = 0; after < kinds.length; after += 6) {
      const page = await reader.watches.tracePage!({ scope, run, generation }, { after, limit: 6, scan: 6, fields: "none" });
      expect(page.gaps).toEqual([]);
      expect(page.high).toBe(kinds.length);
      expect(page.items.map(({ seq, kind }) => ({ seq, kind }))).toEqual(expected.slice(after, after + 6));
      for (const item of page.items) {
        const row = envTrace[item.seq - 1]!;
        expect(item.agent).toEqual(row.agent);
        expect(item.at).toBe(row.at);
        expect(item.attempt).toBe(row.attempt);
      }
    }
    const { seq } = live;
    const page = await reader.watches.tracePage!({ scope, run, generation },
      { after: seq - 1, at: seq, seqs: [seq], agent: agent.id, limit: 1, scan: 1 });
    expect(page.items).toMatchObject([{ kind: "rule_fired", seq, agent }]);
    const ref = page.items[0]!.detail!;
    state.use = readUse(path.space, "trace-detail", run, generation, "event", ref);
    const text = JSON.stringify(redacted);
    const detail = await reader.evidence!.range(scope, ref, "event", { from: 0, to: text.length });
    expect(detail).toMatchObject({ text, total: text.length, missing: [] });
    state.use = previous;
  }
  try {
    const done = x.start();
    await Promise.race([s.trace.seen(r => r.event.kind === "approval_asked"),
      done.then(() => { throw new Error("ended"); })]);
    await s.clock.idle();
    const ask = questions[0]!;
    const target = ask.target!;
    const { run } = state.member!;
    const previous = state.use;
    state.use = readUse(scope.path.space, "trace-page", run, scope.generation);
    state.allowed = false;
    expect((await h.watches.tracePage!({ scope, run, generation: scope.generation }, { limit: 1 })).unavailable).toBe("forbidden");
    state.allowed = true;
    state.use = previous;
    await compare(h, pending, "active");
    expect(scope.chat).toBeDefined();
    expect(envTrace[1]?.event).toMatchObject({ kind: "agent_started", operation: "job" });
    expect(ask.agent).toEqual(state.member!.agent);
    expect(envTrace.at(-1)?.event).toMatchObject({ question: ask.id, callId: ask.callId });
    expect(target).toMatchObject({ id: ask.id, tool: "ledger_open", callId: ask.callId, lane: "engine", argsDigest: digest(ask.args) });
    expect((await h.approvals.answer(x.scope.user, ask.id, { go: true })).answered).toBe(false);
    const wrong = x.approve("wrong", { ...target, lane: "other" });
    expect((await wrong()).receipt.state).toBe("refused");
    const lost = x.approve("lost", target);
    let checks = 0;
    x.state.verify = () => ++checks < 3;
    expect((await lost()).receipt.state).toBe("refused");
    expect(checks).toBe(3);
    expect(await h.live.receipt!(x.owner("lost"), "lost")).toBeUndefined();
    expect(settlements).toHaveLength(0);
    x.state.verify = undefined;
    const send = x.approve("grant", target, go);
    const result = await send();
    expect(result).toMatchObject({ delivery: { answered: true }, receipt: { state: "effective" } });
    expect(await send()).toEqual(result);
    expect((await done)?.state).toBe("done");
    expect(settlements).toEqual([{ answered: { go } }]);
    expect(x.approvedCalls).toEqual(go ? [target.id] : []);
    expect(x.writes).toHaveLength(0);
    expect(await send()).toEqual(result);
    expect(x.state.leases).toBe(0);
    await h.close();
    const reopened = x.open();
    try {
      await compare(reopened, [...pending, "approval_answered", "tool_ended", "call_started", "call_ended",
        "agent_ended", "run_ended"], "ended");
      expect(envTrace[pending.length]!.event).toMatchObject({ question: ask.id, callId: ask.callId, answer: { go } });
      expect(await reopened.live.receipt!(x.owner("grant"), "grant")).toEqual(result.receipt);
      x.state.commandActor = "other";
      expect(await reopened.live.receipt!(x.owner("grant"), "grant")).toBeUndefined();
    } finally { await reopened.close(); }
  } finally { await h.close(); }
});

test("answerJob binds the exact asking revision and resumes the same job once", async () => {
  const x = await mounted([{ pieces: [{ call: "todo", args: { items: [] } }], usage: { input: 1000, output: 100 } }, reply]);
  const { s, h } = x;
  const trace = observeTrace();
  try {
    const input = { agent: "lead", brief: "7", limits: { askAt: 1000 } };
    const view = await x.issue(() => h.jobs!.start(request("round").scope, input), input);
    if ("refused" in view) throw new Error("job");
    expect(view.target).toBeDefined();
    await s.trace.seen(r => r.event.kind === "paused");
    const target = (await h.jobs!.get(x.scope.user, view.id))!.asks!.target!;
    expect(target.questionRev).toBeDefined();
    await expect(h.jobs!.answer(x.scope.user, view.id, { go: "end" })).rejects.toThrow("forbidden");
    const answer = { go: "on", askAt: 3000 } as const;
    const invalid = x.jobPress("invalid", { kind: "answerJob", target, answer: { go: "on", askAt: 0 } });
    expect((await invalid()).receipt.state).toBe("refused");
    const stale = x.jobPress("stale", { kind: "answerJob", target: { ...target, questionRev: "other" }, answer });
    expect((await stale()).receipt.state).toBe("refused");
    expect(h.activity!(x.scope).state).toBe("busy");
    const send = x.jobPress("on", { kind: "answerJob", target, answer });
    let checked = false;
    x.state.before = async () => {
      x.state.unavailable = true;
      expect(h.activity!(x.scope)).toEqual({ state: "unknown", reason: "unavailable" });
      x.state.unavailable = false;
      expect(h.activity!(x.scope).state).toBe("busy");
      checked = true;
    };
    const result = await send();
    x.state.before = undefined;
    expect(checked).toBe(true);
    expect(result).toMatchObject({ receipt: { state: "effective" }, value: { state: "running" } });
    expect(await send()).toEqual(result);
    await x.finished(job => job.id === view.id && job.state === "done");
    expect(x.first.requests).toHaveLength(2);
    expect(await send()).toEqual(result);
    expect((await h.jobs!.get(x.scope.user, view.id))?.state).toBe("done");
    await trace.drain();
    await (h.usage as UsageBook).settled();
    await s.clock.idle();
    expect(h.activity!(x.scope).state).toBe("idle");
  } finally { trace.restore(); await h.close(); }
});

for (const queued of [true, false]) test(`cancelJob settles once for an exact ${queued ? "queued" : "active"} job`, async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }, { text: "1" }] }]);
  const { h, scope } = x;
  try {
    if (queued) await h.jobs!.setSwitches(scope.user, { held: true });
    const view = await x.issue(() => h.jobs!.start(request("round").scope, { agent: "lead", brief: "7" }));
    if ("refused" in view) throw new Error("job");
    if (!queued) await x.first.received(1);
    expect(view.target?.run).toBe(queued ? null : view.id);
    expect("stopTurn" in h.jobs!).toBe(false);
    expect("cancelFor" in h.jobs!).toBe(false);
    await expect(h.jobs!.cancel(scope.user, view.id)).rejects.toThrow("forbidden");
    await expect(h.jobs!.letGo(scope.user, view.id)).rejects.toThrow("forbidden");
    const send = x.jobPress("cancel", { kind: "cancelJob", target: view.target! });
    const result = await send();
    expect(result).toMatchObject({ receipt: { state: "effective" }, value: { state: "cancelled" } });
    expect(await send()).toEqual(result);
    expect((await h.jobs!.get(scope.user, view.id))?.state).toBe("cancelled");
    expect(x.first.requests).toHaveLength(queued ? 0 : 1);
  } finally { held.open(); await h.close(); }
});

test("a pending cancellation recovers from its stored transition on reopen without redelivery", async () => {
  const { env, h, open, state, scope, jobPress, owner, issue } = await mounted([]);
  const jobs = env.store.jobs;
  const keep = jobs.set.bind(jobs);
  let delivered = 0;
  jobs.set = async (scope, job) => {
    await keep(scope, job);
    if (job.state === "cancelled") {
      delivered++;
      state.allowed = false;
    }
  };
  let reopened: typeof h | undefined;
  try {
    await h.jobs!.setSwitches(scope.user, { held: true });
    const view = await issue(() => h.jobs!.start(request("round").scope, { agent: "lead", brief: "7" }));
    if ("refused" in view) throw new Error("job");
    const send = jobPress("lost", { kind: "cancelJob", target: view.target! });
    expect((await send()).receipt.state).toBe("uncertain");
    await h.close();
    reopened = open();
    state.allowed = true;
    const receipt = () => reopened!.live.receipt!(owner("lost"), "lost");
    expect((await receipt())?.state).toBe("pending");
    state.commandActor = "other";
    expect(await receipt()).toBeUndefined();
    expect((await send(reopened)).receipt.state).toBe("refused");
    state.commandActor = undefined;
    const confirmed = await send(reopened);
    expect(confirmed.receipt.state).toBe("effective");
    expect(await send(reopened)).toEqual(confirmed);
    expect(await receipt()).toEqual(confirmed.receipt);
    expect(delivered).toBe(1);
  } finally { jobs.set = keep; await h.close(); await reopened?.close(); }
});

test("a committed queued cancellation cannot follow a job into its running revision", async () => {
  const held = gate();
  const x = await mounted([{ pieces: [{ hold: held }, { text: "1" }] }]);
  const { h, scope, state } = x;
  const checked = Promise.withResolvers<void>();
  const deliver = Promise.withResolvers<void>();
  try {
    await h.jobs!.setSwitches(scope.user, { held: true });
    const view = await x.issue(() => h.jobs!.start(request("round").scope, { agent: "lead", brief: "7" }));
    if ("refused" in view) throw new Error("job");
    const send = x.jobPress("before", { kind: "cancelJob", target: view.target! });
    let checks = 0;
    state.before = async () => {
      if (++checks === 2) { checked.resolve(); await deliver.promise; }
    };
    const pending = send();
    await checked.promise;
    await h.jobs!.setSwitches(scope.user, { held: false });
    await x.first.received(1);
    deliver.resolve();
    expect((await pending).receipt.state).toBe("pending");
    const now = await h.jobs!.get(scope.user, view.id);
    expect(now?.state).toBe("running");
    expect(now?.target?.rev).not.toBe(view.target!.rev);
    const current = x.jobPress("after", { kind: "cancelJob", target: now!.target! });
    expect((await current()).receipt.state).toBe("effective");
    expect(x.first.requests).toHaveLength(1);
  } finally { deliver.resolve(); held.open(); await h.close(); }
});

test("only the still approved answer can end the asking job", async () => {
  const x = await mounted([{ pieces: [{ call: "todo", args: { items: [] } }], usage: { input: 1000, output: 100 } }]);
  const { s, h, state, scope } = x;
  try {
    const input = { agent: "lead", brief: "7", limits: { askAt: 1000 } };
    const view = await x.issue(() => h.jobs!.start(request("round").scope, input), input);
    if ("refused" in view) throw new Error("job");
    await s.trace.seen(r => r.event.kind === "paused");
    const target = (await h.jobs!.get(scope.user, view.id))!.asks!.target!;
    const variant = { kind: "answerJob", target, answer: { go: "end" } } as const;
    let checks = 0;
    state.before = async () => { if (++checks === 2) state.lost = true; };
    const revoked = x.jobPress("revoked", variant);
    expect((await revoked()).receipt.state).toBe("uncertain");
    state.before = undefined;
    state.lost = false;
    expect((await revoked()).receipt.state).toBe("pending");
    expect((await h.jobs!.get(scope.user, view.id))!.asks!.target).toEqual(target);
    const send = x.jobPress("end", variant);
    const result = await send();
    expect(result).toMatchObject({ receipt: { state: "effective" }, value: { state: "done" } });
    expect(await send()).toEqual(result);
    expect(x.first.requests).toHaveLength(1);
  } finally { await h.close(); }
});

test("a replacement activation cannot claim the previous queue entry", async () => {
  const { h, state, scope, jobPress, issue } = await mounted([]);
  try {
    await h.jobs!.setSwitches(scope.user, { held: true });
    const view = await issue(() => h.jobs!.start(request("round").scope, { agent: "lead", brief: "7" }));
    if ("refused" in view) throw new Error("job");
    state.active.abort();
    state.active = new AbortController();
    const send = jobPress("replacement", { kind: "cancelJob", target: view.target! });
    expect((await send()).receipt.state).toBe("refused");
    expect((await h.jobs!.get(scope.user, view.id))?.state).toBe("queued");
  } finally { await h.close(); }
});

test("the stock job speaker commits the approved player delivery on the enrolled seat", async () => {
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q" } }] }, reply], true, false, undefined, true);
  try {
    const job = await x.start();
    expect(x.s.trace.of("spoke").map(t => t.event)).toEqual([{ kind: "spoke", callId: "question", text: "Q",
      to: "@player", urgent: false, wake: false, wait: false }]);
    expect(x.s.trace.of("tool_ended")).toMatchObject([{ event: { clean: true } }]);
    expect(job?.state).toBe("done");
  } finally { await x.h.close(); }
});

for (const kind of ["player", "window-effect", "artifact-effect"]) test(`a say cannot commit a substituted ${kind} proof`, async () => {
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q" } }] }, reply], true, false, undefined, true);
  x.destination.kind = kind;
  const finish = EvidenceTransaction.prototype.finish;
  const substitute = spyOn(EvidenceTransaction.prototype, "finish").mockImplementation(async function (this: EvidenceTransaction, intent, seq, outcome) {
    // The host recognizes this operation and destination. Only the original
    // writer can confirm the entire proposed receipt while it is being made.
    if (kind === "player") outcome.prior.push(x.destination);
    return finish.call(this, intent, seq, outcome);
  });
  try {
    await x.start();
    expect(substitute).toHaveBeenCalledTimes(1);
    expect(x.state.confirmations).toBe(0);
    expect(x.s.trace.of("spoke")).toHaveLength(0);
    expect(x.s.trace.of("tool_ended")).toMatchObject([{ event: { clean: false } }]);
    expect((await x.waits()).items).toHaveLength(0);
  } finally { substitute.mockRestore(); await x.h.close(); }
});

test("losing the speaker after finish rolls back its receipt and question", async () => {
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q", wait: true } }] }, reply], true, false, undefined, true);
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
  const x = await mounted([{ pieces: [{ call: "say", id: "question", args: { to: "@player", text: "Q", wait: true } }] }, ...follow, reply], true, false, undefined, true);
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
    expect(state.confirmations).toBe(0);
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
      expect((await x.press("yes", { ...command, text: "amber-decision" }, scope.path.attempt, wait!.rev).send()).receipt.state).toBe("effective");
      await done;
      expect(x.envTrace.filter(r => r.event.kind === "player_answered").map(r => r.event))
        .toEqual([{ kind: "player_answered", call: "question", text: "" }]);
      expect(s.trace.of("tool_ended")).toMatchObject([{ event: { clean: true } }]);
      expect(JSON.stringify(x.first.requests.at(-1))).toContain("amber-decision");
      return;
    }
    if (disposition === "cancel") {
      const job = await h.jobs!.get(scope.user, run);
      const cancel = x.jobPress("cancel", { kind: "cancelJob", target: job!.target! });
      expect(await cancel()).toMatchObject({ receipt: { state: "effective" }, value: { state: "cancelled" } });
      await done;
      expect((await x.waits()).items[0]?.ended).toBeDefined();
      expect((await x.press("late", command, scope.path.attempt, wait!.rev).send()).receipt.state).toBe("refused");
      return;
    }
    await h.close();
    reopened = x.open();
    if (disposition === "repark") {
      expect((await x.restore(run, () => reopened!.jobs!.get(scope.user, run)))?.state).toBe("running");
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
    if (disposition !== "repark") expect((await x.restore(run, () => reopened!.jobs!.get(scope.user, run)))?.state).toBe("running");
    await x.finished(job => ["done", "failed", "interrupted"].includes(job.state));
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
