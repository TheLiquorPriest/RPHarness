import type { Context } from "@earendil-works/chord/context";
import type { HostGuidanceOverlayResult, HostGuidanceRoots, LayerLevel } from "../../contracts/host-types.ts";
import { type Fields } from "../templates/render.ts";
import { type GuidanceFile } from "./composition.ts";
export type { GuidanceFile } from "./composition.ts";
export declare function resolveShippedGuidanceDir(): string;
export type GuidanceLayers = Pick<HostGuidanceRoots, LayerLevel | "roots">;
export type Selector = {
    agent?: string;
    tier?: string;
    lane?: string;
    profile?: string;
};
export type GuidanceResolver = ReturnType<typeof createGuidanceResolver>;
export interface GuidanceOverlaySource {
    fetch(ask: {
        actorRole?: string;
        knownRevision?: string;
    }, ctx?: Context): Promise<HostGuidanceOverlayResult | null>;
    invalidate?(revision?: string): boolean;
}
export interface GuidanceResolverOptions {
    overlay?: GuidanceOverlaySource;
}
export declare function createGuidanceResolver(layers?: GuidanceLayers, options?: GuidanceResolverOptions): {
    resolve: (file: string, selector?: Selector) => Promise<GuidanceFile | undefined>;
    prompt: (name: string, vars?: Fields, line?: string) => Promise<string | undefined>;
    close: () => void;
    hasActiveOverlay: () => boolean;
    refreshOverlay(actorRole?: string, ctx?: Context): Promise<boolean>;
    invalidateOverlay(revision?: string): boolean;
    watch(listener: () => void): () => void;
};
//# sourceMappingURL=resolver.d.ts.map