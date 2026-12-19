import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { type Harness, type ModelRef } from "@earendil-works/pi-durable";
export type ProviderFailure = "policy_refusal" | "rate_limited" | "auth_expired" | "context_overflow" | "transient_network" | "other";
export type RefusalReceipt = {
    timestamp: number;
    attempt: number;
    reason: "policy_refusal" | "rate_limited";
    provider: string;
    modelId: string;
    fallbackProvider: string;
    fallbackModelId: string;
    errorMessage: string;
    preservedRequest?: JsonValue;
};
export declare const RefusalReceiptDoc: import("@earendil-works/pi-durable").ConversationDocFamilyToken<RefusalReceipt, RefusalReceipt>;
export type RetryPolicy = {
    fallback?: ModelRef;
    refusalRetries?: number;
    retries?: number;
    delayMs?: number | ((attempt: number) => number);
    onReceipt?: (receipt: RefusalReceipt, key: string) => void | Promise<void>;
};
export declare function classifyProviderFailure(errorOrMessage: unknown, message?: AssistantMessage | string): ProviderFailure;
export declare function classifyFailure(message: AssistantMessage): "aborted" | "limit" | "other" | "overflow" | "rate_limit" | "refusal" | "retryable";
export declare function createRetryExtension(getHarness: () => Harness, policy?: RetryPolicy): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
//# sourceMappingURL=refusal.d.ts.map