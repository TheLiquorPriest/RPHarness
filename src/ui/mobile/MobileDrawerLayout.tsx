// PLAN §§4, 2.1.1.10 (W4). Narrow modal drawers and human-labeled Context window
// inventory with plain-English controls (Drop from memory, Restore, Start fresh window).
import type { ComponentChildren } from "preact";
import { useRef, useState } from "preact/hooks";
import type { ContextInventory, ContextWindowItem, RphCatalogClient, RphChatMode, RphSessionClient } from "rp-harness/client";
import { useModal, useAction, type ChatProps } from "../hooks/useClient.ts";
import { cacheStatus } from "../components/multiplex.ts";
import { cleanDisplayName, contextBadge } from "../components/entry-helpers.ts";
import { DocumentSliceViewer } from "../components/DocumentSliceViewer.tsx";

export type Panel = "sessions" | "inspector";

export function MobileDrawerLayout({ panel, mode, close, children }: {
  panel: Panel; mode: RphChatMode; close(): void; children: ComponentChildren;
}) {
  const title = panel === "inspector" ? "Inspector" : mode === "studio" ? "Studio" : "Sessions";
  return <dialog ref={useModal()} class={"drawer " + panel} aria-label={title} data-rph={panel}
    onCancel={close} onClick={e => {
      if (e.target === e.currentTarget) close();
    }}>
    <div>
      <header><strong>{title}</strong><button class="icon" aria-label={"Close " + title} onClick={close}>×</button></header>
      {children}
    </div>
  </dialog>;
}

export function SessionToggle({ open }: { open(): void }) {
  return <button class="icon" aria-label="Sessions" onClick={open}>
    <svg width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 20 20">
      <path d="M2 5h16M2 10h12M2 15h16" />
    </svg>
  </button>;
}

const condensed = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function count(value?: number, compact = false) {
  return value == null ? "—" : compact ? condensed.format(value) : value.toLocaleString();
}

export function ContextMeter({ inventory, open, compact }: {
  inventory: ContextInventory; open(): void; compact?: boolean;
}) {
  const { tokens, capacity } = inventory;
  return <button class="meter" data-rph="context-meter" onClick={open}
    aria-label={"Context window, " + count(tokens) + (capacity ? " / " + count(capacity) : "") + " tokens"}>
    <span class="ring" style={{ "--used": (capacity && tokens ? Math.min(100, tokens / capacity * 100) : 0) + "%" }} />
    {count(tokens, compact)}{capacity ? " / " + count(capacity, compact) : " tokens"}
  </button>;
}

function InventoryItem({ client, item, disabled, activeSpeakerName, housekeepingCheckpoint }: {
  client: RphSessionClient; item: ContextWindowItem; disabled: boolean; activeSpeakerName: string; housekeepingCheckpoint: boolean;
}) {
  const { run, busy, error } = useAction();
  const badge = contextBadge(item, activeSpeakerName);
  const dropped = Boolean(item.omitted);
  return <li class={dropped ? "omitted" : ""} data-rph="context-item">
    <div class="inv-head">
      <span class={"inv-badge " + badge.tone}>{badge.label}</span>
      <span class="inv-tokens">{count(item.tokens)} tokens</span>
      {dropped && <small class="inv-dropped">Dropped</small>}
      {item.attachment && <small data-fidelity={item.attachment}>{item.attachment.replaceAll("_", " ")}</small>}
    </div>
    {cleanDisplayName(item.preview) && <p class="inv-preview">{item.preview}</p>}
    <div class="inv-foot">
      <button disabled={disabled || busy}
        title={dropped
          ? "Include this entry in the model's active prompt window again."
          : "Removes this entry from the model's active prompt window without deleting it from your history."}
        onClick={() => run(() => client.windowOp({
          action: dropped ? "bring_back" : "let_go", entryIds: [item.entryId],
          ...(housekeepingCheckpoint ? { housekeepingCheckpoint: true } : {}),
        }))}>{dropped ? "Restore" : "Drop from memory"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </li>;
}

type DocumentTarget = { documentId: number; seq?: number };

// The catalog reads a known document. Resolve links locally and bind the
// request to this session, never fetch an address supplied by the reader.
function documentTarget(input: string, sessionId: string): DocumentTarget | undefined {
  const positive = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
  if (positive(input)) return { documentId: Number(input) };
  if (!URL.canParse(input, location.href)) return;
  const url = new URL(input, location.href);
  const parts = url.pathname.match(/\/api\/v2\/sessions\/([^/]+)\/documents\/(\d+)\/slice\/?$/);
  if (url.origin !== location.origin || !parts || !positive(parts[2])) return;
  try {
    if (decodeURIComponent(parts[1]) !== sessionId) return;
  } catch (error) {
    if (error instanceof URIError) return;
    throw error;
  }
  const revisions = url.searchParams.getAll("seq");
  if (revisions.length > 1 || (revisions.length && !positive(revisions[0]))) return;
  return { documentId: Number(parts[2]), ...(revisions.length && { seq: Number(revisions[0]) }) };
}

function DocumentPreview({ catalog, sessionId }: { catalog: RphCatalogClient; sessionId: string }) {
  const [target, select] = useState<DocumentTarget>();
  const [invalid, warn] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return <section class="doc-preview">
    <form onSubmit={e => {
      e.preventDefault();
      const next = documentTarget(input.current!.value.trim(), sessionId);
      warn(!next);
      if (next) select(next);
    }}>
      <label>Session document
        <input ref={input} placeholder="Document link or number" required aria-invalid={invalid}
          onInput={() => warn(false)} />
      </label>
      <button type="submit">Open</button>
    </form>
    {invalid && <p role="alert">Enter a document link or number for this session.</p>}
    {target && <DocumentSliceViewer catalog={catalog} sessionId={sessionId} {...target}
      title={`Document ${target.documentId}`} onClose={() => {
        select(undefined);
        input.current?.focus();
      }} />}
  </section>;
}

export function ContextDrawer({ session, client, mode, speakerName, compact, open, catalog }:
  ChatProps & { compact?: boolean; open?(): void; catalog?: RphCatalogClient }) {
  const { tokens, capacity, items } = session.contextInventory;
  const zones = cacheStatus(session.contextInventory);
  const [limit, setLimit] = useState(40);
  const [checkpoint, setCheckpoint] = useState(false);
  const { run, busy, error } = useAction();
  const [confirmFresh, setConfirmFresh] = useState(false);
  const disabled = busy || session.status !== "live";
  const activeActor = session.actors.find(a => a.conversationId === session.view.conversation.id);
  const activeSpeakerName = mode === "assistant"
    ? "Assistant"
    : (cleanDisplayName(speakerName) ?? cleanDisplayName(activeActor?.name) ?? "Assistant");
  return <section class="inventory" data-rph="context">
    <div class="section-title">Context window</div>
    <div class="usage"><strong>{count(tokens)}</strong>{capacity ? " / " + count(capacity) : ""} tokens</div>
    {capacity && tokens != null && <progress aria-label="Context used" max={capacity} value={tokens} />}
    {!!zones.length && <section class="cache-zones"><strong>Prompt cache</strong>
      {zones.map((label, i) => <small key={i}>{label}</small>)}
    </section>}
    {tokens == null && <small>Only part of this window is available.</small>}
    {compact ? <button class="inspect-context" onClick={open}>Review {items.length} {items.length === 1 ? "entry" : "entries"} →</button> : <>
      <p class="subtle inv-hint">Compact older turns to free space. Dropping entries keeps them in your history.</p>
      <div class="actions">
        <button disabled={disabled}
          title="Summarize older turns in this window to reduce prompt size."
          onClick={() => run(() => client.compact({}))}>Compact now</button>
        {!confirmFresh ? <button disabled={disabled}
          title="Start a fresh prompt window while keeping your earlier messages in history."
          onClick={() => setConfirmFresh(true)}>Start fresh window</button>
          : <span class="confirm-fresh">
              <button class="primary" disabled={disabled} onClick={() => run(
                () => client.windowOp({ action: "handoff" }),
                () => setConfirmFresh(false),
              )}>Confirm fresh window</button>
              <button disabled={disabled} onClick={() => setConfirmFresh(false)}>Cancel</button>
            </span>}
      </div>
      {error && <p role="alert">{error}</p>}
      <label class="subtle checkpoint-toggle"><input type="checkbox" checked={checkpoint}
        onChange={e => setCheckpoint(e.currentTarget.checked)} /> Save edits as housekeeping checkpoint</label>
      {catalog && <DocumentPreview key={session.id} catalog={catalog} sessionId={session.id} />}
      <div class="section-title">Entries in window <span>{items.length}</span></div>
      <ul>{items.slice(0, limit).map(item => <InventoryItem key={item.entryId} {...{ item, client, disabled, activeSpeakerName, housekeepingCheckpoint: checkpoint }} />)}</ul>
      {items.length > limit && <button onClick={() => setLimit(limit + 40)}>Show more entries</button>}
      {!items.length && <p class="subtle">No entries in context</p>}
    </>}
  </section>;
}
