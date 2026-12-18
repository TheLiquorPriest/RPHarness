// PLAN §§2–4,7 W4. Pi Durable ContextEdit operates on the visible branch.
// Only the host can resolve a full Conversation for reset. Assemble these
// extensions before the host resumes the Harness.
import type { Context } from "@earendil-works/chord/context";
import type { WindowOperation } from "rp-harness/contracts";
import {
  defineExtension, defineTool, type ContextEdit, type Conversation, type ConversationId, type EntryId, type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { createCodemodeExtension, type CodemodeOptions } from "../codemode/extension.ts";
import { createDelegateExtension, type DelegateOptions } from "../delegate/tools.ts";
import { failure, guidanceText, result, type TextProvider } from "../files/guidance-text.ts";
import { createLayeredFileTools, type FileOptions } from "../files/layered.ts";
import { createToolSearchTool } from "../files/search.ts";
import { createApprovalGateExtension, createAskUserTool, type ApprovalOptions } from "../room/gates.ts";
import { createRoomTools, type RoomRouter } from "../room/tools.ts";
import { createWorkflowObligationsExtension, type WorkflowOptions } from "../room/workflow.ts";

export interface RphToolsOptions {
  harness: () => Harness;
  text?: TextProvider;
  files?: FileOptions;
  codemode?: CodemodeOptions;
  registerActor?: DelegateOptions["registerActor"];
  configureAgent?: DelegateOptions["configureAgent"];
  room?: RoomRouter;
  requiresApproval?: ApprovalOptions["requiresApproval"];
  workflow?: WorkflowOptions;
  windowOp?: (conversation: Conversation, op: WindowOperation, ctx: Context) => Promise<boolean>;
  canRestore?: (conversationId: ConversationId, entryId: EntryId) => boolean;
}

export function createWindowTool({ harness, windowOp, canRestore, room, text = guidanceText() }: RphToolsOptions) {
  const memberSpec = obj({ who: str(), as: opt(str()) });
  const partSpec = obj({ name: str(), text: str() });
  return defineTool({
    name: "window", description: text.tool("window"), callers: ["model"], structuredOutputSchema: {},
    executionMode: "sequential",
    parameters: obj({
      action: opt(oneOf(["let_go", "bring_back", "handoff"])),
      entryIds: opt(arr(int())),
      text: opt(str()),
      make: opt(obj({
        name: str(),
        life: opt(str()),
        members: opt(arr(memberSpec)),
        parts: opt(arr(partSpec)),
        weighty: opt(bool()),
      })),
      members: opt(obj({
        name: str(),
        add: opt(arr(memberSpec)),
        remove: opt(arr(str())),
      })),
    }),
    async execute({ action, entryIds, text, make, members }, api, ctx) {
      if (make) {
        if (!room?.makeRoom) return failure("room_unsupported");
        const actor = await room.actorId(api, ctx);
        if (!actor) return failure("actor_missing");
        try {
          return result(await room.makeRoom(actor, make, ctx));
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      }
      if (members) {
        if (!room?.changeMembers) return failure("room_unsupported");
        const actor = await room.actorId(api, ctx);
        if (!actor) return failure("actor_missing");
        try {
          return result(await room.changeMembers(actor, members, ctx));
        } catch (error) {
          return failure(error instanceof Error ? error.message : String(error));
        }
      }
      if (!action) return failure("action_missing");
      const conversation = await harness().conversation(api.conversationId, ctx);
      if (!conversation) return failure("missing");
      // Use the core's shared excision fence and compaction-aware restore
      // whenever it also handles the worker's window RPCs.
      if (windowOp) {
        const applied = await windowOp(conversation, { action, entryIds, text }, ctx);
        return applied ? result({ action, entryIds }) : failure("entry_missing");
      }
      if (action === "handoff") {
        await conversation.reset(text, ctx);
        return result({ action });
      }
      if (!entryIds?.length) return failure("entry_missing");
      return api.commit(async tx => {
        const edits: ContextEdit[] = [];
        for (const target of new Set(entryIds as EntryId[])) {
          if (action === "bring_back" && canRestore && !canRestore(api.conversationId, target))
            return failure("entry_missing");
          const page = await tx.scanEntries({ conversationId: api.conversationId,
            minEntryId: target, maxEntryId: target }, 1);
          const entry = page.items[0];
          if (!entry || entry.id !== target || !entry.model) return failure("entry_missing");
          const messages = action === "bring_back" ? entry.model : text === undefined ? undefined
            : [{ role: "user" as const, content: text, timestamp: api.now() }];
          edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
        }
        await conversation.admit(tx, { type: "write", entry: { kind: "rph.window", edits } });
        return result({ action, entryIds });
      }, ctx);
    },
  });
}

export function createRphToolsExtensions(options: RphToolsOptions): Extension[] {
  const text = options.text ?? guidanceText();
  const extensions: Extension[] = [
    defineExtension({ name: "rph.tools", tools: [
      createToolSearchTool(text), createAskUserTool(text), createWindowTool({ ...options, text }),
      ...(options.files ? createLayeredFileTools({ text, ...options.files }) : []),
      ...(options.room ? createRoomTools(options.room, text) : []),
    ] }),
    createDelegateExtension({ harness: options.harness, configureAgent: options.configureAgent,
      registerActor: options.registerActor, text }),
  ];
  if (options.codemode) extensions.push(createCodemodeExtension({ text, ...options.codemode }));
  if (options.workflow) extensions.push(createWorkflowObligationsExtension({ text, ...options.workflow }));
  // Approval binds the final validated arguments after earlier policy hooks.
  if (options.requiresApproval) extensions.push(createApprovalGateExtension({
    harness: options.harness, requiresApproval: options.requiresApproval, text,
  }));
  return extensions;
}
