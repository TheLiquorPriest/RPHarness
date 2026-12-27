import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { OwnerGate } from "../mcp-client/gate.ts";
import { type Fields } from "../rpc.ts";
export interface AcpDiscoveryOptions {
    connectionId: string;
    rootDir: string;
    gate: OwnerGate;
    binaryPath?: string;
    extraArgs?: readonly string[];
    provider?: string;
    contextWindow?: number;
    maxTokens?: number;
    signal?: AbortSignal;
}
export type AcpModelDescriptor = Model<"acp"> & {
    transport: "acp";
    supportedThinkingLevels: ModelThinkingLevel[];
    supportsStructuredOutput: true;
    variantModelIds: Partial<Record<ModelThinkingLevel, string>>;
};
export declare function acpModelCatalog(info: Fields, defaults: Pick<AcpDiscoveryOptions, "connectionId" | "provider" | "contextWindow" | "maxTokens">): AcpModelDescriptor[];
export declare function discoverAcpModels(options: AcpDiscoveryOptions): Promise<AcpModelDescriptor[]>;
//# sourceMappingURL=discovery.d.ts.map