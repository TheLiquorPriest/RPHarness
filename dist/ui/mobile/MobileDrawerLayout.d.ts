import type { ComponentChildren } from "preact";
import type { ContextInventory, RphCatalogClient, RphChatMode } from "rp-harness/client";
import { type ChatProps } from "../hooks/useClient.ts";
export type Panel = "sessions" | "inspector";
export declare function MobileDrawerLayout({ panel, mode, close, children }: {
    panel: Panel;
    mode: RphChatMode;
    close(): void;
    children: ComponentChildren;
}): import("preact").JSX.Element;
export declare function SessionToggle({ open }: {
    open(): void;
}): import("preact").JSX.Element;
export declare function count(value?: number, compact?: boolean): string;
export declare function ContextMeter({ inventory, open, compact }: {
    inventory: ContextInventory;
    open(): void;
    compact?: boolean;
}): import("preact").JSX.Element;
export declare function ContextDrawer({ session, client, mode, speakerName, compact, open, catalog }: ChatProps & {
    compact?: boolean;
    open?(): void;
    catalog?: RphCatalogClient;
}): import("preact").JSX.Element;
//# sourceMappingURL=MobileDrawerLayout.d.ts.map