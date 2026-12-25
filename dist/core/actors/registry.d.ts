import type { Models } from "@earendil-works/pi-ai";
import { type AgentChange, type Conversation, type ConversationId, type EntryId, type Harness, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import { type Context } from "@earendil-works/chord/context";
import type { AbortEpochInput, AbortEpochResult, ActorLimits, ActorSampling, ActorToolsSpec, Effort, JoinStandingActorsInput, JoinStandingActorsResult, WakeStandingActorsInput, WakeStandingActorsResult } from "rp-harness/contracts";
export { Actors, ActorState } from "./state.ts";
export declare const Todo: import("@earendil-works/pi-durable").RewindableConversationDocToken<JsonObject>;
export declare const Workflow: import("@earendil-works/pi-durable").RewindableConversationDocToken<JsonObject>;
export type Actor = {
    id: string;
    name?: string;
    standing?: boolean;
    agent?: AgentChange;
    role?: string | null;
    thinkingLevel?: Effort | null;
    sampling?: ActorSampling | null;
    limits?: ActorLimits | null;
    tools?: ActorToolsSpec | null;
};
export declare function resolveEffectiveActorIdInTx(tx: Tx, conversationId: ConversationId): Promise<string | undefined>;
export declare function resolveEffectiveActorId(reader: Pick<Harness, "snapshot"> & {
    commit?: <T>(fn: (tx: Tx) => Promise<T>, ctx: Context) => Promise<T>;
}, conversationId: ConversationId, ctx: Context): Promise<string | undefined>;
/**
 * Conversation-safe root binding for both single-session databases and carried-forward
 * multi-conversation legacy seats. Preserves any existing actor identity on `conversationId`
 * (zero `actor_mismatch`) and never overwrites a sibling conversation's `"actor:lead"` slot.
 */
export declare function ensureRootActor(tx: Tx, conversationId: ConversationId, actor: Actor, models?: Models): Promise<string>;
export declare function registerActor(tx: Tx, conversationId: ConversationId, actor: Actor, listed?: boolean, rebind?: boolean, models?: Models): Promise<void>;
export declare function createActorRegistry(harness: Harness, root: Conversation, models?: Models): {
    ensure: (actor: Actor, ctx: Context) => Promise<Conversation>;
    ensureRoot: (actor: Actor, ctx: Context) => Promise<string>;
    find: (id: string, ctx: Context) => Promise<Conversation | undefined>;
    standing(tx: Tx, actorId: string): Promise<ConversationId>;
    stretch(actorId: string, ctx: Context): Promise<import("@earendil-works/pi-durable").EntryRecord>;
    fork(parent: Conversation, at: EntryId, ctx: Context, actor?: Actor, rebind?: boolean): Promise<Conversation>;
};
export type ActorRegistry = ReturnType<typeof createActorRegistry>;
type Epoch = {
    tasks: number[];
    submissions: {
        conversationId: number;
        submissionId: number;
    }[];
    silentAborted?: boolean;
    updatedAt: number;
};
export declare const RunEpochRegistry: import("@earendil-works/pi-durable").SessionDocToken<{
    epochs: Record<string, Epoch>;
}>;
export declare function recordRunEpochTask(tx: Tx, runEpochId: string, taskId: number): Promise<void>;
export declare function recordRunEpochSubmission(tx: Tx, runEpochId: string, conversationId: number, submissionId: number): Promise<void>;
export declare function activeRunEpoch(tx: Tx, conversationId: ConversationId): Promise<string | undefined>;
export declare function wakeStandingActors(harness: Harness, actors: ActorRegistry, input: WakeStandingActorsInput, ctx: Context): Promise<WakeStandingActorsResult>;
export declare function joinStandingActors(harness: Harness, actors: ActorRegistry, input: JoinStandingActorsInput, ctx: Context, options?: {
    waiterNodeId?: string;
    waiterConversationId?: ConversationId;
}): Promise<JoinStandingActorsResult>;
export declare function abortRunEpoch(harness: Harness, input: AbortEpochInput, ctx: Context): Promise<AbortEpochResult>;
//# sourceMappingURL=registry.d.ts.map