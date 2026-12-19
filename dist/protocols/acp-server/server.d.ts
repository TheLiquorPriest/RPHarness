import { type Fields, type RpcStreams } from "../rpc.ts";
import { type AcpDecision, type AcpInitialize, type AcpLoad, type AcpNew, type AcpPermission, type AcpPrompt, type AcpStop, type AcpUpdate } from "../acp-client/protocol.ts";
export interface AcpRun {
    signal: AbortSignal;
    update(value: AcpUpdate["update"]): Promise<void>;
    requestPermission(request: Omit<AcpPermission, "sessionId">): Promise<AcpDecision>;
}
export interface AcpServerBackend {
    initialize?(request: AcpInitialize): Promise<Fields>;
    newSession(request: AcpNew): Promise<{
        sessionId: string;
    } & Fields>;
    loadSession(request: AcpLoad, run: AcpRun): Promise<Fields>;
    prompt(request: AcpPrompt, run: AcpRun): Promise<AcpStop>;
    cancel?(sessionId: string): Promise<void>;
}
export declare function createAcpServer(backend: AcpServerBackend, streams?: RpcStreams): {
    send: (value: unknown) => Promise<void>;
    close: () => void;
    done: Promise<void>;
};
//# sourceMappingURL=server.d.ts.map