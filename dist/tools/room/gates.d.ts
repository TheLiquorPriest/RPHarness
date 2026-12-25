import { type Context } from "@earendil-works/chord/context";
import type { Self } from "@earendil-works/chord";
import { type JsonValue } from "@earendil-works/chord/json";
import { type Harness, type HookApi, type ToolHookCall } from "@earendil-works/pi-durable";
import type { AnswerApprovalInput, AnswerQuestionInput, HumanGateResolveOutcome, JsonObject, PendingApproval, PendingQuestion } from "rp-harness/contracts";
import { type TextProvider } from "../files/guidance-text.ts";
export { createWorkflowObligationsExtension } from "./workflow.ts";
type Approval = PendingApproval & {
    args: JsonValue;
};
export declare const PendingApprovals: import("@earendil-works/pi-durable").SessionDocToken<{
    byTask: Record<string, Approval>;
}>;
export declare const PendingQuestions: import("@earendil-works/pi-durable").SessionDocToken<{
    byTask: Record<string, PendingQuestion>;
}>;
export declare function pendingViews(harness: Harness, self: Self, belongs?: (item: {
    taskId: number;
    conversationId?: number;
}, depValues: readonly unknown[]) => boolean, deps?: readonly Parameters<Self["derive"]>[0][number][]): {
    pendingApprovals: import("@earendil-works/chord").Watchable<Approval[]>;
    pendingQuestions: import("@earendil-works/chord").Watchable<import("rp-harness/contracts").PendingQuestionView[]>;
};
export declare function approvalDigest(tool: string, args: unknown, kind?: PendingApproval["kind"], baseStateRevision?: string): string;
type Receipt = {
    id: string;
    key: string;
    taskId: number;
    callId: string;
    revision: number;
    digest?: string;
};
export declare const ResolvedGates: import("@earendil-works/pi-durable").SessionDocToken<{
    recent: Receipt[];
    revision: number;
}>;
type Snapshot = NonNullable<PendingApproval["spendSnapshot"]>;
export declare function resolvePendingApproval(harness: Harness, input: AnswerApprovalInput, ctx: Context): Promise<HumanGateResolveOutcome>;
export declare function resolvePendingQuestion(harness: Harness, input: AnswerQuestionInput, ctx: Context): Promise<HumanGateResolveOutcome>;
export interface ApprovalOptions {
    harness: () => Harness;
    requiresApproval: (call: ToolHookCall, api: HookApi) => boolean | Promise<boolean>;
    preview?: (call: ToolHookCall, api: HookApi) => JsonObject | undefined | Promise<JsonObject | undefined>;
    text?: TextProvider;
}
export declare function createApprovalGateExtension({ harness, requiresApproval, preview, text }: ApprovalOptions): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
export declare function createAskUserTool(text?: TextProvider): import("@earendil-works/pi-durable").ToolRegistration<import("@earendil-works/pi-schema").Schema<{
    question: string;
    choices?: string[] | undefined;
}>, JsonValue, JsonValue>;
export declare function createSpendLimitGate(getHarness: () => Harness, readSpend: (api: HookApi, ctx: Context) => Snapshot | undefined | Promise<Snapshot | undefined>): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
//# sourceMappingURL=gates.d.ts.map