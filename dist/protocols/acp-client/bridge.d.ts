import type { AssistantMessage, AssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type Conversation, type Harness, type Registry } from "@earendil-works/pi-durable";
import type { PendingApproval, RphActorStreamEvent } from "../../contracts/index.ts";
import type { AcpCallbacks } from "./client.ts";
import type { AcpProvenance } from "../acp-driver/driver.ts";
import type { AcpPromptPermit } from "../acp/semaphore.ts";
import { type AcpDecision, type AcpPermission, type AcpStop, type AcpUpdate } from "./protocol.ts";
type Approval = {
    key: string;
    digest: string;
    callId: string;
    revision: number;
};
export declare const AcpApprovalExtension: {
    name: string;
    tasks: import("@earendil-works/pi-durable").Task<Approval, {
        phase: "permission";
    }, boolean, object>[];
};
export interface AcpBridgeOptions {
    registry: Registry;
    harness: Harness;
    conversation: Conversation;
    sessionId: string;
    agent: string;
    onApproval(pending: PendingApproval): void | Promise<void>;
    onSettled?(pending: PendingApproval): void;
    yieldPermit?: AcpPromptPermit["suspend"];
    progressMs?: number;
    callIndex?: number;
    onStreamEvent?: (event: Omit<RphActorStreamEvent, "eventSeq">) => void;
    stream?: AssistantMessageEventStream;
    parentTaskId?: import("@earendil-works/pi-durable").TaskId;
    message?: ReturnType<typeof acpMessage>;
}
export declare function acpMessage(agent: string, provider?: string): {
    role: "assistant";
    api: "acp";
    provider: string;
    model: string;
    responseId: `${string}-${string}-${string}-${string}-${string}`;
    timestamp: number;
    stopReason: AssistantMessage["stopReason"];
    content: ({
        type: "text";
        text: string;
    } | {
        type: "thinking";
        thinking: string;
    })[];
    usage: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        totalTokens: number;
        cost: {
            input: number;
            output: number;
            cacheRead: number;
            cacheWrite: number;
            total: number;
        };
    };
};
export declare class AcpPiBridge implements AcpCallbacks {
    #private;
    constructor(options: AcpBridgeOptions);
    onUpdate(event: AcpUpdate, replay?: boolean): Promise<void>;
    onEnd(sessionId: string, stop?: AcpStop, provenance?: AcpProvenance): Promise<void>;
    requestPermission(request: AcpPermission, signal: AbortSignal): Promise<AcpDecision>;
}
export {};
//# sourceMappingURL=bridge.d.ts.map