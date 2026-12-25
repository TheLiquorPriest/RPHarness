import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "preact/jsx-runtime";
// CONTRACT-SPEC §§2.2,9.3. Keep seat previews on Pi Multiplex's read plane.
// The owner's transcript, gates and draft are separate from the projected stage.
import { useEffect, useState } from "preact/hooks";
import { useAction, useSnapshot } from "../hooks/useClient.js";
import { cleanDisplayName, humanSessionTitle } from "./entry-helpers.js";
import { Prose } from "./EntryRow.js";
import { artifactSegments, channelName, coordination, defaultSeat, forkRehearsal, lineage, promote, retrySeat, roomSummary, seatHealth, seatKinds, seatName, seatStatus, stageMessages, } from "./multiplex.js";
export function useMultiplex(session, catalog) {
    const { id, status, multiplexSummary } = session;
    const owner = defaultSeat(session);
    const [target, setTarget] = useState();
    const viewer = target?.id === id && target.owner === owner ? target.seat : owner;
    const [page, setPage] = useState();
    const [revision, update] = useState(0);
    const refresh = () => update(n => n + 1);
    const available = Boolean(catalog?.readMultiplexView);
    const key = JSON.stringify([id, viewer]);
    const current = available && page?.key === key ? page : undefined;
    const preview = available && viewer !== owner;
    useEffect(() => {
        if (!catalog?.readMultiplexView || status !== "live")
            return;
        let current = true;
        const load = () => {
            if (document.hidden)
                return;
            void catalog.readMultiplexView({ id, viewerSeatId: viewer }).then(view => {
                if (current)
                    setPage({ key, view });
            }, () => { if (current)
                setPage({ key, error: "Couldn’t load the rooms." }); });
        };
        load();
        const visible = () => { if (!document.hidden)
            refresh(); };
        document.addEventListener("visibilitychange", visible);
        return () => { current = false; document.removeEventListener("visibilitychange", visible); };
    }, [catalog, key, status, revision, multiplexSummary, session.rooms]);
    const view = current?.view;
    const pending = available && !current && status === "live";
    const error = current?.error ?? (preview && current?.view === null ? "This view is no longer available." : "");
    return { viewer, owner, preview, pending, error, view, refresh,
        choose(seat) {
            if (seat === viewer)
                refresh();
            else
                setTarget({ id, owner, seat });
        } };
}
export function Roster({ view, viewer, choose, client, catalog, refresh }) {
    const { run, busy, error } = useAction();
    const [retried, setRetried] = useState();
    const seats = seatHealth(view);
    return _jsxs("section", { class: "roster", "data-rph": "seats", children: [_jsxs("div", { class: "section-title", children: ["Participants ", _jsx("span", { children: view.seats.length })] }), seats.map(seat => {
                const name = seatName(seat);
                const fault = seat.status === "faulted";
                return _jsxs("div", { class: "seat", children: [_jsxs("button", { class: "view-seat", "aria-pressed": viewer === seat.id, "aria-label": "View as: " + name, title: "View as: " + name, onClick: () => choose(seat.id), children: [_jsx("span", { class: "avatar", "data-kind": seat.kind, children: name.slice(0, 1).toUpperCase() }), _jsxs("span", { children: [_jsx("strong", { children: name }), _jsx("small", { children: seatKinds[seat.kind] })] }), _jsxs("small", { class: fault ? "seat-fault" : "seat-state", children: [seat.status === "running" && _jsx("i", { class: "pulse" }), seatStatus(seat)] })] }), fault && seat.kind === "external" && _jsx("button", { class: "seat-retry", disabled: busy, title: "Retry " + name, onClick: () => run(() => retrySeat(catalog, client, seat.id).finally(refresh), () => setRetried({ id: seat.id, source: view })), children: "Retry" })] }, seat.id);
            }), retried && retried.source !== view && seats.some(s => s.id === retried.id && s.status === "faulted") &&
                _jsx("p", { role: "status", class: "subtle", children: "Still unavailable. Check the external connection." }), error && _jsx("p", { role: "alert", children: "Couldn\u2019t retry. Check the connection and try again." })] });
}
export function Coordination({ view, viewer, choose, holds, waitGraph, actors }) {
    const lines = coordination(view, { holds, waitGraph, actors });
    return _jsxs("div", { class: "coordination", "data-rph": "coordination", children: [_jsxs("label", { class: "perspective", children: [_jsxs("span", { children: ["Viewing as: ", seatName(view.seats.find(s => s.id === viewer)), " \u2304"] }), _jsx("select", { "aria-label": "View as", value: viewer, onChange: e => choose(e.currentTarget.value), children: view.seats.map(seat => _jsx("option", { value: seat.id, children: seatName(seat) }, seat.id)) })] }), _jsx("span", { role: "status", title: lines.join(" · "), children: lines.join(" · ") })] });
}
export function Artifacts({ view }) {
    if (!view.artifacts.length)
        return null;
    return _jsxs("section", { class: "artifacts", "data-rph": "artifacts", children: [_jsxs("div", { class: "section-title", children: ["Artifacts ", _jsx("span", { children: view.artifacts.length })] }), view.artifacts.map(a => _jsx(ArtifactCard, { artifact: a, view: view }, a.id))] });
}
function ArtifactCard({ artifact: a, view }) {
    const [open, toggle] = useState(false);
    return _jsxs("details", { onToggle: e => toggle(e.currentTarget.open), children: [_jsxs("summary", { children: [_jsx("strong", { children: cleanDisplayName(a.kind)?.replaceAll("_", " ") ?? "Document" }), _jsx("small", { children: artifactSegments(a).map(segment => _jsx("span", { children: segment }, segment)) })] }), open && _jsx(ArtifactParts, { artifact: a, view: view })] });
}
function ArtifactParts({ artifact, view }) {
    const [limit, show] = useState(5);
    return _jsxs(_Fragment, { children: [artifact.parts.slice(0, limit).map((part, i) => _jsxs("section", { children: [_jsxs("b", { children: ["Part ", i + 1, " \u00B7 ", seatName(view.seats.find(s => s.id === part.authorSeatId))] }), _jsx(Prose, { text: part.content })] }, part.partId)), artifact.parts.length > limit && _jsx("button", { onClick: () => show(limit + 5), children: "More parts" })] });
}
export function Stage({ view, roomId, viewer, catalog, session, slots }) {
    const channel = view.visibleChannels.find(c => c.id === roomId);
    const [selected, setSelected] = useState();
    const [attempt, retry] = useState(0);
    useEffect(() => {
        if (!channel)
            return;
        let active = true;
        void catalog.readMultiplexView({ id: session.id, viewerSeatId: viewer, channelId: channel.id })
            .then(page => { if (active)
            setSelected({ source: view, page }); }, () => { if (active)
            setSelected({ source: view, page: null }); });
        return () => { active = false; };
    }, [view, channel, session.id, viewer, catalog, attempt]);
    const page = channel ? (selected?.source === view ? selected.page : undefined) : view;
    if (page === undefined)
        return _jsx("div", { class: "stage-loading", "aria-label": "Opening room", role: "status" });
    if (!page || (channel && !page.visibleChannels.length))
        return _jsxs("div", { role: "alert", children: ["Room unavailable.", _jsx("button", { onClick: () => retry(n => n + 1), children: "Retry" })] });
    const messages = stageMessages(page);
    // Host stage overrides take a full session snapshot. Keep owner data out of seat previews.
    const room = channel && viewer === defaultSeat(session)
        ? session.rooms.find(r => r.id === channel.id) ?? roomSummary(channel) : undefined;
    return _jsx("div", { class: "stage", "data-rph": "stage", role: "region", "aria-label": "Room messages", tabIndex: 0, children: _jsxs("div", { class: "pages", children: [_jsxs("div", { class: "stage-title", children: [_jsx("h2", { children: channel ? channelName(channel) : "Across rooms" }), _jsxs("small", { children: [messages.length, " recent ", messages.length === 1 ? "message" : "messages"] })] }), (room && slots?.renderRoomStage?.(room, session)) ?? _jsxs(_Fragment, { children: [messages.map(m => _jsxs("article", { class: "room-message", "data-channel": m.channel.archetype, children: [_jsxs("div", { class: "byline", children: [_jsxs("strong", { children: [m.name, m.kind === "external" ? " · ACP" : ""] }), _jsx("span", { class: "channel-tag", children: channelName(m.channel) }), _jsx("time", { children: m.timestamp })] }), _jsx(Prose, { text: m.text })] }, m.key)), !messages.length && _jsx("p", { class: "subtle", children: "No messages here yet. Choose another room or participant." })] })] }) });
}
export function BranchControls({ library, client, session, view, title }) {
    const { catalog, select, parents } = library;
    const { sessions } = useSnapshot(catalog);
    const branch = lineage(session.multiplexSummary);
    const [chosen, choose] = useState("");
    const [confirm, setConfirm] = useState(false);
    const { run, busy, error } = useAction();
    const disabled = busy || session.status !== "live";
    const parent = branch.parent ?? parents?.get(session.id);
    const target = parent ?? chosen;
    return _jsxs("div", { class: "branches", children: [(branch.disposition === "live" || branch.disposition === "rehearsal") && _jsx("button", { disabled: disabled, onClick: () => run(async () => {
                    const child = await forkRehearsal(catalog, client, title);
                    parents?.set(child, session.id);
                    select(child);
                }), children: "Fork rehearsal" }), branch.disposition === "rehearsal" && _jsxs(_Fragment, { children: [!parent && _jsxs("select", { "aria-label": "Original session", value: chosen, onChange: e => choose(e.currentTarget.value), children: [_jsx("option", { value: "", children: "Choose original session" }), sessions.filter(s => s.id !== session.id).map(s => _jsx("option", { value: s.id, children: humanSessionTitle(s) }, s.id))] }), _jsx("button", { disabled: disabled || !target || !view?.artifacts.length, onClick: () => view && run(() => promote(catalog, target, session.id, view.artifacts), () => select(target)), children: "Promote artifacts" }), confirm ? _jsxs(_Fragment, { children: [_jsx("button", { disabled: disabled, onClick: () => run(async () => {
                                    if (await client.discardBranch({}) !== "discarded")
                                        return false;
                                    select(target || sessions.find(row => row.id !== session.id)?.id || "");
                                }), children: "Confirm discard" }), _jsx("button", { onClick: () => setConfirm(false), children: "Cancel" })] }) : _jsx("button", { disabled: disabled, onClick: () => setConfirm(true), children: "Discard rehearsal" })] }), error && _jsx("p", { role: "alert", children: "Couldn\u2019t update the rehearsal. Check the original session and try again." })] });
}
//# sourceMappingURL=MultiplexStage.js.map