// §5.recovery. Pi's tool task owns invocation identity, including nested and resumed
// calls. Memoize the operation before reserving its units on the same Pi mutation line.
import type { Basis, EffectIntent, Receipt, Ref, TrustedRunScope } from "../contract/evidence";
import type { Fence } from "../contract/contracts";
import type { JsonValue } from "../contract/json";
import type { ToolAdmission } from "../contract/tools";
import type { WorkRef } from "../contract/work";
import type { LoopTool, LoopToolCtx, LoopToolResult } from "../loop/types";
import type { createEvidence } from "./service";
import { check, key } from "./storage";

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
  fences: Fence[];
  units: { kind: string; target: string; resolved: JsonValue; consentRef?: Ref }[];
};

export interface ToolEvidence {
  // Run for every Pi tool task. The host resolves effective actions even where the
  // registration lacks a policy. Only proved non-effects may have no units.
  plan(call: ProtectedCall, op: string, identity: { invocation: string; parent?: string }): Promise<AdmissionPlan>;
  // Read recorded results, join pending work, or reconcile with the destination.
  // The original dispatch is never repeated from this path.
  replay(admission: ToolAdmission, receipts: Receipt[]): Promise<LoopToolResult>;
}

export type Admit = (call: ProtectedCall) => Promise<{ admission: ToolAdmission; replay?: LoopToolResult }>;

export function toolAdmission(service: ReturnType<typeof createEvidence>, scope: TrustedRunScope, host: ToolEvidence): Admit {
  return async (call) => {
    const { ctx, tool, args } = call;
    const { pi } = ctx;
    check(pi && ctx.scope.turn === scope.turn && ctx.scope.session === scope.session &&
      ctx.scope.chat === scope.chat && ctx.scope.user === scope.user, "forbidden");
    const { api, context } = pi;
    const op = await api.memo("rph.effect.op", crypto.randomUUID(), context);
    check(typeof op === "string");
    const invocation = (task: number) => key(scope.host, scope.user, scope.chat, scope.path, scope.generation, api.conversationId, task);
    const ids = { invocation: invocation(api.taskId), ...(api.parent ? { parent: invocation(api.parent.taskId) } : {}) };
    const { work, basis, units, approvals, fences } = await host.plan(call, op, ids);
    check(!!work.assignment && !!work.attempt && work.job === ctx.agent.job &&
      (work.session === undefined || work.session === scope.session) && (work.run === undefined || work.run === ctx.run), "forbidden");
    if (tool.admission || tool.tier === "external" || tool.tier === "write") check(units.length, "forbidden");
    if (tool.admission) check(units.every(({ kind }) => tool.admission!.actions.includes(kind)), "forbidden");
    const intents = units.map(({ kind, target, resolved, consentRef }, index): EffectIntent => ({
      op, index, actor: scope.principal, origin: work, basis, kind, target, consentRef,
      argsDigest: key(tool.name, args, resolved, target, approvals, fences, tool.admission, tool.switchable),
    }));
    const admission: ToolAdmission = { ...ids, scope, work, basis, intents, approvals, fences, op };
    const identity = key(admission, ctx.agent, ctx.run, tool.name, args, api.callId, api.parent?.key);
    check(await api.memo("rph.effect.identity", identity, context) === identity);
    const results = await api.commit(async (tx) => {
      const writer = service.transaction(scope, tx);
      await writer.invocation(admission, { tool: tool.name, task: api.taskId, conversation: api.conversationId,
        identity, call: api.callId, argsDigest: key(args) });
      const reserved: { created: boolean; receipt: Receipt }[] = [];
      for (const intent of intents) reserved.push(await writer.reserve(intent));
      check(reserved.every((r) => r.created === reserved[0]!.created));
      return reserved;
    }, context);
    if (results.length && !results[0]!.created) return { admission, replay: await host.replay(admission, results.map((r) => r.receipt)) };
    await service.verify(scope, basis);
    ctx.signal.throwIfAborted();
    return { admission };
  };
}
