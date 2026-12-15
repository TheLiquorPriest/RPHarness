// §5.1, carry 8. A standing forget is an authenticated press, separate from
// root forget. The host pins changing grants, aliases and dependencies. Pi
// Durable records the decision before a passive input or listing can change.
import type { Tx } from "@earendil-works/pi-durable";
import type {
  CommandReceipt, ForgetStandingResult, OwnerCandidate, OwnerPort, SessionsApi,
  StorePort, TrustedScope,
} from "../contract";
import { chatSegment, keySegment } from "../keys";
import { rootForgetPending } from "../durable/forget";
import type { HeldSeat } from "../durable/seats";
import { INDEX } from "../durable/standing";
import type { Seat } from "../durable/seat";
import { planStanding, StandingRefusal, type Refusal, type StandingReader } from "../durable/forget-standing";
import {
  acceptStanding, finishStanding, intentOf, pendingStanding, standingCutoff, standingGate,
  standingOutcome, type Address, type Intent,
} from "../durable/forget-intent";

export interface StandingTarget {
  key: string;
  /** All names that can reach the key at the pinned membership revision. */
  aliases: readonly string[];
  rev: string;
}

export interface StandingPin {
  target: StandingTarget;
  /** Check actual ownership, active writers, waits, jobs and dependencies
   * under the pin. Inside Pi's commit use only tx and synchronous host facts. */
  check(tx: Tx): Promise<"ready" | Refusal>;
  release(): void;
}

export interface StandingForgetDeps {
  owner: OwnerPort;
  store: StorePort;
  readOnly: boolean;
  now(): number;
  scan(scope: TrustedScope): number;
  reader(seat: Seat): StandingReader;
  hold(scope: TrustedScope): Promise<HeldSeat>;
  /** Validate the authenticated scope including current grant, path and generation. */
  current(scope: TrustedScope): boolean;
  /** Use the shared control service's canonical digest and operation namespace. */
  digest(request: Omit<OwnerCandidate, "argsDigest">): string;
  resolve(scope: TrustedScope, key: string): Promise<StandingTarget | undefined>;
  /** Pin current routing, command revision and grant through release. */
  pin(seat: Seat, candidate: OwnerCandidate): Promise<StandingPin | Refusal>;
  /** Count through release. A pending decision remains unresolved across errors. */
  activity(scope: Address): () => void;
  pending(scope: Address, op: string, active: boolean): void;
  /** Drop only this key's records, holds, failures and cached conversation ids. */
  invalidate(seat: Seat, scope: Address, key: string, conversations: readonly number[]): Promise<void>;
}

type Scope = TrustedScope & Address;
const present = (value: unknown): value is string => typeof value === "string" && value.length > 0;
function chatScope(scope: TrustedScope): scope is Scope {
  return [scope.user, scope.chat, scope.host, scope.generation, scope.principal, scope.grant?.rev,
    scope.grant?.id, scope.grant?.space, scope.grant?.kind, scope.grant?.digest,
    scope.path?.branch, scope.path?.space, scope.path?.epoch].every(present);
}

function base(chat: string, key: string) {
  return `standing/${chatSegment(chat)}/${keySegment(key)}`;
}

/** Use before an ancestor fallback, including carry of earlier databases.
 * A local replacement stands on its own and never removes the cut. */
export async function canInheritStanding(seat: Seat, store: StorePort, scope: Address, key: string) {
  if (seat.chat !== scope.chat || await standingCutoff(seat, key)) return false;
  return await store.get({ user: scope.user }, `${base(scope.chat, key)}/cutoff`) === undefined;
}

/** A read of the listing must never create a replacement for a deleted key. */
export async function listedStanding(seat: Seat, key: string) {
  const pending = await pendingStanding(seat);
  if (pending?.aliases.includes(key)) return false;
  return !await standingCutoff(seat, key) || await seat.harness.snapshot(INDEX, key, seat.own) !== undefined;
}

export function standingDeletion(d: StandingForgetDeps) {
  const hooks = {
    reader: (seat: Seat) => d.reader(seat), now: () => d.now(),
    async outside(seat: Seat, intent: Intent) {
      const { user, chat, key, cutoff } = intent;
      await d.store.set({ user }, `${base(chat, key)}/cutoff`, { ...cutoff });
      // standingSession() normalizes punctuation. Its result is not a key:
      // two distinct records can share a root id. Keep lead mail and files.
      await d.store.update({ user }, `standing/${chatSegment(chat)}/keys`, (current) => {
        if (current === undefined) return current;
        if (!current || typeof current !== "object" || Array.isArray(current)) throw new StandingRefusal("unresolved");
        const { [key]: _removed, ...others } = current;
        return others;
      });
      await d.invalidate(seat, { user, chat }, key, intent.removal.conversations);
    },
  };

  async function finish(seat: Seat, scope: Address, intent: Intent) {
    d.pending(scope, intent.receipt.op, true);
    const result = await finishStanding(seat, intent, hooks);
    d.pending(scope, intent.receipt.op, false);
    return result;
  }

  /** Seat lifecycle only, before carrying or admitting any work. A copied
   * or unreadable pending decision must hold the open, never authorize it. */
  async function recover(seat: Seat, scope: Address) {
    const intent = await pendingStanding(seat);
    if (!intent) return;
    if (d.readOnly || scope.user !== intent.user || scope.chat !== intent.chat) throw new StandingRefusal("unresolved");
    const state = standingGate(seat);
    if (state.locked || state.using.size) throw new StandingRefusal("at-work");
    const end = d.activity(scope);
    state.locked = new Set(intent.aliases);
    try {
      await finish(seat, scope, intent);
    } finally {
      delete state.locked;
      end();
    }
  }

  async function read<T>(request: TrustedScope, lookup: (seat: Seat, scope: Scope) => Promise<T>) {
    const scope = structuredClone(request);
    if (!chatScope(scope) || !d.current(scope)) return undefined;
    const held = await d.hold(scope);
    try {
      if (held.seat.chat !== scope.chat || !d.current(scope)) return undefined;
      const value = await lookup(held.seat, scope);
      return d.current(scope) ? value : undefined;
    } finally {
      held.release();
    }
  }

  const incarnation: NonNullable<SessionsApi["incarnation"]> = async (scope, key) =>
    read(scope, async (seat, bound) => {
      const target = await d.resolve(bound, key);
      if (!target || target.key !== key || !await listedStanding(seat, key) || standingGate(seat).locked?.has(key)) return undefined;
      return d.reader(seat).incarnation(seat, bound.user, key);
    });

  async function receipt(scope: TrustedScope, op: string) {
    return read(scope, async (seat, bound) => {
      const saved = await standingOutcome(seat, bound, op);
      if (saved) return saved.host === bound.host && saved.principal === bound.principal ? saved.result.receipt : undefined;
      const intent = await pendingStanding(seat);
      return intent?.user === bound.user && intent.host === bound.host && intent.principal === bound.principal
        && intent.receipt.op === op ? intent.receipt : undefined;
    });
  }

  const forgetStanding: NonNullable<SessionsApi["forgetStanding"]> = async (user, chat, key, expected, control, owner) => {
    const request: CommandReceipt = {
      op: control?.op ?? "", requested: "forgetStanding", argsDigest: "", observed: control?.expectedRev ?? "",
      generation: owner?.generation ?? "", target: key, affected: [], survivors: [], state: "requested",
    };
    function refuse(why: Refusal, state: CommandReceipt["state"] = "refused"): ForgetStandingResult {
      return { forgot: false, why, receipt: { ...request, state, reason: why } };
    }
    if (!owner || !control || !chatScope(owner) || owner.user !== user || owner.chat !== chat
      || ![key, expected, control.op, control.expectedRev, owner.intent?.digest, owner.intent?.id,
        owner.intent?.space, owner.intent?.rev, owner.intent?.kind].every(present)) return refuse("forbidden");
    if (d.readOnly) return refuse("read-only");
    if (control.epoch !== owner.path.epoch || control.sessionIncarnation !== expected
      || (control.turn !== undefined && control.turn !== owner.path.turn)
      || (control.attempt !== undefined && control.attempt !== owner.path.attempt)) return refuse("stale");

    const raw = structuredClone({ scope: owner, control, variant: { kind: "forgetStanding" as const, key, incarnation: expected } });
    const { scope } = raw;
    try {
      request.argsDigest = d.digest(raw);
      if (!present(request.argsDigest) || !d.current(scope)
        || await d.owner.authorize({ ...raw, argsDigest: request.argsDigest }, "admission") !== true) return refuse("forbidden");
    } catch {
      return refuse("forbidden");
    }
    const candidate = { ...raw, argsDigest: request.argsDigest };

    const end = d.activity(scope);
    let held: HeldSeat | undefined;
    let pin: StandingPin | undefined;
    let locked: ReturnType<typeof standingGate> | undefined;
    let deciding = false;
    try {
      held = await d.hold(scope);
      const { seat } = held;
      if (seat.chat !== chat || !d.current(scope)) return refuse("forbidden");
      async function replay() {
        const saved = await standingOutcome(seat, scope, request.op);
        if (!saved) return undefined;
        if (saved.host !== scope.host || saved.principal !== scope.principal || !d.current(scope)) return refuse("forbidden");
        if (saved.result.receipt.argsDigest !== request.argsDigest) return refuse("stale");
        d.pending(scope, request.op, false);
        return saved.result;
      }
      const saved = await replay();
      if (saved) return saved;
      const pending = await pendingStanding(seat);
      if (pending) {
        if (pending.user !== user || pending.host !== scope.host || pending.principal !== scope.principal
          || !d.current(scope)) return refuse("forbidden");
        if (pending.receipt.op !== request.op) return refuse("at-work");
        if (pending.receipt.argsDigest !== request.argsDigest) return refuse("stale");
        return { forgot: false, why: "unresolved", receipt: pending.receipt };
      }
      const acquired = await d.pin(seat, candidate);
      if (typeof acquired === "string") return refuse(acquired);
      pin = acquired;
      const { target } = pin;
      if (target.key !== key || target.rev !== raw.control.expectedRev) return refuse("stale");
      const limit = d.scan(scope);
      if (!Number.isSafeInteger(limit) || target.aliases.length >= limit || !target.aliases.every(present)) return refuse("unresolved");
      const aliases = new Set([key, ...target.aliases]);
      const state = standingGate(seat);
      if (state.locked || state.using.has("") || [...aliases].some((name) => state.using.has(name))) return refuse("at-work");
      locked = state;
      state.locked = aliases;
      // The pin can wait behind a press that completed after the first lookup.
      const raced = await replay();
      if (raced) return raced;
      if (await pendingStanding(seat)) return refuse("at-work");
      const reader = d.reader(seat);
      if (await rootForgetPending(seat, reader)) return refuse("unresolved");
      const current = await reader.incarnation(seat, user, key);
      if (!current) return refuse("none");
      if (current !== expected) return refuse("stale");
      const inbox = await d.store.get({ user }, `${base(chat, key)}/inbox`);
      if (inbox !== undefined && (!Array.isArray(inbox) || inbox.length)) return refuse("dependent");

      const plan = await planStanding(seat, reader, key, limit - aliases.size);
      const intent = intentOf({
        user, chat, key, host: scope.host, principal: scope.principal, space: scope.path.space,
        aliases: [...aliases], incarnation: expected, removal: plan.removal,
        receipt: { ...request, state: "pending" },
      });
      if (await d.owner.authorize(candidate, "effect") !== true) return refuse("forbidden");
      if (await reader.incarnation(seat, user, key) !== expected
        || await seat.find(`standing:${key}`, seat.own) !== plan.removal.head) return refuse("stale");
      await seat.harness.commit(async (tx) => {
        await plan.compare(tx);
        await acceptStanding(tx, intent);
        const ready = await acquired.check(tx);
        if (ready !== "ready") throw new StandingRefusal(ready);
        if (d.readOnly) throw new StandingRefusal("read-only");
        if (!d.current(scope)) throw new StandingRefusal("forbidden");
        deciding = true;
      }, seat.own);
      return await finish(seat, scope, intent);
    } catch (error) {
      if (deciding) d.pending(scope, request.op, true);
      if (!deciding && error instanceof StandingRefusal) return refuse(error.why);
      return refuse("unresolved", deciding ? "uncertain" : "refused");
    } finally {
      if (locked) delete locked.locked;
      try {
        pin?.release();
      } finally {
        held?.release();
        end();
      }
    }
  };

  return { incarnation, forgetStanding, receipt, recover };
}
