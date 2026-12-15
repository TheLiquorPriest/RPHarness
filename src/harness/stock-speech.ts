// §5.1. A locator selects an independently enrolled holder. Only the
// producer and Pi's original transaction can authorize a local delivery.
import { AsyncLocalStorage } from "node:async_hooks";
import type { Tx } from "@earendil-works/pi-durable";
import type { Basis, Environment, LiveSelection, Receipt, Ref, RunView, ToolAdmission, TrustedRunScope, WorkRef } from "../contract";
import { createSpeech, type Speech, type SpeechPorts, type SpeechProof } from "../agents/player";
import type { Seats } from "../durable/seats";
import { check, key } from "../evidence/storage";
import { owns } from "../windows/authority";
import { digest, named, reference, same, sameScope, validBasis } from "./authority";
import { validScope } from "./controls/identity";
import type { LiveHub } from "./live";
import { stockControls } from "./stock-controls";
import type { EvidenceProducer, StockEvidence } from "./stock-evidence";
import { custody } from "./stock-producer";

type Locator = { run: string; agent: string; call: string; op: string };
type SpeechMaterial = Pick<SpeechProof, "target" | "address" | "window" | "membershipRev" | "attachments" | "input" |
  "content" | "waits" | "onBehalfOf" | "listening" | "stretch" | "terminal">;
export interface SpeechHolder {
  scope: TrustedRunScope;
  member: LiveSelection;
  root: string;
  store: string;
  checkpoint: string;
  what: RunView["what"];
  scan: number;
  work: WorkRef;
  basis: Basis;
  record: Ref;
  destination?: Ref;
  expires?: number;
  current(): boolean;
  approve(material: SpeechMaterial): boolean;
}

export interface SpeechProducer {
  select(locator: Locator): SpeechHolder | undefined;
}

const installed = new WeakMap<LiveHub, Speech>();
export const stockSpeech = (hub: LiveHub) => installed.get(hub);
type Active = Parameters<Parameters<StockEvidence["record"]>[2]>[0];
type Invocation = Active & { participant: string; admission: ToolAdmission; holder: SpeechHolder; current(): boolean };

export function mountStockSpeech(env: Environment, hub: LiveHub, seats: () => Seats, evidence: () => StockEvidence | undefined,
  closing: () => boolean) {
  const controls = stockControls(hub);
  if (!controls) return;
  const authority = env.authority;
  const producer: (import("../contract/producer").ProducerPort & { speech?: SpeechProducer }) | undefined = authority?.producer;
  const facet = producer?.speech;
  const live = env.owner?.live;
  const calls = new AsyncLocalStorage<Invocation>();
  const ready = () => !!live && !!facet && !!authority && !closing() && env.authority === authority &&
    authority.producer === producer && producer?.speech === facet && env.owner?.live === live;

  function select(locator: Locator) {
    if (!ready() || !facet || !live || ![locator.run, locator.agent, locator.call, locator.op].every(named)) return;
    const holder = facet.select({ ...locator });
    if (!holder) return;
    const { scope, member, store, root, work, checkpoint, basis, record } = holder;
    if (!Number.isSafeInteger(holder.scan) || holder.scan < 1 || !validScope(scope) || scope.host !== env.id ||
        basis.sources.length + basis.contracts.length + 3 * basis.reads.length > holder.scan ||
        !validBasis(scope, basis) || !reference(record, scope.path.space) ||
        (holder.destination !== undefined && !reference(holder.destination, scope.path.space)) ||
        (member.kind !== "helper" && member.kind !== holder.what && !(member.kind === "lead" &&
          (holder.what === "turn" || holder.what === "stretch"))) ||
        (holder.what === "turn" && member.tag !== scope.turn) || (holder.what === "job" && member.job !== member.run) ||
        ![root, store, checkpoint, scope.session, member.id, member.agent.definition, work.assignment, work.attempt].every(named) ||
        member.generation !== scope.generation || member.run !== locator.run || member.agent.id !== locator.agent ||
        member.scope.user !== scope.user || member.scope.chat !== scope.chat || member.scope.session !== scope.session ||
        member.scope.turn !== scope.turn || scope.turn !== scope.path.turn || work.run !== locator.run ||
        work.session !== scope.session || work.attempt !== scope.path.attempt || work.job !== member.agent.job) return;
    const pin = live.activation(scope);
    if (!pin || !named(pin.lifetime)) return;
    const stamp = () => digest([locator, holder.scope, holder.member, holder.store, holder.root, holder.checkpoint, holder.work,
      holder.basis, holder.record, holder.what, holder.expires ?? null, holder.destination ?? null, pin.lifetime]);
    const participant = stamp();
    const current = () => {
      const active = live.activation(scope);
      return ready() && !pin.signal.aborted && active?.signal === pin.signal && active.lifetime === pin.lifetime &&
        holder.current() && participant === stamp();
    };
    if (current()) return { holder, current, participant };
  }

  async function seated(locator: Locator) {
    const selected = select(locator);
    if (!selected) return;
    const { holder, current, participant } = selected;
    const { scope, root, member, checkpoint, expires, what } = holder;
    // The active Team, reporter or owner already holds this writer. Never
    // open a different store to recover rights from a saved address.
    const held = await seats().holdIfOpen({ user: scope.user, chat: scope.chat, session: root });
    if (!held) return;
    try {
      const { seat } = held;
      if (seat.readOnly || seat.chat !== scope.chat || !current()) return;
      return { seat, scope, scan: holder.scan, work: holder.work, run: locator.run, agent: member.agent, what, checkpoint, expires, participant, op: locator.op,
        current: () => !seat.closing && current(), holder };
    } finally { held.release(); }
  }

  function original(proof: SpeechProof) {
    if (!proof.op || !proof.participant) return;
    const locator = { run: proof.run, agent: proof.agent.id, call: proof.call, op: proof.op };
    const selected = select(locator);
    if (selected && selected.participant === proof.participant && same(selected.holder.scope, proof.scope) &&
        selected.holder.checkpoint === proof.checkpoint && same(selected.holder.member.agent, proof.agent)) return selected;
  }

  const grant: SpeechPorts["check"] = async (tx, proof) => {
    const selected = original(proof);
    if (!selected || !named(proof.target) || !named(proof.input)) return;
    const { holder, current } = selected;
    const { scope, root } = holder;
    const held = await seats().holdIfOpen({ user: scope.user, chat: scope.chat, session: root });
    if (!held) return;
    try {
      const { seat } = held;
      const { target, address, window, membershipRev, attachments, input, content, waits, onBehalfOf, listening, stretch, terminal } = proof;
      const material = JSON.parse(JSON.stringify({ target, address, window, membershipRev, attachments, input, content,
        waits, onBehalfOf, listening, stretch, terminal })) as SpeechMaterial;
      const approved = () => owns(seat, tx) && current() && holder.approve(structuredClone(material)) && current();
      if (approved()) return approved;
    } finally { held.release(); }
  };

  const enter: NonNullable<SpeechPorts["enter"]> = async (ctx, run) => {
    const { admission, pi } = ctx;
    const service = evidence();
    if (!admission || !pi || !service) throw new Error("speech_authority");
    const selected = select({ run: ctx.run, agent: ctx.agent.id, call: ctx.callId, op: admission.op });
    if (!selected) throw new Error("speech_authority");
    const { holder, current, participant } = selected;
    return service.record(holder.scope, holder.record, async active => {
      const { binding, seat } = active;
      const { lease } = binding;
      const allowed = () => !seat.closing && binding.current() && current();
      check(allowed() && seat.current()?.api === pi.api && lease.store === holder.store && lease.root === holder.root &&
        lease.checkpoint === holder.checkpoint && lease.run === ctx.run && same(lease.agent, ctx.agent) &&
        holder.scan <= lease.limits.scan && lease.actor === ctx.agent.id && sameScope(lease.scope, admission.scope) && same(lease.origin, holder.work) &&
        same(lease.basis, holder.basis) && same(admission.work, holder.work) && same(admission.basis, holder.basis) &&
        admission.invocation === key(holder.scope, pi.api.conversationId, pi.api.taskId), "forbidden");
      return calls.run({ ...active, participant, admission, holder, current: allowed }, run);
    });
  };

  // The evidence service asks for synchronous confirmation inside finish.
  // Only the exact write in progress may supply it. Replays go through the
  // host's independent confirmed() check on the durable receipt.
  const pending = new WeakMap<Tx, { call: Invocation; expected: string }>();
  const destination = (binding: Active["binding"], seat: Active["seat"]) => {
    const confirms: ReturnType<EvidenceProducer["proofs"]>["confirms"] = (scope, proof, tx) => {
      if (!tx || !("receipt" in proof)) return false;
      const active = pending.get(tx);
      if (!active) return false;
      const { call, expected } = active;
      return call.binding === binding && call.seat === seat && owns(seat, tx) && call.current() &&
        sameScope(scope, call.admission.scope) && digest([proof.intent, proof.receipt]) === expected;
    };
    return (tx: Tx) => pending.has(tx) ? confirms : undefined;
  };

  async function finish(tx: Tx, proof: SpeechProof): Promise<Receipt> {
    const call = calls.getStore();
    check(call && proof.participant === call.participant && call.current() && owns(call.seat, tx) && original(proof)?.current(), "forbidden");
    const { admission, service, holder } = call;
    const { scope, op, intents } = admission;
    const intent = intents[0];
    const w = service.transaction(scope, tx);
    const row = await w.operation(op);
    const target = row?.targets[0];
    check(row?.phase === "dispatched" && row.fact.custody === custody(call.binding.lease) &&
      same(row.admission, admission) && row.fact.tool === "say" && row.fact.task === proof.task &&
      row.fact.call === proof.call && row.fact.conversation === proof.conversation && proof.op === op &&
      holder.destination && target && target.action === "say" && same(target.target, holder.destination) && target.local !== false &&
      !target.bindingRev && !admission.fences.length && intent && intents.length === 1, "forbidden");
    const prior = await w.recoveryReceipt(intent);
    if (prior.state === "committed") return w.replayReceipt(intent);
    check(prior.state === "pending" && call.current(), "forbidden");
    const outcome = { state: "committed" as const, destinationRef: target.target,
      changes: [target.target], prior: [], resultRefs: [target.target] };
    const seq = String(BigInt(await w.high()) + 1n);
    const expected = digest([intent, { ...outcome, op, index: 0, attempt: admission.work.attempt, seq }]);
    check(call.current() && !pending.has(tx), "forbidden");
    pending.set(tx, { call, expected });
    try {
      const receipt = await w.finish(intent, prior.seq, outcome);
      check(call.current() && digest([intent, receipt]) === expected, "forbidden");
      return receipt;
    } finally { pending.delete(tx); }
  }

  const speech = createSpeech({
    now: () => env.clock.now(), projected: controls.hooks.projected, check: grant, enter,
    async actor(ctx) {
      const { admission, pi } = ctx;
      if (!pi || !admission || admission.invocation !== key(admission.scope, pi.api.conversationId, pi.api.taskId)) return;
      const actor = await seated({ run: ctx.run, agent: ctx.agent.id, call: ctx.callId, op: admission.op });
      if (actor && sameScope(actor.scope, admission.scope) && same(actor.holder.work, admission.work) &&
          same(actor.holder.basis, admission.basis)) return actor;
    },
    recover: (_, cp) => seated({ run: cp.run, agent: cp.agent, call: cp.call, op: cp.op }),
    answered(trace, actor, call, text) {
      if (actor.current() && trace.run === actor.run) trace.control(actor.agent, { kind: "player_answered", call, text },
        record => env.trace.record!(structuredClone({ ...record, path: actor.scope.path, generation: actor.scope.generation })));
    },
    owner({ head, candidate }, proof) {
      const selected = original(proof);
      if (!selected) return;
      const { scope } = candidate;
      const { member } = selected.holder;
      return () => selected.current() && head.members.length === 1 && same(head.members[0], member) &&
        scope.principal === proof.scope.principal && same(scope.grant, proof.scope.grant);
    },
    async record(tx, proof, event, op) {
      check(event.kind === "spoke" && proof.target === "@player" && op === proof.op && digest(event) === proof.input, "forbidden");
      return finish(tx, proof);
    },
    async sent(tx, proof) {
      if (!proof.window && calls.getStore()) await finish(tx, proof);
    },
  });
  controls.attach({ answer: speech.answer });
  installed.set(hub, speech);
  return { speech, destination };
}
