import { type ConversationId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { type SeatTurnPark } from "pi-multiplex";
type Input = {
    key: string;
    seatId: string;
    answer?: {
        taskId: TaskId;
        value: string | null;
    };
};
type State = {
    phase: "start" | "receive";
};
export declare const seatTurnKind = "rph.seat.turn";
export declare const SeatTurnTask: import("@earendil-works/pi-durable").Task<Input, State, null, object>;
export declare function seatTurns(sessionId: string, conversationId: ConversationId): {
    park: (tx: Tx, channelId: string, turn: SeatTurnPark) => Promise<void>;
    finish: (tx: Tx, target?: string, channel?: string, value?: string | null) => Promise<void>;
};
export {};
//# sourceMappingURL=turns.d.ts.map