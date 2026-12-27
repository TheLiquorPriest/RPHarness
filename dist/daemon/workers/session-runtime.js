// PLAN §§2–4,6, 2.1.1.10. Per-session Pi Durable Harness runtime and Chord session facet.
// Uses PostgresStorage by default (per-session_id MVCC isolation, zero file locks, zero
// cross-session actor bleed) while accepting pluggable Storage via SessionExtensions.
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadQuickJSWasm } from "@earendil-works/pi-codemode";
import { compile } from "@earendil-works/pi-schema";
import { constant, defineFacet } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Actors, ActorState, createHoldGateExtension, Holds, joinStandingActors, Rooms, WaitGraph, wakeStandingActors, createCoreSessionExtensions, registerActor, visibleRoom } from "../../core/index.js";
import { actorSummary, configureSeat, isActorToolMap } from "../../core/actors/state.js";
import { buildContextInventory, contextInventory, exciseActorEntries, previewFromEntry, windowOp } from "../../context/index.js";
import { createGuidanceResolver, resolveShippedGuidanceDir } from "../../guidance/index.js";
import { fileRootsFor, layerOrder } from "../../guidance/loader/roots.js";
import { canonicalModel, canonicalProvider, matchModel } from "../../models/provider.js";
import { createRphModels } from "../../models/index.js";
import { ROOT_CONVERSATION_ID, AgentDoc, configure, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { CatalogContract, ConversationContract, hostGuidanceRoots, RoomContract, SessionContract } from "rp-harness/contracts";
import { openPostgresStorage } from "../../storage/postgres/index.js";
import { createSpendLimitGate, pendingViews } from "../../tools/room/gates.js";
import { createToolAllowlistGuardExtension } from "../../tools/files/search.js";
import { createRphFitImagesExtension } from "../../tools/images/processor.js";
import { canonicalizeActorId, canonicalRoom, seatId } from "../../multiplex/adapter/ids.js";
import { seatTurnKind } from "../../multiplex/adapter/turns.js";
import { changeArtifact, promote, listArtifacts, readArtifact } from "../../multiplex/adapter/artifacts.js";
import { followMultiplex } from "./rooms.js";
import { WorkflowObligations } from "../../tools/room/workflow.js";
import { guidanceText } from "../../tools/files/guidance-text.js";
import { createRphToolsExtensions } from "../../tools/window/tools.js";
import { createPostgresPool, ensurePostgresConnection } from "../postgres/index.js";
import { loadConversationChain, queryFullWindowEntries } from "../read-plane/index.js";
import { bindHostModels, createHostGuidanceOverlay, createHostToolsExtension } from "./host-bridge.js";
import { createRoom } from "./rooms.js";
import { createSessionAcpBridge } from "./actor-acp.js";
import { createSessionEventStream } from "./event-stream.js";
import { createSessionControls } from "./session-controls.js";
import { createActorRuntimeExtension, createFauxActorTagExtension, createListWindow, createSessionRoomRouter, hostRetry, installFauxProvider, normalizeEnsureActor, readConversationSpend, readyModel, syncCatalogMetadata, warmSessionModels, workerInput, workerSettings } from "./session-helpers.js";
import { ApprovalSignal, Cell, QuestionSignal } from "./supervisor.js";
export { ApprovalSignal, QuestionSignal };
export const SessionBindings = defineDoc({
    kind: "rph.session.bindings",
    version: 1,
    scope: "session",
    initial: () => ({ bySession: {}, byConversation: {} }),
    checkpointWhen: () => true,
});
export const ProvenanceDoc = defineDoc({
    kind: "rph.provenance",
    version: 1,
    scope: "conversation",
    history: "rewindable",
    fork: "asOf",
    initial: () => ({ byEntryId: {} }),
    checkpointWhen: (_, __, info) => info.deltasSinceBase >= 64,
});
function createProvenanceTracker(harness, start) {
    const watchers = new Map();
    const chains = new Map();
    let closed = false;
    function enqueue(convId, view, minEntryId) {
        if (closed)
            return;
        const existing = (view.docs["rph.provenance"]?.byEntryId) ?? {};
        const fresh = view.entries.filter(e => e.id > minEntryId && e.kind === "pi.assistant" && !existing[String(e.id)] && e.model?.[0]?.role === "assistant");
        if (!fresh.length)
            return;
        const agent = (view.docs["pi.agent"] ?? {});
        const prev = chains.get(convId) ?? Promise.resolve();
        const next = prev.then(async () => {
            if (closed)
                return;
            const actorState = await harness.snapshot(ActorState, convId, BACKGROUND_CONTEXT).catch(() => undefined);
            const rawActorName = actorState?.name?.trim();
            const actorName = rawActorName && rawActorName.toLowerCase() !== "lead" ? rawActorName : undefined;
            const modelList = start.hostModels ?? [];
            await harness.commit(async (tx) => {
                const doc = await tx.doc(ProvenanceDoc, convId);
                for (const entry of fresh) {
                    const key = String(entry.id);
                    if (doc.byEntryId[key])
                        continue;
                    const msg = entry.model[0];
                    // Pi reports the dispatch provider. For fresh entries, retain the
                    // connection that selected it even if another uses the same model.
                    const selected = matchModel(modelList, agent.model?.provider, agent.model?.modelId);
                    const route = selected?.targetProvider === msg.provider && agent.model?.modelId === msg.model ? selected : undefined;
                    const raw = route?.provider ?? msg.provider ?? agent.model?.provider;
                    const provider = raw && canonicalProvider(raw);
                    const model = msg.responseModel ?? msg.model ?? agent.model?.modelId;
                    const info = route ?? matchModel(modelList, provider, model);
                    const connectionName = info?.connectionName ?? info?.name ?? (provider && provider !== "seat" ? provider : undefined);
                    const effort = msg.thinkingLevel ?? msg.providerThinkingLevel ?? agent.thinkingLevel;
                    doc.byEntryId[key] = {
                        ...(actorName ? { actorName } : {}),
                        ...(provider ? { provider } : {}),
                        ...(connectionName ? { connectionName } : {}),
                        ...(model ? { model } : {}),
                        ...(effort ? { effort } : {}),
                        ...(typeof msg.timestamp === "number" ? { timestamp: msg.timestamp } : {}),
                    };
                }
            }, BACKGROUND_CONTEXT).catch(() => { });
        });
        chains.set(convId, next);
    }
    async function track(convId, isFresh = false) {
        if (closed || watchers.has(convId))
            return;
        watchers.set(convId, () => { });
        try {
            let initialMaxId = isFresh ? 0 : Number.MAX_SAFE_INTEGER;
            const obs = await harness.observeConversation(convId, {
                advance(call) {
                    if (call.kind === "value")
                        enqueue(convId, call.value, initialMaxId);
                },
                end() { },
            }, BACKGROUND_CONTEXT);
            if (closed) {
                obs.detach();
                return;
            }
            initialMaxId = isFresh ? 0 : (obs.value.entries.at(-1)?.id ?? 0);
            watchers.set(convId, () => obs.detach());
            if (isFresh)
                enqueue(convId, obs.value, 0);
        }
        catch {
            watchers.delete(convId);
        }
    }
    async function flush() {
        await Promise.allSettled([...chains.values()]);
    }
    function close() {
        closed = true;
        for (const detach of watchers.values())
            detach();
        watchers.clear();
    }
    return { track, flush, close };
}
export function createSessionWorkerFacet(runtime, extensions = {}, onTrackConversation) {
    const { harness, root, rootActorId, models, actors, hostModels, start, pgSql, mux, rooms, eventStream, controls } = runtime;
    async function target(id, ctx) {
        if (id === undefined || id === root.id)
            return root;
        const conversation = await harness.conversation(id, ctx);
        if (!conversation)
            throw new Error("conversation_missing");
        return conversation;
    }
    function makeInventoryCell(self, convId, viewCell) {
        if (!pgSql)
            return self.derive([viewCell], ([v]) => contextInventory(v, models));
        return self.follow(async (observer, obsCtx) => {
            const computeFor = async (v) => {
                if (v.before === undefined)
                    return contextInventory(v, models);
                try {
                    const ref = v.docs["pi.agent"]?.model;
                    const model = ref && models.getModel(canonicalProvider(ref.provider), ref.modelId);
                    const chain = await loadConversationChain(pgSql, start.id, convId);
                    if (!chain)
                        return contextInventory(v, models);
                    const fullEntries = await queryFullWindowEntries(pgSql, start.id, chain.segments);
                    return buildContextInventory(fullEntries, {
                        estimate: model?.estimate,
                        capacity: model?.contextWindow,
                        completeWindow: true,
                    });
                }
                catch {
                    return contextInventory(v, models);
                }
            };
            let refreshGen = 0;
            const invCell = new Cell(buildContextInventory([]));
            const viewObs = await harness.observeConversation(convId, {
                advance(call) {
                    if (call.kind !== "value")
                        return;
                    const gen = ++refreshGen;
                    void computeFor(call.value).then(next => {
                        if (gen === refreshGen)
                            invCell.set(next);
                    });
                },
                end() { },
            }, obsCtx);
            const initial = await computeFor(viewObs.value);
            if (refreshGen === 0)
                invCell.set(initial);
            const inner = await invCell.follow(observer);
            return {
                value: inner.value,
                detach() {
                    viewObs.detach();
                    inner.detach();
                },
            };
        });
    }
    return defineFacet(host => {
        host.serve(SessionContract, ({ id }, _principal, self) => {
            const view = self.follow((observer, ctx) => harness.observeConversation(root.id, observer, ctx));
            const taskGraph = self.follow(runtime.publicGraph.follow);
            const roster = self.follow((observer, ctx) => harness.observeDoc(Actors, observer, ctx));
            const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
            const waitGraph = self.follow(async (observer, ctx) => {
                await harness.commit(async (tx) => { await tx.doc(WaitGraph); }, ctx);
                return harness.observeDoc(WaitGraph, observer, ctx);
            });
            const holds = self.follow(async (observer, ctx) => {
                await harness.commit(async (tx) => { await tx.doc(Holds); }, ctx);
                return harness.observeDoc(Holds, observer, ctx);
            });
            const pending = pendingViews(harness, self);
            return {
                pid: constant(process.pid),
                headEventSeq: self.follow(eventStream.headEventSeq.follow),
                waitGraph,
                holds,
                multiplexSummary: followMultiplex(runtime, self),
                async registerSeat(input, ctx) {
                    const seat = await mux.register(input, ctx);
                    if (seat.kind === "pi_agent" && seat.conversationId !== undefined)
                        await readyModel(runtime, seat.conversationId, ctx, hostModels);
                    return seat;
                },
                reportSeatFault: mux.fault,
                retrySeat: ({ seatId }, ctx) => mux.retrySeat(seatId, ctx),
                createChannel: rooms.create,
                drainStage: rooms.drain,
                promoteArtifacts: (args, ctx) => promote(harness, mux, pgSql, root.id, args, ctx),
                discardBranch: (_, ctx) => mux.discard(ctx),
                view,
                taskGraph,
                actors: self.derive([roster], ([a]) => Object.values(a.byId)),
                rooms: self.derive([index], ([r]) => Object.values(r.byId).filter(room => visibleRoom(room, seatId(rootActorId))).map(canonicalRoom)),
                pendingApprovals: pending.pendingApprovals,
                pendingQuestions: pending.pendingQuestions,
                contextInventory: makeInventoryCell(self, root.id, view),
                ping: async () => ({ pid: process.pid, id, conversationId: root.id }),
                async submit({ text, conversationId, runEpochId, ...options }, ctx) {
                    const id = conversationId ?? root.id;
                    await onTrackConversation?.(id, ctx, false);
                    const sub = await runtime.submitInput({ conversationId: id, runEpochId, ...options, content: text }, ctx);
                    if (id === root.id && text.trim()) {
                        void syncCatalogMetadata(pgSql, start.id, {
                            autoTitleText: text, preview: text.replace(/\s+/g, " ").trim().slice(0, 120), conversationId: root.id,
                        });
                    }
                    return { id: sub.id, conversationId: id };
                },
                editQueuedSubmission: controls.editQueuedSubmission,
                withdrawQueuedSubmission: controls.withdrawQueuedSubmission,
                wakeActorNow: controls.wakeActorNow,
                wakeActors: (input, ctx) => wakeStandingActors(harness, actors, input, ctx),
                joinActors: (input, ctx) => joinStandingActors(harness, actors, input, ctx),
                abortEpoch: controls.abortEpoch,
                cutoffActors: controls.cutoffActors,
                holdScope: controls.holdScope,
                hotSwapModel: controls.hotSwapModel,
                readActorEvents: async (input) => eventStream.readActorEvents(input),
                readEvents: async (input) => eventStream.readEvents(input),
                async continueRun({ conversationId, requestId }, ctx) {
                    const conversation = await target(conversationId, ctx);
                    await onTrackConversation?.(conversation.id, ctx, false);
                    await readyModel(runtime, conversation.id, ctx, hostModels);
                    const sub = await conversation.submit({ type: "continue", requestId }, ctx);
                    return { id: sub.id, conversationId: conversation.id };
                },
                async abort({ conversationId, submissionId }, ctx) {
                    const conversation = await target(conversationId, ctx);
                    if (submissionId !== undefined)
                        return (await harness.abortSubmission(submissionId, ctx, conversation.id)) === "aborted";
                    await conversation.abort(ctx);
                    return true;
                },
                async entries({ conversationId, minEntryId, maxEntryId, order, limit = 50, cursor }, ctx) {
                    const conversation = await target(conversationId, ctx);
                    return conversation.entries({ minEntryId: minEntryId, maxEntryId: maxEntryId, order }, limit, cursor, ctx);
                },
                async configure({ conversationId, ...change }, ctx) {
                    const conversation = await target(conversationId, ctx);
                    if (change.model)
                        change.model = canonicalModel(change.model);
                    if (change.model)
                        await hostModels?.hydrate(change.model, ctx, start.id);
                    else if (hostModels && change.thinkingLevel !== undefined)
                        await readyModel(runtime, conversation.id, ctx, hostModels);
                    await conversation.commit(tx => configureSeat(models, tx, conversation.id, change), ctx);
                    return true;
                },
                async ensureActor(input, ctx) {
                    const actor = normalizeEnsureActor(input);
                    if (actor.agent?.model)
                        await hostModels?.hydrate(actor.agent.model, ctx, start.id);
                    const conv = await actors.ensure(actor, ctx);
                    await readyModel(runtime, conv.id, ctx, hostModels);
                    await onTrackConversation?.(conv.id, ctx, true);
                    const state = await harness.snapshot(ActorState, conv.id, ctx);
                    if (!state?.id)
                        throw new Error("actor_missing");
                    return actorSummary(state, conv.id);
                },
                async invalidateGuidance({ revision }) {
                    const guidance = runtime.guidance;
                    guidance.invalidateOverlay?.(revision);
                    await runtime.refreshSettings();
                    return true;
                },
                async fork(input, ctx) {
                    if (input.mode === "cow" || input.mode === "clone") {
                        const host = extensions.getHost?.();
                        if (!host || !pgSql)
                            throw new Error("catalog_required");
                        const catalog = await host.get(CatalogContract, {}, ctx);
                        try {
                            const child = await catalog.createSession({ parentSessionId: start.id, fork: input }, ctx);
                            return { sessionId: child.id, conversationId: child.conversationId ?? ROOT_CONVERSATION_ID,
                                disposition: input.disposition ?? (input.mode === "cow" ? "rehearsal" : "live"),
                                ...(input.label !== undefined && { label: input.label }) };
                        }
                        finally {
                            catalog.release();
                        }
                    }
                    const { conversationId, entryId, rebindActorId, actorName, standing } = input;
                    const parent = await target(conversationId, ctx);
                    const fork = rebindActorId
                        ? await actors.fork(parent, entryId, ctx, {
                            id: rebindActorId,
                            ...(actorName !== undefined ? { name: actorName } : {}),
                            ...(standing !== undefined ? { standing } : {}),
                        }, true)
                        : await actors.fork(parent, entryId, ctx);
                    await readyModel(runtime, fork.id, ctx, hostModels);
                    await onTrackConversation?.(fork.id, ctx, false);
                    return { conversationId: fork.id };
                },
                async compact({ conversationId, instructions }, ctx) {
                    const conversation = await target(conversationId, ctx);
                    await readyModel(runtime, conversation.id, ctx, hostModels);
                    return { taskId: await conversation.compact(instructions, ctx) };
                },
                async windowOp(op, ctx) { return windowOp(await target(op.conversationId, ctx), op, ctx); },
                async excise({ actorId, entryIds, replacement, conversationId }, ctx) {
                    actorId = canonicalizeActorId(actorId);
                    const listed = await actors.find(actorId, ctx);
                    if (listed && (conversationId === undefined || conversationId === listed.id)) {
                        return exciseActorEntries(harness, listed.id, entryIds, replacement, ctx);
                    }
                    if (conversationId !== undefined) {
                        const direct = await harness.conversation(conversationId, ctx);
                        if (!direct)
                            return false;
                        const state = await harness.snapshot(ActorState, direct.id, ctx);
                        if (state?.id === actorId || actorId === "branch:" + direct.id) {
                            return exciseActorEntries(harness, direct.id, entryIds, replacement, ctx);
                        }
                    }
                    return false;
                },
                async setWorkflow({ conversationId, workflow, turnId, required, facts }, ctx) {
                    const conv = await target(conversationId, ctx);
                    await conv.commit(async (tx) => {
                        const doc = await tx.doc(WorkflowObligations, conv.id);
                        if (workflow !== undefined)
                            doc.workflow = workflow;
                        if (turnId !== undefined)
                            doc.turnId = turnId;
                        if (required !== undefined)
                            doc.required = required.map(r => ({ ...r }));
                        if (facts !== undefined)
                            doc.facts = { ...doc.facts, ...facts };
                    }, ctx);
                    return true;
                },
                async listArtifacts({ conversationId, limit }, ctx) {
                    const conv = await target(conversationId, ctx);
                    return listArtifacts(harness, mux, conv.id, ctx, limit);
                },
                async readArtifact({ conversationId, id: artifactId, revision, includeHistory, historyLimit }, ctx) {
                    const conv = await target(conversationId, ctx);
                    return readArtifact(harness, mux, conv.id, artifactId, ctx, { revision, includeHistory, historyLimit });
                },
                async mutateArtifact(op, ctx) {
                    const conv = await target("conversationId" in op ? op.conversationId : undefined, ctx);
                    return changeArtifact(harness, mux, conv.id, op, ctx);
                },
                async listRoomsForActor({ actorId }, ctx) {
                    const all = (await harness.snapshot(Rooms, ctx))?.byId ?? {};
                    return Object.values(all).filter(room => visibleRoom(room, seatId(actorId))).map(canonicalRoom);
                },
                answerApproval: controls.answerApproval,
                answerQuestion: controls.answerQuestion,
                ...extensions.session?.(runtime, self),
            };
        });
        host.serve(ConversationContract, ({ conversationId }, _principal, self) => {
            const convId = conversationId;
            const view = self.follow((observer, ctx) => harness.observeConversation(convId, observer, ctx));
            return {
                view,
                contextInventory: makeInventoryCell(self, convId, view),
            };
        });
        host.serve(RoomContract, ({ roomId }, _principal, self) => extensions.room?.(runtime, roomId, self) ?? createRoom(runtime, roomId, self));
    });
}
function resolveBundledAsset(envKey, siblingName) {
    const fromEnv = process.env[envKey];
    if (fromEnv) {
        const resolved = isAbsolute(fromEnv) ? fromEnv : fileURLToPath(new URL(fromEnv, import.meta.url));
        if (existsSync(resolved))
            return resolved;
    }
    for (const prefix of ["./", "./workers/", "../../workers/"]) {
        const path = fileURLToPath(new URL(prefix + siblingName, import.meta.url));
        if (existsSync(path))
            return path;
    }
    return undefined;
}
// The direct worker bootstrap carries the same roots as the Chord facet over V8 IPC.
const validRoots = compile(hostGuidanceRoots);
export async function openSessionWorker(start, ctx, extensions = {}) {
    const deps = extensions.core;
    const hostRoots = start.guidanceRoots ?? {};
    if (!validRoots.check(hostRoots))
        throw new Error("invalid_guidance_roots");
    const shipped = resolveShippedGuidanceDir();
    const layers = {
        ...hostRoots,
        shipped: hostRoots.shipped ?? shipped,
        global: hostRoots.global ?? join(start.dataDir, "guidance"),
        // PostgreSQL has no per-session directory. Do not mount the global root twice.
        session: hostRoots.session ?? (start.dbPath ? join(dirname(start.dbPath), "guidance") : undefined),
    };
    const bridgeCtx = {
        dataDir: start.dataDir,
        resolveSessionId: async () => start.id,
        scopeFor: () => start.scope,
        getHost: () => extensions.getHost?.(),
    };
    const hostOverlay = start.hasHostGuidanceOverlay && extensions.getHost
        ? createHostGuidanceOverlay(bridgeCtx)
        : undefined;
    const fileRoots = fileRootsFor(layers);
    const guidance = deps?.guidance ?? createGuidanceResolver(layers, hostOverlay ? { overlay: hostOverlay } : undefined);
    const initial = hostOverlay ? { compaction: {}, retry: {}, attachments: {}, spendLimitUsd: undefined } : await workerSettings(guidance);
    const loaded = {
        compaction: { ...initial.compaction, ...deps?.settings?.compaction },
        retry: { ...initial.retry, ...deps?.retry },
        attachments: { ...initial.attachments, ...deps?.attachments },
    };
    let spendLimitUsd = initial.spendLimitUsd;
    const codemodeWorker = resolveBundledAsset("RPH_CODEMODE_WORKER", "codemode-worker.js");
    const codemodeWasm = resolveBundledAsset("RPH_CODEMODE_WASM", "quickjs.wasm");
    const codemodeSandbox = (codemodeWorker || codemodeWasm)
        ? {
            ...(codemodeWorker ? { workerUrl: pathToFileURL(codemodeWorker) } : {}),
            ...(codemodeWasm ? { wasm: await loadQuickJSWasm(codemodeWasm) } : {}),
        }
        : undefined;
    let harnessRef;
    let modelsRef;
    let boundSession;
    const specMap = new Map();
    for (const spec of start.hostTools ?? [])
        specMap.set(spec.name, spec);
    const toolText = hostOverlay
        ? guidanceText(layers.shipped, shipped)
        : guidanceText(...layerOrder(fileRoots).map(name => fileRoots[name]), shipped);
    const customRequiresApproval = extensions.tools?.requiresApproval;
    const customApprovalPreview = extensions.tools?.approvalPreview;
    const getHarness = () => {
        if (!harnessRef)
            throw new Error("session_unbound");
        return harnessRef;
    };
    const images = createRphFitImagesExtension();
    const toolExtensions = createRphToolsExtensions({
        text: toolText,
        harness: getHarness,
        windowOp: (conversation, op, callCtx) => windowOp(conversation, op, callCtx),
        listWindow: createListWindow(() => modelsRef, () => harnessRef),
        registerActor: (tx, id, actor) => registerActor(tx, id, actor, false, false, models),
        room: createSessionRoomRouter(() => boundSession),
        files: {
            roots: fileRoots,
            ...(hostOverlay ? { overlay: hostOverlay } : {}),
            unreached: hostRoots.unreached,
            allowedTopDirs: hostRoots.allowedTopDirs,
        },
        codemode: codemodeSandbox ? { sandbox: codemodeSandbox } : {},
        ...extensions.tools,
        workflow: { ...extensions.tools?.workflow, artifacts: {
                mutate: (id, input, context) => changeArtifact(getHarness(), boundSession.mux, id, input, context),
                read: (id, key, revision, context) => readArtifact(getHarness(), boundSession.mux, id, key, context, { revision }),
                list: (id, context) => listArtifacts(getHarness(), boundSession.mux, id, context),
            } },
        requiresApproval: async (call, api) => {
            if (customRequiresApproval && await customRequiresApproval(call, api))
                return true;
            return specMap.get(call.name)?.requiresApproval === true;
        },
        approvalPreview: async (call, api) => {
            if (customApprovalPreview) {
                const preview = await customApprovalPreview(call, api);
                if (preview)
                    return preview;
            }
            return specMap.get(call.name)?.approvalPreview;
        },
    });
    const fauxTagExt = createFauxActorTagExtension(start.faux);
    const models = deps?.models ?? createRphModels();
    const seatExtensions = [
        createToolAllowlistGuardExtension(async (id, ctx) => {
            const tools = (await getHarness().snapshot(ActorState, id, ctx))?.tools;
            return isActorToolMap(tools) ? tools : undefined;
        }),
        createActorRuntimeExtension(start.id, models),
        createSpendLimitGate(getHarness, (api, callCtx) => readConversationSpend(api, callCtx, spendLimitUsd)),
        createHoldGateExtension(getHarness),
    ];
    const core = createCoreSessionExtensions({
        ...deps,
        models,
        guidance,
        retry: loaded.retry,
        attachments: loaded.attachments,
        extensions: [...seatExtensions, ...toolExtensions, ...fauxTagExt, ...(deps?.extensions ?? []), images],
        settings: { ...deps?.settings, compaction: loaded.compaction,
            ...(deps?.settings?.extensions && { extensions: [...seatExtensions, ...deps.settings.extensions] }) },
    });
    modelsRef = models;
    if (start.hostTools?.length) {
        core.registry.install(createHostToolsExtension(bridgeCtx, start.hostTools, undefined, "rph.host.tools"));
    }
    const fauxModel = start.faux ? installFauxProvider(models, start.faux) : undefined;
    if (!deps?.models && !start.faux) {
        const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
        for (const provider of builtinProviders())
            models.setProvider(provider);
    }
    const hostModelBridge = (start.hasHostModels || start.hostModels?.length) && !start.faux
        ? bindHostModels(models, bridgeCtx)
        : undefined;
    hostModelBridge?.registerAll(start.hostModels ?? []);
    // Both local and host-selected fallbacks change the seat's Pi model.
    core.registry.install(hostRetry(getHarness, hostModelBridge, loaded.retry, models));
    let ownedPgHandle;
    let pgSql;
    let storage;
    if (extensions.storage) {
        storage = extensions.storage;
    }
    else if (start.pgUrl) {
        pgSql = createPostgresPool(start.pgUrl, { max: 4 });
        storage = await openPostgresStorage(pgSql, start.id, { workerLeasePool: pgSql, ownsPool: true });
    }
    else if (start.dbPath) {
        // Pluggable non-default SQLite storage path for isolated unit callers.
        storage = await openNodeSqliteStorage(start.dbPath, { busyTimeoutMs: 30_000 });
    }
    else {
        ownedPgHandle = await ensurePostgresConnection({ dataDir: start.dataDir });
        pgSql = ownedPgHandle.sql;
        storage = await openPostgresStorage(pgSql, start.id, { workerLeasePool: pgSql, ownsPool: false });
    }
    const defaults = { ...core.options, telemetry: ctx.telemetry };
    let harness;
    let stopWatching;
    let detachRootPreview;
    let detachActorProv;
    let provenanceTracker;
    let eventStream;
    let acp;
    let resumed = false;
    try {
        harness = await Harness.open(storage, extensions.options?.(start, defaults) ?? defaults, ctx);
        harnessRef = harness;
        let latest;
        function refreshSettings() {
            // An invalidation racing a newer revision waits for the newer settings
            // to land. The room, retry and compaction handlers retain these objects.
            const refresh = workerSettings(guidance).then(next => {
                if (refresh !== latest)
                    return latest;
                for (const target of Object.values(loaded)) {
                    for (const key of Object.keys(target))
                        Reflect.deleteProperty(target, key);
                }
                Object.assign(loaded.compaction, next.compaction, deps?.settings?.compaction);
                Object.assign(loaded.retry, next.retry, deps?.retry);
                Object.assign(loaded.attachments, next.attachments, deps?.attachments);
                spendLimitUsd = next.spendLimitUsd;
            });
            latest = refresh;
            return refresh;
        }
        stopWatching = guidance.watch(() => { void refreshSettings().catch(() => console.error("guidance_refresh_failed")); });
        const busy = new Cell({ tasks: 0 });
        provenanceTracker = createProvenanceTracker(harness, start);
        const publicGraph = new Cell({ tasks: {} });
        const trackTaskGraph = (g) => {
            const visible = Object.entries(g.tasks).filter(([, task]) => task.kind !== seatTurnKind);
            publicGraph.set(visible.length === Object.keys(g.tasks).length ? g : { tasks: Object.fromEntries(visible) });
            busy.set({ tasks: visible.length });
            for (const task of Object.values(g.tasks)) {
                void provenanceTracker.track(task.conversationId, false);
                for (const childId of task.conversations)
                    void provenanceTracker.track(childId, true);
            }
        };
        const graph = await harness.observeTaskGraph({
            advance(call) {
                if (call.kind === "value")
                    trackTaskGraph(call.value);
            },
            end() { },
        }, ctx);
        trackTaskGraph(graph.value);
        const effectiveModel = fauxModel ?? (start.model && canonicalModel(start.model));
        const initialAgent = {
            ...(effectiveModel ? { model: effectiveModel } : {}),
            ...(start.thinkingLevel ? { thinkingLevel: start.thinkingLevel } : {}),
        };
        const primary = await harness.root(ctx, { agent: initialAgent });
        let root = primary;
        if (start.conversationId !== undefined && start.conversationId !== primary.id) {
            const targetConv = await harness.conversation(start.conversationId, ctx);
            if (!targetConv)
                throw new Error("conversation_missing");
            root = targetConv;
        }
        if (effectiveModel) {
            await harness.commit(async (tx) => {
                const agent = await tx.doc(AgentDoc, root.id);
                if (!agent.model || (fauxModel && agent.model.provider !== fauxModel.provider)) {
                    await configure(tx, root.id, initialAgent);
                }
            }, ctx);
        }
        const session = await core.bind(harness, root, ctx, { id: start.id, storage, sql: pgSql });
        boundSession = session;
        const submitInput = workerInput(session, images, hostModelBridge);
        eventStream = createSessionEventStream(harness, root.id);
        await eventStream.ready;
        acp = createSessionAcpBridge({ start, registry: core.registry, harness, models, hostModels: hostModelBridge, eventStream });
        const controls = createSessionControls({
            acp,
            harness, root, models, actors: session.actors, hostModels: hostModelBridge,
            sessionId: start.id, getHost: extensions.getHost, mux: session.mux,
        });
        // Headless provenance tracking across root, all actors, and delegated/background conversations
        // regardless of UI contextInventory subscribers or storage backend.
        await provenanceTracker.track(root.id, false);
        const actorObs = await harness.observeDoc(Actors, {
            advance(call) {
                if (call.kind !== "value")
                    return;
                for (const a of Object.values(call.value.byId))
                    void provenanceTracker.track(a.conversationId, false);
            },
            end() { },
        }, ctx);
        if (actorObs) {
            for (const a of Object.values(actorObs.value.byId))
                await provenanceTracker.track(a.conversationId, false);
            detachActorProv = () => actorObs.detach();
        }
        // Keep catalog preview & updated_at fresh as new entries commit to PostgreSQL.
        if (pgSql) {
            let lastPreviewEntryId = 0;
            const obs = await harness.observeConversation(root.id, {
                advance(call) {
                    if (call.kind !== "value")
                        return;
                    const tail = call.value.entries.at(-1);
                    if (!tail || tail.id <= lastPreviewEntryId)
                        return;
                    if (tail.kind === "pi.assistant" || tail.kind === "pi.user" || tail.kind === "rph.room.speech") {
                        const preview = previewFromEntry(tail, 120);
                        if (preview) {
                            lastPreviewEntryId = tail.id;
                            void syncCatalogMetadata(pgSql, start.id, { preview, conversationId: root.id });
                        }
                    }
                },
                end() { },
            }, ctx);
            detachRootPreview = () => obs.detach();
        }
        const facet = createSessionWorkerFacet({ start, hostModels: hostModelBridge, pgSql, publicGraph, eventStream, controls, submitInput, refreshSettings, ...session }, extensions, (convId, _ctx, isFresh) => provenanceTracker.track(convId, isFresh));
        const readyGuidance = async (callCtx = ctx) => {
            await warmSessionModels(session, root.id, initialAgent, deps?.actors, callCtx, hostModelBridge);
            if (!hostOverlay)
                return;
            await guidance.refreshOverlay(undefined, callCtx);
            await refreshSettings();
        };
        const resume = () => {
            if (resumed)
                return;
            resumed = true;
            harness.resume();
        };
        if (!extensions.getHost) {
            await warmSessionModels(session, root.id, initialAgent, deps?.actors, ctx, hostModelBridge);
            resume();
        }
        return {
            facet,
            submitInput,
            busy,
            readyGuidance,
            resume,
            async close(context) {
                await acp?.close().catch(() => console.error("acp.close_failed"));
                eventStream?.close();
                detachRootPreview?.();
                detachActorProv?.();
                graph.detach();
                stopWatching?.();
                await provenanceTracker?.flush();
                provenanceTracker?.close();
                try {
                    await harness.close(context);
                }
                finally {
                    await ownedPgHandle?.close();
                }
            },
        };
    }
    catch (error) {
        await acp?.close().catch(() => console.error("acp.close_failed"));
        eventStream?.close();
        detachRootPreview?.();
        detachActorProv?.();
        provenanceTracker?.close();
        stopWatching?.();
        if (harness)
            await harness.close(BACKGROUND_CONTEXT).catch(() => { });
        else
            await storage.close(BACKGROUND_CONTEXT).catch(() => { });
        await ownedPgHandle?.close().catch(() => { });
        throw error;
    }
}
//# sourceMappingURL=session-runtime.js.map