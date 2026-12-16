// §5.1. Bind one public operation to its authenticated store. A producer
// instead holds its independently enrolled seat through the runner lifetime.
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  CommandReceipt, Environment, LiveObservation, LiveSelection, OwnerCandidate, OwnerScope, RunView, TrustedScope,
} from "../contract";
import { jobActions, type JobLookup } from "../jobs/controls";
import type { HeldSeat, Seats } from "../durable/seats";
import type { ModelSource } from "../model/source";
import type { RunTrace } from "../loop/trace";
import { type Binding, same, sameScope, withAuthority } from "./authority";
import { digest, named, validCommand, validScope } from "./controls/identity";
import { type ControlHooks, type ControlPorts } from "./controls/ports";
import { localHubs } from "./local-controls";
import { LiveHub } from "./live";
import { approvalsFor } from "./controls/approval";
import { talkStops, type TalkLookup } from "./controls/talk";
import { selection } from "./controls/targets";
import { enroll, type Actor, type Enrollment, type Producer, type Setup } from "./controls/actor";

type LiveAdapters = Pick<ControlPorts, "answer" | "approval" | "answerJob" | "cancelJob" | "confirmJob" | "again" | "say" | "tell" |
  "stopTalk" | "letGoItems" | "handoff"> & {
  forgetReceipt?(scope: OwnerScope, op: string): Promise<CommandReceipt | undefined>;
};

function target({ variant: v }: OwnerCandidate) {
  switch (v.kind) {
    case "pauseTurn": case "letGoTurn": case "stopTurn": return ["turn", v.turn];
    case "pause": case "letGo": case "say": return ["run", v.run];
    case "pauseLane": case "letGoLane": case "stopLane": return ["lane", v.lane];
    case "pauseSession": case "letGoSession": case "stopSession": case "forgetStanding": return ["session", v.key];
    case "letGoItems": case "handoff": return ["session", v.target.key];
    case "tell": return [v.to.startsWith("@") ? "session" : "window", v.to];
    case "stopTalk": return ["talk", v.session];
    case "closeTalk": throw new TypeError("live_variant");
    case "answer": return ["player", v.question];
    case "retry": case "runOn": return ["agent", v.agent];
    case "approval": return ["approval", v.target.id];
    case "pauseJob": case "letGoJob": case "cancelJob": case "answerJob": return ["job", v.target.job];
  }
}

function addressed(binding: Binding, c: OwnerCandidate) {
  const { use, scope, run, agent } = binding.lease;
  const [kind, id] = target(c);
  return binding.current() && sameScope(scope, c.scope) && use.kind === "command" && use.action === c.variant.kind
    && use.op === c.control.op && use.target.kind === kind && use.target.id === id && use.target.rev === c.control.expectedRev
    && run === c.control.run && (!("agent" in c.variant) || agent?.id === c.variant.agent);
}

type StopPin = { actor: Actor; target: NonNullable<ReturnType<Actor["runner"]["stopTarget"]>> };
type Operation = {
  binding: Binding;
  current(): boolean;
  held?: HeldSeat;
  stop?: Map<string, StopPin>;
  selected?: Actor;
  original?: LiveObservation;
  route?: () => boolean;
};
const installed = new WeakMap<LiveHub, ReturnType<typeof mount>>();
export const stockControls = (hub: LiveHub) => installed.get(hub);

export function createLiveHub(env: Environment, paired: boolean, seats: () => Seats, models: ModelSource, closing: () => boolean,
  approvalsCurrent: () => boolean = () => true) {
  if (!paired) return new LiveHub({ log: env.log, store: env.store });
  const service = mount(env, seats, models, closing, approvalsCurrent);
  installed.set(service.hub, service);
  return service.hub;
}

function mount(env: Environment, seats: () => Seats, models: ModelSource, closing: () => boolean, approvalsCurrent: () => boolean) {
  const { owner, authority, durable } = env;
  const live = owner?.live;
  const producer = authority?.producer;
  const cancelLead = live?.cancelLead;
  const cancelling = new WeakSet<Actor>();
  const active = () => !!live && env.owner === owner && owner?.live === live && env.authority === authority &&
    authority?.producer === producer && !!authority?.acquire && !!owner.authorize && !!durable && env.durable === durable && !durable.readOnly && !closing() &&
    typeof live.activation === "function" && typeof live.head === "function" && typeof live.actor === "function";
  const calls = new AsyncLocalStorage<Operation | Producer>();
  const actors = new Map<string, Actor>();
  const approvals = env.approvals && approvalsFor(env.approvals, () => active() && approvalsCurrent(), () => {
    const ctx = calls.getStore();
    if (ctx && "binding" in ctx && ctx.current() && ctx.held) return { lease: ctx.binding.lease, seat: ctx.held.seat };
  });
  const key = (run: string, agent: string) => JSON.stringify([run, agent]);
  const exact = (m: LiveSelection) => {
    const actor = actors.get(key(m.run, m.agent.id));
    return actor?.current() && same(actor.member, m) ? actor : undefined;
  };
  const receive = (c: OwnerCandidate) => {
    const ctx = calls.getStore();
    if (!live || !active() || !ctx?.current() || !("binding" in ctx) || !addressed(ctx.binding, c)) return;
    const head = live.head();
    const { limits, use } = ctx.binding.lease;
    if (!head || use.kind !== "command" || head.target !== use.target.id || head.rev !== use.target.rev ||
      !Array.isArray(head.members) || head.members.length > limits.scan || (head.items?.length ?? 0) > limits.scan ||
      "pi" in head || !ctx.current()) return;
    if (head.exhausted && c.scope.path.attempt && c.scope.path.attempt !== c.control.attempt) return;
    return head;
  };
  const find = (c: OwnerCandidate, members: readonly LiveSelection[]) => {
    const { variant: v } = c;
    if (v.kind !== "retry" && v.kind !== "runOn") return;
    const selected = members.filter(m => m.run === v.run && m.agent.id === v.agent);
    const actor = selected.length === 1 && exact(selected[0]!);
    const ctx = calls.getStore();
    if (!actor || !ctx || !("binding" in ctx) || ctx.selected !== actor || ctx.held?.seat !== actor.seat ||
        !actor.matches(ctx.binding.lease, c)) return;
    return actor;
  };
  let hooks!: ControlHooks;
  const ports: ControlPorts = {
    clock: env.clock, closing, connect(value) { hooks = value; },
    async enter(scope, request, call, denied) {
      if (!live || !active() || !validScope(scope) || ("variant" in request && !validCommand(request))) return denied();
      let entered = false;
      try {
        return await withAuthority(env, scope, use => {
          if ("waits" in request) return use.kind === (request.fields ? "detail" : "summary") && use.field === request.fields &&
            same(use.target, { space: scope.path.space, kind: "waits", id: scope.path.branch, rev: scope.generation,
              digest: digest(["waits", scope.path.branch, scope.generation, request.fields ?? null, null]) });
          return use.kind === "command" && use.action !== "closeTalk" && use.op === ("op" in request ? request.op : request.control.op)
            && (!("answer" in request) || use.action === "answer");
        }, async binding => {
          if (!active() || !binding.current() || ("variant" in request && !addressed(binding, request))) return denied();
          // Historical reads can outlive the actor. Their newly acquired
          // lease still has to prove this scope, destination and operation.
          if ("waits" in request || ("op" in request && !request.answer)) {
            entered = true;
            return calls.run({ binding, current: () => active() && binding.current() }, call);
          }
          const activation = live.activation(scope);
          if (!activation || activation.signal.aborted || !named(activation.lifetime)) return denied();
          const { signal, lifetime } = activation;
          const current = () => {
            const now = live.activation(scope);
            return active() && !signal.aborted && now?.signal === signal && now.lifetime === lifetime && binding.current();
          };
          const ctx: Operation = { binding, current };
          return calls.run(ctx, () => {
            if ("variant" in request && (request.variant.kind === "retry" || request.variant.kind === "runOn")) {
              const { agent, run } = request.variant;
              const selected = receive(request)?.members.filter(m => m.run === run && m.agent.id === agent);
              if (selected?.length === 1) ctx.selected = exact(selected[0]!);
            }
            // Pin the physical stretches before the first asynchronous owner
            // check. Even an identical member on a kept runner may be newer.
            if ("variant" in request && ["stopSession", "stopLane", "stopTurn", "stopTalk"].includes(request.variant.kind)) {
              const head = receive(request);
              ctx.stop = new Map();
              ctx.original = head && structuredClone(head);
              const chosen = head && (request.variant.kind === "stopTalk" ? { selected: head.members } : selection(request, head));
              for (const m of chosen?.selected ?? []) {
                const actor = exact(m);
                const target = actor?.runner.stopTarget();
                if (actor && target) ctx.stop.set(m.id, { actor, target });
              }
            }
            entered = true;
            return call();
          });
        });
      } catch (error) {
        if (entered) throw error;
        return denied();
      }
    },
    owner: {
      async authorize(c, phase) {
        const ctx = calls.getStore();
        return !!ctx && "binding" in ctx && ctx.current() && addressed(ctx.binding, c) &&
          await ctx.binding.authorize(c, phase) && ctx.current();
      },
    },
    async access(scope, mode) {
      const ctx = calls.getStore();
      if (!ctx?.current()) return false;
      if (!("binding" in ctx)) return mode === "restore" && sameScope(ctx.lease.scope, scope);
      const { use, scope: pinned } = ctx.binding.lease;
      return sameScope(pinned, scope) && (mode === "waits" ? use.kind === "summary" || use.kind === "detail" : use.kind === "command");
    },
    async seat(scope, signal) {
      const ctx = calls.getStore();
      if (!ctx?.current()) throw new Error("forbidden");
      if (!("binding" in ctx)) {
        if (!sameScope(ctx.lease.scope, scope)) throw new Error("forbidden");
        return ctx.borrow();
      }
      const pool = seats();
      const settings = await pool.settingsOf?.(scope.user);
      if (!settings || !ctx.current() || !sameScope(ctx.binding.lease.scope, scope)) throw new Error("forbidden");
      ctx.held = await ctx.binding.hold(pool, settings, signal);
      if (!ctx.current()) throw new Error("forbidden");
      return ctx.held;
    },
    activation: (scope, selector) => active() ? live?.activation(scope, selector) : undefined,
    limits(scope) {
      const ctx = calls.getStore();
      const lease = ctx && ("binding" in ctx ? ctx.binding.lease : ctx.lease);
      if (!lease || !sameScope(lease.scope, scope)) throw new Error("forbidden");
      return { limit: lease.limits.rows, scan: lease.limits.scan, bytes: lease.limits.bytes, cursorKey: lease.cursorKey };
    },
    async head(tx, c) {
      const head = receive(c);
      if (!head) return;
      if (head.exhausted || (c.variant.kind !== "retry" && c.variant.kind !== "runOn")) return head;
      const actor = find(c, head.members);
      const pi = await actor?.pin(tx);
      if (pi && actor && actor.attempt(pi) === c.control.attempt && actor.current()) return { ...head, pi };
    },
    current(c, { pi, ...head }) {
      const observed = receive(c);
      if (!observed || !same(head, observed)) return false;
      if (!pi) return true;
      const actor = find(c, head.members);
      if (!actor || actor.attempt(pi) !== c.control.attempt) return false;
      const ctx = calls.getStore();
      return c.variant.kind === "retry" ? actor.approved(c) : !!ctx && "binding" in ctx && ctx.route?.() !== false;
    },
    async resolveModel({ candidate, head, current }, prior) {
      const ctx = calls.getStore();
      const actor = find(candidate, head.members);
      if (!ctx || !("binding" in ctx) || !actor) return;
      const on = await actor.routes.prepare(candidate, current, prior);
      if (!on || !current()) return;
      ctx.route = actor.routes.resolve(on)?.current;
      if (ctx.route?.()) return on;
    },
    captureStop(c, head, selected) {
      const ctx = calls.getStore();
      if (!ctx || !("binding" in ctx) || !same(ctx.original, head) || !selected.length || ctx.stop?.size !== selected.length) return;
      const captures = selected.map(member => {
        const actor = exact(member);
        const pin = ctx.stop?.get(member.id);
        if (!actor || pin?.actor !== actor || !pin.target.current() || actor.seat !== ctx.held?.seat ||
          !actor.destination(ctx.binding.lease) || !actor.approved(c)) return;
        return pin;
      });
      const pinned = captures.filter(x => x !== undefined);
      if (pinned.length !== captures.length) return;
      const runners = new Set(pinned.map(x => x.actor.runner));
      if (runners.size !== pinned.length) return;
      const leads = pinned.filter(x => x.actor.turn);
      if (leads.length > 1 || pinned.some(({ actor }) => actor.member.kind === "lead" && actor.member.tag && !actor.turn)) return;
      const lead = leads[0]?.actor;
      const turn = lead?.turn;
      const tag = lead?.member.tag;
      if (lead && (!turn || !turn.current(runners) || !live || !cancelLead || live.cancelLead !== cancelLead ||
        lead.member.kind !== "lead" || !named(tag) || lead.member.scope.turn !== tag ||
        lead.member.generation !== c.scope.generation || (c.control.turn && c.control.turn !== tag))) return;
      const current = () => ports.current(c, head) && ctx.current() &&
        pinned.every(x => x.actor.seat === ctx.held?.seat && exact(x.actor.member) === x.actor &&
          x.actor.destination(ctx.binding.lease) && x.actor.approved(c) && x.target.current()) &&
        (!turn || (live?.cancelLead === cancelLead && turn.current(runners)));
      return async () => {
        if (!current()) return false;
        if (lead && turn && tag && cancelLead) {
          if (cancelling.has(lead)) return false;
          cancelling.add(lead);
          let open = true;
          try {
            const confirmation = await cancelLead.call(live, {
              candidate: structuredClone(c), selected: structuredClone(selected),
              lead: { ...structuredClone(lead.member), kind: "lead", tag },
              current: AsyncLocalStorage.bind(() => open && current()),
            });
            open = false;
            if (confirmation?.cancelled !== true || confirmation.confirmedTurn !== tag || !current() ||
              !await ports.owner.authorize(structuredClone(c), "effect") || !current()) return false;
          } finally {
            open = false;
            cancelling.delete(lead);
          }
        }
        for (const { actor, target } of pinned) {
          if (actor.seat !== ctx.held?.seat || exact(actor.member) !== actor || !actor.destination(ctx.binding.lease) ||
              !actor.approved(c) || !ctx.current() || !target.stop()) return false;
        }
        if (turn) {
          if (!ctx.current() || !turn.current(runners)) return false;
          turn.stop();
        }
        return true;
      };
    },
    custody(c) {
      if (!["answerJob", "cancelJob", "approval", "stopTalk", "stopSession", "stopLane", "stopTurn"].includes(c.variant.kind)) return;
      const ctx = calls.getStore();
      if (!ctx || !("binding" in ctx) || !ctx.current()) return;
      const { actor, agent, run, store, root, checkpoint, origin, basis, use, catalog } = ctx.binding.lease;
      const proof = [actor, agent, run, store, root, checkpoint, origin, basis, use];
      return digest(c.variant.kind === "stopTalk" && c.scope.chat === undefined ? [...proof, catalog ?? null] : proof);
    },
    async forgetReceipt(scope, op) {
      const ctx = calls.getStore();
      if (ctx && "binding" in ctx && ctx.binding.lease.use.kind === "command" &&
        ctx.binding.lease.use.action === "forgetStanding" && ctx.current()) {
        const receipt = await adapters.forgetReceipt?.(scope, op);
        if (ctx.current() && receipt?.op === op && receipt.requested === "forgetStanding") return receipt;
      }
    },
  };
  const hub = new LiveHub({ controls: ports, log: env.log });
  const adapters: LiveAdapters = {};
  const connected: ControlHooks = {
    ...hooks,
    async projected(scope, state) {
      const { agent, run } = state.record;
      const actor = agent && actors.get(key(run, agent.id));
      if (actor?.current() && sameScope(scope, actor.lease.scope))
        await calls.run(actor, () => hooks.projected(scope, state));
    },
  };
  return {
    hub, hooks: connected, approvals,
    jobActor(trace: RunTrace, runner: Setup["runner"]) {
      const actor = actors.get(key(trace.run, runner.agent.id));
      if (actor?.runner === runner && actor.member.kind === "job" && actor.current()) return actor;
    },
    registerTalk(lookup: TalkLookup) {
      this.attach({ stopTalk: talkStops(seats(), lookup, candidate => {
        const ctx = calls.getStore();
        if (!ctx || !("binding" in ctx) || !ctx.original || !ctx.held || !ctx.current()) return;
        const { original, held, binding: { lease } } = ctx;
        const writer = () => ctx.current() && ctx.held === held && !held.seat.closing && !held.seat.readOnly;
        const current = () => writer() && ports.current(candidate, original);
        const { user, chat } = lease.scope;
        const observe = authority?.seat;
        const observer = observe?.call(authority, { user, chat, session: lease.scope.session });
        if (!observer || !current()) return;
        return {
          lease, members: original.members, writer, current,
          parked(run) {
            try { return observer.interrupted(run) === true; } catch { return false; }
          },
          active(conversation) {
            const member = original.members[0];
            const pin = member && ctx.stop?.get(member.id);
            return !!pin && authority?.seat === observe &&
              pin.actor === exact(member) && pin.actor.runner.conversation === conversation &&
              pin.actor.seat === held.seat && pin.actor.destination(lease) && pin.actor.approved(candidate) && pin.target.current();
          },
        };
      }) });
    },
    registerJobs(locate: JobLookup) {
      this.attach(jobActions(env, locate, candidate => {
        const ctx = calls.getStore();
        if (!ctx || !("binding" in ctx) || !ctx.current() || !ctx.held || !addressed(ctx.binding, candidate)) return;
        const { lease } = ctx.binding;
        const seat = ctx.held.seat;
        const ready = () => {
          if (!ctx.current()) return false;
          const head = receive(candidate);
          if (!head || !head.job) return false;
          if (head.job.run === null) return !lease.run && !lease.agent;
          const actor = actors.get(key(head.job.run, lease.actor));
          return !!actor && actor.seat === seat && actor.destination(lease) && actor.approved(candidate) &&
            same(actor.lease.agent, lease.agent) && same(actor.lease.origin, lease.origin) &&
            same(actor.lease.basis, lease.basis) && actor.lease.checkpoint === lease.checkpoint &&
            head.members.filter(m => same(m, actor.member)).length === 1;
        };
        return { lease, seat, current: ctx.current, ready };
      }));
    },
    attach(input: LiveAdapters) {
      for (const k of Object.keys(input)) if (Object.hasOwn(adapters, k)) throw new Error("control_duplicate");
      const { forgetReceipt, ...actions } = input;
      if (forgetReceipt) adapters.forgetReceipt = forgetReceipt;
      Object.assign(adapters, actions);
      Object.assign(ports, actions);
    },
    begin(trace: RunTrace, what: RunView["what"]) {
      if (!live) return;
      const enrolled = new Set<Actor>();
      const registering = new Map<string, Promise<void>>();
      let ending = false;
      const run: Enrollment = {
        async add(setup) {
          const id = key(trace.run, setup.runner.agent.id);
          if (ending || registering.has(id)) throw new Error("control_actor");
          const done = Promise.withResolvers<void>();
          registering.set(id, done.promise);
          try { await register(id, setup); }
          finally { registering.delete(id); done.resolve(); }
        },
        async end() {
          ending = true;
          try {
            await Promise.all(registering.values());
            await Promise.all([...enrolled].map(async actor => {
              try { await actor.close(!closing()); }
              catch { seats().activity?.uncertain(actor.member.scope.user); }
              finally { approvals?.remove(actor); actors.delete(key(trace.run, actor.member.agent.id)); }
            }));
          } finally { executions.delete(trace); }
        },
      };
      async function register(id: string, setup: Setup) {
        const current = () => active() && executions.get(trace) === run;
        const prior = actors.get(id);
        const placement = setup.placement;
        const replaceable = () => prior && enrolled.has(prior) && actors.get(id) === prior &&
          placement?.previous === prior.runner && placement.current() && prior.child?.kept &&
          same(prior.child, setup.child) && prior.current() && prior.completed();
        const parentId = setup.child?.agent.parent;
        const parent = parentId ? actors.get(key(trace.run, parentId)) : undefined;
        if (!live || !current() || (prior && !replaceable()) ||
          setup.child?.kept && (!parent || !enrolled.has(parent))) throw new Error("control_actor");
        let published: (() => void) | undefined;
        const actor = await enroll({ env, live, trace, setup, what, hooks, models, seats: seats(), current, parent,
          run: (ctx, call) => calls.run(ctx, call), admit: (scope, rev) => hub.admit(trace.run, trace.scope, scope.generation, rev),
          async retire(seat, member) {
            const conversation = setup.runner.conversation;
            if (ending || !current() || actors.get(id) !== prior || !placement || !conversation || !seat.workTeams ||
                prior && (prior.seat !== seat || !same(prior.member, member) || !replaceable())) throw new Error("control_actor");
            published = seat.workTeams.handoff(conversation, placement.placed, placement.previous, !!prior,
              digest([member, setup.child]));
            if (!prior) return;
            placement.retire();
            // Keep run-scoped decisions. Only the old runner's observer,
            // gate and approval routing are retired at this boundary.
            enrolled.delete(prior);
            approvals?.remove(prior);
            actors.delete(id);
            await prior.close(false);
          },
        });
        if (ending || !current() || actors.has(id) || placement && (!actor.current() || !parent?.current())) {
          await actor.close(false);
          throw new Error("control_actor");
        }
        try {
          approvals?.add(actor);
          actors.set(id, actor);
          enrolled.add(actor);
          // No yield between the last custody check and taking this runner.
          placement?.start();
          published?.();
        } catch (error) {
          approvals?.remove(actor);
          if (actors.get(id) === actor) actors.delete(id);
          enrolled.delete(actor);
          await actor.close(false);
          throw error;
        }
      }
      executions.set(trace, run);
    },
  };
}

const executions = new WeakMap<RunTrace, Enrollment>();
const prepared = new WeakMap<Setup["runner"], Setup>();
export function runnerControls(trace: RunTrace, setup: Setup) {
  const controls = executions.get(trace);
  if (controls) return controls.add(setup);
  // Job and talk leads are built before their run starts.
  prepared.set(setup.runner, setup);
}

export function beginControls(hub: LiveHub, trace: RunTrace, what: RunView["what"], first?: Setup["runner"]) {
  const service = stockControls(hub);
  const local = localHubs.get(hub);
  if (local) executions.set(trace, local.begin(trace, what));
  else if (service) service.begin(trace, what);
  else return;
  const run = executions.get(trace);
  if (run && first) {
    const setup = prepared.get(first);
    if (!setup) throw new Error("control_setup");
    prepared.delete(first);
    return run.add(setup);
  }
}

export function endControls(trace: RunTrace) {
  const run = executions.get(trace);
  return run?.end().finally(() => executions.delete(trace));
}

// A proxy over the hub itself would also expose the hold registry and
// internal standing mutations to any caller with a retained reference.
export function publicControls(hub: LiveHub): import("../contract").LiveApi {
  return {
    command: hub.command.bind(hub), receipt: hub.receipt.bind(hub), waitRecords: hub.waitRecords.bind(hub),
    pauseLane: hub.pauseLane.bind(hub), letGoLane: hub.letGoLane.bind(hub), stopLane: hub.stopLane.bind(hub),
    answer: hub.answer.bind(hub), retry: hub.retry.bind(hub), runOn: hub.runOn.bind(hub),
    running: hub.running.bind(hub), waiting: hub.waiting.bind(hub), subscribe: hub.subscribe.bind(hub),
    pause: hub.pause.bind(hub), letGo: hub.letGo.bind(hub), say: hub.say.bind(hub), tell: hub.tell.bind(hub),
    pauseSession: hub.pauseSession.bind(hub), letGoSession: hub.letGoSession.bind(hub), stopSession: hub.stopSession.bind(hub),
    pauseTurn: hub.pauseTurn.bind(hub), letGoTurn: hub.letGoTurn.bind(hub), stopTurn: hub.stopTurn.bind(hub),
    pauseJob: hub.pauseJob.bind(hub), letGoJob: hub.letGoJob.bind(hub),
  };
}
