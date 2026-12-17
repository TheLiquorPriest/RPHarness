// PLAN §§3,7 W4. Pi Durable owns task lifetimes, child conversations,
// queued input, joins and SubmissionSettled. The background flag belongs
// on the conversation-owned task at creation, never on the tool task.
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  configure, defineDoc, defineDocFamily, defineExtension, defineTask, defineTool, SubmissionSettled,
  type AgentChange, type ConversationId, type EntryId, type Harness, type SettledSubmissionRecord,
  type TaskId, type ToolExecutionApi, type Tx,
} from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { failure, guidanceText, result, type TextProvider } from "../files/guidance-text.ts";

type Identity = { agent: string; role: string };
type Job = Identity & { taskId: TaskId; conversationId: ConversationId };
type Start = Identity & { prompt?: string };
export type DelegateOptions = {
  harness: () => Harness;
  text?: TextProvider;
  registerActor?: (tx: Tx, id: ConversationId, actor: { id: string; name: string }) => Promise<void>;
  configureAgent?: (identity: Identity, parent: ConversationId) => AgentChange;
};
const Receipt = defineDoc<{ job?: Job }>({
  kind: "rph.delegate.receipt", version: 1, scope: "task", checkpointWhen: () => true, initial: () => ({}),
});
const Jobs = defineDocFamily<{ job: Job; pending: string[] }, Job>({
  kind: "rph.delegate.job", version: 1, family: true, scope: "conversation", history: "latest", fork: "initial",
  checkpointWhen: () => true, initial: job => ({ job, pending: ["start"] }),
});

async function answer(tx: Tx, record: SettledSubmissionRecord): Promise<Record<string, JsonValue>> {
  if (record.status !== "done") return { status: record.status, reason: record.reason };
  const entry = record.answer && await tx.entry(record.answer);
  const text = entry?.model?.flatMap(m => m.role === "assistant"
    ? m.content.flatMap(block => block.type === "text" ? [block.text] : []) : []).join("\n");
  return { status: record.status, answer: record.answer ?? null, text: text ?? "" };
}

export const DelegateTask = defineTask<Start, { phase: "run" }, JsonValue>({
  name: "rph.delegate.background", version: 1, initial: () => ({ phase: "run" }),
  phases: {
    async run(task, runtime, ctx) {
      const state = await runtime.snapshot(Jobs, runtime.conversationId, String(task.id), ctx);
      if (!state) throw new Error("delegate_missing");
      const { job } = state;
      const key = state.pending[0];
      const signal = await runtime.readSignal(SubmissionSettled, key, ctx);
      if (!signal) {
        if (key === "start") {
          const child = await runtime.conversation(job.conversationId, ctx);
          if (!child) throw new Error("delegate_missing");
          const options = { requestId: "delegate-" + task.id, notify: { taskId: task.id, key } };
          await child.submit(task.input.prompt === undefined ? { type: "continue", ...options }
            : { type: "input", content: task.input.prompt, ...options }, ctx);
        }
        await runtime.commit(() => ({ status: "sleeping", checkpoint: { phase: "run" },
          signals: [SubmissionSettled.key(key)] }), ctx);
        return;
      }
      if (signal.kind !== "value" || signal.value.conversationId !== job.conversationId)
        throw new Error("delegate_signal");
      await runtime.commit(async tx => {
        const doc = await tx.doc(Jobs, runtime.conversationId, String(task.id), job);
        doc.pending.shift();
        if (doc.pending.length) return { status: "sleeping", checkpoint: { phase: "run" },
          signals: [SubmissionSettled.key(doc.pending[0])] };
        const reply = await answer(tx, signal.value);
        return { status: "terminal", outcome: { status: "completed", result: { ...job, ...reply } } };
      }, ctx);
    },
  },
  async abort(_task, runtime, ctx) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

// ToolPark.wait can only join the call's own children. A small child task
// joins the independent anchors using the scheduler's native wait policy.
// Killing the waiting call cancels the join without cancelling its targets.
const Join = defineTask<{ on: TaskId[]; policy: "any" | "allSettled" },
  { phase: "join" } | { phase: "done" }, null>({
  name: "rph.delegate.join", version: 1, initial: () => ({ phase: "join" }),
  phases: {
    async join(task, runtime, ctx) {
      await runtime.commit(() => ({ status: "waiting", ...task.input, checkpoint: { phase: "done" } }), ctx);
    },
    async done(_, runtime, ctx) {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
    },
  },
  async abort(_, runtime, ctx) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

async function create(api: ToolExecutionApi, ctx: Context, input: Start, background: boolean,
  options: DelegateOptions, parent = api.conversationId, at?: EntryId) {
  const { agent, role } = input;
  const config = options.configureAgent?.({ agent, role }, api.conversationId);
  return api.commit(async tx => {
    const receipt = await tx.doc(Receipt, api.taskId);
    if (receipt.job) return { ...receipt.job };
    const taskId = background ? await tx.createTask(DelegateTask, input, {
      ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true,
    }) : api.taskId;
    const ownership = { kind: "task" as const, taskId };
    const child = at === undefined ? await tx.createConversation({ ownership })
      : await tx.forkConversation(parent, at, { ownership });
    await options.registerActor?.(tx, child.id, { id: "helper:" + taskId, name: agent });
    if (config) await configure(tx, child.id, config);
    const job = { taskId, conversationId: child.id, agent, role };
    if (background) await tx.doc(Jobs, api.conversationId, String(taskId), job);
    receipt.job = job;
    return job;
  }, ctx);
}

export function createDelegateExtension(options: DelegateOptions) {
  const text = options.text ?? guidanceText();
  const delegate = defineTool({
    name: "delegate", description: text.tool("delegate"), structuredOutputSchema: {}, replay: "safe",
    parameters: obj({ agent: str(), role: opt(str()), prompt: str(), forkAt: opt(int()),
      wait: opt(bool()), background: opt(bool()) }),
    async execute({ agent, role = agent, prompt, forkAt, wait, background = false }, api, ctx) {
      if (wait === background) return failure("delegate_mode");
      const job = await create(api, ctx, { agent, role, prompt }, background, options,
        api.conversationId, forkAt as EntryId | undefined);
      await api.details(job, ctx);
      if (background) return result(job);
      const key = "child";
      const signal = await api.readSignal(SubmissionSettled, key, ctx);
      if (signal) {
        if (signal.kind !== "value" || signal.value.conversationId !== job.conversationId)
          return failure("delegate_signal");
        const reply = await api.commit(tx => answer(tx, signal.value), ctx);
        return result({ ...job, ...reply }, reply.status !== "done");
      }
      const child = await api.conversation(job.conversationId, ctx);
      if (!child) return failure("delegate_missing");
      await child.submit({ type: "input", content: prompt, requestId: "delegate-" + api.taskId,
        notify: { taskId: api.taskId, key } }, ctx);
      return { kind: "sleep", signals: [SubmissionSettled.key(key)] };
    },
  });
  const control = defineTool({
    name: "delegate_control", description: text.tool("delegate_control"), structuredOutputSchema: {},
    parameters: obj({ taskId: int(), action: oneOf(["steer", "followUp", "stop", "continue"]), text: opt(str()) }),
    async execute({ taskId, action, text: content }, api, ctx) {
      const state = await api.snapshot(Jobs, api.conversationId, String(taskId), ctx);
      if (!state) return failure("delegate_missing");
      const { job } = state;
      const anchor = await api.getTask(job.taskId, ctx);
      if (!anchor || anchor.conversationId !== api.conversationId) return failure("delegate_missing");
      if (action === "stop") return result({ status: await options.harness().abortTask(job.taskId, ctx) });
      if (action === "continue") {
        if (anchor.state.status !== "terminal") return failure("delegate_active");
        // Pi task ownership is immutable. A new anchor continues an as-of fork.
        const at = await api.commit(tx => tx.latestEntryId(job.conversationId), ctx);
        if (!at) return failure("delegate_empty");
        const start = { agent: job.agent, role: job.role, ...(content === undefined ? {} : { prompt: content }) };
        return result(await create(api, ctx, start, true, options, job.conversationId, at));
      }
      if (content === undefined) return failure("input_missing");
      const child = await api.conversation(job.conversationId, ctx);
      if (!child) return failure("delegate_missing");
      const id = await api.commit(async tx => {
        const current = await tx.task(job.taskId);
        if (!current || current.abortRequested || current.state.status === "terminal" ||
          current.state.status === "completing") return;
        const doc = await tx.doc(Jobs, api.conversationId, String(taskId), job);
        const key = action + "-" + api.taskId;
        const id = await child.admit(tx, { type: "input", content, whenBusy: action,
          notify: { taskId: job.taskId, key }, requestId: key });
        doc.pending.push(key);
        return id;
      }, ctx);
      return id === undefined ? failure("delegate_stopped") : result({ submissionId: id });
    },
  });
  const wait = defineTool({
    name: "delegate_wait", description: text.tool("delegate_wait"), replay: "safe", structuredOutputSchema: {},
    parameters: obj({ taskIds: arr(int()), policy: opt(oneOf(["any", "allSettled"])) }),
    async execute({ taskIds, policy = "allSettled" }, api, ctx) {
      const on = [...new Set(taskIds)] as TaskId[];
      if (!on.length) return failure("delegate_missing");
      const tasks = await Promise.all(on.map(id => api.getTask(id, ctx)));
      if (tasks.some(t => !t || t.kind !== DelegateTask.definition.name || t.conversationId !== api.conversationId))
        return failure("delegate_missing");
      const settled = tasks.flatMap(t => t?.state.status === "terminal"
        ? [{ taskId: t.id, status: t.state.outcome.status, result: t.state.outcome.result }] : []);
      if (settled.length === on.length || (policy === "any" && settled.length)) return result({ settled });
      if (api.wake) return failure("join_failed");
      const join = await api.createTask(Join, { on, policy }, {
        ownership: { kind: "task", taskId: api.taskId }, key: "join",
      }, ctx);
      return { kind: "wait", on: [join], policy: "allSettled" };
    },
  });
  return defineExtension({ name: "rph.delegation", tasks: [DelegateTask, Join], tools: [delegate, wait, control] });
}
