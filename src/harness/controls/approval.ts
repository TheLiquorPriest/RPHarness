// §5.1. Pi keeps the complete preview in the tool task. Bind its original
// custody before presentation and deliver on that task in the receipt writer.
import { LiveDoc, type TaskId, type ToolTaskCheckpoint, type ToolTaskInput, type Tx } from "@earendil-works/pi-durable";
import type { ApprovalAsk, ApprovalsPort, AuthorityLease, RunScope } from "../../contract";
import { APPROVAL } from "../../durable/seat";
import { ASKED, QUESTION, SETTLED, SETTING, questionId, questionOf } from "../../loop/questions";
import { same } from "../authority";
import type { Actor } from "./actor";
import { digest, execution, family } from "./identity";
import type { ControlPorts } from "./ports";

const proofs = family("rph.live-approval");
const address = (scope: RunScope, conversation: number) => digest([scope.user, scope.chat, scope.session, conversation]);

async function original(tx: Tx, id: string, actor: Actor) {
  const at = questionOf(id);
  if (!at || questionId(at) !== id || at.conversation !== actor.runner.conversation ||
    !Number.isSafeInteger(at.task) || at.task <= 0 || !actor.current()) return;
  const task = await tx.task(at.task as TaskId);
  if (!task || task.kind !== "pi.tool" || task.conversationId !== at.conversation || task.abortRequested ||
    task.state.status === "terminal" || task.state.status === "completing" || task.memos?.[`${SETTLED}:${at.key}`]) return;
  const row = task.memos?.[`${ASKED}:${at.key}`] as unknown as { scope: RunScope; ask: ApprovalAsk } | undefined;
  const ask = row?.ask;
  if (!ask || ask.id !== id || !same(row.scope, actor.member.scope) || !same(ask.agent, actor.member.agent) ||
    (at.key !== QUESTION && at.key !== `${QUESTION}:${ask.lane}`) || task.memos?.[`${SETTING}:${ask.lane}`] !== "confirm") return;
  const input = task.input as ToolTaskInput;
  const live = await tx.doc(LiveDoc, task.conversationId);
  const slots = input.kind === "nested" ? live.nestedTools : live.tools;
  if (!slots || slots.length > actor.lease.limits.scan) return;
  const slot = slots.find(item => item.taskId === at.task);
  // Pi parks a beforeTool gate in phase call. Its slot is pending while
  // first presenting the question, then sleeping until a signal wakes it.
  if (!slot || slot.callId !== ask.callId || slot.name !== ask.tool ||
    (task.state.checkpoint as ToolTaskCheckpoint).phase !== "call" ||
    (slot.status !== "sleeping" && !(task.state.status === "running" && slot.status === "pending"))) return;
  if (input.kind === "nested") {
    if (input.call.id !== ask.callId || !("parentTaskId" in slot) || slot.parentTaskId !== input.parent ||
      slot.parentCallId !== input.parentCallId) return;
  } else if (input.kind !== "model" || input.unoffered || input.callId !== ask.callId) return;
  const { run, generation } = actor.member;
  const { callId, tool, lane, args } = ask;
  const { store, root, origin, checkpoint, scope, basis } = actor.lease;
  const rev = digest([scope, store, root, origin, checkpoint, basis, actor.member, row, task.input]);
  return { ask, target: { id, agent: ask.agent.id, callId, tool, lane, argsDigest: digest(args), run, generation, rev } };
}

export function approvalsFor(host: ApprovalsPort, active: () => boolean, caller: () => { lease: AuthorityLease; seat: Actor["seat"] } | undefined) {
  const actors = new Map<string, Actor>();
  const port: ApprovalsPort = {
    permission: (scope, lane) => host.permission(scope, lane),
    settled: (scope, id, how) => host.settled(scope, id, how),
    async asked(scope, ask) {
      const at = questionOf(ask.id);
      const actor = at && actors.get(address(scope, at.conversation));
      if (!actor || !active() || !actor.current()) throw new Error("forbidden");
      const target = await actor.seat.harness.commit(async tx => {
        const source = await original(tx, ask.id, actor);
        if (!source || !same(ask, source.ask) || !same(scope, actor.member.scope)) throw new Error("forbidden");
        const proof = await tx.doc(proofs, ask.id, null);
        // The original gate presents its enrolled reference. A restored
        // memo is a value copy and must already have the original proof.
        if (!active() || !actor.current() || (proof.rev ? proof.rev !== source.target.rev : ask.agent !== actor.runner.agent))
          throw new Error("forbidden");
        proof.rev = source.target.rev;
        return source.target;
      }, actor.seat.own);
      if (!active() || !actor.current()) throw new Error("forbidden");
      // A paired decision always enters through decide with its own mandate.
      const answer = await host.asked(structuredClone(scope), structuredClone({ ...ask, target }));
      if (answer !== undefined || !active() || !actor.current()) throw new Error("forbidden");
      return undefined;
    },
  };
  const approval: NonNullable<ControlPorts["approval"]> = async ({ tx, command, current, candidate, head }) => {
    const { target, answer } = command;
    const ctx = caller();
    const lease = ctx?.lease;
    const at = questionOf(target.id);
    const actor = lease && at && actors.get(address(lease.scope, at.conversation));
    const denied = { state: "refused", reason: "stale" } as const;
    if (!actor || !lease || !at || ctx?.seat !== actor.seat || execution(lease.scope) !== execution(actor.lease.scope) ||
      lease.scope.session !== actor.lease.scope.session || !actor.destination(lease) || !same(actor.lease.agent, lease.agent) ||
      !same(lease.origin, actor.lease.origin) || !same(lease.basis, actor.lease.basis) ||
      lease.checkpoint !== actor.lease.checkpoint || lease.actor !== actor.lease.actor ||
      head.members.filter(m => same(m, actor.member)).length !== 1) return denied;
    const pin = () => active() && current() && actor.current() && actor.approved(candidate);
    if (!pin()) return denied;
    const source = await original(tx, target.id, actor);
    if (!source || !same(source.target, target) || (await tx.doc(proofs, target.id, null)).rev !== target.rev || !pin()) return denied;
    const sent = await tx.signal(at.task as TaskId, APPROVAL, at.key, answer);
    if (sent !== "delivered") return { state: "refused", reason: "settled" };
    return { state: "effective", value: { answered: true }, pin };
  };
  return {
    port, approval,
    add(actor: Actor) {
      const key = address(actor.member.scope, actor.runner.conversation!);
      if (actors.has(key)) throw new Error("control_actor");
      actors.set(key, actor);
    },
    remove(actor: Actor) {
      const key = address(actor.member.scope, actor.runner.conversation!);
      if (actors.get(key) === actor) actors.delete(key);
    },
  };
}
