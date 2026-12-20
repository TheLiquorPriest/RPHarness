import type { Models } from "@earendil-works/pi-ai";
import { type AgentChange, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import type { ActorSummary, ActorToolsSpec } from "rp-harness/contracts";
export declare const Actors: import("@earendil-works/pi-durable").SessionDocToken<{
    byId: Record<string, ActorSummary>;
}>;
type ActorRecord = Omit<ActorSummary, "conversationId" | "standing"> & {
    standing: boolean;
    stretch: number;
    tools?: ActorToolsSpec;
};
export declare const ActorState: import("@earendil-works/pi-durable").ConversationDocToken<ActorRecord>;
export declare function isActorToolMap(tools?: ActorToolsSpec): tools is Record<string, "on" | "off" | "deferred">;
export declare function actorSummary(state: ActorRecord, conversationId: ConversationId): {
    id: string;
    name: string;
    conversationId: ConversationId;
    standing: boolean;
    role?: string | undefined;
    model?: {
        provider: string;
        modelId: string;
    } | undefined;
    thinkingLevel?: import("rp-harness/contracts").Effort | undefined;
    sampling?: import("rp-harness/contracts").ActorSampling | undefined;
    limits?: import("rp-harness/contracts").ActorLimits | undefined;
};
export declare function configureSeat(models: Models | undefined, tx: Tx, id: ConversationId, change?: AgentChange, listed?: boolean): Promise<import("@earendil-works/pi-ai").Model<import("@earendil-works/pi-ai").Api> | undefined>;
export {};
//# sourceMappingURL=state.d.ts.map