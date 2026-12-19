import { type Compression, type Link, type Principal } from "@earendil-works/chord";
import { type CatalogClient } from "./catalog/index.ts";
export { createCatalogClient, type CatalogClient, type ConnectionStatus } from "./catalog/index.ts";
export * from "rp-harness/contracts";
export { lifetime, openRoomClient, openSessionClient, type RoomClient, type SessionClient } from "./session/index.ts";
export { createReadPlaneSessionClient, type ReadPlaneSessionClient } from "./read-plane/index.ts";
export { createTranscriptHandle } from "./transcript/index.ts";
export type { ConversationView, EntryRecord, TaskGraph, TranscriptItem, TranscriptView } from "@earendil-works/pi-durable";
export type { Link } from "@earendil-works/chord";
export interface RphConnectOptions {
    url?: string;
    openLink?: () => Link | Promise<Link>;
    subprotocols?: string | string[];
    webSocket?: typeof WebSocket;
    compression?: Compression;
    principal?: Principal;
    reconnect?: boolean;
    signal?: AbortSignal;
    onError?: (err: unknown) => void;
}
export declare function connectRphDaemon(options: RphConnectOptions): Promise<CatalogClient>;
export declare const createRphClient: typeof connectRphDaemon;
//# sourceMappingURL=index.d.ts.map