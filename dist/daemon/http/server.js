var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
// CONTRACT §§8.2, 9.1. Chord handles loopback admission, Origin checks, Pi-schema RPC links and
// the HTTP listener. CatalogContract and /api/v2/sessions/:id/* serve the worker-free Read Plane.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { constant, defineFacet } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx, withCancel } from "@earendil-works/chord/context";
import { Authenticators, createHttp, Http, HttpFailure } from "@earendil-works/chord/http";
import { compile } from "@earendil-works/pi-schema";
import { CatalogContract, CurateWindowDirectInputSchema, ReadDocumentSliceInputSchema, SessionContract, ConfigStateSchema, MultiplexQuerySchema, SessionBranchSchema, ConfigContract, HostGuidanceContract, HostModelsContract, HostToolsContract, sessionCreate, sessionList, } from "rp-harness/contracts";
import { createMcpHttpHandler, McpActionRegistry, McpDispatcher, mcpResult } from "../../protocols/index.js";
import { renderStandaloneHtml } from "../../ui/standalone/html.js";
import { forkPostgresSession } from "../../multiplex/adapter/postgres.js";
import { SessionHasLiveBranches } from "../catalog/index.js";
import { Cell } from "../workers/supervisor.js";
const UI_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "connect-src 'self' ws: wss:; img-src 'self' data: blob:; font-src 'self' data:; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const create = compile(sessionCreate);
const list = compile(sessionList);
const curation = compile(CurateWindowDirectInputSchema);
const slice = compile(ReadDocumentSliceInputSchema);
const branch = compile(SessionBranchSchema);
const viewQuery = compile(MultiplexQuerySchema);
const cachedBundles = new Map();
async function loadStandaloneBundle(bundlePath) {
    const resolved = bundlePath ?? ["../../rph-app.js", "../../rph-app.js"]
        .map(path => fileURLToPath(new URL(path, import.meta.url))).find(path => existsSync(path));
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
    const url = new URL("./ui-bundle.js", import.meta.url);
    const mod = await import(__rewriteRelativeImportExtension(url.href));
    return mod.buildStandaloneBundle();
}
function optionalInt(raw) {
    if (raw === undefined || raw === "")
        return undefined;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
}
export async function serve(services, listen) {
    const { host, workers, catalog, readPlane, ready, status, migrateLegacy, remove, retry, onError } = services;
    const saved = compile(ConfigStateSchema.settings).validate(await catalog.settings());
    if (!saved.ok)
        throw new Error("invalid_settings");
    const settings = new Cell(saved.value);
    const sessions = new Cell(await catalog.listSessions());
    let updating, again = false;
    const detach = catalog.onChange(() => {
        if (updating) {
            again = true;
            return;
        }
        updating = (async () => {
            try {
                do {
                    again = false;
                    sessions.set(await catalog.listSessions());
                } while (again);
            }
            catch (error) {
                onError(error);
            }
            finally {
                updating = undefined;
            }
        })();
    });
    const mcpBackend = services.mcp?.backend ?? {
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
    async function listModels(ask, callCtx) {
        const models = await services.hostModels?.listModels?.(ask, callCtx) ?? [];
        return models.map(({ auth, apiKey, authKind, env, baseUrl, headers, fallback, acp, ...info }) => info);
    }
    // Storage mints IDs in the worker. Never insert behind its live session
    // line, including when it starts while an idle curation waits on the lock.
    const curations = new Map();
    async function curate(input, callCtx) {
        const { id, expectedHeadEntryId, entryIds, ...op } = input;
        const previous = curations.get(id);
        const { promise, resolve } = Promise.withResolvers();
        curations.set(id, promise);
        try {
            await previous;
            callCtx.abortSignal?.throwIfAborted();
            const active = () => {
                const state = workers.state()[id]?.status;
                return state === "running" || state === "starting";
            };
            if (!active()) {
                const started = new Error("worker_started");
                const idle = withCancel(callCtx);
                const watch = await workers.changes.follow({
                    advance() { if (active())
                        idle.cancel(started); },
                    end() { idle.cancel(new Error("supervisor_closed")); },
                });
                try {
                    if (!active())
                        return await readPlane.curateWindowDirect(input, idle.context);
                }
                catch (error) {
                    // Only an explicit rollback on worker startup is safe to reroute.
                    if (error !== started || !active())
                        throw error;
                }
                finally {
                    watch.detach();
                    idle.cancel();
                }
            }
            const ref = await host.get(SessionContract, { id }, callCtx);
            try {
                const conversationId = input.conversationId ?? ref.view.value.conversation.id;
                const head = async () => {
                    const page = await ref.entries({ conversationId, limit: 1, order: "descending" }, callCtx);
                    // Pi's descending scan already applies every ancestor's fork cutoff.
                    return page.items[0]?.id ?? 0;
                };
                const tokens = async () => {
                    const inventory = await readPlane.readContextInventory({ id, conversationId }, callCtx);
                    if (inventory?.tokens === undefined)
                        throw new Error("inventory_unavailable");
                    return inventory.tokens;
                };
                const before = await head();
                if (before !== expectedHeadEntryId) {
                    return { ok: false, conflict: true, newHeadEntryId: before, tokens: await tokens() };
                }
                const ok = await ref.windowOp({ ...op, conversationId, expectedHeadEntryId, ...(entryIds && { entryIds: [...entryIds] }) }, callCtx);
                if (ok)
                    readPlane.invalidateInventories(id);
                const newHeadEntryId = await head();
                return { ok, ...(!ok && newHeadEntryId !== before && { conflict: true }), newHeadEntryId, tokens: await tokens() };
            }
            finally {
                ref.release();
            }
        }
        finally {
            if (curations.get(id) === promise)
                curations.delete(id);
            resolve();
        }
    }
    const facet = defineFacet((server, plugin) => {
        server.serve(CatalogContract, (_params, _principal, self) => ({
            sessions: self.follow(sessions.follow),
            workers: self.follow(workers.changes.follow),
            ready: self.follow(ready.follow),
            listSessions: query => catalog.listSessions(query),
            getSession: async ({ id }) => (await catalog.getSession(id)) ?? null,
            createSession: (input, context) => "fork" in input
                ? forkPostgresSession(catalog, input.parentSessionId, input.fork, context) : catalog.createSession(input),
            updateSession: ({ id, ...patch }) => catalog.updateSession(id, patch),
            archiveSession: ({ id, archived }) => catalog.archiveSession(id, archived),
            deleteSession: ({ id }) => remove(id),
            retryWorker: ({ id }) => retry(id),
            migrateLegacy,
            async readActorEvents({ id, ...cursor }, callCtx) {
                const active = () => ["running", "starting"].includes(workers.state()[id]?.status);
                if (!active()) {
                    const idle = await readPlane.idleActorEvents(id, cursor.afterEventSeq);
                    if (!active())
                        return idle;
                }
                const ref = await host.get(SessionContract, { id }, callCtx);
                try {
                    return await ref.readActorEvents(cursor, callCtx);
                }
                finally {
                    ref.release();
                }
            },
            readConversation: (args, callCtx) => readPlane.readConversation(args, callCtx),
            readContextInventory: (args, callCtx) => readPlane.readContextInventory(args, callCtx),
            readActors: ({ id }) => readPlane.readActors(id),
            readRooms: args => readPlane.readRooms(args),
            readMultiplexView: args => readPlane.readMultiplexView(args),
            readStandingSummary: (args, callCtx) => readPlane.readStandingSummary(args, callCtx),
            listCompactions: args => readPlane.listCompactions(args),
            readUsageWindow: (args, callCtx) => readPlane.readUsageWindow(args, callCtx),
            curateWindowDirect: curate,
            readDocumentSlice: (args, callCtx) => readPlane.readDocumentSlice(args, callCtx),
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
            listModels,
            listGuidance: async () => services.guidanceLayers,
        }));
        if (services.hostTools) {
            const hostTools = services.hostTools;
            server.serve(HostToolsContract, () => ({
                definitions: (ask, callCtx) => hostTools.definitions(ask, callCtx),
                invoke: (call, callCtx) => hostTools.invoke(call, callCtx),
                onActorHeld: async (event, callCtx) => {
                    if (hostTools.onActorHeld)
                        await hostTools.onActorHeld(event, callCtx);
                    return true;
                },
            }));
        }
        if (services.hostModels) {
            const hostModels = services.hostModels;
            server.serve(HostModelsContract, () => ({
                resolve: (ask, callCtx) => hostModels.resolve(ask, callCtx),
                listProviders: (ask, callCtx) => hostModels.listProviders ? hostModels.listProviders(ask, callCtx) : Promise.resolve(services.providers),
                listModels,
                defaultModel: (ask, callCtx) => hostModels.defaultModel ? hostModels.defaultModel(ask, callCtx) : Promise.resolve(null),
            }));
        }
        if (services.hostGuidance) {
            const hostGuidance = services.hostGuidance;
            server.serve(HostGuidanceContract, () => ({
                roots: (ask, callCtx) => hostGuidance.roots(ask, callCtx),
                overlay: (ask, callCtx) => hostGuidance.overlay ? hostGuidance.overlay(ask, callCtx) : Promise.resolve(null),
            }));
        }
        if (listen === false)
            return;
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
                    const input = Object.fromEntries(query);
                    if ("limit" in input)
                        input.limit = Number(input.limit);
                    if (input.archived === "true" || input.archived === "false")
                        input.archived = input.archived === "true";
                    const scope = {};
                    if (typeof input.chat === "string") {
                        if (input.chat === "none")
                            scope.chatNone = true;
                        else
                            scope.chat = input.chat;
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
                    if (Object.keys(scope).length)
                        input.scope = scope;
                    if (!list.check(input))
                        throw new HttpFailure(400, "invalid_query");
                    return { kind: "json", value: await catalog.listSessions(input) };
                },
                "POST /api/v2/sessions": async (request) => {
                    const input = await request.json();
                    if (!create.check(input))
                        throw new HttpFailure(400, "invalid_session");
                    return { kind: "json", status: 201, value: await catalog.createSession(input) };
                },
                "POST /api/v2/sessions/:id/fork": async (request) => {
                    const input = branch.validate(await request.json());
                    if (!input.ok)
                        throw new HttpFailure(400, "invalid_fork");
                    const parentSessionId = request.params.id;
                    const { disposition = input.value.mode === "cow" ? "rehearsal" : "live", label } = input.value;
                    try {
                        const { id: sessionId } = await forkPostgresSession(catalog, parentSessionId, input.value, ctx);
                        return { kind: "json", status: 201, value: { sessionId, parentSessionId, disposition,
                                ...(label !== undefined && { label }) } };
                    }
                    catch (error) {
                        if (error instanceof Error && error.message === "session_missing")
                            throw new HttpFailure(404, error.message);
                        if (error instanceof Error && ["invalid_parent", "invalid_fork_seq", "session_uninitialized"].includes(error.message))
                            throw new HttpFailure(409, error.message);
                        throw error;
                    }
                },
                "POST /api/v2/sessions/:id/archive": async ({ params }) => {
                    if (!await catalog.getSession(params.id))
                        throw new HttpFailure(404, "session_missing");
                    return { kind: "json", value: await catalog.archiveSession(params.id) };
                },
                "DELETE /api/v2/sessions/:id": async ({ params }) => {
                    try {
                        const ok = await remove(params.id);
                        return { kind: "json", status: ok ? 200 : 404, value: { ok } };
                    }
                    catch (error) {
                        if (error instanceof SessionHasLiveBranches)
                            return { kind: "json", status: 409, value: { ok: false, error: error.code } };
                        throw error;
                    }
                },
                "POST /api/v2/sessions/:id/retry": async ({ params }) => {
                    const ok = await retry(params.id);
                    return { kind: "json", status: ok ? 200 : 404, value: { ok } };
                },
                // Worker-free PostgreSQL Read-Plane HTTP endpoints (< 5 ms, 0 worker spawns)
                "POST /api/v2/sessions/:id/window-curate": async (request, callCtx) => {
                    const body = await request.json();
                    const { id } = request.params;
                    if (!body || typeof body !== "object" || Array.isArray(body) || ("id" in body && body.id !== id))
                        throw new HttpFailure(400, "invalid_window_curation");
                    const input = curation.validate({ ...body, id });
                    if (!input.ok)
                        throw new HttpFailure(400, "invalid_window_curation");
                    try {
                        const result = await curate(input.value, callCtx);
                        return { kind: "json", value: { ...result } };
                    }
                    catch (error) {
                        if (error instanceof Error) {
                            if (["session_missing", "conversation_missing", "entry_missing"].includes(error.message))
                                throw new HttpFailure(404, error.message);
                            if (["session_uninitialized", "entry_retracted", "window_pending"].includes(error.message))
                                throw new HttpFailure(409, error.message);
                        }
                        throw error;
                    }
                },
                "GET /api/v2/sessions/:id/documents/:docId/slice": async ({ params, query }, callCtx) => {
                    const args = {};
                    for (const [key, raw] of query) {
                        if (!["seq", "byteOffset", "maxBytes"].includes(key) || key in args || !/^\d+$/.test(raw)
                            || !Number.isSafeInteger(Number(raw)))
                            throw new HttpFailure(400, "invalid_query");
                        args[key] = Number(raw);
                    }
                    const documentId = Number(params.docId);
                    if (!/^\d+$/.test(params.docId) || !Number.isSafeInteger(documentId))
                        throw new HttpFailure(400, "invalid_document");
                    const input = slice.validate({ id: params.id, documentId, ...args });
                    if (!input.ok)
                        throw new HttpFailure(400, "invalid_query");
                    const result = await readPlane.readDocumentSlice(input.value, callCtx);
                    if (!result)
                        throw new HttpFailure(404, "document_missing");
                    return { kind: "json", value: { ...result } };
                },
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
                    if (!result)
                        throw new HttpFailure(404, "session_missing");
                    return { kind: "json", value: result };
                },
                "GET /api/v2/sessions/:id/context": async ({ params, query }) => {
                    const q = Object.fromEntries(query);
                    const result = await readPlane.readContextInventory({
                        id: params.id,
                        conversationId: optionalInt(q.conversationId),
                    }, ctx);
                    if (!result)
                        throw new HttpFailure(404, "session_missing");
                    return { kind: "json", value: result };
                },
                "GET /api/v2/sessions/:id/actors": async ({ params }) => ({
                    kind: "json",
                    value: (await readPlane.readActors(params.id)),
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
                        })),
                    };
                },
                "GET /api/v2/sessions/:id/multiplex": async ({ params, query }) => {
                    const input = { ...Object.fromEntries(query), id: params.id };
                    for (const k of ["beforeSeq", "limit"])
                        if (k in input)
                            input[k] = Number(input[k]);
                    const parsed = viewQuery.validate(input);
                    if (!parsed.ok)
                        throw new HttpFailure(400, "invalid_query");
                    const result = await readPlane.readMultiplexView(parsed.value);
                    if (!result)
                        throw new HttpFailure(404, "view_missing");
                    return { kind: "json", value: result };
                },
                "GET /api/v2/sessions/:id/compactions": async ({ params, query }) => {
                    const q = Object.fromEntries(query);
                    return {
                        kind: "json",
                        value: (await readPlane.listCompactions({
                            id: params.id,
                            conversationId: optionalInt(q.conversationId),
                            limit: optionalInt(q.limit),
                        })),
                    };
                },
                "GET /api/v2/sessions/:id/usage": async ({ params, query }) => {
                    const q = Object.fromEntries(query);
                    const result = await readPlane.readUsageWindow({
                        id: params.id,
                        conversationId: optionalInt(q.conversationId),
                    }, ctx);
                    if (!result)
                        throw new HttpFailure(404, "session_missing");
                    return { kind: "json", value: result };
                },
                ...mcpRoutes,
            },
        });
    });
    const http = listen === false ? undefined : createHttp(host, { listen, links: { path: "/chord" }, closeTimeout: 1500, onError }, ctx);
    async function close() {
        detach();
        mcpHttp.close();
        if (http)
            await http.close(ctx);
        await updating;
    }
    try {
        const facets = http
            ? [{ name: "rph.server", facet }, { name: "chord.http", facet: http.facet }]
            : [{ name: "rph.server", facet }];
        await workers.load(facets, ctx);
        const listening = http ? await http.listening(ctx) : { host: "", port: 0 };
        return { ...listening, mcpHttp, close };
    }
    catch (error) {
        await close();
        throw error;
    }
}
//# sourceMappingURL=server.js.map