// A job on a seat (build 2's design, §5 "Restart"): a job's run is a durable task `rph.job` in its
// chat's database (its root session's, for a job of no chat), and its first agent's conversation is
// owned by that task, so a stop of the task reaches the agent and everything beneath it. Each helper
// call the job's agents make parks on Pi Durable's own `SubmissionSettled` signals (`team.ts`), so a
// job cut off mid-helper wakes once its helpers settle without re-running completed pieces.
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
import type { TeamLoops } from "../agents/team";
import type { WorkMaker } from "../loop/types";
import { keptLoop } from "./kept";
import type { Uncarried } from "./carry";
import type { DeadRun, RunAbout, Seat } from "./seat";
import { type HeldSeat, type HoldFor, placeOf, type SeatOwner, type Seats, type SeatSettings } from "./seats";

/** The job's task's checkpoint. */
interface JobState {
  phase: "run";
}

/** What the job's task ends with, completed or stopped. */
type JobResult = Record<string, never>;

/** Each job's task and its first agent's conversation, by the job's id, so a reopen finds them. */
export const JOBS = defineDocFamily<{ task: number; conversation: number }, { task: number; conversation: number }>({
  kind: "rph.job",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => ({ ...seed }),
  checkpointWhen: () => true,
});

/** What the job's run tells its task as it goes: its end. */
class Anchor {
  readonly #ended = Promise.withResolvers<void>();

  get ended(): Promise<void> {
    return this.#ended.promise;
  }

  end(): void {
    this.#ended.resolve();
  }
}

/** The anchors of one seat's jobs, by their tasks, and the task their phase runs in. */
class Anchors {
  readonly task: Task<{ job: string }, JobState, JobResult, object>;
  readonly #anchors = new Map<number, Anchor>();
  readonly #waiting = new Map<number, { resolve: (anchor: Anchor) => void; reject: (reason?: unknown) => void }>();
  #closed = false;

  constructor() {
    this.task = defineTask<{ job: string }, JobState, JobResult>({
      name: "rph.job",
      version: 1,
      initial: () => ({ phase: "run" }),
      phases: {
        // Holds while the job's run goes on in this process and ends with it.
        run: async (task, runtime, phaseContext) => {
          const anchor = await this.#wait(task.id, runtime.signal);
          await Promise.race([anchor.ended, aborted(runtime.signal)]);
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: {} } }), phaseContext);
        },
      },
      abort: async (_task, runtime, abortContext) => {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted", result: {} } }), abortContext);
      },
    });
  }

  register(task: number, anchor: Anchor): void {
    this.#anchors.set(task, anchor);
    this.#waiting.get(task)?.resolve(anchor);
    this.#waiting.delete(task);
  }

  forget(task: number): void {
    this.#anchors.delete(task);
  }

  close(): void {
    this.#closed = true;
    const error = new Error("Seat closed while waiting for job anchor.");
    for (const waiter of this.#waiting.values()) waiter.reject(error);
    this.#waiting.clear();
  }

  #wait(task: number, signal: AbortSignal): Promise<Anchor> {
    const known = this.#anchors.get(task);
    if (known !== undefined) return Promise.resolve(known);
    if (this.#closed) return Promise.reject(new Error("Seat closed while waiting for job anchor."));
    if (signal.aborted) return Promise.reject(signal.reason);
    const { promise, resolve, reject } = Promise.withResolvers<Anchor>();
    this.#waiting.set(task, { resolve, reject });
    signal.addEventListener(
      "abort",
      () => {
        if (this.#waiting.get(task)?.reject === reject) this.#waiting.delete(task);
        reject(signal.reason);
      },
      { once: true },
    );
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

/** Rejects any `rph.job` phase still waiting on an unregistered anchor when its seat closes, so `Seats.close()` never blocks on it. */
export function closeAnchors(seat: Seat): void {
  ANCHORS.get(seat)?.close();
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

/** A job's run on its root session's seat, made and ready: its first agent's loop, the loops of what its agents' calls start, and what its run tells its task. */
export interface SeatedJob {
  /** Its seat keeps what it does (a database): else its run is on a seat in memory, which keeps nothing, and the job cannot be left to go on at the next start. */
  kept: boolean;
  /** The first agent's loop: fresh, or its work as the conversation holds it (`resumed`). */
  /** The seat holding the job's database (or memory storage). */
  seat: Seat;
  task: number;
  loop: WorkMaker;
  loops: TeamLoops;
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
   * in its database as a close leaves it; the next start finds it as it finds one a crash cut off
   * (`liveJob`). Its task is not ended. Once, in place of `end`: an `end` after does nothing.
   */
  leave(): Promise<void>;
}

/** A job a restart cut off, found live in its root session's database: go on with it (`prepareJob`'s `resume`), or let it go. */
export interface FoundJob {
  held: HeldSeat;
  task: number;
  conversation: number;
  release(): void;
}

/**
 * The job's task, live in its root session's database after a restart, or none: none where the host
 * gives no database, where the job has no database (a job of an earlier build: none is made by
 * looking), where no task of the job is kept there (one that ended), or where this process works on
 * it still.
 */
export async function liveJob(seats: Seats, port: DurablePort, owner: SeatOwner, settings: SeatSettings, job: string, holdFor: HoldFor, log?: Log): Promise<FoundJob | undefined> {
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
    // If the job's owned conversation has zero non-terminal generation/tool/helper tasks and its latest
    // `pi.generation` task ended `"aborted"` (e.g. `stopTurn` aborted the generation right before shutdown
    // before `rph.job` committed terminal), abort `rph.job` now so recovery marks the job `"interrupted"` cleanly.
    const inspection = await held.seat.harness.inspect(context);
    const convId = kept.conversation as ConversationId;
    const hasLiveWork = inspection.tasks.some(
      (task) =>
        task.record.conversationId === convId &&
        (task.record.kind === "pi.generation" || task.record.kind === "pi.tool" || task.record.kind === "rph.helper"),
    );
    if (!hasLiveWork && !held.seat.endedEarlier(convId)) {
      const latestGen = await held.seat.harness.commit(async (tx) => {
        const page = await tx.scanTasks({ conversationId: convId, kind: "pi.generation", order: "descending" }, 1);
        return page.items[0];
      }, context);
      if (latestGen?.state.status === "terminal" && latestGen.state.outcome.status === "aborted") {
        await stop(held.seat, kept.task, log);
        held.release();
        return undefined;
      }
    }
    return { held, task: kept.task, conversation: kept.conversation, release: () => held.release() };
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
  const found = await liveJob(seats, port, owner, settings, job, "step", log);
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
 * earlier run of its own (`goesOn`), with `work`, that run's first agent's work is read first.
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
    if (found !== undefined) {
      ({ task, conversation } = found);
      loop = await seat.loop(conversation as ConversationId, { fresh: false }, context, about);
    } else {
      const earlier = await harness.snapshot(JOBS, job, context);
      // The job goes on with an earlier run of its own at the owner's press: that run's work, read before anything of this run is made.
      const before = goesOn?.work === true && earlier !== undefined ? await seat.work(earlier.conversation as ConversationId, context).catch((error: unknown) => void log.warn("A job's earlier work could not be read from its database; it goes on from its session file.", { job, error: error instanceof Error ? error.message : String(error) })) : undefined;
      if (before !== undefined) priorWork = before;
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
    const anchor = new Anchor();
    let begun = false;
    let done = false;
    return {
      kept: seat.kept,
      seat, task,
      untold: () => held.untold?.() ?? [],
      loop,
      loops: { ...seat.teamLoops(owner.session), kept: () => keptLoop(seat) },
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
async function stop(seat: Seat, task: number, log?: Log): Promise<void> {
  try {
    const context = seat.own;
    const record = await seat.harness.getTask(task as TaskId, context);
    if (record === undefined || record.state.status === "terminal") return;
    await seat.harness.abortTask(task as TaskId, context);
    await seat.harness.waitForTask(task as TaskId, context);
  } catch (error) {
    log?.warn("An earlier task of a job could not be stopped in its database.", { task, error: error instanceof Error ? error.message : String(error) });
  }
}

