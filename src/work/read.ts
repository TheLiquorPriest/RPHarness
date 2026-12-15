// §5.delegation. Snapshot-only Pi Durable reads. A signed continuation pins
// the query, authenticated reader, source, revision and last visited position.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Seat } from "../durable/seat";
import type { Sequence, TrustedScope } from "../contract/evidence";
import type { ReadRange, Unavailable } from "../contract/reads";
import type { WorkApi, WorkPage, WorkRequest, WorkRow, WorkSection, WorkAction, PieceSummary } from "../contract/work";
import { clocks, counts, detail, digest, directory, domain, events, history, identity, index, joins,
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
      const { value, gap } = await load(++cut.pos);
      if (value !== undefined) page.items.push(value);
      if (gap) page.gaps.push({ from: seq(cut.pos), to: seq(cut.pos), reason: gap });
      if (size(render()) > max) {
        if (value !== undefined) page.items.pop();
        if (gap) page.gaps.pop();
        if (i > 0) { cut.pos--; break; }
        page.gaps.push({ from: seq(cut.pos), to: seq(cut.pos), reason: "overloaded" });
        if (size(render()) > max) return this.empty<T>(scope, "overloaded");
      }
    }
    return req.signal?.aborted ? this.empty<T>(scope, "cancelled") : render();
  }

  async allowed(scope: TrustedScope, state: State, action: WorkAction) {
    for (const slot of state.slots) if (!await rights(this.host, scope, state, slot, action)) return false;
    return true;
  }

  async withSeat<T>(scope: TrustedScope, action: WorkAction, query: unknown, req: WorkRequest,
    denied: (why: Unavailable) => T, read: (seat: Seat, cut?: Cut) => Promise<T>): Promise<T> {
    if (req.signal?.aborted) return denied("cancelled");
    if (!await this.host.caller(scope, action, query)) return denied("forbidden");
    const cursor = this.cursor(scope, query, req.cursor);
    if (req.cursor !== undefined && !cursor) return denied("stale");
    const held = await this.host.hold(scope);
    try {
      if (cursor && cursor.source !== (await clocks.read(held.seat))?.store) return denied("stale");
      return await read(held.seat, cursor);
    } finally { held.release(); }
  }

  async state(seat: Seat, scope: TrustedScope, action: WorkAction, key: string, rev?: string) {
    const current = await latest.read(seat, key);
    if (!current || !same(domain(current.scope), domain(scope))) return;
    const view = rev === undefined || current.summary.rev === rev ? current : await versions.read(seat, key, rev);
    if (!view || !view.slots.length || !await this.host.caller(scope, action, view.summary)) return;
    if (!await this.slot(seat, scope, view, view.slots[0], action)) return;
    return view;
  }

  async slot(seat: Seat, scope: TrustedScope, view: View, key: View["slots"][number], action: WorkAction) {
    const slot = await pieces.read(seat, key.id, key.rev);
    if (!slot || slot.view.assignment !== view.summary.assignment || !await rights(this.host, scope, view, slot, action)) return;
    const current = await latest.read(seat, view.summary.assignment);
    const now = current?.slots.find(s => s.id === key.id);
    if (!now || !current) return;
    if (now.rev !== key.rev) {
      const live = await pieces.read(seat, key.id, now.rev);
      if (!live || !await rights(this.host, scope, current, live, action)) return;
    }
    return slot;
  }

  cut(state: State | View, count: number): Cut {
    return { source: state.source, rev: state.summary.rev, high: state.high, count, pos: 0 };
  }

  pieces(scope: TrustedScope, state: State, req: WorkRequest = {}, cursor?: Cut) {
    return this.page<PieceSummary>(scope, ["read", state.summary.assignment], cursor ?? this.cut(state, state.slots.length),
      req, async n => ({ value: state.slots[n - 1].view }));
  }

  eventPage(action: "events" | "check"): WorkApi["events"] {
    return (scope, key, after, req = {}) => {
      const query = [action, key, after];
      return this.withSeat<Awaited<ReturnType<WorkApi["events"]>>>(scope, action, query, req, why => this.empty(scope, why), async (seat, cursor) => {
        const state = await this.state(seat, scope, action, key, cursor?.rev);
        if (!state || !/^\d+$/.test(after)) return this.empty(scope, "unknown");
        const cut = cursor ?? this.cut(state, state.events);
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
          const position = state.slots.find(s => s.id === event.work.piece);
          if (position && !await this.slot(seat, scope, state, position, action)) return {};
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
        count = state.joinCount;
        load = async n => {
          const initial = await joins.read(seat, key, n);
          if (!initial) return;
          const active = state.joins.find(j => j.id === initial.join.id);
          const item = active ? await joins.read(seat, key, active.id, active.rev) : await joins.read(seat, key, initial.join.id);
          if (item && BigInt(item.join.watermark) <= BigInt(state.high)) return item.join;
        };
      } else if (section.section === "subscriptions") {
        count = state.subscriptions.length;
        load = async n => state.subscriptions[n - 1];
      } else if ("join" in section) {
        const item = await joins.read(seat, key, section.join, section.joinRev);
        if (!item || BigInt(item.join.watermark) > BigInt(state.high)) return this.empty(scope, "stale");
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
        const bytes = cap(this.host.limits.bytes, req.bytes) - size(state.summary);
        const page = await this.page<PieceSummary>(scope, ["read", key], cursor ?? this.cut(state, state.slots.length),
          { ...req, bytes }, async n => {
            const slot = await this.slot(seat, scope, state, state.slots[n - 1], "read");
            if (!slot || !await this.host.caller(scope, "read", slot.view)) return {};
            return { value: slot.view };
          });
        if (page.unavailable) return { unavailable: page.unavailable };
        return { ...state.summary, ...page };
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
          if (!state || states && !state.slots.some(s => states.includes(s.state))) return {};
          return { value: state.summary };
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
        const result = await this.host.range(scope, found.result, { ...range, cursor: cut?.inner, bytes, scan });
        if (range.signal?.aborted) return fail("cancelled");
        if (result.revision !== found.result.rev || result.generation !== scope.generation || !same(result.scope, scope.path) ||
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
