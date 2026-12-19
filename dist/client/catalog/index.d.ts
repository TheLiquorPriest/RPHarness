import type { Host } from "@earendil-works/chord";
import { type RphCatalogClient, type SessionSnapshot, type SessionTranscript } from "rp-harness/contracts";
import { lifetime, type SessionClient } from "../session/index.ts";
export type ConnectionStatus = SessionSnapshot["status"];
export interface CatalogClient extends RphCatalogClient {
    getSnapshot(): ReturnType<RphCatalogClient["getSnapshot"]> & {
        status: ConnectionStatus;
    };
    openSession(id: string, transcript?: SessionTranscript): Promise<SessionClient>;
}
export declare function createCatalogClient(host: Host): Promise<CatalogClient>;
export declare function catalog(host: Host, scope: ReturnType<typeof lifetime>, close: () => Promise<void>, attached?: (refresh: () => void) => void, statusOfLink?: (status: ConnectionStatus) => "connecting" | "disconnected" | "failed" | "live"): Promise<CatalogClient>;
//# sourceMappingURL=index.d.ts.map