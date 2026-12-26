// CONTRACT-SPEC §3.2. Use Pi Durable for fork visibility, edits and reset.
// A live observer may carry only the newest slice of the context inventory.
import type { Context } from "@earendil-works/chord/context";
import type { WindowOperation } from "rp-harness/contracts";
import {
  defineExtension, defineTool, type Conversation, type ConversationId, type EntryId, type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import { arr, int, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { buildFullContextInventory, restoreSelection, windowOp as editWindow } from "../../context/window/zoom.ts";
import { canonicalizeActorId } from "../../multiplex/adapter/ids.ts";
import { zonedPromptHook } from "../../prompts/zones/requests.ts";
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
  approvalPreview?: ApprovalOptions["preview"];
  workflow?: WorkflowOptions;
  windowOp?: (conversation: Conversation, op: WindowOperation, ctx: Context) => Promise<boolean>;
  listWindow?: (conversationId: ConversationId, ctx: Context) => Promise<{ entries: unknown[]; tokens?: number; capacity?: number }>;
  canRestore?: (conversationId: ConversationId, entryId: EntryId) => boolean;
}

function parseEntryIds(raw: readonly unknown[] | undefined): { ids: number[]; note?: string } {
  if (!raw?.length) return { ids: [] };
  const ids: number[] = [];
  let note: string | undefined;
  for (const item of raw) {
    if (typeof item === "number" && Number.isInteger(item) && item > 0) {
      ids.push(item);
      continue;
    }
    if (typeof item === "string") {
      const m = /(?:^|:)(\d+)$/.exec(item.trim());
      if (m) ids.push(Number(m[1]));
      continue;
    }
    if (item && typeof item === "object") {
      const rec = item as { id?: unknown; entryId?: unknown; name?: unknown; note?: unknown };
      if (typeof rec.note === "string" && rec.note && note === undefined) note = rec.note;
      const direct = typeof rec.entryId === "number" ? rec.entryId : typeof rec.id === "number" ? rec.id : undefined;
      if (direct !== undefined && Number.isInteger(direct) && direct > 0) {
        ids.push(direct);
      } else if (typeof rec.name === "string") {
        const m = /(?:^|:)(\d+)$/.exec(rec.name.trim());
        if (m) ids.push(Number(m[1]));
      }
    }
  }
  return { ids: [...new Set(ids)], note };
}

export function createWindowTool({ harness, windowOp = editWindow, listWindow, canRestore, room, text = guidanceText() }: RphToolsOptions) {
  const refSpec = union([int(), str(), obj({ name: opt(str()), id: opt(int()), entryId: opt(int()), note: opt(str()) })]);
  return defineTool({
    name: "window", description: text.tool("window"), callers: ["model"], structuredOutputSchema: {},
    executionMode: "sequential",
    parameters: obj({
      action: opt(oneOf(["list", "let_go", "bring_back", "handoff"])),
      entryIds: opt(arr(int())),
      text: opt(str()),
      name: opt(str()),
      open: opt(union([str(), arr(str())])),
      let_go: opt(arr(refSpec)),
      bring_back: opt(arr(refSpec)),
      handoff: opt(union([str(), obj({ note: opt(str()), text: opt(str()), keep: opt(arr(union([int(), str()]))) })])),
    }),
    async execute({ action, entryIds, text, name, open, let_go, bring_back, handoff }, api, ctx) {
      const inventory = async (conversation: Conversation) => {
        if (listWindow) {
          const supplied = await listWindow(api.conversationId, ctx);
          const first = supplied.entries[0] as { entryId?: number } | undefined;
          // A view without an exact total is partial. A reset can restore an
          // exact total even when the observer dropped older, restorable IDs.
          if (supplied.tokens !== undefined && first?.entryId !== undefined && (first.entryId === 1 ||
            !(await conversation.entries({ maxEntryId: (first.entryId - 1) as EntryId }, 1, undefined, ctx)).items.length))
            return supplied;
        }
        const { items, ...summary } = await buildFullContextInventory(conversation, api.models, ctx);
        return { ...summary, entries: items.map(item => ({
          ...item,
          name: (item.role === "toolResult" ? "call:" : item.role === "user" ? "turn:" : "work:") + item.entryId,
          state: item.omitted ? "let_go" : "carried",
        })) };
      };
      const snapshot = async (conversation: Conversation) => {
        const inv = await inventory(conversation);
        const actor = room ? await room.actorId(api, ctx) : undefined;
        const visibleRooms = actor && room?.listRooms ? await room.listRooms(actor, ctx) : [];
        return {
          ...inv,
          rooms: visibleRooms.map(r => ({
            id: r.id,
            revision: r.revision,
            members: r.members.map(canonicalizeActorId),
            partNames: Object.keys(r.parts),
            messageCount: r.messageCount,
          })),
        };
      };
      const openNames = open !== undefined
        ? (Array.isArray(open) ? open : [open])
        : (name && !action && !let_go && !bring_back && !handoff ? [name] : undefined);
      if (openNames) {
        const actor = room ? await room.actorId(api, ctx) : undefined;
        const views = await Promise.all(openNames.map(async roomName => {
          const found = actor && room?.readRoom ? await room.readRoom(actor, roomName, ctx) : null;
          return found
            ? { id: found.id, revision: found.revision, members: found.members.map(canonicalizeActorId), parts: found.parts, messageCount: found.messageCount }
            : { name: roomName, exists: false };
        }));
        return result(Array.isArray(open) ? { rooms: views } : views[0]!);
      }
      let resolvedAction = action;
      let resolvedIds = entryIds;
      let resolvedText = text;
      let shorthand = false;
      if (!resolvedAction && handoff !== undefined) {
        resolvedAction = "handoff";
        resolvedText = typeof handoff === "string" ? handoff : handoff.note ?? handoff.text ?? resolvedText;
        if (typeof handoff !== "string" && handoff.keep?.length) {
          const parsed = parseEntryIds(handoff.keep);
          if (!parsed.ids.length) return failure("entry_missing");
          resolvedIds = parsed.ids;
        }
        shorthand = true;
      } else if (!resolvedAction && let_go !== undefined) {
        resolvedAction = "let_go";
        const parsed = parseEntryIds(let_go);
        resolvedIds = parsed.ids;
        resolvedText ??= parsed.note;
        shorthand = true;
      } else if (!resolvedAction && bring_back !== undefined) {
        resolvedAction = "bring_back";
        resolvedIds = parseEntryIds(bring_back).ids;
        shorthand = true;
      }

      const conversation = await harness().conversation(api.conversationId, ctx);
      if (!conversation) return failure("missing");
      if (!resolvedAction || resolvedAction === "list" || (shorthand && resolvedAction !== "handoff" && !resolvedIds?.length))
        return result(await snapshot(conversation));
      if (resolvedAction === "bring_back") {
        if (!resolvedIds?.length) return failure("entry_missing");
        const ids = [...new Set(resolvedIds)] as EntryId[];
        // A host can name additional carried context. Absence from a live
        // slice is never evidence that a requested source does not exist.
        const carried = new Set<number>();
        if (listWindow) {
          const current = await listWindow(api.conversationId, ctx);
          for (const item of current.entries) {
            if (!item || typeof item !== "object" || !("entryId" in item) || typeof item.entryId !== "number") continue;
            if ("inContext" in item ? item.inContext === true : "omitted" in item && item.omitted === false)
              carried.add(item.entryId);
          }
        }
        const unresolved = ids.filter(id => !carried.has(id));
        const selection = await restoreSelection(conversation, unresolved, ctx);
        const { toRestore } = selection;
        for (const id of selection.alreadyCarried) carried.add(id);
        const alreadyCarried = ids.filter(id => carried.has(id));
        if (toRestore.length) {
          if (canRestore && toRestore.some(id => !canRestore(api.conversationId, id))) return failure("entry_missing");
          const applied = await windowOp(conversation, { action: resolvedAction, entryIds: toRestore, text: resolvedText }, ctx);
          if (!applied) return failure("entry_missing");
        } else if (!alreadyCarried.length) return failure("entry_missing");
        const receipt = { action: resolvedAction, restored: toRestore, alreadyCarried };
        return result(alreadyCarried.length === ids.length
          ? { ok: true, alreadyInContext: true, ...receipt } : receipt);
      }
      if (resolvedAction === "handoff" && canRestore && resolvedIds?.some(id => !canRestore(api.conversationId, id as EntryId)))
        return failure("entry_missing");
      const applied = await windowOp(conversation, { action: resolvedAction, entryIds: resolvedIds, text: resolvedText }, ctx);
      return applied ? result({ action: resolvedAction, entryIds: resolvedIds }) : failure("entry_missing");
    },
  });
}

export function createRphToolsExtensions(options: RphToolsOptions): Extension[] {
  const text = options.text ?? guidanceText();
  const extensions: Extension[] = [
    defineExtension({ name: "rph.tools", hooks: [zonedPromptHook()], tools: [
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
    harness: options.harness, requiresApproval: options.requiresApproval, preview: options.approvalPreview, text,
  }));
  return extensions;
}
