// Durable background reporter task (`rph.helper`) for `wait: false` helpers (`4.46 (b), (c)`).
// Owned by the starter's session conversation (`ownership: { kind: "conversation" }`,
// `background: true`, `abandonOnRestart: false`), and owning the helper's conversation
// (`ownership: { kind: "task", taskId }`): the helper outlasts the starter's tool call and piece,
// survives process restarts, stops with its turn or session, and when its run settles delivers
// `helper_answer` or `helper_failed` into its starter's conversation as an `rph.said` input
// submission (waking a resting standing session) and signals `HEARD_SIGNAL` on parked `listen` calls.
import {
  defineDoc,
  defineTask,
  SubmissionSettled,
  type ConversationId,
  type JsonObject,
  type SettledSubmissionRecord,
  type Cursor,
  type TaskId,
  type SubmissionId,
  type Tx,
} from "@earendil-works/pi-durable";
import type { AgentRef } from "../contract";
import { renderTemplate } from "../files/template";
import type { ParentCall } from "../loop/trace";
import type { CauseIds, SessionKey } from "../standing/api";
import { assistantTextOf, HEARD_SIGNAL, heardSequence, SAID_UPDATE, type SaidData, saidDraft } from "./said";

/** Task name for a `wait: false` helper reporter (`rph.helper`). */
export const HELPER = "rph.helper";

/** The last settled outcome of a helper stretch on its conversation, for a parked caller or async reporter waking after a restart. */
export const HELPER_OUTCOME = defineDoc<{ requestId?: string; outcome?: JsonObject }>({
  kind: "rph.helper-outcome",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({}),
  checkpointWhen: () => true,
});

/** Immutable input stored on a `wait: false` `rph.helper` task so restarts find and resume the helper on its session's seat. */
export interface HelperReporterInput {
  callerConversation: ConversationId;
  callerKey: SessionKey;
  caller: AgentRef;
  turn: string;
  session: string;
  cause?: CauseIds;
  callId: string;
  tool: "delegate" | "task";
  parent: ParentCall;
  agent: AgentRef;
  /** Optional piece name from `task`. */
  name?: string;
  helperSession: string;
  cacheSession?: string;
  level: number;
  kept: boolean;
  task: string;
  for?: string;
  operation: "sub" | "task";
  fork?: boolean;
  signalKey: string;
  requestId: string;
  /** Pre-rendered `helper_answer` header line from `.prompts/delegation.md`. */
  answerLine: string;
  /** Raw `helper_failed` template from `.prompts/delegation.md`. */
  failedTemplate: string;
  /** Raw `question` template from `.prompts/question.md`, if present. */
  questionTemplate?: string;
  /** Whether admitting the helper's answer wakes an idle starter (true for standing sessions). */
  wakeStarter: boolean;
  /** Pre-formatted start reports (missing/withheld attachments). */
  reports?: string[];
}

export interface HelperReporterState {
  phase: "wait";
  helperConversation?: number;
}

function joinParts(parts: readonly string[]): string {
  return parts
    .map((part) => part.trimEnd())
    .filter((part) => part.trim() !== "")
    .join("\n\n");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the last non-error assistant text from `helperConv` for `{{#wrote}}` in `helper_failed`. */
async function lastWroteOf(
  runtime: Parameters<Parameters<typeof defineTask<HelperReporterInput, HelperReporterState, null>>[0]["phases"]["wait"]>[1],
  helperConv: ConversationId,
  phaseContext: Parameters<Parameters<typeof defineTask<HelperReporterInput, HelperReporterState, null>>[0]["phases"]["wait"]>[2],
): Promise<string> {
  try {
    const view = await runtime.context(helperConv, phaseContext);
    for (let i = view.entries.length - 1; i >= 0; i -= 1) {
      const msg = view.entries[i]?.model?.[0];
      if (msg?.role !== "assistant" || msg.stopReason === "error") continue;
      const text = msg.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("")
        .trim();
      if (text !== "") return text;
    }
  } catch {
    // Best-effort read of partial work.
  }
  return "";
}

function renderFailed(
  input: HelperReporterInput,
  kind: "stopped" | "limit" | "failed" | "cut",
  why: string,
  wrote: string,
): string {
  if (input.failedTemplate === "") return "";
  const rendered = renderTemplate(input.failedTemplate, {
    agent: input.agent.id,
    ...(input.name !== undefined ? { name: input.name } : {}),
    [kind]: true,
    ...(why !== "" ? { why } : {}),
    ...(wrote !== "" ? { wrote } : {}),
  });
  return rendered.text ?? "";
}

/** Formats the helper's settled outcome using the shipped `helper_answer` / `helper_failed` templates. */
async function formatHelperOutcome(
  input: HelperReporterInput,
  helperConv: ConversationId,
  settled: SettledSubmissionRecord,
  updateStatus: { status: "limit" | "failed" | "stopped"; words: string } | undefined,
  runtime: Parameters<Parameters<typeof defineTask<HelperReporterInput, HelperReporterState, null>>[0]["phases"]["wait"]>[1],
  phaseContext: Parameters<Parameters<typeof defineTask<HelperReporterInput, HelperReporterState, null>>[0]["phases"]["wait"]>[2],
): Promise<{ text: string; stopped: boolean }> {
  // Prefer explicit outcome persisted by `Team` if already stored for this requestId.
  const outcomeDoc = await runtime.snapshot(HELPER_OUTCOME, helperConv, phaseContext);
  const stored = outcomeDoc?.requestId === input.requestId && isObject(outcomeDoc.outcome) ? outcomeDoc.outcome : undefined;

  if (updateStatus !== undefined) {
    const storedWrote = isObject(stored?.["worked"]) && typeof stored["worked"]["wrote"] === "string" ? stored["worked"]["wrote"].trim() : "";
    const wrote = updateStatus.words.trim() || storedWrote || (await lastWroteOf(runtime, helperConv, phaseContext));
    const why = updateStatus.status === "failed" && typeof stored?.["error"] === "string" ? stored["error"].trim() : "";
    return { text: renderFailed(input, updateStatus.status, why, wrote), stopped: updateStatus.status === "stopped" };
  }

  if (stored !== undefined) {
    const status = stored["status"];
    if (status === "limit" || status === "stopped" || status === "failed") {
      const wrote = (isObject(stored["worked"]) && typeof stored["worked"]["wrote"] === "string" ? stored["worked"]["wrote"].trim() : "") || (await lastWroteOf(runtime, helperConv, phaseContext));
      const why = status === "failed" && typeof stored["error"] === "string" ? stored["error"].trim() : "";
      return { text: renderFailed(input, status, why, wrote), stopped: status === "stopped" };
    }
  }

  if (settled.status === "done" && settled.type === "input") {
    // `type: "continue"` settles with `status: "done"` too (`answer` optional).
  }

  if (settled.status === "done") {
    let entry: Awaited<ReturnType<typeof runtime.context>>["entries"][number] | undefined;
    if ("answer" in settled && settled.answer !== undefined) {
      try {
        const view = await runtime.context(helperConv, phaseContext, { at: settled.answer });
        entry = view.entries.findLast((one) => one.id === settled.answer);
      } catch {
        entry = undefined;
      }
    }
    const msg = entry?.model?.[0];
    if (msg?.role === "assistant" && msg.stopReason === "error") {
      const wrote = await lastWroteOf(runtime, helperConv, phaseContext);
      const why = (msg.errorMessage ?? "").trim();
      return { text: renderFailed(input, "failed", why, wrote), stopped: false };
    }
    if (msg?.role === "assistant" && msg.stopReason === "aborted") {
      const wrote = await lastWroteOf(runtime, helperConv, phaseContext);
      return { text: renderFailed(input, "stopped", "", wrote), stopped: true };
    }
    if (msg?.role === "assistant") {
      const askCall = msg.content.find((part) => part.type === "toolCall" && part.name === "ask_author");
      if (askCall !== undefined && askCall.type === "toolCall" && input.questionTemplate !== undefined && input.questionTemplate !== "") {
        const args = isObject(askCall.arguments) ? askCall.arguments : {};
        const question = typeof args["question"] === "string" ? args["question"] : "";
        const searched = typeof args["searched"] === "string" ? args["searched"] : "";
        const rendered = renderTemplate(input.questionTemplate, {
          agent: input.agent.id,
          definition: input.agent.definition,
          ...(input.agent.plays !== undefined ? { plays: input.agent.plays } : {}),
          question,
          searched,
        }).text;
        if (rendered !== undefined && rendered.trim() !== "") return { text: rendered, stopped: false };
      }
    }
    const text = assistantTextOf(entry);
    return { text: joinParts([input.answerLine, text]), stopped: false };
  }

  const reason = settled.status === "unanswered" ? settled.reason : "failed";
  const kind: "stopped" | "limit" | "failed" = reason === "aborted" ? "stopped" : reason === "turn_limit" ? "limit" : "failed";
  const wrote = await lastWroteOf(runtime, helperConv, phaseContext);
  return { text: renderFailed(input, kind, "", wrote), stopped: kind === "stopped" };
}

/**
 * Conversation-owned background reporter task (`rph.helper`) for `wait: false` helpers.
 * Waits durably for `SubmissionSettled` on the helper's conversation, formats `helper_answer`
 * or `helper_failed`, admits the result into `callerConversation` as an `rph.said` input
 * submission (waking a resting standing session), signals `HEARD_SIGNAL` on parked `listen`
 * tasks of `callerConversation`, and terminates atomically.
 */
export const HELPER_REPORTER = defineTask<HelperReporterInput, HelperReporterState, null>({
  name: HELPER,
  version: 1,
  initial: () => ({ phase: "wait" }),
  phases: {
    wait: async (task, runtime, phaseContext) => {
      const input = task.input;
      let helperConv = task.state.checkpoint?.helperConversation as ConversationId | undefined;
      if (helperConv === undefined) {
        await runtime.commit(async (tx) => {
          const page = await tx.scanConversations({ ownerTaskId: task.id }, 1);
          helperConv = page.items[0]?.id;
          return undefined;
        }, phaseContext);
      }
      if (helperConv === undefined) {
        return finish([task, runtime, phaseContext], renderFailed(input, "failed", "", ""), true);
      }

      // A signal wakes this invocation. Only the original child submission on
      // this Session proves its outcome. It may have settled before the first
      // sleep, including on an older seat that did not attach notify.
      const sig = await runtime.readSignal(SubmissionSettled, input.signalKey, phaseContext);
      let saved: SettledSubmissionRecord | undefined;
      await runtime.commit(async tx => {
        const child = await tx.conversation(helperConv!);
        if (child?.owner?.taskId !== task.id || child.owner.conversationId !== input.callerConversation ||
            task.conversationId !== input.callerConversation) return;
        const sub = await tx.submissionByRequest(child.id, input.requestId);
        if (!sub || sub.type === "write" || sub.status === "queued" || sub.status === "placed" ||
            (sub.notify && (sub.notify.taskId !== task.id || sub.notify.key !== input.signalKey))) return;
        if (sub.status === "done") {
          const answer = await tx.entry(sub.answer);
          if (answer?.conversationId !== child.id || answer.model?.[0]?.role !== "assistant") return;
        }
        saved = sub;
      }, phaseContext);
      if (saved === undefined) {
        if (sig?.kind === "value") throw new Error("helper-submission");
        await runtime.commit(
          () => ({
            status: "sleeping",
            signals: [SubmissionSettled.key(input.signalKey)],
            checkpoint: { phase: "wait", helperConversation: helperConv as number },
          }),
          phaseContext,
        );
        return;
      }

      const upd = await runtime.readSignal(SAID_UPDATE, input.signalKey, phaseContext);
      const updateStatus = upd?.kind === "value" && upd.value.action === "status" ? { status: upd.value.status, words: upd.value.words } : undefined;
      const { text, stopped } = await formatHelperOutcome(input, helperConv, saved, updateStatus, runtime, phaseContext);
      await finish([task, runtime, phaseContext], text, stopped);
    },
  },
  abort: async (task, runtime, context) => {
    await finish([task, runtime, context], renderFailed(task.input, "stopped", "", ""), true, true);
  },
});

type Invocation = Parameters<Parameters<typeof defineTask<HelperReporterInput, HelperReporterState, null>>[0]["abort"]>;

/** Admit once, then stop counting the helper as pending before waking listeners. A stop never starts a new stretch. */
async function finish([task, runtime, context]: Invocation, text: string, stopped: boolean, aborted = false): Promise<void> {
  const input = task.input;
  const caller = await runtime.conversation(input.callerConversation, context);
  if (caller !== undefined && text.trim() !== "") {
    const wake = !stopped && input.wakeStarter;
    const data: SaidData = {
      id: `helper:${task.id}`,
      to: input.callerKey,
      from: { helper: input.agent },
      text,
      attached: [],
      turn: input.turn,
      wake,
      urgent: false,
      ...(input.cause !== undefined ? { cause: input.cause } : {}),
      session: input.session,
      answer: true,
      at: runtime.now(),
    };
    const draft = saidDraft(data, { passive: !wake, whenBusy: "followUp", requestId: data.id });
    await runtime.commit(async (tx) => {
      await caller.admit(tx, draft);
      return undefined;
    }, context);
  }
  await runtime.memo("rph.reported", true, context);
  const targets: { taskId: TaskId; seq: number }[] = [];
  await runtime.commit(async (tx) => {
    for (const status of ["sleeping", "running"] as const) {
      let cursor: Cursor | undefined;
      do {
        const page = await tx.scanTasks({ conversationId: input.callerConversation, kind: "pi.tool", status }, 50, cursor);
        for (const tool of page.items) {
          const seq = heardSequence(tool);
          if (seq !== undefined) targets.push({ taskId: tool.id, seq });
        }
        cursor = page.next;
      } while (cursor !== undefined);
    }
    return undefined;
  }, context);

  // Separate commits avoid Pi's read-after-write guard. The last wake commits with the terminal transition.
  const last = targets.pop();
  for (const target of targets) {
    await runtime.commit(async (tx) => {
      await tx.signal(target.taskId, HEARD_SIGNAL, `heard:${target.seq}`, {});
      return undefined;
    }, context);
  }
  await runtime.commit(async (tx) => {
    if (last !== undefined) await tx.signal(last.taskId, HEARD_SIGNAL, `heard:${last.seq}`, {});
    return { status: "terminal", outcome: aborted ? { status: "aborted" } : { status: "completed", result: null } };
  }, context);
}

/** Re-read the exact Pi receipt at the reporter's writer cut. A notification
 * wakes the reporter but supplies neither authority nor answer text. */
export async function workOutcome(tx: Tx,
  link: { conversation: ConversationId; request: string; id: SubmissionId;
    task: TaskId; key: string }) {
  const submission = await tx.submissionByRequest(link.conversation, link.request);
  if (submission?.type !== "input" || submission.id !== link.id || submission.notify?.taskId !== link.task ||
      submission.notify.key !== link.key || submission.conversationId !== link.conversation) return;
  if (submission.status === "unanswered") return { state: submission.reason === "aborted" ? "interrupted" as const
    : "failed" as const, cause: submission.reason };
  if (submission.status !== "done") return;
  const doc = await tx.doc(HELPER_OUTCOME, link.conversation);
  const status = doc.requestId === link.request && doc.outcome?.["status"];
  if (status === "failed" || status === "limit" || status === "stopped")
    return { state: status === "stopped" ? "interrupted" as const : "failed" as const, cause: status };
  const entry = await tx.entry(submission.answer);
  if (!entry || entry.conversationId !== link.conversation || entry.model?.[0]?.role !== "assistant") return;
  return { state: "completed" as const, answer: submission.answer, text: assistantTextOf(entry) };
}
