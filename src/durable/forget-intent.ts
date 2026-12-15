// §5.1. The accepted decision and its exact removal plan survive the gap
// between Pi Durable's commit, abortSubmission, forget and the host listing.
// Nothing from an unaccepted request can drive recovery.
import { createHash } from "node:crypto";
import { defineDocFamily, type JsonObject, type Tx } from "@earendil-works/pi-durable";
import type { CommandReceipt, ForgetStandingResult, Ref } from "../contract";
import { type StandingReader, type StandingRemoval, StandingRefusal } from "./forget-standing";
import type { Seat } from "./seat";

function family(kind: string) {
  return defineDocFamily<JsonObject, null>({
    kind, version: 1, scope: "session", family: true, initial: () => ({}), checkpointWhen: () => true,
  });
}
const PENDING = family("rph.standing-forget");
const RESULT = family("rph.standing-forget-result");
const CUT = family("rph.standing-cutoff");
const SLOT = "pending";

export interface Address {
  user: string;
  chat: string;
}

export interface Decision extends Address {
  key: string;
  aliases: string[];
  incarnation: string;
  principal: string;
  host: string;
  space: string;
  receipt: CommandReceipt;
  removal: StandingRemoval;
}

export interface Intent extends Decision {
  cutoff: Ref;
}

function hash(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

function operation({ user, chat }: Address, op: string) {
  return hash([user, chat, op]);
}

export function intentOf(decision: Decision): Intent {
  const { key, space, incarnation, receipt } = decision;
  return {
    ...decision,
    cutoff: { kind: CUT.definition.kind, space, id: key, rev: incarnation, digest: hash([key, incarnation, receipt.argsDigest]) },
  };
}

function requireSame(condition: unknown): asserts condition {
  if (!condition) throw new StandingRefusal("unresolved");
}

export async function pendingStanding(seat: Seat): Promise<Intent | undefined> {
  const doc = await seat.harness.snapshot(PENDING, SLOT, seat.own);
  if (!doc) return undefined;
  const intent = doc.intent as unknown as Intent;
  requireSame(intent && intent.chat === seat.chat && intent.receipt.state === "pending" && doc.digest === hash(intent));
  return intent;
}

export async function standingCutoff(seat: Seat, key: string): Promise<Ref | undefined> {
  const doc = await seat.harness.snapshot(CUT, key, seat.own);
  return doc?.ref as unknown as Ref | undefined;
}

export interface Outcome {
  host: string;
  principal: string;
  result: ForgetStandingResult;
}

export async function standingOutcome(seat: Seat, scope: Address, op: string): Promise<Outcome | undefined> {
  const doc = await seat.harness.snapshot(RESULT, operation(scope, op), seat.own);
  if (!doc) return undefined;
  const value = doc.value as unknown as Outcome;
  requireSame(value?.result.receipt.op === op);
  return value;
}

/** The operation becomes irrevocable here, under the same host pin as the CAS. */
export async function acceptStanding(tx: Tx, intent: Intent) {
  const pending = await tx.doc(PENDING, SLOT, null);
  requireSame(!pending.intent);
  pending.intent = JSON.parse(JSON.stringify(intent));
  pending.digest = hash(intent);
  const cut = await tx.doc(CUT, intent.key, null);
  cut.ref = { ...intent.cutoff };
}

export interface FinishStanding {
  reader(seat: Seat): StandingReader;
  /** Idempotent exact-key cleanup, including the private standing cache. */
  outside(seat: Seat, intent: Intent): Promise<void>;
  now(): number;
}

/** The index is in the same Pi forget as the conversations and documents.
 * Its absence proves the removal committed, even if a parent row remains
 * for a surviving fork. Never resubmit a plan against a replacement index. */
export async function finishStanding(seat: Seat, intent: Intent, hooks: FinishStanding): Promise<ForgetStandingResult> {
  const { key, user, incarnation, removal, receipt, cutoff } = intent;
  const { harness, own } = seat;
  const pendingIntent = await pendingStanding(seat);
  requireSame(pendingIntent && hash(pendingIntent) === hash(intent));
  requireSame((await standingCutoff(seat, key))?.digest === cutoff.digest);
  const reader = hooks.reader(seat);
  const current = await reader.incarnation(seat, user, key);
  if (current !== undefined) {
    requireSame(current === incarnation && await seat.find(`standing:${key}`, own) === removal.head);
    for (const { conversation, id } of removal.passive) {
      const answer = await harness.abortSubmission(id, own, conversation);
      if (answer === "aborted") continue;
      const row = await seat.submitted(id);
      requireSame(answer === "settled" && row?.conversationId === conversation && row.status === "unanswered" && row.reason === "aborted");
    }
    // Pi closes ownership transitively. A new dependent after a crash must
    // never be swept up by a decision that didn't include it.
    const plan = await harness.forget(removal.conversations, { documents: removal.documents, plan: true }, own);
    const owned = new Set(removal.conversations);
    requireSame(plan.status === "planned" && plan.conversations.length === owned.size && plan.conversations.every((id) => owned.has(id)));
    const answer = await harness.forget(removal.conversations, { documents: removal.documents }, own);
    requireSame(answer.status === "forgotten");
  }
  requireSame(await reader.incarnation(seat, user, key) === undefined);
  requireSame(await seat.find(`standing:${key}`, own) === undefined);
  await hooks.outside(seat, intent);
  const result: ForgetStandingResult = {
    forgot: true, cutoff, letGo: removal.letGo,
    receipt: { ...receipt, state: "effective", affected: [key], effectiveAt: hooks.now() },
  };
  await harness.commit(async (tx) => {
    const pending = await tx.doc(PENDING, SLOT, null);
    requireSame(pending.digest === hash(intent));
    const doc = await tx.doc(RESULT, operation(intent, receipt.op), null);
    requireSame(!doc.value);
    doc.value = JSON.parse(JSON.stringify({ host: intent.host, principal: intent.principal, result }));
    await tx.retireDoc(PENDING, SLOT);
  }, own);
  return result;
}

interface Gate {
  using: Map<string, number>;
  locked?: Set<string>;
}
// Distinct callers of the shared seat participate in the same admission.
const gates = new WeakMap<Seat, Gate>();
export function standingGate(seat: Seat) {
  let value = gates.get(seat);
  if (!value) gates.set(seat, value = { using: new Map() });
  return value;
}

/** Acquire before starting a writer, opening even an empty record, copying
 * a branch or listing a key. Hold through commit and any deferred #remember.
 * A whole-seat operation (branch, root forget) supplies no keys. */
export async function useStanding<T>(seat: Seat, keys: readonly string[], work: () => Promise<T>): Promise<T> {
  const state = standingGate(seat);
  const names = keys.length ? [...new Set(keys)] : [""];
  const { locked } = state;
  if (locked && (!keys.length || names.some((key) => locked.has(key)))) throw new StandingRefusal("at-work");
  for (const key of names) state.using.set(key, (state.using.get(key) ?? 0) + 1);
  try {
    const intent = await pendingStanding(seat);
    if (intent && (!keys.length || names.some((name) => intent.aliases.includes(name)))) throw new StandingRefusal("unresolved");
    return await work();
  } finally {
    for (const key of names) {
      const remaining = state.using.get(key)! - 1;
      if (remaining) state.using.set(key, remaining);
      else state.using.delete(key);
    }
  }
}
