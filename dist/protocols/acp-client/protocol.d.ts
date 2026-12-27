import { type JsonRpcId, type JsonRpcMessage } from "@earendil-works/pi-mcp";
import { type Fields } from "../rpc.ts";
export type AcpInitialize = {
    protocolVersion: number;
    clientCapabilities?: Fields;
    clientInfo?: Fields;
};
export type AcpAgentCapabilities = Fields & {
    mcpCapabilities?: Fields & {
        http?: boolean;
    };
    sessionCapabilities?: Fields & {
        load?: Fields;
        fork?: Fields;
        resume?: Fields;
        close?: Fields;
        list?: Fields;
    };
};
export type AcpAgent = {
    protocolVersion: number;
    agentCapabilities: AcpAgentCapabilities;
    agentInfo?: Fields;
};
export type AcpNew = {
    cwd: string;
    mcpServers: Fields[];
};
export type AcpLoad = AcpNew & {
    sessionId: string;
};
export type AcpFork = AcpLoad;
export type AcpSetModel = {
    sessionId: string;
    modelId: string;
};
export type AcpSetConfigOption = {
    sessionId: string;
    configId: string;
    value: string;
};
export type AcpContent = {
    type: "text";
    text: string;
} | ({
    type: string;
} & Fields);
export type AcpPrompt = {
    sessionId: string;
    prompt: AcpContent[];
};
export type AcpStop = {
    stopReason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled";
    model?: string;
    effort?: string;
    _meta?: Fields;
};
export type AcpUpdate = {
    sessionId: string;
    update: Fields & {
        sessionUpdate: string;
    };
};
export type AcpOption = {
    optionId: string;
    name: string;
    kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
};
export type AcpPermission = {
    sessionId: string;
    toolCall: Fields & {
        toolCallId: string;
    };
    options: AcpOption[];
};
export type AcpDecision = {
    outcome: {
        outcome: "selected";
        optionId: string;
    } | {
        outcome: "cancelled";
    };
};
export interface AcpMethods {
    initialize: [AcpInitialize, AcpAgent];
    "session/new": [AcpNew, {
        sessionId: string;
    } & Fields];
    "session/load": [AcpLoad, Fields];
    "session/fork": [AcpFork, {
        sessionId: string;
    } & Fields];
    "session/set_model": [AcpSetModel, Fields];
    "session/set_config_option": [AcpSetConfigOption, Fields];
    "session/prompt": [AcpPrompt, AcpStop];
    "session/request_permission": [AcpPermission, AcpDecision];
}
export interface AcpNotifications {
    "session/cancel": {
        sessionId: string;
    };
    "session/update": AcpUpdate;
}
export declare function cancelled(): AcpDecision;
export declare function decision(request: AcpPermission, value: unknown): AcpDecision;
type Handler = (method: string, params: Fields, notification: boolean) => Promise<unknown>;
export declare class AcpPeer {
    #private;
    constructor(send: (message: JsonRpcMessage) => Promise<void>, handler: Handler);
    receive(input: unknown): Promise<{
        jsonrpc: "2.0";
        id: JsonRpcId | null;
        error: {
            code: number;
            message: string;
        };
    } | {
        jsonrpc: "2.0";
        id: JsonRpcId;
        result: {};
    } | undefined>;
    request<K extends keyof AcpMethods>(method: K, params: AcpMethods[K][0], signal?: AbortSignal): Promise<AcpMethods[K][1]>;
    notify<K extends keyof AcpNotifications>(method: K, params: AcpNotifications[K]): Promise<void>;
    close(error?: Error): void;
}
export {};
//# sourceMappingURL=protocol.d.ts.map