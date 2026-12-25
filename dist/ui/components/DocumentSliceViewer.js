import { jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
// CONTRACT-SPEC §§8.9, 9.3. Browser-pure <= 64 KiB UTF-8/UTF-16-safe paged document slice viewer
// reading directly from CatalogContract.readDocumentSlice with zero SessionWorker spawns.
import { useEffect, useState } from "preact/hooks";
const MAX_SLICE_BYTES = 65_536;
export function DocumentSliceViewer({ catalog, sessionId, documentId, seq, title = "Document (Paged View)", maxBytes = MAX_SLICE_BYTES, }) {
    const pageBytes = Math.min(Math.max(1, Math.floor(maxBytes)), MAX_SLICE_BYTES);
    const [offsets, setOffsets] = useState([0]);
    const [slice, setSlice] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const currentOffset = offsets[offsets.length - 1] ?? 0;
    useEffect(() => {
        setOffsets([0]);
    }, [sessionId, documentId, seq, pageBytes]);
    useEffect(() => {
        let active = true;
        setLoading(true);
        setError("");
        void catalog.readDocumentSlice({
            id: sessionId,
            documentId,
            ...(seq !== undefined ? { seq } : {}),
            byteOffset: currentOffset,
            maxBytes: pageBytes,
        }).then(res => {
            if (!active)
                return;
            setSlice(res);
            setLoading(false);
        }, err => {
            if (!active)
                return;
            setError(err instanceof Error ? err.message : "Could not load document slice.");
            setLoading(false);
        });
        return () => { active = false; };
    }, [catalog, sessionId, documentId, seq, currentOffset, pageBytes, attempt]);
    const endByte = slice ? (slice.nextByteOffset ?? slice.totalBytes) : currentOffset;
    return _jsxs("section", { class: "doc-slice-viewer", "data-rph": "document-slice-viewer", "aria-label": title, children: [_jsxs("header", { class: "doc-slice-head", children: [_jsx("strong", { children: title }), _jsx("small", { children: slice
                            ? `Bytes ${slice.byteOffset.toLocaleString()}–${endByte.toLocaleString()} of ${slice.totalBytes.toLocaleString()} (Rev ${slice.seq})`
                            : loading ? "Loading slice…" : "Unavailable" })] }), error && _jsxs("p", { role: "alert", children: [error, " ", _jsx("button", { type: "button", onClick: () => setAttempt(n => n + 1), children: "Retry" })] }), !error && !loading && !slice && _jsx("p", { class: "subtle", children: "Document slice not found." }), slice && _jsx("pre", { class: "doc-slice-body", children: slice.sliceText }), _jsxs("footer", { class: "actions doc-slice-nav", children: [_jsxs("button", { type: "button", disabled: loading || offsets.length <= 1, onClick: () => setOffsets(prev => prev.length > 1 ? prev.slice(0, -1) : prev), children: ["\u2190 Previous ", Math.round(pageBytes / 1024), " KiB"] }), _jsxs("button", { type: "button", disabled: loading || !slice || slice.nextByteOffset === null, onClick: () => {
                            if (slice?.nextByteOffset != null)
                                setOffsets(prev => [...prev, slice.nextByteOffset]);
                        }, children: ["Next ", Math.round(pageBytes / 1024), " KiB \u2192"] })] })] });
}
//# sourceMappingURL=DocumentSliceViewer.js.map