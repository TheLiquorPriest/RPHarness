// Where sessions keep their lines on a seat (build 2's design, §2: the session file): in their chat's
// database (a root session's of no chat), beside the work of its agents. Each session's lines are a conversation of
// their own there, `session:<id>`, of data entries alone (`rph.session`), each a piece of lines in
// the order written, so the session's lines read back exactly as its file would hold them. The first
// piece of a session an earlier build began is that build's file whole, as it was read, with the
// file's path, size and hash beside it (`carried`); a later piece that takes in what that build
// added to the file since names the file as it then stood. The file is never written. A session's
// root is kept in the host's store when its first piece is, so a session read later (a page, a
// search) is found in its root's database without a turn to say where; with that key lost, a
// session's own database is looked for. A read makes nothing: a root whose database is gone is passed
// over by every read and listing, and the host may drop its key
// from its store (`durable/roots/<chat or _>/<session>`, each id a key segment as `keySegment` writes it).
// Reads and writes run under the seat's own context (`Seat.own`): a session's lines are written
// whole, and no reader of them has a stop to bound its wait with. A session whose lines an earlier
// build kept in its root's own database has them carried into the chat's at its open (`carry.ts`),
// into a conversation of their own, which is read before the session's own.
import type { Context } from "@earendil-works/chord/context";
import { statSync } from "node:fs";
import type { DurablePort, RunScope, StorePort } from "../contract";
import type { CarriedFile, SessionDatabase, SessionPiece } from "../sessions/book";
import { carriedLinesKey } from "./carry";
import type { SeatOwner, SeatSettings, Seats } from "./seats";
import type { Conversation, EntryRecord } from "@earendil-works/pi-durable";
import type { Seat } from "./seat";
import { entriesOf } from "./view";
import { beginsSession, joinedOnto } from "../sessions/file";
import { chatSegment, idOfSegment, keySegment } from "../keys";

/** A piece of a session's lines, as its database keeps it. */
export const SESSION_LINES = "rph.session";

/** Where the store keeps each session's root, by its chat (`_` for none). */
const ROOTS = "durable/roots";

function rootKey(chat: string | undefined, session: string): string {
  return `${ROOTS}/${chatSegment(chat)}/${keySegment(session)}`;
}

/** The chat's root sessions, as the host's store names them: those whose lines it keeps, and their roots, each once. */
export async function earlierRoots(store: StorePort, user: string, chat: string): Promise<string[]> {
  const out = new Set<string>();
  for (const key of await store.list({ user }, `${ROOTS}/${chatSegment(chat)}/`)) {
    const root = await store.get({ user }, key);
    if (typeof root === "string") out.add(root);
  }
  return [...out].sort();
}

/** Each session of the chat whose lines are kept, by its id: its root session, as the host's store names it. */
export async function sessionRoots(store: StorePort, user: string, chat: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const prefix = `${ROOTS}/${chatSegment(chat)}/`;
  for (const key of await store.list({ user }, prefix)) {
    const root = await store.get({ user }, key);
    if (typeof root === "string") out.set(idOfSegment(key.slice(prefix.length)), root);
  }
  return out;
}

/** Takes the roots of `sessions` out of the host's store (a forget of them). With `plan`, only counts them. Answers how many it takes or would take. */
export async function forgetRoots(store: StorePort, user: string, chat: string, sessions: ReadonlySet<string>, plan: boolean): Promise<number> {
  let count = 0;
  for (const session of sessions) {
    const key = rootKey(chat, session);
    if ((await store.get({ user }, key)) === undefined) continue;
    count += 1;
    if (!plan) await store.delete({ user }, key);
  }
  return count;
}

/** The root session `root` of a session of `user`'s chat, as the seats name it. */
function ownerOf(user: string, chat: string | undefined, root: string): SeatOwner {
  return { user, ...(chat !== undefined ? { chat } : {}), session: root };
}

/** The file a piece names as the one of an earlier build it was carried from, where it names one. */
function carriedOf(data: { [key: string]: unknown }): CarriedFile | undefined {
  const carried = data["carried"];
  if (typeof carried !== "object" || carried === null || !("path" in carried) || !("bytes" in carried) || !("hash" in carried)) return undefined;
  const { path, bytes, hash } = carried;
  return typeof path === "string" && typeof bytes === "number" && typeof hash === "string" ? { path, bytes, hash } : undefined;
}

/** The sessions' lines in their chats' databases, over the harness's seats and the host's port; `settings`, as the latest run read them. */
export function sessionDatabase(seats: Seats, port: DurablePort, store: StorePort, settings: () => SeatSettings): SessionDatabase {
  const known = new Set<string>();
  /** Whether anything of the root's is kept: its chat's database, or an earlier build's of the root, which a hold carries. None is made by asking. */
  function there(owner: SeatOwner): Promise<boolean> {
    return seats.stored(owner);
  }
  async function onSeat<T>(scope: RunScope, root: string, make: boolean, work: (conversation: Conversation | undefined, carried: Conversation | undefined, context: Context) => Promise<T>): Promise<T> {
    const held = await seats.hold(ownerOf(scope.user, scope.chat, root), settings());
    try {
      return await work(await conversationOf(held.seat, `session:${scope.session}`, make), await conversationOf(held.seat, carriedLinesKey(scope.session), false), held.seat.own);
    } finally {
      held.release();
    }
  }
  return {
    async rootOf(scope) {
      const root = await store.get(scope, rootKey(scope.chat, scope.session));
      if (typeof root === "string") return (await there(ownerOf(scope.user, scope.chat, root))) ? root : undefined;
      // The store lost the key: a session whose lines its own database keeps is found there.
      return (await there(ownerOf(scope.user, scope.chat, scope.session))) ? scope.session : undefined;
    },
    async read(scope, root) {
      if (!(await there(ownerOf(scope.user, scope.chat, root)))) return [];
      // A read finds the session's conversations and makes none: a database that never kept its lines gives no pieces. What was carried of an earlier build's goes first.
      return onSeat(scope, root, false, async (conversation, carried, context) => {
        const piecesOf = (entries: readonly EntryRecord[]): SessionPiece[] =>
          entries.flatMap((entry): SessionPiece[] => {
            const data = entry.data;
            if (entry.kind !== SESSION_LINES || typeof data !== "object" || data === null || Array.isArray(data) || typeof data.lines !== "string") return [];
            const carried = carriedOf(data);
            return [{ lines: data.lines, ...(carried !== undefined ? { carried } : {}) }];
          });
        const earlier = carried !== undefined ? piecesOf(await entriesOf(carried, context)) : [];
        const own = conversation !== undefined ? piecesOf(await entriesOf(conversation, context)) : [];
        // Lines given while the earlier ones could not be read began the session again: joined onto them, it reads whole under one header.
        if (earlier.length === 0 || own.length === 0 || !beginsSession(own[0]!.lines)) return [...earlier, ...own];
        const join = joinedOnto(earlier.map((piece) => piece.lines).join(""));
        return [...earlier, ...own.map((piece) => ({ ...piece, lines: join(piece.lines) }))];
      });
    },
    async append(scope, root, lines, carried?: CarriedFile) {
      const key = rootKey(scope.chat, scope.session);
      if (!known.has(key)) {
        await store.set(scope, key, root);
        known.add(key);
      }
      await onSeat(scope, root, true, async (conversation, _carried, context) => {
        await conversation?.submit({ type: "write", entry: { kind: SESSION_LINES, data: { lines, ...(carried !== undefined ? { carried: { ...carried } } : {}) } } }, context);
      });
    },
    async sessions(user, chat) {
      const prefix = `${ROOTS}/${chatSegment(chat)}/`;
      const out = new Set<string>();
      for (const key of await store.list({ user }, prefix)) {
        const root = await store.get({ user }, key);
        if (typeof root === "string" && (await there(ownerOf(user, chat, root)))) out.add(idOfSegment(key.slice(prefix.length)));
      }
      // And those whose lines an earlier database held that was carried, though the store names no root for them: each earlier database names its own sessions.
      if (chat !== undefined) {
        try {
          for (const record of (await seats.carried(user, chat, settings())).values()) for (const session of Object.keys(record.carried?.sessions ?? {})) out.add(session);
        } catch (error) {
          if (seats.heldElsewhere(error) === undefined) throw error;
        }
      }
      return [...out];
    },
    async unkept(scope) {
      if (scope.chat === undefined) return undefined;
      const root = (await store.get(scope, rootKey(scope.chat, scope.session))) ?? scope.session;
      if (typeof root !== "string" || statSync(await port.earlier({ user: scope.user, chat: scope.chat, session: root }), { throwIfNoEntry: false })?.isFile() !== true) return undefined;
      // A host that reads alone carries nothing: an earlier database not carried yet is said so, and what is read is what the chat's database holds; one beside a writer that holds the chat says it cannot know (`seat_held`).
      const pending = await seats.pendingCarry(ownerOf(scope.user, scope.chat, root), settings());
      if (pending !== undefined) return pending;
      try {
        const record = (await seats.carried(scope.user, scope.chat, settings())).get(root);
        return record?.uncarried ?? record?.inPart ?? seats.uncarriedNow(scope.user, scope.chat, root);
      } catch (error) {
        const held = seats.heldElsewhere(error);
        if (held !== undefined) return held;
        throw error;
      }
    },
    async live(scope) {
      const root = (await store.get(scope, rootKey(scope.chat, scope.session))) ?? scope.session;
      return typeof root === "string" && seats.live(ownerOf(scope.user, scope.chat, root));
    },
  };
}

/** The conversation of `key` on its root's seat (a session's lines, or those carried of it), made there where `make` and none was; none where a read finds none. */
async function conversationOf(seat: Seat, key: string, make: boolean): Promise<Conversation | undefined> {
  const id = make ? await seat.conversation(key, seat.own) : await seat.find(key, seat.own);
  if (id === undefined) return undefined;
  const handle = await seat.harness.conversation(id, seat.own);
  if (handle === undefined) throw new Error(`The seat holds no conversation for ${key}.`);
  return handle;
}
