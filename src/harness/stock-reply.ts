// One authenticated projection per turn. Every mutation joins the owning
// session writer. A grant can describe its own operation, never a Pi object.
import { AsyncLocalStorage } from "node:async_hooks";
import type { CauseRun, DeliveryWriter, SayAnswer, StretchInput } from "../standing/api";
import type { WriterFrame } from "../agents/player";
import type { LoopToolCtx } from "../loop/types";
import { saidDataOf } from "../durable/said";
import { KEYS } from "../durable/seat";
import { STRETCH } from "../durable/standing";
import { InboxDoc, type ConversationId, type EntryId, type Tx } from "@earendil-works/pi-durable";
import { createHash } from "node:crypto";
import type { AgentRef, ProducerLeadSession, ReplyDelegation, CarriedWindowsView, CarryRequest, CarryWindowsOptions, ContractFacet, ContractGrant as Grant, EffectIntent,
  Environment, ImportWindow, Receipt, ReplyPermit, ReplyReleaseCandidate, ReplyRequest,
  Ref, ReleaseCut, ReleaseForm, ReplySink, Scope, ToolAdmission, TrustedChatScope } from "../contract";
import { bounded, Budget, Documents, cut, key, partition, snapshot, type Read } from "../evidence/storage";
import { type PartEdit, mend } from "../reply/draft";
import { frontier, placements, protectedView, recordDraft, state, type Placement } from "../reply/protected";
import { transact, type Action } from "../windows/actions";
import { windowAuthority } from "../windows/authority";
import { carryShared, windowCut } from "../windows/carry";
import { isCarryableTurnWindow, memberOf } from "../windows/kept";
import { bytes, check, hash, same, Store, type Seat } from "../windows/storage";
import { named, type Binding } from "./authority";
import type { stockArtifacts } from "./stock-artifacts";
import { custody, placedWriters, verifyIncarnation, verifyLead } from "./stock-producer";
import type { StockEvidence } from "./stock-evidence";
import type { stockWindows } from "./stock-windows";

type Active = Parameters<Parameters<StockEvidence["record"]>[2]>[0];
type Importer = (tx: Tx, seat: Seat) => Promise<Ref[]>;
type Links = Pick<StockEvidence, "record" | "effect"> & {
  live(): boolean;
  current(): Grant;
  pin(grant: Grant, binding?: Binding): () => boolean;
  facet: ContractFacet;
  draft<T>(g: Grant, action: "draft.accept" | "draft.edit",
    run: (verify: (seat: Seat, tx: Tx) => Promise<void>) => Promise<T>): Promise<T>;
  checkTool(a: Active, tx: Tx, admission: ToolAdmission, tool: string, call: string): Promise<void>;
  create<T>(s: TrustedChatScope, input: ImportWindow, run: (create: Importer) => Promise<T>): Promise<T>;
  stock: ReturnType<typeof stockArtifacts>;
  windows: ReturnType<typeof stockWindows>;
};
type Verify = (seat: Seat, tx: Tx) => Promise<void>;
type Caller = Pick<ReplyRequest, "by" | "run" | "call" | "admission">;
type Send = Caller & {
  text: string; names: string[]; final: boolean; form: ReleaseForm; joiner: string;
  file?: { path: string; hash: string };
  opened?: import("../contract").ProducerLeadSession;
  standingWriter?: { key: string; incarnation: string; conversation: number; entry: number };
  lead: number; writer?: number; seat: Seat; sink: ReplySink; current(): boolean;
};
type Release = NonNullable<ReplyPermit["release"]>;
type Slot = ReturnType<typeof protectedView>;
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const at = (s: Scope) => [s.user, s.chat, s.session, s.turn];

async function sessions(tx: Tx, roster: Release, input: Send, max: number) {
  const positions: ReleaseCut["sessions"] = [];
  const actor = input.opened?.standing ?? input.opened;
  check(roster.sessions.length > 0 && roster.sessions.length <= max &&
    roster.sessions.find(p => p.key === roster.lead)?.conversation === input.lead &&
    (!actor || roster.lead === actor.key && input.lead === actor.conversation &&
      roster.sessions.find(p => p.key === roster.lead)?.incarnation === actor.incarnation) &&
    (input.form !== "narrator-live" || !!roster.writer) &&
    (input.writer === undefined || !!roster.writer && roster.sessions.find(p => p.key === roster.writer)?.conversation === input.writer) &&
    new Set(roster.sessions.map(p => p.conversation)).size === roster.sessions.length);
  const completed = input.standingWriter;
  if (completed) check(roster.writer === completed.key && input.writer === completed.conversation &&
    roster.sessions.find(p => p.key === completed.key)?.incarnation === completed.incarnation &&
    (await tx.doc(KEYS, "standing:" + completed.key, 0)).id === completed.conversation, "stale");
  let left = max;
  for (const p of roster.sessions) {
    const id = p.conversation as ConversationId;
    const entry = await tx.latestEntryId(id);
    check(named(p.key) && named(p.incarnation) && Number.isSafeInteger(id) && id > 0 && entry && entry > 0 &&
      (await tx.entry(entry))?.conversationId === id);
    if (completed?.conversation === id) check(entry === completed.entry, "stale");
    const { items } = await tx.doc(InboxDoc, id);
    check((left -= items.length) >= 0, "overloaded");
    positions.push({ ...p, entry, inbox: hash(items.map(i => i.id)) });
  }
  return positions;
}

// A receipt proves the local decision. Only a matching completed cut
// proves placement. Never turn a pending decision into another send.
async function placementProof(db: Store, read: Read, store: string, prepare: string, complete: boolean) {
  const id = key(partition(db.s, store), "cut", prepare);
  const mark = await read<ReleaseCut>(cut, key(id, complete ? "complete" : "unresolved"));
  const saved = await db.get(placements, prepare);
  check(mark && saved && mark.prepare === prepare && same(mark.scope, db.s.path) &&
    same(saved.cut, complete ? mark : { ...mark, state: "prepared" }) &&
    saved.part.digest === sha(saved.text) && saved.receipt.state === "committed" &&
    same(saved.receipt.resultRefs, [saved.part]) && same(saved.receipt.changes, [saved.part]) &&
    (complete ? mark.state === "complete" && mark.completion === hash([prepare, saved.receipt, saved.part, saved.order]) :
      mark.state === "unresolved"));
  return { cut: mark, receipt: saved.receipt, accepted: saved.part, final: saved.final, order: saved.order };
}

export type ReplyOwner = ReturnType<typeof stockReply>;

export function stockReply(env: Environment) {
  let links: Links;
  const slots = new Map<string, Slot>();
  const pending = new Map<string, Set<Promise<unknown>>>();
  const owners = new WeakMap<Slot["view"], string>();
  const cuts = new WeakMap<Tx, { binding: Binding; digest: string }>();
  const decisions = new WeakMap<Tx, { binding: Binding; digest: string }>();
  const visible = new WeakMap<Binding, Ref>();
  function identify(where: Scope) {
    check(links && links.live(), "forbidden");
    const g = links.current();
    const s = g.scope as TrustedChatScope;
    check(s.chat && s.turn && s.path.turn === s.turn && same(at(s), at(where)), "forbidden");
    return { g, s, id: hash([s.host, s.user, s.chat, s.session, s.path, s.generation, g.store]) };
  }
  function slot(where: Scope) {
    const { id } = identify(where);
    let cached = slots.get(id);
    if (!cached) {
      cached = protectedView(({ value, t, fields, sources }) => {
        const { g, id: current } = identify(where);
        const e = g.entries.find(e => e.target.name === "reply");
        const member = g.agent && e?.members.find(m => m.who === memberOf(g.agent!) || m.as === "reader" && m.who === "*");
        return current === id && g.use.kind !== "recover" && !!e && e.target.state === "active" && e.rights.includes("read") &&
          !!member && g.field(t, { section: "members", ...member }) &&
          (!value.window || e.target.id === value.window.id && g.field(e.target, value.window)) &&
          same(e.target, t) && value.parts.every(p => g.field(t, p.ref)) &&
          fields.every(row => g.field(t, row)) && sources.every(r => g.visible(r)) && g.current();
      });
      slots.set(id, cached);
      owners.set(cached.view, id);
    }
    return cached;
  }
  function track<T>(where: Scope, fn: () => Promise<T>): Promise<T> {
    const k = hash(at(where));
    const set = pending.get(k) ?? new Set<Promise<unknown>>();
    pending.set(k, set);
    const p = fn().finally(() => {
      set.delete(p);
      if (!set.size) pending.delete(k);
    });
    set.add(p);
    return p;
  }
  async function settled(where: Scope) {
    const set = pending.get(hash(at(where)));
    while (set?.size) await Promise.allSettled([...set]);
  }
  async function record<T>(where: Scope, run: (a: Active, g: Grant, s: TrustedChatScope, valid: () => boolean,
    db: (tx?: Tx) => Store) => Promise<T>) {
    const { g, s } = identify(where);
    check(g.use.kind === "evidence" && g.use.action === "record", "forbidden");
    return links.record(s, g.use.target, async a => {
      const valid = links.pin(g, a.binding);
      const { options, auth } = links.windows.bound(a.binding, undefined, undefined, a.seat);
      const result = await run(a, g, s, valid, tx => new Store(options, s, auth, a.seat, tx));
      check(valid(), "forbidden");
      return result;
    });
  }
  async function refresh(where: Scope) {
    const cache = slot(where);
    try {
      const next = await record(where, async (a, g, _s, valid, db) => {
        const reader = db();
        const current = await state(reader);
        const { pending, done, last } = current.value;
        const prepare = pending ?? done ?? last;
        const placement = prepare && await placementProof(reader, snapshot(a.seat, new Budget(g.limits)), g.store, prepare, !pending);
        if (placement) check(g.visible(placement.accepted) && placement.order === current.value.next - Number(!pending) &&
          (pending || placement.final === !!done), "forbidden");
        check(valid() && same(current.value, await reader.get(frontier, current.t.id) ?? { parts: [], next: 0 }));
        return { ...current, placement: placement || undefined };
      });
      cache.install(next);
      return next;
    } catch (e) { cache.invalidate(); throw e; }
  }
  function permit(g: Grant, request: ReplyRequest, candidate?: ReplyReleaseCandidate) {
    check(same(request.by, g.agent) && g.actor === request.by.id && g.run === request.run && !!g.reply &&
      !("root" in g.origin) && g.origin.run === request.run, "forbidden");
    const admission = request.admission;
    check(!admission || g.permits(admission, "admission"), "forbidden");
    const ask = () => candidate ? g.reply?.(structuredClone(request), Object.freeze({
      ...candidate, names: Object.freeze([...candidate.names]),
      ...(candidate.file && { file: Object.freeze({ ...candidate.file }) }),
    })) : g.reply?.(structuredClone(request));
    const proof = structuredClone(ask());
    check(proof && named(proof.op) && proof.sources.length <= g.limits.scan &&
      bytes(proof) <= g.limits.documentBytes && proof.sources.every(r => g.visible(r)), "forbidden");
    return { proof, allows: () => g.current() && (!admission || g.permits(admission, "effect")) && same(proof, ask()) &&
      proof.sources.every(r => g.visible(r)) };
  }
  // A returned writer's prose is kept after its parent regains control.
  // Re-enter the actual writer, never attribute its work to the parent.
  async function asWriter<T>(where: Scope, caller: Caller, run: (current: () => boolean) => Promise<T>) {
    const parent = identify(where);
    if (same(parent.g.agent, caller.by)) return run(() => parent.g.current());
    const { by, run: id, call } = caller;
    const writer = links.facet.writer?.bind(links.facet);
    const valid = links.pin(parent.g);
    check(writer && !caller.admission && parent.g.run === id && valid(), "forbidden");
    const result = await writer(structuredClone({ by, run: id, call }), async () => {
      const next = identify(where);
      check(parent.g.current() && next.id === parent.id && next.g.root === parent.g.root &&
        next.g.run === id && same(next.g.agent, by), "forbidden");
      return run(() => parent.g.current());
    });
    check(valid(), "forbidden");
    return result;
  }
  async function change(where: Scope, caller: Caller, kind: "make" | "write" | "edit",
    name?: string, edit?: PartEdit, beats?: readonly string[], accepted?: { expected: Ref; current(): boolean; verify: Verify }) {
    const cache = slot(where);
    const apply = async (parent = () => true) => {
      const seen = cache.snapshot();
      const before = await refresh(where);
      const { t, value } = before;
      check((kind === "make" || same(seen, value)) && (!accepted || same(accepted.expected, value.window)), "stale");
      if (kind === "make" && value.window) {
        check(!value.pending && !value.done, "unavailable");
        return;
      }
      const previous = before.parts.find(p => p.name === name);
      const action: Action = kind === "make"
        ? { kind: "make", name: "reply", by: caller.by, made: { life: "turn",
          members: identify(where).g.entries.find(e => e.target.id === t.id)!.members.filter(m => m.as !== "owner") } }
        : { kind: "write", name: "reply", by: caller.by, part: name!, change: edit! };
      const result = await record(where, async (a, g, s, valid, db) => {
        const request: ReplyRequest = { ...caller, action: kind, expected: value.window ?? null,
          order: value.next, digest: hash([action, beats]) };
        const { proof, allows } = permit(g, request);
        const active = () => parent() && valid() && allows() && (!accepted || accepted.current());
        check(!proof.release && active() && !value.pending && !value.done &&
          (kind !== "edit" || previous && edit && mend(previous.text, edit).ok), "forbidden");
        const commit = (verify?: (seat: Seat, tx: Tx) => Promise<void>) => a.seat.harness.commit(async tx => {
          await verify?.(a.seat, tx);
          const store = db(tx);
          const w = a.service.transaction(s, tx);
          if (caller.admission) await links.checkTool(a, tx, caller.admission, "reply_edit", caller.call!);
          await w.verify(g.basis);
          await w.verify({ scope: s.path, sources: proof.sources, contracts: [], reads: [] });
          const result = await transact({ ...store.options, draft: recordDraft,
            async authorize(_, target) { return same(t, target) && active(); },
            async settle() { return active(); } },
            { scope: s, seat: a.seat, tx, auth: store.auth },
            { op: proof.op, index: 0, expected: value.window?.rev ?? null, sources: proof.sources, action });
          const current = await state(store);
          check(same(current.value.window, result.cut.ref) && active());
          if (kind === "write" && !result.replay) {
            const part = current.value.parts.find(p => p.name === name)!;
            part.since = [];
            part.beats = beats && [...beats];
            await store.put(frontier, current.value, t.id);
          }
          check(active(), "forbidden");
          return { receipt: result.receipt, next: await state(store) };
        }, a.seat.own);
        return accepted ? commit(accepted.verify) : kind === "make" ? commit() : links.draft(g, previous ? "draft.edit" : "draft.accept", commit);
      });
      check(!caller.admission || identify(where).g.permits(caller.admission, "disclosure"), "forbidden");
      cache.install(result.next);
      return result.receipt;
    };
    return track(where, () => kind === "write" ? asWriter(where, caller, apply) : apply());
  }

  // Keep the parent's dispatched call separate from the writer's own
  // stretch. Re-enter each holder only around its own authenticated work.
  async function delegate(where: Scope, ctx: LoopToolCtx, opened: ProducerLeadSession,
    destination: { key: string; session: string; conversation: ConversationId },
    actor: Pick<AgentRef, "definition" | "agentLane" | "tier">, part: string, beats?: readonly string[]) {
    const { admission, pi, agent, run, callId, signal } = ctx;
    const { key: name, conversation, session } = destination;
    const { g, s, id } = identify(where);
    const writer = links.facet.writer;
    const capture = env.authority?.producer?.capture();
    check(writer && capture && pi && admission && !admission.parent && !admission.intents.length && opened.standing &&
      name !== agent.key && name === actor.definition && same(agent, g.agent) && run === g.run &&
      same(s, admission.scope) && same(g.origin, admission.work) && pi.api.callId === callId &&
      pi.api.conversationId === opened.standing.conversation && conversation !== pi.api.conversationId &&
      admission.invocation === key(s, pi.api.conversationId, pi.api.taskId) && g.permits(admission, "admission"), "forbidden");
    const valid = links.pin(g);
    const current = () => !signal.aborted && valid() && writer === links.facet.writer && g.permits(admission, "effect");
    check(!beats || beats.length <= g.limits.scan, "overloaded");
    bounded([admission, part, beats], g.limits.documentBytes);
    const initial = await refresh(where);
    const expected = initial.value.window;
    const incarnation = await record(where, async a => {
      const at = await a.seat.standingReader.incarnation(a.seat, s.user, name);
      await a.seat.harness.commit(tx => links.checkTool(a, tx, admission, "write_reply", callId), a.seat.own);
      return at;
    });
    check(current() && expected && named(incarnation) && !initial.value.done && !initial.value.pending, "forbidden");
    const item = hash([pi.api.taskId, callId, name]);
    const request = "said:" + pi.api.taskId + ":" + callId + ":" + name;
    let delivery: DeliveryWriter | undefined;
    let placement: ReplyDelegation | undefined;
    let caller: Caller | undefined;
    let stamp: string | undefined;
    let source: string | undefined;
    let tip: number | undefined;
    let attach: ((input: StretchInput) => void) | undefined;
    let started: Promise<SayAnswer> | undefined;

    async function verify(a: Active, tx: Tx, final?: { stretch: string; text: string }) {
      check(delivery && placement && caller && current() && a.binding.current(), "forbidden");
      await verifyLead(tx, s.turn!, opened);
      await links.checkTool(a, tx, admission!, "write_reply", callId);
      const input = await tx.submissionByRequest(conversation, request);
      check(input?.type === "input" && input.entry === placement.entry &&
        (await tx.doc(KEYS, "standing:" + name, 0)).id === conversation, "stale");
      const entry = await tx.entry(input.entry);
      check(entry?.conversationId === conversation && hash(saidDataOf(entry)) === source &&
        await delivery.current(tx, name, conversation) && current(), "forbidden");
      if (!final) {
        check(input.status === "placed", "stale");
        return;
      }
      const stretch = await tx.doc(STRETCH, final.stretch, {});
      check(input.status === "done" && stretch.status === "done" && stretch.id === final.stretch &&
        stretch.conversation === conversation && stretch.turn === s.turn && !stretch.givenBack &&
        same(stretch.cause, { run, turn: s.turn }) && same(stretch.ran, { session: s.session, turn: s.turn, handle: caller.by.id }) &&
        Array.isArray(stretch.took) && stretch.took.length <= g.limits.scan && stretch.took.includes(item) &&
        stretch.words === final.text && stretch.last === await tx.latestEntryId(conversation) &&
        input.answer <= stretch.last && (await tx.entry(input.answer))?.conversationId === conversation, "stale");
      check(!tip || tip === stretch.last, "stale");
      tip = stretch.last;
      return { stretch: final.stretch, answer: input.answer, sha256: sha(final.text) };
    }

    async function entered<T>(a: Active, use: ReplyDelegation, work: (held: Active, live: () => boolean) => Promise<T>) {
      const parent = AsyncLocalStorage.snapshot();
      const live = () => parent(current) && a.binding.current() && delivery?.pinned(name) === true;
      await verifyIncarnation(a.seat, s.user, opened);
      check(caller && live() && await a.seat.standingReader.incarnation(a.seat, s.user, name) === incarnation, "stale");
      bounded(use, g.limits.documentBytes);
      let open = true;
      let ran: Promise<T> | undefined;
      try {
        await writer!.call(links.facet, structuredClone(caller), async () => {
          check(open && !ran && live(), "forbidden");
          open = false;
          ran = record(where, async (held, child, scope, allowed) => {
            const identity = hash([custody(held.binding.lease), child.use, child.limits, child.entries, child.role]);
            const proof = env.authority?.producer?.record();
            check(held.seat === a.seat && identify(where).id === id && child.root === g.root &&
              scope.grant.id !== s.grant.id && same(child.agent, caller!.by) && child.actor === caller!.by.id &&
              child.run === caller!.run && same(child.basis, admission!.basis) &&
              same(child.origin, { ...admission!.work, run: caller!.run, conversation: String(conversation) }) &&
              proof?.session === session && proof.role === "stretch" && !proof.lead &&
              (!stamp || stamp === identity) && live() && allowed(), "forbidden");
            stamp = identity;
            return work(held, () => live() && allowed());
          });
          return ran;
        }, structuredClone(use));
      } finally {
        open = false;
        if (ran) await ran;
      }
      check(ran && live(), "forbidden");
      return ran;
    }

    const wake: NonNullable<ReturnType<NonNullable<CauseRun["writer"]>>> = {
      item,
      async enter(data, entry, childRun, handle, start) {
        check(!started && delivery && data.id === item && data.to === name && data.session === s.session && data.turn === s.turn &&
          data.cause?.run === run && same(data.from, { key: agent.key, agent }) && data.wake && data.waits &&
          data.purpose === "part" && !data.window && childRun !== run && handle !== agent.id, "forbidden");
        source = hash(data);
        caller = { by: { ...actor, id: handle, key: name }, run: childRun, call: callId };
        placement = { parent: admission, item, entry, session, incarnation, conversation, part, ...(beats && { beats: [...beats] }) };
        return started = capture(() => record(where, async a => {
          await a.seat.harness.commit(tx => verify(a, tx), a.seat.own);
          const parent = AsyncLocalStorage.snapshot();
          return entered(a, placement!, async (held, live) => {
            let loop: StretchInput["loop"] | undefined;
            attach = input => {
              check(!loop && input.key === name && input.handle === handle && input.definition === actor.definition &&
                input.session === session && input.loop.conversation === conversation && live(), "forbidden");
              loop = input.loop;
              placedWriters.set(loop, async (lease, seat) => {
                if (seat !== held.seat || loop?.conversation !== conversation || !live() ||
                  custody(lease) !== custody(held.binding.lease) || !same(lease.use, held.binding.lease.use) ||
                  !same(lease.limits, held.binding.lease.limits)) return false;
                await parent(() => seat.harness.commit(tx => verify(a, tx), seat.own));
                return live();
              });
            };
            try { return await start(); }
            finally { attach = undefined; if (loop) placedWriters.delete(loop); }
          });
        }));
      },
    };
    return {
      wake,
      async deliver<T>(template: WriterFrame["reply"]["template"], fields: import("../contract").JsonObject,
        render: () => string, ready: () => Promise<boolean>, send: (text: string, frame: WriterFrame) => Promise<T>) {
        check(current() && same(slot(where).snapshot(), initial.value), "stale");
        bounded(fields, g.limits.documentBytes);
        const text = render();
        check(text.isWellFormed() && text.length <= g.limits.documentBytes &&
          Buffer.byteLength(text) <= g.limits.documentBytes, "overloaded");
        const reply = { admission: hash(admission), target: name, window: expected, template, fields: hash(fields), content: hash(text) };
        return record(where, async (a, _, __, valid, db) => send(text, {
          reply,
          placed(value) {
            check(value && !delivery && value.task === pi.api.taskId && value.id(name) === item && current(), "forbidden");
            delivery = value;
          },
          ready,
          async verify(tx, to) {
            check(to === conversation && current() && valid(), "forbidden");
            await verifyLead(tx, s.turn!, opened);
            await links.checkTool(a, tx, admission, "write_reply", callId);
            const snapshot = await state(db(tx));
            check(same(snapshot.value, initial.value) && same(slot(where).snapshot(), initial.value) &&
              (await tx.doc(KEYS, "standing:" + name, 0)).id === to && current() && valid(), "stale");
          },
        }));
      },
      attach(input: StretchInput) { check(attach, "forbidden"); attach(input); },
      async accept(by: AgentRef, stretch: string, text: string) {
        const done = await started;
        check(done?.kind === "answered" && done.by === name && done.status === "done" && done.stretch === stretch &&
          done.words === text && text.isWellFormed() && text.length <= g.limits.documentBytes && bytes(text) <= g.limits.documentBytes &&
          caller && same(caller.by, by) && placement && stamp && current(), "forbidden");
        await record(where, async a => {
          const final = { stretch, text };
          const completed = await a.seat.harness.commit(tx => verify(a, tx, final), a.seat.own);
          check(completed && same((await refresh(where)).value.window, expected), "stale");
          const parent = AsyncLocalStorage.snapshot();
          const action = initial.value.parts.some(p => p.name === part) ? "draft.edit" : "draft.accept";
          await links.draft(g, action, async guard => {
            const inspect = AsyncLocalStorage.snapshot();
            await parent(() => entered(a, { ...placement!, completed }, async (_, live) => {
              await change(where, caller!, "write", part, { text }, beats, {
                expected, current: live,
                async verify(seat, tx) {
                  check(seat === a.seat && same(completed, await parent(() => verify(a, tx, final))), "stale");
                  await inspect(() => guard(seat, tx));
                },
              });
            }));
          });
          check(current() && g.permits(admission, "disclosure"), "forbidden");
        });
        check(tip, "stale");
        return { key: name, incarnation, conversation, entry: tip };
      },
    };
  }

  function release(where: Scope, input: Send) {
    const place = async (parent = () => true) => {
      const cache = slot(where);
      const { text, form, final, joiner, seat, sink, lead, writer, by, run, call } = input;
      const seen = cache.snapshot();
      const { value, parts, t } = await refresh(where);
      check(same(seen, value), "stale");
      const order = value.next;
      const first = parts.filter(p => p.releasedAt === undefined);
      check(input.names.length <= first.length, "forbidden");
      const names = [...input.names];
      const next = first.slice(0, names.length);
      check(value.window && !value.done && !value.pending && sink.accepted && input.current() && text.isWellFormed() &&
        (form === "narrator" ? same(next.map(p => p.name), names) && (final ? names.length === first.length : names.length > 0) &&
          (names.length ? text === (order ? joiner : "") + cache.view.joinParts(next, joiner) : order > 0 && !text) :
          final && names.length === 0 && !order && text.trim()), "forbidden");
      const result = await record(where, async (a, g, s, valid, db) => {
        check(seat === a.seat && valid() && input.current() && names.length <= g.limits.scan &&
          text.length <= g.limits.documentBytes && bytes(text) <= g.limits.documentBytes, "forbidden");
        const sha256 = sha(text);
        const file = input.file && { path: input.file.path, hash: input.file.hash };
        if (form === "file") check(file && file.hash === sha256, "forbidden");
        const candidate: ReplyReleaseCandidate = { form, final, names, sha256, lead,
          ...(writer !== undefined && { writer }), ...(file && { file }) };
        bounded(candidate, g.limits.documentBytes);
        const request: ReplyRequest = { by, run, call, admission: input.admission, action: "release", expected: value.window ?? null, order,
          digest: hash([form, final, names, sha256, lead, writer, file]) };
        const { proof, allows } = permit(g, request, candidate);
        const { release: roster, op } = proof;
        if (form === "file") check(proof.sources.some(r => r.kind === "file" && r.id === file?.path && r.digest === sha256), "forbidden");
        check(roster && named(roster.bindingRev) && roster.windows.length <= g.limits.scan && roster.windows.includes("reply") &&
          !("root" in g.origin) && g.origin.run === run && input.current(), "forbidden");
        const part: Ref = { kind: "reply-part", space: s.path.space, id: key(s.path, s.generation, t.id, order),
          rev: hash([request, proof]), digest: sha256 };
        const action = "reply.release";
        const intent: EffectIntent = { op, index: 0, actor: s.principal, origin: g.origin, basis: g.basis,
          kind: action, target: part.id, argsDigest: hash([part, order]) };
        const use = { kind: "effect" as const, intent, action, bindingRev: roster.bindingRev, local: true };
        return links.effect(s, use, active => links.stock.effect(s, intent, action, async v => {
          const nested = links.current();
          const held = links.pin(nested, active.binding);
          const checkGrant = () => parent() && valid() && allows() && held() && v.binding.current() && input.current() &&
            same(nested.use, use) && same(v.binding.lease.use, use) && nested.visible(part) && nested.writable(t, "release");
          const target = nested.entries.find(e => e.target.id === t.id);
          check(checkGrant() && active.seat === seat && v.seat === seat && target?.rights.includes("release") &&
            target.members.some(m => m.who === memberOf(by) && (m.as === "owner" || m.as === "writer")) &&
            nested.writable(t, "release"), "forbidden");
          const p = await v.commits.preEmission(s, intent, part, order);
          check(p.prepared, "forbidden");
          const { fence } = p;
          const prepare = fence.id;
          const receipt: Receipt = { state: "committed", op, index: 0, attempt: intent.origin.attempt,
            seq: String(order + 1) as Receipt["seq"], prior: [], changes: [part], resultRefs: [part] };
          async function checkpoint(mode: "prepare" | "before" | "complete") {
            if (input.opened) await verifyIncarnation(seat, s.user, input.opened);
            const writer = input.standingWriter;
            if (writer) check(await seat.standingReader.incarnation(seat, s.user, writer.key) === writer.incarnation, "stale");
            return seat.harness.commit(async tx => {
              if (input.opened) {
                check(s.turn, "forbidden");
                await verifyLead(tx, s.turn, input.opened);
              }
              const store = db(tx);
              const w = a.service.transaction(s, tx);
              if (input.admission) await links.checkTool(a, tx, input.admission, "reply_release", call!);
              const current = await state(store);
              check(checkGrant() && same(t, current.t) &&
                same(current.value, mode === "prepare" ? value : { ...value, pending: prepare }), "stale");
              const e = { scope: s, seat, tx, auth: store.auth };
              const windows = await windowCut(store.options, e, roster!.windows);
              const positions = { ...windows, scope: s.path, prepare, lead: roster!.lead, writer: roster!.writer,
                sessions: await sessions(tx, roster!, input, g.limits.scan), high: await w.high() };
              const prepared: ReleaseCut = { ...positions, state: "prepared" };
              const prior = await store.get(placements, prepare);
              const placement: Placement = { cut: prepared, text, part, order, receipt, final, names };
              await w.verify(g.basis);
              await w.verify({ scope: s.path, sources: proof.sources, contracts: [], reads: [] });
              if (mode === "prepare") {
                check(!prior && active.binding.lease.held(fence));
                await store.put(placements, placement, prepare);
                await store.put(frontier, { ...value, pending: prepare }, t.id);
                check(same(await store.get(placements, prepare), placement));
                decisions.set(tx, { binding: v.binding, digest: hash([intent, receipt]) });
                await v.commits.accept(s, fence, { ...receipt, state: "committed" }, part, order,
                  { tx, seat, auth: v.auth, scope: s });
              } else check(same(prior, placement), "stale");
              const mark: ReleaseCut = mode === "complete" ? { ...positions, state: "complete",
                completion: hash([prepare, receipt, part, order]) } : prepared;
              cuts.set(tx, { binding: a.binding, digest: hash(mark) });
              await w.release(mark);
              if (mode === "prepare") await w.release({ ...positions, state: "unresolved" });
              if (mode === "complete") {
                const at = env.clock.now();
                for (const item of current.value.parts) if (names.includes(item.name)) item.releasedAt = at;
                delete current.value.pending;
                current.value.next++;
                current.value.last = prepare;
                if (final) current.value.done = prepare;
                await store.put(frontier, current.value, t.id);
                await store.put(placements, { ...placement, cut: mark }, prepare);
              }
              const after = await state(store);
              check(checkGrant(), "forbidden");
              return { after, mark };
            }, seat.own);
          }
          let staged = false;
          try {
            check(checkGrant(), "forbidden");
            await checkpoint("prepare");
            staged = true;
            visible.set(v.binding, part);
            const status = await v.commits.emit(s, op, 0, part, order, text, {
              async accepted(accepted, span, delta) {
                await checkpoint("before");
                check(checkGrant() && (!input.admission || g.permits(input.admission, "disclosure")) &&
                  same(accepted.decision.receipt, receipt) && delta === text &&
                  accepted.run === run && same(accepted.part, part), "forbidden");
                return sink.accepted!(accepted, span, delta);
              },
            });
            check((status === "placed" || status === "duplicate") && checkGrant(), "unavailable");
            const result = await checkpoint("complete");
            check(checkGrant(), "forbidden");
            return { ...result, part, receipt, sources: proof.sources };
          } catch (error) {
            if (!staged) await v.commits.abort(s, op, 0, "cancel").catch(() => undefined);
            throw error;
          } finally { visible.delete(v.binding); }
        }));
      });
      check(!input.admission || identify(where).g.permits(input.admission, "disclosure"), "forbidden");
      cache.install(result.after);
      return { cut: result.mark, accepted: result.part, receipt: result.receipt, sources: result.sources };
    };
    return track(where, () => input.form === "narrator-live" ? asWriter(where, input, place) : place());
  }

  async function carry(from: CarryRequest["from"], to: CarryRequest["to"], options: CarryWindowsOptions = {}): Promise<CarriedWindowsView> {
    try {
      const request = structuredClone({ from, to, options });
      const enter = links?.facet.carry?.bind(links.facet);
      check(enter && (options.asOf === undefined || options.asOf === "release"), "forbidden");
      const run = <T>(side: "source" | "destination", fn: (a: Active, g: Grant, s: TrustedChatScope,
        valid: () => boolean) => Promise<T>) => enter(side, structuredClone(request), () =>
        record(side === "source" ? request.from : request.to, async (a, g, s, valid) => {
          const mark = request.options.cut;
          check(g.use.kind === "evidence" && g.use.action === "record" && bytes(request) <= g.limits.bytes &&
            same(g.use.target, carryTarget(s, side, request)) && (!mark || mark.windows.length <= g.limits.scan &&
            mark.parts.length <= g.limits.scan && mark.sessions.length <= g.limits.scan) &&
            (request.options.names?.length ?? 0) <= g.limits.scan && valid(), "forbidden");
          return fn(a, g, s, valid);
        }));
      return await run("source", async (before, old, source, valid) => {
        const stamp = hash([old.entries, old.scope, old.use, old.store, old.checkpoint]);
        const live = () => links.live() && old.current() && before.binding.current() &&
          stamp === hash([old.entries, old.scope, old.use, old.store, old.checkpoint]);
        const { seat } = before;
        const { options: sourceOptions, facts } = links.windows.bound(before.binding, undefined, undefined, seat);
        const prior = windowAuthority(before.binding, { ...facts, current: live, seat: () => seat }, live, () => seat);
        const reader = new Store(sourceOptions, source, prior, seat);
        const reply = reader.target({ name: "reply" });
        reader.require(reply, "read");
        const latest = await reader.get(frontier, reply.id);
        check(latest?.done && !latest.pending && latest.window && same((await reader.head(reply))?.cut.ref, latest.window));
        const saved = await placementProof(reader, snapshot(seat, new Budget(old.limits)), old.store, latest.done, true);
        const mark = saved.cut;
        check(valid() && saved.final && old.visible(saved.accepted) && mark.state === "complete" &&
          mark.windows.some(r => same(r, latest.window)) &&
          (!request.options.cut || same(request.options.cut, mark)) && mark.sessions.length <= old.limits.scan &&
          mark.windows.length <= old.limits.scan && mark.parts.length <= old.limits.scan, "forbidden");
        bounded(mark, old.limits.bytes);
        for (const ref of [...mark.windows, ...mark.parts]) reader.require(reader.target({ id: ref.id }), "read", ref);
        check(valid(), "forbidden");
        request.options.cut = mark;
        return run("destination", async (after, g, destination, allowed) => {
          check(live() && after.seat === seat && old.store === g.store && old.root === g.root &&
            !same(source.grant, destination.grant) && source.principal === destination.principal &&
            source.generation === destination.generation && allowed(), "forbidden");
          const { options, auth } = links.windows.bound(after.binding, undefined, undefined, seat);
          const op = key("carry", request, source, destination);
          const creators = new Map<string, { input: ImportWindow; create: Importer }>();
          const selected = request.options.names;
          const include = (name: string) => name !== "reply" && (selected ?
            selected.some(n => n === name || name.startsWith(n + "/")) : isCarryableTurnWindow(name));
          const imports = mark.windows.filter(ref => {
            const t = prior.resolve({ id: ref.id });
            return t?.artifact && include(t.name);
          });
          check(imports.length <= g.limits.depth, "overloaded");
          const attach = async (i: number): Promise<CarriedWindowsView> => {
            const ref = imports[i];
            if (!ref) return commit();
            const input = structuredClone(g.importWindow?.(ref, structuredClone(request)));
            check(input && input.expectedRev === null && named(input.op) && same(input.basis, g.basis) &&
              bytes(input) <= g.limits.documentBytes && allowed() && live(), "forbidden");
            return links.create(destination, input, async create => {
              creators.set(ref.id, { input, create });
              return attach(i + 1);
            });
          };
          const commit = () => seat.harness.commit(async tx => {
            const docs = new Documents(tx, new Budget(old.limits));
            const db = new Store(sourceOptions, source, prior, seat, tx);
            const release = await placementProof(db, docs.read, old.store, mark.prepare, true);
            check(same(await db.get(frontier, reply.id), latest) && same((await db.head(reply))?.cut.ref, latest.window) &&
              release.final && same(release.cut, mark) &&
              latest.next === release.order + 1 && old.visible(release.accepted) &&
              mark.sessions.some(p => p.key === mark.lead) && (!mark.writer || mark.sessions.some(p => p.key === mark.writer)));
            for (const p of mark.sessions) {
              check(p.inbox && p.incarnation && p.entry > 0 && (await tx.entry(p.entry as EntryId))?.conversationId === p.conversation);
            }
            const w = before.service.transaction(source, tx);
            await w.verify(old.basis);
            await w.verify({ scope: source.path, reads: [], sources: [...mark.windows, ...mark.parts], contracts: [] });
            await after.service.transaction(destination, tx).verify(g.basis);
            const carried: string[] = [];
            const skipped: string[] = [];
            for (const [index, ref] of mark.windows.entries()) {
              const t = db.target({ id: ref.id });
              const name = t.name;
              if (!include(name)) { skipped.push(name); continue; }
              check(!carried.includes(name) && same((await db.cut(t, ref.rev)).scope, source.path));
              await carryShared(options, { tx, seat, auth, scope: destination }, ref, {
                from: source, source: prior, sourceOptions, options: request.options, op, index,
                async authorize(_, c, r, dest) {
                  return live() && allowed() && same(c, mark) && same(r, ref) && dest.id !== t.id &&
                    (!t.artifact || t.artifact !== dest.artifact);
                },
                async create(_, target, parts, origin) {
                  const importer = creators.get(origin.id);
                  check(importer && same(importer.input, g.importWindow?.(origin, structuredClone(request))) &&
                    importer.input.artifact === target.artifact && same(parts, importer.input.parts) &&
                    same(importer.input.definition, g.entries.find(e => e.target.id === target.id)?.definition?.ref) &&
                    live() && allowed(), "forbidden");
                  const written = await importer.create(tx, seat);
                  const created = new Store(options, destination, auth, seat, tx);
                  const h = await created.head(target);
                  check(h && same(written, (await created.all(h.cut, "parts")).map(p => p.detail)) && live() && allowed());
                  return h.cut.content;
                },
                async settle() { return live() && allowed(); },
              });
              carried.push(name);
            }
            check(live() && allowed() && (!selected || selected.every(n => carried.some(name => n === name || name.startsWith(n + "/")))));
            return { carried, skipped };
          }, seat.own);
          return attach(0);
        });
      });
    } catch { return { unavailable: "forbidden", carried: [], skipped: [] }; }
  }
  return {
    connect(value: Links) { check(!links); links = value; },
    draft: recordDraft, settled, track, refresh, change, delegate, release, carry,
    reply(where: Scope) { return slot(where).view; },
    detach(view: Slot["view"]) {
      const id = owners.get(view);
      if (id && slots.get(id)?.view === view) {
        slots.get(id)!.invalidate();
        slots.delete(id);
        owners.delete(view);
      }
    },
    cut(binding: Binding, tx: Tx, mark: ReleaseCut) {
      const proof = cuts.get(tx);
      return proof?.binding === binding && binding.current() && proof.digest === hash(mark);
    },
    confirmed(binding: Binding, tx: Tx, intent: EffectIntent, receipt: Receipt) {
      const proof = decisions.get(tx);
      return proof?.binding === binding && binding.current() && proof.digest === hash([intent, receipt]);
    },
    visible(binding: Binding, ref: Ref) {
      return ref.kind === "reply-part" && binding.current() && same(visible.get(binding), ref);
    },
  };
}

export function carryTarget(s: TrustedChatScope, side: "source" | "destination", request: CarryRequest): Ref {
  return { space: s.path.space, kind: "window-carry", id: side, rev: s.generation, digest: hash([side, request]) };
}
