import type { EntryProvenance, ReadConversationResult, RphCatalogClient, RphSessionClient, SessionTranscript } from "rp-harness/contracts";
export type ReadPlaneSessionClient = RphSessionClient & {
    readonly isReadOnly: boolean;
    readonly provenance: Record<string, EntryProvenance>;
    refreshRead(): Promise<ReadConversationResult | null>;
    ensureLive(): Promise<RphSessionClient>;
};
type OpenTarget = (transcript: SessionTranscript) => Promise<RphSessionClient>;
export declare function createReadPlaneSessionClient(catalog: RphCatalogClient, sessionId: string): Promise<ReadPlaneSessionClient>;
export declare function createReadPlaneSessionClient(catalog: RphCatalogClient, initial: ReadConversationResult, openTarget?: OpenTarget): ReadPlaneSessionClient;
export {};
//# sourceMappingURL=index.d.ts.map