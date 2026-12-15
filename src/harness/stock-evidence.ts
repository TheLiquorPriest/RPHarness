// §5.delivery, §5.recovery. No shared current scope. Each operation enters
// the host's authenticated context and holds its root only for that operation.
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type {
  AgentRef, AuthorityUse, Delivery, Environment, EvidenceApi, Ref, RunScope, ToolAdmission, TrustedRunScope, TrustedScope,
} from "../contract";
import type { Seat } from "../durable/seat";
import type { Seats, SeatSettings } from "../durable/seats";
import { SeatWork } from "../durable/work";
import { projectRequest } from "../durable/context";
import type { RunnerOptions } from "../loop/runner";
import type { WorkMaker } from "../loop/types";
import { readerInput, type ReaderSelection } from "../evidence/reader";
import { missing, unavailable } from "../evidence/reads";
import { requestHooks, type BeginRequest, type RequestPart } from "../evidence/request";
import { createEvidence } from "../evidence/service";
import { common, type Target } from "../evidence/operations";
import { bounded, check, key, type EvidenceHost } from "../evidence/storage";
import { recoverTool, toolAdmission, type ProtectedCall, type ToolEvidence } from "../evidence/tools";
import { same, sameScope, withAuthority, type Binding } from "./authority";

type Hooks = NonNullable<RunnerOptions["evidence"]>;
type Service = ReturnType<typeof createEvidence>;
type Effect = Extract<AuthorityUse, { kind: "effect" }>;
type Recovery = Extract<AuthorityUse, { kind: "recover" }>;
type Recording = Extract<AuthorityUse, { kind: "evidence" }>;
type Caller = { agent: AgentRef; run: string; scope: RunScope; session: string; conversation: ConversationId };
type Request = Pick<Parameters<BeginRequest>[0], "call" | "fallback">;
type Projection = ReturnType<typeof projectRequest>;
type Stage =
  | { kind: "request"; request: Request }
  | { kind: "tool"; call: ProtectedCall; admission?: ToolAdmission }
  | { kind: "result"; admission: ToolAdmission }
  | { kind: "edit" | "reader" };

export type RunnerEvidence = (options: Pick<RunnerOptions, "agent" | "trace" | "session">, loop: WorkMaker) => Hooks;

type Active = { binding: Binding; seat: Seat; service: Service };
type Proofs = Pick<EvidenceHost, "allows" | "current" | "lineage" | "confirms" | "decide">;
type Tools = Omit<ToolEvidence, "recover" | "unit"> & {
  // The owning coordinator must attest an exact durable negative. An empty
  // checks list or a failed peer call is never proof of refusal.
  refused?(use: Effect, id: string): Promise<boolean>;
  dispatch(call: ProtectedCall, admission: ToolAdmission): Promise<boolean>;
};

// The host resolves these from verified producer checkpoints, never from
// arguments. enter, effect and recovery establish the context for acquire().
export interface EvidenceProducer {
  enter<T>(caller: Caller, stage: Stage, run: (scope: TrustedRunScope, target: Ref) => Promise<T>): Promise<T>;
  effect<T>(scope: TrustedRunScope, use: Effect, run: () => Promise<T>): Promise<T>;
  recovery<T>(source: { caller: Caller; task: TaskId } | { scope: TrustedRunScope; op: string; index: number },
    run: (scope: TrustedRunScope, use: Recovery) => Promise<T>): Promise<T>;
  proofs(binding: Binding, seat: Seat): Proofs;
  tools(binding: Binding, seat: Seat): Tools;
  // For a separately held Talk or window, prove ownership of this exact loop.
  owns?(binding: Binding, caller: Caller, loop: WorkMaker, seat: Seat): boolean;
  withdrawn(binding: Binding, caller: Caller): readonly string[];
  request(binding: Binding, caller: Caller, request: Request, projection: Projection): Promise<{
    request: string; parts: readonly RequestPart[];
  }>;
  // Targets of queries are independently authenticated by the host.
  target(scope: TrustedScope, action: "coverage" | "refresh"): Ref;
  reader?(binding: Binding): ReaderSelection;
  edit?(active: Active, ...args: Parameters<NonNullable<Hooks["edit"]>>): Promise<void>;
  result?(active: Active, ...args: Parameters<NonNullable<Hooks["result"]>>): Promise<void>;
  privateTool?(name: string): boolean;
}

export type StockEvidence = ReturnType<typeof createStockEvidence>;

export function stockRunner(env: Environment, stock: StockEvidence | undefined, seat: () => Seat | undefined): RunnerEvidence | undefined {
  if (!stock && !env.authority && !env.evidence && !env.contracts && !env.owner && !env.work) return;
  if (stock?.env === env) return stock.runner(seat);
  const denied = async (): Promise<never> => { throw new Error("forbidden"); };
  return () => ({ begin: denied, admit: denied, edit: denied, privateTool: () => true });
}

export function createStockEvidence(deps: {
  env: Environment; seats: Pick<Seats, "hold">; settings(scope: TrustedRunScope): Promise<SeatSettings> | SeatSettings;
  producer: EvidenceProducer;
}) {
  const { env, producer, seats } = deps;

  async function bound<T>(scope: TrustedScope, use: Recording | Effect | Recovery,
    run: (active: Active) => Promise<T>, signal?: AbortSignal) {
    return withAuthority(env, scope, use, async binding => {
      const { lease } = binding;
      const held = await binding.hold(seats, await deps.settings(lease.scope), signal);
      const { seat } = held;
      const current = (s: TrustedScope) => binding.current() && sameScope(s, lease.scope) && !seat.closing;
      const proofs = producer.proofs(binding, seat);
      const service = createEvidence({
        port: env.evidence!, cursorKey: lease.cursorKey, now: () => env.clock.now(),
        limits: () => lease.limits, store: () => lease.store,
        async hold(s) {
          check(current(s), "forbidden");
          // The surrounding binding owns and releases the sole hold.
          return { seat, release() {}, async letGo() {}, close: async () => { throw new Error("forbidden"); } };
        },
        allows(s, access) {
          if (!current(s)) return false;
          if (use.kind === "recover" && (access.action !== "recover" || access.op !== use.op)) return false;
          if (use.kind === "effect" && ((access.action === "effect" || access.action === "receipt") && !same(use.intent, access.intent)
            || access.action === "recover" && access.op !== use.intent.op)) return false;
          if (use.kind === "evidence" && use.action !== "record") {
            if (access.action === "record" && use.action !== "publish" && use.action !== "refresh") return false;
            if (["effect", "receipt", "recover", "receive"].includes(access.action)) return false;
            if (access.action === "range" && (use.action !== "range" || !same(access.ref, use.target))) return false;
            if (access.action === "publish" && use.action !== "publish") return false;
          }
          return proofs.allows(s, access) && current(s);
        },
        current: (s, basis) => current(s) && proofs.current(s, basis) && current(s),
        confirms: (s, proof, tx) => current(s) && proofs.confirms(s, proof, tx) && current(s),
        lineage: (s, reader) => current(s) ? proofs.lineage(s, reader) : [],
        committed: (s, intent, fence, receipt) => current(s) && use.kind === "recover" &&
          use.op === intent.op && use.index === intent.index && fence.op === use.op && fence.index === use.index &&
          lease.confirmed(intent, receipt) && current(s),
        async decide(s, fence, decision, tx) {
          check(current(s) && proofs.decide && use.kind === "effect" && use.local &&
            use.intent.op === fence.op && use.intent.index === fence.index && lease.held(fence), "forbidden");
          await proofs.decide(s, fence, decision, tx);
          check(current(s), "forbidden");
        },
      });
      const result = await run({ binding, seat, service });
      check(current(scope), "forbidden");
      return result;
    });
  }

  const api: EvidenceApi = {
    async range(scope, ref, field, req) {
      try {
        return await bound(scope, { kind: "evidence", action: "range", target: ref },
          ({ service }) => service.api.range(scope, ref, field, req), req.signal);
      } catch { return missing(scope, ref, field, req, req.signal?.aborted ? "cancelled" : "forbidden"); }
    },
    async coverage(scope, query) {
      try {
        const target = producer.target(scope, "coverage");
        return await bound(scope, { kind: "evidence", action: "coverage", target },
          ({ service }) => service.api.coverage(scope, query), query.signal);
      } catch { return unavailable<Delivery>(scope, query.signal?.aborted ? "cancelled" : "forbidden"); }
    },
    async refresh(scope, changed, req) {
      try {
        const target = producer.target(scope, "refresh");
        return await bound(scope, { kind: "evidence", action: "refresh", target },
          ({ service }) => service.api.refresh(scope, changed, req), req?.signal);
      } catch { return unavailable<{ source: Ref; status: "held" | "replaced" }>(scope, req?.signal?.aborted ? "cancelled" : "forbidden"); }
    },
  };

  function recovery<T>(scope: TrustedRunScope, op: string, index: number, run: (active: Active) => Promise<T>) {
    const use: Recovery = { kind: "recover", op, index };
    return producer.recovery({ scope, op, index }, (s, actual) => {
      check(sameScope(s, scope) && same(actual, use), "forbidden");
      return bound(scope, use, run);
    });
  }

  async function reconcile(scope: TrustedRunScope, op: string, initial: Active) {
    const { service, binding, seat } = initial;
    await recoverTool(service, scope, {
      unit(intent, target, run) {
        const resolve = (a: Active) => {
          check(a.seat === seat && a.binding.lease.store === binding.lease.store &&
            a.binding.lease.root === binding.lease.root && intent.op === op, "forbidden");
          const owner = producer.tools(a.binding, a.seat);
          return run(a.service, {
            aborted: async (s, i) => await owner.aborted?.(s, i) === true,
            async reconcile(s, i, action, id, mode) {
              const decision = await owner.reconcile?.(s, i, action, id, mode);
              check(decision && decision.fence === id, "unresolved");
              bounded(decision, a.binding.lease.limits.bytes);
              if (target.local === false) {
                const original = await env.contracts!.decision(s, op, i.index);
                bounded(original, a.binding.lease.limits.bytes);
                check(same(original, decision), "unresolved");
              }
              return decision;
            },
          });
        };
        return intent.index === 0 ? resolve(initial) : recovery(scope, op, intent.index, resolve);
      },
    }, op);
  }

  const recover = (scope: TrustedRunScope, op: string) =>
    recovery(scope, op, 0, a => reconcile(scope, op, a));

  async function recoverTask(caller: Caller, task: TaskId) {
    return producer.recovery({ caller, task }, async (scope, use) => {
      check(use.kind === "recover" && use.index === 0 && caller.scope.user === scope.user &&
        caller.scope.session === scope.session && caller.scope.chat === scope.chat && caller.scope.turn === scope.turn, "forbidden");
      await bound(scope, use, async a => {
        check(await a.service.taskOperation(scope, caller.conversation, task) === use.op, "forbidden");
        await reconcile(scope, use.op, a);
      });
    });
  }

  const effect = <T>(scope: TrustedRunScope, use: Effect, run: (active: Active) => Promise<T>) =>
    producer.effect(scope, use, () => bound(scope, use, run));

  function runner(holding: () => Seat | undefined): RunnerEvidence {
    return ({ agent, trace, session }, loop) => {
      const conversation = loop.conversation;
      check(conversation !== undefined, "forbidden");
      const caller: Caller = { agent: structuredClone(agent), run: trace.run, scope: structuredClone(trace.scope), session, conversation };
      function enter<T>(stage: Stage, run: (active: Active, stamp: string) => Promise<T>, stamp?: string) {
        return producer.enter(caller, stage, (scope, target) => bound(scope, { kind: "evidence", action: "record", target }, a => {
          const { lease } = a.binding;
          const { user, chat, session, turn } = caller.scope;
          const identity = key(scope, target, lease.checkpoint, lease.root, lease.store, lease.basis, lease.origin, lease.actor);
          const held = holding();
          const owned = held ? held === a.seat : producer.owns?.(a.binding, caller, loop, a.seat);
          check((stamp === undefined || stamp === identity) && same(agent, caller.agent) && same(caller.agent, lease.agent) &&
            lease.run === caller.run && lease.actor === caller.agent.id && scope.user === user && scope.turn === turn &&
            scope.session === session && scope.chat === chat && owned && a.binding.current(), "forbidden");
          return run(a, identity);
        }));
      }

      return {
        begin(input) {
          const request = { call: input.call, fallback: input.fallback };
          const stage = { kind: "request" as const, request };
          return enter(stage, async ({ seat, service, binding }, stamp) => {
            const { loop } = input;
            const { scope, origin, actor, basis, limits } = binding.lease;
            check(loop instanceof SeatWork && loop.conversation === conversation && origin.assignment, "forbidden");
            const withdrawn = producer.withdrawn(binding, caller);
            bounded(withdrawn, limits.bytes);
            check(basis.sources.length <= limits.scan && withdrawn.length <= limits.scan, "overloaded");
            const evidence = await env.evidence!.resolve(scope, basis.sources, actor);
            check(evidence.status === "resolved" && evidence.sources.length === basis.sources.length, "unknown");
            bounded(evidence, limits.bytes);
            const required = new Map(evidence.sources.map(m => [key(m.source), key(m)]));
            check(required.size === basis.sources.length, "unknown");
            check(basis.sources.every(ref => required.has(key(ref))), "unknown");
            const pi = await seat.harness.conversation(conversation, seat.own);
            check(pi && binding.current(), "forbidden");
            const view = await pi.context(seat.own);
            check(view.entries.length <= limits.scan, "overloaded");
            const now = loop.laidNow();
            const projection = projectRequest(view, {
              first: loop.openingFirst, keyOf: k => loop.keyOf(k), notices: loop.openingNotices(), inbox: loop.inboxPart,
              words: loop.words(), withdrawn: new Set(withdrawn),
            }, now.after, now.fixed.length);
            const plan = await producer.request(binding, caller, request, projection);
            bounded(plan, limits.bytes);
            check(plan.request && plan.parts.length <= limits.scan, "overloaded");
            check(plan.parts.every(part => required.get(key(part.material.source)) === key(part.material)), "unknown");
            const covered = new Set(plan.parts.map(p => key(p.material.source)));
            const parts = [...plan.parts];
            for (const material of evidence.sources) {
              if (covered.has(key(material.source))) continue;
              check(material.mode === "reference", "unknown");
              parts.push({ id: key(material.source), material });
            }
            const excluded = key(withdrawn);
            const resolved = key(evidence.sources);
            return requestHooks(service, scope, async () => ({
              conversation, projection, request: plan.request, recipient: actor, basis, work: origin, parts,
            }), run => enter(stage, async a => {
              const latest = producer.withdrawn(a.binding, caller);
              bounded(latest, a.binding.lease.limits.bytes);
              check(key(latest) === excluded, "stale");
              const current = await env.evidence!.resolve(scope, basis.sources, actor);
              bounded(current, a.binding.lease.limits.bytes);
              check(current.status === "resolved" && key(current.sources) === resolved && a.binding.current(), "stale");
              return run(a.service);
            }, stamp))(input);
          });
        },
        admit(call) {
          const stage = { kind: "tool" as const, call };
          const { ctx } = call;
          check(ctx.pi?.api.conversationId === conversation && same(ctx.agent, agent) && ctx.run === caller.run, "forbidden");
          const identity = () => key(call.args, call.gateArgs, call.permission, ctx.permissions, ctx.right, call.tool.name, call.tool.admission);
          return enter<Awaited<ReturnType<Hooks["admit"]>>>(stage, async ({ service, binding, seat }, stamp) => {
            const { scope, origin, basis, store } = binding.lease;
            bounded([call.args, call.gateArgs, call.permission, ctx.permissions], binding.lease.limits.inputBytes);
            const original = identity();
            const tools = producer.tools(binding, seat);
            let targets: Target[] = [];
            const decision = await toolAdmission(service, scope, {
              producer: stamp,
              async plan(c, op, ids) {
                const plan = await tools.plan(c, op, ids);
                bounded(plan, binding.lease.limits.bytes);
                check(plan.units.length <= binding.lease.limits.scan, "overloaded");
                targets = plan.units.map(({ target, action, bindingRev, local }) => ({ target: structuredClone(target), action, bindingRev, local }));
                check(same(plan.work, origin) && same(plan.basis, basis) && binding.current(), "forbidden");
                return plan;
              },
              replay: (admission, receipts) => tools.replay(admission, receipts),
              async prepare(_, intent, action) {
                const target = targets[intent.index];
                check(target?.action === action && target.bindingRev && target.local !== undefined, "forbidden");
                const use: Effect = { kind: "effect", intent, bindingRev: target.bindingRev, action, local: target.local };
                return effect(scope, use, async a => {
                  check(a.seat === seat && a.binding.lease.store === store, "forbidden");
                  const owner = producer.tools(a.binding, seat);
                  const answer = await owner.prepare?.(scope, intent, action);
                  check(answer, "unresolved");
                  bounded(answer, a.binding.lease.limits.bytes);
                  const id = common(scope, intent, target).id;
                  if (answer.prepared === true) check(a.binding.lease.held(answer.fence), "unresolved");
                  else {
                    check(answer.prepared === false && Array.isArray(answer.checks) &&
                      answer.checks.every(c => c.action === action && c.bindingRev === use.bindingRev &&
                        (!c.fence || c.fence === id) && same(c.work, intent.origin)) &&
                      (!answer.checks.length || answer.checks.some(c =>
                        ["missing", "invalid", "forbidden", "unlocked", "approval_needed", "stale", "changed_definition"].includes(c.status))) &&
                      await owner.refused?.(use, id), "unresolved");
                  }
                  return answer;
                });
              },
              reconcile: tools.reconcile,
              recover: (s, op) => recovery(s, op, 0, a => {
                check(a.binding.lease.store === store && a.seat === seat, "forbidden");
                return reconcile(s, op, a);
              }),
            })(call);
            const { admission } = decision;
            const next = { ...stage, admission };
            return {
              ...decision,
              execute: invoke => enter(next, async a => {
                const owner = producer.tools(a.binding, seat);
                await a.service.verify(scope, admission.basis);
                for (const fence of ctx.pi?.api.wake ? [] : admission.fences) {
                  const intent = admission.intents[fence.index]!;
                  const local = targets[fence.index]?.local;
                  check(local !== undefined, "forbidden");
                  const use: Effect = { kind: "effect", action: fence.action, bindingRev: fence.bindingRev, intent, local };
                  await effect(scope, use, async pin => {
                    check(pin.seat === seat && pin.binding.lease.store === store && pin.binding.lease.held(fence), "forbidden");
                  });
                }
                check(await owner.dispatch(call, structuredClone(admission)) && a.binding.current() && original === identity(), "forbidden");
                return invoke();
              }, stamp),
              park: answer => enter(next, a => decision.park!(answer, a.service), stamp),
            };
          }).catch(async error => {
            if (ctx.pi?.api.wake) await recoverTask(caller, ctx.pi.api.taskId);
            throw error;
          });
        },
        cancel: task => recoverTask(caller, task),
        privateTool: name => producer.privateTool?.(name) ?? true,
        reader: (...args) => enter({ kind: "reader" }, a => {
          const selection = producer.reader?.(a.binding);
          check(selection && selection.recipient === a.binding.lease.actor, "forbidden");
          return readerInput(a.service, a.binding.lease.scope, selection)(...args);
        }),
        edit: input => enter({ kind: "edit" }, a => {
          check(producer.edit, "forbidden");
          return producer.edit(a, input);
        }),
        result: (call, result, visible, admission) => enter({ kind: "result", admission }, async a => {
          const { lease } = a.binding;
          check(sameScope(admission.scope, lease.scope) && same(admission.work, lease.origin) &&
            same(admission.basis, lease.basis), "forbidden");
          if (result.receipts?.length) {
            bounded(result.receipts, lease.limits.bytes);
            check(result.receipts.length <= admission.intents.length, "conflict");
            await a.service.recover(lease.scope, admission.op, async w => {
              const row = await w.operation(admission.op);
              check(row?.phase === "closed" && same(row.admission, admission), "unresolved");
              const indexes = new Set<number>();
              for (const receipt of result.receipts!) {
                const intent = admission.intents[receipt.index];
                check(intent && !indexes.has(receipt.index) && same(await w.recoveryReceipt(intent), receipt), "conflict");
                indexes.add(receipt.index);
              }
            });
          }
          await producer.result?.(a, call, result, visible, admission);
        }),
      };
    };
  }

  const record = <T>(scope: TrustedRunScope, target: Ref, run: (active: Active) => Promise<T>) =>
    bound(scope, { kind: "evidence", action: "record", target }, run);
  const flush = (scope: TrustedRunScope, target: Ref, signal?: AbortSignal) =>
    bound(scope, { kind: "evidence", action: "publish", target }, a => a.service.flush(scope, signal), signal);
  return { env, api, runner, record, effect, recover, recoverTask, flush };
}
