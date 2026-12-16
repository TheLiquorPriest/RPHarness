// §5.1. A job's Pi task owns its first conversation even while queued.
// The existing Jobs reducer publishes its transition through the ordered
// job writer. Only that exact stored transition can confirm a pending press.
import type { TaskId, Tx } from "@earendil-works/pi-durable";
import type {
  AgentRef, AuthorityLease, Environment, JobsApi, JobState, JobTarget, JobView, LiveCommand, OwnerCandidate, RunScope, TrustedScope,
} from "../contract";
import { JOBS, type SeatedJob } from "../durable/jobs";
import type { Seat } from "../durable/seat";
import { named, same, withAuthority } from "../harness/authority";
import type { EvidenceProducer } from "../harness/stock-evidence";
import type { Seats, SeatSettings } from "../durable/seats";
import { digest } from "../harness/controls/identity";
import type { Action, ControlPorts } from "../harness/controls/ports";

type Command = Extract<LiveCommand, { kind: "answerJob" | "cancelJob" }>;
export type JobPin = {
  current(): boolean;
  seat: Seat;
  task: number;
  conversation: number;
  generation: string;
  custody: string;
  evidence: string;
  failureRev?: string;
};
export type JobLookup = (id: string) => {
  pin: JobPin;
  view: JobView;
  current(): boolean;
  apply(command: Command, event: string): Promise<void>;
} | undefined;

export function custody(lease: AuthorityLease) {
  const { scope, store, root, actor, checkpoint, origin, basis } = lease;
  const { intent: _, ...producer } = scope as typeof scope & { intent?: unknown };
  return digest([producer, store, root, actor, checkpoint, origin, basis]);
}

export function lifetime(env: Environment, scope: TrustedScope, id: string) {
  const live = env.owner?.live;
  const selector = { kind: "job" as const, id, generation: scope.generation };
  const pins = [selector, undefined].map(key => ({ key, ...live?.activation(scope, key) }));
  return () => !!live && env.owner?.live === live && pins.every(({ key, signal, lifetime }) => {
    const now = live.activation(scope, key);
    return !!signal && !signal.aborted && named(lifetime) && now?.signal === signal && now.lifetime === lifetime;
  });
}

/** The queued target is issued from the original producer, before the
 * first runner starts. A job id or a stored view alone cannot enroll it. */
export async function jobPin(env: Environment, producer: EvidenceProducer, seats: Seats, settings: SeatSettings,
  seated: SeatedJob, scope: RunScope, agent: AgentRef, id: string,
  matches?: (lease: AuthorityLease) => boolean): Promise<JobPin | undefined> {
  const { seat, loop } = seated;
  const conversation = loop.conversation;
  if (!env.owner?.live || !conversation || !seated.kept || !producer.capture) return;
  const caller = { role: "job" as const, run: id, session: scope.session, scope, agent, conversation };
  return producer.capture()(() => producer.enter(caller, { kind: "reader" }, (actual, target, owner) =>
    withAuthority(env, actual, { kind: "evidence", action: "record", target }, async binding => {
      const { lease, current } = binding;
      const { origin } = lease;
      if ((matches && !matches(lease)) || !owner || producer.custody?.(lease) !== owner || !same(lease.agent, agent) || lease.run !== id ||
        actual.user !== scope.user || actual.chat !== scope.chat || actual.session !== scope.session ||
        actual.turn !== scope.turn || "root" in origin || origin.job !== id ||
        origin.conversation !== String(conversation)) return;
      const active = lifetime(env, structuredClone(actual), id);
      if (!active()) return;
      const held = await binding.hold(seats, settings);
      if (held.seat !== seat || !current() || !active()) return;
      const entry = await seat.harness.snapshot(JOBS, id, seat.own);
      if (entry?.conversation !== conversation || entry.task !== seated.task || !current() || !active() ||
        (matches && !matches(lease))) return;
      return { current: active, seat, task: entry.task, conversation, generation: actual.generation,
        custody: custody(lease), evidence: digest(lease.use) };
    })));
}

export async function jobTask(tx: Tx, pin: Pick<JobPin, "task" | "conversation">, id: string) {
  const job = await tx.doc(JOBS, id, { task: 0, conversation: 0 });
  if (job.task !== pin.task || job.conversation !== pin.conversation) return false;
  const task = await tx.task(job.task as TaskId);
  return !!task && task.kind === "rph.job" && same(task.input, { job: id }) && !task.abortRequested &&
    task.state.status !== "terminal" && task.state.status !== "completing";
}

export function revision(view: JobView, pin: JobPin, event?: string): JobView {
  const { state, asks, id } = view;
  const run = state === "queued" || state === "held" || (state === "cancelled" && view.target?.run === null) ? null : id;
  const failure = state === "failed" && pin.failureRev && pin.current() ? pin.failureRev : undefined;
  const rev = event ?? failure ?? digest([pin.custody, pin.task, state, crypto.randomUUID()]);
  const target = { job: id, generation: pin.generation, rev, run };
  if (state !== "asking" || !asks) return { ...view, target };
  const question = crypto.randomUUID();
  const questionRev = digest([target, question, asks.at, asks.tokens]);
  return { ...view, target, asks: { ...asks, target: { ...target, run: id, question, questionRev } } };
}

function result(command: Command): JobState {
  return command.kind === "cancelJob" ? "cancelled" : command.answer.go === "end" ? "done" : "running";
}

type Destination = { lease: AuthorityLease; seat: Seat; current(): boolean; ready(): boolean };
export function jobActions(env: Environment, locate: JobLookup,
  destination: (candidate: OwnerCandidate) => Destination | undefined) {
  const store = env.store.jobs;
  async function prepare({ tx, command, current, candidate, stage }: Action<Command>) {
    const { target } = command;
    const live = locate(target.job);
    const owner = destination(candidate);
    const deny = { state: "refused", reason: "stale" } as const;
    if (!live || !owner || !stage || live.pin.seat !== owner.seat || live.pin.custody !== custody(owner.lease) ||
      !same(target, command.kind === "answerJob" ? live.view.asks?.target : live.view.target) ||
      (command.kind === "answerJob" && live.view.state !== "asking") ||
      (target.run === null ? !["queued", "held"].includes(live.view.state) : !["running", "asking"].includes(live.view.state))) return deny;
    const held = () => env.store.jobs === store && owner.ready() && live.pin.current() && live.current() && current();
    if (!held()) return deny;
    if (!await jobTask(tx, live.pin, target.job) || !held()) return deny;
    const event = crypto.randomUUID();
    stage(held, async () => {
      if (!held()) return;
      await live.apply(command, event);
    });
    return { state: "pending", event } as const;
  }

  async function confirm(candidate: OwnerCandidate, event: string) {
    const command = candidate.variant;
    if (command.kind !== "answerJob" && command.kind !== "cancelJob") return;
    const { target } = command;
    const owner = destination(candidate);
    if (!owner?.current() || env.store.jobs !== store) return;
    const view = await store.get({ user: candidate.scope.user }, target.job).catch(() => undefined);
    const state = result(command);
    const after: JobTarget = { job: target.job, generation: target.generation, run: target.run, rev: event };
    if (!owner.current() || env.store.jobs !== store || !view || view.id !== target.job || view.state !== state || !same(view.target, after) ||
      view.scope.user !== candidate.scope.user || view.scope.chat !== candidate.scope.chat ||
      view.scope.session !== owner.lease.scope.session || view.scope.turn !== owner.lease.scope.turn ||
      (state === "running" ? view.asks || command.kind !== "answerJob" || command.answer.go !== "on" ||
        view.limits?.askAt !== command.answer.askAt : view.stoppedBy?.by !== "user")) return;
    return { target: after, state };
  }
  return { answerJob: prepare, cancelJob: prepare, confirmJob: confirm } satisfies Pick<ControlPorts, "answerJob" | "cancelJob" | "confirmJob">;
}

// Expose only JobsApi. In particular the internal tool and turn methods
// are not alternate ways to stop a paired job.
export function pairedJobs(jobs: JobsApi): JobsApi {
  const forbidden = async () => { throw new Error("forbidden"); };
  return {
    list: jobs.list, get: jobs.get, switches: jobs.switches, dayCount: jobs.dayCount,
    start: jobs.start, owe: jobs.owe, setSwitches: jobs.setSwitches, again: jobs.again,
    carryOn: jobs.carryOn, resume: jobs.resume, resumable: jobs.resumable,
    tagCheck: jobs.tagCheck, tagChecks: jobs.tagChecks,
    cancel: forbidden, answer: forbidden, hold: forbidden, letGo: forbidden,
  };
}
