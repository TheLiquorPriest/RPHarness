// PLAN §§2.1,6, 2.1.1.9. Prebuilt worker process over V8 IPC (zero large env blobs).
// Connects each session's Chord Host BEFORE heavy SQLite open so heartbeats stay alive
// during multi-GB database hydration, and shares one processLock + DatabaseRuntime across
// all sessions multiplexing on the same canonical dbPath.
import { createHost, type Host, type Principal } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/chord/context";
import { processLock } from "@earendil-works/chord/workers/child";
import { SessionKind } from "rp-harness/contracts";
import { discoverChild } from "../migrate/discover.ts";
import { openDatabaseRuntime, type DatabaseRuntime } from "./session-runtime.ts";
import {
  canonicalDbPath,
  createMuxLink,
  formatChordError,
  type FromWorkerMsg,
  type Start,
  type ToWorkerMsg,
} from "./supervisor.ts";

type ActiveSession = {
  channelId: string;
  sessionId: string;
  host: Host<Principal>;
  controller: AbortController;
  deliver(bytes: Uint8Array): void;
  endLink(): void;
  detachRuntime?: () => void;
  stopActivityWatch?: () => Promise<unknown>;
  closed: boolean;
};

function send(msg: FromWorkerMsg) {
  if (!process.connected) return;
  try { process.send!(msg, () => {}); } catch { /* channel closed */ }
}

async function runPrebuiltWorker() {
  const rootController = new AbortController();
  const rootCtx = withAbortSignal(rootController.signal, ctx);
  const shutdownDone = Promise.withResolvers<void>();
  const stopAll = () => {
    if (!rootController.signal.aborted) {
      rootController.abort();
      shutdownDone.resolve();
    }
  };
  process.once("disconnect", stopAll);
  process.once("SIGTERM", stopAll);
  process.once("SIGINT", stopAll);

  const sessions = new Map<string, ActiveSession>();
  let dbKey: string | undefined;
  let lock: Awaited<ReturnType<typeof processLock>> | undefined;
  let dbRuntime: DatabaseRuntime | undefined;
  let dbRuntimePromise: Promise<DatabaseRuntime> | undefined;
  let stopBusyWatch: (() => Promise<unknown>) | undefined;
  let openingCount = 0;
  let lastIdle: boolean | undefined;

  function reportIdle() {
    if (rootController.signal.aborted) return;
    let active = openingCount + (dbRuntime?.busy.value.tasks ?? 0);
    for (const s of sessions.values()) {
      const { references, jobs, calls, lingering } = s.host.activity.value;
      active += references + jobs + calls + lingering;
    }
    const idle = active === 0;
    if (lastIdle !== idle) {
      lastIdle = idle;
      send({ kind: "idle", idle });
    }
  }

  async function ensureDbRuntime(start: Start): Promise<DatabaseRuntime> {
    if (dbRuntime) return dbRuntime;
    if (!dbRuntimePromise) {
      dbKey = canonicalDbPath(start.dbPath);
      dbRuntimePromise = (async () => {
        lock = await processLock(dbKey!, rootCtx);
        const rt = await openDatabaseRuntime(start, rootCtx);
        dbRuntime = rt;
        const watch = await rt.busy.watch(rootCtx);
        watch.start(async () => reportIdle());
        stopBusyWatch = () => watch.stop();
        return rt;
      })();
    }
    return dbRuntimePromise;
  }

  async function closeSession(channelId: string, error?: string) {
    const entry = sessions.get(channelId);
    if (!entry || entry.closed) return;
    entry.closed = true;
    sessions.delete(channelId);
    entry.controller.abort();
    try { await entry.stopActivityWatch?.(); } catch { /* ignore */ }
    try { await entry.host.close(ctx); } catch { /* ignore */ }
    entry.detachRuntime?.();
    entry.endLink();
    send({ kind: "closed", channelId, ...(error ? { error } : {}) });
    reportIdle();
  }

  function handleOpen(channelId: string, start: Start) {
    if (rootController.signal.aborted) return;
    openingCount++;
    reportIdle();
    const sessionController = new AbortController();
    const sessionCtx = withAbortSignal(
      AbortSignal.any([rootController.signal, sessionController.signal]),
      ctx,
    );
    const mux = createMuxLink(
      bytes => send({ kind: "frame", channelId, bytes }),
      () => { void closeSession(channelId); },
    );
    const host = createHost<Principal>({
      address: SessionKind({ id: start.id }),
      principal: { kind: "worker", session: start.id },
      compression: nodeCompression,
      onError() {},
    });
    const entry: ActiveSession = {
      channelId,
      sessionId: start.id,
      host,
      controller: sessionController,
      deliver: mux.deliver,
      endLink: mux.end,
      closed: false,
    };
    sessions.set(channelId, entry);

    // Connect Chord IMMEDIATELY before processLock/SQLite open so hello + heartbeats
    // stay alive while a multi-GB legacy database hydrates; incoming holds wait for host.load().
    host.connect(mux.link, { principal: { kind: "server" }, trusted: true }, sessionCtx);

    void (async () => {
      try {
        const rt = await ensureDbRuntime(start);
        if (entry.closed || sessionCtx.abortSignal?.aborted) return;
        const attached = await rt.attachSession(start, sessionCtx, { getHost: () => host });
        entry.detachRuntime = attached.detach;
        if (entry.closed || sessionCtx.abortSignal?.aborted) return;
        const sent = await host.load([{ name: "rph.worker", facet: attached.facet }], sessionCtx);
        if (sent.failed.length) throw sent.failed[0].error;
        rt.resume();
        const watch = await host.activity.watch(sessionCtx);
        watch.start(async () => reportIdle());
        entry.stopActivityWatch = () => watch.stop();
      } catch (error) {
        if (!entry.closed) await closeSession(channelId, formatChordError(error));
      } finally {
        openingCount = Math.max(0, openingCount - 1);
        reportIdle();
      }
    })();
  }

  process.on("message", (raw: unknown) => {
    const msg = raw as ToWorkerMsg | null;
    if (!msg || typeof msg !== "object" || typeof msg.kind !== "string") return;
    if (msg.kind === "shutdown") {
      stopAll();
      return;
    }
    if (msg.kind === "open") {
      handleOpen(msg.channelId, msg.start);
      return;
    }
    if (msg.kind === "frame") {
      const entry = sessions.get(msg.channelId);
      if (entry && msg.bytes instanceof Uint8Array) entry.deliver(msg.bytes);
      return;
    }
    if (msg.kind === "close") {
      void closeSession(msg.channelId);
    }
  });

  await shutdownDone.promise;
  try {
    await Promise.allSettled([...sessions.keys()].map(ch => closeSession(ch)));
    await stopBusyWatch?.().catch(() => {});
    if (dbRuntimePromise) {
      const rt = await dbRuntimePromise.catch(() => undefined);
      if (rt) await rt.close(ctx);
    }
  } finally {
    await lock?.release().catch(() => {});
  }
}

if (process.argv[2] === "--discover") {
  await discoverChild(process.argv[3]);
  process.disconnect!();
} else {
  await runPrebuiltWorker();
  process.exit(0);
}
