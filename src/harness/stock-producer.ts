// §5.revisions. Join a live authenticated producer to the specific Pi
// generation, submission and (when present) tool checkpoint on its seat.
import { LiveDoc, type TaskId, type ToolTaskCheckpoint, type ToolTaskInput, type Tx } from "@earendil-works/pi-durable";
import type { AuthorityLease, Environment, Ref, TrustedScope } from "../contract";
import type { ProducerCall, ProducerLeadSession, ProducerPart, ProducerTurn, ProducerTurnAdmission } from "../contract/producer";
import type { TraceRecorder } from "../durable/trace";
import type { Seat } from "../durable/seat";
import type { Seats, SeatSettings } from "../durable/seats";
import { isStoredSessionDoc, SESSION_DOC, type PiSessionStore } from "../durable/session-record";
import { charge, get, key as indexKey, source } from "../durable/read-index";
import { bounded, check, key } from "../evidence/storage";
import type { Operation } from "../evidence/operations";
import type { ProtectedCall } from "../evidence/tools";
import { refsOf } from "../evidence/transaction";
import { digest, named, reference, same, sameScope, validBasis, withAuthority } from "./authority";
import type { EvidenceProducer } from "./stock-evidence";
import type { StockReads } from "./stock-reads";

function assignment(lease: AuthorityLease) {
  const { agent, actor, origin, scope, run } = lease;
  check(!("root" in origin) && agent && actor === agent.id && named(run) && named(origin.assignment) && named(origin.attempt) &&
    origin.session === scope.session && origin.run === run && origin.attempt === scope.path.attempt &&
    origin.job === agent.job, "forbidden");
  return origin;
}

/** The session head must still designate the admitted turn on this line. */
export async function verifyLead(tx: Tx, turn: string, lead: ProducerLeadSession) {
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

export function stockProducer(env: Environment, closing: () => boolean,
  destination?: (...args: Parameters<EvidenceProducer["proofs"]>) => Destination, recorder?: TraceRecorder) {
  const authority = env.authority!;
  const port = authority.producer;
  const handoff = port?.turn;
  const facet = port?.contractTools;
  const live = env.owner?.live;
  const registration = facet && structuredClone(facet.registration);
  const leads = new Map<string, { agent: string; session: ProducerLeadSession; current(lease: AuthorityLease): boolean }>();
  const ready = () => !closing() && env.authority === authority && authority.producer === port;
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
      const { use, run, scope, origin } = lease;
      if (use.kind !== "evidence" || use.action !== "record" || use.target.kind !== "talk" ||
        use.target.id !== scope.session || use.target.rev !== run || !origin.assignment || origin.talk !== scope.session ||
        loop.conversation !== caller.conversation || caller.role !== "lead") return false;
      const name = scope.chat === undefined ? `talk:${caller.agent.definition}` : `talk:${scope.session}:${caller.agent.definition}`;
      return await seat.find(name, seat.own) === caller.conversation &&
        await get(seat, indexKey("talk-admission", source(scope), run)) === lease.checkpoint && current();
    },
    async authenticate({ binding, seat, service }, caller, stage) {
      const { lease } = binding;
      const work = assignment(lease);
      const record = request(lease);
      const { conversation } = caller;
      check(record.session === caller.session && record.role === caller.role &&
        (work.conversation === String(conversation) || !work.conversation && work.talk === lease.scope.session &&
          lease.use.kind === "evidence" && lease.use.target.kind === "talk"), "forbidden");
      if (record.lead) check(await seat.leadIncarnation(record.lead.key) === record.lead.incarnation, "forbidden");
      return seat.harness.commit(async tx => {
        if (record.lead) {
          check(lease.scope.turn && record.lead.conversation === conversation &&
            record.lead.key === lease.scope.session, "forbidden");
          await verifyLead(tx, lease.scope.turn, record.lead);
        }
        const live = (await tx.doc(LiveDoc, conversation)).run;
        const first = live?.inputs[0];
        check(live && first !== undefined && !live.afterRun, "unknown");
        const generation = await tx.task(live.taskId);
        const input = await tx.submission(first);
        check(generation?.kind === "pi.generation" && generation.conversationId === conversation && !generation.abortRequested &&
          generation.state.status !== "terminal" && generation.state.status !== "completing" &&
          input?.conversationId === conversation && input.status === "placed", "forbidden");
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
        check(binding.current() && enrolled(lease, record.lead), "forbidden");
        return key(custody(lease), record, conversation, live.taskId, first);
      }, seat.own);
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
    async request(binding, caller, point, projection) {
      const { lease } = binding;
      const parts = request(lease).parts.filter(p => p.call === point.call && p.fallback === point.fallback);
      for (const p of parts) {
        check(named(p.id) && projection.messages[p.position.message]?.role === p.role, "unknown");
      }
      return { request: key(custody(lease), caller.conversation, point, crypto.randomUUID()), parts: parts.map(mapping) };
    },
    target(scope, action) {
      return active(async lease => {
        check(sameScope(scope, lease.scope) && lease.use.kind === "evidence" && lease.use.action === action, "forbidden");
        return structuredClone(lease.use.target);
      });
    },
    proofs(binding, seat) {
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
      const visible = (ref: Ref) => grants.has(key(ref)) || use.kind === "effect" && local?.approved?.(ref) === true;
      const live = () => ready() && binding.current() && enrolled(lease, record?.lead);
      return {
        allows(_, access) {
          if (!live()) return false;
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
            case "coverage": return use.action === "coverage" && same(access.work, origin) && actor === access.recipient &&
              same(use.target, evidenceTarget(lease, "coverage", [access.work, actor, access.request ?? null]));
            case "delivery": return use.action === "coverage" && same(access.work, origin) && actor === access.delivery.recipient &&
              visible(access.delivery.source);
            case "refresh": return use.action === "refresh" && access.changed.every(visible) &&
              same(use.target, evidenceTarget(lease, "refresh", access.changed));
            case "range": return use.action === "range" ? same(use.target, access.ref) &&
              port?.field?.(access.field) === true : fields.has(key(access.ref, access.field));
            case "publish": return use.action === "publish" && use.target.id === access.event.id &&
              use.target.rev === access.event.rev && use.target.digest === digest(access.event);
            default: return false;
          }
        },
        current(_, value) {
          return live() && validBasis(scope, value) && refsOf(value).every(visible) &&
            value.reads.every(r => reads.has(key(r)));
        },
        confirms(_, proof, tx) {
          if (!live()) return false;
          if ("part" in proof) return proof.recipient === actor && parts.has(key(proof.part));
          if ("alternative" in proof) return proof.recipient === actor && visible(proof.alternative) &&
            alternatives.has(key(proof.source, proof.field, proof.alternative));
          if ("receipt" in proof) {
            if (!same(proof.intent.origin, origin) || !same(proof.intent.basis, basis)) return false;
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
    tools(binding, seat) {
      const local = destination?.(binding, seat);
      const { lease } = binding;
      const work = assignment(lease);
      const { scope, use, limits, basis } = lease;
      const resolve = async (call: ProducerCall, admission?: import("../contract").ToolAdmission) => {
        check(port && ready() && binding.current() && use.kind === "evidence" && use.action === "record", "forbidden");
        const plan = await port.authorize(call, admission);
        check(plan && binding.current() && ready(), "forbidden");
        bounded(plan, limits.bytes);
        check(plan.units.length <= limits.scan && plan.approvals.length <= limits.scan &&
          plan.approvals.every(r => reference(r, scope.path.space)) && plan.units.every(u => named(u.kind) &&
            named(u.action) && reference(u.target, scope.path.space) && (!u.consentRef || reference(u.consentRef, scope.path.space)) &&
            (!u.bindingRev || typeof u.local === "boolean")), "forbidden");
        return structuredClone(plan);
      };
      return {
        async plan(call, op, ids) {
          return { ...await resolve(input(call, op, ids)), work, basis };
        },
        async dispatch(call, admission) {
          const plan = await resolve(input(call, admission.op, admission), structuredClone(admission));
          const api = call.ctx.pi!.api;
          const fact = await seat.harness.commit(async tx => {
            const parent = api.parent;
            const { task } = await toolCheckpoint(tx, api.conversationId, api.taskId, call.tool.name, api.callId,
              limits.scan, parent && { task: parent.taskId, call: parent.callId, keyDigest: key(parent.key) });
            return task.memos?.["rph.effect.identity"];
          }, seat.own);
          check(named(fact) && binding.current() && same(plan.approvals, admission.approvals) &&
            plan.units.length === admission.intents.length && same(scope, admission.scope) &&
            admission.invocation === key(scope, api.conversationId, api.taskId), "forbidden");
          const args = call.gateArgs === undefined ? key(call.args) : key(call.args, call.gateArgs);
          return plan.units.every(({ kind, consentRef, resolved, action, bindingRev, target, local }, index) => {
            const expected = { op: admission.op, index, actor: scope.principal, origin: work, basis, kind, target: target.id,
              consentRef, argsDigest: key(fact, args, resolved, { action, bindingRev, target, local }, key(plan.approvals)) };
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
      await service.commit(scope, async (w, tx) => {
        const row = await w.operation(admission.op);
        check(row?.phase === "closed" && row.fact.custody === custody(lease) && same(row.admission, admission) &&
          same(lease.agent, call.agent) && row.fact.tool === call.tool, "forbidden");
        const { fact } = row;
        const { task } = await toolCheckpoint(tx, fact.conversation, fact.task as TaskId, fact.tool, fact.call, limits.scan, fact.parent);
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
      const current = () => !closed && !signal.aborted && ready() && port?.turn === handoff && !!facet &&
        port?.contractTools === facet && same(registration, facet.registration) && seat.kept && !seat.readOnly && !seat.closing && seat.chat === chat &&
        prior.current() && stamp === custody(prior) && permission === key(prior.use, limits) &&
        env.owner?.live === live && (!ticket || ticket.current());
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
          signal.throwIfAborted();
          check(ticket && binding.current() && current() && matches(), "forbidden");
        }
      });
      check(current(), "forbidden");
      return { current, release, fresh: !!ticket,
        async enter<T>(begun: Awaited<ReturnType<PiSessionStore["beginTurn"]>>, play: (lead?: ProducerLeadSession) => Promise<T>) {
          const { conversationId, turnId, firstEntryId } = begun;
          const incarnation = await seat.leadIncarnation(session);
          check(current() && named(incarnation) && (!ticket || named(turnId) && firstEntryId > 0), "forbidden");
          const opened: ProducerLeadSession = { key: session, incarnation, conversation: conversationId, turnId, firstEntry: firstEntryId };
          const verify = async () => {
            const doc = await seat.harness.snapshot(SESSION_DOC, session, seat.own);
            const row = isStoredSessionDoc(doc) && doc.turns[turn];
            check(row && row.id === turnId && row.turn === turn && row.conversationId === conversationId &&
              row.firstEntryId === firstEntryId && doc.activeConversation === conversationId &&
              (!ticket || doc.newestRun === turn && row.lead === agent.definition && row.kind === req.kind) &&
              await seat.find(session, seat.own) === conversationId && await seat.leadIncarnation(session) === incarnation &&
              await sessions.leadRoot(req.scope) && current() && matches(), "forbidden");
          };
          await verify();
          const execute = async () => active(async lease => {
            const work = assignment(lease);
            const held = request(lease, ticket ? opened : undefined);
            const target = ticket ? { ...use.target, rev: run } : use.target;
            check(current() && lease.root === prior.root && lease.store === prior.store &&
              same({ ...scope, grant: lease.scope.grant }, lease.scope) && same(lease.basis, prior.basis) &&
              same(lease.limits, limits) && same(lease.agent, agent) && lease.run === run &&
              same(work, { ...origin, run, conversation: String(conversationId) }) &&
              same(lease.use, { ...use, target }) && held.session === session && held.role === "lead" &&
              (ticket || custody(lease) === stamp), "forbidden");
            return withAuthority(env, lease.scope, lease.use, async binding => {
              const expected = custody(lease);
              const heldSeat = await binding.hold(seats, settings, signal);
              check(expected === custody(binding.lease) && heldSeat.seat === seat, "forbidden");
              heldSeat.release();
              await verify();
              const valid = () => current() && lease.current() && binding.current();
              const grant = facet?.current();
              check(grant && grant.current() && valid() && same(grant.use, lease.use) &&
                same(grant.scope, lease.scope) && same(grant.origin, work) && same(grant.agent, agent) &&
                grant.run === run && grant.actor === agent.id && grant.store === lease.store && grant.root === session &&
                grant.checkpoint === lease.checkpoint && same(grant.basis, lease.basis), "forbidden");
              if (!ticket) return play();
              check(!leads.has(run), "forbidden");
              // Live enrollment claims its own runner. A local claim must
              // never take over an existing generation on an observed seat.
              const claim = live ? undefined : seats.claimRecovery(seat, conversationId, valid);
              try {
                if (claim) {
                  check(!(await seat.harness.snapshot(LiveDoc, conversationId, seat.own))?.run && valid(), "forbidden");
                  claim.admit();
                }
                leads.set(run, { agent: agent.id, session: opened, current: other => valid() &&
                  (other.use.kind !== "evidence" || other.use.action !== "record" ||
                    custody(other) === expected && same(other.use, lease.use)) });
                recorder?.attachConversation({ run, scope: req.scope, agent, conversation: conversationId }, {
                  scope: lease.scope, writable: (s, on) => on === seat && sameScope(s, lease.scope) && valid(),
                });
                return await play(opened);
              } finally {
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
