// §5.revisions. Pi Durable session documents keep immutable rows and small seek indexes.
// A reader uses snapshots only. A writer always uses the caller's Pi transaction.
import { createHash } from "node:crypto";
import { defineDocFamily, type Tx } from "@earendil-works/pi-durable";
import type { ReleaseCut, Sequence, TrustedScope, Ref, Basis, SourceNote, ScopeRef, EvidencePort, EffectIntent, Delivery } from "../contract/evidence";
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
  | { action: "publish" | "receive"; event: WorkEvent }
  | { action: "inspect"; ref: Ref };

export interface EvidenceHost {
  hold(scope: TrustedScope): Promise<HeldSeat>;
  store(scope: TrustedScope): string;
  port: EvidencePort;
  // Current local authorization, including store, producer, grant, path and generation.
  // Must run synchronously even on the mutation line. No session reads here.
  allows(scope: TrustedScope, access: Access): boolean;
  current(scope: TrustedScope, basis: Basis): boolean;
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
  return key(store, scope.host, scope.user, scope.chat, scope.principal, scope.path.space);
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
export type Read = <T>(family: Family, id: string) => Promise<T | undefined>;

export function snapshot(seat: Seat): Read {
  return async (token, id) => {
    const row = await seat.harness.snapshot(token, id, seat.own);
    return row?.value ? JSON.parse(row.value) : undefined;
  };
}

export class Documents {
  constructor(readonly tx: Tx) {}

  read: Read = async (token, id) => {
    const row = await this.tx.doc(token, id, null);
    return row.value ? JSON.parse(row.value) : undefined;
  };

  async put(token: Family, id: string, value: unknown, replace = false): Promise<boolean> {
    const row = await this.tx.doc(token, id, null);
    const data = canonical(value);
    if (row.value === data) return false;
    check(replace || !row.value);
    row.value = data;
    return true;
  }

  async append<T>(list: string, item: T): Promise<number> {
    const n = (await this.read<number>(index, list) ?? 0) + 1;
    check(Number.isSafeInteger(n));
    await this.put(index, key(list, n), item);
    await this.put(index, list, n, true);
    return n;
  }
}

export function valid(host: EvidenceHost, scope: TrustedScope, access: Access): boolean {
  return Object.hasOwn(scope, "chat") && !!scope.host && !!scope.user && !!scope.principal && !!scope.path.space
    && !!scope.path.branch && !!scope.path.epoch && !!scope.generation && !!host.store(scope) && host.allows(scope, access) === true;
}

export async function held<T>(host: EvidenceHost, scope: TrustedScope, fn: (seat: Seat) => Promise<T>): Promise<T> {
  const hold = await host.hold(scope);
  try {
    return await fn(hold.seat);
  } finally {
    await hold.letGo();
  }
}
