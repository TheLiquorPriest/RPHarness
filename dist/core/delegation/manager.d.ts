import { type Context } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, type EntryId, type Harness, type ModelRef, type SubmissionId, type TaskId, type ToolExecutionApi, type Tx } from "@earendil-works/pi-durable";
export declare const DelegationScopeDoc: import("@earendil-works/pi-durable").ConversationDocToken<{
    allowedPaths?: string[];
}>;
export declare function setDelegationScope(tx: Tx, source: ConversationId, child: ConversationId, requested?: readonly string[]): Promise<void>;
type Input = {
    text?: string;
    agent: string;
    role: string;
    runEpochId?: string;
};
type Result = {
    submissionId: SubmissionId;
    conversationId: ConversationId;
    status: "done" | "unanswered";
    answer?: EntryId;
} | {
    status: "cycle_detected";
    cyclePath: string[];
    brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
};
type Phase = {
    phase: "submit";
} | {
    phase: "settle";
    submissionId: SubmissionId;
};
export type DelegateHandle = {
    taskId: TaskId<Result>;
    conversationId: ConversationId;
    parentId: ConversationId;
    background: boolean;
    agent: string;
    role: string;
};
export type DelegateRequest = {
    agent: string;
    role?: string;
    text?: string;
    background?: boolean;
    model?: ModelRef;
    forkAt?: EntryId;
    key?: string;
    allowedPaths?: readonly string[];
};
export declare const delegateSignalKey: (id: TaskId) => string;
export declare function registerDelegateWait(tx: Tx, api: ToolExecutionApi, helper: ConversationId, taskId: TaskId): Promise<{
    readonly ok: false;
    readonly status: "cycle_detected";
    readonly cyclePath: string[];
    readonly brokenEdge: {
        fromNodeId: string;
        toNodeId: string;
    };
} | {
    readonly status?: undefined;
    readonly cyclePath?: undefined;
    readonly brokenEdge?: undefined;
    readonly ok: true;
}>;
export declare function clearDelegateWait(tx: Tx, conversationId: ConversationId, taskId: TaskId, owner?: TaskId): Promise<void>;
export declare const DelegationTask: import("@earendil-works/pi-durable").Task<Input, Phase, Result, object>;
export declare function createDelegationManager(harness: Harness): {
    start(parent: Conversation, args: DelegateRequest, ctx: Context): Promise<{
        taskId: TaskId<Result>;
        conversationId: ConversationId;
        parentId: ConversationId;
        background: boolean;
        agent: string;
        role: string;
    }>;
    delegate(api: ToolExecutionApi, args: DelegateRequest, ctx: Context): Promise<{
        readonly status: "completed";
        readonly result: Result;
        readonly error?: never;
        readonly reason?: never;
    } | {
        readonly status: "failed";
        readonly error: import("@earendil-works/pi-durable").TaskOutcomeError;
        readonly result?: Result | undefined;
        readonly reason?: never;
    } | {
        readonly status: "aborted";
        readonly reason?: string;
        readonly result?: Result | undefined;
        readonly error?: never;
    } | {
        readonly status: "orphaned";
        readonly reason: string;
        readonly result?: never;
        readonly error?: never;
    } | {
        readonly status: "faulted";
        readonly error: import("@earendil-works/pi-durable").TaskOutcomeError;
        readonly result?: never;
        readonly reason?: never;
    } | {
        status: "cycle_detected";
        cyclePath: string[];
        brokenEdge: {
            fromNodeId: string;
            toNodeId: string;
        };
    } | {
        taskId: TaskId<Result>;
        conversationId: ConversationId;
        parentId: ConversationId;
        background: boolean;
        agent: string;
        role: string;
    } | {
        kind: "wait";
        on: TaskId<Result>[];
        policy: "allSettled";
        checkpoint: {
            taskId: TaskId<Result>;
            conversationId: ConversationId;
            parentId: ConversationId;
            background: boolean;
            agent: string;
            role: string;
        };
    }>;
    steer(handle: DelegateHandle, text: string, ctx: Context): Promise<import("@earendil-works/pi-durable").Submission>;
    followUp(handle: DelegateHandle, text: string, ctx: Context): Promise<import("@earendil-works/pi-durable").Submission>;
    stop(handle: DelegateHandle, ctx: Context): Promise<void>;
    continue(handle: DelegateHandle, ctx: Context, text?: string): Promise<{
        taskId: TaskId<Result>;
        conversationId: ConversationId;
        parentId: ConversationId;
        background: boolean;
        agent: string;
        role: string;
    }>;
    wait(handles: DelegateHandle[], mode: "any" | "allSettled", ctx: Context): Promise<import("@earendil-works/pi-durable").SettledTask<Result>[] | {
        status: "cycle_detected";
        cyclePath: string[];
        brokenEdge: {
            fromNodeId: string;
            toNodeId: string;
        } | {
            fromNodeId: string;
            toNodeId: string;
        };
    }>;
};
export {};
//# sourceMappingURL=manager.d.ts.map