import type { McpPipe, McpPipeHandlers } from "@earendil-works/pi-mcp";
import type { AcpConfig } from "./client.ts";
export declare class AcpJail {
    #private;
    private constructor();
    static open(root: string): Promise<AcpJail>;
    static path(jail: AcpJail): string;
    close(): Promise<void>;
}
export interface AcpProcess extends McpPipe {
    pid?: number;
    reap(): Promise<void>;
    trackSocket(socket: string): void;
}
export declare function openAcpProcess(config: AcpConfig, handlers: McpPipeHandlers, grace: number, lost: (error: Error) => void, jail?: AcpJail): AcpProcess;
//# sourceMappingURL=process.d.ts.map