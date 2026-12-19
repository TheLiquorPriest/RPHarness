import { type McpFetch, type McpProtocolMode, type McpRequestOptions, type PipeTransportOptions } from "@earendil-works/pi-mcp";
import { type McpAuthorizationResponse, type McpOAuthServerStore, type McpOAuthSettings, type OAuthChallenge } from "@earendil-works/pi-mcp/oauth";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { OwnerGate } from "./gate.ts";
export { bindMcpManagerToRegistry } from "./registry-bridge.ts";
export type McpConnection = {
    name: string;
    protocol?: McpProtocolMode;
    maxMessageBytes?: number;
} & ({
    transport: "stdio";
    command: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
} | {
    transport: "pipe";
    pipeId: string;
} | {
    transport: "http";
    url: string;
    headers?: Record<string, string>;
    oauth?: Omit<McpOAuthSettings, "clientSecret" | "authServerMetadataUrl">;
});
export interface McpHost {
    fetch?: McpFetch;
    openPipe?(id: string, handlers: Parameters<PipeTransportOptions["open"]>[0]): ReturnType<PipeTransportOptions["open"]>;
    oauth?(server: string, url: string): {
        store: McpOAuthServerStore;
        clientSecret?: string;
    };
    onChallenge?(server: string, challenge: OAuthChallenge): void;
    onError?(server: string, error: Error): void;
}
export type DeferredMcpTool = ToolRegistration & {
    server: string;
    remoteName: string;
    deferred: true;
};
type Listener = (server: string, tools: "connecting" | "closed" | readonly DeferredMcpTool[]) => void;
export declare class McpClientManager {
    #private;
    constructor(gate: OwnerGate, configs?: McpConnection[], host?: McpHost);
    configure(config: McpConnection): void;
    subscribeTools(listener: Listener): () => boolean;
    listServers(): {
        name: string;
        transport: "http" | "pipe" | "stdio";
        enabled: boolean;
        state: "closed" | "connected" | "connecting" | "idle";
    }[];
    signIn(name: string, redirectUrl: string, challenge?: OAuthChallenge): Promise<{
        kind: "authorized";
    } | {
        kind: "redirect";
        authorizationUrl: string;
        redirectUrl: string;
        state: string;
        scope?: string;
        complete: (response: McpAuthorizationResponse) => Promise<void>;
    }>;
    discover(name: string): Promise<DeferredMcpTool[]>;
    callTool(server: string, name: string, args?: Record<string, unknown>, options?: McpRequestOptions): Promise<import("@earendil-works/pi-mcp").CallToolResult>;
    readResource(server: string, uri: string, options?: McpRequestOptions): Promise<import("@earendil-works/pi-mcp").ReadResourceResult>;
    listResources(server: string, cursor?: string, options?: McpRequestOptions): Promise<import("@earendil-works/pi-mcp").ListResourcesResult>;
    close(): Promise<void>;
}
//# sourceMappingURL=manager.d.ts.map