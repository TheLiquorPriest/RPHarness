import { type ConversationId, type Harness, type Registry, type TaskId } from "@earendil-works/pi-durable";
import { type CallToolResult, type Tool } from "@earendil-works/pi-mcp";
import { type JsonSchema } from "@earendil-works/pi-schema";
import type { AcpPromptPermit } from "../acp/semaphore.ts";
import { McpDispatcher } from "../mcp-server/protocol.ts";
export interface RegistrySeatOptions {
    registry: Registry;
    harness: Harness;
    conversationId: ConversationId;
    parentTaskId: TaskId;
    actorRole?: string;
    yieldPermit?: AcpPromptPermit["suspend"];
    signal?: AbortSignal;
    canInvoke?(): boolean;
    structuredOutputSchema?: JsonSchema;
    onStructuredOutput?(value: unknown): void;
    onToolsChanged?(): void;
}
declare class RegistrySeatDispatcher extends McpDispatcher {
    dispatch(...args: Parameters<McpDispatcher["dispatch"]>): Promise<{
        jsonrpc: "2.0";
        id: import("@earendil-works/pi-mcp").JsonRpcId | null;
        error: {
            code: number;
            message: string;
        };
    } | {
        jsonrpc: string;
        id: import("@earendil-works/pi-mcp").JsonRpcId;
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
        id: import("@earendil-works/pi-mcp").JsonRpcId;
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
        id: import("@earendil-works/pi-mcp").JsonRpcId;
        result: {
            supportedVersions?: undefined;
            _meta?: undefined;
            protocolVersion?: undefined;
            capabilities?: undefined;
            serverInfo?: undefined;
        };
    } | {
        jsonrpc: string;
        id: import("@earendil-works/pi-mcp").JsonRpcId;
        result: CallToolResult | {
            tools: Tool[];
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
export declare function createRegistrySeatDispatcher(options: RegistrySeatOptions): RegistrySeatDispatcher & {
    drain(): Promise<void>;
};
export {};
//# sourceMappingURL=registry.d.ts.map