// §5.1. Pi owns tool replay, sleep, timers and signals. The existing control
// wait owns the question and its CAS. This document binds the exact producing
// invocation to its trace receipt and the owner's committed answer.
import { ConversationIdle, type ConversationId, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { AgentRef, Receipt, RunView, TrustedRunScope, TrustedScope } from "../contract";
import type { ControlEvent } from "../contract/trace";
import type { DeliveryWriter } from "../standing/api";
import { inboxItemOf, plainJson, saidDraft, type ParkedSpeech, type ParkedSayCheckpoint, type ReverseGuard, type SaidReporterInput, type SaidReporterTarget } from "../durable/said";
import type { Seat } from "../durable/seat";
import { digest, execution, family, named, validScope } from "../harness/controls/identity";
import type { ControlHooks, ControlPorts } from "../harness/controls/ports";
import { endedWait, openQuestion, putWait, readWait, type WaitState } from "../harness/controls/waits";
import type { LoopToolCtx } from "../loop/types";
import { isPlayerCheckpoint, PLAYER_SIGNAL, type PlayerCheckpoint, type PlayerDelivery, type PlayerResult } from "./say";

const SPOKEN = family("rph.speech-binding");
const DELIVERY = family("rph.player-delivery");
type End = "expired" | "stopped" | "withdrawn" | "ended";
type PlayerEvent = PlayerDelivery["event"] | Extract<ControlEvent, { kind: "player_answered" }>;

export interface SpeechActor {
  seat: Seat;
  scope: TrustedRunScope;
  agent: AgentRef;
  run: string;
  what: RunView["what"];
  checkpoint: string;
  expires?: number;
  current(): boolean;
}

export interface SpeechProof {
  scope: TrustedRunScope;
  agent: AgentRef;
  run: string;
  checkpoint: string;
  call: string;
  task: TaskId;
  conversation: ConversationId;
  target: string;
  binding?: string;
  address?: string;
  requestId?: string;
  destination?: ConversationId;
  window?: string;
  membershipRev?: string;
  attachments: readonly { name: string; digest: string }[];
  input: string;
  content?: string;
  waits?: boolean;
  onBehalfOf?: string;
  listening?: true;
  stretch?: string;
}

export interface SpeechPorts {
  /** Comparisons only. The host resolves the original seated actor independently. */
  actor(ctx: LoopToolCtx): Promise<SpeechActor | undefined>;
  recover(task: TaskId, checkpoint: PlayerCheckpoint): Promise<SpeechActor | undefined>;
  /** Check the writer, caller, definition, role, membership and material revisions.
   * The returned lease must remain current through publication. */
  check(tx: Tx, proof: SpeechProof): Promise<(() => boolean) | undefined>;
  record(tx: Tx, proof: SpeechProof, event: PlayerEvent, op: string): Promise<Receipt>;
  projected: ControlHooks["projected"];
  now(): number;
}

interface Delivery {
  proof: SpeechProof;
  receipt: Receipt;
  rev: string;
  wait: boolean;
  expires?: number;
  decision?: { text: string; receipt: Receipt };
}

function read(value: unknown): Delivery | undefined {
  if (!value) return;
  const saved = JSON.parse(JSON.stringify(value)) as Delivery;
  // A chatless scope still carries an explicit chat when restored from JSON.
  if (saved.proof.scope.chat === undefined) saved.proof.scope = { ...saved.proof.scope, chat: undefined };
  return saved;
}

function valid(actor: SpeechActor) {
  const { scope } = actor;
  return validScope(scope) && scope.turn === scope.path.turn && [scope.session, actor.agent.id, actor.agent.definition,
    actor.run, actor.checkpoint].every(named) && (actor.expires === undefined || Number.isFinite(actor.expires)) && actor.current();
}

function receiptOf(receipt: Receipt, op: string, scope: TrustedScope) {
  if (receipt.state !== "committed" || receipt.op !== op || !named(receipt.attempt) ||
      (scope.path.attempt && receipt.attempt !== scope.path.attempt)) throw new Error("player_receipt");
  return receipt;
}

function key(scope: TrustedScope, task: TaskId) {
  return digest([execution(scope), "player", task]);
}

function matches(cp: PlayerCheckpoint, proof: SpeechProof, id: string, rev: string, op: string) {
  return cp.id === id && cp.rev === rev && cp.call === proof.call && cp.op === op &&
    cp.agent === proof.agent.id && cp.generation === proof.scope.generation && cp.run === proof.run &&
    cp.binding === proof.binding && cp.attached === digest(proof.attachments.map(a => a.name));
}

async function live(tx: Tx, proof: SpeechProof, id: string, rev: string, op: string) {
  const task = await tx.task(proof.task);
  if (!task || task.kind !== "pi.tool" || task.conversationId !== proof.conversation || task.abortRequested ||
      task.state.status === "terminal" || task.state.status === "completing") return false;
  const input = task.input as { kind?: string; callId?: string; call?: { id: string } };
  if ((input.kind === "nested" ? input.call?.id : input.callId) !== proof.call) return false;
  const intent = task.state.checkpoint as { phase?: string; checkpoint?: unknown } | undefined;
  if (!intent || (intent.phase !== "execute" && intent.phase !== "parked")) return false;
  const cp = intent.checkpoint;
  if (cp === undefined) return intent.phase === "execute";
  return isPlayerCheckpoint(cp) && matches(cp, proof, id, rev, op);
}

export function createSpeech(ports: SpeechPorts) {
  async function actor(ctx: LoopToolCtx) {
    if (!ctx.pi || ctx.signal.aborted || ctx.pi.api.callId !== ctx.callId) return;
    const actor = await ports.actor(ctx);
    if (!actor || actor.seat.current()?.api !== ctx.pi.api || !valid(actor) || actor.run !== ctx.run || digest(actor.agent) !== digest(ctx.agent)) return;
    const scope = actor.scope;
    if (scope.user !== ctx.scope.user || scope.chat !== ctx.scope.chat || scope.session !== ctx.scope.session ||
        scope.turn !== ctx.scope.turn) return;
    return actor;
  }

  async function end(tx: Tx, scope: TrustedScope, id: string, rev: string, outcome: End): Promise<WaitState | undefined> {
    const open = await openQuestion(tx, scope, id);
    if (!open || open.ask.rev !== rev) return;
    const saved = read((await tx.doc(DELIVERY, id, null)).delivery);
    if (!saved || saved.rev !== rev || saved.decision || id !== key(scope, saved.proof.task) ||
        (outcome === "expired" && (saved.expires === undefined || ports.now() < saved.expires))) return;
    const state = endedWait(open.record, outcome, ports.now());
    if (!await putWait(tx, scope, state, rev)) return;
    await tx.signal(saved.proof.task, PLAYER_SIGNAL, id, { id, rev });
    return state;
  }

  const answer: NonNullable<ControlPorts["answer"]> = async ({ tx, candidate, current, command }, ask) => {
    const refused = { state: "refused", reason: "stale" } as const;
    const { scope, control } = candidate;
    const doc = await tx.doc(DELIVERY, ask.id, null);
    const saved = read(doc.delivery);
    if (!saved?.wait || saved.decision || saved.rev !== ask.rev || control.expectedRev !== ask.rev ||
        command.question !== ask.id || command.call !== ask.call || command.agent !== ask.agent.id || command.run !== ask.run) return refused;
    const { proof } = saved;
    if (ask.id !== key(scope, proof.task) || execution(scope) !== execution(proof.scope) ||
        proof.call !== ask.call || proof.run !== ask.run || digest(proof.agent) !== digest(ask.agent) ||
        !await live(tx, proof, ask.id, ask.rev, saved.receipt.op)) return refused;
    const granted = await ports.check(tx, proof);
    const allowed = () => current() && granted?.() === true && (saved.expires === undefined || ports.now() < saved.expires);
    if (!allowed()) return refused;
    const signal = await tx.signal(proof.task, PLAYER_SIGNAL, ask.id, { id: ask.id, rev: ask.rev });
    if (signal !== "delivered" && signal !== "duplicate") return refused;
    const event = { kind: "player_answered" as const, call: ask.call, text: command.text };
    const receipt = receiptOf(await ports.record(tx, proof, event, control.op), control.op, proof.scope);
    if (!allowed()) throw new Error("player_revoked");
    doc.delivery = plainJson({ ...saved, decision: { text: command.text, receipt } });
    // ControlPorts closes the same wait and stores the exact operation in this Tx.
    return { state: "effective", value: true, pin: allowed };
  };

  async function deliver(tx: Tx, actor: SpeechActor, proof: SpeechProof, delivery: PlayerDelivery): Promise<PlayerResult> {
    const { scope, task, run, agent, call } = proof;
    const id = key(scope, task);
    const rev = digest([id, proof]);
    const { event, op, question } = delivery;
    const doc = await tx.doc(DELIVERY, id, null);
    const saved = read(doc.delivery);
    if ((question && (!saved || question.id !== id || question.rev !== saved.rev)) ||
        (saved && saved.receipt.op !== op) || !await live(tx, saved?.proof ?? proof, id, saved?.rev ?? rev, op)) return { state: "interrupted" };
    if (saved && saved.rev !== rev) {
      // An attachment can keep its name but change material while parked.
      if (saved.wait && !saved.decision && valid(actor) && digest(saved.proof.scope) === digest(scope)) {
        await end(tx, scope, id, saved.rev, "withdrawn");
      }
      return { state: "revoked" };
    }
    const granted = await ports.check(tx, proof);
    const allowed = () => valid(actor) && granted?.() === true;
    if (!allowed()) {
      if (saved?.wait && !saved.decision && valid(actor)) await end(tx, scope, id, rev, "withdrawn");
      return { state: "revoked" };
    }
    if (saved) {
      if (!saved.wait) return { state: "shown", receipt: saved.receipt };
      if (saved.decision) return { state: "answered", receipt: saved.receipt, text: saved.decision.text, question: { id, rev } };
      const open = await openQuestion(tx, scope, id);
      if (!allowed()) return { state: "revoked" };
      if (!open || open.ask.rev !== rev) return { state: "unanswered" };
      if (saved.expires !== undefined && ports.now() >= saved.expires) {
        await end(tx, scope, id, rev, "expired");
        return { state: "unanswered" };
      }
      if (question) {
        // An unbacked signal cannot produce an answer or another question.
        await end(tx, scope, id, rev, "withdrawn");
        return { state: "interrupted" };
      }
      return { state: "open", receipt: saved.receipt, question: { id, rev }, ...(saved.expires !== undefined ? { until: saved.expires } : {}) };
    }
    const at = ports.now();
    const { expires, what } = actor;
    if (expires !== undefined && expires <= at) return { state: "unanswered" };
    const receipt = receiptOf(await ports.record(tx, proof, event, op), op, scope);
    doc.delivery = plainJson({ proof, rev, receipt, wait: event.wait, expires });
    if (event.wait) {
      const runScope = scope.chat === undefined ? { user: scope.user, session: scope.session }
        : { user: scope.user, chat: scope.chat, session: scope.session, ...(scope.turn ? { turn: scope.turn } : {}) };
      const state: WaitState = {
        record: { id, scope: runScope, run, what, agent, since: at, rev, reason: { on: "player", call, question: id } },
        ask: { id, rev, state: "open", agent, run, call, at, text: event.text, ...(event.attach ? { attach: event.attach } : {}) },
      };
      if (!await putWait(tx, scope, state, null)) throw new Error("player_conflict");
    }
    if (!allowed()) throw new Error("player_revoked");
    return event.wait ? { state: "open", receipt, question: { id, rev }, ...(expires !== undefined ? { until: expires } : {}) }
      : { state: "shown", receipt };
  }

  async function project(actor: SpeechActor, task: TaskId) {
    const state = await readWait(actor.seat, actor.scope, key(actor.scope, task));
    if (state && actor.current()) await ports.projected(actor.scope, state);
    return state;
  }

  async function recover(task: TaskId, cp: PlayerCheckpoint, outcome?: "stopped" | "withdrawn") {
    const actor = await ports.recover(task, cp);
    if (!actor || !valid(actor) || cp.id !== key(actor.scope, task) || cp.run !== actor.run ||
        cp.agent !== actor.agent.id || cp.generation !== actor.scope.generation) return;
    const { seat, scope } = actor;
    const validBinding = await seat.harness.commit(async tx => {
      const saved = read((await tx.doc(DELIVERY, cp.id, null)).delivery);
      if (!saved?.wait || saved.proof.task !== task || !matches(cp, saved.proof, cp.id, saved.rev, saved.receipt.op) ||
          saved.proof.checkpoint !== actor.checkpoint || digest(saved.proof.scope) !== digest(scope) ||
          digest(saved.proof.agent) !== digest(actor.agent) || !actor.current()) return false;
      if (outcome) await end(tx, scope, cp.id, cp.rev, outcome);
      else if (!saved.decision) {
        if (!await live(tx, saved.proof, cp.id, cp.rev, cp.op)) return false;
        const grant = await ports.check(tx, saved.proof);
        if (!actor.current()) return false;
        if (!grant?.()) await end(tx, scope, cp.id, cp.rev, "withdrawn");
        else if (saved.expires !== undefined && ports.now() >= saved.expires) await end(tx, scope, cp.id, cp.rev, "expired");
      }
      return true;
    }, seat.own);
    if (!validBinding) return;
    const state = await project(actor, task);
    if (state?.ask && !outcome) return actor.agent;
  }

  async function late(tx: Tx, input: SaidReporterInput, target: SaidReporterTarget) {
    const doc = await tx.doc(SPOKEN, digest([input.callerTaskId, target.key]), null);
    if (!doc.proof) return;
    const proof = JSON.parse(JSON.stringify(doc.proof)) as SpeechProof;
    if (proof.task !== input.callerTaskId || proof.conversation !== input.callerConversation ||
        proof.target !== target.key || proof.destination !== target.conversation || proof.scope.session !== input.session ||
        (proof.scope.turn !== undefined && proof.scope.turn !== input.turn) ||
        (proof.agent.key ?? proof.agent.id) !== input.callerKey || (input.window && proof.window !== input.window) ||
        target.itemId !== digest([proof.task, proof.call, proof.target])) return;
    return ports.check(tx, proof);
  }

  /** A parked answer must still belong to the caller that sent the words.
   * Keep the original grant and material digests out of tool checkpoints. */
  async function resume(ctx: LoopToolCtx, cp: ParkedSayCheckpoint) {
    const targets = cp.waitingOn;
    const caller = await actor(ctx);
    if (!caller || !ctx.pi || !targets.length) return false;
    const { api, context } = ctx.pi;
    return api.commit(async tx => {
      const saved = (await tx.doc(SPOKEN, digest([api.taskId]), null)).wait as unknown as SpeechProof | undefined;
      if (saved?.input !== digest(cp) || saved.task !== api.taskId || saved.conversation !== api.conversationId ||
          saved.call !== ctx.callId || saved.run !== caller.run || saved.checkpoint !== caller.checkpoint ||
          digest(saved.agent) !== digest(caller.agent) || digest(saved.scope) !== digest(caller.scope)) return false;
      const checks: (() => boolean)[] = [];
      for (const target of targets) {
        const doc = await tx.doc(SPOKEN, digest([api.taskId, target]), null);
        if (!doc.proof) return false;
        const proof = JSON.parse(JSON.stringify(doc.proof)) as SpeechProof;
        if (proof.task !== api.taskId || proof.conversation !== api.conversationId || proof.target !== target ||
            proof.call !== ctx.callId || proof.run !== caller.run || digest(proof.scope) !== digest(caller.scope) ||
            digest(proof.agent) !== digest(caller.agent) || proof.checkpoint !== caller.checkpoint) return false;
        const check = await ports.check(tx, proof);
        if (!check) return false;
        checks.push(check);
      }
      return !ctx.signal.aborted && valid(caller) && checks.every(check => check());
    }, context);
  }

  /** Bind the concrete selection before Pi sleeps. A checkpoint alone cannot
   * establish a grant, even when the same session key has since been reused. */
  async function park(ctx: LoopToolCtx, cp: ParkedSpeech, stretch?: string) {
    const caller = await actor(ctx);
    if (!ctx.pi || !caller || (caller.agent.key ?? caller.agent.id) !== cp.callerKey) return false;
    const { api, context } = ctx.pi;
    const proof: SpeechProof = {
      scope: caller.scope, run: caller.run, agent: caller.agent, checkpoint: caller.checkpoint,
      conversation: api.conversationId, task: api.taskId, call: ctx.callId, target: cp.callerKey,
      attachments: [], input: digest(cp), ...(stretch ? { stretch } : {}), ...("rphListen" in cp ? { listening: true } : {}),
    };
    return api.commit(async tx => {
      const doc = await tx.doc(SPOKEN, digest([api.taskId]), null);
      if (!valid(caller) || ctx.signal.aborted) return false;
      doc.wait = plainJson(proof);
      return true;
    }, context);
  }

  const reverse: ReverseGuard = async (tx, { task, conversation, checkpoint: cp, selected }, source) => {
    const waiting = (await tx.doc(SPOKEN, digest([task]), null)).wait as unknown as SpeechProof | undefined;
    if (!waiting || waiting.task !== task || waiting.call !== cp.callId || waiting.conversation !== conversation ||
        waiting.input !== digest(cp) || waiting.target !== cp.callerKey || digest(waiting.agent) !== digest(cp.caller)) return;
    const listening = "rphListen" in cp;
    const original = listening ? undefined : await tx.doc(SPOKEN, digest([task, selected]), null);
    const proof = (listening ? waiting : original?.proof) as unknown as SpeechProof | undefined;
    if (!proof || proof.task !== task || proof.call !== cp.callId || proof.conversation !== conversation ||
        proof.checkpoint !== waiting.checkpoint || proof.run !== waiting.run || digest(proof.scope) !== digest(waiting.scope) ||
        digest(proof.agent) !== digest(waiting.agent) || (listening ? !proof.listening :
          proof.target !== selected || (cp.window !== undefined && proof.window !== cp.window))) return;
    const receiving = await ports.check(tx, proof);
    if (!receiving?.()) return;
    if ("by" in source) {
      if ("off" in source || !source.producer || !source.stretch || !original || !("direct" in cp && cp.direct)) return;
      const peer = original.peer as unknown as SpeechProof | undefined;
      if (!peer || peer.stretch !== source.stretch || (peer.agent.key ?? peer.agent.id) !== selected || peer.run !== source.producer.run ||
          digest(peer.agent) !== digest(source.producer.agent)) return;
      const producing = await ports.check(tx, peer);
      return () => receiving() && producing?.() === true;
    }
    if (!source.producer || source.producer === task || source.target !== cp.callerKey) return;
    const live = await tx.task(source.producer);
    if (live?.kind !== "pi.tool" || live.state.status !== "running" || live.abortRequested ||
        (live.state.checkpoint as { phase?: string } | undefined)?.phase !== "execute") return;
    const input = live.input as { kind?: string; callId?: string; call?: { id: string } };
    const sender = await tx.doc(SPOKEN, digest([source.producer, cp.callerKey]), null);
    const sending = sender.proof as unknown as SpeechProof | undefined;
    if (!sending || sending.task !== live.id || sending.conversation !== live.conversationId ||
        sending.call !== (input.kind === "nested" ? input.call?.id : input.callId) ||
        sending.target !== cp.callerKey || (sending.agent.key ?? sending.agent.id) !== source.from ||
        sending.waits !== source.wait || sending.content !== digest(source.words) || sending.window !== (source.askWindow ?? source.window) ||
        sending.onBehalfOf !== source.onBehalfOf || sending.scope.host !== proof.scope.host ||
        sending.scope.user !== proof.scope.user || sending.scope.chat !== proof.scope.chat ||
        sending.scope.generation !== proof.scope.generation || sending.scope.path.space !== proof.scope.path.space ||
        sending.scope.path.branch !== proof.scope.path.branch || sending.scope.path.epoch !== proof.scope.path.epoch ||
        (proof.destination !== undefined && selected === source.from && proof.destination !== live.conversationId)) return;
    const grant = await ports.check(tx, sending);
    const pin = () => receiving() && grant?.() === true;
    if (!pin()) return;
    if (source.wait && waiting.stretch) sender.peer = plainJson({ ...proof, stretch: waiting.stretch });
    return pin;
  };

  function writer(ctx: LoopToolCtx, caller: SpeechActor, targets: ReadonlyMap<string, SpeechProof>): DeliveryWriter {
    const { api, context } = ctx.pi!;
    const pins = new Map<string, () => boolean>();
    async function pin(tx: Tx, key: string, destination?: ConversationId) {
      const original = targets.get(key);
      if (!original || !valid(caller) || ctx.signal.aborted) return;
      const doc = await tx.doc(SPOKEN, digest([api.taskId, key]), null);
      const saved = doc.proof as unknown as SpeechProof | undefined;
      const at = destination ?? saved?.destination;
      const proof = { ...original, ...(at !== undefined ? { destination: at } : {}) };
      if (saved && digest(saved) !== digest(saved.destination === undefined ? original : proof)) return;
      const grant = await ports.check(tx, proof);
      const current = () => grant?.() === true && !ctx.signal.aborted && valid(caller);
      if (!current()) return;
      if (!saved || saved.destination !== at) doc.proof = plainJson(proof);
      return current;
    }
    return {
      task: api.taskId,
      id: key => digest([api.taskId, ctx.callId, key]),
      pinned: key => pins.get(key)?.() === true,
      async current(tx, key, destination) {
        const check = await pin(tx, key, destination);
        if (!check) return false;
        pins.set(key, check);
        return check();
      },
      async admit(target, data, options) {
        const { seat } = caller;
        const proof = targets.get(data.to);
        if (!proof || !options.requestId || proof.requestId !== options.requestId ||
            digest(proof.attachments) !== digest(data.attached.map(({ name, text }) => ({ name, digest: digest(text) })))) return;
        const conversation = typeof target === "string" ? await seat.conversation(target, seat.own) : target;
        const handle = await api.conversation(conversation, context);
        if (!handle) return;
        const submit = (draft: ReturnType<typeof saidDraft>) => api.commit(async tx => {
          const current = await pin(tx, data.to, conversation);
          if (!current?.()) return;
          const prior = await tx.submissionByRequest(conversation, options.requestId!);
          if (!current()) return;
          const id = prior?.id ?? await handle.admit(tx, draft);
          if (!current()) throw new Error("speech_revoked");
          return { id, replay: !!prior };
        }, context);
        let result;
        if (!data.wake && data.urgent && options.passive === undefined) {
          try {
            result = await submit(saidDraft(data, { ...options, passive: false, whenBusy: "steer", whenIdle: "reject" }));
          } catch (error) {
            if (!(error instanceof ConversationIdle)) throw error;
            result = await submit(saidDraft(data, { ...options, passive: true }));
          }
        } else result = await submit(saidDraft(data, options));
        if (!result) return;
        const record = await seat.submitted(result.id);
        return { item: inboxItemOf(data), submissionId: result.id, status: record?.status ?? "queued", replay: result.replay };
      },
    };
  }

  return { actor, answer, end, writer, resume, late, park, reverse, deliver, project, recover };
}

export type Speech = ReturnType<typeof createSpeech>;
