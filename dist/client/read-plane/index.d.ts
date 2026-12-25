import type { CurateWindowDirectInput, CurateWindowDirectResult, EntryProvenance, ReadConversationResult, RphCatalogClient, RphSessionClient, SessionTranscript } from "rp-harness/contracts";
type SessionInput<T> = Omit<T, "id"> & {
    id?: string;
};
type CatalogInput<K extends "readConversation" | "readRooms" | "readContextInventory" | "readDocumentSlice"> = SessionInput<Parameters<RphCatalogClient[K]>[0]>;
export type ReadPlaneSessionClient = RphSessionClient & {
    readConversation(input?: CatalogInput<"readConversation">): Promise<ReadConversationResult | null>;
    readRooms(input?: CatalogInput<"readRooms">): ReturnType<RphCatalogClient["readRooms"]>;
    readContextInventory(input?: CatalogInput<"readContextInventory">): ReturnType<RphCatalogClient["readContextInventory"]>;
    curateWindowDirect(input: SessionInput<CurateWindowDirectInput>): Promise<CurateWindowDirectResult>;
    readDocumentSlice(input: CatalogInput<"readDocumentSlice">): ReturnType<RphCatalogClient["readDocumentSlice"]>;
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