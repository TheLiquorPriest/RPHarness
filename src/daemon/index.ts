// PLAN §§2.1,4,6. Embeddable Chord HTTP and WebSocket daemon. Only the catalog
// lives here. Pi storage, model calls and even legacy inspection run out of process.
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHost, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { nodeCompression } from "@earendil-works/chord/compression";
import { ServerKind, SessionContract, type MigrationReport } from "rp-harness/contracts";
import type { McpDomainAction, McpServerBackend } from "../protocols/index.ts";
import { SessionCatalog } from "./catalog/index.ts";
import { serve } from "./http/server.ts";
import { discoverAndIndexLegacy } from "./migrate/sqlite-migrator.ts";
import { prebuiltSupervisor } from "./workers/prebuilt-supervisor.ts";
import { Cell, type Start, type SupervisorOptions, type WorkerSupervisor } from "./workers/supervisor.ts";

export type RphDaemonOptions = {
  dataDir: string;
  host?: string;
  port?: number;
  workerMode?: "plugins" | "prebuilt";
  workerBundlePath?: string;
  workerEntry?: string;
  uiBundlePath?: string;
  pluginRoots?: string[];
  idleMs?: number;
  faux?: Start["faux"];
  model?: Start["model"];
  providers?: string[];
  guidanceLayers?: string[];
  mcp?: { backend?: McpServerBackend; namespace?: string; actions?: readonly McpDomainAction[] };
  onError?(error: unknown): void;
};
export type RphDaemonHandle = Awaited<ReturnType<typeof createRphDaemon>>;
export { SessionCatalog, discoverAndIndexLegacy };
export type { WorkerSupervisor } from "./workers/supervisor.ts";

// Loading the builder only in source installations keeps esbuild out of both
// prebuilt entries, including when the bundler follows literal dynamic imports.
async function supervisor(mode: string, options: SupervisorOptions): Promise<WorkerSupervisor> {
  if (mode === "prebuilt") return prebuiltSupervisor(options, ctx);
  const url = new URL("./workers/plugin-supervisor.ts", import.meta.url);
  const module: typeof import("./workers/plugin-supervisor.ts") = await import(url.href);
  return module.pluginSupervisor(options);
}

export async function createRphDaemon(options: RphDaemonOptions) {
  const started = performance.now();
  const { workerMode = "plugins", onError = () => {} } = options;
  const catalog = await SessionCatalog.open(options.dataDir);
  const hostInstance = createHost<Principal>({
    address: ServerKind({}), principal: { kind: "server" }, compression: nodeCompression, onError,
  });
  const controller = new AbortController();
  const deleting = new Map<string, Promise<boolean>>();
  let workers: WorkerSupervisor | undefined;
  let http: Awaited<ReturnType<typeof serve>> | undefined;
  let closing: Promise<void> | undefined;
  let scanning: Promise<MigrationReport> | undefined;
  const ready = new Cell(false);

  function migrateLegacy() {
    if (controller.signal.aborted) return Promise.reject<MigrationReport>(new Error("daemon_closed"));
    if (scanning) return scanning;
    ready.set(false);
    scanning = discoverAndIndexLegacy(catalog.dataDir, catalog, options.workerBundlePath, controller.signal)
      .finally(() => { scanning = undefined; ready.set(true); });
    return scanning;
  }

  function status() {
    return { ok: true, version: "2.1.1", pid: process.pid, workerMode,
      uptimeMs: Math.floor(performance.now() - started), workers: workers!.state() };
  }

  function remove(id: string) {
    const pending = deleting.get(id);
    if (pending) return pending;
    const removal = (async () => {
      if (!await catalog.getSession(id)) return false;
      const { dbPath, meta } = await catalog.location(id);
      await workers!.stop(id, ctx);
      // A legacy seat can also contain unrelated chats, jobs, or the backup.
      if (!meta.legacy && dbPath === join(catalog.dataDir, "sessions", id, "session.sqlite"))
        await rm(dirname(dbPath), { recursive: true, force: true });
      return catalog.deleteSession(id);
    })().finally(() => deleting.delete(id));
    deleting.set(id, removal);
    return removal;
  }

  async function retry(id: string) {
    if (deleting.has(id) || !await catalog.getSession(id)) return false;
    await workers!.retry(id, ctx);
    // A failed address can have lost its last holder. Reopen even in that case.
    const ref = await hostInstance.get(SessionContract, { id }, ctx);
    try { await ref.ping({}, ctx); } finally { ref.release(); }
    return true;
  }

  function close() {
    return closing ??= (async () => {
      controller.abort();
      try {
        await http?.close();
      } finally {
        await Promise.allSettled([...deleting.values(), scanning]);
        try { await workers?.close(ctx); }
        finally {
          try { await hostInstance.close(ctx); } finally { await catalog.close(); }
        }
      }
    })();
  }

  try {
    const siblingWorker = fileURLToPath(new URL("./rph-worker.js", import.meta.url));
    const workerBundlePath = options.workerBundlePath ?? (workerMode === "prebuilt" && existsSync(siblingWorker) ? siblingWorker : undefined);
    workers = await supervisor(workerMode, {
      host: hostInstance, catalog, onError, idleMs: options.idleMs, pluginRoots: options.pluginRoots,
      workerEntry: options.workerEntry, workerBundlePath,
      async start(id) {
        const { dbPath, meta } = await catalog.location(id);
        if (deleting.has(id) || controller.signal.aborted) throw new Error("session_unavailable");
        return { id, dbPath, dataDir: catalog.dataDir,
          ...(typeof meta.conversationId === "number" ? { conversationId: meta.conversationId } : {}),
          ...(options.model ? { model: options.model } : {}), ...(options.faux ? { faux: options.faux } : {}) };
      },
    });
    await workers.build();
    http = await serve({ host: hostInstance, workers, catalog, ready, status, migrateLegacy, remove, retry,
      providers: options.providers ?? (options.faux ? ["faux"] : []),
      guidanceLayers: options.guidanceLayers ?? [], mcp: options.mcp, uiBundlePath: options.uiBundlePath, onError,
    }, { host: options.host ?? "127.0.0.1", port: options.port ?? 0 });
    const { host, port } = http;
    const address = (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
    void migrateLegacy().catch(onError);
    return { url: "http://" + address, host, port, wsUrl: "ws://" + address + "/chord",
      catalog, workers, hostInstance, status, migrateLegacy, close };
  } catch (error) {
    await close();
    throw error;
  }
}
