// PLAN §§4, 2.1.1.10 (W4). Narrow modal drawers and human-labeled Context window
// inventory with plain-English controls (Drop from memory, Restore, Start fresh window).
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { ContextInventory, ContextWindowItem, RphSessionClient } from "rp-harness/client";
import { useModal, useAction, type ChatProps } from "../hooks/useClient.ts";
import { humanizeToolName } from "../components/entry-helpers.ts";

export type Panel = "sessions" | "inspector";

export function MobileDrawerLayout({ panel, close, children }: {
  panel: Panel; close(): void; children: ComponentChildren;
}) {
  const title = panel === "sessions" ? "Sessions" : "Inspector";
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
    aria-label={"Context window, " + count(tokens) + " / " + count(capacity) + " tokens"}>
    <span class="ring" style={{ "--used": (capacity && tokens ? Math.min(100, tokens / capacity * 100) : 0) + "%" }} />
    {count(tokens, compact)} / {count(capacity, compact)}
  </button>;
}

function itemBadge(item: ContextWindowItem): { label: string; tone: string } {
  if (item.tool) return { label: `Tool · ${humanizeToolName(item.tool)}`, tone: "tool" };
  if (item.role === "user" || item.kind === "pi.user") return { label: "You", tone: "user" };
  if (item.role === "assistant" || item.kind === "pi.assistant") return { label: "Assistant", tone: "assistant" };
  if (item.kind === "pi.compaction") return { label: "Summary", tone: "summary" };
  if (item.kind === "rph.room.speech") return { label: "Room speech", tone: "speech" };
  if (item.role === "toolResult" || item.kind === "pi.tool-result") return { label: "Tool result", tone: "tool" };
  return { label: item.kind ? item.kind.replace(/^(pi|rph)\./, "").replaceAll("-", " ") : "Entry", tone: "event" };
}

function InventoryItem({ client, item, disabled }: {
  client: RphSessionClient; item: ContextWindowItem; disabled: boolean;
}) {
  const { run, busy, error } = useAction();
  const badge = itemBadge(item);
  const dropped = Boolean(item.omitted);
  return <li class={dropped ? "omitted" : ""} data-rph="context-item">
    <div class="inv-head">
      <span class={"inv-badge " + badge.tone}>{badge.label}</span>
      <span class="inv-tokens">{count(item.tokens)} tokens</span>
      {dropped && <small class="inv-dropped">Dropped</small>}
      {item.attachment && <small data-fidelity={item.attachment}>{item.attachment.replaceAll("_", " ")}</small>}
    </div>
    {item.preview && <p class="inv-preview" title={`Entry #${item.entryId}`}>{item.preview}</p>}
    <div class="inv-foot">
      <small class="inv-id">Entry #{item.entryId}</small>
      <button disabled={disabled || busy}
        title={dropped
          ? "Include this entry in the model's active prompt window again."
          : "Removes this entry from the model's active prompt window without deleting it from your history."}
        onClick={() => run(() => client.windowOp({
          action: dropped ? "bring_back" : "let_go", entryIds: [item.entryId],
        }))}>{dropped ? "Restore" : "Drop from memory"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </li>;
}

export function ContextDrawer({ session, client }: ChatProps) {
  const { tokens, capacity, items } = session.contextInventory;
  const { run, busy, error } = useAction();
  const [confirmFresh, setConfirmFresh] = useState(false);
  const disabled = busy || session.status !== "live";
  return <section class="inventory" data-rph="context">
    <div class="section-title">Context window</div>
    <div class="usage"><strong>{count(tokens)}</strong> / {count(capacity)} tokens</div>
    <progress aria-label="Context used" max={capacity || 1} value={capacity && tokens != null ? tokens : undefined} />
    {tokens == null && <small>Only part of this window is available.</small>}
    <p class="subtle inv-hint">Compact summarizes older turns to free space; dropping entries never deletes your history.</p>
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
    <div class="section-title">Entries in window <span>{items.length}</span></div>
    <ul>{items.map(item => <InventoryItem key={item.entryId} {...{ item, client, disabled }} />)}</ul>
    {!items.length && <p class="subtle">No entries in context</p>}
  </section>;
}
