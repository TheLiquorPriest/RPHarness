// §5.resiliency, §5.3. Pi Durable session documents have exact lookup but no ordered
// key scan. A copy-on-write tree lets a continuation seek on the same immutable cut.
// Nodes hold positions and revision keys only. A range never loads a transcript.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { defineDocFamily, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { Page, PageRequest, ReadBudget, ReadRange, TrustedScope, Unavailable } from "../contract";
import type { HeldSeat } from "./seats";
import type { Seat } from "./seat";

export interface ReadLimits {
  rows: number;
  bytes: number;
  scan: number;
  preview: number;
  chunk: number;
  ingestBytes?: number;
}
export interface ReadHost {
  hold(scope: TrustedScope): Promise<HeldSeat>;
  // Also checks the selected store, branch visibility, session, and current grant.
  allowed(scope: TrustedScope, seat: Seat, access: "summary" | "detail", target?: { run: string; generation: string }): boolean;
  limits(scope: TrustedScope): ReadLimits;
  signingKey: Uint8Array;
}

export const INDEX = defineDocFamily<JsonObject, null>({
  kind: "rph.read-index", version: 1, scope: "session", family: true,
  initial: () => ({}), checkpointWhen: () => true,
});

export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function source(scope: TrustedScope): string {
  const { space, branch, epoch, reality, scene, input, turn, attempt, take } = scope.path ?? {};
  return digest([scope.host, scope.user, scope.chat, space, branch, epoch, reality, scene, input, turn, attempt, take]);
}

export function key(...parts: unknown[]): string {
  return digest(parts);
}

export function position(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("position");
  return String(n).padStart(16, "0");
}

export function plain<T>(data: T): T {
  return JSON.parse(JSON.stringify(data));
}

export async function put(tx: Tx, id: string, data: unknown): Promise<void> {
  (await tx.doc(INDEX, id, null))["data"] = plain(data) as JsonObject;
}

export async function current<T>(tx: Tx, id: string): Promise<T | undefined> {
  const value = (await tx.doc(INDEX, id, null))["data"];
  return value === undefined ? undefined : plain(value as T);
}

export async function get<T>(seat: Seat, id: string): Promise<T | undefined> {
  return (await seat.reader.snapshot(INDEX, id, seat.own))?.["data"] as T | undefined;
}

export interface Slot { pos: string; id: string }
interface Node { leaf: boolean; slots: Slot[] }
export interface Cut {
  answers?: (number | null)[];
  active?: number;
  run?: string;
  incomplete?: Unavailable;
}
interface Root { cut?: Cut; id: string; first: string; last: string; incarnation: string }

// Structural fanout, independent of the caller's effective read limits.
const FANOUT = 32;
export async function updateTree(tx: Tx, name: string, changes: Map<string, string | null>, cut?: Cut): Promise<void> {
  const old = await current<Root>(tx, name);
  if (!changes.size) {
    if (cut && old && JSON.stringify(old.cut) !== JSON.stringify(cut)) await put(tx, name, { ...old, cut });
    return;
  }
  const save = async (leaf: boolean, slots: Slot[]): Promise<Slot[]> => {
    const children: Slot[] = [];
    for (let i = 0; i < slots.length; i += FANOUT) {
      const part = slots.slice(i, i + FANOUT);
      const id = crypto.randomUUID();
      await put(tx, id, { leaf, slots: part });
      children.push({ pos: part.at(-1)!.pos, id });
    }
    return children;
  };
  const merge = async (id: string | undefined, edits: [string, string | null][]): Promise<Slot[]> => {
    const node = id ? await current<Node>(tx, id) : { leaf: true, slots: [] };
    if (!node) throw new Error("index-node");
    if (node.leaf) {
      const rows = new Map(node.slots.map(row => [row.pos, row.id]));
      for (const [pos, value] of edits) {
        if (value === null) rows.delete(pos);
        else rows.set(pos, value);
      }
      if (id && rows.size === node.slots.length && node.slots.every(slot => rows.get(slot.pos) === slot.id)) {
        return [{ pos: node.slots.at(-1)!.pos, id }];
      }
      return save(true, [...rows.keys()].sort().map(pos => ({ pos, id: rows.get(pos)! })));
    }
    const children: Slot[] = [];
    let start = 0;
    for (const slot of node.slots) {
      let end = start;
      while (end < edits.length && (slot === node.slots.at(-1) || edits[end]![0] <= slot.pos)) end++;
      if (end === start) children.push(slot);
      else children.push(...await merge(slot.id, edits.slice(start, end)));
      start = end;
    }
    if (id && children.length === node.slots.length && children.every((child, i) => child.id === node.slots[i]!.id)) {
      return [{ pos: children.at(-1)!.pos, id }];
    }
    return save(false, children);
  };
  let level = await merge(old?.id, [...changes.keys()].sort().map(pos => [pos, changes.get(pos)!]));
  if (!level.length) {
    await tx.retireDoc(INDEX, name);
    return;
  }
  while (level.length > 1) level = await save(false, level);
  const root = level[0]!;
  if (old?.id === root.id && JSON.stringify(old.cut) === JSON.stringify(cut)) return;
  let node = (await current<Node>(tx, root.id))!;
  while (!node.leaf) node = (await current<Node>(tx, node.slots[0]!.id))!;
  await put(tx, name, { cut, id: root.id, first: node.slots[0]!.pos, last: root.pos, incarnation: old?.incarnation ?? crypto.randomUUID() });
}

// Even authenticated cursors can cross a visibility boundary. Keep the cut,
// positions and answer proofs confidential as well as bound to the query.
function secret(host: Pick<ReadHost, "signingKey">) {
  return createHash("sha256").update("rph.read.v1").update(host.signingKey).digest();
}
export function seal(host: Pick<ReadHost, "signingKey">, query: string, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret(host), iv);
  cipher.setAAD(Buffer.from(query));
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}
export function unpack<T>(host: Pick<ReadHost, "signingKey">, query: string, token: string): T | undefined {
  const raw = Buffer.from(token, "base64url");
  if (raw.length <= 28 || raw.toString("base64url") !== token) return;
  try {
    const cipher = createDecipheriv("aes-256-gcm", secret(host), raw.subarray(0, 12));
    cipher.setAAD(Buffer.from(query));
    cipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString());
  } catch { return; }
}

export function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function trusted(scope: TrustedScope) {
  const { path, grant } = scope;
  return Object.hasOwn(scope, "chat") && (scope.chat === undefined || identifier(scope.chat)) &&
    [scope.host, scope.user, scope.principal, scope.generation, grant?.space, grant?.kind, grant?.id, grant?.rev, grant?.digest,
      path?.space, path?.branch, path?.epoch].every(identifier) &&
    [path.reality, path.scene, path.input, path.turn, path.attempt, path.take].every(value => value === undefined || identifier(value));
}

// Charge JSON before cloning, joining message parts, hashing or serializing a
// tool argument. Do not materialize an array of keys or descend without bound.
export function charge(value: unknown, remaining: number, signal?: AbortSignal): number {
  const take = (item: unknown, depth: number): void => {
    signal?.throwIfAborted();
    if (remaining < 0 || depth > 64) { remaining = -1; return; }
    if (typeof item === "string") {
      if (item.length > remaining) { remaining = -1; return; }
      remaining -= size(item);
    } else if (Array.isArray(item)) {
      if (item.length > remaining) { remaining = -1; return; }
      remaining -= 2;
      for (let i = 0; i < item.length && remaining >= 0; i++) {
        if (i) remaining--;
        take(item[i], depth + 1);
      }
    } else if (item && typeof item === "object") {
      remaining -= 2;
      for (const name in item) {
        if (!Object.hasOwn(item, name)) continue;
        take(name, depth + 1);
        remaining -= 2;
        if (remaining < 0) return;
        take((item as Record<string, unknown>)[name], depth + 1);
        if (remaining < 0) return;
      }
    } else remaining -= item === undefined ? 4 : size(item);
  };
  take(value, 0);
  return remaining;
}

export function capacity(limits: ReadLimits): number {
  const bytes = limits.ingestBytes ?? limits.bytes;
  if (![bytes, limits.scan, limits.chunk, limits.bytes, limits.rows].every(n => Number.isSafeInteger(n) && n > 0) ||
      !Number.isSafeInteger(limits.preview) || limits.preview < 0 || limits.chunk < 2 || limits.chunk > bytes) throw new RangeError("limits");
  return bytes;
}

export function size(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

export function preview(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

export class Read {
  readonly bytes: number;
  readonly scan: number;
  readonly reader: string;
  constructor(readonly host: ReadHost, readonly scope: TrustedScope, readonly budget: ReadBudget, readonly envelope = 0, readonly target?: { run: string; generation: string }) {
    const limits = host.limits(scope);
    this.bytes = Math.min(limits.bytes, budget.bytes ?? limits.bytes) - envelope;
    this.scan = Math.min(limits.scan, budget.scan ?? limits.scan);
    this.reader = key(scope, scope.generation, target);
  }

  async run<T>(access: "summary" | "detail", fail: (why: Unavailable) => T, read: (seat: Seat) => Promise<T>): Promise<T> {
    const { host, scope, budget } = this;
    if (budget.signal?.aborted) return fail("cancelled");
    if (![this.bytes, this.scan].every(n => Number.isSafeInteger(n) && n > 0) || (budget.cursor?.length ?? 0) > host.limits(scope).bytes) return fail("overloaded");
    if (!trusted(scope) || !host.signingKey.length) return fail("forbidden");
    let held: HeldSeat | undefined;
    try {
      const holding = host.hold(scope);
      if (budget.signal) {
        const signal = budget.signal;
        const cancel = Promise.withResolvers<undefined>();
        const onAbort = () => cancel.resolve(undefined);
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          if (signal.aborted) onAbort();
          held = await Promise.race([holding, cancel.promise]);
          if (!held) {
            void holding.then(late => late.release(), () => {});
            return fail("cancelled");
          }
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
      } else held = await holding;
      if (!host.allowed(scope, held.seat, access, this.target) || this.reader !== key(scope, scope.generation, this.target)) return fail("forbidden");
      if (budget.signal?.aborted) return fail("cancelled");
      const answer = await read(held.seat);
      if (budget.signal?.aborted) return fail("cancelled");
      if (!host.allowed(scope, held.seat, access, this.target) || this.reader !== key(scope, scope.generation, this.target)) return fail("forbidden");
      return size(answer) <= this.bytes ? answer : fail("overloaded");
    } catch (error) {
      return fail(budget.signal?.aborted ? "cancelled" : error instanceof Error && error.message === "forbidden" ? "forbidden" : "unavailable");
    } finally {
      held?.release();
    }
  }

  page<T, P extends string | number = string>(name: string, request: PageRequest<P>, options: {
    numeric?: boolean; generation?: string; run?: string; reverse?: boolean;
    invalid?: Unavailable;
    empty?(seat: Seat): Promise<Unavailable>;
    select?(row: T, pos: string, cut?: Cut): T | undefined;
  } = {}): Promise<Page<T, P>> {
    const { scope, host } = this;
    const base = {
      scope: scope.path, generation: options.generation ?? scope.generation, epoch: scope.path?.epoch,
      asOf: "", oldest: null, high: null, through: null, items: [] as T[], gaps: [] as Page<T, P>["gaps"],
      ...(options.run ? { run: options.run } : {}),
    };
    const fail = (unavailable: Unavailable): Page<T, P> => ({ ...base, more: false, unavailable });
    if (options.invalid) return Promise.resolve(fail(options.invalid));
    if (!trusted(scope)) return Promise.resolve(fail("forbidden"));
    const limit = Math.min(host.limits(scope).rows, request.limit ?? host.limits(scope).rows);
    if (!Number.isSafeInteger(limit) || limit <= 0 || (request.seqs?.length ?? 0) > host.limits(scope).scan) return Promise.resolve(fail("overloaded"));
    const { cursor, signal, ...rest } = request;
    if (charge(rest, host.limits(scope).bytes) < 0) return Promise.resolve(fail("overloaded"));
    const valid = (p?: P) => p === undefined || (options.numeric ? typeof p === "number" && Number.isSafeInteger(p) && p >= 0 : typeof p === "string" && !!p);
    if (![request.after, request.before, request.at].every(valid) ||
        (request.after !== undefined && request.before !== undefined && request.after >= request.before) ||
        (request.at !== undefined && request.after !== undefined && request.at < request.after) ||
        (request.seqs && !request.seqs.every(n => Number.isSafeInteger(n) && n > 0))) return Promise.resolve(fail("unavailable"));
    const query = key(this.reader, name, rest, options.reverse ? "backward" : "forward");
    return this.run<Page<T, P>>(request.fields === "all" ? "detail" : "summary", fail, async seat => {
      const latest = await get<Root>(seat, name);
      const saved = cursor === undefined ? undefined : unpack<{ root: Root; pos: string }>(host, query, cursor);
      if (cursor !== undefined && (!saved || saved.root.incarnation !== latest?.incarnation)) return fail("stale");
      const root = saved?.root ?? latest;
      if (!root) return fail(options.empty ? await options.empty(seat) : "unknown");
      if (root.cut?.incomplete) return fail(root.cut.incomplete);
      const convert = (pos: string) => (options.numeric ? Number(pos) : pos) as P;
      const bound = (value?: P) => typeof value === "number" ? position(value) : value;
      const lower = bound(request.after);
      const upper = bound(request.before);
      const cut = bound(request.at);
      const reverse = options.reverse === true;
      const items: T[] = [];
      const gaps: Page<T, P>["gaps"] = [];
      let through: string | undefined;
      let visited = 0;
      let remaining = capacity(host.limits(scope));
      let content = 0;
      let previous = reverse ? undefined : saved?.pos ?? lower;
      const asOf = key(root.id, root.cut);
      const result = (more: boolean): Page<T, P> => ({
        ...base, asOf, oldest: convert(root.first), high: convert(root.last),
        through: through === undefined ? null : convert(through), items, gaps,
        ...(more && through ? { more: true, next: seal(host, query, { root, pos: through }) } : { more: false }),
      });
      // Charge the largest envelope once. AES-GCM has fixed overhead, and
      // positions never exceed the maximum slot length for numeric pages.
      through = root.last;
      const envelope = result(true);
      const overhead = size(envelope) - size(convert(root.last)) - envelope.next!.length;
      const tokenBytes = size({ root, pos: "" }) + 28;
      through = undefined;
      const excluded = (lo: string | undefined, hi: string) =>
        (lower !== undefined && hi <= lower) || (lo !== undefined && ((upper !== undefined && lo >= upper) || (cut !== undefined && lo >= cut)))
        || (saved !== undefined && (reverse ? lo !== undefined && lo >= saved.pos : hi <= saved.pos));
      const walk = async (id: string, floor?: string): Promise<boolean> => {
        signal?.throwIfAborted();
        const node = await get<Node>(seat, id);
        if (!node) throw new Error("index-node");
        for (let i = 0; i < node.slots.length; i++) {
          const at = reverse ? node.slots.length - 1 - i : i;
          const slot = node.slots[at]!;
          const pos = slot.pos;
          const lo = node.slots[at - 1]?.pos ?? floor;
          if (excluded(lo, pos)) continue;
          if (!node.leaf) {
            if (await walk(slot.id, lo)) return true;
            continue;
          }
          if ((upper !== undefined && pos >= upper) || (cut !== undefined && pos > cut) || (reverse && saved && pos >= saved.pos)) continue;
          if (visited >= this.scan || items.length >= limit) return true;
          signal?.throwIfAborted();
          const row = await get<T>(seat, slot.id);
          signal?.throwIfAborted();
          const left = charge(row, remaining, signal);
          if (left < 0) {
            if (!visited) throw new RangeError("overloaded");
            return true;
          }
          remaining = left;
          const shown = row === undefined ? undefined : options.select ? options.select(row, pos, root.cut) : row;
          const last = through;
          const gapCount = gaps.length;
          if (options.numeric && previous !== undefined && Number(pos) > Number(previous) + 1) {
            gaps.push({ from: (Number(previous) + 1) as P, to: Number(pos) as P, reason: "unknown" });
          }
          if (!row) gaps.push({ from: convert(pos), to: convert(pos), reason: "unreadable" });
          if (shown !== undefined) {
            content += size(shown) + (items.length ? 1 : 0);
            items.push(shown);
          }
          for (let i = gapCount; i < gaps.length; i++) content += size(gaps[i]) + (i ? 1 : 0);
          through = pos;
          const token = Math.ceil((tokenBytes + size(pos) - 2) * 4 / 3);
          if (overhead + content + size(convert(pos)) + token > this.bytes) {
            if (shown !== undefined) items.pop();
            gaps.length = gapCount;
            through = last;
            if (last === undefined) throw new RangeError("overloaded");
            return true;
          }
          previous = pos;
          visited++;
        }
        return false;
      };
      try {
        return result(await walk(root.id));
      } catch (error) {
        if (error instanceof RangeError) return fail("overloaded");
        throw error;
      }
    });
  }

  range(id: string, field: string, revision: string | undefined, from: number, to: number, extra: { generation?: string; invalid?: Unavailable } = {}): Promise<ReadRange> {
    const { host, scope, budget } = this;
    const base = { generation: extra.generation ?? scope.generation, scope: scope.path, epoch: scope.path?.epoch, revision: revision ?? "", field, from, to: from };
    const fail = (unavailable: Unavailable): ReadRange => ({ ...base, missing: [], unavailable });
    if (extra.invalid) return Promise.resolve(fail(extra.invalid));
    if (![from, to].every(n => Number.isSafeInteger(n) && n >= 0) || to < from) return Promise.resolve(fail("unavailable"));
    return this.run<ReadRange>("detail", fail, async seat => {
      const meta = await get<Field>(seat, id);
      if (!meta) return fail("unknown");
      if (meta.conflict) return fail("unreadable");
      const query = key(this.reader, "forward", id, field, meta.rev, revision, to, budget.bytes, budget.scan);
      if (meta.width > capacity(host.limits(scope))) return fail("overloaded");
      if (budget.cursor !== undefined && unpack<number>(host, query, budget.cursor) !== from) return fail("stale");
      if (meta.complete && from > meta.end) return fail("unavailable");
      const end = meta.complete ? Math.min(to, meta.end) : to;
      const out = { ...base, revision: revision ?? meta.rev, ...(meta.complete ? { total: meta.end } : {}) };
      let at = from;
      let text = "";
      let used = 0;
      const missing: { from: number; to: number }[] = [];
      const result = (): ReadRange => ({
        ...out, to: at, ...(text ? { text } : {}), missing,
        ...(at < end ? { next: at, cursor: seal(host, query, at) } : { next: undefined, cursor: undefined }),
      });
      // A piece can land between two snapshots of a live stream. Do not
      // combine blocks from different revisions into a single range.
      const checked = async () => {
        for (const name of meta.origin ? [meta.origin, id] : [id]) {
          budget.signal?.throwIfAborted();
          const latest = await get<Field>(seat, name);
          if (latest?.conflict) return fail("unreadable");
          if (latest?.rev !== meta.rev) return fail("stale");
        }
        return result();
      };
      for (let visited = 0; at < end && visited < this.scan; visited++) {
        budget.signal?.throwIfAborted();
        const block = Math.floor(at / meta.width);
        const start: number = block * meta.width;
        const part = await get<Block>(seat, key(meta.origin ?? id, block));
        budget.signal?.throwIfAborted();
        const limit = Math.min(end, start + meta.width);
        while (at < limit) {
          const offset = at - start;
          if (!part || part.present[offset] !== "1") {
            if (text) break;
            const gap = at;
            do { at++; } while (at < limit && part?.present[at - start] !== "1");
            missing.push({ from: gap, to: at });
            return checked();
          }
          if (!text && /[\uDC00-\uDFFF]/.test(part.text[offset]!)) return fail("unavailable");
          let stop = offset;
          while (start + stop < limit && part.present[stop] === "1") stop++;
          const slice = part.text.slice(offset, stop);
          used += size(slice) - 2;
          text += slice;
          at = start + stop;
          if (used >= this.bytes || at < limit) break;
        }
        if (at < limit || used >= this.bytes) break;
      }
      if (/[\uD800-\uDBFF]$/.test(text)) { at--; text = text.slice(0, -1); }
      // Offsets are UTF-16, the envelope is UTF-8 JSON (including escapes
      // and a cursor when partial). Keep the largest complete scalar prefix.
      if (text && size(result()) > this.bytes) {
        const original = text;
        let low = 0, high = original.length;
        while (low + 1 < high) {
          const mid = Math.floor((low + high) / 2);
          text = preview(original, mid);
          at = from + text.length;
          if (size(result()) <= this.bytes) low = mid;
          else high = mid;
        }
        text = preview(original, low);
        at = from + text.length;
      }
      if (at === from && end > from) return fail("overloaded");
      return checked();
    });
  }
}

export async function aliasField(tx: Tx, original: string, id: string): Promise<void> {
  const meta = await current<Field>(tx, original);
  if (meta) await put(tx, id, { ...meta, origin: meta.origin ?? original });
}

interface Field { origin?: string; rev: string; width: number; end: number; complete: boolean; conflict?: boolean }
interface Block { text: string; present: string }

// Offsets can arrive out of order. Zero bytes are ordinary data, separate from holes.
export async function writeField(tx: Tx, id: string, text: string, width: number, offset = 0, complete = true, signal?: AbortSignal): Promise<void> {
  if (!Number.isSafeInteger(width) || width < 2 || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + text.length)) throw new RangeError("span");
  const previous = await current<Field>(tx, id);
  if (previous?.conflict) return;
  const meta: Field = previous ?? { rev: crypto.randomUUID(), width, end: 0, complete: false };
  const conflict = () => put(tx, id, { ...meta, rev: crypto.randomUUID(), conflict: true });
  if (meta.origin || (meta.complete && offset + text.length > meta.end) || (complete && (offset !== 0 || text.length < meta.end))) return conflict();
  const edits = new Map<string, Block>();
  for (let i = 0; i < text.length;) {
    signal?.throwIfAborted();
    const local = (offset + i) % meta.width;
    const piece = text.slice(i, i + meta.width - local);
    const blockId = key(id, Math.floor((offset + i) / meta.width));
    const part = await current<Block>(tx, blockId) ?? { text: "", present: "" };
    let write = false;
    for (let j = 0; j < piece.length; j++) {
      if (part.present[local + j] !== "1") {
        if (meta.complete) return conflict();
        write = true;
      } else if (part.text[local + j] !== piece[j]) return conflict();
    }
    const end = local + piece.length;
    if (write) edits.set(blockId, {
      text: part.text.padEnd(local, " ").slice(0, local) + piece + part.text.slice(end),
      present: part.present.padEnd(local, "0").slice(0, local) + "1".repeat(piece.length) + part.present.slice(end),
    });
    i += piece.length;
  }
  if (previous && !edits.size && (!complete || meta.complete) && offset + text.length <= meta.end) return;
  for (const [block, value] of edits) {
    signal?.throwIfAborted();
    await put(tx, block, value);
  }
  meta.rev = crypto.randomUUID();
  meta.end = Math.max(meta.end, offset + text.length);
  meta.complete ||= complete;
  await put(tx, id, meta);
}
