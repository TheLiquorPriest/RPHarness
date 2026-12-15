// §5.1. A Pi session document per cause, shared by registration, progress,
// question delivery and termination. The order index carries no second wait.
import { createHmac, timingSafeEqual } from "node:crypto";
import { withAbortSignal } from "@earendil-works/chord/context";
import type { Tx } from "@earendil-works/pi-durable";
import type { Page, PageRequest, PlayerAsk, RunView, RunWait, TrustedScope, WaitRecord, WaitView } from "../../contract";
import type { Seat } from "../../durable/seat";
import { plainJson } from "../../durable/said";
import { digest, execution, family, fields, named, scopeOf, validScope } from "./identity";

const WAIT = family("rph.live-wait");
const INDEX = family("rph.live-wait-index");
const POSITION = family("rph.live-wait-position");
const QUESTION = family("rph.live-question");

export type Resolution = "answered" | "stopped" | "expired" | "withdrawn" | "ended" | "resumed";
export interface WaitState {
  record: WaitRecord;
  ask?: PlayerAsk;
  outcome?: Resolution;
}

function questionKey(scope: TrustedScope, run: string, agent: string, call: string, rev: string) {
  return digest([execution(scope), run, agent, call, rev]);
}

export async function questionId(seat: Seat, scope: TrustedScope, run: string, agent: string, call: string, rev: string) {
  const link = await seat.harness.snapshot(QUESTION, questionKey(scope, run, agent, call, rev), seat.own);
  return typeof link?.id === "string" ? link.id : undefined;
}

export interface WaitProjection {
  state: WaitState;
  change: number;
  source: string;
}

export async function readWait(seat: Seat, scope: TrustedScope, id: string) {
  const doc = await seat.harness.snapshot(WAIT, digest([execution(scope), id]), seat.own);
  const state = doc?.state as unknown as WaitState | undefined;
  if (!state || state.record.id !== id) return;
  // Preserve an older recorded outcome even when it cannot prove the order
  // required for live publication.
  if (state.outcome || state.record.reason.on !== "player") return state;
  return (await readProjection(seat, scope, id))?.state;
}

/** The committed revision and original source are read together. A delayed
 * open notification has no authority to resurrect an answered question. */
export async function readProjection(seat: Seat, scope: TrustedScope, id: string): Promise<WaitProjection | undefined> {
  const doc = await seat.harness.snapshot(WAIT, digest([execution(scope), id]), seat.own);
  const state = doc?.state as unknown as WaitState | undefined;
  const w = state?.record;
  if (!state || !w || w.id !== id || typeof doc?.source !== "string" || typeof doc.change !== "number") return;
  const proof = { state, change: doc.change, source: doc.source };
  if (w.ended !== undefined || w.reason.on !== "player" || !w.agent) return proof;
  const link = await seat.harness.snapshot(QUESTION, questionKey(scope, w.run, w.agent.id, w.reason.call, w.rev), seat.own);
  if (!link?.ask || link.id !== w.id) return undefined;
  const latest = await seat.harness.snapshot(WAIT, digest([execution(scope), id]), seat.own);
  if (latest?.change !== doc.change) return;
  return { ...proof, state: { record: w, ask: link.ask as unknown as PlayerAsk } };
}

function sameCause(a: WaitRecord, b: WaitRecord) {
  const identity = ({ rev, ended, reason, ...rest }: WaitRecord) => ({
    ...rest, reason: reason.on === "carry" ? { on: reason.on, root: reason.root } : reason,
  });
  return digest(identity(a)) === digest(identity(b));
}

/** Use inside the producer's transaction. Supply a new id on each fresh hold,
 * even for the same request. Only an exact open revision can advance or end. */
export async function putWait(tx: Tx, scope: TrustedScope, state: WaitState, expected: string | null): Promise<boolean> {
  const { record: w, ask, outcome } = state;
  const database = w.reason.on === "held" || w.reason.on === "carry";
  if (w.scope.user !== scope.user || w.scope.chat !== scope.chat || (scope.path.turn !== undefined && w.scope.turn !== scope.path.turn)
    || ![w.id, w.run, w.rev, w.scope.session].every(named) || database !== (w.agent === undefined)
    || (w.ended === undefined) !== (outcome === undefined) || (w.ended !== undefined && w.ended < w.since)) return false;
  if (ask && outcome) return false;
  if (w.reason.on === "player") {
    if (!w.agent || w.id !== w.reason.question || (w.ended === undefined && (!ask || ask.id !== w.id || ask.run !== w.run
      || ask.rev !== w.rev || ask.at !== w.since || ask.call !== w.reason.call || digest(ask.agent) !== digest(w.agent)
      || digest(ask.work ?? null) !== digest(w.work ?? null) || typeof ask.text !== "string" || ask.state !== "open"))) return false;
  } else if (ask) return false;
  const root = execution(scope);
  const doc = await tx.doc(WAIT, digest([root, w.id]), null);
  const was = doc.state as unknown as WaitState | undefined;
  const stored = plainJson({ record: w, outcome });
  if (was && digest(was) === digest(stored)) {
    if (!ask) return true;
    const link = await tx.doc(QUESTION, questionKey(scope, ask.run, ask.agent.id, ask.call, ask.rev), null);
    return !!link.ask && digest(link.ask) === digest(ask);
  }
  if (was?.record.reason.on === "carry" && w.reason.on === "carry" && w.reason.done < was.record.reason.done) return false;
  if (was ? was.record.rev !== expected || was.record.rev === w.rev || !!was.outcome || !sameCause(was.record, w) : expected !== null) return false;
  if (ask) {
    const link = await tx.doc(QUESTION, questionKey(scope, ask.run, ask.agent.id, ask.call, ask.rev), null);
    if (link.id !== undefined) return false;
    link.id = ask.id;
    link.ask = plainJson(ask);
  }
  const index = await tx.doc(INDEX, root, null);
  if (!was) {
    index.high = doc.position = Number(index.high ?? 0) + 1;
    doc.source = w.rev;
  }
  // Locate/filter without loading potentially large joins or player text.
  const position = await tx.doc(POSITION, digest([root, doc.position]), null);
  position.key = digest([root, w.id]);
  position.agent = w.agent ? digest(w.agent.id) : null;
  position.bytes = Buffer.byteLength(JSON.stringify(w));
  index.change = doc.change = Number(index.change ?? 0) + 1;
  position.change = doc.change;
  doc.state = stored;
  return true;
}

export async function openQuestion(tx: Tx, scope: TrustedScope, id: string) {
  const doc = await tx.doc(WAIT, digest([execution(scope), id]), null);
  const state = doc.state as unknown as WaitState | undefined;
  // Chord invalidates all draft nodes when this transaction settles. Keep
  // neither a node handed to the callback nor a projected alias to one.
  const w = state?.record;
  if (!w || w.ended !== undefined || w.reason.on !== "player" || !w.agent) return undefined;
  const link = await tx.doc(QUESTION, questionKey(scope, w.run, w.agent.id, w.reason.call, w.rev), null);
  if (link.id !== id || !link.ask) return undefined;
  return JSON.parse(JSON.stringify({ record: w, ask: link.ask })) as { ask: PlayerAsk; record: WaitRecord };
}

export function endedWait(record: WaitRecord, outcome: Resolution, at: number): WaitState {
  return { record: { ...record, ended: at, rev: digest([record.rev, at, outcome]) }, outcome };
}

/** The source owns the cause id. Legacy aliases alone cannot prove one. */
export function fromWaitView(view: WaitView, id: string, rev: string): WaitRecord {
  const { wait, ...rest } = view;
  return { ...rest, reason: wait, id, rev };
}

export function fromRunWait(view: Pick<RunView, "run" | "what" | "scope">, wait: RunWait, id: string, rev: string): WaitRecord {
  const { since, ...reason } = wait;
  return { run: view.run, scope: view.scope, what: view.what, reason, id, rev, since };
}

export interface WaitLimits {
  bytes: number;
  scan: number;
  limit: number;
  /** Stable, host-private signing key shared by continuations. */
  cursorKey: Uint8Array;
}

export function emptyPage(scope: TrustedScope, unavailable?: Page<WaitRecord>["unavailable"]): Page<WaitRecord> {
  return { scope: scope.path, epoch: scope.path.epoch, generation: scope.generation, asOf: "0",
    high: null, through: null, oldest: null, items: [], gaps: [], more: false, ...(unavailable ? { unavailable } : {}) };
}

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const decimal = (s: string) => typeof s === "string" && s.length <= String(Number.MAX_SAFE_INTEGER).length
  && Number.isSafeInteger(Number(s)) && Number(s) >= 0 && String(Number(s)) === s;
const macLength = createHmac("sha256", "").digest("base64url").length;

/** Reject an impossible envelope before opening a seat. An unavailable page
 * still has identity fields, so no Page fits an arbitrarily small byte cap. */
export function boundedPage(page: Page<WaitRecord>, bytes: number) {
  if (size(page) > bytes) throw new RangeError("wait_bytes");
  return page;
}

interface WaitQuery {
  scope: TrustedScope;
  request: PageRequest;
  limits: WaitLimits;
}

export function prepareWait(input: TrustedScope, raw: PageRequest, limits: WaitLimits): WaitQuery | Page<WaitRecord> {
  if (!positive(limits.bytes) || !validScope(input, limits.bytes) || size(input) > limits.bytes) throw new RangeError("wait_scope");
  if (raw.bytes !== undefined && !positive(raw.bytes)) throw new RangeError("wait_bytes");
  const bytes = Math.min(limits.bytes, raw.bytes ?? limits.bytes);
  const scope = scopeOf(input);
  const fail = (reason: Page<WaitRecord>["unavailable"]) => boundedPage(emptyPage(scope, reason), bytes);
  if (raw.signal?.aborted) return fail("cancelled");
  if (!fields(raw, ["signal", "cursor", "bytes", "scan", "limit", "fields", "after", "before", "at", "agent", "seqs"])
    || !positive(limits.limit) || !positive(limits.scan)
    || (raw.limit !== undefined && !positive(raw.limit)) || (raw.scan !== undefined && !positive(raw.scan))
    || !limits.cursorKey.byteLength) return fail("overloaded");
  const scan = Math.min(limits.scan, raw.scan ?? limits.scan);
  const limit = Math.min(limits.limit, raw.limit ?? limits.limit);
  const { signal, cursor, agent, seqs, after, before, at } = raw;
  if (signal !== undefined && !(signal instanceof AbortSignal)) return fail("unknown");
  if (raw.fields !== undefined && raw.fields !== "all") return fail("unknown");
  if (agent !== undefined && (typeof agent !== "string" || agent.length > bytes || !named(agent))) return fail("overloaded");
  if ([after, before, at].some((s) => s !== undefined && !decimal(s))) return fail("stale");
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || cursor.length > Math.min(bytes, String(Number.MAX_SAFE_INTEGER).length + 1 + macLength))
      return fail("stale");
    const dot = cursor.length - macLength - 1;
    if (dot <= 0 || cursor[dot] !== "." || !decimal(cursor.slice(0, dot)) || !/^[\w-]+$/.test(cursor.slice(dot + 1))) return fail("stale");
  }
  const positions: number[] = [];
  if (seqs !== undefined) {
    if (!Array.isArray(seqs) || seqs.length > Math.min(scan, bytes)) return fail("overloaded");
    for (let i = 0; i < seqs.length; i++) {
      const n = seqs[i]!;
      if (!positive(n)) return fail("stale");
      positions.push(n);
    }
  }
  const request = { after, before, at, agent, cursor, seqs: seqs && positions, fields: raw.fields, limit: raw.limit, bytes: raw.bytes, scan: raw.scan };
  if (size(request) > bytes) return fail("overloaded");
  return { scope, request: { ...request, signal }, limits: { bytes, scan, limit, cursorKey: limits.cursorKey } };
}

/** Positions count visited causes. The signed query includes caller budgets,
 * effective budgets, authorization, cut and filters. Check the actual serialized
 * envelope as the continuation changes width or disappears on the last row. */
export async function waitPage(seat: Seat, prepared: WaitQuery): Promise<Page<WaitRecord>> {
  const { scope, request, limits } = prepared;
  const { bytes, scan, limit } = limits;
  const { signal, cursor, ...query } = request;
  const fail = (reason: Page<WaitRecord>["unavailable"]) => boundedPage(emptyPage(scope, reason), bytes);
  if (signal?.aborted) return fail("cancelled");
  const context = signal ? withAbortSignal(signal, seat.own) : seat.own;
  const root = execution(scope);
  const head = () => seat.harness.snapshot(INDEX, root, context);
  const index = await head();
  if (signal?.aborted) return fail("cancelled");
  const high = Number(index?.high);
  if (!index || !positive(high) || !positive(Number(index.change))) return fail(cursor ? "stale" : "unknown");
  const asOf = String(index.change);
  if (query.at !== undefined && query.at !== asOf) return fail("stale");
  const binding = digest([scope, query, { bytes, scan, limit, asOf, high }]);
  const sign = (at: number) => at + "." + createHmac("sha256", limits.cursorKey).update(binding + "." + at).digest("base64url");
  const start = Number(query.after ?? 0);
  const last = query.before === undefined ? high : Number(query.before) - 1;
  const initial = cursor === undefined ? start : Number(cursor.slice(0, -macLength - 1));
  let at = initial;
  if (start > last || last > high || (cursor !== undefined &&
    (at <= start || at >= last || !timingSafeEqual(Buffer.from(cursor), Buffer.from(sign(at)))))) return fail("stale");
  const { next: _next, more: _more, ...base } = emptyPage(scope);
  const page = { ...base, asOf, oldest: "1", high: String(high) };
  const result = (through: number): Page<WaitRecord> => ({
    ...page, through: through ? String(through) : null,
    ...(through < last ? { more: true, next: sign(through) } : { more: false }),
  });
  const seqs = query.seqs && new Set(query.seqs);
  const agent = query.agent === undefined ? undefined : digest(query.agent);
  let used = 0;
  const room = () => bytes - used - size({ ...result(at + 1), items: [], gaps: [] });
  for (let visited = 0; at < last && visited < scan && page.items.length < limit; visited++) {
    if (signal?.aborted) return fail("cancelled");
    const link = await seat.harness.snapshot(POSITION, digest([root, at + 1]), context);
    if (signal?.aborted) return fail("cancelled");
    const free = room();
    let reason: "unknown" | "overloaded" = "unknown";
    if (typeof link?.key === "string" && typeof link.bytes === "number" && positive(link.bytes)) {
      if ((agent !== undefined && link.agent !== agent) || (seqs && !seqs.has(at + 1))) {
        if (free < 0) break;
        at++;
        continue;
      }
      const cost = link.bytes + (page.items.length ? 1 : 0);
      if (cost <= free) {
        const doc = await seat.harness.snapshot(WAIT, link.key, context);
        if (signal?.aborted) return fail("cancelled");
        const row = (doc?.state as unknown as WaitState | undefined)?.record;
        if (row) {
          if (doc?.change !== link.change || doc?.position !== at + 1 || size(row) !== link.bytes) return fail("stale");
          used += cost;
          page.items.push(row);
          at++;
          continue;
        }
      } else {
        if (page.items.length || page.gaps.length) break;
        reason = "overloaded";
      }
    }
    const gap = { from: String(at + 1), to: String(at + 1), reason };
    const cost = size(gap) + (page.gaps.length ? 1 : 0);
    if (cost > free) break;
    used += cost;
    page.gaps.push(gap);
    at++;
  }
  if (signal?.aborted) return fail("cancelled");
  if (at < last && at === initial) return fail("overloaded");
  const confirmed = await head();
  if (signal?.aborted) return fail("cancelled");
  if (confirmed?.change !== index.change || confirmed?.high !== high) return fail("stale");
  const out = result(at);
  return size(out) <= bytes ? out : fail("overloaded");
}
