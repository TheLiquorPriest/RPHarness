// PLAN §3. A Pi task owns the delegated conversation. Its first checkpoint
// admits the brief and parks atomically. Background anchors belong directly
// to the conversation, outside the ordinary cancellation tree.
import { withAbortSignal, type Context } from "@earendil-works/chord/context";
import { defineDocFamily, defineTask, SubmissionSettled, type Conversation, type ConversationId, type EntryId,
  type Harness, type ModelRef, type SubmissionId, type TaskId, type ToolExecutionApi, type Tx } from "@earendil-works/pi-durable";
import { registerActor } from "../actors/registry.ts";

type Input = { text?: string; agent: string; role: string };
type Result = { submissionId: SubmissionId; conversationId: ConversationId; status: "done" | "unanswered"; answer?: EntryId };
type Phase = { phase: "submit" } | { phase: "settle"; submissionId: SubmissionId };
export type DelegateHandle = { taskId: TaskId<Result>; conversationId: ConversationId; parentId: ConversationId;
  background: boolean; agent: string; role: string };
export type DelegateRequest = { agent: string; role?: string; text?: string; background?: boolean; model?: ModelRef;
  forkAt?: EntryId; key?: string };

const Targets = defineDocFamily<DelegateHandle, DelegateHandle>({
  kind: "rph.delegate", version: 1, scope: "session", family: true, initial: seed => seed, checkpointWhen: () => true,
});
const Calls = defineDocFamily<{ target?: DelegateHandle }, null>({
  kind: "rph.delegate.call", version: 1, scope: "task", family: true, initial: () => ({}), checkpointWhen: () => true,
});
const key = "settled";
export const DelegationTask = defineTask<Input, Phase, Result>({
  name: "rph.delegate", version: 1, initial: () => ({ phase: "submit" }),
  phases: {
    async submit({ input, id }, runtime, ctx) {
      const target = await runtime.snapshot(Targets, String(id), ctx);
      const child = target && await runtime.conversation(target.conversationId, ctx);
      if (!child) throw new Error("delegate_missing");
      await runtime.commit(async tx => {
        const notify = { taskId: id, key };
        const submissionId = await child.admit(tx, input.text === undefined ? { type: "continue", notify }
          : { type: "input", content: input.text, notify });
        return { status: "sleeping", signals: [SubmissionSettled.key(key)], checkpoint: { phase: "settle", submissionId } };
      }, ctx);
    },
    async settle({ state }, runtime, ctx) {
      const receipt = await runtime.readSignal(SubmissionSettled, key, ctx);
      if (receipt?.kind !== "value" || receipt.value.id !== state.checkpoint.submissionId)
        throw new Error("delegate_receipt");
      const { conversationId, status, answer, id } = receipt.value;
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed",
        result: { conversationId, status, submissionId: id, ...(answer ? { answer } : {}) } } }), ctx);
    },
  },
  async abort(_, runtime, ctx) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

export function createDelegationManager(harness: Harness) {
  async function create(tx: Tx, parentId: ConversationId, args: DelegateRequest, owner?: TaskId, source = parentId) {
    const call = owner && await tx.doc(Calls, owner, args.key ?? "delegate", null);
    if (call && call.target) return { ...call.target };
    const { agent, role = agent, background = false } = args;
    const input = { agent, role, ...(args.text === undefined ? {} : { text: args.text }) };
    const taskId = await tx.createTask(DelegationTask, input, {
      conversationId: parentId, ...(owner && !background ? { ownership: { kind: "task", taskId: owner } as const }
        : { ownership: { kind: "conversation" } as const, background }),
    });
    const ownership = { kind: "task", taskId } as const;
    const { id: conversationId } = args.forkAt === undefined ? await tx.createConversation({ ownership })
      : await tx.forkConversation(source, args.forkAt, { ownership });
    await registerActor(tx, conversationId, { id: "helper:" + taskId, name: agent,
      ...(args.model ? { agent: { model: args.model } } : {}) }, false);
    const handle = { taskId, conversationId, parentId, agent, role, background };
    await tx.doc(Targets, String(taskId), handle);
    if (call) call.target = handle;
    return handle;
  }
  async function child(handle: DelegateHandle, ctx: Context) {
    const target = await harness.snapshot(Targets, String(handle.taskId), ctx);
    if (target?.conversationId !== handle.conversationId || target.parentId !== handle.parentId)
      throw new Error("delegate_mismatch");
    return (await harness.conversation(handle.conversationId, ctx))!;
  }
  return {
    async start(parent: Conversation, args: DelegateRequest, ctx: Context) {
      const handle = await parent.commit(tx => create(tx, parent.id, args), ctx);
      harness.resume();
      return handle;
    },
    async delegate(api: ToolExecutionApi, args: DelegateRequest, ctx: Context) {
      const handle = await api.commit(tx => create(tx, api.conversationId, args, api.taskId), ctx);
      await api.details({ ...handle }, ctx);
      if (handle.background) return handle;
      const record = await api.getTask(handle.taskId, ctx);
      return record?.state.status === "terminal" ? record.state.outcome
        : { kind: "wait" as const, on: [handle.taskId], policy: "allSettled" as const, checkpoint: { ...handle } };
    },
    async steer(handle: DelegateHandle, text: string, ctx: Context) {
      return (await child(handle, ctx)).submit({ type: "input", content: text, whenBusy: "steer", whenIdle: "reject" }, ctx);
    },
    async followUp(handle: DelegateHandle, text: string, ctx: Context) {
      return (await child(handle, ctx)).submit({ type: "input", content: text, whenBusy: "followUp" }, ctx);
    },
    async stop(handle: DelegateHandle, ctx: Context) {
      const conversation = await child(handle, ctx);
      await harness.abortTask(handle.taskId, ctx);
      await conversation.abort(ctx);
    },
    async continue(handle: DelegateHandle, ctx: Context, text?: string) {
      const conversation = await child(handle, ctx);
      const [last] = (await conversation.entries({ order: "descending" }, 1, undefined, ctx)).items;
      const next = await harness.commit(tx => create(tx, handle.parentId, { ...handle, text, forkAt: last?.id },
        undefined, handle.conversationId), ctx);
      harness.resume();
      return next;
    },
    async wait(handles: DelegateHandle[], mode: "any" | "allSettled", ctx: Context) {
      if (!handles.length) return [];
      const stop = new AbortController();
      const waitCtx = withAbortSignal(ctx.abortSignal ? AbortSignal.any([stop.signal, ctx.abortSignal]) : stop.signal, ctx);
      const waits = handles.map(handle => harness.waitForTask(handle.taskId, waitCtx));
      try { return mode === "any" ? [await Promise.race(waits)] : await Promise.all(waits); }
      finally { stop.abort(); }
    },
  };
}
