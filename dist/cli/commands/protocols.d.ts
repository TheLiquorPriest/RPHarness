import { type CatalogClient } from "rp-harness/client";
import { type RpcStreams } from "../../protocols/index.ts";
export declare function serveMcp(endpoint: string, streams: RpcStreams, signal: AbortSignal): Promise<number>;
export declare function serveAcp(catalog: CatalogClient, streams: RpcStreams, signal: AbortSignal): Promise<number>;
//# sourceMappingURL=protocols.d.ts.map