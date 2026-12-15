// §5.delegation. Use Pi's tool commit for both authorization and the WorkApi
// write. Pi consumes the keyed signal once. The service owns the deadline.
import { compile, lit, obj, str } from "@earendil-works/pi-schema";
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type { Command, JsonObject, JsonValue, Receipt, Subscription, TrustedScope, WorkMessage, WorkRef, WorkReply } from "../../contract";
import type { LoopToolResult, PiCall } from "../../loop/types";
import { causeOf, Forbidden, Unavailable, verify, type Bound, type Continuation, type WorkBinding } from "./binding";
import { cancellation, Invalid, selector } from "./inputs";
import { identity, joinView, message, outcomes, subscription } from "./read";

const checkpoint = compile(obj({
  type: lit("work_wait"), assignment: str(), join: str(), invocation: str(), op: str(), proof: str(),
}));

/** The abort hook uses only this key with the original task and authenticated
 * checkpoint. No child or conversation is owned by the waiting tool. */
export function parkedWork(task: TaskId, value: JsonValue | undefined) {
  const saved = checkpoint.validate(value);
  if (!saved.ok) return;
  const { assignment, join, invocation, op, proof } = saved.value;
  return { task, assignment, join, invocation, op, proof };
}

type Parked = NonNullable<ReturnType<typeof parkedWork>>;

function receiptOf(binding: Pick<WorkBinding, "open">, saved: Parked) {
  const proof = binding.open(saved.proof);
  if (proof?.kind !== "park" || proof.task !== saved.task || proof.join !== saved.join ||
    proof.assignment !== saved.assignment || proof.invocation !== saved.invocation || proof.receipt.op !== saved.op)
    throw new Forbidden();
  return proof.receipt;
}

// Called by cancelParked under its own cleanup context. Authenticate the
// original invocation and the exact detach operation in this writer. A stale
// assignment revision rolls back, never broadens the target to a child.
export async function detachParkedWork(tx: Tx, task: TaskId, value: JsonValue | undefined,
  authorize: (tx: Tx, saved: Parked) => Promise<(Pick<WorkBinding, "open" | "service"> & {
    scope: TrustedScope; op: string; expectedRev?: string;
  }) | undefined>) {
  const saved = parkedWork(task, value);
  if (!saved) return;
  const bound = await authorize(tx, saved);
  if (!bound || !bound.op || bound.op === saved.op) throw new Forbidden();
  receiptOf(bound, saved);
  const { service, scope, op, expectedRev } = bound;
  const { assignment, join } = saved;
  const current = await service.continuation(tx, scope, assignment, join);
  if (!("id" in current)) return;
  if (current.id !== join || current.assignment !== assignment || current.checkpoint !== saved.invocation ||
    current.generation !== scope.generation) throw new Forbidden();
  if (current.state !== "waiting") return;
  if (!expectedRev) throw new Forbidden();
  return service.inTransaction(tx).writes.detach(scope, { assignment, op, expectedRev }, join);
}

type Decision = WorkReply<{
  join?: Continuation;
  subscription?: Subscription;
  message?: WorkMessage;
  work?: WorkRef;
  survivors?: WorkRef[];
}>;

async function wait(b: Bound, pi: PiCall, tx: Tx, command: Command): Promise<Decision> {
  const { call, binding, deps } = b;
  if (call.name !== "work_wait") throw new Invalid();
  const { api } = pi;
  const { scope, invocation } = call.admission;
  const { assignment, op } = command;
  const saved = parkedWork(api.taskId, api.checkpoint);
  const wake = api.wake;
  if (wake || api.checkpoint !== undefined) {
    if (!saved || saved.assignment !== assignment || saved.invocation !== invocation || saved.op !== op ||
      wake?.reason !== "signal" || wake.key !== saved.join || wake.signal !== deps.joined.name) throw new Forbidden();
    return resume(saved.join, receiptOf(binding, saved));
  }

  // The same op and arguments find the committed receipt even when a crash
  // separated registration from Pi's park. Do not rejoin on a wake.
  const reply = await binding.service.inTransaction(tx).writes.join(scope, command, selector(call.args));
  if (!reply.ok) return reply;
  return resume(reply.join.id, reply.receipt);

  async function resume(id: string, receipt: Receipt): Promise<Decision> {
    const join = await binding.service.continuation(tx, scope, assignment, id);
    if (!("id" in join)) {
      if (!saved || !wake) throw new Forbidden();
      return { ok: true, receipt, join };
    }
    if (b.access?.kind === "continuation") throw new Forbidden();
    if (join.assignment !== assignment || join.id !== id || join.generation !== scope.generation ||
      join.checkpoint !== invocation) throw new Forbidden();
    return { ok: true, receipt, join };
  }
}

async function change(b: Bound, pi: PiCall, tx: Tx): Promise<Decision> {
  const { binding, call } = b;
  const { scope, op, basis } = call.admission;
  await verify(b, "write", tx);
  const { name, args } = call;
  if (name === "work_list" || name === "work_result" || name === "work_read") throw new Invalid();
  const command: Command = { assignment: args.assignment, expectedRev: args.rev, op,
    ...("piece" in args && args.piece && { piece: args.piece }) };
  if (name === "work_wait") return wait(b, pi, tx, command);
  const writes = binding.service.inTransaction(tx).writes;
  switch (name) {
    case "work_detach": return writes.detach(scope, command, args.join);
    case "work_watch": {
      const { mode, subscription, changes, checkEveryMs } = args;
      if (mode === "unsubscribe") {
        if (!subscription || changes || checkEveryMs !== undefined) throw new Invalid();
        return writes.unsubscribe(scope, command, subscription);
      }
      if (subscription || !changes?.length) throw new Invalid();
      return writes.subscribe(scope, command, { mode, changes, checkEveryMs, recipient: scope.principal });
    }
    case "work_steer": {
      const target = await binding.steer(tx);
      if (!target) throw new Forbidden();
      call.signal.throwIfAborted();
      return writes.steer(scope, command, target.recipient, target.body, args.urgent ? "urgent" : "normal");
    }
    case "work_answer": {
      const h = binding.open(args.question);
      if (h?.kind !== "question" || h.assignment !== args.assignment || h.piece !== args.piece ||
        h.rev !== args.rev) throw new Forbidden();
      const choice = await binding.answer(tx, h.question);
      if (!choice) throw new Forbidden();
      call.signal.throwIfAborted();
      return writes.answer(scope, command, h.question, choice);
    }
    case "work_transfer": {
      const transfer = await binding.transfer(tx);
      if (!transfer) throw new Forbidden();
      call.signal.throwIfAborted();
      return writes.transfer(scope, command, transfer.recipient, transfer.limits);
    }
    case "work_cancel": return writes.cancel(scope, cancellation(args, op));
    case "work_retry": return writes.retry(scope, { ...command, piece: args.piece }, basis);
    case "work_resume": {
      const cut = await binding.cut(tx);
      if (!cut) throw new Forbidden();
      call.signal.throwIfAborted();
      return writes.resume(scope, command, cut);
    }
  }
}

export interface Answer {
  key: string;
  data: JsonObject;
  receipt?: Receipt;
  error?: boolean;
}

export async function write(b: Bound, pi: PiCall): Promise<Answer | Pick<LoopToolResult, "park">> {
  const { api, context } = pi;
  const { joined } = b.deps;
  const { reply, proof, receipt } = await api.commit(async tx => {
    const decision = await change(b, pi, tx);
    const receipt = b.binding.record ? await b.binding.record(tx, decision.receipt) : decision.receipt;
    b.call.signal.throwIfAborted();
    const proof = decision.ok && decision.join?.state === "waiting"
      ? b.binding.seal({ kind: "park", receipt: decision.receipt, assignment: decision.join.assignment,
        join: decision.join.id, task: api.taskId, invocation: b.call.admission.invocation })
      : undefined;
    return { reply: decision, proof, receipt };
  }, context);
  const status = { state: reply.receipt.state, seq: reply.receipt.seq };
  if (!reply.ok) return { key: receipt.state, receipt, error: true, data: { ...status, cause: causeOf(reply.cause) } };
  const { join } = reply;
  if (join) {
    if (api.wake) {
      if (api.wake.reason !== "signal") throw new Forbidden();
      const signal = await api.readSignal(joined, api.wake.key, context);
      if (signal?.kind !== "value" || signal.value.rev !== join.rev || join.state === "waiting") throw new Unavailable();
    }
    if (!("id" in join)) {
      const { state, rev, interrupt } = join;
      return { key: state, data: { state, rev, interrupt } };
    }
    if (join.state === "waiting") {
      const { invocation, op } = b.call.admission;
      if (!proof) throw new Unavailable();
      return { park: { kind: "sleep", signals: [joined.key(join.id)],
        checkpoint: { type: "work_wait", assignment: join.assignment, join: join.id, invocation, op, proof } } };
    }
    const rows = b.call.name === "work_wait" ? await outcomes(b, join) : {};
    return { key: join.state, receipt, data: { ...status, join: joinView(join), ...rows } };
  }
  return { key: receipt.state, receipt, data: {
    ...status, ...(reply.message && { message: message(b, reply.message) }),
    ...(reply.subscription && { subscription: subscription(reply.subscription) }),
    ...(reply.work && { work: identity(reply.work) }),
    ...(reply.survivors && { survivors: reply.survivors.map(identity) }),
  } };
}
