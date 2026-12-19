import type { Api, Model } from "@earendil-works/pi-ai";
import type { HostModelInfo } from "rp-harness/contracts";
export declare const MODEL_FIELD_EXHAUSTIVENESS: Record<keyof Model<Api>, true>;
export declare function canonicalProvider(provider: string): string;
export declare function canonicalModel<T extends {
    provider: string;
}>(model: T): T;
export declare function matchModel(models: readonly HostModelInfo[], provider?: string, modelId?: string): HostModelInfo | undefined;
export declare function normalizeModelProviders(value: unknown): boolean;
//# sourceMappingURL=provider.d.ts.map