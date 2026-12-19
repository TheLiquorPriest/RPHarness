import type { Readable, Writable } from "node:stream";
import { type JsonRpcId } from "@earendil-works/pi-mcp";
export type Fields = Record<string, unknown>;
export declare function object(value: unknown): value is Fields;
export declare function invalid(): never;
export declare function failure(id: JsonRpcId | null, error: unknown): {
    jsonrpc: "2.0";
    id: JsonRpcId | null;
    error: {
        code: number;
        message: string;
    };
};
export interface RpcStreams {
    input: Readable;
    output: Writable;
}
export declare function ndjson(streams: RpcStreams | undefined, receive: (message: unknown) => Promise<unknown>, onClose: () => void): {
    send: (value: unknown) => Promise<void>;
    close: () => void;
    done: Promise<void>;
};
//# sourceMappingURL=rpc.d.ts.map