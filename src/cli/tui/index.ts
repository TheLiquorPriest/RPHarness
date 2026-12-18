// PLAN §4.3. Chord owns the sandbox, theme and input. Reuse the SDK's
// session and transcript subscriptions instead of opening parallel holds.
import { startTerminalRuntime, type BridgeTerminal, type TerminalTheme } from "@earendil-works/chord/tui";
import { createCatalogClient, createReadPlaneSessionClient, type RphCatalogClient, type SessionSnapshot, type SessionSummary } from "rp-harness/client";
import { formatShortDate, isRawMachineTitle } from "rp-harness/contracts";
import { cleanDisplayName, humanizeToolName } from "../../ui/components/entry-helpers.ts";
import { enter, leave, paint, type Screen } from "./render.ts";

type Mount = {
  terminal: BridgeTerminal; theme: TerminalTheme;
  catalog: RphCatalogClient | Promise<RphCatalogClient>;
  sessionId?: string; ownsScreen?: boolean; onExit(code: number): void;
};

export function runRphTui({ terminal, theme, catalog, sessionId, ownsScreen = true, onExit }: Mount) {
  const screen: Screen = { terminal, theme, title: "", input: [], cursor: 0, notice: "", offset: 0 };
  const dispose: (() => void)[] = [];
  let release: (() => void)[] = [];
  let closed = false;
  let store: RphCatalogClient;
  let page: ReturnType<typeof paint>;
  let loading = false;
  let escape = "", paste = false;
  const done = Promise.withResolvers<number>();

  function render() {
    if (!closed) page = paint(screen);
  }
  // A single Chord revision may advance the transcript and live docs together.
  let scheduled = false;
  function changed() {
    if (scheduled || closed) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; render(); });
  }
  function problem(error: unknown) {
    screen.notice = error instanceof Error ? error.message : "Operation failed";
    render();
  }
  async function close(code = 0) {
    if (closed) return done.promise;
    closed = true;
    for (const off of [...dispose, ...release]) off();
    if (ownsScreen) terminal.write(leave);
    try { await screen.client?.close(); }
    finally { done.resolve(code); onExit(code); }
    return code;
  }
  async function open(id?: string) {
    if (closed) return;
    const summary = id ? await store.getSession({ id }) : await store.createSession({});
    if (!summary) throw Error("Session not found");
    if (closed) return;
    const read = await store.readConversation({ id: summary.id, limit: 50 });
    if (closed) return;
    const readClient = read ? createReadPlaneSessionClient(store, read) : undefined;
    const next = readClient ?? await store.openSession(summary.id);
    if (closed) return next.close();
    if (read?.activeRun && readClient) void readClient.ensureLive().catch(() => {});
    const previous = screen.client;
    for (const off of release) off();
    screen.client = next;
    screen.summary = summary;
    screen.title = displayTitle(summary);
    screen.offset = 0;
    screen.list = undefined;
    release = [next.subscribe(changed), next.transcript.subscribe(changed)];
    render();
    await previous?.close();
  }
  function displayTitle(row: SessionSummary) {
    const trimmed = row.title.trim();
    if (trimmed && !isRawMachineTitle(trimmed)) return trimmed;
    const prefix = row.kind === "assistant" ? "Assistant Thread" : row.kind === "standing" ? "Standing Thread" : "Session";
    return `${prefix} · ${formatShortDate(row.createdAt || row.updatedAt)}`;
  }
  function list(rows: SessionSummary[]) {
    screen.list = [
      "Sessions   /use ID   Esc Back",
      ...rows.map(row => row.id + "\n" + displayTitle(row).replaceAll("\n", " ") + (row.preview ? " — " + row.preview.replaceAll("\n", " ") : "")),
    ];
  }
  function contextBadge(item: SessionSnapshot["contextInventory"]["items"][number], speaker: string) {
    switch (item.kind) {
      case "compaction": case "pi.compaction": return "Summary";
      case "reset": case "pi.reset": return "Window reset";
      case "speech": case "rph.room.speech": return "Room speech";
      case "tool_call": return item.tool ? `Tool · ${humanizeToolName(item.tool)}` : "Tool call";
      case "tool_result": case "pi.tool-result": return item.tool ? `Tool result · ${humanizeToolName(item.tool)}` : "Tool result";
      case "user": case "pi.user": return "You";
      case "assistant": case "pi.assistant": return speaker;
      default: return item.role === "assistant" ? speaker : item.role === "user" ? "You" : (item.kind ?? "Entry");
    }
  }
  function showContext(snap: SessionSnapshot) {
    const inv = snap.contextInventory;
    const used = inv.tokens != null ? inv.tokens.toLocaleString() : "—";
    const cap = inv.capacity != null ? inv.capacity.toLocaleString() : "—";
    const activeActor = snap.actors.find(a => a.conversationId === snap.view.conversation.id);
    const speaker = cleanDisplayName(activeActor?.name) ?? "Assistant";
    screen.list = [
      `Context window   ${used} / ${cap} tokens   (${inv.items.length} entries)   Esc Back`,
      ...inv.items.map(item => {
        const badge = contextBadge(item, speaker);
        const state = item.omitted ? " [dropped]" : "";
        const tok = item.tokens != null ? `${item.tokens} tokens` : "—";
        const preview = item.preview ? item.preview.replaceAll("\n", " ") : "";
        return `${badge} · Entry #${item.entryId} (${tok})${state}\n${preview}`;
      }),
    ];
  }
  async function command(line: string, shown?: SessionSnapshot) {
    if (closed) return;
    const client = screen.client!;
    const approval = shown?.pendingApprovals[0], question = shown?.pendingQuestions[0];
    screen.list = undefined;
    screen.offset = 0;
    screen.notice = "";
    if (line === "/sessions") list(await store.listSessions({}));
    else if (line === "/context") showContext(client.getSnapshot());
    else if (line === "/new") return open();
    else if (line.startsWith("/use ")) return open(line.slice(5).trim());
    else if (line === "/compact") await client.compact({});
    else if (line === "/abort") await client.abort({});
    else if (line === "/approve" || line === "/deny" || approval) {
      if (!approval || shown?.id !== client.getSnapshot().id) throw Error("No approval is pending");
      if (!/^(y|n|\/approve|\/deny)$/i.test(line)) throw Error("Choose y or n");
      const { taskId, key, digest } = approval;
      if (!await client.answerApproval({ taskId, key, digest, approved: /^(y|\/approve)$/i.test(line) }))
        throw Error("Approval expired");
    } else if (question) {
      if (shown?.id !== client.getSnapshot().id) throw Error("Question expired");
      const { taskId, key } = question;
      if (!await client.answerQuestion({ taskId, key, answer: line })) throw Error("Question expired");
    } else if (line.startsWith("/")) throw Error("Unknown command");
    else {
      const current = client.getSnapshot();
      if (current.pendingApprovals.length || current.pendingQuestions.length) throw Error("Decision changed");
      await client.submit({ text: line });
    }
    render();
  }

  function scroll(by: number) {
    screen.offset = Math.max(0, screen.offset + (screen.list ? -by : by));
    render();
    const client = screen.client;
    if (by <= 0 || !page || !client || loading) return;
    loading = true;
    const request = page.kind === "earlier" ? client.transcript.loadEarlier() : client.transcript.fillGap(page);
    void request.then(() => {
      if (client === screen.client) { screen.offset += by; render(); }
    }, problem).finally(() => { loading = false; });
  }

  function input(data: string) {
    if (data === "\x1b" && screen.list) {
      screen.list = undefined;
      screen.offset = 0;
      render();
      return;
    }
    for (const ch of data) {
      if (closed) return;
      if (ch === "\x03") return void close();
      if (escape || ch === "\x1b") {
        escape += ch;
        if (escape === "\x1b" || /^\x1b\[[0-9;]*$/.test(escape)) continue;
        const key = escape;
        escape = "";
        if (key === "\x1b[200~" || key === "\x1b[201~") paste = key === "\x1b[200~";
        else if (key === "\x1b[D") screen.cursor = Math.max(0, screen.cursor - 1);
        else if (key === "\x1b[C") screen.cursor = Math.min(screen.input.length, screen.cursor + 1);
        else if (key === "\x1b[H") screen.cursor = 0;
        else if (key === "\x1b[F") { screen.cursor = screen.input.length; screen.offset = 0; }
        else if (key === "\x1b[3~") screen.input.splice(screen.cursor, 1);
        else if (key === "\x1b[A" || key === "\x1b[B") scroll(key.endsWith("A") ? 1 : -1);
        else if (key === "\x1b[5~" || key === "\x1b[6~") scroll((key.includes("5") ? 1 : -1) * Math.max(1, terminal.rows - 4));
      } else if (ch === "\r" || ch === "\n") {
        if (paste) { screen.input.splice(screen.cursor++, 0, " "); continue; }
        const line = screen.input.join("").trim();
        if (!line) continue;
        if (line === "/quit") return void close();
        screen.input = [];
        screen.cursor = 0;
        // An answer belongs to the card visible at Enter, even when queued.
        const shown = screen.client?.getSnapshot();
        queue = queue.then(() => command(line, shown)).catch(error => {
          if (!screen.input.length) { screen.input = [...line]; screen.cursor = screen.input.length; }
          problem(error);
        });
      } else if (ch === "\x7f" || ch === "\b") {
        if (screen.cursor > 0) screen.input.splice(--screen.cursor, 1);
      } else if (ch >= " " && !/[\x80-\x9f]/.test(ch)) screen.input.splice(screen.cursor++, 0, ch);
    }
    render();
  }

  if (ownsScreen) terminal.write(enter);
  render();
  const ready = Promise.resolve(catalog).then(async value => {
    if (closed) return;
    store = value;
    dispose.push(store.subscribe(() => {
      const rows = store.getSnapshot().sessions;
      const current = rows.find(row => row.id === screen.client?.getSnapshot().id);
      if (current) {
        screen.summary = current;
        screen.title = displayTitle(current);
      }
      if (screen.list) list(rows);
      changed();
    }));
    await open(sessionId);
  });
  let queue = ready.catch(error => {
    if (!closed) { problem(error); void close(1); }
  });
  dispose.push(terminal.onInput(input), terminal.onResize(render), theme.onChange(render));
  return { ready, close, done: done.promise };
}

export function startRphTuiRuntime(sessionId?: string) {
  return startTerminalRuntime({
    modules: {},
    render({ host, terminal, theme, exit }) {
      const catalog = createCatalogClient(host);
      runRphTui({ terminal, theme, catalog, sessionId, onExit(code) {
        void catalog.then(client => client.close(), () => {}).finally(() => exit(code));
      } });
    },
  });
}
