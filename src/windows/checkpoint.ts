// §5.recovery. Join the dispatched Pi operation. A window-effect destination
// addresses one immutable receipt, which in turn pins the actual cut and line.
import type { Tx } from "@earendil-works/pi-durable";
import type { ArtifactsApi, EffectIntent, Receipt, Ref, ToolAdmission, TrustedScope } from "../contract";
import type { createArtifactService } from "../artifacts/service";
import { Refusal, type Authority } from "../artifacts/store";
import type { createEvidence } from "../evidence/service";
import { key } from "../evidence/storage";
import { sameScope, type Binding } from "../harness/authority";
import { transact, type Action, type Command, type WindowWriter } from "./actions";
import { owns } from "./authority";
import { check, hash, receipts, same, Store, WindowError, type Cut, type Seat, type WindowAuthority, type WindowOptions } from "./storage";

type Mutation = "create" | "revise" | "amend" | "lock";
type Artifact = { [K in Mutation]: { kind: K; input: Parameters<ArtifactsApi[K]>[1] } }[Mutation];
export type WindowPlan = Pick<Command, "expected" | "sources" | "reason" | "index"> & {
  id: string;
  actionId: string;
  action: Action;
  artifact?: Artifact;
};

// Use this in the evidence planner. The read tool's answer is unknown until
// after dispatch. Its independently held output digest is checked at admission.
export function windowUnit(scope: TrustedScope, op: string, plan: WindowPlan) {
  const { action, id, index } = plan;
  const resolved = hash({ ...plan, action: action.kind === "into" ? { ...action, text: undefined } : action });
  const target: Ref = { kind: "window-effect", space: scope.path.space, id, rev: key(op, index),
    digest: key(scope.host, scope.user, scope.chat, scope.principal, scope.path, scope.generation, op, index, resolved) };
  return { target, kind: plan.actionId, action: plan.actionId, resolved };
}

export interface WindowUnit {
  binding: Binding;
  seat: Seat;
  service: Pick<ReturnType<typeof createEvidence>, "transaction">;
  plan: WindowPlan;
  invocation: string;
  checkpoint: string;
  outputDigest?: string;
  artifact?: { auth: Authority; inTransaction: ReturnType<typeof createArtifactService>["inTransaction"] };
  draft?: WindowWriter["draft"];
  stage?(tx: Tx, intent: EffectIntent, receipt: Receipt): Promise<void>;
  // Persist a namespace or release change and any pending delivery in this Tx.
  settle(tx: Tx, command: Command, cut: Cut, receipt: Receipt): Promise<boolean>;
}

export async function commitUnit(active: WindowUnit, options: WindowOptions, auth: WindowAuthority,
  action: Action, admission: ToolAdmission) {
  const { binding, seat, service, invocation } = active;
  const { scope, use, agent, basis, origin } = binding.lease;
  const plan = structuredClone(active.plan);
  const { op } = admission;
  const { index, expected, sources, reason } = plan;
  const intent = admission.intents[index];
  check(intent && intent.index === index && intent.op === op && intent.actor === scope.principal &&
    intent.target === plan.id && sameScope(admission.scope, scope) && same(admission.basis, basis) &&
    same(admission.work, origin) && invocation === admission.invocation && binding.lease.checkpoint === active.checkpoint &&
    agent && binding.lease.actor === agent.id && same(agent, action.by) &&
    (!admission.work.run || admission.work.run === binding.lease.run) &&
    same(plan.action, action) && (action.kind !== "into" || active.outputDigest === hash(action.text)), "forbidden");
  const unit = windowUnit(scope, op, plan);
  const fence = admission.fences.find(f => f.index === index);
  const current = () => auth.current() && (fence
    ? use.kind === "effect" && use.local && use.action === fence.action && use.bindingRev === fence.bindingRev &&
      same(use.intent, intent) && binding.lease.held(fence)
    : use.kind === "evidence" && use.action === "record");
  check(current(), "forbidden");
  const command = { op, index, expected, sources, reason, action, admission };
  return seat.harness.commit(async tx => {
    check(owns(seat, tx) && current(), "forbidden");
    const w = service.transaction(scope, tx);
    const row = await w.operation(op);
    const target = row?.targets[index];
    check(row && same(row.admission, admission) && target && same(target.target, unit.target) &&
      target.bindingRev === fence?.bindingRev && intent.kind === unit.kind && target.action === unit.action &&
      intent.argsDigest === key(row.fact.identity, row.fact.argsDigest, unit.resolved, target, key(admission.approvals)), "forbidden");
    const prior = await w.recoveryReceipt(intent);
    const writer: WindowWriter = {
      ...options, draft: active.draft,
      async authorize(_, t, cmd, replay) {
        if (!current() || t.id !== plan.id || !same(cmd, command)) return false;
        if (replay) return prior.state === "committed" && (row.phase === "dispatched" || row.phase === "closed");
        return prior.state === "pending" && row.phase === "dispatched" &&
          !!plan.artifact === (!!t.artifact && ["make", "write", "lock"].includes(action.kind));
      },
      async artifact(_, t) {
        const a = active.artifact;
        const edit = plan.artifact;
        check(a && edit && edit.input.artifact === t.artifact && same(edit.input.basis, basis) &&
          edit.input.op === op && (action.kind === "make" ? edit.kind === "create" : action.kind === "lock" ?
            edit.kind === "lock" : action.kind === "write" && (edit.kind === "revise" ||
              edit.kind === "amend" && action.reason?.trim() && same(edit.input.reasonRef, reason))), "forbidden");
        const api = a.inTransaction({ tx, seat, scope, auth: a.auth });
        const result = edit.kind === "create" ? await api.create(scope, edit.input) :
          edit.kind === "lock" ? await api.lock(scope, edit.input) :
          edit.kind === "amend" ? await api.amend(scope, edit.input) : await api.revise(scope, edit.input);
        check(result.ok && current(), "forbidden");
        const db = new Store(options, scope, auth, seat, tx);
        const after = await db.head(t);
        check(after && same(result.revision.parts, (await db.all(after.cut, "parts")).map(p => p.detail)));
        return after.cut.content;
      },
      async receipt(_, __, proposed) {
        // The local paired decision reads this exact destination inside finish.
        // No other evidence mutation may intervene before finish allocates seq.
        return { ...proposed, changes: [unit.target], resultRefs: [unit.target], destinationRef: unit.target,
          seq: String(BigInt(await w.high()) + 1n) as Receipt["seq"] };
      },
      async settle(_, __, cmd, receipt, cut) {
        check(current(), "forbidden");
        check(await confirmed(new Store(options, scope, auth, seat, tx), intent, receipt));
        await active.stage?.(tx, intent, receipt);
        const actual = await w.finish(intent, prior.seq, { state: "committed", changes: receipt.changes,
          prior: receipt.prior, resultRefs: receipt.resultRefs, destinationRef: receipt.destinationRef });
        check(same(receipt, actual));
        return await active.settle(tx, cmd, cut, actual) && auth.current();
      },
    };
    const result = await transact(writer, { tx, seat, scope, auth }, command);
    check(!result.replay || same(prior, result.receipt));
    return result;
  }, seat.own);
}

export async function confirmed(db: Store, intent: EffectIntent, receipt: Receipt) {
  if (!db.tx || receipt.destinationRef?.kind !== "window-effect" || receipt.state !== "committed" ||
    intent.op !== receipt.op || intent.index !== receipt.index || intent.actor !== db.s.principal ||
    intent.origin.attempt !== receipt.attempt || !same(intent.basis.scope, db.s.path)) return false;
  const memo = await db.get(receipts, intent.op, intent.index);
  if (!memo || memo.identity !== hash(db.s) || !same(memo.intent, intent) ||
    !same(memo.receipt, receipt) || memo.ref.id !== intent.target) return false;
  const cut = await db.cut(db.target({ id: intent.target }), memo.ref.rev);
  return same(cut.ref, memo.ref) && same(cut.scope, db.s.path) && same(receipt.prior, cut.previous ? [cut.previous] : []) &&
    (!memo.line || (await db.row(cut, "speech", cut.sections.speech.count)).id === memo.line);
}

export function failure(error: unknown) {
  if (error instanceof WindowError) return error;
  if (error instanceof Refusal || error instanceof Error && error.message === "forbidden") return new WindowError("forbidden");
  return new WindowError("unavailable");
}
