// Host-facing resumable watches, paginated transcripts, task graph, live state, and durable run
// records (`Harness.watches`, task 4.95): wraps Pi Durable's `observeConversation`,
// `observeTaskGraph`, `Conversation.entries`, `docs["pi.live"]`, `TraceRecorder`, and `LiveHub`.
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, ConversationView, Cursor, EntryId, EntryQuery, EntryRecord, Observation, Observer, TaskGraph } from "@earendil-works/pi-durable";
import type {
  ConversationEntryRecord,
  ConversationLiveState,
  ConversationTarget,
  ConversationViewSnapshot,
  LiveItem,
  Log,
  RunScope,
  TaskGraphSnapshot,
  TraceReadOptions,
  TraceRecord,
  TraceWatchFilter,
  TranscriptPage,
  TranscriptQuery,
  WatchConversationOptions,
  WatchConversationTarget,
  WatchSeatTarget,
  WatchSubscription,
  WatchesApi,
} from "../contract";
import { StockReads } from "./stock-reads";
import { traceReads } from "../durable/trace-index";
import type { ReadHost } from "../durable/read-index";
import type { Seat } from "../durable/seat";
import type { SeatOwner, Seats } from "../durable/seats";
import type { TraceRecorder } from "../durable/trace";
import type { LiveHub } from "./live";

const DEFAULT_TRANSCRIPT_LIMIT = 50;
const KIND_SCAN_BATCH = 64;

function seatOwnerFromTarget(target: WatchSeatTarget): SeatOwner {
  if (target.chat !== undefined) return { user: target.user, chat: target.chat, session: target.session ?? "" };
  if (target.session !== undefined) return { user: target.user, session: target.session };
  throw new Error("A watch target must name either a chat or a session.");
}

function toEntryRecord(entry: EntryRecord): ConversationEntryRecord {
  return {
    id: entry.id as number,
    conversationId: entry.conversationId as number,
    kind: entry.kind,
    ...(entry.model !== undefined ? { model: entry.model as unknown as ConversationEntryRecord["model"] } : {}),
    ...(entry.data !== undefined ? { data: entry.data } : {}),
    ...(entry.head !== undefined ? { head: entry.head as number } : {}),
    ...(entry.edits !== undefined ? { edits: entry.edits as unknown as ConversationEntryRecord["edits"] } : {}),
    ...(entry.byTaskId !== undefined ? { byTaskId: entry.byTaskId as number } : {}),
  };
}

function toConversationView(view: ConversationView): ConversationViewSnapshot {
  return {
    conversation: {
      id: view.conversation.id as number,
      ...(view.conversation.parent !== undefined
        ? { parent: { conversationId: view.conversation.parent.conversationId as number, at: view.conversation.parent.at as number } }
        : {}),
      ...(view.conversation.owner !== undefined
        ? { owner: { conversationId: view.conversation.owner.conversationId as number, taskId: view.conversation.owner.taskId as number } }
        : {}),
    },
    entries: view.entries.map(toEntryRecord),
    ...(view.before !== undefined ? { before: view.before as number } : {}),
    docs: view.docs as unknown as ConversationViewSnapshot["docs"],
  };
}

function decodeCursor(cursor: string | undefined): { pi?: Cursor; bound?: number } | undefined {
  if (cursor === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    throw new RangeError("Invalid transcript cursor.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new RangeError("Invalid transcript cursor.");
  }
  const obj = parsed as Record<string, unknown>;
  const out: { pi?: Cursor; bound?: number } = {};
  if (obj["pi"] !== undefined) {
    if (typeof obj["pi"] !== "object" || obj["pi"] === null || Array.isArray(obj["pi"])) {
      throw new RangeError("Invalid transcript cursor.");
    }
    out.pi = obj["pi"] as Cursor;
  }
  if (obj["bound"] !== undefined) {
    if (typeof obj["bound"] !== "number" || !Number.isSafeInteger(obj["bound"])) {
      throw new RangeError("Invalid transcript cursor.");
    }
    out.bound = obj["bound"];
  }
  return out;
}

export interface HostWatchesDeps {
  reads?: ReadHost;
  stock?: StockReads;
  seats: Seats;
  trace: TraceRecorder;
  hub: LiveHub;
  log: Log;
}

/** Implements `Harness.watches` over Pi Durable views/graphs/entries and `TraceRecorder` + `LiveHub`. */
export class HostWatches implements WatchesApi {
  static storage = StockReads.create;
  readonly #protected: boolean;
  readonly #seats: Seats;
  readonly #trace: TraceRecorder;
  readonly #hub: LiveHub;
  readonly #log: Log;
  readonly #active = new Set<WatchSubscription>();
  #closed = false;

  readonly runHeads?: WatchesApi["runHeads"];
  readonly tracePage?: WatchesApi["tracePage"];
  readonly streamRange?: WatchesApi["streamRange"];

  constructor(deps: HostWatchesDeps) {
    this.#protected = !!deps.stock;
    if (deps.stock) Object.assign(this, deps.stock.watches());
    else if (deps.reads) Object.assign(this, traceReads(deps.reads));
    this.#seats = deps.seats;
    this.#trace = deps.trace;
    this.#hub = deps.hub;
    this.#log = deps.log;
  }

  /** Stops all active watch subscriptions before seats close during `Harness.close()`. */
  async close(): Promise<void> {
    this.#closed = true;
    const active = [...this.#active];
    this.#active.clear();
    await Promise.allSettled(active.map((sub) => sub.stop()));
  }

  async #resolveConversation(target: ConversationTarget): Promise<{ owner?: SeatOwner; conversation?: ConversationId }> {
    if ("conversation" in target) {
      return { owner: seatOwnerFromTarget(target), conversation: target.conversation as ConversationId };
    }
    return this.#trace.resolveConversation(target.user, target);
  }

  async watchConversation(
    target: WatchConversationTarget,
    listener: (view: ConversationViewSnapshot) => unknown,
    options?: WatchConversationOptions,
  ): Promise<WatchSubscription> {
    this.#ensureOpen();
    const { owner, conversation } = await this.#resolveConversation(target);
    if (owner === undefined || conversation === undefined) {
      throw new Error("Conversation could not be resolved for the given watch target.");
    }
    const window = options?.window ?? target.window;
    const piWindow =
      window === undefined
        ? undefined
        : {
            ...(window.from !== undefined ? { from: window.from as EntryId } : {}),
            ...(window.min !== undefined ? { min: window.min } : {}),
            ...(window.max !== undefined ? { max: window.max } : {}),
          };
    return this.#observeSeat<ConversationView, ConversationViewSnapshot>(
      owner,
      (seat, observer) =>
        seat.harness.observeConversation(conversation, observer, seat.own, piWindow).then((obs) => {
          if (obs === undefined) throw new Error(`Conversation ${conversation} does not exist`);
          return obs;
        }),
      (view) => toConversationView(view),
      listener,
    );
  }

  async watchLive(target: ConversationTarget, listener: (live: ConversationLiveState) => unknown): Promise<WatchSubscription> {
    this.#ensureOpen();
    const { owner, conversation } = await this.#resolveConversation(target);
    if (owner === undefined || conversation === undefined) {
      throw new Error("Conversation could not be resolved for the given live watch target.");
    }
    let lastRaw: unknown;
    let initialized = false;
    return this.#observeSeat<ConversationView, ConversationLiveState | undefined>(
      owner,
      (seat, observer) =>
        seat.harness.observeConversation(conversation, observer, seat.own, { min: 1, max: 1 }).then((obs) => {
          if (obs === undefined) throw new Error(`Conversation ${conversation} does not exist`);
          return obs;
        }),
      (view) => {
        const live = view.docs["pi.live"];
        if (initialized && live === lastRaw) return undefined;
        initialized = true;
        lastRaw = live;
        return (live ?? {}) as unknown as ConversationLiveState;
      },
      async (mapped) => {
        if (mapped !== undefined) await listener(mapped);
      },
    );
  }

  async transcript(target: ConversationTarget, query?: TranscriptQuery): Promise<TranscriptPage> {
    this.#ensureOpen();
    const { owner, conversation } = await this.#resolveConversation(target);
    if (owner === undefined || conversation === undefined) return { entries: [] };
    if (!(await this.#seats.stored(owner))) return { entries: [] };

    const limit = query?.limit ?? DEFAULT_TRANSCRIPT_LIMIT;
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError(`Transcript limit must be an integer >= 1, got ${limit}`);
    }
    const order = query?.order ?? "descending";
    const parsed = decodeCursor(query?.cursor);
    const kinds = query?.kinds !== undefined && query.kinds.length > 0 ? new Set(query.kinds) : undefined;

    const held = await this.#seats.hold(owner, this.#seats.latest, "step");
    try {
      const handle = await held.seat.harness.conversation(conversation, held.seat.own);
      if (handle === undefined) return { entries: [] };

      if (kinds === undefined) {
        const entryQuery: Omit<EntryQuery, "conversationId"> = {
          order,
          ...(query?.minEntryId !== undefined ? { minEntryId: query.minEntryId as EntryId } : {}),
          ...(query?.maxEntryId !== undefined ? { maxEntryId: query.maxEntryId as EntryId } : {}),
        };
        const page = await handle.entries(entryQuery, limit, parsed?.pi, held.seat.own);
        return {
          conversation: conversation as number,
          entries: page.items.map(toEntryRecord),
          ...(page.next !== undefined ? { next: JSON.stringify({ pi: page.next }) } : {}),
        };
      }

      // Filtered by entry kinds: scan forward until we gather `limit` matches and confirm whether another match follows.
      let minEntryId = query?.minEntryId;
      let maxEntryId = query?.maxEntryId;
      if (parsed?.bound !== undefined) {
        if (order === "ascending") minEntryId = minEntryId !== undefined ? Math.max(minEntryId, parsed.bound) : parsed.bound;
        else maxEntryId = maxEntryId !== undefined ? Math.min(maxEntryId, parsed.bound) : parsed.bound;
      }
      if (minEntryId !== undefined && maxEntryId !== undefined && minEntryId > maxEntryId) {
        return { conversation: conversation as number, entries: [] };
      }
      const entryQuery: Omit<EntryQuery, "conversationId"> = {
        order,
        ...(minEntryId !== undefined ? { minEntryId: minEntryId as EntryId } : {}),
        ...(maxEntryId !== undefined ? { maxEntryId: maxEntryId as EntryId } : {}),
      };
      const matched: ConversationEntryRecord[] = [];
      let hasMore = false;
      let cursor: Cursor | undefined;
      for (;;) {
        const page = await handle.entries(entryQuery, Math.max(limit, KIND_SCAN_BATCH), cursor, held.seat.own);
        for (const item of page.items) {
          if (!kinds.has(item.kind)) continue;
          if (matched.length < limit) {
            matched.push(toEntryRecord(item));
          } else {
            hasMore = true;
            break;
          }
        }
        if (hasMore || page.next === undefined) break;
        cursor = page.next;
      }
      let next: string | undefined;
      if (hasMore && matched.length > 0) {
        const lastId = matched[matched.length - 1]!.id;
        next = JSON.stringify({ bound: order === "ascending" ? lastId + 1 : lastId - 1 });
      }
      return {
        conversation: conversation as number,
        entries: matched,
        ...(next !== undefined ? { next } : {}),
      };
    } finally {
      held.release();
    }
  }

  async watchTaskGraph(target: WatchSeatTarget, listener: (graph: TaskGraphSnapshot) => unknown): Promise<WatchSubscription> {
    this.#ensureOpen();
    const owner = seatOwnerFromTarget(target);
    if (this.#seats.readOnly && !(await this.#seats.stored(owner))) {
      await this.#deliverSafe(listener, { tasks: {} });
      return this.#noopSubscription();
    }
    return this.#observeSeat<TaskGraph, TaskGraphSnapshot>(
      owner,
      (seat, observer) => seat.harness.observeTaskGraph(observer, seat.own),
      (graph) => graph as unknown as TaskGraphSnapshot,
      listener,
    );
  }

  runRecords(user: string, target: { chat?: string; session?: string; run: string }, options?: TraceReadOptions): Promise<TraceRecord[]> {
    if (this.#protected) return Promise.reject(new Error("forbidden"));
    return this.#trace.readRun(user, target, options);
  }

  turnRecords(scope: { user: string; chat: string; session?: string; turn: string }, options?: TraceReadOptions): Promise<TraceRecord[]> {
    if (this.#protected) return Promise.reject(new Error("forbidden"));
    return this.#trace.readTurn(scope, options);
  }

  async watchTrace(filter: TraceWatchFilter, listener: (item: LiveItem) => unknown): Promise<WatchSubscription> {
    this.#ensureOpen();
    let stopped = false;
    const liveSeen = new Map<string, number>();
    if (filter.after !== undefined) {
      for (const [run, seq] of Object.entries(filter.after)) liveSeen.set(run, seq);
    }
    const matchesScope = (scope: RunScope, run: string): boolean => {
      if (scope.user !== filter.user) return false;
      if (filter.chat !== undefined && scope.chat !== filter.chat) return false;
      if (filter.session !== undefined && scope.session !== filter.session) return false;
      if (filter.turn !== undefined && scope.turn !== filter.turn) return false;
      if (filter.run !== undefined && run !== filter.run) return false;
      return true;
    };

    let replayPromise: Promise<void> | undefined;
    let unsub: (() => void) | undefined;
    const sub: WatchSubscription = {
      stop: async () => {
        if (stopped) return;
        stopped = true;
        this.#active.delete(sub);
        unsub?.();
      },
      close: async () => {
        await sub.stop();
      },
    };
    this.#active.add(sub);

    // Register on LiveHub first, synchronously, before snapshotting pre-subscribe trace records.
    unsub = this.#hub.subscribe(
      {
        user: filter.user,
        ...(filter.chat !== undefined ? { chat: filter.chat } : {}),
        ...(filter.run !== undefined ? { run: filter.run } : {}),
      },
      async (item) => {
        if (replayPromise !== undefined) await replayPromise;
        if (stopped) return;
        if (item.type === "cut") {
          stopped = true;
          this.#active.delete(sub);
          await listener(item);
          return;
        }
        if (item.type === "event") {
          if (!matchesScope(item.record.scope, item.record.run)) return;
          const floor = liveSeen.get(item.record.run) ?? 0;
          if (item.record.seq <= floor) return;
          liveSeen.set(item.record.run, item.record.seq);
          await listener(item);
          return;
        }
        if (item.type === "delta") {
          if (!matchesScope(item.scope, item.delta.run)) return;
          await listener(item);
        }
      },
    );

    const { promise } = this.#trace.replayPoint(filter);
    let threw = false;
    replayPromise = promise.then(async (records) => {
      for (const record of records) {
        if (stopped) break;
        const floor = liveSeen.get(record.run) ?? 0;
        if (record.seq <= floor) continue;
        liveSeen.set(record.run, record.seq);
        try {
          await listener({ type: "event", record });
        } catch (error) {
          if (!threw) {
            threw = true;
            this.#log.warn("A trace watch listener threw during replay.", {
              user: filter.user,
              ...(filter.chat !== undefined ? { chat: filter.chat } : {}),
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    });
    await replayPromise;
    return sub;
  }

  async #observeSeat<Raw, Out>(
    owner: SeatOwner,
    attach: (seat: Seat, observer: Observer<Raw>) => Promise<Observation<Raw>>,
    map: (raw: Raw) => Out,
    listener: (value: Out) => unknown,
  ): Promise<WatchSubscription> {
    if (this.#seats.readOnly && !(await this.#seats.stored(owner))) {
      throw new Error("Cannot watch a database that does not exist on a read-only harness.");
    }
    const held = await this.#seats.hold(owner, this.#seats.latest, "step");
    let obs: Observation<Raw> | undefined;
    let stopped = false;
    let ready = false;
    let draining = false;
    const pending: Raw[] = [];
    let sub: WatchSubscription;

    const drain = async (): Promise<void> => {
      if (draining) return;
      draining = true;
      try {
        while (!stopped && pending.length > 0) {
          const raw = pending.shift()!;
          await this.#deliverSafe(listener, map(raw));
        }
      } finally {
        draining = false;
      }
    };

    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      pending.length = 0;
      this.#active.delete(sub);
      try {
        obs?.detach();
      } finally {
        held.release();
      }
    };

    sub = {
      stop,
      close: stop,
    };

    const observer: Observer<Raw> = {
      advance: (call, _ctx: Context) => {
        if (stopped || call.kind !== "value") return;
        pending.push(call.value);
        if (ready && !draining) void drain();
      },
      end: () => {
        void stop();
      },
    };

    try {
      obs = await attach(held.seat, observer);
    } catch (error) {
      held.release();
      throw error;
    }

    if (stopped || this.#closed) {
      obs.detach();
      held.release();
      return sub;
    }

    this.#active.add(sub);
    await this.#deliverSafe(listener, map(obs.value));
    ready = true;
    if (pending.length > 0) void drain();
    return sub;
  }

  async #deliverSafe<T>(listener: (value: T) => unknown, value: T): Promise<void> {
    try {
      await listener(value);
    } catch (error) {
      this.#log.warn("A watch listener threw.", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  #noopSubscription(): WatchSubscription {
    const sub: WatchSubscription = {
      stop: async () => undefined,
      close: async () => undefined,
    };
    return sub;
  }

  #ensureOpen(): void {
    if (this.#protected) throw new Error("forbidden");
    if (this.#closed) throw new Error("The harness is closed.");
  }
}
