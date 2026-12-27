import { type Host } from "@earendil-works/chord";
import { type Context } from "@earendil-works/chord/context";
import { type Api, type AssistantMessageEventStream, type Model, type StreamOptions } from "@earendil-works/pi-ai";
import { type Extension } from "@earendil-works/pi-durable";
import { type HostGuidanceOverlayFile, type HostModelInfo, type HostModelResolved, type HostToolSpec } from "rp-harness/contracts";
import type { GuidanceOverlaySource } from "../../guidance/index.ts";
import { type RphModels, type SignInOptions } from "../../models/index.ts";
import { type Start } from "./supervisor.ts";
export interface HostBridgeContext {
    dataDir?: string;
    resolveSessionId(conversationId?: number, ctx?: Context): Promise<string> | string;
    scopeFor(sessionId: string): Record<string, string> | undefined;
    getHost(sessionId?: string): Host | undefined;
}
export interface HostGuidanceOverlayBridge extends GuidanceOverlaySource {
    invalidate(revision?: string): boolean;
    getFiles(actorRole?: string, ctx?: Context): Promise<Readonly<Record<string, HostGuidanceOverlayFile>> | null>;
    isActive(): boolean;
}
export declare function createHostGuidanceOverlay(bridge: HostBridgeContext): HostGuidanceOverlayBridge;
export declare function createHostToolsExtension(startOrBridge: Start | HostBridgeContext, specs: readonly HostToolSpec[], getHost?: () => Host | undefined, extensionName?: string): Extension;
export declare function getDeviceId(dataDir: string): string;
export type AcpStreamHandler = (resolved: HostModelResolved, model: Model<Api>, context: Parameters<RphModels["stream"]>[1], options?: StreamOptions) => AssistantMessageEventStream;
export interface HostModelBridge {
    register(info: HostModelInfo, keyProvider?: string): boolean;
    registerAll(list: readonly HostModelInfo[]): void;
    hydrate(ref?: {
        provider: string;
        modelId: string;
    } | null, ctx?: Context, sessionId?: string): Promise<boolean>;
    attempt(signal?: AbortSignal): HostAttempt | undefined;
    setAcpStreamHandler(handler: AcpStreamHandler): () => void;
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