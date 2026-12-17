// PLAN §4. The studio and narrow drawer share the same mounted reader, gates and
// writer. Only the surrounding catalog and inspector change with available space.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CatalogClient, ConnectionStatus, RoomClient, RoomSummary, RphSessionClient,
  SessionClient, SessionSummary } from "rp-harness/client";
import { useAction, useMediaQuery, useSnapshot, type ChatProps } from "../hooks/useClient.ts";
import { Composer, GateCards } from "../components/Composer.tsx";
import { TaskGraph, VirtualTranscript } from "../components/VirtualTranscript.tsx";
import { ContextDrawer, ContextMeter, MobileDrawerLayout, SessionToggle, type Panel } from "../mobile/MobileDrawerLayout.tsx";

export type Library = {
  catalog: CatalogClient;
  current?: string;
  select(id: string): void;
};
export function sessionTitle(row?: SessionSummary) {
  return row?.title.trim() || (row ? "Session " + row.id.slice(0, 6) : "Conversation");
}

export function Status({ status }: { status: ConnectionStatus }) {
  const label = { live: "Live", connecting: "Connecting", disconnected: "Reconnecting", failed: "Unavailable" }[status];
  return <span class={"status " + status} role="status" aria-label={label}>
    <i class="dot" /> <span>{label}</span>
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

function Catalog({ library }: { library: Library }) {
  const { sessions, workers } = useSnapshot(library.catalog);
  const [search, filter] = useState("");
  const [page, setPage] = useState<SessionSummary[]>();
  const { busy, run, error } = useAction();
  const rows = page ?? sessions;
  const visible = rows.filter(row => sessionTitle(row).toLowerCase().includes(search.toLowerCase()));
  const last = rows.at(-1);
  return <>
    <NewSession library={library} />
    <input class="search" placeholder="Search sessions" type="search" aria-label="Search sessions"
      value={search} onInput={e => filter(e.currentTarget.value)} />
    <div class="section-title">Sessions</div>
    <div class="session-list">
      {visible.map(row => <button key={row.id} aria-current={library.current === row.id ? "page" : undefined}
        onClick={() => library.select(row.id)}>
        <i class={"dot " + workers[row.id]?.status} /><span>{sessionTitle(row)}</span>
      </button>)}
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

function RoomMessages({ source }: { source: RoomClient }) {
  const { room, status } = useSnapshot(source);
  const [messages, setMessages] = useState<Awaited<ReturnType<RoomClient["listMessages"]>>>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (status !== "live") return;
    let active = true;
    source.listMessages({ limit: 25 }).then(rows => {
      if (active) { setMessages(rows); setError(""); }
    }, err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [source, room.messageCount, status]);
  return <>
    {messages.map(m => <p key={m.id}><b>{m.actorId}</b> {m.text}</p>)}
    {error && <p role="alert">{error}</p>}
  </>;
}

function RoomStage({ room, client }: { room: RoomSummary; client: RphSessionClient }) {
  const [source, set] = useState<RoomClient>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!("openRoom" in client)) return;
    let disposed = false, current: RoomClient | undefined;
    (client as SessionClient).openRoom(room.id).then(result => {
      if (disposed) void result.close();
      else set(current = result);
    }, err => { if (!disposed) setError(String(err)); });
    return () => { disposed = true; void current?.close(); };
  }, [client, room.id]);
  return <div class="room">
    <p class="subtle">{room.members.join(" · ")}</p>
    {Object.entries(room.parts).map(([part, text]) => <div><b>{part}</b><p>{text}</p></div>)}
    {source && <RoomMessages source={source} />}
    {error && <p role="alert">{error}</p>}
  </div>;
}

const tabs = ["Context", "Tasks", "Rooms"] as const;
type Tab = typeof tabs[number];
type Props = ChatProps & {
  library?: Library; title: string; rootId: number;
  switchActor(id: number): void; drafts: Map<string, string>;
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
  const { client, session, library, title, rootId, drafts, slots } = props;
  const wide = useMediaQuery("(min-width: 1024px)");
  const shell = useRef<HTMLDivElement>(null);
  const [roomId, setRoom] = useState<string>();
  const [panel, setPanel] = useState<Panel>();
  const [tab, setTab] = useState<Tab>("Context");
  const [space, setSpace] = useState(0);
  const [left, setLeft] = useState(252);
  const [right, setRight] = useState(312);
  useLayoutEffect(() => {
    const el = shell.current!;
    const resize = () => setSpace(el.clientWidth);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const desktop = wide && space >= 1024;
  const libraryWidth = Math.min(left, space - 710);
  const inspectorWidth = Math.min(right, space - libraryWidth - 430);
  const convo = session.view.conversation.id;
  const branch = convo !== rootId;
  const actor = session.actors.find(a => a.conversationId === convo);
  const room = session.rooms.find(r => r.id === roomId);
  const close = () => setPanel(undefined);
  const inspect = (next: Tab) => { setTab(next); setPanel("inspector"); };
  const openContext = () => {
    inspect("Context");
    shell.current?.querySelector(".inspector")?.scrollTo({ top: 0, behavior: "smooth" });
  };
  function switchActor(id: number) {
    props.switchActor(id);
    close();
  }
  const rooms = <div class="nav-list">
    {session.rooms.map(r => <button aria-pressed={r.id === roomId} onClick={() => {
      setRoom(r.id); inspect("Rooms");
    }}>{r.id} <small>{r.messageCount}</small></button>)}
    {!session.rooms.length && <p class="subtle">No rooms yet</p>}
  </div>;

  const navigation = <nav aria-label="Library" class="library">
    {desktop && <div class="brand"><span>✧</span> RPHarness</div>}
    {library ? <Catalog library={{ ...library, select: id => { close(); library.select(id); } }} />
      : <div class="section-title">{title}</div>}
    <div class="section-title">Actors</div>
    <div class="nav-list">
      {session.actors.map(a => <button aria-pressed={a.conversationId === convo}
        onClick={() => switchActor(a.conversationId)} key={a.id}>
        <span class="avatar">{a.name.slice(0, 1).toUpperCase()}</span>{a.name}
      </button>)}
      {!session.actors.length && <p class="subtle">No actors yet</p>}
    </div>
    <div class="section-title">Rooms</div>{rooms}
  </nav>;

  const inspector = <aside class="inspector" aria-label="Live inspector">
    <div class="tabs">{tabs.map(name => <button aria-pressed={name === tab}
      onClick={() => setTab(name)}>{name}</button>)}</div>
    {tab === "Context" ? <ContextDrawer {...props} /> : tab === "Tasks" ?
      <TaskGraph {...props} /> : <>{rooms}{room && (slots?.renderRoomStage?.(room, session)
        ?? <RoomStage key={room.id} room={room} client={client} />)}</>}
  </aside>;

  return <div class={"studio " + (desktop ? "desktop" : "mobile")} ref={shell}
    style={desktop ? { "--left": libraryWidth + "px", "--right": inspectorWidth + "px" } : undefined}>
    {desktop && navigation}
    <main class="conversation">
      {desktop && <>
        <Divider side="left" width={libraryWidth} min={216} max={space - 430 - inspectorWidth} resize={setLeft} />
        <Divider side="right" width={inspectorWidth} min={280} max={space - 430 - libraryWidth} resize={setRight} />
      </>}
      <header class="chrome">
        {!desktop && <SessionToggle open={() => setPanel("sessions")} />}
        <div class="heading"><h1 title={title}>{title}</h1><Status status={session.status} /></div>
        {slots?.renderHeaderBadges && <div class="badges">{slots.renderHeaderBadges(session)}</div>}
        {branch ? <button class="return" onClick={() => switchActor(rootId)}>← Lead</button>
          : desktop && actor && <span class="actor">{actor.name}</span>}
        {!desktop && <ContextMeter inventory={session.contextInventory} open={openContext} compact />}
      </header>
      <VirtualTranscript key={convo} {...props} />
      <GateCards {...props} />
      <Composer key={"writer-" + convo} {...props} drafts={drafts} openContext={openContext} />
    </main>
    {desktop ? inspector : panel && <MobileDrawerLayout panel={panel} close={close}>
      {panel === "sessions" ? navigation : inspector}
    </MobileDrawerLayout>}
  </div>;
}
