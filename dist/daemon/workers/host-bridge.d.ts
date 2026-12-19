import type { Host } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import { type Extension } from "@earendil-works/pi-durable";
import { type HostModelInfo, type HostModelResolved, type HostToolSpec } from "rp-harness/contracts";
import { type RphModels, type SignInOptions } from "../../models/index.ts";
import { type Start } from "./supervisor.ts";
export interface HostBridgeContext {
    dataDir?: string;
    resolveSessionId(conversationId?: number, ctx?: Context): Promise<string> | string;
    scopeFor(sessionId: string): Record<string, string> | undefined;
    getHost(sessionId?: string): Host | undefined;
}
export declare function createHostToolsExtension(startOrBridge: Start | HostBridgeContext, specs: readonly HostToolSpec[], getHost?: () => Host | undefined, extensionName?: string): Extension;
export declare function getDeviceId(dataDir: string): string;
export interface HostModelBridge {
    register(info: HostModelInfo, keyProvider?: string): boolean;
    registerAll(list: readonly HostModelInfo[]): void;
    hydrate(ref?: {
        provider: string;
        modelId: string;
    } | null, ctx?: Context, sessionId?: string): Promise<boolean>;
    attempt(signal?: AbortSignal): HostAttempt | undefined;
    getDeviceId(): string;
    signIns(provider: string, options: Omit<SignInOptions, "getDeviceId">): Promise<void>;
}
type HostAttempt = {
    provider: string;
    modelId: string;
    fallback?: HostModelResolved["fallback"];
};
export declare function bindHostModels(models: RphModels, startOrBridge: Start | HostBridgeContext, getHost?: () => Host | undefined): HostModelBridge;
export {};
//# sourceMappingURL=host-bridge.d.ts.map