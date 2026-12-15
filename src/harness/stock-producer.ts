// §5.revisions. Join a live authenticated producer to the specific Pi
// generation, submission and (when present) tool checkpoint on its seat.
import { LiveDoc, type TaskId, type ToolTaskCheckpoint, type ToolTaskInput, type Tx } from "@earendil-works/pi-durable";
import type { AuthorityLease, Environment, Ref, ToolAdmission, TrustedScope } from "../contract";
import type { ProducerCall, ProducerPart } from "../contract/producer";
import { get, key as indexKey, source } from "../durable/read-index";
import { bounded, check, key } from "../evidence/storage";
import type { Operation } from "../evidence/operations";
import { toolFact, type ProtectedCall } from "../evidence/tools";
import { refsOf } from "../evidence/transaction";
import { digest, named, reference, same, sameScope, validBasis } from "./authority";
import type { EvidenceProducer } from "./stock-evidence";
import type { StockReads } from "./stock-reads";

function assignment(lease: AuthorityLease) {
  const { agent, actor, origin, scope, run } = lease;
  check(!("root" in origin) && agent && actor === agent.id && named(run) && named(origin.assignment) && named(origin.attempt) &&
    origin.session === scope.session && origin.run === run && origin.attempt === scope.path.attempt &&
    origin.job === agent.job, "forbidden");
  return origin;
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
  destination?: (...args: Parameters<EvidenceProducer["proofs"]>) => Destination) {
  const authority = env.authority!;
  const port = authority.producer;
  const ready = () => !closing() && env.authority === authority && authority.producer === port;
  const request = (lease: AuthorityLease) => {
    assignment(lease);
    const record = port?.record();
    check(ready() && record && named(record.role) && named(record.session) &&
      record.parts.length <= lease.limits.scan && record.withdrawn.length <= lease.limits.scan, "forbidden");
    bounded(record, lease.limits.bytes);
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
      return seat.harness.commit(async tx => {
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
        check(binding.current(), "forbidden");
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
      const live = () => ready() && binding.current();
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
        const verify = () => seat.harness.commit(async tx => {
          const { task, checkpoint } = await toolCheckpoint(tx, fact.conversation, fact.task, fact.tool, fact.call, limits.scan, fact.parent);
          check(task.memos?.["rph.effect.op"] === op && task.memos?.["rph.effect.identity"] === identity &&
            same(checkpoint.arguments, call.args), "forbidden");
          if (admitted) {
            const row = await execution.service.transaction(scope, tx).operation(op);
            check(row?.phase === admitted.phase && same(row.admission, admitted.admission) && same(row.fact, fact), "forbidden");
          }
          check(binding.current() && ready() && same(actual().fact, fact), "forbidden");
        }, seat.own);
        await verify();
        check(binding.current() && ready(), "forbidden");
        // The host gets a detached comparison, never a handle to the recorded fact.
        const plan = await port.authorize(input(call, op, observed), admitted && structuredClone(admitted.admission),
          { identity, argsDigest });
        check(plan && binding.current() && ready(), "forbidden");
        bounded(plan, limits.bytes);
        check(plan.units.length <= limits.scan && plan.approvals.length <= limits.scan &&
          plan.approvals.every(r => reference(r, scope.path.space)) && plan.units.every(u => named(u.kind) &&
            named(u.action) && reference(u.target, scope.path.space) && (!u.consentRef || reference(u.consentRef, scope.path.space)) &&
            (!u.bindingRev || typeof u.local === "boolean")), "forbidden");
        const saved = structuredClone(plan);
        await verify();
        check(binding.current() && ready(), "forbidden");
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
  return { producer, talk, trace };
}

export function evidenceTarget(lease: Pick<AuthorityLease, "scope" | "actor">, action: "coverage" | "refresh", value: unknown): Ref {
  const { scope, actor } = lease;
  return { space: scope.path.space, kind: action, id: actor, rev: scope.generation, digest: key(action, actor, value) };
}
