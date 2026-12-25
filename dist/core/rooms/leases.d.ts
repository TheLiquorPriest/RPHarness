import type { Context } from "@earendil-works/chord/context";
import type { Tx } from "@earendil-works/pi-durable";
import { type MuxMessageDoc } from "pi-multiplex";
import type { MuxLeaseDoc, RoomMessage } from "rp-harness/contracts";
import type { Multiplex } from "../../multiplex/adapter/index.ts";
export declare const MuxLeaseDocFamily: import("pi-multiplex").MuxFamily<MuxLeaseDoc>;
export declare function partitionTags(lease: MuxLeaseDoc): {
    tags?: undefined;
} | {
    tags: string[];
};
export declare function partitionOf(message: MuxMessageDoc): string | undefined;
export declare function inLease(seq: number, partitionKey: string | undefined, lease?: MuxLeaseDoc): boolean;
export declare function canReadMessage(message: MuxMessageDoc, lease?: MuxLeaseDoc): boolean;
export declare function filterMessagesByLease(messages: readonly RoomMessage[], lease?: MuxLeaseDoc, partitionKey?: string): RoomMessage[];
export declare function leaseOf(tx: Tx, channelId: string, seatId: string, mux?: Multiplex, ctx?: Context, joining?: boolean): Promise<{
    channelId: string;
    seatId: string;
    partitionKey?: string;
    intervals: {
        joinedAtSeq: number;
        partedAtSeq?: number;
    }[];
    active: boolean;
    updatedAt: number;
}>;
export declare function changeLease(tx: Tx, lease: MuxLeaseDoc, head: number, join: boolean, partitionKey?: string): Promise<void>;
export declare function peersInPartition(tx: Tx, channelId: string, seat: string, candidates: readonly string[], mux?: Multiplex, ctx?: Context): Promise<{
    lease: {
        channelId: string;
        seatId: string;
        partitionKey?: string;
        intervals: {
            joinedAtSeq: number;
            partedAtSeq?: number;
        }[];
        active: boolean;
        updatedAt: number;
    };
    peers: string[];
}>;
//# sourceMappingURL=leases.d.ts.map