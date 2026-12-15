// §5.delegation. Internal Pi task callbacks bound to an authenticated executor and
// its admitted attempt. This module is deliberately absent from the package barrels.
import type { Id, Ref, TrustedRunScope } from "./evidence";
import type { WorkMessage, WorkPriority, WorkRef, WorkReply } from "./work";

export type ExecutorScope = TrustedRunScope & { executor: Id; work: WorkRef & { piece: Id }; submission: Id };

export interface WorkExecutor {
  publishPartial(scope: ExecutorScope, piece: Id, ref: Ref): Promise<WorkReply>;
  ask(scope: ExecutorScope, piece: Id, target: Id, options: { request: Id; bodyRef: Ref; priority: WorkPriority }): Promise<WorkReply<{ message: WorkMessage }>>;
  settle(scope: ExecutorScope, piece: Id, attempt: Id, outcome:
    | { state: "completed"; result: Ref }
    | { state: "failed" | "cancelled" | "interrupted"; cause: string }
  ): Promise<WorkReply>;
}
