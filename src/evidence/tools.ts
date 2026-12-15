// §5.recovery. Pi's tool task owns invocation identity, including nested and resumed
// calls. Memoize the operation before reserving its units on the same Pi mutation line.
import type { Basis, EffectIntent, Receipt, Ref, TrustedRunScope, TrustedScope } from "../contract/evidence";
import type { ActionId, Check, Fence, FenceDecision } from "../contract/contracts";
import type { JsonValue } from "../contract/json";
import type { ToolAdmission } from "../contract/tools";
import type { WorkRef } from "../contract/work";
import type { LoopTool, LoopToolCtx, LoopToolResult } from "../loop/types";
import type { createEvidence } from "./service";
import { common, type Operation, type Target } from "./operations";
import { bounded, check, isRef, key } from "./storage";

export type ProtectedCall = {
  tool: LoopTool;
  args: JsonValue;
  ctx: LoopToolCtx;
  permission?: import("../contract/trace").CallPermission;
};

type AdmissionPlan = {
  basis: Basis;
  work: WorkRef;
  approvals: Ref[];
  units: (Target & { kind: string; resolved: JsonValue; consentRef?: Ref })[];
};

export interface ToolEvidence {
  // Run for every Pi tool task. The host resolves effective actions even where the
  // registration lacks a policy. Only proved non-effects may have no units.
  plan(call: ProtectedCall, op: string, identity: { invocation: string; parent?: string }): Promise<AdmissionPlan>;
  // Use the owning coordinator's paired prepare. On recovery it must establish
  // the original decision, including an exact negative for a lost prepare reply.
  prepare?(scope: TrustedScope, intent: EffectIntent, action: ActionId): Promise<
    { prepared: true; fence: Fence; checks: Check[] } | { prepared: false; checks: Check[] }
  >;
  reconcile?(scope: TrustedRunScope, intent: EffectIntent, action: string, fence: string,
    mode: "cancel" | "recover"): Promise<FenceDecision>;
  // Only the destination may attest an unpaired operation never committed.
  aborted?(scope: TrustedRunScope, intent: EffectIntent): Promise<boolean>;
  // Read recorded results only after fresh authorization.
  // The original dispatch is never repeated from this path.
  replay(admission: ToolAdmission, receipts: Receipt[]): Promise<LoopToolResult>;
}

export type Admit = (call: ProtectedCall) => Promise<{
  admission: ToolAdmission;
  replay?: LoopToolResult;
  settle?: () => Promise<void>;
}>;

// Also called from the host's durable task recovery when Pi does not rerun an
// unsafe tool. Cancellation races dispatch on the same Pi mutation line.
export async function recoverTool(service: ReturnType<typeof createEvidence>, scope: TrustedRunScope, host: ToolEvidence, op: string) {
  const row = await service.recover(scope, op, w => w.recovering(op));
  if (row.phase === "closed") return;
  const answers: (Receipt | "aborted")[] = [];
  for (const intent of row.admission.intents) {
    const target = row.targets[intent.index]!;
    if (target.bindingRev && intent.index < row.started && row.negative !== intent.index) {
      const { id } = common(scope, intent, target);
      const decision = await host.reconcile?.(scope, structuredClone(intent), target.action, id,
        row.phase === "cancelling" ? "cancel" : "recover");
      check(decision && decision.fence === id && decision.state !== "unresolved", "unresolved");
      if (decision.state === "aborted") check(decision.cause);
      answers.push(decision.state === "committed" ? decision.receipt : "aborted");
    } else if (row.phase === "cancelling") answers.push("aborted");
    else {
      const receipt = await service.recover(scope, op, w => w.recoveryReceipt(intent));
      if (receipt.state === "committed") answers.push(receipt);
      else {
        check(["refused", "conflict", "declined"].includes(receipt.state) ||
          await host.aborted?.(scope, structuredClone(intent)) === true, "unresolved");
        answers.push("aborted");
      }
    }
  }
  await service.recover(scope, op, w => w.closeOperation(row, answers));
}

export function toolAdmission(service: ReturnType<typeof createEvidence>, scope: TrustedRunScope, host: ToolEvidence): Admit {
  return async (call) => {
    const { ctx, tool, args } = call;
    const { pi } = ctx;
    check(pi && Object.hasOwn(scope, "chat") && ctx.scope.turn === scope.turn && ctx.scope.session === scope.session &&
      ctx.scope.chat === scope.chat && ctx.scope.user === scope.user && (scope.chat !== undefined || !scope.turn), "forbidden");
    const { api, context } = pi;
    const op = await api.memo("rph.effect.op", crypto.randomUUID(), context);
    check(typeof op === "string" && op);
    const { bytes, scan } = service.limits(scope);
    bounded([scope, args, call.permission], bytes);
    const invocation = (task: number) => key(scope, api.conversationId, task);
    const ids = { invocation: invocation(api.taskId), ...(api.parent ? { parent: invocation(api.parent.taskId) } : {}) };
    const argsDigest = key(args);
    const identity = key(ids, ctx.agent, ctx.run, ctx.callId, tool.name, argsDigest, api.callId, api.parent?.key,
      tool.admission, tool.switchable, call.permission);
    check(await api.memo("rph.effect.identity", identity, context) === identity);
    const settle = () => recoverTool(service, scope, host, op);
    const prior = await service.recover(scope, op, w => w.operation(op));
    if (prior) {
      check(prior.fact.identity === identity && prior.admission.invocation === ids.invocation);
      const admission = prior.admission;
      // A parked carrier resumes Pi's keyed nested result. Never re-enter an
      // effectful unit on wake, even when the tool registration allows replay.
      if (api.wake !== undefined && prior.phase === "dispatched" && !admission.intents.length) {
        await service.verify(scope, admission.basis);
        ctx.signal.throwIfAborted();
        return { admission, settle };
      }
      await settle();
      const authorize = async () => {
        ctx.signal.throwIfAborted();
        await service.verify(scope, admission.basis);
        await service.verify(scope, { scope: scope.path, reads: [], contracts: [],
          sources: [scope.grant, ...admission.approvals, ...admission.intents.flatMap(i => i.consentRef ? [i.consentRef] : [])] });
        return service.commit(scope, async w => {
          const receipts: Receipt[] = [];
          for (const intent of admission.intents) {
            receipts.push(await w.replayReceipt(intent));
          }
          return receipts;
        });
      };
      const receipts = await authorize();
      const replay = await host.replay(structuredClone(admission), structuredClone(receipts));
      check(key(await authorize()) === key(receipts), "stale");
      return { admission, replay };
    }

    ctx.signal.throwIfAborted();
    check(service.authorized(scope, [scope.grant]), "forbidden");
    const plan = await host.plan(call, op, ids);
    bounded(plan, bytes);
    const { work, basis, units, approvals } = structuredClone(plan);
    check(units.length <= scan && approvals.length <= scan, "overloaded");
    check(argsDigest === key(args) && !!work.assignment && !!work.attempt && work.job === ctx.agent.job &&
      (work.session === undefined || work.session === scope.session) && (work.run === undefined || work.run === ctx.run) &&
      (work.conversation === undefined || work.conversation === String(api.conversationId)), "forbidden");
    if (tool.admission || tool.tier === "external" || tool.tier === "write") check(units.length, "forbidden");
    if (tool.admission) check(units.every(({ action }) => tool.admission!.actions.includes(action)), "forbidden");
    const targets = units.map(({ action, bindingRev, target }) => {
      check(action && isRef(target, scope.path.space) && (bindingRev === undefined || bindingRev && host.prepare && host.reconcile));
      return { action, bindingRev, target };
    });
    const approvalDigest = key(approvals);
    const intents = units.map(({ kind, target, resolved, consentRef }, index): EffectIntent => ({
      op, index, actor: scope.principal, origin: work, basis, kind, target: target.id, ...(consentRef && { consentRef }),
      argsDigest: key(identity, argsDigest, resolved, targets[index], approvalDigest),
    }));
    const admission: ToolAdmission = { ...ids, scope, work, basis, intents, approvals, fences: [], op };
    const row: Operation = { admission, targets, started: 0, phase: "reserved",
      fact: { tool: tool.name, task: api.taskId, conversation: api.conversationId, identity, call: api.callId, argsDigest,
        ...(api.parent && { parent: { task: api.parent.taskId, call: api.parent.callId, keyDigest: key(api.parent.key) } }) } };
    try {
      await api.commit(tx => service.transaction(scope, tx).invocation(row), context);
      for (const intent of intents) {
        const target = targets[intent.index]!;
        if (!target.bindingRev) continue;
        ctx.signal.throwIfAborted();
        await api.commit(tx => service.transaction(scope, tx).prepare(op, intent.index), context);
        const answer = await host.prepare!(scope, structuredClone(intent), target.action);
        bounded(answer, bytes);
        if (!answer.prepared) {
          await service.recover(scope, op, w => w.negative(op, intent.index));
          throw new Error("forbidden");
        }
        check(answer.checks.length && answer.checks.every(c => c.status === "satisfied" && c.action === target.action &&
          c.bindingRev === target.bindingRev && (!c.fence || c.fence === answer.fence.id) && key(c.work) === key(work)), "forbidden");
        await api.commit(tx => service.transaction(scope, tx).prepare(op, intent.index, answer.fence), context);
      }
      await service.verify(scope, basis);
      ctx.signal.throwIfAborted();
      check(argsDigest === key(args), "conflict");
      const ready = await api.commit(tx => service.transaction(scope, tx).dispatch(op), context);
      ctx.signal.throwIfAborted();
      return { admission: ready, settle };
    } catch (error) {
      if (await service.recover(scope, op, w => w.operation(op))) await settle();
      throw error;
    }
  };
}
