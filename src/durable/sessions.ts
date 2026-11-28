// Where sessions keep their lines on a seat (build 2's design, §2: the session file): in their root
// session's database, beside the work of its agents. Each session's lines are a conversation of
// their own there, `session:<id>`, of data entries alone (`rph.session`), each a piece of lines in
// the order written, so the session's lines read back exactly as its file would hold them. The first
// piece of a session an earlier build began is that build's file whole, as it was read, with the
// file's path, size and hash beside it (`carried`); the file is never written. A session's root is
// kept in the host's store when its first piece is, so a session read later (a page, a search) is
// found in its root's database without a turn to say where.
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { RunScope, StorePort } from "../contract";
import type { CarriedFile, SessionDatabase } from "../sessions/book";
import type { SeatSettings, Seats } from "./seats";
import type { Conversation } from "@earendil-works/pi-durable";
import type { Seat } from "./seat";
import { entriesOf } from "./view";

/** A piece of a session's lines, as its database keeps it. */
export const SESSION_LINES = "rph.session";

/** Where the store keeps each session's root, by its chat (`_` for none). */
const ROOTS = "durable/roots";

function rootKey(chat: string | undefined, session: string): string {
  return `${ROOTS}/${chat ?? "_"}/${session}`;
}

/** The sessions' lines in their root sessions' databases, over the harness's seats; `settings`, as the latest run read them. */
export function sessionDatabase(seats: Seats, store: StorePort, settings: () => SeatSettings): SessionDatabase {
  const known = new Set<string>();
  async function onSeat<T>(scope: RunScope, root: string, work: (conversation: Conversation) => Promise<T>): Promise<T> {
    const held = await seats.hold({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: root }, settings());
    try {
      return await work(await conversationOf(held.seat, scope.session));
    } finally {
      held.release();
    }
  }
  return {
    async rootOf(scope) {
      const root = await store.get(scope, rootKey(scope.chat, scope.session));
      return typeof root === "string" ? root : undefined;
    },
    read: (scope, root) =>
      onSeat(scope, root, async (conversation) => {
        const entries = await entriesOf(conversation, BACKGROUND_CONTEXT);
        return entries.flatMap((entry) => {
          const data = entry.data;
          return entry.kind === SESSION_LINES && typeof data === "object" && data !== null && !Array.isArray(data) && typeof data.lines === "string" ? [data.lines] : [];
        });
      }),
    async append(scope, root, lines, carried?: CarriedFile) {
      const key = rootKey(scope.chat, scope.session);
      if (!known.has(key)) {
        await store.set(scope, key, root);
        known.add(key);
      }
      await onSeat(scope, root, async (conversation) => {
        await conversation.submit({ type: "write", entry: { kind: SESSION_LINES, data: { lines, ...(carried !== undefined ? { carried: { ...carried } } : {}) } } }, BACKGROUND_CONTEXT);
      });
    },
    async sessions(user, chat) {
      const prefix = `${ROOTS}/${chat ?? "_"}/`;
      return (await store.list({ user }, prefix)).map((key) => key.slice(prefix.length));
    },
    async live(scope) {
      const root = (await store.get(scope, rootKey(scope.chat, scope.session))) ?? scope.session;
      return typeof root === "string" && (await seats.live({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: root }));
    },
  };
}

/** The conversation of a session's lines on its root's seat. */
async function conversationOf(seat: Seat, session: string): Promise<Conversation> {
  const id = await seat.conversation(`session:${session}`);
  const handle = await seat.harness.conversation(id, BACKGROUND_CONTEXT);
  if (handle === undefined) throw new Error(`The seat holds no conversation for session ${session}.`);
  return handle;
}
