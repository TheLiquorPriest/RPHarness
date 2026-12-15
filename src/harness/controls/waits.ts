// §5.1. A Pi session document per cause, shared by registration, progress,
// question delivery and termination. The order index carries no second wait.
import { createHmac } from "node:crypto";
import type { Tx } from "@earendil-works/pi-durable";
import type { Page, PageRequest, PlayerAsk, RunView, RunWait, TrustedScope, WaitRecord, WaitView } from "../../contract";
import type { Seat } from "../../durable/seat";
import { plainJson } from "../../durable/said";
import { digest, execution, family, named } from "./identity";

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

export async function readWait(seat: Seat, scope: TrustedScope, id: string): Promise<WaitState | undefined> {
  const doc = await seat.harness.snapshot(WAIT, digest([execution(scope), id]), seat.own);
  const state = doc?.state as unknown as WaitState | undefined;
  const w = state?.record;
  if (!w || w.ended !== undefined || w.reason.on !== "player" || !w.agent) return state;
  const link = await seat.harness.snapshot(QUESTION, questionKey(scope, w.run, w.agent.id, w.reason.call, w.rev), seat.own);
  if (!link?.ask || link.id !== w.id) return undefined;
  return { record: w, ask: link.ask as unknown as PlayerAsk };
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
      || ask.rev !== w.rev || ask.at !== w.since || ask.call !== w.reason.call || ask.agent.id !== w.agent.id || ask.state !== "open"))) return false;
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
  if (!was) index.high = doc.position = Number(index.high ?? 0) + 1;
  // Locate/filter without loading potentially large joins or player text.
  const position = await tx.doc(POSITION, digest([root, doc.position]), null);
  position.key = digest([root, w.id]);
  position.agent = w.agent ? digest(w.agent.id) : null;
  position.bytes = Buffer.byteLength(JSON.stringify(w));
  index.change = Number(index.change ?? 0) + 1;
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

function position(text: string | undefined, fallback: number) {
  if (text === undefined) return fallback;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 0 && String(n) === text ? n : NaN;
}

/** Fail stale on a concurrent change rather than mixing cuts. Positions count
 * visited causes, including filtered and individually oversized records. */
export async function waitPage(seat: Seat, scope: TrustedScope, request: PageRequest, limits: WaitLimits): Promise<Page<WaitRecord>> {
  const { signal, cursor, ...query } = request;
  const fail = (why: Page<WaitRecord>["unavailable"]) => emptyPage(scope, why);
  const root = execution(scope);
  const head = () => seat.harness.snapshot(INDEX, root, seat.own);
  const index = await head();
  if (!index?.change) return fail(cursor ? "stale" : "unknown");
  const asOf = String(index.change);
  const high = Number(index.high);
  const scan = Math.min(limits.scan, request.scan ?? limits.scan);
  const limit = Math.min(limits.limit, request.limit ?? limits.limit);
  const bytes = Math.min(limits.bytes, request.bytes ?? limits.bytes);
  if (![scan, limit, bytes].every((n) => Number.isSafeInteger(n) && n > 0) || !limits.cursorKey.byteLength) return fail("overloaded");
  if (query.at !== undefined && query.at !== asOf) return fail("stale");
  if (query.seqs && query.seqs.length > scan) return fail("overloaded");
  const binding = digest([scope, query, asOf]);
  const sign = (at: number) => at + "." + createHmac("sha256", limits.cursorKey).update(binding + "." + at).digest("base64url");
  let at = position(cursor?.split(".")[0] ?? query.after, 0);
  const last = Math.min(high, position(query.before, high + 1) - 1);
  if (!Number.isSafeInteger(at) || !Number.isSafeInteger(last) || (cursor !== undefined && cursor !== sign(at))) return fail("stale");
  const { next: _next, more: _more, ...base } = emptyPage(scope);
  const page = { ...base, asOf, oldest: "1", high: String(high) };
  const result = (through: number): Page<WaitRecord> => ({
    ...page, through: through ? String(through) : null,
    ...(through < last ? { more: true, next: sign(through) } : { more: false }),
  });
  const seqs = query.seqs && new Set(query.seqs);
  const agent = query.agent === undefined ? undefined : digest(query.agent);
  let room = bytes - Buffer.byteLength(JSON.stringify(result(at))) - 2 * String(high).length;
  if (room <= 0) return fail("overloaded");
  for (let visited = 0; at < last && visited < scan && page.items.length < limit; visited++) {
    if (signal?.aborted) return fail("cancelled");
    const link = await seat.harness.snapshot(POSITION, digest([root, at + 1]), seat.own);
    let reason: "unknown" | "overloaded" = "unknown";
    if (typeof link?.key === "string" && typeof link.bytes === "number") {
      if ((agent !== undefined && link.agent !== agent) || (seqs && !seqs.has(at + 1))) {
        at++;
        continue;
      }
      if (link.bytes + 1 <= room) {
        const doc = await seat.harness.snapshot(WAIT, link.key, seat.own);
        const row = (doc?.state as unknown as WaitState | undefined)?.record;
        if (row) {
          page.items.push(row);
          room -= link.bytes + 1;
          at++;
          continue;
        }
      } else {
        if (page.items.length || page.gaps.length) break;
        reason = "overloaded";
      }
    }
    const gap = { from: String(at + 1), to: String(at + 1), reason };
    const cost = Buffer.byteLength(JSON.stringify(gap)) + 1;
    if (cost > room) {
      if (!page.items.length && !page.gaps.length) return fail("overloaded");
      break;
    }
    room -= cost;
    page.gaps.push(gap);
    at++;
  }
  if (signal?.aborted) return fail("cancelled");
  return (await head())?.change === index.change ? result(at) : fail("stale");
}
