// §5.1. LiveHub's owner boundary. The same Pi Durable commit compares the
// head, admits the local effect (or its conditional destination) and saves the
// result. Nothing on the read or duplicate path dispatches an effect.
import type { JsonObject, Tx } from "@earendil-works/pi-durable";
import type {
  ApprovalDelivery, CommandReceipt, CommandResult, Control, LiveCommand, OwnerCandidate, OwnerScope, PageRequest,
  OwnerPort, RunOnChange, TrustedScope,
} from "../../contract";
import type { Seat } from "../../durable/seat";
import { plainJson } from "../../durable/said";
import type { HoldSelector, Holds } from "../../jobs/hold";
import { candidateOf, digest, execution, family, named, scopeOf, spaceOf, validCommand, validScope } from "./identity";
import type { ControlHooks, ControlPorts, Decision, Forgot, ForgetReason } from "./ports";
import { matches, selection, selector, type ControlHead } from "./targets";
import { emptyPage, endedWait, openQuestion, putWait, questionId, waitPage, type WaitState } from "./waits";

const OP = family("rph.live-command");
const HELD = family("rph.live-hold");
const MODEL = family("rph.live-model");

type Value = CommandResult["value"] | ApprovalDelivery | Forgot;
type Result = { receipt: CommandReceipt; value: Value };
type Operation = { candidate: OwnerCandidate; result: Result };

function address(scope: OwnerScope, op: string) {
  return digest([spaceOf(scope), scope.principal, op]);
}

function holdKey(scope: TrustedScope, key: HoldSelector) {
  return digest([spaceOf(scope), key]);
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
  return { candidate, result: saved.result };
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

type Choice = { candidate: OwnerCandidate & { variant: Extract<LiveCommand, { kind: "runOn" }> }; on: Required<RunOnChange> };

/** Called by the private request gate. Return the override thereafter, once per
 * request. Only the first successful application changes the receipt. */
export async function useRunOn(tx: Tx, scope: TrustedScope, run: string, agent: string, owner: OwnerPort,
  apply: (choice: Choice, first: boolean) => Promise<boolean>, at: number): Promise<boolean> {
  const doc = await tx.doc(MODEL, modelKey(scope, run, agent), null);
  if (!doc.choice) return false;
  const choice = JSON.parse(JSON.stringify(doc.choice)) as Choice;
  if (!Object.hasOwn(choice.candidate.scope, "chat")) Object.assign(choice.candidate.scope, { chat: undefined });
  const first = doc.used !== true;
  const c = choice.candidate;
  if (c.variant.run !== run || c.variant.agent !== agent || execution(c.scope) !== execution(scope)
    || candidateOf(c.scope, c.control, c.variant).argsDigest !== c.argsDigest || await owner.authorize(structuredClone(c), "effect") !== true) return false;
  if (await apply(structuredClone(choice), first) !== true) return false;
  if (first) {
    if (!await finishEffect(tx, choice.candidate, choice.candidate.argsDigest, { state: "effective", value: true }, at))
      throw new Error("run_on_conflict");
    doc.used = true;
  }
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

type Projection = { wait?: WaitState; hold?: { key: HoldSelector; held: boolean } };

export function liveControls(ports: ControlPorts, holds: Holds, closing: () => boolean, projected: ControlHooks["projected"],
  wake: () => void, track: <T>(promise: Promise<T>) => Promise<T>) {
  const authorize = async (c: OwnerCandidate, phase: "admission" | "effect") =>
    await ports.owner.authorize(structuredClone(c), phase) === true;
  const access = async (scope: TrustedScope, mode: Parameters<ControlPorts["access"]>[1]) =>
    await ports.access(structuredClone(scope), mode) === true;

  async function withSeat<T>(scope: TrustedScope, read: (seat: Seat) => Promise<T>) {
    const held = await ports.seat(structuredClone(scope));
    try {
      return await read(held.seat);
    } finally {
      held.release();
    }
  }

  async function lookup(input: OwnerScope, op: string) {
    const scope = scopeOf(input);
    if (!validScope(scope) || !named(op) || !await access(scope, "receipt")) return;
    return withSeat(scope, async (seat) => {
      const saved = operation(await seat.harness.snapshot(OP, address(scope, op), seat.own));
      if (!saved || digest(scope) !== digest(saved.candidate.scope) || !await authorize(saved.candidate, "admission") || !await access(scope, "receipt")) return;
      return saved;
    });
  }

  async function enact(tx: Tx, candidate: OwnerCandidate, head: ControlHead, projection: Projection, scan: number): Promise<Result> {
    const { scope, variant: v, control } = candidate;
    const base = { tx, candidate, head };
    const now = () => ports.clock.now();
    const deny = (why: string) => result(candidate, refused(why), now(), head);
    // The Pi writer pins durable facts. Volatile membership and permission
    // can change while the host checks the mandate. Never retarget a press.
    const pinned = digest(head);
    const permitted = async () => {
      if (closing() || !await authorize(candidate, "effect") || !await access(scope, "command") || closing()) return false;
      const latest = await ports.head(tx, structuredClone(candidate), scan);
      return !!latest && latest.members.length <= scan && (latest.items?.length ?? 0) <= scan && digest(latest) === pinned && !closing();
    };
    const key = selector(candidate);
    if (key || v.kind === "stopLane" || v.kind === "stopSession" || v.kind === "stopTurn") {
      const chosen = selection(candidate, head);
      if (!chosen) return deny("unresolved");
      let answer: Decision<boolean>;
      if (key) {
        const doc = await tx.doc(HELD, holdKey(scope, key), null);
        const held = v.kind.startsWith("pause");
        if ((doc.held === true) === held) return deny("unchanged");
        if (!await permitted()) return deny("forbidden");
        doc.held = held;
        projection.hold = { key, held };
        answer = { state: "effective", value: true };
      } else if (v.kind === "stopLane" || v.kind === "stopSession" || v.kind === "stopTurn") {
        if (!await permitted()) return deny("forbidden");
        answer = await ports.stop?.({ ...base, command: v }, chosen.selected) ?? refused("unavailable");
      } else return deny("unavailable");
      return result(candidate, answer, now(), head, chosen.selected.map((m) => m.id), chosen.survivors);
    }

    let decision: Decision<Value> | undefined;
    if (v.kind !== "answer" && v.kind !== "runOn" && !await permitted()) return deny("forbidden");
    switch (v.kind) {
      case "answer": {
        const question = await openQuestion(tx, scope, v.question);
        if (!question || question.ask.agent.id !== v.agent || question.ask.run !== v.run || question.ask.call !== v.call
          || question.ask.rev !== control.expectedRev || closing()) return deny("stale");
        if (!await permitted()) return deny("forbidden");
        decision = await ports.answer?.({ ...base, command: v }, question.ask);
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
        const on = await ports.resolveModel?.({ ...base, command: v }, prior?.on);
        if (!on || ![on.connection, on.model, on.effort].every(named)
          || (v.on.connection !== undefined && v.on.connection !== on.connection)
          || (v.on.model !== undefined && v.on.model !== on.model)
          || (v.on.effort !== undefined && v.on.effort !== on.effort)) return deny("unsupported");
        if (!await permitted()) return deny("forbidden");
        if (prior && !doc.used && !await finishEffect(tx, prior.candidate, prior.candidate.argsDigest,
          { state: "refused", reason: "superseded" }, now())) return deny("conflict");
        doc.choice = plainJson({ candidate, on });
        doc.used = false;
        decision = { state: "pending", event: candidate.argsDigest };
        break;
      }
      case "retry": decision = await ports.retry?.({ ...base, command: v }); break;
      case "say": decision = await ports.say?.({ ...base, command: v }); break;
      case "tell": decision = await ports.tell?.({ ...base, command: v }); break;
      case "stopTalk": decision = await ports.stopTalk?.({ ...base, command: v }); break;
      case "answerJob": decision = await ports.answerJob?.({ ...base, command: v }); break;
      case "cancelJob": decision = await ports.cancelJob?.({ ...base, command: v }); break;
      case "letGoItems": decision = await ports.letGoItems?.({ ...base, command: v }); break;
      case "handoff": decision = await ports.handoff?.({ ...base, command: v }); break;
      case "forgetStanding": decision = await ports.forgetStanding?.({ ...base, command: v }); break;
      case "approval": decision = await ports.approval?.({ ...base, command: v }); break;
    }
    return result(candidate, decision ?? refused("unavailable"), now(), head, [head.target]);
  }

  async function submit(c: OwnerCandidate): Promise<Result> {
    const { scope, control } = c;
    const deny = (why: string) => result(c, refused(why), ports.clock.now());
    if (closing()) return deny("closed");
    if (!validCommand(c) || !await access(scope, "command") || !await authorize(c, "admission")) return deny("forbidden");
    if (closing()) return deny("closed");
    if (!await access(scope, "command")) return deny("forbidden");
    return withSeat(scope, async (seat) => {
      const projection: Projection = {};
      const outcome = await seat.harness.commit(async (tx) => {
        if (!await access(scope, "command")) return deny("forbidden");
        if (closing()) return deny("closed");
        const doc = await tx.doc(OP, address(scope, control.op), null);
        const prior = operation(doc);
        if (prior) return prior.candidate.argsDigest === c.argsDigest ? prior.result : deny("conflict");
        const scan = ports.limits(scope).scan;
        if (!Number.isSafeInteger(scan) || scan <= 0) return deny("unavailable");
        const current = await ports.head(tx, structuredClone(c), scan);
        const head = current && current.members.length <= scan && (current.items?.length ?? 0) <= scan
          ? JSON.parse(JSON.stringify(current)) as ControlHead : undefined;
        let saved: Result;
        if (closing()) saved = deny("closed");
        else if (!head || !matches(c, head)) saved = deny("stale");
        else saved = await enact(tx, c, head, projection, scan);
        doc.operation = plainJson({ candidate: c, result: saved });
        return JSON.parse(JSON.stringify(saved)) as Result;
      }, seat.own);
      if (projection.hold) {
        holds.project(scope.user, projection.hold.key, projection.hold.held);
        if (!projection.hold.held && !closing()) wake();
      }
      if (projection.wait) projected(scope, projection.wait);
      return outcome;
    });
  }

  ports.connect?.({
    projected,
    async restore(scope, selectors) {
      if (!validScope(scope) || !await access(scope, "restore")) throw new Error("hold_scope");
      const scan = ports.limits(scope).scan;
      if (!Number.isSafeInteger(scan) || selectors.length > scan) throw new Error("hold_limit");
      await withSeat(scope, async (seat) => {
        for (const key of selectors) {
          if (("chat" in key && key.chat !== scope.chat) || ("generation" in key && scope.generation !== key.generation))
            throw new Error("hold_scope");
          const doc = await seat.harness.snapshot(HELD, holdKey(scope, key), seat.own);
          if (!await access(scope, "restore")) throw new Error("hold_scope");
          holds.project(scope.user, key, doc?.held === true);
        }
      });
    },
    async pending(scope, op) {
      const saved = await lookup(scope, op);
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

  return {
    async execute<C extends LiveCommand>(scope: OwnerScope, control: Control, variant: C): Promise<CommandResult<C>> {
      const c = candidateOf(scope, control, variant);
      if (c.variant.kind === "approval" || c.variant.kind === "forgetStanding") throw new TypeError("live_variant");
      return await submit(c) as CommandResult<C>;
    },
    async receipt(scope: OwnerScope, op: string) {
      return (await lookup(scope, op))?.result.receipt;
    },
    async answer(input: OwnerScope, raw: Control, run: string, agent: string, call: string, text: string) {
      const scope = scopeOf(input);
      const control = structuredClone(raw);
      if (closing() || !validScope(scope) || !await access(scope, "command")) return false;
      const question = await withSeat(scope, (seat) => questionId(seat, scope, run, agent, call, control.expectedRev));
      if (!question) return false;
      const answer = await submit(candidateOf(scope, control, { kind: "answer", run, agent, call, text, question }));
      return answer.value === true || answer.receipt.state === "pending";
    },
    async waitRecords(input: TrustedScope, request: PageRequest) {
      const scope = scopeOf(input);
      const { signal, ...fields } = request;
      const query = { ...structuredClone(fields), signal };
      if (!validScope(scope) || !await access(scope, "waits")) return emptyPage(scope, "forbidden");
      if (signal?.aborted) return emptyPage(scope, "cancelled");
      return withSeat(scope, async (seat) => {
        const page = await waitPage(seat, scope, query, ports.limits(scope));
        return await access(scope, "waits") ? page : emptyPage(scope, "forbidden");
      });
    },
  };
}
