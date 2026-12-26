import { type Context } from "@earendil-works/chord/context";
import { type Harness, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { CutoffActorsInput, CutoffActorsResult } from "rp-harness/contracts";
type RecordOfTask = NonNullable<Awaited<ReturnType<Tx["task"]>>>;
type Scope = {
    conversations: Set<number>;
} | {
    roots: Set<number>;
    runEpochId: string;
};
export type Cancellation = {
    taskIds: number[];
    reason: string;
    finishedAt: number;
};
export declare const TaskCancellation: import("@earendil-works/pi-durable").SessionDocToken<Cancellation>;
export declare function cancellationScope(tx: Tx, scope: Scope): Promise<RecordOfTask[]>;
export declare function markCancelled(tx: Tx, tasks: RecordOfTask[], reason: string, orphaned?: boolean): Promise<void>;
export declare function drainCancelled(harness: Harness, tasks: TaskId[]): Promise<void>;
export declare function cutoffActors(harness: Harness, input: CutoffActorsInput, ctx: Context): Promise<CutoffActorsResult>;
export {};
//# sourceMappingURL=cancellation.d.ts.map