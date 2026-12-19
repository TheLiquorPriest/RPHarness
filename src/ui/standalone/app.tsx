// PLAN §§4, 2.1.1.10 (W4). The standalone shell owns its catalog and uses the
// Read-Plane-first conversation hook (0 workers on passive reads), keeping the
// session sidebar mounted even while a selected session is loading or errored.
import { render, type ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  connectRphDaemon,
  type CatalogClient,
  type EntryProvenance,
  type RphChatMode,
  type RphChatMountOptions,
  type RphSessionClient,
  type SessionSummary,
} from "rp-harness/client";
import { cleanDisplayName } from "../components/entry-helpers.ts";
import { Catalog, StudioLayout, NewSession, Status, sessionTitle, type Library } from "../desktop/StudioLayout.tsx";
import {
  useCatalogSnapshot,
  useChildSession,
  useConversationRead,
  useMediaQuery,
  useSessionSnapshot,
} from "../hooks/useClient.ts";
import { MobileDrawerLayout, SessionToggle } from "../mobile/MobileDrawerLayout.tsx";
import { applyThemeVars, RPH_UI_CSS } from "../styles/theme.ts";

type Options = RphChatMountOptions<ComponentChildren> & { library?: Library };
type ChatOptions = Options & {
  title?: string;
  drafts?: Map<string, string>;
  provenance?: Record<string, EntryProvenance>;
};
type StandaloneOptions = {
  wsUrl: string;
  initialSessionId?: string;
  theme?: Options["theme"];
  mode?: RphChatMode;
  slots?: Options["slots"];
};

function readClientProvenance(client: RphSessionClient): Record<string, EntryProvenance> | undefined {
  return "provenance" in client ? (client as RphSessionClient & { provenance?: Record<string, EntryProvenance> }).provenance : undefined;
}

export function RphChat({ client, slots, library, title = "Conversation", drafts, mode, speakerName, models, provenance }: ChatOptions) {
  const rootId = client.getSnapshot().view.conversation.id;
  const [target, setTarget] = useState<number>();
  const child = useChildSession(client, target);
  const current = child?.value ?? client;
  const active = useSessionSnapshot(current);
  const local = useRef(new Map<string, string>());
  const actor = active.actors.find(a => a.conversationId === target);
  const resolvedProvenance = child?.value ? readClientProvenance(current) : (provenance ?? readClientProvenance(current));
  const resolvedSpeaker = child?.value ? actor?.name : speakerName;

  return <div class="rph">
    <StudioLayout
      rootId={rootId}
      drafts={drafts ?? local.current}
      library={library}
      client={current}
      session={active}
      slots={slots}
      mode={mode}
      speakerName={resolvedSpeaker}
      models={models}
      provenance={resolvedProvenance}
      title={child?.value ? cleanDisplayName(actor?.name) ?? "Conversation" : title}
      switchActor={id => setTarget(id === rootId ? undefined : id)}
    />
    {target !== undefined && !child?.value && <div class="banner" role="status">
      {child?.error ?? "Opening conversation…"} <button onClick={() => setTarget(undefined)}>Back</button>
    </div>}
  </div>;
}

function ShellFallback({ library, message, isError, slots, mode }: {
  library: Library; slots?: Options["slots"]; mode: RphChatMode; message: string; isError: boolean;
}) {
  const wide = useMediaQuery("(min-width: 1024px)");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const nav = <nav aria-label="Library" class="library">
    {slots?.renderSidebarHeader?.() ?? (wide && <div class="brand"><span>✧</span> RPHarness</div>)}
    <Catalog hidePreviews library={{ ...library, select: id => { setDrawerOpen(false); library.select(id); } }} />
  </nav>;

  return <div class="rph">
    <div class={wide ? "studio desktop inspector-collapsed" : "studio mobile"}>
      {wide && nav}
      <main class="conversation">
        <header class="chrome">
          {!wide && <SessionToggle open={() => setDrawerOpen(true)} />}
          <div class="heading"><h1>RPHarness</h1></div>
        </header>
        <div class="fallback-body">
          {isError ? <><p role="alert">{message}</p><button onClick={() => library.select("")}>Back to sessions</button></>
            : <p class="subtle" role="status">{message}</p>}
        </div>
      </main>
      {!wide && drawerOpen && <MobileDrawerLayout panel="sessions" mode={mode} close={() => setDrawerOpen(false)}>{nav}</MobileDrawerLayout>}
    </div>
  </div>;
}

function Selected({ library, summary, drafts, mode, slots }: {
  slots?: Options["slots"];
  library: Library; summary?: SessionSummary; drafts: Map<string, string>; mode: RphChatMode;
}) {
  const { current, catalog } = library;
  const { client, read, loading, error } = useConversationRead(catalog, current);
  if (error) return <ShellFallback mode={mode} slots={slots} library={library} message={error} isError />;
  if (loading || !client) return <ShellFallback mode={mode} slots={slots} library={library} message="Loading conversation…" isError={false} />;
  const row = summary ?? read?.session;
  return <RphChat
    client={client}
    slots={slots}
    library={library}
    drafts={drafts}
    mode={mode}
    provenance={read?.provenance}
    title={sessionTitle(row)}
  />;
}

function parseModeParam(): RphChatMode | undefined {
  if (typeof location === "undefined") return undefined;
  const raw = new URL(location.href).searchParams.get("mode");
  if (raw === "assistant" || raw === "actor" || raw === "studio") return raw;
  return undefined;
}

function Sessions({ catalog, initialSessionId, mode, slots }: Pick<StandaloneOptions, "initialSessionId" | "mode" | "slots"> & { catalog: CatalogClient }) {
  const snapshot = useCatalogSnapshot(catalog);
  const [current, choose] = useState(() => initialSessionId ?? new URL(location.href).searchParams.get("session") ?? "");
  const drafts = useRef(new Map<string, string>());
  const parents = useRef(new Map<string, string>());
  const resolvedMode = mode ?? parseModeParam() ?? "studio";

  useLayoutEffect(() => {
    const url = new URL(location.href);
    if (current) url.searchParams.set("session", current);
    else url.searchParams.delete("session");
    if (url.href !== location.href) history.replaceState(history.state, "", url);
  }, [current]);
  const { sessions, ready, status } = snapshot;
  const fallback = sessions[0]?.id;
  useEffect(() => {
    if (!current && ready && fallback) choose(selected => selected || fallback);
  }, [current, ready, fallback]);
  const library = { catalog, current, select: choose, parents: parents.current };
  if (current) return <Selected key={current} library={library} drafts={drafts.current}
    slots={slots} mode={resolvedMode} summary={sessions.find(s => s.id === current)} />;
  return <div class="rph landing">
    <div class="brand"><span>✧</span> RPHarness</div>
    <h1>Writing studio</h1>
    {ready ? <NewSession library={library} /> : <Status status={status} />}
  </div>;
}

export function RphStandaloneApp({ wsUrl, initialSessionId, mode, slots }: StandaloneOptions) {
  const [catalog, set] = useState<CatalogClient>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    connectRphDaemon({ url: wsUrl, signal }).then(value => {
      if (!signal.aborted) set(value);
    }, err => { if (!signal.aborted) setError("Couldn’t connect to the session library."); });
    return () => controller.abort();
  }, [wsUrl, attempt]);
  if (catalog) return <Sessions slots={slots} catalog={catalog} initialSessionId={initialSessionId} mode={mode} />;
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
