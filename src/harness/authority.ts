// §5.revisions, §5.recovery. Pi owns the seat, task and transaction. The
// host supplies the caller separately. Keep its grant through durability and
// compare the actual destination again inside the writer.
import { copyJson } from "@earendil-works/chord/json";
import { createHash } from "node:crypto";
import type {
  AuthorityLease, AuthorityLimits, AuthorityUse, Basis, Environment, HostUserScope, InventoryState,
  ContractFacet, ContractGrant, OwnerCandidate, ProducerTurnAdmission, Ref, TrustedScope,
} from "../contract";
import type { HeldSeat, Seats, SeatSettings } from "../durable/seats";
import type { Seat } from "../durable/seat";

export function digest(value: unknown): string {
  const json = copyJson(value, { omitUndefinedProperties: true });
  const text = JSON.stringify(json, (_, v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash("sha256").update(text).digest("hex");
}

export const same = (a: unknown, b: unknown) => digest([a]) === digest([b]);
export const named = (v: unknown): v is string => typeof v === "string" && !!v.trim();
export const reference = (ref: Ref, space: string) => ref?.space === space && [ref.kind, ref.id, ref.rev, ref.digest].every(named)
  && (ref.part === undefined || named(ref.part));

export function validLimits(limits: AuthorityLimits) {
  const fields: (keyof AuthorityLimits)[] = ["rows", "bytes", "scan", "preview", "chunk", "nodes", "depth", "documentBytes",
    "pieces", "observers", "graph", "inputBytes", "minCheckMs", "maxCheckMs", "retryMs"];
  return fields.every(k => Number.isSafeInteger(limits[k]) && limits[k] > 0) && limits.minCheckMs <= limits.maxCheckMs;
}

export function sameScope(actual: TrustedScope, expected: TrustedScope) {
  return Object.hasOwn(actual, "chat") && Object.hasOwn(expected, "chat") && same(actual, expected);
}

export function validBasis(scope: TrustedScope, basis: Basis) {
  const valid = (ref: Ref) => reference(ref, scope.path.space);
  return same(scope.path, basis.scope) && basis.sources.every(valid) && basis.contracts.every(valid) &&
    basis.reads.every(p => same(scope.path, p.scope) && [p.collection, p.query, p.visibility].every(valid));
}

export function commandDigest({ scope, control, variant }: Omit<OwnerCandidate, "argsDigest">) {
  return digest({ scope, control, variant });
}

export function inventory(env: Environment, scope: HostUserScope): InventoryState {
  if (!env.authority || !env.durable || env.durable.readOnly || env.id !== scope.host || ![scope.host, scope.user, scope.principal, scope.generation].every(named)) return "forbidden";
  try { return env.authority.inventory(scope); } catch { return "unavailable"; }
}

function complete(lease: AuthorityLease) {
  const { scope, root, store, use, actor, origin, basis, agent, run } = lease;
  const { path, grant, chat } = scope;
  if (![scope.user, scope.host, scope.principal, scope.session, root, store, scope.generation, actor, lease.checkpoint,
    path.space, path.epoch, path.branch].every(named) || !Object.values(path).every(named) || scope.turn !== path.turn ||
    (chat === undefined ? scope.turn !== undefined : !named(chat)) || !reference(grant, path.space) ||
    !validBasis(scope, basis) || !validLimits(lease.limits) || !(lease.cursorKey instanceof Uint8Array) ||
    lease.cursorKey.length < 32 || (agent && ![agent.id, agent.definition, run].every(named))) return false;
  if ("root" in origin ? !reference(origin.root, path.space) : ![origin.assignment, origin.attempt].every(named)) return false;
  if (lease.catalog) {
    const { scope: selected, root: catalogRoot, store: catalogStore } = lease.catalog;
    if (chat !== undefined || !Object.hasOwn(selected, "chat") || selected.chat !== undefined ||
        selected.host !== scope.host || selected.principal !== scope.principal || selected.user !== scope.user ||
        selected.generation !== scope.generation || selected.turn !== undefined || selected.path.turn !== undefined ||
        ![catalogRoot, catalogStore, selected.path.space, selected.path.epoch, selected.path.branch].every(named) ||
        !Object.values(selected.path).every(named) || selected.session !== catalogRoot || catalogStore === store ||
        catalogRoot === root || !reference(selected.grant, selected.path.space) || same(selected.grant, scope.grant)) return false;
  }
  switch (use.kind) {
    case "recover": return named(use.op) && Number.isSafeInteger(use.index) && use.index >= 0;
    case "effect": {
      const { intent } = use;
      return [use.action, use.bindingRev, intent.op, intent.kind, intent.argsDigest, intent.target].every(named) &&
        typeof use.local === "boolean" && Number.isSafeInteger(intent.index) && intent.index >= 0 &&
        intent.actor === scope.principal && same(origin, intent.origin) && same(basis, intent.basis);
    }
    case "command": return named(use.op) && named(use.action) && reference(use.target, path.space);
    case "summary": case "detail": return reference(use.target, path.space) && (use.field === undefined || named(use.field));
    case "artifact": case "work": case "evidence": return named(use.action) && reference(use.target, path.space);
    default: return false;
  }
}

function denied(): never { throw new Error("forbidden"); }

/** A legacy environment has none of the paired ports. A partial installation
 * cannot silently fall through to legacy dispatch. */
export function participating(env: Environment) {
  const { authority, evidence, owner, work, contracts, trace, approvals } = env;
  if ([authority, evidence, owner, work, contracts, trace.record, trace.stream].every(p => p === undefined)) return false;
  if (!env.durable || env.durable.readOnly || ![
    authority?.acquire, authority?.inventory, evidence?.resolve, evidence?.validate, evidence?.publish,
    owner?.authorize, work?.authorize, work?.resolveRecipient, work?.checkBasis, work?.record,
    contracts?.connect, contracts?.prepare, contracts?.decision, contracts?.finish, contracts?.registry,
    approvals?.permission, approvals?.asked, approvals?.settled, trace.record, trace.stream,
  ].every(method => typeof method === "function")) denied();
  return true;
}

function leaseStamp(lease: AuthorityLease) {
  return digest([lease.scope, lease.use, lease.root, lease.store, lease.actor, lease.checkpoint, lease.basis,
    lease.origin, lease.agent ?? null, lease.run ?? null, lease.limits, lease.catalog ?? null,
    lease.catalog ? Object.hasOwn(lease.catalog.scope, "chat") : false]);
}

// Only an integrity comparison. Revocation and each holder's lifetime must
// still be checked by the issuer on every observation.
export function pinLease(lease: AuthorityLease, stamp = leaseStamp(lease)) {
  const { current, held, confirmed, release } = lease;
  const cursor = createHash("sha256").update(lease.cursorKey).digest("hex");
  return () => lease.current === current && lease.held === held && lease.confirmed === confirmed &&
    lease.release === release && Object.hasOwn(lease.scope, "chat") && stamp === leaseStamp(lease) &&
    lease.cursorKey instanceof Uint8Array && cursor === createHash("sha256").update(lease.cursorKey).digest("hex");
}

// The local half of a binding can never authorize anything by itself.
// A decorated binding (e.g. a job) must still run its complete check.
const local = new WeakMap<Binding, () => boolean>();
// Identity only. Even a released binding stays branded.
export function originalBinding(binding: Binding) { return local.has(binding); }

function joint<T>(binding: Binding, compare: (bound: AuthorityLease) => T) {
  const { lease, current } = binding;
  const intact = local.get(binding) ?? (() => binding.lease === lease && binding.current === current && binding.current());
  if (!intact()) return;
  const result = compare(lease);
  return intact() ? result : undefined;
}

export function observePinned(facet: ContractFacet, observe: NonNullable<ContractFacet["observePinned"]>,
  pinned: ContractGrant, binding?: Binding) {
  return binding ? joint(binding, bound => observe.call(facet, pinned, bound)) : observe.call(facet, pinned);
}

export function currentWith(ticket: ProducerTurnAdmission, compare: NonNullable<ProducerTurnAdmission["currentWith"]>,
  pending: AuthorityLease, writer: AuthorityLease, binding: Binding) {
  return joint(binding, bound => compare.call(ticket, pending, writer, bound)) === true;
}

/** Internal adapters are per operation. Never expose one on Harness or
 * retain it as the active caller of a shared service. */
export async function withAuthority<T>(env: Environment, scope: TrustedScope, expected: AuthorityUse | ((use: AuthorityUse) => boolean),
  run: (binding: Binding) => Promise<T>): Promise<T> {
  if (!env.authority || !env.durable || env.durable.readOnly || env.id !== scope.host || !Object.hasOwn(scope, "chat") ||
    !env.evidence || !env.owner || !env.work || !env.approvals || !env.contracts || !env.trace.record || !env.trace.stream) denied();
  const identity = digest(scope);
  const requested = typeof expected === "function" ? undefined : digest(expected);
  const { authority, durable, evidence } = env;
  const lease = await authority.acquire();
  if (!lease) denied();
  const holds = new Set<HeldSeat>();
  let live = true;
  try {
    const use = structuredClone(lease.use);
    if (typeof expected === "function" && !expected(structuredClone(use))) denied();
    // The stamp pins the lease's scope and use together with its custody.
    // Still compare any independently supplied objects on every observation.
    if (identity !== digest(lease.scope) || !same(use, lease.use) ||
      (typeof expected !== "function" && requested !== digest(use))) denied();
    const snapshot = leaseStamp(lease);
    const open = () => live && env.authority === authority && env.durable === durable && !durable.readOnly && env.evidence === evidence;
    const matches = () => Object.hasOwn(scope, "chat") && Object.hasOwn(lease.scope, "chat") &&
      (lease.scope === scope || identity === digest(scope)) &&
      (typeof expected === "function" || lease.use === expected || requested === digest(expected));
    const current = () => {
      try { return open() && lease.current() && matches() && leaseStamp(lease) === snapshot; }
      catch { return false; }
    };
    if (!current() || !complete(lease)) denied();
    const intact = pinLease(lease, snapshot);
    if (use.kind !== "recover" && (await env.evidence?.validate(scope, lease.basis))?.status !== "current") denied();
    if (!current()) denied();
    const binding: Binding = {
      lease, current,
      async hold(seats, settings, signal) {
        if (!current()) denied();
        const { user, chat } = lease.scope;
        const owner = { user, chat, session: lease.root };
        const seat = await seats.hold(owner, settings, "step", signal);
        if (!current() || signal?.aborted || seat.seat.closing || seat.seat.chat !== chat) {
          await seat.letGo();
          denied();
        }
        holds.add(seat);
        return {
          ...seat,
          release() { if (holds.delete(seat)) seat.release(); },
          async letGo() { if (holds.delete(seat)) await seat.letGo(); },
          async close() { if (holds.delete(seat)) await seat.close(); },
        };
      },
      allowed(s, seat, depth) {
        return current() && !seat.closing && [...holds].some(h => h.seat === seat) && sameScope(lease.scope, s) &&
          (use.kind === depth || (depth === "summary" && use.kind === "detail"));
      },
      async authorize(candidate, phase) {
        return current() && use.kind === "command" && use.action === candidate.variant.kind &&
          use.op === candidate.control.op && use.target.rev === candidate.control.expectedRev &&
          sameScope(lease.scope, candidate.scope) && commandDigest(candidate) === candidate.argsDigest &&
          await env.owner?.authorize(candidate, phase) === true && current();
      },
    };
    local.set(binding, () => binding.current === current && binding.lease === lease && open() && matches() && intact());
    return await run(binding);
  } finally {
    live = false;
    try { await Promise.all([...holds].map(h => h.letGo())); } finally { lease.release(); }
  }
}

export interface Binding {
  readonly lease: AuthorityLease;
  current(): boolean;
  hold(seats: Pick<Seats, "hold">, settings: SeatSettings, signal?: AbortSignal): Promise<HeldSeat>;
  allowed(scope: TrustedScope, seat: Seat, depth: "summary" | "detail"): boolean;
  authorize(candidate: OwnerCandidate, phase: "admission" | "effect"): Promise<boolean>;
}
