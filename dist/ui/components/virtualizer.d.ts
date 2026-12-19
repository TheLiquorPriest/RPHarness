import type { EntryRecord, TranscriptItem } from "rp-harness/client";
export declare class HeightCache {
    private tree;
    private origin;
    readonly estimate: number;
    constructor(estimate?: number);
    private sum;
    offset(index: number): number;
    measure(index: number, height: number): number;
    prepend(count: number): void;
    indexAt(top: number, count: number): number;
}
export declare function computeVisibleRange(count: number, scrollTop: number, viewport: number, cache: HeightCache, overscan?: number): {
    start: number;
    end: number;
    before: number;
    after: number;
};
export declare function isPinned(scrollTop: number, height: number, viewport: number): boolean;
export declare function itemKey(item: TranscriptItem): string | import("@earendil-works/pi-durable").EntryId;
export declare function findEntry(items: readonly TranscriptItem[], id: number): number;
export declare function classifyEntry(entry: EntryRecord): "assistant" | "compaction" | "event" | "reset" | "speech" | "tool" | "user";
//# sourceMappingURL=virtualizer.d.ts.map