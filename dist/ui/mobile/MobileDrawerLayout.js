import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
import { useState } from "preact/hooks";
import { useModal, useAction } from "../hooks/useClient.js";
import { cacheStatus } from "../components/multiplex.js";
import { cleanDisplayName, contextBadge } from "../components/entry-helpers.js";
export function MobileDrawerLayout({ panel, mode, close, children }) {
    const title = panel === "inspector" ? "Inspector" : mode === "studio" ? "Studio" : "Sessions";
    return _jsx("dialog", { ref: useModal(), class: "drawer " + panel, "aria-label": title, "data-rph": panel, onCancel: close, onClick: e => {
            if (e.target === e.currentTarget)
                close();
        }, children: _jsxs("div", { children: [_jsxs("header", { children: [_jsx("strong", { children: title }), _jsx("button", { class: "icon", "aria-label": "Close " + title, onClick: close, children: "\u00D7" })] }), children] }) });
}
export function SessionToggle({ open }) {
    return _jsx("button", { class: "icon", "aria-label": "Sessions", onClick: open, children: _jsx("svg", { width: "20", height: "20", fill: "none", stroke: "currentColor", "stroke-width": "1.6", viewBox: "0 0 20 20", children: _jsx("path", { d: "M2 5h16M2 10h12M2 15h16" }) }) });
}
const condensed = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export function count(value, compact = false) {
    return value == null ? "—" : compact ? condensed.format(value) : value.toLocaleString();
}
export function ContextMeter({ inventory, open, compact }) {
    const { tokens, capacity } = inventory;
    return _jsxs("button", { class: "meter", "data-rph": "context-meter", onClick: open, "aria-label": "Context window, " + count(tokens) + (capacity ? " / " + count(capacity) : "") + " tokens", children: [_jsx("span", { class: "ring", style: { "--used": (capacity && tokens ? Math.min(100, tokens / capacity * 100) : 0) + "%" } }), count(tokens, compact), capacity ? " / " + count(capacity, compact) : " tokens"] });
}
function InventoryItem({ client, item, disabled, activeSpeakerName, housekeepingCheckpoint }) {
    const { run, busy, error } = useAction();
    const badge = contextBadge(item, activeSpeakerName);
    const dropped = Boolean(item.omitted);
    return _jsxs("li", { class: dropped ? "omitted" : "", "data-rph": "context-item", children: [_jsxs("div", { class: "inv-head", children: [_jsx("span", { class: "inv-badge " + badge.tone, children: badge.label }), _jsxs("span", { class: "inv-tokens", children: [count(item.tokens), " tokens"] }), dropped && _jsx("small", { class: "inv-dropped", children: "Dropped" }), item.attachment && _jsx("small", { "data-fidelity": item.attachment, children: item.attachment.replaceAll("_", " ") })] }), cleanDisplayName(item.preview) && _jsx("p", { class: "inv-preview", children: item.preview }), _jsx("div", { class: "inv-foot", children: _jsx("button", { disabled: disabled || busy, title: dropped
                        ? "Include this entry in the model's active prompt window again."
                        : "Removes this entry from the model's active prompt window without deleting it from your history.", onClick: () => run(() => client.windowOp({
                        action: dropped ? "bring_back" : "let_go", entryIds: [item.entryId],
                        ...(housekeepingCheckpoint ? { housekeepingCheckpoint: true } : {}),
                    })), children: dropped ? "Restore" : "Drop from memory" }) }), error && _jsx("p", { role: "alert", children: error })] });
}
export function ContextDrawer({ session, client, mode, speakerName, compact, open }) {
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
    return _jsxs("section", { class: "inventory", "data-rph": "context", children: [_jsx("div", { class: "section-title", children: "Context window" }), _jsxs("div", { class: "usage", children: [_jsx("strong", { children: count(tokens) }), capacity ? " / " + count(capacity) : "", " tokens"] }), capacity && tokens != null && _jsx("progress", { "aria-label": "Context used", max: capacity, value: tokens }), !!zones.length && _jsxs("section", { class: "cache-zones", children: [_jsx("strong", { children: "Prompt cache" }), zones.map((label, i) => _jsx("small", { children: label }, i))] }), tokens == null && _jsx("small", { children: "Only part of this window is available." }), compact ? _jsxs("button", { class: "inspect-context", onClick: open, children: ["Review ", items.length, " ", items.length === 1 ? "entry" : "entries", " \u2192"] }) : _jsxs(_Fragment, { children: [_jsx("p", { class: "subtle inv-hint", children: "Compact older turns to free space. Dropping entries keeps them in your history." }), _jsxs("div", { class: "actions", children: [_jsx("button", { disabled: disabled, title: "Summarize older turns in this window to reduce prompt size.", onClick: () => run(() => client.compact({})), children: "Compact now" }), !confirmFresh ? _jsx("button", { disabled: disabled, title: "Start a fresh prompt window while keeping your earlier messages in history.", onClick: () => setConfirmFresh(true), children: "Start fresh window" })
                                : _jsxs("span", { class: "confirm-fresh", children: [_jsx("button", { class: "primary", disabled: disabled, onClick: () => run(() => client.windowOp({ action: "handoff" }), () => setConfirmFresh(false)), children: "Confirm fresh window" }), _jsx("button", { disabled: disabled, onClick: () => setConfirmFresh(false), children: "Cancel" })] })] }), error && _jsx("p", { role: "alert", children: error }), _jsxs("label", { class: "subtle", children: [_jsx("input", { type: "checkbox", checked: checkpoint, onChange: e => setCheckpoint(e.currentTarget.checked) }), " Save edits as housekeeping checkpoint"] }), _jsxs("div", { class: "section-title", children: ["Entries in window ", _jsx("span", { children: items.length })] }), _jsx("ul", { children: items.slice(0, limit).map(item => _jsx(InventoryItem, { item, client, disabled, activeSpeakerName, housekeepingCheckpoint: checkpoint }, item.entryId)) }), items.length > limit && _jsx("button", { onClick: () => setLimit(limit + 40), children: "Show more entries" }), !items.length && _jsx("p", { class: "subtle", children: "No entries in context" })] })] });
}
//# sourceMappingURL=MobileDrawerLayout.js.map