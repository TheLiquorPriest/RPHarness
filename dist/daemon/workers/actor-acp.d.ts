import { type ModelThinkingLevel } from "@earendil-works/pi-ai";
import { type ConversationId } from "@earendil-works/pi-durable";
import { type RphModels } from "../../models/index.ts";
import { type AcpActorRuntimeOptions } from "../../protocols/acp/index.ts";
import type { createSessionEventStream } from "./event-stream.ts";
import type { AcpStreamHandler, HostModelBridge } from "./host-bridge.ts";
import type { Start } from "./supervisor.ts";
type Seat = {
    id: string;
    thinkingLevel?: ModelThinkingLevel;
};
export declare function createAcpGenerationExtension(models: RphModels, seat?: (signal: AbortSignal) => Seat | undefined): import("@earendil-works/pi-durable").Extension<import("@earendil-works/pi-durable").ToolRegistration>;
type Options = Pick<AcpActorRuntimeOptions, "registry" | "harness" | "log" | "onFault" | "onApproval" | "onSettled"> & {
    start: Pick<Start, "id" | "dataDir">;
    models: RphModels;
    hostModels?: HostModelBridge;
    eventStream: Pick<ReturnType<typeof createSessionEventStream>, "emitActorEvent">;
};
export interface SessionAcpBridge {
    streamAcp: AcpStreamHandler;
    cancelConversations(ids: Iterable<ConversationId>): Promise<void>;
    closeConversation(id: ConversationId): Promise<void>;
    close(): Promise<void>;
}
export declare function createSessionAcpBridge(options: Options): SessionAcpBridge;
export {};
//# sourceMappingURL=actor-acp.d.ts.map