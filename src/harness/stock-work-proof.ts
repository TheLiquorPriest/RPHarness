// §5.delegation. Authenticate the Pi intent and its local destination on
// the same transaction. The assignment and producer sequence spaces differ.
import { LiveDoc, type TaskId, type ToolTaskCheckpoint, type ToolTaskInput, type Tx } from "@earendil-works/pi-durable";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { AuthorityLease, EffectIntent, Receipt, Ref, ToolAdmission, WorkAction } from "../contract";
import { key } from "../evidence/storage";
import type { EvidenceTransaction } from "../evidence/transaction";
import type { Handle, WorkCall } from "../tools/work";
import { Forbidden } from "../tools/work/binding";
import { digest, domain, identity, memos } from "../work/records";
import { same, type Binding } from "./authority";
import { owns } from "../windows/authority";
import { custody, type stockProducer } from "./stock-producer";

export function requireProof(value: unknown): asserts value {
  if (!value) throw new Forbidden();
}

export function handles(lease: AuthorityLease) {
  const { scope, root, actor, store, agent, limits } = lease;
  const secret = createHmac("sha256", lease.cursorKey)
    .update(key("rph.work.tool.v1", identity(scope), root, scope.session, store, actor, agent)).digest();
  return {
    seal(value: Handle) {
      const data = Buffer.from(JSON.stringify(value));
      const limit = value.kind === "park" ? limits.bytes : limits.inputBytes;
      requireProof(data.length <= limit);
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, nonce);
      const token = Buffer.concat([nonce, cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString("base64url");
      requireProof(token.length <= limit);
      return token;
    },
    open(token: string): Handle | undefined {
      if (token.length > Math.max(limits.inputBytes, limits.bytes) || !/^[A-Za-z0-9_-]+$/.test(token)) return;
      try {
        const data = Buffer.from(token, "base64url");
        if (data.length <= 28 || data.toString("base64url") !== token) return;
        const cipher = createDecipheriv("aes-256-gcm", secret, data.subarray(0, 12));
        cipher.setAuthTag(data.subarray(-16));
        return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString("utf8"));
      } catch { return; }
    }
  };
}

export type Invocation = { task: TaskId; callId: string; op: string; invocation: string };

// Re-read the task and original producer reservation, including the parent
// link of a found or scripted call. A stopped task cannot authorize a tool.
export async function authenticate(tx: Tx, writer: EvidenceTransaction, lease: AuthorityLease, id: Invocation,
  action: WorkAction, target: Ref, active?: WorkCall) {
  const row = await writer.operation(id.op);
  requireProof(row && row.phase === "dispatched" && row.fact.custody === custody(lease));
  const { admission, fact, targets } = row;
  const { scope, origin } = lease;
  const task = await tx.task(id.task);
  requireProof(task && task.kind === "pi.tool" && task.conversationId === fact.conversation &&
    task.state.status !== "terminal" && task.state.status !== "completing" &&
    task.memos?.["rph.effect.op"] === id.op && task.memos["rph.effect.identity"] === fact.identity &&
    fact.task === id.task && fact.call === id.callId && fact.tool === (active?.name ?? "work_wait") &&
    admission.invocation === id.invocation && id.invocation === key(scope, fact.conversation, id.task) &&
    same(admission.work, origin) && same(admission.basis, lease.basis) && same(admission.scope, scope) &&
    !("root" in origin) && origin.attempt === scope.path.attempt && origin.conversation === String(fact.conversation) &&
    origin.run === lease.run && origin.job === lease.agent?.job && origin.session === scope.session);
  const input = task.input as ToolTaskInput;
  if (fact.parent) {
    requireProof(input.kind === "nested" && input.call.id === id.callId && input.parent === fact.parent.task &&
      input.parentCallId === fact.parent.call && key(input.key) === fact.parent.keyDigest &&
      admission.parent === key(scope, fact.conversation, input.parent));
  } else requireProof(input.kind === "model" && input.callId === id.callId && !input.unoffered && !admission.parent);
  const cp = task.state.checkpoint as ToolTaskCheckpoint;
  requireProof(cp.phase !== "call" && cp.replay === "safe" && (!cp.tool || cp.tool === fact.tool) &&
    (fact.argsDigest === key(cp.arguments) || input.kind === "nested" && input.key === "found" &&
      fact.argsDigest === key(cp.arguments, cp.arguments)));
  if (active) {
    requireProof(!task.abortRequested && task.state.status === "running" && cp.phase === "execute" &&
      same(cp.arguments, active.args) && same(admission, active.admission));
    const live = await tx.doc(LiveDoc, fact.conversation);
    const slots = fact.parent ? live.nestedTools : live.tools;
    requireProof(live.run && !live.run.afterRun && slots && slots.length <= lease.limits.scan &&
      slots.some(s => s.taskId === task.id && s.callId === id.callId && s.status === "running" && (cp.tool ?? s.name) === fact.tool));
    const generation = await tx.task(live.run.taskId);
    requireProof(generation?.kind === "pi.generation" && generation.conversationId === task.conversationId &&
      !generation.abortRequested && generation.state.status !== "terminal" && generation.state.status !== "completing");
    await writer.verify(admission.basis);
  } else requireProof(task.abortRequested);
  const read = ["list", "read", "events", "check", "details", "result"].includes(action);
  const intent = admission.intents[0];
  requireProof(!admission.fences.length && targets.length === (read ? 0 : 1) && admission.intents.length === targets.length);
  if (!read) requireProof(intent && intent.op === id.op && intent.index === 0 && intent.kind === "work" &&
    intent.actor === scope.principal && same(intent.origin, origin) && same(intent.basis, lease.basis) &&
    intent.target === target.id && same(targets[0].target, target) && targets[0].action === action &&
    !targets[0].bindingRev && targets[0].local !== false);
  return { row, cp };
}

// The destination memo is immutable. Sign its exact version under the original
// producer custody, so the evidence writer can also verify it at publication
// and on replay without an asynchronous lookup on Pi's mutation line.
function memoRef(lease: AuthorityLease, intent: EffectIntent, outcome: Omit<Receipt, "prior">,
  rev: string, part: string): Ref {
  const digest = createHmac("sha256", lease.cursorKey)
    .update(key("rph.work.memo.v1", custody(lease), intent, outcome, rev, part)).digest("hex");
  return { space: lease.scope.path.space, kind: "work-receipt", id: intent.op, rev, part, digest };
}

type Factory = NonNullable<Parameters<typeof stockProducer>[2]>;

export function workDestination(contracts?: Factory) {
  const destination: Factory = (binding, seat) => {
    const other = contracts?.(binding, seat);
    return {
      ...other,
      confirms(scope, proof, tx) {
        if (!("receipt" in proof) || proof.intent.kind !== "work") return other?.confirms(scope, proof, tx) === true;
        if (!tx || !owns(seat, tx) || !binding.current() || !same(scope, binding.lease.scope)) return false;
        const { prior, ...receipt } = proof.receipt;
        const ref = prior[0];
        return prior.length === 1 && !!ref?.part &&
          same(ref, memoRef(binding.lease, proof.intent, receipt, ref.rev, ref.part));
      },
    };
  };
  async function record(tx: Tx, writer: EvidenceTransaction, binding: Binding, admission: ToolAdmission,
    target: Ref, receipt: Receipt) {
    const { scope, op, invocation } = admission;
    const intent = admission.intents[0]!;
    const memo = await memos.get(tx, domain(scope), scope.principal, op);
    requireProof(binding.current() && memo?.assignment === target.id &&
      memo.proof === digest([identity(scope), scope.session, invocation]) &&
      same((memo.reply as { receipt: Receipt }).receipt, receipt) && receipt.op === op && receipt.index === 0);
    const state = receipt.state;
    requireProof(state === "committed" || state === "refused" || state === "conflict");
    const prior = await writer.recoveryReceipt(intent);
    const outcome: Parameters<EvidenceTransaction["finish"]>[2] = { state, prior: [], changes: [], resultRefs: [],
      ...(state === "committed" ? { destinationRef: target } : { cause: receipt.cause }) };
    const { prior: _, ...fields } = outcome;
    const seq = prior.state === "pending" ? String(BigInt(await writer.high()) + 1n) as Receipt["seq"] : prior.seq;
    const expected = { ...fields, op, index: 0, attempt: admission.work.attempt, seq };
    outcome.prior.push(memoRef(binding.lease, intent, expected, receipt.seq, key(receipt)));
    if (prior.state !== "pending") {
      requireProof(same(prior, { ...expected, prior: outcome.prior }));
      return prior;
    }
    return writer.finish(intent, prior.seq, outcome);
  }
  return { destination, record };
}
