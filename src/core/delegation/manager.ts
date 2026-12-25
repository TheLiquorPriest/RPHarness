// CONTRACT-SPEC §§2.4,2.6. A Pi task owns the delegated conversation. Its first checkpoint
// admits the brief and parks atomically. Background anchors belong directly
// to the conversation, outside the ordinary cancellation tree.
import { createHash } from "node:crypto";
import { withAbortSignal, type Context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, defineTask, SubmissionSettled, type Conversation, type ConversationId, type EntryId,
  type Harness, type ModelRef, type SubmissionId, type TaskId, type ToolExecutionApi, type Tx } from "@earendil-works/pi-durable";
import { activeRunEpoch, ActorState, recordRunEpochSubmission, recordRunEpochTask, registerActor, RunEpochRegistry } from "../actors/registry.ts";
import { assertNotHelperAncestorWait, hostWait, waitPriority } from "../rooms/wait-graph.ts";

export const DelegationScopeDoc = defineDoc<{ allowedPaths?: string[] }>({
  kind: "rph.delegate.scope", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({}), checkpointWhen: () => true,
});
const callKey = (key: string) => createHash("sha256").update(key).digest("hex");

function normalizePrefix(path: string) {
  if (path.startsWith("/") || /[\\:\0]/.test(path)) throw new Error("path_forbidden");
  const parts = path.normalize("NFC").split("/").filter(p => p && p !== ".");
  if (!parts.length || parts.includes("..")) throw new Error("path_forbidden");
  return parts.join("/");
}

export async function setDelegationScope(tx: Tx, source: ConversationId, child: ConversationId,
  requested?: readonly string[]) {
  // A helper cannot widen its grant by delegating again or continuing a fork.
  const parent = (await tx.doc(DelegationScopeDoc, source)).allowedPaths;
  const paths = requested?.length ? [...new Set(requested.map(normalizePrefix))] : parent && [...parent];
  if (!paths?.length) return;
  if (parent?.length && paths.some(path => !parent.some(p => path === p || path.startsWith(p + "/"))))
    throw new Error("path_forbidden");
  (await tx.doc(DelegationScopeDoc, child)).allowedPaths = paths;
}

type Input = { text?: string; agent: string; role: string; runEpochId?: string };
type Result = { submissionId: SubmissionId; conversationId: ConversationId; status: "done" | "unanswered"; answer?: EntryId };
type Phase = { phase: "submit" } | { phase: "settle"; submissionId: SubmissionId };
export type DelegateHandle = { taskId: TaskId<Result>; conversationId: ConversationId; parentId: ConversationId;
  background: boolean; agent: string; role: string };
export type DelegateRequest = { agent: string; role?: string; text?: string; background?: boolean; model?: ModelRef;
  forkAt?: EntryId; key?: string; allowedPaths?: readonly string[] };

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
        if (input.runEpochId && (await tx.doc(RunEpochRegistry)).epochs[input.runEpochId]?.silentAborted)
          return { status: "terminal", outcome: { status: "aborted" } };
        const notify = { taskId: id, key };
        const submissionId = await child.admit(tx, input.text === undefined ? { type: "continue", notify }
          : { type: "input", content: input.text, notify });
        if (input.runEpochId) await recordRunEpochSubmission(tx, input.runEpochId, child.id, submissionId);
        return { status: "sleeping", signals: [SubmissionSettled.key(key)], checkpoint: { phase: "settle", submissionId } };
      }, ctx);
    },
    async settle({ input, state }, runtime, ctx) {
      const receipt = await runtime.readSignal(SubmissionSettled, key, ctx);
      if (receipt?.kind !== "value" || receipt.value.id !== state.checkpoint.submissionId)
        throw new Error("delegate_receipt");
      const { conversationId, status, answer, id } = receipt.value;
      await runtime.commit(async tx => {
        if (input.runEpochId && (await tx.doc(RunEpochRegistry)).epochs[input.runEpochId]?.silentAborted)
          return { status: "terminal", outcome: { status: "aborted" } };
        return { status: "terminal", outcome: { status: "completed",
          result: { conversationId, status, submissionId: id, ...(answer ? { answer } : {}) } } };
      }, ctx);
    },
  },
  async abort(_, runtime, ctx) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

export function createDelegationManager(harness: Harness) {
  async function create(tx: Tx, parentId: ConversationId, args: DelegateRequest, owner?: TaskId, source = parentId) {
    const call = owner && await tx.doc(Calls, owner, callKey(args.key ?? "delegate"), null);
    if (call && call.target) return { ...call.target };
    const { agent, role = agent, background = false } = args;
    const runEpochId = await activeRunEpoch(tx, parentId);
    const input = { agent, role, ...(runEpochId && { runEpochId }), ...(args.text === undefined ? {} : { text: args.text }) };
    const taskId = await tx.createTask(DelegationTask, input, {
      conversationId: parentId, ...(owner && !background ? { ownership: { kind: "task", taskId: owner } as const }
        : { ownership: { kind: "conversation" } as const, background }),
    });
    const ownership = { kind: "task", taskId } as const;
    const { id: conversationId } = args.forkAt === undefined ? await tx.createConversation({ ownership })
      : await tx.forkConversation(source, args.forkAt, { ownership });
    await setDelegationScope(tx, source, conversationId, args.allowedPaths);
    if (runEpochId) await recordRunEpochTask(tx, runEpochId, taskId);
    await registerActor(tx, conversationId, { id: "helper:" + taskId, name: agent, role, standing: false,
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
      if (!handles.length) throw new Error("delegate_missing");
      const parent = handles[0].parentId;
      const joined = await hostWait(harness, ctx, async (tx, signalKey) => {
        if (handles.some(h => h.parentId !== parent)) throw new Error("delegate_mismatch");
        await assertNotHelperAncestorWait(tx, parent, handles.map(h => h.conversationId));
        const state = await tx.doc(ActorState, parent);
        const targets: string[] = [];
        for (const handle of handles) {
          const task = await tx.task(handle.taskId);
          const child = await tx.conversation(handle.conversationId);
          if (task?.kind !== DelegationTask.definition.name || task.conversationId !== parent ||
            child?.owner?.taskId !== handle.taskId) throw new Error("delegate_mismatch");
          if (task.state.status !== "terminal") targets.push("actor:helper:" + handle.taskId);
        }
        return { waiterNodeId: "actor:" + state.id, signalKey, kind: "delegate_wait", createdAt: Date.now(),
          priority: waitPriority(parent, state.standing),
          targetNodeIds: mode === "any" && targets.length < handles.length ? [] : targets };
      }, async (cycle, release) => {
        const stop = new AbortController();
        const waitCtx = withAbortSignal(ctx.abortSignal ? AbortSignal.any([stop.signal, ctx.abortSignal]) : stop.signal, ctx);
        let remaining = handles.length;
        const waits = handles.map(async handle => {
          const task = await harness.waitForTask(handle.taskId, waitCtx);
          if (mode === "allSettled" && --remaining) await release("actor:helper:" + task.id);
          return task;
        });
        try {
          const done = mode === "any" ? Promise.race(waits).then(task => [task]) : Promise.all(waits);
          return await Promise.race([done, cycle]);
        } finally { stop.abort(); }
      });
      return Array.isArray(joined) ? joined : { status: joined.kind, cyclePath: joined.cyclePath, brokenEdge: joined.brokenEdge };
    },
  };
}
