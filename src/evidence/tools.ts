// §5.recovery. Pi's tool task owns invocation identity, including nested and resumed
// calls. Memoize the operation before reserving its units on the same Pi mutation line.
import { SubmissionSettled } from "@earendil-works/pi-durable";
import { isParkedSayCheckpoint, SAID_SIGNAL } from "../durable/said";
import { playerContinuation } from "../agents/player";
import { isPlayerCheckpoint, PLAYER_SIGNAL, playerSpeaker } from "../agents/say";
import { parkedWork } from "../tools/work/write";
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
  /** Post-hook arguments retained by the gate, including harness-only fields. */
  gateArgs?: JsonValue;
  ctx: LoopToolCtx;
  permission?: import("../contract/trace").CallPermission;
};

type AdmissionPlan = {
  basis: Basis;
  work: WorkRef;
  approvals: Ref[];
  units: (Target & { kind: string; resolved: JsonValue; consentRef?: Ref })[];
};

interface RecoveryEvidence {
  reconcile?(scope: TrustedRunScope, intent: EffectIntent, action: string, fence: string,
    mode: "cancel" | "recover"): Promise<FenceDecision>;
  unit?<T>(intent: EffectIntent, target: Target, run: (service: ReturnType<typeof createEvidence>, tools: RecoveryEvidence) => Promise<T>): Promise<T>;
  // Only the destination may attest an unpaired operation never committed.
  aborted?(scope: TrustedRunScope, intent: EffectIntent): Promise<boolean>;
}

export interface ToolEvidence extends RecoveryEvidence {
  producer?: string;
  custody?: string;
  // Run for every Pi tool task. The host resolves effective actions even where the
  // registration lacks a policy. Only proved non-effects may have no units.
  plan(call: ProtectedCall, op: string, identity: { invocation: string; parent?: string }): Promise<AdmissionPlan>;
  // Use the owning coordinator's paired prepare. On recovery it must establish
  // the original decision, including an exact negative for a lost prepare reply.
  prepare?(scope: TrustedScope, intent: EffectIntent, action: ActionId): Promise<
    { prepared: true; fence: Fence; checks: Check[] } | { prepared: false; checks: Check[] }
  >;
  recover?(scope: TrustedRunScope, op: string): Promise<void>;
  // Read recorded results only after fresh authorization.
  // The original dispatch is never repeated from this path.
  replay(admission: ToolAdmission, receipts: Receipt[]): Promise<LoopToolResult>;
}

export type Admit = (call: ProtectedCall) => Promise<{
  admission: ToolAdmission;
  replay?: LoopToolResult;
  execute?: (invoke: () => Promise<LoopToolResult>) => Promise<LoopToolResult>;
  gate?: <T>(invoke: () => Promise<T>) => Promise<T>;
  park?: (answer: LoopToolResult, active?: ReturnType<typeof createEvidence>) => Promise<void>;
  settle?: () => Promise<void>;
}>;

// Also called from the host's durable task recovery when Pi does not rerun an
// unsafe tool. Cancellation races dispatch on the same Pi mutation line.
export async function recoverTool(service: ReturnType<typeof createEvidence>, scope: TrustedRunScope, host: RecoveryEvidence, op: string) {
  const row = await service.recover(scope, op, w => w.recovering(op));
  if (row.phase === "closed") return;
  const answers: (Receipt | "aborted")[] = [];
  for (const intent of row.admission.intents) {
    const target = row.targets[intent.index]!;
    const reconcile = async (active: typeof service, owner: RecoveryEvidence): Promise<Receipt | "aborted"> => {
      if (target.bindingRev && intent.index < row.started && row.negative !== intent.index) {
        const { id } = common(scope, intent, target);
        const decision = await owner.reconcile?.(scope, structuredClone(intent), target.action, id,
          row.phase === "cancelling" ? "cancel" : "recover");
        check(decision && decision.fence === id && (decision.state === "committed" || decision.state === "aborted"), "unresolved");
        if (decision.state === "committed") {
          if (target.local === false) await active.recover(scope, op, w => w.importDecision(intent, id, decision.receipt));
          return decision.receipt;
        }
        check(decision.cause?.trim());
      } else if (row.phase !== "cancelling") {
        const receipt = await active.recover(scope, op, w => w.recoveryReceipt(intent));
        if (receipt.state === "committed") return receipt;
        check(["refused", "conflict", "declined"].includes(receipt.state) ||
          await owner.aborted?.(scope, structuredClone(intent)) === true, "unresolved");
      }
      await active.recover(scope, op, w => w.abortUnit(row, intent));
      return "aborted";
    };
    answers.push(host.unit ? await host.unit(intent, target, reconcile) : await reconcile(service, host));
  }
  await service.recover(scope, op, w => w.closeOperation(row, answers));
}

// Derive the same private fact at reservation and on each authenticated re-entry.
// Only its two digests cross into the host's plan comparison.
export function toolFact(call: ProtectedCall, scope: TrustedRunScope, producer?: string, custody?: string) {
  const { ctx, tool, args, gateArgs } = call;
  const { api } = ctx.pi!;
  const invocation = (task: number) => key(scope, api.conversationId, task);
  const ids = { invocation: invocation(api.taskId), ...(api.parent ? { parent: invocation(api.parent.taskId) } : {}) };
  const argsDigest = gateArgs === undefined ? key(args) : key(args, gateArgs);
  const identity = key(ids, ctx.agent, ctx.run, ctx.callId, tool.name, argsDigest, api.callId, api.parent?.key,
    tool.admission, tool.switchable, call.permission,
    ...(custody ? [tool.tier, tool.from, tool.right, custody] : []),
    ...(ctx.permissions || ctx.right || producer ? [ctx.permissions, ctx.right, producer] : []));
  const fact = { tool: tool.name, task: api.taskId, conversation: api.conversationId, identity, call: api.callId, argsDigest,
    ...(custody && { custody }),
    ...(api.parent && { parent: { task: api.parent.taskId, call: api.parent.callId, keyDigest: key(api.parent.key) } }) };
  return { ids, fact };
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
    bounded([scope, args, call.gateArgs, call.permission, ctx.permissions, ctx.right], bytes);
    const actual = () => toolFact(call, scope, host.producer, host.custody);
    const { ids, fact } = actual();
    const { identity, argsDigest } = fact;
    check(await api.memo("rph.effect.identity", identity, context) === identity);
    const settle = () => host.recover ? host.recover(scope, op) : recoverTool(service, scope, host, op);
    const park = async (answer: LoopToolResult, active = service) => {
      const { parked, park } = answer;
      let saved: NonNullable<Operation["parked"]>;
      if (parked !== undefined) {
        check(tool.carrier && !park && Number.isSafeInteger(parked));
        saved = { task: parked };
      } else {
        check(park?.kind === "sleep");
        bounded(park, bytes);
        const signals = (park.signals ?? []).map(s => key(s.signal, s.key));
        check(signals.length <= scan, "overloaded");
        saved = { checkpoint: key(park.checkpoint), signals, timer: park.until !== undefined };
      }
      await api.commit(tx => active.transaction(scope, tx).park(op, identity, saved), context);
    };
    const prior = await service.recover(scope, op, w => w.operation(op));
    if (prior) {
      check(key(prior.fact) === key(fact) && prior.admission.invocation === ids.invocation && prior.admission.parent === ids.parent);
      const admission = prior.admission;
      // Only Pi's own keyed continuation may re-enter a parked tool. A
      // generic host writer cannot become resumable by copying a tool name.
      const { wake, checkpoint } = api;
      if (host.custody && host.producer && playerSpeaker(tool, args)) {
        check(prior.phase === "dispatched" && ctx.right === "yes", "forbidden");
        bounded([checkpoint, wake], bytes);
        const { fact, parked, targets } = prior;
        const [intent] = admission.intents;
        const [target] = targets;
        check(fact.custody === host.custody && fact.tool === "say" && fact.task === api.taskId &&
          fact.call === api.callId && fact.conversation === api.conversationId && admission.op === op &&
          intent && intent.op === op && admission.intents.length === 1 && !admission.fences.length &&
          target?.action === "say" && !target.bindingRev && target.local !== false, "forbidden");
        await api.commit(async tx => {
          const original = await playerContinuation(tx, ctx, scope, op);
          check(original, "forbidden");
          const { id } = original.checkpoint;
          if (parked) check(!("task" in parked) && parked.checkpoint === key(original.checkpoint) &&
            parked.signals.length === 1 && parked.signals[0] === key(PLAYER_SIGNAL.name, id) &&
            parked.timer === (original.expires !== undefined), "forbidden");
          if (wake) {
            check(parked && isPlayerCheckpoint(checkpoint) && key(checkpoint) === key(original.checkpoint) &&
              (wake.reason === "signal" ? wake.signal === PLAYER_SIGNAL.name && wake.key === id :
                wake.reason === "time" && original.expires !== undefined && api.now() >= original.expires), "forbidden");
          } else check(checkpoint === undefined, "forbidden");
          const w = service.transaction(scope, tx);
          check(key(await w.operation(op)) === key(prior), "stale");
          await w.verify({ scope: scope.path, reads: [], contracts: [],
            sources: [scope.grant, ...admission.approvals, ...(intent.consentRef ? [intent.consentRef] : [])] });
          check(key(await w.replayReceipt(intent)) === key(original.receipt), "stale");
        }, context);
        await service.verify(scope, admission.basis);
        ctx.signal.throwIfAborted();
        return { admission, park, settle };
      }
      if (wake && prior.phase === "dispatched") {
        bounded([checkpoint, wake], bytes);
        const saved = prior.parked;
        check(saved && ("task" in saved
          ? tool.carrier && wake.reason === "tasks" && wake.ended.length === 1 && wake.ended[0] === saved.task
          : saved.checkpoint === key(checkpoint) && (wake.reason === "signal"
            ? saved.signals.includes(key(wake.signal, wake.key)) : saved.timer && wake.reason === "time")), "forbidden");
        if (admission.intents.length) {
          check(wake.reason === "signal" && checkpoint && typeof checkpoint === "object" && !Array.isArray(checkpoint) &&
            tool.from !== "host", "forbidden");
          if (tool.name === "work_wait") {
            const saved = parkedWork(api.taskId, checkpoint);
            check(saved && saved.op === op && saved.invocation === ids.invocation && saved.join === wake.key, "forbidden");
          } else {
            check(checkpoint.tool === tool.name && checkpoint.callId === ctx.callId && key(checkpoint.caller) === key(ctx.agent));
            if (isParkedSayCheckpoint(checkpoint)) {
              check(wake.signal === SAID_SIGNAL.name && wake.key === "said" &&
                ["say", "ask_author", "delegate", "agent_message"].includes(tool.name), "forbidden");
            } else {
              const helpers = checkpoint.helpers;
              check(tool.name === "delegate" && checkpoint.rphHelper === 1 && checkpoint.kind === "delegate" &&
                wake.signal === SubmissionSettled.name && Array.isArray(helpers) && helpers.length === 1, "forbidden");
              const helper = helpers[0];
              check(helper && typeof helper === "object" && !Array.isArray(helper) &&
                helper.key === wake.key && helper.requestId, "forbidden");
            }
          }
        }
        await service.verify(scope, admission.basis);
        ctx.signal.throwIfAborted();
        return { admission, park, settle };
      }
      await settle();
      const authorize = async () => {
        ctx.signal.throwIfAborted();
        await service.verify(scope, admission.basis);
        return service.commit(scope, async w => {
          await w.verify({ scope: scope.path, reads: [], contracts: [],
            sources: [scope.grant, ...admission.approvals, ...admission.intents.flatMap(i => i.consentRef ? [i.consentRef] : [])] });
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
    check(!api.wake && api.checkpoint === undefined, "forbidden");
    const plan = await host.plan(call, op, ids);
    bounded(plan, bytes);
    const { work, basis, units, approvals } = structuredClone(plan);
    check(units.length <= scan && approvals.length <= scan, "overloaded");
    check(identity === actual().fact.identity && !!work.assignment && !!work.attempt && work.job === ctx.agent.job &&
      (work.session === undefined || work.session === scope.session) && (work.run === undefined || work.run === ctx.run) &&
      (work.conversation === undefined || work.conversation === String(api.conversationId)), "forbidden");
    if (tool.admission || tool.tier === "external" || tool.tier === "write" || ["say", "delegate", "work_wait"].includes(tool.name)) {
      check(units.length, "forbidden");
    }
    if (tool.admission) check(units.every(({ action }) => tool.admission!.actions.includes(action)), "forbidden");
    const targets = units.map(({ action, bindingRev, target, local }) => {
      check(action && isRef(target, scope.path.space) && (bindingRev === undefined || bindingRev && host.prepare && host.reconcile));
      check(local === undefined || typeof local === "boolean" && (local || !!bindingRev));
      return { action, bindingRev, target, ...(local !== undefined && { local }) };
    });
    const approvalDigest = key(approvals);
    const intents = units.map(({ kind, target, resolved, consentRef }, index): EffectIntent => ({
      op, index, actor: scope.principal, origin: work, basis, kind, target: target.id, ...(consentRef && { consentRef }),
      argsDigest: key(identity, argsDigest, resolved, targets[index], approvalDigest),
    }));
    const admission: ToolAdmission = { ...ids, scope, work, basis, intents, approvals, fences: [], op };
    const row: Operation = { admission, targets, started: 0, phase: "reserved", fact };
    try {
      await api.commit(tx => service.transaction(scope, tx).invocation(row), context);
      for (const intent of intents) {
        const target = targets[intent.index]!;
        if (!target.bindingRev) continue;
        ctx.signal.throwIfAborted();
        await api.commit(tx => service.transaction(scope, tx).prepare(op, intent.index), context);
        const answer = await host.prepare!(scope, structuredClone(intent), target.action);
        bounded(answer, bytes);
        check(typeof answer.prepared === "boolean" && Array.isArray(answer.checks), "unresolved");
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
      check(identity === actual().fact.identity, "conflict");
      const ready = await api.commit(tx => service.transaction(scope, tx).dispatch(op), context);
      ctx.signal.throwIfAborted();
      return { admission: ready, park, settle };
    } catch (error) {
      if (await service.recover(scope, op, w => w.operation(op))) await settle();
      throw error;
    }
  };
}
