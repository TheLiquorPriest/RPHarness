// PLAN §§2–4,6, 2.1.1.10. Per-session Pi Durable Harness runtime and Chord session facet.
// Uses PostgresStorage by default (per-session_id MVCC isolation, zero file locks, zero
// cross-session actor bleed) while accepting pluggable Storage via SessionExtensions.
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadQuickJSWasm } from "@earendil-works/pi-codemode";
import { constant, defineFacet, type Host, type Implementation, type Self } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { Actors, ActorState, Rooms, createCoreSessionExtensions, registerActor, visibleRoom,
  type CoreSession, type CoreDependencies } from "../../core/index.ts";
import { autoTitleFromText, buildContextInventory, contextInventory, exciseActorEntries, isRawMachineTitle, previewFromEntry, windowOp } from "../../context/index.ts";
import { createGuidanceResolver, mapping, resolveShippedGuidanceDir, type GuidanceResolver } from "../../guidance/index.ts";
import { createRphModels } from "../../models/index.ts";
import { AgentDoc, configure, defineDoc, Harness, type AgentState, type Conversation,
  type ConversationId, type Cursor, type EntryId, type HarnessOptions, type Storage, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ConversationContract, RoomContract, SessionContract, type EntryProvenance, type HostToolSpec } from "rp-harness/contracts";
import type { Sql } from "postgres";
import { openPostgresStorage } from "../../storage/postgres/index.ts";
import { pendingViews } from "../../tools/room/gates.ts";
import { listSessionArtifacts, mutateSessionArtifact, readSessionArtifact, WorkflowObligations } from "../../tools/room/workflow.ts";
import { guidanceText } from "../../tools/files/guidance-text.ts";
import { createRphToolsExtensions, type RphToolsOptions } from "../../tools/window/tools.ts";
import { createPostgresPool, ensurePostgresConnection, type PostgresHandle } from "../postgres/index.ts";
import { loadConversationChain, queryFullWindowEntries } from "../read-plane/index.ts";
import { bindHostModels, createHostCredentialStore, createHostToolsExtension, type HostBridgeContext, type HostModelBridge } from "./host-bridge.ts";
import { createRoom } from "./rooms.ts";
import { createFauxActorTagExtension, createListWindow, createSessionRoomRouter, installFauxProvider } from "./session-helpers.ts";
import { ApprovalSignal, Cell, QuestionSignal, type Start } from "./supervisor.ts";

export { ApprovalSignal, QuestionSignal };

export const SessionBindings = defineDoc<{
  bySession: Record<string, number>;
  byConversation?: Record<string, string>;
}>({
  kind: "rph.session.bindings",
  version: 1,
  scope: "session",
  initial: () => ({ bySession: {}, byConversation: {} }),
  checkpointWhen: () => true,
});

export const ProvenanceDoc = defineDoc<{
  byEntryId: Record<string, EntryProvenance>;
}>({
  kind: "rph.provenance",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ byEntryId: {} }),
  checkpointWhen: (_, __, info) => info.deltasSinceBase >= 64,
});

type Runtime = CoreSession & { start: Start; hostModels?: HostModelBridge; pgSql?: Sql };
export interface SessionExtensions {
  storage?: Storage;
  core?: CoreDependencies;
  tools?: Partial<Omit<RphToolsOptions, "harness">>;
  getHost?: () => Host | undefined;
  options?(start: Start, defaults: HarnessOptions): HarnessOptions;
  session?(runtime: Runtime, self: Self): Partial<Implementation<typeof SessionContract>>;
  room?(runtime: Runtime, roomId: string, self: Self): Implementation<typeof RoomContract>;
}

async function workerSettings(guidance: GuidanceResolver) {
  const config = (await guidance.resolve("config.yml"))?.header;
  const compaction = mapping(config?.compaction) ? config.compaction : {};
  const results = mapping(config?.results) ? config.results : {};
  const calls = mapping(config?.calls) ? config.calls : {};
  const natural = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
  const fallback = calls.refusalFallback;
  return {
    compaction: Object.fromEntries(["reserveTokens", "keepRecentTokens", "backgroundTokens"]
      .filter(key => natural(compaction[key])).map(key => [key, compaction[key] as number])),
    attachments: natural(results.doorTokens) ? { doorTokens: results.doorTokens } : {},
    retry: {
      ...(natural(calls.retries) ? { retries: calls.retries } : {}),
      ...(natural(calls.refusalRetries) ? { refusalRetries: calls.refusalRetries } : {}),
      ...(natural(calls.retryWaitSeconds) ? { delayMs: calls.retryWaitSeconds * 1000 } : {}),
      ...(mapping(fallback) && typeof fallback.provider === "string" && typeof fallback.modelId === "string"
        ? { fallback: { provider: fallback.provider, modelId: fallback.modelId } } : {}),
    },
  };
}

async function syncCatalogMetadata(
  sql: Sql | undefined,
  sessionId: string,
  patch: { autoTitleText?: string; preview?: string; conversationId?: number },
): Promise<void> {
  if (!sql) return;
  try {
    const [row] = await sql<{ title: string; kind: string; created_at: string }[]>`
      SELECT title, kind, created_at FROM rph_catalog_sessions WHERE id = ${sessionId}
    `;
    if (!row) return;
    const nextTitle = patch.autoTitleText && isRawMachineTitle(row.title)
      ? autoTitleFromText(patch.autoTitleText, Number(row.created_at), row.kind === "assistant" ? "Assistant Thread" : "Session")
      : row.title;
    const preview = patch.preview ?? null;
    const now = Date.now();
    await sql`
      UPDATE rph_catalog_sessions
      SET title = ${nextTitle},
          preview = COALESCE(${preview}, preview),
          updated_at = GREATEST(updated_at, ${now}),
          conversation_id = COALESCE(${patch.conversationId ?? null}, conversation_id)
      WHERE id = ${sessionId}
    `;
  } catch { /* catalog sync is best-effort */ }
}

function createProvenanceTracker(harness: Harness, start: Start) {
  const watchers = new Map<number, () => void>();
  const chains = new Map<number, Promise<void>>();
  let closed = false;

  function enqueue(convId: ConversationId, view: import("@earendil-works/pi-durable").ConversationView, minEntryId: number) {
    if (closed) return;
    const existing = ((view.docs["rph.provenance"] as { byEntryId?: Record<string, EntryProvenance> } | undefined)?.byEntryId) ?? {};
    const fresh = view.entries.filter(
      e => e.id > minEntryId && e.kind === "pi.assistant" && !existing[String(e.id)] && e.model?.[0]?.role === "assistant",
    );
    if (!fresh.length) return;
    const agent = (view.docs["pi.agent"] ?? {}) as AgentState;
    const prev = chains.get(convId) ?? Promise.resolve();
    const next = prev.then(async () => {
      if (closed) return;
      const actorState = await harness.snapshot(ActorState, convId, BACKGROUND_CONTEXT).catch(() => undefined);
      const rawActorName = actorState?.name?.trim();
      const actorName = rawActorName && rawActorName.toLowerCase() !== "lead" ? rawActorName : undefined;
      const modelList = start.hostModels ?? [];
      await harness.commit(async tx => {
        const doc = await tx.doc(ProvenanceDoc, convId);
        for (const entry of fresh) {
          const key = String(entry.id);
          if (doc.byEntryId[key]) continue;
          const msg = entry.model![0] as unknown as {
            provider?: string;
            model?: string;
            responseModel?: string;
            thinkingLevel?: string;
            providerThinkingLevel?: string;
            timestamp?: number;
          };
          const provider = msg.provider ?? agent.model?.provider;
          const model = msg.responseModel ?? msg.model ?? agent.model?.modelId;
          const info = modelList.find(m => m.modelId === model && (!provider || m.provider === provider || m.targetProvider === provider));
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
      }, BACKGROUND_CONTEXT).catch(() => {});
    });
    chains.set(convId, next);
  }

  async function track(convId: number, isFresh = false): Promise<void> {
    if (closed || watchers.has(convId)) return;
    watchers.set(convId, () => {});
    try {
      let initialMaxId = isFresh ? 0 : Number.MAX_SAFE_INTEGER;
      const obs = await harness.observeConversation(convId as ConversationId, {
        advance(call) {
          if (call.kind === "value") enqueue(convId as ConversationId, call.value, initialMaxId);
        },
        end() {},
      }, BACKGROUND_CONTEXT);
      if (closed) {
        obs.detach();
        return;
      }
      initialMaxId = isFresh ? 0 : (obs.value.entries.at(-1)?.id ?? 0);
      watchers.set(convId, () => obs.detach());
      if (isFresh) enqueue(convId as ConversationId, obs.value, 0);
    } catch {
      watchers.delete(convId);
    }
  }

  async function flush(): Promise<void> {
    await Promise.allSettled([...chains.values()]);
  }

  function close(): void {
    closed = true;
    for (const detach of watchers.values()) detach();
    watchers.clear();
  }

  return { track, flush, close };
}

export function createSessionWorkerFacet(
  runtime: Runtime,
  extensions: SessionExtensions = {},
  onTrackConversation?: (conversationId: number, ctx: Context, isFresh?: boolean) => Promise<void> | void,
) {
  const { harness, root, rootActorId, models, actors, hostModels, start, pgSql } = runtime;
  async function target(id: number | undefined, ctx: Context) {
    if (id === undefined || id === root.id) return root;
    const conversation = await harness.conversation(id as ConversationId, ctx);
    if (!conversation) throw new Error("conversation_missing");
    return conversation;
  }
  async function ensureHydrated(conversationId: ConversationId, ctx: Context) {
    if (!hostModels) return;
    const agent = await harness.snapshot(AgentDoc, conversationId, ctx);
    if (agent?.model && !models.getModel(agent.model.provider, agent.model.modelId)) {
      await hostModels.hydrate(agent.model, ctx, start.id);
    }
  }

  function makeInventoryCell(self: Self, convId: ConversationId, viewCell: ReturnType<Self["follow"]>) {
    if (!pgSql) return self.derive([viewCell as never], ([v]) => contextInventory(v as never, models));
    return self.follow(async (observer, obsCtx) => {
      const computeFor = async (v: import("@earendil-works/pi-durable").ConversationView) => {
        if (v.before === undefined) return contextInventory(v, models);
        try {
          const ref = v.docs["pi.agent"]?.model as { provider: string; modelId: string } | undefined;
          const model = ref && models.getModel(ref.provider, ref.modelId);
          const chain = await loadConversationChain(pgSql, start.id, convId);
          if (!chain) return contextInventory(v, models);
          const fullEntries = await queryFullWindowEntries(pgSql, start.id, chain.segments);
          return buildContextInventory(fullEntries, {
            estimate: model?.estimate,
            capacity: model?.contextWindow,
            completeWindow: true,
          });
        } catch {
          return contextInventory(v, models);
        }
      };
      let refreshGen = 0;
      const invCell = new Cell(buildContextInventory([]));
      const viewObs = await harness.observeConversation(convId, {
        advance(call) {
          if (call.kind !== "value") return;
          const gen = ++refreshGen;
          void computeFor(call.value).then(next => {
            if (gen === refreshGen) invCell.set(next);
          });
        },
        end() {},
      }, obsCtx);
      invCell.set(await computeFor(viewObs.value));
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
      const taskGraph = self.follow((observer, ctx) => harness.observeTaskGraph(observer, ctx));
      const roster = self.follow((observer, ctx) => harness.observeDoc(Actors, observer, ctx));
      const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
      const pending = pendingViews(harness, self);
      return {
        pid: constant(process.pid),
        view,
        taskGraph,
        actors: self.derive([roster], ([a]) => Object.values(a.byId)),
        rooms: self.derive([index], ([r]) => Object.values(r.byId).filter(room => visibleRoom(room, rootActorId))),
        pendingApprovals: pending.pendingApprovals,
        pendingQuestions: pending.pendingQuestions,
        contextInventory: makeInventoryCell(self, root.id, view),
        ping: async () => ({ pid: process.pid, id, conversationId: root.id }),
        async submit({ text, conversationId, ...options }, ctx) {
          const conversation = await target(conversationId, ctx);
          await onTrackConversation?.(conversation.id, ctx, false);
          await ensureHydrated(conversation.id, ctx);
          const sub = await conversation.submit({ type: "input", content: text, ...options }, ctx);
          if (conversation.id === root.id && text.trim()) {
            void syncCatalogMetadata(pgSql, start.id, {
              autoTitleText: text,
              preview: text.replace(/\s+/g, " ").trim().slice(0, 120),
              conversationId: root.id,
            });
          }
          return { id: sub.id, conversationId: conversation.id };
        },
        async continueRun({ conversationId, requestId }, ctx) {
          const conversation = await target(conversationId, ctx);
          await onTrackConversation?.(conversation.id, ctx, false);
          await ensureHydrated(conversation.id, ctx);
          const sub = await conversation.submit({ type: "continue", requestId }, ctx);
          return { id: sub.id, conversationId: conversation.id };
        },
        async abort({ conversationId, submissionId }, ctx) {
          const conversation = await target(conversationId, ctx);
          if (submissionId !== undefined)
            return (await harness.abortSubmission(submissionId as SubmissionId, ctx, conversation.id)) === "aborted";
          await conversation.abort(ctx);
          return true;
        },
        async entries({ conversationId, minEntryId, maxEntryId, order, limit = 50, cursor }, ctx) {
          const conversation = await target(conversationId, ctx);
          return conversation.entries(
            { minEntryId: minEntryId as EntryId, maxEntryId: maxEntryId as EntryId, order },
            limit,
            cursor as Cursor | undefined,
            ctx,
          );
        },
        async configure({ conversationId, ...change }, ctx) {
          if (change.model) await hostModels?.hydrate(change.model, ctx, start.id);
          await (await target(conversationId, ctx)).configure(change, ctx);
          return true;
        },
        async ensureActor({ id: actorId, name, standing, systemPrompt, model }, ctx) {
          if (model) await hostModels?.hydrate(model, ctx, start.id);
          const agent = (systemPrompt !== undefined || model !== undefined)
            ? { ...(systemPrompt !== undefined ? { systemPrompt } : {}), ...(model !== undefined ? { model } : {}) }
            : undefined;
          const conv = await actors.ensure({
            id: actorId,
            ...(name !== undefined ? { name } : {}),
            ...(standing !== undefined ? { standing } : {}),
            ...(agent !== undefined ? { agent } : {}),
          }, ctx);
          await onTrackConversation?.(conv.id, ctx, true);
          const state = await harness.snapshot(ActorState, conv.id, ctx);
          return {
            id: state?.id || actorId,
            name: state?.name || name || actorId,
            conversationId: conv.id,
            standing: state?.standing ?? standing ?? false,
          };
        },
        async fork({ conversationId, entryId, rebindActorId, actorName, standing }, ctx) {
          const parent = await target(conversationId, ctx);
          const fork = rebindActorId
            ? await actors.fork(parent, entryId as EntryId, ctx, {
                id: rebindActorId,
                ...(actorName !== undefined ? { name: actorName } : {}),
                ...(standing !== undefined ? { standing } : {}),
              }, true)
            : await actors.fork(parent, entryId as EntryId, ctx);
          await onTrackConversation?.(fork.id, ctx, false);
          return { conversationId: fork.id };
        },
        async compact({ conversationId, instructions }, ctx) {
          const conversation = await target(conversationId, ctx);
          await ensureHydrated(conversation.id, ctx);
          return { taskId: await conversation.compact(instructions, ctx) };
        },
        async windowOp(op, ctx) { return windowOp(await target(op.conversationId, ctx), op, ctx); },
        async excise({ actorId, entryIds, replacement, conversationId }, ctx) {
          const listed = await actors.find(actorId, ctx);
          if (listed && (conversationId === undefined || conversationId === listed.id)) {
            return exciseActorEntries(harness, listed.id, entryIds, replacement, ctx);
          }
          if (conversationId !== undefined) {
            const direct = await harness.conversation(conversationId as ConversationId, ctx);
            if (!direct) return false;
            const state = await harness.snapshot(ActorState, direct.id, ctx);
            if (state?.id === actorId || actorId === "branch:" + direct.id) {
              return exciseActorEntries(harness, direct.id, entryIds, replacement, ctx);
            }
          }
          return false;
        },
        async setWorkflow({ conversationId, workflow, turnId, required, facts }, ctx) {
          const conv = await target(conversationId, ctx);
          await conv.commit(async tx => {
            const doc = await tx.doc(WorkflowObligations, conv.id);
            if (workflow !== undefined) doc.workflow = workflow;
            if (turnId !== undefined) doc.turnId = turnId;
            if (required !== undefined) doc.required = required.map(r => ({ ...r }));
            if (facts !== undefined) doc.facts = { ...doc.facts, ...facts };
          }, ctx);
          return true;
        },
        async listArtifacts({ conversationId, limit }, ctx) {
          const conv = await target(conversationId, ctx);
          return listSessionArtifacts(harness, conv.id, ctx, limit);
        },
        async readArtifact({ conversationId, id: artifactId, revision, includeHistory, historyLimit }, ctx) {
          const conv = await target(conversationId, ctx);
          return readSessionArtifact(harness, conv.id, artifactId, ctx, { revision, includeHistory, historyLimit });
        },
        async mutateArtifact({ conversationId, ...op }, ctx) {
          const conv = await target(conversationId, ctx);
          return mutateSessionArtifact(harness, conv.id, op, ctx);
        },
        async listRoomsForActor({ actorId }, ctx) {
          const all = (await harness.snapshot(Rooms, ctx))?.byId ?? {};
          return Object.values(all).filter(room => visibleRoom(room, actorId));
        },
        async answerApproval({ taskId, key, ...answer }, ctx) {
          return await harness.signal(taskId as TaskId, ApprovalSignal, key, answer, ctx) === "delivered";
        },
        async answerQuestion({ taskId, key, ...answer }, ctx) {
          return await harness.signal(taskId as TaskId, QuestionSignal, key, answer, ctx) === "delivered";
        },
        ...extensions.session?.(runtime, self),
      };
    });
    host.serve(ConversationContract, ({ conversationId }, _principal, self) => {
      const convId = conversationId as ConversationId;
      const view = self.follow((observer, ctx) => harness.observeConversation(convId, observer, ctx));
      return {
        view,
        contextInventory: makeInventoryCell(self, convId, view),
      };
    });
    host.serve(RoomContract, ({ roomId }, _principal, self) =>
      extensions.room?.(runtime, roomId, self) ?? createRoom(runtime, roomId, self));
  });
}

function resolveBundledAsset(envKey: string, siblingName: string): string | undefined {
  const fromEnv = process.env[envKey];
  if (fromEnv) {
    const resolved = isAbsolute(fromEnv) ? fromEnv : fileURLToPath(new URL(fromEnv, import.meta.url));
    if (existsSync(resolved)) return resolved;
  }
  const sibling = fileURLToPath(new URL(`./${siblingName}`, import.meta.url));
  if (existsSync(sibling)) return sibling;
  return undefined;
}

export async function openSessionWorker(start: Start, ctx: Context, extensions: SessionExtensions = {}) {
  const deps = extensions.core;
  const hostRoots = start.guidanceRoots;
  const fileRoots = {
    shipped: hostRoots?.shipped ?? resolveShippedGuidanceDir(),
    user: hostRoots?.user ?? join(start.dataDir, "guidance"),
    ...(hostRoots?.world ? { world: hostRoots.world } : {}),
    chat: hostRoots?.chat ?? join(start.dbPath ? dirname(start.dbPath) : start.dataDir, "guidance"),
  };
  const guidance = deps?.guidance ?? createGuidanceResolver(fileRoots);
  const initial = await workerSettings(guidance);
  const loaded = {
    compaction: { ...initial.compaction, ...deps?.settings?.compaction },
    retry: { ...initial.retry, ...deps?.retry },
    attachments: { ...initial.attachments, ...deps?.attachments },
  };
  const codemodeWorker = resolveBundledAsset("RPH_CODEMODE_WORKER", "codemode-worker.js");
  const codemodeWasm = resolveBundledAsset("RPH_CODEMODE_WASM", "quickjs.wasm");
  const codemodeSandbox = (codemodeWorker || codemodeWasm)
    ? {
        ...(codemodeWorker ? { workerUrl: pathToFileURL(codemodeWorker) } : {}),
        ...(codemodeWasm ? { wasm: await loadQuickJSWasm(codemodeWasm) } : {}),
      }
    : undefined;

  let harnessRef: Harness | undefined;
  let modelsRef: ReturnType<typeof createCoreSessionExtensions>["models"] | undefined;
  let boundSession: CoreSession | undefined;
  const specMap = new Map<string, HostToolSpec>();
  for (const spec of start.hostTools ?? []) specMap.set(spec.name, spec);

  const bridgeCtx: HostBridgeContext = {
    resolveSessionId: async () => start.id,
    scopeFor: () => start.scope,
    getHost: () => extensions.getHost?.(),
  };

  const toolText = guidanceText(fileRoots.chat, fileRoots.world, fileRoots.user, fileRoots.shipped, resolveShippedGuidanceDir());
  const customRequiresApproval = extensions.tools?.requiresApproval;
  const customApprovalPreview = extensions.tools?.approvalPreview;

  const toolExtensions = createRphToolsExtensions({
    text: toolText,
    harness: () => {
      if (!harnessRef) throw new Error("session_unbound");
      return harnessRef;
    },
    windowOp: (conversation, op, callCtx) => windowOp(conversation, op, callCtx),
    listWindow: createListWindow(() => modelsRef, () => harnessRef),
    registerActor: (tx, id, actor) => registerActor(tx, id, actor, false),
    room: createSessionRoomRouter(() => boundSession),
    files: {
      roots: fileRoots,
      ...(hostRoots?.unreached?.length ? { unreached: hostRoots.unreached } : {}),
      ...(hostRoots?.allowedTopDirs ? { allowedTopDirs: hostRoots.allowedTopDirs } : {}),
    },
    codemode: codemodeSandbox ? { sandbox: codemodeSandbox } : {},
    workflow: {},
    ...extensions.tools,
    requiresApproval: async (call, api) => {
      if (customRequiresApproval && await customRequiresApproval(call, api)) return true;
      return specMap.get(call.name)?.requiresApproval === true;
    },
    approvalPreview: async (call, api) => {
      if (customApprovalPreview) {
        const preview = await customApprovalPreview(call, api);
        if (preview) return preview;
      }
      return specMap.get(call.name)?.approvalPreview;
    },
  });

  const hostModels = !deps?.models && start.hasHostModels
    ? createRphModels({ credentials: createHostCredentialStore(bridgeCtx) })
    : undefined;
  const fauxTagExt = createFauxActorTagExtension(start.faux);
  const core = createCoreSessionExtensions({
    ...deps,
    ...(hostModels ? { models: hostModels } : {}),
    guidance,
    retry: loaded.retry,
    attachments: loaded.attachments,
    extensions: [...toolExtensions, ...fauxTagExt, ...(deps?.extensions ?? [])],
    settings: { ...deps?.settings, compaction: loaded.compaction },
  });
  const { models } = core;
  modelsRef = models;

  if (start.hostTools?.length) {
    core.registry.install(createHostToolsExtension(bridgeCtx, start.hostTools, undefined, "rph.host.tools"));
  }

  const fauxModel = start.faux ? installFauxProvider(models, start.faux) : undefined;
  if (!deps?.models && !start.faux) {
    const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
    for (const provider of builtinProviders()) models.setProvider(provider);
  }
  const hostModelBridge = (start.hasHostModels || start.hostModels?.length) && !start.faux
    ? bindHostModels(models, bridgeCtx)
    : undefined;
  if (hostModelBridge && start.hostModels?.length) {
    hostModelBridge.registerAll(start.hostModels);
  }

  let ownedPgHandle: PostgresHandle | undefined;
  let pgSql: Sql | undefined;
  let storage: Storage;
  if (extensions.storage) {
    storage = extensions.storage;
  } else if (start.pgUrl) {
    pgSql = createPostgresPool(start.pgUrl, { max: 4 });
    storage = await openPostgresStorage(pgSql, start.id, { ownsPool: true });
  } else if (start.dbPath) {
    // Pluggable non-default SQLite storage path for isolated unit callers.
    storage = await openNodeSqliteStorage(start.dbPath, { busyTimeoutMs: 30_000 });
  } else {
    ownedPgHandle = await ensurePostgresConnection({ dataDir: start.dataDir });
    pgSql = ownedPgHandle.sql;
    storage = await openPostgresStorage(pgSql, start.id, { ownsPool: false });
  }

  const defaults = core.options;
  let harness: Harness | undefined;
  let stopWatching: (() => void) | undefined;
  let detachRootPreview: (() => void) | undefined;
  let detachActorProv: (() => void) | undefined;
  let provenanceTracker: ReturnType<typeof createProvenanceTracker> | undefined;
  let resumed = false;
  try {
    harness = await Harness.open(storage, extensions.options?.(start, defaults) ?? defaults, ctx);
    harnessRef = harness;
    let generation = 0;
    stopWatching = guidance.watch(() => {
      const version = ++generation;
      void workerSettings(guidance).then(next => {
        if (generation !== version) return;
        for (const targetObj of Object.values(loaded)) {
          for (const key of Object.keys(targetObj)) Reflect.deleteProperty(targetObj, key);
        }
        Object.assign(loaded.compaction, next.compaction, deps?.settings?.compaction);
        Object.assign(loaded.retry, next.retry, deps?.retry);
        Object.assign(loaded.attachments, next.attachments, deps?.attachments);
      }).catch(() => {});
    });

    const busy = new Cell({ tasks: 0 });
    provenanceTracker = createProvenanceTracker(harness, start);
    const trackTaskGraph = (g: import("@earendil-works/pi-durable").TaskGraph) => {
      busy.set({ tasks: Object.keys(g.tasks).length });
      for (const task of Object.values(g.tasks)) {
        void provenanceTracker!.track(task.conversationId, false);
        for (const childId of task.conversations) void provenanceTracker!.track(childId, true);
      }
    };
    const graph = await harness.observeTaskGraph({
      advance(call) {
        if (call.kind === "value") trackTaskGraph(call.value);
      },
      end() {},
    }, ctx);
    trackTaskGraph(graph.value);

    const effectiveModel = fauxModel ?? start.model;
    const initialAgent = {
      ...(effectiveModel ? { model: effectiveModel } : {}),
      ...(start.thinkingLevel ? { thinkingLevel: start.thinkingLevel as AgentState["thinkingLevel"] } : {}),
    };
    const primary = await harness.root(ctx, { agent: initialAgent });
    let root: Conversation = primary;
    if (start.conversationId !== undefined && start.conversationId !== primary.id) {
      const targetConv = await harness.conversation(start.conversationId as ConversationId, ctx);
      if (!targetConv) throw new Error("conversation_missing");
      root = targetConv;
    }
    if (effectiveModel) {
      await harness.commit(async tx => {
        const agent = await tx.doc(AgentDoc, root.id);
        if (!agent.model || (fauxModel && agent.model.provider !== fauxModel.provider)) {
          await configure(tx, root.id, initialAgent);
        }
      }, ctx);
    }

    const session = await core.bind(harness, root, ctx);
    boundSession = session;

    // Headless provenance tracking across root, all actors, and delegated/background conversations
    // regardless of UI contextInventory subscribers or storage backend.
    await provenanceTracker.track(root.id, false);
    const actorObs = await harness.observeDoc(Actors, {
      advance(call) {
        if (call.kind !== "value") return;
        for (const a of Object.values(call.value.byId)) void provenanceTracker!.track(a.conversationId, false);
      },
      end() {},
    }, ctx);
    if (actorObs) {
      for (const a of Object.values(actorObs.value.byId)) await provenanceTracker.track(a.conversationId, false);
      detachActorProv = () => actorObs.detach();
    }

    // Keep catalog preview & updated_at fresh as new entries commit to PostgreSQL.
    if (pgSql) {
      let lastPreviewEntryId = 0;
      const obs = await harness.observeConversation(root.id, {
        advance(call) {
          if (call.kind !== "value") return;
          const tail = call.value.entries.at(-1);
          if (!tail || tail.id <= lastPreviewEntryId) return;
          if (tail.kind === "pi.assistant" || tail.kind === "pi.user" || tail.kind === "rph.room.speech") {
            const preview = previewFromEntry(tail, 120);
            if (preview) {
              lastPreviewEntryId = tail.id;
              void syncCatalogMetadata(pgSql, start.id, { preview, conversationId: root.id });
            }
          }
        },
        end() {},
      }, ctx);
      detachRootPreview = () => obs.detach();
    }

    const facet = createSessionWorkerFacet(
      { start, hostModels: hostModelBridge, pgSql, ...session },
      extensions,
      (convId, _ctx, isFresh) => provenanceTracker!.track(convId, isFresh),
    );
    const resume = () => {
      if (resumed) return;
      resumed = true;
      harness!.resume();
    };
    if (!extensions.getHost) resume();

    return {
      facet,
      busy,
      resume,
      async close(context: Context) {
        detachRootPreview?.();
        detachActorProv?.();
        graph.detach();
        stopWatching?.();
        await provenanceTracker?.flush();
        provenanceTracker?.close();
        try {
          await harness!.close(context);
        } finally {
          await ownedPgHandle?.close();
        }
      },
    };
  } catch (error) {
    detachRootPreview?.();
    detachActorProv?.();
    provenanceTracker?.close();
    stopWatching?.();
    if (harness) await harness.close(BACKGROUND_CONTEXT).catch(() => {});
    else await storage.close(BACKGROUND_CONTEXT).catch(() => {});
    await ownedPgHandle?.close().catch(() => {});
    throw error;
  }
}
