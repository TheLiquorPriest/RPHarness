// §5.delivery, §5.recovery. No shared current scope. Each operation enters
// the host's authenticated context and holds its root only for that operation.
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import type {
  AgentRef, AuthorityUse, Delivery, DeliveryOutbox, Environment, EvidenceApi, Ref, RunScope, ToolAdmission, TrustedRunScope, TrustedScope,
} from "../contract";
import type { ChildPin } from "../work/children";
import type { Seat } from "../durable/seat";
import type { Seats, SeatSettings } from "../durable/seats";
import { playerSpeaker } from "../agents/say";
import { SeatWork } from "../durable/work";
import { projectRequest } from "../durable/context";
import type { LeadBriefing } from "../evidence/briefing";
import type { RunnerOptions } from "../loop/runner";
import type { WorkMaker } from "../loop/types";
import { readerInput, type ReaderSelection } from "../evidence/reader";
import { missing, unavailable } from "../evidence/reads";
import { requestHooks, type BeginRequest, type RequestPart } from "../evidence/request";
import { createEvidence } from "../evidence/service";
import { ResultHistory, type DeliveryHost } from "../evidence/transaction";
import { common, type Target } from "../evidence/operations";
import { bounded, check, key } from "../evidence/storage";
import { recoverTool, toolAdmission, type ProtectedCall, type ToolEvidence } from "../evidence/tools";
import { same, sameScope, withAuthority, type Binding } from "./authority";

type Hooks = NonNullable<RunnerOptions["evidence"]>;
type Service = ReturnType<typeof createEvidence>;
type Effect = Extract<AuthorityUse, { kind: "effect" }>;
type Recovery = Extract<AuthorityUse, { kind: "recover" }>;
type Recording = Extract<AuthorityUse, { kind: "evidence" }>;
type Caller = { role?: RunnerOptions["operation"]; agent: AgentRef; run: string; scope: RunScope; session: string; conversation: ConversationId };
type Request = Pick<Parameters<BeginRequest>[0], "call" | "fallback">;
type Projection = ReturnType<typeof projectRequest>;
type Stage =
  | { kind: "request"; request: Request }
  | { kind: "tool"; call: ProtectedCall; admission?: ToolAdmission }
  | { kind: "result"; admission: ToolAdmission }
  | { kind: "edit" | "reader" | "cancel" };

export type RunnerEvidence = (options: Pick<RunnerOptions, "agent" | "trace" | "session" | "operation">, loop: WorkMaker, child?: ChildPin) => Hooks;

type AssignmentParts = (projection: Projection, inbox: SeatWork["inboxPart"]) => Promise<RequestPart[]>;
type Active = { binding: Binding; seat: Seat; service: Service; prepareChild?: DeliveryHost["prepareChild"]; assignmentParts?: AssignmentParts };
type Proofs = Pick<DeliveryHost, "prepareChild" | "placement" | "child" | "allows" | "current" | "lineage" | "confirms" | "decide"> & { assignmentParts?: AssignmentParts };
type Tools = Omit<ToolEvidence, "recover" | "unit"> & {
  // The owning coordinator must attest an exact durable negative. An empty
  // checks list or a failed peer call is never proof of refusal.
  refused?(use: Effect, id: string): Promise<boolean>;
  dispatch(call: ProtectedCall, admission: ToolAdmission, phase: "dispatched" | "closed"): Promise<boolean>;
};

// The host resolves these from verified producer checkpoints, never from
// arguments. enter, effect and recovery establish the context for acquire().
export interface EvidenceProducer {
  job?: {
    assign?: import("../contract").ProducerPort["assignJob"];
    open: NonNullable<import("../contract").ProducerPort["job"]>;
    current(): boolean;
  };
  custody?(lease: Binding["lease"]): string;
  capture?(): <T>(run: () => Promise<T>) => Promise<T>;
  authenticate?(active: Active, caller: Caller, stage: Stage): Promise<string>;
  original?(active: Active, op: string): Promise<void>;
  enter<T>(caller: Caller, stage: Stage, run: (scope: TrustedRunScope, target: Ref, owner?: string) => Promise<T>): Promise<T>;
  effect<T>(scope: TrustedRunScope, use: Effect, run: () => Promise<T>): Promise<T>;
  recovery<T>(source: { caller: Caller; task: TaskId } | { scope: TrustedRunScope; op: string; index: number },
    run: (scope: TrustedRunScope, use: Recovery) => Promise<T>): Promise<T>;
  proofs(binding: Binding, seat: Seat, launch?: ChildPin): Proofs;
  tools(binding: Binding, seat: Seat, execution?: { service: Service; stamp: string }): Tools;
  // For a separately held Talk or window, prove ownership of this exact loop.
  owns?(binding: Binding, caller: Caller, loop: WorkMaker, seat: Seat): boolean | Promise<boolean>;
  withdrawn(binding: Binding, caller: Caller): readonly string[];
  request(binding: Binding, caller: Caller, request: Request, projection: Projection): Promise<{
    request: string; parts: readonly RequestPart[]; briefing?: LeadBriefing;
  }>;
  // Targets of queries are independently authenticated by the host.
  target(scope: TrustedScope, action: "coverage" | "refresh" | "publish"): Ref | Promise<Ref>;
  reader?(binding: Binding): ReaderSelection;
  edit?(active: Active, ...args: Parameters<NonNullable<Hooks["edit"]>>): Promise<void>;
  result?(active: Active, ...args: Parameters<NonNullable<Hooks["result"]>>): Promise<void>;
  privateTool?(name: string): boolean;
}

export type StockEvidence = ReturnType<typeof createStockEvidence>;

export function stockRunner(env: Environment, stock: StockEvidence | undefined, seat: () => Seat | undefined,
  job?: (lease: Binding["lease"]) => boolean): RunnerEvidence | undefined {
  if (!stock && !env.authority && !env.evidence && !env.contracts && !env.owner && !env.work) return;
  if (stock?.env === env) return stock.runner(seat, false, job);
  if (stock?.talkEnv?.(env)) return stock.runner(() => undefined, true);
  const denied = async (): Promise<never> => { throw new Error("forbidden"); };
  return () => ({ begin: denied, admit: denied, edit: denied, privateTool: () => true });
}

export function createStockEvidence(deps: {
  env: Environment; seats: Pick<Seats, "hold"> & Partial<Pick<Seats, "watchTalkStart">>; settings(scope: TrustedRunScope): Promise<SeatSettings> | SeatSettings;
  producer: EvidenceProducer;
  talkEnv?(env: Environment): boolean;
  traceDetail?(scope: TrustedScope, ref: Ref, field: string, req: import("../contract").RangeRequest): Promise<import("../contract").ReadRange>;
}) {
  const { env, producer, seats } = deps;

  async function bound<T>(scope: TrustedScope, use: Recording | Effect | Recovery,
    run: (active: Active) => Promise<T>, signal?: AbortSignal, launch?: ChildPin,
    job?: (lease: Binding["lease"]) => boolean) {
    return withAuthority(env, scope, use, async acquired => {
      const { lease } = acquired;
      const binding = job ? { ...acquired, current: () => acquired.current() && job(lease) } : acquired;
      if (job) check(binding.current(), "forbidden");
      const held = await binding.hold(seats, await deps.settings(lease.scope), signal);
      const { seat } = held;
      const current = (s: TrustedScope) => binding.current() && sameScope(s, lease.scope) && !seat.closing;
      const proofs = producer.proofs(binding, seat, launch);
      const service = createEvidence({
        port: env.evidence!, cursorKey: lease.cursorKey, now: () => env.clock.now(),
        limits: () => lease.limits, store: () => lease.store,
        async hold(s) {
          check(current(s), "forbidden");
          // The surrounding binding owns and releases the sole hold.
          return { seat, release() {}, async letGo() {}, close: async () => { throw new Error("forbidden"); } };
        },
        custody: producer.custody?.(lease),
        recoveryOp: use.kind === "recover" ? use.op : undefined,
        prepareChild: proofs.prepareChild,
        placement: proofs.placement,
        child: lease.agent?.parent && env.evidence?.connectOutbox ? proofs.child : undefined,
        allows(s, access) {
          if (!current(s)) return false;
          if (use.kind === "recover" && (access.action !== "recover" || access.op !== use.op)) return false;
          if (use.kind === "effect" && ((access.action === "effect" || access.action === "receipt") && !same(use.intent, access.intent)
            || access.action === "recover" && access.op !== use.intent.op)) return false;
          if (use.kind === "evidence" && use.action !== "record") {
            if (access.action === "record" && use.action !== "refresh") return false;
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
      const result = await run({ binding, seat, service, prepareChild: proofs.prepareChild, assignmentParts: proofs.assignmentParts });
      check(current(scope), "forbidden");
      return result;
    });
  }

  const api: EvidenceApi = {
    async range(scope, ref, field, req) {
      try {
        if (ref.kind === "trace" && deps.traceDetail) return await deps.traceDetail(scope, ref, field, req);
        return await bound(scope, { kind: "evidence", action: "range", target: ref },
          ({ service }) => service.api.range(scope, ref, field, req), req.signal);
      } catch { return missing(scope, ref, field, req, req.signal?.aborted ? "cancelled" : "forbidden"); }
    },
    async coverage(scope, query) {
      try {
        const target = await producer.target(scope, "coverage");
        return await bound(scope, { kind: "evidence", action: "coverage", target },
          ({ service }) => service.api.coverage(scope, query), query.signal);
      } catch { return unavailable<Delivery>(scope, query.signal?.aborted ? "cancelled" : "forbidden"); }
    },
    async refresh(scope, changed, req) {
      try {
        const target = await producer.target(scope, "refresh");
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

  function sameOwner(first: Binding, second: Binding) {
    return !producer.custody || producer.custody(first.lease) === producer.custody(second.lease);
  }

  async function reconcile(scope: TrustedRunScope, op: string, initial: Active) {
    const { service, binding, seat } = initial;
    await producer.original?.(initial, op);
    await recoverTool(service, scope, {
      unit(intent, target, run) {
        const resolve = (a: Active) => {
          check(sameOwner(a.binding, binding) && a.seat === seat && a.binding.lease.store === binding.lease.store &&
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
    if (producer.authenticate) {
      return producer.enter(caller, { kind: "cancel" }, (scope, target, owner) =>
        bound(scope, { kind: "evidence", action: "record", target }, async ({ binding, service }) => {
          check(owner && owner === producer.custody?.(binding.lease) && same(binding.lease.agent, caller.agent) &&
            binding.lease.run === caller.run && scope.user === caller.scope.user && scope.chat === caller.scope.chat &&
            scope.session === caller.scope.session && scope.turn === caller.scope.turn, "forbidden");
          const op = await service.taskOperation(scope, caller.conversation, task);
          if (op) await recover(scope, op);
        }));
    }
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

  function runner(holding: () => Seat | undefined, talk = false, job?: (lease: Binding["lease"]) => boolean): RunnerEvidence {
    return ({ agent, trace, session, operation }, loop, child) => {
      const captured = producer.capture?.() ?? (<T>(run: () => Promise<T>) => run());
      const conversation = loop.conversation;
      check(conversation !== undefined, "forbidden");
      const caller: Caller = { role: operation, agent: structuredClone(agent), run: trace.run, scope: structuredClone(trace.scope), session, conversation };
      const history = producer.authenticate ? new ResultHistory() : undefined;
      if (history) trace.watch(record => {
        if (record.agent.id === caller.agent.id && record.event.kind === "agent_ended") history.close();
      });
      let attached: SeatWork | undefined;
      function enter<T>(stage: Stage, run: (active: Active, stamp: string) => Promise<T>, stamp?: string) {
        if (producer.authenticate) check(attached && attached.stamp?.agent === agent && attached.stamp.run === caller.run &&
          attached.stamp.scope === trace.scope && attached.stamp.operation === caller.role, "forbidden");
        return captured(() => producer.enter(caller, stage, (scope, target, owner) => bound(scope, { kind: "evidence", action: "record", target }, async a => {
          const { lease } = a.binding;
          const { user, chat, session, turn } = caller.scope;
          check(!owner || owner === producer.custody?.(lease), "forbidden");
          const held = holding();
          const owned = child
            ? owner === child.custody && attached?.onSeat(a.seat) && (!held || held === a.seat) && child.run === caller.run &&
              child.session === caller.session && child.role === caller.role && same(child.agent, caller.agent) &&
              child.conversation === conversation && lease.origin.assignment && lease.origin.conversation === String(conversation)
            : held ? held === a.seat : await producer.owns?.(a.binding, caller, loop, a.seat);
          const proof = await producer.authenticate?.(a, caller, stage);
          const identity = key(scope, target, lease.checkpoint, lease.root, lease.store, lease.basis, lease.origin, lease.actor, proof ?? null);
          check((stamp === undefined || stamp === identity) && same(agent, caller.agent) && same(caller.agent, lease.agent) &&
            lease.run === caller.run && lease.actor === caller.agent.id && scope.user === user && scope.turn === turn &&
            scope.session === session && scope.chat === chat && owned && a.binding.current(), "forbidden");
          return run(a, identity);
        }, undefined, stage.kind === "request" ? child : undefined, operation === "job" ? job : undefined)));
      }

      const cancel = (task: TaskId) => captured(() => recoverTask(caller, task));

      return {
        attach(work) {
          if (!producer.authenticate) return;
          check(!attached && work instanceof SeatWork && work.conversation === conversation && work.stamp &&
            (!operation || operation === work.stamp.operation), "forbidden");
          caller.role = work.stamp.operation;
          if (talk && caller.role === "lead") {
            const watch = seats.watchTalkStart?.bind(seats);
            check(watch, "forbidden");
            let start: ReturnType<typeof watch>;
            trace.watch(record => {
              if (record.agent.id !== caller.agent.id) return;
              if (record.event.kind === "agent_started") start ??= watch(caller.scope, caller.scope.turn ?? caller.run, conversation);
              if (record.event.kind === "agent_ended") {
                start?.release();
                start = undefined;
              }
            });
            work.sessionStart = () => {
              check(start, "stale");
              return start.ready();
            };
          }
          attached = work;
        },
        begin(input) {
          check(!producer.authenticate || input.loop === attached, "forbidden");
          const request = { call: input.call, fallback: input.fallback };
          const stage = { kind: "request" as const, request };
          return enter(stage, async ({ seat, service, binding, assignmentParts }, stamp) => {
            const { loop } = input;
            const { scope, origin, actor, basis, limits } = binding.lease;
            check(loop instanceof SeatWork && loop.conversation === conversation && origin.assignment && origin.attempt, "forbidden");
            const withdrawn = producer.withdrawn(binding, caller);
            bounded(withdrawn, limits.bytes);
            check(basis.sources.length <= limits.scan && withdrawn.length <= limits.scan, "overloaded");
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
            const placed = await assignmentParts?.(projection, loop.inboxPart) ?? [];
            bounded([plan, placed], limits.bytes);
            check(plan.request && plan.parts.length + placed.length <= limits.scan, "overloaded");
            const sources = new Map(basis.sources.map(ref => [key(ref), ref]));
            check(sources.size === basis.sources.length && plan.parts.every(p => sources.has(key(p.material.source))), "unknown");
            for (const { material } of placed) sources.set(key(material.source), material.source);
            const refs = [...sources.values()];
            check(refs.length <= limits.scan, "overloaded");
            const evidence = await env.evidence!.resolve(scope, structuredClone(refs), actor);
            check(evidence.status === "resolved" && evidence.sources.length === refs.length && binding.current(), "unknown");
            bounded(evidence, limits.bytes);
            const required = new Map(evidence.sources.map(m => [key(m.source), key(m)]));
            check(required.size === refs.length && refs.every(ref => required.has(key(ref))), "unknown");
            // A host may already know a wire position. If it names the
            // same field, it must agree with the actual assignment input.
            const inputs = new Map(placed.map(p => [key(p.material.source, p.position?.entry), p]));
            check(inputs.size === placed.length, "unknown");
            const declared = new Set<string>();
            for (const part of plan.parts) {
              const id = key(part.material.source, part.position?.entry);
              const actual = inputs.get(id);
              if (!actual) continue;
              check(!declared.has(id) && actual.position && same(actual.position, part.position), "stale");
              declared.add(id);
            }
            const parts = [...plan.parts, ...placed.filter(p => !declared.has(key(p.material.source, p.position?.entry)))];
            check(parts.every(part => required.get(key(part.material.source)) === key(part.material)), "unknown");
            const covered = new Set(parts.map(p => key(p.material.source)));
            for (const material of evidence.sources) {
              if (covered.has(key(material.source))) continue;
              check(material.mode === "reference", "unknown");
              parts.push({ id: key(material.source), material });
            }
            const excluded = key(withdrawn);
            const resolved = key(evidence.sources);
            const briefing = plan.briefing?.project(binding.lease, plan.request, input, now.work, projection, evidence.sources);
            history?.attach(seat.harness);
            return requestHooks(service, scope, async () => ({
              history, briefing, conversation, projection, request: plan.request, recipient: actor, basis: { ...basis, sources: refs }, work: origin, parts,
            }), run => enter(stage, async a => {
              const latest = producer.withdrawn(a.binding, caller);
              bounded(latest, a.binding.lease.limits.bytes);
              check(key(latest) === excluded, "stale");
              const checked = await a.assignmentParts?.(projection, loop.inboxPart) ?? [];
              check(same(checked, placed), "stale");
              const current = await env.evidence!.resolve(scope, structuredClone(refs), actor);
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
          const { tool } = call;
          const handler = tool.run;
          const identity = () => key(call.args, call.gateArgs, call.permission, ctx.permissions, ctx.right, tool.name,
            tool.from, tool.tier, tool.right, tool.switchable, tool.admission, ctx.agent, ctx.scope, ctx.run);
          return enter<Awaited<ReturnType<Hooks["admit"]>>>(stage, async ({ service, binding, seat }, stamp) => {
            const { scope, origin, basis, store } = binding.lease;
            bounded([call.args, call.gateArgs, call.permission, ctx.permissions], binding.lease.limits.inputBytes);
            // A restored Pi execute pass has no in-memory gate rights. Resolve
            // speak from this Team again before comparing the original identity.
            const speaker = producer.authenticate && playerSpeaker(tool, call.args);
            if (speaker && ctx.right === undefined && ctx.pi) {
              const { api } = ctx.pi;
              check(await service.taskOperation(scope, api.conversationId, api.taskId), "forbidden");
              const right = await speaker(ctx);
              check(right === "yes" && binding.current(), "forbidden");
              ctx.right = right;
            }
            const original = identity();
            const tools = producer.tools(binding, seat, { service, stamp });
            let targets: Target[] = [];
            const decision = await toolAdmission(service, scope, {
              producer: stamp,
              custody: producer.custody?.(binding.lease),
              async plan(c, op, ids) {
                const plan = await tools.plan(c, op, ids);
                bounded(plan, binding.lease.limits.bytes);
                check(plan.units.length <= binding.lease.limits.scan, "overloaded");
                targets = plan.units.map(({ target, action, bindingRev, local }) => ({ target: structuredClone(target), action, bindingRev, local }));
                check(same(plan.work, origin) && same(plan.basis, basis) && binding.current(), "forbidden");
                return plan;
              },
              async replay(admission, receipts) {
                if (producer.authenticate) check(await tools.dispatch(call, structuredClone(admission), "closed") && binding.current() &&
                  handler === tool.run && original === identity(), "forbidden");
                return tools.replay(admission, receipts);
              },
              async prepare(_, intent, action) {
                const target = targets[intent.index];
                check(target?.action === action && target.bindingRev && target.local !== undefined, "forbidden");
                const use: Effect = { kind: "effect", intent, bindingRev: target.bindingRev, action, local: target.local };
                return effect(scope, use, async a => {
                  check(sameOwner(a.binding, binding) && a.seat === seat && a.binding.lease.store === store, "forbidden");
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
                check(sameOwner(a.binding, binding) && a.binding.lease.store === store && a.seat === seat, "forbidden");
                return reconcile(s, op, a);
              }),
            })(call);
            const { admission } = decision;
            const next = { ...stage, admission };
            const args = call.gateArgs ?? call.args;
            const placement = args && typeof args === "object" && Object.hasOwn(args, "into");
            return {
              ...decision,
              settle: () => captured(() => decision.settle!()),
              gate: !placement ? undefined : invoke => enter(next, async a => {
                check(!decision.replay && admission.intents.length && a.seat === seat && handler === tool.run &&
                  original === identity(), "forbidden");
                await a.service.verify(scope, admission.basis, async (_, w) => {
                  const row = await w.operation(admission.op);
                  check(row?.phase === "dispatched" && same(row.admission, admission), "unresolved");
                  await w.verify({ scope: scope.path, reads: [], contracts: [],
                    sources: [...admission.approvals, ...admission.intents.flatMap(i => i.consentRef ? [i.consentRef] : [])] });
                });
                const owner = producer.tools(a.binding, seat, { service: a.service, stamp });
                check(await owner.dispatch(call, structuredClone(admission), "dispatched") &&
                  a.binding.current() && handler === tool.run && tool === call.tool && original === identity(), "forbidden");
                ctx.signal.throwIfAborted();
                return invoke();
              }, stamp),
              execute: invoke => enter(next, async a => {
                const owner = producer.tools(a.binding, seat, { service: a.service, stamp });
                await a.service.verify(scope, admission.basis);
                for (const fence of ctx.pi?.api.wake ? [] : admission.fences) {
                  const intent = admission.intents[fence.index]!;
                  const local = targets[fence.index]?.local;
                  check(local !== undefined, "forbidden");
                  const use: Effect = { kind: "effect", action: fence.action, bindingRev: fence.bindingRev, intent, local };
                  await effect(scope, use, async pin => {
                    check(sameOwner(a.binding, pin.binding) && pin.seat === seat && pin.binding.lease.store === store && pin.binding.lease.held(fence), "forbidden");
                  });
                }
                check(await owner.dispatch(call, structuredClone(admission), "dispatched") && a.binding.current() &&
                  handler === tool.run && tool === call.tool && original === identity(), "forbidden");
                return invoke();
              }, stamp),
              park: answer => enter(next, a => decision.park!(answer, a.service), stamp),
            };
          }).catch(async error => {
            if (ctx.pi?.api.wake) await cancel(ctx.pi.api.taskId);
            throw error;
          });
        },
        cancel,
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
  const outbox: DeliveryOutbox = {
    async pending(scope, signal) {
      const target = await producer.target(scope, "coverage");
      return bound(scope, { kind: "evidence", action: "coverage", target }, async ({ service, binding }) => {
        const packet = await service.pending(scope, signal);
        if (packet) bounded(packet, binding.lease.limits.inputBytes);
        return packet;
      }, signal);
    },
    async flush(scope, signal) {
      return flush(scope, await producer.target(scope, "publish"), signal);
    },
  };
  return { env, talkEnv: deps.talkEnv, api, runner, record, effect, recover, recoverTask, flush, outbox };
}
