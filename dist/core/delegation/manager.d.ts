import { type Context } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, type EntryId, type Harness, type ModelRef, type SubmissionId, type TaskId, type ToolExecutionApi } from "@earendil-works/pi-durable";
type Input = {
    text?: string;
    agent: string;
    role: string;
};
type Result = {
    submissionId: SubmissionId;
    conversationId: ConversationId;
    status: "done" | "unanswered";
    answer?: EntryId;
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
};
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
    wait(handles: DelegateHandle[], mode: "any" | "allSettled", ctx: Context): Promise<import("@earendil-works/pi-durable").SettledTask<Result>[]>;
};
export {};
//# sourceMappingURL=manager.d.ts.map