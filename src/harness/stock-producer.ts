// §5.revisions. Join a live authenticated producer to the specific Pi
// generation, submission and (when present) tool checkpoint on its seat.
import { LiveDoc, NestedCallDoc, ResetEntry, type ConversationId, type EntryId, type TaskId, type ToolTaskCheckpoint, type ToolTaskInput, type Tx } from "@earendil-works/pi-durable";
import type { ExecutorScope } from "../contract/executor";
import type { AgentRef, AssignmentMember, AuthorityLease, Environment, Ref, SourceMaterial, ToolAdmission, TrustedScope } from "../contract";
import type { ProducerCall, ProducerLeadSession, ProducerPart, ProducerTurn, ProducerTurnAdmission } from "../contract/producer";
import type { TraceRecorder } from "../durable/trace";
import { KEYS, type Seat } from "../durable/seat";
import { FOUND_FAILED, FOUND_READ } from "../durable/work";
import type { Seats, SeatSettings } from "../durable/seats";
import { isStoredSessionDoc, SESSION_DOC, type PiSessionStore } from "../durable/session-record";
import { charge, current as indexed, get, key as indexKey, source } from "../durable/read-index";
import { attempts, decode, digest as workDigest, heads, locate, materials } from "../work/records";
import { ownedInput } from "../work/pi";
import { INPUT } from "../durable/view";
import { inboxEntryOf, SAID, saidDataOf } from "../durable/said";
import { inboxText, type InboxEntry } from "../standing/inbox";
import type { RequestPart } from "../evidence/request";
import { LeadBriefing, leadBriefings } from "../evidence/briefing";
import { bounded, check, digest as textHash, Documents, effect, key, type Budget, type Read } from "../evidence/storage";
import type { Operation } from "../evidence/operations";
import type { EvidenceTransaction } from "../evidence/transaction";
import { toolFact, type ProtectedCall } from "../evidence/tools";
import { refsOf, requestGeneration } from "../evidence/transaction";
import { currentWith, digest, named, pinLease, reference, same, sameScope, validBasis, withAuthority } from "./authority";
import type { EvidenceProducer } from "./stock-evidence";
import type { StockReads } from "./stock-reads";

// Re-render once with distinct field markers. Neither a heading nor a
// repeated/omitted field establishes where an attachment landed.
function inboxOffsets(inbox: import("../files/api").PromptPart | undefined, item: InboxEntry, value: string) {
  const token = crypto.randomUUID();
  const texts = [item.text, ...item.attached.map(a => a.text)];
  const layout = inboxText(inbox, [{ ...item, text: token + "0:",
    attached: item.attached.map(({ name }, i) => ({ name, text: token + (i + 1) + ":" })) }]);
  const offsets: number[] = [];
  let at = 0, previous = 0;
  for (const match of layout.matchAll(new RegExp(token + "([0-9]+):", "g"))) {
    const prefix = layout.slice(previous, match.index);
    const i = Number(match[1]);
    if (!value.startsWith(prefix, at) || !value.startsWith(texts[i], at + prefix.length)) return [];
    at += prefix.length;
    offsets[i] = offsets[i] === undefined ? at : -1;
    at += texts[i].length;
    previous = match.index + match[0].length;
  }
  return layout.slice(previous) === value.slice(at) ? offsets : [];
}

function assignment(lease: AuthorityLease) {
  const { agent, actor, origin, scope, run } = lease;
  check(!("root" in origin) && agent && actor === agent.id && named(run) && named(origin.assignment) && named(origin.attempt) &&
    origin.session === scope.session && origin.run === run && origin.attempt === scope.path.attempt &&
    origin.job === agent.job, "forbidden");
  return origin;
}

export async function verifyIncarnation(seat: Seat, user: string, lead: ProducerLeadSession) {
  const actor = lead.standing;
  check(await seat.leadIncarnation(lead.key) === lead.incarnation &&
    (!actor || await seat.standingReader.incarnation(seat, user, actor.key) === actor.incarnation), "forbidden");
}

/** The session head must still designate the admitted turn on this line. */
export async function verifyLead(tx: Tx, turn: string, lead: ProducerLeadSession) {
  const actor = lead.standing;
  if (actor) check((await tx.doc(KEYS, "standing:" + actor.key, 0)).id === actor.conversation, "forbidden");
  const doc = await tx.doc(SESSION_DOC, lead.key, null);
  const row = isStoredSessionDoc(doc) && doc.turns[turn];
  check(row && row.id === lead.turnId && row.turn === turn && row.conversationId === lead.conversation &&
    row.firstEntryId === lead.firstEntry && doc.activeConversation === lead.conversation && doc.newestRun === turn, "forbidden");
}

export function custody(lease: AuthorityLease) {
  return key(lease.scope, lease.store, lease.root, lease.agent, lease.run, lease.actor, lease.checkpoint, lease.origin, lease.basis);
}

function mapping({ call: _call, fallback: _fallback, role: _role, ...part }: ProducerPart) {
  return part;
}

function input(call: ProtectedCall, op: string, ids: { invocation: string; parent?: string }): ProducerCall {
  const { tool, args, gateArgs, ctx, permission } = call;
  check(tool.tier && tool.from && ctx.pi, "forbidden");
  return structuredClone({ name: tool.name, tier: tool.tier, from: tool.from, requiredRight: tool.right, switchable: tool.switchable,
    args, gateArgs, op, invocation: ids.invocation, parent: ids.parent,
    permission, permissions: ctx.permissions, right: ctx.right, actions: tool.admission?.actions });
}

export async function toolCheckpoint(tx: Tx, conversation: Operation["fact"]["conversation"], taskId: TaskId,
  name: string, id: string, limit: number, parent?: { task: number; call: string; keyDigest: string }) {
  const task = await tx.task(taskId);
  check(task?.conversationId === conversation && task.kind === "pi.tool" && !task.abortRequested &&
    task.state.status === "running", "forbidden");
  const info = task.input as ToolTaskInput;
  const checkpoint = task.state.checkpoint as ToolTaskCheckpoint;
  check(checkpoint.phase === "execute", "forbidden");
  const live = await tx.doc(LiveDoc, conversation);
  const slots = parent ? live.nestedTools : live.tools;
  check(slots && slots.length <= limit, "unknown");
  const slot = slots.find(s => s.taskId === taskId);
  check(slot && slot.callId === id && (checkpoint.tool ?? slot.name) === name && slot.status === "running", "forbidden");
  if (parent) {
    check(info.kind === "nested" && info.parent === parent.task && info.parentCallId === parent.call &&
      key(info.key) === parent.keyDigest && info.call.id === id, "forbidden");
  } else {
    check(info.kind === "model" && info.callId === id && !info.unoffered, "forbidden");
    const entry = await tx.entry(info.assistant);
    check(entry?.conversationId === conversation && entry.kind === "pi.assistant", "forbidden");
  }
  return { task, checkpoint };
}

type Tools = ReturnType<EvidenceProducer["tools"]>;
export type Destination = Pick<ReturnType<EvidenceProducer["proofs"]>, "confirms" | "decide"> & {
  pendingSpeech?(tx: Tx): ReturnType<EvidenceProducer["proofs"]>["confirms"] | undefined;
  inspect?(tx: Tx, writer: import("../evidence/transaction").EvidenceTransaction, op: string): Promise<void>;
  local?(op: string, index: number): Promise<boolean>;
  approved?(ref: Ref): boolean;
  prepare?: Tools["prepare"];
  refused?: Tools["refused"];
  reconcile?: Tools["reconcile"];
};

// Only the loop opened for the exact placed item can use this temporary
// writer grant. It cannot enroll another standing actor on the same seat.
export const placedWriters = new WeakMap<import("../loop").WorkMaker,
  (lease: AuthorityLease, seat: Seat) => Promise<boolean>>();

export function stockProducer(env: Environment, closing: () => boolean,
  destination?: (...args: Parameters<EvidenceProducer["proofs"]>) => Destination, recorder?: TraceRecorder) {
  const authority = env.authority!;
  const port = authority.producer;
  const handoff = port?.turn;
  const job = port?.job;
  const assign = port?.assignJob;
  check(!assign || job, "forbidden");
  const capture = port?.capture;
  const acquire = authority.acquire;
  const facet = port?.contractTools;
  const owner = env.owner;
  const live = owner?.live;
  const registration = facet && structuredClone(facet.registration);
  const leads = new Map<string, { agent: string; session: ProducerLeadSession; current(lease: AuthorityLease): boolean;
    owns(operation: Operation): boolean }>();
  const workPort = env.work;
  const assignments = workPort?.assignments;
  const enroll = assignments?.child;
  const member = assignments?.member;
  const material = assignments?.material;
  const recordOf = port?.record;
  const evidence = env.evidence;
  const resolveSources = evidence?.resolve;
  const observe = authority.seat;
  const outbox = env.evidence?.connectOutbox;
  const ready = () => !closing() && env.authority === authority && authority.producer === port;
  const briefingOf = (lease: AuthorityLease) => {
    const lead = lease.run && leads.get(lease.run);
    return lead && lead.agent === lease.actor ? leadBriefings.get(lead.session) : undefined;
  };
  const enrolled = (lease: AuthorityLease, session?: ProducerLeadSession) => {
    const lead = lease.run && leads.get(lease.run);
    if (!lead || lead.agent !== lease.actor) return !session;
    return lead.current(lease) &&
      (lease.use.kind !== "evidence" || lease.use.action !== "record" || same(lead.session, session));
  };
  const request = (lease: AuthorityLease, opening?: ProducerLeadSession) => {
    assignment(lease);
    const record = port?.record();
    check(ready() && record && named(record.role) && named(record.session) &&
      record.parts.length <= lease.limits.scan && record.withdrawn.length <= lease.limits.scan, "forbidden");
    bounded(record, lease.limits.bytes);
    check(opening ? same(record.lead, opening) : enrolled(lease, record.lead), "forbidden");
    if (!opening) {
      const briefing = briefingOf(lease);
      check(briefing ? record.briefing && same(record.briefing, briefing.expected) &&
        briefing.current(record.withdrawn) : record.briefing === undefined, "stale");
    }
    check(!record.proofs || record.proofs.length <= lease.limits.scan &&
      record.proofs.every(ref => reference(ref, lease.scope.path.space)), "forbidden");
    return record;
  };

  async function active<T>(run: (lease: AuthorityLease) => Promise<T>) {
    check(ready(), "forbidden");
    const lease = await authority.acquire();
    check(lease, "forbidden");
    try {
      check(lease.current(), "forbidden");
      const result = await run(lease);
      check(ready() && lease.current(), "forbidden");
      return result;
    } finally { lease.release(); }
  }

  const producer: EvidenceProducer = {
    job: port && job ? {
      assign: assign?.bind(port),
      open: job.bind(port),
      current: () => ready() && port.job === job && port.assignJob === assign && port.capture === capture && port.record === recordOf &&
        authority.acquire === acquire && env.evidence === evidence && env.owner?.live === live,
    } : undefined,
    custody,
    capture() {
      const capture = port?.capture();
      return async run => {
        check(ready() && capture, "forbidden");
        return capture(run);
      };
    },
    enter(caller, stage, run) {
      return active(async lease => {
        const { scope, use } = lease;
        const record = request(lease);
        check(use.kind === "evidence" && use.action === "record" && record.session === caller.session &&
          record.role === caller.role && same(lease.agent, caller.agent) && lease.run === caller.run, "forbidden");
        if (stage.kind === "request") check(Number.isSafeInteger(stage.request.call) && stage.request.call > 0, "forbidden");
        return run(scope, use.target, custody(lease));
      });
    },
    async owns({ lease, current }, caller, loop, seat) {
      const placed = placedWriters.get(loop);
      if (placed) return caller.role === "stretch" && caller.conversation === loop.conversation && current() && await placed(lease, seat) && current();
      const { use, run, scope, origin } = lease;
      if (use.kind !== "evidence" || use.action !== "record" || use.target.kind !== "talk" ||
        use.target.id !== scope.session || use.target.rev !== run || !origin.assignment || origin.talk !== scope.session ||
        loop.conversation !== caller.conversation || caller.role !== "lead") return false;
      const name = scope.chat === undefined ? `talk:${caller.agent.definition}` : `talk:${scope.session}:${caller.agent.definition}`;
      return await seat.find(name, seat.own) === caller.conversation &&
        await get(seat, indexKey("talk-admission", source(scope), run)) === lease.checkpoint && current();
    },
    async authenticate({ binding, seat, service, prepareChild }, caller, stage) {
      const { lease } = binding;
      const work = assignment(lease);
      const record = request(lease);
      const { conversation } = caller;
      check(record.session === caller.session && record.role === caller.role &&
        (work.conversation === String(conversation) || !work.conversation && work.talk === lease.scope.session &&
          lease.use.kind === "evidence" && lease.use.target.kind === "talk"), "forbidden");
      if (record.lead) await verifyIncarnation(seat, lease.scope.user, record.lead);
      const identity = await seat.harness.commit(async tx => {
        if (record.lead) {
          check(lease.scope.turn && (record.lead.standing ?? record.lead).conversation === conversation &&
            record.lead.key === lease.scope.session, "forbidden");
          await verifyLead(tx, lease.scope.turn, record.lead);
        }
        const generation = await requestGeneration(tx, conversation);
        if (stage.kind === "tool") {
          const { api } = stage.call.ctx.pi!;
          const parent = api.parent;
          const { task, checkpoint } = await toolCheckpoint(tx, conversation, api.taskId, stage.call.tool.name, api.callId,
            lease.limits.scan, parent && { task: parent.taskId, call: parent.callId, keyDigest: key(parent.key) });
          check(same(checkpoint.arguments, stage.call.args) && same(checkpoint.wake ?? null, api.wake ?? null) &&
            same(checkpoint.checkpoint ?? null, api.checkpoint ?? null) &&
            (!stage.admission || task.memos?.["rph.effect.op"] === stage.admission.op), "forbidden");
          const op = task.memos?.["rph.effect.op"];
          if (named(op)) await destination?.(binding, seat).inspect?.(tx, service.transaction(lease.scope, tx), op);
        }
        let sponsored = false;
        if (outbox && stage.kind === "request" && lease.agent?.parent && lease.actor === lease.scope.principal) {
          const row = await tx.submission(generation.input);
          sponsored = row?.type === "input" && !!row.requestId && await ownedInput(tx, conversation, row.requestId, generation.input);
        }
        check(binding.current() && enrolled(lease, record.lead), "forbidden");
        return { stamp: key(custody(lease), record, conversation, generation.task, generation.input), sponsored,
          ...generation };
      }, seat.own);
      // Launch predates the saved notification. Only sponsored input can
      // require an executor registration before the child starts running.
      if (!identity.sponsored) return identity.stamp;
      check(prepareChild, "forbidden");
      return key(identity.stamp, await prepareChild({ conversation, task: identity.task, input: identity.input }));
    },
    effect(scope, use, run) {
      check(port?.effect && ready(), "forbidden");
      return port.effect(structuredClone(use), () => active(async lease => {
        check(sameScope(lease.scope, scope) && same(lease.use, use), "forbidden");
        assignment(lease);
        return run();
      }));
    },
    recovery(source, run) {
      check(port && ready() && "scope" in source, "forbidden");
      return port.recover(source.op, source.index, () => active(async lease => {
        check(sameScope(source.scope, lease.scope) && lease.use.kind === "recover" &&
          lease.use.op === source.op && lease.use.index === source.index, "forbidden");
        assignment(lease);
        return run(lease.scope, lease.use);
      }));
    },
    async original({ service, binding }, op) {
      const { lease } = binding;
      const row = await service.recover(lease.scope, op, w => w.operation(op));
      check(row && row.fact.custody === custody(lease) && same(row.admission.work, lease.origin) &&
        same(row.admission.basis, lease.basis) && row.admission.invocation === key(lease.scope, row.fact.conversation, row.fact.task) &&
        await service.taskOperation(lease.scope, row.fact.conversation, row.fact.task) === op, "forbidden");
    },
    withdrawn: binding => request(binding.lease).withdrawn,
    async edit({ binding }, input) {
      const briefing = briefingOf(binding.lease);
      check(briefing && binding.current(), "forbidden");
      await briefing.replace(input);
      check(binding.current() && briefing === briefingOf(binding.lease), "stale");
      request(binding.lease);
    },
    async request(binding, caller, point, projection) {
      const { lease } = binding;
      const parts = request(lease).parts.filter(p => p.call === point.call && p.fallback === point.fallback);
      for (const p of parts) {
        check(named(p.id) && projection.messages[p.position.message]?.role === p.role, "unknown");
      }
      return { request: key(custody(lease), caller.conversation, point, crypto.randomUUID()), parts: parts.map(mapping),
        briefing: briefingOf(lease) };
    },
    target(scope, action) {
      return active(async lease => {
        check(sameScope(scope, lease.scope) && lease.use.kind === "evidence" && lease.use.action === action, "forbidden");
        return structuredClone(lease.use.target);
      });
    },
    proofs(binding, seat, launch) {
      const local = destination?.(binding, seat);
      const { lease } = binding;
      const { use, origin, scope, actor, basis } = lease;
      const record = use.kind === "evidence" && use.action === "record" ? request(lease) : undefined;
      bounded(basis, lease.limits.bytes);
      check(basis.sources.length + basis.contracts.length + 3 * basis.reads.length <= lease.limits.scan, "overloaded");
      const grants = new Set([scope.grant, ...refsOf(basis), ...record?.proofs ?? []].map(r => key(r)));
      const reads = new Set(basis.reads.map(r => key(r)));
      const parts = new Set<string>();
      const fields = new Set<string>();
      const alternatives = new Set<string>();
      for (const p of record?.parts ?? []) {
        parts.add(key(mapping(p)));
        fields.add(key(p.material.source, p.position.part));
        if (p.position.alternative) alternatives.add(key(p.material.source, p.position.part, p.position.alternative));
      }
      // Supplemental proof is scoped to a sponsored delivery on this
      // operation. It never changes the basis of the original launch.
      let replay: { session: string; role: string; refs: Set<string>; stamp: string } | undefined;
      function replayProof() {
        const issuer = request(lease);
        const stamp = key(issuer);
        check((issuer.role === "task" || issuer.role === "sub") && (!replay || stamp === replay.stamp), "forbidden");
        return replay ??= { session: issuer.session, role: issuer.role, stamp,
          refs: new Set(issuer.proofs?.map(ref => key(ref))) };
      }
      const visible = (ref: Ref) => grants.has(key(ref)) || use.kind === "effect" && local?.approved?.(ref) === true;
      // Stock evidence surrounds allows and current with the operation's
      // binding. Pin the original enrollment, not a result of checking it.
      const pin = record?.briefing && { owner: briefingOf(lease), stamp: digest(record.briefing) };
      const attached = () => ready() && port?.record === recordOf && env.evidence === evidence &&
        evidence?.resolve === resolveSources && !!pin?.owner && briefingOf(lease) === pin.owner;
      const registered = () => {
        if (!pin) return ready() && enrolled(lease, record?.lead);
        if (!attached()) return false;
        // request rechecks the live lead, custody and withdrawals after
        // calling the producer. Do not walk that same lead twice here.
        const current = request(lease);
        return attached() && current.role === "stretch" && current.session === current.lead?.standing?.session &&
          !!current.briefing && digest(current.briefing) === pin.stamp;
      };
      const live = () => binding.current() && registered();
      const installed = () => live() && env.work === workPort && workPort?.assignments === assignments &&
        assignments?.member === member && authority.seat === observe && env.evidence?.connectOutbox === outbox;

      // A binding lives for a single operation. Resolve external membership
      // before entering Pi and keep its issuer live through the writer.
      let prepared: AssignmentMember | undefined;
      let supervisorRecord: AssignmentMember | undefined;
      let owner: ReturnType<NonNullable<typeof observe>>;
      let generationOwned: (() => boolean) | undefined;
      type Generation = { conversation: ConversationId } & Awaited<ReturnType<typeof requestGeneration>>;
      let sponsor: Generation | undefined;
      // The supervisor is a separately registered root. Read it outside Pi,
      // then compare the same held registration again after publication.
      async function prepareSupervisor(route: AssignmentMember) {
        check(assignments && member && installed() && lease.agent?.parent, "forbidden");
        const root = await member.call(assignments, lease.agent.parent);
        check(root && installed(), "forbidden");
        bounded(root, lease.limits.bytes);
        check(sameScope(root.scope, route.supervisor) && (!supervisorRecord || same(supervisorRecord, root)), "forbidden");
        supervisorRecord = structuredClone(root);
      }
      async function prepareChild(generation?: Generation) {
        check(outbox && lease.agent?.parent && lease.agent.id === actor && actor === scope.principal && use.kind === "evidence" &&
          (generation ? record && (record.role === "task" || record.role === "sub") :
            use.action === "publish" || use.action === "coverage") &&
          installed() && assignments && member && observe, "forbidden");
        const result = await member.call(assignments, actor);
        check(installed() && result, "forbidden");
        bounded(result, lease.limits.bytes);
        check(!prepared || same(prepared, result), "forbidden");
        prepared = structuredClone(result);
        if (supervisorRecord || generation && launch &&
          (await seat.harness.snapshot(effect, launchId(launch.parent, launch.task, launch.slot), seat.own))?.value)
          await prepareSupervisor(prepared);
        if (replay) replayProof();
        owner = observe.call(authority, { user: scope.user, chat: scope.chat, session: lease.root });
        if (generation) {
          sponsor = generation;
          const { task, conversation } = generation;
          const witness = owner;
          const compare = witness?.work;
          generationOwned = () => !!witness && witness === owner && witness.work === compare && (compare
            ? compare.call(witness, { kind: "task", key: { kind: "generation", task, conversation } }) === "live"
            : witness.check({ kind: "generation", task, conversation }) === "owned");
          check(generationOwned(), "forbidden");
        }
        return supervisorRecord ? key(prepared, supervisorRecord) : key(prepared);
      }

      function enrollment(budget: Budget, conversation: number) {
        budget.visit();
        const route = prepared;
        check(route && installed(), "forbidden");
        budget.consume(route);
        const { parent, supervisor, scope: executor, expires } = route;
        const { agent, run } = lease;
        const target = { ...supervisor, session: executor.session, principal: actor, grant: executor.grant };
        // A root assignment has no attempt. The child producer has its own
        // attempt, already pinned by assignment() and the request seal.
        const path = { ...supervisor.path, attempt: scope.path.attempt };
        check(agent && named(agent.parent) && agent.parent !== actor && agent.id === actor && actor === scope.principal &&
          Number.isSafeInteger(expires) && env.clock.now() < expires && route.peer === false && same(route.agent, agent) &&
          route.run === run && route.conversation === conversation && named(route.key) && named(route.node) &&
          Number.isSafeInteger(parent) && parent > 0 && parent !== conversation &&
          supervisor.principal === agent.parent && reference(supervisor.grant, scope.path.space) &&
          reference(route.custody, scope.path.space) && reference(executor.grant, scope.path.space) &&
          executor.principal === actor && named(executor.session) && !same(scope.grant, supervisor.grant) &&
          !same(scope.grant, executor.grant) && !same(supervisor.grant, executor.grant) &&
          (supervisor.path.attempt === undefined || supervisor.path.attempt === scope.path.attempt) &&
          sameScope({ ...supervisor, path }, { ...scope, principal: agent.parent, grant: supervisor.grant }) &&
          sameScope(executor, target), "forbidden");
        return route;
      }

      // The turn's assignment principal can differ from the parent actor
      // who later sponsors work. Pin the admitted operation while its own
      // lead is still held. A later issuer can compare it, never execute it.
      const launchId = (parent: number, task: number, slot: number) =>
        key(lease.store, "child-launch", parent, task, slot);
      async function original(read: Read, parent: number, task: number, call: string, role: string) {
        const link = await read<{ op: string; invocation: string }>(effect, key(lease.store, "invocation", parent, task));
        check(link && named(link.op), "forbidden");
        const op = await read<Operation>(effect, key(lease.store, "operation", link.op));
        check(op && (op.phase === "dispatched" || op.phase === "closed"), "forbidden");
        const { admission, fact } = op;
        const issued = admission.scope;
        const talk = admission.work.talk === scope.session && admission.work.session === scope.session &&
          !scope.turn && !issued.turn && !admission.work.job && role === "task" && !admission.parent && !fact.parent;
        check(admission.op === link.op && admission.invocation === link.invocation &&
          link.invocation === key(issued, parent, task) && fact.task === task && fact.call === call &&
          fact.tool === (role === "task" ? "task" : "delegate") && fact.conversation === parent &&
          named(fact.custody) && admission.work.run === lease.run &&
          (admission.work.conversation === String(parent) || talk && admission.work.conversation === undefined) &&
          sameScope(scope.chat === undefined ? { ...issued, chat: undefined } : issued, { ...scope, principal: issued.principal, grant: issued.grant }) &&
          issued.chat === scope.chat && !same(issued.grant, scope.grant), "forbidden");
        return op;
      }
      const seal = (pin: unknown, op: Operation) => key(pin, op.admission, op.fact);
      const initial = (pin: unknown, task: number, input: number, proof?: string) =>
        proof === undefined ? key("launch", pin, task, input) : key("launch", pin, task, input, proof);

      async function verifyTalkTask(tx: Tx, budget: Budget, launch: import("../work/children").ChildPin, op: Operation,
        reporter: NonNullable<Awaited<ReturnType<Tx["task"]>>>, placed: NonNullable<Awaited<ReturnType<Tx["submission"]>>>,
        saved: { parent?: unknown; task?: unknown }, index: number) {
        const { admission, fact } = op;
        const issued = admission.scope;
        // The Talk account admitted the parent. The parked caller
        // identifies the acting Assistant and the exact admitted
        // helper, whose position need not be the requested slot.
        const state = reporter.state;
        check(state.status === "sleeping" && placed.notify, "forbidden");
        const cp = state.checkpoint as ToolTaskCheckpoint;
        budget.consume(cp);
        check(cp.phase === "parked" && cp.checkpoint &&
          !admission.parent && !fact.parent && op.phase === "dispatched" &&
          reporter.memos?.["rph.effect.op"] === admission.op && reporter.memos?.["rph.effect.identity"] === fact.identity &&
          op.parked && "checkpoint" in op.parked && op.parked.checkpoint === key(cp.checkpoint) &&
          key(cp.arguments) === fact.argsDigest, "forbidden");
        const parked = cp.checkpoint as unknown as {
          rphHelper: number; tool: string; kind: string; callId: string; caller: AgentRef;
          parent: { run: string; agent: string; call: string }; pieces: { helper?: number }[];
          helpers: { key: string; requestId: string; conversation: number; agent: AgentRef; session: string;
            kept: boolean; task: string; operation: string; pieceIndex: number; fork?: boolean }[];
        };
        budget.visit();
        const slots = (await tx.doc(LiveDoc, reporter.conversationId)).tools;
        check(slots && slots.length <= lease.limits.scan, "forbidden");
        budget.visit(slots.length);
        const slot = slots.find(s => s.taskId === reporter.id);
        check(slot?.status === "sleeping" && !slot.unoffered && slot.callId === fact.call &&
          (cp.tool ?? slot.name) === fact.tool && !op.parked.timer && state.until === undefined &&
          state.signals?.length === op.parked.signals.length &&
          same(state.signals.map(s => key(s.signal, s.key)), op.parked.signals), "forbidden");
        const { caller, helpers, pieces } = parked;
        const helper = helpers?.[index];
        check(parked.rphHelper === 1 && parked.tool === "task" && parked.kind === "task" &&
          parked.callId === launch.call && caller?.id === launch.agent.parent && !caller.parent && !caller.job &&
          same(parked.parent, { run: launch.run, agent: caller.id, call: launch.call }) &&
          same(saved.parent, parked.parent) && Array.isArray(helpers) && Array.isArray(pieces) &&
          pieces[launch.slot]?.helper === index && helper?.pieceIndex === launch.slot &&
          helper.key === placed.notify.key && helper.requestId === placed.requestId && helper.conversation === launch.conversation &&
          same(helper.agent, launch.agent) && helper.session === launch.session && helper.kept === true &&
          helper.task === saved.task && helper.operation === launch.role && !!helper.fork === launch.fork &&
          admission.work.session === scope.session && admission.work.attempt === scope.path.attempt &&
          issued.principal !== actor && !admission.work.job && !issued.turn, "forbidden");
        const name = scope.chat === undefined ? `talk:${caller.definition}` : `talk:${scope.session}:${caller.definition}`;
        budget.visit(2);
        const checkpoint = await indexed<string>(tx, indexKey("talk-admission", source(issued), launch.run));
        check(named(checkpoint) && (await tx.doc(KEYS, name, 0)).id === launch.parent &&
          fact.custody === key(issued, lease.store, lease.root, caller, launch.run, caller.id, checkpoint,
            admission.work, admission.basis) && installed(), "forbidden");
      }

      async function verifiedLaunch(read: Read, route: AssignmentMember, pin: unknown,
        task: number, slot: number, call: string, role: string, tx?: Tx) {
        const { parent, supervisor } = route;
        const proof = await read<string>(effect, launchId(parent, task, slot));
        if (proof === undefined) {
          // Only the same principal and grant can use a historical unsealed
          // invocation. A different Talk account must have a live seal.
          const row = await read<{ invocation: string }>(effect, key(lease.store, "invocation", parent, task));
          check(!supervisorRecord && (!route.run || leads.get(route.run)?.agent !== lease.agent?.parent) &&
            row?.invocation === key({ ...supervisor, path: scope.path }, parent, task), "forbidden");
          return;
        }
        const op = await original(read, parent, task, call, role);
        check(proof === seal(pin, op) && !same(op.admission.scope.grant, route.scope.grant) &&
          (op.admission.scope.principal === supervisor.principal || !same(op.admission.scope.grant, supervisor.grant)), "forbidden");
        if (!tx) await prepareSupervisor(route);
        const root = supervisorRecord;
        const issuer = record ?? (tx ? replay : replayProof());
        check(root && issuer?.session === route.scope.session && issuer.role === role, "forbidden");
        read.budget.visit();
        read.budget.consume(root);
        check(root.parent === parent && root.conversation === parent && root.run === lease.run && root.peer === false &&
          named(root.key) && named(root.node) && (!root.agent || root.agent.id === supervisor.principal) &&
          Number.isSafeInteger(root.expires) && root.expires > env.clock.now() && reference(root.custody, scope.path.space) &&
          sameScope(root.scope, supervisor) && sameScope(root.supervisor, supervisor), "forbidden");
        return proof;
      }
      function placementKey(route: AssignmentMember, identity: unknown, task: number, input: number, proof?: string) {
        return proof === undefined ? key(custody(lease), route, identity, task, input) :
          key(custody(lease), route, identity, task, input, proof, supervisorRecord);
      }

      async function savedMember(route: AssignmentMember, budget: Budget, tx?: Tx) {
        budget.visit();
        const id = route.parent as ConversationId;
        const saved = tx ? await seat.workMember(tx, id, actor) : (await seat.readMembers(id))[actor];
        check(saved && installed(), "forbidden");
        const { ref, operation, kept, over, child, parent: caller, session, conversation, fork } = saved;
        const identity = { ref, operation, kept, over, child, caller, session, conversation, fork };
        budget.consume(identity);
        if (child && typeof child === "object" && !Array.isArray(child) && child.brief !== undefined) {
          check(typeof saved.task === "string", "forbidden");
          budget.consume(saved.task);
          check(child.brief && typeof child.brief === "object" && !Array.isArray(child.brief) &&
            textHash(saved.task) === child.brief.task, "forbidden");
        }
        check(kept === true && over === false && (operation === "task" || operation === "sub") &&
          same(ref, lease.agent) && session === route.scope.session && conversation === route.conversation &&
          caller && typeof caller === "object" && !Array.isArray(caller) && caller.agent === lease.agent?.parent &&
          caller.run === lease.run && named(caller.call), "forbidden");
        return { identity, operation, call: caller.call, child, task: saved.task };
      }

      // Resolve material only outside Pi's writer. The comparison belongs
      // to this lease and this request, including each preflight reentry.
      type Field = { entry: EntryId; name: string; material: SourceMaterial; text: string; original: boolean };
      const mapped: Field[] = [];
      const retained: { entry: EntryId; request: string; attempt?: ExecutorScope }[] = [];
      let pinned: ReturnType<NonNullable<typeof seat.workTeams>["sources"]>;
      const sourceCurrent = () => installed() && assignments?.material === material && port?.record === recordOf &&
        env.evidence === evidence && evidence?.resolve === resolveSources &&
        (!sponsor || !!pinned && seat.workTeams?.sources(sponsor.conversation, sponsor.input, sponsor.task) === pinned);
      const assignmentParts: NonNullable<ReturnType<EvidenceProducer["proofs"]>["assignmentParts"]> = async (projection, inbox) => {
        if (!launch?.kept || !outbox || !record || actor !== scope.principal) return [];
        const { limits } = lease;
        const { view, messages, sources } = projection;
        const result: RequestPart[] = [];
        const original = launch.brief;
        const candidates = basis.sources.filter(ref => ref.digest === original?.task);
        const brief = candidates.length === 1 ? candidates[0] : undefined;
        if (sponsor) {
          pinned = seat.workTeams?.sources(sponsor.conversation, sponsor.input, sponsor.task);
          check(pinned && pinned.parts.length <= limits.scan && pinned.executor.executor === actor, "forbidden");
          bounded(pinned.parts, limits.bytes);
        }
        const placed = pinned?.parts ?? [];
        const refs = [...(brief ? [brief] : []), ...placed.map(p => p.material.source)];
        // A later placement can still project older inbox entries. Recover
        // their ordered refs from the registered attempt, never from text.
        const entries = new Map(view.entries.map(e => [e.id, e]));
        const groups: { entry: EntryId; request: string; start: number; count: number; active?: boolean }[] = [];
        if (pinned && placed.length) groups.push({ entry: placed[0].entry, request: pinned.request,
          start: brief ? 1 : 0, count: placed.length, active: true });
        const read = { seat, reads: limits.scan, bytes: limits.bytes, verify: [] };
        for (const [at, entry] of view.entries.entries()) {
          if (entry.kind !== SAID || entry.conversationId !== launch.conversation || placed[0]?.entry === entry.id ||
              !view.contributions[at]?.length) continue;
          bounded(entry.data, read.bytes);
          read.bytes -= Buffer.byteLength(JSON.stringify(entry.data));
          const data = saidDataOf(entry);
          check(data, "unreadable");
          const attempt = await attempts.read(read, data.id);
          retained.push({ entry: entry.id, request: data.id, attempt });
          if (!attempt) continue;
          const { work, executor, submission, ...subject } = attempt;
          check(prepared && installed() && data.to === prepared.key && sameScope(subject, prepared.scope) &&
            executor === actor && submission === data.id && work.conversation === String(entry.conversationId) &&
            work.session === record.session && work.job === lease.agent?.job && (work.run === undefined || work.run === lease.run), "forbidden");
          const state = await heads.read(read, work.assignment);
          check(state && state.source === lease.store && state.summary.assignment === work.assignment, "unreadable");
          check((read.reads -= state.slots.length) >= 0, "overloaded");
          const slot = locate(state, work.piece);
          const attached = await materials.read(read, work.piece);
          check(slot && attached && attached.length === data.attached.length && sourceCurrent(), "unreadable");
          check(refs.length + attached.length + 1 <= limits.scan, "overloaded");
          groups.push({ entry: entry.id, request: submission, start: refs.length, count: attached.length + 1 });
          refs.push(slot.input.briefRef, ...attached);
        }
        if (!refs.length) return [];
        check(refs.length <= limits.scan && sources.length <= limits.scan, "overloaded");
        const allowed = new Set([...basis.sources, ...record.proofs ?? []].map(ref => key(ref)));
        check(refs.every(ref => allowed.has(key(ref))) && assignments && material && sourceCurrent(), "forbidden");
        const response = await material.call(assignments, actor, structuredClone(refs), limits.inputBytes);
        check(sourceCurrent() && response && response.length === refs.length && same(request(lease), record), "forbidden");
        bounded(response, limits.inputBytes);
        const body = structuredClone(response);
        for (const [i, item] of body.entries()) {
          check(same(item.source.source, refs[i]) && named(item.text) && item.text.isWellFormed() &&
            textHash(item.text) === refs[i].digest, "stale");
        }
        const positions = new Map<number, number>();
        for (const [i, src] of sources.entries()) {
          if (src && "entry" in src && !src.entries) positions.set(src.entry, positions.has(src.entry) ? -1 : i);
        }
        function add(entry: EntryId, name: string, index: number, from: number, initial: boolean) {
          const message = positions.get(entry);
          const { source, text } = body[index];
          if (message === undefined || message < 0 || from < 0) return;
          const to = from + text.length;
          const part: RequestPart = { id: key(entry, name, source.source), material: source,
            position: { entry, message, block: 0, part: name, digest: source.source.digest, form: "whole", span: { from, to } } };
          mapped.push({ entry, name, material: source, text, original: initial });
          parts.add(key(part));
          result.push(part);
        }
        // A fixed launch is not the first user text that happens to match.
        // Require the original, unedited Pi contribution and rendered frame.
        if (brief && original && (!view.head || view.head.kind === ResetEntry.kind)) {
          const fixed = view.entries.filter(entry => entry.conversationId === launch.conversation && entry.kind === INPUT &&
            entry.data && typeof entry.data === "object" && !Array.isArray(entry.data) && entry.data.fixed === true &&
            entry.model?.length === 1 && entry.model[0].role === "user");
          const entry = fixed.length === 1 ? fixed[0] : undefined;
          if (entry) {
            const message = positions.get(entry.id) ?? -1;
            const src = sources[message];
            const frame = messages[message]?.content;
            if (src && "entry" in src && src.message === entry.model![0] && typeof frame === "string" &&
                Number.isSafeInteger(original.from) && original.from >= 0) {
              bounded(frame, limits.bytes);
              if (textHash(frame) === original.frame && frame.slice(original.from, original.from + body[0].text.length) === body[0].text)
                add(entry.id, "brief", 0, original.from, true);
            }
          }
        }
        for (const { entry: id, request, start, count, active } of groups) {
          const entry = entries.get(id);
          const message = positions.get(id) ?? -1;
          const src = sources[message];
          const value = messages[message]?.content;
          const items = body.slice(start, start + count);
          if (active) check(placed.every((p, i) => p.entry === id && same(p.material, items[i].source)), "stale");
          let offsets: number[] = [];
          if (entry?.conversationId === launch.conversation && src && "entry" in src && src.message === entry.model?.[0] &&
              messages[message]?.role === "user" && typeof value === "string") {
            bounded([entry.data, value], read.bytes);
            read.bytes -= Buffer.byteLength(value);
            const data = saidDataOf(entry);
            check(data && data.id === request && data.to === prepared?.key && data.text === items[0].text &&
              same(data.attached, items.slice(1).map(({ text, name }) => ({ text, name }))), "stale");
            offsets = inboxOffsets(inbox, inboxEntryOf(data), value);
          }
          for (const [i, item] of items.entries()) {
            const name = active ? placed[i].name : i ? "material-" + i : "brief";
            if (offsets[i] !== undefined && offsets[i] >= 0) add(id, name, start + i, offsets[i], false);
            else {
              // A retained field must match its original binding before reuse.
              check(active, "unknown");
              result.push({ id: key(id, name), material: item.source });
            }
          }
        }
        return result;
      };
      async function bindFields(writer: EvidenceTransaction, conversation: ConversationId, task: unknown) {
        for (const field of mapped) {
          check(sourceCurrent() && (!field.original || task === field.text), "stale");
          if (sponsor && (field.original || field.entry !== pinned?.parts[0]?.entry)) {
            check(await writer.bound(conversation, field.entry, field.name, field.material), "stale");
          } else await writer.part(conversation, field.entry, field.name, field.material, field.text);
          check(sourceCurrent(), "stale");
        }
      }

      return {
        prepareChild,
        assignmentParts,
        async placement(tx, budget, conversation, { task, input }, writer) {
          if (!outbox || !lease.agent?.parent || !record || record.role !== "task" && record.role !== "sub") return;
          budget.visit();
          const placed = await tx.submission(input);
          if (placed?.status !== "placed" || placed.conversationId !== conversation || !placed.notify) {
            check(!mapped.length, "forbidden");
            return;
          }
          budget.visit();
          const reporter = await tx.task(placed.notify.taskId);
          if (!reporter || reporter.abortRequested) {
            check(!mapped.length, "forbidden");
            return;
          }
          if (placed.type === "continue" && reporter.kind === "pi.tool") {
            if (!launch?.kept) return;
            const tool = reporter.input as ToolTaskInput;
            const call = launch.role === "task" ? "task" : "delegate";
            const index = /^helper:(0|[1-9]\d*)$/.exec(placed.notify.key)?.[1];
            budget.visit();
            const saved = await seat.workMember(tx, launch.parent as ConversationId, actor);
            budget.consume(saved?.child ?? null);
            check(installed() && saved?.child && same(saved.child, launch) && launch.custody === custody(lease) &&
              reporter.state.status !== "terminal" && reporter.state.status !== "completing" &&
              launch.conversation === conversation && launch.role === record.role && launch.session === record.session &&
              reporter.conversationId === launch.parent && placed.notify.taskId === launch.task &&
              (tool.kind === "model" ? tool.callId : tool.call.id) === launch.call && index !== undefined &&
              placed.requestId === [call, launch.task, launch.call, index].join(":"), "forbidden");
            await bindFields(writer, conversation, saved.task);
            let proof: string | undefined;
            const lead = leads.get(launch.run);
            if (lead && lead.agent === launch.agent.parent) {
              const docs = new Documents(tx, budget);
              const op = await original(docs.read, launch.parent, launch.task, launch.call, launch.role);
              check(scope.turn && (lead.session.standing ?? lead.session).conversation === launch.parent && lead.owns(op) &&
                op.phase === "dispatched" && reporter.memos?.["rph.effect.op"] === op.admission.op &&
                reporter.memos?.["rph.effect.identity"] === op.fact.identity, "forbidden");
              budget.visit();
              await verifyLead(tx, scope.turn, lead.session);
              proof = seal(launch, op);
              await docs.put(effect, launchId(launch.parent, launch.task, launch.slot), proof);
              check(lead.owns(op) && installed(), "forbidden");
            } else if (!scope.turn && !launch.agent.job && launch.role === "task" && tool.kind === "model") {
              const docs = new Documents(tx, budget);
              const op = await original(docs.read, launch.parent, launch.task, launch.call, launch.role);
              if (op.admission.work.talk === scope.session && op.admission.scope.principal !== launch.agent.parent) {
                check(!tool.unoffered, "forbidden");
                await verifyTalkTask(tx, budget, launch, op, reporter, placed, saved, Number(index));
                proof = seal(launch, op);
                await docs.put(effect, launchId(launch.parent, launch.task, launch.slot), proof);
                check(installed(), "forbidden");
              }
            }
            return initial(launch, task, input, proof);
          }
          if (reporter.kind !== "rph.work") {
            check(!mapped.length, "forbidden");
            return;
          }
          check(placed.type === "input" && placed.requestId && reporter.state.status !== "terminal" &&
            reporter.state.status !== "completing", "forbidden");
          budget.visit();
          const row = await tx.doc(attempts.token, workDigest([placed.requestId]), null);
          check(row.data, "forbidden");
          budget.consume(row.data);
          const attempt = decode<ExecutorScope>(row.data);
          const { executor, submission, work, ...subject } = attempt;
          const route = enrollment(budget, conversation);
          const saved = await savedMember(route, budget, tx);
          budget.visit(2);
          const reporterInput = { assignment: work.assignment, key: placed.notify.key, alarm: false };
          check((launch ? !!saved.child && same(saved.child, launch) : saved.child === undefined) &&
            saved.operation === record.role && same(reporter.input, reporterInput) &&
            await ownedInput(tx, conversation, placed.requestId, input) && seat.workTeams?.accepts(conversation, input, task) &&
            executor === actor && submission === placed.requestId && sameScope(subject, route.scope) &&
            work.session === record.session && record.session === route.scope.session && work.conversation === String(conversation) &&
            named(work.assignment) && named(work.piece) && named(work.attempt) &&
            (work.run === undefined || work.run === lease.run) && work.job === lease.agent.job &&
            route.expires > env.clock.now() && installed(), "forbidden");
          let proof: string | undefined;
          if (launch) {
            proof = await verifiedLaunch(new Documents(tx, budget).read, route, launch,
              launch.task, launch.slot, launch.call, launch.role, tx);
            check(sponsor?.task === task && sponsor.input === input && sponsor.conversation === conversation, "forbidden");
            const pin = seat.workTeams?.sources(conversation, input, task);
            check(pin && pin.request === submission && same(pin.executor, attempt) && same(pin.notify, placed.notify) &&
              pin.parts.every(p => p.entry === placed.entry) && same(pin.custody, route.custody), "forbidden");
            for (const { entry, request, attempt } of retained) {
              budget.visit(3);
              const previous = await tx.submissionByRequest(conversation, request);
              const assigned = previous?.type === "input" && await ownedInput(tx, conversation, request, previous.id);
              if (!attempt) {
                check(!assigned, "unreadable");
                continue;
              }
              check(assigned && previous.entry === entry && previous.conversationId === conversation, "stale");
              budget.visit();
              const prior = await tx.doc(attempts.token, workDigest([request]), null);
              budget.consume(prior.data);
              check(prior.data && same(decode(prior.data), attempt), "stale");
            }
            await bindFields(writer, conversation, saved.task);
          }
          return placementKey(route, saved.identity, task, input, proof);
        },
        async child(origin, delivery, { conversation, task, input, placement, event }, read, tx) {
          const { budget } = read;
          // A child has three separate identities: the sponsoring run, its
          // saved executor route and its own independently issued producer.
          const work = assignment(lease);
          const { agent, run } = lease;
          const { user, chat, session, turn } = scope;
          check(installed() && member && assignments && observe && agent && named(agent.parent) && agent.parent !== actor &&
            actor === scope.principal && actor === delivery.recipient && same(origin, work) && !work.talk &&
            work.conversation === delivery.conversation && work.conversation === String(conversation), "forbidden");
          if (!tx) await prepareChild();
          const held = owner;
          const compare = held?.work;
          const owned = () => {
            if (!installed() || !held || held.work !== compare) return false;
            if (!compare) return held.check({ kind: "generation", conversation, task }) === "owned";
            if (!event) return false;
            const status = compare.call(held, structuredClone({ kind: "delivery", scope, packet: { event, delivery, task, input } }));
            return status === "completed" || status === "live";
          };
          check(owned(), "forbidden");
          const route = enrollment(budget, conversation);
          const { parent, scope: executor, expires } = route;
          const current = () => owned() && env.clock.now() < expires &&
            (!supervisorRecord || env.clock.now() < supervisorRecord.expires);
          check(current(), "forbidden");
          const { identity, operation, call, child } = await savedMember(route, budget, tx);
          let proof: string | undefined;
          if (child !== undefined) {
            check(child && typeof child === "object" && !Array.isArray(child) && child.call === call &&
              child.parent === parent && child.conversation === conversation && child.run === run && child.role === operation &&
              child.kept === true && child.fork === !!identity.fork && child.session === executor.session && same(child.agent, agent) &&
              same(child.scope, { user, chat, session, turn }) && child.custody === custody(lease) &&
              Number.isSafeInteger(child.task) && Number(child.task) > 0 && Number.isSafeInteger(child.slot) &&
              Number(child.slot) >= 0, "forbidden");
            proof = await verifiedLaunch(read, route, child, Number(child.task), Number(child.slot),
              call, operation, tx);
          }
          const first = child && placement === initial(child, task, input, proof);
          if (!first) check(placement === placementKey(route, identity, task, input, proof), "forbidden");
          // New material is not a change of launch custody. Replay requires
          // an independent proof again under this exact coverage/publish lease.
          if (!visible(delivery.source)) {
            const issuer = tx ? replay : replayProof();
            check(child && !first && issuer?.session === executor.session &&
              issuer.role === operation && issuer.refs.has(key(delivery.source)), "forbidden");
            grants.add(key(delivery.source));
          }
          return current;
        },
        allows(_, access) {
          if (!registered() || (replay && recordOf !== port?.record) || (mapped.length && !sourceCurrent()) || (prepared && (!installed() || prepared.expires <= env.clock.now())) ||
            (supervisorRecord && supervisorRecord.expires <= env.clock.now()) || (generationOwned && !generationOwned())) return false;
          if (use.kind === "recover") return access.action === "recover" && access.op === use.op;
          if (use.kind === "effect") return access.action === "recover" ? access.op === use.intent.op :
            access.action === "effect" || access.action === "receipt" ? same(access.intent, use.intent) :
            access.action === "inspect" ? visible(access.ref) : access.action === "record";
          if (use.kind !== "evidence") return false;
          switch (access.action) {
            case "inspect": return visible(access.ref);
            case "record": case "recover": return !!record;
            case "effect": case "receipt": return !!record && same(access.intent.origin, origin) &&
              same(access.intent.basis, basis) && access.intent.actor === scope.principal && !!access.intent.op;
            case "coverage": return use.action === "coverage" && lease.agent?.id === actor && same(access.work, origin) && actor === access.recipient &&
              same(use.target, evidenceTarget(lease, "coverage", [access.work, actor, access.request ?? null]));
            case "delivery": return use.action === "coverage" && lease.agent?.id === actor && same(access.work, origin) && actor === access.delivery.recipient &&
              (visible(access.delivery.source) || actor === scope.principal && !!lease.agent.parent && !!outbox &&
                installed() && (replay ?? replayProof()).refs.has(key(access.delivery.source)));
            case "refresh": return use.action === "refresh" && access.changed.every(visible) &&
              same(use.target, evidenceTarget(lease, "refresh", access.changed));
            case "range": return use.action === "range" ? same(use.target, access.ref) &&
              port?.field?.(access.field) === true : fields.has(key(access.ref, access.field));
            case "outbox": {
              const { event, publish } = access;
              if (event && (!same(event.work, origin) || !event.audience.includes(actor))) return false;
              if (publish && use.action === "publish" && use.target.kind === "event") return event?.kind !== "delivery";
              if (!lease.agent || actor !== lease.agent.id || actor === scope.principal &&
                (!outbox || !member || !observe || !named(lease.agent.parent) || !installed())) return false;
              if (event && (event.kind !== "delivery" || event.audience.length !== 1)) return false;
              return publish ? use.action === "publish" && use.target.kind === "delivery" && named(use.target.part) &&
                (!event || use.target.id === event.id && use.target.rev === event.rev && use.target.digest === digest(event)) :
                use.action === "coverage" && same(use.target, evidenceTarget(lease, "coverage", [origin, actor, null]));
            }
            case "publish": {
              const { event, packet } = access;
              if (use.action !== "publish" || !same(event.work, origin) || event.sourceStore !== lease.store ||
                event.generation !== scope.generation || !same(event.scope, scope.path)) return false;
              if (packet) {
                const work = assignment(lease);
                const conversation = work.conversation === undefined ? work.talk === scope.session :
                  work.conversation === packet.delivery.conversation;
                if (event.kind !== "delivery" || packet.delivery.recipient !== actor ||
                  actor === scope.principal && (!named(lease.agent?.parent) || !installed()) ||
                  !conversation || !visible(packet.delivery.source)) return false;
                bounded(packet, lease.limits.inputBytes);
              } else if (event.kind === "delivery" || !event.audience.includes(actor)) return false;
              return same(use.target, { space: scope.path.space, kind: packet ? "delivery" : "event",
                id: event.id, rev: event.rev, digest: digest(event), part: packet && digest(packet) });
            }
            default: return false;
          }
        },
        current(_, value) {
          return registered() && validBasis(scope, value) && refsOf(value).every(visible) &&
            value.reads.every(r => reads.has(key(r)));
        },
        confirms(requested, proof, tx) {
          if (!live()) return false;
          if ("part" in proof) return proof.recipient === actor && parts.has(key(proof.part));
          if ("alternative" in proof) return proof.recipient === actor && visible(proof.alternative) &&
            alternatives.has(key(proof.source, proof.field, proof.alternative));
          if ("receipt" in proof) {
            if (!same(proof.intent.origin, origin) || !same(proof.intent.basis, basis)) return false;
            // A work refusal may have no destinationRef. Its intent still
            // requires the assignment writer's proof under the original scope.
            if (proof.intent.kind === "work") return !!tx && local?.confirms(requested, proof, tx) === true;
            if (["artifact-effect", "window-effect"].includes(proof.receipt.destinationRef?.kind ?? "")) {
              return !!tx && local?.confirms(scope, proof, tx) === true;
            }
            const speech = tx && local?.pendingSpeech?.(tx);
            return speech ? speech(scope, proof, tx) : lease.confirmed(proof.intent, proof.receipt);
          }
          return local?.confirms(scope, proof, tx) === true;
        },
        decide: local?.decide,
        lineage: () => [],
      };
    },
    tools(binding, seat, execution) {
      const local = destination?.(binding, seat);
      const { lease } = binding;
      const work = assignment(lease);
      const { scope, use, limits, basis } = lease;
      const resolve = async (call: ProtectedCall, op: string, ids: Pick<ToolAdmission, "invocation" | "parent">,
        admitted?: { admission: ToolAdmission; phase: "dispatched" | "closed" }) => {
        check(port && execution && ready() && binding.current() && use.kind === "evidence" && use.action === "record", "forbidden");
        const actual = () => toolFact(call, scope, execution.stamp, custody(lease));
        const { fact, ids: observed } = actual();
        check(observed.invocation === ids.invocation && observed.parent === ids.parent, "forbidden");
        const { identity, argsDigest } = fact;
        const task = !fact.parent && fact.tool === "task" && call.tool.from === "rph" && !!enroll;
        const taskCurrent = () => !task || env.work === workPort && workPort?.assignments === assignments && assignments?.child === enroll;
        const briefing = briefingOf(lease);
        const verify = async () => {
          if (briefing) {
            check(evidence && resolveSources && env.evidence === evidence && evidence.resolve === resolveSources, "stale");
            const current = await evidence.resolve(scope, structuredClone(basis.sources), lease.actor);
            bounded(current, limits.bytes);
            check(current.status === "resolved" && binding.current(), "stale");
            briefing.checkSources(current.sources);
          }
          return seat.harness.commit(async tx => {
            const { task, checkpoint } = await toolCheckpoint(tx, fact.conversation, fact.task, fact.tool, fact.call, limits.scan, fact.parent);
            check(task.memos?.["rph.effect.op"] === op && task.memos?.["rph.effect.identity"] === identity &&
              same(checkpoint.arguments, call.args), "forbidden");
            const writer = execution.service.transaction(scope, tx);
            if (admitted) {
              const row = await writer.operation(op);
              check(row?.phase === admitted.phase && same(row.admission, admitted.admission) && same(row.fact, fact), "forbidden");
            }
            const observed = briefing && await writer.briefing(work, fact, briefing);
            if (briefing) {
              check(port.record === recordOf && briefing === briefingOf(lease), "stale");
              request(lease);
            }
            check(binding.current() && ready() && same(actual().fact, fact), "forbidden");
            return observed;
          }, seat.own);
        };
        const checked = await verify();
        check(binding.current() && ready() && taskCurrent(), "forbidden");
        if (briefing && checked) briefing.comparison().latest.assistant = checked.assistant;
        // The host gets a detached comparison, never a handle to the recorded fact.
        const plan = await port.authorize(input(call, op, observed), admitted && structuredClone(admitted.admission),
          { identity, argsDigest, ...(task && { call: fact.call }), ...(checked && { briefing: structuredClone(checked.receipt) }) });
        check(plan && binding.current() && ready() && taskCurrent(), "forbidden");
        bounded(plan, limits.bytes);
        check(plan.units.length <= limits.scan && plan.approvals.length <= limits.scan &&
          plan.approvals.every(r => reference(r, scope.path.space)) && plan.units.every(u => named(u.kind) &&
            named(u.action) && reference(u.target, scope.path.space) && (!u.consentRef || reference(u.consentRef, scope.path.space)) &&
            (!u.bindingRev || typeof u.local === "boolean")), "forbidden");
        const saved = structuredClone(plan);
        const final = await verify();
        check(checked ? final && same(checked, final) : !final, "stale");
        check(binding.current() && ready() && taskCurrent(), "forbidden");
        return { plan: saved, identity, argsDigest };
      };
      return {
        async plan(call, op, ids) {
          return { ...(await resolve(call, op, ids)).plan, work, basis };
        },
        async dispatch(call, admission, phase) {
          const { plan, identity, argsDigest } = await resolve(call, admission.op, admission, { admission, phase });
          check(binding.current() && same(plan.approvals, admission.approvals) &&
            plan.units.length === admission.intents.length && same(scope, admission.scope), "forbidden");
          return plan.units.every(({ kind, consentRef, resolved, action, bindingRev, target, local }, index) => {
            const expected = { op: admission.op, index, actor: scope.principal, origin: work, basis, kind, target: target.id,
              consentRef, argsDigest: key(identity, argsDigest, resolved, { action, bindingRev, target, local }, key(plan.approvals)) };
            return same(expected, admission.intents[index]);
          });
        },
        async prepare(s, intent, action) {
          if (await local?.local?.(intent.op, intent.index)) {
            check(local?.prepare && use.kind === "effect" && use.local && same(use.intent, intent), "forbidden");
            return local.prepare(s, intent, action);
          }
          check(port?.prepare && use.kind === "effect" && same(use.intent, intent) && use.action === action, "forbidden");
          return port.prepare();
        },
        async refused(expected, id) {
          if (await local?.local?.(expected.intent.op, expected.intent.index))
            return same(use, expected) && await local?.refused?.(expected, id) === true;
          return same(use, expected) && await port?.refused?.(id) === true;
        },
        async reconcile(s, intent, action, id, mode) {
          if (await local?.local?.(intent.op, intent.index)) {
            check(local?.reconcile && use.kind === "recover" && use.op === intent.op && use.index === intent.index, "forbidden");
            return local.reconcile(s, intent, action, id, mode);
          }
          check(use.kind === "recover" && use.op === intent.op && use.index === intent.index && port?.reconcile, "unresolved");
          return port.reconcile(intent, action, id, mode);
        },
        async aborted(_, intent) {
          return use.kind === "recover" && use.op === intent.op && use.index === intent.index &&
            await port?.aborted?.(intent) === true;
        },
        async replay(admission, receipts) {
          check(port?.replay && binding.current(), "forbidden");
          return port.replay(admission, receipts);
        },
      };
    },
    async result({ binding, service, seat }, call, result, visible, admission) {
      const { lease } = binding;
      const { scope, limits } = lease;
      bounded([result.content, visible], limits.documentBytes);
      // The carrier has no write intent of its own. Resolve the original
      // child's operation, never another plan against the changed artifact.
      const args = call.args;
      const name = call.tool === "tool_use" && !result.error && args && typeof args === "object" &&
        !Array.isArray(args) && typeof args.name === "string" ? args.name.trim() : undefined;
      let found: { task: number; op: string } | undefined;
      if (name && registration && name !== "window_write" && Object.hasOwn(registration.policy, name)) {
        const owner = await service.recover(scope, admission.op, w => w.operation(admission.op));
        check(owner?.parked && "task" in owner.parked && same(owner.admission, admission), "forbidden");
        const task = owner.parked.task;
        const op = await service.taskOperation(scope, owner.fact.conversation, task);
        check(op && op !== admission.op, "forbidden");
        found = { task, op };
      }
      await service.commit(scope, async (w, tx) => {
        const row = await w.operation(admission.op);
        check(row?.phase === "closed" && row.fact.custody === custody(lease) && same(row.admission, admission) &&
          same(lease.agent, call.agent) && row.fact.tool === call.tool, "forbidden");
        const { fact } = row;
        const { task, checkpoint } = await toolCheckpoint(tx, fact.conversation, fact.task as TaskId, fact.tool, fact.call, limits.scan, fact.parent);
        check(task.memos?.["rph.effect.identity"] === fact.identity && task.memos?.["rph.effect.op"] === admission.op, "forbidden");
        await w.verify(admission.basis);
        await w.verify({ scope: scope.path, reads: [], contracts: [],
          sources: [...admission.approvals, ...admission.intents.flatMap(i => i.consentRef ? [i.consentRef] : [])] });
        await destination?.(binding, seat).inspect?.(tx, w, admission.op);
        for (const intent of admission.intents) {
          const receipt = await w.recoveryReceipt(intent);
          if (receipt.state === "committed") await w.replayReceipt(intent);
          else check(result.error && ["refused", "conflict", "declined"].includes(receipt.state), "unresolved");
        }
        if (fact.tool === "tool_use" && registration && !result.error) check(same(checkpoint.arguments, args), "forbidden");
        if (found) {
          const { wake } = checkpoint;
          check(!fact.parent && !admission.parent && fact.call === call.callId && fact.argsDigest === key(checkpoint.arguments) &&
            !admission.intents.length && row.parked && "task" in row.parked &&
            row.parked.task === found.task && wake?.reason === "tasks" && same(wake.ended, [found.task]) &&
            admission.invocation === key(scope, fact.conversation, fact.task), "forbidden");
          const link = await tx.doc(NestedCallDoc, task.id, "found", null);
          const details = link.result?.details;
          check(link.kind === "nested" && link.taskId === found.task && link.result?.taskId === found.task &&
            details && typeof details === "object" && !Array.isArray(details) && details[FOUND_FAILED] === false &&
            same(details[FOUND_READ], result.content), "forbidden");
          const child = await w.operation(found.op);
          const pi = await tx.task(found.task as TaskId);
          const input = pi?.input as ToolTaskInput | undefined;
          check(pi?.kind === "pi.tool" && pi.owner === fact.task && pi.conversationId === fact.conversation &&
            pi.state.status === "terminal" && input?.kind === "nested" && input.key === "found" &&
            input.parent === fact.task && input.parentCallId === fact.call &&
            input.call.name === name && input.call.id === child?.fact.call, "forbidden");
          check(child?.phase === "closed" && child.fact.custody === fact.custody && child.fact.task === found.task &&
            child.fact.conversation === fact.conversation && child.fact.tool === name &&
            same(child.fact.parent, { task: fact.task, call: fact.call, keyDigest: key("found") }) &&
            child.admission.parent === admission.invocation && child.admission.invocation === key(scope, fact.conversation, found.task) &&
            same(child.admission.work, admission.work) && same(child.admission.basis, admission.basis) &&
            child.answer?.visible === key(result.content), "forbidden");
          const [intent] = child.admission.intents;
          const [target] = child.targets;
          check(intent && child.admission.intents.length === 1 && intent.op === found.op && intent.index === 0 &&
            target?.target.kind === "artifact-effect" && target.target.id === intent.target &&
            intent.argsDigest === key(child.fact.identity, child.fact.argsDigest, target.target.digest,
              target, key(child.admission.approvals)), "forbidden");
          await w.verify({ scope: scope.path, reads: [], contracts: [],
            sources: [scope.grant, ...child.admission.approvals, ...intent.consentRef ? [intent.consentRef] : []] });
          await destination?.(binding, seat).inspect?.(tx, w, found.op);
          await w.replayReceipt(intent);
        }
        await w.answer(row, { actual: key(result.content, result.error ?? false), visible: key(visible) });
      });
    },
  };

  // Only an already authenticated assignment can request a lead. Keep it
  // until the independently entered writer, its trace and controls retire.
  async function turn(input: Omit<ProducerTurn, "scope">, seat: Seat, seats: Seats, settings: SeatSettings,
    signal: AbortSignal, sessions: PiSessionStore) {
    const { request: req, run, agent } = input;
    const { user, chat, session, turn } = req.scope;
    const prior = await authority.acquire();
    check(prior, "forbidden");
    let ticket: ProducerTurnAdmission | undefined;
    let compare: ProducerTurnAdmission["currentWith"];
    let installed = () => true;
    let writer: AuthorityLease | undefined;
    let closed = false;
    const release = () => {
      if (closed) return;
      closed = true;
      try { ticket?.release(); } finally { prior.release(); }
    };
    try {
      const { scope, origin, use, limits } = prior;
      const stamp = custody(prior);
      const permission = key(prior.use, limits);
      const pending = handoff && pinLease(prior);
      const open = () => !closed && !signal.aborted && ready() && port?.turn === handoff && !!facet &&
        port?.contractTools === facet && same(registration, facet.registration) && seat.kept && !seat.readOnly && !seat.closing && seat.chat === chat &&
        installed();
      const turnCurrent = () => open() && prior.current() && stamp === custody(prior) && permission === key(prior.use, limits) &&
        env.owner?.live === live && (!ticket || ticket.current());
      const current = () => turnCurrent() && (!writer || writer.current());
      signal.throwIfAborted();
      check(current() && scope.chat && scope.user === user && scope.chat === chat && scope.session === session &&
        scope.turn === turn && prior.root === session && use.kind === "evidence" && use.action === "record" &&
        origin.assignment && origin.attempt === scope.path.attempt && origin.session === session &&
        (!req.work || same(req.work, origin)) && (!req.basis || same(req.basis, prior.basis)), "forbidden");
      check(await sessions.leadRoot(req.scope) && current(), "forbidden");
      const matches = () => !handoff || charge(req, limits.inputBytes, signal) >= 0 &&
        same(use.target, { space: scope.path.space, kind: "turn", id: turn, rev: scope.generation, digest: key(req) });
      if (handoff) {
        check(!prior.agent && !prior.run && prior.actor === scope.principal && !origin.run && !origin.conversation &&
          !origin.talk && !origin.job && matches(), "forbidden");
      } else {
        check(same(prior.agent, agent) && prior.run === run && named(assignment(prior).conversation), "forbidden");
      }
      await withAuthority(env, scope, use, async binding => {
        const heldSeat = await binding.hold(seats, settings, signal);
        check(stamp === custody(binding.lease) && heldSeat.seat === seat && binding.current() && current() && matches(), "forbidden");
        heldSeat.release();
        if (handoff) {
          ticket = await handoff.call(port, structuredClone({ ...input, scope: { ...scope, chat, turn } }), signal);
          compare = ticket?.currentWith;
          if (ticket && compare !== undefined) {
            check(typeof compare === "function", "forbidden");
            const { current, enter, release } = ticket;
            installed = () => !!ticket && ticket.currentWith === compare && ticket.current === current &&
              ticket.enter === enter && ticket.release === release;
          }
          signal.throwIfAborted();
          check(ticket && binding.current() && current() && matches(), "forbidden");
        }
      });
      check(current(), "forbidden");
      return { current, release, fresh: !!ticket,
        async enter<T>(begun: Awaited<ReturnType<PiSessionStore["beginTurn"]>>, play: (lead?: ProducerLeadSession) => Promise<T>,
          standing?: { key: string; session: string; conversation: ConversationId }) {
          const { conversationId, turnId, firstEntryId } = begun;
          const incarnation = await seat.leadIncarnation(session);
          check(current() && named(incarnation) && (!ticket || named(turnId) && firstEntryId > 0), "forbidden");
          const actor = standing && await seat.standingReader.incarnation(seat, user, standing.key);
          if (standing) check(ticket && standing.key === agent.key && named(actor) &&
            standing.conversation !== conversationId, "forbidden");
          const opened: ProducerLeadSession = { key: session, incarnation, conversation: conversationId, turnId,
            firstEntry: firstEntryId, ...(standing && { standing: { ...standing, incarnation: actor! } }) };
          const actual = standing?.conversation ?? conversationId;
          const verify = async () => {
            await verifyIncarnation(seat, user, opened);
            if (standing) check(await seat.find("standing:" + standing.key, seat.own) === actual, "forbidden");
            const doc = await seat.harness.snapshot(SESSION_DOC, session, seat.own);
            const row = isStoredSessionDoc(doc) && doc.turns[turn];
            check(row && row.id === turnId && row.turn === turn && row.conversationId === conversationId &&
              row.firstEntryId === firstEntryId && doc.activeConversation === conversationId &&
              (!ticket || doc.newestRun === turn && row.lead === agent.definition && row.kind === req.kind) &&
              await seat.find(session, seat.own) === conversationId &&
              await sessions.leadRoot(req.scope) && current() && matches(), "forbidden");
          };
          await verify();
          const execute = async () => active(async lease => {
            const entered = compare && pinLease(lease);
            const work = assignment(lease);
            const held = request(lease, ticket ? opened : undefined);
            const target = ticket ? { ...use.target, rev: run } : use.target;
            check(current() && lease.root === prior.root && lease.store === prior.store &&
              same({ ...scope, grant: lease.scope.grant }, lease.scope) && same(lease.basis, prior.basis) &&
              same(lease.limits, limits) && same(lease.agent, agent) && lease.run === run &&
              same(work, { ...origin, run, conversation: String(actual) }) &&
              same(lease.use, { ...use, target }) && held.session === (standing?.session ?? session) &&
              held.role === (standing ? "stretch" : "lead") &&
              (ticket || custody(lease) === stamp), "forbidden");
            return withAuthority(env, lease.scope, lease.use, async binding => {
              const expected = custody(lease);
              const heldSeat = await binding.hold(seats, settings, signal);
              check(expected === custody(binding.lease) && heldSeat.seat === seat, "forbidden");
              heldSeat.release();
              await verify();
              // This is the same lease installed as writer below. The
              // separately acquired binding must remain current as well.
              const intact = () => open() && (!writer || writer === lease) && env.owner === owner && owner?.live === live &&
                authority.acquire === acquire && pending?.() && entered?.() && stamp === custody(prior) &&
                permission === key(prior.use, limits) && expected === custody(lease);
              const valid = () => {
                if (!compare) return turnCurrent() && (!writer || writer === lease) && lease.current() && binding.current();
                try { return !!ticket && !!intact() && currentWith(ticket, compare, prior, lease, binding) && !!intact(); }
                catch { return false; }
              };
              const grant = facet?.current();
              check(grant && grant.current() && valid() && same(grant.use, lease.use) &&
                same(grant.scope, lease.scope) && same(grant.origin, work) && same(grant.agent, agent) &&
                grant.run === run && grant.actor === agent.id && grant.store === lease.store && grant.root === session &&
                grant.checkpoint === lease.checkpoint && same(grant.basis, lease.basis), "forbidden");
              if (!ticket) return play();
              writer = lease;
              check(!leads.has(run), "forbidden");
              // Live enrollment claims its own runner. A local claim must
              // never take over an existing generation on an observed seat.
              const claim = live ? undefined : seats.claimRecovery(seat, actual, valid);
              try {
                if (claim) {
                  check(!(await seat.harness.snapshot(LiveDoc, actual, seat.own))?.run && valid(), "forbidden");
                  claim.admit();
                }
                if (held.briefing) {
                  check(standing && held.role === "stretch" && port?.record === recordOf, "forbidden");
                  leadBriefings.set(opened, new LeadBriefing(held.briefing, opened, lease, held.withdrawn, () => {
                    check(valid() && matches() && custody(lease) === expected && port?.record === recordOf &&
                      leads.get(run)?.session === opened, "stale");
                    const value = request(lease, opened);
                    check(value.role === "stretch" && value.session === standing.session &&
                      same(value.withdrawn, held.withdrawn), "stale");
                    return value.briefing;
                  }));
                }
                leads.set(run, { agent: agent.id, session: opened,
                  owns: ({ admission, fact }) => valid() && fact.custody === expected && sameScope(admission.scope, lease.scope) &&
                    same(admission.work, work) && same(admission.basis, lease.basis),
                  current: other => valid() && (other.use.kind !== "evidence" || other.use.action !== "record" ||
                    custody(other) === expected && same(other.use, lease.use)) });
                recorder?.attachConversation({ run, scope: req.scope, agent, conversation: actual }, {
                  scope: lease.scope, writable: (s, on) => on === seat && sameScope(s, lease.scope) && valid(),
                });
                return await play(opened);
              } finally {
                leadBriefings.delete(opened);
                leads.delete(run);
                claim?.release();
                if (recorder && !seat.closing) await recorder.flushOnSeat(seat, req.scope);
              }
            });
          });
          if (!ticket) return execute();
          // Never take an outcome from the host or leave a retained callback
          // capable of starting a second run after denial or cancellation.
          let playing: Promise<T> | undefined;
          let accepting = true;
          try {
            await ticket.enter(structuredClone(opened), async () => {
              check(accepting && current(), "forbidden");
              accepting = false;
              playing = execute();
              await playing;
            });
          } finally {
            accepting = false;
            if (playing) await playing;
          }
          check(playing, "forbidden");
          return playing;
        },
      };
    } catch (error) {
      release();
      throw error;
    }
  }

  async function talk() {
    await active(async lease => {
      const { use, origin, scope } = lease;
      check(request(lease).role === "lead" && use.kind === "evidence" && use.action === "record" &&
        use.target.kind === "talk" && origin.assignment && origin.talk === scope.session, "forbidden");
    });
  }

  function trace(reads: StockReads) {
    return (scope: TrustedScope, ref: Ref, field: string, req: import("../contract").RangeRequest) => active(async lease => {
      const { use, run } = lease;
      check(sameScope(lease.scope, scope) && use.kind === "detail" && run && run === use.target.id &&
        use.target.kind === "trace-detail" && use.field === field, "forbidden");
      return reads.traceDetail({ scope: lease.scope, run, generation: use.target.rev }, ref, field, req);
    });
  }
  return { producer, talk, trace, turn };
}

export function evidenceTarget(lease: Pick<AuthorityLease, "scope" | "actor">, action: "coverage" | "refresh", value: unknown): Ref {
  const { scope, actor } = lease;
  return { space: scope.path.space, kind: action, id: actor, rev: scope.generation, digest: key(action, actor, value) };
}
