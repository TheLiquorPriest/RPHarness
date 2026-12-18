// PLAN §§2–4,6. Both worker entries use this Pi Durable Harness and the same
// Chord facet. The registry, observations and method overrides belong together
// so actor, tool and guidance extensions can be installed before scheduling.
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
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, defineExtension, defineSignal, Harness, section, type AgentState, type ConversationId,
  type Cursor, type EntryId, type HarnessOptions, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { ConversationContract, RoomContract, SessionContract } from "rp-harness/contracts";
import { pendingViews } from "../../tools/room/gates.ts";
import { listSessionArtifacts, mutateSessionArtifact, readSessionArtifact, WorkflowObligations } from "../../tools/room/workflow.ts";
import { guidanceText } from "../../tools/files/guidance-text.ts";
import { createRphToolsExtensions, type RphToolsOptions } from "../../tools/window/tools.ts";
import { prepareLegacySeat } from "../migrate/sqlite-migrator.ts";
import { bindHostModels, createHostCredentialStore, createHostToolsExtension, type HostModelBridge } from "./host-bridge.ts";
import { createRoom } from "./rooms.ts";
import { Cell, type Start } from "./supervisor.ts";

export const ApprovalSignal = defineSignal({ name: "rph.approval", version: 1,
  schema: obj({ digest: str(), approved: bool() }) });
export const QuestionSignal = defineSignal({ name: "rph.question", version: 1, schema: obj({ answer: str() }) });

type Runtime = CoreSession & { start: Start; hostModels?: HostModelBridge };
export interface SessionExtensions {
  core?: CoreDependencies;
  tools?: Partial<Omit<RphToolsOptions, "harness">>;
  getHost?: () => Host | undefined;
  options?(start: Start, defaults: HarnessOptions): HarnessOptions;
  session?(runtime: Runtime, self: Self): Partial<Implementation<typeof SessionContract>>;
  room?(runtime: Runtime, roomId: string, self: Self): Implementation<typeof RoomContract>;
}

// Only project the settings used by the core. The settings document
// itself, particularly any unrelated host configuration, stays off the wire.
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

export function createSessionWorkerFacet(runtime: Runtime, extensions: SessionExtensions = {}) {
  const { harness, root, models, actors, hostModels } = runtime;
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
      await hostModels.hydrate(agent.model, ctx);
    }
  }
  return defineFacet(host => {
    host.serve(SessionContract, ({ id }, _principal, self) => {
      const view = self.follow((observer, ctx) => harness.observeConversation(root.id, observer, ctx));
      const taskGraph = self.follow((observer, ctx) => harness.observeTaskGraph(observer, ctx));
      const roster = self.follow((observer, ctx) => harness.observeDoc(Actors, observer, ctx));
      const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
      const pending = pendingViews(harness, self);
      return {
        pid: constant(process.pid), view, taskGraph,
        actors: self.derive([roster], ([actors]) => Object.values(actors.byId)),
        rooms: self.derive([index], ([rooms]) => Object.values(rooms.byId).filter(room => visibleRoom(room, "lead"))),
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
          if (change.model) await hostModels?.hydrate(change.model, ctx);
          await (await target(conversationId, ctx)).configure(change, ctx);
          return true;
        },
        async ensureActor({ id: actorId, name, standing, systemPrompt, model }, ctx) {
          if (model) await hostModels?.hydrate(model, ctx);
          const agent = (systemPrompt !== undefined || model !== undefined)
            ? { ...(systemPrompt !== undefined ? { systemPrompt } : {}), ...(model !== undefined ? { model } : {}) }
            : undefined;
          const conv = await actors.ensure({
            id: actorId,
            ...(name !== undefined ? { name } : {}),
            ...(standing !== undefined ? { standing } : {}),
            ...(agent !== undefined ? { agent } : {}),
          }, ctx);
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

export async function openSessionWorker(start: Start, ctx: Context, extensions: SessionExtensions = {}) {
  if (basename(start.dbPath) === "rph.sqlite")
    await prepareLegacySeat(start.dbPath, start.dataDir);
  const deps = extensions.core;
  const hostRoots = start.guidanceRoots;
  const fileRoots = {
    shipped: hostRoots?.shipped ?? resolveShippedGuidanceDir(),
    user: hostRoots?.user ?? join(start.dataDir, "guidance"),
    ...(hostRoots?.world ? { world: hostRoots.world } : {}),
    chat: hostRoots?.chat ?? join(dirname(start.dbPath), "guidance"),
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
  let boundSession: CoreSession | undefined;
  const toolText = guidanceText(fileRoots.chat, fileRoots.world, fileRoots.user, fileRoots.shipped, resolveShippedGuidanceDir());
  const toolExtensions = createRphToolsExtensions({
    text: toolText,
    harness: () => {
      if (!boundSession) throw new Error("session_unbound");
      return boundSession.harness;
    },
    windowOp: (conversation, op, callCtx) => windowOp(conversation, op, callCtx),
    listWindow: async (conversationId, callCtx) => {
      if (!boundSession) throw new Error("session_unbound");
      const obs = await boundSession.harness.observeConversation(conversationId, { advance() {}, end() {} }, callCtx);
      try {
        const view = obs.value;
        const inv = contextInventory(view, boundSession.models);
        const byId = new Map<number, (typeof view.entries)[number]>(view.entries.map(e => [e.id, e]));
        const entries = inv.items.flatMap(item => {
          const entry = byId.get(item.entryId);
          if (!entry || !entry.model?.length || entry.kind === "pi.system" || entry.kind === "rph.window" || entry.kind === "rph.excise") {
            return [];
          }
          const first = entry.model[0]!;
          const role = first.role;
          const tool = role === "toolResult" && "toolName" in first && typeof first.toolName === "string" ? first.toolName : undefined;
          const name = role === "toolResult" ? `call:${item.entryId}` : role === "user" ? `turn:${item.entryId}` : `work:${item.entryId}`;
          const rawPreview = (() => {
            if (typeof first.content === "string") return first.content;
            if (!Array.isArray(first.content)) return "";
            const textBlock = first.content.find(b => b && typeof b === "object" && "text" in b && typeof b.text === "string") as { text: string } | undefined;
            if (textBlock?.text.trim()) return textBlock.text;
            const calls = first.content
              .filter(b => b && typeof b === "object" && b.type === "toolCall" && "name" in b && typeof b.name === "string")
              .map(b => (b as { name: string }).name);
            return calls.length ? `calls: ${calls.join(", ")}` : "";
          })();
          const preview = rawPreview.replace(/\s+/g, " ").trim().slice(0, 120);
          return [{
            entryId: item.entryId,
            name,
            kind: entry.kind,
            role,
            ...(tool ? { tool } : {}),
            state: item.omitted ? "let_go" as const : "carried" as const,
            inContext: !item.omitted,
            omitted: item.omitted,
            tokens: item.tokens,
            ...(preview ? { preview } : {}),
            ...(item.attachment ? { attachment: item.attachment } : {}),
          }];
        });
        return {
          entries,
          ...(inv.tokens !== undefined ? { tokens: inv.tokens } : {}),
          ...(inv.capacity !== undefined ? { capacity: inv.capacity } : {}),
        };
      } finally {
        obs.detach();
      }
    },
    registerActor: (tx, id, actor) => registerActor(tx, id, actor, false),
    room: {
      actorId: async (api, callCtx) => (await api.snapshot(ActorState, api.conversationId, callCtx))?.id,
      say: (actor, args, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        return boundSession.rooms.say(actor, args, callCtx);
      },
      listen: (args, api, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        return boundSession.rooms.listen(args, api, callCtx);
      },
      makeRoom: async (actor, args, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        const existing = (await boundSession.harness.snapshot(Rooms, callCtx))?.byId["room:" + args.name];
        if (existing && !existing.members.includes(actor)) throw new Error("room_member_required");
        const norm = (who: string) => who.startsWith("@") ? who.slice(1) : who;
        await boundSession.rooms.addMember(args.name, actor, callCtx);
        for (const member of args.members ?? []) {
          const target = norm(member.who);
          if (target && target !== actor) await boundSession.rooms.addMember(args.name, target, callCtx);
        }
        for (const part of args.parts ?? []) {
          const current = await boundSession.rooms.view(args.name, actor, callCtx);
          const ok = await boundSession.rooms.updatePart(args.name, actor, part.name, part.text, current.revision, callCtx);
          if (!ok) throw new Error("room_part_conflict");
        }
        return boundSession.rooms.view(args.name, actor, callCtx);
      },
      changeMembers: async (actor, args, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        const norm = (who: string) => who.startsWith("@") ? who.slice(1) : who;
        await boundSession.rooms.view(args.name, actor, callCtx);
        for (const member of args.add ?? []) {
          const target = norm(member.who);
          if (target) await boundSession.rooms.addMember(args.name, target, callCtx);
        }
        for (const who of args.remove ?? []) {
          const target = norm(who);
          if (target) await boundSession.rooms.removeMember(args.name, target, callCtx);
        }
        return boundSession.rooms.view(args.name, actor, callCtx);
      },
      writePart: async (actor, args, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        const room = await boundSession.rooms.view(args.window, actor, callCtx);
        let nextText = args.text;
        if (nextText === undefined && args.old !== undefined && args.new !== undefined) {
          const existing = room.parts[args.part] ?? "";
          if (!existing.includes(args.old)) throw new Error("part_text_not_found");
          if (!args.all && existing.indexOf(args.old) !== existing.lastIndexOf(args.old)) {
            throw new Error("part_text_not_unique");
          }
          nextText = args.all ? existing.replaceAll(args.old, args.new) : existing.replace(args.old, args.new);
        }
        if (nextText === undefined) throw new Error("part_text_missing");
        const expected = args.revision ?? room.revision;
        const ok = await boundSession.rooms.updatePart(args.window, actor, args.part, nextText, expected, callCtx);
        if (!ok) throw new Error("room_revision_conflict");
        const updated = await boundSession.rooms.view(args.window, actor, callCtx);
        return { window: args.window, part: args.part, revision: updated.revision };
      },
      listRooms: async (actor, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        const all = (await boundSession.harness.snapshot(Rooms, callCtx))?.byId ?? {};
        return Object.values(all).filter(room => visibleRoom(room, actor));
      },
      readRoom: async (actor, name, callCtx) => {
        if (!boundSession) throw new Error("session_unbound");
        const all = (await boundSession.harness.snapshot(Rooms, callCtx))?.byId ?? {};
        const direct = all[name] ?? all["room:" + name] ?? Object.values(all).find(r => r.id === name || r.id === "room:" + name || r.id.endsWith("/" + name));
        return direct && visibleRoom(direct, actor) ? direct : null;
      },
    },
    files: {
      roots: fileRoots,
      ...(hostRoots?.unreached?.length ? { unreached: hostRoots.unreached } : {}),
      ...(hostRoots?.allowedTopDirs ? { allowedTopDirs: hostRoots.allowedTopDirs } : {}),
    },
    codemode: codemodeSandbox ? { sandbox: codemodeSandbox } : {},
    workflow: {},
    ...extensions.tools,
  });
  const hostToolExt = start.hostTools?.length && extensions.getHost
    ? [createHostToolsExtension(start, start.hostTools, extensions.getHost)]
    : [];
  const hostModels = !deps?.models && start.hasHostModels && extensions.getHost
    ? createRphModels({ credentials: createHostCredentialStore(start, extensions.getHost) })
    : undefined;
  const fauxTagExt = Array.isArray(start.faux)
    ? [defineExtension({
        name: "rph.faux.actor",
        sections: [
          section("rph.faux.actor", async ({ read, conversationId }, callCtx) => {
            const actor = await read.snapshot(ActorState, conversationId, callCtx);
            return actor?.id ? `<!-- rph-actor:${actor.id}|${actor.name} -->` : undefined;
          }, { tag: false }),
        ],
      })]
    : [];
  const core = createCoreSessionExtensions({
    ...deps,
    ...(hostModels ? { models: hostModels } : {}),
    guidance,
    retry: loaded.retry,
    attachments: loaded.attachments,
    extensions: [...toolExtensions, ...hostToolExt, ...fauxTagExt, ...(deps?.extensions ?? [])],
    settings: { ...deps?.settings, compaction: loaded.compaction },
  });
  const { models } = core;
  let model = start.model;
  if (start.faux) {
    const faux = fauxProvider({ tokensPerSecond: 100000 });
    models.setProvider(faux.provider);
    model = { provider: faux.provider.id, modelId: faux.models[0].id };
    const echo: FauxResponseFactory = context => {
      faux.appendResponses([echo]);
      const content = context.messages.at(-1)?.content;
      return fauxAssistantMessage(typeof content === "string" ? content : "");
    };
    const toFauxMessage = (step: import("./supervisor.ts").FauxStep) => {
      if (typeof step === "string") return fauxAssistantMessage(step);
      if (step.error) return fauxAssistantMessage("", { stopReason: "error", errorMessage: step.error });
      if (step.calls?.length) {
        const blocks: Parameters<typeof fauxAssistantMessage>[0] = [
          ...(step.text ? [{ type: "text" as const, text: step.text }] : []),
          ...step.calls.map(c => fauxToolCall(c.name, c.args, c.id ? { id: c.id } : undefined)),
        ];
        return fauxAssistantMessage(blocks, { stopReason: "toolUse" });
      }
      return fauxAssistantMessage(step.text ?? "");
    };
    if (start.faux === true) {
      faux.setResponses(Array.from({ length: 32 }, () => echo));
    } else if (start.faux.some(s => typeof s !== "string" && s.actor !== undefined)) {
      const queue = [...start.faux];
      const routed: FauxResponseFactory = context => {
        faux.appendResponses([routed]);
        const sys = context.messages
          .filter(m => m.role === "system")
          .flatMap(m => {
            const parts: string[] = [];
            if (typeof m.content === "string" && m.content) parts.push(m.content);
            else if (Array.isArray(m.content)) {
              for (const b of m.content) if ("text" in b && typeof b.text === "string") parts.push(b.text);
            }
            if ("sections" in m && m.sections && typeof m.sections === "object") {
              for (const val of Object.values(m.sections as Record<string, unknown>)) {
                if (typeof val === "string") parts.push(val);
              }
            }
            return parts;
          })
          .join("\n");
        const match = /<!-- rph-actor:([^|]+)\|([^>]*?) -->/.exec(sys);
        const actorId = match?.[1];
        const actorName = match?.[2];
        let idx = (actorId || actorName)
          ? queue.findIndex(s => typeof s !== "string" && s.actor !== undefined && (s.actor === actorId || s.actor === actorName))
          : -1;
        if (idx === -1) idx = queue.findIndex(s => typeof s === "string" || s.actor === undefined);
        if (idx === -1) return fauxAssistantMessage("");
        const [step] = queue.splice(idx, 1);
        return toFauxMessage(step!);
      };
      faux.setResponses(Array.from({ length: Math.max(queue.length + 8, 32) }, () => routed));
    } else {
      faux.setResponses(start.faux.map(toFauxMessage));
    }
  }

  if (!deps?.models && !start.faux) {
    const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");
    for (const provider of builtinProviders()) models.setProvider(provider);
  }
  const hostModelBridge = (start.hasHostModels || start.hostModels?.length) && !start.faux
    ? bindHostModels(models, start, extensions.getHost)
    : undefined;
  if (hostModelBridge && start.hostModels?.length) {
    hostModelBridge.registerAll(start.hostModels);
  }
  const storage = await openNodeSqliteStorage(start.dbPath);
  const defaults = core.options;
  let harness: Harness | undefined;
  let stopWatching: (() => void) | undefined;
  try {
    harness = await Harness.open(storage, extensions.options?.(start, defaults) ?? defaults, ctx);
    const initialAgent = {
      ...(model ? { model } : {}),
      ...(start.thinkingLevel ? { thinkingLevel: start.thinkingLevel as AgentState["thinkingLevel"] } : {}),
    };
    const primary = await harness.root(ctx, { agent: initialAgent });
    const root = start.conversationId === undefined ? primary
      : await harness.conversation(start.conversationId as ConversationId, ctx);
    if (!root) throw new Error("conversation_missing");
    const session = await core.bind(harness, root, ctx);
    boundSession = session;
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
    const facet = createSessionWorkerFacet({ start, hostModels: hostModelBridge, ...session }, extensions);
    if (!extensions.getHost) harness.resume();
    return {
      facet,
      busy,
      resume: () => harness!.resume(),
      async close(context: Context) { graph.detach(); stopWatching?.(); await harness!.close(context); },
    };
  } catch (error) {
    stopWatching?.();
    if (harness) await harness.close(BACKGROUND_CONTEXT);
    else await storage.close(BACKGROUND_CONTEXT);
    throw error;
  }
}
