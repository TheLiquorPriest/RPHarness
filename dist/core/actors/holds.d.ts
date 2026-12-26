import { type Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, type SubmissionId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { HoldsDoc, HoldScopeKind, HostActorHeldEvent, ScopedHoldInput, ScopedHoldResult } from "rp-harness/contracts";
export declare const Holds: import("@earendil-works/pi-durable").SessionDocToken<HoldsDoc>;
export declare const HoldResumeSignal: import("@earendil-works/pi-durable").SignalToken<{
    scope: string;
    revision: number;
}>;
export declare function computeExecutionRev(targetKey: string, conversationId: number, activeSubmissionId: number | string, configGen: number): string;
export declare function actorExecution(tx: Tx, actorId: string, id: ConversationId): Promise<{
    executionRev: string;
    configGeneration: number;
    running: boolean;
    first: SubmissionId | undefined;
}>;
export declare function bindRunEpoch(tx: Tx, conversationId: ConversationId, submissionId: SubmissionId, runEpochId: string): Promise<void>;
export declare function currentRunEpoch(tx: Tx, conversationId: ConversationId): Promise<string | undefined>;
export declare function releaseSubmissionEpoch(tx: Tx, ...submissionIds: SubmissionId[]): Promise<void>;
export declare function observeFailedRuns(harness: Harness): void;
type Held = {
    held: boolean;
    scope?: HoldScopeKind;
    actorId?: string;
    runEpochId?: string;
};
export declare function isActorHeldInTx(tx: Tx, conversationId: ConversationId, incomingEpoch?: string): Promise<Held>;
export declare const Admission: import("@earendil-works/pi-durable").ConversationDocToken<{
    claimed?: SubmissionId;
    refresh?: TaskId;
    stopping?: TaskId;
}>;
type Wait = {
    taskId: TaskId;
    conversationId: ConversationId;
    key: string;
    runEpochId?: string;
};
export declare const Parked: import("@earendil-works/pi-durable").SessionDocToken<{
    byTask: Record<string, Wait>;
}>;
export declare function waitForAdmission(tx: Tx, conversationId: ConversationId, runEpochId?: string): Promise<{
    taskId: TaskId<null>;
    key: string;
}>;
export declare function clearRunEpochHolds(tx: Tx, runEpochId?: string): Promise<boolean>;
type HoldHooks = {
    sessionId: string;
    onActorHeld?: (event: HostActorHeldEvent, ctx: Context) => Promise<void>;
};
export declare function applyScopedHold(harness: Harness, input: ScopedHoldInput, ctx: Context, hooks?: HoldHooks): Promise<ScopedHoldResult>;
export declare function stopGeneration(harness: Harness, taskId: TaskId, ctx: Context): Promise<void>;
export declare function runGenerationGate(harness: Harness, taskId: TaskId, ctx: Context, gate: () => Promise<void>): Promise<void>;
export declare function createHoldGateExtension(getHarness: () => Harness): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
export {};
//# sourceMappingURL=holds.d.ts.map