import { type CallToolResult, type Resource, type Tool } from "@earendil-works/pi-mcp";
import { type Fields } from "../rpc.ts";
export type McpInvocation = {
    principal?: string;
    signal: AbortSignal;
};
type Operation<T> = (args: Fields, context: McpInvocation) => T | Promise<T>;
export type McpDomainAction = Tool & {
    call: Operation<CallToolResult>;
};
export type McpResourcePin = {
    key: string;
    revision: string;
};
export type McpResource = Omit<Resource, "uri"> & McpResourcePin;
export interface McpServerBackend {
    bootstrap: Operation<CallToolResult>;
    guidance: Operation<CallToolResult>;
    resume: Operation<CallToolResult>;
    approvalStatus: Operation<CallToolResult>;
    actions?: McpDomainAction[];
    descriptions?: Partial<Record<CanonicalTool, string>>;
    listResources(cursor: string | undefined, context: McpInvocation): Promise<{
        resources: McpResource[];
        nextCursor?: string;
    }>;
    readResource(pin: McpResourcePin, context: McpInvocation): Promise<(McpResourcePin & {
        mimeType?: string;
    } & ({
        text: string;
    } | {
        blob: string;
    })) | undefined>;
}
export declare function resourceUri({ key, revision }: McpResourcePin): string;
declare const canonical: {
    readonly rph_bootstrap: readonly [];
    readonly rph_discover: readonly ["query", "cursor"];
    readonly rph_describe: readonly ["action"];
    readonly rph_guidance: readonly [];
    readonly rph_call: readonly ["action", "arguments"];
    readonly rph_read: readonly ["uri"];
    readonly rph_resume: readonly [];
    readonly rph_approval_status: readonly [];
};
export type CanonicalTool = keyof typeof canonical;
export declare function mcpResult(data: Fields): CallToolResult;
export declare class McpActionRegistry {
    #private;
    constructor(backend: McpServerBackend, pageSize?: number);
    registerDomainActions(namespace: string, actions: readonly McpDomainAction[]): void;
    inputSchema(name: string): Record<string, unknown> | undefined;
    listTools(cursor?: string): {
        tools: Tool[];
        nextCursor?: string | undefined;
    };
    listResources(cursor: string | undefined, context: McpInvocation): Promise<{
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
    }>;
    readResource(uri: string, context: McpInvocation): Promise<{
        contents: ({
            mimeType?: string;
            text: string;
            uri: string;
        } | {
            mimeType?: string;
            blob: string;
            uri: string;
        })[];
    }>;
    callTool(name: string, args: Fields, context: McpInvocation): Promise<CallToolResult>;
}
export {};
//# sourceMappingURL=registry.d.ts.map