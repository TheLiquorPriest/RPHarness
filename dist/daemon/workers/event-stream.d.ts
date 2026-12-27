import { type ConversationId, type Harness } from "@earendil-works/pi-durable";
import type { ReadEventsInput, ReadEventsResult, SessionStreamEvent, RphActorStreamEvent, ReadActorEventsInput, ReadActorEventsResult } from "rp-harness/contracts";
import { Cell } from "./supervisor.ts";
export declare function safeUtf16Chunk(pendingHighSurrogate: string, nextChunk: string): {
    emit: string;
    carry: string;
};
type EventInput = Omit<SessionStreamEvent, "eventSeq" | "sourceSeq" | "at"> & {
    at?: number;
};
type WithoutSeq<T> = T extends unknown ? Omit<T, "eventSeq"> : never;
type ActorInput = WithoutSeq<RphActorStreamEvent>;
export declare function createSessionEventStream(harness: Harness, rootId: ConversationId, options?: {
    ringCapacity?: number;
}): {
    headEventSeq: Cell<number>;
    emit: ({ at, ...event }: EventInput, actor?: ActorInput) => SessionStreamEvent;
    emitActorEvent: (input: Omit<RphActorStreamEvent, "eventSeq"> | ActorInput, callId?: string) => void;
    readEvents: (input: ReadEventsInput) => ReadEventsResult;
    readActorEvents: ({ afterEventSeq, conversationId, limit }: ReadActorEventsInput) => ReadActorEventsResult;
    close: () => void;
    ready: Promise<void>;
};
export {};
//# sourceMappingURL=event-stream.d.ts.map