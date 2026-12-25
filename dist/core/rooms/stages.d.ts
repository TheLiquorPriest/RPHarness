import type { Context } from "@earendil-works/chord/context";
import type { Tx } from "@earendil-works/pi-durable";
import { type DrainStageOptions, type MuxSeatsDoc } from "pi-multiplex";
import { type Multiplex } from "../../multiplex/adapter/index.ts";
export declare function drainLeasedStage(tx: Tx, mux: Multiplex, input: DrainStageOptions, seats: MuxSeatsDoc["seats"], ctx: Context): Promise<{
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
//# sourceMappingURL=stages.d.ts.map