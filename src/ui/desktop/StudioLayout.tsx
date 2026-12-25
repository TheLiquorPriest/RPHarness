// PLAN §§4, 2.1.1.10 (W4). Studio, Assistant, and Actor layouts over the shared
// transcript and composer: truthful liveness, de-duplicated Rooms, collapsible inspector,
// human session titles with previews/dates, inline rename, and worker-free room reads.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type {
  ActorSummary,
  CatalogClient,
  ConnectionStatus,
  RoomClient,
  RoomMessage,
  RoomSummary,
  RphSessionClient,
  SessionClient,
  SessionSummary,
} from "rp-harness/client";
import { useAction, useMediaQuery, useSnapshot, type ChatProps } from "../hooks/useClient.ts";
import { Artifacts, BranchControls, Coordination, Roster, Stage, useMultiplex } from "../components/MultiplexStage.tsx";
import { channelKinds, channelName, lineage } from "../components/multiplex.ts";
import { Composer, GateCards } from "../components/Composer.tsx";
import { liveState } from "../components/EntryRow.tsx";
import { cleanDisplayName, formatShortDate, humanizeToolName, humanSessionTitle, resolveActorDisplayName } from "../components/entry-helpers.ts";
import { TaskGraph, VirtualTranscript } from "../components/VirtualTranscript.tsx";
import { ContextDrawer, ContextMeter, MobileDrawerLayout, SessionToggle, type Panel } from "../mobile/MobileDrawerLayout.tsx";

export type Library = {
  catalog: CatalogClient;
  current?: string;
  parents?: Map<string, string>;
  select(id: string): void;
};

export const sessionTitle = humanSessionTitle;

export function Status({ status }: { status: ConnectionStatus }) {
  if (status === "live") return null;
  const label = { connecting: "Connecting", disconnected: "Reconnecting", failed: "Unavailable" }[status];
  return <span class={"status " + status} role="status" aria-label={label}>
    <i class="dot" /> <span>{label}</span>
  </span>;
}

function ActivityBadge({ session }: Pick<ChatProps, "session">) {
  if (session.status !== "live") return <Status status={session.status} />;
  const live = liveState(session);
  if (!live.run && !live.compactions?.length) return null;
  const tool = live.tools?.find(t => t.status !== "done");
  const label = live.compactions?.length
    ? "Compacting…"
    : tool
      ? humanizeToolName(tool.name) + "…"
      : live.generation?.message?.content.some(p => p.type === "text" && p.text.trim())
        ? "Writing…"
        : "Thinking…";
  return <span class="status working" role="status" data-rph="activity" aria-label={label}>
    <i class="pulse" /> <span>{label}</span>
  </span>;
}

export function NewSession({ library }: { library: Library }) {
  const { run, busy, error } = useAction();
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  return <div class="new-session">
    {creating ? <form onSubmit={e => {
      e.preventDefault();
      void run(async () => {
        const row = await library.catalog.createSession({ title: title.trim() });
        setCreating(false);
        setTitle("");
        library.select(row.id);
      });
    }}>
      <input autoFocus aria-label="Session title" value={title} placeholder="Session title"
        onInput={e => setTitle(e.currentTarget.value)} onKeyDown={e => { if (e.key === "Escape") setCreating(false); }} />
      <div class="actions">
        <button type="button" onClick={() => setCreating(false)}>Cancel</button>
        <button class="primary" disabled={busy}>Create</button>
      </div>
    </form> : <button class="primary" onClick={() => setCreating(true)}>＋ New session</button>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function Catalog({ library, activeSessionId, hidePreviews }: { library: Library; activeSessionId?: string; hidePreviews?: boolean }) {
  const { sessions, workers } = useSnapshot(library.catalog);
  const [search, filter] = useState("");
  const [page, setPage] = useState<SessionSummary[]>();
  const { busy, run, error } = useAction();
  const rows = page ?? sessions;
  const query = search.trim().toLowerCase();
  const visible = rows.filter(row => {
    if (!query) return true;
    return sessionTitle(row).toLowerCase().includes(query) || (!hidePreviews && (cleanDisplayName(row.preview) ?? "").toLowerCase().includes(query));
  });
  const last = rows.at(-1);
  return <>
    <NewSession library={library} />
    <input class="search" placeholder="Search sessions" type="search" aria-label="Search sessions"
      value={search} onInput={e => filter(e.currentTarget.value)} />
    <div class="section-title">Sessions</div>
    <div class="session-list" data-rph="session-list">
      {visible.map(row => {
        const isCurrent = library.current === row.id;
        const isFailed = workers[row.id]?.status === "failed";
        const isWorking = activeSessionId === row.id;
        return <button key={row.id} class="session-row" aria-current={isCurrent ? "page" : undefined}
          onClick={() => library.select(row.id)}>
          <div class="session-row-top">
            {isWorking ? <i class="pulse" aria-label="Working" />
              : isFailed ? <i class="dot failed" aria-label="Error" />
                : null}
            <span class="session-name">{sessionTitle(row, { includeDate: false })}</span>
            <small class="session-date">{formatShortDate(row.updatedAt || row.createdAt)}</small>
          </div>
          {!hidePreviews && cleanDisplayName(row.preview) && <span class="session-preview">{row.preview}</span>}
        </button>;
      })}
      {!visible.length && <p class="subtle">No matching sessions</p>}
      <div class="actions">
        {page && <button onClick={() => setPage(undefined)}>Newest</button>}
        {last && rows.length >= 50 && <button disabled={busy} onClick={() => run(async () => {
          const { id, updatedAt } = last;
          setPage(await library.catalog.listSessions({ before: { id, updatedAt } }));
        })}>Earlier</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </>;
}

function RoomMessages({ source, actors }: { source: RoomClient; actors: readonly ActorSummary[] }) {
  const { room, status } = useSnapshot(source);
  const [messages, setMessages] = useState<Awaited<ReturnType<RoomClient["listMessages"]>>>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (status !== "live") return;
    let active = true;
    source.listMessages({ limit: 25 }).then(rows => {
      if (active) { setMessages(rows); setError(""); }
    }, err => { if (active) setError("Couldn’t load messages."); });
    return () => { active = false; };
  }, [source, room.messageCount, status]);
  return <>
    {messages.map(m => <p key={m.id}><b>{resolveActorDisplayName(m.actorId, actors)}</b> {m.text}</p>)}
    {error && <p role="alert">{error}</p>}
  </>;
}

function RoomStage({ room, client, catalog, sessionId, actors }: {
  room: RoomSummary; client: RphSessionClient; catalog?: CatalogClient; sessionId: string; actors: readonly ActorSummary[];
}) {
  const [source, set] = useState<RoomClient>();
  const [readMessages, setReadMessages] = useState<RoomMessage[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let disposed = false;
    let current: RoomClient | undefined;
    if ("openRoom" in client) {
      (client as SessionClient).openRoom(room.id).then(result => {
        if (disposed) void result.close();
        else set(current = result);
      }, err => { if (!disposed) setError("Couldn’t load messages."); });
    } else if (catalog) {
      catalog.readRooms({ id: sessionId, roomId: room.id, limit: 25 }).then(res => {
        if (!disposed) setReadMessages(res.messages ?? []);
      }, err => { if (!disposed) setError("Couldn’t load messages."); });
    }
    return () => { disposed = true; void current?.close(); };
  }, [client, catalog, sessionId, room.id, room.messageCount]);
  const memberNames = room.members.map(id => resolveActorDisplayName(id, actors));
  return <div class="room">
    <h3>{channelName({ ...room, archetype: room.archetype ?? "public" })}</h3>
    <p class="subtle">{memberNames.join(" · ")}</p>
    {Object.entries(room.parts).map(([part, text]) => <div key={part}><b>{part}</b><p>{text}</p></div>)}
    {source ? <RoomMessages source={source} actors={actors} />
      : readMessages.map(m => <p key={m.id}><b>{resolveActorDisplayName(m.actorId, actors)}</b> {m.text}</p>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

type Tab = "Context" | "Tasks" | "Details";
type Props = ChatProps & {
  library?: Library;
  title: string;
  rootId: number;
  switchActor(id: number): void;
  drafts: Map<string, string>;
};

function Divider({ side, width, min, max, resize }: {
  side: "left" | "right"; width: number; min: number; max: number; resize(value: number): void;
}) {
  const origin = useRef(0);
  const direction = side === "left" ? 1 : -1;
  const move = (value: number) => resize(Math.max(min, Math.min(max, value)));
  return <div class={"divider " + side} role="separator" aria-orientation="vertical" tabIndex={0}
    aria-label={side === "left" ? "Sessions width" : "Inspector width"}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    onPointerDown={event => {
      origin.current = width - direction * event.clientX;
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) move(origin.current + direction * event.clientX);
    }}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      move(width + (event.key === "ArrowLeft" ? -12 : 12) * direction);
    }} />;
}

export function StudioLayout(props: Props) {
  const { client, session, library, title, rootId, drafts, slots, mode = "studio" } = props;
  const wide = useMediaQuery("(min-width: 1024px)");
  const shell = useRef<HTMLDivElement>(null);
  const [roomId, setRoom] = useState<string>();
  const [panel, setPanel] = useState<Panel>();
  const [tab, setTab] = useState<Tab>("Details");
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
    const el = shell.current!;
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
  const visibleTabs: readonly Tab[] = preview ? ["Details"] : studio ? ["Details", "Context", "Tasks"] : ["Context", "Tasks"];
  const activeTab: Tab = visibleTabs.includes(tab) ? tab : visibleTabs[0];
  const activeTaskCount = preview ? 0 : Object.keys(session.taskGraph.tasks).length;

  const close = () => setPanel(undefined);
  const inspect = (next: Tab) => {
    setTab(next);
    if (desktop) setDesktopInspectorOpen(true);
    else setPanel("inspector");
  };
  const openContext = () => {
    inspect("Context");
    shell.current?.querySelector(".inspector")?.scrollTo({ top: 0, behavior: "smooth" });
  };
  function switchActor(id: number) {
    props.switchActor(id);
    close();
  }

  function chooseSeat(id: string) {
    setRoom(undefined);
    setConversation(false);
    setTab("Details");
    mux.choose(id);
    close();
  }
  const openConversation = () => {
    if (preview) mux.choose(mux.owner);
    setConversation(true);
    setRoom(undefined);
    close();
  };
  const channels = view?.visibleChannels ?? session.rooms;
  const roomList = <div class="nav-list channels" data-rph="rooms">
    {view && <button aria-pressed={stage && !roomId} onClick={() => {
      setRoom(undefined); setConversation(false); close();
    }}>All rooms</button>}
    {channels.map(r => {
      const archetype = r.archetype ?? "public";
      const name = channelName({ ...r, archetype });
      return <button key={r.id} data-channel={archetype} aria-pressed={r.id === roomId} onClick={() => {
        setRoom(r.id); setConversation(false); close();
      }}>
        <span>{name}</span>{name !== channelKinds[archetype] && <small>{channelKinds[archetype]}</small>}
      </button>;
    })}
  </div>;

  const catalog = library && <Catalog library={{ ...library, select: id => { close(); library.select(id); } }}
    hidePreviews={studio && (preview || multiple || mux.pending)} activeSessionId={isWorking && !preview ? session.id : undefined} />;
  const navigation = <nav aria-label="Library" class="library">
    {slots?.renderSidebarHeader?.() ?? (desktop && <div class="brand"><span>✧</span> RPHarness</div>)}
    {desktop && catalog}
    {!library && <div class="section-title">{title}</div>}
    {!!view?.seats.length && library && <Roster {...props} catalog={library.catalog} view={view}
      viewer={mux.viewer} choose={chooseSeat} refresh={mux.refresh} />}
    {showRoomsSection && <>
      <div class="section-title">Rooms</div>
      {roomList}
    </>}
    {!desktop && studio && <div class="actions library-links">
      <button onClick={() => inspect("Details")}>Session details</button>
      {!preview && <button onClick={openContext}>Context</button>}
    </div>}
    {showActorsSection && <>
      <div class="section-title">Conversations</div>
      <div class="nav-list">
        {session.actors.map(a => <button aria-pressed={!stage && a.conversationId === convo}
          onClick={() => { openConversation(); switchActor(a.conversationId); }} key={a.id}>
          <span class="avatar">{(cleanDisplayName(a.name) ?? "A").slice(0, 1).toUpperCase()}</span>
          {cleanDisplayName(a.name) ?? "Assistant"}
        </button>)}
      </div>
    </>}
    {!desktop && catalog}
  </nav>;

  const inspector = <aside class="inspector" aria-label="Inspector" data-rph="inspector">
    <div class="tabs">
      {visibleTabs.map(name => <button key={name} aria-pressed={name === activeTab}
        onClick={() => setTab(name)}>{name}</button>)}
      {desktop && <button class="icon inspector-close" aria-label="Collapse inspector" title="Collapse inspector"
        onClick={() => setDesktopInspectorOpen(false)}>×</button>}
    </div>
    {activeTab === "Context" ? <ContextDrawer {...props} catalog={studio && !preview ? library?.catalog : undefined} />
      : activeTab === "Tasks" ? <TaskGraph {...props} /> : <>
      <div class="lineage"><span>{branchInfo.pillLabel}</span> {title}</div>
      {library && !preview && <BranchControls {...props} library={library} view={view} />}
      {view && <Artifacts view={view} />}
      {preview ? <p class="subtle preview-hint">Only rooms and artifacts shared with this participant appear here.</p>
        : <ContextDrawer {...props} compact open={openContext} />}
    </>}
    {!preview && slots?.renderInspectorPanel?.(session)}
  </aside>;

  const showActorPill = mode === "actor" && desktop && !branch && cleanDisplayName(actor?.name);

  const gridClass = desktop
    ? (showDesktopInspector ? "studio desktop" : "studio desktop inspector-collapsed")
    : "studio mobile";

  return <div class={gridClass} ref={shell} data-rph-mode={mode}
    style={desktop ? {
      "--left": libraryWidth + "px",
      "--right": showDesktopInspector ? inspectorWidth + "px" : "0px",
    } : undefined}>
    {desktop && navigation}
    <main class="conversation">
      {desktop && <>
        <Divider side="left" width={libraryWidth} min={216} max={space - minCenter - inspectorWidth} resize={setLeft} />
        {showDesktopInspector && <Divider side="right" width={inspectorWidth} min={280} max={space - minCenter - libraryWidth} resize={setRight} />}
      </>}
      <header class="chrome">
        {!desktop && <SessionToggle open={() => setPanel("sessions")} />}
        <div class="heading">
          {renaming && library ? <form class="rename-form" onSubmit={e => {
            e.preventDefault();
            cancelRename.current = true;
            const next = draftTitle.trim();
            if (!next || next === title) { setRenaming(false); return; }
            void renameAction.run(() => library.catalog.updateSession({ id: session.id, title: next }), () => setRenaming(false));
          }}>
            <input autoFocus aria-label="Rename session" value={draftTitle}
              onInput={e => setDraftTitle(e.currentTarget.value)}
              onKeyDown={e => {
                if (e.key === "Escape") {
                  cancelRename.current = true;
                  setDraftTitle(title);
                  setRenaming(false);
                }
              }}
              onBlur={() => {
                if (cancelRename.current) { cancelRename.current = false; return; }
                const next = draftTitle.trim();
                if (!next || next === title) { setRenaming(false); return; }
                void renameAction.run(() => library.catalog.updateSession({ id: session.id, title: next }), () => setRenaming(false));
              }} />
          </form> : <>
            <h1 title={title}>{title}</h1>
            {library && !branch && !preview && <button class="icon rename-btn" aria-label="Rename session" title="Rename session"
              onClick={() => { cancelRename.current = false; setDraftTitle(title); setRenaming(true); }}>✎</button>}
          </>}
          {!preview ? <ActivityBadge session={session} /> : <Status status={session.status} />}
        </div>
        {!preview && slots?.renderHeaderBadges && <div class="badges">{slots.renderHeaderBadges(session)}</div>}
        {branch && <button class="return" onClick={() => switchActor(rootId)}>← Back</button>}
        {showActorPill && <span class="actor">{showActorPill}</span>}
        {activeTaskCount > 0 && (!desktop || !showDesktopInspector) && <button class="tasks-pill"
          onClick={() => inspect("Tasks")}>Tasks ({activeTaskCount})</button>}
        {studio && <button class="branch-label" aria-label={"Branch: " + branchInfo.label + " — open details"}
          onClick={() => inspect("Details")}>{branchInfo.pillLabel}</button>}
        {!preview && (!desktop || !showDesktopInspector) && <ContextMeter inventory={session.contextInventory} open={openContext} compact />}
      </header>
      {renameAction.error && <p role="alert">{renameAction.error}</p>}
      {(multiple || preview) && view && <Coordination view={view} viewer={mux.viewer} choose={chooseSeat}
        holds={session.holds} waitGraph={session.waitGraph} actors={session.actors} />}
      {mux.error && <div role="alert">{mux.error} <button onClick={mux.refresh}>Retry</button></div>}
      {stage ? <>
        {view && library ? <Stage key={JSON.stringify([mux.viewer, roomId])} {...props} catalog={library.catalog}
          view={view} viewer={mux.viewer} roomId={roomId} />
          : <div class="stage-loading" role="status" aria-label="Opening view" />}
        <div class="stage-actions">
          <button onClick={openConversation}>{preview ? "Exit preview" : "Open conversation"}</button>
          {(!desktop || !showDesktopInspector) && <button onClick={() => inspect("Details")}>Session details</button>}
        </div>
      </> : !view && room && mode !== "assistant" ? <>
        <div class="stage">{slots?.renderRoomStage?.(room, session)
          ?? <RoomStage key={room.id} room={room} client={client} catalog={library?.catalog} sessionId={session.id} actors={session.actors} />}</div>
        <button onClick={openConversation}>Back to conversation</button>
      </> : <>
        {multiple && <button class="back-stage" onClick={() => chooseSeat(mux.owner)}>View rooms</button>}
        <VirtualTranscript key={convo} {...props} multiplex={view ?? undefined} />
        <GateCards {...props} />
        <Composer key={"writer-" + convo} {...props} drafts={drafts} openContext={openContext} showContextMeter={showDesktopInspector} />
      </>}
    </main>
    {showDesktopInspector ? inspector : !desktop && panel && <MobileDrawerLayout panel={panel} mode={mode} close={close}>
      {panel === "sessions" ? navigation : inspector}
    </MobileDrawerLayout>}
  </div>;
}
