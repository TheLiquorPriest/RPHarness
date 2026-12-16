// §5.contracts. The same authenticated producer that enrolled the Pi call
// supplies destination facts. A tool argument can select only within that grant.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ReplyOwner } from "./stock-reply";
import { LiveDoc, NestedCallDoc, type TaskId, type Tx, type ToolTaskCheckpoint, type ToolTaskInput } from "@earendil-works/pi-durable";
import type { AuthorityLease, AuthorityUse, Check, ContractGrant as Grant, EffectIntent, Environment, JsonValue, Receipt, Ref,
  ToolAdmission, TrustedChatScope, TrustedRunScope, TrustedScope } from "../contract";
import { definitionRef, fits, hash } from "../artifacts/declarations";
import { fenceId } from "../artifacts/fences";
import { bookAt, inspect } from "../artifacts/bindings";
import { workflowRef } from "../files/workflows";
import type { WorkflowDeps } from "../tools/base/workflow";
import { Context, receipts, requireThat } from "../artifacts/store";
import type { Seats } from "../durable/seats";
import { Budget, bounded, effect, key, snapshot } from "../evidence/storage";
import type { Operation } from "../evidence/operations";
import { type EvidenceTransaction, requestGeneration } from "../evidence/transaction";
import { CONTRACT_TOOLS, contractTools, type ContractCall, type ContractToolsDeps } from "../tools/artifact";
import type { OwnTool } from "../tools/kit";
import { boundFacts, owns, type WindowFacts } from "../windows/authority";
import { memberOf } from "../windows/kept";
import type { WindowReaderDeps } from "../windows/api";
import { type WindowPlan, type WindowUnit } from "../windows/checkpoint";
import type { Seat } from "../windows/storage";
import { type Binding, named, observePinned, same, sameScope } from "./authority";
import { artifactTarget } from "./authority-artifacts";
import { stockArtifacts } from "./stock-artifacts";
import type { StockEvidence } from "./stock-evidence";
import { custody, type Destination, toolCheckpoint } from "./stock-producer";
import { stockWindows, type WindowProducer } from "./stock-windows";

type ArtifactUse = Extract<AuthorityUse, { kind: "artifact" }>;
type RunTools = Pick<ContractToolsDeps, "guidance" | "reach" | "texts">;
export type ContractMount = {
  configured(): Promise<void>;
  workflow: NonNullable<WorkflowDeps["admit"]>;
  tools(run: RunTools): OwnTool[];
  window(tool: OwnTool): OwnTool;
};

export function artifactUnit(scope: TrustedRunScope, op: string, name: string, args: JsonValue, action: string) {
  const resolved = hash([name, args]);
  const id = key(scope, op, 0, resolved);
  const target: Ref = { kind: "artifact-effect", id, space: scope.path.space, rev: key(op, 0), digest: resolved };
  return { action, kind: action, resolved, target };
}

function owned(ref?: Ref) {
  return ref?.kind === "artifact-effect" || ref?.kind === "window-effect";
}

export function mountContracts(env: Environment, seats: Seats, closing: () => boolean,
  readers: Pick<WindowReaderDeps, "line" | "earlierTurns">, reply?: ReplyOwner, deliver?: WindowProducer["tell"]) {
  const authority = env.authority!;
  const port = authority.producer;
  const facet = port?.contractTools;
  const choose = facet?.choose;
  const observe = facet?.observePinned;
  const lookup = facet?.current;
  const step = facet?.enter;
  const writer = facet?.writer;
  const carry = facet?.carry;
  const { owner, durable, evidence: service } = env;
  const session = owner?.live;
  const acquire = authority.acquire;
  const registration = facet && structuredClone(facet.registration);
  if (facet !== undefined) {
    // Validate before attaching a participant. An absent facet is opt-out.
    requireThat(registration?.rights && registration.policy && typeof facet.current === "function" &&
      typeof facet.enter === "function" && (choose === undefined || typeof choose === "function") &&
      (observe === undefined || typeof observe === "function"), "forbidden");
    const { rights, policy } = registration;
    for (const name of [...CONTRACT_TOOLS, "window", "window_write"]) {
      requireThat(named(rights[name as keyof typeof rights]), "forbidden");
    }
    for (const name of ["artifact_create", "artifact_revise", "artifact_lock", "artifact_amend", "artifact_sign",
      "artifact_share", "artifact_bind", "contract_rebind", "window_write"] as const) {
      const rule = policy[name];
      requireThat(named(rule?.lane) && Array.isArray(rule.actions) && rule.actions.length &&
        [...rule.actions].every(named) && new Set(rule.actions).size === rule.actions.length, "forbidden");
    }
  }
  const bound = new WeakMap<Binding, Grant>();
  const seated = new WeakMap<Binding, Seat>();
  let evidence: StockEvidence | undefined;
  const live = () => !closing() && env.authority === authority && authority.producer === port &&
    !!facet && port?.contractTools === facet && facet.choose === choose && same(registration, facet.registration) &&
    (observe === undefined || facet.observePinned === observe && facet.current === lookup && facet.enter === step &&
      facet.writer === writer && facet.carry === carry && authority.acquire === acquire &&
      env.owner === owner && owner?.live === session && env.durable === durable && !durable?.readOnly && env.evidence === service);
  function current() {
    const g = facet?.current();
    requireThat(g && live() && g.current(), "forbidden");
    return g;
  }
  // A nested use can have its own checkpoint. It cannot silently replace
  // the enrolled owner, release frontier or directory pinned by its caller.
  function identity(g: Grant | AuthorityLease) {
    // A page reader has no running agent. JSON arrays need explicit empty slots.
    return [g.scope, g.store, g.root, g.origin, g.actor, g.agent ?? null, g.run ?? null, g.basis, g.limits];
  }
  const stamp = (v: Grant | AuthorityLease) => hash([identity(v), v.use, v.checkpoint]);
  const transitions = new AsyncLocalStorage<readonly string[]>();
  function inside<T>(g: Grant, use: AuthorityUse, run: () => Promise<T>) {
    const next = current();
    requireThat(same(next.use, use) && same(identity(next), identity(g)), "forbidden");
    const path = transitions.getStore();
    requireThat(!path || path.at(-1) === stamp(g), "forbidden");
    return transitions.run([...(path ?? [stamp(g)]), stamp(next)], run);
  }
  function pin(g: Grant, binding?: Binding) {
    const lease = binding?.lease ?? g;
    const { scan, bytes } = lease.limits;
    const directory = (v: Grant) => {
      requireThat(v.entries.length <= scan, "forbidden");
      bounded(v.entries, bytes);
      return hash([identity(v), v.entries, v.role]);
    };
    const initial = stamp(lease);
    requireThat(initial === stamp(g), "forbidden");
    const digest = directory(g);
    if (observe && facet) {
      const { current, entries, field, visible, writable, witness, permits, window, reply, pin, importWindow } = g;
      const held = binding?.current;
      const intact = () => live() && (!binding || binding.lease === lease && binding.current === held) &&
        g.current === current && g.entries === entries && g.field === field && g.visible === visible &&
        g.writable === writable && g.witness === witness && g.permits === permits && g.window === window &&
        g.reply === reply && g.pin === pin && g.importWindow === importWindow &&
        initial === stamp(g) && digest === directory(g);
      return () => {
        try {
          const path = transitions.getStore();
          if (path && !path.includes(initial) || !intact()) return false;
          const active = observePinned(facet, observe, g, binding);
          return !!active && typeof active.current === "function" && path === transitions.getStore() &&
            intact() && (path?.at(-1) ?? initial) === stamp(active) && digest === directory(active);
        } catch { return false; }
      };
    }
    return () => {
      const path = transitions.getStore();
      const active = facet?.current();
      return !!active && live() && active.current() && g.current() && (!binding || binding.current()) &&
        initial === stamp(g) && (path ? path.at(-1) === stamp(active) && path.includes(initial) :
          initial === stamp(active)) &&
        digest === directory(g) && digest === directory(active);
    };
  }
  const scope: WindowProducer["scope"] = (where, by) => {
    const g = current();
    requireThat(g.scope.chat && (!by || same(g.agent, by)) && same(g.scope.user, where.user) &&
      g.scope.chat === where.chat && g.scope.session === where.session && g.scope.turn === where.turn, "forbidden");
    return g.scope as TrustedChatScope;
  };
  async function enter<T>(s: TrustedScope, use: AuthorityUse, run: () => Promise<T>): Promise<T> {
    const g = current();
    const valid = pin(g);
    requireThat(facet && sameScope(g.scope, s), "forbidden");
    let open = true;
    let entered = false;
    let result: { value: T } | undefined;
    try {
      await facet.enter(structuredClone(use), () => inside(g, use, async () => {
        requireThat(open && !entered, "forbidden");
        entered = true;
        const next = current();
        const authorized = pin(next);
        requireThat(same(next.use, use) && authorized() && valid(), "forbidden");
        const value = await run();
        requireThat(authorized() && valid(), "forbidden");
        result = { value };
        return value;
      }));
    } finally {
      open = false;
    }
    requireThat(result && valid(), "forbidden");
    return result.value;
  }
  const producer: WindowProducer = {
    ...readers, scope, detail: s => s, enter,
    facts(binding) {
      const g = bound.get(binding) ?? current();
      bound.set(binding, g);
      const valid = pin(g, binding);
      const facts: WindowFacts = { scope: g.scope, store: g.store, entries: g.entries, current: valid, seat: () => seated.get(binding),
        field: (t, row) => g.field(t, row), visible: ref => g.visible(ref),
        writable: (t, r) => g.writable(t, r), witness: (t, p) => g.witness?.(t, p),
        pin: (t, r, f, held) => g.pin?.(t, r, f, held) === true };
      return observe ? boundFacts(binding, facts) : facts;
    },
    role(where, by, name) {
      if (!live() || !facet?.current()) return;
      scope(where, by);
      const g = current();
      const valid = pin(g);
      const entry = g.entries.find(e => e.target.name === name || e.aliases.includes(name));
      if (entry?.target.state !== "active" || !entry.rights.includes("read")) return;
      const m = entry.members.find(m => m.who === memberOf(by));
      return m && g.field(entry.target, { section: "members", ...m }) && valid() ? m.as : undefined;
    },
    unit: windowWrite,
    reply(where) { requireThat(reply && live(), "forbidden"); return reply.reply(where); },
    async settled(where) { await reply?.settled(where); },
    projection(binding) {
      const valid = pin(current(), binding);
      return { places: s => env.files.places(s), readBytes: (...a) => env.files.readBytes(...a),
        write: (...a) => { requireThat(valid(), "forbidden"); return env.files.write(...a); } };
    },
    tell: (action, cut, receipt) => deliver?.(action, cut, receipt) ?? Promise.resolve(false),
  };
  const windows = stockWindows(env, seats, producer);
  const stock = stockArtifacts(env, seats, facet ? {
    windows(binding, hold) {
      const bridge = windows.hooks.windows(binding, hold);
      return { ...bridge, visible: ref => bridge.visible(ref) || !!reply?.visible(binding, ref) };
    },
    seated(binding, seat) { seated.set(binding, seat); },
    confirmed: (binding, i, receipt, tx) => {
      const seat = seated.get(binding);
      requireThat(seat && owns(seat, tx), "forbidden");
      if (reply?.confirmed(binding, tx, i, receipt)) return Promise.resolve(true);
      return proof(binding, seat, tx, i, receipt);
    },
  } : {});

  async function proof(binding: Binding, seat: Seat, tx: Tx, intent: EffectIntent, receipt: Receipt) {
    const { scope: s } = binding.lease;
    const ref = receipt.destinationRef;
    if (!owned(ref) || !ref || ref.id !== intent.target || receipt.op !== intent.op || receipt.index !== intent.index ||
      receipt.attempt !== intent.origin.attempt || receipt.state !== "committed" || !same(receipt.changes, [ref]) ||
      !same(receipt.resultRefs, [ref]) || !binding.current() || !owns(seat, tx)) return false;
    if (ref.kind === "window-effect") return windows.hooks.proof(binding, seat, intent, receipt, tx);
    const ns = hash([s.host, s.user, s.chat, s.path.space, s.path.branch]);
    const memo = (await tx.doc(receipts, hash([ns, intent.op]), null)).data as { reply?: { receipt?: Receipt } } | null;
    const original = memo?.reply?.receipt;
    return original?.state === "committed" && original.op === intent.op && original.index === intent.index &&
      original.attempt === receipt.attempt && same(original.prior, receipt.prior) && ref.id === key(s, intent.op, 0, ref.digest) &&
      ref.rev === key(intent.op, 0) && binding.current();
  }

  // Evidence asks synchronously. Only an exact receipt just verified against
  // the owning Pi document may be used, scoped to this writer or reader lease.
  const staged = new WeakMap<Tx, string>();
  const checked = new WeakMap<Binding, (digest: string) => boolean>();
  type Paired = Parameters<Parameters<typeof stock.effect>[3]>[0];
  const paired = new WeakMap<Binding, Paired>();
  const approvals = new WeakMap<Binding, (ref: Ref) => boolean>();
  const denied = new WeakMap<Binding, string>();
  function destination(binding: Binding, seat: Seat): Destination {
    const { scope: s, use, store, limits } = binding.lease;
    return {
      approved: ref => approvals.get(binding)?.(ref) === true,
      async local(op, index) {
        const row = await snapshot(seat, new Budget(limits))<Operation>(effect, key(store, "operation", op));
        const target = row?.targets[index];
        if (!target?.local || !owned(target.target)) return false;
        requireThat(row && same(row.admission.scope, s) && row.fact.custody === custody(binding.lease) &&
          binding.current() && live(), "forbidden");
        return true;
      },
      async prepare(scope, intent, action) {
        return stock.effect(scope, intent, action, async v => {
          requireThat(v.seat === seat && use.kind === "effect" && use.local && same(v.binding.lease.use, use) &&
            custody(binding.lease) === custody(v.binding.lease) && binding.current(), "forbidden");
          const result = await v.commits.prepare(scope, intent, action);
          if (!result.prepared) denied.set(binding, fenceId(scope, intent, action, use.bindingRev));
          return result;
        });
      },
      async refused(_, id) { return binding.current() && denied.get(binding) === id; },
      async reconcile(scope, intent, action, id, mode) {
        const d = await stock.recover(scope, intent.op, intent.index, async () =>
          mode === "cancel" || await port?.aborted?.(structuredClone(intent)) === true);
        requireThat(d && d.fence === id && binding.current(), "unresolved");
        return d;
      },
      async inspect(tx, w, op) {
        const row = await w.operation(op);
        if (!row?.targets.some(t => owned(t.target))) return;
        const grant = current();
        const valid = pin(grant, binding);
        const set = new Set<string>();
        for (const intent of row.admission.intents) {
          const target = row.targets[intent.index]!;
          if (!owned(target.target)) continue;
          const receipt = await w.recoveryReceipt(intent);
          if (receipt.state !== "committed") continue;
          requireThat(same(target.target, receipt.destinationRef) && await proof(binding, seat, tx, intent, receipt) &&
            grant.permits(row.admission, "disclosure") && valid(), "forbidden");
          set.add(hash([intent, receipt]));
        }
        checked.set(binding, digest => set.has(digest) && grant.permits(row.admission, "disclosure") && valid());
      },
      confirms(scope, p, tx) {
        if (!tx || !owns(seat, tx) || !sameScope(scope, s) || !binding.current() || !live()) return false;
        if ("cut" in p) return !!reply?.cut(binding, tx, p.cut);
        if (!("receipt" in p)) return false;
        const digest = hash([p.intent, p.receipt]);
        return staged.get(tx) === digest || checked.get(binding)?.(digest) === true;
      },
      async decide(scope, fence, decision, tx) {
        const v = paired.get(binding);
        requireThat(v && v.seat === seat && v.binding.current() && binding.current() && owns(seat, tx), "forbidden");
        await v.commits.decide(scope, fence, decision, { tx, seat, auth: v.auth, scope });
      },
    };
  }

  type Active = Parameters<Parameters<StockEvidence["record"]>[2]>[0];
  type Participant<T> = (a: Active, g: Grant, valid: () => boolean) => Promise<T>;
  function recording<T>(admission: ToolAdmission, run: Participant<T>) {
    const g = current();
    const { scope: s, work, basis } = admission;
    requireThat(evidence && g.use.kind === "evidence" && g.use.action === "record" && sameScope(g.scope, s) &&
      same(g.origin, work) && same(g.basis, basis) && g.run === work.run && g.agent, "forbidden");
    return evidence.record(s, g.use.target, async a => {
      const valid = pin(g, a.binding);
      bound.set(a.binding, g);
      requireThat(valid(), "forbidden");
      return run(a, g, valid);
    });
  }

  function writing<T>(admission: ToolAdmission, index: number, run: Participant<T>) {
    const intent = admission.intents[index];
    const fence = admission.fences.find(f => f.index === index);
    requireThat(intent && intent.index === index, "forbidden");
    return recording(admission, (a, g, valid) => {
      const allowed = () => g.permits(admission, "effect") && valid();
      requireThat(allowed(), "forbidden");
      if (!fence) return run(a, g, allowed);
      // The record lease holds the producer's approval proofs. Only the
      // references already verified for this unit cross into its effect.
      const proofs = port?.record()?.proofs ?? [];
      requireThat(proofs.length <= g.limits.scan, "forbidden");
      const required = [...admission.approvals, ...intent.consentRef ? [intent.consentRef] : []];
      const signed = new Set(proofs.map(hash));
      const approved = new Set(required.map(hash).filter(value => signed.has(value)));
      const use = { kind: "effect" as const, intent, action: fence.action, bindingRev: fence.bindingRev, local: true };
      return evidence!.effect(admission.scope, use, active => inside(g, use, () => stock.effect(admission.scope, intent, fence.action, async v => {
        const grant = current();
        const held = pin(grant, active.binding);
        const check = () => grant.permits(admission, "effect") && active.binding.lease.held(fence) &&
          allowed() && held() && v.binding.current();
        requireThat(check() && a.seat === active.seat && v.seat === a.seat && same(v.binding.lease.use, use) &&
          custody(a.binding.lease) === custody(active.binding.lease) &&
          custody(a.binding.lease) === custody(v.binding.lease), "forbidden");
        approvals.set(active.binding, ref => approved.has(hash(ref)) && check() && grant.visible(ref));
        paired.set(active.binding, v);
        bound.set(active.binding, grant);
        return run(active, grant, check);
      })));
    });
  }

  async function checkpoint(w: EvidenceTransaction, tx: Tx, a: Active, admission: ToolAdmission,
    call?: Omit<ContractCall, "tool" | "args"> & { tool: ContractCall["tool"] | "workflow"; args: unknown }) {
    const row = await w.operation(admission.op);
    const { lease } = a.binding;
    requireThat(row?.phase === "dispatched" && same(row.admission, admission) && owns(a.seat, tx) &&
      row.fact.custody === custody(lease) && admission.invocation === key(lease.scope, row.fact.conversation, row.fact.task),
      "forbidden");
    const { fact } = row;
    const point = await toolCheckpoint(tx, fact.conversation, fact.task as TaskId, fact.tool, fact.call, lease.limits.scan, fact.parent);
    // Pi runs a discovered tool as its own task. Only the caller-facing
    // context uses the parked tool_use call id, never the child's admission.
    const found = call && fact.parent?.keyDigest === key("found") ? fact.parent : undefined;
    if (found) {
      const input = point.task.input as ToolTaskInput;
      const api = a.seat.current()?.api;
      requireThat(input.kind === "nested" && input.key === "found" && input.call.name === fact.tool &&
        point.task.owner === input.parent && !a.seat.closing && api?.taskId === fact.task &&
        api.conversationId === fact.conversation && api.callId === fact.call && api.parent?.taskId === input.parent &&
        api.parent.callId === input.parentCallId && api.parent.key === input.key &&
        admission.parent === key(lease.scope, fact.conversation, input.parent), "forbidden");
      const carrier = await tx.task(input.parent);
      const op = carrier?.memos?.["rph.effect.op"];
      const generation = await requestGeneration(tx, fact.conversation);
      requireThat(carrier?.kind === "pi.tool" && !carrier.abortRequested && carrier.owner === generation.task &&
        carrier.conversationId === fact.conversation && typeof op === "string" && op !== admission.op &&
        carrier.state.status === "waiting" && carrier.state.on.length === 1 && carrier.state.on[0] === fact.task, "forbidden");
      const model = carrier.input as ToolTaskInput;
      const cp = carrier.state.checkpoint as ToolTaskCheckpoint;
      const owner = await w.operation(op);
      requireThat(model.kind === "model" && !model.unoffered && model.callId === input.parentCallId &&
        cp.phase === "parked" && cp.replay === "safe" && (cp.tool ?? "tool_use") === "tool_use" &&
        typeof cp.arguments.name === "string" && cp.arguments.name.trim() === fact.tool, "forbidden");
      // The carrier retains the original arguments. Its nested Pi input is
      // the schema-checked form, before the child's own execution hooks.
      requireThat(fact.argsDigest === key(point.checkpoint.arguments, input.call.arguments) &&
        owner?.phase === "dispatched" && owner.fact.tool === "tool_use" && !owner.fact.parent &&
        owner.fact.call === input.parentCallId && owner.fact.task === input.parent && owner.fact.conversation === fact.conversation &&
        owner.fact.identity === carrier.memos?.["rph.effect.identity"] && owner.fact.custody === fact.custody &&
        owner.fact.argsDigest === key(cp.arguments) && owner.admission.invocation === admission.parent &&
        !owner.admission.parent && same(owner.admission.work, admission.work) && same(owner.admission.basis, admission.basis) &&
        owner.parked && "task" in owner.parked && owner.parked.task === fact.task, "forbidden");
      const live = await tx.doc(LiveDoc, fact.conversation);
      requireThat(live.tools && live.tools.length <= lease.limits.scan, "unresolved");
      const slot = live.tools.find(t => t.taskId === input.parent);
      const child = live.nestedTools?.find(t => t.taskId === fact.task);
      const link = await tx.doc(NestedCallDoc, input.parent, input.key, null);
      requireThat(slot?.status === "waiting" && slot.callId === input.parentCallId && slot.name === "tool_use" &&
        !slot.unoffered && child?.parentTaskId === input.parent && child.parentCallId === input.parentCallId &&
        child.name === fact.tool && same(child.arguments, point.checkpoint.arguments) &&
        link.kind === "nested" && link.taskId === fact.task && link.result === undefined, "forbidden");
    }
    if (fact.tool === "reply_edit" || fact.tool === "reply_release")
      requireThat(key(point.checkpoint.arguments) === fact.argsDigest, "forbidden");
    requireThat(point.task.memos?.["rph.effect.identity"] === fact.identity &&
      point.task.memos?.["rph.effect.op"] === admission.op && (!call || !call.signal.aborted &&
      (found ? found.call : fact.call) === call.callId && fact.tool === call.tool && same(point.checkpoint.arguments, call.args) &&
      same(lease.agent, call.agent) && lease.run === call.run), "forbidden");
    await w.verify(admission.basis);
    await w.verify({ scope: lease.scope.path, reads: [], contracts: [], sources: [lease.scope.grant, ...admission.approvals,
      ...admission.intents.flatMap(i => i.consentRef ? [i.consentRef] : [])] });
    requireThat(a.binding.current() && (!found || !a.seat.closing && a.seat.current()?.api.taskId === fact.task), "forbidden");
    return row;
  }

  function artifact<T>(s: TrustedScope, action: ArtifactUse["action"], args: unknown[], run: () => Promise<T>) {
    return enter(s, { kind: "artifact", action,
      target: artifactTarget(s.path.space, s.generation, action, args, current().role) }, run);
  }

  // A configured selection and a choice made in a tool have the same
  // authority: the current Pi book for this work, including explicit emptiness.
  async function selection(g: Grant, requested?: Ref) {
    const { scope: s, origin: work } = g;
    requireThat(!("root" in work), "forbidden");
    const page = { limit: 1 };
    const result = await artifact(s, "bindings", [work, page], () => stock.contracts.bindings(s, work, page));
    requireThat(!result.unavailable && !result.gaps.length, "unresolved");
    if (result.bindingRev === null) return;
    const row = result.items[0];
    requireThat(row && row.rev === result.bindingRev && same(row.work, work) && same(row.basis, g.basis) &&
      (!requested || same(row.workflow, requested)) && g.basis.contracts.some(r => same(row.workflow, r)), "stale");
    const r = await artifact(s, "resolve", [row.workflow], () => stock.contracts.resolve(s, row.workflow));
    requireThat(r.status === "resolved" && same(r.source, row.workflow) && r.digest === row.contractDigest &&
      (row.state === "empty") === !r.effective.uses.length, "changed_definition");
    return { work, rev: row.rev, source: r.source, uses: r.effective.uses };
  }

  async function withSelection<T>(g: Grant, source: Ref | undefined, action: string | undefined,
    run: (verify: (seat: Seat, tx: Tx) => Promise<Check | undefined>) => Promise<T>) {
    const valid = pin(g);
    const s = g.scope;
    const selected = await selection(g, source);
    requireThat(selected && valid(), "unresolved");
    const { work, rev, uses } = selected;
    const needed = action !== undefined && uses.some(u => u.before.includes(action));
    const method = needed ? "check" : "bindings";
    const args = needed ? [work, action, rev] : [work, { limit: 1 }];
    return artifact(s, method, args, () => stock.action(s, method, args, async (v, seat) => {
      const registry = await v.options.port.registry(s);
      return run(async (held, tx) => {
        requireThat(valid() && v.binding.current() && held === seat && owns(seat, tx), "forbidden");
        const ctx = new Context(v.options, s, v.auth, v.options.limits(s), seat, tx);
        const check = needed ? (await inspect(ctx, registry, work, action, rev)).check : undefined;
        if (!needed) await bookAt(ctx, work, rev);
        requireThat(valid() && v.binding.current(), "forbidden");
        return check?.status === "satisfied" ? undefined : check;
      });
    }));
  }

  function draft<T>(g: Grant, action: "draft.accept" | "draft.edit",
    run: (verify: (seat: Seat, tx: Tx) => Promise<void>) => Promise<T>) {
    return withSelection(g, undefined, action, verify => run(async (seat, tx) => {
      requireThat(!await verify(seat, tx), "forbidden");
    }));
  }

  async function windowWrite<T>(admission: ToolAdmission, action: WindowPlan["action"], run: (unit: WindowUnit) => Promise<T>) {
    const g = current();
    const { scope: s, op } = admission;
    requireThat(admission.intents.length <= g.limits.scan && g.permits(admission, "admission"), "forbidden");
    const matches = admission.intents.flatMap(({ index }) => {
      const selected = g.window?.(op, index);
      return selected && selected.plan.index === index && same(selected.plan.action, action) ? [structuredClone(selected)] : [];
    });
    requireThat(matches.length === 1, "forbidden");
    const selected = matches[0]!;
    const { plan } = selected;
    const before = reply && s.chat && g.entries.some(e => e.target.id === plan.id && e.target.name === "reply")
      ? await reply.refresh(s as TrustedChatScope) : undefined;
    const result = writing(admission, plan.index, (a, grant, valid) => {
      const allowed = () => same(selected, grant.window?.(op, plan.index)) && valid();
      requireThat(allowed(), "forbidden");
      const unit: WindowUnit = {
        ...a, plan, outputDigest: selected.outputDigest,
        invocation: admission.invocation, checkpoint: grant.checkpoint,
        async stage(tx, intent, receipt) {
          const row = await checkpoint(a.service.transaction(s, tx), tx, a, admission);
          requireThat(row.targets[plan.index]?.local !== false && allowed(), "forbidden");
          staged.set(tx, hash([intent, receipt]));
        },
        async settle() { return allowed(); },
      };
      const edit = plan.artifact;
      if (!edit) {
        if (!before || !reply) return run(unit);
        requireThat(action.kind === "write", "forbidden");
        const kind = before.value.parts.some(p => p.name === action.part) ? "draft.edit" : "draft.accept";
        requireThat(before.value.window?.rev === plan.expected, "stale");
        return draft(grant, kind, verify => run({ ...unit, draft: async (e, ...rest) => {
          await verify(e.seat, e.tx);
          return reply.draft(e, ...rest);
        } }));
      }
      return artifact(s, edit.kind, [edit.input], () => stock.action(s, edit.kind, [edit.input], async (view, seat) => {
        requireThat(seat === a.seat && view.binding.current() && allowed(), "forbidden");
        return run({ ...unit, artifact: { auth: view.auth, inTransaction: view.service.inTransaction },
          async settle() { return allowed() && view.binding.current(); } });
      }));
    });
    if (!reply || !before) return result;
    const where = s as TrustedChatScope;
    return reply.track(where, async () => {
      const value = await result;
      await reply.refresh(where);
      return value;
    });
  }

  const calls = new WeakMap<ContractCall, () => boolean>();
  const authorize: ContractToolsDeps["authorize"] = async (call, phase) => {
    const { admission } = call;
    if (phase === "admission") calls.set(call, pin(current()));
    const original = calls.get(call);
    if (!original?.() || call.signal.aborted) return "forbidden";
    return recording(admission, async (a, g, valid) => {
      await a.service.commit(admission.scope, (w, tx) => checkpoint(w, tx, a, admission, call));
      return g.permits(admission, phase) && original() && valid() ? "authorized" as const : "forbidden" as const;
    });
  };

  type Writers = Parameters<Parameters<ContractToolsDeps["withWriter"]>[1]>[0];
  const withWriter: ContractToolsDeps["withWriter"] = async (call, write) => {
    const { admission } = call;
    const { op } = admission;
    let committed: Receipt | undefined;
    async function change<T extends { ok: boolean; receipt: Receipt }>(requested: TrustedScope, action: keyof Writers,
      args: unknown[], apply: (api: Writers) => Promise<T>) {
      const s = admission.scope;
      requireThat(sameScope(requested, s), "forbidden");
      return writing(admission, 0, (a, _, valid) => artifact(s, action, args, () =>
        stock.action(s, action, args, async (view, seat) => {
          const allowed = () => !call.signal.aborted && calls.get(call)?.() && valid() && view.binding.current();
          requireThat(seat === a.seat && allowed(), "forbidden");
          const result = await seat.harness.commit(async tx => {
            const w = a.service.transaction(s, tx);
            const row = await checkpoint(w, tx, a, admission, call);
            const target = row.targets[0];
            requireThat(target && target.local !== false, "forbidden");
            const unit = artifactUnit(s, op, call.tool, call.args, target.action);
            const intent = admission.intents[0]!;
            requireThat(same(target.target, unit.target) &&
              intent.kind === unit.kind && intent.argsDigest === key(row.fact.identity, row.fact.argsDigest, unit.resolved,
                target, key(admission.approvals)) && allowed(), "forbidden");
            const before = await w.recoveryReceipt(intent);
            requireThat(before.state === "pending", "conflict");
            const ns = hash([s.host, s.user, s.chat, s.path.space, s.path.branch]);
            const memo = await tx.doc(receipts, hash([ns, op]), null);
            requireThat(!memo.data, "conflict");
            const value = await apply(view.service.inTransaction({ tx, seat, auth: view.auth, scope: s }));
            const saved = (await tx.doc(receipts, hash([ns, op]), null)).data as { digest: string; reply: T } | null;
            const request = action === "rebind" ? ["rebind", args[1], args[2]] : { kind: action, input: args[0] };
            requireThat(value.ok && value.receipt.state === "committed" && saved?.digest === hash([s, request]) &&
              same(saved.reply, value) && allowed(), "unresolved");
            const changes = [unit.target];
            const outcome = { state: "committed" as const, prior: value.receipt.prior, changes, resultRefs: changes,
              destinationRef: unit.target };
            const receipt = { ...value.receipt, ...outcome, seq: String(BigInt(await w.high()) + 1n) as Receipt["seq"] };
            requireThat(await proof(a.binding, seat, tx, intent, receipt), "forbidden");
            staged.set(tx, hash([intent, receipt]));
            const actual = await w.finish(intent, before.seq, outcome);
            requireThat(same(receipt, actual) && allowed(), "forbidden");
            return { ...value, receipt: actual };
          }, seat.own);
          committed = result.receipt;
          return result;
        })));
    }
    try {
      return await write({
        create: (s, i) => change(s, "create", [i], api => api.create(s, i)),
        revise: (s, i) => change(s, "revise", [i], api => api.revise(s, i)),
        lock: (s, i) => change(s, "lock", [i], api => api.lock(s, i)),
        amend: (s, i) => change(s, "amend", [i], api => api.amend(s, i)),
        sign: (s, i) => change(s, "sign", [i], api => api.sign(s, i)),
        share: (s, i) => change(s, "share", [i], api => api.share(s, i)),
        bind: (s, i) => change(s, "bind", [i], api => api.bind(s, i)),
        rebind: (s, id, rev, input) => change(s, "rebind", [id, rev, input], api => api.rebind(s, id, rev, input)),
      });
    } catch (error) {
      if (!committed) throw error;
      return { status: "uncertain", error: true, receipt: committed };
    }
  };

  const mount: ContractMount | undefined = registration && {
    async configured() {
      const g = current();
      const valid = pin(g);
      requireThat((await selection(g) || choose) && valid(), "unresolved");
    },
    async workflow(ctx, workflow, args, choice, phase) {
      const { admission, agent, run, signal, callId } = ctx;
      requireThat(admission && !admission.intents.length && !admission.parent, "forbidden");
      return recording(admission, async (a, g, valid) => {
        const { scope: s } = admission;
        const source = workflowRef(s.path.space, workflow);
        const verify = (w: EvidenceTransaction, tx: Tx) => checkpoint(w, tx, a, admission,
          { agent, run, signal, callId, args, admission, tool: "workflow" });
        requireThat(g.basis.contracts.some(ref => same(source, ref)) && g.permits(admission, "admission"), "forbidden");
        await a.service.commit(s, verify);
        requireThat(valid() && g.permits(admission, "effect"), "forbidden");
        if (choice && choose) await choose.call(facet, structuredClone(admission), structuredClone(source));
        requireThat(valid() && !signal.aborted, "forbidden");
        const refused = await withSelection(g, source, phase && "phase." + phase, check =>
          a.service.commit(s, async (w, tx) => {
            await verify(w, tx);
            return check(a.seat, tx);
          }));
        requireThat(valid() && g.permits(admission, "disclosure") && !signal.aborted, "forbidden");
        return refused;
      });
    },
    window(tool) {
      const { policy, rights } = registration;
      if (tool.name === "window") return { ...tool, right: rights.window };
      const { actions, lane } = policy.window_write;
      return { ...tool, right: rights.window_write, tier: "write", lane,
        admission: { actions: [...actions], recovery: "receipt" } };
    },
    tools(run) {
      const { rights, policy } = registration;
      return contractTools({
        ...run, rights, policy: structuredClone(policy), host: env.id, authorize, withWriter, definitionRef,
        fits(s, args) {
          const g = current();
          return sameScope(s, g.scope) && fits(args, g.limits);
        },
        async workflowSource(s, name) {
          const g = current();
          requireThat(sameScope(s, g.scope), "forbidden");
          return g.basis.contracts.find(r => r.kind === "workflow" && r.id === name);
        },
        artifacts: {
          list: (s, ...p) => artifact(s, "list", p, () => stock.artifacts.list(s, ...p)),
          read: (s, ...p) => artifact(s, "read", p, () => stock.artifacts.read(s, ...p)),
          history: (s, ...p) => artifact(s, "history", p, () => stock.artifacts.history(s, ...p)),
          diff: (s, ...p) => artifact(s, "diff", p, () => stock.artifacts.diff(s, ...p)),
          attestations: (s, ...p) => artifact(s, "attestations", p, () => stock.artifacts.attestations(s, ...p)),
          definitionAt: (s, ...p) => artifact(s, "definitionAt", p, () => stock.artifacts.definitionAt(s, ...p)),
        },
        contracts: {
          resolve: (s, ...p) => artifact(s, "resolve", p, () => stock.contracts.resolve(s, ...p)),
          bindings: (s, ...p) => artifact(s, "bindings", p, () => stock.contracts.bindings(s, ...p)),
          check: (s, ...p) => artifact(s, "check", p, () => stock.contracts.check(s, ...p)),
        },
      });
    },
  };
  if (facet && reply) reply.connect({
    current, live, stock, windows, facet, pin, draft,
    async checkTool(a, tx, admission, tool, call) {
      const { scope } = a.binding.lease;
      const row = await checkpoint(a.service.transaction(scope, tx), tx, a, admission);
      requireThat(row.fact.tool === tool && row.fact.call === call && sameScope(scope, admission.scope) &&
        same(a.binding.lease.origin, admission.work) && same(a.binding.lease.basis, admission.basis) &&
        admission.intents.length === 0, "forbidden");
    },
    create(s, input, run) {
      return artifact(s, "create", [input], () => stock.action(s, "create", [input], (view, seat) =>
        run(async (tx, root) => {
          requireThat(seat === root && view.binding.current() && owns(seat, tx), "forbidden");
          const api = view.service.inTransaction({ seat, scope: s, tx, auth: view.auth });
          const result = await api.create(s, input);
          requireThat(result.ok && view.binding.current(), "forbidden");
          return result.revision.parts;
        })));
    },
    record: (s, target, run) => {
      requireThat(evidence, "forbidden");
      return evidence.record(s, target, run);
    },
    effect(s, use, run) {
      const g = current();
      requireThat(evidence, "forbidden");
      return evidence.effect(s, use, a => inside(g, use, () => run(a)));
    },
  });
  return { stock, windows, destination: facet ? destination : undefined, mount,
    connect(service: StockEvidence) { requireThat(!evidence); evidence = service; } };
}
