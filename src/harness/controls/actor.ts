// One enrollment for the life of a real seated runner, including a runner
// taking up a previously placed submission. No selection by conversation alone.
import type { Tx } from "@earendil-works/pi-durable";
import type {
  AuthorityLease, Environment, LiveAuthority, LiveSelection, OwnerCandidate, RunOnChange, RunView, WaitRecord,
} from "../../contract";
import { generationPin, type GenerationPin } from "../../durable/retry";
import type { Seats, HeldSeat } from "../../durable/seats";
import type { Seat } from "../../durable/seat";
import { plainJson } from "../../durable/said";
import type { ChildPin } from "../../work/children";
import type { Placement } from "../../work/team";
import { custody } from "../stock-producer";
import type { HoldSelector } from "../../jobs/hold";
import type { AgentRunner } from "../../loop/runner";
import type { RunTrace } from "../../loop/trace";
import type { AgentModel, ModelSource } from "../../model/source";
import { reference, same, validBasis, validLimits } from "../authority";
import type { Connection } from "../means";
import { endRunOn } from "./commands";
import { digest, execution, family, named, validScope } from "./identity";
import type { ControlHooks } from "./ports";
import { routes } from "./routes";
import { endedWait, putWait, type WaitState } from "./waits";

export type Setup = {
  runner: AgentRunner; connection: Connection; model: AgentModel;
  child?: ChildPin;
  placement?: {
    placed: Placement;
    previous?: AgentRunner;
    retire(): void;
    start(): void;
    current(): boolean;
    validate(): Promise<boolean>;
  };
  turn?: { incarnation?: string; current(selected: ReadonlySet<AgentRunner>): boolean; stop(): void };
};
export interface Enrollment { add(setup: Setup): Promise<void>; end(): Promise<void> }
export interface Producer {
  lease: AuthorityLease;
  current(): boolean;
  borrow(): HeldSeat;
}
export interface Actor extends Producer {
  child?: ChildPin;
  completed(): boolean;
  member: LiveSelection;
  seat: Seat;
  runner: AgentRunner;
  turn?: Setup["turn"];
  routes: ReturnType<typeof routes>;
  pin(tx: Tx): Promise<GenerationPin | undefined>;
  attempt(pi: GenerationPin): string;
  destination(lease: AuthorityLease): boolean;
  matches(lease: AuthorityLease, c: OwnerCandidate): boolean;
  approved(c: OwnerCandidate): boolean;
  close(terminal: boolean): Promise<void>;
}
interface Options {
  env: Environment;
  live: LiveAuthority;
  trace: RunTrace;
  what: RunView["what"];
  setup: Setup;
  hooks: ControlHooks;
  seats: Seats;
  models: ModelSource;
  current(): boolean;
  run<T>(producer: Producer, call: () => Promise<T>): Promise<T>;
  parent?: Actor;
  retire(seat: Seat, member: LiveSelection): Promise<void>;
  admit(scope: AuthorityLease["scope"], revision: string): boolean;
}

function check(value: unknown): asserts value {
  if (!value) throw new Error("control_actor");
}

function selectors(member: LiveSelection) {
  const { agent, generation, run, scope: { chat }, tag, incarnation, job } = member;
  const keys: HoldSelector[] = [{ kind: "run", id: run, generation }];
  if (job) keys.push({ kind: "job", id: job, generation });
  if (chat && tag) keys.push({ kind: "turn", id: tag, chat });
  if (chat && agent.agentLane) keys.push({ kind: "lane", id: agent.agentLane, chat });
  if (chat && agent.key) {
    check(named(incarnation));
    keys.push({ kind: "session", id: agent.key, incarnation, chat });
  }
  return keys;
}

const PAUSED = family("rph.live-paused");

export async function enroll(o: Options): Promise<Actor> {
  const { live, trace, setup: { runner, model, connection }, seats, hooks, env, what } = o;
  const { child, placement } = o.setup;
  const { run } = trace;
  let sponsored = !!placement;
  let completed = false;
  const { agent, conversation } = runner;
  const host = live.actor(run, structuredClone(agent));
  check(host);
  const { lease } = host;
  let held: HeldSeat | undefined;
  let releaseClaim: (() => void) | undefined;
  let detach: (() => void) | undefined;
  let unregister: (() => void) | undefined;
  let closed = false;
  function release() {
    if (closed) return;
    closed = true;
    try { unregister?.(); }
    finally {
      try { detach?.(); }
      finally { releaseClaim?.(); held?.release(); lease.release(); }
    }
  }
  try {
    const member = structuredClone(host.member);
    const scope = structuredClone(lease.scope);
    check(conversation && typeof host.approved === "function" && typeof host.observe === "function" && lease.use.kind === "evidence" && lease.use.action === "record" &&
      reference(lease.use.target, scope.path.space) && validScope(scope) && validBasis(scope, lease.basis) && validLimits(lease.limits) &&
      reference(scope.grant, scope.path.space) && named(scope.session) && named(run) && named(agent.id) && named(agent.definition) &&
      lease.actor === agent.id && !("root" in lease.origin) && named(lease.origin.assignment) &&
      named(lease.origin.attempt) && lease.origin.attempt === scope.path.attempt && lease.origin.session === scope.session &&
      lease.origin.run === run && lease.origin.job === agent.job && (lease.origin.conversation === String(conversation) ||
        (what === "talk" && !lease.origin.conversation && lease.origin.talk === scope.session && lease.use.target.kind === "talk")) &&
      lease.cursorKey instanceof Uint8Array && lease.cursorKey.length >= 32 &&
      scope.host === env.id && scope.user === trace.scope.user && scope.chat === trace.scope.chat &&
      scope.session === trace.scope.session && scope.turn === trace.scope.turn && scope.turn === scope.path.turn &&
      scope.generation === member.generation && member.run === run && lease.run === run && same(member.scope, trace.scope) &&
      same(lease.agent, agent) && same(member.agent, agent) && [member.id, lease.actor, lease.root, lease.store, lease.checkpoint].every(named) &&
      (member.kind === "helper" || member.kind === what || (member.kind === "lead" && (what === "turn" || what === "stretch"))) &&
      (!o.setup.turn || member.kind === "lead" && (!o.setup.turn.incarnation || member.incarnation === o.setup.turn.incarnation)) &&
      (member.tag === undefined || member.tag === scope.turn) && (!agent.job || member.job === agent.job) &&
      (what !== "turn" || member.tag === scope.turn) && (what !== "job" || member.job === run));
    if (child) check(member.kind === "helper" && child.run === run && same(child.agent, agent) &&
      child.conversation === conversation && lease.origin.conversation === String(conversation) &&
      child.custody === custody(lease) && same(child.scope, trace.scope));
    if (placement) check(child?.kept && placement.current());
    const parent = o.parent;
    if (child?.kept) check(parent && parent.member.run === run && parent.member.agent.id === agent.parent &&
      parent.runner.conversation === child.parent && parent.lease.root === lease.root && parent.lease.store === lease.store &&
      parent.member.generation === member.generation && (member.ownedBy === undefined || member.ownedBy === parent.member.id));
    const keys = selectors(member);
    const pins = [...keys, undefined].map(key => {
      const binding = live.activation(scope, key);
      check(binding && named(binding.lifetime) && !binding.signal.aborted);
      return { key, lifetime: binding.lifetime, signal: binding.signal };
    });
    const stamp = () => digest([lease.use, lease.scope, lease.store, lease.root, lease.actor, lease.run, lease.agent, lease.basis,
      lease.origin, lease.checkpoint, lease.limits, host.member]);
    const saved = stamp();
    const current = () => !closed && (!sponsored || placement?.current() === true) && o.current() && !held?.seat.closing && lease.current() && stamp() === saved &&
      pins.every(({ key, lifetime, signal }) => {
        const now = live.activation(scope, key);
        return !signal.aborted && now?.signal === signal && now.lifetime === lifetime;
      });
    check(current());
    check((await env.evidence?.validate(scope, lease.basis))?.status === "current" && current());
    const settings = await seats.settingsOf?.(scope.user);
    check(settings && current());
    held = await seats.hold({ user: scope.user, chat: scope.chat, session: lease.root }, settings, "step");
    const { seat } = held;
    check(current() && seat.chat === scope.chat && !seat.readOnly && o.admit(scope, lease.use.target.rev));
    if (child?.kept) check(parent?.seat === seat && parent.current());
    const producer: Producer = {
      lease, current,
      borrow() {
        check(current());
        // A restore borrows the existing producer hold. Its owner releases it.
        return { seat, release() {}, async letGo() {}, async close() { throw new Error("control_actor"); } };
      },
    };
    // Talk owns its lead's claim. A sponsored take-up holds one claim from
    // placement validation through settlement, including on a new opening.
    const claim = member.kind === "talk" || placement ? undefined : seats.claimRecovery(seat, conversation, current);
    releaseClaim = claim?.release;
    await o.run(producer, () => hooks.restore(scope, keys));
    check(current());
    const pin = (tx: Tx) => generationPin(tx, conversation);
    const attempt = (pi: GenerationPin) => digest([execution(scope), lease.store, lease.root, member, pins.map(p => p.lifetime), pi]);
    const destination = (other: AuthorityLease) => other.root === lease.root && other.store === lease.store &&
      other.scope.principal === scope.principal && same(other.scope.grant, scope.grant) &&
      other.scope.path.space === scope.path.space && other.scope.path.branch === scope.path.branch &&
      other.scope.path.epoch === scope.path.epoch && other.scope.user === scope.user && other.scope.chat === scope.chat;
    const original = (c: OwnerCandidate) => current() && c.scope.principal === scope.principal &&
      same(c.scope.grant, scope.grant) && execution(c.scope) === execution(scope) &&
      c.control.run === run && "agent" in c.variant && c.variant.agent === agent.id &&
      (!agent.key || c.control.sessionIncarnation === member.incarnation);
    const approved = (c: OwnerCandidate, on?: Required<RunOnChange>) => original(c) &&
      host.approved(structuredClone(c), on && { ...on }) === true && current();
    const route = routes(o.models, connection, model, approved);
    if (placement) {
      check(seat.workTeams && await placement.validate() && current());
      await seat.workTeams.require(conversation, placement.placed);
      check(current() && !seat.isTaken(conversation));
      check(parent?.current());
      await o.retire(seat, member);
      check(current() && parent?.current() && !seat.isTaken(conversation));
    }
    detach = hooks.actor({
      seat, trace, runner, scope, current, resolve: route.resolve,
      async deferred(c, pi, on) {
        const allowed = () => pi.conversationId === conversation && attempt(pi) === c.control.attempt && approved(c, on);
        if (!allowed() || !await env.owner?.authorize(structuredClone(c), "effect") || !allowed()) return;
        if (on && !await route.prepare(c, allowed, undefined, on)) return;
        if (allowed()) return allowed;
      },
      event(event) {
        if (current()) trace.control(agent, event, record => {
          if (current()) env.trace.record!(structuredClone({ ...record, path: scope.path, generation: scope.generation }));
        });
      },
    });
    unregister = host.observe(async () => {
      if (!current()) return;
      const pi = await seat.harness.commit(pin, seat.own);
      return pi && current() && seat.requestGate(pi)?.current() ? attempt(pi) : undefined;
    });
    check(current());
    if (placement) check(await placement.validate() && current() && !seat.isTaken(conversation));
    if (child?.kept) check(parent?.current());
    claim?.admit();
    // Preserve a held request's cause id across reopening and distinguish
    // another pause of the same call after release.
    const address = digest([execution(scope), run, agent.id]);
    let pending = Promise.resolve();
    const wait = (opening: boolean, at: number, outcome: "stopped" | "ended" | "resumed" = "resumed") => {
      const hold = trace.hold;
      const reason = (hold?.held ? hold : hold?.agent?.(agent, trace.scope))?.reason ?? "paused";
      pending = pending.then(async () => {
        if (!current()) return;
        const state = await seat.harness.commit(async tx => {
          const doc = await tx.doc(PAUSED, address, null);
          const prior = doc.wait as unknown as WaitRecord | undefined;
          let state: WaitState;
          if (opening) {
            if (prior) return { record: JSON.parse(JSON.stringify(prior)) as WaitRecord };
            const id = digest([address, at, doc.last ?? null]);
            state = { record: { id, rev: id, scope: trace.scope, run, agent, what, since: at, reason: { on: "hold", reason } } };
            doc.wait = plainJson(state.record);
          } else {
            if (!prior) return;
            state = endedWait(JSON.parse(JSON.stringify(prior)) as WaitRecord, outcome, at);
            doc.last = prior.id;
            delete doc.wait;
          }
          check(await putWait(tx, scope, state, opening ? null : state.record.id) && current());
          return state;
        }, seat.own);
        if (state && current()) await o.run(producer, () => hooks.projected(scope, state));
      });
      void pending.catch(() => seats.activity?.uncertain(scope.user));
    };
    trace.watch(({ agent: who, event, at }) => {
      if (who !== agent || !current()) return;
      if (child?.kept && event.kind === "agent_started") {
        completed = false;
        // A regular message can continue a kept runner between placements.
        if (!sponsored && !releaseClaim) {
          const next = seats.claimRecovery(seat, conversation, current);
          releaseClaim = next.release;
          next.admit();
        }
      }
      if (child?.kept && event.kind === "agent_ended" && !runner.working) {
        completed = event.status === "done";
        sponsored = false;
        releaseClaim?.();
        releaseClaim = undefined;
      }
      if (event.kind === "paused") wait(true, at);
      if (event.kind === "resumed" && "call" in event) wait(false, at);
      if (event.kind === "agent_ended") wait(false, at, event.status === "stopped" ? "stopped" : "ended");
    });
    return {
      ...producer, seat, member, runner, pin, attempt, routes: route, destination, turn: o.setup.turn,
      child, completed: () => completed && runner.idle && !runner.working && !runner.asking && !seat.isTaken(conversation),
      approved: c => current() && host.approved(structuredClone(c)) === true && current(),
      matches: (other, c) => destination(other) && other.actor === lease.actor && other.scope.session === scope.session &&
        same(other.agent, agent) && same(other.origin, lease.origin) && same(other.basis, lease.basis) &&
        other.checkpoint === lease.checkpoint && original(c),
      async close(terminal) {
        try {
          await pending;
          if (terminal && current()) await seat.harness.commit(async tx => {
            await endRunOn(tx, scope, run, agent.id, env.clock.now());
            check(current());
          }, seat.own);
        } finally { release(); }
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}
