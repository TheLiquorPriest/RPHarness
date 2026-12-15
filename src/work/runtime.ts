// §5.delegation. Pi owns the durable handoff, outbox, signals and deadlines.
// Each phase performs at most one destination admission, in its own Pi commit.
import { defineTask, SubmissionSettled, type TaskId, defineSignal, type Tx, type NextTaskState } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { HEARD_SIGNAL } from "../durable/said";
import type { Seat } from "../durable/seat";
import type { Ref, TrustedScope } from "../contract/evidence";
import type { Interruption, WorkChange, WorkEvent, WorkMessage, WorkRef } from "../contract/work";
import { bases, eventPositions, claims, decode, trusted, inputOf, size, identity, row, messageLinks, joins, clocks, detail, digest, dispatch, events, heads, id, locate, messages, owners,
  packets, rights, same, seq, status, terminal, versions, latest, pieces, evidence, type State, type Job, type Slot, type WorkHost } from "./records";
import { beforeAdmission, clear, edges, progress, Refusal } from "./waits";

export const joined = defineSignal({ name: "rph.work-join", version: 1, schema: obj({ rev: str() }) });
const changed = defineSignal({ name: "rph.work-clock", version: 1, schema: obj({}) });
type Checkpoint = { phase: "run"; step: number; reporting?: boolean };
type Next = NextTaskState<Checkpoint, null>;
const done: Next = { status: "terminal", outcome: { status: "completed", result: null } };

export interface Phase {
  assignment: string;
  key: string;
  task: TaskId;
  packet?: Job;
  reporting: boolean;
}

interface Execution {
  engine: Runtime;
  // Admission and this task's transition to a reporter share one Pi commit.
  admitted?(): { report: boolean; listeners: { task: TaskId; seq: number }[] } | undefined;
  finish?(tx: Tx): Promise<void>;
}

export function workTask(retryMs: number, bind: (phase: Phase, run: (execution: Execution) => Promise<void>) => Promise<void>) {
  return defineTask<{ assignment: string; key: string; alarm: boolean }, Checkpoint, null>({
    name: "rph.work", version: 1, initial: () => ({ phase: "run", step: 0 }),
    phases: {
      run: async (task, runtime, context) => {
        const { assignment, key, alarm } = task.input;
        const checkpoint: Checkpoint = { ...task.state.checkpoint, step: task.state.checkpoint.step + 1 };
        const retry = (): Next => ({ status: "sleeping", until: runtime.now() + retryMs, checkpoint });
        try {
          const job = alarm ? undefined : await runtime.snapshot(packets.token, digest([key]), context);
          if (!alarm && !job?.data) throw new Error("work_packet");
          const packet = job?.data ? decode<Job>(job.data) : undefined;
          if (packet && "scope" in packet && !trusted(packet.scope)) throw new Error("work_scope");
          const phase = { assignment, key, packet, task: task.id, reporting: !!checkpoint.reporting };
          await bind(phase, async ({ engine, admitted, finish }) => {
            const { host } = engine;
            if (packet?.type === "record") {
              const { event, scope } = packet;
              const ack = await host.port.record(scope, event);
              if (!["recorded", "duplicate"].includes(ack.status) || ack.id !== event.id || ack.generation !== event.generation ||
                ack.sourceStore !== event.sourceStore || ack.seq !== event.seq) {
                await runtime.commit(() => retry(), context);
                return;
              }
            }
            const advance = async (tx: Tx): Promise<Next> => {
              if (!packet) {
                const state = await heads.get(tx, assignment);
                if (!state || state.task !== task.id) return done;
                if (state.due !== undefined && state.due > runtime.now()) {
                  return { status: "sleeping", checkpoint, until: state.due, signals: [changed.key(key)] };
                }
                delete state.task;
                delete state.due;
                delete state.wake;
                await engine.tick(tx, state, runtime.now());
                return done;
              }
              if (phase.reporting) {
                if (!finish) throw new Error("work_reporter");
                if (packet.type === "dispatch") {
                  const state = await heads.get(tx, assignment);
                  const { executor } = packet.dispatch;
                  const slot = state && locate(state, executor.work.piece);
                  if (state && slot?.view.state === "paused" && same(slot.placement?.executor, executor)) {
                    const wake = id();
                    (state.held ??= []).push({ task: task.id, key: wake, piece: slot.view.id });
                    await engine.save(tx, state);
                    return { status: "sleeping", checkpoint, signals: [changed.key(wake)] };
                  }
                }
                await finish(tx);
              } else if (packet.type === "poke") await tx.signal(packet.task, packet.heard ? HEARD_SIGNAL : changed, packet.key, {});
              else if (packet.type !== "record") {
                const state = await heads.get(tx, assignment);
                if (!state) throw new Error("work_assignment");
                state.held = state.held?.filter(h => h.task !== task.id);
                const result = await engine.consume(tx, state, packet);
                if (result !== true) {
                  const wake = id();
                  const piece = packet.type === "notice" ? packet.notice.event.work.piece : packet.dispatch.executor.work.piece;
                  (state.held ??= []).push({ task: task.id, key: wake, piece,
                    notice: packet.type === "notice" ? packet.notice.id : undefined, capacity: result === "capacity" });
                  await engine.save(tx, state);
                  return { status: "sleeping", checkpoint, signals: [changed.key(wake)] };
                }
                const receipt = admitted?.();
                for (const listener of receipt?.listeners ?? []) await engine.enqueue(tx, state,
                  { type: "poke", heard: true, task: listener.task, key: `heard:${listener.seq}` });
                if (receipt?.report) return { status: "sleeping", checkpoint: { ...checkpoint, reporting: true },
                  signals: [SubmissionSettled.key(key)] };
              }
              await tx.retireDoc(packets.token, digest([key]));
              return done;
            };
            await runtime.commit(async tx => {
              host.writer?.check();
              if (host.writer && (await clocks.get(tx))?.store !== host.writer.store) throw new Error("work_store");
              const next = await engine.command(tx, () => advance(tx));
              host.writer?.check();
              return next;
            }, context);
          });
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
}

export class Runtime {
  readonly installed = new WeakSet<Seat>();
  readonly task: ReturnType<typeof workTask>;
  constructor(readonly host: WorkHost) {
    this.task = workTask(host.limits.retryMs, (_, run) => run({ engine: this }));
  }

  install(seat: Seat) {
    if (this.installed.has(seat)) return;
    seat.addTasks([this.task]);
    seat.harness.resume();
    this.installed.add(seat);
  }

  // Pi forbids table reads after createTask. Keep the packet documents in
  // this Tx and postpone only their task creation until the command has
  // checked every selected queue, including a join made at start.
  readonly #creates = new WeakMap<Tx, Array<() => Promise<void>>>();

  async command<T>(tx: Tx, apply: () => Promise<T>) {
    if (this.#creates.has(tx)) return apply();
    const creates: Array<() => Promise<void>> = [];
    this.#creates.set(tx, creates);
    try {
      const value = await apply();
      for (const create of creates) await create();
      return value;
    } finally {
      this.#creates.delete(tx);
    }
  }

  async enqueue(tx: Tx, state: State, job?: Job) {
    const key = id();
    if (job) await packets.put(tx, job, key);
    const creates = this.#creates.get(tx);
    if (creates && job) {
      creates.push(() => this.#create(tx, state, key, false));
      return;
    }
    await this.#create(tx, state, key, !job);
  }

  async #create(tx: Tx, state: State, key: string, alarm: boolean) {
    let conversationId = await owners.get(tx, state.source);
    if (conversationId === undefined) {
      conversationId = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
      await owners.put(tx, conversationId, state.source);
    }
    const task = await tx.createTask(this.task, { assignment: state.summary.assignment, key, alarm },
      { ownership: { kind: "conversation" }, conversationId, background: true, abandonOnRestart: false });
    if (alarm) {
      state.task = task;
      state.wake = key;
    }
  }

  async wake(tx: Tx, state: State, matches: (h: NonNullable<State["held"]>[number]) => boolean) {
    for (const hold of state.held ?? []) if (matches(hold))
      await this.enqueue(tx, state, { type: "poke", task: hold.task, key: hold.key });
    state.held = state.held?.filter(h => !matches(h));
  }

  async save(tx: Tx, state: State) {
    if (size(state) > this.host.limits.activeBytes) throw new Refusal("overloaded");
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
      slots: state.slots.map(({ view: { id, rev, state }, eventCount }) => ({ id, rev, state, eventCount })),
      joins: state.joins.map(({ join: { id, rev } }) => ({ id, rev })),
      subscriptions: state.follows.map(f => ({ watch: f.watch, ids: f.ids, reader: digest(identity(f.scope)) }))
    };
    await latest.put(tx, view, summary.assignment);
    if (!await versions.get(tx, summary.assignment, summary.rev)) {
      await versions.put(tx, view, summary.assignment, summary.rev);
    }
    this.host.writer?.check();
  }

  // Called under the queue writer or a restored generation's custody fence.
  // An unchanged dependency cut neither advances work nor wakes a model.
  async recheck(tx: Tx, state: State, only?: string) {
    if (!only) for (const hold of state.held ?? []) {
      if (!hold.piece || hold.notice) continue;
      const slot = locate(state, hold.piece);
      if (slot?.view.state === "queued" && !await this.valid(state, slot))
        await this.wake(tx, state, h => h.task === hold.task);
    }
    for (const item of [...state.joins]) {
      if (only && item.join.id !== only) continue;
      const { join, scope, caller } = item;
      const target = await this.host.port.resolveRecipient(scope, scope.principal);
      let interrupt: Interruption | undefined;
      if (!target.resolved || target.generation !== scope.generation || target.recipient !== scope.principal)
        interrupt = "revoked";
      const pending: string[] = [];
      for (const piece of item.ids) {
        const s = locate(state, piece)!;
        if (!await rights(this.host, scope, state, s, "join")) interrupt = "revoked";
        if (terminal(s.view.state)) continue;
        if (!interrupt && !await this.valid(state, s)) interrupt = "stale";
        pending.push(s.placement!.node);
      }
      if (!interrupt && (join.deadline === undefined || join.deadline > this.host.now())) {
        try {
          await edges(this.host, tx, caller.node, join.id, pending, join.selector === "any", join.assignment);
          continue;
        } catch (error) {
          if (!(error instanceof Refusal)) throw error;
          // progress records the exact cycle against the same serialized cut.
        }
      }
      await this.emit(tx, state, "join", undefined, { only: join.id, interrupt });
    }
  }

  async tick(tx: Tx, state: State, now: number) {
    // Events advance the watch cursor in the originating commit. No change
    // means there is no delivery, regardless of how many ticks were missed.
    for (const { watch } of state.follows) {
      if (watch.nextDue !== undefined && watch.nextDue <= now) {
        watch.lastSeen = state.high;
        watch.nextDue = now + watch.checkEveryMs!;
        watch.rev = id();
      }
    }
    for (const { join } of [...state.joins]) {
      if (join.deadline !== undefined && join.deadline <= now)
        await this.emit(tx, state, "join", undefined, { interrupt: "deadline", only: join.id });
    }
    for (const slot of state.slots) {
      if (!terminal(slot.view.state) && slot.view.state !== "interrupted" &&
        slot.placement?.expires !== undefined && slot.placement.expires <= now) {
        await this.withdraw(tx, state, slot);
        slot.view.state = "interrupted";
        slot.reason = "expired";
        await this.emit(tx, state, "interrupted", slot, { interrupt: "unavailable" });
        await this.enqueue(tx, state, { type: "expire", dispatch: dispatch(slot), peer: slot.placement.peer });
      }
    }
    await this.recheck(tx, state);
    await this.save(tx, state);
  }

  async stage(tx: Tx, state: State, slot: Slot, current: WorkMessage, stage: WorkMessage["state"], rev = id(), work?: WorkRef,
    checked?: Map<string, Refusal>) {
    const message: WorkMessage = { ...current, state: stage, rev };
    const ref = detail(state.scope, "message", message.id, message.rev, message.bodyRef);
    await row(tx, slot, "deliveries", ref);
    await this.emit(tx, state, "delivery", slot, { payload: ref, cause: message.id, work, checked });
    message.seq = state.high;
    await messages.put(tx, message, message.id);
    await messages.put(tx, message, message.id, message.rev);
    return message;
  }

  async withdraw(tx: Tx, state: State, slot: Slot) {
    if (!slot.open) return;
    await clear(tx, slot.placement!.node, slot.open.id);
    const current = await messages.get(tx, slot.open.id);
    delete slot.open;
    if (current && ["queued", "admitted", "sent"].includes(current.state))
      await this.stage(tx, state, slot, current, "superseded");
  }

  async emit(tx: Tx, state: State, kind: WorkChange, slot?: Slot, options: {
    checked?: Map<string, Refusal>; work?: WorkRef; sender?: TrustedScope; payload?: Ref; interrupt?: Interruption | "detach"; only?: string; message?: WorkMessage; generation?: string; cause?: string
  } = {}) {
    const clock = (await clocks.get(tx))!;
    state.high = clock.seq = seq(BigInt(clock.seq) + 1n);
    await clocks.put(tx, clock);
    const { assignment } = state.summary;
    state.summary.rev = id();
    const work: WorkRef = options.work ?? slot?.placement?.executor.work ??
      { assignment, attempt: slot?.receipt.attempt ?? assignment, piece: slot?.view.id };
    const producer = slot?.owner ?? (state.owners.includes(state.scope.principal) ? state.scope : state.slots[0].owner);
    const event: WorkEvent = { id: id(), kind, work, sourceStore: clock.store, seq: state.high,
      generation: producer.generation, scope: producer.path, at: this.host.now(),
      rev: state.summary.rev, audience: slot ? [slot.owner.principal] : state.owners,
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
      slot.eventCount = (slot.eventCount ?? 0) + 1;
      await eventPositions.put(tx, state.events + 1, view.id, slot.eventCount);
      if (terminal(view.state) && !slot.finished) slot.finished = { seq: state.high, event: event.id };
      if (terminal(view.state) || kind === "interrupted" || kind === "transfer")
        await this.wake(tx, state, h => h.piece === view.id || !!h.capacity);
      await evidence.put(tx, facts, view.detail);
      const basisKey = digest(slot.basis);
      if (!await bases.get(tx, basisKey)) await bases.put(tx, slot.basis, basisKey);
      await pieces.put(tx, { view, owner: slot.owner, limits: slot.limits, basisKey,
        input: { target: slot.input.target }, counts: slot.counts,
        placement: slot.placement && { owed: slot.placement.owed } }, view.id, view.rev);
    }
    await events.put(tx, event, assignment, ++state.events);

    if (options.message) {
      options.message.seq = state.high;
      options.message.receipt.seq = state.high;
    }
    const claimed = new Set<string>();
    const appointments = new Set<string>();
    const destination = (recipient: string, generation: string) => digest([recipient, generation]);
    const finished = await progress(this.host, tx, state, event, options.interrupt, options.only, options.checked);
    await this.enqueue(tx, state, { type: "record", event, scope: producer });
    for (const item of finished) {
      const { join, scope } = item;
      const recipient = scope.principal;
      appointments.add(digest([recipient, scope.generation, item.caller.checkpoint]));
      const address = destination(recipient, scope.generation);
      const attached = !claimed.has(address) && options.message?.recipient === recipient && options.generation === scope.generation;
      claimed.add(address);
      await this.enqueue(tx, state, { type: "notice", scope, sender: attached ? options.sender : undefined, tool: item.caller.tool, notice: {
        id: join.id, recipient, generation: scope.generation, event, join,
        mode: "join", priority: "urgent", covered: [event.id],
        checkpoint: item.caller.checkpoint, message: attached ? options.message : undefined
      }});
    }
    const message = options.message;
    if (message) {
      await messages.put(tx, message, message.id);
      await messages.put(tx, message, message.id, message.rev);
      const address = destination(message.recipient, options.generation!);
      if (!claimed.has(address)) {
        claimed.add(address);
        await this.enqueue(tx, state, { type: "notice", scope: options.sender!, sender: options.sender, notice: {
          id: message.id, recipient: message.recipient, generation: options.generation!, event,
          mode: "interrupt", priority: message.priority, message, covered: [event.id]
        }});
      }
    }
    for (const follow of state.follows) {
      const { watch, scope } = follow;
      watch.lastSeen = state.high;
      const address = destination(watch.recipient, watch.generation);
      if (slot && !follow.ids.includes(slot.view.id) || watch.mode === "passive" ||
        !watch.changes.includes(kind) || appointments.has(digest([watch.recipient, watch.generation, follow.checkpoint])) ||
        message && claimed.has(address) || state.stopped) continue;
      const held = slot?.view.state === "paused";
      const notice = {
        id: digest([watch.generation, watch.id, event.id]), recipient: watch.recipient, generation: watch.generation,
        checkpoint: follow.checkpoint, mode: watch.mode, priority: "normal" as const, event, covered: [event.id]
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
    if (!slot || state.stopped || slot.view.freshness !== "current" || slot.view.state !== "queued" || slot.view.current?.submission !== call.executor.submission) return true;
    const active = state.slots.filter(s => ["waiting", "running"].includes(s.view.state)).length;
    const valid = await this.valid(state, slot);
    if (valid && active >= (slot.limits.budgetLimit.atOnce ?? Infinity)) return "capacity" as const;
    const checked = valid ? await beforeAdmission(this.host, tx, state, slot.view.id) : undefined;
    const result = valid ? await this.host.admit(tx, { ...dispatch(slot), input: { ...await inputOf(tx, slot), ...slot.limits } }, slot.owner) : "refused";
    if (result === "held") return false;
    if (result === "admitted") slot.started ??= this.host.now();
    slot.view.state = result === "admitted" ? "running" : "interrupted";
    if (result !== "admitted") {
      slot.reason = result;
      slot.view.freshness = result === "unknown" ? "unknown" : "stale";
    }
    await this.emit(tx, state, slot.view.state, slot, { checked });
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
    const claim = [state.source, generation, recipient, notice.id, notice.checkpoint];
    if (await claims.get(tx, ...claim)) return true;
    const follow = state.follows.find(f => f.watch.id === watch);
    if (watch && (!follow || slot && !follow.ids.includes(slot.view.id))) return true;
    if (!join && slot?.view.state === "paused") return false;
    const item = join && await joins.get(tx, join.assignment, join.id);
    if (join && (!item || item.join.rev !== join.rev || item.caller.tool !== tool ||
      item.caller.checkpoint !== notice.checkpoint || !same(identity(item.scope), identity(scope)))) return true;

    const checked = message && slot ? await beforeAdmission(this.host, tx, state, slot.view.id) : undefined;

    // Only a revision travels on the private Pi signal. A dead destination or
    // revoked reader still needs to unwind its exact parked checkpoint.
    if (tool !== undefined && join) {
      const sent = await tx.signal(tool, joined, join.id, { rev: join.rev });
      if (!message) {
        await claims.put(tx, sent, ...claim);
        return true;
      }
    }

    const target = await this.host.port.resolveRecipient(scope, recipient);
    let ok = !state.stopped && target.resolved && target.recipient === recipient && target.generation === generation &&
      join?.interrupt !== "revoked" && join?.interrupt !== "stop";
    const ids = item?.ids ?? follow?.ids;
    const selected = slot ? [slot] : state.slots.filter(s => s.placement && (!ids || ids.includes(s.view.id)));
    for (const s of selected) {
      const current = ok && await rights(this.host, scope, state, s, "deliver", recipient);
      if (!current || !same(current.limits, s.limits) ||
        ((!join || !join.interrupt) && s.placement && !await this.valid(state, s))) { ok = false; break; }
    }
    if (slot && (event.work.attempt !== slot.view.current?.attempt || slot.view.state === "cancelled" ||
      !join && (slot.view.state === "interrupted" || slot.view.freshness !== "current"))) ok = false;
    const current = message && await messages.get(tx, message.id);
    if (message) {
      const link = await messageLinks.get(tx, message.id);
      const sender = job.sender;
      if (!slot || !link || !trusted(sender) || !same(identity(link.sender), identity(sender)) ||
        link.generation !== generation || !same(identity(link.owner), identity(slot.owner)) ||
        link.submission !== slot.view.current?.submission || current?.state !== "queued" || current.rev !== message.rev ||
        !await rights(this.host, sender, state, slot, "deliver", recipient) ||
        message.kind === "question" && slot.open?.id !== message.id) ok = false;
      // A child's committed answer is owed to its supervisor even after
      // completion. Words addressed to a finished child are never injected.
      if (slot && terminal(slot.view.state) && !(message.kind === "answer" &&
        message.from === slot.placement?.executor.principal && recipient === slot.input.reportTo &&
        generation === slot.reported)) ok = false;
    }
    const admission = id();
    let result: "admitted" | "held" | "undeliverable" = "undeliverable";
    if (ok && tool !== undefined && join) result = "admitted";
    else if (ok) result = await this.host.deliver(tx, message
      ? { ...notice, message: { ...message, state: "admitted", rev: admission } } : notice);
    if (result === "held") return false;
    if (slot && current?.state === "queued") {
      await this.stage(tx, state, slot, current, result, admission, event.work, checked);
      await this.save(tx, state);
    }
    await claims.put(tx, result, ...claim);
    return true;
  }
}
