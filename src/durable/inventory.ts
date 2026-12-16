// §5.recovery. The host owns the account lease and the physical enrollment.
// Only the writer in Seats can witness its own Pi recovery checks. A cold
// reader inspects existing checkpoints without opening or recovering a Seat.
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Cursor, DocumentRecord, Storage } from "@earendil-works/pi-durable";
import { hash } from "../artifacts/declarations";
import { reservations, type Reservation } from "../artifacts/store";
import type { AuthorityPort, DurablePort, EffectIntent, HostUserScope, TrustedScope } from "../contract";
import type { Operation } from "../evidence/operations";
import { effect, isRef, key, sequence } from "../evidence/storage";
import type { Effect } from "../evidence/transaction";
import { openSeatStore, type Seat } from "./seat";
import { placeOf, writerAt } from "./seats";

type Enrollment = {
  scope: HostUserScope;
  chat: string | undefined;
  session: string;
  store: string;
  writer: string;
  attempt?: string;
  earlier?: boolean;
  history: readonly string[];
  file: { dev: bigint; ino: bigint };
};

/** Independent host facts. Withdraw synchronously before any change of
 * enrollment or loss of exclusivity. Keep admission barred throughout
 * discovery. original resolves only approvals for this physical store. */
export interface WriterHold {
  current(): (Enrollment & { barred: boolean }) | undefined;
  original(op: string, index: number): TrustedScope | undefined;
}

type Memo = { op: string; index: number };
type Task = Parameters<NonNullable<ReturnType<NonNullable<AuthorityPort["seat"]>>>["check"]>[0];
const id = (s: unknown): s is string => typeof s === "string" && !!s.trim() && s.isWellFormed() && !s.includes("\0");
const index = (n: number) => Number.isSafeInteger(n) && n >= 0;
const order = (a: Memo, b: Memo) => a.op === b.op ? a.index - b.index : a.op < b.op ? -1 : 1;
const size = (store: string, op: string) => Buffer.byteLength(store) + Buffer.byteLength(op) + 8;

function requireProof(ok: unknown): asserts ok {
  if (!ok) throw new Error("unavailable");
}

function placement(hold: WriterHold) {
  const current = hold.current();
  requireProof(current && Object.hasOwn(current, "chat") && typeof current.barred === "boolean");
  const { barred, ...enrollment } = current;
  return { barred, enrollment };
}

/** Host startup only. Install the same durable port on the harness. Keep
 * the original writer through activation and revoke it with close(). */
export async function observeWriter(port: DurablePort, hold: WriterHold, signal: AbortSignal) {
  signal.throwIfAborted();
  const { enrollment: first, barred } = structuredClone(placement(hold));
  const { scope, chat, session, store, writer, history, file, earlier, attempt } = first;
  const { user, generation } = scope;
  requireProof(barred && !port.readOnly && [scope.host, user, scope.principal, generation, session, store, writer].every(id) &&
    id(scope.grant.space) && isRef(scope.grant, scope.grant.space) && (chat === undefined || id(chat)) &&
    (attempt === undefined || id(attempt)) && (earlier === undefined || typeof earlier === "boolean" && (!earlier || !!chat)) &&
    Array.isArray(history) && history.every(id) && typeof hold.original === "function");
  const generations = new Set([...history, generation]);
  requireProof(generations.size === history.length + 1);
  const owner = { user, chat, session };
  const { current, original } = hold;
  const resolve = earlier ? port.earlier : port.file;
  const locate = () => earlier ? port.earlier({ ...owner }) : placeOf(port, owner);
  const path = await locate();
  signal.throwIfAborted();
  requireProof(isAbsolute(path));
  const real = realpathSync.native(path);
  let live = true, sampling = false;
  function sample() {
    if (!live) return;
    if (sampling) { live = false; return; }
    sampling = true;
    try {
      const now = placement(hold);
      const st = lstatSync(path, { bigint: true });
      if (live && !port.readOnly && current === hold.current && original === hold.original &&
          resolve === (earlier ? port.earlier : port.file) && isDeepStrictEqual(first, now.enrollment) &&
          st.isFile() && st.size > 0n && st.nlink === 1n && st.dev === file.dev && st.ino === file.ino &&
          realpathSync.native(path) === real)
        return now;
    } catch { /* No proof survives withdrawal or replacement. */ }
    finally { sampling = false; }
    live = false;
  }
  // Object identity belongs to this enrollment, even when an identical
  // store is enrolled again on the same physical file.
  const observerId = { store };
  const opened = () => writerAt(port, real, owner, file, observerId);
  requireProof(sample()?.barred && opened());
  const identity = { ...owner, generation, store, writer, ...(attempt === undefined ? {} : { attempt }) };
  const observer = {
    current: () => sample() && opened() ? { ...identity } : undefined,
    check(task: Task): "owned" | "unknown" {
      const seat = sample() && opened();
      const proof = seat?.proof?.key;
      return !earlier && seat?.instance && proof && index(proof.task) && index(proof.conversation) &&
        ["generation", "reporter", "listen"].includes(proof.kind) && isDeepStrictEqual(task, proof) ? "owned" : "unknown";
    },
    interrupted(run: string) {
      const seat = sample() && opened();
      // RunRecords asks on its own persisted entry only while its writer is absent.
      return !earlier && id(run) && !seat?.instance && seat?.proof?.run === run;
    },
  };

  let scanning = false;
  let continuation: { generation: string; instance: symbol | undefined; last: Memo } | undefined;
  async function pending(forGeneration: string, after: Memo | undefined, rows: number, bytes: number, cancel: AbortSignal) {
    cancel.throwIfAborted();
    const previous = after === undefined ? undefined : continuation;
    requireProof(!scanning && generations.has(forGeneration) && index(rows) && rows && index(bytes) && bytes &&
      (after === undefined || previous?.generation === forGeneration && isDeepStrictEqual(previous.last, after)));
    continuation = undefined;
    // The file and enrollment can outlive a Pi opening. Never resume its
    // scan on another writer, or switch between a writer and a cold read.
    const initial = opened();
    requireProof(initial && (!initial.instance || initial.seat && !earlier) &&
      (!previous || previous.instance === initial.instance));
    const { instance } = initial;
    let active: Seat | undefined;
    function check() {
      cancel.throwIfAborted();
      requireProof(sample()?.barred && !active?.closing);
      const now = opened();
      requireProof(now && now.instance === instance);
    }
    scanning = true;
    try {
      check();
      requireProof(await locate() === path);
      check();
      const request: Inspection = { first, generations, forGeneration, after: previous?.last, rows, bytes, check,
        original: (op, n) => original.call(hold, op, n) };
      const inspect = async () => {
        if (initial.seat) {
          active = await initial.seat;
          check();
          return active.pendingRecovery(request);
        }
        const { storage } = await openSeatStore({ file: real, inspect: true, readOnly: true, busyTimeoutMs: 0 });
        try { return await inspectPending(storage, request); }
        finally { await storage.close(context); }
      };
      const result = await inspect();
      requireProof(await locate() === path);
      check();
      if (!result.done) continuation = { generation: forGeneration, instance, last: { ...result.items.at(-1)! } };
      return result;
    } catch {
      cancel.throwIfAborted();
      throw new Error("unavailable");
    } finally { scanning = false; }
  }
  return { writer: observer, pending, close() { live = false; } };
}

export type Inspection = {
  first: Enrollment;
  generations: ReadonlySet<string>;
  forGeneration: string;
  after?: Memo;
  rows: number;
  bytes: number;
  check(): void;
  original: WriterHold["original"];
};

// Pi orders incarnations by id. Neither a hash nor a prefix of that order
// proves a page in operation order. Retain just the earliest fitting keys,
// coalescing an operation, its current receipt and its participant pin.
export async function inspectPending(storage: Storage, request: Inspection) {
  const { first, generations, forGeneration, after, rows, bytes, check, original } = request;
  const { scope, store, chat } = first;
  const items: Memo[] = [];
  let left = bytes, excluded: Memo | undefined;
  function add(intent: EffectIntent, proof: (s: TrustedScope) => boolean) {
    check();
    const { op, index: n } = intent;
    requireProof(id(op) && index(n));
    const s = original(op, n);
    requireProof(s && Object.hasOwn(s, "chat") && s.chat === chat && s.host === scope.host && s.user === scope.user &&
      generations.has(s.generation) && s.principal === intent.actor && id(s.principal) && isRef(s.grant, s.path.space) &&
      key(s.path) === key(intent.basis.scope) && proof(s));
    check();
    const item = { op, index: n };
    if (s.generation !== forGeneration || after && order(item, after) <= 0 || excluded && order(item, excluded) >= 0) return;
    const cost = size(store, op);
    requireProof(cost <= bytes);
    const position = items.findIndex(other => order(item, other) <= 0);
    if (position >= 0 && !order(item, items[position]!)) return;
    items.splice(position < 0 ? items.length : position, 0, item);
    left -= cost;
    while (items.length > rows || left < 0) {
      excluded = items.pop()!;
      left += size(store, excluded.op);
    }
  }

  function reservation(address: string, r: Reservation) {
    const { intent, fence, decision, confirmed } = r;
    const { op, index: n } = intent;
    const namespace = hash([scope.host, scope.user, chat, fence.scope.space, fence.scope.branch]);
    requireProof(id(op) && index(n) && address === hash([namespace, op, n]) && id(r.identity) &&
      typeof confirmed === "boolean" && typeof r.local === "boolean" && id(fence.action) && id(fence.bindingRev) &&
      fence.op === op && fence.index === n && id(fence.id) && fence.id === decision.fence &&
      key(fence.scope, fence.basis) === key(intent.basis.scope, intent.basis) &&
      (decision.state === "unresolved" && !confirmed || decision.state === "aborted" && id(decision.cause) ||
       decision.state === "committed" && decision.receipt.state === "committed" && decision.receipt.op === op &&
       decision.receipt.index === n && decision.receipt.attempt === intent.origin.attempt));
    if (!confirmed) add(intent, s => hash(s) === r.identity && key(s.grant) === key(fence.grant) &&
      hash([s, intent, fence.action, fence.bindingRev]) === fence.id);
  }

  const session = { kind: "session" } as const;
  let remaining = bytes, sources = rows;
  async function read(record: DocumentRecord) {
    check();
    const { kind, key: address } = record;
    requireProof(id(address) && record.scope.kind === "session" && record.retiredAt === undefined);
    // Measure on the actual SQLite storage before materializing any content.
    const footprint = await storage.footprint?.([], context, [{ kind, key: address }]);
    check();
    requireProof(footprint && footprint.documents > 0 && footprint.bytes > 0 && footprint.bytes <= bytes);
    if (!sources || footprint.bytes > remaining) {
      await new Promise<void>(resolve => setImmediate(resolve));
      check();
      remaining = bytes;
      sources = rows;
    }
    --sources;
    remaining -= footprint.bytes;
    const doc = await storage.document(record.id, "current", context);
    check();
    requireProof(doc && doc.version === 1 && doc.deltasSinceBase === 0 && isDeepStrictEqual(record, doc.record));
    return doc.value;
  }

  async function evidence(address: string, raw: unknown) {
    requireProof(typeof raw === "string");
    if (!raw) return;
    const row: Operation | Effect | { invocation: string; op: string } | string = JSON.parse(raw);
    if (typeof row === "string") {
      requireProof(/^[a-f0-9]{64}$/.test(row));
    } else if ("admission" in row) {
      const { admission, fact, phase, targets } = row;
      const { op, scope: admitted, intents } = admission;
      requireProof(id(op) && address === key(store, "operation", op) && admitted.host === scope.host &&
        admitted.user === scope.user && admitted.chat === chat && id(admitted.generation) &&
        admission.invocation === key(admitted, fact.conversation, fact.task) &&
        ["reserved", "dispatched", "cancelling", "closed"].includes(phase) &&
        Array.isArray(intents) && intents.length === targets.length);
      for (const [n, intent] of intents.entries()) {
        requireProof(intent.op === op && intent.index === n && targets[n]?.target.id === intent.target &&
          key(intent.origin, intent.basis) === key(admission.work, admission.basis));
        if (phase !== "closed") add(intent, s => key(s) === key(admitted));
      }
    } else if ("intent" in row) {
      const { intent, receipt, target } = row;
      const { op, index: n } = intent;
      const current = key(store, "intent", op, n);
      requireProof(id(op) && index(n) && target.id === intent.target && sequence(receipt.seq) &&
        receipt.op === op && receipt.index === n && receipt.attempt === intent.origin.attempt);
      if (address !== current) {
        requireProof(address === key(current, receipt.seq));
        return; // immutable prior receipt
      }
      if (["pending", "staged", "uncertain"].includes(receipt.state)) {
        const owner = await storage.findDocument({ scope: session, kind: effect.definition.kind,
          key: key(current, "owner") }, "current", context);
        requireProof(owner);
        const token = (await read(owner)).value;
        requireProof(typeof token === "string");
        add(intent, s => JSON.parse(token) === key(s));
      } else requireProof(["applied", "committed", "placed", "declined", "refused", "conflict",
        "superseded", "reversed"].includes(receipt.state));
    } else requireProof(id(row.invocation) && id(row.op));
  }

  check();
  for (const kind of [reservations.definition.kind, effect.definition.kind]) {
    let cursor: Cursor | undefined;
    do {
      check();
      const limit = Math.min(64, rows);
      const page = await storage.scanDocuments({ scope: session, at: "current", kind }, limit, cursor, context);
      requireProof(page.items.length <= limit && (page.next === undefined || page.items.length && page.next !== cursor));
      for (const record of page.items) {
        requireProof(record.kind === kind);
        const doc = await read(record);
        if (kind === effect.definition.kind) await evidence(record.key!, doc.value);
        else if (doc.data !== null) reservation(record.key!, doc.data as unknown as Reservation);
      }
      cursor = page.next;
      if (cursor !== undefined) {
        await new Promise<void>(resolve => setImmediate(resolve));
        remaining = bytes;
        sources = rows;
      }
    } while (cursor !== undefined);
  }
  check();
  // Recovery may consume this entire page. Only the next complete scan
  // strictly beyond its last key can attest that nothing follows it.
  return { items, done: items.length === 0 };
}
