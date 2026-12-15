// §5.3, §5.delivery. Opaque continuations for immutable Pi document rows. A filtered
// row advances the cursor too. No snapshot read opens a draft on the mutation line.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { Page, PageRequest, RangeRequest, ReadRange, Unavailable } from "../contract/reads";
import type { Ref, TrustedScope } from "../contract/evidence";
import { canonical, check, field, key, type EvidenceHost, type Read } from "./storage";
import type { Field } from "./transaction";

function cap(bound: number, asked?: number): number {
  check(Number.isSafeInteger(bound) && bound > 0, "overloaded");
  if (asked === undefined) return bound;
  return Number.isSafeInteger(asked) && asked > 0 ? Math.min(bound, asked) : 0;
}

function signer(host: EvidenceHost, scope: TrustedScope, query: unknown) {
  const identity = key(host.store(scope), scope, query);
  check(host.cursorKey.byteLength > 0);
  const secret = createHmac("sha256", host.cursorKey).update(identity).digest();
  return {
    issue(...positions: (number | string)[]) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", secret, nonce);
      const body = cipher.update(positions.join("."));
      return Buffer.concat([nonce, body, cipher.final(), cipher.getAuthTag()]).toString("base64url");
    },
    parse(cursor: string, count: number): string[] | undefined {
      if (typeof cursor !== "string" || cursor.length > Math.min(256, host.limits(scope).bytes)) return;
      try {
        const buf = Buffer.from(cursor, "base64url");
        if (buf.length <= 28 || buf.toString("base64url") !== cursor) return;
        const cipher = createDecipheriv("aes-256-gcm", secret, buf.subarray(0, 12));
        cipher.setAuthTag(buf.subarray(-16));
        const parts = (cipher.update(buf.subarray(12, -16), undefined, "utf8") + cipher.final("utf8")).split(".");
        if (parts.length === count && parts.every(p => /^(0|[1-9]\d*)$/.test(p))) return parts;
      } catch { return; }
    },
  };
}

const size = (value: unknown) => Buffer.byteLength(canonical(value));
const position = (n: number) => n ? String(n) : null;
function base(scope: TrustedScope) {
  return { generation: scope.generation, scope: scope.path, epoch: scope.path.epoch };
}

export function unavailable<T>(scope: TrustedScope, reason: Unavailable): Page<T> {
  return { ...base(scope), oldest: null, high: null, through: null, asOf: scope.path.epoch, items: [], gaps: [], more: false, unavailable: reason };
}

export async function page<T>(host: EvidenceHost, scope: TrustedScope, request: PageRequest, query: unknown,
  count: number, row: (at: number, cut: string) => Promise<T | null | undefined>, empty?: Unavailable, watermark?: string): Promise<Page<T>> {
  const limits = host.limits(scope);
  const { cursor, signal, limit, scan, bytes, ...filters } = request;
  const signerFor = signer(host, scope, [query, filters]);
  const parsed = cursor === undefined ? undefined : signerFor.parse(cursor, 3);
  const reject = (why: Unavailable) => unavailable<T>(scope, why);
  if (cursor !== undefined && !parsed) return reject("stale");
  const high = Number(parsed?.[0] ?? request.at ?? count);
  const start = Number(parsed?.[1] ?? request.after ?? 0);
  const cut = parsed?.[2] ?? watermark ?? String(high);
  const before = Number(request.before ?? high + 1);
  if (![high, start, before].every((n) => Number.isSafeInteger(n) && n >= 0) || high > count ||
    request.agent !== undefined || request.seqs !== undefined || request.fields && request.fields !== "all") return reject("unknown");
  if (!high && empty) return reject(empty);
  const end = Math.min(high, before - 1);
  const items: T[] = [];
  const asOf = watermark === undefined ? cut : createHmac("sha256", host.cursorKey).update(key(scope, query, cut)).digest("hex");
  const max = cap(limits.rows, limit);
  const budget = cap(limits.bytes, bytes);
  const visits = cap(limits.scan, scan);
  let through = start;
  const result = (): Page<T> => ({
    ...base(scope), oldest: high ? "1" : null, high: position(high), asOf, through: position(through), items, gaps: [],
    ...(through < end ? { more: true, next: signerFor.issue(high, through, cut) } : { more: false }),
  });
  let used = 0;
  while (through < end && through - start < visits && items.length < max) {
    if (signal?.aborted) return reject("cancelled");
    let value;
    try { value = await row(through + 1, cut); }
    catch (error) {
      if (error instanceof Error && error.message === "overloaded" && through > start) break;
      throw error;
    }
    if (value === undefined) return reject("unknown");
    through++;
    if (value === null) continue;
    const added = size(value) + (items.length ? 1 : 0);
    if (used + added + size({ ...result(), items: [] }) > budget) {
      through--;
      break;
    }
    items.push(value);
    used += added;
  }
  if (signal?.aborted) return reject("cancelled");
  if (through === start && through < end || size(result()) > budget) return reject("overloaded");
  return result();
}

export function missing(scope: TrustedScope, ref: Ref, name: string, request: RangeRequest, reason: Unavailable): ReadRange {
  return { ...base(scope), field: name, revision: ref.rev, from: request.from, to: request.from,
    missing: [{ from: request.from, to: request.to }], unavailable: reason };
}

export async function range(host: EvidenceHost, scope: TrustedScope, read: Read, root: string, ref: Ref, name: string, request: RangeRequest, expectedDigest?: string): Promise<ReadRange> {
  const { cursor, from, to, signal } = request;
  const reject = (reason: Unavailable) => missing(scope, ref, name, request, reason);
  const limits = host.limits(scope);
  const bytes = cap(limits.bytes, request.bytes);
  const scan = cap(limits.scan, request.scan);
  if (signal?.aborted) return reject("cancelled");
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from) return reject("unknown");
  const id = key(root, "field", ref, name);
  const sign = signer(host, scope, [id, to]);
  if (cursor !== undefined && sign.parse(cursor, 1)?.[0] !== String(from)) return reject("stale");
  const meta = await read<Field>(field, id);
  if (!meta) return reject("unknown");
  if (expectedDigest !== undefined && expectedDigest !== meta.digest) return reject("unknown");
  const { chunk, total } = meta;
  if (!Number.isSafeInteger(chunk) || chunk <= 0 || !Number.isSafeInteger(total) || total < 0) return reject("unreadable");
  if (to > total) return reject("absent");
  let text = "";
  let visited = 0;
  for (let i = Math.floor(from / chunk); from + text.length < to && visited < scan && text.length < bytes; i++) {
    if (signal?.aborted) return reject("cancelled");
    const part = await read<string>(field, key(id, i));
    const length = Math.min(chunk, total - i * chunk);
    if (!part || !(part.length === length || part.length === length + 1 && /[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(part))) return reject("unreadable");
    text += part.slice(Math.max(0, from + text.length - i * chunk), to - i * chunk);
    visited++;
  }
  if (signal?.aborted) return reject("cancelled");
  if (/^[\uDC00-\uDFFF]/.test(text)) return reject("unknown");
  if (/[\uD800-\uDBFF]$/.test(text)) {
    if (from + text.length === to) return reject("unknown");
    text = text.slice(0, -1);
  }
  const slice = (length: number): ReadRange => {
    const end = from + length;
    const value = { ...base(scope), revision: ref.rev, field: name, from, to: end, total, text: text.slice(0, length), missing: [] };
    return end < to ? { ...value, next: end, cursor: sign.issue(end) } : value;
  };
  let hi = text.length;
  let lo = 0;
  if (size(slice(hi)) > bytes) {
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (size(slice(mid)) <= bytes) lo = mid;
      else hi = mid - 1;
    }
    if (/[\uD800-\uDBFF]/.test(text.charAt(hi - 1))) hi--;
  }
  if (!hi && from < to || size(slice(hi)) > bytes) return reject("overloaded");
  return slice(hi);
}
