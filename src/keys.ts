// A segment of a store key made from an id a host gives (a chat's, a session's, a run's, a
// connection's) or a name the files give (a part's). The contract's key is segments of letters,
// digits, `.`, `_` and `-`, none empty, `.` or `..` (`StoreKey`), and it puts no such rule on the
// ids themselves, so an id is written as itself where it is such a segment already (every key
// written before stays where it is) and otherwise as `x--` and the hex of its UTF-8, which is a
// segment of any id and never one an id written as itself could be: an id that starts with `x--` is
// written so too. A segment a key's own form keeps for something else (`_` for "no chat") is
// written so as well where an id would be it.

/** What an id written as hex starts with. */
const MARK = "x--";
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/** The key segment of `id`; `reserved` are segments the key's own form keeps, which an id is not written as. */
export function keySegment(id: string, reserved: readonly string[] = []): string {
  if (SEGMENT.test(id) && id !== "." && id !== ".." && !id.startsWith(MARK) && !reserved.includes(id)) return id;
  return `${MARK}${Buffer.from(id, "utf8").toString("hex")}`;
}

/** The id a key segment was written from (`keySegment`). */
export function idOfSegment(segment: string): string {
  return segment.startsWith(MARK) ? Buffer.from(segment.slice(MARK.length), "hex").toString("utf8") : segment;
}

/** The segment of "no chat" in a key that names a chat or none. */
export const NO_CHAT = "_";

/** The key segment of a chat, or of none. */
export function chatSegment(chat: string | undefined): string {
  return chat === undefined ? NO_CHAT : keySegment(chat, [NO_CHAT]);
}
