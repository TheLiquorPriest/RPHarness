import type { Registry } from "@earendil-works/pi-durable";
import type { McpClientManager } from "./manager.ts";
export declare function bindMcpManagerToRegistry(manager: McpClientManager, registry: Registry, options?: {
    servers?: readonly string[];
}): () => void;
//# sourceMappingURL=registry-bridge.d.ts.map