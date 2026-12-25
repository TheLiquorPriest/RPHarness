import type { ContextInventory, HoldsDoc, MultiplexSummary, RphCatalogClient, RphSessionClient, RoomSummary, SessionSnapshot, WaitGraphDoc } from "rp-harness/client";
export type View = NonNullable<Awaited<ReturnType<RphCatalogClient["readMultiplexView"]>>>;
export type Seat = View["seats"][number];
export type Channel = View["visibleChannels"][number];
export type Artifact = View["artifacts"][number];
export declare const seatKinds: {
    pi_agent: string;
    human: string;
    external: string;
};
export declare const channelKinds: {
    public: string;
    private: string;
    backstage: string;
    ruling: string;
};
export declare function defaultSeat(session: SessionSnapshot): string;
export declare function seatName(seat?: Seat): string;
export declare function channelName(room: Pick<Channel, "id" | "archetype" | "metadata">): string;
export declare function roomSummary(channel: Channel): RoomSummary;
export declare function messageText(message: View["messages"][number]): string;
export declare function stageMessages(view: View): {
    key: string;
    name: string;
    kind: "external" | "human" | "pi_agent" | undefined;
    channel: {
        id: string;
        archetype: "backstage" | "private" | "public" | "ruling";
        members: string[];
        metadata?: Record<string, import("pi-multiplex").JsonValue> | undefined;
        capabilitiesRequired: string[];
        headMsgSeq: number;
        createdAt: number;
    };
    text: string;
    timestamp: string;
}[];
export declare function artifactSegments(a: Artifact): string[];
export declare function artifactInfo(a: Artifact): string;
export declare function seatHealth(view: View): {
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
    capabilities: string[];
    status: "faulted" | "idle" | "parked" | "running";
}[];
export declare function seatStatus(seat: Seat): string;
export declare function coordination(view: View, live?: {
    holds?: HoldsDoc;
    waitGraph?: WaitGraphDoc;
    actors?: SessionSnapshot["actors"];
}): string[];
type Zone = {
    zone: 0 | 1 | 2 | 3;
    name: string;
    cached?: boolean;
    prefixHash?: string;
};
export declare function cacheStatus(inventory: ContextInventory & {
    zones?: readonly Zone[];
}): string[];
export declare function lineage(summary?: MultiplexSummary & {
    parentSessionId?: string;
}): {
    disposition: "discarded" | "live" | "promoted" | "rehearsal";
    parent: string | undefined;
    label: string;
    pillLabel: string;
};
export declare function forkRehearsal(catalog: RphCatalogClient, client: RphSessionClient, title: string): Promise<string>;
export declare function promote(catalog: RphCatalogClient, parent: string, fromSessionId: string, artifacts: View["artifacts"]): Promise<void>;
export declare function retrySeat(catalog: RphCatalogClient, client: RphSessionClient & {
    retrySeat?(args: {
        seatId: string;
    }): Promise<unknown>;
}, seatId: string): Promise<boolean | {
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
    capabilities: string[];
    status: "faulted" | "idle" | "parked" | "running";
}>;
export {};
//# sourceMappingURL=multiplex.d.ts.map