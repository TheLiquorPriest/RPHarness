// §5.revisions. Pi Durable session documents keep immutable rows and small seek indexes.
// A reader uses snapshots only. A writer always uses the caller's Pi transaction.
import { createHash } from "node:crypto";
import { defineDocFamily, type Tx } from "@earendil-works/pi-durable";
import type { Receipt, ReleaseCut, Sequence, TrustedScope, Ref, Basis, SourceNote, ScopeRef, EvidencePort, EffectIntent, Delivery, DeliveryPacket } from "../contract/evidence";
import type { Fence, FenceDecision } from "../contract/contracts";
import type { WorkEvent, WorkRef } from "../contract/work";
import type { HeldSeat } from "../durable/seats";
import type { Seat } from "../durable/seat";

export type Access =
  | { action: "carry"; cut: ReleaseCut }
  | { action: "coverage"; work: WorkRef; recipient: string; request?: string }
  | { action: "delivery"; work: WorkRef; delivery: Delivery }
  | { action: "range"; ref: Ref; field: string }
  | { action: "refresh"; changed: readonly Ref[] }
  | { action: "notes"; reader: string; refs: readonly Ref[] }
  | { action: "note"; reader: string; note: SourceNote }
  | { action: "record"; value: unknown }
  | { action: "effect" | "receipt"; intent: EffectIntent }
  | { action: "outbox"; publish: boolean; event?: WorkEvent }
  | { action: "publish"; event: WorkEvent; packet?: DeliveryPacket }
  | { action: "receive"; event: WorkEvent }
  | { action: "recover"; op: string }
  | { action: "inspect"; ref: Ref };

export interface EvidenceHost {
  readonly custody?: string;
  hold(scope: TrustedScope): Promise<HeldSeat>;
  store(scope: TrustedScope): string;
  port: EvidencePort;
  // Current local authorization, including store, producer, grant, path and generation.
  // Must run synchronously even on the mutation line. No session reads here.
  allows(scope: TrustedScope, access: Access): boolean;
  current(scope: TrustedScope, basis: Basis): boolean;
  // Synchronous projections of trusted producer records. Never accept an id alone.
  confirms(scope: TrustedScope, proof:
    | { event: WorkEvent }
    | { part: import("./request").RequestPart; recipient: string; conversation: number }
    | { alternative: Ref; source: Ref; field: string; recipient: string }
    | { note: SourceNote; reader: string; origin: NoteOrigin }
    | { cut: ReleaseCut }
    | { intent: EffectIntent; receipt: Receipt }, tx?: Tx): boolean;
  // A recovery lease authenticates one exact remote decision and destination.
  committed?(scope: TrustedScope, intent: EffectIntent, fence: Fence, receipt: Receipt): boolean;
  // The local coordinator must persist its decision inside the effect's Pi transaction.
  decide?(scope: TrustedScope, fence: Fence, decision: Extract<FenceDecision, { state: "committed" }>, tx: Tx): Promise<void>;
  // Newest first. Each step is an authenticated reader incarnation and a visible attempt.
  lineage(scope: TrustedScope, reader: string): readonly NoteOrigin[];
  limits(scope: TrustedScope): { rows: number; bytes: number; scan: number; chunk: number };
  cursorKey: Uint8Array;
  now(): number;
}

export type NoteOrigin = { session: string; author: string; path: ScopeRef; incarnation: string; through?: Sequence };

export function noteList(root: string, reader: string, origin: NoteOrigin, source: Ref): string {
  const { through: _through, ...identity } = origin;
  return key(root, reader, identity, source);
}

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// Canonical JSON at the evidence boundary. A missing optional property is absent on disk too.
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === "number" && !Number.isFinite(v)) throw new Error("invalid_number");
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    return Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]]));
  });
}

export function key(...parts: unknown[]): string {
  return digest(canonical(parts));
}

export function partition(scope: TrustedScope, store: string): string {
  return key(store, scope.host, scope.user, scope.chat, scope.principal, scope.path, scope.generation);
}

export function check(ok: unknown, code = "conflict"): asserts ok {
  if (!ok) throw new Error(code);
}

function family(kind: string) {
  return defineDocFamily<{ value: string }, null>({
    kind: "rph.evidence-" + kind, version: 1, scope: "session", family: true,
    initial: () => ({ value: "" }),
    checkpointWhen: () => true,
  });
}

export const revision = family("revision");
export const dependency = family("dependency");
export const delivery = family("delivery");
export const note = family("note");
export const field = family("field");
export const effect = family("effect");
export const outbox = family("outbox");
export const inbox = family("inbox");
export const index = family("index");
export const cut = family("cut");

type Family = ReturnType<typeof family>;
export type Read = (<T>(family: Family, id: string) => Promise<T | undefined>) & { budget: Budget };

export function isRef(ref: Ref, space: string) {
  return ref?.space === space && [ref.id, ref.kind, ref.rev, ref.digest].every(s => typeof s === "string" && s.length > 0)
    && (ref.part === undefined || typeof ref.part === "string" && !!ref.part);
}

export const sequence = (s: unknown): s is Sequence => typeof s === "string" && /^(0|[1-9]\d*)$/.test(s);

// Bound untrusted structures before hashing, sorting or expanding them. The document
// allowance is shared across the entire traversal, including misses and filtered rows.
export function bounded(value: unknown, bytes: number) {
  check(Number.isSafeInteger(bytes) && bytes > 0, "overloaded");
  const visit = (v: unknown, depth: number) => {
    check(depth < 64 && --bytes >= 0, "overloaded");
    if (typeof v === "string") {
      check(v.length <= bytes && (bytes -= Buffer.byteLength(v)) >= 0, "overloaded");
    } else if (typeof v === "number") check(Number.isFinite(v));
    else if (v && typeof v === "object") {
      if (Array.isArray(v)) check(v.length <= bytes, "overloaded");
      for (const k in v) {
        if (!Object.hasOwn(v, k)) continue;
        visit(k, depth + 1);
        visit((v as Record<string, unknown>)[k], depth + 1);
      }
    }
  };
  visit(value, 0);
}

export class Budget {
  #left: number;
  #bytes: number;
  readonly maximum: number;
  constructor(limits: { scan: number; bytes: number }) {
    this.#left = limits.scan;
    this.#bytes = this.maximum = limits.bytes;
    check([this.#left, this.#bytes].every(n => Number.isSafeInteger(n) && n > 0), "overloaded");
  }
  visit(count = 1) {
    check(Number.isSafeInteger(count) && count >= 0 && (this.#left -= count) >= 0, "overloaded");
  }
  get remaining() {
    return this.#left;
  }
  consume(value: unknown) {
    bounded(value, this.#bytes);
    check((this.#bytes -= Buffer.byteLength(canonical(value))) >= 0, "overloaded");
  }
  decode(raw?: string) {
    if (!raw) return;
    check(raw.length <= this.#bytes && (this.#bytes -= Buffer.byteLength(raw)) >= 0, "overloaded");
    try { return JSON.parse(raw); } catch { throw new Error("unreadable"); }
  }
}

export function snapshot(seat: Seat, budget: Budget): Read {
  return Object.assign(async (token: Family, id: string) => {
    budget.visit();
    const row = await seat.harness.snapshot(token, id, seat.own);
    return budget.decode(row?.value);
  }, { budget });
}

type Draft = {
  read<T>(): T | undefined;
  put(value: unknown, replace?: boolean): boolean;
};

export class Documents {
  readonly read: Read;
  readonly #counters = new Map<string, Promise<Draft>>();
  constructor(readonly tx: Tx, readonly budget: Budget) {
    this.read = Object.assign(async (token: Family, id: string) => {
      budget.visit();
      const row = await tx.doc(token, id, null);
      return budget.decode(row.value);
    }, { budget });
  }

  async draft(token: Family, id: string): Promise<Draft> {
    const { budget } = this;
    budget.visit();
    const row = await this.tx.doc(token, id, null);
    return {
      read: () => budget.decode(row.value),
      put(value, replace = false) {
        bounded(value, budget.maximum);
        const data = canonical(value);
        check(Buffer.byteLength(data) <= budget.maximum, "overloaded");
        if (row.value === data) return false;
        check(replace || !row.value);
        row.value = data;
        return true;
      },
    };
  }

  async put(token: Family, id: string, value: unknown, replace = false): Promise<boolean> {
    return (await this.draft(token, id)).put(value, replace);
  }

  // Only hold the live Pi counter draft for this writer. Every increment
  // reads its current value and still charges the bytes it decodes.
  counter(id: string) {
    let draft = this.#counters.get(id);
    if (!draft) {
      draft = this.draft(index, id);
      this.#counters.set(id, draft);
    }
    return draft;
  }

  async append<T>(list: string, item: T): Promise<number> {
    const counter = await this.counter(list);
    const stored = counter.read<number>();
    const prior = stored === undefined ? 0 : stored;
    check(Number.isSafeInteger(prior) && prior >= 0 && prior < Number.MAX_SAFE_INTEGER, "unreadable");
    const n = prior + 1;
    await this.put(index, key(list, n), item);
    counter.put(n, true);
    return n;
  }
}

export function valid(host: EvidenceHost, scope: TrustedScope, access: Access): boolean {
  return Object.hasOwn(scope, "chat") && (scope.chat === undefined || typeof scope.chat === "string" && !!scope.chat)
    && !!scope.host && !!scope.user && !!scope.principal && !!scope.path.space
    && isRef(scope.grant, scope.path.space) && !!scope.path.branch && !!scope.path.epoch && !!scope.generation && !!host.store(scope) && host.allows(scope, access) === true;
}

export async function held<T>(host: EvidenceHost, scope: TrustedScope, fn: (seat: Seat) => Promise<T>): Promise<T> {
  const hold = await host.hold(scope);
  try {
    return await fn(hold.seat);
  } finally {
    await hold.letGo();
  }
}
