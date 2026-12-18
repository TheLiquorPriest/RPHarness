// PLAN §3. Pi commits a room speech and its delivery tasks together. Each
// delivery gets its own transaction (Pi admits one submission per commit),
// then signals parked tools, including across an interrupted worker.
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, defineSignal, defineTask, type ConversationId, type Harness,
  type TaskId, type ToolExecutionApi, type ToolPark, type Tx } from "@earendil-works/pi-durable";
import { int, obj, str } from "@earendil-works/pi-schema";
import type { RoomMessage, RoomSummary } from "rp-harness/contracts";
import type { GuidanceResolver } from "../../guidance/index.ts";
import { resolveAttachments, recordEvidence, type Attachment, type AttachmentLimits, type EvidenceItem } from "../../context/index.ts";
import { Actors, ActorState, type ActorRegistry } from "../actors/registry.ts";

const session = { version: 1, scope: "session", checkpointWhen: () => true } as const;
const family = { ...session, family: true } as const;
export const Rooms = defineDoc<{ byId: Record<string, RoomSummary> }>({
  ...session, kind: "rph.rooms", initial: () => ({ byId: {} }),
});
export const Room = defineDocFamily<RoomSummary, RoomSummary>({ ...family, kind: "rph.room", initial: seed => seed });
const Speech = defineDocFamily<RoomMessage, RoomMessage>({ ...family, kind: "rph.room.message", initial: seed => seed });
const Part = defineDocFamily<{ text: string }, string>({ ...family, kind: "rph.room.part", initial: text => ({ text }) });
type Waiter = { taskId: TaskId; room?: string; from?: string };
export const RoomInbox = defineDocFamily<{ waiters: Record<string, Waiter>; received: number }, null>({
  ...family, kind: "rph.room.inbox", initial: () => ({ waiters: {}, received: 0 }),
});
export const RoomSpeechSignal = defineSignal({ name: "rph.room.speech", version: 1,
  schema: obj({ roomId: str(), id: int(), actorId: str() }) });
const signalKey = "speech";
const inboxKey = (id: ConversationId) => "actor:" + id;
type Delivery = { recipient: ConversationId; message: RoomMessage; content: string; evidence: EvidenceItem[];
  wake: boolean; urgent: boolean };
type Phase = { phase: "deliver" } | { phase: "notify"; listeners: TaskId[] };
const complete = { status: "terminal", outcome: { status: "completed", result: null } } as const;

export const RoomDelivery = defineTask<Delivery, Phase, null>({
  name: "rph.room.delivery", version: 1, initial: () => ({ phase: "deliver" }),
  phases: {
    async deliver({ input }, runtime, ctx) {
      const { recipient, message, content, evidence, wake, urgent } = input;
      const conversation = await runtime.conversation(recipient, ctx);
      if (!conversation) throw new Error("actor_missing");
      await runtime.commit(async tx => {
        const inbox = await tx.doc(RoomInbox, inboxKey(recipient), null);
        const { id, actorId, roomId } = message;
        const listeners = Object.entries(inbox.waiters).flatMap(([key, waiter]) => {
          if (waiter.room && waiter.room !== roomId || waiter.from && waiter.from !== actorId) return [];
          delete inbox.waiters[key];
          return [waiter.taskId];
        });
        const data = { roomId, id, actorId, text: message.text, urgent, evidence,
          ...(evidence.length ? { attachment: evidence[0].state } : {}) };
        const entry = { kind: "rph.room.speech", data };
        const receipt = await conversation.admit(tx, wake
          ? { type: "input", entry, content, whenBusy: urgent ? "steer" : "followUp", onAbort: "keep" }
          : { type: "write", entry: { ...entry, model: [{ role: "user", content, timestamp: message.at }] } });
        inbox.received++;
        await recordEvidence(tx, recipient, String(receipt), evidence);
        return listeners.length ? { status: "running", checkpoint: { phase: "notify", listeners } } : complete;
      }, ctx);
    },
    async notify({ input, state }, runtime, ctx) {
      const { roomId, id, actorId } = input.message;
      await runtime.commit(async tx => {
        await Promise.all(state.checkpoint.listeners.map(task =>
          tx.signal(task, RoomSpeechSignal, signalKey, { roomId, id, actorId })));
        return complete;
      }, ctx);
    },
  },
  async abort(_, runtime, ctx) {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
  },
});

function knot(id: string) {
  const match = /^play\/([^/]+)\/([^/]+)$/.exec(id);
  if (!match) return undefined;
  return match[2].includes("+") ? match[2].split("+") : [match[1], match[2]];
}
export function visibleRoom(room: RoomSummary, actor: string) {
  return !knot(room.id) || room.members.includes(actor);
}
export function emptyRoom(id: string): RoomSummary {
  return { id, members: [], parts: {}, revision: 0, messageCount: 0 };
}
function requireMember(doc: RoomSummary, actor: string) {
  if (!doc.members.includes(actor)) throw new Error("room_member_required");
}
export type Say = { to: string | string[]; room?: string; text: string; attach?: Attachment[]; wake?: boolean; urgent?: boolean };
export type Listen = { room?: string; from?: string; until?: number };

export function createRoomEngine(harness: Harness, actors: ActorRegistry, guidance: GuidanceResolver,
  limits: AttachmentLimits = {}) {
  function change<T>(id: string, fn: (doc: RoomSummary, tx: Tx) => Promise<T>, ctx: Context) {
    const key = "room:" + id;
    return harness.commit(async tx => {
      const index = await tx.doc(Rooms);
      const room = await tx.doc(Room, key, index.byId[key] ?? emptyRoom(id));
      const result = await fn(room, tx);
      if (result !== false) {
        room.revision++;
        index.byId[key] = { ...room, members: [...room.members], parts: { ...room.parts } };
      }
      return result;
    }, ctx);
  }
  async function view(id: string, actor: string, ctx: Context) {
    const room = (await harness.snapshot(Rooms, ctx))?.byId["room:" + id];
    if (!room) throw new Error("room_missing");
    requireMember(room, actor);
    return room;
  }
  async function messages(id: string, actor: string, ctx: Context, before = Infinity, limit = 50) {
    const room = await view(id, actor, ctx);
    const end = Math.min(room.messageCount + 1, before);
    const start = Math.max(1, end - limit);
    return Promise.all(Array.from({ length: end - start }, async (_, index) => {
      const item = await harness.snapshot(Speech, "room:" + id + ":" + (start + index), ctx);
      if (!item) throw new Error("room_message_missing");
      return item;
    }));
  }
  async function addMember(id: string, actorId: string, ctx: Context) {
    const allowed = knot(id);
    if (allowed && !allowed.includes(actorId)) throw new Error("room_member_required");
    await actors.ensure({ id: actorId }, ctx);
    return change(id, async doc => {
      if (doc.members.includes(actorId)) return false;
      doc.members.push(actorId);
      return true;
    }, ctx);
  }
  async function say(actorId: string, speech: Say, ctx: Context) {
    const direct = [...new Set(Array.isArray(speech.to) ? speech.to : [speech.to])];
    const members = [...new Set([actorId, ...direct])].sort();
    const id = speech.room ?? (speech.to === "*" ? "play/default" : "play/default/" + members.join("+"));
    if (!speech.room && speech.to !== "*") {
      const roster = await harness.snapshot(Actors, ctx);
      if (members.some(member => !roster?.byId["actor:" + member])) throw new Error("actor_missing");
      await change(id, async doc => {
        if (doc.revision) return false;
        doc.members.push(...members);
        return true;
      }, ctx);
    }
    const before = await view(id, actorId, ctx);
    const recipients = speech.to === "*" ? before.members.filter(member => member !== actorId) : direct;
    for (const to of recipients) requireMember(before, to);
    // Resolve files before taking the session's commit line. Recheck the
    // exact audience in the transaction; never widen it during an edit.
    const attached = await resolveAttachments(guidance, speech.attach ?? [], limits);
    const at = Date.now();
    const content = recipients.length ? await guidance.prompt("inbox", { words: { items: [{
      from: actorId, text: speech.text, window: id, urgent: speech.urgent, at, attached,
    }] } }) : undefined;
    const { message, tasks } = await change(id, async (doc, tx) => {
      requireMember(doc, actorId);
      for (const to of recipients) requireMember(doc, to);
      const message: RoomMessage = { id: ++doc.messageCount, roomId: id, actorId, text: speech.text, at };
      await tx.doc(Speech, "room:" + id + ":" + message.id, message);
      const tasks: TaskId<null>[] = [];
      if (recipients.length) {
        const index = await tx.doc(Actors);
        if (!content) throw new Error("room_guidance_missing");
        for (const to of recipients) {
          const recipient = index.byId["actor:" + to]?.conversationId as ConversationId;
          if (!recipient) throw new Error("actor_missing");
          tasks.push(await tx.createTask(RoomDelivery, { recipient, message, content,
            wake: speech.wake ?? true, urgent: speech.urgent ?? false, evidence: attached.map(item => item.evidence) },
          { conversationId: recipient, ownership: { kind: "conversation" }, background: true }));
        }
      }
      return { message, tasks };
    }, ctx);
    for (const task of await Promise.all(tasks.map(task => harness.waitForTask(task, ctx)))) {
      if (task.state.outcome.status !== "completed") throw new Error("room_delivery_failed");
    }
    return message;
  }
  async function listen(args: Listen, api: ToolExecutionApi, ctx: Context): Promise<ToolPark | RoomMessage | undefined> {
    const state = await api.snapshot(ActorState, api.conversationId, ctx);
    if (!state?.id) throw new Error("actor_missing");
    const key = String(api.taskId);
    const signal = await api.readSignal(RoomSpeechSignal, signalKey, ctx);
    if (signal?.kind === "value") {
      const { roomId, id } = signal.value;
      return (await messages(roomId, state.id, ctx, id + 1, 1))[0];
    }
    const expired = signal?.kind === "expired" || args.until !== undefined && args.until <= api.now();
    await api.commit(async tx => {
      const inbox = await tx.doc(RoomInbox, inboxKey(api.conversationId), null);
      if (expired) { delete inbox.waiters[key]; return; }
      if (args.room) {
        const doc = (await tx.doc(Rooms)).byId["room:" + args.room];
        if (!doc) throw new Error("room_missing");
        requireMember(doc, state.id);
      }
      inbox.waiters[key] = { taskId: api.taskId, ...(args.from ? { from: args.from } : {}),
        ...(args.room ? { room: args.room } : {}) };
    }, ctx);
    if (!expired) return { kind: "sleep", signals: [RoomSpeechSignal.key(signalKey)],
      ...(args.until === undefined ? {} : { until: args.until }) };
  }
  return { addMember, view, messages, say, listen,
    removeMember: (id: string, actor: string, ctx: Context) => change(id, async doc => {
      const index = doc.members.indexOf(actor);
      if (index < 0) return false;
      doc.members.splice(index, 1);
      return true;
    }, ctx),
    updatePart: (id: string, actor: string, part: string, text: string, revision: number, ctx: Context) =>
      change(id, async (doc, tx) => {
        requireMember(doc, actor);
        if (doc.revision !== revision || !part || Object.hasOwn(Object.prototype, part)) return false;
        doc.parts[part] = text;
        await tx.doc(Part, JSON.stringify([id, part, revision + 1]), text);
        return true;
      }, ctx),
    async partAt(id: string, actor: string, part: string, revision: number, ctx: Context) {
      await view(id, actor, ctx);
      return (await harness.snapshot(Part, JSON.stringify([id, part, revision]), ctx))?.text;
    },
  };
}
export type RoomEngine = ReturnType<typeof createRoomEngine>;
