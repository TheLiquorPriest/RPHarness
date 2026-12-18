// PLAN §§2–4,7 W4. Pi Durable ContextEdit operates on the visible branch.
// Only the host can resolve a full Conversation for reset. Assemble these
// extensions before the host resumes the Harness.
import type { Context } from "@earendil-works/chord/context";
import type { WindowOperation } from "rp-harness/contracts";
import {
  defineExtension, defineTool, type ContextEdit, type Conversation, type ConversationId, type EntryId, type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import { arr, bool, int, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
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

export function createWindowTool({ harness, windowOp, listWindow, canRestore, room, text = guidanceText() }: RphToolsOptions) {
  const memberSpec = obj({ who: str(), as: opt(str()) });
  const partSpec = obj({ name: str(), text: str() });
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
      close: opt(union([str(), arr(str())])),
      lock: opt(obj({ name: str(), part: opt(str()) })),
      let_go: opt(arr(refSpec)),
      bring_back: opt(arr(refSpec)),
      handoff: opt(union([str(), obj({ note: opt(str()), text: opt(str()), keep: opt(arr(union([int(), str()]))) })])),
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
    async execute({ action, entryIds, text, name, open, close, lock, let_go, bring_back, handoff, make, members }, api, ctx) {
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
      const snapshot = async () => {
        const inv = listWindow
          ? await listWindow(api.conversationId, ctx)
          : await (async () => {
              const conv = await harness().conversation(api.conversationId, ctx);
              const page = conv ? await conv.entries({}, 100, undefined, ctx) : { items: [] };
              return { entries: page.items.map(e => ({ entryId: e.id, kind: e.kind })) };
            })();
        const actor = room ? await room.actorId(api, ctx) : undefined;
        const visibleRooms = actor && room?.listRooms ? await room.listRooms(actor, ctx) : [];
        return {
          ...inv,
          rooms: visibleRooms.map(r => ({
            id: r.id,
            revision: r.revision,
            members: r.members,
            partNames: Object.keys(r.parts),
            messageCount: r.messageCount,
          })),
        };
      };
      const openNames = open !== undefined
        ? (Array.isArray(open) ? open : [open])
        : (name && !action && !lock && !let_go && !bring_back && !handoff ? [name] : undefined);
      if (openNames) {
        const actor = room ? await room.actorId(api, ctx) : undefined;
        const views = await Promise.all(openNames.map(async roomName => {
          const found = actor && room?.readRoom ? await room.readRoom(actor, roomName, ctx) : null;
          return found
            ? { id: found.id, revision: found.revision, members: found.members, parts: found.parts, messageCount: found.messageCount }
            : { name: roomName, exists: false };
        }));
        return result(Array.isArray(open) ? { rooms: views } : views[0]!);
      }
      if (close !== undefined) {
        return result({ closed: Array.isArray(close) ? close : [close] });
      }
      if (lock) {
        const actor = room ? await room.actorId(api, ctx) : undefined;
        const found = actor && room?.readRoom ? await room.readRoom(actor, lock.name, ctx) : null;
        return result(found ? { locked: true, name: found.id, ...(lock.part ? { part: lock.part } : {}) } : { name: lock.name, exists: false });
      }

      let resolvedAction = action;
      let resolvedIds = entryIds;
      let resolvedText = text;
      let shorthand = false;
      if (!resolvedAction && handoff !== undefined) {
        resolvedAction = "handoff";
        resolvedText = typeof handoff === "string" ? handoff : handoff.note ?? handoff.text ?? resolvedText;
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

      if (!resolvedAction || resolvedAction === "list") {
        return result(await snapshot());
      }
      if (shorthand && resolvedAction !== "handoff" && !resolvedIds?.length) {
        return result(await snapshot());
      }
      if (resolvedAction === "bring_back" && resolvedIds?.length && listWindow) {
        const current = await listWindow(api.conversationId, ctx);
        const byId = new Map<number, { omitted?: boolean; inContext?: boolean }>();
        for (const item of current.entries) {
          if (item && typeof item === "object" && "entryId" in item && typeof (item as { entryId?: unknown }).entryId === "number") {
            byId.set((item as { entryId: number }).entryId, item as { omitted?: boolean; inContext?: boolean });
          }
        }
        const unique = [...new Set(resolvedIds)];
        const alreadyCarried = unique.filter(id => {
          const row = byId.get(id);
          return row !== undefined && (row.omitted === false || row.inContext === true);
        });
        const toRestore = unique.filter(id => {
          const row = byId.get(id);
          return row !== undefined && row.omitted === true;
        });
        if (!toRestore.length) {
          return result({ action: "bring_back", restored: [], alreadyCarried });
        }
        const conversation = await harness().conversation(api.conversationId, ctx);
        if (!conversation) return failure("missing");
        if (windowOp) {
          const applied = await windowOp(conversation, { action: "bring_back", entryIds: toRestore, text: resolvedText }, ctx);
          return applied ? result({ action: "bring_back", restored: toRestore, alreadyCarried }) : failure("entry_missing");
        }
        resolvedIds = toRestore;
      }
      const conversation = await harness().conversation(api.conversationId, ctx);
      if (!conversation) return failure("missing");
      // Use the core's shared excision fence and compaction-aware restore
      // whenever it also handles the worker's window RPCs.
      if (windowOp) {
        const applied = await windowOp(conversation, { action: resolvedAction, entryIds: resolvedIds, text: resolvedText }, ctx);
        return applied ? result({ action: resolvedAction, entryIds: resolvedIds }) : failure("entry_missing");
      }
      if (resolvedAction === "handoff") {
        await conversation.reset(resolvedText, ctx);
        return result({ action: resolvedAction });
      }
      if (!resolvedIds?.length) return failure("entry_missing");
      return api.commit(async tx => {
        const edits: ContextEdit[] = [];
        for (const target of new Set(resolvedIds as EntryId[])) {
          if (resolvedAction === "bring_back" && canRestore && !canRestore(api.conversationId, target))
            return failure("entry_missing");
          const page = await tx.scanEntries({ conversationId: api.conversationId,
            minEntryId: target, maxEntryId: target }, 1);
          const entry = page.items[0];
          if (!entry || entry.id !== target || !entry.model) return failure("entry_missing");
          const messages = resolvedAction === "bring_back" ? entry.model : resolvedText === undefined ? undefined
            : [{ role: "user" as const, content: resolvedText, timestamp: api.now() }];
          edits.push(messages ? { target, action: "replace", messages } : { target, action: "omit" });
        }
        await conversation.admit(tx, { type: "write", entry: { kind: "rph.window", edits } });
        return result({ action: resolvedAction, entryIds: resolvedIds });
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
    harness: options.harness, requiresApproval: options.requiresApproval, preview: options.approvalPreview, text,
  }));
  return extensions;
}
