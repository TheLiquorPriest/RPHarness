import type { Context } from "@earendil-works/chord/context";
import { type Harness } from "@earendil-works/pi-durable";
import type { HotSwapModelInput, HotSwapModelResult } from "rp-harness/contracts";
import type { ActorRegistry } from "../core/actors/registry.ts";
import type { HostModelBridge } from "../daemon/workers/host-bridge.ts";
import type { RphModels } from "./index.ts";
type Listener = (gen: number) => void;
export declare function onConfigGenerationChange(conversationId: number, listener: Listener, harness?: Harness): () => void;
export declare function notifyConfigGenerationChanged(conversationId: number, gen: number, harness?: Harness): void;
type Dependencies = {
    harness: Harness;
    models: RphModels;
    actors: ActorRegistry;
    hostModels?: HostModelBridge;
    sessionId: string;
};
export declare function executeHotSwapModel({ harness, models, actors, hostModels, sessionId }: Dependencies, input: HotSwapModelInput, ctx: Context): Promise<HotSwapModelResult>;
export {};
//# sourceMappingURL=hotswap.d.ts.map