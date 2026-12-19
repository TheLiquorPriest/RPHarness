import type { LiveState, UsageState } from "@earendil-works/pi-durable";
import type { EntryRecord, SessionSnapshot } from "rp-harness/client";
export declare function liveState(snapshot: SessionSnapshot): LiveState;
export declare function usageState(snapshot: SessionSnapshot): UsageState | undefined;
export declare function liveText(live: LiveState): string;
export declare function liveThinking(live: LiveState): string | undefined;
export declare function entryText(entry: EntryRecord): string;
export declare function entryThinking(entry: EntryRecord): string;
//# sourceMappingURL=view.d.ts.map