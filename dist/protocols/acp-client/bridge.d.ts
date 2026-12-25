import { type Conversation, type Harness, type Registry } from "@earendil-works/pi-durable";
import type { PendingApproval } from "../../contracts/index.ts";
import type { AcpCallbacks } from "./client.ts";
import type { AcpProvenance } from "../acp-driver/driver.ts";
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
    progressMs?: number;
}
export declare class AcpPiBridge implements AcpCallbacks {
    #private;
    constructor(options: AcpBridgeOptions);
    onUpdate(event: AcpUpdate, replay?: boolean): Promise<void>;
    onEnd(sessionId: string, stop?: AcpStop, provenance?: AcpProvenance): Promise<void>;
    requestPermission(request: AcpPermission, signal: AbortSignal): Promise<AcpDecision>;
}
export {};
//# sourceMappingURL=bridge.d.ts.map