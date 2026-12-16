// A protected Stop addresses one observed Talk, never the conversation's
// next occupant. The active producer already holds the recovery claim.
import { AsyncLocalStorage } from "node:async_hooks";
import { LiveDoc, type Tx } from "@earendil-works/pi-durable";
import type { AuthorityLease, LiveSelection, OwnerCandidate, RunScope, TracePort, TraceRecord } from "../../contract";
import type { Seat } from "../../durable/seat";
import type { HeldSeat, Seats } from "../../durable/seats";
import type { Projection } from "../../durable/trace";
import { current, get, key, source } from "../../durable/read-index";
import { matchesMirror, matchesTalkStop, mirrorHead, threadHead } from "../../durable/talk-index";
import { same } from "../authority";
import type { TalkProducer } from "../stock-reads";
import { talkOwner } from "../talk-close";
import type { ControlPorts } from "./ports";

interface Thread {
  run?: string;
  begun?: string;
  stopped?: string;
  conversation?: number;
  producer?: TalkProducer;
  left?: boolean;
  stop: AbortController;
  done: Promise<void>;
  settled: Promise<void>;
}

export interface TalkLookup {
  thread(scope: RunScope): Thread | undefined;
  idle(scope: RunScope): boolean;
  name(scope: RunScope, agent: string): string;
}

export interface TalkBinding {
  lease: AuthorityLease;
  members: readonly LiveSelection[];
  active(conversation: number): boolean;
  parked(run: string): boolean;
  current(): boolean;
  writer(): boolean;
}

// The terminal recorder chooses the sequence after joining the aborted
// task. Only its original, synchronous dispatch may carry this proof.
type Recovery = {
  seats: Seats;
  open: boolean;
  terminal(record: TraceRecord): Projection | undefined;
  record?: TraceRecord;
  proof?: Projection;
};
const recovery = new AsyncLocalStorage<Recovery>();

export function projectStop(record: TraceRecord) {
  const slot = recovery.getStore();
  if (!slot?.open || slot.record !== record) return;
  const proof = slot.proof;
  slot.proof = undefined;
  return proof;
}

export function terminalPort(port: TracePort, seats: Seats): TracePort {
  const slot = recovery.getStore();
  if (!slot?.open || slot.seats !== seats) return port;
  return {
    ...port,
    event(record) {
      const proof = slot.terminal(record);
      if (!proof || slot.record) throw new Error("talk-terminal");
      slot.record = record;
      slot.proof = proof;
      port.record!(structuredClone(proof.record));
    },
  };
}

export function talkStops(seats: Seats, lookup: TalkLookup, binding: (candidate: OwnerCandidate) => TalkBinding | undefined): NonNullable<ControlPorts["stopTalk"]> {
  return async (candidate, seat) => {
    const { variant: command } = candidate;
    const ctx = binding(candidate);
    if (!ctx || command.kind !== "stopTalk" || !ctx.current()) return;
    const { lease, members } = ctx;
    const { scope, limits, origin, catalog } = lease;
    const { run, generation, session, rev } = command;
    if (scope.session !== session || scope.generation !== generation || scope.turn !== undefined ||
        (scope.chat === undefined && (lease.root !== session || !catalog)) || lease.run !== run) return;
    const thread = lookup.thread(scope);
    const head = await threadHead(seat, scope);
    if (!ctx.current() || head?.rev !== rev || head.stoppable?.run !== run || head.stoppable.generation !== generation ||
        head.view.session !== session || head.view.chat !== scope.chat || (thread ? head.view.run !== run : !!head.view.run)) return;
    const agent = head.view.agent;
    const member = members[0];
    if (members.length !== (thread ? 1 : 0) || (member && (member.kind !== "talk" || member.run !== run || member.generation !== generation ||
        member.agent.definition !== agent || member.scope.user !== scope.user || member.scope.chat !== scope.chat ||
        member.scope.session !== session || member.scope.turn !== undefined))) return;
    const admission = key("talk-admission", source(scope), run);
    const checkpoint = await get<string>(seat, admission);
    if (!checkpoint || !ctx.current()) return;
    const conversation = await seat.find(lookup.name(scope, agent), seat.own);
    if (conversation === undefined || !ctx.current()) return;
    if (!("root" in origin) && (origin.job !== undefined || (origin.run !== undefined && origin.run !== run) ||
        (origin.session !== undefined && origin.session !== session) || (origin.talk !== undefined && origin.talk !== session) ||
        (origin.conversation !== undefined && origin.conversation !== String(conversation)))) return;
    const about = await seat.about(conversation, seat.own);
    if (!about || about.run !== run || about.what !== "talk" || about.scope.user !== scope.user ||
        about.scope.session !== session || about.scope.chat !== scope.chat || about.scope.turn !== undefined ||
        about.agent.definition !== agent || (member && !same(about.agent, member.agent)) ||
        (lease.agent && !same(lease.agent, about.agent)) || !ctx.current()) return;
    const placed = (await seat.harness.snapshot(LiveDoc, conversation, seat.own))?.run;
    const task = placed?.taskId;
    const submission = placed?.inputs[0];
    if (task === undefined || submission === undefined) return;
    const target = { kind: "generation" as const, conversation, task };
    const valid = () => {
      if (!ctx.current() || seat.closing || seat.readOnly || lookup.thread(scope) !== thread) return false;
      if (!thread) return lookup.idle(scope) && ctx.parked(run);
      const producer = thread.producer;
      if (!member || !producer || thread.run !== run || thread.begun !== run || thread.conversation !== conversation ||
          thread.left || thread.stop.signal.aborted || producer.run !== run || producer.scope.generation !== generation ||
          source(scope) !== source(producer.scope) || !same(producer.agent, member.agent) || !ctx.active(conversation)) return false;
      try { producer.check(); return producer.seat() === seat; } catch { return false; }
    };
    if (!valid()) return;
    const mirrorOrigin = key(lease.store, source(scope));
    const holdCatalog = (root: string) => seats.hold({ user: scope.user, chat: undefined, session: root }, seats.latest, "step");
    const writable = (other: Seat) => ctx.writer() && other !== seat && other.chat === undefined &&
      other.kept && !other.readOnly && !other.closing;
    const ended = async (other?: Seat) => {
      if (!ctx.writer()) return false;
      const final = await threadHead(seat, scope);
      if (final?.latestRun !== run || final.generation !== generation || final.rev === rev ||
          final.view.session !== session || final.view.chat !== scope.chat || final.stoppable || final.view.run || !ctx.writer()) return false;
      if (!catalog) return true;
      if (!other || !writable(other)) return false;
      return await other.harness.commit(async tx => {
        // The original producer publishes its own terminal head. A parked
        // run has no producer, so advance only the exact observed projection.
        if (thread) return matchesMirror(tx, catalog.scope, catalog.store, mirrorOrigin, final);
        if (!await matchesMirror(tx, catalog.scope, catalog.store, mirrorOrigin, head) || !writable(other)) return false;
        await mirrorHead(tx, catalog.scope, catalog.store, mirrorOrigin, final);
        if (!await matchesMirror(tx, catalog.scope, catalog.store, mirrorOrigin, final) || !writable(other)) throw new Error("talk-catalog");
        return true;
      }, other.own) && writable(other);
    };
    const matches = async (tx: Tx) => await matchesTalkStop(tx, scope, command, talkOwner(lease)) &&
      await current<string>(tx, admission) === checkpoint;
    const reserve = async (tx: Tx) => {
      const live = (await tx.doc(LiveDoc, conversation)).run;
      const original = await tx.task(task);
      const first = await tx.submission(submission);
      return live?.taskId === task && live.inputs[0] === submission && original?.kind === "pi.generation" &&
        original.conversationId === conversation && !original.abortRequested && original.state.status !== "terminal" &&
        original.state.status !== "completing" && first?.conversationId === conversation && first.status === "placed" &&
        await matches(tx) && valid() && (!thread ||
          (original.state.status === "running" || original.state.status === "waiting") &&
          seat.activeTalk(conversation, task, submission, run, about.agent) && valid());
    };
    return {
      current: valid, reserve,
      async deliver() {
        if (!valid()) return false;
        if (thread) {
          if (!await seat.harness.commit(reserve, seat.own) || !valid()) return false;
          thread.stop.abort();
          await thread.done;
          if (thread.stopped !== run) return false;
          if (!catalog) return ended();
          await thread.settled;
          if (!ctx.writer()) return false;
          const held = await holdCatalog(catalog.root);
          try { return await ended(held.seat); } finally { await held.letGo(); }
        }
        const claim = seats.claimRecovery(seat, conversation, valid);
        let held: HeldSeat | undefined;
        try {
          const owned = () => claim.recovery.claim === "observed" && claim.recovery.check(target) === "owned" &&
            (!held || writable(held.seat)) && valid();
          if (!owned()) return false;
          if (catalog) {
            held = await holdCatalog(catalog.root);
            const other = held.seat;
            if (!writable(other) ||
                !await other.harness.commit(tx => matchesMirror(tx, catalog.scope, catalog.store, mirrorOrigin, head), other.own) ||
                !owned()) return false;
          }
          claim.admit();
          const slot: Recovery = {
            seats, open: true,
            terminal(record) {
              if (!ctx.writer() || record.run !== run || !same(record.scope, about.scope) || !same(record.agent, about.agent) ||
                  record.event.kind !== "run_ended" || record.event.outcome.status !== "stopped") return;
              const { rows, bytes, scan, preview, chunk, documentBytes } = limits;
              return {
                scope, record: { ...record, event: record.event, path: scope.path, generation },
                limits: { rows, bytes, scan, preview, chunk, ingestBytes: documentBytes },
                writable: (bound, writer) => writer === seat && same(scope, bound) && ctx.writer(),
              };
            },
          };
          try {
            const stopped = await recovery.run(slot, () => seat.stop(conversation, seat.own, { task, submission, run, current: owned, matches }));
            if (!stopped || !slot.record || slot.proof) return false;
          } finally { slot.open = false; }
          return await ended(held?.seat);
        } finally {
          claim.release();
          await held?.letGo();
        }
      },
    };
  };
}
