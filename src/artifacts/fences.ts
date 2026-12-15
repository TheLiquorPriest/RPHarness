// §5.contracts, §5.recovery. The Pi participant pins the selected revisions in the
// same session as their writers. Only the owning commit can decide an effect.
import { createHash } from "node:crypto";
import type { AcceptedPart, ContractFences, EffectIntent, Fence, FenceDecision, Ref, ReplySink, TrustedScope } from "../contract";
import { inspect } from "./bindings";
import { fits, hash } from "./declarations";
import { access, type Context, current, type Existing, heads, type Options, pins, Refusal, requireThat, type Reservation, reservations, revisions, same } from "./store";

type Prepared = Awaited<ReturnType<ContractFences["prepare"]>>;
type Committed = Extract<FenceDecision, { state: "committed" }>;

export function fenceId(s: TrustedScope, intent: EffectIntent, action: string, bindingRev: string) {
  return hash([s, intent, action, bindingRev]);
}

async function verify(ctx: Context, intent: EffectIntent, action: string) {
  requireThat(fits(intent, ctx.limits) && intent.actor === ctx.s.principal && intent.op && intent.target && intent.argsDigest &&
    Number.isSafeInteger(intent.index) && intent.index >= 0, "forbidden");
  const checkpoint = ctx.auth.checkpoint(intent, action);
  requireThat(checkpoint, "unresolved");
  current(ctx, intent.basis);
  const { check, proof, targets } = await inspect(ctx, await ctx.options.port.registry(ctx.s), intent.origin, action, checkpoint.bindingRev);
  const { op, index, basis } = intent;
  const id = fenceId(ctx.s, intent, action, checkpoint.bindingRev);
  const fence: Fence = { id, op, index, basis, action, scope: ctx.s.path, grant: ctx.s.grant,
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
    if (stored.window) requireThat(await ctx.auth.windows?.pin(ctx.tx!, stored.window, id, held), "conflict");
  }
}

async function find(ctx: Context, op: string, index: number) {
  const r = await ctx.get(reservations, op, index);
  requireThat(!r || r.identity === hash(ctx.s), "forbidden");
  return r;
}

function validateDecision(r: Reservation, d: FenceDecision) {
  requireThat(d.fence === r.fence.id, "conflict");
  if (d.state === "committed") {
    const { receipt } = d;
    requireThat(receipt.state === "committed" && receipt.op === r.intent.op && receipt.index === r.intent.index &&
      receipt.attempt === r.intent.origin.attempt &&
      [...receipt.resultRefs, ...receipt.changes].some(ref => ref.space === r.fence.scope.space && ref.id === r.intent.target), "conflict");
  } else requireThat(d.state === "aborted" && d.cause, "unresolved");
}

export function participants(o: Options) {
  let closed = false;
  const live = () => requireThat(!closed, "unresolved");
  const lookup = (s: TrustedScope, op: string, index: number) => {
    live();
    return access(o, s, "read", ctx => find(ctx, op, index));
  };
  async function confirm(s: TrustedScope, op: string, index: number, peer: FenceDecision) {
    live();
    return access(o, s, "recover", async ctx => {
      const r = await find(ctx, op, index);
      requireThat(r, "unresolved");
      validateDecision(r, peer);
      if (r.decision.state !== "unresolved") requireThat(same(r.decision, peer), "conflict");
      else requireThat(!r.local || peer.state === "aborted", "conflict");
      if (!r.confirmed) {
        await pin(ctx, r, false);
        await ctx.put(reservations, { ...r, decision: peer, confirmed: true }, op, index);
      }
      return peer;
    });
  }

  const privatePort: ContractFences = {
    async prepare(s, input, action): Promise<Prepared> {
      live();
      const intent = structuredClone(input);
      try {
        return await access(o, s, "write", async ctx => {
          const { check, fence, local, targets } = await verify(ctx, intent, action);
          if (check.status !== "satisfied") throw new Held(check);
          const previous = await find(ctx, intent.op, intent.index);
          if (previous) requireThat(same(previous.fence, fence) && previous.local === local && previous.decision.state === "unresolved", "conflict");
          else {
            const r: Reservation = { fence, identity: hash(ctx.s), intent, local, confirmed: false, targets,
              decision: { state: "unresolved", fence: fence.id } };
            await pin(ctx, r, true);
            await ctx.put(reservations, r, intent.op, intent.index);
          }
          return { prepared: true, fence, checks: [{ ...check, fence: fence.id }] };
        });
      } catch (error) {
        if (error instanceof Held) return { prepared: false, checks: [error.check] };
        if (error instanceof Refusal) return { prepared: false, checks: [] };
        throw error;
      }
    },
    async decision(s, op, index) { return (await lookup(s, op, index))?.decision; },
    async finish(s, op, index, decision) {
      const r = await lookup(s, op, index);
      requireThat(r && r.fence.id === decision.fence, "conflict");
      if (decision.state === "unresolved") return r.decision;
      const peer = await o.port.decision(s, op, index);
      requireThat(peer && same(decision, peer), "unresolved");
      return confirm(s, op, index, peer);
    },
  };
  o.port.connect(privatePort);

  async function recover(s: TrustedScope, op: string, index: number): Promise<FenceDecision | undefined> {
    const r = await lookup(s, op, index);
    if (!r || r.confirmed) return r?.decision;
    const peer = await o.port.decision(s, op, index);
    if (r.local && r.decision.state !== "unresolved" && peer?.state === "unresolved" && peer.fence === r.fence.id) {
      const answer = await o.port.finish(s, op, index, r.decision);
      requireThat(same(answer, r.decision), "unresolved");
      return privatePort.finish(s, op, index, answer);
    }
    if (!peer || peer.state === "unresolved") return { state: "unresolved", fence: r.fence.id };
    return confirm(s, op, index, peer);
  }

  // For a Pi-owned effect prepare H first, then the peer. A lost answer is not an abort.
  async function prepare(s: TrustedScope, intent: EffectIntent, action: string): Promise<Prepared> {
    const local = await privatePort.prepare(s, intent, action);
    if (!local.prepared) return local;
    const peer = await o.port.prepare(s, intent, action);
    if (!peer.prepared || !same(peer.fence, local.fence) || peer.checks.some(c => c.status !== "satisfied")) {
      if (!peer.prepared) await recover(s, intent.op, intent.index);
      return { prepared: false, checks: peer.checks };
    }
    return local;
  }

  // Invoke inside the writer's Tx. A throw must abort that Tx, including the effect.
  async function record(s: TrustedScope, fence: Fence, d: Exclude<FenceDecision, { state: "unresolved" }>, existing?: Existing,
    release?: Reservation["release"]) {
    live();
    return access(o, s, "write", async ctx => {
      const r = await find(ctx, fence.op, fence.index);
      requireThat(r?.local && same(fence, r.fence) && r.decision.state === "unresolved", "conflict");
      validateDecision(r, d);
      if (d.state === "committed") {
        requireThat((fence.action === o.releaseAction) === !!release, "forbidden");
        if (release) requireThat(r.intent.target === release.part.id && r.intent.origin.run &&
          r.intent.argsDigest === hash([release.part, release.order]), "conflict");
        const v = await verify(ctx, r.intent, fence.action);
        requireThat(v.local && v.check.status === "satisfied" && same(v.fence, fence) && ctx.auth.held(fence), "stale");
      }
      await ctx.put(reservations, { ...r, decision: d, ...(release && { release }) }, fence.op, fence.index);
      return d;
    }, existing);
  }

  function decide(s: TrustedScope, fence: Fence, d: Exclude<FenceDecision, { state: "unresolved" }>, existing?: Existing) {
    return record(s, fence, d, existing);
  }

  function preEmission(s: TrustedScope, intent: EffectIntent, part: Ref, order: number): Promise<Prepared> {
    requireThat(intent.origin.run && intent.target === part.id && part.space === s.path.space &&
      Number.isSafeInteger(order) && order >= 0 && intent.argsDigest === hash([part, order]), "conflict");
    return prepare(s, intent, o.releaseAction);
  }

  async function accept(s: TrustedScope, fence: Fence, receipt: Committed["receipt"], part: Ref, order: number, existing?: Existing) {
    requireThat(receipt.resultRefs.some(ref => same(ref, part)) && Number.isSafeInteger(order) && order >= 0);
    const d: Committed = { state: "committed", fence: fence.id, receipt };
    requireThat(part.space === s.path.space && fence.action === o.releaseAction, "forbidden");
    return record(s, fence, d, existing, { part, order });
  }

  // Only the paired, idempotent placement sink sees the exact accepted body. No legacy fallback.
  async function emit(s: TrustedScope, op: string, index: number, part: Ref, order: number, text: string, sink: Pick<ReplySink, "accepted">) {
    const decision = await recover(s, op, index);
    if (!sink.accepted || decision?.state === "aborted") return "refused" as const;
    if (decision?.state !== "committed") return "uncertain" as const;
    live();
    const r = await access(o, s, "read", async ctx => {
      const record = await find(ctx, op, index);
      requireThat(record && ctx.auth.work(record.intent.origin, "check") && ctx.auth.visible(part), "forbidden");
      return record;
    });
    requireThat(r?.confirmed && r.local && r.intent.origin.run && same(r.release, { part, order }) && r.intent.argsDigest === hash([part, order]) &&
      decision.receipt.resultRefs.some(ref => same(ref, part)) && text.isWellFormed() &&
      createHash("sha256").update(text).digest("hex") === part.digest, "stale");
    const accepted: AcceptedPart = { scope: s.path, generation: s.generation, run: r.intent.origin.run,
      work: r.intent.origin, part, order, decision };
    return sink.accepted(accepted, { from: 0, to: text.length }, text);
  }
  return { prepare, decide, preEmission, accept, emit, recover, close() { closed = true; } };
}

class Held extends Error {
  constructor(readonly check: import("../contract").Check) { super(check.status); }
}
