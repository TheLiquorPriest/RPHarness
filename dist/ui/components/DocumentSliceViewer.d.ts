import type { RphCatalogClient } from "rp-harness/client";
export interface DocumentSliceViewerProps {
    catalog: RphCatalogClient;
    sessionId: string;
    documentId: number;
    seq?: number;
    title?: string;
    maxBytes?: number;
}
export declare function DocumentSliceViewer({ catalog, sessionId, documentId, seq, title, maxBytes, }: DocumentSliceViewerProps): import("preact").JSX.Element;
//# sourceMappingURL=DocumentSliceViewer.d.ts.map