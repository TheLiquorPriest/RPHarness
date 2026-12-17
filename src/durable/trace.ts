// Durable per-seat trace records and run->agent->conversation index (task 4.95): records every
// `TraceRecord` emitted during runs in Pi Durable (`rph.trace-run` and `rph.trace-turn` session
// documents) so `WatchesApi.runRecords`, `WatchesApi.turnRecords`, `WatchesApi.transcript`, and
// `WatchesApi.watchTrace` work across restarts, in `readOnly` viewer processes, and on in-memory
// seats without reading `trace.jsonl` or `transcripts/*.jsonl`.
import { type Context } from "@earendil-works/chord/context";
import { defineDocFamily, type ConversationId, type JsonObject } from "@earendil-works/pi-durable";
import type { AgentRef, JsonValue, Log, RunScope, StorePort, TraceRecord, TraceWatchFilter } from "../contract";
import { isRecord } from "../contract/json";
import type { StreamPiece, TrustedRunScope } from "../contract";
import { capacity, charge, key, type ReadLimits } from "./read-index";
import { appendStream, appendTraces, matches, type TraceInput } from "./trace-index";
import type { Seat } from "./seat";
import type { SeatOwner, Seats } from "./seats";

/** Number of trace records per immutable append-only `TRACE_CHUNK` page. */
export const TRACE_CHUNK_SIZE = 128;

/** Coalescing window (ms) for background trace commits; explicit `flush()`/`read*()` drains immediately. */
const FLUSH_DEBOUNCE_MS = 20;
/** Flush immediately once this many items accumulate in a seat's pending queue. */
const FLUSH_IMMEDIATE_COUNT = 64;

/** Sequence range and count metadata for one `TRACE_CHUNK` page stored in `TRACE_RUN`. */
export interface TraceChunkMeta {
  minSeq: number;
  maxSeq: number;
  count: number;
}

/** Stored trace document for a single run (`rph.trace-run`, keyed by `run`). */
export interface StoredRunTrace {
  v: 1;
  run: string;
  scope?: RunScope;
  turn?: string;
  lead?: string;
  agents: Record<string, number>;
  aliases?: Record<string, number>;
  high?: number;
  terminal?: number;
  /** Legacy pre-4.14 inline records (always read before chunk pages for backward compatibility). */
  records: TraceRecord[];
  /** Parallel `[epoch, order]` pairs for legacy inline `records`. */
  orders?: [string, number][];
  /** Fixed-size append-only chunk metadata (`0 .. chunks.length - 1`), stored in `TRACE_CHUNK` at `${run}:${chunk}`. */
  chunks?: TraceChunkMeta[];
}

/** Stored append-only page of up to `TRACE_CHUNK_SIZE` trace records (`rph.trace-chunk`, keyed by `${run}:${chunk}`). */
export interface StoredTraceChunk {
  v: 1;
  run: string;
  chunk: number;
  records: TraceRecord[];
  orders?: [string, number][];
}

/** Builds the `TRACE_CHUNK` document key for `(run, chunkIndex)`. */
export function traceChunkKey(run: string, chunk: number): string {
  return `${run}:${chunk}`;
}

/** Stored index of runs belonging to or tagged with a turn (`rph.trace-turn`, keyed by `turn`). */
export interface StoredTurnTrace {
  v: 1;
  runs: string[];
}

export const TRACE_RUN = defineDocFamily<JsonObject, null>({
  kind: "rph.trace-run",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ v: 1, run: "", agents: {}, records: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

export const TRACE_CHUNK = defineDocFamily<JsonObject, null>({
  kind: "rph.trace-chunk",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ v: 1, run: "", chunk: 0, records: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

export const TRACE_TURN = defineDocFamily<JsonObject, null>({
  kind: "rph.trace-turn",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ v: 1, runs: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
});

type Writable = (scope: TrustedRunScope, seat: Seat) => boolean;
export type Projection = TraceInput & { writable?: Writable };
type PendingItem = { writable?: Writable; binding?: string; cost?: number; written?: () => void } & (
  | { kind: "control"; run: string; scope: TrustedRunScope; indexed: TraceInput }
  | { kind: "stream"; run: string; scope: TrustedRunScope; piece: StreamPiece; limits: ReadLimits }
  | { kind: "record"; record: TraceRecord; order: number; indexed?: TraceInput }
  | { kind: "agent"; run: string; scope: RunScope; agent: AgentRef; conversation: number; issuer?: TrustedRunScope });

interface SeatQueue {
  owner: SeatOwner;
  pending: PendingItem[];
  scheduled: boolean;
  timer?: ReturnType<typeof setTimeout>;
  chain: Promise<void>;
  warned: boolean;
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Converts a `RunScope` into the `SeatOwner` holding its database (chat DB or no-chat root session DB). */
export function seatOwnerOf(scope: Pick<RunScope, "user" | "chat" | "session">): SeatOwner {
  return scope.chat !== undefined ? { user: scope.user, chat: scope.chat, session: scope.session } : { user: scope.user, session: scope.session };
}

function queueKey(owner: SeatOwner): string {
  return JSON.stringify(owner.chat !== undefined ? [owner.user, owner.chat] : [owner.user, null, owner.session]);
}

function isTrafficRecord(record: TraceRecord): record is TraceRecord & { agent: AgentRef } {
  return record.agent !== undefined && (record.event.kind === "call_ended" || record.event.kind === "tool_started" || record.event.kind === "tool_ended");
}

/** Strips model/tool traffic payloads while keeping empty placeholders matching RPE's `TurnTrace.kept`. */
export function withoutTrafficRecord(record: TraceRecord): TraceRecord {
  if (!isTrafficRecord(record)) return record;
  const { event } = record;
  switch (event.kind) {
    case "call_ended": {
      const { thinking: _thinking, thinkingSummary: _summary, ...rest } = event;
      return {
        ...record,
        event: {
          ...rest,
          text: "",
          toolCalls: event.toolCalls.map((call) => ({ ...call, args: null as JsonValue })),
        },
      };
    }
    case "tool_started":
      return { ...record, event: { ...event, args: null as JsonValue } };
    case "tool_ended": {
      const { content: _content, reports: _reports, error: _error, ...restResult } = event.result;
      return {
        ...record,
        event: {
          ...event,
          result: { ...restResult, content: [] },
        },
      };
    }
    default:
      return record;
  }
}

function highOf(doc?: StoredRunTrace): number {
  let high = 0;
  for (const record of doc?.records ?? []) high = Math.max(high, record.seq);
  for (const chunk of doc?.chunks ?? []) high = Math.max(high, chunk.maxSeq);
  return high;
}

function asStoredRunTrace(raw: JsonObject | undefined): StoredRunTrace | undefined {
  if (!isRecord(raw) || raw["v"] !== 1 || !Array.isArray(raw["records"])) return undefined;
  return raw as unknown as StoredRunTrace;
}

function asStoredTraceChunk(raw: JsonObject | undefined): StoredTraceChunk | undefined {
  if (!isRecord(raw) || raw["v"] !== 1 || !Array.isArray(raw["records"])) return undefined;
  return raw as unknown as StoredTraceChunk;
}

function asStoredTurnTrace(raw: JsonObject | undefined): StoredTurnTrace | undefined {
  if (!isRecord(raw) || raw["v"] !== 1 || !Array.isArray(raw["runs"])) return undefined;
  return raw as unknown as StoredTurnTrace;
}

interface OrderedRecord {
  record: TraceRecord;
  runOrder: number;
  epoch?: string;
  order?: number;
}

function sortOrdered(items: OrderedRecord[]): TraceRecord[] {
  // `at` can go backwards. Mixing it pairwise with writer order is not transitive and can put a
  // high seq before a low one, which makes a watch discard the latter as already seen. Keep each
  // writer's stream intact; legacy records without a writer have only their own run's sequence.
  if (items.every((item) => item.runOrder === items[0]!.runOrder)) return items.map((item) => item.record).sort((a, b) => a.seq - b.seq);
  if (items.every((item) => item.epoch !== undefined && item.epoch === items[0]!.epoch)) return items.sort((a, b) => a.order! - b.order!).map((item) => item.record);

  // Different writers have no common counter. Use the clock only between independent streams:
  // an earlier page of the same run, or the run a talk demonstrably resumed, must come first.
  type Stream = { items: OrderedRecord[]; before: Set<Stream>; resumed: string[] };
  const streams = new Map<string | number, Stream>();
  const last = new Map<string, Stream>();
  for (const item of items) {
    const key = item.epoch ?? item.runOrder;
    let stream = streams.get(key);
    if (stream === undefined) {
      stream = { items: [], before: new Set(), resumed: [] };
      streams.set(key, stream);
    }
    stream.items.push(item);
    const { run, event } = item.record;
    const prior = last.get(run);
    if (prior !== undefined && prior !== stream) stream.before.add(prior);
    last.set(run, stream);
    if (event.kind === "resumed" && "previousRun" in event && event.previousRun !== undefined) stream.resumed.push(event.previousRun);
  }
  for (const stream of streams.values()) {
    stream.items.sort((a, b) => (a.order ?? a.record.seq) - (b.order ?? b.record.seq));
    for (const run of stream.resumed) {
      const prior = last.get(run);
      if (prior !== undefined) stream.before.add(prior);
    }
  }
  const records: TraceRecord[] = [];
  const emit = (stream: Stream): void => {
    if (!stream.items.length) return;
    const batch = stream.items;
    stream.items = [];
    for (const prior of stream.before) emit(prior);
    for (const item of batch) records.push(item.record);
  };
  for (const stream of [...streams.values()].sort((a, b) => a.items[0]!.record.at - b.items[0]!.record.at)) emit(stream);
  return records;
}

function pushOrderedList(records: readonly TraceRecord[], orders: readonly [string, number][] | undefined, runOrder: number, into: OrderedRecord[], filter?: (record: TraceRecord) => boolean): void {
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (filter !== undefined && !filter(record)) continue;
    const tag = orders?.[i];
    into.push({
      record,
      runOrder,
      ...(tag !== undefined ? { epoch: tag[0], order: tag[1] } : {}),
    });
  }
}

/** Reads legacy inline records plus all non-skipped `TRACE_CHUNK` pages for `run` into `into`. */
async function readRunChunksInto(
  seat: Seat,
  run: string,
  doc: StoredRunTrace,
  runOrder: number,
  into: OrderedRecord[],
  options?: { minSeq?: number; afterSeq?: number; filter?: (record: TraceRecord) => boolean },
): Promise<void> {
  const minSeq = options?.minSeq;
  const afterSeq = options?.afterSeq;
  const filter = options?.filter;
  const matches =
    minSeq === undefined && afterSeq === undefined && filter === undefined
      ? undefined
      : (record: TraceRecord): boolean => {
          if (minSeq !== undefined && record.seq < minSeq) return false;
          if (afterSeq !== undefined && record.seq <= afterSeq) return false;
          return filter === undefined || filter(record);
        };
  if (doc.records.length > 0) {
    pushOrderedList(doc.records, doc.orders, runOrder, into, matches);
  }
  const chunks = doc.chunks;
  if (chunks === undefined || chunks.length === 0) return;
  for (let i = 0; i < chunks.length; i++) {
    const meta = chunks[i];
    if (meta !== undefined) {
      if (minSeq !== undefined && meta.maxSeq < minSeq) continue;
      if (afterSeq !== undefined && meta.maxSeq <= afterSeq) continue;
    }
    const chunkDoc = asStoredTraceChunk(await seat.harness.snapshot(TRACE_CHUNK, traceChunkKey(run, i), seat.own));
    if (chunkDoc === undefined || chunkDoc.records.length === 0) continue;
    pushOrderedList(chunkDoc.records, chunkDoc.orders, runOrder, into, matches);
  }
}

/** Reads all committed `TraceRecord`s stored for a run (legacy inline + chunked pages) on an open seat. */
export async function readStoredRunRecords(seat: Seat, run: string, rawDoc: JsonObject | undefined): Promise<TraceRecord[]> {
  const doc = asStoredRunTrace(rawDoc);
  if (doc === undefined) return [];
  const items: OrderedRecord[] = [];
  await readRunChunksInto(seat, run, doc, 0, items);
  return items.map((item) => item.record);
}

function applyTraffic(records: TraceRecord[], traffic: boolean): TraceRecord[] {
  return traffic ? records : records.map((r) => withoutTrafficRecord(r));
}

function matchesFilter(record: TraceRecord, filter: TraceWatchFilter): boolean {
  if (record.scope.user !== filter.user) return false;
  if (filter.chat !== undefined && record.scope.chat !== filter.chat) return false;
  if (filter.session !== undefined && record.scope.session !== filter.session) return false;
  if (filter.turn !== undefined && record.scope.turn !== filter.turn) return false;
  if (filter.run !== undefined && record.run !== filter.run) return false;
  return true;
}

/**
 * Buffers and durably commits every `TraceRecord` and `(run, agent) -> conversationId` mapping onto
 * each `Seat`'s Pi Durable storage, and provides consistent read/replay queries across open, closed,
 * and `readOnly` seats.
 */
export class TraceRecorder {
  readonly #seats: Seats;
  readonly #store: StorePort;
  readonly #log: Log;
  readonly #queues = new Map<string, SeatQueue>();
  /** In-memory run -> SeatOwner lookup for queries that omit chat/session. */
  readonly #runOwners = new Map<string, SeatOwner>();
  /** Known SeatOwners per user in this process. */
  readonly #userOwners = new Map<string, Map<string, SeatOwner>>();
  /** In-memory `(user, run) -> { lead, agents, aliases }` cache for immediate mid-run resolution before flush. */
  readonly #runAgents = new Map<string, { lead?: string; agents: Map<string, number>; aliases: Map<string, number> }>();
  readonly #epoch = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  #nextOrder = 0;
  readonly #recovering = new Map<string, { high: number }>();
  #closed = false;

  readonly #writable?: (scope: TrustedRunScope, seat: Seat, proof?: Writable) => boolean;
  readonly #project?: (record: TraceRecord) => Projection | undefined;

  constructor(deps: { seats: Seats; store: StorePort; log: Log } & (
    | { project?: undefined; writable?: (scope: TrustedRunScope, seat: Seat, proof?: Writable) => boolean }
    | { project(record: TraceRecord): Projection | undefined; writable(scope: TrustedRunScope, seat: Seat, proof?: Writable): boolean }
  )) {
    this.#project = deps.project;
    this.#writable = deps.writable;
    this.#seats = deps.seats;
    this.#store = deps.store;
    this.#log = deps.log;
    this.#seats.talkAborted = async (seat, about, dead, status, settle) => {
      if (this.#closed || seat.readOnly || !this.#seats.endTalk) return settle();
      const owner = seatOwnerOf(about.scope);
      await this.flushOnSeat(seat, owner);
      const doc = asStoredRunTrace(await seat.harness.snapshot(TRACE_RUN, about.run, seat.own));
      if (doc && (doc.terminal !== undefined || doc.run !== about.run ||
          doc.scope?.user !== owner.user || doc.scope.chat !== owner.chat || doc.scope.session !== owner.session)) return settle();
      // .21 recorded a prefix and chunk extrema. Never load historical chunks to
      // number the recovery. The active generation proves this was still open.
      const published = await this.#seats.parkedThrough?.(about) ?? 0;
      const state = { high: Math.max(doc?.high ?? highOf(doc), published) };
      const id = JSON.stringify([queueKey(owner), about.run]);
      if (dead) dead.afterSeq = state.high;
      this.#recovering.set(id, state);
      try {
        await settle();
        this.#seats.endTalk(about, dead, status, state.high + 1);
        await this.flushOnSeat(seat, owner);
      } finally {
        this.#recovering.delete(id);
      }
    };
  }

  /** Records one `TraceRecord` synchronously into the seat's queue and schedules a durable commit. */
  record(record: TraceRecord): void {
    const owner = seatOwnerOf(record.scope);
    if (this.#seats.readOnly || this.#closed) {
      this.#rememberOwner(record.scope.user, record.run, owner);
      return;
    }
    const recovery = this.#recovering.get(JSON.stringify([queueKey(owner), record.run]));
    if (recovery) {
      recovery.high = Math.max(record.seq, recovery.high + 1);
      if (record.seq !== recovery.high) record = { ...record, seq: recovery.high };
    }
    const indexed = this.#project?.(record);
    let cost: number | undefined;
    if (indexed) {
      const { scope, record: projection, limits } = indexed;
      const max = capacity(limits);
      if (!matches(scope, projection) || record.scope.user !== scope.user || record.scope.chat !== scope.chat ||
          record.scope.session !== scope.session || record.scope.turn !== scope.turn || record.run !== projection.run ||
          record.seq !== projection.seq || record.at !== projection.at || record.event.kind !== projection.event.kind ||
          record.agent?.id !== projection.agent?.id) throw new Error("trace-projection");
      cost = max - Math.min(charge(record, max), charge(projection, max));
      if (cost > max) throw new RangeError("trace-budget");
    }
    const admitted = indexed && { ...indexed, limits: { ...indexed.limits }, record: plain(indexed.record) };
    const queue = this.#queue(owner);
    this.#rememberOwner(record.scope.user, record.run, owner);
    queue.pending.push({ kind: "record", record: admitted ? plain(record) : record, order: ++this.#nextOrder,
      indexed: admitted, writable: indexed?.writable, cost, binding: admitted && key(admitted.scope),
      written: this.#seats.activity?.begin(queue.owner.user, "pendingWrites") });
    // A local host can open Work as soon as the model starts or a question
    // arrives. Queue that prefix on Pi's writer now, before a reader can
    // observe the new state with the previous call's summary. Keep streaming
    // deltas on the ordinary coalesced path.
    const local = indexed?.scope.grant.kind === "local" && record.scope.turn === undefined && !record.agent?.job;
    const kind = record.event.kind;
    this.#schedule(queue, (local && (kind === "call_started" || kind === "run_ended")) ||
      ((local || !!indexed?.jobTask) && kind === "approval_asked"));
  }

  /** A Stock-only control has no legacy TraceEvent. Keep its position in the same writer batch. */
  control(input: Projection): void {
    const { scope, record, limits, writable } = input;
    if (this.#seats.readOnly || this.#closed || this.#seats.ended) throw new Error("trace-closed");
    if (!writable || (!input.jobTask && this.#writable !== writable) || !matches(scope, record)) throw new Error("trace-authority");
    const max = capacity(limits);
    const cost = max - charge(record, max);
    if (cost > max) throw new RangeError("trace-budget");
    const queue = this.#queue(seatOwnerOf(scope));
    queue.pending.push({ kind: "control", run: record.run, scope, writable, binding: key(scope), cost,
      indexed: { ...input, record: plain(record) }, written: this.#seats.activity?.begin(scope.user, "pendingWrites") });
    this.#schedule(queue);
  }

  /** Same queue as the run's events, with the producer identity supplied independently. */
  stream(scope: TrustedRunScope, piece: StreamPiece, limits: ReadLimits, writable?: Writable): void {
    if (this.#seats.readOnly || this.#closed || this.#seats.ended) throw new Error("trace-closed");
    if (!this.#writable) throw new Error("trace-authority");
    if (!matches(scope, piece)) throw new Error("stream-scope");
    const max = capacity(limits);
    const cost = max - charge(piece, max);
    if (cost > max) throw new RangeError("stream-budget");
    const queue = this.#queue(seatOwnerOf(scope));
    queue.pending.push({ kind: "stream", writable, run: piece.run, scope, binding: key(scope), piece: plain(piece),
      limits: { ...limits }, cost, written: this.#seats.activity?.begin(queue.owner.user, "pendingWrites") });
    this.#schedule(queue);
  }

  /** Associates `(run, agent.id)` with its Pi `ConversationId`, both in memory and durably in `TRACE_RUN`. */
  attachConversation(info: { run: string; scope: RunScope; agent: AgentRef; conversation: ConversationId },
    proof?: { scope: TrustedRunScope; writable: Writable }): void {
    const owner = seatOwnerOf(info.scope);
    this.#rememberOwner(info.scope.user, info.run, owner);
    const agentKey = JSON.stringify([info.scope.user, info.run]);
    let entry = this.#runAgents.get(agentKey);
    if (entry === undefined) {
      entry = { agents: new Map(), aliases: new Map() };
      this.#runAgents.set(agentKey, entry);
    }
    const convNum = info.conversation as number;
    entry.agents.set(info.agent.id, convNum);
    if (info.agent.key !== undefined) entry.aliases.set(info.agent.key, convNum);
    if (!entry.aliases.has(info.agent.definition)) entry.aliases.set(info.agent.definition, convNum);
    if (info.agent.parent === undefined && entry.lead === undefined) {
      entry.lead = info.agent.id;
      if (!entry.aliases.has("lead")) entry.aliases.set("lead", convNum);
    }
    if (this.#seats.readOnly || this.#closed) return;
    const queue = this.#queue(owner);
    queue.pending.push({ written: this.#seats.activity?.begin(queue.owner.user, "pendingWrites"), kind: "agent",
      issuer: proof?.scope, binding: proof && key(proof.scope), writable: proof?.writable,
      run: info.run, scope: info.scope, agent: info.agent, conversation: info.conversation as number });
    this.#schedule(queue);
  }

  /** Notifies `TraceRecorder` that a writable seat opened so any early buffered items (e.g. `run_started`) flush immediately. */
  notifySeatOpened(owner: SeatOwner): void {
    if (this.#seats.readOnly || this.#closed) return;
    const queue = this.#queues.get(queueKey(owner));
    if (queue !== undefined && queue.pending.length > 0) this.#schedule(queue);
  }

  /** Flushes all pending trace writes directly onto an already-open `seat` right before it closes (never opens a database). */
  async flushOnSeat(seat: Seat, owner: SeatOwner): Promise<void> {
    if (this.#seats.readOnly) return;
    const queue = this.#queues.get(queueKey(owner));
    if (queue === undefined) return;
    this.#clearTimer(queue);
    if (queue.pending.length === 0) return;
    const batch = queue.pending.splice(0);
    await this.#writeBatchOnSeat(seat, queue, batch);
  }

  /** Purges in-memory run/agent/queue caches for forgotten sessions in `(user, chat)`. */
  forgotten(user: string, chat: string, sessions: ReadonlySet<string>): void {
    const forgottenRuns = new Set<string>();
    for (const [k, owner] of this.#runOwners) {
      if (owner.user === user && owner.chat === chat && sessions.has(owner.session)) {
        const [, run] = JSON.parse(k) as [string, string];
        forgottenRuns.add(run);
        this.#runOwners.delete(k);
        this.#runAgents.delete(k);
      }
    }
    const q = this.#queues.get(queueKey({ user, chat, session: "" }));
    if (q !== undefined && q.pending.length > 0) {
      q.pending = q.pending.filter((item) => {
        const scope = item.kind === "record" ? item.record.scope : item.scope;
        const run = item.kind === "record" ? item.record.run : item.run;
        const keep = !sessions.has(scope.session) && !forgottenRuns.has(run);
        if (!keep) item.written?.();
        return keep;
      });
    }
  }

  /** Flushes all pending trace writes for `owner` if its seat is currently open (never opens a closed/unopened database). */
  async flush(owner: SeatOwner): Promise<void> {
    const queue = this.#queues.get(queueKey(owner));
    if (queue === undefined) return;
    this.#clearTimer(queue);
    const batch = queue.pending.splice(0);
    if (batch.length > 0) {
      queue.chain = queue.chain.then(() => this.#commitBatch(queue, batch));
    }
    await queue.chain;
  }

  /** Flushes all currently open seats' pending trace writes (called before `seats.close()` during harness shutdown; never opens a closed database). */
  async settled(): Promise<void> {
    for (const queue of [...this.#queues.values()]) {
      this.#clearTimer(queue);
      const batch = queue.pending.splice(0);
      if (batch.length > 0) {
        queue.chain = queue.chain.then(() => this.#commitBatch(queue, batch));
      }
      await queue.chain;
    }
  }

  /** Prevents new writes after shutdown and discards any unattached pending buffers. */
  close(): void {
    this.#closed = true;
    for (const queue of this.#queues.values()) {
      this.#clearTimer(queue);
      for (const item of queue.pending) item.written?.();
      queue.pending.length = 0;
    }
  }

  /** Resolves the `SeatOwner` and optional `ConversationId` for `(run, agent?)`. */
  async resolveConversation(user: string, target: { chat?: string; session?: string; run: string; agent?: string }): Promise<{ owner?: SeatOwner; conversation?: ConversationId }> {
    const owner = await this.#resolveOwner(user, target);
    if (owner === undefined) return {};
    const mem = this.#runAgents.get(JSON.stringify([user, target.run]));
    if (mem !== undefined) {
      const conv =
        target.agent !== undefined
          ? (mem.agents.get(target.agent) ?? mem.aliases.get(target.agent))
          : (mem.lead !== undefined ? mem.agents.get(mem.lead) : mem.agents.values().next().value);
      if (conv !== undefined) return { owner, conversation: conv as ConversationId };
    }
    await this.flush(owner);
    if (!(await this.#seats.stored(owner))) return { owner };
    const held = await this.#seats.hold(owner, this.#seats.latest, "step");
    try {
      const raw = await held.seat.harness.snapshot(TRACE_RUN, target.run, held.seat.own);
      const doc = asStoredRunTrace(raw);
      if (doc === undefined || doc.scope?.user !== user) return { owner };
      let conv: number | undefined;
      if (target.agent !== undefined) {
        conv = doc.agents[target.agent] ?? doc.aliases?.[target.agent];
        if (conv === undefined && target.agent === "lead" && doc.lead !== undefined) {
          conv = doc.agents[doc.lead];
        }
      } else {
        const handle = doc.lead ?? Object.keys(doc.agents)[0];
        conv = handle !== undefined ? doc.agents[handle] : undefined;
      }
      return { owner, ...(conv !== undefined ? { conversation: conv as ConversationId } : {}) };
    } finally {
      held.release();
    }
  }

  /** Reads committed `TraceRecord`s for `target.run` (optionally from sequence `options.from` inclusive) in sequence order. */
  async readRun(user: string, target: { chat?: string; session?: string; run: string }, options?: { traffic?: boolean; from?: number }): Promise<TraceRecord[]> {
    const owner = await this.#resolveOwner(user, target);
    if (owner === undefined) return [];
    await this.flush(owner);
    if (!(await this.#seats.stored(owner))) return [];
    const held = await this.#seats.hold(owner, this.#seats.latest, "step");
    try {
      const doc = asStoredRunTrace(await held.seat.harness.snapshot(TRACE_RUN, target.run, held.seat.own));
      if (doc === undefined || doc.scope?.user !== user) return [];
      const items: OrderedRecord[] = [];
      await readRunChunksInto(held.seat, target.run, doc, 0, items, options?.from !== undefined ? { minSeq: options.from } : undefined);
      return applyTraffic(items.map((item) => item.record).sort((a, b) => a.seq - b.seq), options?.traffic !== false);
    } finally {
      held.release();
    }
  }

  /** Reads all committed `TraceRecord`s for every run belonging to or tagged with `scope.turn` in recorded writer order. */
  async readTurn(scope: { user: string; chat: string; session?: string; turn: string }, options?: { traffic?: boolean }): Promise<TraceRecord[]> {
    const owner: SeatOwner = { user: scope.user, chat: scope.chat, session: scope.session ?? "" };
    await this.flush(owner);
    if (!(await this.#seats.stored(owner))) return [];
    const held = await this.#seats.hold(owner, this.#seats.latest, "step");
    try {
      const records = await this.#readTurnOnSeat(held.seat, scope);
      return applyTraffic(records, options?.traffic !== false);
    } finally {
      held.release();
    }
  }

  /**
   * Synchronously snapshots the pre-subscribe buffer for `filter` so everything emitted before the
   * caller subscribed to `LiveHub` is flushed and replayed, while anything emitted after is left to
   * `LiveHub` (zero duplicates, zero gaps at the seam).
   */
  replayPoint(filter: TraceWatchFilter): { promise: Promise<TraceRecord[]> } {
    if (filter.chat !== undefined || filter.session !== undefined) {
      const owner: SeatOwner = filter.chat !== undefined ? { user: filter.user, chat: filter.chat, session: filter.session ?? "" } : { user: filter.user, session: filter.session! };
      const pre = this.#stealPending(owner);
      const queue = pre.length > 0 ? this.#queue(owner) : this.#queues.get(queueKey(owner));
      const read = async (): Promise<TraceRecord[]> => {
        if (!(await this.#seats.stored(owner))) return [];
        const held = await this.#seats.hold(owner, this.#seats.latest, "step");
        try {
          const items: OrderedRecord[] = [];
          await this.#readMatchingOnSeat(held.seat, filter, items);
          return sortOrdered(items);
        } finally {
          held.release();
        }
      };
      if (queue === undefined) return { promise: read() };
      const result = queue.chain.then(async () => {
        if (pre.length > 0) await this.#commitBatch(queue, pre);
        return await read();
      });
      queue.chain = result.then(
        () => undefined,
        () => undefined,
      );
      return { promise: result };
    }

    // No chat or session given: snapshot pending queues for all known owners of `filter.user`.
    const known = new Map<string, { owner: SeatOwner; pre: PendingItem[]; queue: SeatQueue | undefined }>();
    for (const [k, owner] of this.#userOwners.get(filter.user) ?? []) {
      const pre = this.#stealPending(owner);
      known.set(k, { owner, pre, queue: pre.length > 0 ? this.#queue(owner) : this.#queues.get(queueKey(owner)) });
    }
    const promise = (async (): Promise<TraceRecord[]> => {
      // Also resolve any run owners from store jobs if `filter.run` or `filter.after` names runs not yet in `userOwners`.
      const candidates = new Set<string>();
      if (filter.run !== undefined) candidates.add(filter.run);
      if (filter.after !== undefined) for (const run of Object.keys(filter.after)) candidates.add(run);
      for (const run of candidates) {
        const resolved = await this.#resolveOwner(filter.user, { run });
        if (resolved !== undefined) {
          const k = queueKey(resolved);
          if (!known.has(k)) {
            const pre = this.#stealPending(resolved);
            known.set(k, { owner: resolved, pre, queue: pre.length > 0 ? this.#queue(resolved) : this.#queues.get(queueKey(resolved)) });
          }
        }
      }
      // Keep the writer's order through the merge: seq is local to a run, even on the same seat.
      const all: OrderedRecord[] = [];
      for (const item of known.values()) {
        const readOne = async (): Promise<void> => {
          if (!(await this.#seats.stored(item.owner))) return;
          const held = await this.#seats.hold(item.owner, this.#seats.latest, "step");
          try {
            await this.#readMatchingOnSeat(held.seat, filter, all);
          } finally {
            held.release();
          }
        };
        if (item.queue === undefined) {
          await readOne();
        } else {
          const q = item.queue;
          const res = q.chain.then(async () => {
            if (item.pre.length > 0) await this.#commitBatch(q, item.pre);
            return await readOne();
          });
          q.chain = res.then(
            () => undefined,
            () => undefined,
          );
          await res;
        }
      }
      return sortOrdered(all);
    })();
    return { promise };
  }

  #stealPending(owner: SeatOwner): PendingItem[] {
    const queue = this.#queues.get(queueKey(owner));
    if (queue === undefined) return [];
    this.#clearTimer(queue);
    if (queue.pending.length === 0) return [];
    return queue.pending.splice(0);
  }

  async #readTurnOnSeat(seat: Seat, scope: { user: string; chat: string; turn: string }): Promise<TraceRecord[]> {
    const turnDoc = asStoredTurnTrace(await seat.harness.snapshot(TRACE_TURN, scope.turn, seat.own));
    if (turnDoc === undefined || turnDoc.runs.length === 0) return [];
    const items: OrderedRecord[] = [];
    for (let i = 0; i < turnDoc.runs.length; i++) {
      const runId = turnDoc.runs[i]!;
      const runDoc = asStoredRunTrace(await seat.harness.snapshot(TRACE_RUN, runId, seat.own));
      if (runDoc === undefined) continue;
      await readRunChunksInto(seat, runId, runDoc, i, items, {
        filter: (record) => record.scope.user === scope.user && record.scope.chat === scope.chat && record.scope.turn === scope.turn,
      });
    }
    return sortOrdered(items);
  }

  async #readMatchingOnSeat(seat: Seat, filter: TraceWatchFilter, items: OrderedRecord[]): Promise<void> {
    let runIds: string[];
    if (filter.run !== undefined) {
      runIds = [filter.run];
    } else if (filter.turn !== undefined) {
      const turnDoc = asStoredTurnTrace(await seat.harness.snapshot(TRACE_TURN, filter.turn, seat.own));
      runIds = turnDoc?.runs ?? [];
    } else {
      runIds = await seat.scanDocKeys(TRACE_RUN.definition.kind, seat.own);
    }
    const base = (items.at(-1)?.runOrder ?? -1) + 1;
    for (let i = 0; i < runIds.length; i++) {
      const runId = runIds[i]!;
      const doc = asStoredRunTrace(await seat.harness.snapshot(TRACE_RUN, runId, seat.own));
      if (doc === undefined) continue;
      const floor = filter.after?.[runId] ?? 0;
      await readRunChunksInto(seat, runId, doc, base + i, items, {
        afterSeq: floor,
        filter: (record) => matchesFilter(record, filter),
      });
    }
  }

  async #resolveOwner(user: string, target: { chat?: string; session?: string; run?: string }): Promise<SeatOwner | undefined> {
    if (target.chat !== undefined) return { user, chat: target.chat, session: target.session ?? "" };
    if (target.session !== undefined) return { user, session: target.session };
    if (target.run !== undefined) {
      const known = this.#runOwners.get(JSON.stringify([user, target.run]));
      if (known !== undefined) return known;
      const job = await this.#store.jobs.get({ user }, target.run).catch(() => undefined);
      if (job !== undefined) return seatOwnerOf(job.scope);
    }
    return undefined;
  }

  #rememberOwner(user: string, run: string, owner: SeatOwner): void {
    this.#runOwners.set(JSON.stringify([user, run]), owner);
    let set = this.#userOwners.get(user);
    if (set === undefined) {
      set = new Map();
      this.#userOwners.set(user, set);
    }
    set.set(queueKey(owner), owner);
  }

  #queue(owner: SeatOwner): SeatQueue {
    const key = queueKey(owner);
    let queue = this.#queues.get(key);
    if (queue === undefined) {
      queue = { owner, pending: [], scheduled: false, chain: Promise.resolve(), warned: false };
      this.#queues.set(key, queue);
    }
    return queue;
  }

  #clearTimer(queue: SeatQueue): void {
    if (queue.timer !== undefined) {
      clearTimeout(queue.timer);
      queue.timer = undefined;
    }
    queue.scheduled = false;
  }

  #schedule(queue: SeatQueue, immediate = false): void {
    if (immediate || queue.pending.length >= FLUSH_IMMEDIATE_COUNT) {
      this.#clearTimer(queue);
      const batch = queue.pending.splice(0);
      if (batch.length > 0) queue.chain = queue.chain.then(() => this.#commitBatch(queue, batch));
      return;
    }
    if (queue.scheduled) return;
    queue.scheduled = true;
    queue.timer = setTimeout(() => {
      queue.timer = undefined;
      queue.scheduled = false;
      const batch = queue.pending.splice(0);
      if (batch.length === 0) return;
      queue.chain = queue.chain.then(() => this.#commitBatch(queue, batch));
    }, FLUSH_DEBOUNCE_MS);
    queue.timer.unref?.();
  }

  async #commitBatch(queue: SeatQueue, batch: PendingItem[]): Promise<void> {
    if (batch.length === 0 || this.#seats.readOnly || this.#seats.ended || this.#closed) {
      for (const item of batch) item.written?.();
      return;
    }
    const held = await this.#seats.holdIfOpen(queue.owner);
    if (held === undefined) {
      // No writable seat is currently open for `owner` (e.g. memory-only `tagCheck`, failed open,
      // or early `run_started` emitted before `seats.hold`). Keep items of runs not yet ended (bounded)
      // so they commit once the seat opens, and discard runs that already ended unkept.
      const endedRuns = new Set<string>();
      // Cancellation before admission has job events but no run_ended. Match only
      // that job's own records, never a parent reporting another job's state.
      const endedJobs = new Map<string, number>();
      const jobKey = (item: PendingItem) => {
        if (item.kind !== "record" || item.record.event.kind !== "job") return;
        const { run, scope, event: { job } } = item.record;
        if (job.id !== run || job.scope.user !== scope.user || job.scope.chat !== scope.chat ||
            job.scope.session !== scope.session || job.scope.turn !== scope.turn) return;
        return JSON.stringify([item.binding, scope.user, scope.chat, scope.session, scope.turn, run, job.started]);
      };
      for (const item of batch) {
        if (item.kind !== "record") continue;
        const { run, event } = item.record;
        if (event.kind === "run_ended") endedRuns.add(run);
        if (event.kind === "job" && ["done", "cancelled", "failed", "off-path", "interrupted"].includes(event.job.state)) {
          const id = jobKey(item);
          if (id !== undefined) endedJobs.set(id, item.order);
        }
      }
      const keepJob = (item: PendingItem) => {
        if (!endedJobs.size || item.kind !== "record") return true;
        const id = jobKey(item);
        if (id === undefined || item.order > (endedJobs.get(id) ?? -1)) return true;
        item.written?.();
        return false;
      };
      // An earlier detached batch can have requeued its prefix while this batch
      // waited on the chain. Later admissions sharing an id stay buffered.
      if (endedJobs.size) queue.pending = queue.pending.filter(keepJob);
      const kept = batch.filter((item) => {
        const run = item.kind === "record" ? item.record.run : item.run;
        if (!endedRuns.has(run)) return keepJob(item);
        item.written?.();
        return false;
      });
      if (kept.length > 0) {
        queue.pending.unshift(...kept);
        if (queue.pending.length > 256) {
          this.#seats.activity?.uncertain(queue.owner.user);
          for (const item of queue.pending.splice(0, queue.pending.length - 256)) item.written?.();
        }
      }
      return;
    }
    try {
      let current: PendingItem[] = [...batch, ...queue.pending.splice(0)];
      while (current.length > 0) {
        await this.#writeBatchOnSeat(held.seat, queue, current);
        current = queue.pending.splice(0);
      }
    } finally {
      held.release();
    }
  }

  async #writeBatchOnSeat(seat: Seat, queue: SeatQueue, batch: PendingItem[]): Promise<void> {
    if (batch.length === 0 || this.#seats.readOnly) return;
    // Keep each legacy event and its authenticated projection together. Yield
    // between bounded Session commits, including on an explicit prefix flush.
    for (let start = 0; start < batch.length;) {
      let end = start;
      let bytes = 0;
      let rows = Infinity;
      let max = Infinity;
      while (end < batch.length) {
        const item = batch[end]!;
        // A revoked operation cannot roll back another operation sharing this seat.
        if (item.writable !== batch[start]!.writable) break;
        const limits = item.kind === "stream" ? item.limits : item.kind !== "agent" ? item.indexed?.limits : undefined;
        if (limits) {
          max = Math.min(max, capacity(limits));
          rows = Math.min(rows, limits.scan);
        }
        if (end > start && (end - start >= rows || bytes + (item.cost ?? 0) > max)) break;
        bytes += item.cost ?? 0;
        end++;
      }
      await this.#commitSlice(seat, queue, batch.slice(start, end));
      start = end;
      if (end < batch.length) await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  async #commitSlice(seat: Seat, queue: SeatQueue, batch: PendingItem[]): Promise<void> {
    const byRun = new Map<string, { scope: RunScope; records: { record: TraceRecord; order: number }[]; agents: Map<string, number>; aliases: Map<string, number>; lead?: string }>();
    const turns = new Map<string, Set<string>>();
    const noteTurn = (turn: string | undefined, run: string): void => {
      if (turn === undefined || turn === "") return;
      let set = turns.get(turn);
      if (set === undefined) {
        set = new Set();
        turns.set(turn, set);
      }
      set.add(run);
    };
    for (const item of batch) {
      if (item.kind === "stream" || item.kind === "control") continue;
      if (item.kind === "record") {
        const { record, order } = item;
        let group = byRun.get(record.run);
        if (group === undefined) {
          group = { scope: record.scope, records: [], agents: new Map(), aliases: new Map() };
          byRun.set(record.run, group);
        }
        group.records.push({ record, order });
        if (record.agent !== undefined && record.agent.parent === undefined && group.lead === undefined) {
          group.lead = record.agent.id;
        }
        noteTurn(record.scope.turn, record.run);
      } else {
        let group = byRun.get(item.run);
        if (group === undefined) {
          group = { scope: item.scope, records: [], agents: new Map(), aliases: new Map() };
          byRun.set(item.run, group);
        }
        group.agents.set(item.agent.id, item.conversation);
        if (item.agent.key !== undefined) group.aliases.set(item.agent.key, item.conversation);
        if (!group.aliases.has(item.agent.definition)) group.aliases.set(item.agent.definition, item.conversation);
        if (item.agent.parent === undefined && group.lead === undefined) {
          group.lead = item.agent.id;
          if (!group.aliases.has("lead")) group.aliases.set("lead", item.conversation);
        }
        noteTurn(item.scope.turn, item.run);
      }
    }
    const verify = (item: PendingItem) => {
      const scope = item.kind === "stream" ? item.scope : item.kind !== "agent" ? item.indexed?.scope : item.issuer;
      if (scope && (seat.readOnly || !this.#writable?.(scope, seat, item.writable) || item.binding !== key(scope))) throw new Error("trace-authority");
    };
    try {
      await seat.harness.commit(async (tx) => {
        for (const item of batch) {
          verify(item);
          if (item.kind === "stream") await appendStream(tx, item.scope, item.piece, item.limits, seat.own.abortSignal);
        }
        await appendTraces(tx, batch.flatMap(item => "indexed" in item && item.indexed ? [item.indexed] : []), seat.own.abortSignal);
        for (const [run, group] of byRun) {
          const doc = (await tx.doc(TRACE_RUN, run, null)) as unknown as StoredRunTrace;
          doc.v = 1;
          doc.run = run;
          if (doc.scope === undefined) doc.scope = plain(group.scope);
          if (doc.turn === undefined && group.scope.turn !== undefined) doc.turn = group.scope.turn;
          if (doc.lead === undefined && group.lead !== undefined) doc.lead = group.lead;
          if (doc.agents === undefined) doc.agents = {};
          for (const [agentId, convId] of group.agents) doc.agents[agentId] = convId;
          if (group.aliases.size > 0) {
            if (doc.aliases === undefined) doc.aliases = {};
            for (const [alias, convId] of group.aliases) {
              if (doc.aliases[alias] === undefined || alias !== "lead") doc.aliases[alias] = convId;
            }
          }
          if (doc.records === undefined) doc.records = [];
          if (group.records.length > 0) {
            doc.high ??= highOf(doc);
            if (doc.chunks === undefined) doc.chunks = [];
            let chunkIdx = doc.chunks.length === 0 ? 0 : doc.chunks.length - 1;
            if (doc.chunks[chunkIdx] !== undefined && doc.chunks[chunkIdx]!.count >= TRACE_CHUNK_SIZE) {
              chunkIdx += 1;
            }
            let chunkDoc: StoredTraceChunk | undefined;
            let meta = doc.chunks[chunkIdx];
            for (const entry of group.records) {
              if (meta !== undefined && meta.count >= TRACE_CHUNK_SIZE) {
                chunkIdx += 1;
                chunkDoc = undefined;
                meta = doc.chunks[chunkIdx];
              }
              if (chunkDoc === undefined) {
                chunkDoc = (await tx.doc(TRACE_CHUNK, traceChunkKey(run, chunkIdx), null)) as unknown as StoredTraceChunk;
                chunkDoc.v = 1;
                chunkDoc.run = run;
                chunkDoc.chunk = chunkIdx;
                if (chunkDoc.records === undefined) chunkDoc.records = [];
                if (chunkDoc.orders === undefined) chunkDoc.orders = [];
              }
              const seq = entry.record.seq;
              doc.high = Math.max(doc.high, seq);
              if (entry.record.event.kind === "run_ended") doc.terminal = seq;
              if (meta === undefined) {
                doc.chunks[chunkIdx] = { minSeq: seq, maxSeq: seq, count: chunkDoc.records.length };
                meta = doc.chunks[chunkIdx]!;
              }
              chunkDoc.records.push(plain(entry.record));
              if (chunkDoc.orders === undefined) chunkDoc.orders = [];
              chunkDoc.orders.push([this.#epoch, entry.order]);
              if (seq < meta.minSeq) meta.minSeq = seq;
              if (seq > meta.maxSeq) meta.maxSeq = seq;
              meta.count = chunkDoc.records.length;
            }
          }
        }
        for (const [turn, runs] of turns) {
          const turnDoc = (await tx.doc(TRACE_TURN, turn, null)) as unknown as StoredTurnTrace;
          turnDoc.v = 1;
          if (turnDoc.runs === undefined) turnDoc.runs = [];
          for (const run of runs) if (!turnDoc.runs.includes(run)) turnDoc.runs.push(run);
        }
        for (const item of batch) verify(item);
      }, seat.own);
    } catch (error) {
      this.#seats.activity?.uncertain(queue.owner.user);
      if (!queue.warned) {
        queue.warned = true;
        this.#log.warn("Trace records could not be written to the seat database.", {
          user: queue.owner.user,
          ...(queue.owner.chat !== undefined ? { chat: queue.owner.chat } : {}),
          session: queue.owner.session,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      for (const item of batch) item.written?.();
    }
  }
}
