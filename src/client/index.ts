// PLAN §4. Framework-independent Chord client for the web kit, CLI and embedded
// hosts. Reconnect the existing host so Chord rebinds its holds without replaying calls.
import { createHost, webSocketLink, type Compression, type Link, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { catalog, type CatalogClient, type ConnectionStatus } from "./catalog/index.ts";
import { lifetime } from "./session/index.ts";
export { createCatalogClient, type CatalogClient, type ConnectionStatus } from "./catalog/index.ts";

export * from "rp-harness/contracts";
export { lifetime, openRoomClient, openSessionClient, type RoomClient, type SessionClient } from "./session/index.ts";
export { createReadPlaneSessionClient, type ReadPlaneSessionClient } from "./read-plane/index.ts";
export { createTranscriptHandle } from "./transcript/index.ts";
export type { ConversationView, EntryRecord, TaskGraph, TranscriptItem, TranscriptView } from "@earendil-works/pi-durable";
export type { Link } from "@earendil-works/chord";

export interface RphConnectOptions {
  url?: string;
  openLink?: () => Link | Promise<Link>;
  subprotocols?: string | string[];
  webSocket?: typeof WebSocket;
  compression?: Compression;
  principal?: Principal;
  reconnect?: boolean;
  signal?: AbortSignal;
  onError?: (err: unknown) => void;
}

function endpoint(input: string) {
  const url = new URL(input);
  if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol === "https:") url.protocol = "wss:";
  if (!["ws:", "wss:"].includes(url.protocol)) throw new TypeError("Invalid daemon protocol");
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path === "" ? "/chord" : path;
  url.hash = "";
  return url.href;
}

export async function connectRphDaemon(options: RphConnectOptions): Promise<CatalogClient> {
  options.signal?.throwIfAborted();
  if (!options.openLink && !options.url) throw new TypeError("connectRphDaemon requires url or openLink");
  const url = options.openLink ? undefined : endpoint(options.url!);
  const Socket = options.webSocket ?? WebSocket;
  const host = createHost<Principal>({ compression: options.compression, onError: options.onError ?? (() => {}) });
  const scope = lifetime();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 250;
  let state: ConnectionStatus = "connecting";
  let refresh: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    options.signal?.removeEventListener("abort", abort);
    scope.cancel();
    clearTimeout(timer);
    await host.close(BACKGROUND_CONTEXT);
  })();

  function abort() { void close().catch(options.onError ?? (() => {})); }

  // A suspended browser may resume long before its throttled retry fires.
  // Only take over an already scheduled retry, never race an open link.
  function wake() {
    if (timer === undefined) return;
    clearTimeout(timer);
    connect();
  }
  if (options.reconnect !== false) {
    if (typeof document !== "undefined") {
      const doc = document;
      const visible = () => { if (!doc.hidden) wake(); };
      doc.addEventListener("visibilitychange", visible);
      scope.own(() => doc.removeEventListener("visibilitychange", visible));
    }
    if (typeof window !== "undefined") {
      const browser = window;
      for (const event of ["pageshow", "online"]) {
        browser.addEventListener(event, wake);
        scope.own(() => browser.removeEventListener(event, wake));
      }
    }
  }

  function dropped() {
    if (scope.context.abortSignal?.aborted) return;
    state = options.reconnect === false ? "failed" : "disconnected";
    refresh?.();
    if (state === "failed") {
      if (!refresh) scope.cancel();
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 10000);
  }
  function attach(link: Link) {
    if (scope.context.abortSignal?.aborted) {
      link.close();
      return;
    }
    host.connect({
      send: bytes => link.send(bytes), onMessage: listener => link.onMessage(listener),
      close: () => link.close(),
      onClose: listener => link.onClose(() => { listener(); dropped(); }),
    }, { principal: options.principal ?? { kind: "server" } }, scope.context);
  }
  function connect() {
    timer = undefined;
    if (scope.context.abortSignal?.aborted) return;
    if (state !== "disconnected") state = "connecting";
    refresh?.();
    try {
      if (options.openLink) {
        const opened = options.openLink();
        if (opened instanceof Promise) {
          void opened.then(attach, error => { options.onError?.(error); dropped(); });
        } else {
          attach(opened);
        }
        return;
      }
      const socket = options.subprotocols !== undefined ? new Socket(url!, options.subprotocols) : new Socket(url!);
      attach(webSocketLink(socket));
    } catch (error) {
      options.onError?.(error);
      dropped();
    }
  }
  try {
    options.signal?.addEventListener("abort", abort, { once: true });
    await host.load([], scope.context);
    connect();
    return await catalog(host, scope, close, update => { refresh = update; }, status => {
      if (status === "live") {
        backoff = 250;
        state = "live";
      }
      return status === "disconnected" ? state : status;
    });
  } catch (error) {
    await close();
    throw error;
  }
}

export const createRphClient = connectRphDaemon;
