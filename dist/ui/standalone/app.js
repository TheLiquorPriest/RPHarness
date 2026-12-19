import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
// PLAN §§4, 2.1.1.10 (W4). The standalone shell owns its catalog and uses the
// Read-Plane-first conversation hook (0 workers on passive reads), keeping the
// session sidebar mounted even while a selected session is loading or errored.
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { connectRphDaemon, } from "rp-harness/client";
import { cleanDisplayName } from "../components/entry-helpers.js";
import { Catalog, StudioLayout, NewSession, Status, sessionTitle } from "../desktop/StudioLayout.js";
import { useCatalogSnapshot, useChildSession, useConversationRead, useMediaQuery, useSessionSnapshot, } from "../hooks/useClient.js";
import { MobileDrawerLayout, SessionToggle } from "../mobile/MobileDrawerLayout.js";
import { applyThemeVars, RPH_UI_CSS } from "../styles/theme.js";
function readClientProvenance(client) {
    return "provenance" in client ? client.provenance : undefined;
}
export function RphChat({ client, slots, library, title = "Conversation", drafts, mode, speakerName, models, provenance }) {
    const rootId = client.getSnapshot().view.conversation.id;
    const [target, setTarget] = useState();
    const child = useChildSession(client, target);
    const current = child?.value ?? client;
    const active = useSessionSnapshot(current);
    const local = useRef(new Map());
    const actor = active.actors.find(a => a.conversationId === target);
    const resolvedProvenance = child?.value ? readClientProvenance(current) : (provenance ?? readClientProvenance(current));
    const resolvedSpeaker = child?.value ? actor?.name : speakerName;
    return _jsxs("div", { class: "rph", children: [_jsx(StudioLayout, { rootId: rootId, drafts: drafts ?? local.current, library: library, client: current, session: active, slots: slots, mode: mode, speakerName: resolvedSpeaker, models: models, provenance: resolvedProvenance, title: child?.value ? cleanDisplayName(actor?.name) ?? "Conversation" : title, switchActor: id => setTarget(id === rootId ? undefined : id) }), target !== undefined && !child?.value && _jsxs("div", { class: "banner", role: "status", children: [child?.error ?? "Opening conversation…", " ", _jsx("button", { onClick: () => setTarget(undefined), children: "Back" })] })] });
}
function ShellFallback({ library, message, isError, slots, mode }) {
    const wide = useMediaQuery("(min-width: 1024px)");
    const [drawerOpen, setDrawerOpen] = useState(false);
    const nav = _jsxs("nav", { "aria-label": "Library", class: "library", children: [slots?.renderSidebarHeader?.() ?? (wide && _jsxs("div", { class: "brand", children: [_jsx("span", { children: "\u2727" }), " RPHarness"] })), _jsx(Catalog, { hidePreviews: true, library: { ...library, select: id => { setDrawerOpen(false); library.select(id); } } })] });
    return _jsx("div", { class: "rph", children: _jsxs("div", { class: wide ? "studio desktop inspector-collapsed" : "studio mobile", children: [wide && nav, _jsxs("main", { class: "conversation", children: [_jsxs("header", { class: "chrome", children: [!wide && _jsx(SessionToggle, { open: () => setDrawerOpen(true) }), _jsx("div", { class: "heading", children: _jsx("h1", { children: "RPHarness" }) })] }), _jsx("div", { class: "fallback-body", children: isError ? _jsxs(_Fragment, { children: [_jsx("p", { role: "alert", children: message }), _jsx("button", { onClick: () => library.select(""), children: "Back to sessions" })] })
                                : _jsx("p", { class: "subtle", role: "status", children: message }) })] }), !wide && drawerOpen && _jsx(MobileDrawerLayout, { panel: "sessions", mode: mode, close: () => setDrawerOpen(false), children: nav })] }) });
}
function Selected({ library, summary, drafts, mode, slots }) {
    const { current, catalog } = library;
    const { client, read, loading, error } = useConversationRead(catalog, current);
    if (error)
        return _jsx(ShellFallback, { mode: mode, slots: slots, library: library, message: error, isError: true });
    if (loading || !client)
        return _jsx(ShellFallback, { mode: mode, slots: slots, library: library, message: "Loading conversation\u2026", isError: false });
    const row = summary ?? read?.session;
    return _jsx(RphChat, { client: client, slots: slots, library: library, drafts: drafts, mode: mode, provenance: read?.provenance, title: sessionTitle(row) });
}
function parseModeParam() {
    if (typeof location === "undefined")
        return undefined;
    const raw = new URL(location.href).searchParams.get("mode");
    if (raw === "assistant" || raw === "actor" || raw === "studio")
        return raw;
    return undefined;
}
function Sessions({ catalog, initialSessionId, mode, slots }) {
    const snapshot = useCatalogSnapshot(catalog);
    const [current, choose] = useState(() => initialSessionId ?? new URL(location.href).searchParams.get("session") ?? "");
    const drafts = useRef(new Map());
    const parents = useRef(new Map());
    const resolvedMode = mode ?? parseModeParam() ?? "studio";
    useLayoutEffect(() => {
        const url = new URL(location.href);
        if (current)
            url.searchParams.set("session", current);
        else
            url.searchParams.delete("session");
        if (url.href !== location.href)
            history.replaceState(history.state, "", url);
    }, [current]);
    const { sessions, ready, status } = snapshot;
    const fallback = sessions[0]?.id;
    useEffect(() => {
        if (!current && ready && fallback)
            choose(selected => selected || fallback);
    }, [current, ready, fallback]);
    const library = { catalog, current, select: choose, parents: parents.current };
    if (current)
        return _jsx(Selected, { library: library, drafts: drafts.current, slots: slots, mode: resolvedMode, summary: sessions.find(s => s.id === current) }, current);
    return _jsxs("div", { class: "rph landing", children: [_jsxs("div", { class: "brand", children: [_jsx("span", { children: "\u2727" }), " RPHarness"] }), _jsx("h1", { children: "Writing studio" }), ready ? _jsx(NewSession, { library: library }) : _jsx(Status, { status: status })] });
}
export function RphStandaloneApp({ wsUrl, initialSessionId, mode, slots }) {
    const [catalog, set] = useState();
    const [attempt, retry] = useState(0);
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        connectRphDaemon({ url: wsUrl, signal }).then(value => {
            if (!signal.aborted)
                set(value);
        }, err => { if (!signal.aborted)
            setError("Couldn’t connect to the session library."); });
        return () => controller.abort();
    }, [wsUrl, attempt]);
    if (catalog)
        return _jsx(Sessions, { slots: slots, catalog: catalog, initialSessionId: initialSessionId, mode: mode });
    return _jsx("div", { class: "rph landing", children: error ? _jsxs(_Fragment, { children: [_jsx("p", { role: "alert", children: error }), _jsx("button", { onClick: () => { setError(""); retry(attempt + 1); }, children: "Retry" })] })
            : _jsx(Status, { status: "connecting" }) });
}
function mount(el, content, theme) {
    const root = el.getRootNode();
    const doc = el.ownerDocument;
    const container = root instanceof ShadowRoot ? root : doc.head;
    if (!container.querySelector("style[data-rph-ui]")) {
        const style = doc.createElement("style");
        style.dataset.rphUi = "";
        style.textContent = RPH_UI_CSS;
        container.appendChild(style);
    }
    const restore = applyThemeVars(el, theme);
    render(content, el);
    return () => { render(null, el); restore(); };
}
export function mountRphChat(el, options) {
    return mount(el, _jsx(RphChat, { ...options }), options.theme);
}
export function mountStandaloneApp(el, options) {
    return mount(el, _jsx(RphStandaloneApp, { ...options }), options.theme);
}
//# sourceMappingURL=app.js.map