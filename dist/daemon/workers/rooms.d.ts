import type { Implementation, Self } from "@earendil-works/chord";
import type { RoomContract } from "rp-harness/contracts";
import { type CoreSession } from "../../core/index.ts";
export declare function followMultiplex({ harness, mux }: CoreSession, self: Self): import("@earendil-works/chord").Watchable<{
    seats: number;
    channels: number;
    activeBarriers: number;
    lockedArtifacts: number;
    disposition: "discarded" | "live" | "promoted" | "rehearsal";
    parentSessionId?: string | undefined;
    label?: string | undefined;
    coordinationSummary: string[];
}>;
export declare function createRoom({ harness, rooms, rootActorId }: CoreSession, id: string, self: Self): Implementation<typeof RoomContract>;
//# sourceMappingURL=rooms.d.ts.map