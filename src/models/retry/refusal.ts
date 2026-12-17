// PLAN §§3,5 D43. Extend Pi's provider classification (A1) and durable
// attempt decision (D1a). The generation owns scheduling and overflow recovery.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isProviderLimitError, isRetryableAssistantError } from "@earendil-works/pi-ai/utils/retry";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { AgentDoc, defineExtension, GenerationTask, hook, type Harness, type ModelRef } from "@earendil-works/pi-durable";

export type RetryPolicy = {
  fallback?: ModelRef;
  refusalRetries?: number;
  retries?: number;
  delayMs?: number | ((attempt: number) => number);
};
export function classifyFailure(message: AssistantMessage) {
  const error = message.errorMessage ?? "";
  if (message.stopReason === "aborted") return "aborted";
  if (isContextOverflow(message)) return "overflow";
  if (isProviderLimitError(error)) return "limit";
  if (/\b429\b|rate[ _-]?limit|too many requests/i.test(error)) return "rate_limit";
  if (/\brefusal\b|request (?:was )?refused|reverse engineering or duplicating model outputs|content[_ -]?(?:filter|policy)|safety[_ -]?(?:block|policy)/i.test(error))
    return "refusal";
  return isRetryableAssistantError(message) ? "retryable" : "other";
}

export function createRetryExtension(getHarness: () => Harness, policy: RetryPolicy = {}) {
  return defineExtension({ name: "rph.retry", hooks: [hook(GenerationTask, {
    async onFailedAttempt({ attempt, message, overflow }, api, ctx) {
      // Undefined keeps Pi's native one-compaction recovery and its no-cut failure.
      if (overflow) return;
      if (!message) return { retry: false };
      const kind = classifyFailure(message);
      const delayMs = typeof policy.delayMs === "function" ? policy.delayMs(attempt) : policy.delayMs ?? 0;
      if (kind === "refusal") {
        if (policy.refusalRetries !== undefined && attempt <= policy.refusalRetries) return { retry: true, delayMs };
        const fallback = policy.fallback;
        const current = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
        if (!fallback || !api.models.getModel(fallback.provider, fallback.modelId) ||
            current?.provider === fallback.provider && current.modelId === fallback.modelId) return { retry: false };
        const conv = await getHarness().conversation(api.conversationId, ctx);
        if (!conv) return { retry: false };
        await conv.configure({ model: fallback }, ctx);
        return { retry: true, delayMs };
      }
      if ((kind === "retryable" || kind === "rate_limit") && isRetryableAssistantError(message)) {
        if (policy.retries === undefined) return;
        if (attempt <= policy.retries) return { retry: true, delayMs };
      }
      return { retry: false };
    },
  })] });
}
