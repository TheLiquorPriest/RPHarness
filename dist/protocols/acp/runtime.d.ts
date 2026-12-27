import { type AssistantMessageEventStream, type Context, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { type ConversationId, type Harness, type Registry, type TaskId } from "@earendil-works/pi-durable";
import type { JsonSchema } from "@earendil-works/pi-schema";
import type { HostModelResolved, Log } from "../../contracts/host-types.ts";
import { type AcpBridgeOptions } from "../acp-client/bridge.ts";
import { type AcpSeatFault } from "../acp-driver/driver.ts";
import { type OwnerGate } from "../mcp-client/gate.ts";
import { AcpPromptSemaphore } from "./semaphore.ts";
export type AcpSessionState = {
    acpConnectionId?: string;
    acpSessionId?: string;
    ownerConversationId?: ConversationId;
};
export declare const AcpSessionDoc: import("@earendil-works/pi-durable").RewindableConversationDocToken<AcpSessionState>;
export interface AcpActorRuntimeOptions {
    registry: Registry;
    harness: Harness;
    gate: OwnerGate | ((connectionId: string) => OwnerGate);
    rootDir?: string;
    maxConcurrentAcpPrompts?: number;
    semaphore?: AcpPromptSemaphore;
    drainMs?: number;
    transport?: "http" | "uds";
    log?: Log;
    onFault?(fault: AcpSeatFault): void | Promise<void>;
    onApproval?: AcpBridgeOptions["onApproval"];
    onSettled?: AcpBridgeOptions["onSettled"];
    onStreamEvent?: AcpBridgeOptions["onStreamEvent"];
}
export interface AcpStreamTurnOptions {
    conversationId: ConversationId;
    parentTaskId: TaskId;
    resolved: HostModelResolved;
    context: Context;
    thinkingLevel?: ModelThinkingLevel;
    callIndex?: number;
    signal?: AbortSignal;
    structuredOutputSchema?: JsonSchema;
    onStructuredOutput?(value: unknown): void;
    onStreamEvent?: AcpBridgeOptions["onStreamEvent"];
}
export declare class AcpActorRuntime {
    #private;
    constructor(options: AcpActorRuntimeOptions);
    streamTurn(input: AcpStreamTurnOptions): AssistantMessageEventStream;
    hotSwapConversation(id: ConversationId, modelId: string, effort?: ModelThinkingLevel): Promise<boolean>;
    cancelConversation(id: ConversationId): Promise<void>;
    closeConversation(id: ConversationId): Promise<void>;
    close(): Promise<void>;
}
//# sourceMappingURL=runtime.d.ts.map