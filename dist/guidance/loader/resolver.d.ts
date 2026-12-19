import type { HostGuidanceRoots, LayerLevel } from "../../contracts/host-types.ts";
import { type Fields } from "../templates/render.ts";
export declare function resolveShippedGuidanceDir(): string;
export type GuidanceLayers = Pick<HostGuidanceRoots, LayerLevel | "roots">;
export type Selector = {
    agent?: string;
    tier?: string;
    lane?: string;
    profile?: string;
};
export type GuidanceFile = {
    body: string;
    header: Fields;
    disabled: boolean;
};
export type GuidanceResolver = ReturnType<typeof createGuidanceResolver>;
export declare function createGuidanceResolver(layers?: GuidanceLayers): {
    resolve: (file: string, selector?: Selector) => Promise<GuidanceFile | undefined>;
    prompt: (name: string, vars?: Fields, line?: string) => Promise<string | undefined>;
    close: () => void;
    watch(listener: () => void): () => void;
};
//# sourceMappingURL=resolver.d.ts.map