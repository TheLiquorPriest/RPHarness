import type { AcpProvenance } from "../acp-driver/driver.ts";
import { SeatMcp } from "../acp-driver/seat-mcp.ts";
import { OwnerGate } from "../mcp-client/gate.ts";
import { type Fields } from "../rpc.ts";
import { type AcpAgent, type AcpDecision, type AcpInitialize, type AcpLoad, type AcpNew, type AcpPermission, type AcpPrompt, type AcpStop, type AcpUpdate } from "./protocol.ts";
export * from "../acp-driver/index.ts";
export type AcpConfig = {
    name: string;
    transport: "acp";
    command: string;
    cwd?: string;
    args?: string[];
    env?: Record<string, string>;
    maxMessageBytes?: number;
    mcpServers?: Fields[];
};
export declare function createAgyAcpConfig(options?: {
    binaryPath?: string;
    cwd?: string;
    extraArgs?: string[];
}): AcpConfig;
export interface AcpCallbacks {
    onUpdate?(event: AcpUpdate, replay: boolean): void | Promise<void>;
    requestPermission?(request: AcpPermission, signal: AbortSignal): Promise<AcpDecision>;
    onEnd?(sessionId: string, stop?: AcpStop, provenance?: AcpProvenance): void | Promise<void>;
    onClose?(error?: Error): void;
}
export declare class AcpClient {
    #private;
    constructor(config: AcpConfig, gate: OwnerGate, callbacks?: AcpCallbacks, options?: {
        seat?: SeatMcp;
        reapGraceMs?: number;
    });
    get pid(): number | undefined;
    initialize(params?: AcpInitialize): Promise<AcpAgent>;
    newSession(input?: AcpNew): Promise<{
        sessionId: string;
    } & Fields>;
    loadSession(input: AcpLoad): Promise<Fields>;
    prompt(input: AcpPrompt): Promise<AcpStop>;
    cancel(sessionId: string): Promise<void>;
    close(error?: Error): Promise<void>;
}
//# sourceMappingURL=client.d.ts.map