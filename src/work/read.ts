// §5.delegation. Snapshot-only Pi Durable reads. A signed continuation pins
// the query, authenticated reader, source, revision and last visited position.
import { createHmac, timingSafeEqual } from "node:crypto";
import { RawLimit, trusted, status, type ReadSource, type AccessSlot, bases } from "./records";
import type { Sequence, TrustedScope } from "../contract/evidence";
import type { ReadRange, Unavailable } from "../contract/reads";
import type { WorkApi, WorkPage, WorkRequest, WorkRow, WorkSection, WorkAction, PieceSummary } from "../contract/work";
import { eventPositions, clocks, counts, detail, digest, directory, domain, events, history, identity, index, joins,
  latest, outcomes, pieces, resultVersions, rights, same, seq, size, terminal, versions, type State, type View, type WorkHost } from "./records";

type ReadMethods = Pick<WorkApi, "read" | "list" | "details" | "events" | "check" | "result">;
interface Cut {
  source: string;
  rev: string;
  high: Sequence;
  count: number;
  pos: number;
  inner?: string;
  seek?: number;
  offsets?: number[];
  membership?: string;
}
type Item<T> = { value?: T; gap?: Unavailable };

function cap(limit: number, n?: number) {
  return n === undefined ? limit : Number.isSafeInteger(n) && n > 0 ? Math.min(limit, n) : 0;
}

export class Reader {
  constructor(readonly host: WorkHost) {}

  sign(scope: TrustedScope, query: unknown, cut: Cut) {
    const body = Buffer.from(JSON.stringify(cut)).toString("base64url");
    const sig = createHmac("sha256", this.host.cursorKey).update(digest([identity(scope), query, body])).digest("base64url");
    return body + "." + sig;
  }

  cursor(scope: TrustedScope, query: unknown, cursor?: string): Cut | undefined {
    if (!cursor || cursor.length > this.host.limits.bytes) return;
    try {
      const cut: Cut = JSON.parse(Buffer.from(cursor.split(".")[0], "base64url").toString());
      if (timingSafeEqual(Buffer.from(cursor), Buffer.from(this.sign(scope, query, cut)))) return cut;
    } catch { return; }
  }

  empty<T>(scope: TrustedScope, reason: Unavailable): WorkPage<T> {
    return { scope: scope.path, generation: scope.generation, epoch: scope.path.epoch, asOf: "",
      sourceStore: "", watermark: "0", oldest: null, high: null, through: null,
      items: [], gaps: [], more: false, unavailable: reason };
  }

  async page<T>(scope: TrustedScope, query: unknown, cut: Cut, req: WorkRequest, load: (n: number) => Promise<Item<T>>, used = 0) {
    const { rows, bytes, scan } = this.host.limits;
    const max = cap(bytes, req.bytes);
    const limit = cap(rows, req.limit);
    const visits = cap(scan, req.scan);
    const page = this.empty<T>(scope, "unknown");
    delete page.unavailable;
    page.asOf = cut.rev;
    page.sourceStore = cut.source;
    page.watermark = cut.high;
    page.high = cut.count ? seq(cut.count) : null;
    page.oldest = cut.count ? "1" : null;
    const render = (): WorkPage<T> => ({ ...page, through: cut.pos ? seq(cut.pos) : null,
      ...(cut.pos < cut.count ? { more: true, next: this.sign(scope, query, cut) } : { more: false, next: undefined }) });
    if (!limit || !visits || size(render()) > max) return this.empty<T>(scope, "overloaded");
    for (let i = 0; cut.pos < cut.count && i + used < visits && page.items.length < limit; i++) {
      if (req.signal?.aborted) return this.empty<T>(scope, "cancelled");
      const offsets = cut.offsets;
      const { value, gap } = await load(++cut.pos);
      if (value !== undefined) page.items.push(value);
      if (gap) page.gaps.push({ from: seq(cut.pos), to: seq(cut.pos), reason: gap });
      if (size(render()) > max) {
        if (value !== undefined) page.items.pop();
        if (gap) page.gaps.pop();
        if (i > 0) { cut.pos--; cut.offsets = offsets; break; }
        page.gaps.push({ from: seq(cut.pos), to: seq(cut.pos), reason: "overloaded" });
        if (size(render()) > max) return this.empty<T>(scope, "overloaded");
      }
    }
    return req.signal?.aborted ? this.empty<T>(scope, "cancelled") : render();
  }

  async allowed(scope: TrustedScope, state: State, action: WorkAction, ids?: string[]) {
    for (const slot of state.slots) if ((!ids || ids.includes(slot.view.id)) && !await rights(this.host, scope, state, slot, action)) return false;
    return true;
  }

  async withSeat<T>(scope: TrustedScope, action: WorkAction, query: unknown, req: WorkRequest,
    denied: (why: Unavailable) => T, read: (seat: ReadSource, cut?: Cut) => Promise<T>): Promise<T> {
    const signal = req.signal;
    if (signal?.aborted) return denied("cancelled");
    if (!trusted(scope)) return denied("forbidden");
    const stamp = digest(identity(scope));
    if (!await this.host.caller(scope, action, query)) return denied("forbidden");
    const cursor = this.cursor(scope, query, req.cursor);
    if (req.cursor !== undefined && !cursor) return denied("stale");
    if (signal?.aborted) return denied("cancelled");
    const cancelled = Promise.withResolvers<undefined>();
    const abort = () => cancelled.resolve(undefined);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const pending = this.host.hold(scope);
      const held = await Promise.race([pending, cancelled.promise]);
      if (!held) {
        void pending.then(late => late.release(), () => {});
        return denied("cancelled");
      }
      try {
        const source: ReadSource = { seat: held.seat, reads: this.host.limits.rawReads,
          bytes: this.host.limits.rawBytes, signal, verify: [] };
        if (cursor || this.host.writer) {
          const store = (await clocks.read(source))?.store;
          if (this.host.writer && store && store !== this.host.writer.store) return denied("forbidden");
          if (cursor && cursor.source !== store) return denied("stale");
        }
        const result = await read(source, cursor);
        if (signal?.aborted) return denied("cancelled");
        for (const allowed of source.verify) if (!await allowed()) return denied("forbidden");
        if (!await this.host.caller(scope, action, query) || !trusted(scope) || digest(identity(scope)) !== stamp)
          return denied("forbidden");
        return signal?.aborted ? denied("cancelled") : result;
      } catch (error) {
        if (error instanceof RawLimit) return denied(signal?.aborted ? "cancelled" : "overloaded");
        throw error;
      } finally { held.release(); }
    } finally { signal?.removeEventListener("abort", abort); }
  }

  async state(seat: ReadSource, scope: TrustedScope, action: WorkAction, key: string, rev?: string) {
    const current = await latest.read(seat, key);
    if (!current || !trusted(current.scope) || !same(domain(current.scope), domain(scope))) return;
    const view = rev === undefined || current.summary.rev === rev ? current : await versions.read(seat, key, rev);
    if (!view || !view.slots.length || !await this.host.caller(scope, action, view.summary)) return;
    return view;
  }

  async slot(seat: ReadSource, scope: TrustedScope, view: View, key: View["slots"][number], action: WorkAction) {
    const row = await pieces.read(seat, key.id, key.rev);
    if (!row || row.view.assignment !== view.summary.assignment) return;
    const basis = await bases.read(seat, row.basisKey);
    if (!basis) return;
    const slot = { ...row, basis };
    const allowed = async () => {
      if (!await rights(this.host, scope, view, slot, action)) return false;
      const current = await latest.read(seat, view.summary.assignment);
      const now = current?.slots.find(s => s.id === key.id);
      if (!now || !current) return false;
      if (now.rev !== key.rev) {
        const live = await pieces.read(seat, key.id, now.rev);
        const basis = live && await bases.read(seat, live.basisKey);
        if (!live || !basis || !await rights(this.host, scope, current, { ...live, basis }, action)) return false;
      }
      return !!await this.host.caller(scope, action, slot.view);
    };
    if (!await allowed()) return;
    seat.verify.push(allowed);
    return slot;
  }

  async visible(seat: ReadSource, scope: TrustedScope, state: View, action: WorkAction, owner?: string) {
    if (state.slots.length > this.host.limits.pieces) throw new RawLimit();
    const slots: AccessSlot[] = [];
    for (const key of state.slots) {
      const slot = await this.slot(seat, scope, state, key, action);
      if (slot && (!owner || slot.owner.principal === owner)) slots.push(slot);
    }
    if (!slots.length) return;
    const summary = { ...state.summary, status: status({ slots }) };
    return { summary, slots };
  }

  cut(state: State | View, count: number): Cut {
    return { source: state.source, rev: state.summary.rev, high: state.high, count, pos: 0 };
  }

  pieces(scope: TrustedScope, state: State, req: WorkRequest = {}, cursor?: Cut) {
    return this.page<PieceSummary>(scope, ["read", state.summary.assignment], cursor ?? { ...this.cut(state, state.slots.length), membership: digest(state.slots.map(s => s.view.id)) },
      req, async n => ({ value: state.slots[n - 1].view }));
  }

  eventPage(action: "events" | "check"): WorkApi["events"] {
    return (scope, key, after, req = {}) => {
      const query = [action, key, after];
      return this.withSeat<Awaited<ReturnType<WorkApi["events"]>>>(scope, action, query, req, why => this.empty(scope, why), async (seat, cursor) => {
        const state = await this.state(seat, scope, action, key, cursor?.rev);
        if (!state || !/^\d+$/.test(after)) return this.empty(scope, "unknown");
        const access = await this.visible(seat, scope, state, action);
        if (!access) return this.empty(scope, "forbidden");
        const membership = digest(access.slots.map(s => s.view.id));
        if (cursor && cursor.membership !== membership) return this.empty(scope, "stale");
        const cut = cursor ?? { ...this.cut(state, state.events), membership };
        // A partial reader walks only the ordered positions of visible pieces.
        // The cursor and counts never include another custodian's hidden slots.
        if (access.slots.length !== state.slots.length) {
          const visible = state.slots.filter(p => access.slots.some(s => s.view.id === p.id));
          cut.count = visible.reduce((sum, p) => sum + (p.eventCount ?? 0), 0);
          cut.offsets ??= visible.map(() => 0);
          const heads = new Map<number, number>();
          return this.page(scope, query, cut, req, async () => {
            const offsets = cut.offsets!;
            let first: number | undefined;
            for (const [i, slot] of visible.entries()) {
              if (offsets[i] >= (slot.eventCount ?? 0)) continue;
              if (!heads.has(i)) {
                const pos = await eventPositions.read(seat, slot.id, offsets[i] + 1);
                if (pos === undefined) return { gap: "unknown" };
                heads.set(i, pos);
              }
              if (first === undefined || heads.get(i)! < heads.get(first)!) first = i;
            }
            if (first === undefined) return { gap: "unknown" };
            const event = await events.read(seat, key, heads.get(first));
            heads.delete(first);
            cut.offsets = offsets.map((n, i) => i === first ? n + 1 : n);
            if (!event || event.work.piece !== visible[first].id) return { gap: "unknown" };
            if (BigInt(event.seq) <= BigInt(after)) return {};
            const { audience, ...summary } = event;
            if (!await this.host.caller(scope, action, summary)) return {};
            return { value: { ...summary, detail: detail(scope, "event", event.id, event.rev, event) } };
          });
        }
        // Per-assignment positions are dense. Store-wide event ids need not be.
        let used = 0;
        if ((!cursor || cut.seek !== undefined) && after !== "0") {
          const scan = cap(this.host.limits.scan, req.scan);
          let end = cut.seek ?? cut.count;
          while (cut.pos < end && used < scan) {
            if (req.signal?.aborted) return this.empty(scope, "cancelled");
            used++;
            const mid = Math.ceil((cut.pos + end) / 2);
            const event = await events.read(seat, key, mid);
            if (!event) return this.empty(scope, "unreadable");
            if (BigInt(event.seq) <= BigInt(after)) cut.pos = mid;
            else end = mid - 1;
          }
          cut.seek = cut.pos < end ? end : undefined;
        }
        return this.page(scope, query, cut, req, async n => {
          const event = await events.read(seat, key, n);
          if (!event) return { gap: "unknown" };
          const { audience, ...visible } = event;
          if (event.work.piece && !access.slots.some(s => s.view.id === event.work.piece)) return {};
          if (!await this.host.caller(scope, action, visible)) return {};
          return { value: { ...visible, detail: detail(scope, "event", event.id, event.rev, event) } };
        }, used);
      });
    };
  }

  async section<S extends WorkSection>(scope: TrustedScope, section: S, req: WorkRequest): Promise<WorkPage<WorkRow[S["section"]]>> {
    type T = WorkRow[S["section"]];
    return this.withSeat<WorkPage<T>>(scope, "details", section, req, why => this.empty(scope, why), async (seat, cursor) => {
      const state = await this.state(seat, scope, "details", section.assignment, section.rev);
      if (!state) return this.empty(scope, "unknown");
      const key = section.assignment;
      let count: number;
      let load: (n: number) => Promise<WorkRow[WorkSection["section"]] | undefined>;
      if (section.section === "joins") {
        const visible = await this.visible(seat, scope, state, "details");
        if (!visible) return this.empty(scope, "forbidden");
        count = state.joinCount;
        const dir = visible.slots.length < state.slots.length ? digest(["joins", key, identity(scope)]) : undefined;
        if (dir) {
          // A partial reader can page their own joins up to the pinned cut.
          // Never publish another supervisor's number of appointments.
          let last = await counts.read(seat, dir) ?? 0;
          count = 0;
          while (count < last) {
            const mid = Math.ceil((count + last) / 2);
            const position = await index.read(seat, dir, mid);
            if (position === undefined) return this.empty(scope, "unknown");
            if (Number(position) <= state.joinCount) count = mid;
            else last = mid - 1;
          }
        }
        load = async n => {
          const position = dir ? Number(await index.read(seat, dir, n)) : n;
          if (!position) return;
          const initial = await joins.read(seat, key, position);
          if (!initial) return;
          const active = state.joins.find(j => j.id === initial.join.id);
          const item = active ? await joins.read(seat, key, active.id, active.rev) : await joins.read(seat, key, initial.join.id);
          if (!item || BigInt(item.join.watermark) > BigInt(state.high)) return;
          for (const pos of item.positions) if (!await this.slot(seat, scope, state, pos, "details")) return;
          return item.join;
        };
      } else if (section.section === "subscriptions") {
        const visible = await this.visible(seat, scope, state, "details");
        if (!visible) return this.empty(scope, "forbidden");
        const subscriptions = state.subscriptions.filter(s => s.reader === digest(identity(scope)) &&
          s.ids.some(id => visible.slots.some(slot => slot.view.id === id)));
        count = subscriptions.length;
        load = async n => subscriptions[n - 1].watch;
      } else if ("join" in section) {
        const item = await joins.read(seat, key, section.join, section.joinRev);
        if (!item || BigInt(item.join.watermark) > BigInt(state.high)) return this.empty(scope, "stale");
        for (const pos of item.positions) if (!await this.slot(seat, scope, state, pos, "details")) return this.empty(scope, "forbidden");
        count = item.ids.length;
        load = async n => {
          const position = item.positions[n - 1];
          const slot = position && await this.slot(seat, scope, state, position, "details");
          if (slot && terminal(slot.view.state) === (section.section === "ready")) return slot.view;
        };
      } else if ("piece" in section) {
        const position = state.slots.find(s => s.id === section.piece);
        const slot = position && await this.slot(seat, scope, state, position, "details");
        if (!slot || slot.view.rev !== section.pieceRev) return this.empty(scope, "stale");
        count = slot.counts[section.section] ?? 0;
        load = n => history.read(seat, section.piece, section.section, n);
      } else return this.empty(scope, "unknown");
      return this.page<T>(scope, section, cursor ?? this.cut(state, count), req, async n => {
        const value = await load(n);
        return value && await this.host.caller(scope, "details", { section, value }) ? { value: value as T } : {};
      });
    });
  }

  readonly api: ReadMethods = {
    read: (scope, key, at, req = {}) => this.withSeat<Awaited<ReturnType<WorkApi["read"]>>>(scope, "read", ["read", key], req,
      unavailable => ({ unavailable }), async (seat, cursor) => {
        if (at && cursor && at !== cursor.rev) return { unavailable: "stale" };
        const state = await this.state(seat, scope, "read", key, cursor?.rev ?? at);
        if (!state) return { unavailable: "unknown" };
        const visible = await this.visible(seat, scope, state, "read");
        if (!visible) return { unavailable: "forbidden" };
        const bytes = cap(this.host.limits.bytes, req.bytes) - size(visible.summary);
        const membership = digest(visible.slots.map(s => s.view.id));
        if (cursor?.membership && membership !== cursor.membership) return { unavailable: "stale" };
        const cut = cursor ?? { ...this.cut(state, visible.slots.length), membership };
        const page = await this.page<PieceSummary>(scope, ["read", key], cut, { ...req, bytes },
          async n => ({ value: visible.slots[n - 1].view }));
        if (page.unavailable) return { unavailable: page.unavailable };
        return { ...visible.summary, ...page };
      }),
    list: (scope, filter) => {
      const { owner, session, origin, state: states, at } = filter;
      const query = ["list", owner, session, origin, states, at];
      return this.withSeat<Awaited<ReturnType<WorkApi["list"]>>>(scope, "list", query, filter, why => this.empty(scope, why), async (seat, cursor) => {
        const clock = await clocks.read(seat);
        if (!clock) return this.empty(scope, "unknown");
        const rev = digest(clock);
        if ((at && at !== rev) || (cursor && cursor.rev !== rev)) return this.empty(scope, "stale");
        const dir = directory(scope, owner, session, origin);
        const cut = cursor ?? { source: clock.store, high: clock.seq, rev, count: await counts.read(seat, dir) ?? 0, pos: 0 };
        const page = await this.page(scope, query, cut, filter, async n => {
          const key = await index.read(seat, dir, n);
          if (!key) return { gap: "unknown" };
          const state = await this.state(seat, scope, "list", key);
          const visible = state && await this.visible(seat, scope, state, "list", owner);
          if (!visible || states && !visible.slots.some(s => states.includes(s.view.state))) return {};
          return { value: visible.summary };
        });
        return same(clock, await clocks.read(seat)) ? page : this.empty(scope, "stale");
      });
    },
    details: (scope, section, req) => this.section(scope, section, req),
    events: this.eventPage("events"),
    check: this.eventPage("check"),
    result: (scope, target, range) => {
      const fail = (unavailable: Unavailable): ReadRange & typeof target & { provisional: boolean } => ({
        ...target, provisional: true, generation: scope.generation, scope: scope.path, epoch: scope.path.epoch,
        revision: target.result.rev, field: "result", from: range.from, to: range.to,
        missing: [{ from: range.from, to: range.to }], unavailable
      });
      return this.withSeat(scope, "result", target, { signal: range.signal }, fail, async seat => {
        const state = await this.state(seat, scope, "result", target.work.assignment);
        if (!state) return fail("forbidden");
        const position = state.slots.find(s => s.id === target.work.piece);
        if (!position || !await this.slot(seat, scope, state, position, "result")) return fail("forbidden");
        const found = await outcomes.read(seat, target.work, target.result);
        if (!found || !same(found.work, target.work) || !same(found.result, target.result)) return fail("unknown");
        const rev = await resultVersions.read(seat, target.work, target.result);
        if (!rev || !await this.slot(seat, scope, state, { ...position, rev }, "result")) return fail("forbidden");
        const bytes = cap(this.host.limits.bytes, range.bytes);
        const scan = cap(this.host.limits.scan, range.scan);
        if (!bytes || !scan || !Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) ||
          range.from < 0 || range.to < range.from) return fail("overloaded");
        const query = ["result", target, range.to];
        const cut = this.cursor(scope, query, range.cursor);
        if (range.cursor !== undefined && (!cut || cut.pos !== range.from || cut.source !== state.source ||
          cut.rev !== target.result.rev)) return fail("stale");
        const proof = digest([target, range.from, range.to]);
        const result = await this.host.range(scope, { ...found.result }, { ...range, cursor: cut?.inner, bytes, scan });
        if (proof !== digest([target, range.from, range.to])) return fail("stale");
        if (range.signal?.aborted) return fail("cancelled");
        if (result.epoch !== scope.path.epoch || result.field !== "result" || result.revision !== found.result.rev || result.generation !== scope.generation || !same(result.scope, scope.path) ||
          result.from !== range.from || result.to < result.from || result.to > range.to || size({ ...result, ...found }) > bytes) return fail("stale");
        if (result.next !== undefined) {
          if (result.next !== result.to || result.next <= range.from || !result.cursor) return fail("unknown");
          const cursor = this.sign(scope, query, { ...this.cut(state, 0), pos: result.next,
            rev: target.result.rev, inner: result.cursor });
          const response = { ...result, cursor, next: result.next, ...found };
          return size(response) <= bytes ? response : fail("overloaded");
        }
        return { ...result, ...found };
      });
    }
  };
}
