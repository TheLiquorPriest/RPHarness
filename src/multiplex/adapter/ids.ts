// CONTRACT §10.2. Pi Multiplex reserves ':' in composite mailbox keys.
// Only storage-facing seat identifiers carry the escape prefix.
import type { RoomSummary } from "rp-harness/contracts";

export function canonicalizeActorId(raw: string): string {
  let id = raw;
  for (;;) {
    if (id.startsWith("actor%")) {
      id = id.slice(6);
      // A nested marker may itself have been URI-encoded. Strip its
      // delimiter before decoding so a hex-leading name stays intact.
      if (id.startsWith("actor%")) {
        id = id.replace(/^actor%(?:25)+/, "actor%");
        continue;
      }
    }
    if (!id.includes("%")) return id;
    const decoded = id.replace(/(?:%[0-9a-f]{2})+/gi, escape => {
      try { return decodeURIComponent(escape); }
      catch { return escape.replace(/%3a/gi, ":"); }
    });
    if (decoded === id) return id;
    id = decoded;
  }
}

export function seatId(raw: string): string {
  const id = canonicalizeActorId(raw);
  return id.includes(":") ? "actor%" + encodeURIComponent(id) : id;
}

export function canonicalRoom(room: RoomSummary): RoomSummary {
  return { ...room, members: room.members.map(canonicalizeActorId),
    ...(room.observers && { observers: room.observers.map(canonicalizeActorId) }) };
}
