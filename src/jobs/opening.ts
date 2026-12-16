import type { AgentRef, AuthorityLease, Environment, ProducerJobAdmission } from "../contract";
import type { SeatedJob } from "../durable/jobs";
import { charge } from "../durable/read-index";
import type { Seats, SeatSettings } from "../durable/seats";
import { check } from "../evidence/storage";
import { digest, same, withAuthority } from "../harness/authority";
import type { EvidenceProducer } from "../harness/stock-evidence";
import { jobPin, jobTask, lifetime, type JobPin } from "./controls";
import type { JobAsk } from "./run";

export interface JobOpening {
  pin: JobPin;
  matches(lease: AuthorityLease): boolean;
  run<T>(execute: () => Promise<T>): Promise<T>;
  release(): void;
}

// Match the authorized start, before job-start hooks add to the brief. A
// deliberate resume must also be authorized for its particular options.
function request(ask: JobAsk) {
  const { agent, brief, attach, plays, leave, for: purpose } = ask.call;
  return { agent, brief, attach: attach.length ? attach : undefined, plays, leave, for: purpose,
    limits: ask.limits, memberIds: ask.memberIds, afterRestart: ask.afterRestart,
    previous: ask.previous, resume: ask.goOn?.resume?.options, more: ask.goOn?.more };
}

export async function openJob<T>(env: Environment, producer: EvidenceProducer, seats: Seats, settings: SeatSettings,
  seated: SeatedJob, ask: JobAsk, agent: AgentRef, capture: () => T) {
  const { seat, task, loop } = seated;
  const { conversation } = loop;
  const { scope: at, id } = ask;
  const { job } = producer;
  check(job && job.current() && producer.capture && seated.kept && conversation && agent.job === id, "forbidden");
  const prior = await env.authority?.acquire();
  check(prior, "forbidden");
  let ticket: ProducerJobAdmission | undefined;
  const stop = new AbortController();
  const release = () => {
    if (stop.signal.aborted) return;
    stop.abort();
    try { ticket?.release(); } finally { prior.release(); }
  };
  try {
    const { scope, use, origin } = prior;
    const { durable } = env;
    const active = lifetime(env, structuredClone(scope), id);
    const stamp = (lease: AuthorityLease, work = lease.origin) => digest([lease.scope, lease.root, lease.store,
      lease.actor, lease.agent, lease.run, lease.checkpoint, lease.basis, work, lease.use, lease.limits]);
    const original = stamp(prior);
    const current = () => !stop.signal.aborted && env.durable === durable && !durable?.readOnly &&
      job.current() && active() && prior.current() &&
      original === stamp(prior) && (!ticket || ticket.current());
    const signal = seat.own.abortSignal ? AbortSignal.any([seat.own.abortSignal, stop.signal]) : stop.signal;
    const placed = () => seat.harness.commit(tx => jobTask(tx, { task, conversation }, id), seat.own);
    const start = request(ask);
    // A public continuation must name its exact predecessor. A restart
    // instead reattaches to the task already held by seatJob.
    if (ask.goOn && !seated.resumed) check(ask.previous?.job === id, "forbidden");
    check(current() && scope.user === at.user && scope.chat === at.chat && scope.session === at.session &&
      scope.turn === at.turn && prior.root === at.session && prior.actor === agent.id && same(prior.agent, agent) &&
      prior.run === id && origin.assignment && origin.attempt === scope.path.attempt && origin.session === at.session &&
      origin.job === id && origin.run === id && origin.conversation === undefined && origin.talk === undefined &&
      use.kind === "evidence" && use.action === "record" && charge(start, prior.limits.inputBytes, signal) >= 0 &&
      same(use.target, { space: scope.path.space, kind: "job", id, rev: id, digest: digest(start) }), "forbidden");
    const expected = stamp(prior, { ...origin, conversation: String(conversation) });
    await withAuthority(env, scope, use, async binding => {
      const held = await binding.hold(seats, settings, signal);
      check(held.seat === seat && stamp(binding.lease) === original && await placed() && binding.current() && current(), "forbidden");
      ticket = await job.open(structuredClone({ scope, run: id, agent, task, conversation, resumed: seated.resumed }), signal);
      check(ticket && binding.current() && current(), "forbidden");
    });
    check(ticket && current(), "forbidden");
    const matches = (lease: AuthorityLease) => current() && lease.current() && expected === stamp(lease);
    async function register() {
      const pin = await jobPin(env, producer, seats, settings, seated, at, agent, id, matches);
      check(pin && await placed() && pin.current() && current(), "forbidden");
      const run = producer.capture?.();
      check(run, "forbidden");
      const opening: JobOpening = { pin: { ...pin, current: () => current() && pin.current() }, matches, release, run };
      return { opening, hooks: capture() };
    }
    let accepting = true;
    let work: ReturnType<typeof register> | undefined;
    try {
      await ticket.enter(async () => {
        check(accepting && current(), "forbidden");
        accepting = false;
        work = register();
        await work;
      });
    } finally {
      accepting = false;
      await work;
    }
    check(work && current(), "forbidden");
    return await work;
  } catch (error) {
    release();
    throw error;
  }
}
