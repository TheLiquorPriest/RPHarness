import { type AcpCallbacks, type AcpConfig } from "../acp-client/client.ts";
import { type AcpContent, type AcpStop } from "../acp-client/protocol.ts";
import type { OwnerGate } from "../mcp-client/gate.ts";
import type { McpDispatcher } from "../mcp-server/protocol.ts";
export type AcpSeatFault = {
    readonly seatId: string;
    readonly code: "auth_expired" | "quota_exceeded" | "process_exited" | "transport_lost" | "cancelled" | "execution_error";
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
    signal?: AbortSignal;
    reapGraceMs?: number;
}
export declare class AcpSeatDriver {
    #private;
    private constructor();
    static mountSeat(input: AcpSeatOptions): Promise<AcpSeatDriver>;
    get sessionId(): string;
    get pid(): number | undefined;
    prompt(prompt: AcpContent[], signal?: AbortSignal): Promise<AcpStop & {
        readonly provenance: AcpProvenance;
    }>;
    close(): Promise<void>;
    dispose(): Promise<void>;
}
//# sourceMappingURL=driver.d.ts.map