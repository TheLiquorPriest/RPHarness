import { type JsonRpcId } from "@earendil-works/pi-mcp";
import type { McpActionRegistry } from "./registry.ts";
export declare class McpSession {
    phase: "new" | "initializing" | "ready";
    readonly pending: Map<JsonRpcId, AbortController>;
    close(): void;
}
export declare function requestVersion(input: unknown): unknown;
export declare class McpDispatcher {
    #private;
    constructor(registry: McpActionRegistry);
    inputSchema(name: string): Record<string, unknown> | undefined;
    dispatch(input: unknown, session?: McpSession, principal?: string, signal?: AbortSignal): Promise<{
        jsonrpc: "2.0";
        id: JsonRpcId | null;
        error: {
            code: number;
            message: string;
        };
    } | {
        jsonrpc: string;
        id: JsonRpcId;
        result: {
            supportedVersions: string[];
            capabilities: {
                tools: {};
                resources: {};
            };
            _meta: {
                [x: string]: {
                    name: string;
                    version: string;
                };
            };
            protocolVersion?: undefined;
            serverInfo?: undefined;
        };
    } | {
        jsonrpc: string;
        id: JsonRpcId;
        result: {
            supportedVersions?: undefined;
            _meta?: undefined;
            protocolVersion: string;
            capabilities: {
                tools: {};
                resources: {};
            };
            serverInfo: {
                name: string;
                version: string;
            };
        };
    } | {
        jsonrpc: string;
        id: JsonRpcId;
        result: {
            supportedVersions?: undefined;
            _meta?: undefined;
            protocolVersion?: undefined;
            capabilities?: undefined;
            serverInfo?: undefined;
        };
    } | {
        jsonrpc: string;
        id: JsonRpcId;
        result: import("@earendil-works/pi-mcp").CallToolResult | {
            tools: import("@earendil-works/pi-mcp").Tool[];
            nextCursor?: string | undefined;
        } | {
            nextCursor?: string;
            resources: {
                name: string;
                title?: string;
                description?: string;
                mimeType?: string;
                size?: number;
                annotations?: import("@earendil-works/pi-mcp").ContentAnnotations;
                _meta?: Record<string, unknown>;
                uri: string;
            }[];
        } | {
            contents: ({
                mimeType?: string;
                text: string;
                uri: string;
            } | {
                mimeType?: string;
                blob: string;
                uri: string;
            })[];
        };
    } | undefined>;
}
//# sourceMappingURL=protocol.d.ts.map