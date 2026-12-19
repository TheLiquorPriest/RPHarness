import type { RequestListener } from "node:http";
import type { Principal } from "@earendil-works/chord";
import type { HttpRoute } from "@earendil-works/chord/http";
import { type RpcStreams } from "../rpc.ts";
import { type McpDispatcher } from "./protocol.ts";
export declare function createMcpStdioServer(dispatcher: McpDispatcher, streams?: RpcStreams): {
    send: (value: unknown) => Promise<void>;
    close: () => void;
    done: Promise<void>;
};
export type McpHttpAuth = (request: Request) => string | undefined | Promise<string | undefined>;
export declare function createMcpHttpHandler(dispatcher: McpDispatcher, auth?: McpHttpAuth, idleMs?: number): ((request: Request, principal?: string) => Promise<Response>) & {
    node: RequestListener;
    chord: (identity: (principal: Principal) => string) => {
        "POST /mcp": HttpRoute;
        "GET /mcp": HttpRoute;
        "DELETE /mcp": HttpRoute;
    };
    close(): void;
};
//# sourceMappingURL=transports.d.ts.map