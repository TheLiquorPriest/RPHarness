// §5.delegation. The Pi writer reserves the assignment, receipts, attempts,
// wait edges and delivery tasks as one decision. No tool owns an assignment.
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import type { Seat } from "../durable/seat";
import type { ExecutorScope, WorkExecutor } from "../contract/executor";
import type { Ref, TrustedScope } from "../contract/evidence";
import type {
  Command, Interruption, Selector, Start, WatchSpec, WorkAction, WorkApi, WorkMessage,
  WorkPriority, WorkRef, WorkReply, Subscription
} from "../contract/work";
import { affected, bases, replies, append, attempts, pieces, materials, inputOf, remove, trusted, clocks, detail, digest, directory, dispatch, domain, heads, id, identity, late, joins, evidence, effects, messageLinks,
  locate, memos, messages, narrow, outcomes, resultVersions, receipt, rights, row, same, size, terminal,
  type Caller, type LegacyLink, type Slot, type State, type WorkHost } from "./records";
import { Reader } from "./read";
import { Runtime } from "./runtime";
import { clear, edges, Refusal, register, selection } from "./waits";

type Writes = Omit<WorkApi, "list" | "read" | "events" | "details" | "check" | "result">;
type Attempt = WorkRef & { piece: string };
type Hook = (tx: Tx, state: State, caller: Caller, slot?: Slot) => Promise<object>;

function requireSlot(slot?: Slot): Slot {
  if (!slot?.placement) throw new Refusal("piece");
  return slot;
}

function check(ok: unknown, cause = "forbidden"): asserts ok {
  if (!ok) throw new Refusal(cause);
}

function fail(op: string, error: Refusal): WorkReply<never> {
  const record = receipt(op, op, "0", error.cause);
  if (error.cause === "conflict") record.state = "conflict";
  return { ok: false, cause: error.cause, receipt: record, cycle: error.cycle };
}

export function createWork(host: WorkHost) {
  check(host.cursorKey.byteLength && Object.values(host.limits).every(n => Number.isSafeInteger(n) && n > 0)
    && host.limits.minCheckMs <= host.limits.maxCheckMs, "configuration");
  const runtime = new Runtime(host);
  const reader = new Reader(host);

  async function run<T>(scope: TrustedScope, tx: Tx | undefined, op: string, change: (tx: Tx) => Promise<T>,
    after?: (seat: Seat) => void): Promise<T | WorkReply<never>> {
    // Inside an existing commit a refusal must propagate to roll it back.
    const guarded = async (writer: Tx) => {
      host.writer?.check();
      const value = await change(writer);
      host.writer?.check();
      return value;
    };
    if (tx) return guarded(tx);
    const held = await host.hold(scope);
    try {
      const result = await held.seat.harness.commit(guarded, held.seat.own);
      if (!host.writer) runtime.install(held.seat);
      else after?.(held.seat);
      return result;
    } catch (error) {
      if (error instanceof Refusal) return fail(op, error);
      throw error;
    } finally { held.release(); }
  }

  function methods(bound?: Tx, existing?: LegacyLink) {
    async function mutate<T extends object>(scope: TrustedScope, action: WorkAction, command: Command | Start,
      args: unknown, apply: Hook, executor?: ExecutorScope): Promise<WorkReply<T>> {
      const { op } = command;
      const input = { command, args, existing };
      if (!trusted(scope) || !op || size(input) > host.limits.inputBytes ||
        (!bound && !await host.preflight(scope, action, input))) return fail(op, new Refusal("forbidden"));
      const unclaimed: ExecutorScope[] = [];
      return run(scope, bound, op, async tx => {
        check(op && size(input) <= host.limits.inputBytes, "invalid");
        const caller = await host.caller(scope, action, input, tx);
        check(caller);
        // A checkpoint can report an interruption and later finish the same
        // submission. Only that interruption is local to the reporting cut.
        const key = [domain(scope), scope.principal, op];
        if (executor && action === "settle" && Array.isArray(args) && args[1]?.state === "interrupted")
          key.push(caller.checkpoint);
        const hash = digest([identity(scope), action, input, executor]);
        const proof = digest([identity(scope), caller.session, caller.checkpoint]);
        const memo = await memos.get(tx, ...key);
        if (executor) check(same(await attempts.get(tx, executor.submission), executor), "submission");
        if (memo) {
          if (memo.hash !== hash && executor && action === "settle") {
            await late.put(tx, { scope: executor, value: args, cause: "conflict" }, ...key, hash);
            return fail(op, new Refusal("conflict"));
          }
          check(memo.hash === hash, "conflict");
          const current = await heads.get(tx, memo.assignment);
          check(current && await reader.allowed(scope, current, action, memo.selected));
          // Only the original authenticated start can reoffer its own
          // interrupted handoff. The operation and Pi submission stay put.
          if (!bound && action === "start" && memo.proof === proof && !current.stopped &&
              current.slots.length <= host.limits.pieces) {
            for (const slot of current.slots) {
              if (slot.placement && slot.receipt.op === op && same(slot.owner, scope) &&
                  slot.view.state === "running" && slot.view.freshness === "current")
                unclaimed.push(slot.placement.executor);
            }
          }
          return memo.reply as WorkReply<T>;
        }
        let selected: string[] | undefined;
        let state: State;
        let slot: Slot | undefined;
        if ("origin" in command) {
          check(action === "start", "invalid");
          const clock = await clocks.get(tx) ?? { store: host.writer?.store ?? id(), seq: "0" as const };
          await clocks.put(tx, clock);
          state = { scope, owners: [scope.principal], session: caller.session, source: clock.store,
            summary: { assignment: id(), origin: command.origin, rev: id(), status: "active" },
            high: clock.seq, events: 0, joinCount: 0, slots: [], joins: [], follows: [] };
        } else {
          const current = await heads.get(tx, command.assignment);
          check(current && same(domain(scope), domain(current.scope)));
          state = current;
          slot = command.piece !== undefined ? locate(state, command.piece) : undefined;
          check(command.piece === undefined || slot);
          if (executor) {
            check(slot && slot.placement);
            const exact = same(slot.placement.executor, executor);
            if (!exact || state.stopped || terminal(slot.view.state) || slot.view.state === "interrupted") {
              if (action === "settle") {
                await late.put(tx, { scope: executor, value: args, cause: "superseded" }, ...key, hash);
                return fail(op, new Refusal("superseded"));
              }
              throw new Refusal("superseded");
            }
            check(["running", "waiting"].includes(slot.view.state), "inactive");
          } else {
            if (action === "answer" && slot && (state.stopped || command.expectedRev !== slot.view.rev || !slot.open)) {
              check(await rights(host, scope, state, slot, "answer"));
              const cause = state.stopped ? "stopped" : command.expectedRev !== slot.view.rev ? "conflict" : "question";
              await late.put(tx, { scope, value: input, cause }, ...key, hash);
              const reply = fail(op, new Refusal(cause));
              await memos.put(tx, { hash, proof, assignment: state.summary.assignment, reply }, ...key);
              return reply;
            }
            check(!state.stopped, "stopped");
            check(command.expectedRev === (slot?.view.rev ?? state.summary.rev), "conflict");
            if (command.generation !== undefined)
              check(command.generation === (slot?.view.current?.generation ?? scope.generation), "generation");
          }
          const chosen = action === "join" ? selection(state, args as Selector)
            : action === "detach" ? state.joins.find(j => j.join.id === args)?.ids
            : action === "unsubscribe" ? state.follows.find(f => f.watch.id === args)?.ids : undefined;
          const affected = slot ? [slot] : chosen ? state.slots.filter(s => chosen.includes(s.view.id)) : state.slots;
          selected = affected.map(s => s.view.id);
          for (const s of affected) {
            if (action === "subscribe") continue;
            const auth = await rights(host, scope, state, s, action);
            check(auth);
            if (!executor && !["join", "detach", "subscribe", "unsubscribe", "answer"].includes(action))
              check(scope.principal === s.owner.principal || caller.control, "supervisor");
            if (!executor && !["cancel", "detach", "unsubscribe"].includes(action))
              check(same(s.limits, auth.limits), "revoked");
            if (executor && (!same(s.limits, auth.limits) || !await runtime.valid(state, s))) {
              if (action !== "settle") throw new Refusal("stale");
              await late.put(tx, { scope: executor, value: args, cause: "stale" }, ...key, hash);
              s.view.freshness = "stale";
              s.view.state = "interrupted";
              await runtime.withdraw(tx, state, s);
              await runtime.emit(tx, state, "stale", s, { interrupt: "stale" });
              await runtime.save(tx, state);
              return fail(op, new Refusal("stale"));
            }
          }
        }
        const value = await runtime.command(tx, () => apply(tx, state, caller, slot));
        if (action === "subscribe") selected = state.follows.at(-1)?.ids;
        await runtime.save(tx, state);
        const record = receipt(op, slot?.view.current?.attempt ?? state.summary.assignment, state.high);
        if (slot?.view.result) record.resultRefs = [slot.view.result.result];
        const reply = { ok: true as const, receipt: record, ...value } as WorkReply<T>;
        await memos.put(tx, { hash, proof, assignment: state.summary.assignment, reply, selected,
          transferCheckpoint: action === "transfer" ? caller.checkpoint : undefined }, ...key);
        return reply;
      }, seat => {
        if (!unclaimed.length) return;
        host.writer?.check();
        for (const { work, submission } of unclaimed)
          seat.workTeams?.recheck(Number(work.conversation) as ConversationId, submission);
      });
    }

    async function reserve(tx: Tx, state: State, slot: Slot, parent?: Slot) {
      const { owner, basis, view } = slot;
      const input = await inputOf(tx, slot);
      const auth = await rights(host, owner, state, slot, slot.prior ? "retry" : "start");
      if (!auth) return "forbidden";
      const limits = parent ? narrow(auth.limits, { ...parent.limits, lifetime: slot.limits.lifetime }) : auth.limits;
      if (!limits || parent && parent.limits.budgetLimit.depth === 0) return "limit";
      if (parent?.limits.budgetLimit.depth !== undefined) limits.budgetLimit.depth = Math.min(
        limits.budgetLimit.depth ?? Infinity, parent.limits.budgetLimit.depth - 1);
      const target = await host.port.resolveRecipient(owner, input.target);
      const recipient = await host.port.resolveRecipient(owner, input.reportTo);
      if (!target.resolved || !recipient.resolved) return "unavailable";
      const origin = state.summary.origin;
      const work: Attempt = { assignment: view.assignment, piece: view.id, attempt: slot.receipt.attempt,
        parentPiece: "root" in origin ? undefined : origin.piece };
      const submission = existing?.request ?? id();
      const placement = await host.reserve(tx, owner, input, work, submission, basis, limits, slot.prior, existing);
      if (!placement) return "refused";
      const exec = placement.executor;
      check(trusted(exec) && same(domain(owner), domain(exec)) && exec.submission === submission && exec.executor === target.recipient &&
        exec.generation === target.generation && same({ ...exec.work, ...work }, exec.work) &&
        !!placement.node && (placement.expires ?? Infinity) > host.now(), "placement");
      check(!await attempts.get(tx, submission), "conflict");
      await attempts.put(tx, exec, submission);
      slot.input.reportTo = recipient.recipient;
      slot.reported = recipient.generation;
      slot.grant = auth.grant;
      slot.limits = limits;
      slot.placement = placement;
      view.current = { piece: view.id, attempt: work.attempt, generation: exec.generation, submission };
      view.state = "queued";
      view.freshness = "current";
      delete slot.reason;
      delete slot.finished;
      delete slot.started;
      delete slot.beforePause;
      delete slot.existing;
      delete slot.cut;
      delete view.result;
      delete view.latestPartial;
      await row(tx, slot, "attempts", { ...exec.work, submission: view.current });
      if (existing) {
        check(exec.work.conversation === String(existing.conversation) && exec.work.job === existing.job, "unknown");
        slot.existing = existing;
        if (existing.wait) await row(tx, slot, "waits", existing.wait);
        if (existing.result) {
          view.state = "completed";
          view.result = { work: exec.work, result: existing.result, provisional: false };
          await outcomes.put(tx, view.result, exec.work, existing.result);
        } else view.state = existing.wait ? "waiting" : "running";
      }
    }

    async function subscribe(tx: Tx, scope: TrustedScope, state: State, spec: WatchSpec, checkpoint: string) {
      const ms = spec.checkEveryMs;
      check(spec.changes.length && ["interrupt", "wake", "passive"].includes(spec.mode) &&
        state.follows.length < host.limits.observers && (ms === undefined || Number.isSafeInteger(ms) &&
          ms > 0 && ms >= host.limits.minCheckMs && ms <= host.limits.maxCheckMs), "subscription");
      const target = await host.port.resolveRecipient(scope, spec.recipient);
      check(target.resolved);
      const ids: string[] = [];
      for (const s of state.slots) if (s.placement && await rights(host, scope, state, s, "subscribe", target.recipient))
        ids.push(s.view.id);
      check(ids.length);
      const watch: Subscription = { ...spec, recipient: target.recipient, id: id(), rev: id(),
        generation: target.generation, lastSeen: state.high, nextDue: ms ? host.now() + ms : undefined };
      state.follows.push({ scope, watch, ids, checkpoint });
      return watch;
    }

    const start: Writes["start"] = (scope, request) => mutate(scope, "start", request, null, async (tx, state, caller) => {
      const { pieces, origin, basis, op } = request;
      check(pieces.length && pieces.length <= host.limits.pieces && pieces.every(p => Number.isSafeInteger(p.slot) && p.slot >= 0) &&
        pieces.length === new Set(pieces.map(p => p.slot)).size, "slots");
      check(same(scope.path, basis.scope) && (await host.port.checkBasis(scope, basis)).status === "current", "stale");
      const { assignment } = state.summary;
      let parent: Slot | undefined;
      if ("root" in origin) {
        check(origin.root.space === scope.path.space && !caller.work && !origin.assignment);
      } else {
        const ancestor = await heads.get(tx, origin.assignment);
        check(ancestor && origin.piece && same(caller.work, origin));
        parent = requireSlot(locate(ancestor, origin.piece));
        check(same(parent.placement!.executor.work, origin) && parent.view.state === "running" &&
          await runtime.valid(ancestor, parent) && await rights(host, scope, ancestor, parent, "start"));
        check(parent.children.length < host.limits.graph, "overloaded");
        parent.children.push(assignment);
        await heads.put(tx, ancestor, origin.assignment);
      }
      for (const [i, input] of pieces.entries()) {
        const piece = id();
        const view = { assignment, id: piece, slot: input.slot, rev: piece, state: "queued" as const, current: null,
          changed: host.now(), freshness: "current" as const, lastSeq: state.high, detail: detail(scope, "piece", piece, piece, input) };
        const slot: Slot = { view, owner: scope, basis, limits: { lifetime: input.lifetime, rightsLimit: input.rightsLimit,
          budgetLimit: input.budgetLimit }, input, receipt: receipt(op, id(), state.high, undefined, i), counts: {}, children: [] };
        await materials.put(tx, input.material, piece);
        slot.input = { ...input, material: [] };
        state.slots.push(slot);
        const refusal = await reserve(tx, state, slot, parent);
        if (existing && refusal) throw new Refusal("unknown");
        if (refusal) {
          slot.reason = refusal;
          slot.view.state = "refused";
          slot.receipt.state = "refused";
          slot.receipt.cause = refusal;
        }
      }
      // Complete all reservations before staging the first task table write.
      for (const slot of state.slots) {
        if (slot.placement && !existing)
          await runtime.enqueue(tx, state, { type: "dispatch", dispatch: dispatch(slot), peer: slot.placement.peer });
        await runtime.emit(tx, state, slot.view.state, slot);
        slot.receipt.seq = state.high;
        if (existing?.result) await resultVersions.put(tx, slot.view.rev, slot.placement!.executor.work, existing.result);
      }
      for (const owner of [undefined, scope.principal]) for (const session of [undefined, caller.session])
        for (const parent of [undefined, origin]) await append(tx, directory(scope, owner, session, parent), assignment);
      if (request.notice) await subscribe(tx, scope, state, request.notice, caller.checkpoint);
      let join;
      if (request.join) {
        for (const s of state.slots) check(await rights(host, scope, state, s, "join"));
        const { slots, ...rest } = request.join;
        const selector = { ...rest, pieces: slots?.map(n => state.slots.find(s => s.input.slot === n)?.view.id) } as Selector;
        join = await register(host, tx, state, scope, caller, selector);
      }
      return { assignment, rev: state.summary.rev, pieces: await reader.pieces(scope, state), join };
    });

    async function say(tx: Tx, state: State, scope: TrustedScope, slot: Slot, request: string,
      kind: WorkMessage["kind"], to: string, bodyRef: Ref, priority: WorkPriority, replyTo?: string) {
      check(!terminal(slot.view.state) && slot.view.state !== "interrupted" && ["normal", "urgent"].includes(priority) && await runtime.valid(state, slot), "inactive");
      const target = await host.port.resolveRecipient(scope, to);
      check(target.resolved && await rights(host, scope, state, slot, "deliver", target.recipient));
      const message: WorkMessage = { id: id(), request, replyTo, from: scope.principal, recipient: target.recipient, kind,
        bodyRef, priority, rev: id(), scope: scope.path, seq: state.high, state: "queued",
        receipt: receipt(request, slot.view.current!.attempt, state.high) };
      if (kind === "answer") {
        check(replyTo && !await replies.get(tx, replyTo), "conflict");
        const link = await messageLinks.get(tx, replyTo);
        check(link && link.submission === slot.view.current?.submission && same(identity(link.owner), identity(slot.owner)), "question");
        await replies.put(tx, message.id, replyTo);
      }
      if (kind === "question") {
        check(!slot.open && request, "question");
        // A selected child's question releases that caller in this commit.
        // Do not count the edge we are about to remove as a deadlock.
        for (const w of state.joins) if (w.ids.includes(slot.view.id))
          await clear(tx, w.caller.node, w.join.id);
        await edges(host, tx, slot.placement!.node, message.id, [target.recipient], false);
        slot.open = message;
        slot.view.state = "waiting";
        await row(tx, slot, "questions", bodyRef);
        await row(tx, slot, "waits", { id: message.id, rev: message.rev, since: host.now() });
      }
      await messageLinks.put(tx, { submission: slot.view.current!.submission, pieceRev: slot.view.rev, generation: target.generation,
        sender: scope, owner: slot.owner }, message.id);
      await row(tx, slot, "deliveries", detail(scope, "message", message.id, message.rev, message.bodyRef));
      await runtime.emit(tx, state, kind === "failure" ? "delivery" : kind, slot, { message, sender: scope, payload: bodyRef, generation: target.generation,
        interrupt: kind === "question" ? "question" : kind === "failure" ? "failure" : priority === "urgent" && kind !== "answer" ? "urgent" : undefined });
      return { message };
    }

    async function stop(tx: Tx, state: State, slots: Slot[], survivors: WorkRef[], budget: { left: number; release?: boolean }) {
      for (const slot of slots) {
        if (--budget.left < 0) throw new Refusal("overloaded");
        if (!slot.placement) continue;
        if (slot.input.lifetime === "job" || budget.release && slot.input.lifetime === "standing" &&
          !terminal(slot.view.state) && await runtime.valid(state, slot)) {
          if (!terminal(slot.view.state)) survivors.push(slot.placement.executor.work);
          continue;
        }
        if (!terminal(slot.view.state)) {
          await runtime.withdraw(tx, state, slot);
          slot.view.state = "cancelled";
          await runtime.emit(tx, state, "cancelled", slot, { interrupt: "stop" });
          await runtime.enqueue(tx, state, { type: "stop", dispatch: dispatch(slot), peer: slot.placement.peer });
        }
        for (const child of slot.children) {
          const nested = await heads.get(tx, child);
          check(nested, "unknown");
          const owned = nested.slots.filter(child => child.owner.principal === slot.placement!.executor.principal);
          for (const child of nested.slots) {
            if (!owned.includes(child) && child.placement && !terminal(child.view.state))
              survivors.push(child.placement.executor.work);
          }
          for (const child of owned) if (child.placement && !terminal(child.view.state)) {
            const action = budget.release ? "effect" : "cancel";
            check(await host.caller(child.owner, action, { release: budget.release, parent: slot.placement!.executor.work,
              target: child.view.current }, tx) && await rights(host, child.owner, nested, child, action));
          }
          await stop(tx, nested, owned, survivors, budget);
          await runtime.save(tx, nested);
        }
      }
    }

    const writes: Writes = {
      start,
      subscribe: (s, c, spec) => mutate(s, "subscribe", c, spec, async (tx, state, caller) => {
        check(!c.piece);
        await runtime.emit(tx, state, "subscription");
        return { subscription: await subscribe(tx, s, state, spec, caller.checkpoint) };
      }),
      unsubscribe: (s, c, key) => mutate(s, "unsubscribe", c, key, async (tx, state) => {
        const follow = state.follows.find(f => f.watch.id === key);
        check(!c.piece && follow && same(identity(follow.scope), identity(s)));
        state.follows.splice(state.follows.indexOf(follow), 1);
        await runtime.emit(tx, state, "subscription");
        return {};
      }),
      join: (s, c, selector) => mutate(s, "join", c, selector, async (tx, state, caller) => {
        check(!c.piece);
        selection(state, selector);
        await runtime.emit(tx, state, "join");
        return { join: await register(host, tx, state, s, caller, selector) };
      }),
      detach: (s, c, key) => mutate(s, "detach", c, key, async (tx, state) => {
        const item = state.joins.find(j => j.join.id === key);
        check(!c.piece && item && same(identity(item.scope), identity(s)), "inactive");
        await runtime.emit(tx, state, "detach", undefined, { interrupt: "detach", only: key });
        return { join: item.join };
      }),
      steer: (s, c, to, ref, priority) => mutate(s, "steer", c, [to, ref, priority], async (tx, state, _caller, slot) =>
        say(tx, state, s, requireSlot(slot), c.op, "steer", to, ref, priority)),
      answer: (s, c, question, choice) => mutate(s, "answer", c, [question, choice], async (tx, state, _caller, slot) => {
        const child = requireSlot(slot);
        const asking = child.open;
        check(asking && same(question, asking.bodyRef) && child.view.state === "waiting", "question");
        await clear(tx, child.placement!.node, asking.id);
        delete child.open;
        child.view.state = "running";
        return say(tx, state, s, child, c.op, "answer", child.placement!.executor.executor, choice, "urgent", asking.id);
      }),
      transfer: (s, c, to, limits) => mutate(s, "transfer", c, [to, limits], async (tx, state, _caller, slot) => {
        const target = await host.port.resolveRecipient(s, to);
        check(target.resolved && limits.acceptance);
        const selected = slot ? [slot] : state.slots.filter(p => !terminal(p.view.state));
        check(selected.length);
        for (const child of selected) {
          check(!terminal(child.view.state) && await runtime.valid(state, child), "inactive");
          const narrowed = narrow(child.limits, limits);
          check(narrowed);
          const next = await host.transfer(tx, s, { ...dispatch(child), input: { ...await inputOf(tx, child), ...child.limits } }, target.recipient, limits.acceptance, narrowed);
          check(trusted(next) && same(domain(next), domain(s)) && next.principal === target.recipient && next.generation === target.generation);
          child.input.reportTo = target.recipient;
          child.reported = next.generation;
          child.owner = next;
          child.limits = narrowed;
          const auth = await rights(host, next, state, child, "admit");
          check(auth && same(auth.limits, narrowed) && (await host.port.checkBasis(next, child.basis)).status === "current");
          child.grant = auth.grant;
          child.limits = auth.limits;
          for (const follow of state.follows) {
            follow.ids = follow.ids.filter(id => id !== child.view.id);
            follow.pending = follow.pending?.filter(n => n.event.work.piece !== child.view.id);
          }
          state.follows = state.follows.filter(f => f.ids.length);
          const owners = [...new Set(state.slots.map(slot => slot.owner.principal))];
          for (const owner of new Set([...state.owners, ...owners])) {
            if (state.owners.includes(owner) === owners.includes(owner)) continue;
            for (const session of [undefined, state.session]) for (const parent of [undefined, state.summary.origin])
              await (owners.includes(owner) ? append : remove)(tx, directory(s, owner, session, parent), c.assignment);
          }
          state.owners = owners;
          await runtime.emit(tx, state, "transfer", child, { interrupt: "revoked" });
          if (child.open) {
            const previous = child.open;
            await runtime.withdraw(tx, state, child);
            await say(tx, state, child.placement!.executor, child, previous.request, "question", target.recipient,
              previous.bodyRef, previous.priority, previous.id);
          }
        }
        return {};
      }),
      cancel: (s, c) => mutate(s, "cancel", c, null, async (tx, state, _caller, slot) => {
        check(c.target === "assignment" ? !c.piece : !!slot && ["piece", "submission"].includes(c.target), "selection");
        if (c.target === "submission") {
          const current = slot!.view.current;
          check(current && c.submission === current.submission && c.generation === current.generation &&
            c.attempt === current.attempt, "submission");
        }
        const survivors: WorkRef[] = [];
        if (!slot) {
          state.follows = [];
          await runtime.emit(tx, state, "cancelled", undefined, { interrupt: "stop" });
        }
        await stop(tx, state, slot ? [slot] : state.slots, survivors, { left: host.limits.graph });
        if (!slot) {
          await runtime.wake(tx, state, h => !h.piece);
          if (!state.slots.some(p => p.input.lifetime === "job")) state.stopped = true;
        }
        return { survivors };
      }),
      resume: (s, c, cut) => mutate(s, "resume", c, cut, async (tx, state, _caller, slot) => {
        const selected = slot ? [slot] : state.slots.filter(p => ["paused", "interrupted"].includes(p.view.state));
        check(selected.length && cut, "inactive");
        for (const child of selected) {
          check(child.view.freshness === "current" && ["paused", "interrupted"].includes(child.view.state) && child.beforePause !== "interrupted" && await runtime.valid(state, child), "stale");
          if (child.view.state === "interrupted") delete child.reason;
          child.cut = cut;
          child.view.state = child.beforePause ?? "queued";
          delete child.beforePause;
          await runtime.emit(tx, state, child.view.state, child);
          await runtime.flush(tx, state, child);
          const held = state.held?.some(h => h.piece === child.view.id && !h.notice);
          await runtime.wake(tx, state, hold => hold.piece === child.view.id);
          if (!held && child.view.state === "queued") await runtime.enqueue(tx, state, {
            type: "dispatch", dispatch: dispatch(child), peer: child.placement!.peer
          });
        }
        return {};
      }),
      retry: (s, c, basis) => mutate(s, "retry", c, basis, async (tx, state, _caller, slot) => {
        const child = requireSlot(slot);
        check(child.view.freshness !== "unknown", "unknown");
        check(["failed", "interrupted"].includes(child.view.state) && same(basis.scope, s.path) &&
          (await host.port.checkBasis(s, basis)).status === "current", "stale");
        child.prior = child.placement!.executor.work;
        child.basis = basis;
        child.receipt = receipt(c.op, id(), state.high);
        const refused = await reserve(tx, state, child);
        if (refused) throw new Refusal(refused);
        await runtime.enqueue(tx, state, { type: "dispatch", dispatch: dispatch(child), peer: child.placement!.peer });
        await runtime.emit(tx, state, "queued", child);
        return { work: child.placement!.executor.work };
      })
    };

    function execute<T extends object>(s: ExecutorScope, piece: string, action: WorkAction, args: unknown, op: string, apply: Hook) {
      if (s.work.piece !== piece) return Promise.resolve(fail(op, new Refusal("piece")));
      return mutate<T>(s, action, { op, piece, assignment: s.work.assignment, expectedRev: s.work.attempt }, args, apply, s);
    }

    const executor: WorkExecutor = {
      publishPartial: (s, piece, ref) => execute(s, piece, "publishPartial", ref, digest([s.work, "partial", ref]), async (tx, state, _, p) => {
        const child = requireSlot(p);
        const value = { work: s.work, result: ref, provisional: true };
        check(!await outcomes.get(tx, s.work, ref), "conflict");
        await resultVersions.put(tx, child.view.rev, s.work, ref);
        await outcomes.put(tx, value, s.work, ref);
        child.view.latestPartial = value;
        await row(tx, child, "partials", value);
        await runtime.emit(tx, state, "partial", child, { payload: ref });
        return {};
      }),
      ask: (s, piece, to, opts) => execute(s, piece, "ask", [to, opts], digest([s.work, "ask", opts.request]),
        (tx, state, _, p) => say(tx, state, s, requireSlot(p), opts.request, "question", to, opts.bodyRef, opts.priority)),
      settle: (s, piece, attempt, outcome) => execute(s, piece, "settle", [attempt, outcome], digest([s.work, "settle"]),
        async (tx, state, _, p) => {
          const child = requireSlot(p);
          check(attempt === s.work.attempt, "attempt");
          await runtime.withdraw(tx, state, child);
          child.view.state = outcome.state;
          // A terminal Pi receipt cannot be resumed under its old request id.
          // An executor checkpoint can still interrupt a live submission.
          if (outcome.state === "interrupted" && host.writer?.reporting) child.view.freshness = "stale";
          if (outcome.state === "completed") {
            const result = { work: s.work, result: outcome.result, provisional: false };
            check(!await outcomes.get(tx, s.work, outcome.result), "conflict");
            await resultVersions.put(tx, child.view.rev, s.work, outcome.result);
            await outcomes.put(tx, result, s.work, outcome.result);
            child.view.result = result;
          } else child.reason = outcome.cause;
          await runtime.emit(tx, state, outcome.state, child, { payload: child.view.result?.result });
          return {};
        })
    };
    function release(scope: TrustedScope, command: Command) {
      return mutate<{ survivors: WorkRef[] }>(scope, "effect", command, "release", async (tx, state, _, slot) => {
        const survivors: WorkRef[] = [];
        await stop(tx, state, slot ? [slot] : state.slots, survivors, { left: host.limits.graph, release: true });
        await runtime.emit(tx, state, "release");
        return { survivors };
      });
    }
    // The reporter has the same authenticated attempt as the private executor.
    // Delivery concerns stay out of the public command surface.
    function report(scope: ExecutorScope, input: Pick<WorkMessage, "request" | "bodyRef" | "priority" | "replyTo"> &
      { kind: "progress" | "correction" | "answer" | "failure" }) {
      return execute<{ message: WorkMessage }>(scope, scope.work.piece, "deliver", input,
        digest([scope.work, "report", input.request]), async (tx, state, _, slot) => {
          const child = requireSlot(slot);
          check(input.request && (input.kind !== "answer" || input.replyTo), "invalid");
          if (input.replyTo) {
            const link = await messageLinks.get(tx, input.replyTo);
            const original = await messages.get(tx, input.replyTo);
            check(link?.submission === scope.submission && original?.recipient === scope.principal &&
              link.generation === scope.generation && same(identity(link.owner), identity(child.owner)), "submission");
          }
          return say(tx, state, scope, child, input.request, input.kind, child.input.reportTo,
            input.bodyRef, input.priority, input.replyTo);
        });
    }
    return { writes, executor, release, report };
  }

  const { writes, executor } = methods();
  const work: WorkApi = { ...reader.api, ...writes };
  return {
    work, executor, runtime, inTransaction: (tx: Tx) => methods(tx), install: (seat: Seat) => runtime.install(seat),
    async adopt(tx: Tx, scope: TrustedScope, input: Pick<Start, "origin" | "basis">, piece: Start["pieces"][0], link: LegacyLink) {
      check(trusted(scope));
      const op = digest(["legacy", domain(scope), link.conversation, link.request]);
      const known = await tx.submissionByRequest(link.conversation, link.request);
      if (!known || known.id !== link.submission || known.notify?.taskId !== link.reporter ||
          known.status === "unanswered" || (known.status === "done") !== !!link.result ||
          !await host.caller(scope, "admit", { input, piece, link }, tx)) return fail(op, new Refusal("unknown"));
      return methods(tx, link).writes.start(scope, { origin: input.origin, basis: input.basis, op, pieces: [piece] });
    },

    // An uncertain admission can only be reconciled under its original
    // request id. The host verifies the destination receipt before this call.
    async reconcile(tx: Tx, scope: TrustedScope, command: Command, submission: string) {
      check(trusted(scope));
      const state = await heads.get(tx, command.assignment);
      const slot = state && command.piece && locate(state, command.piece);
      check(state && slot && slot.view.state === "interrupted" && slot.view.freshness === "unknown" &&
        slot.view.current?.submission === submission && slot.view.rev === command.expectedRev, "conflict");
      check(await host.caller(scope, "admit", { command, submission }, tx) &&
        await rights(host, scope, state, slot, "admit") && await runtime.valid(state, slot));
      if (host.writer) check(await host.writer.absent(tx, slot.placement!.executor), "unknown");
      slot.view.state = "queued";
      slot.view.freshness = "current";
      delete slot.reason;
      await runtime.enqueue(tx, state, { type: "dispatch", dispatch: dispatch(slot), peer: slot.placement!.peer });
      await runtime.emit(tx, state, "queued", slot);
      await runtime.save(tx, state);
    },

    // Called inside the protected effect's Pi commit. Its authority extends
    // only to this commit, never to a later operation on a saved reference.
    async effect(tx: Tx, scope: ExecutorScope, op: string, index: number, ref: Ref) {
      check(trusted(scope));
      const { assignment, piece } = scope.work;
      const state = await heads.get(tx, assignment);
      const slot = state && locate(state, piece);
      check(state && slot && slot.view.state === "running" && same(slot.placement?.executor, scope));
      check(op && Number.isSafeInteger(index) && index >= 0, "invalid");
      check(await host.caller(scope, "effect", { op, index, ref }, tx) && await runtime.valid(state, slot));
      const auth = await rights(host, scope, state, slot, "effect");
      check(auth && same(auth.limits, slot.limits));
      const key = digest([domain(scope), assignment, piece, op, index]);
      const prior = await effects.get(tx, key);
      if (prior) check(same(prior, ref), "conflict");
      else {
        await row(tx, slot, "effects", ref);
        await effects.put(tx, ref, key);
        await runtime.emit(tx, state, "effect", slot, { payload: ref });
        await runtime.save(tx, state);
      }
      return { fresh: !prior, dispatch: { ...dispatch(slot), input: { ...await inputOf(tx, slot), ...slot.limits } } };
    },

    async message(tx: Tx, scope: TrustedScope, c: Command, key: string, stage: "sent" | "acknowledged" | "rejected" | "undeliverable") {
      check(trusted(scope));
      const state = await heads.get(tx, c.assignment);
      const slot = state && c.piece && locate(state, c.piece);
      const current = await messages.get(tx, key);
      check(state && slot && current && current.rev === c.expectedRev && current.recipient === scope.principal);
      check(await host.caller(scope, "deliver", { c, key, stage }, tx) && await rights(host, scope, state, slot, "deliver", current.recipient));
      const link = await messageLinks.get(tx, key);
      check(link && link.generation === scope.generation && link.submission === slot.view.current?.submission &&
        same(identity(link.owner), identity(slot.owner)));
      const target = await host.port.resolveRecipient(scope, current.recipient);
      check(target.resolved && target.recipient === current.recipient && target.generation === link.generation &&
        (c.generation === undefined || c.generation === link.generation), "generation");
      check(stage === "acknowledged" ? current.state === "sent" : current.state === "admitted", "conflict");
      const changed = await runtime.stage(tx, state, slot, current, stage);
      await runtime.save(tx, state);
      return changed;
    },

    async queueChanged(tx: Tx, scope: TrustedScope, node: string) {
      check(trusted(scope) && await host.caller(scope, "effect", { node }, tx));
      const links = await affected.get(tx, node) ?? [];
      check(links.length <= host.limits.graph, "overloaded");
      for (const link of links) {
        const state = await heads.get(tx, link.assignment);
        check(state && same(domain(scope), domain(state.scope)));
        await runtime.recheck(tx, state, link.join);
        await runtime.save(tx, state);
      }
    },

    async recheck(tx: Tx, scope: TrustedScope, assignment: string) {
      check(trusted(scope) && await host.caller(scope, "effect", { assignment }, tx));
      const state = await heads.get(tx, assignment);
      check(state && same(domain(scope), domain(state.scope)));
      await runtime.recheck(tx, state);
      await runtime.save(tx, state);
    },

    async wake(tx: Tx, scope: TrustedScope, c: Command, key: string) {
      check(trusted(scope) && await host.caller(scope, "admit", { c, key }, tx));
      const state = await heads.get(tx, c.assignment);
      if (state && !c.piece) {
        check(!state.stopped && c.expectedRev === state.summary.rev && same(domain(scope), domain(state.scope)) &&
          state.held?.some(h => !h.piece && h.notice === key));
        await runtime.wake(tx, state, h => !h.piece && h.notice === key);
        await runtime.save(tx, state);
        return;
      }
      const slot = state && c.piece && locate(state, c.piece);
      check(state && slot && !state.stopped && slot.view.rev === c.expectedRev &&
        await rights(host, scope, state, slot, "admit") && await runtime.valid(state, slot));
      await runtime.wake(tx, state, h => h.piece === c.piece && (h.notice ?? slot.view.current?.submission) === key);
      await runtime.save(tx, state);
    },

    async continuation(tx: Tx, scope: TrustedScope, assignment: string, key: string) {
      check(trusted(scope));
      const item = await joins.get(tx, assignment, key);
      const state = await heads.get(tx, assignment);
      check(item && state && same(identity(item.scope), identity(scope)));
      const caller = await host.caller(scope, "join", { assignment, key }, tx);
      const revoked = { state: "interrupted" as const, rev: item.join.rev, interrupt: "revoked" as const };
      if (!caller) return revoked;
      check(caller.checkpoint === item.join.checkpoint && caller.tool === item.caller.tool);
      const target = await host.port.resolveRecipient(scope, scope.principal);
      if (!target.resolved || target.generation !== scope.generation || target.recipient !== scope.principal ||
          item.join.interrupt === "revoked") return revoked;
      for (const pos of item.positions) {
        const live = locate(state, pos.id);
        const pinned = await pieces.get(tx, pos.id, pos.rev);
        const basis = pinned && await bases.get(tx, pinned.basisKey);
        if (!live || !pinned || !basis || !same(live.view.current, pinned.view.current) ||
            !same(identity(live.owner), identity(pinned.owner)) || !await rights(host, scope, state, live, "join") ||
            !await rights(host, scope, state, { ...pinned, basis }, "join")) return revoked;
      }
      return item.join;
    },

    async messageDetail(scope: TrustedScope, assignment: string, piece: string, ref: Ref) {
      return reader.withSeat<WorkMessage | undefined>(scope, "details", { assignment, piece, ref }, {}, () => undefined, async seat => {
        const state = await reader.state(seat, scope, "details", assignment);
        const position = state?.slots.find(s => s.id === piece);
        if (!state || !position || !await reader.slot(seat, scope, state, position, "details")) return;
        const link = await messageLinks.read(seat, ref.id);
        const executor = link && await attempts.read(seat, link.submission);
        if (!link || !executor || executor.work.assignment !== assignment || executor.work.piece !== piece ||
          !await reader.slot(seat, scope, state, { ...position, rev: link.pieceRev }, "details")) return;
        const message = await messages.read(seat, ref.id, ref.rev);
        if (!message || !same(detail(scope, "message", message.id, message.rev, message.bodyRef), ref) ||
          !await host.caller(scope, "details", { assignment, piece, message })) return;
        return message;
      });
    },

    async pieceDetail(scope: TrustedScope, assignment: string, ref: Ref) {
      return reader.withSeat<Awaited<ReturnType<typeof evidence.read>>>(scope, "details", { assignment, ref }, {}, () => undefined, async seat => {
        const state = await reader.state(seat, scope, "details", assignment);
        const current = state?.slots.find(s => s.id === ref.id);
        if (!state || !current) return;
        const slot = await reader.slot(seat, scope, state, { ...current, rev: ref.rev }, "details");
        if (!slot || !same(slot.view.detail, ref)) return;
        return await evidence.read(seat, ref);
      });
    },

    async interrupt(tx: Tx, scope: TrustedScope, command: Command, cause: Interruption) {
      check(trusted(scope));
      const state = await heads.get(tx, command.assignment);
      check(state && await host.caller(scope, "effect", { command, cause }, tx));
      const slot = command.piece ? locate(state, command.piece) : undefined;
      check(!command.piece || slot);
      check(command.expectedRev === (slot?.view.rev ?? state.summary.rev), "conflict");
      for (const p of slot ? [slot] : state.slots) {
        check(await rights(host, scope, state, p, "effect"));
        if (cause === "pause" && !terminal(p.view.state) && p.view.state !== "paused") {
          p.beforePause = p.view.state;
          p.view.state = "paused";
          await runtime.emit(tx, state, "paused", p, { interrupt: cause });
        }
      }
      if (cause !== "pause") await runtime.emit(tx, state, "join", slot, { interrupt: cause });
      await runtime.save(tx, state);
    }
  };
}
