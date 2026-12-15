import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { expect, onTestFinished, test } from "bun:test";
import type { AgentRef, AssignmentChild, AssignmentMember, AuthorityLease, AuthorityLimits, AuthorityUse, Environment,
  LiveSelection, LiveObservation, OwnerCandidate, Ref, Start, TrustedRunScope, WorkAction, WorkRef } from "../../src/contract";
import { digest, key } from "../../src/evidence/storage";
import { candidateOf } from "../../src/harness/controls/identity";
import { createHarness } from "../../src/harness";
import { talkUse } from "../../src/harness/stock-reads";
import { machineClock } from "../../src/hosts/folder/basics";
import { rigModels } from "../../src/testing/rig";
import { digest as eventDigest, same } from "../../src/work/records";
import { CHAT, USER, WatchedSink, stage, gate } from "../harness/support";
import { LEAD_FILE } from "../lead-file";

const limits: AuthorityLimits = {
  rows: 8, bytes: 65536, scan: 192, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 8192, minCheckMs: 100, maxCheckMs: 500, retryMs: 500,
};
const ref = (id: string, rev = "one"): Ref => ({ space: "room", kind: "fixture", id, rev, digest: digest(id) });
const root = { root: ref("request") };
const unused = (): never => { throw new Error("unexpected"); };
type Pin = Pick<AuthorityLease, "use" | "checkpoint" | "scope" | "origin" | "agent"> & { child?: AssignmentChild };
const thread = { user: USER, chat: CHAT, session: "thread" };
const lead = { id: "keeper-1", definition: "keeper" };
const run = "take";
const args = { pieces: [{ agent: "helper", brief: "Amber", keep: true }] };

type Fault = "absent" | "late" | "twice" | "mismatch" | "stale" | "rotated" | "changed" | "missing" |
  "writer" | "parent" | "grant" | "role" | "conversation" | "scope" | "revocation" | "withdrawal" | "observe" | "lease";
async function fixture(job = false, fault?: Fault, live = false) {
  const traced = new Set<string | undefined>();
  let late: (() => void) | undefined;
  const delivered = Promise.withResolvers<void>();
  const reported = Promise.withResolvers<void>();
  const denied = Promise.withResolvers<void>();
  const role = job ? "job" : "lead";
  let serial = 0;
  const entered = Promise.withResolvers<void>();
  const release = gate();
  const jobEnd = Promise.withResolvers<string>();
  let reopened = false;
  // The synthetic job issuer pre-approves one lead on this fresh Pi database.
  // jobPin verifies that appointment against the actual owned conversation.
  let ownerConversation: number | undefined = job ? 10 : undefined;
  let generation: number | undefined;
  let placement: string | undefined;
  let reporter: string | undefined;
  const hold = gate();
  const first = gate();
  const placed = gate();
  const repeat = gate();
  const waiting = gate();
  const proceed = gate();
  const releaseAll = () => { repeat.open(); waiting.open(); proceed.open(); first.open(); placed.open(); hold.open(); };
  const stageAgent = (name: string, tools: string) => LEAD_FILE.replace("name: lead", "name: " + name)
    .replace(/tools: .+/, "tools: [" + tools + "]").replace(/reads:[\s\S]+?---/, "---");
  let close: (() => Promise<void>) | undefined;
  onTestFinished(async () => { releaseAll(); await close?.(); });
  const s = await stage({ durable: true, files: {
    ".agents/keeper.md": stageAgent("keeper", "task"), ".agents/helper.md": stageAgent("helper", "todo")
  }, answers: [
    { pieces: [{ call: "task", id: "t-1", args }] },
    { pieces: [...(live ? [{ hold: first }] : []), { text: "Blue" }] },
    { pieces: [{ hold }, { text: "Green" }] },
    ...(job ? [{ pieces: [{ hold }, { text: "Green" }] }] : []),
    { pieces: [...(live ? [{ hold: placed }] : []), { text: "Gold" }] },
    ...(live ? [{ pieces: [{ hold: repeat }, { text: "Teal" }] }] : []),
  ] });
  let h = s.harness;
  close = () => h.close();
  await h.close();
  const supervisor: TrustedRunScope = { ...thread, host: s.env.id, principal: lead.id, generation: "stable",
    grant: ref("grant"), path: { space: "room", epoch: "one", branch: "blue", attempt: "first" } };
  const briefRef = ref("Indigo"), delta = ref("Silver");
  const basis = { scope: supervisor.path, sources: [briefRef, delta], reads: [], contracts: [] };
  const storage = new AsyncLocalStorage<Pin>();
  const cursorKey = randomBytes(32);
  const sponsor = (action: WorkAction, checkpoint: string): Pin => ({
    use: { kind: "work", action, target: ref("helper-1") }, checkpoint, origin: root, scope: supervisor
  });
  const ticket: Pin = job ? { use: { kind: "evidence", action: "record", target: ref("job") }, checkpoint: "job",
    origin: { assignment: "job", job: run, attempt: "first", session: thread.session, run },
    agent: { ...lead, job: run }, scope: supervisor } : { use: talkUse("room", thread.session, run, lead.definition, "Beacon"), checkpoint: "talk",
    origin: { assignment: "thread", attempt: "first", session: thread.session, talk: thread.session, run },
    agent: lead, scope: supervisor };
  const source = (source: Ref) => ({ source, mode: "reference" as const, unit: "utf16" as const, size: source.id.length });
  const ceiling = { lifetime: "scoped" as const, rightsLimit: [], budgetLimit: { calls: 2 } };
  let child: AssignmentChild | undefined;
  let member: AssignmentMember | undefined;
  let parent: AssignmentMember | undefined;
  let invocation: string | undefined;
  let operation: string | undefined;

  const calls: string[] = [];
  let issued = Promise.withResolvers<{ work: WorkRef; submission: string }>();
  let settled = Promise.withResolvers<void>();
  const activation = new AbortController();
  const readers: Array<() => Promise<string | undefined>> = [];
  const observed = new Set<string>();
  let helper: Pin | undefined;
  let selected: LiveSelection | undefined;
  let head: LiveObservation | undefined;
  let withdrawn = false;
  let failure = fault;
  let replacedLease = true;
  let releases = 0;
  const approvals = new Map<string, string>();
  const approved = (c: OwnerCandidate) => approvals.get(c.control.op) === c.argsDigest;
  function lease(pin: Pin): AuthorityLease {
    let valid = true;
    const origin = job && !pin.child && pin.agent?.id === lead.id ?
      { ...ticket.origin, conversation: String(ownerConversation) } : pin.origin;
    return { ...pin, origin, actor: pin.agent?.id ?? pin.scope.principal, run, basis,
      store: "store", root: thread.session, cursorKey, limits,
      current: () => valid, held: () => false, confirmed: () => false, release() { valid = false; } };
  }
  const env: Environment = {
    ...s.env, clock: machineClock,
    owner: {
      async authorize(c, phase) {
        if (c.control.op === "delayed" && phase === "admission") { waiting.open(); await proceed.opened; }
        return approved(c);
      },
      live: live ? {
        activation: () => ({ lifetime: "live", signal: activation.signal }),
        head: () => head,
        actor(actual, agent) {
          const pin = agent.parent ? helper : ticket;
          if (actual !== run || !pin || !same(pin.agent, agent)) return;
          const member: LiveSelection = { id: agent.id, run, scope: thread, generation: supervisor.generation,
            agent, kind: agent.parent ? "helper" : job ? "job" : "talk", job: agent.job, ownedBy: agent.parent };
          const replacement = agent.parent && readers.length === 1;
          const record = lease(pin);
          if (replacement) {
            if (fault === "writer") Object.assign(record, { store: "other" });
            if (fault === "grant") Object.assign(record, { scope: { ...record.scope, grant: ref("other") } });
            if (fault === "scope") Object.assign(record, { scope: { ...record.scope, principal: "other" } });
            if (fault === "conversation") Object.assign(record, { origin: { ...pin.origin, conversation: "0" } });
            if (fault === "parent") member.ownedBy = "other";
            if (fault === "role") member.kind = job ? "job" : "talk";
          }
          return {
            member, lease: { ...record,
              current: () => record.current() && (!replacement || replacedLease) && !(agent.parent && !replacement && fault === "revocation" && readers.length > 0 && calls.includes("take")),
              release() { if (agent.parent) releases++; record.release(); }
            }, approved,
            observe(read) {
              if (observed.has(agent.id)) throw Error("duplicate");
              if (replacement && failure === "observe") throw Error("observer");
              observed.add(agent.id);
              if (agent.parent) {
                if (replacement && failure === "withdrawal") withdrawn = true;
                selected = member;
                readers.push(read);
              }
              return () => { observed.delete(agent.id); };
            }
          };
        }
      } : undefined
    },
    events: { ...s.env.events, async job(_, event) {
      if (["failed", "cancelled", "done"].includes(event.state)) jobEnd.resolve(event.state);
    } },
    authority: {
      inventory: () => "ready",
      seat: owner => {
        if (!same(owner, thread)) return;
        return {
          check(t) {
            if (t.kind !== "generation") return "unknown";
            ownerConversation ??= t.conversation;
            if (ownerConversation === t.conversation) return "owned";
            if (t.conversation !== child?.conversation) return "unknown";
            if (t.task === generation && job && !reopened && fault !== "observe") { entered.resolve(); return "held"; }
            return "owned";
          },
          until: () => release.opened, interrupted: () => false,
        };
      },
      async acquire() {
        const pin = storage.getStore();
        return pin && lease(pin);
      },
      producer: {
        capture() {
          const pin = storage.getStore();
          return pin && (callback => storage.run(pin, callback));
        },
        record() {
          const pin = storage.getStore();
          if (pin?.agent) return { role: pin.child?.role ?? role, session: pin.child?.session ?? thread.session,
            parts: [], withdrawn: [] };
        },
        async authorize(call, admission) {
          calls.push(admission ? "dispatch" : "plan");
          if (storage.getStore() !== ticket || call.name !== "task" || !same(call.args, args)) return;
          if (!admission) operation = call.op;
          if (operation !== call.op) return;
          if (admission) invocation = call.invocation;
          return { approvals: [], units: [] };
        },
        recover(op, index, callback) {
          if (op !== operation) throw Error("op");
          return storage.run({ ...ticket, use: { kind: "recover", op, index } }, callback);
        },
      },
    },
    trace: { record(r) { traced.add(r.agent?.id); }, stream(r) { traced.add(r.agent); }, event() {}, delta() {}, flush: async () => {} },
    approvals: { permission: async () => "auto", asked: unused, settled: unused },
    evidence: { resolve: async (_, refs) => ({ status: "resolved", sources: refs.map(source) }),
      validate: async () => ({ status: "current" }), publish: unused },
    contracts: { connect() {}, prepare: unused, finish: unused, decision: unused,
      registry: async () => ({ rev: "r", actions: [], roles: [], predicates: [] }) },
    work: {
      authorize: async (scope, _edge, _action, limits) => ({ allowed: true, grant: scope.grant, limits }),
      resolveRecipient: async (_, recipient) => ({ resolved: true, recipient, generation: "stable" }),
      checkBasis: async () => ({ status: "current" }),
      record: async (_, e) => { calls.push(e.kind); return { ...e, status: "recorded" }; },
      assignments: {
        async child(facts, capture) {
          calls.push("child");
          if (!Object.isFrozen(facts) || !Object.isFrozen(facts.agent) || !Object.isFrozen(facts.scope) ||
            facts.run !== run || !same(facts.scope, thread) || facts.agent.definition !== "helper" ||
            facts.agent.parent !== lead.id || facts.agent.id !== "helper-1" || facts.role !== "task" ||
            !facts.kept || facts.fork || facts.slot !== 0 || facts.call !== "t-1" ||
            invocation !== key(supervisor, facts.parent, facts.task) || child && !same(child, facts)) return;
          if (fault === "absent") return;
          if (fault === "late") { late = capture; return; }
          child ??= facts;
          const agent: AgentRef = fault === "mismatch" || reopened && fault === "stale"
            ? { ...facts.agent, parent: "other" } : facts.agent;
          storage.run({ use: { kind: "evidence", action: "record", target: ref("child") }, checkpoint: invocation,
            agent, scope: { ...supervisor, principal: agent.id, grant: ref(fault === "rotated" && reopened ? "other" : "child") }, child,
            origin: { assignment: "task", job: agent.job, attempt: "first", session: thread.session, run, conversation: String(facts.conversation) }
          }, () => {
            helper = storage.getStore();
            capture();
            if (fault === "twice") { try { capture(); } catch {} }
          });
        },
        async saved(facts) {
          if (!child || "custody" in facts || !same(facts, child)) throw Error("member");
          calls.push("saved");
          const common = { run, limits: ceiling, supervisor, peer: false, owed: false, parent: facts.parent,
            expires: Date.now() + 60000 };
          member = { ...common, agent: child.agent, conversation: child.conversation, custody: ref("custody"),
            scope: { ...supervisor, principal: child.agent.id, session: child.session, grant: ref("executor") },
            key: child.agent.id, node: child.agent.id };
          parent = { ...common, scope: supervisor, conversation: child.parent, custody: ref("parent"),
            key: job ? "job:" + run : "talk:" + thread.session + ":keeper", node: supervisor.principal };

        },
        writer: async owner => same(owner, thread) ? { store: "store", retryMs: limits.retryMs } : undefined,
        request() { const use = storage.getStore()?.use; return use?.kind === "work" ? use : undefined; },
        edge: (_s, _action, callback) => callback(),
        async invocation(s) { return { node: s.principal }; },
        async member(actor) {
          if (actor === lead.id) return parent;
          if (actor !== child?.agent.id || !member || withdrawn || fault === "missing") return;
          if (failure === "lease" && readers.length === 2) replacedLease = false;
          return fault === "changed" ? { ...member, custody: ref("changed"), agent: { ...child.agent, parent: "other" } } : member;
        },
        material: async (_, refs) => refs.map(r => ({ name: r.id, text: r.id, source: source(r) })),
        async producer(locator, callback) {
          const { event, action, checkpoint } = locator;
          calls.push(locator.input ? "take" : action);
          const placed = await issued.promise;
          if (!member || locator.assignment !== placed.work.assignment || locator.store !== "store" ||
            locator.submission && locator.submission !== placed.submission) throw Error("attempt");
          if (locator.submission) {
            const held = key(locator.checkpoint, locator.task, locator.submission);
            if (!reporter && !locator.input && !locator.reporting && action === "admit") reporter = held;
            if (held !== reporter) throw Error("reporter");
          }
          if (locator.input) {
            const placedInput = key(locator.conversation, locator.input, locator.generationTask);
            placement ??= placedInput;
            if (placement !== placedInput) throw Error("generation");
            generation ??= locator.generationTask;
            if (generation !== locator.generationTask || locator.conversation !== child?.conversation ||
              !locator.submission || locator.action !== "admit") throw Error("placement");
          }
          const executor = action === "settle" || !!locator.input;
          const scope = executor || action === "deliver" && locator.reporting ? member.scope : supervisor;
          const use: AuthorityUse = event ? { kind: "evidence", action: "record",
            target: { ...ref(event.id, event.rev), digest: eventDigest(event) } } :
            { kind: "work", action: action === "record" ? unused() : action, target: ref("helper-1") };
          const pin = { use, scope, checkpoint, agent: executor ? member.agent : undefined,
            origin: executor ? placed.work : event?.work ?? root };
          const result = await storage.run(pin, () => callback(scope, use)).catch(error => {
            if ((reopened || live) && locator.input) denied.resolve();
            throw error;
          });
          if (action === "deliver") (locator.reporting ? reported : delivered).resolve();
          if (action === "settle") settled.resolve();
          return result;
        },
      },
    },
  };
  const models = rigModels([s.model]);
  const open = () => h = createHarness(env, {
    ids: () => [thread.session, run][serial++] ?? "id-" + serial,
    models: { models: () => models, agentModel: async () => s.model.agentModel("off") },
  });
  open();
  const talk = () => storage.run(ticket, () => h.talk!(thread, "keeper", "Beacon", new WatchedSink()));
  const start: Start = { op: "launch", origin: root, basis, pieces: [
    { ...ceiling, slot: 0, target: "helper-1", reportTo: lead.id, briefRef, material: [] }
  ] };
  const begin = async (op = "launch", checkpoint = op) => {
    const r = await storage.run(sponsor("start", checkpoint), () => h.work!.start(supervisor, { ...start, op }));
    if (!r.ok) throw Error(r.cause);
    const input = r.pieces.items[0].current;
    if (!input && r.pieces.items[0].state === "refused") {
      issued.resolve({ work: { assignment: r.assignment, attempt: r.receipt.attempt }, submission: "" });
      return r;
    }
    if (!input || !child) throw Error("placement");
    issued.resolve({ work: { assignment: r.assignment, piece: input.piece, attempt: input.attempt, run,
      conversation: String(child.conversation), session: child.session, job: child.agent.job }, submission: input.submission });
    return r;
  };
  const view = async (id: string) => {
    const response = await storage.run(sponsor("read", "read"), () => h.work!.read(supervisor, id));
    if (!("assignment" in response)) throw Error(response.unavailable);
    return response.items[0];
  };
  const steer = async (assignment: string) => {
    const piece = await view(assignment);
    const command = { assignment, piece: piece.id, op: "change", expectedRev: piece.rev };
    const transfer = await storage.run(sponsor("transfer", "move"), () => h.work!.transfer(supervisor,
      { ...command, op: "move" }, "other", { ...ceiling, acceptance: ref("other", piece.rev) }));
    expect(transfer.ok).toBe(false);
    expect((await view(assignment)).current).toEqual(piece.current);
    const send = () => storage.run(sponsor("steer", "change"), () =>
      h.work!.steer(supervisor, command, "helper-1", delta, "urgent"));
    const response = await send();
    if (!response.ok) throw Error(response.cause);
    await delivered.promise;
    expect(await send()).toEqual(response);
  };
  const another = async () => {
    await settled.promise;
    reporter = placement = generation = undefined;
    issued = Promise.withResolvers();
    settled = Promise.withResolvers();
    return begin("next");
  };
  const route = (op: string, attempt: string) => {
    if (!helper || !selected) throw Error("child");
    const scope = { ...helper.scope, intent: ref(op) };
    const agent = selected.agent.id;
    const variant = { kind: "runOn", run, agent, on: { connection: "rig", model: "scripted", effort: "off" } } as const;
    const control = { op, run, epoch: scope.path.epoch, expectedRev: "now", attempt };
    approvals.set(op, candidateOf(scope, control, variant).argsDigest);
    head = { run, epoch: control.epoch, generation: scope.generation, rev: control.expectedRev, target: agent, members: [selected], attempt };
    const use: AuthorityUse = { kind: "command", action: variant.kind, target: { ...ref(agent, "now"), kind: "agent" }, op };
    return storage.run({ ...helper, scope, use }, () => h.live.command!(scope, control, variant));
  };
  const startJob = () => storage.run(ticket, () => h.jobs.start(thread, { agent: "keeper", brief: "Amber" }));
  const restart = async () => {
    await h.close();
    reopened = true;
    open();
    await storage.run(ticket, () => h.jobs.list({ user: USER }));
  };
  return { s, talk, begin, steer, view, get settled() { return settled; }, calls, hold, traced, startJob, entered, restart, jobEnd,
    another, repeat, restore() { failure = undefined; withdrawn = false; replacedLease = true; },
    first, placed, readers, observed, waiting, proceed, route, releases: () => releases, busy: () => h.activity!(supervisor).state,
    denied, reported, late: () => late?.() };
}

test("a Talk task enrolls its kept child and takes one sponsored placement", async () => {
  const f = await fixture();
  const talk = f.talk();
  await Promise.race([f.s.model.received(3), talk]);
  expect(f.calls.filter(c => c !== "saved")).toEqual(["plan", "dispatch", "child", "dispatch"]);
  expect(f.calls).toContain("saved");
  expect(f.s.model.requests[2].messages.at(-1)).toMatchObject({ role: "toolResult", isError: false });
  const receipt = await f.begin();
  expect(await f.begin()).toEqual(receipt);
  await f.settled.promise;
  expect((await f.view(receipt.assignment)).state).toBe("completed");
  expect([...f.traced]).toEqual([lead.id]);
  f.hold.open();
  await talk;
  expect(f.calls.filter(c => c === "take")).toHaveLength(1);
  expect(f.calls.filter(c => c === "settle")).toHaveLength(1);
});

test("a job takes a saved placement once after reopening", async () => {
  const f = await fixture(true);
  expect(await f.startJob()).toMatchObject({ id: run, scope: thread });
  await Promise.race([f.s.model.received(3), f.jobEnd.promise]);
  expect(f.calls).toContain("saved");
  const receipt = await f.begin();
  await f.entered.promise;
  await f.steer(receipt.assignment);
  await f.restart();
  expect(await f.begin()).toEqual(receipt);
  await f.s.model.received(5);
  await Promise.all([f.settled.promise, f.reported.promise]);
  const placed = f.s.model.requests.filter(r => JSON.stringify(r.messages).includes("Indigo"));
  expect(placed).toHaveLength(1);
  expect(JSON.stringify(placed[0].messages)).toContain("Silver");
  expect(f.calls.filter(c => c === "child")).toHaveLength(2);
  expect(f.calls.filter(c => c === "saved")).toHaveLength(1);
  expect((await f.view(receipt.assignment)).state).toBe("completed");
  f.hold.open();
  expect(await f.jobEnd.promise).toBe("done");
  expect(f.calls.filter(c => c === "settle")).toHaveLength(1);
});

for (const fault of ["absent", "late", "twice", "mismatch"] as const) {
  test("a protected task rejects " + fault + " child capture", async () => {
    const f = await fixture(false, fault);
    await f.talk();
    expect(f.calls).toContain("child");
    if (fault === "late") expect(f.late).toThrow();
    expect(f.calls).not.toContain("saved");
    expect(f.s.model.requests).toHaveLength(2);
    expect(f.s.model.requests[1].messages.at(-1)).toMatchObject({ role: "toolResult" });
  });
}

for (const fault of ["changed", "missing"] as const) {
  test("the saved notification cannot sponsor a " + fault + " member", async () => {
    const f = await fixture(false, fault);
    const talk = f.talk();
    await f.s.model.received(3);
    expect(f.calls).toContain("saved");
    const receipt = await f.begin();
    expect(receipt.pieces.items[0]).toMatchObject({ state: "refused", current: null });
    f.hold.open();
    await talk;
    expect(f.calls).not.toContain("take");
    expect(f.s.model.requests).toHaveLength(3);
  });
}

for (const fault of ["stale", "rotated"] as const) test("reopen rejects a " + fault + " child credential", async () => {
  const f = await fixture(true, fault);
  await f.startJob();
  await f.s.model.received(3);
  const receipt = await f.begin();
  await f.entered.promise;
  await f.restart();
  await f.denied.promise;
  expect(f.calls).not.toContain("settle");
  expect((await f.view(receipt.assignment)).current).toEqual(receipt.pieces.items[0].current);
  f.hold.open();
  expect(await f.jobEnd.promise).toBe("done");
  expect(f.s.model.requests).toHaveLength(4);
});

for (const job of [false, true]) test("Live follows an enrolled child on " + (job ? "job reopen" : "the same Talk"), async () => {
  const f = await fixture(job, undefined, true);
  const done = job ? f.startJob().then(() => f.jobEnd.promise) : f.talk();
  await Promise.race([f.s.model.received(2), done]);
  expect(f.readers).toHaveLength(1);
  const prior = await f.readers[0]!();
  expect(prior).toBeDefined();
  const delayed = !job && f.route("delayed", prior!);
  if (delayed) await f.waiting.opened;
  f.first.open();
  await f.s.model.received(3);
  const start = await f.begin();
  if (job) {
    await Promise.race([f.entered.promise, f.denied.promise]);
    await f.restart();
  }
  await Promise.race([f.s.model.received(job ? 5 : 4), f.denied.promise]);
  expect(f.readers).toHaveLength(2);
  expect(await f.readers[0]!()).toBeUndefined();
  const current = await f.readers[1]!();
  expect(current).toBeDefined();
  expect(current).not.toBe(prior);
  expect(f.releases()).toBe(1);
  expect(f.busy()).toBe("busy");
  if (delayed) {
    f.proceed.open();
    expect((await delayed).receipt.state).toBe("refused");
  }
  expect((await f.route("stale", prior!)).receipt.state).toBe("refused");
  expect((await f.route("live", current!)).receipt.state).toBe("pending");
  expect(await f.readers[1]!()).toBe(current);
  f.placed.open();
  await f.settled.promise;
  expect((await f.view(start.assignment)).state).toBe("completed");
  f.hold.open();
  await done;
  expect(f.calls.filter(c => c === "settle")).toHaveLength(1);
  expect(f.observed.size).toBe(0);
  expect(f.releases()).toBe(2);
});

for (const fault of ["writer", "parent", "grant", "role", "conversation", "scope", "revocation", "withdrawal"] as const)
  test("Live refuses a replacement with invalid custody for " + fault, async () => {
    const f = await fixture(false, fault, true);
    const done = f.talk();
    await f.s.model.received(2);
    f.first.open();
    await f.s.model.received(3);
    const start = await f.begin();
    await Promise.race([f.denied.promise, f.s.model.received(4)]);
    expect(f.s.model.requests).toHaveLength(3);
    expect(f.calls).not.toContain("settle");
    expect(f.readers).toHaveLength(fault === "withdrawal" ? 2 : 1);
    expect(await f.readers[0]!()).toBeUndefined();
    if (fault === "withdrawal") expect(await f.readers[1]!()).toBeUndefined();
    expect((await f.view(start.assignment)).current).toEqual(start.pieces.items[0].current);
    f.hold.open();
    await done;
    expect(f.observed.size).toBe(0);
    expect(f.releases()).toBe(fault === "revocation" ? 1 : 2);
  });

test("two sponsored submissions retire only their own Live bindings", async () => {
  const f = await fixture(false, undefined, true);
  const done = f.talk();
  f.first.open();
  await f.s.model.received(3);
  const first = await f.begin();
  await f.s.model.received(4);
  const prior = await f.readers[1]!();
  expect(prior).toBeDefined();
  expect(await f.begin()).toEqual(first);
  expect(f.readers).toHaveLength(2);
  expect(await f.readers[1]!()).toBe(prior);
  f.placed.open();
  const second = await f.another();
  expect(second.assignment).not.toBe(first.assignment);
  await Promise.race([f.s.model.received(5), f.denied.promise]);
  expect(f.readers).toHaveLength(3);
  expect(await f.readers[1]!()).toBeUndefined();
  expect(await f.readers[2]!()).toBeDefined();
  expect((await f.route("retired", prior!)).receipt.state).toBe("refused");
  f.repeat.open();
  await f.settled.promise;
  expect((await f.view(second.assignment)).state).toBe("completed");
  f.hold.open();
  await done;
  expect(f.calls.filter(c => c === "settle")).toHaveLength(2);
  expect(f.releases()).toBe(3);
  expect(f.observed.size).toBe(0);
});

for (const fault of ["observe", "withdrawal", "lease"] as const)
  test("a failed Live handoff can rejoin only the original guarded placement after " + fault, async () => {
    const f = await fixture(false, fault, true);
    const done = f.talk();
    f.first.open();
    await f.s.model.received(3);
    const first = await f.begin();
    await Promise.race([f.denied.promise, f.s.model.received(4)]);
    expect(f.s.model.requests).toHaveLength(3);
    expect(f.observed.has("helper-1")).toBeFalse();
    expect(f.releases()).toBe(2);
    for (const read of f.readers) expect(await read()).toBeUndefined();
    f.restore();
    await f.begin("launch", "other");
    expect(f.calls.filter(c => c === "take")).toHaveLength(1);
    expect(await Promise.all([f.begin(), f.begin()])).toEqual([first, first]);
    await f.s.model.received(4);
    expect(f.calls.filter(c => c === "take")).toHaveLength(2);
    expect(f.calls.filter(c => c === "admit")).toHaveLength(1);
    const active = await f.readers.at(-1)!();
    expect(active).toBeDefined();
    expect((await f.route("current", active!)).receipt.state).toBe("pending");
    f.placed.open();
    await f.settled.promise;
    expect((await f.view(first.assignment)).state).toBe("completed");
    f.hold.open();
    await done;
    expect(f.calls.filter(c => c === "settle")).toHaveLength(1);
    expect(f.releases()).toBe(3);
    expect(f.observed.size).toBe(0);
  });

test("SQLite reopens the original guarded submission after Live retirement failed to publish", async () => {
  const f = await fixture(true, "observe", true);
  await f.startJob();
  f.first.open();
  await f.s.model.received(3);
  const start = await f.begin();
  await Promise.race([f.denied.promise, f.s.model.received(4)]);
  expect(f.observed.has("helper-1")).toBeFalse();
  expect(f.calls).not.toContain("settle");
  f.restore();
  await f.restart();
  await f.s.model.received(5);
  expect(f.readers).toHaveLength(2);
  expect(await f.readers[0]!()).toBeUndefined();
  expect(await f.readers[1]!()).toBeDefined();
  f.placed.open();
  await f.settled.promise;
  expect((await f.view(start.assignment)).state).toBe("completed");
  f.hold.open();
  expect(await f.jobEnd.promise).toBe("done");
  expect(f.calls.filter(c => c === "admit")).toHaveLength(1);
  expect(f.calls.filter(c => c === "settle")).toHaveLength(1);
  expect(f.observed.size).toBe(0);
});
