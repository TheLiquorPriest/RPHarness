import { type ConversationId, type Harness } from "@earendil-works/pi-durable";
import type { ReadEventsInput, ReadEventsResult, SessionStreamEvent } from "rp-harness/contracts";
import { Cell } from "./supervisor.ts";
export declare function safeUtf16Chunk(pendingHighSurrogate: string, nextChunk: string): {
    emit: string;
    carry: string;
};
type EventInput = Omit<SessionStreamEvent, "eventSeq" | "sourceSeq" | "at"> & {
    at?: number;
    reuseSourceSeq?: boolean;
};
export declare function createSessionEventStream(harness: Harness, rootId: ConversationId, options?: {
    ringCapacity?: number;
}): {
    headEventSeq: Cell<number>;
    emit: ({ at, reuseSourceSeq, ...event }: EventInput) => SessionStreamEvent;
    readEvents: (input: ReadEventsInput) => ReadEventsResult;
    close: () => void;
    ready: Promise<void>;
};
export {};
//# sourceMappingURL=event-stream.d.ts.map