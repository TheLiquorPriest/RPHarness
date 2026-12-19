import { type Context } from "@earendil-works/chord/context";
import { type ConversationView, type EntryLoader, type TranscriptView } from "@earendil-works/pi-durable";
export declare function createTranscriptHandle(load: EntryLoader, initial: ConversationView, options?: {
    pageSize?: number;
}, context?: Context): {
    getSnapshot: () => TranscriptView;
    subscribe(listener: () => void): () => boolean;
    merge(view: ConversationView): TranscriptView;
    loadEarlier: () => Promise<TranscriptView>;
    fillGap: (gap: {
        readonly kind: "gap";
        readonly after: import("@earendil-works/pi-durable").EntryId;
        readonly upTo: import("@earendil-works/pi-durable").EntryId;
    }) => Promise<TranscriptView>;
};
//# sourceMappingURL=index.d.ts.map