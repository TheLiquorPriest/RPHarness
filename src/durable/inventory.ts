// §5.recovery. The host owns the account lease and the physical enrollment.
// Only the writer in Seats can witness its own Pi recovery checks. A cold
// reader inspects existing checkpoints without opening or recovering a Seat.
// Pi's openNodeSqliteStorage can create its target. For an exclusive birth
// give its SqliteStorage the same Chord adapter over an existing-only open.
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import type { Cursor, DocumentRecord, Storage } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { hash } from "../artifacts/declarations";
import { reservations, type Reservation } from "../artifacts/store";
import type { AssignmentLocator, AuthorityPort, DurablePort, EffectIntent, HostUserScope, TrustedScope, WriterWork } from "../contract";
import type { Operation } from "../evidence/operations";
import { bounded, effect, isRef, key, sequence } from "../evidence/storage";
import type { Effect } from "../evidence/transaction";
import { openSeatStore, type Seat } from "./seat";
import { placeOf, reserveClosed, writerAt } from "./seats";
import { requireBunFloor } from "./sqlite";
import { coldWork, type Comparison } from "./work-observation";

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

function placement(hold: Pick<WriterHold, "current">) {
  const current = hold.current();
  requireProof(current && Object.hasOwn(current, "chat") && typeof current.barred === "boolean");
  const { barred, ...enrollment } = current;
  return { barred, enrollment };
}

/** Initialize only the host's exclusive empty reservation. The host must
 * still observe the closed file and verify its empty tail before issue. */
export async function initializeWriter(port: DurablePort, hold: Pick<WriterHold, "current">, signal: AbortSignal): Promise<void> {
  requireBunFloor();
  signal.throwIfAborted();
  const { current } = hold;
  const { file: locate, earlier: previous, earlierSessions } = port;
  const first = structuredClone(placement(hold));
  const { scope, chat, session, store, writer, attempt, history, earlier, file } = first.enrollment;
  const { user, host, principal, generation, grant } = scope;
  requireProof(first.barred && !port.readOnly && earlier === false && Array.isArray(history) && !history.length &&
    [host, user, principal, generation, session, store, writer, attempt, grant.space, grant.kind, grant.id, grant.rev, grant.digest].every(id) &&
    (grant.part === undefined || id(grant.part)) && (chat === undefined || id(chat)) &&
    typeof file.dev === "bigint" && typeof file.ino === "bigint");
  const owner = { user, chat, session };
  function held() {
    signal.throwIfAborted();
    requireProof(hold.current === current && isDeepStrictEqual(placement(hold), first) &&
      hold.current === current && !port.readOnly && port.file === locate &&
      port.earlierSessions === earlierSessions && port.earlier === previous);
    signal.throwIfAborted();
  }
  const path = await placeOf(port, owner);
  held();
  requireProof(isAbsolute(path) && realpathSync.native(path) === path);
  const release = reserveClosed(path);
  try {
    const birth = lstatSync(path, { bigint: true });
    function check(empty: boolean) {
      held();
      const now = lstatSync(path, { bigint: true });
      requireProof(now.isFile() && now.nlink === 1n && now.dev === file.dev && now.ino === file.ino &&
        now.birthtimeNs === birth.birthtimeNs && realpathSync.native(path) === path &&
        (empty ? now.size === 0n && now.ctimeNs === birth.ctimeNs : now.size > 0n) &&
        ["-wal", "-shm", "-journal"].every(ext => !lstatSync(path + ext, { throwIfNoEntry: false })));
      return now.ctimeNs;
    }
    async function verify(empty: boolean, stamp: bigint) {
      requireProof(check(empty) === stamp);
      if (chat !== undefined) {
        const roots = await port.earlierSessions({ user, chat });
        requireProof(check(empty) === stamp && Array.isArray(roots) && !roots.length);
      }
      requireProof(await placeOf(port, owner) === path);
      requireProof(check(empty) === stamp);
    }
    await verify(true, birth.ctimeNs);
    check(true);
    const closed = await initializeStorage(path, check);
    await verify(false, closed);
    requireProof(check(false) === closed);
  } catch {
    signal.throwIfAborted();
    throw new Error("unavailable");
  } finally { release(); }
}

async function initializeStorage(path: string, check: (empty: boolean) => bigint) {
  const raw = new DatabaseSync(pathToFileURL(path).href + "?mode=rw", { timeout: 0 });
  try {
    // The first page is SQLite's incremental-vacuum header. Keep the
    // unissued schema's rollback journal in memory and prevent spill. No
    // SQLite sidecar may be supplied across an async boundary.
    check(true);
    raw.exec("PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=MEMORY; PRAGMA cache_spill=OFF; PRAGMA auto_vacuum=INCREMENTAL");
    const header = check(false);
    // Chord awaits Pi's migration callback before issuing COMMIT. Check
    // inside SQLite at that boundary, always permitting rollback.
    raw.setAuthorizer((action, kind) => {
      if (action === constants.SQLITE_TRANSACTION && kind !== "ROLLBACK") {
        try { requireProof(check(false) === header); }
        catch { return constants.SQLITE_DENY; }
      }
      return constants.SQLITE_OK;
    });
    const storage = await SqliteStorage.open(new NodeSqliteDatabase(raw));
    let stamp: bigint;
    try {
      check(false);
      raw.setAuthorizer(null);
      // Take the WAL lock as on a Seat's first open. Chord checkpoints
      // and releases this same connection synchronously on idle close.
      raw.exec("PRAGMA journal_mode=WAL; BEGIN EXCLUSIVE; COMMIT");
      stamp = lstatSync(path, { bigint: true }).ctimeNs;
    } finally { await storage.close(context); }
    requireProof(check(false) === stamp);
    return stamp;
  } finally {
    if (raw.isOpen) raw.close();
  }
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
  type Target = { subject: Enrollment; active(): ReturnType<typeof opened>; invocation?: symbol };
  const parent: Target = { subject: first, active: () => sample()?.barred === false ? opened() : undefined };
  let comparing = false;
  function compare(target: Target, query: Comparison) {
    if (comparing || earlier || signal.aborted) return "unknown";
    comparing = true;
    try {
      bounded(query, 512 * 1024);
      const requested = structuredClone(query);
      const seat = target.active();
      if (!seat || signal.aborted) return "unknown";
      const state = seat.instance ? seat.compareWork?.(target.subject, requested) :
        requested.kind === "reporter" ? undefined : coldWork(real, target.subject, requested);
      if (!isDeepStrictEqual(query, requested)) return "unknown";
      const after = target.active();
      if (!state || state === "unknown" || !after || after.instance !== seat.instance || signal.aborted) return "unknown";
      if (state !== "completed") {
        if (!seat.instance || target.invocation && target.invocation !== seat.instance ||
            parent.invocation && parent.invocation !== seat.instance) return "unknown";
        target.invocation = seat.instance;
      }
      return state;
    } catch { return "unknown" as const; }
    finally { comparing = false; }
  }
  function comparisons(target: Target) {
    return {
      work(query: WriterWork): "live" | "completed" | "unknown" {
        const result = compare(target, query);
        return typeof result === "string" ? result : "unknown";
      },
      reporter(locator: AssignmentLocator): { kind: "reporter"; task: number; conversation: number } | undefined {
        const result = compare(target, { kind: "reporter", locator });
        return typeof result === "object" ? result : undefined;
      },
    };
  }
  const observer = {
    current: () => sample() && opened() ? { ...identity } : undefined,
    check(task: Task): "owned" | "unknown" {
      const seat = sample() && opened();
      const proof = seat?.proof?.key;
      return !earlier && seat?.instance && proof && index(proof.task) && index(proof.conversation) &&
        ["generation", "reporter", "listen"].includes(proof.kind) && isDeepStrictEqual(task, proof) ? "owned" : "unknown";
    },
    ...comparisons(parent),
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

  /** Compare one additional Talk on the enrolled chat. The host holds the
   * signed membership independently, withdraws it synchronously on loss
   * and rechecks after publication before letting the member act. */
  function alias(member: {
    current(): (NonNullable<ReturnType<WriterHold["current"]>> & { origin: { kind: "talk"; opened: number } }) | undefined;
  }): { writer: typeof observer; close(): void } | undefined {
    if (!id(chat) || earlier !== false || !id(attempt) || signal.aborted || scanning || sampling || comparing) return;
    try {
      if (sample()?.barred !== false) return;
      const { current } = member;
      const initial = structuredClone(member.current());
      if (!initial || !id(initial.session) || initial.session === session || initial.origin?.kind !== "talk" ||
          !index(initial.origin.opened)) return;
      const name = initial.session;
      const subject = { ...first, session: name };
      if (!isDeepStrictEqual(initial, { ...subject, barred: false, origin: { kind: "talk", opened: initial.origin.opened } })) return;
      const memberId = { store };
      let held = true, checking = false;
      function close() { held = false; }
      function active(identityOnly = false) {
        if (sampling || !held || !live || signal.aborted) return;
        if (checking) { close(); return; }
        checking = true;
        try {
          const now = member.current === current && member.current();
          if (now && typeof now.barred === "boolean" && isDeepStrictEqual(now, { ...initial, barred: now.barred }) &&
              sample()?.barred === now.barred && current === member.current && live && held && !signal.aborted) {
            // A later barred refresh must still verify the physical identity.
            // It cannot inspect work or obtain an active proof here.
            if (now.barred && !identityOnly) return;
            // A different member's temporary inspection cannot speak for
            // this member and does not withdraw its signed enrollment.
            return writerAt(port, real, { ...owner, session: name }, file, memberId);
          }
        } catch { /* An invalid member cannot retire its peers. */ }
        finally { checking = false; }
        close();
      }
      const start = active();
      if (!start || start.instance && parent.invocation && start.instance !== parent.invocation) return;
      const target: Target = { subject, active, invocation: parent.invocation ?? start.instance };
      const writer: typeof observer = {
        current() {
          const before = active(true);
          const after = before && active(true);
          return after && after.instance === before.instance ? { ...identity, session: name } : undefined;
        },
        check(task) {
          const seat = active();
          const proof = seat?.proof;
          if (!seat?.instance || proof?.owner.session !== name || observer.check(task) !== "owned" ||
              target.invocation && target.invocation !== seat.instance ||
              parent.invocation && parent.invocation !== seat.instance) return "unknown";
          const after = active();
          if (after?.instance !== seat.instance || after.proof !== proof) return "unknown";
          target.invocation = seat.instance;
          return "owned";
        },
        interrupted(run) {
          const seat = active();
          if (!seat || seat.instance || seat.proof?.owner.session !== name || !observer.interrupted(run)) return false;
          const after = active();
          return !!after && !after.instance && after.proof === seat.proof;
        },
        ...comparisons(target),
      };
      return { writer, close };
    } catch { return; }
  }
  return { writer: observer, pending, alias, close() { live = false; } };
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
