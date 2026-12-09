// Where sessions keep their lines on a seat (build 2's design, §2: the session file): in their root
// session's database, beside the work of its agents. Each session's lines are a conversation of
// their own there, `session:<id>`, of data entries alone (`rph.session`), each a piece of lines in
// the order written, so the session's lines read back exactly as its file would hold them. The first
// piece of a session an earlier build began is that build's file whole, as it was read, with the
// file's path, size and hash beside it (`carried`); a later piece that takes in what that build
// added to the file since names the file as it then stood. The file is never written. A session's
// root is kept in the host's store when its first piece is, so a session read later (a page, a
// search) is found in its root's database without a turn to say where; with that key lost, a
// session's own database is looked for. A read makes nothing: a root whose database is gone (a
// prune removed its folder) is passed over by every read and listing, and the host may drop its key
// from its store (`durable/roots/<chat or _>/<session>`, each id a key segment as `keySegment` writes it).
// Reads and writes run under the seat's own context (`Seat.own`): a session's lines are written
// whole, and no reader of them has a stop to bound its wait with.
import type { Context } from "@earendil-works/chord/context";
import type { DurablePort, RunScope, StorePort } from "../contract";
import type { CarriedFile, SessionDatabase, SessionPiece } from "../sessions/book";
import { rootPlace, type SeatOwner, type SeatSettings, type Seats } from "./seats";
import type { Conversation } from "@earendil-works/pi-durable";
import type { Seat } from "./seat";
import { entriesOf } from "./view";
import { chatSegment, idOfSegment, keySegment } from "../keys";

/** A piece of a session's lines, as its database keeps it. */
export const SESSION_LINES = "rph.session";

/** Where the store keeps each session's root, by its chat (`_` for none). */
const ROOTS = "durable/roots";

function rootKey(chat: string | undefined, session: string): string {
  return `${ROOTS}/${chatSegment(chat)}/${keySegment(session)}`;
}

/** The root session `root` of a session of `user`'s chat, as the port and the seats name it. */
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

/** The sessions' lines in their root sessions' databases, over the harness's seats and the host's port; `settings`, as the latest run read them. */
export function sessionDatabase(seats: Seats, port: DurablePort, store: StorePort, settings: () => SeatSettings): SessionDatabase {
  const known = new Set<string>();
  /** Whether the root's database is there: none is made by asking. */
  async function there(owner: SeatOwner): Promise<boolean> {
    return Bun.file(await rootPlace(port, owner)).exists();
  }
  async function onSeat<T>(scope: RunScope, root: string, make: boolean, work: (conversation: Conversation | undefined, context: Context) => Promise<T>): Promise<T> {
    const held = await seats.hold(ownerOf(scope.user, scope.chat, root), settings());
    try {
      return await work(await conversationOf(held.seat, scope.session, make), held.seat.own);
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
      // A read finds the session's conversation and makes none: a database that never kept its lines gives no pieces.
      return onSeat(scope, root, false, async (conversation, context) => {
        if (conversation === undefined) return [];
        const entries = await entriesOf(conversation, context);
        return entries.flatMap((entry): SessionPiece[] => {
          const data = entry.data;
          if (entry.kind !== SESSION_LINES || typeof data !== "object" || data === null || Array.isArray(data) || typeof data.lines !== "string") return [];
          const carried = carriedOf(data);
          return [{ lines: data.lines, ...(carried !== undefined ? { carried } : {}) }];
        });
      });
    },
    async append(scope, root, lines, carried?: CarriedFile) {
      const key = rootKey(scope.chat, scope.session);
      if (!known.has(key)) {
        await store.set(scope, key, root);
        known.add(key);
      }
      await onSeat(scope, root, true, async (conversation, context) => {
        await conversation?.submit({ type: "write", entry: { kind: SESSION_LINES, data: { lines, ...(carried !== undefined ? { carried: { ...carried } } : {}) } } }, context);
      });
    },
    async sessions(user, chat) {
      const prefix = `${ROOTS}/${chatSegment(chat)}/`;
      const out: string[] = [];
      for (const key of await store.list({ user }, prefix)) {
        const root = await store.get({ user }, key);
        if (typeof root === "string" && (await there(ownerOf(user, chat, root)))) out.push(idOfSegment(key.slice(prefix.length)));
      }
      return out;
    },
    async live(scope) {
      const root = (await store.get(scope, rootKey(scope.chat, scope.session))) ?? scope.session;
      return typeof root === "string" && seats.live(ownerOf(scope.user, scope.chat, root));
    },
  };
}

/** The conversation of a session's lines on its root's seat, made there where `make` and none was; none where a read finds none. */
async function conversationOf(seat: Seat, session: string, make: boolean): Promise<Conversation | undefined> {
  const key = `session:${session}`;
  const id = make ? await seat.conversation(key, seat.own) : await seat.find(key, seat.own);
  if (id === undefined) return undefined;
  const handle = await seat.harness.conversation(id, seat.own);
  if (handle === undefined) throw new Error(`The seat holds no conversation for session ${session}.`);
  return handle;
}
