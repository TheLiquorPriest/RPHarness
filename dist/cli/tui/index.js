// PLAN §4.3. Chord owns the sandbox, theme and input. Reuse the SDK's
// session and transcript subscriptions instead of opening parallel holds.
import { startTerminalRuntime } from "@earendil-works/chord/tui";
import { createCatalogClient, createReadPlaneSessionClient } from "rp-harness/client";
import { cleanDisplayName, contextBadge, humanSessionTitle } from "../../ui/components/entry-helpers.js";
import { cacheStatus, channelKinds, channelName, defaultSeat, forkRehearsal, lineage, seatHealth, seatKinds, seatName, seatStatus, } from "../../ui/components/multiplex.js";
import { enter, leave, paint } from "./render.js";
export function runRphTui({ terminal, theme, catalog, sessionId, ownsScreen = true, onExit }) {
    const screen = { terminal, theme, title: "", input: [], cursor: 0, notice: "", offset: 0 };
    const dispose = [];
    let release = [];
    let closed = false;
    let store;
    let page;
    let loading = false;
    let sessions = [];
    let escape = "", paste = false, afterReturn = false;
    const done = Promise.withResolvers();
    function render() {
        if (!closed)
            page = paint(screen);
    }
    // A single Chord revision may advance the transcript and live docs together.
    let scheduled = false;
    function changed() {
        if (scheduled || closed)
            return;
        scheduled = true;
        queueMicrotask(() => { scheduled = false; render(); });
    }
    function problem(error) {
        screen.notice = error instanceof Error && cleanDisplayName(error.message) && !/[_()]/.test(error.message)
            ? error.message : "Couldn’t complete the request. Check your connection.";
        render();
    }
    async function close(code = 0) {
        if (closed)
            return done.promise;
        closed = true;
        for (const off of [...dispose, ...release])
            off();
        if (ownsScreen)
            terminal.write(leave);
        try {
            await screen.client?.close();
        }
        finally {
            done.resolve(code);
            onExit(code);
        }
        return code;
    }
    async function open(id) {
        if (closed)
            return;
        const summary = id ? await store.getSession({ id }) : await store.createSession({});
        if (!summary)
            throw Error("Session not found");
        if (closed)
            return;
        const read = await store.readConversation({ id: summary.id, limit: 50 });
        if (closed)
            return;
        if (!read)
            throw Error("Session unavailable");
        const next = createReadPlaneSessionClient(store, read);
        const previous = screen.client;
        for (const off of release)
            off();
        screen.client = next;
        screen.summary = summary;
        screen.stage = undefined;
        sessions = [];
        screen.title = humanSessionTitle(summary);
        screen.offset = 0;
        screen.list = undefined;
        release = [next.subscribe(changed), next.transcript.subscribe(changed)];
        render();
        await previous?.close();
    }
    function list(rows, branches = false) {
        sessions = rows;
        screen.list = [
            branches ? "Branches   /fork NUMBER   Esc Back" : "Sessions   /use NUMBER   Esc Back",
            ...rows.map((row, i) => {
                const label = row.id === screen.summary?.id ? " · " + lineage(screen.client?.getSnapshot().multiplexSummary).label : "";
                return (i + 1) + ". " + humanSessionTitle(row).replaceAll("\n", " ") + label;
            }),
        ];
    }
    function choose(rows, value, label) {
        const row = rows.find(r => r.id === value) ?? rows[Number(value) - 1] ??
            rows.find(r => label(r).toLowerCase() === value.toLowerCase());
        if (!row)
            throw Error("Choose a name or number from the list");
        return row;
    }
    async function inspect(kind, value, snap) {
        const { id } = snap;
        const viewer = screen.stage?.viewer ?? defaultSeat(snap);
        const view = await store.readMultiplexView?.({ id, viewerSeatId: viewer });
        if (!view)
            throw Error("No participants or rooms are available");
        if (kind === "/seat") {
            if (!value) {
                screen.list = ["View as: " + seatName(view.seats.find(s => s.id === viewer)) + "   /seat NAME or NUMBER",
                    ...seatHealth(view).map((s, i) => (i + 1) + ". " + [seatName(s), seatKinds[s.kind], seatStatus(s)].join(" · "))];
                return;
            }
            const seat = choose(view.seats, value, seatName);
            const next = seat.id === viewer ? view : await store.readMultiplexView({ id, viewerSeatId: seat.id });
            if (!next)
                throw Error("This participant is unavailable");
            screen.stage = { view: next, viewer: seat.id };
        }
        else if (!value) {
            screen.list = ["Rooms   /room NAME or NUMBER",
                ...view.visibleChannels.map((c, i) => (i + 1) + ". " + channelName(c) + " · " + channelKinds[c.archetype]),
                ...(view.visibleChannels.length ? [] : ["No shared rooms for this participant."])];
        }
        else {
            const room = choose(view.visibleChannels, value, channelName);
            const next = await store.readMultiplexView({ id, viewerSeatId: viewer, channelId: room.id });
            if (!next?.visibleChannels.length)
                throw Error("This room is unavailable");
            screen.stage = { view: next, viewer, room };
        }
    }
    async function showContext(snap) {
        const selected = screen.stage;
        const seat = selected?.view.seats.find(s => s.id === selected.viewer);
        if (selected && !seat?.conversationId) {
            screen.list = [seatName(seat) + " has no model context in this view."];
            return;
        }
        const conversationId = seat?.conversationId ?? snap.view.conversation.id;
        const inv = await store.readContextInventory({ id: snap.id, conversationId });
        if (!inv)
            throw Error("Context unavailable");
        const used = inv.tokens?.toLocaleString() ?? "Unknown";
        const cap = inv.capacity ? " / " + inv.capacity.toLocaleString() : "";
        const speaker = seat ? seatName(seat) : cleanDisplayName(snap.actors.find(a => a.conversationId === conversationId)?.name) ?? "Assistant";
        const header = [
            `Context window   ${used}${cap} tokens   (${inv.items.length} entries)   Esc Back`,
            ...cacheStatus(inv),
        ];
        screen.list = {
            length: header.length + inv.items.length,
            at(index) {
                if (index < header.length)
                    return header[index];
                const item = inv.items[index - header.length];
                if (!item)
                    return;
                const state = item.omitted ? " [dropped]" : "";
                const tok = item.tokens != null ? `${item.tokens} tokens` : "Tokens unavailable";
                return `${contextBadge(item, speaker).label} (${tok})${state}   ${cleanDisplayName(item.preview) ?? ""}`;
            },
        };
    }
    async function command(line, shown) {
        if (closed)
            return;
        const client = screen.client;
        const approval = shown?.pendingApprovals[0], question = shown?.pendingQuestions[0];
        screen.list = undefined;
        screen.offset = 0;
        screen.notice = "";
        const [verb] = line.split(/\s+/, 1);
        const value = line.slice(verb.length).trim();
        if (line === "/sessions" || line === "/fork list")
            list(await store.listSessions({ limit: 50 }), verb === "/fork");
        else if (line === "/context")
            await showContext(client.getSnapshot());
        else if (verb === "/seat" || verb === "/room")
            await inspect(verb, value, client.getSnapshot());
        else if (line === "/thinking") {
            screen.thinking = !screen.thinking;
            screen.notice = screen.thinking ? "[Thinking] expanded" : "[Thinking] collapsed";
        }
        else if (line === "/new")
            return open();
        else if (line.startsWith("/use "))
            return open(/^\d+$/.test(value) ? choose(sessions, value, humanSessionTitle).id : value);
        else if (verb === "/fork" && value)
            return open(choose(sessions, value, humanSessionTitle).id);
        else if (line === "/fork")
            return open(await forkRehearsal(store, client, screen.title));
        else if (screen.stage)
            throw Error("Press Esc to return to the conversation first");
        else if (line === "/compact")
            await client.compact({});
        else if (line === "/abort")
            await client.abort({});
        else if (line === "/approve" || line === "/deny" || approval) {
            if (!approval || shown?.id !== client.getSnapshot().id)
                throw Error("No approval is pending");
            if (!/^(y|n|\/approve|\/deny)$/i.test(line))
                throw Error("Choose y or n");
            const { taskId, key, callId, revision, digest } = approval;
            const decision = /^(y|\/approve)$/i.test(line)
                ? (approval.kind === "spend_limit" ? "approve_spend_limit" : "approve")
                : (approval.kind === "spend_limit" ? "end_job" : "deny");
            const outcome = await client.answerApproval({ taskId, key, callId, expectedRevision: revision, digest, decision });
            if (outcome.status !== "resolved")
                throw Error("Approval expired");
        }
        else if (question) {
            if (shown?.id !== client.getSnapshot().id)
                throw Error("Question expired");
            const { taskId, key, callId, revision } = question;
            const outcome = await client.answerQuestion({
                taskId, key, callId, expectedRevision: revision,
                action: line.trim() ? "answer" : "pass_empty",
                ...(line.trim() ? { answer: line } : {}),
            });
            if (outcome.status !== "resolved")
                throw Error("Question expired");
        }
        else if (line.startsWith("/"))
            throw Error("Unknown command");
        else {
            const current = client.getSnapshot();
            if (current.pendingApprovals.length || current.pendingQuestions.length)
                throw Error("Decision changed");
            await client.submit({ text: line });
        }
        render();
    }
    function scroll(by) {
        screen.offset = Math.max(0, screen.offset + (screen.list || screen.stage ? -by : by));
        render();
        const client = screen.client;
        if (by <= 0 || !page || !client || loading)
            return;
        loading = true;
        const request = page.kind === "earlier" ? client.transcript.loadEarlier() : client.transcript.fillGap(page);
        void request.then(() => {
            if (client === screen.client) {
                screen.offset += by;
                render();
            }
        }, problem).finally(() => { loading = false; });
    }
    function input(data) {
        if (data === "\x1b" && (screen.list || screen.stage)) {
            if (!screen.list)
                screen.stage = undefined;
            screen.notice = "";
            screen.list = undefined;
            screen.offset = 0;
            render();
            return;
        }
        for (const ch of data) {
            if (closed)
                return;
            const crlf = afterReturn && ch === "\n";
            afterReturn = ch === "\r";
            if (crlf)
                continue;
            if (ch === "\x03")
                return void close();
            if (escape || ch === "\x1b") {
                escape += ch;
                if (escape === "\x1b" || /^\x1b\[[0-9;]*$/.test(escape))
                    continue;
                const key = escape;
                escape = "";
                if (key === "\x1b[200~" || key === "\x1b[201~")
                    paste = key === "\x1b[200~";
                else if (key === "\x1b[D")
                    screen.cursor = Math.max(0, screen.cursor - 1);
                else if (key === "\x1b[C")
                    screen.cursor = Math.min(screen.input.length, screen.cursor + 1);
                else if (key === "\x1b[H")
                    screen.cursor = 0;
                else if (key === "\x1b[F") {
                    screen.cursor = screen.input.length;
                    screen.offset = 0;
                }
                else if (key === "\x1b[3~")
                    screen.input.splice(screen.cursor, 1);
                else if (key === "\x1b[A" || key === "\x1b[B")
                    scroll(key.endsWith("A") ? 1 : -1);
                else if (key === "\x1b[5~" || key === "\x1b[6~")
                    scroll((key.includes("5") ? 1 : -1) * Math.max(1, terminal.rows - 4));
            }
            else if (ch === "\r" || ch === "\n") {
                if (paste) {
                    screen.input.splice(screen.cursor++, 0, " ");
                    continue;
                }
                const line = screen.input.join("").trim();
                // Only the visible question accepts an empty reply. Pin its CAS
                // fields now, even if another command is still in flight.
                const shown = screen.client?.getSnapshot();
                if (!line && (screen.stage || screen.list || shown?.pendingApprovals.length || !shown?.pendingQuestions.length))
                    continue;
                if (line === "/quit")
                    return void close();
                screen.input = [];
                screen.cursor = 0;
                queue = queue.then(() => command(line, shown)).catch(error => {
                    if (!screen.input.length) {
                        screen.input = [...line];
                        screen.cursor = screen.input.length;
                    }
                    problem(error);
                });
            }
            else if (ch === "\x7f" || ch === "\b") {
                if (screen.cursor > 0)
                    screen.input.splice(--screen.cursor, 1);
            }
            else if (ch >= " " && !/[\x80-\x9f]/.test(ch))
                screen.input.splice(screen.cursor++, 0, ch);
        }
        render();
    }
    if (ownsScreen)
        terminal.write(enter);
    render();
    const ready = Promise.resolve(catalog).then(async (value) => {
        if (closed)
            return;
        store = value;
        dispose.push(store.subscribe(() => {
            const rows = store.getSnapshot().sessions;
            const current = rows.find(row => row.id === screen.client?.getSnapshot().id);
            if (current) {
                screen.summary = current;
                screen.title = humanSessionTitle(current);
            }
            changed();
        }));
        await open(sessionId);
    });
    let queue = ready.catch(error => {
        if (!closed) {
            problem(error);
            void close(1);
        }
    });
    dispose.push(terminal.onInput(input), terminal.onResize(render), theme.onChange(render));
    return { ready, close, done: done.promise };
}
export function startRphTuiRuntime(sessionId) {
    return startTerminalRuntime({
        modules: {},
        render({ host, terminal, theme, exit }) {
            const catalog = createCatalogClient(host);
            runRphTui({ terminal, theme, catalog, sessionId, onExit(code) {
                    void catalog.then(client => client.close(), () => { }).finally(() => exit(code));
                } });
        },
    });
}
//# sourceMappingURL=index.js.map