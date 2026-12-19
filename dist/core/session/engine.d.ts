import type { Context } from "@earendil-works/chord/context";
import { type Conversation, type Extension, type Harness, type HarnessOptions, type HarnessSettings, type Registry } from "@earendil-works/pi-durable";
import { type ContextOptions, type AttachmentLimits } from "../../context/index.ts";
import { type GuidanceResolver } from "../../guidance/index.ts";
import { type RetryPolicy, type RphModels } from "../../models/index.ts";
import { type Actor } from "../actors/registry.ts";
import { createDelegationManager } from "../delegation/manager.ts";
import { type Multiplex, type MuxOptions } from "../../multiplex/adapter/index.ts";
import { type RoomEngine } from "../rooms/engine.ts";
export type CoreDependencies = Pick<ContextOptions, "compactionModel" | "promptMap"> & {
    guidance?: GuidanceResolver;
    models?: RphModels;
    retry?: RetryPolicy;
    attachments?: AttachmentLimits;
    settings?: HarnessSettings;
    actors?: Actor[];
    extensions?: Extension[];
    registry?: Registry;
};
export type CoreSession = {
    harness: Harness;
    root: Conversation;
    rootActorId: string;
    models: RphModels;
    guidance: GuidanceResolver;
    actors: Multiplex["actors"];
    rooms: RoomEngine;
    delegation: ReturnType<typeof createDelegationManager>;
    mux: Multiplex;
};
export declare function createCoreSessionExtensions(deps?: CoreDependencies): {
    options: HarnessOptions;
    bind(harness: Harness, root: Conversation, ctx: Context, storage?: MuxOptions): Promise<CoreSession>;
    registry: Registry;
    models: RphModels;
    guidance: GuidanceResolver;
    close(): void;
};
//# sourceMappingURL=engine.d.ts.map