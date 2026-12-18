// PLAN §§2–4,6, 2.1.1.9. Shared per-database Pi Durable Harness runtime and Chord
// session facet. Multiple sessions sharing one legacy rph.sqlite multiplex over one
// Harness and one SqliteStorage (busyTimeoutMs >= 30s) with conversation-safe binding
// and native Pi-Durable ApprovalSignal gating for confirm-lane host tools.
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadQuickJSWasm } from "@earendil-works/pi-codemode";
import { constant, defineFacet, type Host, type Implementation, type Self } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { Actors, ActorState, Rooms, createCoreSessionExtensions, registerActor, visibleRoom,
  type CoreSession, type CoreDependencies } from "../../core/index.ts";
import { contextInventory, exciseActorEntries, windowOp } from "../../context/index.ts";
import { createGuidanceResolver, mapping, resolveShippedGuidanceDir, type GuidanceResolver } from "../../guidance/index.ts";
import { createRphModels } from "../../models/index.ts";
import { AgentDoc, configure, defineDoc, Harness, type AgentState, type Conversation,
  type ConversationId, type Cursor, type EntryId, type HarnessOptions, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ConversationContract, RoomContract, SessionContract, type HostToolSpec } from "rp-harness/contracts";
import { pendingViews } from "../../tools/room/gates.ts";
import { listSessionArtifacts, mutateSessionArtifact, readSessionArtifact, WorkflowObligations } from "../../tools/room/workflow.ts";
import { guidanceText } from "../../tools/files/guidance-text.ts";
import { createRphToolsExtensions, type RphToolsOptions } from "../../tools/window/tools.ts";
import { openLegacyReader, prepareLegacySeat, readLegacyDoc } from "../migrate/sqlite-migrator.ts";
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

type Runtime = CoreSession & { start: Start; hostModels?: HostModelBridge };
export interface SessionExtensions {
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

export function createSessionWorkerFacet(
  runtime: Runtime,
  extensions: SessionExtensions = {},
  onTrackConversation?: (conversationId: number, ctx: Context) => Promise<void> | void,
  ownsConversation?: (conversationId?: number) => boolean,
) {
  const { harness, root, rootActorId, models, actors, hostModels, start } = runtime;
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
  return defineFacet(host => {
    host.serve(SessionContract, ({ id }, _principal, self) => {
      const view = self.follow((observer, ctx) => harness.observeConversation(root.id, observer, ctx));
      const taskGraph = self.follow((observer, ctx) => harness.observeTaskGraph(observer, ctx));
      const roster = self.follow((observer, ctx) => harness.observeDoc(Actors, observer, ctx));
      const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
      const bindings = ownsConversation
        ? self.follow(async (observer, ctx) => {
            await harness.commit(async tx => { await tx.doc(SessionBindings); }, ctx);
            return harness.observeDoc(SessionBindings, observer, ctx);
          })
        : undefined;
      const pending = pendingViews(
        harness,
        self,
        ownsConversation
          ? (item, depValues) => {
              const graph = depValues[0] as { tasks?: Record<string, { id: number; conversationId?: number; owner?: number }> } | undefined;
              const bound = depValues[1] as { bySession?: Record<string, number>; byConversation?: Record<string, string> } | undefined;
              const owned = (convId?: number) =>
                convId === undefined ||
                convId === root.id ||
                ownsConversation(convId) ||
                bound?.byConversation?.[String(convId)] === start.id;
              if (owned(item.conversationId)) return true;
              const tasks = graph?.tasks;
              let cursor = tasks ? tasks[String(item.taskId)] : undefined;
              const visited = new Set<number>();
              while (cursor && !visited.has(cursor.id)) {
                visited.add(cursor.id);
                if (owned(cursor.conversationId)) return true;
                cursor = cursor.owner !== undefined ? tasks?.[String(cursor.owner)] : undefined;
              }
              return false;
            }
          : undefined,
        bindings ? [taskGraph, bindings] : [],
      );
      return {
        pid: constant(process.pid), view, taskGraph,
        actors: self.derive([roster], ([a]) => Object.values(a.byId)),
        rooms: self.derive([index], ([r]) => Object.values(r.byId).filter(room => visibleRoom(room, rootActorId))),
        pendingApprovals: pending.pendingApprovals, pendingQuestions: pending.pendingQuestions,
        contextInventory: self.derive([view], ([v]) => contextInventory(v, models)),
        ping: async () => ({ pid: process.pid, id, conversationId: root.id }),
        async submit({ text, conversationId, ...options }, ctx) {
          const conversation = await target(conversationId, ctx);
          await ensureHydrated(conversation.id, ctx);
          const sub = await conversation.submit({ type: "input", content: text, ...options }, ctx);
          return { id: sub.id, conversationId: conversation.id };
        },
        async continueRun({ conversationId, requestId }, ctx) {
          const conversation = await target(conversationId, ctx);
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
          return conversation.entries({ minEntryId: minEntryId as EntryId, maxEntryId: maxEntryId as EntryId, order },
            limit, cursor as Cursor | undefined, ctx);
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
          await onTrackConversation?.(conv.id, ctx);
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
          await onTrackConversation?.(fork.id, ctx);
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
      const view = self.follow((observer, ctx) =>
        harness.observeConversation(conversationId as ConversationId, observer, ctx));
      return {
        view,
        contextInventory: self.derive([view], ([v]) => contextInventory(v, models)),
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

async function readLegacyKeyedConversationIds(dbPath: string): Promise<Set<number>> {
  const claimed = new Set<number>();
  if (basename(dbPath) !== "rph.sqlite" || !existsSync(dbPath)) return claimed;
  try {
    const db = await openLegacyReader(dbPath);
    try {
      for (const row of await db.all<{ id: number }>(
        "SELECT id FROM documents WHERE scope_kind='session' AND owner_id=0 AND kind='rph.key' AND retired_at IS NULL",
      )) {
        const { value } = await readLegacyDoc(db, row.id);
        if (typeof value.id === "number") claimed.add(value.id);
      }
    } finally {
      await db.close();
    }
  } catch { /* ignore unreadable/non-legacy DB */ }
  return claimed;
}

export interface DatabaseRuntime {
  readonly busy: Cell<{ tasks: number }>;
  attachSession(start: Start, ctx: Context, opts?: SessionExtensions): Promise<{
    facet: ReturnType<typeof createSessionWorkerFacet>;
    detach(): void;
  }>;
  resume(): void;
  close(ctx: Context): Promise<void>;
}

/**
 * Opens ONE shared Pi Durable Harness + SqliteStorage (busyTimeoutMs = 30s) for a canonical dbPath.
 * Multiple sessions sharing a legacy rph.sqlite attach to this single runtime without lock contention.
 */
export async function openDatabaseRuntime(
  initialStart: Start,
  ctx: Context,
  extensions: SessionExtensions = {},
): Promise<DatabaseRuntime> {
  if (basename(initialStart.dbPath) === "rph.sqlite") {
    await prepareLegacySeat(initialStart.dbPath, initialStart.dataDir);
  }
  const legacyKeyedConvIds = await readLegacyKeyedConversationIds(initialStart.dbPath);
  const deps = extensions.core;
  const hostRoots = initialStart.guidanceRoots;
  const fileRoots = {
    shipped: hostRoots?.shipped ?? resolveShippedGuidanceDir(),
    user: hostRoots?.user ?? join(initialStart.dataDir, "guidance"),
    ...(hostRoots?.world ? { world: hostRoots.world } : {}),
    chat: hostRoots?.chat ?? join(dirname(initialStart.dbPath), "guidance"),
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
  let primarySessionId = initialStart.id;
  const scopesBySession = new Map<string, Record<string, string> | undefined>([[initialStart.id, initialStart.scope]]);
  const hostsBySession = new Map<string, () => Host | undefined>();
  if (extensions.getHost) hostsBySession.set(initialStart.id, extensions.getHost);
  const conversationOwner = new Map<number, string>();
  const specsBySession = new Map<string, Map<string, HostToolSpec>>();
  const registeredHostTools = new Set<string>();
  let hostToolBatch = 0;

  async function resolveSessionId(conversationId?: number, callCtx?: Context): Promise<string> {
    if (conversationId !== undefined) {
      const direct = conversationOwner.get(conversationId);
      if (direct) return direct;
      if (harnessRef) {
        const bindings = await harnessRef.snapshot(SessionBindings, callCtx ?? BACKGROUND_CONTEXT);
        if (bindings) {
          for (const [sid, cid] of Object.entries(bindings.bySession)) {
            if (cid === conversationId) {
              conversationOwner.set(conversationId, sid);
              return sid;
            }
          }
        }
        // Walk fork/delegation parent chain when possible.
        const conv = await harnessRef.conversation(conversationId as ConversationId, callCtx ?? BACKGROUND_CONTEXT);
        const parentId = (conv as unknown as { parentId?: number } | undefined)?.parentId;
        if (typeof parentId === "number" && parentId !== conversationId) {
          const parentOwner = await resolveSessionId(parentId, callCtx);
          conversationOwner.set(conversationId, parentOwner);
          return parentOwner;
        }
      }
    }
    return primarySessionId;
  }

  function resolveHost(sessionId?: string): Host | undefined {
    if (sessionId) {
      const fn = hostsBySession.get(sessionId);
      const found = fn?.();
      if (found) return found;
    }
    for (const fn of hostsBySession.values()) {
      const found = fn();
      if (found) return found;
    }
    return extensions.getHost?.();
  }

  const bridgeCtx: HostBridgeContext = {
    resolveSessionId,
    scopeFor: sessionId => scopesBySession.get(sessionId),
    getHost: resolveHost,
  };

  async function specForCall(toolName: string, conversationId: number): Promise<HostToolSpec | undefined> {
    const sid = await resolveSessionId(conversationId);
    const own = specsBySession.get(sid)?.get(toolName);
    if (own) return own;
    for (const map of specsBySession.values()) {
      const found = map.get(toolName);
      if (found) return found;
    }
    return undefined;
  }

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
      const spec = await specForCall(call.name, api.conversationId);
      return spec?.requiresApproval === true;
    },
    approvalPreview: async (call, api) => {
      if (customApprovalPreview) {
        const preview = await customApprovalPreview(call, api);
        if (preview) return preview;
      }
      const spec = await specForCall(call.name, api.conversationId);
      return spec?.approvalPreview;
    },
  });

  const hostModels = !deps?.models && initialStart.hasHostModels
    ? createRphModels({ credentials: createHostCredentialStore(bridgeCtx) })
    : undefined;
  const fauxTagExt = createFauxActorTagExtension(initialStart.faux);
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

  function installHostTools(sessionId: string, specs?: readonly HostToolSpec[]) {
    if (!specs?.length) return;
    const map = new Map<string, HostToolSpec>();
    const fresh: HostToolSpec[] = [];
    for (const spec of specs) {
      map.set(spec.name, spec);
      if (!registeredHostTools.has(spec.name)) {
        registeredHostTools.add(spec.name);
        fresh.push(spec);
      }
    }
    specsBySession.set(sessionId, map);
    if (fresh.length) {
      const name = hostToolBatch === 0 ? "rph.host.tools" : `rph.host.tools.${hostToolBatch}`;
      hostToolBatch++;
      core.registry.install(createHostToolsExtension(bridgeCtx, fresh, undefined, name));
    }
  }
  installHostTools(initialStart.id, initialStart.hostTools);

  const fauxModel = initialStart.faux ? installFauxProvider(models, initialStart.faux) : undefined;

  if (!deps?.models && !initialStart.faux) {
    const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
    for (const provider of builtinProviders()) models.setProvider(provider);
  }
  const hostModelBridge = (initialStart.hasHostModels || initialStart.hostModels?.length) && !initialStart.faux
    ? bindHostModels(models, bridgeCtx)
    : undefined;
  if (hostModelBridge && initialStart.hostModels?.length) {
    hostModelBridge.registerAll(initialStart.hostModels);
  }

  const storage = await openNodeSqliteStorage(initialStart.dbPath, { busyTimeoutMs: 30_000 });
  const defaults = core.options;
  let harness: Harness | undefined;
  let stopWatching: (() => void) | undefined;
  let resumed = false;
  try {
    harness = await Harness.open(storage, extensions.options?.(initialStart, defaults) ?? defaults, ctx);
    harnessRef = harness;
    let generation = 0;
    stopWatching = guidance.watch(() => {
      const version = ++generation;
      void workerSettings(guidance).then(next => {
        if (generation !== version) return;
        for (const target of Object.values(loaded)) for (const key of Object.keys(target)) Reflect.deleteProperty(target, key);
        Object.assign(loaded.compaction, next.compaction, deps?.settings?.compaction);
        Object.assign(loaded.retry, next.retry, deps?.retry);
        Object.assign(loaded.attachments, next.attachments, deps?.attachments);
      }).catch(() => { /* Keep the last settled settings through an incomplete edit. */ });
    });
    const busy = new Cell({ tasks: 0 });
    const graph = await harness.observeTaskGraph({
      advance(call) {
        if (call.kind === "value") busy.set({ tasks: Object.keys(call.value.tasks).length });
      },
      end() {},
    }, ctx);
    busy.set({ tasks: Object.keys(graph.value.tasks).length });

    const attachedSessions = new Set<string>();
    const activeConvBySession = new Map<string, number>();
    const isLegacySeat = basename(initialStart.dbPath) === "rph.sqlite";
    const initialBindings = await harness.snapshot(SessionBindings, ctx);
    if (initialBindings) {
      for (const [sid, cid] of Object.entries(initialBindings.bySession)) {
        conversationOwner.set(cid, sid);
      }
      for (const [cid, sid] of Object.entries(initialBindings.byConversation ?? {})) {
        const numeric = Number(cid);
        if (Number.isInteger(numeric)) conversationOwner.set(numeric, sid);
      }
    }
    let attachQueue: Promise<unknown> = Promise.resolve();

    async function trackConversationOwnership(sessionId: string, convId: number, opCtx: Context) {
      const prev = conversationOwner.get(convId);
      conversationOwner.set(convId, sessionId);
      if (prev === sessionId) {
        const snap = await harness!.snapshot(SessionBindings, opCtx);
        if (snap?.byConversation?.[String(convId)] === sessionId) return;
      }
      await harness!.commit(async tx => {
        const doc = await tx.doc(SessionBindings);
        doc.byConversation ??= {};
        doc.byConversation[String(convId)] = sessionId;
      }, opCtx);
    }

    async function resolveRootConversation(start: Start, sessionCtx: Context): Promise<Conversation> {
      const effectiveModel = fauxModel ?? start.model;
      const initialAgent = {
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(start.thinkingLevel ? { thinkingLevel: start.thinkingLevel as AgentState["thinkingLevel"] } : {}),
      };
      const primary = await harness!.root(sessionCtx, { agent: initialAgent });
      if (start.conversationId !== undefined) {
        const conv = await harness!.conversation(start.conversationId as ConversationId, sessionCtx);
        if (!conv) throw new Error("conversation_missing");
        await harness!.commit(async tx => {
          const doc = await tx.doc(SessionBindings);
          if (doc.bySession[start.id] !== conv.id) doc.bySession[start.id] = conv.id;
          if (effectiveModel) {
            const agent = await tx.doc(AgentDoc, conv.id);
            if (!agent.model || (fauxModel && agent.model.provider !== fauxModel.provider)) {
              await configure(tx, conv.id, initialAgent);
            }
          }
        }, sessionCtx);
        return conv;
      }
      const allocatedId = await harness!.commit(async tx => {
        const doc = await tx.doc(SessionBindings);
        const existingId = doc.bySession[start.id];
        if (existingId !== undefined) return existingId as ConversationId;
        const rootState = await tx.doc(ActorState, primary.id);
        const primaryClaimedByOther =
          Object.entries(doc.bySession).some(([sid, cid]) => sid !== start.id && cid === primary.id) ||
          [...activeConvBySession.entries()].some(([sid, cid]) => sid !== start.id && cid === primary.id) ||
          legacyKeyedConvIds.has(primary.id) ||
          (rootState.id !== "" && (rootState.id !== "lead" || isLegacySeat));
        if (!primaryClaimedByOther) {
          doc.bySession[start.id] = primary.id;
          return primary.id;
        }
        const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
        if (initialAgent.model || initialAgent.thinkingLevel) {
          await configure(tx, created.id, initialAgent);
        }
        doc.bySession[start.id] = created.id;
        return created.id;
      }, sessionCtx);
      const conv = allocatedId === primary.id
        ? primary
        : await harness!.conversation(allocatedId, sessionCtx);
      if (!conv) throw new Error("conversation_missing");
      return conv;
    }

    async function attachSession(start: Start, sessionCtx: Context, sessionExt: SessionExtensions = {}) {
      const run = attachQueue.then(async () => {
        scopesBySession.set(start.id, start.scope);
        if (sessionExt.getHost) hostsBySession.set(start.id, sessionExt.getHost);
        installHostTools(start.id, start.hostTools);
        if (hostModelBridge && start.hostModels?.length) {
          hostModelBridge.registerAll(start.hostModels);
        }
        const root = await resolveRootConversation(start, sessionCtx);
        activeConvBySession.set(start.id, root.id);
        await trackConversationOwnership(start.id, root.id, sessionCtx);
        attachedSessions.add(start.id);
        if (!hostsBySession.has(primarySessionId) && hostsBySession.has(start.id)) {
          primarySessionId = start.id;
        }
        const session = await core.bind(harness!, root, sessionCtx);
        boundSession = session;
        const mergedExt: SessionExtensions = { ...extensions, ...sessionExt };
        const facet = createSessionWorkerFacet(
          { start, hostModels: hostModelBridge, ...session },
          mergedExt,
          async (convId, opCtx) => { await trackConversationOwnership(start.id, convId, opCtx); },
          convId => convId === undefined || convId === root.id || conversationOwner.get(convId) === start.id,
        );
        return {
          facet,
          detach() {
            attachedSessions.delete(start.id);
            hostsBySession.delete(start.id);
            activeConvBySession.delete(start.id);
            if (primarySessionId === start.id) {
              const next = attachedSessions.values().next().value;
              if (next) primarySessionId = next;
            }
          },
        };
      });
      attachQueue = run.catch(() => {});
      return run;
    }

    return {
      busy,
      attachSession,
      resume() {
        if (resumed) return;
        resumed = true;
        harness!.resume();
      },
      async close(context: Context) {
        graph.detach();
        stopWatching?.();
        await harness!.close(context);
      },
    };
  } catch (error) {
    stopWatching?.();
    if (harness) await harness.close(BACKGROUND_CONTEXT);
    else await storage.close(BACKGROUND_CONTEXT);
    throw error;
  }
}

export async function openSessionWorker(start: Start, ctx: Context, extensions: SessionExtensions = {}) {
  const dbRuntime = await openDatabaseRuntime(start, ctx, extensions);
  try {
    const attached = await dbRuntime.attachSession(start, ctx, extensions);
    if (!extensions.getHost) dbRuntime.resume();
    return {
      facet: attached.facet,
      busy: dbRuntime.busy,
      resume: () => dbRuntime.resume(),
      async close(context: Context) {
        attached.detach();
        await dbRuntime.close(context);
      },
    };
  } catch (error) {
    await dbRuntime.close(BACKGROUND_CONTEXT);
    throw error;
  }
}
