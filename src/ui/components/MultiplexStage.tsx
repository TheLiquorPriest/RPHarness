// CONTRACT-SPEC §§2.2,9.3. Keep seat previews on Pi Multiplex's read plane.
// The owner's transcript, gates and draft are separate from the projected stage.
import { useEffect, useState } from "preact/hooks";
import type { CatalogClient, SessionSnapshot } from "rp-harness/client";
import type { Library } from "../desktop/StudioLayout.tsx";
import { useAction, useSnapshot, type ChatProps } from "../hooks/useClient.ts";
import { cleanDisplayName, humanSessionTitle } from "./entry-helpers.ts";
import { Prose } from "./EntryRow.tsx";
import {
  artifactSegments, channelKinds, channelName, coordination, defaultSeat, forkRehearsal, lineage, promote,
  retrySeat, roomSummary, seatHealth, seatKinds, seatName, seatStatus, stageMessages, type View,
} from "./multiplex.ts";

export function useMultiplex(session: SessionSnapshot, catalog?: CatalogClient) {
  const { id, status, multiplexSummary } = session;
  const owner = defaultSeat(session);
  const [target, setTarget] = useState<{ id: string; owner: string; seat: string }>();
  const viewer = target?.id === id && target.owner === owner ? target.seat : owner;
  const [page, setPage] = useState<{ key: string; view?: View | null; error?: string }>();
  const [revision, update] = useState(0);
  const refresh = () => update(n => n + 1);
  const available = Boolean(catalog?.readMultiplexView);
  const key = JSON.stringify([id, viewer]);
  const current = available && page?.key === key ? page : undefined;
  const preview = available && viewer !== owner;
  useEffect(() => {
    if (!catalog?.readMultiplexView || status !== "live") return;
    let current = true;
    const load = () => {
      if (document.hidden) return;
      void catalog.readMultiplexView({ id, viewerSeatId: viewer }).then(view => {
        if (current) setPage({ key, view });
      }, () => { if (current) setPage({ key, error: "Couldn’t load the rooms." }); });
    };
    load();
    const visible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => { current = false; document.removeEventListener("visibilitychange", visible); };
  }, [catalog, key, status, revision, multiplexSummary, session.rooms]);
  const view = current?.view;
  const pending = available && !current && status === "live";
  const error = current?.error ?? (preview && current?.view === null ? "This view is no longer available." : "");
  return { viewer, owner, preview, pending, error, view, refresh,
    choose(seat: string) {
      if (seat === viewer) refresh();
      else setTarget({ id, owner, seat });
    } };
}

export function Roster({ view, viewer, choose, client, catalog, refresh }: Pick<ChatProps, "client"> & {
  view: View; viewer: string; choose(id: string): void; catalog: CatalogClient; refresh(): void;
}) {
  const { run, busy, error } = useAction();
  const [retried, setRetried] = useState<{ id: string; source: View }>();
  const seats = seatHealth(view);
  return <section class="roster" data-rph="seats">
    <div class="section-title">Participants <span>{view.seats.length}</span></div>
    {seats.map(seat => {
      const name = seatName(seat);
      const fault = seat.status === "faulted";
      return <div class="seat" key={seat.id}>
        <button class="view-seat" aria-pressed={viewer === seat.id} aria-label={"View as: " + name}
          title={"View as: " + name} onClick={() => choose(seat.id)}>
          <span class="avatar" data-kind={seat.kind}>{name.slice(0, 1).toUpperCase()}</span>
          <span><strong>{name}</strong><small>{seatKinds[seat.kind]}</small></span>
          <small class={fault ? "seat-fault" : "seat-state"}>
            {seat.status === "running" && <i class="pulse" />}{seatStatus(seat)}
          </small>
        </button>
        {fault && seat.kind === "external" && <button class="seat-retry" disabled={busy}
          title={"Retry " + name} onClick={() => run(
            () => retrySeat(catalog, client, seat.id).finally(refresh),
            () => setRetried({ id: seat.id, source: view }),
          )}>Retry</button>}
      </div>;
    })}
    {retried && retried.source !== view && seats.some(s => s.id === retried.id && s.status === "faulted") &&
      <p role="status" class="subtle">Still unavailable. Check the external connection.</p>}
    {error && <p role="alert">Couldn’t retry. Check the connection and try again.</p>}
  </section>;
}

export function Coordination({ view, viewer, choose, holds, waitGraph, actors }: {
  view: View; viewer: string; choose(id: string): void;
  holds?: SessionSnapshot["holds"]; waitGraph?: SessionSnapshot["waitGraph"]; actors: SessionSnapshot["actors"];
}) {
  const lines = coordination(view, { holds, waitGraph, actors });
  return <div class="coordination" data-rph="coordination">
    <label class="perspective">
      <span>Viewing as: {seatName(view.seats.find(s => s.id === viewer))} ⌄</span>
      <select aria-label="View as" value={viewer} onChange={e => choose(e.currentTarget.value)}>
        {view.seats.map(seat => <option key={seat.id} value={seat.id}>{seatName(seat)}</option>)}
      </select>
    </label>
    <span role="status" title={lines.join(" · ")}>{lines.join(" · ")}</span>
  </div>;
}

export function Artifacts({ view }: { view: View }) {
  if (!view.artifacts.length) return null;
  return <section class="artifacts" data-rph="artifacts">
    <div class="section-title">Artifacts <span>{view.artifacts.length}</span></div>
    {view.artifacts.map(a => <ArtifactCard key={a.id} artifact={a} view={view} />)}
  </section>;
}

function ArtifactCard({ artifact: a, view }: { artifact: View["artifacts"][number]; view: View }) {
  const [open, toggle] = useState(false);
  return <details onToggle={e => toggle(e.currentTarget.open)}>
      <summary>
        <strong>{cleanDisplayName(a.kind)?.replaceAll("_", " ") ?? "Document"}</strong>
        <small>{artifactSegments(a).map(segment => <span key={segment}>{segment}</span>)}</small>
      </summary>
      {open && <ArtifactParts artifact={a} view={view} />}
    </details>;
}

function ArtifactParts({ artifact, view }: { artifact: View["artifacts"][number]; view: View }) {
  const [limit, show] = useState(5);
  return <>
    {artifact.parts.slice(0, limit).map((part, i) => <section key={part.partId}>
        <b>Part {i + 1} · {seatName(view.seats.find(s => s.id === part.authorSeatId))}</b>
        <Prose text={part.content} />
    </section>)}
    {artifact.parts.length > limit && <button onClick={() => show(limit + 5)}>More parts</button>}
  </>;
}

export function Stage({ view, roomId, viewer, catalog, session, slots }: Pick<ChatProps, "session" | "slots"> & {
  view: View; roomId?: string; viewer: string; catalog: CatalogClient;
}) {
  const channel = view.visibleChannels.find(c => c.id === roomId);
  const [selected, setSelected] = useState<{ source: View; page: View | null }>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!channel) return;
    let active = true;
    void catalog.readMultiplexView({ id: session.id, viewerSeatId: viewer, channelId: channel.id })
      .then(page => { if (active) setSelected({ source: view, page }); },
        () => { if (active) setSelected({ source: view, page: null }); });
    return () => { active = false; };
  }, [view, channel, session.id, viewer, catalog, attempt]);
  const page = channel ? (selected?.source === view ? selected.page : undefined) : view;
  if (page === undefined) return <div class="stage-loading" aria-label="Opening room" role="status" />;
  if (!page || (channel && !page.visibleChannels.length)) return <div role="alert">Room unavailable.
    <button onClick={() => retry(n => n + 1)}>Retry</button></div>;
  const messages = stageMessages(page);
  // Host stage overrides take a full session snapshot. Keep owner data out of seat previews.
  const room = channel && viewer === defaultSeat(session)
    ? session.rooms.find(r => r.id === channel.id) ?? roomSummary(channel) : undefined;
  return <div class="stage" data-rph="stage" role="region" aria-label="Room messages" tabIndex={0}>
    <div class="pages">
      <div class="stage-title">
        <h2>{channel ? channelName(channel) : "Across rooms"}</h2>
        <small>{messages.length} recent {messages.length === 1 ? "message" : "messages"}</small>
      </div>
      {(room && slots?.renderRoomStage?.(room, session)) ?? <>
        {messages.map(m => <article key={m.key} class="room-message" data-channel={m.channel.archetype}>
          <div class="byline">
            <strong>{m.name}{m.kind === "external" ? " · ACP" : ""}</strong>
            <span class="channel-tag">{channelName(m.channel)}</span>
            <time>{m.timestamp}</time>
          </div>
          <Prose text={m.text} />
        </article>)}
        {!messages.length && <p class="subtle">No messages here yet. Choose another room or participant.</p>}
      </>}
    </div>
  </div>;
}

export function BranchControls({ library, client, session, view, title }: Pick<ChatProps, "client" | "session"> & {
  library: Library; view?: View | null; title: string;
}) {
  const { catalog, select, parents } = library;
  const { sessions } = useSnapshot(catalog);
  const branch = lineage(session.multiplexSummary);
  const [chosen, choose] = useState("");
  const [confirm, setConfirm] = useState(false);
  const { run, busy, error } = useAction();
  const disabled = busy || session.status !== "live";
  const parent = branch.parent ?? parents?.get(session.id);
  const target = parent ?? chosen;
  return <div class="branches">
    {(branch.disposition === "live" || branch.disposition === "rehearsal") && <button disabled={disabled} onClick={() => run(async () => {
      const child = await forkRehearsal(catalog, client, title);
      parents?.set(child, session.id);
      select(child);
    })}>Fork rehearsal</button>}
    {branch.disposition === "rehearsal" && <>
      {!parent && <select aria-label="Original session" value={chosen} onChange={e => choose(e.currentTarget.value)}>
        <option value="">Choose original session</option>
        {sessions.filter(s => s.id !== session.id).map(s => <option value={s.id} key={s.id}>{humanSessionTitle(s)}</option>)}
      </select>}
      <button disabled={disabled || !target || !view?.artifacts.length} onClick={() => view && run(
        () => promote(catalog, target, session.id, view.artifacts), () => select(target))}>Promote artifacts</button>
      {confirm ? <>
        <button disabled={disabled} onClick={() => run(async () => {
          if (await client.discardBranch({}) !== "discarded") return false;
          select(target || sessions.find(row => row.id !== session.id)?.id || "");
        })}>Confirm discard</button>
        <button onClick={() => setConfirm(false)}>Cancel</button>
      </> : <button disabled={disabled} onClick={() => setConfirm(true)}>Discard rehearsal</button>}
    </>}
    {error && <p role="alert">Couldn’t update the rehearsal. Check the original session and try again.</p>}
  </div>;
}
