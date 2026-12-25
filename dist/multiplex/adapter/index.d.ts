import { type Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, type Storage, type Tx } from "@earendil-works/pi-durable";
import { type RegisterSeatInput, type SeatFaultRecord } from "pi-multiplex";
import type { Sql } from "postgres";
import { type ActorRegistry } from "../../core/actors/registry.ts";
export type MuxOptions = {
    id: string;
    storage: Storage;
    sql?: Sql;
};
export declare function seatId(id: string): string;
export declare function actorIdOf(key: string): string;
export declare function openMultiplex(harness: Harness, actors: ActorRegistry, rootId: ConversationId, rootActor: string, ctx: Context, options?: MuxOptions): Promise<{
    id: string;
    source: Map<string, Storage> | Storage | undefined;
    lineage: Readonly<{
        sessionId: string;
        parentSessionId?: string | undefined;
        forkSeq?: number | undefined;
        ancestry: {
            sessionId: string;
            maxSeq: number;
        }[];
        disposition: "discarded" | "live" | "promoted" | "rehearsal";
        label?: string | undefined;
        baseCheckpointSessionId?: string | undefined;
        createdAt: number;
    }>;
    bind: (tx: Tx, callCtx: Context) => Promise<void>;
    register: (input: RegisterSeatInput, context: Context) => Promise<{
        id: string;
        name: string;
        kind: "external" | "human" | "pi_agent";
        conversationId?: number | undefined;
        toolAllowlist?: Readonly<Record<string, "deferred" | "off" | "on"> | undefined>;
        lastFault?: Readonly<{
            seatId: string;
            code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
            message: string;
            retryable: boolean;
            at: number;
        } | undefined>;
        status: "faulted" | "idle" | "parked" | "running";
        capabilities: string[];
    }>;
    fault: (input: SeatFaultRecord, context: Context) => Promise<number>;
    retrySeat: (key: string, context: Context) => Promise<{
        id: string;
        name: string;
        kind: "external" | "human" | "pi_agent";
        conversationId?: number | undefined;
        toolAllowlist?: Record<string, "deferred" | "off" | "on"> | undefined;
        lastFault?: {
            seatId: string;
            code: "auth_expired" | "cancelled" | "execution_error" | "process_exited" | "quota_exceeded" | "transport_lost";
            message: string;
            retryable: boolean;
            at: number;
        } | undefined;
        status: "faulted" | "idle" | "parked" | "running";
        capabilities: string[];
    }>;
    summary: (context: Context) => Promise<{
        seats: number;
        channels: number;
        activeBarriers: number;
        lockedArtifacts: number;
        disposition: "discarded" | "live" | "promoted" | "rehearsal";
        parentSessionId?: string | undefined;
        label?: string | undefined;
        coordinationSummary: string[];
    }>;
    turns: {
        park: (tx: Tx, channelId: string, turn: import("pi-multiplex").SeatTurnPark) => Promise<void>;
        finish: (tx: Tx, target?: string, channel?: string, value?: string | null) => Promise<void>;
    };
    actors: {
        ensure: (actor: import("../../index.ts").Actor, ctx: Context) => Promise<import("@earendil-works/pi-durable").Conversation>;
        ensureRoot: (actor: import("../../index.ts").Actor, ctx: Context) => Promise<string>;
        find: (id: string, ctx: Context) => Promise<import("@earendil-works/pi-durable").Conversation | undefined>;
        standing(tx: Tx, actorId: string): Promise<ConversationId>;
        stretch(actorId: string, ctx: Context): Promise<import("@earendil-works/pi-durable").EntryRecord>;
        fork(parent: import("@earendil-works/pi-durable").Conversation, at: import("@earendil-works/pi-durable").EntryId, ctx: Context, actor?: import("../../index.ts").Actor, rebind?: boolean): Promise<import("@earendil-works/pi-durable").Conversation>;
    };
    discard(context: Context): Promise<"discarded" | "live" | "promoted" | "rehearsal">;
}>;
export type Multiplex = Awaited<ReturnType<typeof openMultiplex>>;
//# sourceMappingURL=index.d.ts.map