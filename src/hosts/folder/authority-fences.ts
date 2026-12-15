// §5.contracts, §5.recovery. Pi Durable owns the terminal decision. The
// folder authenticates its original caller even if prepare never arrived.
import { createHmac } from "node:crypto";
import type {
  AuthorityUse, ContractFences, ContractsPort, Fence, FenceDecision, JsonValue, OwnerCandidate,
  StorePort, TrustedScope, WorkEvent,
} from "../../contract";
import { fits } from "../../artifacts/declarations";
import { digest, named, reference, same, validBasis, validLimits } from "../../harness/authority";
import { check, type Facts, type FolderAuthorityOptions, type Snapshot } from "./authority-scope";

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
type Proof = Parameters<ContractFences["prepare"]>[3];
type AbortProof = Required<Proof>;
type Checkpoint = Snapshot & { use: Effect };
type Entry = Checkpoint & (
  | { fence: Fence; decision: FenceDecision; refusal?: never }
  | { fence?: never; decision?: never; refusal?: AbortProof }
);

function validate({ facts, use }: Checkpoint) {
  const { scope, limits, actor, agent, origin, basis } = facts;
  const { intent, action, bindingRev } = use;
  check(use.kind === "effect" && use.local === true && validLimits(limits) &&
    fits([scope, intent, action, { bindingRev }], limits) && action === intent.kind &&
    scope.generation === scope.path.epoch && scope.turn === scope.path.turn && intent.origin.attempt === scope.path.attempt &&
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
    check(named(decision.cause) && Reflect.ownKeys(decision).length === 3 &&
      same(decision, { state: "aborted", fence, cause: decision.cause }) &&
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

function validateEntry(entry: Entry) {
  validate(entry);
  if (entry.fence) {
    const { sources, contracts } = entry.use.intent.basis;
    check(entry.refusal === undefined && same(entry.fence, { ...common(entry), pinned: [...sources, ...contracts] }));
    if (entry.decision.state === "unresolved") {
      check(same(entry.decision, { state: "unresolved", fence: entry.fence.id }));
    } else checkDecision(entry, entry.decision);
  } else {
    check(entry.fence === undefined && entry.decision === undefined);
    if (entry.refusal !== undefined) {
      check(entry.refusal.decision.state === "aborted");
      checkDecision(entry, entry.refusal.decision);
    }
  }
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

  async function inspect(user: string, key: string, selected?: string) {
    const entry = await records.read<Entry>(user, key);
    check(open() && entry && entry.facts.scope.user === user);
    const { facts, use: { intent: { op, index } } } = entry;
    if (selected !== undefined && facts.store !== selected) return;
    // JSON omits the explicit chatless discriminant.
    if (!Object.hasOwn(facts.scope, "chat")) facts.scope.chat = undefined;
    validateEntry(entry);
    check(key === await address(user, facts.store, op, index) && await storeFor(facts) === facts.store && open());
    return entry;
  }

  function original(ctx: Operation): Effect {
    const effect = ctx.use.kind === "effect" ? ctx.use : ctx.original;
    check(effect && effect.local && (ctx.use.kind === "effect" || (ctx.use.kind === "recover" &&
      ctx.use.op === effect.intent.op && ctx.use.index === effect.intent.index)));
    return effect;
  }

  function match(ctx: Operation, entry?: Entry): asserts entry is Entry {
    check(ctx.current() && entry && same(entry.facts, ctx.facts) && same(entry.use, original(ctx)));
    validateEntry(entry);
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
  async function readDecision(ctx: Operation, entry: Entry) {
    const owner = peer;
    match(ctx, entry);
    check(owner && open());
    const { op, index } = entry.use.intent;
    const decision = await owner.decision(structuredClone(ctx.facts.scope), op, index);
    check(open() && ctx.current() && owner === peer);
    return decision;
  }

  async function verify(ctx: Operation, entry: Entry) {
    const decision = await readDecision(ctx, entry);
    check(decision && (!ctx.decision || same(ctx.decision, decision)));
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
    async prepare(s, input, action, supplied) {
      const ctx = operation(s);
      const use = original(ctx);
      const { intent, bindingRev } = use;
      check(peer && action === use.action && supplied && fits([s, input, action, supplied], ctx.facts.limits) &&
        same(input, intent) && Object.prototype.propertyIsEnumerable.call(supplied, "bindingRev") &&
        supplied.bindingRev === bindingRev);
      if (Object.hasOwn(supplied, "decision")) {
        check(Reflect.ownKeys(supplied).length === 2 && Object.keys(supplied).length === 2 && supplied.decision?.state === "aborted" &&
          Reflect.ownKeys(supplied.decision).length === 3);
        const proof: AbortProof = { bindingRev, decision: structuredClone(supplied.decision) };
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
          return old.refusal ? old : { ...old, refusal: proof };
        });
        check(ctx.current());
        // The normal prepare won. Keep its private pins until finish.
        if (result.fence) return { prepared: true, fence: { ...common(result), pinned: [] }, checks: [] };
        check(result.refusal && same(result.refusal, proof));
        return { prepared: false, denied: result.refusal.decision.fence, checks: [] };
      }
      check(Reflect.ownKeys(supplied).length === 1 && ctx.use.kind === "effect" &&
        ctx.registry.actions.includes(action) && await ctx.refresh());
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
      if (!result.fence) {
        check(result.refusal);
        return { prepared: false, denied: result.refusal.decision.fence, checks: [] };
      }
      ctx.pin = result.fence;
      return { prepared: true, fence: { ...common(result), pinned: [] }, checks: [] };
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
      const entry = await inspect(user, await address(user, store, op, index), store);
      check(entry && entry.use.intent.op === op && entry.use.intent.index === index);
      return entry;
    },
    inspect, verify,
    async settled(ctx: Operation, entry: Entry, receipt: NonNullable<FolderAuthorityOptions["receipt"]>) {
      const { intent, action } = entry.use;
      const { scope } = entry.facts;
      const decision = entry.decision ?? entry.refusal?.decision;
      if (decision?.state === "unresolved") return false;
      const proof = await receipt(structuredClone(scope), intent.op, intent.index);
      check(ctx.current());
      if (!proof) return false;
      if (decision) return same(proof, { identity: digest(scope), confirmed: digest(decision) });
      // Pi can refuse before asking us to prepare. Its immutable local
      // refusal and the absence of any reservation must agree.
      return same(proof, { identity: digest([scope, intent, action, true]), denied: common(entry).id }) &&
        await readDecision(ctx, entry) === undefined;
    },
  };
}
