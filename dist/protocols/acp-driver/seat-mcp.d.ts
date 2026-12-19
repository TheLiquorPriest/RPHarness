import type { McpDispatcher } from "../mcp-server/protocol.ts";
export declare class SeatMcp {
    #private;
    readonly jail: string;
    private constructor();
    get socket(): string;
    static open(runDir: string, jail: string, seatId: string, dispatcher: McpDispatcher): Promise<SeatMcp>;
    static binding(seat: SeatMcp): {
        jail: string;
        socket: string;
        server: {
            name: string;
            command: string;
            args: string[];
            env: {
                name: string;
                value: string;
            }[];
        };
    };
    close(): Promise<void>;
}
//# sourceMappingURL=seat-mcp.d.ts.map