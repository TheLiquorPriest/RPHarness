// §5.recovery. A reservation binds the target revision before either participant
// derives a fence. Only the participant storing a pin can attest its private proof.
import type { ConversationId } from "@earendil-works/pi-durable";
import type { Fence } from "../contract/contracts";
import type { EffectIntent, Receipt, Ref, TrustedScope } from "../contract/evidence";
import type { ToolAdmission } from "../contract/tools";
import { check, isRef, key, sequence } from "./storage";

export type Target = { target: Ref; action: string; bindingRev?: string; local?: boolean };
export type Operation = {
  admission: ToolAdmission;
  targets: Target[];
  fact: {
    custody?: string;
    tool: string; task: number; conversation: ConversationId; identity: string; call: string; argsDigest: string;
    parent?: { task: number; call: string; keyDigest: string };
  };
  answer?: { actual: string; visible: string };
  parked?: { task: number } | { checkpoint: string; signals: string[]; timer: boolean };
  started: number;
  negative?: number;
  phase: "reserved" | "dispatched" | "cancelling" | "closed";
};

export function common(scope: TrustedScope, intent: EffectIntent, target: Target): Omit<Fence, "pinned"> {
  const { action, bindingRev } = target;
  check(action && bindingRev && intent.target === target.target.id);
  return { id: key(scope, intent, action, bindingRev), action, bindingRev, scope: scope.path,
    op: intent.op, index: intent.index, basis: intent.basis, grant: scope.grant };
}

export function matchFence(operation: Operation, fence: Fence) {
  const { admission, targets } = operation;
  const { pinned, ...shared } = fence;
  const intent = admission.intents[fence.index];
  const target = targets[fence.index];
  check(intent && target && key(shared) === key(common(admission.scope, intent, target)) &&
    Array.isArray(pinned) && pinned.every(ref => isRef(ref, admission.scope.path.space)));
}

const transitions: Record<Receipt["state"], Receipt["state"][]> = {
  pending: ["staged", "applied", "committed", "placed", "declined", "refused", "conflict", "uncertain"],
  staged: ["committed", "applied", "declined", "refused", "conflict", "uncertain"],
  uncertain: ["committed", "applied", "placed", "declined", "refused", "conflict"],
  applied: ["committed", "placed", "reversed", "superseded"],
  committed: ["placed", "reversed", "superseded"],
  placed: ["reversed", "superseded"],
  refused: [], declined: [], conflict: [], reversed: [], superseded: [],
};

export function matchReceipt(intent: EffectIntent, target: Ref, receipt: Receipt, prior: Receipt, external = false) {
  const { state, op, index, attempt, seq, changes, resultRefs, destinationRef } = receipt;
  const space = intent.basis.scope.space;
  check(op === intent.op && index === intent.index && attempt === intent.origin.attempt &&
    sequence(seq) && sequence(prior.seq) && (external ? BigInt(seq) > 0n : BigInt(seq) > BigInt(prior.seq)) && transitions[prior.state].includes(state));
  check(intent.target === target.id && isRef(target, space) && receipt.prior.every(ref => isRef(ref, space)));
  const refs = [...changes, ...resultRefs, ...(destinationRef ? [destinationRef] : [])];
  if (["declined", "refused", "conflict", "uncertain"].includes(state)) {
    check(!changes.length && !resultRefs.length && receipt.cause);
  } else check(refs.length);
  // A unit names one immutable result. Split multi-target writes into ordered units.
  check(refs.every(ref => key(ref) === key(target)));
}
