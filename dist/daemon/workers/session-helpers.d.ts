import type { Static } from "@earendil-works/chord";
import type { Context } from "@earendil-works/chord/context";
import { type AgentState, type ConversationId, type Extension, type Harness, type HookApi, type SubmissionDraft } from "@earendil-works/pi-durable";
import type { EnsureActorInputSchema } from "rp-harness/contracts";
import type { Sql } from "postgres";
import { type Actor, type CoreDependencies, type CoreSession } from "../../core/index.ts";
import { type GuidanceResolver } from "../../guidance/index.ts";
import { type RetryPolicy, type RphModels } from "../../models/index.ts";
import type { createRphFitImagesExtension } from "../../tools/images/processor.ts";
import type { RoomRouter } from "../../tools/room/tools.ts";
import type { HostModelBridge } from "./host-bridge.ts";
import type { FauxStep, Start } from "./supervisor.ts";
export declare function normalizeEnsureActor(input: Static<typeof EnsureActorInputSchema>): Actor;
export declare function readyModel(session: CoreSession, id: ConversationId, ctx: Context, host?: HostModelBridge): Promise<import("@earendil-works/pi-ai").Model<import("@earendil-works/pi-ai").Api> | undefined>;
export declare function warmSessionModels(session: CoreSession, rootId: ConversationId, initialAgent: Partial<AgentState>, actors: CoreDependencies["actors"], ctx: Context, host?: HostModelBridge): Promise<import("@earendil-works/pi-ai").Model<import("@earendil-works/pi-ai").Api> | undefined>;
type Input = Omit<Extract<SubmissionDraft, {
    type: "input";
}>, "type"> & {
    conversationId?: number;
    runEpochId?: string;
};
export declare function workerInput(session: CoreSession, images: ReturnType<typeof createRphFitImagesExtension>, host?: HostModelBridge): ({ conversationId, content, runEpochId, ...options }: Input, ctx: Context) => Promise<import("@earendil-works/pi-durable").Submission>;
export declare function hostRetry(getHarness: () => Harness, host: HostModelBridge | undefined, policy: RetryPolicy, models: RphModels): Extension<import("@earendil-works/pi-durable").ToolRegistration>;
export declare function createActorRuntimeExtension(sessionId: string, models: RphModels): Extension<import("@earendil-works/pi-durable").ToolRegistration>;
export declare function createListWindow(getModels: () => RphModels | undefined, getHarness: () => Harness | undefined): (conversationId: ConversationId, callCtx: Context) => Promise<{
    entries: {
        entryId: number;
        name: string;
        kind: string;
        role?: string | undefined;
        tool?: string | undefined;
        state: "carried" | "let_go";
        inContext: boolean;
        omitted: boolean;
        tokens: number | undefined;
        preview?: string | undefined;
        attachment?: import("rp-harness/contracts").AttachmentFidelityState | undefined;
    }[];
    tokens?: number | undefined;
    capacity?: number | undefined;
}>;
export declare function createSessionRoomRouter(getSession: () => CoreSession | undefined): RoomRouter;
export declare function createFauxActorTagExtension(faux: Start["faux"]): Extension[];
export declare function installFauxProvider(models: RphModels, fauxSpec: true | FauxStep[]): NonNullable<Start["model"]>;
export declare function syncCatalogMetadata(sql: Sql | undefined, sessionId: string, patch: {
    autoTitleText?: string;
    preview?: string;
    conversationId?: number;
}): Promise<void>;
export declare function readConversationSpend(api: HookApi, ctx: Context, limitUsd?: number): Promise<{
    currentUsd: number;
    limitUsd: number;
    tokensUsed: number;
} | undefined>;
export declare function workerSettings(guidance: GuidanceResolver): Promise<{
    compaction: {
        [k: string]: number;
    };
    attachments: {
        doorTokens: number;
    } | {
        doorTokens?: undefined;
    };
    spendLimitUsd: number | undefined;
    retry: {
        retries?: number | undefined;
        refusalRetries?: number | undefined;
        delayMs?: number | undefined;
        fallback?: {
            provider: string;
            modelId: string;
        } | undefined;
    };
}>;
export {};
//# sourceMappingURL=session-helpers.d.ts.map