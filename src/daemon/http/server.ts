// PLAN §§2.1,4, 2.1.1.10. Chord handles loopback admission, Origin checks, RPC links and
// the HTTP listener. CatalogContract and /api/v2/sessions/:id/* serve the worker-free Read Plane.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { constant, defineFacet, type Host, type Static } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx, type Context } from "@earendil-works/chord/context";
import { Authenticators, createHttp, Http, HttpFailure, type Authenticator } from "@earendil-works/chord/http";
import { compile } from "@earendil-works/pi-schema";
import {
  CatalogContract,
  ConfigContract,
  HostGuidanceContract,
  HostModelsContract,
  HostToolsContract,
  sessionCreate,
  sessionList,
  type HostGuidanceRoots,
  type HostModelDefault,
  type HostModelDefaultAsk,
  type HostModelInfo,
  type HostModelResolveAsk,
  type HostModelResolved,
  type HostToolCall,
  type HostToolResult,
  type HostToolSpec,
  type JsonObject,
  type MigrationReport,
  type SessionSummary,
} from "rp-harness/contracts";
import { createMcpHttpHandler, McpActionRegistry, McpDispatcher, mcpResult,
  type McpDomainAction, type McpServerBackend } from "../../protocols/index.ts";
import { renderStandaloneHtml } from "../../ui/standalone/html.ts";
import type { SessionCatalog } from "../catalog/index.ts";
import type { ReadPlane } from "../read-plane/index.ts";
import { Cell, type WorkerSupervisor } from "../workers/supervisor.ts";

const UI_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "connect-src 'self' ws: wss:; img-src 'self' data: blob:; font-src 'self' data:; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const create = compile(sessionCreate);
const list = compile(sessionList);
export type HostToolsProvider = {
  definitions(ask: { sessionId: string; scope?: Record<string, string> }, ctx: Context): Promise<HostToolSpec[]>;
  invoke(call: HostToolCall, ctx: Context): Promise<HostToolResult>;
};

export type HostModelsProvider = {
  resolve(ask: HostModelResolveAsk, ctx: Context): Promise<HostModelResolved | null>;
  listProviders?(ask: { sessionId: string }, ctx: Context): Promise<string[]>;
  listModels?(ask: { sessionId?: string; scope?: Record<string, string> }, ctx: Context): Promise<HostModelInfo[]>;
  defaultModel?(ask: HostModelDefaultAsk, ctx: Context): Promise<HostModelDefault | null>;
};

export type HostGuidanceProvider = {
  roots(ask: { sessionId: string; scope?: Record<string, string> }, ctx: Context): Promise<HostGuidanceRoots>;
};

type Services = {
  host: Host;
  catalog: SessionCatalog;
  readPlane: ReadPlane;
  workers: WorkerSupervisor;
  ready: Cell<boolean>;
  status(): { ok: boolean };
  migrateLegacy(): Promise<MigrationReport>;
  remove(id: string): Promise<boolean>;
  retry(id: string): Promise<boolean>;
  providers: string[];
  guidanceLayers: string[];
  authenticator?: Authenticator;
  hostTools?: HostToolsProvider;
  hostModels?: HostModelsProvider;
  hostGuidance?: HostGuidanceProvider;
  mcp?: { backend?: McpServerBackend; namespace?: string; actions?: readonly McpDomainAction[] };
  uiBundlePath?: string;
  onError(error: unknown): void;
};

const cachedBundles = new Map<string, Promise<Uint8Array>>();
async function loadStandaloneBundle(bundlePath?: string): Promise<Uint8Array> {
  const sibling = fileURLToPath(new URL("./rph-app.js", import.meta.url));
  const resolved = bundlePath ?? (existsSync(sibling) ? sibling : undefined);
  if (resolved) {
    let pending = cachedBundles.get(resolved);
    if (!pending) {
      pending = readFile(resolved).then(buf => new Uint8Array(buf)).catch(err => {
        cachedBundles.delete(resolved);
        throw err;
      });
      cachedBundles.set(resolved, pending);
    }
    return pending;
  }
  const url = new URL("./ui-bundle.ts", import.meta.url);
  const mod: typeof import("./ui-bundle.ts") = await import(url.href);
  return mod.buildStandaloneBundle();
}

function optionalInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}

export async function serve(services: Services, listen: { host: string; port: number } | false) {
  const { host, workers, catalog, readPlane, ready, status, migrateLegacy, remove, retry, onError } = services;
  const settings = new Cell(await catalog.settings());
  const sessions = new Cell<SessionSummary[]>(await catalog.listSessions());
  let updating: Promise<void> | undefined, again = false;
  const detach = catalog.onChange(() => {
    if (updating) { again = true; return; }
    updating = (async () => {
      try {
        do {
          again = false;
          sessions.set(await catalog.listSessions());
        } while (again);
      } catch (error) { onError(error); }
      finally { updating = undefined; }
    })();
  });

  const mcpBackend: McpServerBackend = services.mcp?.backend ?? {
    bootstrap: async () => mcpResult({ version: "2.1.1", status: status(), sessions: await catalog.listSessions() }),
    guidance: async () => mcpResult({ layers: services.guidanceLayers }),
    resume: async () => mcpResult({ status: status() }),
    approvalStatus: async () => mcpResult({ workers: workers.state() }),
    listResources: async () => ({ resources: [] }),
    readResource: async () => undefined,
  };
  const mcpRegistry = new McpActionRegistry(mcpBackend);
  if (services.mcp?.actions?.length) {
    mcpRegistry.registerDomainActions(services.mcp.namespace ?? "host", services.mcp.actions);
  }
  const mcpHttp = createMcpHttpHandler(new McpDispatcher(mcpRegistry));
  const mcpRoutes = mcpHttp.chord(principal => principal.kind === "owner" ? "owner" : "");
  const auth = services.authenticator ?? ((request) => request.provenance.kind === "local" ? { kind: "owner" } : undefined);

  const facet = defineFacet((server, plugin) => {
    server.serve(CatalogContract, (_params, _principal, self) => ({
      sessions: self.follow(sessions.follow),
      workers: self.follow(workers.changes.follow),
      ready: self.follow(ready.follow),
      listSessions: query => catalog.listSessions(query),
      getSession: async ({ id }) => (await catalog.getSession(id)) ?? null,
      createSession: input => catalog.createSession(input),
      updateSession: ({ id, ...patch }) => catalog.updateSession(id, patch),
      archiveSession: ({ id, archived }) => catalog.archiveSession(id, archived),
      deleteSession: ({ id }) => remove(id),
      retryWorker: ({ id }) => retry(id),
      migrateLegacy,
      readConversation: (args, callCtx) => readPlane.readConversation(args, callCtx),
      readContextInventory: (args, callCtx) => readPlane.readContextInventory(args, callCtx),
      readActors: ({ id }) => readPlane.readActors(id),
      readRooms: args => readPlane.readRooms(args),
      readStandingSummary: (args, callCtx) => readPlane.readStandingSummary(args, callCtx),
      listCompactions: args => readPlane.listCompactions(args),
      readUsageWindow: (args, callCtx) => readPlane.readUsageWindow(args, callCtx),
    }));
    server.serve(ConfigContract, (_params, _principal, self) => ({
      settings: self.follow(settings.follow),
      providers: constant(services.providers),
      guidanceLayers: constant(services.guidanceLayers),
      getSettings: async () => settings.value,
      async updateSettings(input) {
        await catalog.updateSettings(input.settings);
        settings.set(input.settings);
        return settings.value;
      },
      listProviders: async () => services.providers,
      listModels: (ask, callCtx) => services.hostModels?.listModels ? services.hostModels.listModels(ask, callCtx) : Promise.resolve([]),
      listGuidance: async () => services.guidanceLayers,
    }));
    if (services.hostTools) {
      const hostTools = services.hostTools;
      server.serve(HostToolsContract, () => ({
        definitions: (ask, callCtx) => hostTools.definitions(ask, callCtx),
        invoke: (call, callCtx) => hostTools.invoke({ ...call, args: call.args as JsonObject }, callCtx),
      }));
    }
    if (services.hostModels) {
      const hostModels = services.hostModels;
      server.serve(HostModelsContract, () => ({
        resolve: (ask, callCtx) => hostModels.resolve(ask, callCtx),
        listProviders: (ask, callCtx) => hostModels.listProviders ? hostModels.listProviders(ask, callCtx) : Promise.resolve(services.providers),
        listModels: (ask, callCtx) => hostModels.listModels ? hostModels.listModels(ask, callCtx) : Promise.resolve([]),
        defaultModel: (ask, callCtx) => hostModels.defaultModel ? hostModels.defaultModel(ask, callCtx) : Promise.resolve(null),
      }));
    }
    if (services.hostGuidance) {
      const hostGuidance = services.hostGuidance;
      server.serve(HostGuidanceContract, () => ({
        roots: (ask, callCtx) => hostGuidance.roots(ask, callCtx),
      }));
    }
    if (listen === false) return;
    plugin.contribute(Authenticators, auth);
    plugin.contribute(Http, {
      routes: {
        "GET /": async () => ({
          kind: "html",
          body: renderStandaloneHtml(),
          headers: { "content-security-policy": UI_CSP },
        }),
        "GET /assets/rph-app.js": async () => {
          const bytes = await loadStandaloneBundle(services.uiBundlePath);
          return {
            kind: "bytes",
            mime: "text/javascript; charset=utf-8",
            size: bytes.byteLength,
            headers: { "cache-control": "no-cache" },
            read: async (offset, length) => bytes.subarray(offset, offset + length),
          };
        },
        "GET /api/v2/health": async () => ({ kind: "json", value: status() }),
        "GET /api/v2/sessions": async ({ query }) => {
          const input = Object.fromEntries(query) as Record<string, unknown>;
          if ("limit" in input) input.limit = Number(input.limit);
          if (input.archived === "true" || input.archived === "false") input.archived = input.archived === "true";
          const scope: Record<string, unknown> = {};
          if (typeof input.chat === "string") {
            if (input.chat === "none") scope.chatNone = true;
            else scope.chat = input.chat;
            delete input.chat;
          }
          if (typeof input.user === "string") {
            scope.user = input.user;
            delete input.user;
          }
          if (typeof input.keyPrefix === "string") {
            scope.keyPrefix = input.keyPrefix;
            delete input.keyPrefix;
          }
          if (Object.keys(scope).length) input.scope = scope;
          if (!list.check(input)) throw new HttpFailure(400, "invalid_query");
          return { kind: "json", value: await catalog.listSessions(input as Static<typeof sessionList>) };
        },
        "POST /api/v2/sessions": async request => {
          const input = await request.json();
          if (!create.check(input)) throw new HttpFailure(400, "invalid_session");
          return { kind: "json", status: 201, value: await catalog.createSession(input as Static<typeof sessionCreate>) };
        },
        "POST /api/v2/sessions/:id/archive": async ({ params }) => {
          if (!await catalog.getSession(params.id)) throw new HttpFailure(404, "session_missing");
          return { kind: "json", value: await catalog.archiveSession(params.id) };
        },
        "DELETE /api/v2/sessions/:id": async ({ params }) => {
          const ok = await remove(params.id);
          return { kind: "json", status: ok ? 200 : 404, value: { ok } };
        },
        "POST /api/v2/sessions/:id/retry": async ({ params }) => {
          const ok = await retry(params.id);
          return { kind: "json", status: ok ? 200 : 404, value: { ok } };
        },
        // Worker-free PostgreSQL Read-Plane HTTP endpoints (< 5 ms, 0 worker spawns)
        "GET /api/v2/sessions/:id/read": async ({ params, query }) => {
          const q = Object.fromEntries(query);
          const result = await readPlane.readConversation({
            id: params.id,
            conversationId: optionalInt(q.conversationId),
            limit: optionalInt(q.limit),
            minEntryId: optionalInt(q.minEntryId),
            maxEntryId: optionalInt(q.maxEntryId),
            order: q.order === "ascending" || q.order === "descending" ? q.order : undefined,
          }, ctx);
          if (!result) throw new HttpFailure(404, "session_missing");
          return { kind: "json", value: result as unknown as import("@earendil-works/chord/json").JsonValue };
        },
        "GET /api/v2/sessions/:id/context": async ({ params, query }) => {
          const q = Object.fromEntries(query);
          const result = await readPlane.readContextInventory({
            id: params.id,
            conversationId: optionalInt(q.conversationId),
          }, ctx);
          if (!result) throw new HttpFailure(404, "session_missing");
          return { kind: "json", value: result as unknown as import("@earendil-works/chord/json").JsonValue };
        },
        "GET /api/v2/sessions/:id/actors": async ({ params }) => ({
          kind: "json",
          value: (await readPlane.readActors(params.id)) as unknown as import("@earendil-works/chord/json").JsonValue,
        }),
        "GET /api/v2/sessions/:id/rooms": async ({ params, query }) => {
          const q = Object.fromEntries(query);
          return {
            kind: "json",
            value: (await readPlane.readRooms({
              id: params.id,
              actorId: q.actorId || undefined,
              roomId: q.roomId || undefined,
              before: optionalInt(q.before),
              limit: optionalInt(q.limit),
            })) as unknown as import("@earendil-works/chord/json").JsonValue,
          };
        },
        "GET /api/v2/sessions/:id/compactions": async ({ params, query }) => {
          const q = Object.fromEntries(query);
          return {
            kind: "json",
            value: (await readPlane.listCompactions({
              id: params.id,
              conversationId: optionalInt(q.conversationId),
              limit: optionalInt(q.limit),
            })) as unknown as import("@earendil-works/chord/json").JsonValue,
          };
        },
        "GET /api/v2/sessions/:id/usage": async ({ params, query }) => {
          const q = Object.fromEntries(query);
          const result = await readPlane.readUsageWindow({
            id: params.id,
            conversationId: optionalInt(q.conversationId),
          }, ctx);
          if (!result) throw new HttpFailure(404, "session_missing");
          return { kind: "json", value: result as unknown as import("@earendil-works/chord/json").JsonValue };
        },
        ...mcpRoutes,
      },
    });
  });
  const http = listen === false ? undefined : createHttp(host, { listen, links: { path: "/chord" }, closeTimeout: 1500, onError }, ctx);
  async function close() {
    detach();
    mcpHttp.close();
    if (http) await http.close(ctx);
    await updating;
  }
  try {
    const facets = http
      ? [{ name: "rph.server", facet }, { name: "chord.http", facet: http.facet }]
      : [{ name: "rph.server", facet }];
    await workers.load(facets, ctx);
    const listening = http ? await http.listening(ctx) : { host: "", port: 0 };
    return { ...listening, mcpHttp, close };
  } catch (error) {
    await close();
    throw error;
  }
}
