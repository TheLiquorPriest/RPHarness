// CONTRACT §§2.2,2.6,5.2,8.2. Pi Durable owns each conversation's AgentDoc and
// rewindable configuration. Actor identity, sampling and the session roster
// share its transaction so Pi AI sees the same choices after a restart.
import { MuxSeatsDocToken, type MuxSeatsDoc } from "pi-multiplex";
import { canonicalizeActorId, seatId } from "../../multiplex/adapter/ids.ts";
import { cancellationScope, drainCancelled, markCancelled } from "./cancellation.ts";
import { clearRunEpochHolds } from "./holds.ts";
import type { Models } from "@earendil-works/pi-ai";
import { AgentDoc, configure, defineDoc, InboxDoc, LiveDoc, type AgentChange, type Conversation,
  type ConversationId, type EntryId, type Harness, type JsonObject, type SubmissionId, type SubmissionRecord, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { withAbortSignal, type Context } from "@earendil-works/chord/context";
import { assertNotHelperAncestorWait, hostWait, waitPriority } from "../rooms/wait-graph.ts";
import type { AbortEpochInput, AbortEpochResult, ActorLimits, ActorSampling, ActorToolsSpec, Effort,
  JoinStandingActorsInput, JoinStandingActorsResult, WakeStandingActorsInput, WakeStandingActorsResult } from "rp-harness/contracts";
import { Actors, ActorState, configureSeat, isActorToolMap } from "./state.ts";
export { Actors, ActorState } from "./state.ts";

const rewind = { version: 1, scope: "conversation", history: "rewindable", fork: "asOf",
  checkpointWhen: () => true } as const;
export const Todo = defineDoc<JsonObject>({
  ...rewind, kind: "rph.todo", initial: () => ({ work: null, items: [] }),
});
export const Workflow = defineDoc<JsonObject>({
  ...rewind, kind: "rph.workflow", initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
});
export type Actor = {
  id: string; name?: string; standing?: boolean; agent?: AgentChange;
  role?: string | null; thinkingLevel?: Effort | null;
  sampling?: ActorSampling | null; limits?: ActorLimits | null; tools?: ActorToolsSpec | null;
};

const CORE_EXT_NAMES = ["rph.context", "rph.retry", "rph.core", "rph.seat.tools", "rph.actor.runtime", "rph.holds", "rph.spend"] as const;

// A branch keeps its own identity for host calls but uses the nearest named
// actor's seat for room and artifact access.
function namedActorId(state: { id: string; parentActorId?: string }) {
  if (state.id && !state.id.startsWith("branch:")) return canonicalizeActorId(state.id);
  if (state.parentActorId && !state.parentActorId.startsWith("branch:")) return canonicalizeActorId(state.parentActorId);
}

export async function resolveEffectiveActorIdInTx(tx: Tx, conversationId: ConversationId): Promise<string | undefined> {
  const state = await tx.doc(ActorState, conversationId);
  const id = namedActorId(state);
  if (id) return id;
  let cur: ConversationId | undefined = (await tx.conversation(conversationId))?.parent?.conversationId;
  const seen = new Set<ConversationId>([conversationId]);
  for (let hop = 0; hop < 32 && cur !== undefined && !seen.has(cur); hop++) {
    seen.add(cur);
    const ancestor = namedActorId(await tx.doc(ActorState, cur));
    if (ancestor) return ancestor;
    cur = (await tx.conversation(cur))?.parent?.conversationId;
  }
  return undefined;
}

export async function resolveEffectiveActorId(
  reader: Pick<Harness, "snapshot"> & { commit?: <T>(fn: (tx: Tx) => Promise<T>, ctx: Context) => Promise<T> },
  conversationId: ConversationId,
  ctx: Context,
): Promise<string | undefined> {
  const state = await reader.snapshot(ActorState, conversationId, ctx);
  if (!state?.id) return undefined;
  const id = namedActorId(state);
  if (id) return id;
  if (typeof reader.commit !== "function") return undefined;
  // Pi passes the task runtime to workflow hooks. It treats a callback's
  // return value as the next task state, so keep the result outside it.
  let inherited: string | undefined;
  await reader.commit(async tx => { inherited = await resolveEffectiveActorIdInTx(tx, conversationId); }, ctx);
  return inherited;
}

async function ensureConversationDocs(tx: Tx, conversationId: ConversationId) {
  // A saved Pi allowlist predating the core would otherwise select Pi's
  // default summary prose. Preserve tool choices while retaining the hooks.
  const agent = await tx.doc(AgentDoc, conversationId);
  if (Array.isArray(agent.extensions)) {
    for (const name of CORE_EXT_NAMES) if (!agent.extensions.includes(name)) agent.extensions.push(name);
  } else if (agent.extensions?.remove?.some(name => (CORE_EXT_NAMES as readonly string[]).includes(name))) {
    agent.extensions.remove = agent.extensions.remove.filter(name => !(CORE_EXT_NAMES as readonly string[]).includes(name));
  }
  await tx.doc(Todo, conversationId);
  await tx.doc(Workflow, conversationId);
}

/**
 * Conversation-safe root binding for both single-session databases and carried-forward
 * multi-conversation legacy seats. Preserves any existing actor identity on `conversationId`
 * (zero `actor_mismatch`) and never overwrites a sibling conversation's `"actor:lead"` slot.
 */
export async function ensureRootActor(tx: Tx, conversationId: ConversationId, actor: Actor, models?: Models): Promise<string> {
  const actors = await tx.doc(Actors);
  const state = await tx.doc(ActorState, conversationId);
  if (state.id) {
    const id = canonicalizeActorId(state.id);
    const listed = actors.byId["actor:" + id];
    const previous = "actor:" + state.id;
    if (state.id !== id && actors.byId[previous]?.conversationId === conversationId) {
      if (listed && listed.conversationId !== conversationId) throw new Error("actor_exists");
      delete actors.byId[previous];
    }
    await registerActor(tx, conversationId, { ...actor, id },
      !listed || listed.conversationId === conversationId, false, models);
    return state.id;
  }
  actor = { ...actor, id: canonicalizeActorId(actor.id) };
  const primaryKey = "actor:" + actor.id;
  const primary = actors.byId[primaryKey];
  if (!primary || primary.conversationId === conversationId) {
    await registerActor(tx, conversationId, actor, true, false, models);
    return actor.id;
  }
  // Another conversation already holds `actor.id` (e.g. `"lead"` on a shared legacy DB).
  // Bind this conversation under a conversation-scoped actor ID without clobbering siblings.
  const scopedId = `${actor.id}:${conversationId}`;
  await registerActor(tx, conversationId, {
    ...actor,
    id: scopedId,
    name: actor.name ?? actor.id,
  }, true, false, models);
  return scopedId;
}

export async function registerActor(tx: Tx, conversationId: ConversationId, actor: Actor, listed = true,
  rebind = false, models?: Models) {
  actor = { ...actor, id: canonicalizeActorId(actor.id) };
  if (!actor.id || actor.id.includes("/") || actor.id.includes("+")) throw new Error("actor_id");
  // Named actors are the room roster. Historical branches and task-owned
  // helpers stay addressable via Pi ancestry and TaskGraph without growing
  // the roster (or rewriting it on each fork).
  const actors = listed ? await tx.doc(Actors) : undefined;
  const key = "actor:" + actor.id;
  const existing = actors?.byId[key];
  if (existing && existing.conversationId !== conversationId && !rebind) throw new Error("actor_exists");
  const state = await tx.doc(ActorState, conversationId);
  if (state.id && canonicalizeActorId(state.id) !== actor.id && !rebind) throw new Error("actor_mismatch");
  state.name = actor.name ?? (state.id ? state.name : actor.id);
  state.id = actor.id;
  state.standing = actor.standing ?? state.standing ?? false;
  if (actor.role === null) delete state.role;
  else if (actor.role !== undefined) state.role = actor.role;
  if (actor.sampling === null) delete state.sampling;
  else if (actor.sampling !== undefined) state.sampling = actor.sampling;
  const hadTurnLimit = state.limits?.maxTurns !== undefined;
  if (actor.limits === null) delete state.limits;
  else if (actor.limits !== undefined) state.limits = actor.limits;

  const replaceTurns = actor.limits === null || actor.limits?.maxTurns !== undefined ||
    (actor.limits !== undefined && hadTurnLimit);
  await configureSeat(models, tx, conversationId, {
    ...actor.agent,
    ...(actor.thinkingLevel !== undefined && { thinkingLevel: actor.thinkingLevel }),
    ...(replaceTurns && { maxTurns: actor.limits?.maxTurns ?? null }),
  }, listed);
  // Pi's configure takes tool registrations, while the host supplies names.
  // Project exclusions onto Pi's enabled set as well as the invocation guard.
  if (actor.tools !== undefined) {
    const agent = await tx.doc(AgentDoc, conversationId);
    if (actor.tools === null) {
      delete state.tools;
      delete agent.tools;
    } else {
      state.tools = actor.tools;
      const tools = actor.tools;
      if (isActorToolMap(tools)) agent.tools = { remove: Object.keys(tools).filter(name => tools[name] === "off") };
      else agent.tools = Array.isArray(tools) ? [...tools] : { remove: [...tools.remove] };
    }
  }
  await ensureConversationDocs(tx, conversationId);
}

export function createActorRegistry(harness: Harness, root: Conversation, models?: Models) {
  async function ensure(actor: Actor, ctx: Context) {
    actor = { ...actor, id: canonicalizeActorId(actor.id) };
    const id = await harness.commit(async tx => {
      const existing = (await tx.doc(Actors)).byId["actor:" + actor.id];
      if (existing) {
        await registerActor(tx, existing.conversationId as ConversationId, actor, true, false, models);
        return existing.conversationId as ConversationId;
      }
      const id = actor.id === "lead" ? root.id : (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
      if (id !== root.id) {
        const model = (await tx.doc(AgentDoc, root.id)).model;
        if (model) await configure(tx, id, { model });
      }
      await registerActor(tx, id, actor, true, false, models);
      return id;
    }, ctx);
    return (await harness.conversation(id, ctx))!;
  }
  async function find(id: string, ctx: Context) {
    const actor = (await harness.snapshot(Actors, ctx))?.byId["actor:" + canonicalizeActorId(id)];
    return actor && harness.conversation(actor.conversationId as ConversationId, ctx);
  }
  async function ensureRoot(actor: Actor, ctx: Context) {
    return harness.commit(tx => ensureRootActor(tx, root.id, actor, models), ctx);
  }
  return { ensure, ensureRoot, find,
    async standing(tx: Tx, actorId: string) {
      actorId = canonicalizeActorId(actorId);
      const actor = (await tx.doc(Actors)).byId["actor:" + actorId];
      if (!actor) throw new Error("actor_missing");
      const id = actor.conversationId as ConversationId;
      const state = await tx.doc(ActorState, id);
      if (state.id !== actorId || !state.standing) throw new Error("actor_not_standing");
      return id;
    },
    async stretch(actorId: string, ctx: Context) {
      actorId = canonicalizeActorId(actorId);
      const actor = await find(actorId, ctx);
      if (!actor) throw new Error("actor_missing");
      return actor.commit(async tx => {
        const state = await tx.doc(ActorState, actor.id);
        if (!state.standing) throw new Error("actor_not_standing");
        return tx.appendEntry(actor.id, { kind: "rph.stretch", data: { actorId, stretch: ++state.stretch } });
      }, ctx);
    },
    async fork(parent: Conversation, at: EntryId, ctx: Context, actor?: Actor, rebind = false) {
      // Pi has already staged the fork by init, so only document reads are
      // legal there. Walk older branches without a cached parent beforehand.
      const state = actor ? undefined : await harness.snapshot(ActorState, parent.id, ctx);
      const needsWalk = !actor && (!state || !namedActorId(state));
      const ancestor = needsWalk ? await harness.commit(tx => resolveEffectiveActorIdInTx(tx, parent.id), ctx) : undefined;
      return parent.fork(at, {
        ownership: { kind: "ownerless" },
        async init(tx, id) {
          if (actor) return registerActor(tx, id, actor, true, rebind, models);
          const inheritedActorId = needsWalk ? ancestor : await resolveEffectiveActorIdInTx(tx, parent.id);
          await registerActor(tx, id, { id: "branch:" + id }, false, rebind, models);
          if (inheritedActorId) (await tx.doc(ActorState, id)).parentActorId = inheritedActorId;
        },
      }, ctx);
    },
  };
}
export type ActorRegistry = ReturnType<typeof createActorRegistry>;

type Epoch = {
  tasks: number[];
  submissions: { conversationId: number; submissionId: number }[];
  silentAborted?: boolean;
  updatedAt: number;
};
export const RunEpochRegistry = defineDoc<{ epochs: Record<string, Epoch> }>({
  kind: "rph.run-epochs", version: 1, scope: "session", initial: () => ({ epochs: {} }), checkpointWhen: () => true,
});
// Look up dispatch ancestry by active input, without scanning historical epochs.
const InputEpochs = defineDoc<{ byInput: Record<string, string> }>({
  kind: "rph.input-epochs", version: 1, scope: "conversation", history: "latest", fork: "initial",
  initial: () => ({ byInput: {} }), checkpointWhen: () => true,
});

async function epochFor(tx: Tx, id: string, abort = false) {
  if (!id || Object.hasOwn(Object.prototype, id)) throw new Error("invalid_run_epoch");
  const { epochs } = await tx.doc(RunEpochRegistry);
  if (!epochs[id]) epochs[id] = { tasks: [], submissions: [], updatedAt: Date.now() };
  const epoch = epochs[id];
  if (!abort && epoch.silentAborted !== undefined) throw new Error("epoch_aborted");
  epoch.updatedAt = Date.now();
  return epoch;
}
export async function recordRunEpochTask(tx: Tx, runEpochId: string, taskId: number) {
  const epoch = await epochFor(tx, runEpochId);
  if (!epoch.tasks.includes(taskId)) epoch.tasks.push(taskId);
}

export async function recordRunEpochSubmission(tx: Tx, runEpochId: string, conversationId: number, submissionId: number) {
  const conv = conversationId as ConversationId;
  const epoch = await epochFor(tx, runEpochId);
  const { byInput } = await tx.doc(InputEpochs, conv);
  if (byInput[submissionId] && byInput[submissionId] !== runEpochId) throw new Error("submission_epoch_mismatch");
  const run = (await tx.doc(LiveDoc, conv)).run;
  const pending = new Set<number>([...run?.inputs ?? [], ...(await tx.doc(InboxDoc, conv)).items.map(i => i.id)]);
  for (const key of Object.keys(byInput)) if (!pending.has(Number(key))) delete byInput[key];
  if (pending.has(submissionId)) byInput[submissionId] = runEpochId;
  if (!epoch.submissions.some(s => s.submissionId === submissionId)) epoch.submissions.push({ conversationId, submissionId });
  if (run?.inputs.includes(submissionId as SubmissionId)) await recordRunEpochTask(tx, runEpochId, run.taskId);
}

export async function activeRunEpoch(tx: Tx, conversationId: ConversationId) {
  const run = (await tx.doc(LiveDoc, conversationId)).run;
  if (!run) return;
  const { byInput } = await tx.doc(InputEpochs, conversationId);
  for (const id of run.inputs) if (byInput[id]) return byInput[id];
}

export async function wakeStandingActors(harness: Harness, actors: ActorRegistry, input: WakeStandingActorsInput,
  ctx: Context): Promise<WakeStandingActorsResult> {
  const { runEpochId } = input;
  // Pi permits one admission per Tx. Check the live binding again inside
  // each admission so an intervening fork cannot receive a stale delivery.
  const woken = await Promise.all(input.targets.map(async ({ actorId, text, purpose, sliceTag, requestId }) => {
    actorId = canonicalizeActorId(actorId);
    for (;;) {
      ctx.abortSignal?.throwIfAborted();
      const conversation = await actors.find(actorId, ctx);
      if (!conversation) throw new Error("actor_missing");
      const receipt = await harness.commit(async tx => {
        const conversationId = await actors.standing(tx, actorId);
        if (conversation.id !== conversationId) return;
        const data = { actorId, ...(runEpochId !== undefined && { runEpochId }),
          ...(purpose !== undefined && { purpose }), ...(sliceTag !== undefined && { sliceTag }) };
        const submissionId = await conversation.admit(tx, { type: "input", content: text, requestId,
          whenBusy: "followUp", entry: { kind: "rph.actor.wake", data } });
        if (runEpochId !== undefined) await recordRunEpochSubmission(tx, runEpochId, conversationId, submissionId);
        return { actorId, conversationId, submissionId, ...(requestId !== undefined && { requestId }) };
      }, ctx);
      if (receipt) return receipt;
    }
  }));
  return { woken };
}

type Joined = JoinStandingActorsResult["settled"][number];
const faultReasons = new Set(["faulted", "orphaned", "model_error", "no_model", "restart_limit"]);

async function ownsSubmission(tx: Tx, actorId: string, current: ConversationId, original: ConversationId) {
  const seen = new Set<ConversationId>();
  while (current !== original) {
    if (seen.has(current)) return false;
    seen.add(current);
    const parent = (await tx.conversation(current))?.parent;
    if (!parent || (await tx.doc(ActorState, parent.conversationId)).id !== actorId) return false;
    current = parent.conversationId;
  }
  return true;
}

function joined(actorId: string, conversationId: ConversationId, record?: SubmissionRecord, faulted = false): Joined {
  const status = faulted || (record?.reason && faultReasons.has(record.reason)) ? "faulted"
    : !record || record.status === "done" ? "done" : record.reason === "aborted" ? "aborted" : "unanswered";
  return { actorId, conversationId, status, ...(record && { submissionId: record.id }),
    ...(record?.answer && { answer: record.answer }) };
}

export async function joinStandingActors(harness: Harness, actors: ActorRegistry, input: JoinStandingActorsInput,
  ctx: Context, options: { waiterNodeId?: string; waiterConversationId?: ConversationId } = {}): Promise<JoinStandingActorsResult> {
  const submissionIds = new Map(Object.entries(input.submissionIds ?? {}).map(([id, value]) => [canonicalizeActorId(id), value]));
  const settled: Joined[] = [];
  const pending = new Map<string, { conversationId: ConversationId; submissionId: SubmissionId }>();
  const deadline = input.timeoutMs === undefined ? undefined : Date.now() + input.timeoutMs;
  const waiter = options.waiterConversationId;
  const fault = Promise.withResolvers<"faulted">();
  function finish(item: Joined) {
    if (!pending.delete(item.actorId)) return;
    settled.push(item);
    if (item.status === "faulted") fault.resolve("faulted");
  }
  // Observe the same roster commit that emits SeatFaultSignal. Host calls do
  // not own a Pi sleep key and a failed driver may never settle its input.
  const observer = harness.observeCommits({
    advance({ changes }) {
      if (!pending.size) return;
      for (const change of changes) {
        if (change.type !== "document" || change.kind !== "change" ||
            change.record.kind !== MuxSeatsDocToken.definition.kind) continue;
        const { seats } = change.value as MuxSeatsDoc;
        for (const [actorId, target] of pending) {
          if (seats[seatId(actorId)]?.status === "faulted") finish({ actorId, ...target, status: "faulted" });
        }
      }
    },
    end() { pending.clear(); },
  });
  const ready = () => !pending.size || settled.some(s => s.status === "faulted") ||
    (input.mode === "any" && settled.length > 0);
  try {
    const result = await hostWait(harness, ctx, async (tx, signalKey) => {
      const state = waiter && await tx.doc(ActorState, waiter);
      const waiterNodeId = options.waiterNodeId ?? (!waiter ? "host:" + signalKey
        : state?.id ? "actor:" + state.id : "task:" + signalKey);
      const { seats } = await tx.doc(MuxSeatsDocToken, "roster", { seats: {}, waitSeq: 0 });
      const targets: ConversationId[] = [];
      for (const actorId of new Set(input.actorIds.map(canonicalizeActorId))) {
        const conversationId = await actors.standing(tx, actorId);
        targets.push(conversationId);
        const submissionId = (submissionIds.get(actorId) ?? (await tx.doc(LiveDoc, conversationId)).run?.inputs.at(-1)
          ?? (await tx.doc(InboxDoc, conversationId)).items.at(-1)?.id) as SubmissionId | undefined;
        const record = submissionId !== undefined ? await tx.submission(submissionId) : undefined;
        if (submissionId !== undefined && (!record || !await ownsSubmission(tx, actorId, conversationId, record.conversationId)))
          throw new Error("submission_mismatch");
        const faulted = seats[seatId(actorId)]?.status === "faulted";
        if (!faulted && record && (record.status === "placed" || record.status === "queued"))
          pending.set(actorId, { conversationId, submissionId: record.id });
        else settled.push(joined(actorId, conversationId, record, faulted));
      }
      if (waiter) await assertNotHelperAncestorWait(tx, waiter, targets);
      return { waiterNodeId, signalKey, kind: "actor_join", priority: waiter ? waitPriority(waiter, !!state?.standing) : 100,
        targetNodeIds: ready() ? [] : [...pending.keys()].map(id => "actor:" + id), createdAt: Date.now() };
    }, async (cycle, release) => {
      if (ready()) return "settled" as const;
      const stop = new AbortController();
      const waitCtx = withAbortSignal(ctx.abortSignal ? AbortSignal.any([ctx.abortSignal, stop.signal]) : stop.signal, ctx);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const waits = [...pending].map(async ([actorId, { conversationId, submissionId }]) => {
          const submission = await harness.submission(submissionId, waitCtx);
          if (!submission) throw new Error("submission_missing");
          const record = await submission.wait(waitCtx);
          if (!stop.signal.aborted) {
            finish(joined(actorId, conversationId, record));
            if (!ready()) await release("actor:" + actorId);
          }
          return "settled" as const;
        });
        const complete = input.mode === "any" ? Promise.race(waits) : Promise.all(waits).then(() => "settled" as const);
        const timeout = new Promise<"timed_out">(resolve => {
          if (deadline !== undefined) timer = setTimeout(() => resolve("timed_out"), Math.max(0, deadline - Date.now()));
        });
        return await Promise.race([cycle, fault.promise, complete, timeout]);
      } finally {
        clearTimeout(timer);
        stop.abort();
        pending.clear();
      }
    });
    if (typeof result !== "string") return { status: "cycle_detected", cyclePath: result.cyclePath,
      brokenEdge: result.brokenEdge, settled };
    return { status: result === "settled" && settled.some(s => s.status === "faulted") ? "faulted" : result, settled };
  } finally { observer.detach(); }
}

export async function abortRunEpoch(harness: Harness, input: AbortEpochInput, ctx: Context): Promise<AbortEpochResult> {
  const { runEpochId } = input;
  const { tasks, submissionsAborted } = await harness.commit(async tx => {
    const epoch = await epochFor(tx, runEpochId, true);
    epoch.silentAborted = input.silent !== false;
    const ids = new Set(epoch.tasks);
    const queued: { conv: ConversationId; id: SubmissionId }[] = [];
    // Pi hands a live run from generation to generation. Follow the exact
    // placed inputs, never abort a newer run just because it uses that seat.
    for (const { conversationId, submissionId } of epoch.submissions) {
      const conv = conversationId as ConversationId, id = submissionId as SubmissionId;
      const record = await tx.submission(id);
      if (!record || record.conversationId !== conv) throw new Error("submission_mismatch");
      if (record.status === "queued") queued.push({ conv, id });
      if (record.status === "placed") {
        const run = (await tx.doc(LiveDoc, conv)).run;
        if (run?.inputs.includes(id)) ids.add(run.taskId);
      }
    }
    const tasks = await cancellationScope(tx, { roots: ids, runEpochId });
    // Resuming held tasks reads their signal targets before settlement writes.
    await clearRunEpochHolds(tx, runEpochId);
    await markCancelled(tx, tasks, "epoch_aborted");
    // Withdraw while holding the same commit as the epoch fence so no
    // boundary can place a queued input between selection and cancellation.
    for (const { conv, id } of queued) {
      const { items } = await tx.doc(InboxDoc, conv);
      const index = items.findIndex(item => item.id === id);
      if (index < 0) throw new Error("submission_queue_mismatch");
      items.splice(index, 1);
      tx.settleSubmission(id, { status: "unanswered", reason: "aborted" });
    }
    return { tasks: tasks.map(task => task.id), submissionsAborted: queued.length };
  }, ctx);
  await drainCancelled(harness, tasks);
  return { ok: true, runEpochId, tasksAborted: tasks.length, submissionsAborted };
}
