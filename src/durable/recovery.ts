// A task number is only meaningful on the Session whose current records prove its links.
// Recovery runs on that writer, before handing out the seat or after claiming a run.
import { InboxDoc, LiveDoc, SubmissionSettled, type ConversationId, type Cursor, type Harness,
  type SubmissionId, type TaskId, type ToolTaskInput, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { HELPER, HELPER_OUTCOME, type HelperReporterInput } from "./helpers";
import { HEARD_SIGNAL, isParkedListenCheckpoint } from "./said";

type RecordOfTask = NonNullable<Awaited<ReturnType<Tx["task"]>>>;
export type RecoveryKey = { task: TaskId; conversation: ConversationId; kind: "generation" | "reporter" | "listen" };
export type RecoveryResult = "unknown" | "held" | "pending" | "saved" | "duplicate" | "impossible" | "poll" | "terminal";
export interface Recovery {
  /** Only an opening with a known producer policy can accept local claims. */
  claim?: "observed" | "local";
  // Bound by the host to this exact store and writer generation. No asynchronous
  // user code inside Pi transactions. Return held for an outstanding owner hold.
  check(key: RecoveryKey): "owned" | "held" | "unknown";
  until?(key: RecoveryKey): Promise<void> | undefined;
  report(key: RecoveryKey, result: RecoveryResult): void;
}

export async function* activeTasks(harness: Harness, context: Context, kind: string, conversationId?: ConversationId) {
  // One Session cut for all live statuses. A running reporter can park during a
  // sequence of independent reads and otherwise disappear between two pages.
  const tasks = await harness.commit(async tx => {
    const found: RecordOfTask[] = [];
    for (const status of ["sleeping", "waiting", "pending", "running"] as const) {
      let cursor: Cursor | undefined;
      do {
        const page = await tx.scanTasks({ conversationId, kind, status }, 64, cursor);
        found.push(...page.items);
        cursor = page.next;
      } while (cursor !== undefined);
    }
    return found.sort((a, b) => a.id - b.id);
  }, context);
  yield* tasks;
}

export function reporterInput(task: RecordOfTask): HelperReporterInput | undefined {
  const input = task.input as unknown as HelperReporterInput | undefined;
  if (task.kind !== HELPER || !task.background || task.owner !== undefined || task.abandonOnRestart ||
      input?.callerConversation !== task.conversationId || !input.agent?.id || !input.callerKey ||
      !input.signalKey || !input.requestId || !input.callId) return;
  return input;
}

export async function helperOf(tx: Tx, task: RecordOfTask) {
  const checkpoint = task.state.checkpoint as { helperConversation?: number } | undefined;
  const children = await tx.scanConversations({ ownerTaskId: task.id }, 2);
  const child = children.items[0];
  if (children.items.length !== 1 || children.next !== undefined || child?.owner?.taskId !== task.id || child.owner.conversationId !== task.conversationId ||
    (checkpoint?.helperConversation !== undefined && checkpoint.helperConversation !== child.id)) return;
  return child.id;
}

function exactSleep(task: RecordOfTask, signal: string, key: string) {
  const state = task.state;
  return !task.abortRequested && state.status === "sleeping" && state.until === undefined &&
    state.signals?.length === 1 && state.signals[0]?.signal === signal && state.signals[0].key === key;
}

export async function reconcileReporter(tx: Tx, key: RecoveryKey, launchers: readonly TaskId[],
  check: () => ReturnType<Recovery["check"]>): Promise<RecoveryResult> {
  const task = await tx.task(key.task);
  if (!task || task.conversationId !== key.conversation) return "unknown";
  if (task.state.status === "terminal" || task.state.status === "completing") return "terminal";
  const input = reporterInput(task);
  const cp = task.state.checkpoint as { phase?: string } | undefined;
  const first = task.state.status === "pending" && !task.state.wake && !task.abortRequested && !task.startedAt;
  if (!input || cp?.phase !== "wait" || task.version !== 1 || (!first && !exactSleep(task, SubmissionSettled.name, input.signalKey))) return "unknown";
  const child = await helperOf(tx, task);
  if (child === undefined || !(await tx.conversation(key.conversation))) return "unknown";
  const callerReceipt = await tx.submissionByRequest(key.conversation, `helper:${task.id}`);
  const saved = await tx.submissionByRequest(child, input.requestId);
  if (saved) {
    if (saved.conversationId !== child || saved.requestId !== input.requestId || saved.type === "write" ||
      (saved.notify && (saved.notify.taskId !== task.id || saved.notify.key !== input.signalKey))) return "unknown";
    if (saved.status === "placed" || saved.status === "queued") return "pending";
    if (saved.status === "done") {
      const answer = await tx.entry(saved.answer);
      if (!answer || answer.conversationId !== child || answer.model?.[0]?.role !== "assistant") return "unknown";
    }
    const authority = check();
    if (authority !== "owned") return authority;
    // Pi arbitrates the watermark, including an already delivered value or a closed key.
    const result = await tx.signal(task.id, SubmissionSettled, input.signalKey, saved);
    return result === "delivered" ? "saved" : result === "duplicate" ? result : "unknown";
  }
  if (callerReceipt || task.memos?.["rph.reported"] || Object.keys(task.memos ?? {}).length) return "unknown";
  for (const id of launchers) {
    const tool = await tx.task(id);
    if (!tool || tool.kind !== "pi.tool" || tool.conversationId !== task.conversationId ||
        tool.state.status === "terminal" || tool.state.status === "completing") continue;
    for (const [name, memo] of Object.entries(tool.memos ?? {})) {
      if (!name.startsWith("rph.async.") || !memo || typeof memo !== "object" || Array.isArray(memo) || memo["reporter"] !== task.id) continue;
      return memo["conversation"] === child ? "pending" : "unknown";
    }
  }
  for (const status of ["pending", "running", "sleeping", "waiting", "completing"] as const) {
    if ((await tx.scanTasks({ conversationId: child, status }, 1)).items.length) return "pending";
  }
  if ((await tx.doc(LiveDoc, child)).run || (await tx.doc(InboxDoc, child)).items.length) return "pending";
  if ((await tx.doc(HELPER_OUTCOME, child)).requestId !== undefined) return "unknown";
  const authority = check();
  return authority === "owned" ? "impossible" : authority;
}

// The caller must also match its local arm. Only that arm can authorize a
// signal while Pi is still committing the sleep returned by beforeTurn.
export async function reconcileGeneration(tx: Tx, key: RecoveryKey, claimed: SubmissionId,
  signal: string, gate: string, check: () => ReturnType<Recovery["check"]>,
  wake: () => Promise<string>): Promise<RecoveryResult> {
  const run = (await tx.doc(LiveDoc, key.conversation)).run;
  if (key.kind !== "generation" || run?.taskId !== key.task || run.inputs[0] !== claimed) return "unknown";
  const task = await tx.task(key.task);
  const input = await tx.submission(claimed);
  if (!task || task.kind !== "pi.generation" || task.conversationId !== key.conversation || task.abortRequested ||
      input?.conversationId !== key.conversation || input.status !== "placed") return "unknown";
  const cp = task.state.checkpoint as { phase?: string; gated?: boolean } | undefined;
  if ((cp?.phase !== "prepare" && cp?.phase !== "poll") ||
      (task.state.status !== "running" && !(cp.gated && exactSleep(task, signal, gate)))) return "pending";
  const authority = check();
  if (authority !== "owned") return authority;
  const outcome = await wake();
  return outcome === "delivered" ? "poll" : outcome === "duplicate" ? outcome : "unknown";
}

// Subscribe at the check which saw the hold, including the last check in the
// transaction. A stale resolved promise must never schedule another retry.
export class Rearm {
  readonly #seen = new WeakSet<Promise<void>>();
  after(until: Promise<void> | undefined, resume: () => Promise<void>, failed: () => void) {
    if (!until || this.#seen.has(until)) return;
    this.#seen.add(until);
    void until.then(resume).catch(failed);
  }
}

export async function reconcileListen(tx: Tx, key: RecoveryKey, claimed: SubmissionId, expected: TaskId, call: string, sequence: number,
  check: () => ReturnType<Recovery["check"]>): Promise<RecoveryResult> {
  const task = await tx.task(key.task);
  if (!task || task.kind !== "pi.tool" || task.conversationId !== key.conversation) return "unknown";
  if (task.state.status !== "sleeping") return "pending";
  const cp = task.state.checkpoint as { phase?: string; checkpoint?: unknown };
  const checkpoint = cp?.checkpoint;
  const signal = `heard:${sequence}`;
  // A found listener speaks under its carrier's call but sleeps in its own Pi slot.
  const tool = task.input as ToolTaskInput;
  const caller = tool?.kind === "nested" && tool.key === "found" ? tool.parentCallId : call;
  if (cp?.phase !== "parked" || !isParkedListenCheckpoint(checkpoint) || checkpoint.callId !== caller ||
      checkpoint.seq !== sequence || !exactSleep(task, HEARD_SIGNAL.name, signal)) return "unknown";
  const live = await tx.doc(LiveDoc, key.conversation);
  if (live.run?.taskId !== expected || live.run.inputs[0] !== claimed) return "unknown";
  const generation = await tx.task(live.run.taskId);
  const input = await tx.submission(claimed);
  if (!generation || generation.kind !== "pi.generation" || generation.conversationId !== key.conversation ||
      generation.abortRequested || generation.state.status === "terminal" || generation.state.status === "completing" ||
      input?.conversationId !== key.conversation || input.status !== "placed") return "unknown";
  const slot = live.tools?.find(t => t.taskId === task.id) ?? live.nestedTools?.find(t => t.taskId === task.id);
  if (!slot || slot.callId !== call || slot.name !== "listen" || slot.status !== "sleeping") return "unknown";
  if (caller !== call && (tool.kind !== "nested" || task.owner !== tool.parent || tool.call.id !== call ||
      !("parentTaskId" in slot) || slot.parentTaskId !== tool.parent || slot.parentCallId !== caller)) return "unknown";
  const authority = check();
  if (authority !== "owned") return authority;
  // Poll through the original tool. Its normal poll owns delivery, matching,
  // urgent steering, missing producers and re-parking on the next key.
  const result = await tx.signal(task.id, HEARD_SIGNAL, signal, {});
  return result === "delivered" ? "poll" : result === "duplicate" ? result : "unknown";
}
