import type { McpPipe, McpPipeHandlers } from "@earendil-works/pi-mcp";
import type { AcpConfig } from "./client.ts";
export interface AcpProcess extends McpPipe {
    pid?: number;
    reap(): Promise<void>;
}
export declare function openAcpProcess(config: AcpConfig, handlers: McpPipeHandlers, grace: number, lost: (error: Error) => void, paths?: {
    jail: string;
    socket: string;
}): AcpProcess;
//# sourceMappingURL=process.d.ts.map