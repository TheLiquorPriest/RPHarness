// PLAN §§3–4,7 W4. Pi Durable parks ToolTask before intent, or ask_user
// inside execution. Use exactly the signal tokens consumed by SessionContract.
// HookApi is read-only, so the host supplies the owning Harness for UI docs.
import { createHash } from "node:crypto";
import type { Self } from "@earendil-works/chord";
import { copyJson, type JsonValue } from "@earendil-works/chord/json";
import { defineDoc, defineExtension, defineTool, hook, ToolTask,
  type Harness, type HookApi, type ToolHookCall } from "@earendil-works/pi-durable";
import { arr, obj, opt, str } from "@earendil-works/pi-schema";
import type { JsonObject, PendingApproval, PendingQuestion } from "rp-harness/contracts";
import { ApprovalSignal, QuestionSignal } from "../../daemon/workers/session-runtime.ts";
import { failure, guidanceText, result, type TextProvider } from "../files/guidance-text.ts";
export { createWorkflowObligationsExtension } from "./workflow.ts";

type Approval = PendingApproval & { args: JsonValue };
export const PendingApprovals = defineDoc<{ byTask: Record<string, Approval> }>({
  kind: "rph.pending-approvals", version: 1, scope: "session", checkpointWhen: () => true,
  initial: () => ({ byTask: {} }),
});
export const PendingQuestions = defineDoc<{ byTask: Record<string, PendingQuestion> }>({
  kind: "rph.pending-questions", version: 1, scope: "session", checkpointWhen: () => true,
  initial: () => ({ byTask: {} }),
});

// SessionContract facets mount before the first question. Pi's observeDoc
// is non-creating, so initialize on attachment, then follow the latest state.
export function pendingViews(
  harness: Harness,
  self: Self,
  belongs?: (item: { taskId: number; conversationId?: number }, depValues: readonly unknown[]) => boolean,
  deps: readonly Parameters<Self["derive"]>[0][number][] = [],
) {
  const approvals = self.follow(async (observer, ctx) => {
    await harness.commit(async tx => { await tx.doc(PendingApprovals); }, ctx);
    return harness.observeDoc(PendingApprovals, observer, ctx);
  });
  const questions = self.follow(async (observer, ctx) => {
    await harness.commit(async tx => { await tx.doc(PendingQuestions); }, ctx);
    return harness.observeDoc(PendingQuestions, observer, ctx);
  });
  const filter = <T extends { taskId: number; conversationId?: number }>(items: T[], depValues: readonly unknown[]) =>
    belongs ? items.filter(item => belongs(item, depValues)) : items;
  return {
    pendingApprovals: self.derive([approvals, ...deps] as const, ([doc, ...rest]) => filter(Object.values((doc as { byTask: Record<string, Approval> }).byTask), rest)),
    pendingQuestions: self.derive([questions, ...deps] as const, ([doc, ...rest]) => filter(Object.values((doc as { byTask: Record<string, PendingQuestion> }).byTask), rest)),
  };
}

function canonical(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
}
export function approvalDigest(tool: string, args: unknown) {
  return createHash("sha256").update(canonical({ tool, args: copyJson(args) })).digest("hex");
}

export interface ApprovalOptions {
  harness: () => Harness;
  requiresApproval: (call: ToolHookCall, api: HookApi) => boolean | Promise<boolean>;
  preview?: (call: ToolHookCall, api: HookApi) => JsonObject | undefined | Promise<JsonObject | undefined>;
  text?: TextProvider;
}
export function createApprovalGateExtension({ harness, requiresApproval, preview, text = guidanceText() }: ApprovalOptions) {
  return defineExtension({ name: "rph.approvals", hooks: [hook(ToolTask, {
    async beforeTool(call, api, ctx) {
      const previous = await api.memo<string>("rph.approval.digest", ctx);
      if (previous === undefined && !await requiresApproval(call, api)) return;
      const args = copyJson(call.arguments, { omitUndefinedProperties: true });
      const digest = approvalDigest(call.name, args);
      const expected = previous ?? await api.memo("rph.approval.digest", digest, ctx);
      const key = "approval-" + api.taskId;
      const signal = await api.readSignal(ApprovalSignal, key, ctx);
      const waiting = digest === expected && !signal;
      const previewData = waiting && preview ? await preview(call, api) : undefined;
      await harness().commit(async tx => {
        const doc = await tx.doc(PendingApprovals);
        if (waiting) {
          doc.byTask[api.taskId] = {
            id: key,
            kind: "tool_approval",
            actorId: String(api.conversationId),
            taskId: api.taskId,
            callId: String(api.taskId),
            revision: 1,
            createdAt: api.now(),
            key,
            tool: call.name,
            digest,
            args,
            conversationId: api.conversationId,
            ...(previewData ? { preview: previewData } : {}),
          };
        } else {
          delete doc.byTask[api.taskId];
        }
      }, ctx);
      if (waiting) return { sleep: { signals: [ApprovalSignal.key(key)] } };
      const block = digest !== expected || signal?.kind !== "value" || signal.value.digest !== expected
        ? "digest_mismatch" : !signal.value.approved ? "approval_denied" : undefined;
      if (block) return { block: await api.memo("rph.approval.block", block, ctx) };
    },
    async afterTool(_call, outcome, api, ctx) {
      // A task cancelled at the gate has no tool intent and never calls cancel().
      if (!outcome.isError) return;
      if ((await api.snapshot(PendingApprovals, ctx))?.byTask[api.taskId]) {
        await harness().commit(async tx => { delete (await tx.doc(PendingApprovals)).byTask[api.taskId]; }, ctx);
      }
      if (!outcome.diagnostics?.some(item => item.code === "blocked")) return;
      const code = await api.memo<string>("rph.approval.block", ctx);
      if (!code) return;
      return { isError: true, output: [{ type: "text", text: text.prompt("tool-gates", {}, code) || code }] };
    },
  })] });
}

export function createAskUserTool(text = guidanceText()) {
  return defineTool({
    name: "ask_user", description: text.tool("ask_user"), replay: "safe", structuredOutputSchema: {},
    parameters: obj({ question: str(), choices: opt(arr(str())) }),
    async execute({ question, choices }, api, ctx) {
      const key = "question-" + api.taskId;
      const signal = await api.readSignal(QuestionSignal, key, ctx);
      await api.commit(async tx => {
        const doc = await tx.doc(PendingQuestions);
        if (signal) delete doc.byTask[api.taskId];
        else doc.byTask[api.taskId] = {
          id: key,
          kind: "question",
          actorId: String(api.conversationId),
          taskId: api.taskId,
          callId: String(api.taskId),
          revision: 1,
          createdAt: api.now(),
          key,
          question,
          conversationId: api.conversationId,
          ...(choices ? { choices } : {}),
        };
      }, ctx);
      if (!signal) return { kind: "sleep", signals: [QuestionSignal.key(key)] };
      return signal.kind === "value" ? result(signal.value) : failure("question_expired");
    },
    async cancel(_args, api, ctx) {
      await api.commit(async tx => { delete (await tx.doc(PendingQuestions)).byTask[api.taskId]; }, ctx);
    },
  });
}
