// §5.recovery. The folder participates in Pi-owned effects. A signed
// preparation identifies the original operation. It cannot prove a commit.
import { createHmac } from "node:crypto";
import type {
  AuthorityUse, ContractFences, ContractsPort, Fence, FenceDecision, JsonValue, OwnerCandidate,
  StorePort, TrustedScope, WorkEvent,
} from "../../contract";
import { digest, reference, same, sameScope } from "../../harness/authority";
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
  current(): boolean;
  refresh(): Promise<boolean>;
  candidate?: OwnerCandidate;
  admitted?: boolean;
  event?: WorkEvent;
  pin?: Fence;
  decision?: FenceDecision;
}

type Effect = Extract<AuthorityUse, { kind: "effect" }>;
type Reservation = Snapshot & { use: Effect; fence: Fence; decision: FenceDecision };
const address = (store: string, op: string, index: number) => "authority/pins/" + digest([store, op, index]);

function checkDecision(entry: Reservation, decision: FenceDecision) {
  check(decision.fence === entry.fence.id && decision.state !== "unresolved" &&
    (entry.decision.state === "unresolved" || same(entry.decision, decision)));
  if (decision.state === "aborted") return check(decision.cause);
  const { receipt } = decision;
  const { intent } = entry.use;
  check(receipt.state === "committed" && receipt.op === intent.op && receipt.index === intent.index &&
    receipt.attempt === intent.origin.attempt && typeof receipt.seq === "string" && /^(0|[1-9][0-9]*)$/.test(receipt.seq) &&
    [...receipt.changes, ...receipt.resultRefs, ...(receipt.destinationRef ? [receipt.destinationRef] : [])]
      .some(ref => reference(ref, entry.fence.scope.space) && ref.id === intent.target));
}

export function participant(records: ReturnType<typeof journal>, operation: (scope: TrustedScope) => Operation,
  open: () => boolean, storeFor: (facts: Facts) => Promise<string>) {
  let peer: ContractFences | undefined;
  async function read(user: string, store: string, op: string, index: number) {
    const entry = await records.read<Reservation>(user, address(store, op, index));
    if (entry) entry.facts.scope.chat ??= undefined;
    return entry;
  }
  async function lookup(s: TrustedScope, op: string, index: number) {
    const context = operation(s);
    const { use } = context;
    check(use.kind === "effect" || use.kind === "recover");
    const key = use.kind === "effect" ? use.intent : use;
    check(key.op === op && key.index === index);
    const entry = await read(s.user, context.facts.store, op, index);
    check(context.current() && (!entry || (sameScope(s, entry.facts.scope) && (use.kind === "recover" || same(entry.use, use)))));
    return entry;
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
    async prepare(s, input, action) {
      const ctx = operation(s);
      const { use, facts, materials, registry } = ctx;
      check(peer && use.kind === "effect" && use.local && use.action === action && registry.actions.includes(action) &&
        same(input, use.intent) && await ctx.refresh());
      const { op, index, basis } = use.intent;
      const id = digest([facts.scope, use.intent, action, use.bindingRev]);
      const fence = { id, op, index, scope: facts.scope.path, action, bindingRev: use.bindingRev,
        basis, grant: facts.scope.grant, pinned: [...basis.sources, ...basis.contracts] };
      await records.change<Reservation>(s.user, address(facts.store, op, index), old => {
        check(ctx.current() && (!old || (same(old.fence, fence) && old.decision.state === "unresolved")));
        return old ?? { facts, materials, registry, use, fence, decision: { state: "unresolved", fence: id } };
      });
      check(await ctx.refresh());
      ctx.pin = fence;
      return { prepared: true, fence: structuredClone(fence), checks: [] };
    },
    async decision(s, op, index) {
      return (await lookup(s, op, index))?.decision;
    },
    async finish(s, op, index, incoming) {
      const ctx = operation(s);
      const entry = await lookup(s, op, index);
      check(entry && peer && incoming.fence === entry.fence.id);
      if (incoming.state === "unresolved") return entry.decision;
      const actual = await peer.decision(structuredClone(entry.facts.scope), op, index);
      check(actual && same(actual, incoming));
      checkDecision(entry, actual);
      const saved = await records.change<Reservation>(s.user, address(entry.facts.store, op, index), old => {
        check(ctx.current() && old && same(old.fence, entry.fence) && (old.decision.state === "unresolved" || same(old.decision, actual)));
        return { ...old, decision: actual };
      });
      ctx.pin = undefined;
      ctx.decision = structuredClone(saved.decision);
      return saved.decision;
    },
  };
  return {
    port,
    close() { peer = undefined; },
    async committed(user: string, store: string, op: string, index: number) {
      const entry = await read(user, store, op, index);
      check(open() && peer && entry && entry.facts.store === store && entry.facts.scope.user === user && await storeFor(entry.facts) === store);
      const decision = await peer.decision(structuredClone(entry.facts.scope), op, index);
      check(open() && peer && decision?.state === "committed");
      checkDecision(entry, decision);
      return { ...entry, decision: structuredClone(decision) };
    },
  };
}
