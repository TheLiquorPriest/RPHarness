// PLAN §4. The narrow host keeps its writing surface mounted under native
// modal drawers. Modal focus and Escape work in the standalone and embedded kit.
import type { ComponentChildren } from "preact";
import type { ContextInventory, ContextWindowItem, RphSessionClient } from "rp-harness/client";
import { useModal, useAction, type ChatProps } from "../hooks/useClient.ts";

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

function InventoryItem({ client, item, disabled }: {
  client: RphSessionClient; item: ContextWindowItem; disabled: boolean;
}) {
  const { run, busy, error } = useAction();
  return <li class={item.omitted ? "omitted" : ""}>
    <div><b>#{item.entryId}</b> <span>{count(item.tokens)} tokens</span>
      {item.omitted && <small>Omitted</small>}
      {item.attachment && <small data-fidelity={item.attachment}>{item.attachment.replaceAll("_", " ")}</small>}
    </div>
    <button disabled={disabled || busy} onClick={() => run(() => client.windowOp({
      action: item.omitted ? "bring_back" : "let_go", entryIds: [item.entryId],
    }))}>{item.omitted ? "Bring back" : "Let go"}</button>
    {error && <p role="alert">{error}</p>}
  </li>;
}

export function ContextDrawer({ session, client }: ChatProps) {
  const { tokens, capacity, items } = session.contextInventory;
  const { run, busy, error } = useAction();
  const disabled = busy || session.status !== "live";
  return <section class="inventory" data-rph="context">
    <div class="section-title">Context window</div>
    <div class="usage"><strong>{count(tokens)}</strong> / {count(capacity)} tokens</div>
    <progress aria-label="Context used" max={capacity || 1} value={capacity ? tokens : undefined} />
    {tokens == null && <small>Only part of this window is available.</small>}
    <div class="actions">
      <button disabled={disabled} onClick={() => run(() => client.compact({}))}>Compact now</button>
      <button disabled={disabled} onClick={() => run(() => client.windowOp({ action: "handoff" }))}>Handoff reset</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div class="section-title">Entries <span>{items.length}</span></div>
    <ul>{items.map(item => <InventoryItem key={item.entryId} {...{ item, client, disabled }} />)}</ul>
    {!items.length && <p class="subtle">No entries in context</p>}
  </section>;
}
