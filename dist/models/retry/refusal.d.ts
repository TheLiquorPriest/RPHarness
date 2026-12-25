import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { AssistantMessage, Models } from "@earendil-works/pi-ai";
import { type Harness, type ModelRef } from "@earendil-works/pi-durable";
import { type Multiplex } from "../../multiplex/adapter/index.ts";
export type ProviderFailure = "policy_refusal" | "rate_limited" | "auth_expired" | "quota_exceeded" | "context_overflow" | "transient_network" | "other";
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
    circuitWindowMs?: number;
    onCircuitTripped?: (fault: CircuitFault) => void | Promise<void>;
    onReceipt?: (receipt: RefusalReceipt, key: string) => void | Promise<void>;
};
export declare function classifyProviderFailure(errorOrMessage: unknown, message?: AssistantMessage | string): ProviderFailure;
export declare function classifyFailure(message: AssistantMessage): "aborted" | "auth_expired" | "limit" | "other" | "overflow" | "quota_exceeded" | "rate_limit" | "refusal" | "retryable";
type CircuitCode = "auth_expired" | "quota_exceeded";
type Account = {
    provider: string;
    credentialFingerprint: string;
};
type CircuitFault = Account & {
    code: CircuitCode;
    message: string;
};
type OpenCircuit = CircuitFault & {
    until: number;
};
export declare function credentialFingerprint(raw?: string | Record<string, unknown>): string;
export declare class ProviderCircuitBreaker {
    private readonly windowMs;
    private readonly providers;
    constructor(windowMs?: number);
    check(provider: string, fingerprint: string): Readonly<OpenCircuit> | undefined;
    trip(provider: string, fingerprint: string, code: CircuitCode, message: string, windowMs?: number): {
        provider: string;
        credentialFingerprint: string;
        code: CircuitCode;
        message: string;
        until: number;
    };
    reset(provider: string, fingerprint?: string): void;
}
export declare const providerCircuitBreaker: ProviderCircuitBreaker;
export declare function guardProviderAuth(models: Models, harness?: Harness, mux?: Pick<Multiplex, "fault">): void;
export declare function createRetryExtension(getHarness: () => Harness, policy?: RetryPolicy, resolveFallback?: (ctx: Context) => Promise<ModelRef | undefined>): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
export {};
//# sourceMappingURL=refusal.d.ts.map