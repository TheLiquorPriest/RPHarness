// Local owner presses originate at the host boundary. Pin the seated runner
// and the observed Pi question or generation before entering liveControls.
import type { OwnerCandidate, RunView, TrustedScope } from "../contract";
import { createSpeech, type SpeechActor } from "../agents/player";
import { generationPin } from "../durable/retry";
import type { Seats } from "../durable/seats";
import type { TraceRecorder } from "../durable/trace";
import type { RunTrace } from "../loop/trace";
import type { ModelSource } from "../model/source";
import { receipt } from "../work/records";
import { same } from "./authority";
import type { Enrollment } from "./controls/actor";
import { candidateOf, digest } from "./controls/identity";
import type { ControlHooks, ControlPorts } from "./controls/ports";
import { routes } from "./controls/routes";
import { LiveHub, type LiveHubOptions } from "./live";
import type { LocalHost } from "./local-host";

type Actor = SpeechActor & { route: ReturnType<typeof routes>; conversation: NonNullable<Parameters<Enrollment["add"]>[0]["runner"]["conversation"]> };
const key = (run: string, agent: string) => JSON.stringify([run, agent]);

export function localControls(local: LocalHost, seats: () => Seats, models: ModelSource, closing: () => boolean,
  recorder: () => TraceRecorder) {
  const { env } = local;
  const actors = new Map<string, Actor>();
  const active = new AbortController();
  let hooks!: ControlHooks;
  const base = (s: TrustedScope & { intent?: unknown }) => {
    const { intent, ...scope } = s;
    return scope;
  };
  const actorFor = (c: OwnerCandidate) => {
    const v = c.variant;
    if (v.kind !== "answer" && v.kind !== "retry" && v.kind !== "runOn") return;
    const actor = actors.get(key(v.run, v.agent));
    if (actor?.current() && same(actor.scope, base(c.scope)) && c.scope.intent.digest === digest([actor.checkpoint, c.control, v])) return actor;
  };
  const issued = new Set<string>();
  const speech = createSpeech({
    now: () => env.clock.now(),
    async actor(ctx) { return actors.get(key(ctx.run, ctx.agent.id)); },
    async recover(_, cp) { return actors.get(key(cp.run, cp.agent)); },
    async check(tx, proof) {
      const actor = actors.get(key(proof.run, proof.agent.id));
      if (proof.target !== "@player" || !actor?.current() || !same(actor.scope, proof.scope) ||
          actor.conversation !== proof.conversation || actor.checkpoint !== proof.checkpoint ||
          (await tx.task(proof.task))?.conversationId !== proof.conversation) return;
      return actor.current;
    },
    // createSpeech stores this receipt and the delivery in the same Pi document.
    async record(_, proof, event, op) { return receipt(op, proof.checkpoint, event.kind === "spoke" ? "1" : "2"); },
    projected: (scope, state) => hooks.projected(scope, state),
    answered: (trace, actor, call, text) => publish(trace, actor, { kind: "player_answered", call, text }),
  });
  function publish(trace: RunTrace, actor: SpeechActor, event: import("../contract").ControlEvent) {
    if (!actor.current()) return;
    const { scope } = actor;
    trace.control(actor.agent, event, row => {
      const record = { ...row, generation: scope.generation, path: scope.path };
      recorder().control({ scope, record, limits: local.reads.limits(scope), writable: local.writer.writable });
      env.trace.record?.(record);
    });
  }
  const ports: ControlPorts = {
    clock: env.clock, closing, connect(value) { hooks = value; },
    owner: { async authorize(c) { return issued.has(c.argsDigest) && !!actorFor(c); } },
    async access(s) { return local.current(base(s)); },
    seat: s => local.hold(base(s)),
    activation: s => local.current(base(s)) ? { lifetime: s.generation, signal: active.signal } : undefined,
    limits: () => ({ ...local.limits, limit: local.limits.rows, cursorKey: local.cursorKey }),
    current: c => issued.has(c.argsDigest) && !!actorFor(c),
    async head(tx, c) {
      const a = actorFor(c);
      const v = c.variant;
      if (!a || !("agent" in v)) return;
      const pi = v.kind === "answer" ? undefined : await generationPin(tx, a.conversation);
      if (v.kind !== "answer" && (!pi || c.control.attempt !== digest(pi))) return;
      return { ...c.control, target: v.kind === "answer" ? v.question : v.agent,
        rev: c.control.expectedRev, generation: a.scope.generation, members: [], pi };
    },
    answer: speech.answer,
    resolveModel: async ({ candidate, current }, prior) => actorFor(candidate)?.route.prepare(candidate, current, prior),
  };
  const press: NonNullable<LiveHubOptions["press"]> = async (execute, user, v) => {
    const a = actors.get(key(v.run, v.agent));
    if (!a?.current() || a.scope.user !== user) return null;
    const call = v.kind === "answer" ? v.call : undefined;
    const ask = call ? hub.running(user).find(r => r.run === v.run)?.asking?.find(q =>
      q.agent.id === v.agent && q.call === call) : undefined;
    if (v.kind === "answer") {
      if (!ask) return null;
      v = { ...v, question: ask.id };
    }
    const pin = ask ? undefined : await a.seat.harness.commit(tx => generationPin(tx, a.conversation), a.seat.own);
    if ((!ask && !pin) || !a.current()) return null;
    const op = crypto.randomUUID();
    const control = { op, run: v.run, expectedRev: ask?.rev ?? digest(pin), epoch: a.scope.path.epoch,
      ...(a.scope.turn && { turn: a.scope.turn }), ...(pin && { attempt: digest(pin) }) };
    const intent = { space: a.scope.path.space, kind: "command", id: op, rev: control.expectedRev,
      digest: digest([a.checkpoint, control, v]) };
    const owner = { ...a.scope, intent };
    const candidate = candidateOf(owner, control, v);
    issued.add(candidate.argsDigest);
    try {
      const result = await execute(owner, control, v);
      return result.receipt.state === "pending" ? true : result.value;
    } finally { issued.delete(candidate.argsDigest); }
  };
  const hub = new LiveHub({ log: env.log, store: env.store, controls: ports, press });
  function begin(trace: RunTrace, what: RunView["what"]): Enrollment {
    const { run } = trace;
    const scope = local.scope(trace.scope);
    const retire = new Map<string, () => Promise<void>>();
    return {
      async add({ runner, model, connection }) {
        const { agent, conversation } = runner;
        if (!conversation || !local.current(scope)) return;
        const id = key(run, agent.id);
        await retire.get(id)?.();
        const held = await seats().holdIfOpen(scope);
        if (!held) return;
        const { seat } = held;
        const checkpoint = digest([scope, run, agent, conversation]);
        const current = (): boolean => actors.get(id) === actor && !seat.closing && local.current(scope);
        const route = routes(models, connection, model, c => current() && actorFor(c) === actor);
        const actor: Actor = { seat, agent, scope, run, what, conversation, current, checkpoint, route };
        actors.set(id, actor);
        hub.admit(run, trace.scope, scope.generation, checkpoint);
        let detach: (() => void) | undefined;
        retire.set(id, async () => {
          retire.delete(id);
          if (actors.get(id) === actor) actors.delete(id);
          detach?.();
          held.release();
        });
        detach = hooks.actor({ seat, trace, runner, scope, current, resolve: route.resolve,
          async deferred(c, pi, on) {
            if (actorFor(c) !== actor || digest(pi) !== c.control.attempt) return;
            if (on && !route.resolve(on) && !await route.prepare(c, current, undefined, on)) return;
            return current;
          },
          event: event => publish(trace, actor, event),
        });
      },
      async end() { await Promise.all([...retire.values()].map(drop => drop())); },
    };
  }
  function member(s: TrustedScope, id: string) {
    const matches = [...actors.values()].filter(a => a.agent.id === id && same(a.scope, s) && a.current());
    return matches.length === 1 ? matches[0] : undefined;
  }
  return { hub, begin, speech, member, close: () => active.abort() };
}

export const localHubs = new WeakMap<LiveHub, ReturnType<typeof localControls>>();
