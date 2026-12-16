// §5.resiliency, §5.3. Pi Durable's session document index gives us current
// membership and immutable identities. DocumentRecord omits the last revision,
// and Storage.document materializes the value (all stretch ids or inbox bodies).
// Seek only the stamps on the same Chord connection as Pi, in one bounded batch.
import { randomBytes } from "node:crypto";
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { InboxDoc, LiveDoc, type Cursor, type DocumentRecord } from "@earendil-works/pi-durable";
import type { SessionsApi, StandingPage, Unavailable } from "../contract";
import type { LiveHub } from "../harness/live";
import type { Standing } from "../standing/standing";
import { standingIncarnation } from "./forget-standing";
import { useStanding } from "./forget-intent";
import { digest, seal, unpack } from "./read-index";
import { KEYS } from "./seat";
import type { Seats } from "./seats";
import { INDEX, standingSession } from "./standing";

type Stamp = {
  id: number;
  revision: number;
  binding: number | null;
  bound: number | null;
  conversation: number | null;
  inbox: number | null;
  live: number | null;
  entry: number | null;
  submission: number | null;
};

export function standingMetadata(db?: NodeSqliteDatabase) {
  return {
    async high() {
      const row = await db?.get<{ id: number }>(`SELECT id FROM documents
        WHERE scope_kind = 'session' AND owner_id = 0 AND kind = ? ORDER BY id DESC LIMIT 1`, INDEX.definition.kind);
      return row?.id ?? 0;
    },

    async stamps(records: readonly DocumentRecord[]) {
      if (!db || !records.length) return new Map<number, Stamp>();
      // rph.key is a single checkpointed {id}. Even an older, empty INDEX
      // without a conversation is valid. A broken binding is not an empty one.
      const rows = await db.all<Stamp>(`WITH selected AS MATERIALIZED (
        SELECT d.id, (SELECT CASE WHEN version = ? THEN seq END FROM document_revisions
          WHERE document_id = d.id ORDER BY seq DESC LIMIT 1) AS revision,
          (SELECT id FROM documents WHERE kind = ? AND scope_kind = 'session' AND owner_id = 0
            AND family = 1 AND key_value = 'standing:' || d.key_value AND retired_at IS NULL
            ORDER BY created_at DESC LIMIT 1) AS binding
        FROM json_each(?) AS requested CROSS JOIN documents d ON d.id = json_extract(requested.value, '$[0]')
        WHERE d.key_value = json_extract(requested.value, '$[1]') AND d.created_at = json_extract(requested.value, '$[2]')
          AND d.retired_at IS NULL AND d.kind = ? AND d.scope_kind = 'session' AND d.family = 1
      ), heads AS MATERIALIZED (
        SELECT *, (SELECT seq FROM document_revisions WHERE document_id = binding ORDER BY seq DESC LIMIT 1) AS bound,
          (SELECT CASE WHEN kind = 'base' AND version = ? THEN json_extract(content, '$.id') END
            FROM document_revisions WHERE document_id = binding ORDER BY seq DESC LIMIT 1) AS conversation
        FROM selected
      )
      SELECT *,
        (SELECT seq FROM document_revisions WHERE document_id = (SELECT id FROM documents
          WHERE kind = ? AND scope_kind = 'conversation' AND owner_id = heads.conversation
            AND family = 0 AND key_value = '' AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1)
          ORDER BY seq DESC LIMIT 1) AS inbox,
        (SELECT seq FROM document_revisions WHERE document_id = (SELECT id FROM documents
          WHERE kind = ? AND scope_kind = 'conversation' AND owner_id = heads.conversation
            AND family = 0 AND key_value = '' AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1)
          ORDER BY seq DESC LIMIT 1) AS live,
        (SELECT id FROM entries WHERE conversation_id = heads.conversation ORDER BY id DESC LIMIT 1) AS entry,
        (SELECT id FROM submissions WHERE conversation_id = heads.conversation ORDER BY id DESC LIMIT 1) AS submission
      FROM heads WHERE binding IS NULL OR EXISTS (SELECT 1 FROM conversations WHERE id = heads.conversation)`,
        INDEX.definition.version, KEYS.definition.kind, JSON.stringify(records.map(r => [r.id, r.key, r.createdAt])),
        INDEX.definition.kind, KEYS.definition.version, InboxDoc.definition.kind, LiveDoc.definition.kind);
      return new Map(rows.map(row => [row.id, row]));
    },
  };
}

type Continuation = { high: number; cursor: Cursor };
const empty = (unavailable?: Unavailable): StandingPage => ({ items: [], gaps: 0, ...(unavailable && { unavailable }) });

/** One held chat file for the entire observation. A continuation pins membership's
 * upper bound, never the state of a returned control. Re-read by key at the press. */
export function standingSummaries(seats: Seats, standing: Standing, hub: LiveHub, closing: AbortSignal,
  pageSize: (user: string, chat: string) => Promise<number>): Pick<SessionsApi, "standingPage" | "standingSummary"> {
  const active = withAbortSignal(closing, BACKGROUND_CONTEXT);
  const host = { signingKey: randomBytes(32) };
  const lifetime = crypto.randomUUID();

  async function read(user: string, chat: string, limit: number, signal?: AbortSignal, cursor?: string, key?: string,
    budget = Number.MAX_SAFE_INTEGER): Promise<StandingPage> {
    signal?.throwIfAborted();
    if (!chat || !user || !Number.isSafeInteger(limit) || limit < 1 || limit >= Number.MAX_SAFE_INTEGER ||
        !Number.isSafeInteger(budget) || budget < 1 || key === "") return empty("unavailable");
    const context = signal ? withAbortSignal(signal, active) : active;
    const names = key === undefined ? [] : [key];
    const observe = async () => {
      const opening = await seats.holdStandingRead({ user, chat, session: "" }, context.abortSignal);
      if (!opening) return empty(cursor !== undefined ? "stale" : "absent");
      const { held, current, source, writer } = opening;
      const waiting = writer ? withAbortSignal(writer, context) : context;
      const { seat } = held;
      try {
        signal?.throwIfAborted();
        return await useStanding(seat, names, async () => {
          signal?.throwIfAborted();
          const query = digest([user, chat, source]);
          const pi = withAbortSignal(waiting.abortSignal!, seat.own);
          const reader = seat.standingReader;
          let records: readonly DocumentRecord[];
          const result = empty();
          if (key !== undefined) {
            const found = await reader.summary(pi, key);
            if (!found || found.key !== key) return result;
            records = [found];
          } else {
            const cut = cursor !== undefined && cursor.length <= 1024 ? unpack<Continuation>(host, query, cursor) : undefined;
            if (cursor !== undefined && !cut) return empty("stale");
            const high = cut?.high ?? await seat.standingMetadata.high();
            signal?.throwIfAborted();
            // The host budgets item bytes. Reserve the longest state and both
            // hex digests before reading holds. A single oversize row is a gap.
            const hex = digest(null);
            const width = (key: string) => Buffer.byteLength(JSON.stringify({
              key, session: standingSession(key), state: "listening", incarnation: hex, rev: hex,
            })) + 1;
            const rows = Math.max(1, Math.min(limit, Math.floor(budget / width(""))));
            let page = await reader.summaries(pi, rows, cut?.cursor);
            let left = budget - 1;
            const end = page.items.findIndex(r => (left -= width(typeof r.key === "string" ? r.key : "")) < 0);
            if (end >= 0 && page.items.length > 1) {
              // Only Pi manufactures cursors. Seek once to the shorter prefix
              // when a variable-width key would push the page over budget.
              signal?.throwIfAborted();
              const length = Math.max(1, end);
              const prefix = await reader.summaries(pi, length, cut?.cursor);
              if (prefix.items.at(-1)?.id !== page.items[length - 1]?.id) return empty("stale");
              page = prefix;
            }
            records = page.items.filter(record => record.id <= high);
            if (page.next && records.length === page.items.length && records.at(-1)!.id < high)
              result.next = seal(host, query, { high, cursor: page.next });
          }
          signal?.throwIfAborted();
          const candidates = records.filter(r => typeof r.key === "string" && r.key && r.scope?.kind === "session" && r.kind === INDEX.definition.kind &&
            r.retiredAt === undefined && Number.isSafeInteger(r.id) && Number.isSafeInteger(r.createdAt) &&
            !seats.standingAdmissions?.blocked(user, chat, r.key));
          waiting.abortSignal?.throwIfAborted();
          const holds = await awaitWithContext(Promise.allSettled(candidates.map(r => hub.savedSessionHold(user, chat, r.key!))), waiting);
          signal?.throwIfAborted();
          const stamps = await seat.standingMetadata.stamps(candidates);
          waiting.abortSignal?.throwIfAborted();
          if (!current() || seat.closing) return empty("stale");
          let bytes = 1;
          for (const [i, record] of candidates.entries()) {
            const saved = holds[i]!;
            const stamp = stamps.get(record.id);
            if (saved.status !== "fulfilled" || !stamp?.revision ||
                (stamp.binding !== null && (!Number.isSafeInteger(stamp.conversation) || !stamp.conversation))) continue;
            const key = record.key!;
            const session = standingSession(key);
            const incarnation = standingIncarnation(user, chat, record);
            const hold = hub.sessionRevision(user, chat, key, saved.value);
            const state = standing.controlState(user, chat, key);
            const rev = digest([lifetime, source, incarnation, stamp, state, hold]);
            const item = { key, session, state, incarnation, rev };
            const size = Buffer.byteLength(JSON.stringify(item)) + 1;
            if (bytes + size > budget) continue;
            bytes += size;
            result.items.push(item);
          }
          result.gaps = records.length - result.items.length;
          return result;
        });
      } finally { await held.letGo(); }
    };
    try {
      const guard = seats.standingAdmissions;
      const page = await awaitWithContext(guard ? guard.use(user, chat, names, observe) : observe(), context);
      signal?.throwIfAborted();
      return page;
    } catch {
      signal?.throwIfAborted();
      return empty("unavailable");
    }
  }

  return {
    async standingPage(user, chat, { limit, bytes, signal, cursor } = {}) {
      const context = signal ? withAbortSignal(signal, active) : active;
      limit ??= await awaitWithContext(pageSize(user, chat), context);
      return read(user, chat, limit, signal, cursor, undefined, bytes);
    },
    standingSummary: async (user, chat, key, signal) => (await read(user, chat, 1, signal, undefined, key)).items[0],
  };
}
