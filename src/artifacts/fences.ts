// §5.contracts, §5.recovery. The Pi participant pins the selected revisions in the
// same session as their writers. Only the owning commit can decide an effect.
import { createHash } from "node:crypto";
import type { AcceptedPart, Check, ContractFences, EffectIntent, Fence, FenceDecision, Ref, ReplySink, TrustedScope } from "../contract";
import { discloseReceipt } from "./disclosure";
import { inspect } from "./bindings";
import { fits, hash } from "./declarations";
import { access, authorized, type Context, current, type Existing, heads, type Options, negatives, pins, Refusal, requireThat, type Reservation, reservations, revisions, same } from "./store";

type Reply = Awaited<ReturnType<ContractFences["prepare"]>>;
type Prepared = Extract<Reply, { prepared: true }> | { prepared: false; checks: Check[] };
type Proof = Parameters<ContractFences["prepare"]>[3];
type AbortProof = Required<Proof>;
type Committed = Extract<FenceDecision, { state: "committed" }>;

export function fenceId(s: TrustedScope, intent: EffectIntent, action: string, bindingRev: string) {
  return hash([s, intent, action, bindingRev]);
}

const id = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const reference = (v: Ref) => v && [v.space, v.kind, v.id, v.rev, v.digest].every(id) &&
  (v.part === undefined || id(v.part)) && Object.keys(v).every(k => ["space", "kind", "id", "rev", "digest", "part"].includes(k));

function checkProof(ctx: Pick<Context, "s" | "limits">, intent: EffectIntent, action: string, proof: Proof) {
  const { s } = ctx;
  const ref = (v: Ref) => reference(v) && v.space === s.path.space;
  requireThat(fits([s, intent, action, proof], ctx.limits) && proof && intent &&
    [s.host, s.user, s.principal, s.generation, s.path.space, s.path.branch, s.path.epoch, action, intent.op, intent.kind,
      intent.origin?.assignment, intent.origin?.attempt, intent.target, intent.argsDigest, proof.bindingRev].every(id) &&
    (s.chat === undefined || id(s.chat)) && ref(s.grant) && intent.actor === s.principal &&
    Object.values(s.path).every(v => v === undefined || id(v)) && Object.values(intent.origin).every(v => v === undefined || id(v)) &&
    Number.isSafeInteger(intent.index) && intent.index >= 0 && same(intent.basis?.scope, s.path) &&
    (intent.consentRef === undefined || ref(intent.consentRef)) &&
    Array.isArray(intent.basis.sources) && intent.basis.sources.every(ref) &&
    Array.isArray(intent.basis.contracts) && intent.basis.contracts.every(ref) &&
    Array.isArray(intent.basis.reads) && intent.basis.reads.every(p => same(p?.scope, s.path) &&
      [p.query, p.collection, p.visibility].every(ref)), "conflict");
  const fence = fenceId(s, intent, action, proof.bindingRev);
  if (Object.hasOwn(proof, "decision")) {
    const d = proof.decision;
    requireThat(Object.keys(proof).length === 2 && d?.state === "aborted" && id(d.cause) &&
      Object.keys(d).length === 3 && d.fence === fence, "conflict");
  } else requireThat(Object.keys(proof).length === 1, "conflict");
  return hash([s, intent, action, false]);
}

async function verify(ctx: Context, intent: EffectIntent, action: string, expected?: string) {
  requireThat(fits(intent, ctx.limits) && intent.actor === ctx.s.principal && intent.op && intent.target && intent.argsDigest &&
    intent.kind && intent.origin.attempt && intent.origin.assignment && action &&
    Number.isSafeInteger(intent.index) && intent.index >= 0, "forbidden");
  const checkpoint = ctx.auth.checkpoint?.(intent, action);
  requireThat(id(checkpoint?.bindingRev) && (expected === undefined || checkpoint.bindingRev === expected), "unresolved");
  checkProof(ctx, intent, action, { bindingRev: checkpoint.bindingRev });
  current(ctx, intent.basis);
  const { check, proof, targets } = await inspect(ctx, await ctx.options.port.registry(ctx.s), intent.origin, action, checkpoint.bindingRev);
  const { op, index, basis } = intent;
  const fence: Fence = { id: fenceId(ctx.s, intent, action, checkpoint.bindingRev), op, index, basis, action, scope: ctx.s.path, grant: ctx.s.grant,
    bindingRev: checkpoint.bindingRev, pinned: [...proof, ...basis.sources, ...basis.contracts] };
  return { check, fence, targets, local: checkpoint.local };
}

async function pin(ctx: Context, r: Reservation, held: boolean) {
  const work = r.intent.origin;
  const { id } = r.fence;
  requireThat((await ctx.get(pins, work)) === (held ? undefined : id), "conflict");
  await ctx.put(pins, held ? id : null, work);
  const refs = [...r.targets].sort((a, b) => a.id.localeCompare(b.id));
  const seen = new Set<string>();
  for (const ref of refs) {
    if (seen.has(ref.id)) continue;
    seen.add(ref.id);
    const h = await ctx.get(heads, ref.id);
    requireThat(h && h.pin === (held ? undefined : id), "conflict");
    if (held) h.pin = id;
    else delete h.pin;
    await ctx.put(heads, h, ref.id);
    const stored = await ctx.get(revisions, ref.id, ref.rev);
    requireThat(stored, "unresolved");
    if (stored.window) requireThat(await ctx.auth.windows?.pin(ctx.tx!, stored.window, id, held) === true, "conflict");
  }
}

async function find(ctx: Context, op: string, index: number) {
  const r = await ctx.get(reservations, op, index);
  requireThat(!r || r.identity === hash(ctx.s), "forbidden");
  return r;
}

function common({ pinned: _, ...fields }: Fence) { return fields; }

function list<T>(items: T[], valid: (item: T) => boolean) {
  return Array.isArray(items) && Object.keys(items).length === items.length && items.every(valid);
}

function validCheck(c: Check, fence: Fence, intent: EffectIntent) {
  return c && c.action === fence.action && c.bindingRev === fence.bindingRev && same(c.work, intent.origin) &&
    (!Object.hasOwn(c, "fence") || c.fence === fence.id) && Number.isFinite(c.checkedAt) &&
    list(c.expected, reference) && (c.actual === undefined || list(c.actual, reference)) &&
    (c.owner === null || id(c.owner)) && list(c.fixers, id) && (c.source === null || reference(c.source)) &&
    list(c.missing, m => m && [m.field, m.code, m.remedy].every(id) && (m.ref === undefined || reference(m.ref)));
}

async function validateDecision(ctx: Context, r: Reservation, d: FenceDecision) {
  requireThat(fits(d, ctx.limits) && d.fence === r.fence.id, "conflict");
  if (d.state === "committed") {
    const { receipt } = d;
    requireThat(receipt && Array.isArray(receipt.resultRefs) && Array.isArray(receipt.changes) && Array.isArray(receipt.prior), "conflict");
    const refs = [...receipt.resultRefs, ...receipt.changes, ...(receipt.destinationRef ? [receipt.destinationRef] : [])];
    requireThat(receipt.state === "committed" && receipt.op === r.intent.op && receipt.index === r.intent.index &&
      receipt.attempt === r.intent.origin.attempt && typeof receipt.seq === "string" && /^(0|[1-9][0-9]*)$/.test(receipt.seq) &&
      refs.some(ref => ref?.space === r.fence.scope.space && ref.id === r.intent.target &&
        [ref.kind, ref.rev, ref.digest].every(v => typeof v === "string" && v.length > 0)) &&
      await ctx.auth.confirmed?.(r.intent, receipt, r.local ? ctx.tx : undefined), "conflict");
  } else requireThat(d.state === "aborted" && typeof d.cause === "string" && d.cause.trim(), "unresolved");
}

export function participants(o: Options) {
  let closed = false;
  const port = o.port;
  const live = () => requireThat(!closed && o.port === port, "unresolved");
  async function peerDecision(s: TrustedScope, op: string, index: number, fence: string) {
    live();
    const peer = await port.decision(structuredClone(s), op, index);
    live();
    if (peer === undefined) return;
    requireThat(peer && fits(peer, o.limits(s)) && peer.fence === fence &&
      ((peer.state === "unresolved" && Object.keys(peer).length === 2) ||
       (peer.state === "aborted" && Object.keys(peer).length === 3 && id(peer.cause)) ||
       (peer.state === "committed" && Object.keys(peer).length === 3 && peer.receipt?.state === "committed")), "unresolved");
    return structuredClone(peer);
  }
  const lookup = (s: TrustedScope, op: string, index: number) => {
    live();
    return access(o, s, "lookup", ctx => find(ctx, op, index));
  };

  // An old identity without the original fence is insufficient, even for
  // recovery. Never infer the missing revision from current authority.
  async function denial(ctx: Context, intent: EffectIntent, action: string, local: boolean, expected?: string) {
    const { op, index } = intent;
    const key = await ctx.get(negatives, op, index);
    const fence = await ctx.get(negatives, op, index, "fence");
    const abort = await ctx.get(negatives, op, index, "abort");
    if (key === undefined && fence === undefined && abort === undefined) return;
    requireThat(key === hash([ctx.s, intent, action, local]) && id(fence) &&
      (abort === undefined || (!local && typeof abort === "string" && /^[a-f0-9]{64}$/.test(abort))), "conflict");
    const checkpoint = local ? ctx.auth.checkpoint?.(intent, action) : undefined;
    const bindingRev = local ? checkpoint?.bindingRev : expected;
    requireThat((!local || checkpoint?.local === true) && id(bindingRev) &&
      fence === fenceId(ctx.s, intent, action, bindingRev), "conflict");
    return { fence, abort };
  }

  // Serialize the negative with admission. A competing or delayed prepare cannot
  // acquire this key after its coordinator has already observed a refusal.
  async function reserve(s: TrustedScope, input: EffectIntent, action: string, local: boolean, expected?: string): Promise<Reply> {
    try {
      return await admit(s, input, action, local, expected);
    } catch (error) {
      if (error instanceof Refusal && error.status !== "conflict") throw new Refusal("unresolved");
      throw error;
    }
  }

  async function admit(s: TrustedScope, input: EffectIntent, action: string, local: boolean, expected?: string): Promise<Reply> {
    live();
    requireThat(fits([s, input, action], o.limits(s)), "conflict");
    const intent = structuredClone(input);
    const { op, index } = intent;
    const identity = hash([s, intent, action, local]);
    if (!local) {
      const prior = await access(o, s, "lookup", async ctx => {
        requireThat(expected && identity === checkProof(ctx, intent, action, { bindingRev: expected }), "conflict");
        if (await ctx.get(negatives, op, index) === undefined) return;
        requireThat(!await find(ctx, op, index), "conflict");
        return denial(ctx, intent, action, false, expected);
      });
      live();
      if (prior) return { prepared: false, denied: prior.fence, checks: [] };
    }
    return access(o, s, "write", async ctx => {
      requireThat(hash([ctx.s, intent, action, local]) === identity, "conflict");
      live();
      const previous = await find(ctx, op, index);
      if (previous) requireThat(previous.local === local && same(previous.intent, intent) &&
        previous.fence.action === action && previous.decision.state === "unresolved" &&
        (expected === undefined || expected === previous.fence.bindingRev), "conflict");
      const negative = await denial(ctx, intent, action, local, expected);
      live();
      if (negative) {
        requireThat(!previous, "conflict");
        return { prepared: false, denied: negative.fence, checks: [] };
      }
      const v = await verify(ctx, intent, action, expected);
      live();
      const { check, fence, targets } = v;
      requireThat(v.local === local, "conflict");
      if (previous) {
        requireThat(check.status === "satisfied" && same(previous.fence, fence), "unresolved");
      } else if (check.status !== "satisfied") {
        requireThat(check.status !== "unresolved" && check.status !== "forbidden", "unresolved");
        await ctx.put(negatives, identity, op, index);
        await ctx.put(negatives, fence.id, op, index, "fence");
        live();
        return { prepared: false, denied: fence.id, checks: [check] };
      } else {
        const r: Reservation = { fence, identity: hash(ctx.s), intent, local, confirmed: false, targets,
          decision: { state: "unresolved", fence: fence.id } };
        await pin(ctx, r, true);
        await ctx.put(reservations, r, op, index);
      }
      // Pinning can await a window writer. A withdrawn lease must roll the
      // entire reservation back before this Pi transaction returns.
      const checkpoint = ctx.auth.checkpoint?.(intent, action);
      requireThat(checkpoint?.local === local && checkpoint.bindingRev === fence.bindingRev, "unresolved");
      live();
      return { prepared: true, fence: local ? fence : { ...fence, pinned: [] }, checks: [{ ...check, fence: fence.id }] };
    });
  }

  async function settle(ctx: Context, r: Reservation, decision: FenceDecision) {
    await pin(ctx, r, false);
    await ctx.put(reservations, { ...r, decision, confirmed: true }, r.intent.op, r.intent.index);
    live();
    return decision;
  }

  async function confirm(s: TrustedScope, op: string, index: number, peer: FenceDecision) {
    live();
    return access(o, s, "recover", async ctx => {
      const r = await find(ctx, op, index);
      live();
      requireThat(r && peer.state !== "unresolved", "unresolved");
      // A participant's answer can acknowledge our prior decision, never make it.
      if (r.local || r.confirmed) requireThat(same(r.decision, peer), "conflict");
      else await validateDecision(ctx, r, peer);
      return r.confirmed ? r.decision : settle(ctx, r, peer);
    });
  }

  // An already aborted owner needs to exclude a delayed prepare. Asking for
  // ordinary admission here would wait on the other owner's first pin.
  async function exclude(scope: TrustedScope, input: EffectIntent, action: string, claim: AbortProof): Promise<Reply> {
    live();
    requireThat(fits([scope, input, action, claim], o.limits(scope)), "conflict");
    const { s, intent, proof } = structuredClone({ s: scope, intent: input, proof: claim });
    const { op, index } = intent;
    const identity = await access(o, s, "lookup", async ctx => checkProof(ctx, intent, action, proof));
    live();
    // Query the coordinator between authority scopes, outside the Pi writer.
    const owner = await peerDecision(s, op, index, proof.decision.fence);
    requireThat(owner?.state === "aborted" && same(owner, proof.decision), "unresolved");
    const verified = hash(owner);
    return access(o, s, "recover", async ctx => {
      live();
      requireThat(port === o.port && identity === checkProof(ctx, intent, action, proof) &&
        verified === hash(proof.decision), "conflict");
      const r = await find(ctx, op, index);
      const { bindingRev, decision } = proof;
      const negative = await denial(ctx, intent, action, false, bindingRev);
      if (r) {
        // Admission won the race. Return only the existing reservation so
        // the coordinator follows the same finish path as a received prepare.
        requireThat(!negative && !r.local && !r.confirmed && r.decision.state === "unresolved" &&
          same(r.intent, intent) && same(common(r.fence), { id: decision.fence, op, index, action, bindingRev,
            scope: ctx.s.path, grant: ctx.s.grant, basis: intent.basis }), "conflict");
        live();
        return { prepared: true, fence: { ...common(r.fence), pinned: [] }, checks: [] };
      }
      if (negative === undefined) {
        await ctx.put(negatives, identity, op, index);
        await ctx.put(negatives, decision.fence, op, index, "fence");
      }
      if (negative?.abort === undefined) await ctx.put(negatives, verified, op, index, "abort");
      else requireThat(negative.abort === verified, "conflict");
      live();
      return { prepared: false, denied: decision.fence, checks: [] };
    });
  }

  const privatePort: ContractFences = {
    async prepare(scope, input, action, proof) {
      live();
      checkProof({ s: scope, limits: o.limits(scope) }, input, action, proof);
      if (proof.decision) return exclude(scope, input, action, { bindingRev: proof.bindingRev, decision: proof.decision });
      return reserve(structuredClone(scope), input, action, false, proof.bindingRev);
    },
    async decision(s, op, index) { return (await lookup(s, op, index))?.decision; },
    async finish(s, op, index, decision) {
      const r = await lookup(s, op, index);
      requireThat(r && !r.local && r.fence.id === decision.fence, "conflict");
      if (decision.state === "unresolved") return r.decision;
      const peer = await peerDecision(s, op, index, r.fence.id);
      requireThat(peer && same(decision, peer), "unresolved");
      return confirm(s, op, index, peer);
    },
  };
  o.port.connect(privatePort);

  async function acquire(s: TrustedScope, fence: Fence, intent: EffectIntent, abort?: AbortProof) {
    live();
    const { op, index } = intent;
    const proof = abort ?? { bindingRev: fence.bindingRev };
    checkProof({ s, limits: o.limits(s) }, intent, fence.action, proof);
    requireThat(proof.bindingRev === fence.bindingRev && fence.id === fenceId(s, intent, fence.action, proof.bindingRev), "conflict");
    const answer = await port.prepare(structuredClone(s), structuredClone(intent), fence.action, structuredClone(proof));
    live();
    requireThat(answer && fits(answer, o.limits(s)) && Object.keys(answer).length === 3 &&
      (answer.prepared === true || answer.prepared === false), "unresolved");
    const peer = structuredClone(answer);
    requireThat(list(peer.checks, c => validCheck(c, fence, intent)), "conflict");
    if (peer.prepared === false) {
      const known = ["satisfied", "missing", "invalid", "forbidden", "unlocked", "approval_needed", "stale", "changed_definition"];
      requireThat(id(peer.denied) && peer.denied === fence.id && (!peer.checks.length || (!abort &&
        peer.checks.every(c => known.includes(c.status)) && peer.checks.some(c => c.status !== "satisfied"))) &&
        await peerDecision(s, op, index, fence.id) === undefined, "unresolved");
    }
    live();
    return access(o, s, "recover", async ctx => {
      const r = await find(ctx, op, index);
      live();
      requireThat(port === o.port && r?.local && same(fence, r.fence) && same(intent, r.intent), "conflict");
      if (abort) requireThat(same(abort.decision, r.decision) && abort.bindingRev === r.fence.bindingRev, "conflict");
      if (peer.prepared === false) {
        requireThat(!r.paired && r.decision.state !== "committed", "conflict");
        if (!r.confirmed) await settle(ctx, r, r.decision.state === "aborted" ? r.decision :
          { state: "aborted", cause: "contract", fence: fence.id });
      } else {
        requireThat(!r.confirmed && Array.isArray(peer.fence?.pinned) && same(common(peer.fence), common(fence)) &&
          peer.checks.every(c => c.status === "satisfied"), "conflict");
        if (!r.paired) await ctx.put(reservations, { ...r, paired: true }, op, index);
      }
      live();
      return peer;
    });
  }

  async function recover(scope: TrustedScope, op: string, index: number): Promise<FenceDecision | undefined> {
    const s = structuredClone(scope);
    const r = await lookup(s, op, index);
    if (!r || r.confirmed) return r?.decision;
    live();
    let peer = await peerDecision(s, op, index, r.fence.id);
    live();
    if (r.local && !r.paired && peer === undefined) {
      requireThat(r.decision.state !== "committed", "conflict");
      const proof = r.decision.state === "aborted" ? { bindingRev: r.fence.bindingRev, decision: r.decision } : undefined;
      if (proof) checkProof({ s, limits: o.limits(s) }, r.intent, r.fence.action, proof);
      else {
        const local = await reserve(s, r.intent, r.fence.action, true);
        requireThat(local.prepared && same(local.fence, r.fence), "conflict");
      }
      if (!(await acquire(s, r.fence, r.intent, proof)).prepared) return (await lookup(s, op, index))?.decision;
      peer = await peerDecision(s, op, index, r.fence.id);
      live();
    }
    if (r.local && r.decision.state !== "unresolved" && peer?.state === "unresolved") {
      const answer = await o.port.finish(structuredClone(s), op, index, structuredClone(r.decision));
      live();
      requireThat(same(answer, r.decision), "unresolved");
      peer = await peerDecision(s, op, index, r.fence.id);
    }
    if (peer === undefined || peer.state === "unresolved") return { state: "unresolved", fence: r.fence.id };
    return confirm(s, op, index, peer);
  }

  async function prepare(scope: TrustedScope, input: EffectIntent, action: string): Promise<Prepared> {
    const s = structuredClone(scope);
    const intent = structuredClone(input);
    const local = await reserve(s, intent, action, true);
    if (!local.prepared) return { prepared: false, checks: local.checks };
    const peer = await acquire(s, local.fence, intent);
    if (!peer.prepared) return { prepared: false, checks: peer.checks };
    const r = await lookup(s, intent.op, intent.index);
    requireThat(r?.paired && r.decision.state === "unresolved", "conflict");
    return local;
  }

  // Called after a writer rollback or explicit cancellation. The same Pi writer
  // serializes this decision against a concurrent successful effect.
  async function abort(s: TrustedScope, op: string, index: number, cause: string) {
    live();
    await access(o, s, "recover", async ctx => {
      const r = await find(ctx, op, index);
      live();
      requireThat(r?.local && typeof cause === "string" && cause.trim() && fits(cause, ctx.limits) &&
        r.decision.state !== "committed", "conflict");
      if (r.decision.state === "aborted") {
        requireThat(r.decision.cause === cause, "conflict");
        return;
      }
      const decision = { state: "aborted" as const, fence: r.fence.id, cause };
      if (!r.paired) checkProof(ctx, r.intent, r.fence.action, { bindingRev: r.fence.bindingRev, decision });
      await ctx.put(reservations, { ...r, decision }, op, index);
      live();
    });
    return recover(s, op, index);
  }

  // A throw must roll back the effect and decision together. After rollback use abort.
  async function record(s: TrustedScope, fence: Fence, d: Committed, existing: Existing, release?: Reservation["release"]) {
    live();
    requireThat(existing?.tx && d.state === "committed", "forbidden");
    const decision = structuredClone(d);
    return access(o, s, "write", async ctx => {
      const r = await find(ctx, fence.op, fence.index);
      requireThat(r?.local && r.paired && same(fence, r.fence) && r.decision.state === "unresolved", "conflict");
      requireThat((fence.action === o.releaseAction) === !!release, "forbidden");
      if (release) requireThat(r.intent.target === release.part.id && r.intent.origin.run &&
        r.intent.argsDigest === hash([release.part, release.order]), "conflict");
      await validateDecision(ctx, r, decision);
      const v = await verify(ctx, r.intent, fence.action);
      requireThat(v.local && v.check.status === "satisfied" && same(v.fence, r.fence) && ctx.auth.held?.(r.fence), "stale");
      await ctx.put(reservations, { ...r, decision, ...(release && { release }) }, r.intent.op, r.intent.index);
      return decision;
    }, existing);
  }

  function decide(s: TrustedScope, fence: Fence, d: Committed, existing: Existing) {
    return record(s, fence, d, existing);
  }

  function preEmission(s: TrustedScope, intent: EffectIntent, part: Ref, order: number): Promise<Prepared> {
    requireThat(intent.origin.run && intent.target === part.id && part.space === s.path.space &&
      Number.isSafeInteger(order) && order >= 0 && intent.argsDigest === hash([part, order]), "conflict");
    return prepare(s, intent, o.releaseAction);
  }

  async function accept(s: TrustedScope, fence: Fence, receipt: Committed["receipt"], part: Ref, order: number, existing: Existing) {
    requireThat(receipt.resultRefs.some(ref => same(ref, part)) && Number.isSafeInteger(order) && order >= 0);
    const d: Committed = { state: "committed", fence: fence.id, receipt };
    requireThat(part.space === s.path.space && fence.action === o.releaseAction, "forbidden");
    return record(s, fence, d, existing, { part: structuredClone(part), order });
  }

  // Only the paired, idempotent placement sink sees the exact accepted body. No legacy fallback.
  async function emit(s: TrustedScope, op: string, index: number, part: Ref, order: number, text: string, sink: Pick<ReplySink, "accepted">) {
    const decision = await recover(s, op, index);
    if (!sink.accepted || decision?.state === "aborted") return "refused" as const;
    if (decision?.state !== "committed") return "uncertain" as const;
    live();
    const r = await access(o, s, "read", async ctx => {
      const record = await find(ctx, op, index);
      requireThat(record && authorized(ctx, record.intent.origin, "check") && ctx.auth.visible(part), "forbidden");
      discloseReceipt(ctx, decision.receipt);
      return record;
    });
    requireThat(r?.confirmed && r.local && r.intent.origin.run && same(r.release, { part, order }) && r.intent.argsDigest === hash([part, order]) &&
      decision.receipt.resultRefs.some(ref => same(ref, part)) && text.isWellFormed() &&
      createHash("sha256").update(text).digest("hex") === part.digest, "stale");
    const accepted: AcceptedPart = { scope: s.path, generation: s.generation, run: r.intent.origin.run,
      work: r.intent.origin, part, order, decision };
    return sink.accepted(accepted, { from: 0, to: text.length }, text);
  }
  return { prepare, decide, abort, preEmission, accept, emit, recover, close() { closed = true; } };
}
