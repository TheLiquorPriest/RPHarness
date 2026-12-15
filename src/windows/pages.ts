// §5.3 and §5.delivery. Seek the exact Pi cut and one indexed row per visited
// position. The cursor authenticates filtering, membership and caller as well as position.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { EvidenceApi, PageRequest, ReadRange, Ref, TrustedScope, Unavailable, WindowPage, WindowRow, WindowsApi } from "../contract";
import { access, bytes, check, hash, WindowError, type Store, type Target, type WindowOptions } from "./storage";

function limit(max: number, n?: number) {
  check(n === undefined || (Number.isSafeInteger(n) && n > 0), "overloaded");
  return n === undefined ? max : Math.min(max, n);
}
function failure(e: unknown): Unavailable {
  if (!(e instanceof WindowError)) throw e;
  return e.code;
}
function meta(s: TrustedScope) {
  return { generation: s.generation, scope: s.path, epoch: s.path.epoch };
}
function sign(db: Store, t: Target, request: unknown) {
  check(db.options.cursorKey.byteLength > 0, "forbidden");
  const digest = hash([db.s, t.id, t.name, t.access, t.membership, request]);
  return (n: number) => n + "." + createHmac("sha256", db.options.cursorKey).update(hash([digest, n])).digest("base64url");
}
function position(value: string) {
  check(typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value)));
  return Number(value);
}
function verify(token: (n: number) => string, cursor: string) {
  check(typeof cursor === "string" && cursor.length <= token(Number.MAX_SAFE_INTEGER).length);
  const n = position(cursor.split(".")[0]!);
  const expected = Buffer.from(token(n));
  const input = Buffer.from(cursor);
  check(expected.length === input.length && timingSafeEqual(expected, input));
  return n;
}

export async function visible(db: Store, t: Target, row: WindowRow): Promise<WindowRow | undefined> {
  if (!db.auth.allows(t, "read", row)) return;
  if ("detail" in row) {
    try { await db.body(t, row.detail); }
    catch (e) {
      if (e instanceof WindowError && e.code === "forbidden") return;
      throw e;
    }
  }
  if (row.section === "history" && row.reasonRef && !db.auth.visible(row.reasonRef)) {
    const { reasonRef, ...rest } = row;
    return rest;
  }
  return row;
}

async function collect(db: Store, name: string, revision: string, section: WindowRow["section"], q: PageRequest): Promise<WindowPage> {
  const { signal: _signal, cursor, ...args } = q;
  const { limits } = db;
  const scan = limit(limits.scan, q.scan);
  const count = limit(limits.rows, q.limit);
  const budget = limit(limits.bytes, q.bytes);
  check(!q.seqs || (Array.isArray(q.seqs) && q.seqs.length <= limits.nodes && q.seqs.every(Number.isSafeInteger)));
  check(!q.fields || ["summary", "none", "line", "all"].includes(q.fields));
  check(q.at === undefined || q.at === revision);
  const t = db.target({ name });
  check(await db.head(t), "unknown");
  const cut = await db.cut(t, revision);
  check(Object.hasOwn(cut.sections, section));
  const high = cut.sections[section].count;
  const after = position(q.after ?? "0");
  const before = q.before === undefined ? high : position(q.before) - 1;
  const end = Math.min(high, before);
  const token = sign(db, t, ["page", name, cut.ref, section, args]);
  let pos = cursor === undefined ? after : verify(token, cursor);
  check(pos >= after && pos <= end);
  const seqs = q.seqs && new Set(q.seqs);
  const items: WindowRow[] = [];
  const result = (): WindowPage => ({
    ...meta(db.s), name: t.name, life: t.life, revision, asOf: revision, items, gaps: [],
    oldest: high ? "1" : null, high: high ? String(high) : null, through: pos ? String(pos) : null,
    ...(pos < end ? { more: true, next: token(pos) } : { more: false }),
  });
  let payload = 0;
  for (let visited = 0; pos < end && visited < scan && items.length < count; visited++) {
    db.live();
    const n = pos + 1;
    let item: WindowRow | undefined;
    if (!seqs || seqs.has(n)) {
      const row = await db.row(cut, section, n);
      const actor = "by" in row ? row.by : "from" in row ? row.from : "who" in row ? row.who : undefined;
      if (q.agent === undefined || actor === q.agent) item = await visible(db, t, row);
    }
    const extra = item ? bytes(item) + Number(items.length > 0) : 0;
    pos = n;
    const envelope = bytes({ ...result(), items: [] });
    if (envelope + payload + extra > budget) {
      pos--;
      check(visited > 0, "overloaded");
      break;
    }
    if (item) items.push(item);
    payload += extra;
  }
  check(await db.head(t), "stale");
  const page = result();
  check(bytes(page) <= budget, "overloaded");
  return page;
}

export function windowPages(o: WindowOptions): Required<Pick<WindowsApi, "head" | "page">> & Pick<EvidenceApi, "range"> {
  return {
    async head(s, name, q = {}) {
      try {
        return await access(o, s, "read", async db => {
          check(!q.cursor && s.chat && s.session && s.turn === s.path.turn);
          limit(db.limits.scan, q.scan);
          const t = db.target({ name });
          const h = await db.head(t);
          check(h, "unknown");
          const result = { ...meta(db.s), name: t.name, life: t.life, revision: h.cut.ref.rev };
          check(bytes(result) <= limit(db.limits.bytes, q.bytes), "overloaded");
          return result;
        }, q.signal);
      } catch (e) { return { unavailable: failure(e) }; }
    },
    async page(s, name, revision, section, request) {
      const q = { ...request };
      try {
        check(s.chat && s.session && s.turn === s.path.turn);
        return await access(o, s, "read", db => collect(db, name, revision, section, q), q.signal);
      } catch (e) {
        return { ...meta(s), name, revision, asOf: revision, oldest: null, high: null, through: null,
          items: [], more: false, gaps: [], unavailable: failure(e) };
      }
    },
    async range(s, input, field, request) {
      const ref: Ref = { ...input };
      const { signal, cursor, from, to, ...params } = request;
      const base = { ...meta(s), revision: ref.rev, field, from, to };
      try {
        return await access(o, s, "read", async db => {
          check(field === "text" && (ref.kind === "window-part" || ref.kind === "window-speech"));
          const t = db.target({ id: ref.id });
          check(await db.head(t), "unknown");
          const b = await db.body(t, ref);
          const token = sign(db, t, ["range", ref, field, to, params]);
          check(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && from <= to && from <= b.length &&
            (cursor === undefined || verify(token, cursor) === from));
          const budget = limit(db.limits.bytes, params.bytes);
          const scan = limit(db.limits.scan, params.scan);
          const end = Math.min(b.length, to);
          const until = Math.min(end, from + budget, from + db.limits.documentBytes, (Math.floor(from / b.chunk) + scan) * b.chunk);
          const raw = await db.slice(b, from, until, until < end);
          check(!/^[\uDC00-\uDFFF]/.test(raw) && (until !== end || !/[\uD800-\uDBFF]$/.test(raw)));
          const make = (n: number): ReadRange => {
            const next = from + n;
            const result = { ...base, to: next, total: b.length, missing: [], text: raw.slice(0, n) };
            return next < end ? { ...result, next, cursor: token(next) } : result;
          };
          // A complete last span omits the cursor. For shorter spans search
          // only at scalar boundaries, counting the signed continuation too.
          let n = raw.length;
          if (n && /[\uD800-\uDBFF]/.test(raw[n - 1]!)) n--;
          if (bytes(make(n)) > budget) {
            let high = n - 1;
            n = 0;
            while (n < high) {
              let mid = Math.ceil((n + high) / 2);
              if (/[\uD800-\uDBFF]/.test(raw[mid - 1]!)) mid++;
              if (mid <= high && bytes(make(mid)) <= budget) n = mid;
              else high = mid - 1 - Number(/[\uDC00-\uDFFF]/.test(raw[mid - 1]!));
            }
          }
          check((n || from === end) && bytes(make(n)) <= budget, "overloaded");
          check(await db.head(t), "stale");
          return make(n);
        }, signal);
      } catch (e) {
        return { ...base, missing: [{ from, to }], unavailable: failure(e) };
      }
    },
  };
}
