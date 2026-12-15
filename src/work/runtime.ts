// §5.delegation. Pi owns the durable handoff, outbox, signals and deadlines.
// Each phase performs at most one destination admission, in its own Pi commit.
import { defineTask, defineSignal, type Tx, type NextTaskState } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { Seat } from "../durable/seat";
import type { Ref, TrustedScope } from "../contract/evidence";
import type { Interruption, WorkChange, WorkEvent, WorkMessage, WorkRef } from "../contract/work";
import { claims, clocks, detail, digest, dispatch, domain, events, heads, id, locate, messages, owners,
  packets, rights, same, seq, status, terminal, versions, latest, pieces, evidence, type State, type Job, type Slot, type WorkHost } from "./records";
import { clear, progress } from "./waits";

export const joined = defineSignal({ name: "rph.work-join", version: 1, schema: obj({ rev: str() }) });
const changed = defineSignal({ name: "rph.work-clock", version: 1, schema: obj({}) });
type Checkpoint = { phase: "run"; step: number };
type Next = NextTaskState<Checkpoint, null>;
const done: Next = { status: "terminal", outcome: { status: "completed", result: null } };

export class Runtime {
  readonly installed = new WeakSet<Seat>();
  constructor(readonly host: WorkHost) {}

  install(seat: Seat) {
    if (this.installed.has(seat)) return;
    seat.addTasks([this.task]);
    seat.harness.resume();
    this.installed.add(seat);
  }

  readonly task = defineTask<{ assignment: string; key: string; alarm: boolean }, Checkpoint, null>({
    name: "rph.work", version: 1, initial: () => ({ phase: "run", step: 0 }),
    phases: {
      run: async (task, runtime, context) => {
        const { assignment, key, alarm } = task.input;
        const checkpoint: Checkpoint = { phase: "run", step: task.state.checkpoint.step + 1 };
        const retry = (): Next => ({ status: "sleeping", until: runtime.now() + this.host.limits.retryMs, checkpoint });
        try {
          if (alarm) {
            await runtime.commit(async tx => {
              const state = await heads.get(tx, assignment);
              if (!state || state.task !== task.id) return done;
              if (state.due !== undefined && state.due > runtime.now()) {
                return { status: "sleeping", checkpoint, until: state.due, signals: [changed.key(key)] };
              }
              delete state.task;
              delete state.due;
              delete state.wake;
              await this.tick(tx, state, runtime.now());
              return done;
            }, context);
            return;
          }
          const job = await runtime.snapshot(packets.token, digest([key]), context);
          if (!job?.data) throw new Error("work_packet");
          const packet: Job = JSON.parse(job.data);
          if (packet.type === "record") {
            const { event, scope } = packet;
            const ack = await this.host.port.record(scope, event);
            if (!["recorded", "duplicate"].includes(ack.status) || ack.id !== event.id || ack.generation !== event.generation ||
              ack.sourceStore !== event.sourceStore || ack.seq !== event.seq) {
              await runtime.commit(() => retry(), context);
              return;
            }
          }
          await runtime.commit(async tx => {
            if (packet.type === "poke") await tx.signal(packet.task, changed, packet.key, {});
            else if (packet.type !== "record") {
              const state = await heads.get(tx, assignment);
              if (!state) throw new Error("work_assignment");
              if (!await this.consume(tx, state, packet)) return retry();
            }
            await tx.retireDoc(packets.token, digest([key]));
            return done;
          }, context);
        } catch (error) {
          if (runtime.signal.aborted) throw error;
          runtime.report(error);
          await runtime.commit(() => retry(), context);
        }
      }
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
    }
  });

  async enqueue(tx: Tx, state: State, job?: Job) {
    let conversationId = await owners.get(tx, state.source);
    if (conversationId === undefined) {
      conversationId = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
      await owners.put(tx, conversationId, state.source);
    }
    const key = id();
    if (job) await packets.put(tx, job, key);
    const task = await tx.createTask(this.task, { assignment: state.summary.assignment, key, alarm: !job },
      { ownership: { kind: "conversation" }, conversationId, background: true, abandonOnRestart: false });
    if (!job) {
      state.task = task;
      state.wake = key;
    }
  }

  async save(tx: Tx, state: State) {
    const deadlines = [
      ...state.joins.map(w => w.join.deadline),
      ...state.follows.map(f => f.watch.nextDue),
      ...state.slots.filter(s => !terminal(s.view.state) && s.view.state !== "interrupted").map(s => s.placement?.expires)
    ].filter((n): n is number => n !== undefined);
    const due = deadlines.length ? Math.min(...deadlines) : undefined;
    if (due !== state.due) {
      if (state.task && state.wake) await this.enqueue(tx, state, { type: "poke", task: state.task, key: state.wake });
      delete state.task;
      delete state.wake;
      state.due = due;
      if (due !== undefined) await this.enqueue(tx, state);
    }
    const summary = state.summary;
    summary.status = status(state);
    await heads.put(tx, state, summary.assignment);
    const view = {
      summary, scope: state.scope, high: state.high, source: state.source, events: state.events, joinCount: state.joinCount,
      slots: state.slots.map(({ view: { id, rev, state } }) => ({ id, rev, state })),
      joins: state.joins.map(({ join: { id, rev } }) => ({ id, rev })),
      subscriptions: state.follows.map(f => f.watch)
    };
    if (!await versions.get(tx, summary.assignment, summary.rev)) {
      await latest.put(tx, view, summary.assignment);
      await versions.put(tx, view, summary.assignment, summary.rev);
    }
  }

  async tick(tx: Tx, state: State, now: number) {
    // Events advance the watch cursor in the originating commit. No change
    // means there is no delivery, regardless of how many ticks were missed.
    let advanced = false;
    for (const { watch } of state.follows) {
      if (watch.nextDue !== undefined && watch.nextDue <= now) {
        watch.lastSeen = state.high;
        watch.nextDue = now + watch.checkEveryMs!;
        watch.rev = id();
        advanced = true;
      }
    }
    if (advanced) {
      // Pin the new schedule without inventing an event or waking a waiter.
      const clock = (await clocks.get(tx))!;
      state.summary.rev = clock.projection = id();
      await clocks.put(tx, clock);
    }
    for (const { join } of [...state.joins]) {
      if (join.deadline !== undefined && join.deadline <= now)
        await this.emit(tx, state, "join", undefined, { interrupt: "deadline", only: join.id });
    }
    for (const slot of state.slots) {
      if (!terminal(slot.view.state) && slot.view.state !== "interrupted" &&
        slot.placement?.expires !== undefined && slot.placement.expires <= now) {
        await this.withdraw(tx, slot);
        slot.view.state = "interrupted";
        slot.reason = "expired";
        await this.emit(tx, state, "interrupted", slot, { interrupt: "unavailable" });
        await this.enqueue(tx, state, { type: "expire", dispatch: dispatch(slot), peer: slot.placement.peer });
      }
    }
    await this.save(tx, state);
  }

  async withdraw(tx: Tx, slot: Slot) {
    if (!slot.open) return;
    await clear(tx, slot.placement!.node, slot.open.id);
    const current = await messages.get(tx, slot.open.id);
    if (current && ["admitted", "queued"].includes(current.state)) {
      current.state = "superseded";
      await messages.put(tx, current, current.id);
      await messages.put(tx, current, current.id, current.rev);
    }
    delete slot.open;
  }

  async emit(tx: Tx, state: State, kind: WorkChange, slot?: Slot, options: {
    payload?: Ref; interrupt?: Interruption | "detach"; only?: string; message?: WorkMessage; generation?: string; cause?: string
  } = {}) {
    const clock = (await clocks.get(tx))!;
    state.high = clock.seq = seq(BigInt(clock.seq) + 1n);
    await clocks.put(tx, clock);
    const { assignment } = state.summary;
    state.summary.rev = id();
    const work: WorkRef = slot?.placement?.executor.work ??
      { assignment, attempt: slot?.receipt.attempt ?? assignment, piece: slot?.view.id };
    const event: WorkEvent = { id: id(), kind, work, sourceStore: clock.store, seq: state.high,
      generation: state.scope.generation, scope: state.scope.path, at: this.host.now(),
      rev: state.summary.rev, audience: [slot?.owner.principal ?? state.owner],
      causeId: options.cause, payloadRef: options.payload };
    if (slot) {
      const view = slot.view;
      view.rev = id();
      view.lastSeq = state.high;
      view.changed = event.at;
      if (!slot.event || kind === "queued") slot.receipt.seq = state.high;
      const facts = { reason: slot.reason, receipt: slot.receipt, grant: slot.grant, owner: slot.owner.principal,
        reportTo: slot.input.reportTo, lifetime: slot.limits.lifetime, started: slot.started };
      view.detail = detail(state.scope, "piece", view.id, view.rev, facts);
      slot.event = event.id;
      await evidence.put(tx, facts, view.detail);
      await pieces.put(tx, slot, view.id, view.rev);
    }
    await events.put(tx, event, assignment, ++state.events);
    await this.enqueue(tx, state, { type: "record", event, scope: state.scope });

    if (options.message) {
      options.message.seq = state.high;
      options.message.receipt.seq = state.high;
    }
    const claimed = new Set<string>();
    const finished = await progress(this.host, tx, state, event, options.interrupt, options.only);
    for (const item of finished) {
      const { join, scope } = item;
      const recipient = scope.principal;
      claimed.add(recipient);
      await this.enqueue(tx, state, { type: "notice", scope, tool: item.caller.tool, notice: {
        id: join.id, recipient, generation: scope.generation, event, join,
        mode: "join", priority: "urgent", covered: [event.id],
        message: options.message?.recipient === recipient ? options.message : undefined
      }});
    }
    const message = options.message;
    if (message) {
      await messages.put(tx, message, message.id);
      await messages.put(tx, message, message.id, message.rev);
      if (!claimed.has(message.recipient)) {
        claimed.add(message.recipient);
        await this.enqueue(tx, state, { type: "notice", scope: slot!.owner, notice: {
          id: message.id, recipient: message.recipient, generation: options.generation!, event,
          mode: "interrupt", priority: message.priority, message, covered: [event.id]
        }});
      }
    }
    for (const follow of state.follows) {
      const { watch, scope } = follow;
      watch.lastSeen = state.high;
      if (watch.mode === "passive" || !watch.changes.includes(kind) || claimed.has(watch.recipient) || state.stopped) continue;
      claimed.add(watch.recipient);
      const held = slot?.view.state === "paused";
      const notice = {
        id: digest([watch.generation, watch.id, event.id]), recipient: watch.recipient, generation: watch.generation,
        mode: watch.mode, priority: "normal" as const, event, covered: [event.id]
      };
      const pending = slot && follow.pending?.find(n => n.event.work.piece === slot.view.id);
      if (held || pending) {
        const covered = [...(pending?.covered ?? []), event.id];
        // The immutable event index covers overflow at the saved watermark.
        follow.pending = [...(follow.pending ?? []).filter(n => n !== pending),
          { ...notice, covered: covered.slice(-this.host.limits.scan) }];
      } else await this.enqueue(tx, state, { type: "notice", scope, watch: watch.id, notice });
    }
    return event;
  }

  async flush(tx: Tx, state: State, slot: Slot) {
    for (const follow of state.follows) {
      const notice = follow.pending?.find(n => n.event.work.piece === slot.view.id);
      if (!notice) continue;
      await this.enqueue(tx, state, { type: "notice", scope: follow.scope, watch: follow.watch.id, notice });
      follow.pending = follow.pending?.filter(n => n !== notice);
    }
  }

  async consume(tx: Tx, state: State, job: Exclude<Job, { type: "poke" | "record" }>) {
    if (job.type === "notice") return this.deliver(tx, state, job);
    const { dispatch: call, type } = job;
    const slot = locate(state, call.executor.work.piece);
    if (type === "stop" || type === "expire") {
      await this.host.stop(tx, call, job.peer ? "submission" : type === "expire" ? "expiry" : "owned");
      return true;
    }
    if (!slot || slot.view.state !== "queued" || slot.view.current?.submission !== call.executor.submission) return true;
    const active = state.slots.filter(s => ["waiting", "running"].includes(s.view.state)).length;
    const valid = await this.valid(state, slot);
    if (valid && active >= (slot.limits.budgetLimit.atOnce ?? Infinity)) return false;
    const result = valid ? await this.host.admit(tx, dispatch(slot)) : "refused";
    if (result === "held") return false;
    if (result === "admitted") slot.started ??= this.host.now();
    slot.view.state = result === "admitted" ? "running" : "interrupted";
    if (result !== "admitted") {
      slot.reason = result;
      slot.view.freshness = result === "unknown" ? "unknown" : "stale";
    }
    await this.emit(tx, state, slot.view.state, slot);
    await this.save(tx, state);
    return true;
  }

  async valid(state: State, slot: Slot) {
    if (state.stopped || !slot.placement || (slot.placement.expires ?? Infinity) <= this.host.now()) return false;
    const auth = await rights(this.host, slot.owner, state, slot, "admit");
    if (!auth || !same(auth.grant, slot.grant) || !same(auth.limits, slot.limits)) return false;
    const reporter = await this.host.port.resolveRecipient(slot.owner, slot.input.reportTo);
    if (!reporter.resolved || reporter.recipient !== slot.input.reportTo || reporter.generation !== slot.reported) return false;
    const target = await this.host.port.resolveRecipient(slot.owner, slot.input.target);
    return target.resolved && target.recipient === slot.placement.executor.executor &&
      target.generation === slot.view.current?.generation &&
      (await this.host.port.checkBasis(slot.owner, slot.basis)).status === "current";
  }

  async deliver(tx: Tx, state: State, job: Extract<Job, { type: "notice" }>) {
    const { notice, scope, watch, tool } = job;
    const { event, recipient, generation, message, join } = notice;
    const slot = event.work.piece ? locate(state, event.work.piece) : undefined;
    const claim = [state.source, generation, recipient, notice.id];
    if (await claims.get(tx, ...claim)) return true;
    if (watch && !state.follows.some(f => f.watch.id === watch)) return true;
    if (!join && slot?.view.state === "paused") return false;
    if (join && !tool && (state.stopped || join.interrupt === "revoked" || join.interrupt === "stop")) return true;
    const target = await this.host.port.resolveRecipient(scope, recipient);
    let ok = target.resolved && target.recipient === recipient && target.generation === generation;
    const selected = slot ? [slot] : state.slots.filter(s => s.placement);
    for (const s of selected) {
      const current = ok && await rights(this.host, scope, state, s, "deliver", recipient);
      if (!current || !same(current.limits, s.limits) ||
        ((!join || !join.interrupt) && s.placement && !await this.valid(state, s))) { ok = false; break; }
    }
    if (join && slot && !tool && (event.work.attempt !== slot.view.current?.attempt ||
      slot.owner.principal !== scope.principal && slot.input.reportTo !== recipient)) ok = false;
    if (!join && (state.stopped || slot && (event.work.attempt !== slot.view.current?.attempt ||
      slot.view.state === "cancelled" || !same(identityOf(slot.owner), identityOf(scope)) && !watch ||
      (slot.placement?.expires ?? Infinity) <= this.host.now() ||
      (await this.host.port.checkBasis(scope, slot.basis)).status !== "current"))) ok = false;
    if (message && !join && slot && (terminal(slot.view.state) || message.kind === "question" && slot.open?.id !== message.id)) ok = false;
    let result: "admitted" | "held" | "undeliverable" = "undeliverable";
    if (ok && tool && join) {
      const sent = await tx.signal(tool, joined, join.id, { rev: join.rev });
      if (sent === "delivered" || sent === "duplicate") result = "admitted";
    } else if (ok && (!state.stopped || join)) result = await this.host.deliver(tx, notice);
    if (result === "held") return false;
    if (message) {
      const current = await messages.get(tx, message.id);
      if (current?.state === "queued") {
        current.state = result;
        await messages.put(tx, current, message.id);
        await messages.put(tx, current, message.id, current.rev);
      }
    }
    await claims.put(tx, result, ...claim);
    return true;
  }
}

function identityOf(scope: TrustedScope) {
  return [domain(scope), scope.principal, scope.generation, scope.grant];
}
