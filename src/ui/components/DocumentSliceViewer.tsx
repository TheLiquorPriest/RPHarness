// CONTRACT-SPEC §§8.9, 9.3. Browser-pure <= 64 KiB UTF-8/UTF-16-safe paged document slice viewer
// reading directly from CatalogContract.readDocumentSlice with zero SessionWorker spawns.
import { useEffect, useState } from "preact/hooks";
import type { ReadDocumentSliceResult, RphCatalogClient } from "rp-harness/client";

const MAX_SLICE_BYTES = 65_536;

export interface DocumentSliceViewerProps {
  catalog: RphCatalogClient;
  sessionId: string;
  documentId: number;
  seq?: number;
  title?: string;
  maxBytes?: number;
}

export function DocumentSliceViewer({
  catalog,
  sessionId,
  documentId,
  seq,
  title = "Document (Paged View)",
  maxBytes = MAX_SLICE_BYTES,
}: DocumentSliceViewerProps) {
  const pageBytes = Math.min(Math.max(1, Math.floor(maxBytes)), MAX_SLICE_BYTES);
  const [offsets, setOffsets] = useState<number[]>([0]);
  const [slice, setSlice] = useState<ReadDocumentSliceResult | null>(null);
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
    }).then(
      res => {
        if (!active) return;
        setSlice(res);
        setLoading(false);
      },
      err => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Could not load document slice.");
        setLoading(false);
      },
    );
    return () => { active = false; };
  }, [catalog, sessionId, documentId, seq, currentOffset, pageBytes, attempt]);

  const endByte = slice ? (slice.nextByteOffset ?? slice.totalBytes) : currentOffset;

  return <section class="doc-slice-viewer" data-rph="document-slice-viewer" aria-label={title}>
    <header class="doc-slice-head">
      <strong>{title}</strong>
      <small>
        {slice
          ? `Bytes ${slice.byteOffset.toLocaleString()}–${endByte.toLocaleString()} of ${slice.totalBytes.toLocaleString()} (Rev ${slice.seq})`
          : loading ? "Loading slice…" : "Unavailable"}
      </small>
    </header>
    {error && <p role="alert">
      {error}{" "}
      <button type="button" onClick={() => setAttempt(n => n + 1)}>Retry</button>
    </p>}
    {!error && !loading && !slice && <p class="subtle">Document slice not found.</p>}
    {slice && <pre class="doc-slice-body">{slice.sliceText}</pre>}
    <footer class="actions doc-slice-nav">
      <button type="button" disabled={loading || offsets.length <= 1}
        onClick={() => setOffsets(prev => prev.length > 1 ? prev.slice(0, -1) : prev)}>
        ← Previous {Math.round(pageBytes / 1024)} KiB
      </button>
      <button type="button" disabled={loading || !slice || slice.nextByteOffset === null}
        onClick={() => {
          if (slice?.nextByteOffset != null) setOffsets(prev => [...prev, slice.nextByteOffset!]);
        }}>
        Next {Math.round(pageBytes / 1024)} KiB →
      </button>
    </footer>
  </section>;
}
