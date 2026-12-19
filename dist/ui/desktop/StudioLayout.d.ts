import type { CatalogClient, ConnectionStatus } from "rp-harness/client";
import { type ChatProps } from "../hooks/useClient.ts";
import { humanSessionTitle } from "../components/entry-helpers.ts";
export type Library = {
    catalog: CatalogClient;
    current?: string;
    parents?: Map<string, string>;
    select(id: string): void;
};
export declare const sessionTitle: typeof humanSessionTitle;
export declare function Status({ status }: {
    status: ConnectionStatus;
}): import("preact").JSX.Element | null;
export declare function NewSession({ library }: {
    library: Library;
}): import("preact").JSX.Element;
export declare function Catalog({ library, activeSessionId, hidePreviews }: {
    library: Library;
    activeSessionId?: string;
    hidePreviews?: boolean;
}): import("preact").JSX.Element;
type Props = ChatProps & {
    library?: Library;
    title: string;
    rootId: number;
    switchActor(id: number): void;
    drafts: Map<string, string>;
};
export declare function StudioLayout(props: Props): import("preact").JSX.Element;
export {};
//# sourceMappingURL=StudioLayout.d.ts.map