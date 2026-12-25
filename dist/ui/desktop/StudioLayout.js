import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
// PLAN §§4, 2.1.1.10 (W4). Studio, Assistant, and Actor layouts over the shared
// transcript and composer: truthful liveness, de-duplicated Rooms, collapsible inspector,
// human session titles with previews/dates, inline rename, and worker-free room reads.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useAction, useMediaQuery, useSnapshot } from "../hooks/useClient.js";
import { Artifacts, BranchControls, Coordination, Roster, Stage, useMultiplex } from "../components/MultiplexStage.js";
import { channelKinds, channelName, lineage } from "../components/multiplex.js";
import { Composer, GateCards } from "../components/Composer.js";
import { liveState } from "../components/EntryRow.js";
import { cleanDisplayName, formatShortDate, humanizeToolName, humanSessionTitle, resolveActorDisplayName } from "../components/entry-helpers.js";
import { TaskGraph, VirtualTranscript } from "../components/VirtualTranscript.js";
import { ContextDrawer, ContextMeter, MobileDrawerLayout, SessionToggle } from "../mobile/MobileDrawerLayout.js";
export const sessionTitle = humanSessionTitle;
export function Status({ status }) {
    if (status === "live")
        return null;
    const label = { connecting: "Connecting", disconnected: "Reconnecting", failed: "Unavailable" }[status];
    return _jsxs("span", { class: "status " + status, role: "status", "aria-label": label, children: [_jsx("i", { class: "dot" }), " ", _jsx("span", { children: label })] });
}
function ActivityBadge({ session }) {
    if (session.status !== "live")
        return _jsx(Status, { status: session.status });
    const live = liveState(session);
    if (!live.run && !live.compactions?.length)
        return null;
    const tool = live.tools?.find(t => t.status !== "done");
    const label = live.compactions?.length
        ? "Compacting…"
        : tool
            ? humanizeToolName(tool.name) + "…"
            : live.generation?.message?.content.some(p => p.type === "text" && p.text.trim())
                ? "Writing…"
                : "Thinking…";
    return _jsxs("span", { class: "status working", role: "status", "data-rph": "activity", "aria-label": label, children: [_jsx("i", { class: "pulse" }), " ", _jsx("span", { children: label })] });
}
export function NewSession({ library }) {
    const { run, busy, error } = useAction();
    const [creating, setCreating] = useState(false);
    const [title, setTitle] = useState("");
    return _jsxs("div", { class: "new-session", children: [creating ? _jsxs("form", { onSubmit: e => {
                    e.preventDefault();
                    void run(async () => {
                        const row = await library.catalog.createSession({ title: title.trim() });
                        setCreating(false);
                        setTitle("");
                        library.select(row.id);
                    });
                }, children: [_jsx("input", { autoFocus: true, "aria-label": "Session title", value: title, placeholder: "Session title", onInput: e => setTitle(e.currentTarget.value), onKeyDown: e => { if (e.key === "Escape")
                            setCreating(false); } }), _jsxs("div", { class: "actions", children: [_jsx("button", { type: "button", onClick: () => setCreating(false), children: "Cancel" }), _jsx("button", { class: "primary", disabled: busy, children: "Create" })] })] }) : _jsx("button", { class: "primary", onClick: () => setCreating(true), children: "\uFF0B New session" }), error && _jsx("p", { role: "alert", children: error })] });
}
export function Catalog({ library, activeSessionId, hidePreviews }) {
    const { sessions, workers } = useSnapshot(library.catalog);
    const [search, filter] = useState("");
    const [page, setPage] = useState();
    const { busy, run, error } = useAction();
    const rows = page ?? sessions;
    const query = search.trim().toLowerCase();
    const visible = rows.filter(row => {
        if (!query)
            return true;
        return sessionTitle(row).toLowerCase().includes(query) || (!hidePreviews && (cleanDisplayName(row.preview) ?? "").toLowerCase().includes(query));
    });
    const last = rows.at(-1);
    return _jsxs(_Fragment, { children: [_jsx(NewSession, { library: library }), _jsx("input", { class: "search", placeholder: "Search sessions", type: "search", "aria-label": "Search sessions", value: search, onInput: e => filter(e.currentTarget.value) }), _jsx("div", { class: "section-title", children: "Sessions" }), _jsxs("div", { class: "session-list", "data-rph": "session-list", children: [visible.map(row => {
                        const isCurrent = library.current === row.id;
                        const isFailed = workers[row.id]?.status === "failed";
                        const isWorking = activeSessionId === row.id;
                        return _jsxs("button", { class: "session-row", "aria-current": isCurrent ? "page" : undefined, onClick: () => library.select(row.id), children: [_jsxs("div", { class: "session-row-top", children: [isWorking ? _jsx("i", { class: "pulse", "aria-label": "Working" })
                                            : isFailed ? _jsx("i", { class: "dot failed", "aria-label": "Error" })
                                                : null, _jsx("span", { class: "session-name", children: sessionTitle(row, { includeDate: false }) }), _jsx("small", { class: "session-date", children: formatShortDate(row.updatedAt || row.createdAt) })] }), !hidePreviews && cleanDisplayName(row.preview) && _jsx("span", { class: "session-preview", children: row.preview })] }, row.id);
                    }), !visible.length && _jsx("p", { class: "subtle", children: "No matching sessions" }), _jsxs("div", { class: "actions", children: [page && _jsx("button", { onClick: () => setPage(undefined), children: "Newest" }), last && rows.length >= 50 && _jsx("button", { disabled: busy, onClick: () => run(async () => {
                                    const { id, updatedAt } = last;
                                    setPage(await library.catalog.listSessions({ before: { id, updatedAt } }));
                                }), children: "Earlier" })] }), error && _jsx("p", { role: "alert", children: error })] })] });
}
function RoomMessages({ source, actors }) {
    const { room, status } = useSnapshot(source);
    const [messages, setMessages] = useState([]);
    const [error, setError] = useState("");
    useEffect(() => {
        if (status !== "live")
            return;
        let active = true;
        source.listMessages({ limit: 25 }).then(rows => {
            if (active) {
                setMessages(rows);
                setError("");
            }
        }, err => { if (active)
            setError("Couldn’t load messages."); });
        return () => { active = false; };
    }, [source, room.messageCount, status]);
    return _jsxs(_Fragment, { children: [messages.map(m => _jsxs("p", { children: [_jsx("b", { children: resolveActorDisplayName(m.actorId, actors) }), " ", m.text] }, m.id)), error && _jsx("p", { role: "alert", children: error })] });
}
function RoomStage({ room, client, catalog, sessionId, actors }) {
    const [source, set] = useState();
    const [readMessages, setReadMessages] = useState([]);
    const [error, setError] = useState("");
    useEffect(() => {
        let disposed = false;
        let current;
        if ("openRoom" in client) {
            client.openRoom(room.id).then(result => {
                if (disposed)
                    void result.close();
                else
                    set(current = result);
            }, err => { if (!disposed)
                setError("Couldn’t load messages."); });
        }
        else if (catalog) {
            catalog.readRooms({ id: sessionId, roomId: room.id, limit: 25 }).then(res => {
                if (!disposed)
                    setReadMessages(res.messages ?? []);
            }, err => { if (!disposed)
                setError("Couldn’t load messages."); });
        }
        return () => { disposed = true; void current?.close(); };
    }, [client, catalog, sessionId, room.id, room.messageCount]);
    const memberNames = room.members.map(id => resolveActorDisplayName(id, actors));
    return _jsxs("div", { class: "room", children: [_jsx("h3", { children: channelName({ ...room, archetype: room.archetype ?? "public" }) }), _jsx("p", { class: "subtle", children: memberNames.join(" · ") }), Object.entries(room.parts).map(([part, text]) => _jsxs("div", { children: [_jsx("b", { children: part }), _jsx("p", { children: text })] }, part)), source ? _jsx(RoomMessages, { source: source, actors: actors })
                : readMessages.map(m => _jsxs("p", { children: [_jsx("b", { children: resolveActorDisplayName(m.actorId, actors) }), " ", m.text] }, m.id)), error && _jsx("p", { role: "alert", children: error })] });
}
function Divider({ side, width, min, max, resize }) {
    const origin = useRef(0);
    const direction = side === "left" ? 1 : -1;
    const move = (value) => resize(Math.max(min, Math.min(max, value)));
    return _jsx("div", { class: "divider " + side, role: "separator", "aria-orientation": "vertical", tabIndex: 0, "aria-label": side === "left" ? "Sessions width" : "Inspector width", "aria-valuemin": min, "aria-valuemax": max, "aria-valuenow": width, onPointerDown: event => {
            origin.current = width - direction * event.clientX;
            event.currentTarget.setPointerCapture(event.pointerId);
        }, onPointerMove: event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
                move(origin.current + direction * event.clientX);
        }, onKeyDown: event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                return;
            event.preventDefault();
            move(width + (event.key === "ArrowLeft" ? -12 : 12) * direction);
        } });
}
export function StudioLayout(props) {
    const { client, session, library, title, rootId, drafts, slots, mode = "studio" } = props;
    const wide = useMediaQuery("(min-width: 1024px)");
    const shell = useRef(null);
    const [roomId, setRoom] = useState();
    const [panel, setPanel] = useState();
    const [tab, setTab] = useState("Details");
    const [conversation, setConversation] = useState(false);
    const studio = mode === "studio";
    const mux = useMultiplex(session, studio ? library?.catalog : undefined);
    const { view, preview } = mux;
    const multiple = !!view && (view.visibleChannels.length > 0 || view.seats.length > 1 || view.artifacts.length > 0);
    const stage = preview || (!conversation && (multiple || (mux.pending && !!session.multiplexSummary?.channels)));
    const branchInfo = lineage(session.multiplexSummary);
    const [desktopInspectorOpen, setDesktopInspectorOpen] = useState(() => mode === "studio");
    const [renaming, setRenaming] = useState(false);
    const [draftTitle, setDraftTitle] = useState(title);
    const cancelRename = useRef(false);
    const renameAction = useAction();
    const [space, setSpace] = useState(0);
    const [left, setLeft] = useState(264);
    const [right, setRight] = useState(324);
    useEffect(() => { setDraftTitle(title); setRenaming(false); }, [title, session.id]);
    useEffect(() => { setDesktopInspectorOpen(mode === "studio"); }, [mode]);
    useLayoutEffect(() => {
        const el = shell.current;
        const resize = () => setSpace(el.clientWidth);
        resize();
        const observer = new ResizeObserver(resize);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    const desktop = wide && space >= 1024;
    const showDesktopInspector = desktop && desktopInspectorOpen;
    const minCenter = 430;
    const libraryWidth = Math.max(216, Math.min(left, space - (showDesktopInspector ? 710 : minCenter)));
    const inspectorWidth = showDesktopInspector
        ? Math.max(280, Math.min(right, space - libraryWidth - minCenter))
        : 0;
    const convo = session.view.conversation.id;
    const branch = convo !== rootId;
    const actor = session.actors.find(a => a.conversationId === convo);
    const room = session.rooms.find(r => r.id === roomId);
    const live = liveState(session);
    const isWorking = Boolean(live.run || live.compactions?.length);
    const showActorsSection = !preview && mode !== "assistant" && session.actors.length > (view ? 1 : 0);
    const showRoomsSection = mode !== "assistant" && (view ? !!view.visibleChannels.length : !preview && !!session.rooms.length);
    const visibleTabs = preview ? ["Details"] : studio ? ["Details", "Context", "Tasks"] : ["Context", "Tasks"];
    const activeTab = visibleTabs.includes(tab) ? tab : visibleTabs[0];
    const activeTaskCount = preview ? 0 : Object.keys(session.taskGraph.tasks).length;
    const close = () => setPanel(undefined);
    const inspect = (next) => {
        setTab(next);
        if (desktop)
            setDesktopInspectorOpen(true);
        else
            setPanel("inspector");
    };
    const openContext = () => {
        inspect("Context");
        shell.current?.querySelector(".inspector")?.scrollTo({ top: 0, behavior: "smooth" });
    };
    function switchActor(id) {
        props.switchActor(id);
        close();
    }
    function chooseSeat(id) {
        setRoom(undefined);
        setConversation(false);
        setTab("Details");
        mux.choose(id);
        close();
    }
    const openConversation = () => {
        if (preview)
            mux.choose(mux.owner);
        setConversation(true);
        setRoom(undefined);
        close();
    };
    const channels = view?.visibleChannels ?? session.rooms;
    const roomList = _jsxs("div", { class: "nav-list channels", "data-rph": "rooms", children: [view && _jsx("button", { "aria-pressed": stage && !roomId, onClick: () => {
                    setRoom(undefined);
                    setConversation(false);
                    close();
                }, children: "All rooms" }), channels.map(r => {
                const archetype = r.archetype ?? "public";
                const name = channelName({ ...r, archetype });
                return _jsxs("button", { "data-channel": archetype, "aria-pressed": r.id === roomId, onClick: () => {
                        setRoom(r.id);
                        setConversation(false);
                        close();
                    }, children: [_jsx("span", { children: name }), name !== channelKinds[archetype] && _jsx("small", { children: channelKinds[archetype] })] }, r.id);
            })] });
    const catalog = library && _jsx(Catalog, { library: { ...library, select: id => { close(); library.select(id); } }, hidePreviews: studio && (preview || multiple || mux.pending), activeSessionId: isWorking && !preview ? session.id : undefined });
    const navigation = _jsxs("nav", { "aria-label": "Library", class: "library", children: [slots?.renderSidebarHeader?.() ?? (desktop && _jsxs("div", { class: "brand", children: [_jsx("span", { children: "\u2727" }), " RPHarness"] })), desktop && catalog, !library && _jsx("div", { class: "section-title", children: title }), !!view?.seats.length && library && _jsx(Roster, { ...props, catalog: library.catalog, view: view, viewer: mux.viewer, choose: chooseSeat, refresh: mux.refresh }), showRoomsSection && _jsxs(_Fragment, { children: [_jsx("div", { class: "section-title", children: "Rooms" }), roomList] }), !desktop && studio && _jsxs("div", { class: "actions library-links", children: [_jsx("button", { onClick: () => inspect("Details"), children: "Session details" }), !preview && _jsx("button", { onClick: openContext, children: "Context" })] }), showActorsSection && _jsxs(_Fragment, { children: [_jsx("div", { class: "section-title", children: "Conversations" }), _jsx("div", { class: "nav-list", children: session.actors.map(a => _jsxs("button", { "aria-pressed": !stage && a.conversationId === convo, onClick: () => { openConversation(); switchActor(a.conversationId); }, children: [_jsx("span", { class: "avatar", children: (cleanDisplayName(a.name) ?? "A").slice(0, 1).toUpperCase() }), cleanDisplayName(a.name) ?? "Assistant"] }, a.id)) })] }), !desktop && catalog] });
    const inspector = _jsxs("aside", { class: "inspector", "aria-label": "Inspector", "data-rph": "inspector", children: [_jsxs("div", { class: "tabs", children: [visibleTabs.map(name => _jsx("button", { "aria-pressed": name === activeTab, onClick: () => setTab(name), children: name }, name)), desktop && _jsx("button", { class: "icon inspector-close", "aria-label": "Collapse inspector", title: "Collapse inspector", onClick: () => setDesktopInspectorOpen(false), children: "\u00D7" })] }), activeTab === "Context" ? _jsx(ContextDrawer, { ...props, catalog: studio && !preview ? library?.catalog : undefined })
                : activeTab === "Tasks" ? _jsx(TaskGraph, { ...props }) : _jsxs(_Fragment, { children: [_jsxs("div", { class: "lineage", children: [_jsx("span", { children: branchInfo.pillLabel }), " ", title] }), library && !preview && _jsx(BranchControls, { ...props, library: library, view: view }), view && _jsx(Artifacts, { view: view }), preview ? _jsx("p", { class: "subtle preview-hint", children: "Only rooms and artifacts shared with this participant appear here." })
                            : _jsx(ContextDrawer, { ...props, compact: true, open: openContext })] }), !preview && slots?.renderInspectorPanel?.(session)] });
    const showActorPill = mode === "actor" && desktop && !branch && cleanDisplayName(actor?.name);
    const gridClass = desktop
        ? (showDesktopInspector ? "studio desktop" : "studio desktop inspector-collapsed")
        : "studio mobile";
    return _jsxs("div", { class: gridClass, ref: shell, "data-rph-mode": mode, style: desktop ? {
            "--left": libraryWidth + "px",
            "--right": showDesktopInspector ? inspectorWidth + "px" : "0px",
        } : undefined, children: [desktop && navigation, _jsxs("main", { class: "conversation", children: [desktop && _jsxs(_Fragment, { children: [_jsx(Divider, { side: "left", width: libraryWidth, min: 216, max: space - minCenter - inspectorWidth, resize: setLeft }), showDesktopInspector && _jsx(Divider, { side: "right", width: inspectorWidth, min: 280, max: space - minCenter - libraryWidth, resize: setRight })] }), _jsxs("header", { class: "chrome", children: [!desktop && _jsx(SessionToggle, { open: () => setPanel("sessions") }), _jsxs("div", { class: "heading", children: [renaming && library ? _jsx("form", { class: "rename-form", onSubmit: e => {
                                            e.preventDefault();
                                            cancelRename.current = true;
                                            const next = draftTitle.trim();
                                            if (!next || next === title) {
                                                setRenaming(false);
                                                return;
                                            }
                                            void renameAction.run(() => library.catalog.updateSession({ id: session.id, title: next }), () => setRenaming(false));
                                        }, children: _jsx("input", { autoFocus: true, "aria-label": "Rename session", value: draftTitle, onInput: e => setDraftTitle(e.currentTarget.value), onKeyDown: e => {
                                                if (e.key === "Escape") {
                                                    cancelRename.current = true;
                                                    setDraftTitle(title);
                                                    setRenaming(false);
                                                }
                                            }, onBlur: () => {
                                                if (cancelRename.current) {
                                                    cancelRename.current = false;
                                                    return;
                                                }
                                                const next = draftTitle.trim();
                                                if (!next || next === title) {
                                                    setRenaming(false);
                                                    return;
                                                }
                                                void renameAction.run(() => library.catalog.updateSession({ id: session.id, title: next }), () => setRenaming(false));
                                            } }) }) : _jsxs(_Fragment, { children: [_jsx("h1", { title: title, children: title }), library && !branch && !preview && _jsx("button", { class: "icon rename-btn", "aria-label": "Rename session", title: "Rename session", onClick: () => { cancelRename.current = false; setDraftTitle(title); setRenaming(true); }, children: "\u270E" })] }), !preview ? _jsx(ActivityBadge, { session: session }) : _jsx(Status, { status: session.status })] }), !preview && slots?.renderHeaderBadges && _jsx("div", { class: "badges", children: slots.renderHeaderBadges(session) }), branch && _jsx("button", { class: "return", onClick: () => switchActor(rootId), children: "\u2190 Back" }), showActorPill && _jsx("span", { class: "actor", children: showActorPill }), activeTaskCount > 0 && (!desktop || !showDesktopInspector) && _jsxs("button", { class: "tasks-pill", onClick: () => inspect("Tasks"), children: ["Tasks (", activeTaskCount, ")"] }), studio && _jsx("button", { class: "branch-label", "aria-label": "Branch: " + branchInfo.label + " — open details", onClick: () => inspect("Details"), children: branchInfo.pillLabel }), !preview && (!desktop || !showDesktopInspector) && _jsx(ContextMeter, { inventory: session.contextInventory, open: openContext, compact: true })] }), renameAction.error && _jsx("p", { role: "alert", children: renameAction.error }), (multiple || preview) && view && _jsx(Coordination, { view: view, viewer: mux.viewer, choose: chooseSeat, holds: session.holds, waitGraph: session.waitGraph, actors: session.actors }), mux.error && _jsxs("div", { role: "alert", children: [mux.error, " ", _jsx("button", { onClick: mux.refresh, children: "Retry" })] }), stage ? _jsxs(_Fragment, { children: [view && library ? _jsx(Stage, { ...props, catalog: library.catalog, view: view, viewer: mux.viewer, roomId: roomId }, JSON.stringify([mux.viewer, roomId]))
                                : _jsx("div", { class: "stage-loading", role: "status", "aria-label": "Opening view" }), _jsxs("div", { class: "stage-actions", children: [_jsx("button", { onClick: openConversation, children: preview ? "Exit preview" : "Open conversation" }), (!desktop || !showDesktopInspector) && _jsx("button", { onClick: () => inspect("Details"), children: "Session details" })] })] }) : !view && room && mode !== "assistant" ? _jsxs(_Fragment, { children: [_jsx("div", { class: "stage", children: slots?.renderRoomStage?.(room, session)
                                    ?? _jsx(RoomStage, { room: room, client: client, catalog: library?.catalog, sessionId: session.id, actors: session.actors }, room.id) }), _jsx("button", { onClick: openConversation, children: "Back to conversation" })] }) : _jsxs(_Fragment, { children: [multiple && _jsx("button", { class: "back-stage", onClick: () => chooseSeat(mux.owner), children: "View rooms" }), _jsx(VirtualTranscript, { ...props, multiplex: view ?? undefined }, convo), _jsx(GateCards, { ...props }), _jsx(Composer, { ...props, drafts: drafts, openContext: openContext, showContextMeter: showDesktopInspector }, "writer-" + convo)] })] }), showDesktopInspector ? inspector : !desktop && panel && _jsx(MobileDrawerLayout, { panel: panel, mode: mode, close: close, children: panel === "sessions" ? navigation : inspector })] });
}
//# sourceMappingURL=StudioLayout.js.map