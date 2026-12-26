// CONTRACT §§2.6,8.4. Pi Durable owns task sleep, cancellation and signals.
// The session supplies the scopes that Pi's conversation queue cannot express.
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { defineDoc, defineExtension, defineSignal, defineTask, GenerationTask, hook, InboxDoc, LiveDoc, SubmissionSettled,
  type ContextView, type ConversationId, type Harness, type SubmissionId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { int, obj, str } from "@earendil-works/pi-schema";
import type { ActorSummary, HoldsDoc, HoldScopeKind, HostActorHeldEvent, ScopedHoldInput,
  ScopedHoldRecord, ScopedHoldResult } from "rp-harness/contracts";
import { seatId } from "../../multiplex/adapter/index.ts";
import { notifyQuiescence, Rooms } from "../rooms/engine.ts";
import { activeRunEpoch, recordRunEpochSubmission, RunEpochRegistry } from "./registry.ts";
import { Actors, ActorState, actorSummary, restoreSeatDefault } from "./state.ts";

export const Holds = defineDoc<HoldsDoc>({
  kind: "rph.holds", version: 1, scope: "session",
  initial: () => ({ runEpochId: "", roomHolds: {}, actorHolds: {}, revision: 0 }), checkpointWhen: () => true,
});
export const HoldResumeSignal = defineSignal({
  name: "rph.hold.resume", version: 1, schema: obj({ scope: str(), revision: int() }),
});

export function computeExecutionRev(targetKey: string, conversationId: number,
  activeSubmissionId: number | string, configGen: number): string {
  return `${targetKey}:${conversationId}:${activeSubmissionId}:${configGen}`;
}

export async function actorExecution(tx: Tx, actorId: string, id: ConversationId) {
  const state = await tx.doc(ActorState, id);
  const live = await tx.doc(LiveDoc, id);
  const configGeneration = state.configGeneration ?? 0;
  const executionRev = computeExecutionRev("actor:" + actorId, id, live.run?.inputs[0] ?? 0, configGeneration);
  return { executionRev, configGeneration, running: !!live.run, first: live.run?.inputs[0] };
}

export async function bindRunEpoch(tx: Tx, conversationId: ConversationId, submissionId: SubmissionId, runEpochId: string) {
  return recordRunEpochSubmission(tx, runEpochId, conversationId, submissionId);
}

export async function currentRunEpoch(tx: Tx, conversationId: ConversationId) {
  return activeRunEpoch(tx, conversationId);
}

export async function releaseSubmissionEpoch(tx: Tx, ...submissionIds: SubmissionId[]) {
  return releaseEndedHolds(tx, new Set(submissionIds));
}

// Only epochs with a hold can need a wake. Pi has already emptied run.inputs
// in afterRun. On withdrawal the exact inputs settle later in this same Tx.
async function releaseEndedHolds(tx: Tx, settling: ReadonlySet<number>, answered?: ConversationId) {
  const doc = await tx.doc(Holds);
  const scoped = new Set([doc.sessionHold, ...Object.values(doc.actorHolds), ...Object.values(doc.roomHolds)]
    .flatMap(hold => hold?.runEpochId ? [hold.runEpochId] : []));
  if (!scoped.size) return;
  const { epochs } = await tx.doc(RunEpochRegistry);
  const ended = new Set<string>();
  for (const id of scoped) {
    const inputs = epochs[id]?.submissions;
    if (!inputs?.some(s => settling.has(s.submissionId) || s.conversationId === answered)) continue;
    const records = await Promise.all(inputs.filter(s => !settling.has(s.submissionId))
      .map(s => tx.submission(s.submissionId as SubmissionId)));
    if (!records.some(s => s?.status === "queued" || s?.status === "placed")) ended.add(id);
  }
  if (ended.size) await clearEpochs(tx, ended);
}

// Pi skips afterRun on cancellation and failure. Only process the terminal
// admissions in this publication, including any queued inputs cancelled with it.
const observing = new WeakSet<Harness>();
export function observeFailedRuns(harness: Harness) {
  if (observing.has(harness)) return;
  observing.add(harness);
  let closed = false;
  const observation = harness.observeCommits({
    advance({ changes }) {
      const failed: SubmissionId[] = [];
      const seats = new Set<ConversationId>();
      for (const change of changes) {
        if (change.type !== "submission" || change.value.status !== "unanswered") continue;
        const { id, conversationId, type, entry } = change.value;
        failed.push(id);
        if (type === "continue" || (type === "input" && entry !== undefined)) seats.add(conversationId);
      }
      if (!failed.length) return;
      queueMicrotask(() => {
        if (closed) return;
        void harness.commit(async tx => {
          const ids = new Set<number>(failed);
          await Promise.all([...seats].map(id => restoreSeatDefault(tx, id, ids)));
          await releaseSubmissionEpoch(tx, ...failed);
        }, BACKGROUND_CONTEXT).catch(error => {
          if (!closed) console.error("failed_run_cleanup", error instanceof Error ? error.name : "unknown");
        });
      });
    },
    end() { closed = true; },
  });
  harness.subscribeClose(() => { closed = true; observation.detach(); });
}

type Held = { held: boolean; scope?: HoldScopeKind; actorId?: string; runEpochId?: string };
export async function isActorHeldInTx(tx: Tx, conversationId: ConversationId, incomingEpoch?: string): Promise<Held> {
  const { id: actorId, standingPaused } = await tx.doc(ActorState, conversationId);
  const holds = await tx.doc(Holds);
  const epoch = incomingEpoch ?? await currentRunEpoch(tx, conversationId);
  const active = (record: ScopedHoldRecord | undefined) =>
    record && (!epoch || !record.runEpochId || epoch === record.runEpochId);
  if (active(holds.sessionHold)) return { held: true, scope: "session", actorId, runEpochId: holds.sessionHold?.runEpochId };
  if (Object.hasOwn(holds.actorHolds, actorId) && active(holds.actorHolds[actorId]))
    return { held: true, scope: "actor", actorId, runEpochId: holds.actorHolds[actorId].runEpochId };
  if (standingPaused) return { held: true, scope: "standing_actor", actorId };
  const rooms = Object.keys(holds.roomHolds);
  if (rooms.length) {
    const { byId } = await tx.doc(Rooms);
    const member = seatId(actorId);
    const room = rooms.find(id => active(holds.roomHolds[id]) && byId["room:" + id]?.members.includes(member));
    if (room) return { held: true, scope: "room", actorId, runEpochId: holds.roomHolds[room].runEpochId };
  }
  return { held: false, actorId };
}

// Pi entries are immutable. A hold can arrive between placement and Pi's
// beforeRequest hook. Fence that exact input and refresh its context if an
// edit landed after Pi captured the request cutoff.
export const Admission = defineDoc<{ claimed?: SubmissionId; refresh?: TaskId; stopping?: TaskId }>({
  kind: "rph.admission", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({}), checkpointWhen: () => true,
});

// A GenerationTask hook may await a child but cannot return a ToolPark.
// The child checks all scopes and registers its key in the same commit as
// its sleep. A concurrent resume either sees that key or precedes the check.
type Wait = { taskId: TaskId; conversationId: ConversationId; key: string; runEpochId?: string };
export const Parked = defineDoc<{ byTask: Record<string, Wait> }>({
  kind: "rph.hold.waiters", version: 1, scope: "session", initial: () => ({ byTask: {} }), checkpointWhen: () => true,
});
const HoldWait = defineTask<{ admit?: true; runEpochId?: string }, { phase: "gate"; sequence: number }, null>({
  name: "rph.hold.wait", version: 1, initial: () => ({ phase: "gate", sequence: 0 }),
  phases: {
    async gate({ input, state }, runtime, ctx) {
      const { taskId, conversationId } = runtime;
      const conversation = input.admit && await runtime.conversation(conversationId, ctx);
      if (input.admit && !conversation) throw new Error("conversation_missing");
      const settled = conversation && await runtime.readSignal(SubmissionSettled, "queued", ctx);
      await runtime.commit(async tx => {
        const { byTask } = await tx.doc(Parked);
        delete byTask[taskId];
        // A withdrawal, abort or another admission may already have consumed
        // this item. Never manufacture a continue on an answered transcript.
        if (conversation && (settled || (await tx.doc(LiveDoc, conversationId)).run ||
            !(await tx.doc(InboxDoc, conversationId)).items.some(item => item.mode !== "write"))) {
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }
        if (!(await isActorHeldInTx(tx, conversationId, input.runEpochId)).held) {
          if (conversation) await conversation.admit(tx, { type: "continue" });
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }
        const sequence = state.checkpoint.sequence + 1;
        const key = `hold-${taskId}-${sequence}`;
        byTask[taskId] = { taskId, conversationId, key, ...(input.runEpochId && { runEpochId: input.runEpochId }) };
        const signals = [HoldResumeSignal.key(key), ...(conversation ? [SubmissionSettled.key("queued")] : [])];
        return { status: "sleeping", signals, checkpoint: { phase: "gate", sequence } };
      }, ctx);
    },
  },
  async abort(_, runtime, ctx) {
    await runtime.commit(async tx => {
      delete (await tx.doc(Parked)).byTask[runtime.taskId];
      return { status: "terminal", outcome: { status: "aborted" } };
    }, ctx);
  },
});

// An idle Pi input would immediately append a user entry. Keep the original
// submission in Pi's inbox instead and let a durable waiter run its normal
// admission boundary on resume. Settlement wakes the waiter on withdrawal.
export async function waitForAdmission(tx: Tx, conversationId: ConversationId, runEpochId?: string) {
  const taskId = await tx.createTask(HoldWait, { admit: true, ...(runEpochId && { runEpochId }) },
    { ownership: { kind: "conversation" }, conversationId });
  return { taskId, key: "queued" };
}

async function wakeEligible(tx: Tx, scope: HoldScopeKind, revision: number) {
  const { byTask } = await tx.doc(Parked);
  const waits = Object.values(byTask);
  const states = await Promise.all(waits.map(wait => isActorHeldInTx(tx, wait.conversationId, wait.runEpochId)));
  const ready = waits.filter((_, i) => !states[i].held);
  // Start every task read before the first signal stages a table write.
  const results = await Promise.all(ready.map(({ taskId, key }) =>
    tx.signal(taskId, HoldResumeSignal, key, { scope, revision })));
  for (const [i, result] of results.entries()) {
    if (result === "invalid") throw new Error("invalid_hold_signal");
    delete byTask[ready[i].taskId];
  }
}

function remainingEpoch(doc: HoldsDoc) {
  return doc.sessionHold?.runEpochId ?? Object.values(doc.actorHolds)[0]?.runEpochId ??
    Object.values(doc.roomHolds)[0]?.runEpochId ?? "";
}

export async function clearRunEpochHolds(tx: Tx, runEpochId?: string): Promise<boolean> {
  return clearEpochs(tx, runEpochId === undefined ? undefined : new Set([runEpochId]));
}

async function clearEpochs(tx: Tx, epochs?: Set<string>) {
  const doc = await tx.doc(Holds);
  const matches = (value: { runEpochId?: string }) => !epochs || epochs.has(value.runEpochId ?? "");
  let changed = false;
  if (doc.sessionHold && matches(doc.sessionHold)) {
    delete doc.sessionHold;
    changed = true;
  }
  for (const group of [doc.roomHolds, doc.actorHolds]) {
    for (const [key, record] of Object.entries(group)) {
      if (matches(record)) {
        delete group[key];
        changed = true;
      }
    }
  }
  if (changed) {
    doc.runEpochId = remainingEpoch(doc);
    await wakeEligible(tx, "session", ++doc.revision);
  }
  return changed;
}

type HoldHooks = {
  sessionId: string;
  onActorHeld?: (event: HostActorHeldEvent, ctx: Context) => Promise<void>;
};
export async function applyScopedHold(harness: Harness, input: ScopedHoldInput, ctx: Context,
  hooks?: HoldHooks): Promise<ScopedHoldResult> {
  const { scope, action, targetId, runEpochId, reason, expectedExecutionRev } = input;
  const engage = action === "hold";
  const { result, affected } = await harness.commit(async tx => {
    const doc = await tx.doc(Holds);
    const actors = (await tx.doc(Actors)).byId;
    const target = targetId ?? "";
    const seat = scope === "actor" || scope === "standing_actor";
    const actor = seat && actors["actor:" + target];
    const room = scope === "room" ? (await tx.doc(Rooms)).byId["room:" + target] : undefined;
    const roster = Object.values(actors);
    const members = new Set(room?.members);
    const targets: ActorSummary[] = actor ? [actor] : scope === "session" ? roster :
      roster.filter(item => members.has(seatId(item.id)));
    // A group has no single conversation. Bind its revision to the current
    // executions of its members, independent of hold order and unrelated seats.
    const executions = await Promise.all(targets.map(async item => {
      const id = item.conversationId as ConversationId;
      const execution = await actorExecution(tx, item.id, id);
      const epoch = execution.running ? await currentRunEpoch(tx, id) : undefined;
      return { ...execution, id, actorId: item.id, epoch };
    }));
    const currentExecutionRev = actor ? executions[0].executionRev : computeExecutionRev(
      room ? "room:" + target : scope, 0,
      createHash("sha256").update(JSON.stringify(executions.map(item => item.executionRev).sort())).digest("hex"), 0);
    const affected = executions.filter(item => scope === "standing_actor" || !item.epoch || item.epoch === runEpochId);
    function outcome(code?: ScopedHoldResult["code"]) {
      const result: ScopedHoldResult = { ok: !code, ...(code && { code }), currentExecutionRev,
        activeHolds: { sessionHeld: !!doc.sessionHold, roomHeldIds: Object.keys(doc.roomHolds),
          actorHeldIds: Object.keys(doc.actorHolds),
          standingPausedActorIds: Object.values(actors).filter(a => a.standingPaused).map(a => a.id) } };
      return { result, affected: !code && engage ? affected.map(a => a.actorId) : [] };
    }
    if ((seat && !actor) || (scope === "room" && !room)) return outcome("not_found");
    if (expectedExecutionRev !== undefined && expectedExecutionRev !== currentExecutionRev)
      return outcome("target_changed");
    if (scope === "standing_actor" && actor) {
      const id = actor.conversationId as ConversationId;
      const state = await tx.doc(ActorState, id);
      if (state.id !== actor.id) return outcome("target_changed");
      state.standingPaused = engage;
      actors["actor:" + actor.id] = actorSummary(state, id);
    } else {
      const group = scope === "actor" ? doc.actorHolds : doc.roomHolds;
      const prior = scope === "session" ? doc.sessionHold : Object.hasOwn(group, target) ? group[target] : undefined;
      if ((prior && runEpochId !== undefined && prior.runEpochId !== runEpochId) || (engage && actor && !affected.length))
        return outcome("target_changed");
      if (engage) {
        if (!runEpochId) return outcome("not_found");
        const record = { scope, runEpochId, heldAt: Date.now(), ...(scope !== "session" && { targetId: target }),
          ...(reason !== undefined && { reason }) };
        if (scope === "session") doc.sessionHold = record;
        else group[target] = record;
        doc.runEpochId = runEpochId;
        await Promise.all(affected.map(({ first, id, epoch }) =>
          first !== undefined && !epoch ? bindRunEpoch(tx, id, first, runEpochId) : undefined));
      } else if (prior) {
        if (scope === "session") delete doc.sessionHold;
        else delete group[target];
        doc.runEpochId = remainingEpoch(doc);
      }
      if (engage || prior) doc.revision++;
    }
    if (engage) await notifyQuiescence(tx);
    else await wakeEligible(tx, scope, doc.revision);
    return outcome();
  }, ctx);
  const held = hooks?.onActorHeld;
  if (held && hooks) {
    const results = await Promise.allSettled(affected.map(async actorId =>
      held({ sessionId: hooks.sessionId, actorId, scope }, ctx)));
    for (const item of results) if (item.status === "rejected") {
      console.warn("actor_hold_notification_failed", { scope, error: item.reason instanceof Error ? item.reason.name : "unknown" });
    }
  }
  return result;
}

// Pi reports exceptions from request hooks and continues unless the invocation
// was aborted. An abort joins that invocation, so await its signal, not the join.
export async function stopGeneration(harness: Harness, taskId: TaskId, ctx: Context) {
  const signal = ctx.abortSignal;
  signal?.throwIfAborted();
  const stopped = Promise.withResolvers<void>();
  const onAbort = () => stopped.resolve();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([harness.abortTask(taskId, BACKGROUND_CONTEXT), stopped.promise]);
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function runGenerationGate(harness: Harness, taskId: TaskId, ctx: Context, gate: () => Promise<void>) {
  try {
    await gate();
  } catch (error) {
    ctx.abortSignal?.throwIfAborted();
    console.error("generation_gate_failed", error instanceof Error ? error.name : "unknown");
    await stopGeneration(harness, taskId, ctx);
    throw error;
  }
}

export function createHoldGateExtension(getHarness: () => Harness) {
  return defineExtension({ name: "rph.holds", tasks: [HoldWait], hooks: [hook(GenerationTask, {
    async beforeRequest(_, api, ctx) {
      const harness = getHarness();
      observeFailedRuns(harness);
      let refreshed: ContextView | undefined;
      await runGenerationGate(harness, api.taskId, ctx, async () => {
        for (;;) {
          const wait = await harness.commit(async tx => {
            const { run } = await tx.doc(LiveDoc, api.conversationId);
            const admission = await tx.doc(Admission, api.conversationId);
            if (run?.taskId !== api.taskId || admission.stopping === api.taskId) return "stop";
            if (!(await isActorHeldInTx(tx, api.conversationId)).held) {
              if (run.inputs.length) admission.claimed = run.inputs[0];
              const refresh = admission.refresh === api.taskId;
              delete admission.refresh;
              delete admission.stopping;
              return refresh ? "refresh" : "ready";
            }
            return tx.createTask(HoldWait, {}, { ownership: { kind: "task", taskId: api.taskId }, abandonOnRestart: true });
          }, ctx);
          if (wait === "ready") return;
          if (wait === "stop") return stopGeneration(harness, api.taskId, ctx);
          if (wait === "refresh") {
            const conversation = await harness.conversation(api.conversationId, ctx);
            if (!conversation) throw new Error("conversation_missing");
            refreshed = await conversation.context(ctx);
            return;
          }
          const terminal = await harness.waitForTask(wait, ctx);
          ctx.abortSignal?.throwIfAborted();
          if (terminal.state.outcome.status !== "completed") {
            await stopGeneration(harness, api.taskId, ctx);
            return;
          }
        }
      });
      if (refreshed) return { messages: refreshed.messages };
    },
    async afterRun(_, api, ctx) {
      // Pi has settled this run's inputs before afterRun and emptied live.run.inputs.
      // Keep a shared epoch while any of its other admissions are still live.
      await getHarness().commit(async tx => {
        await restoreSeatDefault(tx, api.conversationId);
        await releaseEndedHolds(tx, new Set(), api.conversationId);
      }, ctx);
      return undefined;
    },
  })] });
}
