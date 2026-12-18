// PLAN §§2–4, 2.1.1.9. Pure helper builders for session-runtime: window inventory
// projection, room tool router, and faux provider scripting, keeping session-runtime concise.
import type { Context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, section, type ConversationId, type Extension, type Harness } from "@earendil-works/pi-durable";
import { contextInventory } from "../../context/index.ts";
import { ActorState, Rooms, visibleRoom, type CoreSession } from "../../core/index.ts";
import type { RphModels } from "../../models/index.ts";
import type { RoomRouter } from "../../tools/room/tools.ts";
import type { FauxStep, Start } from "./supervisor.ts";

export function createListWindow(getSession: () => CoreSession | undefined, getHarness: () => Harness | undefined) {
  return async (conversationId: ConversationId, callCtx: Context) => {
    const bound = getSession();
    const harness = getHarness();
    if (!bound || !harness) throw new Error("session_unbound");
    const obs = await harness.observeConversation(conversationId, { advance() {}, end() {} }, callCtx);
    try {
      const view = obs.value;
      const inv = contextInventory(view, bound.models);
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
          entryId: item.entryId, name, kind: entry.kind, role,
          ...(tool ? { tool } : {}),
          state: item.omitted ? "let_go" as const : "carried" as const,
          inContext: !item.omitted, omitted: item.omitted, tokens: item.tokens,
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
  };
}

export function createSessionRoomRouter(getSession: () => CoreSession | undefined): RoomRouter {
  const requireSession = () => {
    const bound = getSession();
    if (!bound) throw new Error("session_unbound");
    return bound;
  };
  const norm = (who: string) => (who.startsWith("@") ? who.slice(1) : who);
  return {
    actorId: async (api, callCtx) => (await api.snapshot(ActorState, api.conversationId, callCtx))?.id,
    say: (actor, args, callCtx) => requireSession().rooms.say(actor, args, callCtx),
    listen: (args, api, callCtx) => requireSession().rooms.listen(args, api, callCtx),
    makeRoom: async (actor, args, callCtx) => {
      const bound = requireSession();
      const existing = (await bound.harness.snapshot(Rooms, callCtx))?.byId["room:" + args.name];
      if (existing && !existing.members.includes(actor)) throw new Error("room_member_required");
      await bound.rooms.addMember(args.name, actor, callCtx);
      for (const member of args.members ?? []) {
        const target = norm(member.who);
        if (target && target !== actor) await bound.rooms.addMember(args.name, target, callCtx);
      }
      for (const part of args.parts ?? []) {
        const current = await bound.rooms.view(args.name, actor, callCtx);
        const ok = await bound.rooms.updatePart(args.name, actor, part.name, part.text, current.revision, callCtx);
        if (!ok) throw new Error("room_part_conflict");
      }
      return bound.rooms.view(args.name, actor, callCtx);
    },
    changeMembers: async (actor, args, callCtx) => {
      const bound = requireSession();
      await bound.rooms.view(args.name, actor, callCtx);
      for (const member of args.add ?? []) {
        const target = norm(member.who);
        if (target) await bound.rooms.addMember(args.name, target, callCtx);
      }
      for (const who of args.remove ?? []) {
        const target = norm(who);
        if (target) await bound.rooms.removeMember(args.name, target, callCtx);
      }
      return bound.rooms.view(args.name, actor, callCtx);
    },
    writePart: async (actor, args, callCtx) => {
      const bound = requireSession();
      const room = await bound.rooms.view(args.window, actor, callCtx);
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
      const ok = await bound.rooms.updatePart(args.window, actor, args.part, nextText, expected, callCtx);
      if (!ok) throw new Error("room_revision_conflict");
      const updated = await bound.rooms.view(args.window, actor, callCtx);
      return { window: args.window, part: args.part, revision: updated.revision };
    },
    listRooms: async (actor, callCtx) => {
      const bound = requireSession();
      const all = (await bound.harness.snapshot(Rooms, callCtx))?.byId ?? {};
      return Object.values(all).filter(room => visibleRoom(room, actor));
    },
    readRoom: async (actor, name, callCtx) => {
      const bound = requireSession();
      const all = (await bound.harness.snapshot(Rooms, callCtx))?.byId ?? {};
      const direct = all[name] ?? all["room:" + name]
        ?? Object.values(all).find(r => r.id === name || r.id === "room:" + name || r.id.endsWith("/" + name));
      return direct && visibleRoom(direct, actor) ? direct : null;
    },
  };
}

export function createFauxActorTagExtension(faux: Start["faux"]): Extension[] {
  if (!Array.isArray(faux)) return [];
  return [defineExtension({
    name: "rph.faux.actor",
    sections: [
      section("rph.faux.actor", async ({ read, conversationId }, callCtx) => {
        const actor = await read.snapshot(ActorState, conversationId, callCtx);
        return actor?.id ? `<!-- rph-actor:${actor.id}|${actor.name} -->` : undefined;
      }, { tag: false }),
    ],
  })];
}

export function installFauxProvider(models: RphModels, fauxSpec: true | FauxStep[]): NonNullable<Start["model"]> {
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  models.setProvider(faux.provider);
  const model = { provider: faux.provider.id, modelId: faux.models[0].id };
  const echo: FauxResponseFactory = context => {
    faux.appendResponses([echo]);
    const content = context.messages.at(-1)?.content;
    return fauxAssistantMessage(typeof content === "string" ? content : "");
  };
  const toFauxMessage = (step: FauxStep) => {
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
  if (fauxSpec === true) {
    faux.setResponses(Array.from({ length: 32 }, () => echo));
  } else if (fauxSpec.some(s => typeof s !== "string" && s.actor !== undefined)) {
    const queue = [...fauxSpec];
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
    faux.setResponses(fauxSpec.map(toFauxMessage));
  }
  return model;
}
