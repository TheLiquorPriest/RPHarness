import type { RphCatalogClient } from "rp-harness/client";
export interface DocumentSliceViewerProps {
    catalog: RphCatalogClient;
    sessionId: string;
    documentId: number;
    seq?: number;
    title?: string;
    maxBytes?: number;
    onClose?(): void;
}
export declare function DocumentSliceViewer(props: DocumentSliceViewerProps): import("preact").JSX.Element;
//# sourceMappingURL=DocumentSliceViewer.d.ts.map