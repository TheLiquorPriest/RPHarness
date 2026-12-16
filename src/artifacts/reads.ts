// §5.contracts. Seek immutable Pi documents by ordinal. No list of historical
// revisions is loaded to get a page. A continuation is scoped to one reader and cut.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { ArtifactRevision, ArtifactsApi, Binding, ContractsApi, Page, PageRequest, RangeRequest, ReadRange, TrustedScope, Unavailable } from "../contract";
import { hash } from "./declarations";
import { allowed, discloseAttestation, discloseBook, disclosed } from "./disclosure";
import { block, slice } from "./content";
import { access, artifactRef, attestations, authorized, bindings, catalog, type Context, counters, heads, history, listing, marks,
  type DataOptions as Options, partCount, partIndex, permitted, positions, Refusal, requireThat, same, selected } from "./store";

const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
function sign(ctx: Context, query: unknown) {
  return createHmac("sha256", ctx.options.cursorKey).update(hash([ctx.s, query])).digest("base64url");
}
// Even the scanned position can cover entries withheld by the current policy.
// Authenticate a fixed-size encrypted offset against the exact reader and cut.
function positionsFor(ctx: Context, identity: unknown) {
  const key = createHmac("sha256", ctx.options.cursorKey).update(hash(["position", ctx.s, identity])).digest();
  return {
    seal(n: number) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.alloc(8);
      data.writeBigUInt64BE(BigInt(n));
      return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]).toString("base64url");
    },
    open(token: string) {
      try {
        if (token.length !== 48) throw new Refusal("stale");
        const data = Buffer.from(token, "base64url");
        if (data.toString("base64url") !== token) throw new Refusal("stale");
        const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        cipher.setAuthTag(data.subarray(20));
        return Number(Buffer.concat([cipher.update(data.subarray(12, 20)), cipher.final()]).readBigUInt64BE());
      } catch {
        throw new Refusal("stale");
      }
    },
  };
}
function meta(s: TrustedScope) {
  return { generation: s.generation, scope: s.path, epoch: s.path.epoch };
}
function bound(cap: number, value?: number) {
  return value === undefined ? cap : Number.isSafeInteger(value) && value > 0 ? Math.min(cap, value) : 0;
}
function failure(error: unknown): Unavailable {
  if (!(error instanceof Refusal)) throw error;
  return error.status === "forbidden" || error.status === "stale" ? error.status : "unknown";
}

interface Rows<T> {
  at: string;
  count: number;
  version: string;
  row(index: number): Promise<T | undefined>;
}

async function page<T>(o: Options, s: TrustedScope, q: PageRequest, query: unknown, rows: (ctx: Context) => Promise<Rows<T>>): Promise<Page<T>> {
  const empty: Page<T> = { ...meta(s), asOf: "", high: null, oldest: null, through: null, items: [], more: false, gaps: [] };
  try {
    return await access(o, s, "read", async ctx => {
      const { at, count, version, row } = await rows(ctx);
      const { cursor, signal, ...params } = q;
      const limit = bound(ctx.limits.rows, q.limit);
      const scan = bound(ctx.limits.scan, q.scan);
      const bytes = bound(ctx.limits.bytes, q.bytes);
      const position = positionsFor(ctx, [query, at, version, count]);
      const token = positionsFor(ctx, [query, params, at, version, count]);
      let pos = cursor !== undefined ? token.open(cursor) : q.after !== undefined ? position.open(q.after) : 0;
      const end = q.before === undefined ? count : position.open(q.before) - 1;
      requireThat(Number.isSafeInteger(pos) && pos >= 0 && Number.isSafeInteger(end) && end >= 0 &&
        (q.at === undefined || at === q.at) &&
        !q.agent && !q.seqs && (!q.fields || q.fields === "all"), "stale");
      if (!scan || !limit || !bytes) return { ...empty, unavailable: "overloaded" };
      const items: T[] = [];
      const result = (): Page<T> => ({
        ...meta(s), asOf: at, oldest: null, high: null,
        through: pos ? position.seal(pos) : null, items, gaps: [],
        ...(pos < end ? { more: true, next: token.seal(pos) } : { more: false }),
      });
      let remaining = bytes - size(result());
      for (let i = 0; i < scan && pos < end && items.length < limit; i++) {
        if (signal?.aborted) return { ...empty, unavailable: "cancelled" };
        const item = await row(pos + 1);
        if (item !== undefined) {
          remaining -= size(item) + 1;
          if (remaining < 0) {
            if (!i) return { ...empty, unavailable: "overloaded" };
            break;
          }
          items.push(item);
        }
        pos++;
      }
      if (signal?.aborted) return { ...empty, unavailable: "cancelled" };
      const latest = await rows(ctx);
      if (version !== latest.version || latest.count !== count) return { ...empty, unavailable: "stale" };
      const done = result();
      return size(done) <= bytes ? done : { ...empty, unavailable: "overloaded" };
    });
  } catch (error) {
    return { ...empty, unavailable: failure(error) };
  }
}

async function range(o: Options, s: TrustedScope, id: string, revision: string, field: string, q: RangeRequest): Promise<ReadRange> {
  const { from, to, signal, cursor } = q;
  const empty: ReadRange = { ...meta(s), revision, field, from, to, missing: [{ from, to }] };
  try {
    return await access(o, s, "read", async ctx => {
      const h = await allowed(ctx, id);
      await disclosed(ctx, id, revision);
      const stored = await ctx.get(partIndex, id, revision, field);
      requireThat(stored, "unresolved");
      const p = stored.part;
      requireThat(p.sources.every(r => ctx.auth.visible(r)), "forbidden");
      const total = p.length;
      const token = (pos: number) => sign(ctx, [id, revision, field, h.aclRev, pos, to, q.bytes, q.scan]);
      requireThat(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to && from <= total &&
        (cursor === undefined || token(from) === cursor), "stale");
      const bytes = bound(ctx.limits.bytes, q.bytes);
      const scan = bound(ctx.limits.scan, q.scan);
      const end = Math.min(to, total);
      if (signal?.aborted) return { ...empty, unavailable: "cancelled" };
      if (!scan) return { ...empty, unavailable: "overloaded" };
      const until = Math.min(end, from + bytes, stored.window ? from + scan * p.chunk : p.breaks[block(p, from) + scan - 1] ?? end);
      if (until < from) return { ...empty, unavailable: "overloaded" };
      const text = await slice(ctx, p, from, until, !!stored.window);
      if (signal?.aborted) return { ...empty, unavailable: "cancelled" };
      requireThat(text.length === until - from && (await allowed(ctx, id)).aclRev === h.aclRev, "stale");
      requireThat(!/^[\uDC00-\uDFFF]/.test(text), "stale");
      requireThat(until !== end || !/[\uD800-\uDBFF]$/.test(text), "stale");
      const result = (len: number): ReadRange => {
        const to = from + len;
        const content = { ...meta(s), field, revision, from, to, total, text: text.slice(0, len), missing: [] };
        return to < end ? { ...content, next: to, cursor: token(to) } : content;
      };
      let n = text.length;
      while (n && size(result(n)) > bytes) n = Math.floor(n / 2);
      if (n && /[\uD800-\uDBFF]/.test(text[n - 1]!)) n--;
      if ((!n && from < end) || size(result(n)) > bytes) return { ...empty, unavailable: "overloaded" };
      return result(n);
    });
  } catch (error) {
    return { ...empty, unavailable: failure(error) };
  }
}

export function readers(o: Options): Pick<ArtifactsApi, "list" | "read" | "attestations" | "history" | "diff"> & Pick<ContractsApi, "bindings"> {
  return {
    read: (s, id, rev, part, q) => range(o, s, id, rev, part, q),
    list: (s, q) => page<ArtifactRevision>(o, s, q, ["list", q.definition], async ctx => {
      const { principal } = ctx.s;
      const { count, version } = await ctx.get(listing, principal) ?? { count: 0, version: "" };
      return { at: sign(ctx, ["catalog", version]), version, count, async row(i) {
        const id = await ctx.get(catalog, principal, i);
        requireThat(id, "unresolved");
        const h = await ctx.get(heads, id);
        requireThat(h && permitted(ctx, h, id, "read"), "forbidden");
        const stored = await disclosed(ctx, id, h.rev);
        if (!q.definition || same(q.definition, stored.revision.definition)) return { ...stored.revision, aclRev: h.aclRev };
      } };
    }),
    history: (s, id, q) => page(o, s, q, ["history", id], async ctx => {
      const h = await allowed(ctx, id);
      await disclosed(ctx, id, h.rev);
      return { at: h.rev, version: hash([h.rev, h.aclRev]), count: h.count, async row(i) {
        const rev = await ctx.get(history, id, i);
        const stored = rev && await disclosed(ctx, id, rev);
        requireThat(stored, "unresolved");
        return stored.revision;
      } };
    }),
    attestations: (s, ref, q) => page(o, s, q, ["attestations", ref], async ctx => {
      const h = await allowed(ctx, ref.id);
      const r = await disclosed(ctx, ref.id, ref.rev);
      requireThat(r && same(artifactRef(r.revision), ref), "stale");
      const count = (await ctx.get(marks, ref.id, ref.rev))?.count ?? 0;
      return { at: ref.rev, version: hash([h.aclRev, count]), count, async row(i) {
        const item = await ctx.get(attestations, ref.id, ref.rev, i);
        requireThat(item, "unresolved");
        discloseAttestation(ctx, item);
        return item;
      } };
    }),
    diff: (s, id, rev, compare, q) => page(o, s, q, ["diff", id, rev, compare], async ctx => {
      const h = await allowed(ctx, id);
      await disclosed(ctx, id, rev);
      await disclosed(ctx, id, compare);
      const a = await ctx.get(partCount, id, rev);
      const b = await ctx.get(partCount, id, compare);
      requireThat(a !== undefined && b !== undefined, "unresolved");
      // A revision may replace a part or append a new key. Its existing positions never move.
      return { at: rev, version: h.aclRev, count: Math.max(a, b), async row(i) {
        const key = await ctx.get(positions, id, a >= b ? rev : compare, i);
        requireThat(key, "unresolved");
        const from = (await ctx.get(partIndex, id, rev, key))?.part;
        const to = (await ctx.get(partIndex, id, compare, key))?.part;
        requireThat((i > a || from) && (i > b || to), "unresolved");
        if (!same(from?.ref, to?.ref) || !same(from?.sources, to?.sources)) return { key, from: from?.ref, to: to?.ref };
      } };
    }),
    async bindings(s, work, q) {
      const result = await page<Binding>(o, s, q, ["bindings", work], async ctx => {
        requireThat(authorized(ctx, work, "read"), "forbidden");
        const rev = q.at ?? await ctx.get(selected, work);
        const book = rev ? await ctx.get(bindings, work, rev) : undefined;
        requireThat(rev ? book : q.at === undefined && ctx.auth.absent(work) === "verified", "unresolved");
        if (book) await discloseBook(ctx, book, work);
        const version = hash([rev, await ctx.get(counters, "access")]);
        return { at: rev ?? "", version, count: book?.rows.length ?? 0, async row(i) {
          const item = book!.rows[i - 1]!;
          if (item.artifact) await allowed(ctx, item.artifact.id);
          return item;
        } };
      });
      return { ...result, bindingRev: result.asOf || null };
    },
  };
}
