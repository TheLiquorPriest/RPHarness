// PLAN §§3–4. Chord's owner endpoint views private rooms as lead. Actor
// tools use the same Pi room engine with their own conversation identity.
import type { Implementation, Self } from "@earendil-works/chord";
import type { RoomContract } from "rp-harness/contracts";
import { emptyRoom, Rooms, visibleRoom, type CoreSession } from "../../core/index.ts";

export function createRoom({ harness, rooms }: CoreSession, id: string, self: Self): Implementation<typeof RoomContract> {
  const index = self.follow((observer, ctx) => harness.observeDoc(Rooms, observer, ctx));
  const room = self.derive([index], ([all]) => {
    const found = all.byId["room:" + id];
    return found && visibleRoom(found, "lead") ? found : emptyRoom(id);
  });
  return {
    room,
    postMessage: ({ actorId, text, to, wake }, ctx) =>
      rooms.say(actorId, { room: id, text, to: to ?? "*", wake: wake ?? false }, ctx),
    listMessages: ({ before, limit, actorId }, ctx) => rooms.messages(id, actorId ?? "lead", ctx, before, limit),
    updatePart: ({ part, text, revision, actorId }, ctx) => rooms.updatePart(id, actorId ?? "lead", part, text, revision, ctx),
    addMember: ({ actorId }, ctx) => rooms.addMember(id, actorId, ctx),
    removeMember: ({ actorId }, ctx) => rooms.removeMember(id, actorId, ctx),
  };
}
