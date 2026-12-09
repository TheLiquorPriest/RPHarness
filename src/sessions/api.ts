// Sessions as the host and the pages reach them (Appendix A `SessionsApi`): opened and closed only
// when the host says so (§11: it ties them to its scenes), closing as the work of the turn that did
// it, or as the owner's own close and its undo; a branch begun from a turn of another session, a
// compaction asked for, and each session as it stands now. Every change is told as it happens, to
// the host's trace and the chat's live view (§13.1: RPH reports everything it does). Code never
// closes a session for its size, and nothing here is a step of a turn.
import type { CompactionView, CompactView, EarlierStore, ForgetView, FilesPort, JsonObject, Log, Scope, SeatUnkept, SessionsApi, SessionView, StandingView, StoreCopy, StretchView, TraceEvent } from "../contract";
import { joined } from "../agents/attachments";
import type { HookAnswer } from "../external/hooks";
import type { TemplatePart } from "../files/api";
import type { SessionBook, SessionFile } from "./book";
import { copyCache } from "./cache";
import { type CarriedResults, carriedFields, compactionAt, pathTurns, summaryStands } from "./carry";
import type { ClosedEntry, CompactedEntry, SessionEntry, SessionLog } from "./file";
import { pageOf, type SessionListing } from "./listing";

/** A change of a session, as its trace record tells it: one the host's word or a turn made, never a database not opened for a run. */
export type SessionChange = Omit<Exclude<Extract<TraceEvent, { kind: "session" }>, { change: "unkept" }>, "kind">;

/**
 * The closings that stand at the leaf, in the order of the file. A closing is judged by its turn,
 * wherever it sits in the file: one that names no turn (the host's own) holds; one made as the work
 * of a turn, or the owner's hung after one, holds while that turn is on the path, or, for a turn the
 * file never saw begin, until the host says it left; and none that the owner took back holds.
 */
function standing(log: SessionLog, onPath: ReadonlySet<string>): ClosedEntry[] {
  return log.entries.filter((entry): entry is ClosedEntry => entry.type === "closed" && log.reopened(entry.id) === undefined && (entry.turn === undefined || onPath.has(entry.turn) || (log.turn(entry.turn) === undefined && !log.left(entry.turn))));
}

/** The newest closing that stands at the session's leaf: none while it is open. */
export function closingOf(file: SessionFile): ClosedEntry | undefined {
  return standing(file.log, new Set(pathTurns(file.log, file.log.leaf).map((turn) => turn.entry.turn))).at(-1);
}

/** A session of a chat (`scope`) as it stands at its leaf: the newest closing that stands says who closed it, what and when. */
export function viewOf(file: SessionFile, scope: Scope, now: number): SessionView {
  const { log, header } = file;
  const turns = pathTurns(log, log.leaf);
  const closing = standing(log, new Set(turns.map((turn) => turn.entry.turn))).at(-1);
  const kind = header?.kind ?? "scene";
  return {
    id: scope.session,
    user: scope.user,
    chat: scope.chat,
    kind,
    ...(header?.parent !== undefined ? { parent: header.parent } : {}),
    ...(header?.agent !== undefined ? { agent: header.agent } : {}),
    ...(header?.key !== undefined ? { key: header.key } : {}),
    state: closing === undefined ? "open" : "closed",
    opened: log.opened?.at ?? header?.at ?? now,
    ...(closing?.turn !== undefined ? { closedBy: closing.turn } : {}),
    ...(closing?.by !== undefined ? { by: closing.by } : {}),
    ...(closing !== undefined ? { closedAt: closing.at, closedHow: closedHow(closing, kind) } : {}),
    ...(header?.from !== undefined ? { from: header.from } : {}),
    turns: turns.length,
    ...(log.asked !== undefined ? { compactAsked: true as const } : {}),
  };
}

/** What wrote a closing: the owner's own close; for a scene's session, the host at a turn or of none; for any other, the end of the run (a job's, for a job's session) it belonged to. */
function closedHow(closing: ClosedEntry, kind: SessionView["kind"]): NonNullable<SessionView["closedHow"]> {
  if (closing.by === "user") return "user";
  if (kind === "scene") return closing.turn === undefined ? "host" : "turn";
  return kind === "job" ? "job" : "run";
}

/** A listing names no session; places are asked for one only to learn the folder every session's folder is in (§5 `sessions/<session-id>/`). */
const ANY_SESSION = "any";

export interface SessionsDeps {
  files: FilesPort;
  log: Log;
  now(): number;
  /** How many of a session's newest turns a summary never stands for, as the user's settings for its chat say. */
  keepTurns(scope: Scope): Promise<number>;
  /** How many sessions a page of the list holds when it asks for no number (`sessions.page`), as the user's settings say. */
  pageSize(scope: Scope): Promise<number>;
  /** The carried part (§10.2 block 3's layout), as the files for the session's chat stand. */
  carriedPart(scope: Scope): Promise<TemplatePart | undefined>;
  /** How much of each call's answer a session carries into later turns, as the user's settings for its chat say (`sessions.carriedResultTokens`), counted at the ratio the lead `lead` counts at (its connection's), as its turn would; without a lead, at `tokens.charsPerToken`. */
  carriedResults(scope: Scope, lead: string | undefined): Promise<CarriedResults>;
  /** Each chat's index of its sessions, which a listing reads. */
  listing: SessionListing;
  /** The session closed: what the harness and the model layer keep of it beside its file is let go. */
  closed(scope: Scope): void;
  /** A change of the session, told to the host's trace and the chat's live view as a record of the host's word (S-1). */
  told(scope: Scope, change: SessionChange): void;
  /** His session-close hooks, with what the closing gives them (§5.4 "Hooks"). None: none runs. */
  closing?(scope: Scope, facts: JsonObject): Promise<HookAnswer>;
  /** A copy of a root session's database, through the harness's seats (build 2). None: the host gives no place for databases, and no session has one. */
  copyStore?(owner: Parameters<SessionsApi["copyStore"]>[0], to: string): Promise<StoreCopy>;
  /** Forgets a session in its chat's database, or plans it, through the harness's seats; compacts a chat's database. None: the host gives no place for databases. */
  forget?(scope: Scope, plan: boolean): Promise<ForgetView>;
  compactStore?(user: string, chat: string): Promise<CompactView>;
  /** The chat's earlier databases and what became of each, through the harness's seats. None: the host gives no place for databases. */
  earlier?(user: string, chat: string): Promise<EarlierStore[]>;
  /** The chat's standing sessions, from their records, and the stretches a turn holds. None: a chat has none. */
  standing?: { views(user: string, chat: string): Promise<StandingView[]>; stretches(user: string, chat: string, turn: string): Promise<StretchView[]> };
}

/** A compaction as the Sessions page shows it, from its entry. */
function compactionOf(log: SessionLog, onPath: ReadonlySet<string>, entry: CompactedEntry): CompactionView {
  const undone = log.undone(entry.id) !== undefined;
  return {
    id: entry.id,
    turn: entry.turn,
    summary: entry.summary,
    at: entry.at,
    of: entry.of ?? "turns",
    turns: [...(entry.turns ?? [])],
    ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
    ...(entry.before !== undefined ? { before: entry.before } : {}),
    ...(entry.after !== undefined ? { after: entry.after } : {}),
    stands: onPath.has(entry.id) && summaryStands(log, entry),
    ...(undone ? { undone: true as const } : {}),
  };
}

function compactionsOf(log: SessionLog): CompactionView[] {
  const onPath = new Set(log.path(log.leaf).map((entry) => entry.id));
  return log.entries.flatMap((entry) => (entry.type === "compacted" ? [compactionOf(log, onPath, entry)] : []));
}

export function sessionsApi(book: SessionBook, d: SessionsDeps): SessionsApi {
  const view = (file: SessionFile, scope: Scope): SessionView => viewOf(file, scope, d.now());
  const turnOf = (scope: Scope): { turn?: string } => (scope.turn !== undefined ? { turn: scope.turn } : {});
  // A session something works on now is live, so a prune leaves its file (build 2); one whose earlier build's database its chat's could not carry yet says why; read when asked, never kept in the index.
  const lived = async (seen: SessionView): Promise<SessionView> => {
    const scope = { user: seen.user, chat: seen.chat, session: seen.id };
    const [live, unkept] = await Promise.all([book.live(scope), book.unkept(scope)]);
    return { ...seen, ...(live ? { live: true as const } : {}), ...(unkept !== undefined ? { unkept } : {}) };
  };
  const livedPage = async (listed: { sessions: SessionView[]; next?: string }): Promise<{ sessions: SessionView[]; next?: string }> => ({ ...listed, sessions: await Promise.all(listed.sessions.map(lived)) });
  // An agent's run is off the path with the turn it was played in (a swipe, a delete), as that turn's session says; its file is kept.
  const placed = async (seen: SessionView): Promise<SessionView> => {
    const parent = seen.parent;
    if (parent === undefined || "owner" in parent || parent.session === undefined || parent.turn === undefined) return seen;
    const turn = parent.turn;
    const left = await book.with({ user: seen.user, chat: seen.chat, session: parent.session }, (file) => file.log.left(turn));
    return left ? { ...seen, offPath: true } : seen;
  };
  return {
    open: (scope, opening) =>
      book.with(scope, async (file) => {
        // Opened once: the summary it opened with stays the one it carries (§11), until the host says another (`opensWith`).
        if (file.log.opened !== undefined) return view(file, scope);
        file.add({ type: "opened", parent: file.log.leaf, ...(opening?.summary !== undefined && opening.summary !== "" ? { summary: opening.summary } : {}) });
        await file.settled();
        d.told(scope, { session: scope.session, change: "opened", ...turnOf(scope) });
        return view(file, scope);
      }),

    opensWith: (scope, summary) =>
      book.with(scope, async (file) => {
        // The host's newest word stands; the summary the session already opens with writes nothing.
        const now = file.log.opensWith?.summary ?? file.log.opened?.summary ?? "";
        if (summary !== now) file.add({ type: "opensWith", parent: file.log.leaf, summary });
        await file.settled();
        return view(file, scope);
      }),

    close: (scope, how) =>
      book.with(scope, async (file) => {
        if (view(file, scope).state === "closed") return view(file, scope);
        // The closing hangs at the end of the turn that did it, or for the owner's, the chat's newest
        // turn, so it leaves the path with that turn.
        const tip = scope.turn === undefined ? undefined : file.log.tip(scope.turn);
        const by = how?.by === "user" ? { by: "user" as const } : {};
        // His session-close hooks, with the session, its closing turn and its summary as it stands: a block keeps it open, its reason for whoever closed it.
        const summary = compactionsOf(file.log).filter((compaction) => compaction.stands).at(-1)?.summary ?? file.log.opensWith?.summary ?? file.log.opened?.summary;
        const hooked = await d.closing?.(scope, { session: scope.session, ...turnOf(scope), ...(summary !== undefined && summary !== "" ? { summary } : {}), ...(how?.by === "user" ? { by: "user" } : {}) });
        if (hooked?.blocked !== undefined) return { ...view(file, scope), held: hooked.blocked };
        file.add({ type: "closed", parent: tip ?? file.log.leaf, ...turnOf(scope), ...by });
        await file.settled();
        d.closed(scope);
        d.told(scope, { session: scope.session, change: "closed", ...turnOf(scope), ...by });
        return { ...view(file, scope), ...(hooked !== undefined && hooked.added.length > 0 ? { hooked: joined(hooked.added) } : {}) };
      }),

    reopen: (scope) =>
      book.with(scope, async (file) => {
        // His undo takes back his own closings that stand; a turn's stands until its turn leaves the path.
        const his = standing(file.log, new Set(pathTurns(file.log, file.log.leaf).map((turn) => turn.entry.turn))).filter((closing) => closing.by === "user");
        if (his.length === 0) return view(file, scope);
        for (const closing of his) file.add({ type: "reopened", parent: closing.id, closing: closing.id });
        await file.settled();
        if (closingOf(file) === undefined) d.told(scope, { session: scope.session, change: "reopened", by: "user" });
        return view(file, scope);
      }),

    fork: (from, to) =>
      book.with(from, (source) => {
        const tip = source.log.tip(from.turn);
        if (tip === undefined) throw new Error(`The session ${from.session} has no turn ${from.turn} to branch from.`);
        return book.with(to, async (target) => {
          if (target.header !== undefined || target.log.entries.length > 0) throw new Error(`The session ${to.session} has begun already; a branch begins a session of its own.`);
          // The path to that turn as it stands (an attempt shown again in place of another followed by what followed that one), each entry after the one before it there, and each turn marked with where it was played.
          const path = source.log.path(tip);
          const entries = path.map((entry): SessionEntry => {
            const played = entry.type === "turn" && entry.played === undefined ? { ...entry, played: { chat: from.chat, session: from.session } } : entry;
            const parent = source.log.parentOf(entry);
            return parent === entry.parent ? played : { ...played, parent };
          });
          // Then the host's word that put each turn before it off the path, before every summary written after it in the source file and after every one written before it: a summary stands in the branch as it stands there.
          for (const entry of path) {
            if (entry.type !== "turn" || entry.turn === from.turn) continue;
            const mark = source.log.leftBy(entry.turn);
            const last = path.findLast((step) => step.type !== "opened" && step.turn === entry.turn);
            if (mark === undefined || last === undefined) continue;
            const before = entries.findIndex((step) => step.type === "compacted" && source.log.place(step.id) > source.log.place(mark.id));
            entries.splice(before < 0 ? entries.length : before, 0, { ...mark, parent: last.id });
          }
          // And each lead's newest opening block, so the branch goes on with the front its session had (§10.2).
          for (const opening of source.log.openings()) entries.push({ ...opening, parent: tip });
          // And the owner's undo of each of his closings on the path, so a session he opened again is open in the branch.
          for (const entry of path) {
            const undo = entry.type === "closed" ? source.log.reopened(entry.id) : undefined;
            if (undo !== undefined) entries.push(undo);
          }
          // And the host's newest word on what the session opens with, so the branch opens with it too.
          const opens = source.log.opensWith;
          if (opens !== undefined) entries.push({ ...opens, parent: tip });
          target.copy(entries, { chat: from.chat, session: from.session, turn: from.turn });
          await target.settled();
          // And the session's cache folder, the host's files with RPH's: the branch's turns find it as it stood.
          const fromScope: Scope = { user: from.user, chat: from.chat, session: from.session };
          const toScope: Scope = { user: to.user, chat: to.chat, session: to.session };
          await copyCache(d.files, { scope: fromScope, places: await d.files.places(fromScope) }, { scope: toScope, places: await d.files.places(toScope) }, d.log);
          d.told(to, { session: to.session, change: "forked", from: from.session, turn: from.turn });
          return view(target, to);
        });
      }),

    compact: (scope) =>
      book.with(scope, async (file) => {
        // Marked when there is something to summarize: the session's next turn compacts at its start, where the lead can save what matters first.
        if (file.log.asked === undefined && compactionAt(file.log, file.log.leaf, undefined, await d.keepTurns(scope)) !== undefined) file.add({ type: "compact", parent: file.log.leaf });
        await file.settled();
        return view(file, scope);
      }),

    get: async (scope) => {
      // A session a forget took is nothing to read, even while what it took cannot yet be written out of its chat's database.
      if (book.gone(scope)) return undefined;
      let unkept: SeatUnkept | undefined;
      let seen: SessionView | undefined;
      try {
        seen = await book.with(scope, (file) => (file.header === undefined && file.log.entries.length === 0 ? undefined : view(file, scope)));
      } catch (error) {
        // A host that reads alone, beside a writer that holds the chat's database: the session is as the chat's index last saw it, and says it cannot be read here now.
        const held = error as { code?: unknown; path?: unknown };
        if (held.code !== "seat_held" || typeof held.path !== "string") throw error;
        unkept = { code: "seat_held", path: held.path };
      }
      if (seen !== undefined) return lived(await placed(seen));
      // Nothing of it can be read here, where an earlier build's database of it stands uncarried (or the host reads alone and has not been given it yet): it is as the chat's index last saw it, said so, never answered as none.
      unkept ??= scope.chat !== undefined ? await book.unkept(scope) : undefined;
      const indexed = unkept !== undefined && scope.chat !== undefined ? (await d.listing.all(scope.user, scope.chat))?.find((one) => one.id === scope.session) : undefined;
      return indexed !== undefined ? { ...indexed, unkept: unkept! } : undefined;
    },

    async list(user, chat, page) {
      const scope: Scope = { user, chat, session: ANY_SESSION };
      const limit = page?.limit ?? (await d.pageSize(scope));
      const indexed = await d.listing.all(user, chat);
      if (indexed !== undefined) return livedPage(pageOf(indexed, page?.after, limit));
      // No index yet (or the store lost it): made again from the files and the sessions a database keeps, once, and listed from it.
      const { files } = d;
      const folder = (await files.places(scope)).session.replace(/[^/]+\/$/, "");
      // Every session the chat has: a host's own cap on one find would cut the list short with no sign of it.
      const found = await files.find(scope, { by: "glob", pattern: "*/*.jsonl", limit: Number.MAX_SAFE_INTEGER, ...(folder !== "" ? { path: folder } : {}) });
      const onDisk = found.status === "refused" ? [] : found.hits.flatMap((hit) => {
        const [session, name] = hit.path.slice(folder.length).split("/");
        return hit.type === "file" && session !== undefined && name === `${session}.jsonl` ? [session] : [];
      });
      const ids = [...new Set([...onDisk, ...(await book.databaseSessions(user, chat))])];
      // One file at a time, each let go once its view is made: a chat's sessions are never in memory all at once.
      const made: { view: SessionView; left: string[] }[] = [];
      for (const session of ids) made.push(await book.with({ user, chat, session }, (file) => ({ view: view(file, { user, chat, session }), left: file.log.leftTurns() })));
      await d.listing.rebuild(user, chat, made);
      return livedPage(pageOf((await d.listing.all(user, chat)) ?? [], page?.after, limit));
    },

    carried: (scope, carry) =>
      book.with(scope, async (file) => {
        // Block 3 as the session's next turn would have it, after its newest turn on the path, counted at that turn's lead's ratio.
        const lead = file.log.path(file.log.leaf).flatMap((entry) => (entry.type === "turn" ? [entry.lead] : [])).at(-1);
        const [layout, results] = await Promise.all([d.carriedPart(scope), d.carriedResults(scope, lead)]);
        if (layout === undefined) return "";
        const record = layout.header["record"];
        const fields = await carriedFields({ carry, tree: file.log, from: file.log.leaf, scope, files: d.files, log: d.log, results, ...(typeof record === "string" ? { record } : {}) });
        return fields === undefined ? "" : layout.render(fields).text.trimEnd();
      }),

    compactions: (scope) => book.with(scope, (file) => compactionsOf(file.log)),

    uncompact: (scope, id) =>
      book.with(scope, async (file) => {
        // His undo: the summary no longer stands; the file keeps both.
        const entry = file.log.get(id);
        if (entry?.type === "compacted" && file.log.undone(id) === undefined) {
          file.add({ type: "uncompacted", parent: file.log.leaf, compacted: id });
          await file.settled();
        }
        return compactionsOf(file.log);
      }),

    copyStore: async (owner, to) => (d.copyStore !== undefined ? d.copyStore(owner, to) : { copied: false, reason: "none" }),
    standing: async (user, chat) => (await d.standing?.views(user, chat)) ?? [],
    earlier: async (user, chat) => (await d.earlier?.(user, chat)) ?? [],
    forget: async (scope, how) => (d.forget !== undefined ? d.forget(scope, how?.plan === true) : { session: scope.session, refused: "none", earlier: [] }),
    compactStore: async (user, chat) => (d.compactStore !== undefined ? d.compactStore(user, chat) : { refused: "none" }),
    stretches: async (user, chat, turn) => (await d.standing?.stretches(user, chat, turn)) ?? [],
  };
}
