// §5.1. LiveHub's owner boundary. The same Pi Durable commit compares the
// head, admits the local effect (or its conditional destination) and saves the
// result. Nothing on the read or duplicate path dispatches an effect.
import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { JsonObject, Tx } from "@earendil-works/pi-durable";
import type {
  ApprovalDelivery, CommandReceipt, CommandResult, Control, LiveCommand, OwnerCandidate, OwnerScope, PageRequest,
  RunOnChange, TrustedScope,
} from "../../contract";
import { generationPin, retryNow, type GenerationPin } from "../../durable/retry";
import { bindActor, bindingKey } from "./seated";
import type { Seat } from "../../durable/seat";
import { plainJson } from "../../durable/said";
import type { Activation, HoldSelector, Holds } from "../../jobs/hold";
import { candidateOf, digest, execution, family, named, scopeOf, spaceOf, validCommand, validScope } from "./identity";
import type { ControlActor, ControlHooks, ControlPorts, Decision, Forgot, ForgetReason } from "./ports";
import { matches, selection, selector, type ControlHead } from "./targets";
import { boundedPage, emptyPage, endedWait, openQuestion, prepareWait, putWait, questionId, readProjection, waitPage, type WaitState, type WaitProjection } from "./waits";

const OP = family("rph.live-command");
const HELD = family("rph.live-hold");
const MODEL = family("rph.live-model");

type Value = CommandResult["value"] | ApprovalDelivery | Forgot;
type Result = { receipt: CommandReceipt; value: Value };
type Operation = { custody?: string; candidate: OwnerCandidate; result: Result; checkpoint?: string };

function address(scope: TrustedScope, op: string) {
  return digest([spaceOf(scope), scope.principal, op]);
}

function holdKey(scope: TrustedScope, key: HoldSelector, lifetime: string) {
  return digest([spaceOf(scope), scope.path.branch, scope.path.epoch, lifetime, key]);
}

function modelKey(scope: TrustedScope, run: string, agent: string) {
  return digest([execution(scope), run, agent]);
}

function operation(doc: Readonly<JsonObject> | undefined): Operation | undefined {
  if (!doc?.operation) return undefined;
  const saved = JSON.parse(JSON.stringify(doc.operation)) as Operation;
  const { scope, control, variant, argsDigest } = saved.candidate;
  const candidate = candidateOf({ ...scope, chat: scope.chat }, control, variant);
  if (candidate.argsDigest !== argsDigest || argsDigest !== saved.result.receipt.argsDigest) throw new Error("command_digest");
  return { ...saved, candidate };
}

function refused(reason: string): Decision<never> {
  return { state: "refused", reason };
}

function result(c: OwnerCandidate, decision: Decision<Value>, now: number, head?: ControlHead,
  affected: string[] = [], survivors: string[] = []): Result {
  if ((decision.state === "pending" || decision.state === "uncertain") && !named(decision.event)) throw new Error("command_event");
  const effective = decision.state === "effective";
  const receipt: CommandReceipt = {
    op: c.control.op, requested: c.variant.kind, argsDigest: c.argsDigest, observed: head?.rev ?? c.control.expectedRev,
    generation: c.scope.generation, target: head?.target ?? "", affected: decision.state === "refused" ? [] : affected, survivors,
    state: decision.state, ...(decision.state === "refused" ? { reason: decision.reason } : decision.event ? { event: decision.event } : {}),
    ...(effective ? { effectiveAt: now } : {}),
  };
  return { receipt, value: effective ? decision.value : null };
}

/** A destination reconciles its own original event, in the transaction that
 * proves its outcome. Uncertainty is never resolved by repeating a command. */
export async function finishEffect<C extends LiveCommand>(tx: Tx, c: OwnerCandidate & { variant: C }, event: string,
  outcome: Extract<Decision<NonNullable<CommandResult<C>["value"]>>, { state: "effective" | "refused" }>, at: number) {
  if (!named(event) || digest({ scope: c.scope, control: c.control, variant: c.variant }) !== c.argsDigest) return false;
  const doc = await tx.doc(OP, address(c.scope, c.control.op), null);
  const prior = operation(doc);
  if (!prior || prior.candidate.argsDigest !== c.argsDigest || prior.result.receipt.event !== event
    || !["pending", "uncertain"].includes(prior.result.receipt.state)) return false;
  const receipt = prior.result.receipt;
  receipt.state = outcome.state;
  if (outcome.state === "effective") {
    receipt.effectiveAt = at;
    prior.result.value = outcome.value;
  } else {
    receipt.reason = outcome.reason;
    receipt.affected = [];
  }
  doc.operation = plainJson(prior);
  return true;
}

class AuthorityLost extends Error {
  constructor() { super("control_lost"); }
}

function stagedStop(ports: ControlPorts, { variant }: Pick<OwnerCandidate, "variant">) {
  return (variant.kind === "stopTalk" && !!ports.stopTalk) || (!!ports.captureStop &&
    (variant.kind === "stopSession" || variant.kind === "stopLane" || variant.kind === "stopTurn"));
}

function live(ports: ControlPorts, c: OwnerCandidate, head: ControlHead) {
  return !ports.closing() && ports.current(structuredClone(c), structuredClone(head)) === true;
}

async function permitted(ports: ControlPorts, c: OwnerCandidate, head: ControlHead) {
  return !ports.closing() && await ports.access(structuredClone(c.scope), "command") === true
    && await ports.owner.authorize(structuredClone(c), "effect") === true && live(ports, c, head);
}

async function freshHead(ports: ControlPorts, tx: Tx, c: OwnerCandidate) {
  const scan = ports.limits(c.scope).scan;
  if (!Number.isSafeInteger(scan) || scan <= 0 || ports.closing()) return;
  const head = await ports.head(tx, structuredClone(c), scan);
  if (!head || head.members.length > scan || (head.items?.length ?? 0) > scan || !matches(c, head)) return;
  return JSON.parse(JSON.stringify(head)) as ControlHead;
}

function validChoice(c: OwnerCandidate, on: Required<RunOnChange>) {
  return c.variant.kind === "runOn" && !!on && [on.connection, on.model, on.effort].every(named)
    && validCommand({ ...c, variant: { ...c.variant, on } })
    && (c.variant.on.connection === undefined || c.variant.on.connection === on.connection)
    && (c.variant.on.model === undefined || c.variant.on.model === on.model)
    && (c.variant.on.effort === undefined || c.variant.on.effort === on.effort);
}

export type Choice = { pi: GenerationPin; candidate: OwnerCandidate & { variant: Extract<LiveCommand, { kind: "runOn" }> }; on: Required<RunOnChange> };

async function checkedChoice(tx: Tx, scope: TrustedScope, run: string, agent: string, ports: ControlPorts, actor: ControlActor) {
  const doc = await tx.doc(MODEL, modelKey(scope, run, agent), null);
  if (!doc.choice) return;
  const choice = JSON.parse(JSON.stringify(doc.choice)) as Choice;
  if (!Object.hasOwn(choice.candidate.scope, "chat")) Object.assign(choice.candidate.scope, { chat: undefined });
  const first = doc.used !== true;
  const c = choice.candidate;
  if (c.variant.kind !== "runOn" || c.variant.run !== run || c.variant.agent !== agent || execution(c.scope) !== execution(scope)
    || c.scope.principal !== scope.principal || digest(c.scope.grant) !== digest(scope.grant)
    || !validCommand(c) || !validChoice(c, choice.on) || candidateOf(c.scope, c.control, c.variant).argsDigest !== c.argsDigest) throw new AuthorityLost();
  const saved = operation(await tx.doc(OP, address(c.scope, c.control.op), null));
  if (saved?.candidate.argsDigest !== c.argsDigest || saved.result.receipt.event !== c.argsDigest
    || saved.result.receipt.state !== (first ? "pending" : "effective")) throw new AuthorityLost();
  if (actor.deferred) {
    const current = await actor.deferred(c, choice.pi, choice.on);
    if (!current?.()) throw new AuthorityLost();
    return { choice, first, current };
  }
  const head = await freshHead(ports, tx, c);
  if (!head?.pi || !choice.pi || digest(head.pi) !== digest(choice.pi) || !await permitted(ports, c, head)) throw new AuthorityLost();
  const current = () => live(ports, c, head);
  const checked = await ports.resolveModel?.({ candidate: structuredClone(c), command: structuredClone(c.variant),
    head: structuredClone(head), current }, structuredClone(choice.on));
  if (!checked || digest(checked) !== digest(choice.on) || !await permitted(ports, c, head)) throw new AuthorityLost();
  return { choice, first, current };
}

/** Only the original exhausted standing checkpoint may consume a pending decision. A proved
 * historical outcome can still be reconciled by finishEffect without dispatch. */
export async function useRetry(tx: Tx, c: OwnerCandidate & { variant: Extract<LiveCommand, { kind: "retry" }> },
  event: string, ports: ControlPorts, resume: (current: () => boolean) => Promise<"again">, at: number) {
  c = structuredClone(c);
  if (c.variant.kind !== "retry" || !validCommand(c) || candidateOf(c.scope, c.control, c.variant).argsDigest !== c.argsDigest) return false;
  const saved = operation(await tx.doc(OP, address(c.scope, c.control.op), null));
  if (saved?.candidate.argsDigest !== c.argsDigest || saved.result.receipt.state !== "pending"
    || saved.result.receipt.event !== event) return false;
  const head = await freshHead(ports, tx, c);
  if (!head?.exhausted || head.pi || !named(head.exhausted.checkpoint) || saved.checkpoint !== head.exhausted.checkpoint ||
    !c.control.sessionIncarnation || !c.control.attempt ||
    !await permitted(ports, c, head)) return false;
  const current = () => live(ports, c, head);
  if (!current()) return false;
  const value = await resume(current);
  if (value !== "again" || !current()
    || !await finishEffect(tx, c, event, { state: "effective", value }, at) || !current()) throw new AuthorityLost();
  return true;
}

/** Close an unused override with its actual terminal cause. A completed
 * override's receipt stays effective after its run ends. */
export async function endRunOn(tx: Tx, scope: TrustedScope, run: string, agent: string, at: number) {
  const key = modelKey(scope, run, agent);
  const doc = await tx.doc(MODEL, key, null);
  if (doc.choice && !doc.used) {
    const { candidate } = doc.choice as unknown as Choice;
    if (!await finishEffect(tx, candidate, candidate.argsDigest, { state: "refused", reason: "ended" }, at))
      throw new Error("run_on_conflict");
  }
  await tx.retireDoc(MODEL, key);
}

type Binding = { address: string; signal: AbortSignal; current(): boolean };
type Projection = {
  talk?: Awaited<ReturnType<NonNullable<ControlPorts["stopTalk"]>>>;
  job?: () => Promise<void>;
  stop?: () => Promise<boolean>;
  interrupted?: true;
  wait?: WaitState;
  finish?: (committed: boolean) => boolean;
  release?: boolean;
  current?: () => boolean;
};

export function liveControls(ports: ControlPorts, holds: Holds, closing: () => boolean, publishWait: (scope: TrustedScope, projection: WaitProjection, activation: Activation) => void,
  wake: () => void, track: <T>(promise: Promise<T>) => Promise<T>,
  compatible: (scope: TrustedScope, key: HoldSelector) => boolean, lifetime: (actor: ControlActor) => () => boolean) {
  const owner = {};
  const authorize = async (c: OwnerCandidate, phase: "admission" | "effect") =>
    await ports.owner.authorize(structuredClone(c), phase) === true;
  const access = async (scope: TrustedScope, mode: Parameters<ControlPorts["access"]>[1]) =>
    await ports.access(structuredClone(scope), mode) === true;

  function binding(scope: TrustedScope, key: HoldSelector): Binding | undefined {
    const pin = ports.activation(scope, key);
    if (!pin || !named(pin.lifetime) || pin.signal.aborted || !compatible(scope, key)) return;
    const { lifetime, signal } = pin;
    return {
      address: holdKey(scope, key, lifetime), signal,
      current() {
        const next = ports.activation(scope, key);
        return !closing() && !signal.aborted && next?.signal === signal && next.lifetime === lifetime && compatible(scope, key);
      },
    };
  }

  async function withSeat<T>(scope: TrustedScope, read: (seat: Seat) => Promise<T>, signal?: AbortSignal) {
    const held = await ports.seat(structuredClone(scope), signal);
    try {
      return await read(held.seat);
    } finally {
      held.release();
    }
  }

  async function projected(input: TrustedScope, state: WaitState, held?: Seat) {
    const scope = scopeOf(input);
    const id = state.record.id;
    const pin = ports.activation(scope);
    if (!pin || pin.signal.aborted || !await access(scope, "restore")) return;
    async function read(seat: Seat) {
      const proof = await readProjection(seat, scope, id);
      if (!proof || !await access(scope, "restore") || !pin || pin.signal.aborted || ports.activation(scope)?.signal !== pin.signal) return;
      publishWait(scope, proof, pin);
    }
    if (held) await read(held);
    else await withSeat(scope, read);
  }

  const requiresCustody = ({ variant }: OwnerCandidate) => !!ports.custody &&
    (variant.kind === "approval" || variant.kind === "answerJob" || variant.kind === "cancelJob" || stagedStop(ports, { variant }));
  const original = (saved: Operation) => {
    if (!requiresCustody(saved.candidate)) return true;
    return !!saved.custody && saved.custody === ports.custody?.(saved.candidate);
  };

  async function lookup(input: OwnerScope, op: string) {
    const scope = scopeOf(input);
    if (!validScope(scope) || !scope.intent || !named(op) || !await access(scope, "receipt")) return;
    return withSeat(scope, async (seat) => {
      if (!await access(scope, "receipt")) return;
      const saved = operation(await seat.harness.snapshot(OP, address(scope, op), seat.own));
      if (!saved || !original(saved) || digest(scope) !== digest(saved.candidate.scope) || !await authorize(saved.candidate, "admission") || !await access(scope, "receipt")) return;
      return saved;
    });
  }

  async function enact(seat: Seat, tx: Tx, candidate: OwnerCandidate, head: ControlHead, projection: Projection, pin?: Binding): Promise<Result> {
    const { scope, control } = candidate;
    const v = structuredClone(candidate.variant);
    const current = () => !closing() && (!pin || pin.current()) && live(ports, candidate, head);
    const base = { tx, candidate: structuredClone(candidate), head: structuredClone(head), current };
    const stage = (pin: () => boolean, deliver: () => Promise<void>) => {
      projection.current = () => current() && pin();
      projection.job = async () => {
        if (await permitted(ports, candidate, head) && projection.current?.()) await deliver();
      };
    };
    const now = () => ports.clock.now();
    const deny = (why: string) => result(candidate, refused(why), now(), head);
    // The Pi writer pins durable facts. Volatile membership and permission
    // can change while the host checks the mandate. Never retarget a press.
    const pinned = digest(head);
    const allowed = async () => {
      const latest = await freshHead(ports, tx, candidate);
      if (!latest || digest(latest) !== pinned || (!stagedStop(ports, candidate) && !await permitted(ports, candidate, head)) || !current()) return false;
      projection.current = current;
      return true;
    };
    const key = selector(candidate);
    if (key || v.kind === "stopLane" || v.kind === "stopSession" || v.kind === "stopTurn") {
      const chosen = selection(candidate, head);
      if (!chosen) return deny("unresolved");
      let answer: Decision<boolean>;
      if (key) {
        if (!pin || !pin.current()) return deny("stale");
        const doc = await tx.doc(HELD, pin.address, null);
        const held = v.kind.startsWith("pause");
        if ((doc.held === true) === held) return deny("unchanged");
        if (!await allowed() || !current()) return deny("forbidden");
        const revision = Number(doc.revision ?? 0) + 1;
        if (!Number.isSafeInteger(revision)) return deny("unavailable");
        const publication = holds.publication(scope.user, key, pin.address, pin.signal);
        projection.current = () => publication.active() && current();
        projection.finish = publication.stage(revision, held);
        projection.release = !held;
        doc.revision = revision;
        doc.held = held;
        answer = { state: "effective", value: true };
      } else if (v.kind === "stopLane" || v.kind === "stopSession" || v.kind === "stopTurn") {
        if (!await allowed() || !current()) return deny("forbidden");
        if (ports.captureStop) {
          const deliver = ports.captureStop(candidate, head, chosen.selected);
          if (!deliver) return deny("stale");
          projection.stop = async () => await permitted(ports, candidate, head) && current() && deliver();
          answer = { state: "pending", event: candidate.argsDigest };
        } else answer = await ports.stop?.({ ...base, command: v }, chosen.selected) ?? refused("unavailable");
      } else return deny("unavailable");
      return result(candidate, answer, now(), head, chosen.selected.map((m) => m.id), chosen.survivors);
    }

    const pi = head.pi;
    if (v.kind === "runOn" && !pi) return deny("stale");
    const bound = pi && seat.requestGate(pi);
    const claimed = () => !!bound && bound.gate.owner === owner &&
      bound.gate.binding === bindingKey(scope, control.run!, head.target) && bound.current();
    if ((v.kind === "retry" || v.kind === "runOn") && pi) {
      if (head.exhausted || !control.attempt || !claimed()) return deny("stale");
      const actual = await generationPin(tx, pi.conversationId);
      if (!actual || digest(actual) !== digest(pi) || !claimed()) return deny("stale");
    }
    let decision: Decision<Value> | undefined;
    if (v.kind !== "answer" && v.kind !== "runOn" && !(v.kind === "retry" && pi) && (!await allowed() || !current())) return deny("forbidden");
    switch (v.kind) {
      case "answer": {
        const question = await openQuestion(tx, scope, v.question);
        if (!question || question.ask.agent.id !== v.agent || question.ask.run !== v.run || question.ask.call !== v.call
          || question.ask.rev !== control.expectedRev || closing()) return deny("stale");
        if (!await allowed() || !current()) return deny("forbidden");
        const delivery = await ports.answer?.({ ...base, command: v }, question.ask);
        if (!delivery) return deny("unavailable");
        const { pin: answerPin, ...outcome } = delivery;
        decision = outcome;
        if (answerPin) {
          projection.current = () => current() && answerPin() === true;
          if (!projection.current()) throw new AuthorityLost();
        }
        if (decision?.state === "effective") {
          const state = endedWait(question.record, "answered", now());
          if (!await putWait(tx, scope, state, question.record.rev)) throw new Error("answer_conflict");
          projection.wait = state;
        }
        break;
      }
      case "runOn": {
        const doc = await tx.doc(MODEL, modelKey(scope, v.run, v.agent), null);
        const prior = doc.choice ? JSON.parse(JSON.stringify(doc.choice)) as Choice : undefined;
        const on = await ports.resolveModel?.({ candidate: base.candidate, head: base.head, current, command: v }, prior?.on);
        if (!on || !validChoice(candidate, on) || !bound?.gate.supports(on)) return deny("unsupported");
        if (!await allowed() || !current()) return deny("forbidden");
        if (bound.gate.reserved()) return deny("conflict");
        if (prior && !doc.used && !await finishEffect(tx, prior.candidate, prior.candidate.argsDigest,
          { state: "refused", reason: "superseded" }, now())) return deny("conflict");
        if (!current() || !claimed()) throw new AuthorityLost();
        projection.current = () => current() && claimed();
        doc.choice = plainJson({ candidate, on, pi });
        doc.used = false;
        decision = { state: "pending", event: candidate.argsDigest };
        break;
      }
      case "retry": {
        if (!pi) {
          if (head.exhausted && named(head.exhausted.checkpoint) && control.sessionIncarnation && control.attempt)
            decision = await ports.again?.({ ...base, command: v }, head.exhausted.checkpoint);
          break;
        }
        if (!bound || pi.phase !== "retry" || bound.gate.held()) return deny("unavailable");
        const doc = await tx.doc(MODEL, modelKey(scope, v.run, v.agent), null);
        const active = () => current() && claimed() && !bound.gate.held();
        if (!await allowed() || !active()) return deny("forbidden");
        const value = await retryNow(tx, seat.harness, pi, () => active() ? "owned" : "unknown");
        if (!value) return deny("stale");
        projection.current = active;
        projection.interrupted = true;
        doc.retry = plainJson({ pi, op: control.op, event: candidate.argsDigest });
        decision = { state: "effective", value };
        break;
      }
      case "say": decision = await ports.say?.({ ...base, command: v }); break;
      case "tell": decision = await ports.tell?.({ ...base, command: v }); break;
      case "stopTalk": {
        const talk = projection.talk;
        if (!talk || !await talk.reserve(tx) || !current() || !talk.current()) return deny("stale");
        projection.current = () => current() && talk.current();
        projection.stop = async () => await permitted(ports, candidate, head) && current() && talk.current() && talk.deliver();
        decision = { state: "pending", event: candidate.argsDigest };
        break;
      }
      case "answerJob": decision = await ports.answerJob?.({ ...base, command: v, stage }); break;
      case "cancelJob": decision = await ports.cancelJob?.({ ...base, command: v, stage }); break;
      case "letGoItems": decision = await ports.letGoItems?.({ ...base, command: v }); break;
      case "handoff": decision = await ports.handoff?.({ ...base, command: v }); break;
      case "forgetStanding": decision = await ports.forgetStanding?.({ ...base, command: v }); break;
      case "approval": {
        const response = await ports.approval?.({ ...base, command: v });
        if (!response) return deny("unavailable");
        const { pin, ...outcome } = response;
        if (pin) projection.current = () => current() && pin();
        decision = outcome;
        break;
      }
    }
    return result(candidate, decision ?? refused("unavailable"), now(), head, [head.target]);
  }

  function submit(c: OwnerCandidate): Promise<Result> {
    return ports.enter ? ports.enter(c.scope, c, () => admitted(c), () =>
      result(c, refused(closing() ? "closed" : "forbidden"), ports.clock.now())) : admitted(c);
  }

  async function admitted(c: OwnerCandidate): Promise<Result> {
    const { scope, control } = c;
    const deny = (why: string) => result(c, refused(why), ports.clock.now());
    if (closing()) return deny("closed");
    if (!validCommand(c)) return deny("forbidden");
    const key = selector(c);
    const pin = key && binding(scope, key);
    if (!await access(scope, "command") || !await authorize(c, "admission")) return deny("forbidden");
    if (closing()) return deny("closed");
    if (!await access(scope, "command")) return deny("forbidden");
    return withSeat(scope, async (seat) => {
      const staged = stagedStop(ports, c);
      const projection: Projection = {};
      let replay = false;
      // The adapter and permission checks can consult the same seat. Do not
      // wait on them under its writer. A replay needs only read permission.
      if (staged) {
        const saved = operation(await seat.harness.snapshot(OP, address(scope, control.op), seat.own));
        replay = !!saved;
        if (!saved && (!await access(scope, "command") || !await authorize(c, "effect"))) return deny("forbidden");
        if (!saved && c.variant.kind === "stopTalk") projection.talk = await ports.stopTalk?.(c, seat);
      }
      let outcome: Result;
      try {
        outcome = await seat.harness.commit(async (tx) => {
          if (!await access(scope, "command")) return deny("forbidden");
          if (closing()) return deny("closed");
          const doc = await tx.doc(OP, address(scope, control.op), null);
          const prior = operation(doc);
          if (prior) {
            if (!original(prior) || !await access(scope, "receipt") || (!staged && !await authorize(c, "admission")) || !await access(scope, "command"))
              return deny("forbidden");
            return prior.candidate.argsDigest === c.argsDigest ? prior.result : deny("conflict");
          }
          if (replay) return deny("stale");
          const head = await freshHead(ports, tx, c);
          if (closing()) return deny("closed");
          const saved = !head ? deny("stale") : await enact(seat, tx, c, head, projection, pin);
          // Pi checked its clock after the last read. Do not yield again
          // between the interruption and the operation on this writer.
          if ((!projection.interrupted && !await access(scope, "command")) || closing() || (projection.current && !projection.current()))
            throw new AuthorityLost();
          const checkpoint = c.variant.kind === "retry" ? head?.exhausted?.checkpoint : undefined;
          const custody = requiresCustody(c) ? ports.custody?.(c) : undefined;
          if (requiresCustody(c) && !custody) throw new AuthorityLost();
          doc.operation = plainJson({ candidate: c, result: saved, checkpoint, custody });
          return JSON.parse(JSON.stringify(saved)) as Result;
        }, seat.own);
      } catch (error) {
        projection.finish?.(false);
        if (error instanceof AuthorityLost) return deny(closing() ? "closed" : "forbidden");
        throw error;
      }
      if (projection.finish?.(true) && projection.release && !closing()) wake();
      // Only the process which inserted this pending operation can deliver it.
      // A crash or a partial delivery leaves no proof of an effective Stop.
      if (projection.stop && outcome.receipt.state === "pending" && await projection.stop().catch(() => false)) {
        const { variant } = c;
        if (variant.kind === "stopTurn" || variant.kind === "stopSession" || variant.kind === "stopLane" || variant.kind === "stopTalk") {
          const at = ports.clock.now();
          const confirmed = await seat.harness.commit(tx => finishEffect(tx, { ...c, variant }, c.argsDigest,
            { state: "effective", value: true }, at), seat.own);
          if (confirmed) outcome = { receipt: { ...outcome.receipt, state: "effective", effectiveAt: at }, value: true };
        }
      }
      // The stored revision proves a job transition even if its first
      // acknowledgement was lost. A replay only checks that proof.
      const event = outcome.receipt.event;
      const { variant } = c;
      if (event && outcome.receipt.state === "pending" && (variant.kind === "answerJob" || variant.kind === "cancelJob")) {
        await projection.job?.();
        if (await access(scope, "receipt") && await authorize(c, "admission")) {
          const value = await ports.confirmJob?.(c, event);
          if (value && await access(scope, "receipt")) {
            const at = ports.clock.now();
            const confirmed = await seat.harness.commit(async tx => {
              const ok = await finishEffect(tx, { ...c, variant }, event, { state: "effective", value }, at);
              if (!await access(scope, "receipt") || !await authorize(c, "admission") || closing()) throw new AuthorityLost();
              return ok;
            }, seat.own).catch(error => {
              if (error instanceof AuthorityLost) return false;
              throw error;
            });
            if (confirmed) outcome = { receipt: { ...outcome.receipt, state: "effective", effectiveAt: at }, value };
          }
        }
      }
      if (projection.wait) await projected(scope, projection.wait, seat);
      if (!await access(scope, "receipt") || !await authorize(c, "admission") || !await access(scope, "receipt"))
        return { receipt: { ...deny("forbidden").receipt, state: "uncertain" as const }, value: null };
      return outcome;
    });
  }

  function receipt(scope: OwnerScope, op: string) {
    return ports.enter ? ports.enter(scope, { op }, () => lookup(scope, op), () => undefined) : lookup(scope, op);
  }

  ports.connect?.({
    actor: actor => bindActor(actor, owner, ports, holds, closing, lifetime(actor), track, {
      doc: (tx, scope, run, agent) => tx.doc(MODEL, modelKey(scope, run, agent), null),
      read: (...args) => checkedChoice(...args, actor),
      async retry(tx, scope, run, agent, pin) {
        const saved = operation(await tx.doc(OP, address(scope, pin.op), null));
        const c = saved?.candidate;
        if (!c || c.variant.kind !== "retry" || c.argsDigest !== pin.event || saved?.result.value !== "now"
          || saved.result.receipt.state !== "effective" || bindingKey(c.scope, c.variant.run, c.variant.agent) !== bindingKey(scope, run, agent)) throw new AuthorityLost();
        if (actor.deferred) {
          const current = await actor.deferred(c, { ...pin.pi, phase: "retry" });
          if (!current?.()) throw new AuthorityLost();
          return current;
        }
        const head = await freshHead(ports, tx, c);
        if (!head?.pi || digest(head.pi) !== digest(pin.pi) || !await permitted(ports, c, head)) throw new AuthorityLost();
        return () => live(ports, c, head);
      },
      confirm: async (tx, choice) => {
        const c = choice.candidate;
        if (!await finishEffect(tx, c, c.argsDigest, { state: "effective", value: true }, ports.clock.now()))
          throw new Error("run_on_conflict");
      },
    }),
    projected: (scope, state) => track(projected(scope, state)),
    async restore(input, selectors) {
      const scope = scopeOf(input);
      const scan = ports.limits(scope).scan;
      if (!Number.isSafeInteger(scan) || selectors.length > scan) throw new Error("hold_limit");
      const bindings = structuredClone(selectors).map((key) => {
        const pin = binding(scope, key);
        if (!pin || ("chat" in key && key.chat !== scope.chat) || ("generation" in key && scope.generation !== key.generation))
          throw new Error("hold_scope");
        return { key, pin };
      });
      if (!validScope(scope) || !await access(scope, "restore")) throw new Error("hold_scope");
      await withSeat(scope, async (seat) => {
        for (const { key, pin } of bindings) {
          if (!pin.current()) throw new Error("hold_retired");
          const publication = holds.publication(scope.user, key, pin.address, pin.signal);
          const doc = await seat.harness.snapshot(HELD, pin.address, seat.own);
          if (!await access(scope, "restore") || !pin.current() || !publication.active()) throw new Error("hold_retired");
          const revision = Number(doc?.revision ?? 0);
          if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("hold_revision");
          publication.publish(revision, doc?.held === true);
        }
      });
    },
    async pending(scope, op) {
      const saved = await receipt(scope, op);
      if (saved && ["pending", "uncertain"].includes(saved.result.receipt.state)) return saved.candidate;
    },
    async forgetStanding(user, chat, key, incarnation, control, owner) {
      const c = candidateOf(owner, control, { kind: "forgetStanding", key, incarnation });
      const { receipt, value } = user === owner.user && chat === owner.chat
        ? await track(submit(c)) : result(c, refused("forbidden"), ports.clock.now());
      if (receipt.state === "effective" && value && typeof value === "object" && "forgot" in value)
        return { ...value, receipt };
      const why = receipt.reason;
      const known: ForgetReason[] = ["at-work", "dependent", "none", "read-only", "stale", "forbidden", "unresolved"];
      return { receipt, forgot: false, why: known.find((reason) => reason === why) ?? "unresolved" };
    },
    async decide(scope, control, target, answer) {
      const { receipt, value } = await track(submit(candidateOf(scope, control, { kind: "approval", target, answer })));
      return { receipt, delivery: value as ApprovalDelivery ?? { answered: false, why: receipt.reason === "closed" ? "closed" : "unknown" } };
    },
  });

  const api = {
    async execute<C extends LiveCommand>(scope: OwnerScope, control: Control, variant: C): Promise<CommandResult<C>> {
      const c = candidateOf(scope, control, variant);
      if (c.variant.kind === "approval" || c.variant.kind === "forgetStanding" || c.variant.kind === "closeTalk") throw new TypeError("live_variant");
      return await submit(c) as CommandResult<C>;
    },
    async receipt(scope: OwnerScope, op: string) {
      const read = async () => (await lookup(scope, op))?.result.receipt ?? await ports.forgetReceipt?.(scope, op);
      return ports.enter ? ports.enter(scope, { op }, read, () => undefined) : read();
    },
    async answer(input: OwnerScope, raw: Control, run: string, agent: string, call: string, text: string) {
      const scope = scopeOf(input);
      const control = structuredClone(raw);
      if (closing() || !validScope(scope) || ![run, agent, call, control.expectedRev, control.op].every(named)
        || control.run !== run || control.epoch !== scope.path.epoch || typeof text !== "string" || !await access(scope, "command")) return false;
      const question = await withSeat(scope, async (seat) => {
        if (closing() || !await access(scope, "command")) return;
        return questionId(seat, scope, run, agent, call, control.expectedRev);
      });
      if (!question) return false;
      const answer = await admitted(candidateOf(scope, control, { kind: "answer", run, agent, call, text, question }));
      return answer.value === true || answer.receipt.state === "pending";
    },
    async waitRecords(input: TrustedScope, request: PageRequest) {
      const prepared = prepareWait(input, request, ports.limits(input));
      if (!("request" in prepared)) return prepared;
      const { scope, limits, request: { signal } } = prepared;
      const fail = () => boundedPage(emptyPage(scope, signal?.aborted ? "cancelled" : "forbidden"), limits.bytes);
      const context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
      const readable = () => awaitWithContext(access(scope, "waits"), context);
      try {
        if (!await readable() || signal?.aborted) return fail();
        return await withSeat(scope, async (seat) => {
          if (signal?.aborted || !await readable()) return fail();
          const page = await waitPage(seat, prepared);
          if (signal?.aborted || !await readable() || signal?.aborted) return fail();
          return page;
        }, signal);
      } catch (error) {
        if (signal?.aborted) return fail();
        throw error;
      }
    },
  };
  const enter = ports.enter;
  if (!enter) return api;
  return {
    ...api,
    answer: (...args: Parameters<typeof api.answer>) => enter(args[0], { op: args[1].op, answer: true }, () => api.answer(...args), () => false),
    async waitRecords(scope: TrustedScope, request: PageRequest) {
      const { fields, signal, bytes } = request;
      const denied = () => boundedPage(emptyPage(scope, signal?.aborted ? "cancelled" : "forbidden"), bytes ?? Number.MAX_SAFE_INTEGER);
      if (signal?.aborted) return denied();
      return enter(scope, { waits: true, fields: fields === "all" ? "all" : undefined }, async () => {
        if (signal?.aborted || signal !== request.signal || fields !== request.fields || bytes !== request.bytes) return denied();
        return api.waitRecords(scope, request);
      }, denied);
    },
  };
}
