import { type Host } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import { type Conversation, type ConversationId, type Harness } from "@earendil-works/pi-durable";
import { type AbortEpochInput, type CutoffActorsInput, type AnswerApprovalInput, type AnswerQuestionInput, type EditQueuedSubmissionInput, type EditQueuedSubmissionResult, type HotSwapModelInput, type ScopedHoldInput, type WakeActorNowInput, type WakeActorNowResult, type WithdrawQueuedSubmissionInput, type WithdrawQueuedSubmissionResult } from "rp-harness/contracts";
import { type ActorRegistry } from "../../core/actors/registry.ts";
import type { RphModels } from "../../models/index.ts";
import type { Multiplex } from "../../multiplex/adapter/index.ts";
import type { HostModelBridge } from "./host-bridge.ts";
type Dependencies = {
    harness: Harness;
    root: Conversation;
    models: RphModels;
    actors: ActorRegistry;
    hostModels?: HostModelBridge;
    sessionId: string;
    getHost?: () => Host | undefined;
    mux?: Pick<Multiplex, "fault">;
    acp?: {
        cancelConversations(ids: Iterable<ConversationId>): Promise<void>;
        closeConversation?(id: ConversationId): Promise<void>;
    };
};
export declare function createSessionControls(deps: Dependencies): {
    abortEpoch(input: AbortEpochInput, ctx: Context): Promise<import("rp-harness/contracts").AbortEpochResult>;
    cutoffActors(input: CutoffActorsInput, ctx: Context): Promise<import("rp-harness/contracts").CutoffActorsResult>;
    editQueuedSubmission(input: EditQueuedSubmissionInput, ctx: Context): Promise<EditQueuedSubmissionResult>;
    withdrawQueuedSubmission(input: WithdrawQueuedSubmissionInput, ctx: Context): Promise<WithdrawQueuedSubmissionResult>;
    wakeActorNow({ actorId, requestId }: WakeActorNowInput, ctx: Context): Promise<WakeActorNowResult>;
    holdScope(input: ScopedHoldInput, ctx: Context): Promise<import("rp-harness/contracts").ScopedHoldResult>;
    hotSwapModel(input: HotSwapModelInput, ctx: Context): Promise<import("rp-harness/contracts").HotSwapModelResult>;
    answerApproval(input: AnswerApprovalInput, ctx: Context): Promise<import("rp-harness/contracts").HumanGateResolveOutcome>;
    answerQuestion(input: AnswerQuestionInput, ctx: Context): Promise<import("rp-harness/contracts").HumanGateResolveOutcome>;
};
export {};
//# sourceMappingURL=session-controls.d.ts.map