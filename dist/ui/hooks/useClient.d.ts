import type { ComponentChildren } from "preact";
import type { CatalogClient, EntryProvenance, HostModelInfo, ReadConversationResult, RphCatalogClient, RphChatMode, RphSessionClient, RphUiSlots, SessionSnapshot } from "rp-harness/client";
import { type ReadPlaneSessionClient } from "../../client/read-plane/index.ts";
export type ChatProps = {
    multiplex?: import("../components/multiplex.ts").View;
    client: RphSessionClient;
    session: SessionSnapshot;
    slots?: RphUiSlots<ComponentChildren>;
    mode?: RphChatMode;
    speakerName?: string;
    models?: readonly HostModelInfo[];
    provenance?: Record<string, EntryProvenance>;
};
type Store<T> = {
    getSnapshot(): T;
    subscribe(listener: () => void): () => void;
};
export declare function useSnapshot<T>(store: Store<T>): T;
export declare function useSessionSnapshot(client: RphSessionClient): SessionSnapshot;
export declare function useTranscript(client: RphSessionClient): import("@earendil-works/pi-durable").TranscriptView;
export declare function useCatalogSnapshot<T extends CatalogClient | RphCatalogClient>(catalog: T): ReturnType<T["getSnapshot"]>;
export declare function useConversationRead(catalog: RphCatalogClient | undefined, sessionId: string | undefined, conversationId?: number): {
    client: ReadPlaneSessionClient | undefined;
    read: ReadConversationResult | undefined;
    loading: boolean;
    error: string;
};
export declare function useMediaQuery(query: string): boolean;
export declare function useChildSession(parent: RphSessionClient, conversationId?: number): {
    parent: RphSessionClient;
    id: number;
    value?: RphSessionClient;
    error?: string;
} | undefined;
export declare function useAction(): {
    run: (action: () => Promise<unknown>, success?: () => void) => Promise<void>;
    busy: boolean;
    error: string;
};
export declare function useModal(): import("preact").RefObject<HTMLDialogElement | null>;
export {};
//# sourceMappingURL=useClient.d.ts.map