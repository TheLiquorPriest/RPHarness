// §5.delegation, §5.delivery. Project bounded WorkApi pages from Pi Durable.
// Only selected fields cross into the transcript or Code Mode.
import { equal } from "@earendil-works/pi-schema";
import type {
  Join, JsonObject, JsonValue, PieceSummary, Ref, ResultTarget, SourceMaterial, Subscription,
  WorkEventSummary, WorkMessage, WorkPage, WorkRef, WorkRequest, WorkRow, WorkSection,
} from "../../contract";
import { type Bound, Forbidden, Unavailable } from "./binding";
import { type Args, Invalid, sectionOf, sequence } from "./inputs";

export function identity({ assignment, piece, attempt }: WorkRef) {
  return { assignment, ...(piece && { piece }), attempt };
}

function current({ piece, attempt, submission, generation }: NonNullable<PieceSummary["current"]>) {
  return { piece, attempt, submission, generation };
}

function result(b: Bound, target: ResultTarget) {
  return { ...identity(target.work), rev: target.result.rev, provisional: target.provisional,
    result: b.binding.seal({ kind: "result", target }) };
}

async function piece(b: Bound, item: PieceSummary) {
  b.call.signal.throwIfAborted();
  const evidence = await b.binding.service.pieceDetail(b.call.admission.scope, item.assignment, item.detail);
  return {
    assignment: item.assignment, piece: item.id, slot: item.slot, rev: item.rev, state: item.state,
    freshness: item.freshness, changed: item.changed, lastSeq: item.lastSeq,
    receipt: evidence ? { state: evidence.receipt.state, seq: evidence.receipt.seq } : null,
    current: item.current && current(item.current),
    ...(item.result && { result: result(b, item.result) }),
    ...(item.latestPartial && { latestPartial: result(b, item.latestPartial) }),
  };
}

export function joinView(j: Join) {
  return {
    assignment: j.assignment, join: j.id, joinRev: j.rev, selector: j.selector, state: j.state,
    ready: j.ready, pending: j.pending, watermark: j.watermark,
    ...(j.interrupt && { interrupt: j.interrupt }), ...(j.winningEvent && { winningEvent: j.winningEvent }),
    ...(j.deadline !== undefined && { deadline: j.deadline }),
  };
}

export function subscription(s: Subscription) {
  return {
    subscription: s.id, mode: s.mode, changes: s.changes, rev: s.rev, lastSeen: s.lastSeen,
    ...(s.nextDue !== undefined && { nextDue: s.nextDue }),
    ...(s.checkEveryMs !== undefined && { checkEveryMs: s.checkEveryMs }),
  };
}

export function message(b: Bound, m: WorkMessage) {
  const actor = b.call.admission.scope.principal;
  return { id: m.id, kind: m.kind, state: m.state, rev: m.rev, priority: m.priority, seq: m.seq,
    receipt: { state: m.receipt.state, seq: m.receipt.seq },
    direction: m.from === actor ? "out" : m.recipient === actor ? "in" : "observed",
    ...(m.replyTo && { replyTo: m.replyTo }) };
}

function event(e: WorkEventSummary) {
  return { ...identity(e.work), id: e.id, kind: e.kind, seq: e.seq, at: e.at, rev: e.rev };
}

function cursor(b: Bound, token?: string) {
  if (token === undefined) return;
  const value = b.binding.open(token);
  if (value?.kind !== "cursor") throw new Invalid();
  return value.cursor;
}

function request(b: Bound, a: { limit?: number; cursor?: string } = {}) {
  const { bytes, scan, rows } = b.deps.limits;
  return { cursor: cursor(b, a.cursor), limit: Math.min(rows, a.limit ?? rows), bytes, scan, signal: b.call.signal };
}

function metadata<T>(b: Bound, p: WorkPage<T>) {
  const { scope } = b.call.admission;
  if (p.generation !== scope.generation || p.epoch !== scope.path.epoch || !equal(p.scope, scope.path) ||
    p.items.length > b.deps.limits.rows) throw new Unavailable();
  return {
    asOf: p.asOf, watermark: p.watermark, oldest: p.oldest, high: p.high, through: p.through,
    more: p.more,
    gaps: p.gaps.map(({ from, to, reason }) => ({ from, to, reason })),
    ...(p.unavailable && { unavailable: p.unavailable }),
    ...(p.more && { next: b.binding.seal({ kind: "cursor", cursor: p.next }) }),
  };
}

function page<T>(b: Bound, p: WorkPage<T>, project: (row: T) => JsonValue) {
  return { ...metadata(b, p), items: p.items.map(project) };
}

async function pieces(b: Bound, p: WorkPage<PieceSummary>) {
  const info = metadata(b, p);
  const items = [];
  for (const row of p.items) items.push(await piece(b, row));
  return { ...info, items };
}

export async function list(b: Bound, args: Args<"work_list">) {
  const p = await b.binding.service.work.list(b.call.admission.scope, { ...request(b, args), state: args.state });
  return page(b, p, ({ assignment, rev, status }) => ({ assignment, rev, status }));
}

export async function range(b: Bound, args: Args<"work_result">, sources: SourceMaterial[]): Promise<JsonObject> {
  if (args.to <= args.from) throw new Invalid();
  const handle = b.binding.open(args.result);
  if (handle?.kind !== "result") throw new Forbidden();
  const { target } = handle;
  const { bytes, scan } = b.deps.limits;
  const { scope } = b.call.admission;
  const r = await b.binding.service.work.result(scope, { work: target.work, result: target.result },
    { bytes, scan, signal: b.call.signal, from: args.from, to: args.to, cursor: cursor(b, args.cursor) });
  if (r.unavailable) return { unavailable: r.unavailable };
  if (!equal(r.work, target.work) || !equal(r.result, target.result) || r.provisional !== target.provisional ||
    r.revision !== target.result.rev || r.generation !== scope.generation || !equal(r.scope, scope.path) ||
    r.field !== "result" || r.epoch !== scope.path.epoch || r.from !== args.from || r.to > args.to || r.to < r.from ||
    (r.next !== undefined && (!r.cursor || r.next !== r.to || r.next <= r.from))) throw new Unavailable();
  if (r.text !== undefined) sources.push({ source: target.result, mode: "reference", size: r.text.length, unit: "utf16" });
  return {
    ...identity(target.work), result: args.result, provisional: r.provisional, revision: r.revision,
    from: r.from, to: r.to, missing: r.missing.map(({ from, to }) => ({ from, to })),
    ...(r.text !== undefined && { text: r.text }), ...(r.total !== undefined && { total: r.total }),
    ...(r.next !== undefined && { next: r.next, cursor: b.binding.seal({ kind: "cursor", cursor: r.cursor }) }),
  };
}

type Materials = Extract<WorkSection, { piece: string }>;

async function materials(b: Bound, s: Materials, req: WorkRequest, sources: SourceMaterial[]) {
  const { binding, call } = b;
  const { service } = binding;
  const { scope } = call.admission;
  const key = { assignment: s.assignment, piece: s.piece, rev: s.pieceRev };
  const kind = s.section === "questions" ? "question" : "delivery";
  const rows = await service.work.details(scope, { ...s, section: kind === "question" ? "questions" : "deliveries" }, req);
  const info = metadata(b, rows);
  const items: JsonObject[] = [];
  let remaining = b.deps.limits.bytes;
  for (const ref of rows.items) {
    call.signal.throwIfAborted();
    const m = kind === "delivery" ? await service.messageDetail(scope, s.assignment, s.piece, ref) : undefined;
    if (kind === "delivery" && !m) continue;
    const body: Ref = m?.bodyRef ?? ref;
    const visible = remaining > 0 ? await binding.inspect(kind, key, body, remaining) : undefined;
    if (!visible || !equal(visible.source.source, body)) {
      if (m) items.push(message(b, m));
      continue;
    }
    if ((remaining -= Buffer.byteLength(visible.text)) < 0) throw new Unavailable();
    sources.push(visible.source);
    const fields = { text: visible.text, size: visible.source.size, unit: visible.source.unit };
    items.push(m ? { ...message(b, m), ...fields }
      : { ...fields, question: binding.seal({ kind: "question", ...key, question: body }) });
  }
  return { ...info, items };
}

export async function read(b: Bound, args: Args<"work_read">, sources: SourceMaterial[]) {
  const api = b.binding.service.work;
  const scope = b.call.admission.scope;
  const s = sectionOf(args);
  const req = request(b, args);
  if (s === "pieces") {
    const p = await api.read(scope, args.assignment, args.rev, req);
    if (!("items" in p)) return { unavailable: p.unavailable };
    return { assignment: p.assignment, rev: p.rev, status: p.status, ...await pieces(b, p) };
  }
  if (s === "events" || s === "check") {
    const p = await api[s](scope, args.assignment, sequence(args.after ?? "0"), req);
    return page(b, p, event);
  }
  // Narrow the discriminant before selecting the generic WorkRow projection.
  function detail<K extends WorkSection["section"]>(section: WorkSection & { section: K }, show: (row: WorkRow[K]) => JsonValue) {
    return api.details(scope, section, req).then(p => page(b, p, show));
  }
  switch (s.section) {
    case "joins": return detail({ ...s, section: s.section }, joinView);
    case "subscriptions": return detail({ ...s, section: s.section }, subscription);
    case "ready": case "pending": return pieces(b, await api.details(scope, s, req));
    case "attempts": return detail({ ...s, section: s.section }, row => ({
      ...identity(row), ...(row.submission && { submission: current(row.submission) }),
    }));
    case "waits": return detail({ ...s, section: s.section }, ({ id, rev, since }) => ({ id, rev, since }));
    case "partials": return detail({ ...s, section: s.section }, row => result(b, row));
    case "questions": case "deliveries": return materials(b, s, req, sources);
    case "effects": return detail({ ...s, section: s.section }, ({ rev }) => ({ rev }));
  }
}

// The join revision pins both sets, including the pending siblings of a winner.
// A subsequent read may see a newer head. Never substitute its piece versions.
export async function outcomes(b: Bound, j: Join): Promise<JsonObject> {
  const { scope } = b.call.admission;
  const api = b.binding.service.work;
  const head = await api.read(scope, j.assignment, undefined, request(b, { limit: 1 }));
  if (!("items" in head)) return { unavailable: head.unavailable };
  const at = { assignment: j.assignment, rev: head.rev, join: j.id, joinRev: j.rev };
  const rows = async (section: "ready" | "pending") => {
    b.call.signal.throwIfAborted();
    const p = await api.details(scope, { ...at, section }, request(b));
    return pieces(b, p);
  };
  return { rev: head.rev, ready: await rows("ready"), pending: await rows("pending") };
}
