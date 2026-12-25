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
  onClose?(): void;
}

const missing = "This document or revision is no longer available.";
function errorText(error: unknown) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (code === "document_missing" || message.includes("document_missing")) return missing;
  if (code === "invalid_query" || message.includes("invalid_query"))
    return "This page couldn’t be opened. Check the document link and try again.";
  return "Couldn’t load this page. Check your connection and try again.";
}

export function DocumentSliceViewer(props: DocumentSliceViewerProps) {
  const { sessionId, documentId, seq, maxBytes = MAX_SLICE_BYTES } = props;
  const pageBytes = Number.isFinite(maxBytes) ? Math.min(Math.max(1, Math.floor(maxBytes)), MAX_SLICE_BYTES) : MAX_SLICE_BYTES;
  const key = `${sessionId}:${documentId}:${seq ?? "head"}:${pageBytes}`;
  // Remount before effects run. A new document never inherits a prior
  // document's offset, pinned revision, body or in-flight request.
  return <DocumentPages key={key} {...props} pageBytes={pageBytes} />;
}

function DocumentPages({ catalog, sessionId, documentId, seq, pageBytes, title = "Document preview", onClose }:
  DocumentSliceViewerProps & { pageBytes: number }) {
  const [page, request] = useState({ offsets: [0], pinnedSeq: seq });
  const [response, receive] = useState<{
    page: typeof page; catalog: RphCatalogClient; slice?: ReadDocumentSliceResult; error?: string;
  }>();
  const current = response?.page === page && response.catalog === catalog ? response : undefined;
  const { slice, error } = current ?? {};
  const { offsets, pinnedSeq } = page;
  const size = pageBytes < 1024 ? pageBytes + " B" : (pageBytes / 1024).toLocaleString(undefined, {
    maximumFractionDigits: 2,
  }) + " KiB";

  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const result = await catalog.readDocumentSlice({
          id: sessionId, documentId, ...(pinnedSeq !== undefined && { seq: pinnedSeq }),
          byteOffset: offsets.at(-1)!, maxBytes: pageBytes,
        });
        if (active) receive({ page, catalog, ...(result ? { slice: result } : { error: missing }) });
      } catch (cause) {
        if (active) receive({ page, catalog, error: errorText(cause) });
      }
    }
    void read();
    return () => { active = false; };
  }, [catalog, sessionId, documentId, pageBytes, page]);

  const end = slice?.nextByteOffset ?? slice?.totalBytes;
  return <section class="doc-slice-viewer" data-rph="document-slice-viewer" aria-label={title}>
    <header class="doc-slice-head">
      <div>
        <strong>{title}</strong>
        <small role="status">{slice
          ? `Page ${offsets.length} · Revision ${slice.seq}`
          : error ? "Page unavailable" : "Loading page…"}</small>
        {slice && <small>{slice.totalBytes === 0 ? "Empty document"
          : `Bytes ${(slice.byteOffset + 1).toLocaleString()}–${end?.toLocaleString()} of ${slice.totalBytes.toLocaleString()}`}</small>}
      </div>
      {onClose && <button type="button" onClick={onClose} aria-label="Close document">Close</button>}
    </header>
    {error && <p role="alert">
      {error}{" "}
      <button type="button" onClick={() => request({ ...page })}>Retry</button>
    </p>}
    {slice && <pre key={slice.byteOffset} class="doc-slice-body" tabIndex={0}>{slice.sliceText}</pre>}
    <footer class="actions doc-slice-nav">
      <button type="button" disabled={!current || offsets.length <= 1}
        onClick={() => request({ offsets: offsets.slice(0, -1), pinnedSeq })}>
        ← Previous {size}
      </button>
      <button type="button" disabled={slice?.nextByteOffset == null}
        onClick={() => {
          if (slice?.nextByteOffset != null) {
            request({ offsets: [...offsets, slice.nextByteOffset], pinnedSeq: pinnedSeq ?? slice.seq });
          }
        }}>
        Next {size} →
      </button>
    </footer>
  </section>;
}
