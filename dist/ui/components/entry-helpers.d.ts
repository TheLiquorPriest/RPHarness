import type { AgentState, EntryRecord, LiveState } from "@earendil-works/pi-durable";
import { formatShortDate, isRawMachineTitle, type ActorSummary, type ContextWindowItem, type Effort, type EntryProvenance, type HostModelInfo, type SessionSummary } from "rp-harness/contracts";
export { formatShortDate, isRawMachineTitle as isRawTitle };
export declare function cleanDisplayName(name?: string | null): string | undefined;
export declare function resolveActorDisplayName(actorId: string | undefined, actors: readonly ActorSummary[], fallback?: string): string;
export declare function formatTimestamp(ms?: number): string;
export declare function humanSessionTitle(row?: SessionSummary, opts?: {
    includeDate?: boolean;
}): string;
export declare function capitalizeEffort(effort?: string): string;
export declare function extractThinking(entry: EntryRecord): string;
export declare function extractLiveThinking(live: LiveState): string;
export declare function findModelInfo(models: readonly HostModelInfo[] | undefined, provider?: string, modelId?: string): HostModelInfo | undefined;
export declare function humanConnection(value?: string): string | undefined;
export declare function effortOptions(info?: HostModelInfo, current?: Effort): {
    active: Effort | undefined;
    levels: readonly Effort[];
    next: Effort | undefined;
};
export declare function formatConnectionLabel(models: readonly HostModelInfo[] | undefined, provider?: string, modelId?: string, explicitConnection?: string): string;
export declare function resolveAssistantMeta(args: {
    entry: EntryRecord;
    provenance?: EntryProvenance;
    viewDocs?: Record<string, unknown>;
    agent: AgentState;
    actors: readonly ActorSummary[];
    conversationId: number;
    speakerName?: string;
    models?: readonly HostModelInfo[];
}): {
    speaker: string;
    metaLine: string;
    clock: string;
};
export declare function contextBadge(item: ContextWindowItem, activeSpeakerName: string): {
    label: string;
    tone: string;
};
export declare function humanizeToolName(name: string): string;
export declare function summarizeToolStep(args: {
    name: string;
    arguments?: Record<string, unknown>;
    resultEntry?: EntryRecord;
    isLiveRunning?: boolean;
}): {
    title: string;
    status: string;
    isError: boolean;
    isInterrupted: boolean;
    resultText: string;
};
export declare function shouldShowContinue(live: LiveState, entries: readonly EntryRecord[]): boolean;
//# sourceMappingURL=entry-helpers.d.ts.map