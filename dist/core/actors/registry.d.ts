import { type AgentChange, type Conversation, type ConversationId, type EntryId, type Harness, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { ActorSummary } from "rp-harness/contracts";
export declare const Actors: import("@earendil-works/pi-durable").SessionDocToken<{
    byId: Record<string, ActorSummary>;
}>;
export declare const ActorState: import("@earendil-works/pi-durable").ConversationDocToken<{
    id: string;
    name: string;
    standing: boolean;
    stretch: number;
}>;
export declare const Todo: import("@earendil-works/pi-durable").RewindableConversationDocToken<JsonObject>;
export declare const Workflow: import("@earendil-works/pi-durable").RewindableConversationDocToken<JsonObject>;
export type Actor = {
    id: string;
    name?: string;
    standing?: boolean;
    agent?: AgentChange;
};
/**
 * Conversation-safe root binding for both single-session databases and carried-forward
 * multi-conversation legacy seats. Preserves any existing actor identity on `conversationId`
 * (zero `actor_mismatch`) and never overwrites a sibling conversation's `"actor:lead"` slot.
 */
export declare function ensureRootActor(tx: Tx, conversationId: ConversationId, actor: Actor): Promise<string>;
export declare function registerActor(tx: Tx, conversationId: ConversationId, actor: Actor, listed?: boolean, rebind?: boolean): Promise<void>;
export declare function createActorRegistry(harness: Harness, root: Conversation): {
    ensure: (actor: Actor, ctx: Context) => Promise<Conversation>;
    ensureRoot: (actor: Actor, ctx: Context) => Promise<string>;
    find: (id: string, ctx: Context) => Promise<Conversation | undefined>;
    stretch(actorId: string, ctx: Context): Promise<import("@earendil-works/pi-durable").EntryRecord>;
    fork(parent: Conversation, at: EntryId, ctx: Context, actor?: Actor, rebind?: boolean): Promise<Conversation>;
};
export type ActorRegistry = ReturnType<typeof createActorRegistry>;
//# sourceMappingURL=registry.d.ts.map