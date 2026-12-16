// §5.delegation. Enrolled turn and job on the disposable folder stage. The
// host gets its assignment independently from the actual attached run.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { expect, onTestFinished, test } from "bun:test";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type { AgentRef, AssignmentChild, AssignmentMember, AuthorityLease, AuthorityLimits, AuthorityUse, Environment,
  FenceDecision, ReplySink, LiveSelection, LiveObservation, OwnerCandidate, Ref, RunScope, ToolAdmission, TrustedRunScope, WorkAction, WorkOrigin, WorkRef } from "../../src/contract";
import type { ContractFacet, DeliveryOutbox, DeliveryPacket, ProducerLeadSession, ProducerPort } from "rp-harness/contract";
import { LEAD_FILE } from "../lead-file";
import { machineClock } from "../../src/hosts/folder/basics";
import { Seat } from "../../src/durable/seat";
import { Budget, digest, effect, key, snapshot } from "../../src/evidence/storage";
import * as contracts from "../../src/harness/stock-contract-tools";
import { memberOf } from "../../src/windows/kept";
import { definitionRef } from "../../src/artifacts/declarations";
import { workflowFiles } from "../../src/files/guidance";
import { workflowRef } from "../../src/files/workflows";
import { candidateOf } from "../../src/harness/controls/identity";
import { same, withAuthority } from "../../src/harness/authority";
import { stockProducer } from "../../src/harness/stock-producer";
import { artifactTarget } from "../../src/harness/authority-artifacts";
import { hash } from "../../src/windows/storage";
import type { Entry } from "../../src/windows/authority";
import { createHarness } from "rp-harness";
import type { Operation } from "../../src/evidence/operations";
import type { Effect } from "../../src/evidence/transaction";
import { WORK_TOOLS } from "../../src/tools/work";
import { handles, workDestination } from "../../src/harness/stock-work-proof";
import type { WorkToolFacet } from "../../src/harness/stock-work-tools";
import { rigModels, type Answer } from "../../src/testing/rig";
import { digest as eventDigest, domain, heads, joins, memos } from "../../src/work/records";
import { gate, request, stage, said } from "../harness/support";
import { jobOf } from "../jobs/support";

// Account for prior tool comparisons and the child delivery trail in one request.
const limits: AuthorityLimits = {
  rows: 8, bytes: 32768, scan: 384, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 128000,
  pieces: 8, observers: 4, graph: 20, inputBytes: 8192, minCheckMs: 100, maxCheckMs: 500, retryMs: 500,
};
const ref = (id: string, rev = "one"): Ref => ({ space: "room", kind: "fixture", id, rev, digest: digest(id) });
const root = { root: ref("request") };
const unused = (): never => { throw new Error("unexpected"); };
type Pin = { source?: Ref; child?: AssignmentChild; executor?: AssignmentMember; use: AuthorityUse; checkpoint: string; task?: number; origin?: WorkOrigin };
type Attached = { agent: AgentRef; scope: RunScope; run: string; conversation: ConversationId };

const brief = ref("Amber");
const task = { pieces: [{ agent: "helper", brief: "Amber", keep: true }] };
const lane = (action: string) => ({ actions: [action], lane: "records" });
const registration: ContractFacet["registration"] = {
  rights: { window: "start", window_write: "start", artifact_list: "start", artifact_read: "start",
    artifact_history: "start", artifact_diff: "start", contract_check: "start", artifact_create: "start",
    artifact_revise: "start", artifact_lock: "start", artifact_amend: "start", artifact_sign: "start",
    artifact_share: "start", artifact_bind: "start", contract_rebind: "start" },
  policy: { window_write: lane("record"), artifact_create: lane("create"), artifact_revise: lane("revise"),
    artifact_lock: lane("lock"), artifact_amend: lane("amend"), artifact_sign: lane("sign"),
    artifact_share: lane("share"), artifact_bind: lane("bind"), contract_rebind: lane("rebind") },
};

async function fixture(job: boolean, answers: Answer[], facets: "both" | "work" | "contracts" | "neither" = "both") {
  const work = facets === "both" || facets === "work";
  const artifacts = facets === "both" || facets === "contracts";
  const schema = { version: 1, storage: "window" as const, parts: [{ key: "row", type: "text" as const }] };
  const header = { version: 1, definitions: { group: schema }, uses: [] };
  let close: (() => Promise<void>) | undefined;
  onTestFinished(async () => { await close?.(); });
  const s = await stage({ durable: true, answers, tools: job ? {} : {
    color_read: { tier: "read", right: "records.world", description: "", run: async (_, ctx) => {
      if (ctx.agent.id !== helper?.child?.agent.id) throw Error("child");
      calls.push("read");
      return said("Blue");
    } },
  }, files: {
    ".agents/keeper.md": LEAD_FILE.replace("name: lead", "name: keeper").replace(/tools: .+/, "tools: [task, work_list, work_wait, work_watch, artifact_create, tool_use, tool_search]"),
    ".agents/helper.md": LEAD_FILE.replace("name: lead", "name: helper").replace(/tools: .+/, job ? "tools: [todo]" : "tools: [todo, color_read]").replace(/reads:[\s\S]+?---/, "---"),
    ".workflows/ledger.md": "---\ncontracts: " + JSON.stringify(header) + "\n---\n",
  } });
  const entry = (await workflowFiles(s.env.files, request("blue").scope, limits.scan, () => true))
    .find(f => f.item?.name === "ledger")!.item!;
  const workflow = workflowRef("room", entry);
  const create = { artifact: "group", definition: { ...definitionRef(workflow, "group", schema) },
    parts: [{ key: "row", value: "amber", sources: [{ ...ref("source") }] }] };
  const preview = async (h: typeof s.harness) => (await h.definitions.tools(request("blue").scope))
    .filter(t => t.family === "work").map(t => t.name);
  expect(await preview(s.harness)).toEqual([]);
  await s.harness.close();
  const cursorKey = randomBytes(32);
  const role = job ? "job" : "lead";
  const req = request("blue", { lead: "keeper" });
  let lead!: Attached;
  let opened: ProducerLeadSession | undefined;
  let admitted = false;
  let attached: Attached | undefined;
  const decisions = new Map<string, FenceDecision>();
  const proofs = new Map<string, Ref>();
  const placed: string[] = [];
  let outbox!: DeliveryOutbox;
  let retained: DeliveryPacket | undefined;
  const deliveries: string[] = [];
  let later: { task: number; input: number } | undefined;
  let firstTask: number | undefined, childOp: string | undefined;
  const registered = new Map<number, number>();
  const sources: Ref[] = [];
  let lost = false, revoked = false, replaced = false, generationLost = false, withdrawn = false;
  let bindingRev = "";
  let seat!: Seat;
  let file!: string;
  let member: AssignmentMember | undefined;
  let helper: Pin | undefined;
  let parent: AssignmentMember | undefined;
  let invocation: string | undefined;
  const readers: Array<() => Promise<string | undefined>> = [];
  let observing = false;
  const assignment = () => ({ issued: Promise.withResolvers<{ work: WorkRef; submission: string; source: Ref }>(),
    settled: Promise.withResolvers<void>() });
  let active = assignment();
  const ceiling = { lifetime: "scoped" as const, budgetLimit: { calls: 2 }, rightsLimit: job ? [] : ["records.world"] };
  let release: (() => void) | undefined;
  let target = ref("directory");
  const flags = { revoke: false, role: false, cleanup: 0, held: 0, restricted: false, stale: false, wrongTask: false };
  const calls: string[] = [];
  const operations = new Map<string, string>();
  const open = Seat.open;
  if (job) {
    Seat.open = async options => {
      const opened = await open.call(Seat, { ...options, onAgentConversation(info) {
        options.onAgentConversation?.(info);
        if (info.agent.definition === "keeper") attached = structuredClone(info);
      } });
      if (opened.workTeams && "file" in options) { seat = opened; file = options.file; }
      return opened;
    };
    onTestFinished(() => { Seat.open = open; });
  }
  const storage = new AsyncLocalStorage<Pin>();
  const prior = { use: { kind: "evidence", action: "record", target: { space: "room", kind: "turn", id: req.scope.turn,
    rev: "stable", digest: hash([req]) } }, checkpoint: "prior" } as const;
  const record: Pin = { use: { kind: "evidence", action: "record", target: ref("request") }, checkpoint: "producer" };
  const scope = (): TrustedRunScope => {
    const { user, chat, session, turn } = job ? attached!.scope : req.scope;
    if (!chat) throw Error("chat");
    return { user, chat, session, turn, host: s.env.id, principal: "supervisor", generation: "stable", grant: ref("grant"),
      path: { space: "room", epoch: "one", branch: "blue", attempt: "first", ...(turn && { turn }) } };
  };
  const action = (name: string): WorkAction => name === "work_wait" ? "join" : name === "work_watch" ? "subscribe" : "list";
  const admissions = new Map<string, ToolAdmission>();
  const planned = new Map<string, string>();
  const producer: ProducerPort & { workTools?: WorkToolFacet; contractTools?: ContractFacet } = {
    capture() {
      const pin = storage.getStore()?.child ? helper : record;
      return pin && (run => storage.run(pin, run));
    },
    record() {
      const child = storage.getStore()?.child;
      return attached && { session: child?.session ?? attached.scope.session, role: child?.role ?? role,
        lead: child ? undefined : opened, withdrawn: [], parts: [], proofs: child ? later && !withdrawn ? [...sources] : [] : [...proofs.values()] };
    },
    async authorize(call, admission, proof) {
      if (!proof || proof.argsDigest !== hash(call.gateArgs === undefined ? [call.args] : [call.args, call.gateArgs])) return;
      const stamp = hash([call, proof, attached, opened]);
      if (helper && storage.getStore() === helper) {
        if (!later || call.name !== "color_read" || !same(call.args, {}) || call.requiredRight !== "records.world" ||
          call.right !== "yes" || call.tier !== "read" || call.parent) return;
        if (!admission) {
          childOp ??= call.op;
          planned.set(call.op, stamp);
        } else if (stamp !== planned.get(call.op) || call.op !== admission.op || call.invocation !== admission.invocation ||
          !same(admission.scope, facts(helper).scope)) return;
        if (call.op === childOp) return { approvals: [], units: [] };
        return;
      }
      if (admission) {
        if (stamp !== planned.get(call.op) || call.op !== admission.op || call.invocation !== admission.invocation ||
          call.parent !== admission.parent || !same(admission.scope, scope())) return;
      } else planned.set(call.op, stamp);
      calls.push((admission ? "dispatch:" : "plan:") + call.name);
      if (storage.getStore()?.child) return;
      if (call.name === "task" && !job && same(call.args, task) && storage.getStore() === record) {
        if (admission) invocation = admission.invocation;
        return { approvals: [], units: [] };
      }
      if (!["tool_search", "tool_use", "work_list", "work_watch", "work_wait", "artifact_create"].includes(call.name)) return;
      if (!admission) operations.set(call.op, key(call.name, call.args, call.invocation, call.parent));
      if (operations.get(call.op) !== key(call.name, call.args, call.invocation, call.parent)) return;
      if (admission) admissions.set(call.op, admission);
      if (call.name === "artifact_create") return { approvals: [], units: [contracts.artifactUnit(scope(), call.op, call.name, call.args, "create")] };
      return { approvals: [], units: call.tier === "write" ?
        [{ target, action: action(call.name), kind: "work", resolved: call.args }] : [] };
    },
    effect: (use, fn) => storage.run({ ...record, use }, fn),
    recover: (op, index, run) => storage.run({ ...(op === childOp && helper ? helper : record), use: { kind: "recover", op, index } }, run),
    aborted: async () => true,
    workTools: {
      async enter(input, run) {
        const { name, args, admission, task } = input;
        expect(operations.get(admission.op)).toBe(key(name, args, admission.invocation, admission.parent));
        calls.push((admission.parent ? "nested:" : "enter:") + name);
        const use = { kind: "work" as const, action: action(name), target };
        return storage.run({ use, task, checkpoint: admission.invocation }, () =>
          run({ role: flags.role ? "reader" : role, use, access: { kind: flags.restricted ? "continuation" : name === "work_list" ? "observe" : "supervise" },
            permits(phase) { calls.push(phase); return (phase !== "write" || !flags.revoke) && (phase !== "return" || !flags.stale); } }));
      },
      async cleanup(input, run) {
        const use = { kind: "work" as const, action: "detach" as const, target };
        const value = await storage.run({ use, task: input.task, checkpoint: input.invocation },
          () => run({ use, scope: scope(), op: "stop-" + input.op }));
        flags.cleanup++;
        return value;
      },
    },
  };
  const done = Promise.withResolvers<string>();
  const source = (source: Ref) => ({ source, mode: "reference" as const, unit: "utf16" as const, size: source.id.length });
  const controller = new AbortController();
  onTestFinished(() => { controller.abort(); });
  let actor: LiveSelection | undefined;
  let observed: LiveObservation | undefined;
  let approved: OwnerCandidate | undefined;
  const facts = (pin: Pin) => {
    if (pin === prior) {
      const current = scope();
      return { scope: current, run: undefined, agent: undefined, actor: current.principal,
        origin: { assignment: "original", attempt: "first", session: current.session },
        basis: { scope: current.path, sources: [ref("source")], reads: [], contracts: [workflow] },
        root: current.session, store: "store", limits, cursorKey, checkpoint: pin.checkpoint, use: pin.use };
    }
    const { run, conversation } = attached!;
    const agent = pin.child?.agent ?? pin.executor?.agent ?? attached!.agent;
    const supervisor = !job && !!pin.origin && !pin.child && !pin.executor;
    const current = pin.executor?.scope ?? (pin.child ? { ...scope(), principal: agent.id, grant: ref("child") } :
      supervisor ? member!.supervisor : scope());
    return { scope: pin.use.kind === "command" ? { ...current, ...approved?.scope } : current,
      agent: supervisor ? undefined : agent, run, actor: supervisor ? current.principal : agent.id, basis: { scope: current.path, sources: [pin.child ? brief : pin.source ?? ref("source")], reads: [], contracts: [workflow] },
      origin: pin.origin ?? { assignment: "original", attempt: "first", run, job: agent.job, session: current.session,
        conversation: String(conversation) }, root: current.session, store: "store", limits, cursorKey,
      checkpoint: pin.checkpoint, use: pin.use };
  };
  const lease = (pin: Pin): AuthorityLease => {
    let active = true;
    flags.held++;
    return { ...facts(pin), current: () => active && (pin.child ? !revoked : job || pin === prior || admitted),
      held: f => decisions.get(f.op)?.fence === f.id, confirmed: () => false,
      release() { if (active) flags.held--; active = false; } };
  };
  if (!work) delete producer.workTools;
  if (artifacts) producer.contractTools = {
    registration,
    current() {
      if (!attached || storage.getStore()?.child) return;
      return { ...facts(storage.getStore() ?? record), current: () => !controller.signal.aborted,
        entries: [...job ? [] : [{
          target: { id: "draft", name: "reply", membership: "one", access: "one", life: "turn", state: "active" },
          aliases: [], children: [], rights: ["create", "read", "revise", "release"],
          members: [{ who: memberOf(lead.agent), as: "owner" }] } satisfies Entry], { target: { id: "sheet", name: "outline", artifact: "group", membership: "one",
          access: "one", life: "scene", state: "active" }, aliases: [], children: [], rights: ["read", "create"],
          definition: { ref: create.definition, schema }, members: [{ who: memberOf(attached.agent), as: "owner" }] }],
        field(t, row) {
          if (t.id === "draft" && "kind" in row) proofs.set(hash(row), row);
          return t.id === "sheet" || !job && t.id === "draft";
        },
        writable: (t, right) => t.id === "sheet" && right === "create" ||
          !job && t.id === "draft" && ["create", "revise", "release"].includes(right),
        reply: req => job || req.run !== lead.run || !same(req.by, lead.agent) ? undefined : {
          op: hash([scope(), req]), sources: [], ...(req.action === "release" && { release: {
            bindingRev, sessions: [{ key: opened!.key, incarnation: opened!.incarnation, conversation: opened!.conversation }],
            lead: opened!.key, windows: ["reply"] } }) },
        visible: r => !job && r.kind === "reply-part" || same(r, ref("source")) || same(r, create.definition) || same(r, workflow),
        permits: admission => same(admission, admissions.get(admission.op)) };
    },
    enter: (use, run) => storage.run({ ...record, use }, run),
  };
  const env: Environment = {
    ...s.env, clock: machineClock,
    owner: { authorize: async c => same(c, approved), live: {
      activation: () => ({ lifetime: "active", signal: controller.signal }),
      head: () => observed,
      actor(run, agent) {
        if (!job && helper?.child && same(agent, helper.child.agent) && run === lead.run) {
          return { member: { id: agent.id, run, agent, kind: "helper", ownedBy: lead.agent.id, scope: req.scope,
            generation: scope().generation, tag: req.scope.turn }, lease: lease(helper), approved: () => false,
            observe(read) {
              if (observing) throw Error("overlap");
              observing = true;
              readers.push(read);
              return () => { observing = false; };
            } };
        }
        if (!attached || !same(agent, attached.agent) || run !== attached.run) return;
        actor = { id: job ? "keeper" : agent.id, run, agent, kind: job ? "job" : "lead", scope: attached.scope,
          generation: scope().generation, incarnation: job ? "first" : opened!.incarnation, ...(job ? { job: run } : { tag: attached.scope.turn }) };
        return { member: actor, lease: lease(record), observe: () => () => {}, approved: c => same(c, approved) };
      },
    } },
    authority: {
      producer, inventory: () => "ready",
      seat: () => ({
        check(t) {
          if (t.conversation === attached?.conversation) return "owned";
          if (t.conversation !== helper?.child?.conversation || generationLost) return "unknown";
          const use = storage.getStore()?.use;
          if (t.kind !== "generation" || use?.kind !== "evidence") return "owned";
          if (use.action === "record" && !later) firstTask ??= t.task;
          return t.task === firstTask || registered.has(t.task) ? "owned" : "unknown";
        },
        interrupted: () => false,
      }),
      async acquire() {
        const pin = storage.getStore();
        return pin && (attached || pin === prior) ? lease(pin) : undefined;
      },
    },
    events: { ...s.env.events, async job(where, event) {
      await s.env.events.job?.(where, event);
      if (["failed", "done", "cancelled"].includes(event.state)) done.resolve(event.state);
    } },
    trace: { record() {}, stream() {}, event() {}, delta() {}, flush: async () => {} },
    approvals: { permission: async () => "auto", asked: unused, settled: unused },
    evidence: { ...!job && { connectOutbox(port: DeliveryOutbox) { calls.push("connected"); outbox = port; } }, resolve: async (_, refs) => ({ status: "resolved", sources: refs.map(source) }),
      validate: async () => ({ status: "current" }),
      async publish(subject, event) {
        if (!retained || !helper?.child || !same(subject, facts(helper).scope) ||
          !same(event, retained.event) || !same(event.audience, [helper.child.agent.id])) throw Error("delivery");
        const deliveryDigest = hash(retained);
        let duplicate = false;
        await s.env.store.update(subject, "fixture/" + event.id, old => {
          if (old && old !== deliveryDigest) throw Error("changed");
          duplicate = !!old;
          return deliveryDigest;
        });
        const status = duplicate ? "duplicate" : "recorded";
        deliveries.push(status);
        if (lost) throw Error("lost");
        if (replaced) parent = { ...parent!, custody: ref("swapped") };
        return { ...event, status, deliveryDigest };
      } },
    contracts: { connect() {},
      registry: async () => ({ rev: "r", actions: job ? [] : ["reply.release"], roles: [], predicates: [] }),
      async prepare(s, intent, action, proof) {
        if (job || action !== "reply.release" || !bindingRev || proof.bindingRev !== bindingRev) return unused();
        const id = hash([s, intent, action, bindingRev]);
        decisions.set(intent.op, { state: "unresolved", fence: id });
        return { prepared: true, checks: [], fence: { id, action, scope: s.path, op: intent.op,
          index: intent.index, basis: intent.basis, grant: s.grant, bindingRev, pinned: [] } };
      },
      async decision(_, op) { return decisions.get(op); },
      async finish(_, op, __, decision) {
        if (decisions.get(op)?.fence !== decision.fence) return unused();
        decisions.set(op, decision);
        return decision;
      },
    },
    work: {
      authorize: async (s, _edge, action, limits) => flags.restricted && action === "join"
        ? { allowed: false, reason: "revoked" } : { allowed: true, grant: s.grant, limits },
      resolveRecipient: async (_, recipient) => ({ resolved: true, recipient, generation: "stable" }),
      checkBasis: async () => ({ status: "current" }), record: async (_, e) => ({ ...e, status: "recorded" }),
      assignments: {
        async child(child, capture) {
          if (job || !invocation || invocation !== key(scope(), child.parent, child.task) ||
              child.run !== lead.run || child.parent !== lead.conversation || child.call !== "given" ||
              child.role !== "task" || child.agent.parent !== lead.agent.id || !child.agent.id || child.agent.id === lead.agent.id ||
              child.agent.definition !== "helper" || !child.kept || child.slot !== 0 || child.fork ||
              !same(child.scope, req.scope) || helper && !same(helper.child, child)) return;
          helper ??= { child, use: { kind: "evidence", action: "record", target: ref("child") }, checkpoint: invocation,
            origin: { assignment: "task", run: lead.run, session: req.scope.session, attempt: "first",
              conversation: String(child.conversation) } };
          storage.run(helper, capture);
        },
        async saved(child) {
          if (!same(helper?.child, child)) throw Error("custody");
          // Sponsor the saved member as the actual parent under a separate
          // grant. The original request principal is still the assignment owner.
          const supervisor = { ...scope(), principal: lead.agent.id, grant: ref("sponsor") };
          const common = { run: lead.run, limits: ceiling, supervisor, peer: false, owed: false, parent: child.parent,
            expires: Date.now() + 60000 };
          member = { ...common, agent: child.agent, conversation: child.conversation, custody: ref("custody"),
            scope: { ...supervisor, principal: child.agent.id, session: child.session, grant: ref("executor") },
            key: child.agent.id, node: child.agent.id };
          parent = { ...common, scope: supervisor, conversation: child.parent, custody: ref("parent"),
            key: supervisor.session, node: supervisor.principal };
        },
        writer: async owner => job || owner.user === req.scope.user && owner.chat === req.scope.chat &&
          owner.session === req.scope.session ? { store: "store", retryMs: limits.retryMs } : undefined,
        request() { const use = storage.getStore()?.use; return use?.kind === "work" ? use : undefined; },
        edge: (_s, _action, run) => run(),
        async invocation(s) { return { node: s.principal, task: flags.wrongTask ? -1 : storage.getStore()?.task }; },
        // This queue has no separately registered node lookup. The service
        // owner verifies table-backed queue edges in the assignment fixture.
        async member(actor, by) {
          if (by) return;
          if (actor === member?.agent?.id) {
            if (storage.getStore() === helper) calls.push("child-member");
            return member;
          }
          return actor === parent?.scope.principal ? parent : undefined;
        },
        material: async (_, refs) => refs.map(r => ({ name: r.id, text: r.id, source: source(r) })),
        async producer(locator, run) {
          const event = locator.event;
          const target = job ? "helper" : helper!.child!.agent.id;
          const use: AuthorityUse = event ? { kind: "evidence", action: "record",
            target: { ...ref(event.id, event.rev), digest: eventDigest(event) } } :
            { kind: "work", action: locator.action === "record" ? unused() : locator.action,
              target: locator.input ? { ...ref(target), digest: hash(locator) } : ref(target) };
          if (!job) {
            const { issued, settled } = active;
            const saved = await issued.promise;
            if (locator.store !== "store" || !member || locator.assignment !== saved.work.assignment ||
                locator.submission && locator.submission !== saved.submission) throw Error("submission");
            if (locator.input) {
              if (locator.action !== "admit" || !locator.generationTask || locator.conversation !== member.conversation ||
                locator.submission !== saved.submission) throw Error("placement");
              later = { task: locator.generationTask, input: locator.input };
              registered.set(later.task, later.input);
            }
            const executor = locator.input || locator.action === "settle" ? member : undefined;
            const origin = executor ? saved.work : event?.work ?? root;
            const result = await storage.run({ use, executor, source: saved.source, checkpoint: locator.checkpoint, origin },
              () => run(executor?.scope ?? member!.supervisor, use));
            if (locator.action === "settle") { calls.push("settled:" + saved.submission); settled.resolve(); }
            return result;
          }
          return storage.run({ use, checkpoint: locator.checkpoint, origin: event?.work ?? root }, () => run(scope(), use));
        },
      },
    },
  };
  const models = rigModels([s.model]);
  if (!job) producer.turn = async (input, signal) => {
    if (storage.getStore() !== prior || !same(input.scope, scope()) || !same(input.request, req) ||
      !same(input.agent, { id: input.agent.id, definition: req.lead, key: req.lead }) || attached) return;
    admitted = true;
    return { current: () => admitted && !signal.aborted, release() { admitted = false; calls.push("retired"); },
      async enter(session, play) {
        if (!admitted || session.key !== req.scope.session || attached) throw Error("session");
        opened = session;
        lead = attached = { agent: input.agent, run: input.run, scope: req.scope, conversation: session.conversation as ConversationId };
        record.use = { ...prior.use, target: { ...prior.use.target, rev: input.run } };
        await storage.run(record, async () => { await bind(); await play(); });
      } };
  };
  const mount = () => createHarness(env, {
    models: { models: () => models, agentModel: async () => s.model.agentModel("off") },
  });
  let harness = mount();
  close = async () => { release?.(); await harness.close(); };
  const pending = (changes?: Partial<Pin>) => {
    const { scope, actor, origin } = facts(helper!);
    const target = { space: scope.path.space, kind: "coverage", id: actor, rev: scope.generation,
      digest: hash(["coverage", actor, [origin, actor, null]]) };
    return storage.run({ ...helper!, ...changes, use: { kind: "evidence", action: "coverage", target } }, () => outbox.pending(scope));
  };
  const flush = (packet: DeliveryPacket) => {
    retained = packet;
    const { event } = packet;
    const target = { space: "room", kind: "delivery", id: event.id, rev: event.rev, digest: hash(event), part: hash(packet) };
    return storage.run({ ...helper!, use: { kind: "evidence", action: "publish", target } }, () => outbox.flush(facts(helper!).scope));
  };
  const deliver = async (source: Ref) => {
    const first = (await pending())!;
    for (const status of ["offered", "admitted", "request-visible"] as const) {
      const next = (await pending())!;
      expect(next.delivery).toMatchObject({ status, source, request: first.delivery.request });
      if (status === "request-visible") expect(next.delivery.span?.digest).toBe(source.digest);
      expect(await flush(next)).toBe(1);
    }
    return first;
  };
  const originalPacket = async () => {
    const active = member!, root = parent!, child = helper!.child!;
    const packet = (await pending())!;
    expect(packet.delivery).toMatchObject({ recipient: child.agent.id, source: brief, status: "offered" });
    expect(packet.delivery.conversation).toBe(String(child.conversation));
    expect(firstTask).toBe(packet.task);
    expect(packet.input).toBeGreaterThan(0);
    expect(new Set([scope().grant, facts(helper!).scope.grant, active.scope.grant, root.scope.grant].map(r => hash(r))).size).toBe(4);
    await expect(pending({ checkpoint: "other" })).rejects.toThrow("forbidden");
    await expect(pending({ child: { ...child, role: "sub" } })).rejects.toThrow("forbidden");
    const { supervisor } = active;
    for (const change of [{ expires: 1 }, { parent: active.parent + 1 }, { run: "other" },
      { supervisor: { ...supervisor, path: { ...supervisor.path, branch: "other" } } },
      { supervisor: { ...supervisor, grant: scope().grant } }, { scope: { ...active.scope, grant: facts(helper!).scope.grant } }]) {
      member = { ...active, ...change };
      await expect(pending()).rejects.toThrow("forbidden");
    }
    const borrowed = { ...supervisor, grant: scope().grant };
    member = { ...active, supervisor: borrowed };
    parent = { ...root, scope: borrowed, supervisor: borrowed };
    await expect(pending()).rejects.toThrow("forbidden");
    member = active;
    parent = { ...root, scope: { ...root.scope, grant: ref("replacement") } };
    await expect(pending()).rejects.toThrow("forbidden");
    parent = root;
    generationLost = true;
    await expect(pending()).rejects.toThrow("forbidden");
    generationLost = false;
    revoked = true;
    await expect(pending()).rejects.toThrow("forbidden");
    revoked = false;
    expect(deliveries).toEqual([]);
    expect(await pending()).toEqual(packet);
    return deliver(brief);
  };
  const replay = async (first: DeliveryPacket, previous: DeliveryPacket, second: DeliveryPacket) => {
    const active = member!;
    const packet = (await pending())!;
    expect(packet.task).toBe(second.task);
    expect(registered.get(packet.task)).toBe(packet.input);
    expect(packet.delivery.request).toBe(second.delivery.request);
    withdrawn = true;
    await expect(pending()).rejects.toThrow("forbidden");
    withdrawn = false;
    await expect(flush(first)).rejects.toThrow("forbidden");
    await expect(flush({ ...packet, task: previous.task })).rejects.toThrow("forbidden");
    await expect(flush({ ...packet, task: first.task })).rejects.toThrow("forbidden");
    await expect(flush({ ...packet, input: first.input })).rejects.toThrow("forbidden");
    lost = true;
    await expect(flush(packet)).rejects.toThrow("lost");
    lost = false;
    return async () => {
      await harness.close();
      harness = mount();
      expect(await pending()).toEqual(packet);
      member = { ...active, custody: ref("replacement") };
      await expect(pending()).rejects.toThrow("forbidden");
      member = { ...active, scope: { ...active.scope, grant: ref("replacement") } };
      await expect(pending()).rejects.toThrow("forbidden");
      member = active;
      const root = parent!;
      const supervisor = { ...root.scope, grant: ref("other") };
      parent = { ...root, scope: supervisor, supervisor };
      member = { ...active, supervisor };
      await expect(pending()).rejects.toThrow("forbidden");
      parent = root;
      member = active;
      replaced = true;
      await expect(flush(packet)).rejects.toThrow("forbidden");
      replaced = false;
      parent = root;
      expect(await pending()).toEqual(packet);
      await deliver(ref("source"));
      expect(deliveries).toEqual([...Array(13).fill("recorded"), "duplicate", "duplicate", "recorded", "recorded"]);
      for (const source of [brief, ref("next"), ref("source")]) {
        const further = await deliver(source);
        expect(further).toMatchObject(later!);
        expect(further.input).not.toBe(second.input);
      }
      expect(await pending()).toBeUndefined();
    };
  };
  expect(await preview(harness)).toEqual(work ? [...WORK_TOOLS].sort() : []);
  const listed = await harness.definitions.tools(request("blue").scope);
  expect(listed.filter(t => t.name === "artifact_create")).toHaveLength(artifacts ? 1 : 0);
  expect(calls).toEqual(job ? [] : ["connected"]);
  const reopen = async () => {
    await close?.();
    close = undefined;
    return open.call(Seat, { file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: unused });
  };
  const bind = async () => {
    const current = scope();
    const { origin, basis } = facts(record);
    if ("root" in origin) return unused();
    const call = <T>(action: "resolve" | "rebind", args: unknown[], run: () => Promise<T>) =>
      storage.run({ checkpoint: hash(["absent", current.path, origin]),
        use: { kind: "artifact", action, target: artifactTarget(current.path.space, current.generation, action, args) } }, run);
    const result = await call("resolve", [workflow], () => harness.contracts!.resolve(current, workflow));
    if (result.status !== "resolved") throw Error(result.status);
    const selection = { work: origin, basis, workflow, contractDigest: result.digest, comparison: ref("source"),
      state: "empty" as const, proof: ref("source") };
    const bound = await call("rebind", ["choice", null, selection], () => harness.contracts!.rebind(current, "choice", null, selection));
    if (!bound.ok) throw Error(bound.status);
    bindingRev = bound.bindingRev;
  };
  const turn = async (signal = new AbortController().signal) => {
    await s.host.givePrompt(req.scope, { messages: req.prompt });
    const sink: ReplySink = { progress() {}, finish() {}, error() {}, content: unused,
      async accepted(part, span, text) {
        expect(part.run).toBe(lead.run);
        expect(decisions.get(part.decision.receipt.op)).toEqual(part.decision);
        expect(span).toEqual({ from: 0, to: text.length });
        placed.push(text);
        return "placed";
      } };
    return storage.run(prior, () => harness.answer(req, sink, signal));
  };
  const sponsor = async (source = ref("source")) => {
    const op = "sponsor-" + source.id;
    active = assignment();
    sources.unshift(source);
    if (!member?.agent) throw Error("member");
    const current = member.supervisor;
    const target = member.agent.id;
    const result = await storage.run({ use: { kind: "work", action: "start", target: ref(target) },
      origin: root, source, checkpoint: op }, () => harness.work!.start(current, { op, origin: root,
      basis: { ...facts(record).basis, sources: [source] }, pieces: [{ ...ceiling, target, slot: 0, briefRef: source, material: [],
        reportTo: current.principal }] }));
    if (!result.ok) throw Error(result.cause);
    const input = result.pieces.items[0].current!;
    active.issued.resolve({ source, submission: input.submission, work: { assignment: result.assignment, piece: input.piece,
      attempt: input.attempt, run: lead.run, session: member.scope.session, conversation: String(member.conversation) } });
  };
  const start = async () => {
    const current = scope();
    const parent = attached!.conversation;
    const child = await seat.conversation("helper", seat.own);
    const agent = { id: "helper", parent: attached!.agent.id, definition: "helper" };
    member = { agent, run: attached!.run, parent, supervisor: current, conversation: child, key: agent.id,
      scope: { ...current, session: "child", principal: agent.id }, node: agent.id, custody: ref("child"),
      limits: ceiling, expires: env.clock.now() + 60000, peer: false, owed: false };
    await seat.saveMember(parent, agent.id, { ref: agent, conversation: child, kept: true });
    release = await seat.workTeams!.attach(parent, agent.id, { status: () => "held", resume: unused });
    const result = await storage.run({ use: { kind: "work", action: "start", target: ref(agent.id) },
      origin: root, checkpoint: "create" }, () => harness.work!.start(current, { op: "create", origin: root,
      basis: { scope: current.path, sources: [ref("source")], reads: [], contracts: [workflow] }, pieces: [
        { ...ceiling, target: agent.id, slot: 1, briefRef: ref("brief"), material: [], reportTo: current.principal },
      ] }));
    if (!result.ok) throw new Error(result.cause);
    target = ref(result.assignment, result.rev);
    return { assignment: target.id, rev: target.rev };
  };
  const codec = (generation?: string) => storage.run(record, async () => {
    const lease = await env.authority!.acquire();
    if (!lease) throw Error("lease");
    try { return handles(generation ? { ...lease, scope: { ...lease.scope, generation } } : lease); }
    finally { lease.release(); }
  });
  const cancel = async (id: string) => {
    const current = scope();
    const target = (await harness.jobs.get(current.user, id))!.target!;
    const owner = { ...current, intent: { ...ref("stop"), kind: "intent" } };
    const control = { op: "stop", expectedRev: target.rev, epoch: current.path.epoch, attempt: current.path.attempt, run: id };
    const variant = { kind: "cancelJob" as const, target };
    approved = candidateOf(owner, control, variant);
    observed = { epoch: control.epoch, attempt: control.attempt, run: id, rev: target.rev, generation: current.generation,
      target: id, job: target, members: [actor!] };
    const use: AuthorityUse = { kind: "command", action: "cancelJob", op: control.op, target: { ...ref(id, target.rev), kind: "job" } };
    return storage.run({ ...record, use }, () => harness.live.command!(owner, control, variant));
  };
  const verify = (unit: Effect) => storage.run(record, () => withAuthority(env, scope(), record.use, async binding => {
    let fallback = 0;
    const confirm = () => { fallback++; return true; };
    const other = workDestination(() => ({ confirms: confirm }));
    const held = { ...binding, lease: { ...binding.lease, confirmed: confirm } };
    const proofs = stockProducer(env, () => false, other.destination).producer.proofs(held, seat);
    await seat.harness.commit(async tx => {
      const { intent, receipt } = unit;
      expect(proofs.confirms(scope(), { intent, receipt }, tx)).toBeTrue();
      expect(proofs.confirms(scope(), structuredClone({ intent, receipt }), tx)).toBeTrue();
      expect(proofs.confirms(scope(), { intent, receipt })).toBeFalse();
      expect(proofs.confirms({ ...scope(), generation: "other" }, { intent, receipt }, tx)).toBeFalse();
      expect(proofs.confirms(scope(), { intent, receipt: { ...receipt, destinationRef: undefined } }, tx)).toBeFalse();
      expect(proofs.confirms(scope(), { intent: { ...intent, op: "different" }, receipt }, tx)).toBeFalse();
      expect(proofs.confirms(scope(), { intent, receipt: { ...receipt, prior: [] } }, tx)).toBeFalse();
      expect(proofs.confirms(scope(), { intent, receipt: { ...receipt, seq: "0" } }, tx)).toBeFalse();
      expect(proofs.confirms(scope(), { intent, receipt: { ...receipt, destinationRef: { ...ref("other"), kind: "artifact-effect" } } }, tx)).toBeFalse();
      const stale = stockProducer(env, () => false, other.destination).producer.proofs({ ...held, current: () => false }, seat);
      expect(stale.confirms(scope(), { intent, receipt }, tx)).toBeFalse();
      expect(fallback).toBe(0);
    }, seat.own);
  }));
  return { s, harness, placed, turn, deliver, originalPacket, replay, start, sponsor, get settled() { return active.settled; }, readers, observing: () => observing, reopen, codec, create, cancel, verify, flags, calls, done, scope, operations, storage, seat: () => seat, target: () => target };
}

for (const facets of ["work", "contracts", "neither"] as const)
  test("an enrolled job registers only the selected destinations for " + facets, async () => {
    const f = await fixture(true, [
      async () => {
        if (facets === "contracts") return { pieces: [{ call: "artifact_create", id: "create", args: f.create }] };
        if (facets === "neither") return { pieces: [{ call: "tool_search", id: "search", args: { words: "work_watch" } }] };
        const target = await f.start();
        return { pieces: [{ call: "work_watch", id: "watch", args: { ...target, mode: "passive", changes: ["completed"] } }] };
      },
      { pieces: [{ text: "blue" }] },
    ], facets);
    jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
    expect(await f.done.promise).toBe("done");
    const results = f.s.model.requests[1].messages.filter(m => m.role === "toolResult");
    expect(results.map(m => m.isError)).toEqual([false]);
    const read = snapshot(f.seat(), new Budget({ scan: 16, bytes: 65536 }));
    expect(f.operations.size).toBe(1);
    for (const op of f.operations.keys()) {
      const unit = await read<Effect>(effect, key("store", "intent", op, 0));
      if (facets === "neither") expect(unit).toBeUndefined();
      else {
        expect(unit?.receipt.state).toBe("committed");
        expect(unit?.intent.kind).toBe(facets === "work" ? "work" : "create");
      }
    }
  });

test("an enrolled turn releases one protected reply after a nested work read and a window artifact", async () => {
  const hold = gate();
  const working = gate();
  onTestFinished(() => { working.open(); hold.open(); });
  const f = await fixture(false, [
    { pieces: [{ call: "task", id: "given", args: task }] },
    { pieces: [{ text: "Amber" }] },
    { pieces: [{ hold }, { call: "tool_use", id: "find", args: { name: "work_list", args: {} } }] },
    { pieces: [{ hold: working }, { call: "color_read", id: "read", args: {} }] },
    { pieces: [{ text: "Gold" }] },
    { pieces: [{ text: "Rose" }] },
    async () => ({ pieces: [{ call: "artifact_create", id: "add", args: f.create }] }),
    { pieces: [{ text: "<reply>blue</reply>" }] },
  ]);
  const answer = f.turn();
  await Promise.race([f.s.model.received(3), answer]);
  expect(f.readers).toHaveLength(1);
  expect(f.calls).not.toContain("child-member");
  const first = await f.originalPacket();
  await f.sponsor();
  await f.s.model.received(4);
  expect(f.calls).toContain("child-member");
  expect(f.readers).toHaveLength(2);
  expect(await f.readers[0]!()).toBeUndefined();
  expect(await f.readers[1]!()).toBeDefined();
  working.open();
  await f.settled.promise;
  const second = await f.deliver(brief);
  expect(second.task).not.toBe(first.task);
  expect(second.input).not.toBe(first.input);
  expect(second.delivery.request).not.toBe(first.delivery.request);
  await f.deliver(ref("source"));
  const next = await f.deliver(brief);
  expect(next.task).not.toBe(second.task);
  expect(next.input).toBe(second.input);
  expect(next.delivery.request).not.toBe(second.delivery.request);
  const reopen = await f.replay(first, second, next);
  await f.sponsor(ref("next"));
  await f.settled.promise;
  expect(f.calls.filter(c => c === "read")).toHaveLength(1);
  for (const request of f.s.model.requests.slice(4, 6)) {
    expect(request.messages.filter(m => m.role === "toolResult")).toMatchObject([
      { toolName: "color_read", toolCallId: "read", isError: false },
    ]);
  }
  hold.open();
  const result = await answer;
  expect(f.observing()).toBeFalse();
  const settlements = f.calls.filter(c => c.startsWith("settled:"));
  expect(settlements).toHaveLength(2);
  expect(new Set(settlements).size).toBe(2);
  expect(result.status).toBe("released");
  expect(f.placed).toEqual(["blue"]);
  await reopen();
  expect(f.s.model.requests).toHaveLength(8);
  expect(f.s.model.requests[3].messages.filter(m => m.role === "user").at(-1)?.content).toContain("source");
  expect(f.calls.filter(c => c === "retired")).toHaveLength(1);
  for (const name of ["task", "work_list", "artifact_create"]) {
    expect(f.calls).toContain("plan:" + name);
    expect(f.calls).toContain("dispatch:" + name);
  }
  expect(f.s.model.requests[7].messages.filter(m => m.role === "toolResult").map(m => m.isError)).toEqual([false, false, false]);
  expect(f.calls).toContain("nested:work_list");
  expect(f.calls).toContain("return");
  expect(f.flags.held).toBe(0);
});

test("a job uses the enrolled registry and producer", async () => {
  const f = await fixture(true, [
    { pieces: [{ call: "tool_search", id: "search", args: { words: "work_wait" } }] },
    async () => { await f.start(); return { pieces: [{ call: "work_list", id: "list", args: {} }] }; },
    { pieces: [{ text: "blue" }] },
  ]);
  const job = jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
  expect(job.id).toBeTruthy();
  expect(await f.done.promise).toBe("done");
  expect(f.s.model.requests[2].messages.filter(m => m.role === "toolResult").map(m => m.isError)).toEqual([false, false]);
  expect(f.calls).toContain("dispatch:tool_search");
  expect(f.calls).toContain("enter:work_list");
  expect(f.calls).toContain("return");
});

test("nested work, a subscription and a window artifact retain distinct receipts on reopen", async () => {
  const f = await fixture(true, [
    async () => { await f.start(); return { pieces: [{ call: "tool_use", id: "find", args: { name: "work_list", args: {} } }] }; },
    async () => {
      const target = { assignment: f.target().id, rev: f.target().rev };
      return { pieces: [{ call: "work_watch", id: "watch", args: { ...target, mode: "passive", changes: ["completed"] } }] };
    },
    async () => ({ pieces: [{ call: "artifact_create", id: "add", args: f.create }] }),
    { pieces: [{ text: "blue" }] },
  ]);
  jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
  expect(await f.done.promise).toBe("done");

  expect(f.calls).toContain("nested:work_list");
  expect(f.calls).toContain("enter:work_watch");
  expect(f.calls).toContain("write");
  const seat = f.seat();
  const head = await seat.harness.commit(tx => heads.get(tx, f.target().id), seat.own);
  expect(head?.follows).toHaveLength(1);
  const results = f.s.model.requests[3].messages.filter(m => m.role === "toolResult");
  expect(results.map(m => m.isError)).toEqual([false, false, false]);
  const readActive = snapshot(seat, new Budget({ scan: 16, bytes: 65536 }));
  let original: Effect | undefined;
  for (const op of f.operations.keys()) {
    const unit = await readActive<Effect>(effect, key("store", "intent", op, 0));
    if (unit?.intent.kind === "work") original = unit;
  }
  if (!original) throw Error("work");
  await f.verify(original);
  const handle = (await f.codec()).seal({ kind: "cursor", cursor: "private-fixture" });
  expect(handle).not.toContain("private-fixture");
  const reopened = await f.reopen();
  try {
    const codec = await f.codec();
    expect(codec.open(handle)).toEqual({ kind: "cursor", cursor: "private-fixture" });
    expect(codec.open(handle + "A")).toBeUndefined();
    expect((await f.codec("different")).open(handle)).toBeUndefined();
    expect(codec.open("A".repeat(limits.bytes + 1))).toBeUndefined();
    const read = snapshot(reopened, new Budget({ scan: 16, bytes: 65536 }));
    expect(f.operations.size).toBe(4);
    let artifacts = 0;
    let receipts = 0;
    for (const op of f.operations.keys()) {
      expect(JSON.stringify(results)).not.toContain(op);
      const row = await read<Operation>(effect, key("store", "operation", op));
      expect(row?.phase).toBe("closed");
      expect(row?.fact.custody).toBeTruthy();
      if (row?.fact.tool === "artifact_create") {
        const unit = await read<Effect>(effect, key("store", "intent", op, 0));
        expect(unit?.receipt.state).toBe("committed");
        expect(unit?.receipt.destinationRef?.kind).toBe("artifact-effect");
        artifacts++;
      }
      if (row?.fact.tool !== "work_watch") continue;
      receipts++;
      const unit = await read<Effect>(effect, key("store", "intent", op, 0));
      const scope = f.scope();
      const prior = await memos.read({ seat: reopened, bytes: 65536, reads: 4, verify: [] }, domain(scope), scope.principal, op);
      expect(unit).toEqual(original);
      expect(prior?.assignment).toBe(f.target().id);
      expect(unit?.receipt.state).toBe("committed");
      expect(unit?.receipt.attempt).toBe("first");
      expect(unit?.receipt.prior[0].part).toBe(key((prior?.reply as { receipt: unknown }).receipt));
      expect(JSON.stringify(results)).not.toContain(unit!.receipt.prior[0].digest);
    }
    expect(receipts).toBe(1);
    expect(artifacts).toBe(1);
  } finally { await reopened.close(); }
});

for (const end of ["signal", "stop", "revoked"]) test("a parked job settles one join on " + end, async () => {
  const stop = end === "stop";
  const parked = Promise.withResolvers<{ task: TaskId; join: string }>();
  let watch: Awaited<ReturnType<Seat["harness"]["watchTaskGraph"]>> | undefined;
  const f = await fixture(true, [
    async () => {
      const target = await f.start();
      const seat = f.seat();
      watch = await seat.harness.watchTaskGraph(seat.own);
      watch.start(async frame => {
        if (frame.kind !== "value") return;
        for (const task of Object.values(frame.value.tasks)) {
          if (task.kind !== "pi.tool" || task.state.status !== "sleeping") continue;
          const signal = task.state.signals?.find(s => s.signal === "rph.work-join");
          if (signal) parked.resolve({ task: task.id, join: signal.key });
        }
      });
      return { pieces: [{ call: "work_wait", id: "wait", args: { ...target, kind: "all" } }] };
    },
    { pieces: [{ text: "blue" }] },
  ]);
  const job = jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
  const result = await Promise.race([parked.promise, f.done.promise]);
  await watch?.stop();
  if (typeof result === "string") throw new Error(result);
  const seat = f.seat();
  const target = f.target();
  const state = () => seat.harness.commit(tx => heads.get(tx, target.id), seat.own);
  const head = await state();
  expect(head?.joins[0]?.caller.tool).toBe(result.task);
  const scope = f.scope();
  if (stop) {
    await expect(f.harness.jobs.cancel(scope.user, job.id)).rejects.toThrow("forbidden");
    expect((await f.cancel(job.id)).receipt.state).toBe("effective");
    expect(await f.done.promise).toBe("cancelled");
    expect(f.flags.cleanup).toBe(1);
    expect((await state())?.slots[0].view.state).toBe("queued");
  } else {
    f.flags.restricted = end === "revoked";
    const answer = await f.storage.run({ use: { kind: "work", action: "cancel", target }, origin: root, checkpoint: "end" },
      () => f.harness.work!.cancel(scope, { target: "assignment", op: "stop", assignment: target.id, expectedRev: head!.summary.rev }));
    expect(answer.ok).toBeTrue();
    expect(await f.done.promise).toBe("done");
    expect(f.calls.filter(c => c === "enter:work_wait")).toHaveLength(2);
    const tools = f.s.model.requests[1].messages.filter(m => m.role === "toolResult");
    expect(tools).toHaveLength(1);
    expect(tools[0].isError).toBeFalse();
    if (f.flags.restricted) {
      const body = JSON.stringify(tools[0].content);
      expect(body).toContain("revoked");
      expect(body).not.toContain(target.id);
      expect(body).not.toContain(result.join);
      expect(body).not.toContain("pending");
    }
  }
  expect((await state())?.joins).toHaveLength(0);
  const ended = await seat.harness.commit(tx => joins.get(tx, target.id, result.join), seat.own);
  expect(ended?.join.state).toBe(stop ? "detached" : "interrupted");
});

for (const invalid of ["role", "revoke", "wrongTask", "stale"] as const)
  test("a changed work grant withholds publication at " + invalid, async () => {
    const f = await fixture(true, [
      async () => {
        const target = await f.start();
        f.flags[invalid] = true;
        return { pieces: [{ call: "work_watch", id: "denied", args: { ...target, mode: "passive", changes: ["completed"] } }] };
      },
      { pieces: [{ text: "blue" }] },
    ]);
    jobOf(await f.harness.jobs.start(request("blue").scope, { agent: "keeper", brief: "blue" }));
    expect(await f.done.promise).toBe("done");
    const seat = f.seat();
    const head = await seat.harness.commit(tx => heads.get(tx, f.target().id), seat.own);
    expect(head?.follows).toHaveLength(invalid === "stale" ? 1 : 0);
    const result = f.s.model.requests[1].messages.find(m => m.role === "toolResult");
    expect(result?.isError).toBeTrue();
    expect(JSON.stringify(result?.content)).not.toContain(f.target().id);
    if (head?.follows[0]) expect(JSON.stringify(result?.content)).not.toContain(head.follows[0].watch.id);
  });
