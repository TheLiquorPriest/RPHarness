import type { McpDispatcher } from "../mcp-server/protocol.ts";
export declare class SeatMcp {
    #private;
    readonly jail: string;
    private constructor();
    rebind(dispatcher: McpDispatcher): void;
    toolsChanged(): void;
    get httpUrl(): string | undefined;
    get socket(): string;
    static openHttp(jail: string, seatId: string, dispatcher: McpDispatcher): Promise<SeatMcp>;
    static open(runDir: string, jail: string, seatId: string, dispatcher: McpDispatcher): Promise<SeatMcp>;
    useRelay(): Promise<void>;
    static httpBinding(seat: SeatMcp): {
        jail: string;
        url: string;
        server: {
            type: "http";
            name: string;
            url: string;
            headers: {
                name: string;
                value: string;
            }[];
        };
    };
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
export { createRegistrySeatDispatcher, type RegistrySeatOptions } from "./registry.ts";
//# sourceMappingURL=seat-mcp.d.ts.map