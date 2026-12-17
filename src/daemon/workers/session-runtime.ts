// PLAN §§2–4,6. Both worker entries use this Pi Durable Harness and the same
// Chord facet. The registry, observations and method overrides belong together
// so actor, tool and guidance extensions can be installed before scheduling.
import { basename } from "node:path";
import { constant, defineFacet, type Implementation, type Self } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, defineSignal, Harness, type ContextEdit, type Conversation, type ConversationId,
  type Cursor, type EntryId, type HarnessOptions, type SubmissionId, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { RoomContract, SessionContract, type WindowOperation } from "rp-harness/contracts";
import { prepareLegacySeat } from "../migrate/sqlite-migrator.ts";
import { createRoom, Rooms } from "./rooms.ts";
import { Cell, type Start } from "./supervisor.ts";

export const ApprovalSignal = defineSignal({ name: "rph.approval", version: 1,
  schema: obj({ digest: str(), approved: bool() }) });
export const QuestionSignal = defineSignal({ name: "rph.question", version: 1, schema: obj({ answer: str() }) });

type Runtime = { start: Start; harness: Harness; root: Conversation };
export interface SessionExtensions {
  options?(start: Start, defaults: HarnessOptions): HarnessOptions;
  session?(runtime: Runtime, self: Self): Partial<Implementation<typeof SessionContract>>;
  room?(runtime: Runtime, roomId: string, self: Self): Implementation<typeof RoomContract>;
}

async function edit(conversation: Conversation, op: WindowOperation, ctx: Context) {
  if (op.action === "handoff") {
    await conversation.reset(op.text, ctx);
    return true;
  }
  if (!op.entryIds?.length) return false;
  return conversation.commit(async tx => {
    const edits: ContextEdit[] = [];
    for (const id of op.entryIds!) {
      const target = id as EntryId;
      const page = await tx.scanEntries({ conversationId: conversation.id, minEntryId: target, maxEntryId: target }, 1);
      const entry = page.items[0];
      if (!entry) throw new Error("entry_missing");
      const messages = op.action === "bring_back" ? entry.model
        : op.text === undefined ? undefined : [{ role: "user" as const, content: op.text, timestamp: Date.now() }];
      edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
    }
    await tx.appendEntry(conversation.id, { kind: "rph.window", edits });
    return true;
  }, ctx);
}

export function createSessionWorkerFacet(runtime: Runtime, extensions: SessionExtensions = {}) {
  const { start, harness, root } = runtime;
  async function target(id: number | undefined, ctx: Context) {
    if (id === undefined || id === root.id) return root;
    const conversation = await harness.conversation(id as ConversationId, ctx);
    if (!conversation) throw new Error("conversation_missing");
    return conversation;
  }
  return defineFacet(host => {
    host.serve(SessionContract, ({ id }, _principal, self) => {
      const view = self.follow((observer, ctx) => harness.observeConversation(root.id, observer, ctx));
      const taskGraph = self.follow((observer, ctx) => harness.observeTaskGraph(observer, ctx));
      const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
      return {
        pid: constant(process.pid), view, taskGraph,
        actors: constant([{ id: "lead", name: "lead", conversationId: root.id }]),
        rooms: self.derive([index], ([rooms]) => Object.values(rooms.byId)),
        pendingApprovals: constant([]), pendingQuestions: constant([]),
        contextInventory: self.derive([view], ([v]) => {
          const omitted = new Set<number>();
          for (const entry of v.entries) for (const change of entry.edits ?? []) {
            if (change.action === "omit") omitted.add(change.target);
            else omitted.delete(change.target);
          }
          return { items: v.entries.map(e => ({ entryId: e.id, omitted: omitted.has(e.id) })) };
        }),
        ping: async () => ({ pid: process.pid, id, conversationId: root.id }),
        async submit({ text, conversationId, ...options }, ctx) {
          const conversation = await target(conversationId, ctx);
          const sub = await conversation.submit({ type: "input", content: text, ...options }, ctx);
          return { id: sub.id, conversationId: conversation.id };
        },
        async continueRun({ conversationId, requestId }, ctx) {
          const conversation = await target(conversationId, ctx);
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
          await (await target(conversationId, ctx)).configure(change, ctx);
          return true;
        },
        async fork({ conversationId, entryId }, ctx) {
          const fork = await (await target(conversationId, ctx)).fork(entryId as EntryId,
            { ownership: { kind: "ownerless" } }, ctx);
          return { conversationId: fork.id };
        },
        async compact({ conversationId, instructions }, ctx) {
          return { taskId: await (await target(conversationId, ctx)).compact(instructions, ctx) };
        },
        async windowOp(op, ctx) { return edit(await target(op.conversationId, ctx), op, ctx); },
        async excise({ actorId, entryIds, replacement, conversationId }, ctx) {
          if (actorId !== "lead" || (conversationId !== undefined && conversationId !== root.id)) return false;
          return edit(root, { action: "let_go", entryIds, text: replacement }, ctx);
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
    host.serve(RoomContract, ({ roomId }, _principal, self) =>
      extensions.room?.(runtime, roomId, self) ?? createRoom(harness, roomId, self));
  });
}

export async function openSessionWorker(start: Start, ctx: Context, extensions: SessionExtensions = {}) {
  if (basename(start.dbPath) === "rph.sqlite")
    await prepareLegacySeat(start.dbPath, start.dataDir);
  const models = createModels();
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
    faux.setResponses(start.faux === true ? [echo] : start.faux.map(text => fauxAssistantMessage(text)));
  }

  const storage = await openNodeSqliteStorage(start.dbPath);
  const defaults = { registry: createRegistry(), models };
  let harness: Harness | undefined;
  try {
    harness = await Harness.open(storage, extensions.options?.(start, defaults) ?? defaults, ctx);
    const primary = await harness.root(ctx, { agent: { model } });
    const root = start.conversationId === undefined ? primary
      : await harness.conversation(start.conversationId as ConversationId, ctx);
    if (!root) throw new Error("conversation_missing");
    await harness.commit(async tx => { await tx.doc(Rooms); }, ctx);
    const busy = new Cell({ tasks: 0 });
    const graph = await harness.observeTaskGraph({
      advance(call) {
        if (call.kind === "value") busy.set({ tasks: Object.keys(call.value.tasks).length });
      },
      end() {},
    }, ctx);
    busy.set({ tasks: Object.keys(graph.value.tasks).length });
    const facet = createSessionWorkerFacet({ start, root, harness }, extensions);
    harness.resume();
    return { facet, busy, async close(context: Context) { graph.detach(); await harness!.close(context); } };
  } catch (error) {
    if (harness) await harness.close(BACKGROUND_CONTEXT);
    else await storage.close(BACKGROUND_CONTEXT);
    throw error;
  }
}
