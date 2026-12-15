// §5.contracts, §5.recovery. Pi Durable owns the terminal decision. The
// folder authenticates its original caller even if prepare never arrived.
import { createHmac } from "node:crypto";
import type {
  AuthorityUse, ContractFences, ContractsPort, Fence, FenceDecision, JsonValue, OwnerCandidate,
  StorePort, TrustedScope, WorkEvent,
} from "../../contract";
import { fits } from "../../artifacts/declarations";
import { digest, named, reference, same, validBasis } from "../../harness/authority";
import { check, type Facts, type Snapshot } from "./authority-scope";

export function journal(store: StorePort, secret: Uint8Array) {
  const seal = (user: string, key: string, body: string) =>
    createHmac("sha256", secret).update(digest([user, key, body])).digest("hex");
  function decode<T>(user: string, key: string, record: JsonValue | undefined): T | undefined {
    if (record === undefined) return;
    const value = record as { body: string; mac: string };
    check(typeof value?.body === "string" && value.mac === seal(user, key, value.body));
    return JSON.parse(value.body) as T;
  }
  return {
    async read<T>(user: string, key: string) {
      return decode<T>(user, key, await store.get({ user }, key));
    },
    async change<T>(user: string, key: string, update: (previous?: T) => T) {
      const saved = await store.update({ user }, key, record => {
        const body = JSON.stringify(update(decode<T>(user, key, record)));
        return { body, mac: seal(user, key, body) };
      });
      return decode<T>(user, key, saved)!;
    },
  };
}

export interface Operation extends Snapshot {
  use: AuthorityUse;
  original?: Effect;
  current(): boolean;
  refresh(): Promise<boolean>;
  candidate?: OwnerCandidate;
  admitted?: boolean;
  event?: WorkEvent;
  pin?: Fence;
  decision?: FenceDecision;
}

type Effect = Extract<AuthorityUse, { kind: "effect" }>;
type AbortProof = NonNullable<Parameters<ContractFences["prepare"]>[3]>;
type Checkpoint = Snapshot & { use: Effect };
type Entry = Checkpoint & (
  | { fence: Fence; decision: FenceDecision; refusal?: never }
  | { fence?: never; decision?: never; refusal?: AbortProof }
);

function validate({ facts, use }: Checkpoint) {
  const { scope, limits, actor, agent, origin, basis } = facts;
  const { intent, action, bindingRev } = use;
  check(use.kind === "effect" && use.local && fits([scope, intent, action], limits) &&
    [scope.host, scope.user, scope.principal, scope.generation, scope.path.space, scope.path.branch, scope.path.epoch,
      facts.store, facts.root, facts.checkpoint, actor, intent.op, intent.kind, intent.origin.assignment, intent.origin.attempt,
      intent.argsDigest, intent.target, action, bindingRev].every(named) && (scope.chat === undefined || named(scope.chat)) &&
    actor === (agent?.id ?? scope.principal) && intent.actor === scope.principal && Number.isSafeInteger(intent.index) &&
    intent.index >= 0 && same(intent.origin, origin) && reference(scope.grant, scope.path.space) &&
    (intent.consentRef === undefined || reference(intent.consentRef, scope.path.space)) &&
    same(intent.basis, basis) && validBasis(scope, basis));
}

function common({ facts, use }: Checkpoint) {
  const { scope } = facts;
  const { action, bindingRev, intent } = use;
  return { id: digest([scope, intent, action, bindingRev]), op: intent.op, index: intent.index,
    scope: scope.path, action, bindingRev, basis: intent.basis, grant: scope.grant };
}

function checkDecision(entry: Entry, decision: FenceDecision) {
  const { use, facts } = entry;
  const { intent, action, bindingRev } = use;
  const fence = common(entry).id;
  check(fits(decision, facts.limits) && decision.fence === fence && decision.state !== "unresolved" &&
    (!entry.decision || entry.decision.state === "unresolved" || same(entry.decision, decision)));
  if (decision.state === "aborted") {
    check(named(decision.cause) && same(decision, { state: "aborted", fence, cause: decision.cause }) &&
      fits([facts.scope, intent, action, { bindingRev, decision }], facts.limits) &&
      (!entry.refusal || same(entry.refusal, { bindingRev, decision })));
    return;
  }
  // A Pi commit requires a real affirmative prepare on this side.
  check(entry.fence && decision.state === "committed");
  const { receipt } = decision;
  check(receipt.state === "committed" && receipt.op === intent.op && receipt.index === intent.index &&
    receipt.attempt === intent.origin.attempt && typeof receipt.seq === "string" && /^(0|[1-9][0-9]*)$/.test(receipt.seq) &&
    [...receipt.changes, ...receipt.resultRefs, ...(receipt.destinationRef ? [receipt.destinationRef] : [])]
      .some(ref => reference(ref, entry.fence.scope.space) && ref.id === intent.target));
}

export function participant(records: ReturnType<typeof journal>, operation: (scope: TrustedScope) => Operation,
  open: () => boolean, storeFor: (facts: Facts) => Promise<string>) {
  let peer: ContractFences | undefined;

  // Earlier paired hosts stored only a received prepare. Finish those in
  // place. New calls serialize checkpoint, prepare and refusal on one key.
  async function address(user: string, store: string, op: string, index: number) {
    const id = digest([store, op, index]);
    const legacy = "authority/pins/" + id;
    return await records.read<Entry>(user, legacy) ? legacy : "authority/effects/" + id;
  }

  function original(ctx: Operation): Effect {
    const effect = ctx.use.kind === "effect" ? ctx.use : ctx.original;
    check(effect && effect.local && (ctx.use.kind === "effect" || (ctx.use.kind === "recover" &&
      ctx.use.op === effect.intent.op && ctx.use.index === effect.intent.index)));
    return effect;
  }

  function match(ctx: Operation, entry?: Entry): asserts entry is Entry {
    check(ctx.current() && entry && same(entry.facts, ctx.facts) && same(entry.use, original(ctx)));
    if (entry.fence) {
      const { pinned, ...fields } = entry.fence;
      check(!entry.refusal && same(fields, common(entry)) && entry.decision.fence === fields.id);
    }
  }

  async function lookup(s: TrustedScope, op: string, index: number) {
    const ctx = operation(s);
    const { intent } = original(ctx);
    check(intent.op === op && intent.index === index);
    const { user } = ctx.facts.scope;
    const key = await address(user, ctx.facts.store, op, index);
    const entry = await records.read<Entry>(user, key);
    match(ctx, entry);
    return { ctx, user, key, entry };
  }

  // Only a signed original operation can ask the connected Pi coordinator.
  // This lookup must run inside the receipt scope and outside the folder writer.
  async function verify(ctx: Operation, entry: Entry) {
    const owner = peer;
    match(ctx, entry);
    check(owner && open());
    const { op, index } = entry.use.intent;
    const decision = await owner.decision(structuredClone(ctx.facts.scope), op, index);
    check(open() && ctx.current() && owner === peer && decision && (!ctx.decision || same(ctx.decision, decision)));
    checkDecision(entry, decision);
    return structuredClone(decision);
  }

  const port: ContractsPort = {
    connect(harness) {
      check(open() && !peer && harness);
      peer = harness;
    },
    async registry(s) {
      const ctx = operation(s);
      check(ctx.use.kind !== "recover" && await ctx.refresh());
      return structuredClone(ctx.registry);
    },
    async prepare(s, input, action, abort) {
      const ctx = operation(s);
      const use = original(ctx);
      const { intent, bindingRev } = use;
      check(peer && action === use.action && fits(input, ctx.facts.limits) && same(input, intent));
      if (abort !== undefined) {
        check(fits(abort, ctx.facts.limits));
        const proof = structuredClone(abort);
        check(proof?.decision?.state === "aborted" && same(proof, { bindingRev, decision: proof.decision }));
        const { user, key, entry } = await lookup(s, intent.op, intent.index);
        checkDecision(entry, proof.decision);
        check(same(await verify(ctx, entry), proof.decision));
        const result = await records.change<Entry>(user, key, old => {
          match(ctx, old);
          checkDecision(old, proof.decision);
          if (old.fence) {
            check(old.decision.state === "unresolved");
            return old;
          }
          return { ...old, refusal: proof };
        });
        check(ctx.current());
        // The normal prepare won. Keep its private pins until finish.
        if (result.fence) return { prepared: true, fence: { ...common(result), pinned: [] }, checks: [] };
        return { prepared: false, checks: [] };
      }
      check(ctx.use.kind === "effect" && ctx.registry.actions.includes(action) && await ctx.refresh());
      const { user, key } = await lookup(s, intent.op, intent.index);
      const result = await records.change<Entry>(user, key, old => {
        match(ctx, old);
        if (old.refusal) return old;
        if (old.fence) {
          check(old.decision.state === "unresolved");
          return old;
        }
        const { basis } = intent;
        const fence = { ...common(old), pinned: [...basis.sources, ...basis.contracts] };
        return { ...old, refusal: undefined, fence, decision: { state: "unresolved", fence: fence.id } };
      });
      check(await ctx.refresh());
      if (!result.fence) return { prepared: false, checks: [] };
      ctx.pin = result.fence;
      return { prepared: true, fence: structuredClone(result.fence), checks: [] };
    },
    async decision(s, op, index) {
      return (await lookup(s, op, index)).entry.decision;
    },
    async finish(s, op, index, incoming) {
      const { ctx, entry, user, key } = await lookup(s, op, index);
      check(entry.fence && incoming.fence === entry.fence.id);
      if (incoming.state === "unresolved") return entry.decision;
      const actual = await verify(ctx, entry);
      check(same(actual, incoming));
      const saved = await records.change<Entry>(user, key, old => {
        match(ctx, old);
        check(old.fence && same(old.fence, entry.fence));
        checkDecision(old, actual);
        return { ...old, decision: actual };
      });
      check(ctx.current() && saved.decision);
      ctx.pin = undefined;
      ctx.decision = structuredClone(saved.decision);
      return saved.decision;
    },
  };
  return {
    port,
    close() { peer = undefined; },
    // The coordinator may commit its first pin and abort before the first
    // prepare arrives. Persist identity alone, never a pin or a decision.
    async begin(ctx: Operation) {
      const { facts, materials, registry } = ctx;
      const use = original(ctx);
      const checkpoint = { facts, materials, registry, use };
      validate(checkpoint);
      const { user } = facts.scope;
      const key = await address(user, facts.store, use.intent.op, use.intent.index);
      await records.change<Entry>(user, key, old => {
        // Even an unanswered operation may already have committed in Pi.
        // Only its existing call or private receipt recovery may continue it.
        check(ctx.current() && peer && !old);
        return checkpoint;
      });
      check(await ctx.refresh());
    },
    async resume(user: string, store: string, op: string, index: number) {
      check(open() && peer && named(store) && named(op) && Number.isSafeInteger(index) && index >= 0);
      const entry = await records.read<Entry>(user, await address(user, store, op, index));
      check(entry && entry.facts.store === store && entry.facts.scope.user === user &&
        entry.use.intent.op === op && entry.use.intent.index === index);
      // JSON omits the explicit chatless discriminant.
      entry.facts.scope.chat ??= undefined;
      validate(entry);
      check(await storeFor(entry.facts) === store && open());
      return entry;
    },
    verify,
    async settled(user: string, key: string) {
      const entry = await records.read<Entry>(user, key);
      return !!entry && (entry.refusal?.decision.state === "aborted" || entry.decision?.state === "aborted" ||
        entry.decision?.state === "committed");
    },
  };
}
