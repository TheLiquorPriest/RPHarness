// A kept agent on a seat (build 2's design, §2 "kept agents"): a sub-agent its caller keeps past the
// turn's reply (`keep: true`) lives under a background task `rph.kept` that the call making it
// creates in its own commit, and its conversation is owned by that task, not by the call: the call's
// end, and a stop of its caller, do not reach it, and its caller is not kept busy by it. The task
// ends with the turn or the job that kept the agent (`end`). A restart ends it too: it is created
// to be abandoned on a restart, since a turn cut off does not go on and nothing awaits it then.
// The task is made under the context of the call that keeps the agent; its end is waited for under
// the seat's own (`Seat.own`): the turn or job that ends it is over, and nothing stops waiting for it.
import { defineTask, type ConversationId, type Task, type TaskId } from "@earendil-works/pi-durable";
import type { KeptLoop } from "../agents/team";
import type { Seat } from "./seat";

/** The kept agents' tasks of one seat: each holds until its agent's turn or job is over. */
class Kept {
  readonly task: Task<null, { phase: "keep" }, null, object>;
  readonly #ends = new Map<number, Promise<void>>();

  constructor() {
    this.task = defineTask<null, { phase: "keep" }, null>({
      name: "rph.kept",
      version: 1,
      initial: () => ({ phase: "keep" }),
      phases: {
        keep: async (task, runtime, phaseContext) => {
          const over = this.#ends.get(task.id) ?? Promise.resolve();
          const { promise, reject } = Promise.withResolvers<never>();
          runtime.signal.addEventListener("abort", () => reject(runtime.signal.reason), { once: true });
          await Promise.race([over, promise]);
          await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), phaseContext);
        },
      },
      abort: async (_task, runtime, abortContext) => {
        await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), abortContext);
      },
    });
  }

  holds(task: number, over: Promise<void>): void {
    this.#ends.set(task, over);
  }

  forget(task: number): void {
    this.#ends.delete(task);
  }
}

const KEPT = new WeakMap<Seat, Kept>();

/**
 * A kept agent's loop, on a conversation of its own owned by a background `rph.kept` task that the
 * tool call being run creates; none outside a seat's tool call. `end` ends the task, once the agent's
 * work is over, and waits for it.
 */
export async function keptLoop(seat: Seat): Promise<KeptLoop | undefined> {
  const call = seat.current();
  if (call === undefined) return undefined;
  let kept = KEPT.get(seat);
  if (kept === undefined) {
    kept = new Kept();
    KEPT.set(seat, kept);
    seat.addTasks([kept.task]);
  }
  const anchor = kept;
  const made = await call.api.commit(async (tx) => {
    const task = await tx.createTask(anchor.task, null, { ownership: { kind: "conversation" }, background: true, abandonOnRestart: true });
    const owned = await tx.createConversation({ ownership: { kind: "task", taskId: task } });
    return { task: task as number, conversation: owned.id };
  }, call.context);
  const over = Promise.withResolvers<void>();
  anchor.holds(made.task, over.promise);
  const loop = await seat.loop(made.conversation as ConversationId, { fresh: true }, call.context);
  let ended: Promise<void> | undefined;
  return {
    loop,
    end: () =>
      (ended ??= (async () => {
        over.resolve();
        try {
          await seat.harness.waitForTask(made.task as TaskId, seat.own);
        } finally {
          anchor.forget(made.task);
        }
      })()),
  };
}
