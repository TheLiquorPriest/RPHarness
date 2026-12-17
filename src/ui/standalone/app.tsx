// PLAN §4. The standalone shell owns its catalog and selected root. The
// embeddable chat borrows its root, and owns only branches opened from it.
import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { connectRphDaemon, type CatalogClient, type RphChatMountOptions, type RphSessionClient,
  type SessionSummary } from "rp-harness/client";
import { StudioLayout, NewSession, Status, sessionTitle, type Library } from "../desktop/StudioLayout.tsx";
import { useCatalogSnapshot, useChildSession, useSessionSnapshot } from "../hooks/useClient.ts";
import { applyThemeVars, RPH_UI_CSS } from "../styles/theme.ts";

type Options = RphChatMountOptions<ComponentChildren>;
type ChatOptions = Options & { library?: Library; title?: string; drafts?: Map<string, string> };
type StandaloneOptions = { wsUrl: string; initialSessionId?: string; theme?: Options["theme"] };

export function RphChat({ client, slots, library, title = "Conversation", drafts }: ChatOptions) {
  const rootId = client.getSnapshot().view.conversation.id;
  const [target, setTarget] = useState<number>();
  const child = useChildSession(client, target);
  const current = child?.value ?? client;
  const active = useSessionSnapshot(current);
  const local = useRef(new Map<string, string>());
  const actor = active.actors.find(a => a.conversationId === target);
  return <div class="rph">
    <StudioLayout rootId={rootId} drafts={drafts ?? local.current} library={library}
      client={current} session={active} slots={slots}
      title={child?.value ? actor?.name ?? "Branch " + target : title}
      switchActor={id => setTarget(id === rootId ? undefined : id)} />
    {target !== undefined && !child?.value && <div class="banner" role="status">
      {child?.error ?? "Opening conversation…"} <button onClick={() => setTarget(undefined)}>Back</button>
    </div>}
  </div>;
}

function Selected({ library, summary, drafts }: {
  library: Library; summary?: SessionSummary; drafts: Map<string, string>;
}) {
  const { current, catalog } = library;
  const [client, setClient] = useState<RphSessionClient>();
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let closed = false, session: RphSessionClient | undefined;
    async function open() {
      const row = summary ?? await catalog.getSession({ id: current! });
      if (!row) throw new Error("Session unavailable");
      if (closed) return;
      setTitle(sessionTitle(row));
      session = await catalog.openSession(row.id);
      if (closed) await session.close();
      else setClient(session);
    }
    void open().catch(err => { if (!closed) setError(String(err)); });
    return () => { closed = true; void session?.close(); };
  }, [catalog, current]);
  if (error) return <div class="rph landing"><p role="alert">{error}</p>
    <button onClick={() => library.select("")}>Back to sessions</button></div>;
  if (!client) return <div class="rph landing" role="status">Opening session…</div>;
  return <RphChat {...{ client, library, drafts }} title={summary ? sessionTitle(summary) : title} />;
}

function Sessions({ catalog, initialSessionId }: Pick<StandaloneOptions, "initialSessionId"> & { catalog: CatalogClient }) {
  const snapshot = useCatalogSnapshot(catalog);
  const [current, choose] = useState(() => initialSessionId ?? new URL(location.href).searchParams.get("session") ?? "");
  const drafts = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const url = new URL(location.href);
    if (current) url.searchParams.set("session", current);
    else url.searchParams.delete("session");
    if (url.href !== location.href) history.replaceState(history.state, "", url);
  }, [current]);
  const { sessions, ready, status } = snapshot;
  const fallback = sessions[0]?.id;
  useEffect(() => {
    // A catalog publication may precede the create reply. An old effect must
    // never write yesterday's selection over an explicit click or receipt.
    if (!current && ready && fallback) choose(selected => selected || fallback);
  }, [current, ready, fallback]);
  const library = { catalog, current, select: choose };
  if (current) return <Selected key={current} library={library} drafts={drafts.current}
    summary={sessions.find(s => s.id === current)} />;
  return <div class="rph landing">
    <div class="brand"><span>✧</span> RPHarness</div>
    <h1>Writing studio</h1>
    {ready ? <NewSession library={library} /> : <Status status={status} />}
  </div>;
}

export function RphStandaloneApp({ wsUrl, initialSessionId }: StandaloneOptions) {
  const [catalog, set] = useState<CatalogClient>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    connectRphDaemon({ url: wsUrl, signal }).then(value => {
      if (!signal.aborted) set(value);
    }, err => { if (!signal.aborted) setError(String(err)); });
    return () => controller.abort();
  }, [wsUrl, attempt]);
  if (catalog) return <Sessions catalog={catalog} initialSessionId={initialSessionId} />;
  return <div class="rph landing">
    {error ? <><p role="alert">{error}</p><button onClick={() => { setError(""); retry(attempt + 1); }}>Retry</button></>
      : <Status status="connecting" />}
  </div>;
}

function mount(el: HTMLElement, content: ComponentChildren, theme?: Options["theme"]) {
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

export function mountRphChat(el: HTMLElement, options: Options) {
  return mount(el, <RphChat {...options} />, options.theme);
}

export function mountStandaloneApp(el: HTMLElement, options: StandaloneOptions) {
  return mount(el, <RphStandaloneApp {...options} />, options.theme);
}
