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
  type TaskId,
} from "@earendil-works/pi-durable";
import type { AgentRef } from "../contract";
import { renderTemplate } from "../files/template";
import type { ParentCall } from "../loop/trace";
import type { CauseIds, SessionKey } from "../standing/api";
import { assistantTextOf, HEARD_SIGNAL, isParkedListenCheckpoint, SAID_UPDATE, type SaidData, saidDraft } from "./said";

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
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), phaseContext);
        return;
      }

      const sig = await runtime.readSignal(SubmissionSettled, input.signalKey, phaseContext);
      if (sig?.kind !== "value") {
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
      const { text: formatted, stopped } = await formatHelperOutcome(input, helperConv, sig.value, updateStatus, runtime, phaseContext);

      const callerHandle = await runtime.conversation(input.callerConversation, phaseContext);
      if (callerHandle !== undefined && formatted.trim() !== "") {
        // Stopping a helper, turn, job, or session must never wake the starter back up.
        const wake = !stopped && input.wakeStarter;
        const saidData: SaidData = {
          id: `helper:${task.id}`,
          to: input.callerKey,
          from: { helper: input.agent },
          text: formatted,
          attached: [],
          turn: input.turn,
          wake,
          urgent: false,
          ...(input.cause !== undefined ? { cause: input.cause } : {}),
          session: input.session,
          answer: true,
          at: runtime.now(),
        };
        const draft = saidDraft(saidData, {
          passive: !wake,
          whenBusy: "followUp",
          requestId: `helper:${task.id}`,
        });
        await runtime.commit(async (tx) => {
          await callerHandle.admit(tx, draft);
          return undefined;
        }, phaseContext);
      }

      // Locate any sleeping parked `listen` tool tasks on `callerConversation` so `HEARD_SIGNAL` wakes them atomically with terminal transition.
      const listenTargets: { taskId: TaskId; seq: number }[] = [];
      await runtime.commit(async (tx) => {
        const page = await tx.scanTasks({ conversationId: input.callerConversation, kind: "pi.tool", status: "sleeping" }, 50);
        for (const t of page.items) {
          const cp = t.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
          if (cp?.phase === "parked" && isParkedListenCheckpoint(cp.checkpoint)) {
            listenTargets.push({ taskId: t.id, seq: cp.checkpoint.seq });
          }
        }
        return undefined;
      }, phaseContext);

      // Signal all but the last in separate commits (avoiding ReadAfterWrite), then signal the last atomically with terminal transition.
      for (let i = 0; i < listenTargets.length - 1; i += 1) {
        const target = listenTargets[i]!;
        await runtime.commit(async (tx) => {
          await tx.signal(target.taskId, HEARD_SIGNAL, `heard:${target.seq}`, {});
          return undefined;
        }, phaseContext);
      }
      const lastTarget = listenTargets.at(-1);
      await runtime.commit(async (tx) => {
        if (lastTarget !== undefined) {
          await tx.signal(lastTarget.taskId, HEARD_SIGNAL, `heard:${lastTarget.seq}`, {});
        }
        return { status: "terminal", outcome: { status: "completed", result: null } };
      }, phaseContext);
    },
  },
  abort: async (_task, runtime, abortContext) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), abortContext);
  },
});
