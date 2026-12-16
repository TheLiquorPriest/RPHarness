// §5.resiliency. Only the enrolled destination can select a store. The
// operation holds its lease through the final snapshot or Pi publication.
import { LiveDoc, type ConversationId } from "@earendil-works/pi-durable";
import type {
  AgentRef, AuthorityLease, AuthorityUse, Environment, Page, RangeRequest, ReadBudget, ReadRange, Ref,
  RunScope, StockTraceEvent, StreamPiece, TalkHead, Target, ToolResult, TracePort, TraceRecord,
  TrustedRunScope, TrustedScope, Unavailable,
} from "../contract";
import type { Actor } from "./controls/actor";
import type { JobPin } from "../jobs/controls";
import type { RunTrace } from "../loop/trace";
import { jobTrace } from "../jobs/trace";
import { Activity } from "../durable/activity";
import { capacity, charge, current, get, key, put, source, type ReadHost, type ReadLimits } from "../durable/read-index";
import type { Seat } from "../durable/seat";
import { type Seats, stoppedBy, type HeldSeat, type SeatSettings } from "../durable/seats";
import { aggregate, mirrorHead, threadHead, talkReads, type TalkWriter } from "../durable/talk-index";
import type { TraceRecorder, Projection } from "../durable/trace";
import { traceDetail, traceReads } from "../durable/trace-index";
import { digest, inventory, named, reference, same, sameScope, withAuthority, type Binding } from "./authority";
import { talkClose, talkOwner } from "./talk-close";
import type { PiSessionStore } from "../durable/session-record";

type Kind = "talk-head" | "talk-heads" | "talk-page" | "talk-entry" | "run-heads" | "trace-page" | "trace-detail" | "stream";
export function readUse(space: string, kind: Kind, id: string, rev: string, field?: string, parts?: unknown): Extract<AuthorityUse, { kind: "summary" | "detail" }> {
  const target = { space, kind, id, rev, digest: digest([kind, id, rev, field ?? null, parts ?? null]) };
  return { kind: field ? "detail" : "summary", target, ...(field && { field }) };
}

export function talkUse(space: string, session: string, run: string, agent: string, message: string, purpose?: string): Extract<AuthorityUse, { kind: "evidence" }> {
  return { kind: "evidence", action: "record", target: { space, kind: "talk", id: session, rev: run,
    digest: digest([session, run, agent, message, purpose ?? null]) } };
}

export function talkIndexUse(space: string, session: string, generation: string): Extract<AuthorityUse, { kind: "evidence" }> {
  return { kind: "evidence", action: "record", target: { kind: "talk-index", space, id: session, rev: generation,
    digest: digest(["talk-index", session, generation]) } };
}

function unavailablePage(scope: TrustedScope, unavailable: Unavailable, generation = scope.generation): Page<never, never> {
  return { scope: scope.path, generation, epoch: scope.path?.epoch, asOf: "", oldest: null, high: null, through: null,
    items: [], gaps: [], more: false, unavailable };
}

function unavailableRange(scope: TrustedScope, unavailable: Unavailable, field: string, from: number, revision = "", generation = scope.generation): ReadRange {
  return { scope: scope.path, generation, epoch: scope.path?.epoch, revision, field, from, to: from, missing: [], unavailable };
}

function limitsOf({ limits }: AuthorityLease): ReadLimits {
  const { rows, bytes, scan, preview, chunk, documentBytes } = limits;
  const limitsForRead = { rows, bytes, scan, preview, chunk, ingestBytes: documentBytes };
  capacity(limitsForRead);
  return limitsForRead;
}

function publicResult({ content, error, reports, marks, details, data, kept, notKept }: ToolResult) {
  return { content, error, reports, marks, details, data, kept, notKept };
}

function eventOf(event: TraceRecord["event"]): StockTraceEvent {
  switch (event.kind) {
    case "tool_started": return { ...event, invocation: null };
    case "tool_update": return { ...event, partial: publicResult(event.partial), invocation: null };
    case "tool_ended": return { ...event, result: publicResult(event.result), invocation: null, resultRef: null };
    default: return event;
  }
}

function requireCurrent(value: unknown): asserts value {
  if (!value) throw new Error("forbidden");
}

export interface TalkProducer {
  readonly owner: string;
  readonly writer: TalkWriter;
  readonly run: string;
  readonly agent: AgentRef;
  readonly trace: TracePort;
  sealTrace(): void;
  readonly scope: TrustedRunScope;
  check(): void;
  seat(): Seat;
  mirror(): Promise<void>;
  hold(settings: SeatSettings, signal?: AbortSignal): Promise<HeldSeat>;
  claim(conversation: ConversationId, signal: AbortSignal): Promise<void>;
  attach(agent: AgentRef, conversation: ConversationId): void;
  flush(): Promise<void>;
}

type HistoryProjection = (seat: Seat, owner: string, writer: TalkWriter) => Promise<TalkHead | undefined>;

export class StockReads {
  readonly activity: Activity;
  readonly #projected = new WeakMap<TraceRecord, Projection>();
  #seats!: Seats;
  #recorder!: TraceRecorder;

  static create(env: Environment, closing: () => boolean) {
    if (env.authority || env.owner || env.evidence || env.work || env.contracts || env.trace.record || env.trace.stream)
      return new StockReads(env, closing);
  }

  private constructor(private readonly env: Environment, private readonly closing: () => boolean) {
    const { authority, durable, owner } = env;
    const verify = authority?.inventory;
    const current = () => env.authority === authority && env.durable === durable && env.owner === owner && !!authority?.acquire &&
      !!verify && authority.inventory === verify &&
      !!owner?.authorize && !!env.work && !!env.approvals && !!env.evidence && !!env.contracts && !!env.trace.record && !!env.trace.stream;
    this.activity = new Activity(env.id, scope => {
      if (closing()) return "closed";
      if (!current() || !named(scope.grant.space) || !reference(scope.grant, scope.grant.space)) return "forbidden";
      const result = inventory(env, scope);
      return closing() ? "closed" : current() ? result : "stale";
    });
  }

  attach(seats: Seats, recorder: TraceRecorder) {
    this.#seats = seats;
    this.#recorder = recorder;
    seats.guardRecovery(this.env.authority);
  }

  parked(scope: TrustedRunScope, run: string, generation: string) {
    if (generation !== scope.generation) return false;
    try {
      return this.env.authority?.seat?.({ user: scope.user, chat: scope.chat, session: scope.session })?.interrupted(run) === true;
    } catch { return false; }
  }

  async close() {
    this.activity.close();
  }

  async backfill(scope: TrustedRunScope, signal: AbortSignal | undefined,
    select: (limits: ReadLimits) => Promise<HistoryProjection | undefined>): Promise<"ready" | Unavailable> {
    if (signal?.aborted) return "cancelled";
    if (this.closing()) return "unavailable";
    const finish = this.activity.begin(scope.user, "pendingWrites");
    try {
      const use = talkIndexUse(scope.path.space, scope.session, scope.generation);
      return await withAuthority(this.env, scope, use, async binding => {
        const { lease } = binding;
        const { user, chat, session, principal } = lease.scope;
        const { catalog } = lease;
        requireCurrent(lease.agent === undefined && lease.run === undefined && lease.scope.turn === undefined && lease.actor === principal &&
          lease.root === session && (chat !== undefined || catalog));
        const limits = limitsOf(lease);
        const { durable, store } = this.env;
        const file = durable?.file;
        const valid = () => !this.closing() && !signal?.aborted && binding.current() &&
          this.env.store === store && !!file && this.env.durable?.file === file;
        const guard = this.#seats.standingAdmissions;
        const end = chat !== undefined && guard ? guard.enter(user, chat, []) : undefined;
        try {
          if (chat !== undefined) guard?.checkCopy(user, chat);
          const project = await select(limits);
          requireCurrent(valid());
          if (!project) return "unknown";
          const local = await this.#seats.historyWriter({ user, chat, session }, lease.store, valid, signal);
          const { seat } = local.held;
          try {
            const check = () => {
              local.check();
              requireCurrent(!seat.closing && !seat.readOnly && seat.kept);
            };
            check();
            const head = await project(seat, talkOwner(lease), {
              scope: () => lease.scope, limits: () => limits,
              writable(selected, held) {
                check();
                return held === seat && sameScope(selected, lease.scope);
              },
            });
            check();
            if (!head) return "unknown";
            if (catalog) {
              const mirror = await this.#seats.historyWriter({ user, chat, session: catalog.root }, catalog.store, valid, signal);
              try {
                const other = mirror.held.seat;
                requireCurrent(other !== seat && !other.readOnly && !other.closing && other.kept);
                await other.harness.commit(async tx => {
                  check();
                  mirror.check();
                  await mirrorHead(tx, catalog.scope, catalog.store, key(lease.store, source(scope)), head);
                  check();
                  mirror.check();
                }, other.own);
                mirror.check();
              } finally {
                await mirror.held.letGo();
                mirror.check();
              }
            }
            check();
            return head.indexState === "preparing" ? "indexing" : head.indexState;
          } finally {
            await local.held.letGo();
            local.check();
          }
        } finally { end?.(); }
      });
    } catch (error) {
      return signal?.aborted ? "cancelled" : error instanceof RangeError ? "overloaded" :
        error instanceof Error && error.message === "forbidden" ? "forbidden" : "unavailable";
    } finally { finish(); }
  }

  job(trace: RunTrace, actor: Actor, pin: JobPin) {
    return jobTrace(this.env, trace, actor, pin, limitsOf(actor.lease), this.#recorder,
      (record, proof) => this.#projected.set(record, proof));
  }

  // The hub passes the very same event synchronously to the host and recorder.
  // Keep its proof for that one dispatch only, never by caller-supplied run id.
  project = (record: TraceRecord) => {
    const entry = this.#projected.get(record);
    this.#projected.delete(record);
    return entry;
  };

  async #read<T>(scope: TrustedScope, use: AuthorityUse, budget: ReadBudget, fail: (reason: Unavailable) => T,
    read: (host: ReadHost) => Promise<T>, target?: Pick<Target, "run" | "generation">): Promise<T> {
    if (budget.signal?.aborted) return fail("cancelled");
    if (this.closing()) return fail("unavailable");
    try {
      return await withAuthority(this.env, scope, use, async binding => {
        const { lease } = binding;
        if (target && lease.run !== target.run) return fail("forbidden");
        if (use.kind !== "summary" && use.kind !== "detail") return fail("forbidden");
        if (use.target.kind === "talk-heads" && (lease.root !== lease.scope.session || lease.scope.turn || lease.run)) return fail("forbidden");
        const historical = use.target.kind === "run-heads" ? undefined : target;
        const limits = limitsOf(lease);
        let released: Promise<void> | undefined;
        const host: ReadHost = {
          limits: () => limits, signingKey: lease.cursorKey,
          hold: async selected => {
            requireCurrent(!this.closing() && sameScope(scope, selected));
            const held = await binding.hold({ hold: (owner, _settings, _, signal) =>
              this.#seats.holdHistory(owner, lease.store, () => !this.closing() && binding.current(), signal) }, this.#seats.latest, budget.signal);
            try {
              if (use.target.kind === "talk-heads" && scope.chat === undefined &&
                  !await aggregate(held.seat, lease.scope, lease.store)) throw new Error("talk-catalog");
              // A cold grant survives the last asynchronous reader close.
              return held.seat.readOnly ? { ...held, release() { released = held.letGo(); } } : held;
            } catch (error) {
              await held.letGo();
              throw error;
            }
          },
          allowed: (selected, seat, access, actual) => !this.closing() && historical?.run === actual?.run && historical?.generation === actual?.generation && binding.allowed(selected, seat, access),
        };
        const { user, chat } = lease.scope;
        const guard = this.#seats.standingAdmissions;
        const end = chat !== undefined && guard ? guard.enter(user, chat, []) : undefined;
        try {
          if (chat !== undefined) guard?.checkCopy(user, chat);
          const result = await read(host);
          await released;
          if (budget.signal?.aborted) return fail("cancelled");
          return binding.current() && !this.closing() ? result : fail("forbidden");
        } finally { end?.(); }
      });
    } catch {
      return fail(budget.signal?.aborted ? "cancelled" : "forbidden");
    }
  }

  talks(live: Parameters<typeof talkReads>[1], sessions: PiSessionStore): ReturnType<typeof talkReads> &
    Required<Pick<import("../contract").TalksApi, "closeThread" | "closeReceipt">> {
    return {
      ...talkClose(this.env, this.#seats, sessions, this.closing),
      head: (scope, budget = {}) => this.#read(scope, readUse(scope.path.space, "talk-head", scope.session, scope.generation),
        budget, unavailable => ({ unavailable }), host => talkReads(host, live).head(scope, budget)),
      heads: (user, where, request) => {
        const { scope } = where;
        const use = readUse(scope.path.space, "talk-heads", scope.path.branch, scope.path.epoch, request.fields === "all" ? "all" : undefined);
        return this.#read(scope, use, request, why => unavailablePage(scope, why), host => talkReads(host, live).heads(user, where, request));
      },
      page: (scope, request) => this.#read(scope, readUse(scope.path.space, "talk-page", scope.session, scope.generation,
        request.fields === "all" ? "all" : undefined), request, why => unavailablePage(scope, why), host => talkReads(host, live, true).page(scope, request)),
      entryRange: (scope, id, field, rev, from, to, budget = {}) => this.#read(scope, readUse(scope.path.space, "talk-entry", id, rev, field, scope.session),
        budget, why => unavailableRange(scope, why, field, from, rev), host => talkReads(host, live).entryRange(scope, id, field, rev, from, to, budget)),
    };
  }

  watches(): ReturnType<typeof traceReads> {
    return {
      runHeads: (scope, run, request) => this.#read(scope, readUse(scope.path.space, "run-heads", run, scope.generation,
        request.fields === "all" ? "all" : undefined), request, why => unavailablePage(scope, why),
        host => traceReads(host).runHeads(scope, run, request), { run, generation: scope.generation }),
      tracePage: (target, request) => {
        const { scope, run, generation } = target;
        return this.#read(scope, readUse(scope.path.space, "trace-page", run, generation, request.fields === "all" ? "all" : undefined),
          request, why => ({ ...unavailablePage(scope, why, generation), run, generation }),
          host => traceReads(host).tracePage(target, request), { run, generation });
      },
      streamRange: (target, agent, call, attempt, field, from, to, budget = {}) => {
        const { scope, run, generation } = target;
        return this.#read(scope, readUse(scope.path.space, "stream", run, generation, field, [agent, call, attempt]),
          budget, why => ({ ...unavailableRange(scope, why, field, from, "", generation), run, generation, agent, call, attempt, field }),
          host => traceReads(host).streamRange(target, agent, call, attempt, field, from, to, budget), { run, generation });
      },
    };
  }

  traceDetail(target: Target, ref: Ref, field: string, request: RangeRequest) {
    const { scope, run, generation } = target;
    ref = { ...ref };
    return this.#read(scope, readUse(scope.path.space, "trace-detail", run, generation, field, ref),
      request, why => unavailableRange(scope, why, field, request.from, ref.rev, generation),
      host => traceDetail(host, { scope, run, generation }, ref, field, request), { run, generation });
  }

  async produce(request: RunScope, agent: string, message: string, purpose: string | undefined,
    execute: (producer: TalkProducer) => Promise<void>) {
    const done = this.activity.begin(request.user, "uncheckpointed");
    try {
      const admission = await this.env.authority?.acquire();
      requireCurrent(admission);
      try {
        const { scope, run, limits } = admission;
        requireCurrent(!this.closing() && admission.current() && run && admission.agent?.definition === agent &&
          admission.actor === admission.agent.id && scope.user === request.user && scope.session === request.session &&
          scope.chat === request.chat && scope.turn === request.turn && (scope.chat !== undefined || admission.root === request.session));
        if (charge([agent, message, purpose ?? null], limits.inputBytes) < 0) throw new RangeError("talk-budget");
        const use = talkUse(scope.path.space, scope.session, run, agent, message, purpose);
        await withAuthority(this.env, scope, use, async binding => {
          const { lease } = binding;
          requireCurrent(admission.current() && lease.run === run && same(lease.agent, admission.agent) &&
            lease.root === admission.root && lease.store === admission.store && lease.actor === admission.actor &&
            lease.checkpoint === admission.checkpoint && same(lease.catalog ?? null, admission.catalog ?? null) &&
            same(lease.origin, admission.origin) && same(lease.basis, admission.basis));
          await this.#produce(binding, request, run, execute);
        });
      } finally { admission.release(); }
    } finally { done(); }
  }

  async #produce(binding: Binding, request: RunScope, run: string, execute: (producer: TalkProducer) => Promise<void>) {
    const { lease } = binding;
    const { scope, agent } = lease;
    requireCurrent(agent && (scope.chat !== undefined || lease.catalog));
    const limits = limitsOf(lease);
    const check = () => requireCurrent(binding.current() && scope.user === request.user && scope.chat === request.chat &&
      scope.session === request.session && scope.turn === request.turn);
    const admission = key("talk-admission", source(scope), run);
    let held: HeldSeat | undefined;
    let catalogSeat: HeldSeat | undefined;
    let releaseClaim: (() => void) | undefined;
    const writable = (selected: TrustedRunScope, seat: Seat) => binding.current() && held?.seat === seat &&
      !seat.closing && !seat.readOnly && sameScope(scope, selected);
    const writer: TalkWriter = {
      scope: (actual, id) => {
        check();
        requireCurrent(same(actual, request) && (id === undefined || id === run));
        return scope;
      },
      limits: () => limits, writable,
    };
    let call: { number: number; attempt: number; text: number; thinking: number; seq: number } | undefined;
    // The parked prefix is final. Pi can report cancellation while its
    // writer is being dropped, when even sampling the lease is invalid.
    let sealed = false;
    const trace: TracePort = {
      event: record => {
        requireCurrent(!sealed);
        check();
        if (charge(record, capacity(limits)) < 0) throw new RangeError("trace-budget");
        requireCurrent(record.run === run && same(record.scope, request) && same(record.agent, agent));
        const event = eventOf(record.event);
        if (event.kind === "call_started") {
          call = { number: event.call, attempt: call?.number === event.call ? call.attempt + 1 : 1, text: 0, thinking: 0, seq: record.seq };
        }
        const attempt = call && "call" in event && event.call === call.number ? call.attempt : undefined;
        const projection = { ...record, event, path: scope.path, generation: scope.generation, ...(attempt && { attempt }) };
        if (charge(projection, capacity(limits)) < 0) throw new RangeError("trace-budget");
        this.#projected.set(record, { scope, record: projection, limits, writable });
        this.env.trace.record!(structuredClone(projection));
      },
      delta: delta => {
        requireCurrent(!sealed);
        check();
        requireCurrent(call && call.number === delta.call && delta.run === run && agent && agent.id === delta.agent && agent.key === delta.key);
        const { text, thinking } = delta;
        const base = { ...delta, scope: request, path: scope.path, generation: scope.generation, attempt: call.attempt,
          fromSeq: call.seq, toSeq: call.seq };
        const piece = { ...base, ...(text !== undefined && { textAt: call.text }),
          ...(thinking !== undefined && { thinkingAt: call.thinking }) } as StreamPiece;
        requireCurrent(text !== undefined || thinking !== undefined);
        this.#recorder.stream(scope, piece, limits, writable);
        this.env.trace.stream!(structuredClone(piece));
        call.text += text?.length ?? 0;
        call.thinking += thinking?.length ?? 0;
      },
      flush: () => this.env.trace.flush(),
    };
    const flush = async () => {
      if (held && !held.seat.closing) await this.#recorder.flushOnSeat(held.seat, request);
      await trace.flush();
    };
    try {
      await execute({
        scope, writer, owner: talkOwner(lease), run, agent, check, trace, flush,
        sealTrace() { sealed = true; },
        attach: (lead, conversation) => {
          check();
          requireCurrent(held && writable(scope, held.seat) && same(lead, agent));
          this.#recorder.attachConversation({ run, scope: request, agent: lead, conversation }, { scope, writable });
        },
        seat: () => {
          requireCurrent(held && writable(scope, held.seat));
          return held.seat;
        },
        mirror: async () => {
          const catalog = lease.catalog;
          if (!catalog) return;
          requireCurrent(held && writable(scope, held.seat));
          const head = await threadHead(held.seat, scope);
          check();
          requireCurrent(head);
          const other = catalogSeat?.seat;
          requireCurrent(other && other !== held.seat && !other.readOnly && !other.closing && other.chat === undefined);
          await other.harness.commit(async tx => {
            check();
            await mirrorHead(tx, catalog.scope, catalog.store, key(lease.store, source(scope)), head);
            check();
          }, other.own);
        },
        hold: async (settings, signal) => {
          check();
          requireCurrent(!held && !this.closing());
          held = await binding.hold({ hold: (owner, opts, _, abort) => this.#seats.hold(owner, opts, "work", abort) }, settings, signal);
          requireCurrent(!await get<string>(held.seat, admission) && writable(scope, held.seat));
          if (lease.catalog) {
            catalogSeat = await this.#seats.hold({ user: scope.user, chat: undefined, session: lease.catalog.root }, settings, "step", signal);
            requireCurrent(catalogSeat.seat !== held.seat && !catalogSeat.seat.readOnly && !catalogSeat.seat.closing);
          }
          return held;
        },
        claim: async (conversation, signal) => {
          requireCurrent(held && writable(scope, held.seat) && !releaseClaim);
          const { seat } = held;
          const claim = this.#seats.claimRecovery(seat, conversation, () => writable(scope, seat));
          releaseClaim = claim.release;
          const live = (await seat.harness.snapshot(LiveDoc, conversation, seat.own))?.run;
          const target = live && { kind: "generation" as const, conversation, task: live.taskId };
          const abort = seat.own.abortSignal ? AbortSignal.any([signal, seat.own.abortSignal]) : signal;
          const allowed = () => !abort.aborted && !this.closing() && writable(scope, seat);
          // An existing placement belongs to the observer of this exact open.
          // Wait outside Pi and do not consume the operation or queue input
          // until that observer grants the same task and first submission.
          if (target) {
            const seen = new WeakSet<Promise<void>>();
            let cancelled: Promise<never> | undefined;
            for (;;) {
              requireCurrent(allowed());
              const state = claim.recovery.check(target);
              if (state === "owned") break;
              requireCurrent(state === "held");
              const until = claim.recovery.until?.(target);
              const after = claim.recovery.check(target);
              if (after === "owned") break;
              requireCurrent(after === "held" && until && !seen.has(until));
              seen.add(until);
              await Promise.race([until, cancelled ??= stoppedBy(abort)]);
            }
          }
          await seat.harness.commit(async tx => {
            requireCurrent(allowed() && !await current<string>(tx, admission));
            const placed = (await tx.doc(LiveDoc, conversation)).run;
            requireCurrent(placed?.taskId === live?.taskId && placed?.inputs[0] === live?.inputs[0]);
            if (target) {
              const first = placed?.inputs[0];
              requireCurrent(first !== undefined);
              const task = await tx.task(target.task);
              const input = await tx.submission(first);
              requireCurrent(task?.kind === "pi.generation" && task.conversationId === conversation && !task.abortRequested &&
                task.state.status !== "terminal" && task.state.status !== "completing" &&
                input?.conversationId === conversation && input.status === "placed" && claim.recovery.check(target) === "owned");
            }
            await put(tx, admission, lease.checkpoint);
            requireCurrent(allowed() && (!target || claim.recovery.check(target) === "owned"));
          }, seat.own);
          claim.admit();
        },
      });
    } finally {
      try { await flush(); } finally {
        releaseClaim?.();
        await catalogSeat?.letGo();
      }
    }
  }
}
