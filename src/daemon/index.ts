// PLAN §§2.1,4,6, 2.1.1.10. Embeddable Chord HTTP and WebSocket daemon on PostgreSQL.
// Hosts the PostgreSQL SessionCatalog, <5ms worker-free Read Plane, non-destructive
// one-way SQLite migrator, and lazy Execution-Plane SessionWorker supervision.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHost, type Link, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { nodeCompression } from "@earendil-works/chord/compression";
import type { Authenticator } from "@earendil-works/chord/http";
import { ServerKind, SessionContract, type HostModelResolved, type MigrationReport } from "rp-harness/contracts";
import type { McpDomainAction, McpServerBackend } from "../protocols/index.ts";
import { SessionCatalog } from "./catalog/index.ts";
import { serve, type HostGuidanceProvider, type HostModelsProvider, type HostToolsProvider } from "./http/server.ts";
import { migrateSqliteTreeToPostgres } from "./migrate/pg-migrator.ts";
import { sweepOrphanTasks } from "./migrate/orphan-tasks.ts";
import { repairAgentProviders } from "./migrate/pg-providers.ts";
import { openLegacyReader, readLegacyDoc } from "./migrate/sqlite-migrator.ts";
import {
  createPostgresPool,
  ensurePostgresConnection,
  resolvePostgresBinaries,
  type PostgresHandle,
  type PostgresProgress,
  type PostgresStorageStatus,
} from "./postgres/index.ts";
import { createReadPlane, type ReadPlane } from "./read-plane/index.ts";
import { prebuiltSupervisor } from "./workers/prebuilt-supervisor.ts";
import { Cell, formatChordError, type Start, type SupervisorOptions, type WorkerSupervisor } from "./workers/supervisor.ts";

export type RphDaemonOptions = {
  dataDir: string;
  databaseUrl?: string;
  pg?: PostgresHandle;
  pgBinDir?: string;
  pgCacheDir?: string;
  onPostgresProgress?: (progress: PostgresProgress) => void;
  host?: string;
  port?: number;
  listen?: boolean;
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
  authenticator?: Authenticator;
  hostTools?: HostToolsProvider;
  hostModels?: HostModelsProvider;
  hostGuidance?: HostGuidanceProvider;
  mcp?: { backend?: McpServerBackend; namespace?: string; actions?: readonly McpDomainAction[] };
  onError?(error: unknown): void;
};
export type RphDaemonHandle = Awaited<ReturnType<typeof createRphDaemon>>;
export { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
export {
  SessionCatalog,
  createPostgresPool,
  createReadPlane,
  ensurePostgresConnection,
  migrateSqliteTreeToPostgres,
  openLegacyReader,
  readLegacyDoc,
  resolvePostgresBinaries,
};
export { formatChordError };
export type { HostGuidanceProvider, HostModelsProvider, HostToolsProvider } from "./http/server.ts";
export type { PostgresHandle, PostgresProgress, PostgresStorageStatus, ReadPlane };
export type { FauxStep, WorkerSupervisor } from "./workers/supervisor.ts";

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
  const workerBundlePath = options.workerBundlePath ??
    ["./workers/rph-worker.js", "./rph-worker.js", "../workers/rph-worker.js"]
      .map(path => fileURLToPath(new URL(path, import.meta.url))).find(path => existsSync(path));
  const { workerMode = workerBundlePath ? "prebuilt" : "plugins", onError = () => {} } = options;
  const source = options.hostModels;
  // Structural typing lets a host return resolved records from listModels.
  // Remove private fields before any public Chord reply or worker startup.
  if (source?.listModels) options = { ...options, hostModels: {
    resolve: source.resolve.bind(source),
    listProviders: source.listProviders?.bind(source),
    defaultModel: source.defaultModel?.bind(source),
    listModels: async (ask, callCtx) => (await source.listModels!(ask, callCtx)).map(
      ({ auth, baseUrl, headers, apiKey, env, authKind, fallback, acp, ...info }: HostModelResolved) => info,
    ),
  } };
  const ownsPg = !options.pg;
  const pg = options.pg ?? await ensurePostgresConnection({
    dataDir: options.dataDir,
    databaseUrl: options.databaseUrl,
    pgBinDir: options.pgBinDir,
    pgCacheDir: options.pgCacheDir,
    onProgress: options.onPostgresProgress,
  });

  let catalog: SessionCatalog | undefined;
  let workers: WorkerSupervisor | undefined;
  let http: Awaited<ReturnType<typeof serve>> | undefined;
  let closing: Promise<void> | undefined;
  let scanning: Promise<MigrationReport> | undefined;
  const controller = new AbortController();
  const deleting = new Map<string, Promise<boolean>>();
  const ready = new Cell(false);

  const hostInstance = createHost<Principal>({
    address: ServerKind({}),
    principal: { kind: "server" },
    compression: nodeCompression,
    onError,
  });

  function migrateLegacy(): Promise<MigrationReport> {
    if (controller.signal.aborted) return Promise.reject<MigrationReport>(new Error("daemon_closed"));
    if (scanning) return scanning;
    ready.set(false);
    scanning = migrateSqliteTreeToPostgres(catalog!.dataDir, catalog!, controller.signal)
      .finally(() => { scanning = undefined; ready.set(true); });
    return scanning;
  }

  function status() {
    const workerState = workers?.state() ?? {};
    return {
      ok: true,
      ready: ready.value,
      version: "2.1.1",
      pid: process.pid,
      workerMode,
      uptimeMs: Math.floor(performance.now() - started),
      storage: { ...pg.status(), postgres: true, pgvector: pg.pgvector },
      activeWorkers: Object.keys(workerState).length,
      workers: workerState,
    };
  }

  function remove(id: string) {
    const pending = deleting.get(id);
    if (pending) return pending;
    const removal = (async () => {
      if (!await catalog!.getSession(id)) return false;
      await catalog!.assertDeletable(id);
      await workers!.stop(id, ctx);
      return catalog!.deleteSession(id);
    })().finally(() => deleting.delete(id));
    deleting.set(id, removal);
    return removal;
  }

  async function retry(id: string) {
    if (deleting.has(id) || !await catalog!.getSession(id)) return false;
    await workers!.retry(id, ctx);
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
          try { await hostInstance.close(ctx); }
          finally {
            try { await catalog?.close(); }
            finally { if (ownsPg) await pg.close(); }
          }
        }
      }
    })();
  }

  try {
    catalog = await SessionCatalog.open(options.dataDir, { pg, ownsPg: false });
    const swept = await sweepOrphanTasks(pg);
    process.stderr.write(JSON.stringify({ event: "rph.orphan_tasks_swept", count: swept }) + "\n");
    await repairAgentProviders(pg.sql);
    const readPlane = createReadPlane({
      sql: pg.sql,
      catalog,
      listModels: options.hostModels?.listModels
        ? (ask, callCtx) => options.hostModels!.listModels!(ask, callCtx)
        : undefined,
    });
    workers = await supervisor(workerMode, {
      host: hostInstance,
      catalog,
      onError,
      idleMs: options.idleMs,
      pluginRoots: options.pluginRoots,
      workerEntry: options.workerEntry,
      workerBundlePath,
      async start(id) {
        const [{ pgUrl, meta, conversationId }, summary] = await Promise.all([
          catalog!.location(id),
          catalog!.getSession(id),
        ]);
        if (deleting.has(id) || controller.signal.aborted) throw new Error("session_unavailable");
        const scope = summary?.scope;
        const [hostTools, guidanceRoots, hostModels, defaultModel] = await Promise.all([
          options.hostTools ? options.hostTools.definitions({ sessionId: id, scope }, ctx) : undefined,
          options.hostGuidance ? options.hostGuidance.roots({ sessionId: id, scope }, ctx) : undefined,
          options.hostModels?.listModels ? options.hostModels.listModels({ sessionId: id, scope }, ctx) : undefined,
          !options.model && !options.faux && options.hostModels?.defaultModel
            ? options.hostModels.defaultModel({ sessionId: id, kind: summary?.kind, scope }, ctx)
            : undefined,
        ]);
        const initialModel = options.model
          ?? (defaultModel ? { provider: defaultModel.provider, modelId: defaultModel.modelId } : undefined);
        const thinkingLevel = !options.model ? defaultModel?.thinkingLevel : undefined;
        const resolvedConvId = conversationId ?? (typeof meta.conversationId === "number" ? meta.conversationId : undefined);
        return {
          id,
          pgUrl,
          dataDir: catalog!.dataDir,
          ...(scope ? { scope } : {}),
          ...(hostTools?.length ? { hostTools } : {}),
          ...(hostModels?.length ? { hostModels } : {}),
          ...(options.hostModels ? { hasHostModels: true } : {}),
          ...(options.hostGuidance?.overlay ? { hasHostGuidanceOverlay: true } : {}),
          ...(guidanceRoots ? { guidanceRoots } : {}),
          ...(resolvedConvId !== undefined ? { conversationId: resolvedConvId } : {}),
          ...(initialModel ? { model: initialModel } : {}),
          ...(thinkingLevel ? { thinkingLevel } : {}),
          ...(options.faux ? { faux: options.faux } : {}),
        };
      },
    });
    await workers.build();
    const listenConfig = options.listen === false ? false : { host: options.host ?? "127.0.0.1", port: options.port ?? 0 };
    http = await serve({
      host: hostInstance,
      workers,
      catalog,
      readPlane,
      ready,
      status,
      migrateLegacy,
      remove,
      retry,
      providers: options.providers ?? (options.faux ? ["faux"] : []),
      guidanceLayers: options.guidanceLayers ?? [],
      authenticator: options.authenticator,
      hostTools: options.hostTools,
      hostModels: options.hostModels,
      hostGuidance: options.hostGuidance,
      mcp: options.mcp,
      uiBundlePath: options.uiBundlePath,
      onError,
    }, listenConfig);
    const { host, port, mcpHttp } = http;
    const address = port ? (host.includes(":") ? "[" + host + "]" : host) + ":" + port : "";
    const acceptLink = (link: Link, principal: Principal = { kind: "owner" }) => {
      hostInstance.accept(link, { principal }, ctx);
    };
    const handleMcp = (request: Request, principal?: string) => mcpHttp(request, principal);
    void migrateLegacy().catch(onError);
    return {
      url: address ? "http://" + address : "",
      host,
      port,
      wsUrl: address ? "ws://" + address + "/chord" : "",
      pg,
      catalog,
      readPlane,
      workers,
      hostInstance,
      acceptLink,
      handleMcp,
      stopSession: (id: string) => workers!.stop(id, ctx),
      status,
      migrateLegacy,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
