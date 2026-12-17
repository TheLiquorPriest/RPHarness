// Sessions as the host and the pages reach them (Appendix A `SessionsApi`, task 4.90): opened and
// closed only when the host says so (§11: it ties them to its scenes), closing as the work of the
// turn that did it, or as the owner's own close and its undo; a branch begun from a turn of another
// session (a Pi fork with zero entry copying inside one chat DB), a compaction asked for, sub-turn
// begin points (`beginAt`, `releasePoint`), and each session as it stands now from Pi's record and
// any earlier build's `.jsonl` / `rph.session` files alike.
import type {
  BeginAtResult,
  CompactionView,
  CompactView,
  EarlierStore,
  ForgetView,
  FilesPort,
  JsonObject,
  Log,
  Scope,
  SeatUnkept,
  SessionBeginPoint,
  SessionsApi,
  SessionView,
  StandingHandoffResult,
  StandingLetGoResult,
  StandingView,
  StandingWindowView,
  StoreCopy,
  StretchView,
  TraceEvent,
  TurnReleasePoint,
} from "../contract";
import { joined } from "../agents/attachments";
import type { HookAnswer } from "../external/hooks";
import type { TemplatePart } from "../files/api";
import {
  type PiSessionStore,
  sessionCompactionsOf,
  sessionViewOf,
  standingClosingOf,
} from "../durable/session-record";
import { copyCache } from "./cache";
import { type CarriedResults, carriedFields, compactionAt } from "./carry";
import { pageOf, type SessionListing } from "./listing";

/** A change of a session, as its trace record tells it: one the host's word or a turn made, never a database not opened for a run. */
export type SessionChange = Omit<Exclude<Extract<TraceEvent, { kind: "session" }>, { change: "unkept" }>, "kind">;

/** A listing names no session; places are asked for one only to learn the folder every session's folder is in (§5 `sessions/<session-id>/`). */
const ANY_SESSION = "any";

export interface SessionsDeps {
  files: FilesPort;
  log: Log;
  now(): number;
  keepTurns(scope: Scope): Promise<number>;
  pageSize(scope: Scope): Promise<number>;
  carriedPart(scope: Scope): Promise<TemplatePart | undefined>;
  carriedResults(scope: Scope, lead: string | undefined): Promise<CarriedResults>;
  listing: SessionListing;
  closed(scope: Scope): void;
  told(scope: Scope, change: SessionChange): void;
  closing?(scope: Scope, facts: JsonObject): Promise<HookAnswer>;
  copyStore?(owner: Parameters<SessionsApi["copyStore"]>[0], to: string): Promise<StoreCopy>;
  forget?(scope: Scope, plan: boolean): Promise<ForgetView>;
  compactStore?(user: string, chat: string): Promise<CompactView>;
  earlier?(user: string, chat: string): Promise<EarlierStore[]>;
  standingDeletion?: Required<Pick<SessionsApi, "incarnation" | "forgetStanding">>;
  summaries?: Pick<SessionsApi, "standingPage" | "standingSummary">;
  standing?: {
    views(user: string, chat: string): Promise<StandingView[]>;
    stretches(user: string, chat: string, turn: string): Promise<StretchView[]>;
    beginStandingAt?(scope: Scope & { turn: string }, key: string, point: SessionBeginPoint, release?: TurnReleasePoint): Promise<BeginAtResult>;
    sceneClosed?(user: string, chat: string, scene: string, turn?: string): Promise<void>;
    holding?(user: string, chat: string, key: string): Promise<StandingWindowView>;
    letGoWindow?(user: string, chat: string, key: string, items: readonly { name: string; note?: string }[], actor: { owner: true } | { by: string }, why?: string): Promise<StandingLetGoResult>;
    handoffWindow?(user: string, chat: string, key: string, handoff: { note: string; keep?: readonly string[] }, actor: { owner: true } | { by: string }, why?: string): Promise<StandingHandoffResult>;
  };
  /** Resolves the host's scene id for `scope` (`ChatPort.scene`), falling back to `scope.session`. */
  sceneOf?(scope: Scope): Promise<string>;
}

export function sessionsApi(store: PiSessionStore, d: SessionsDeps): SessionsApi {
  // Source order is not opening order. Never advertise a partial rebuild
  // as a complete catalog or guess a boundary by sorting just the first slice.
  async function* candidates(scope: Scope, limit: number) {
    const folder = (await d.files.places(scope)).session.replace(/[^/]+\/$/, "");
    let after: string | undefined;
    for (;;) {
      const found = await d.files.find(scope, { by: "list", depth: 1, limit, after, ...(folder && { path: folder }) });
      if (found.status !== "found" || found.stopped?.time) throw new Error("Could not list the session folders.");
      const last = found.hits.at(-1);
      const next = last && last.path + (last.type === "folder" ? "/" : "");
      if (next && next === after) throw new Error("The session listing did not advance.");
      if (found.hits.length) yield found.hits.flatMap(hit => hit.type === "folder" ? [hit.path.slice(folder.length)] : []);
      if (!found.stopped?.limit || !next) break;
      after = next;
    }
    yield* store.candidatePages(scope.user, scope.chat, limit);
  }
  type Repair = { seen: Set<string>; made: { view: SessionView; left: string[] }[]; step?: Promise<boolean>; cursor?: string; after?: string;
    source: AsyncGenerator<string[]>; batch?: string[] };
  const repairs = new Map<string, Repair>();
  const rebuild = async (scope: Scope, limit: number, repair: Repair) => {
    const { user, chat } = scope;
    let left = limit;
    while (left > 0) {
      repair.batch ??= (await repair.source.next()).value;
      if (!repair.batch) {
        await d.listing.rebuild(user, chat, repair.made.filter(item => !store.gone({ user, chat, session: item.view.id })));
        return true;
      }
      const batch = repair.batch;
      for (const session of batch.slice(0, left)) {
        if (repair.seen.has(session)) continue;
        const at = { user, chat, session };
        const loaded = await store.read(at);
        if (loaded.exists) repair.made.push({ view: sessionViewOf(loaded.log, loaded.header, at, d.now()), left: loaded.log.leftTurns() });
        repair.seen.add(session);
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      repair.batch = batch.length > left ? batch.slice(left) : undefined;
      left -= Math.max(1, batch.length);
    }
    repair.cursor = crypto.randomUUID();
    return false;
  };
  const turnOf = (scope: Scope): { turn?: string } => (scope.turn !== undefined ? { turn: scope.turn } : {});
  const lived = async (seen: SessionView): Promise<SessionView> => {
    const scope = { user: seen.user, chat: seen.chat, session: seen.id };
    const [live, unkept] = await Promise.all([store.live(scope), store.unkept(scope)]);
    return { ...seen, ...(live ? { live: true as const } : {}), ...(unkept !== undefined ? { unkept } : {}) };
  };
  const livedPage = async (listed: { sessions: SessionView[]; next?: string }): Promise<{ sessions: SessionView[]; next?: string }> => ({
    ...listed,
    sessions: await Promise.all(listed.sessions.map(lived)),
  });
  const placed = async (seen: SessionView): Promise<SessionView> => {
    const parent = seen.parent;
    if (parent === undefined || "owner" in parent || parent.session === undefined || parent.turn === undefined) return seen;
    const loaded = await store.read({ user: seen.user, chat: seen.chat, session: parent.session });
    return loaded.log.left(parent.turn) ? { ...seen, offPath: true } : seen;
  };

  return {
    async open(scope, opening) {
      const { view, openedNow } = await store.openSession(scope, opening);
      if (openedNow) d.told(scope, { session: scope.session, change: "opened", ...turnOf(scope) });
      return view;
    },

    opensWith: (scope, summary) => store.setOpensWith(scope, summary),

    async close(scope, how) {
      const before = await store.read(scope);
      const currentView = sessionViewOf(before.log, before.header, scope, d.now());
      if (currentView.state === "closed") return currentView;
      const by = how?.by === "user" ? { by: "user" as const } : {};
      const summary = sessionCompactionsOf(before.log).filter((c) => c.stands).at(-1)?.summary ?? before.log.opensWith?.summary ?? before.log.opened?.summary;
      const hooked = await d.closing?.(scope, {
        session: scope.session,
        ...turnOf(scope),
        ...(summary !== undefined && summary !== "" ? { summary } : {}),
        ...(how?.by === "user" ? { by: "user" } : {}),
      });
      if (hooked?.blocked !== undefined) return { ...currentView, held: hooked.blocked };
      const view = await store.closeSession(scope, { ...by, ...turnOf(scope) });
      d.closed(scope);
      d.told(scope, { session: scope.session, change: "closed", ...turnOf(scope), ...by });
      if (scope.chat !== undefined && d.standing?.sceneClosed !== undefined) {
        const scene = d.sceneOf !== undefined ? await d.sceneOf(scope) : scope.session;
        const turn = scope.turn !== undefined && scope.turn !== "" ? scope.turn : undefined;
        if (scene !== "") await d.standing.sceneClosed(scope.user, scope.chat, scene, turn);
      }
      return { ...view, ...(hooked !== undefined && hooked.added.length > 0 ? { hooked: joined(hooked.added) } : {}) };
    },

    async reopen(scope) {
      const { view, reopened } = await store.reopenSession(scope);
      if (reopened) d.told(scope, { session: scope.session, change: "reopened", by: "user" });
      return view;
    },

    async fork(from, to) {
      const { view } = await store.forkSession(from, to);
      const fromScope: Scope = { user: from.user, chat: from.chat, session: from.session };
      const toScope: Scope = { user: to.user, chat: to.chat, session: to.session };
      await copyCache(d.files, { scope: fromScope, places: await d.files.places(fromScope) }, { scope: toScope, places: await d.files.places(toScope) }, d.log);
      d.told(to, { session: to.session, change: "forked", from: from.session, turn: from.turn });
      return view;
    },

    async compact(scope) {
      const before = await store.read(scope);
      if (before.log.asked === undefined && compactionAt(before.log, before.log.leaf, undefined, await d.keepTurns(scope)) !== undefined) {
        return store.askCompact(scope);
      }
      return sessionViewOf(before.log, before.header, scope, d.now());
    },

    async get(scope) {
      if (store.gone(scope)) return undefined;
      let unkept: SeatUnkept | undefined;
      let seen: SessionView | undefined;
      try {
        const loaded = await store.read(scope);
        if (loaded.exists) seen = sessionViewOf(loaded.log, loaded.header, scope, d.now());
      } catch (error) {
        const held = error as { code?: unknown; path?: unknown };
        if (held.code !== "seat_held" || typeof held.path !== "string") throw error;
        unkept = { code: "seat_held", path: held.path };
      }
      if (seen !== undefined) return lived(await placed(seen));
      unkept ??= scope.chat !== undefined ? await store.unkept(scope) : undefined;
      const indexed = unkept !== undefined && scope.chat !== undefined ? (await d.listing.all(scope.user, scope.chat))?.find((one) => one.id === scope.session) : undefined;
      return indexed !== undefined ? { ...indexed, unkept: unkept! } : undefined;
    },

    async list(user, chat, page) {
      const scope: Scope = { user, chat, session: ANY_SESSION };
      const limit = page?.limit ?? (await d.pageSize(scope));
      const key = JSON.stringify([user, chat]);
      let repair = repairs.get(key);
      if (!repair) {
        const indexed = await d.listing.all(user, chat);
        if (indexed !== undefined) return livedPage(pageOf(indexed, page?.after, limit));
        repair = repairs.get(key) ?? { seen: new Set(), made: [], source: candidates(scope, Math.max(1, limit)), after: page?.after };
        repairs.set(key, repair);
      }
      repair.step ??= rebuild(scope, Math.max(1, limit), repair).catch(error => {
        repairs.delete(key);
        throw error;
      }).finally(() => { delete repair.step; });
      if (!await repair.step) return { sessions: [], next: repair.cursor };
      repairs.delete(key);
      const after = page?.after === repair.cursor ? repair.after : page?.after;
      return livedPage(pageOf((await d.listing.all(user, chat)) ?? [], after, limit));
    },

    async carried(scope, carry) {
      const loaded = await store.read(scope);
      const lead = loaded.log.path(loaded.log.leaf).flatMap((entry) => (entry.type === "turn" ? [entry.lead] : [])).at(-1);
      const [layout, results] = await Promise.all([d.carriedPart(scope), d.carriedResults(scope, lead)]);
      if (layout === undefined) return "";
      const record = layout.header["record"];
      const fields = await carriedFields({
        carry,
        tree: loaded.log,
        from: loaded.log.leaf,
        scope,
        files: d.files,
        log: d.log,
        results,
        ...(typeof record === "string" ? { record } : {}),
      });
      return fields === undefined ? "" : layout.render(fields).text.trimEnd();
    },

    async compactions(scope) {
      const loaded = await store.read(scope);
      return sessionCompactionsOf(loaded.log);
    },

    uncompact: (scope, id) => store.undoCompaction(scope, id),

    copyStore: async (owner, to) => (d.copyStore !== undefined ? d.copyStore(owner, to) : { copied: false, reason: "none" }),
    ...(d.standingDeletion ? {
      incarnation: d.standingDeletion.incarnation,
      forgetStanding: d.standingDeletion.forgetStanding,
    } : {}),
    standing: async (user, chat) => (await d.standing?.views(user, chat)) ?? [],
    standingPage: async (user, chat, request) => {
      request?.signal?.throwIfAborted();
      return d.summaries?.standingPage(user, chat, request) ?? { items: [], gaps: 0, unavailable: "absent" };
    },
    standingSummary: async (user, chat, key, signal) => {
      signal?.throwIfAborted();
      if (typeof key !== "string" || !key) return undefined;
      return d.summaries?.standingSummary(user, chat, key, signal);
    },
    earlier: async (user, chat) => (await d.earlier?.(user, chat)) ?? [],
    forget: async (scope, how) => (d.forget !== undefined ? d.forget(scope, how?.plan === true) : { session: scope.session, refused: "none", earlier: [] }),
    compactStore: async (user, chat) => (d.compactStore !== undefined ? d.compactStore(user, chat) : { refused: "none" }),
    stretches: async (user, chat, turn) => (await d.standing?.stretches(user, chat, turn)) ?? [],

    async beginAt(scope, target, point) {
      if ("lead" in target) return store.beginLeadAt(scope, point);
      const release = await store.releasePoint({ ...scope, turn: point.turn });
      if (d.standing?.beginStandingAt === undefined) return { target: target.standing, applied: false, cutWords: 0 };
      return d.standing.beginStandingAt(scope, target.standing, point, release);
    },

    releasePoint: (scope) => store.releasePoint(scope),

    async sceneClosed(scope, scene) {
      if (scope.chat === undefined || d.standing?.sceneClosed === undefined) return;
      const resolved = scene ?? (d.sceneOf !== undefined ? await d.sceneOf(scope) : scope.session);
      const turn = scope.turn !== undefined && scope.turn !== "" ? scope.turn : undefined;
      if (resolved !== "") await d.standing.sceneClosed(scope.user, scope.chat, resolved, turn);
    },

    holding: async (user, chat, key) => (await d.standing?.holding?.(user, chat, key)) ?? { key, tokens: 0, count: 0, atWork: false, items: [] },

    letGo: async (user, chat, key, items, options) =>
      (await d.standing?.letGoWindow?.(user, chat, key, items, { owner: true }, options?.why)) ?? { ok: false, why: "not_held", name: items[0]?.name ?? "" },

    handoff: async (user, chat, key, handoff) =>
      (await d.standing?.handoffWindow?.(user, chat, key, { note: handoff.note, ...(handoff.keep !== undefined ? { keep: handoff.keep } : {}) }, { owner: true }, handoff.why)) ?? { ok: false, why: "not_held", name: handoff.keep?.[0] ?? "" },
  };
}

export { standingClosingOf };
