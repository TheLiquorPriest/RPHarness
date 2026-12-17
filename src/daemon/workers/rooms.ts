// PLAN §§3–4. Pi Durable commits membership, revisioned parts and the room
// summary with each keyed message. Chord follows summaries without paging history.
import type { Implementation, Self } from "@earendil-works/chord";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, defineDocFamily, type Harness, type Tx } from "@earendil-works/pi-durable";
import type { RoomContract, RoomSummary, RoomMessage } from "rp-harness/contracts";

export const Rooms = defineDoc<{ byId: Record<string, RoomSummary> }>({
  kind: "rph.rooms", version: 1, scope: "session", checkpointWhen: () => true, initial: () => ({ byId: {} }),
});
const Message = defineDocFamily<RoomMessage, RoomMessage>({
  kind: "rph.room.message", version: 1, scope: "session", checkpointWhen: () => true, family: true, initial: seed => seed,
});

export function createRoom(harness: Harness, id: string, self: Self): Implementation<typeof RoomContract> {
  const key = "room:" + id;
  const seed = (): RoomSummary => ({ id, members: [], parts: {}, revision: 0, messageCount: 0 });
  const rooms = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
  const room = self.derive([rooms], ([all]) => all.byId[key] ?? seed());
  function update<T>(ctx: Context, fn: (doc: RoomSummary, tx: Tx) => Promise<T>) {
    return harness.commit(async tx => {
      const all = await tx.doc(Rooms);
      all.byId[key] ??= seed();
      const doc = all.byId[key];
      const result = await fn(doc, tx);
      if (result) doc.revision++;
      return result;
    }, ctx);
  }
  return {
    room,
    postMessage: ({ actorId, text }, ctx) => update(ctx, async (doc, tx) => {
      if (!doc.members.includes(actorId)) throw new Error("room_member_required");
      const message = { id: ++doc.messageCount, roomId: id, actorId, text, at: Date.now() };
      await tx.doc(Message, key + ":" + message.id, message);
      return message;
    }),
    async listMessages({ before, limit = 50 }, ctx) {
      const end = Math.min(room.value.messageCount + 1, before ?? Infinity);
      const start = Math.max(1, end - limit);
      const messages: RoomMessage[] = [];
      for (let i = start; i < end; i++) {
        const message = await harness.snapshot(Message, key + ":" + i, ctx);
        if (!message) throw new Error("room_message_missing");
        messages.push(message);
      }
      return messages;
    },
    updatePart: ({ part, text, revision }, ctx) => update(ctx, async doc => {
      if (doc.revision !== revision || Object.hasOwn(Object.prototype, part)) return false;
      doc.parts[part] = text;
      return true;
    }),
    addMember: ({ actorId }, ctx) => update(ctx, async doc => {
      if (doc.members.includes(actorId)) return false;
      doc.members.push(actorId);
      return true;
    }),
    removeMember: ({ actorId }, ctx) => update(ctx, async doc => {
      const index = doc.members.indexOf(actorId);
      if (index < 0) return false;
      doc.members.splice(index, 1);
      return true;
    }),
  };
}
