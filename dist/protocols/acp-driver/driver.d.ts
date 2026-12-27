import { type AcpCallbacks, type AcpConfig } from "../acp-client/client.ts";
import { type AcpContent, type AcpStop } from "../acp-client/protocol.ts";
import type { OwnerGate } from "../mcp-client/gate.ts";
import type { McpDispatcher } from "../mcp-server/protocol.ts";
import { type Fields } from "../rpc.ts";
export type AcpSeatFault = {
    readonly seatId: string;
    readonly code: "auth_expired" | "quota_exceeded" | "process_exited" | "transport_lost" | "cancelled" | "schema_invalid" | "policy_refusal" | "invalid_effort" | "execution_error";
    readonly message: string;
    readonly retryable: boolean;
    readonly at: number;
};
export type AcpProvenance = {
    readonly provider: string;
    readonly model?: string;
    readonly effort?: string;
    readonly timestamp: number;
};
export interface AcpSeatOptions {
    seatId: string;
    config: AcpConfig;
    gate: OwnerGate;
    runDir: string;
    dispatcher: McpDispatcher;
    onFault(fault: AcpSeatFault): void | Promise<void>;
    callbacks?: AcpCallbacks;
    sessionId?: string;
    forkFrom?: string;
    recoverMissingSession?: boolean;
    transport?: "http" | "uds";
    drainMs?: number;
    signal?: AbortSignal;
    reapGraceMs?: number;
}
export declare function faultCode(error: unknown): AcpSeatFault["code"];
export declare class AcpSeatDriver {
    #private;
    private constructor();
    static mountSeat(input: AcpSeatOptions): Promise<AcpSeatDriver>;
    get sessionId(): string;
    get attachment(): "fork" | "load" | "new";
    get sessionInfo(): Fields;
    get agentCapabilities(): import("../index.ts").AcpAgentCapabilities | undefined;
    get closed(): boolean;
    get pid(): number | undefined;
    reattach(dispatcher: McpDispatcher, sessionId?: string, forkFrom?: string): Promise<void>;
    forkSession(sessionId?: string): Promise<{
        sessionId: string;
    } & Fields>;
    setModel(modelId: string): Promise<Fields>;
    setConfigOption(configId: string, value: string): Promise<Fields>;
    toolsChanged(): void;
    cancel(): Promise<void>;
    prompt(prompt: AcpContent[], signal?: AbortSignal): Promise<AcpStop & {
        readonly provenance: AcpProvenance;
    }>;
    close(): Promise<void>;
    dispose(): Promise<void>;
}
//# sourceMappingURL=driver.d.ts.map