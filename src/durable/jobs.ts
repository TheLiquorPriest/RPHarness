// A job on a seat (build 2's design, §2 "Jobs and batches", §5 "Restart"): a job's run is a durable
// task `rph.job` in its chat's database (its root session's, for a job of no chat), and its first agent's conversation is owned by that
// task, so a stop of the task reaches the agent and everything beneath it. Each batch of a job over a
// list (a piece of a `task` call its agent makes) is checkpointed in the task as it ends, so a job
// that a crash cut off in the middle of a list goes on with the batches that had not finished: the
// call the crash cut off is answered as cut off and never run again, and when the agent asks for
// the same batches again, those that had ended are answered as they ended, not run again. The task
// ends with the batches still unanswered, completed or stopped, so a job the owner goes on with
// (Resume, more of a limit) is handed them in the same way, as a turn gone on with is handed its own.
//
// The task's one phase holds while the job's run goes on in this process and ends with it. After a
// restart it is found live (`liveJob`), and the job goes on where its setting says so: its agent's
// loop is rebuilt from what its conversation holds, and the run that was cut off goes on. A job the
// process still works on (another harness of this process over the same storage) is never taken for
// one a restart cut off.
//
// Every step here runs under the seat's own context (`Seat.own`): a job's steps on its seat (finding
// it after a restart, making or stopping its task, waiting for its end) are its own, asked by no
// caller that could stop waiting for them; the job's run is stopped by its task's abort.
import type { Message } from "@earendil-works/pi-ai";
import { defineDocFamily, defineTask, type ConversationId, type Task, type TaskId } from "@earendil-works/pi-durable";
import type { DurablePort, Log } from "../contract";
import type { Batches, KeptBatch, TeamLoops } from "../agents/team";
import type { WorkMaker } from "../loop/types";
import { keptLoop } from "./kept";
import type { Uncarried } from "./carry";
import type { DeadRun, RunAbout, Seat } from "./seat";
import { type HeldSeat, type HoldFor, placeOf, type SeatOwner, type Seats, type SeatSettings } from "./seats";

/** A batch as the job's task, or a turn's record of its batches, keeps it: which batch (`key`), the call it ended in, and how it ended. */
export interface StoredBatch extends KeptBatch {
  key: string;
  call: string;
}

/** The job's task's checkpoint: the batches of calls not yet answered, as they ended. */
interface JobState {
  phase: "run";
  batches: StoredBatch[];
}

/** What the job's task ends with, completed or stopped: the batches of calls its run left unanswered, for a run that goes on with the job (`seatJob`'s `goesOn`). */
interface JobResult {
  batches: StoredBatch[];
}

/** Each job's task and its first agent's conversation, by the job's id, so a reopen finds them. */
export const JOBS = defineDocFamily<{ task: number; conversation: number }, { task: number; conversation: number }>({
  kind: "rph.job",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => ({ ...seed }),
  checkpointWhen: () => true,
});

/** What the job's run tells its task as it goes: a checkpoint of its batches, then its end. */
class Anchor {
  #commit: ((batches: StoredBatch[]) => Promise<void>) | undefined;
  #pending: StoredBatch[] | undefined;
  #chain: Promise<void> = Promise.resolve();
  readonly #ended = Promise.withResolvers<void>();
  readonly #log: Log;

  constructor(log: Log) {
    this.#log = log;
  }

  get ended(): Promise<void> {
    return this.#ended.promise;
  }

  /** The task's phase holds it: checkpoints go through `commit` from now on. */
  attach(commit: (batches: StoredBatch[]) => Promise<void>): void {
    this.#commit = commit;
    this.#flush();
  }

  detach(): void {
    this.#commit = undefined;
  }

  checkpoint(batches: StoredBatch[]): void {
    this.#pending = batches;
    this.#flush();
  }

  end(): void {
    this.#ended.resolve();
  }

  /** Every checkpoint asked for so far is stored, or could not be (logged). */
  settled(): Promise<void> {
    return this.#chain;
  }

  #flush(): void {
    const commit = this.#commit;
    const batches = this.#pending;
    if (commit === undefined || batches === undefined) return;
    this.#pending = undefined;
    this.#chain = this.#chain
      .then(() => commit(batches))
      .catch((error: unknown) => this.#log.warn("A job's batches could not be kept in its database; a restart may run them again.", { error: error instanceof Error ? error.message : String(error) }));
  }
}

/** The anchors of one seat's jobs, by their tasks, and the task their phase runs in. */
class Anchors {
  readonly task: Task<{ job: string; batches?: StoredBatch[] }, JobState, JobResult, object>;
  readonly #anchors = new Map<number, Anchor>();
  readonly #waiting = new Map<number, (anchor: Anchor) => void>();

  constructor() {
    this.task = defineTask<{ job: string; batches?: StoredBatch[] }, JobState, JobResult>({
      name: "rph.job",
      version: 1,
      // A job carried from an earlier build's database begins with the batches its task there had kept (`carry.ts`); every other, with none.
      initial: (input) => ({ phase: "run", batches: input.batches ?? [] }),
      phases: {
        // Holds while the job's run goes on in this process, keeping what it is told of its batches, and ends with it, keeping the last of them.
        run: async (task, runtime, phaseContext) => {
          let kept = task.state.checkpoint.batches;
          const anchor = await this.#wait(task.id, runtime.signal);
          anchor.attach(async (batches) => {
            await runtime.commit(() => ({ status: "running", checkpoint: { phase: "run", batches } }), phaseContext);
            kept = batches;
          });
          try {
            await Promise.race([anchor.ended, aborted(runtime.signal)]);
            await anchor.settled();
          } finally {
            anchor.detach();
          }
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { batches: kept } } }), phaseContext);
        },
      },
      abort: async (task, runtime, abortContext) => {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted", result: { batches: task.state.checkpoint.batches } } }), abortContext);
      },
    });
  }

  register(task: number, anchor: Anchor): void {
    this.#anchors.set(task, anchor);
    this.#waiting.get(task)?.(anchor);
    this.#waiting.delete(task);
  }

  forget(task: number): void {
    this.#anchors.delete(task);
  }

  #wait(task: number, signal: AbortSignal): Promise<Anchor> {
    const known = this.#anchors.get(task);
    if (known !== undefined) return Promise.resolve(known);
    const { promise, resolve, reject } = Promise.withResolvers<Anchor>();
    this.#waiting.set(task, resolve);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    return promise;
  }
}

/** Rejects once `signal` fires. */
function aborted(signal: AbortSignal): Promise<never> {
  const { promise, reject } = Promise.withResolvers<never>();
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  return promise;
}

const ANCHORS = new WeakMap<Seat, Anchors>();

/** The `rph.job` task of the seat, installed where it was not: what a carry makes a job's task of (`carry.ts`). */
export function jobTask(seat: Seat): Anchors["task"] {
  return anchorsOf(seat).task;
}

/** The seat's anchors, its `rph.job` task installed with the first. */
function anchorsOf(seat: Seat): Anchors {
  let anchors = ANCHORS.get(seat);
  if (anchors === undefined) {
    anchors = new Anchors();
    ANCHORS.set(seat, anchors);
    seat.addTasks([anchors.task]);
  }
  return anchors;
}

/** The jobs this process has on seats now, by the host's port and their root sessions: none of them is one a restart cut off. */
const WORKING = new WeakMap<DurablePort, Set<string>>();

function keyOf(owner: SeatOwner): string {
  return JSON.stringify([owner.user, owner.chat ?? null, owner.session]);
}

/**
 * The batches of a job's or a turn's run: those of calls a restart or a stop cut off, to be answered
 * as they ended; those of its calls under way, kept as each ends, through `kept`'s checkpoint.
 */
export class JobBatches implements Batches {
  #all: StoredBatch[];
  /** The calls a restart cut off, whose batches a call again finds. */
  readonly #cut: Set<string>;
  readonly #anchor: Pick<Anchor, "checkpoint">;

  constructor(kept: StoredBatch[], anchor: Pick<Anchor, "checkpoint">) {
    // Copies: what the database gave is frozen, and a batch taken changes the call it is of.
    this.#all = kept.map((batch) => ({ ...batch }));
    this.#cut = new Set(kept.map((batch) => batch.call));
    this.#anchor = anchor;
  }

  take(key: string, call: string): KeptBatch | undefined {
    const found = this.#all.find((batch) => batch.key === key && this.#cut.has(batch.call));
    if (found === undefined) return undefined;
    // It is the new call's now: a restart that cuts this one off too finds it again.
    found.call = call;
    this.#anchor.checkpoint([...this.#all]);
    return { agent: found.agent, outcome: found.outcome, result: found.result };
  }

  ended(key: string, call: string, batch: KeptBatch): void {
    this.#all.push({ key, call, ...batch });
    this.#anchor.checkpoint([...this.#all]);
  }

  settled(call: string): void {
    const before = this.#all.length;
    this.#all = this.#all.filter((batch) => batch.call !== call);
    if (this.#all.length !== before) this.#anchor.checkpoint([...this.#all]);
  }
}

/** A job's run on its root session's seat, made and ready: its first agent's loop, the loops of what its agents' calls start, its batches, and what its run tells its task. */
export interface SeatedJob {
  /** Its seat keeps what it does (a database): else its run is on a seat in memory, which keeps nothing, and the job cannot be left to go on at the next start. */
  kept: boolean;
  /** The first agent's loop: fresh, or its work as the conversation holds it (`resumed`). */
  loop: WorkMaker;
  loops: TeamLoops;
  batches: Batches;
  /** Its run went on after a restart: its agent's work goes on where the conversation holds it. */
  resumed: boolean;
  /** Collects any dead calls from a resumed job (`seat.readJobTakeUp`), including buffered sub-agents. */
  takeUpCalls?(): Promise<DeadRun[]>;
  /**
   * Where the run goes on with the job's earlier run at the owner's press (`seatJob`'s `goesOn`): that
   * run's first agent's work as its own conversation holds it, thinking and all, which this run's
   * fresh conversation starts from. None where no earlier conversation is kept, or it could not be read.
   */
  earlier?: Message[];
  /** What the open of its chat's database could not carry of the chat's earlier databases, once: the run tells it on its trace (`HeldSeat.untold`). */
  untold(): Uncarried[];
  /** The run begins: its task's phase holds from now. */
  begin(): void;
  /** The run ended, or ends without having begun (refused, cancelled while it waited): its task ends with it, and then the seat is let go. Once; a later call does nothing. */
  end(): Promise<void>;
  /**
   * RPH stops, and the job is to go on at its next start (`durable.resumeJobs`): its seat is closed
   * now, which stops its run where it stands and leaves its task, and everything the task owns, live
   * in its database as a close leaves it, its batches as they were last kept; the next start finds it
   * as it finds one a crash cut off (`liveJob`). Its task is not ended. Once, in place of `end`: an
   * `end` after does nothing.
   */
  leave(): Promise<void>;
}

/** A job a restart cut off, found live in its root session's database: go on with it (`prepareJob`'s `resume`), or let it go. */
export interface FoundJob {
  held: HeldSeat;
  task: number;
  conversation: number;
  batches: StoredBatch[];
  release(): void;
}

/**
 * The job's task, live in its root session's database after a restart, or none: none where the host
 * gives no database, where the job has no database (a job of an earlier build: none is made by
 * looking), where no task of the job is kept there (one that ended), or where this process works on
 * it still.
 */
export async function liveJob(seats: Seats, port: DurablePort, owner: SeatOwner, settings: SeatSettings, job: string, holdFor: HoldFor): Promise<FoundJob | undefined> {
  if (WORKING.get(port)?.has(keyOf(owner)) === true) return undefined;
  if (!(await seats.stored(owner))) return undefined;
  // Held for the job's run that goes on with it (`work`), or for a step on its task (`step`: ending it).
  const held = await seats.hold(owner, settings, holdFor);
  try {
    const context = held.seat.own;
    const kept = await held.seat.harness.snapshot(JOBS, job, context);
    const record = kept === undefined ? undefined : await held.seat.harness.getTask(kept.task as TaskId, context);
    const state = record?.state;
    if (kept === undefined || state === undefined || state.status === "terminal" || state.status === "completing") {
      held.release();
      return undefined;
    }
    anchorsOf(held.seat);
    return { held, task: kept.task, conversation: kept.conversation, batches: batchesOf(state.checkpoint), release: () => held.release() };
  } catch (error) {
    held.release();
    throw error;
  }
}

/**
 * Ends a job's task in its root session's database, and everything it owns, its agent's run that a
 * restart cut off among it, where it is live there: the job is kept as interrupted, and nothing of it
 * may run until it is started afresh. Nothing where it has no live task there.
 */
export async function endJob(seats: Seats, port: DurablePort, owner: SeatOwner, settings: SeatSettings, job: string, log: Log): Promise<void> {
  // Ending its task is a step, which a close waits for.
  const found = await liveJob(seats, port, owner, settings, job, "step");
  if (found === undefined) return;
  try {
    await found.held.seat.settleJobEnd(found.conversation as ConversationId, job);
    await stop(found.held.seat, found.task, log);
  } finally {
    found.release();
  }
}

/**
 * The job's run on its root session's seat: going on from `found` (a job a restart cut off), or
 * fresh, its task and its first agent's conversation made now (a task an earlier start of the same
 * job left live, that never ran or was cut off, is stopped first). Where the job goes on with an
 * earlier run of its own (`goesOn`), the batches that run's task kept are carried into this run, so
 * a batch that had ended is not run again; with `work`, that run's first agent's work is read too.
 * `onto`: the seat it runs on where it is given one (in memory, its database not opened); else its
 * root session's, held here. `port`: none for a seat in memory, which no later start finds. `about`:
 * what its first agent's run is, kept with it, for what a host is shown of it should a restart leave it.
 */
export async function seatJob(seats: Seats, port: DurablePort | undefined, owner: SeatOwner, settings: SeatSettings, job: string, log: Log, found?: FoundJob, goesOn?: { work: boolean }, onto?: HeldSeat, about?: () => RunAbout): Promise<SeatedJob> {
  const held = found?.held ?? onto ?? (await seats.hold(owner, settings, "work"));
  const key = keyOf(owner);
  const working = port !== undefined ? (WORKING.get(port) ?? new Set<string>()) : new Set<string>();
  if (port !== undefined) WORKING.set(port, working);
  working.add(key);
  const { seat } = held;
  const harness = seat.harness;
  const context = seat.own;
  try {
    const anchors = anchorsOf(seat);
    let task: number;
    let conversation: number;
    let loop: WorkMaker;
    let priorWork: Message[] | undefined;
    let carried: StoredBatch[] = found?.batches ?? [];
    if (found !== undefined) {
      ({ task, conversation } = found);
      loop = await seat.loop(conversation as ConversationId, { fresh: false }, context, about);
    } else {
      const earlier = await harness.snapshot(JOBS, job, context);
      // The job goes on with an earlier run of its own at the owner's press: that run's work and the batches its task kept, read before anything of this run is made.
      const before = goesOn?.work === true && earlier !== undefined ? await seat.work(earlier.conversation as ConversationId, context).catch((error: unknown) => void log.warn("A job's earlier work could not be read from its database; it goes on from its session file.", { job, error: error instanceof Error ? error.message : String(error) })) : undefined;
      if (before !== undefined) priorWork = before;
      if (goesOn !== undefined && earlier !== undefined) carried = await keptBatches(seat, earlier.task, job, log);
      if (earlier !== undefined) await stop(seat, earlier.task, log);
      const anchor = await harness.conversation(await seat.conversation(`job:${job}`, context), context);
      if (anchor === undefined) throw new Error(`The seat holds no conversation for job ${job}.`);
      ({ task, conversation } = await anchor.commit(async (tx) => {
        const made = await tx.createTask(anchors.task, { job }, { ownership: { kind: "conversation" } });
        const owned = await tx.createConversation({ ownership: { kind: "task", taskId: made } });
        const doc = await tx.doc(JOBS, job, { task: made, conversation: owned.id });
        doc.task = made;
        doc.conversation = owned.id;
        return { task: made as number, conversation: owned.id as number };
      }, context));
      loop = await seat.loop(conversation as ConversationId, { fresh: true }, context, about);
    }
    const anchor = new Anchor(log);
    const batches = new JobBatches(carried, anchor);
    let begun = false;
    let done = false;
    return {
      kept: seat.kept,
      untold: () => held.untold?.() ?? [],
      loop,
      loops: { ...seat.teamLoops(owner.session), kept: () => keptLoop(seat) },
      batches,
      resumed: found !== undefined,
      ...(found !== undefined ? { takeUpCalls: () => seat.readJobTakeUp(conversation as ConversationId, job) } : {}),
      ...(priorWork !== undefined ? { earlier: priorWork } : {}),
      begin: () => {
        begun = true;
        anchors.register(task, anchor);
      },
      end: async () => {
        if (done) return;
        done = true;
        anchor.end();
        try {
          if (begun) await harness.waitForTask(task as TaskId, context);
          else {
            if (found !== undefined) await seat.settleJobEnd(conversation as ConversationId, job);
            await stop(seat, task, log);
          }
        } catch (error) {
          log.warn("A job's task did not end in its database.", { job, error: error instanceof Error ? error.message : String(error) });
        } finally {
          anchors.forget(task);
          working.delete(key);
          held.release();
        }
      },
      leave: async () => {
        if (done) return;
        done = true;
        try {
          // What its batches told it is kept before the close, which then writes its task back live.
          await anchor.settled();
          await held.close();
        } catch (error) {
          const words = error instanceof Error ? error.message : String(error);
          if (owner.chat !== undefined) log.warn("The database of a job's chat could not be closed as RPH stopped; the next start finds it as a crash left it.", { job, chat: owner.chat, error: words });
          else log.warn("A job's database could not be closed as RPH stopped; the next start finds it as a crash left it.", { job, error: words });
        } finally {
          anchors.forget(task);
          working.delete(key);
          held.release();
        }
      },
    };
  } catch (error) {
    working.delete(key);
    if (found === undefined) held.release();
    throw error;
  }
}

/** Stops a job's task that is still live, and everything it owns, and waits for it to end; one that ended already is left as it is. */
async function stop(seat: Seat, task: number, log: Log): Promise<void> {
  try {
    const context = seat.own;
    const record = await seat.harness.getTask(task as TaskId, context);
    if (record === undefined || record.state.status === "terminal") return;
    await seat.harness.abortTask(task as TaskId, context);
    await seat.harness.waitForTask(task as TaskId, context);
  } catch (error) {
    log.warn("An earlier task of a job could not be stopped in its database.", { task, error: error instanceof Error ? error.message : String(error) });
  }
}

/** The batches a job's task keeps: its checkpoint's while it is live, those it ended with once it has ended; none where it cannot be read. */
async function keptBatches(seat: Seat, task: number, job: string, log: Log): Promise<StoredBatch[]> {
  try {
    const state = (await seat.harness.getTask(task as TaskId, seat.own))?.state;
    if (state === undefined) return [];
    return batchesOf(state.status === "terminal" || state.status === "completing" ? state.outcome.result : state.checkpoint);
  } catch (error) {
    log.warn("A job's earlier batches could not be read from its database; going on with it may run them again.", { job, error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

/** The batches a checkpoint holds; none where it holds none, or none of this shape. */
export function batchesOf(checkpoint: unknown): StoredBatch[] {
  if (typeof checkpoint !== "object" || checkpoint === null || !("batches" in checkpoint) || !Array.isArray(checkpoint.batches)) return [];
  return checkpoint.batches.filter((batch: unknown): batch is StoredBatch => typeof batch === "object" && batch !== null && "key" in batch && typeof batch.key === "string" && "call" in batch && typeof batch.call === "string" && "agent" in batch && typeof batch.agent === "string" && "outcome" in batch && "result" in batch);
}

