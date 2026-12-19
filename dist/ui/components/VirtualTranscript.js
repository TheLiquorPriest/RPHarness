import { jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
// PLAN §4. Render just the measured slice of Pi's transcript. Keep the entry at
// the reader's eye in place when a page arrives or a card above it changes height.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useAction, useChildSession, useSessionSnapshot, useTranscript } from "../hooks/useClient.js";
import { cleanDisplayName } from "./entry-helpers.js";
import { EntryRow, Streaming, liveState } from "./EntryRow.js";
import { computeVisibleRange, findEntry, HeightCache, isPinned, itemKey } from "./virtualizer.js";
function InlineChild({ client, slots }) {
    const session = useSessionSnapshot(client);
    return _jsx(VirtualTranscript, { client: client, session: session, slots: slots, nested: true });
}
export function TaskGraphCard({ conversationId, label, ...props }) {
    const { client, session, slots } = props;
    const [expanded, setExpanded] = useState(false);
    const child = useChildSession(client, expanded ? conversationId : undefined);
    const actor = session.actors.find(a => a.conversationId === conversationId);
    const steps = Object.values(session.taskGraph.tasks).filter(t => t.conversationId === conversationId);
    const status = steps.find(t => t.state.status === "running")?.state.status ?? steps[0]?.state.status ?? "Idle";
    return _jsxs("div", { class: "task", children: [_jsxs("button", { "aria-expanded": expanded, onClick: () => setExpanded(!expanded), children: [_jsxs("span", { children: [expanded ? "⌄" : "›", " ", cleanDisplayName(actor?.name) ?? cleanDisplayName(label) ?? "Delegated task"] }), _jsxs("small", { children: [status, " \u00B7 ", steps.length, " ", steps.length === 1 ? "step" : "steps"] })] }), expanded && (child?.value ? _jsx(InlineChild, { client: child.value, slots: slots })
                : _jsx("p", { role: "status", children: child?.error ?? "Opening conversation…" }))] });
}
// Task-owned conversations need not be listed actors. Pi carries the delegate
// receipt first in a live tool slot and then in the committed tool result.
function job(value) {
    if (!value || typeof value !== "object")
        return;
    const { conversationId, agent } = value;
    if (typeof conversationId === "number" && Number.isSafeInteger(conversationId) && conversationId > 0)
        return { conversationId, label: typeof agent === "string" ? agent : undefined };
}
function delegate(entry) {
    const msg = entry.model?.[0];
    if (msg?.role !== "toolResult" || msg.toolName !== "delegate" || msg.isError)
        return;
    const block = msg.content[0];
    if (block?.type !== "text")
        return;
    try {
        return job(JSON.parse(block.text));
    }
    catch { /* Plain text or a truncated result has no usable address. */ }
}
export function TaskGraph({ activeOnly, ...props }) {
    const { actors, taskGraph, view } = props.session;
    const tools = liveState(props.session).tools;
    const cards = useMemo(() => {
        const active = new Map();
        for (const task of Object.values(taskGraph.tasks)) {
            if (task.conversationId === view.conversation.id)
                for (const id of task.conversations)
                    active.set(id, undefined);
        }
        for (const tool of tools ?? []) {
            const child = tool.name === "delegate" && job(tool.details);
            if (child)
                active.set(child.conversationId, child.label);
        }
        const running = new Set(Object.values(taskGraph.tasks).map(t => t.conversationId));
        for (const actor of actors)
            if (actor.id.startsWith("helper:") && (!activeOnly || running.has(actor.conversationId)))
                active.set(actor.conversationId, actor.name);
        if (!activeOnly) {
            // Only the worker's bounded current window, never the loaded scrollback.
            for (const entry of view.entries) {
                const child = delegate(entry);
                if (child)
                    active.set(child.conversationId, child.label);
            }
        }
        active.delete(view.conversation.id);
        return Array.from(active);
    }, [taskGraph, tools, actors, view.conversation.id, view.entries, activeOnly]);
    if (!cards.length)
        return activeOnly ? null : _jsx("p", { class: "subtle", children: "No delegated tasks" });
    return _jsx("div", { class: "tasks", children: cards.map(([id, label]) => _jsx(TaskGraphCard, { ...props, conversationId: id, label: label }, id)) });
}
function useWindow(items, nested) {
    const viewport = useRef(null);
    const cache = useRef(new HeightCache());
    const previous = useRef(items);
    const pinned = useRef(true);
    const animation = useRef(0);
    const [position, setPosition] = useState({ top: 0, height: nested ? 240 : 700, pinned: true });
    const [, redraw] = useState(0);
    const top = useRef(0);
    const width = useRef(0);
    const adjust = useRef(false);
    const restored = useRef(undefined);
    function move(next) {
        top.current = Math.max(0, next);
        adjust.current = true;
    }
    const old = previous.current;
    if (items !== old && old.length && items[old.length - 1] !== old.at(-1)) {
        const index = Math.min(old.length - 1, cache.current.indexAt(top.current, old.length));
        const anchor = old[index].kind === "entry" ? index : index + 1;
        const row = old[anchor];
        const distance = top.current - cache.current.offset(anchor);
        const added = items.length - old.length;
        if (old[0]?.kind === "earlier" && items[1 + added] === old[1]) {
            cache.current.prepend(added);
            // The old "earlier" control is now occupied by a newly loaded entry.
            cache.current.measure(added, cache.current.estimate);
        }
        else
            cache.current = new HeightCache();
        if (row?.kind === "entry") {
            restored.current = findEntry(items, row.entry.id);
            move(cache.current.offset(restored.current) + distance);
        }
    }
    previous.current = items;
    const heights = cache.current;
    const offset = pinned.current
        ? Math.max(0, heights.offset(items.length) - position.height) : top.current;
    const range = computeVisibleRange(items.length, offset, position.height, heights);
    function sync() {
        const el = viewport.current;
        const up = el.scrollTop < top.current - 1;
        top.current = el.scrollTop;
        const near = isPinned(el.scrollTop, el.scrollHeight, el.clientHeight);
        pinned.current = !!animation.current || near || (pinned.current && !up);
        if (position.top !== el.scrollTop || position.height !== el.clientHeight || position.pinned !== pinned.current)
            setPosition({ top: el.scrollTop, height: el.clientHeight, pinned: pinned.current });
    }
    useLayoutEffect(() => {
        const el = viewport.current;
        if (adjust.current && !pinned.current)
            el.scrollTop = top.current;
        adjust.current = false;
    });
    useLayoutEffect(() => {
        const el = viewport.current;
        const body = el.firstElementChild;
        function measure() {
            if (!el.clientWidth)
                return;
            const first = restored.current ?? heights.indexAt(el.scrollTop, items.length);
            restored.current = undefined;
            let change = 0, dirty = false;
            if (width.current && width.current !== el.clientWidth) {
                const fresh = new HeightCache();
                change = fresh.offset(first) - heights.offset(first);
                cache.current = fresh;
                dirty = true;
            }
            width.current = el.clientWidth;
            for (const row of body.children) {
                const index = row.getAttribute("data-index");
                if (index === null)
                    continue;
                const delta = cache.current.measure(Number(index), row.getBoundingClientRect().height);
                if (delta)
                    dirty = true;
                if (Number(index) < first)
                    change += delta;
            }
            if (dirty) {
                if (!pinned.current && change)
                    move(el.scrollTop + change);
                redraw(n => n + 1);
            }
            if (pinned.current && !animation.current) {
                const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
                if (distance > 0 && distance < 100 && !matchMedia("(prefers-reduced-motion: reduce)").matches)
                    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                else if (distance > 0)
                    el.scrollTop = el.scrollHeight;
                top.current = el.scrollTop;
            }
            if (!adjust.current && position.height !== el.clientHeight)
                sync();
        }
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        observer.observe(body);
        for (const row of body.children)
            if (row.hasAttribute("data-index"))
                observer.observe(row);
        return () => observer.disconnect();
    }, [items, range.start, range.end, range.before, range.after, position.height, heights]);
    function interrupt() {
        cancelAnimationFrame(animation.current);
        animation.current = 0;
    }
    useLayoutEffect(() => interrupt, []);
    function jump() {
        interrupt();
        const el = viewport.current;
        // Animate only the final viewport. Measuring every intervening page would
        // chase a moving target and do work proportional to the distance travelled.
        const distance = Math.min(el.scrollHeight - el.clientHeight - el.scrollTop, el.clientHeight);
        const start = performance.now();
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        function step(time) {
            const remaining = reduced ? 0 : Math.max(0, 1 - (time - start) / 240);
            el.scrollTop = el.scrollHeight - el.clientHeight - distance * remaining ** 3;
            animation.current = remaining ? requestAnimationFrame(step) : 0;
            sync();
        }
        pinned.current = true;
        animation.current = requestAnimationFrame(step);
        redraw(n => n + 1);
    }
    return { viewport, range, sync, jump, pinned: position.pinned, interrupt };
}
export function VirtualTranscript({ nested = false, ...props }) {
    const { session, client } = props;
    const { items: rawItems } = useTranscript(client);
    const { items, pairedResults, pairedDelegates } = useMemo(() => {
        const resultsByCallId = new Map();
        const pairedEntryIds = new Set();
        const callIds = new Set();
        for (const item of rawItems) {
            if (item.kind !== "entry")
                continue;
            const msg = item.entry.model?.[0];
            if (msg?.role === "assistant") {
                for (const block of msg.content) {
                    if (block.type === "toolCall")
                        callIds.add(block.id);
                }
            }
        }
        const delegatesByCallId = new Map();
        if (callIds.size > 0) {
            for (const item of rawItems) {
                if (item.kind !== "entry")
                    continue;
                const msg = item.entry.model?.[0];
                if (msg?.role === "toolResult" && callIds.has(msg.toolCallId)) {
                    resultsByCallId.set(msg.toolCallId, item.entry);
                    pairedEntryIds.add(item.entry.id);
                    const child = delegate(item.entry);
                    if (child)
                        delegatesByCallId.set(msg.toolCallId, child);
                }
            }
        }
        const filtered = pairedEntryIds.size === 0
            ? rawItems
            : rawItems.filter(item => item.kind !== "entry" || !pairedEntryIds.has(item.entry.id));
        return { items: filtered, pairedResults: resultsByCallId, pairedDelegates: delegatesByCallId };
    }, [rawItems]);
    const { viewport, range, sync, jump, pinned, interrupt } = useWindow(items, nested);
    const { busy, run, error } = useAction();
    const earlier = () => run(() => client.transcript.loadEarlier());
    const previousTop = useRef(0);
    function scroll() {
        const top = viewport.current.scrollTop;
        if (top < 100 && top < previousTop.current && items[0]?.kind === "earlier" && !busy)
            void earlier();
        previousTop.current = top;
        sync();
    }
    return _jsxs("div", { class: nested ? "reader nested" : "reader", children: [_jsx("div", { class: "transcript", ref: viewport, onScroll: scroll, onWheel: interrupt, onTouchStart: interrupt, "data-rph": "transcript", role: "region", "aria-label": nested ? "Task transcript" : "Transcript", tabIndex: 0, children: _jsxs("div", { class: "pages", children: [_jsx("div", { style: { height: range.before + "px" } }), items.slice(range.start, range.end).map((item, i) => {
                            const directChild = !nested && item.kind === "entry" ? delegate(item.entry) : undefined;
                            const pairedChildren = [];
                            if (!nested && item.kind === "entry") {
                                const msg = item.entry.model?.[0];
                                if (msg?.role === "assistant") {
                                    for (const block of msg.content) {
                                        if (block.type === "toolCall") {
                                            const paired = pairedDelegates.get(block.id);
                                            if (paired)
                                                pairedChildren.push(paired);
                                        }
                                    }
                                }
                            }
                            return _jsx("div", { "data-index": range.start + i, "data-rph": item.kind, children: item.kind === "entry" ? _jsxs(EntryRow, { ...props, entry: item.entry, pairedResults: pairedResults, children: [directChild && _jsx(TaskGraphCard, { ...props, ...directChild }), pairedChildren.map(child => _jsx(TaskGraphCard, { ...props, ...child }, child.conversationId))] }) : _jsx("button", { class: "more", disabled: busy, onClick: () => item.kind === "earlier" ? earlier() : run(() => client.transcript.fillGap(item)), children: item.kind === "earlier" ? "Load earlier" : "Load missing entries" }) }, itemKey(item));
                        }), _jsx("div", { style: { height: range.after + "px" } }), !items.length && !liveState(session).run && _jsxs("div", { class: "empty", children: [_jsx("span", { class: "ornament", children: "\u2727" }), _jsx("h2", { children: nested ? "No entries yet" : "A blank page" }), !nested && _jsx("p", { children: "Write the first line below." })] }), _jsx(Streaming, { session: session, speakerName: props.speakerName }), !nested && _jsx(TaskGraph, { ...props, activeOnly: true })] }) }), error && _jsx("div", { role: "alert", children: error }), !pinned && _jsx("button", { class: "jump", "data-rph": "jump-latest", onClick: jump, children: "\u2193 \u00A0Jump to latest" })] });
}
//# sourceMappingURL=VirtualTranscript.js.map