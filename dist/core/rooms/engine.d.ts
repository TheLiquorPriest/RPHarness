import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, type TaskId, type ToolExecutionApi, type ToolPark, type Tx } from "@earendil-works/pi-durable";
import { MuxWaitSignal, type CreateChannelOptions, type DrainStageOptions, type MuxDeliveryMode } from "pi-multiplex";
export { filterMessagesByLease, MuxLeaseDocFamily } from "./leases.ts";
import { type Multiplex } from "../../multiplex/adapter/index.ts";
import type { RoomListenArgs, RoomListenResult, RoomMessage, RoomSummary } from "rp-harness/contracts";
import type { GuidanceResolver } from "../../guidance/index.ts";
import { type Attachment, type AttachmentLimits, type EvidenceItem } from "../../context/index.ts";
import { type ActorRegistry } from "../actors/registry.ts";
export declare function reconcileRoomDeliveries(tx: Tx, finished?: readonly TaskId[]): Promise<void>;
export declare function notifyQuiescence(tx: Tx): Promise<void>;
export declare const Rooms: import("@earendil-works/pi-durable").SessionDocToken<{
    byId: Record<string, RoomSummary>;
}>;
export declare const RoomInbox: import("@earendil-works/pi-durable").SessionDocFamilyToken<{
    received: number;
}, null>;
export { MuxWaitSignal as RoomSpeechSignal };
type Delivery = {
    partitionKey?: string;
    recipient: ConversationId;
    recipientSeatId?: string;
    runEpochId?: string;
    message: RoomMessage;
    content: string;
    evidence: EvidenceItem[];
    wake: boolean;
    urgent: boolean;
};
type Phase = {
    phase: "deliver";
    recipient?: ConversationId;
};
export declare const RoomDelivery: import("@earendil-works/pi-durable").Task<Delivery, Phase, null, object>;
export declare function visibleRoom(room: RoomSummary, actor: string): boolean;
export declare function emptyRoom(id: string): RoomSummary;
export type Say = {
    to: string | string[];
    room?: string;
    text: string;
    attach?: Attachment[];
    wake?: boolean;
    urgent?: boolean;
    delivery?: MuxDeliveryMode;
    stage?: string;
};
export type Listen = RoomListenArgs;
export declare function createRoomEngine(harness: Harness, actors: ActorRegistry, mux: Multiplex, guidance: GuidanceResolver, limits?: AttachmentLimits): {
    addMember: (id: string, actorId: string, ctx: Context, options?: {
        partitionKey?: string;
    }) => Promise<boolean>;
    create: (input: CreateChannelOptions, ctx: Context) => Promise<{
        id: string;
        archetype: "backstage" | "private" | "public" | "ruling";
        members: string[];
        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
        capabilitiesRequired: string[];
        headMsgSeq: number;
        createdAt: number;
    }>;
    initialize: (ctx: Context) => Promise<void>;
    view: (id: string, actor: string, ctx: Context) => Promise<RoomSummary>;
    messages: (id: string, actor: string, ctx: Context, before?: number, limit?: number) => Promise<RoomMessage[]>;
    say: (actorId: string, speech: Say, ctx: Context) => Promise<RoomMessage>;
    listen: (args: RoomListenArgs, api: ToolExecutionApi, ctx: Context) => Promise<ToolPark | RoomListenResult | undefined>;
    drain: ({ runEpochId, ...input }: DrainStageOptions & {
        runEpochId?: string;
    }, ctx: Context) => Promise<{
        channelId: string;
        fromSeatId: string;
        toSeatIds?: string[] | undefined;
        delivery: "passive" | "staged" | "steer" | "wake";
        stage?: string | undefined;
        payload: string | number | boolean | import("pi-multiplex").JsonValue[] | {
            [key: string]: import("pi-multiplex").JsonValue;
        } | null;
        tags?: string[] | undefined;
        seq: number;
        createdAt: number;
    }[]>;
    removeMember: (id: string, actor: string, ctx: Context) => Promise<boolean>;
    updatePart: (id: string, actor: string, part: string, text: string, revision: number, ctx: Context) => Promise<boolean>;
    partAt(id: string, actor: string, part: string, revision: number, ctx: Context): Promise<string | undefined>;
};
export type RoomEngine = ReturnType<typeof createRoomEngine>;
//# sourceMappingURL=engine.d.ts.map