// A kept agent on a seat (build 2's design, §2 "kept agents"): a sub-agent its caller keeps past the
// turn's reply (`keep: true`) lives under a background task `rph.kept` that the call making it
// creates in its own commit, and its conversation is owned by that task, not by the call: the call's
// end, and a stop of its caller, do not reach it, and its caller is not kept busy by it. The task
// ends with the turn or the job that kept the agent (`end`), and at the latest with its seat's close
// (`endKept`): a standing session's stretch keeps its helper for the session's next stretch, and the
// process may close before one comes. A restart ends it too: it is created to be abandoned on a
// restart, since a turn cut off does not go on and nothing awaits it then.
// The task is made under the context of the call that keeps the agent; its end is waited for under
// the seat's own (`Seat.own`): the turn or job that ends it is over, and nothing stops waiting for it.
import { defineTask, type ConversationId, type Task, type TaskId } from "@earendil-works/pi-durable";
import type { KeptLoop } from "../agents/team";
import type { Seat } from "./seat";

/** The kept agents' tasks of one seat: each holds until its agent's turn or job is over, or its seat closes. */
class Kept {
  readonly task: Task<null, { phase: "keep" }, null, object>;
  /** Each task still holding: what ends its hold, and its agent's conversation. */
  readonly #ends = new Map<number, { over: PromiseWithResolvers<void>; conversation: ConversationId }>();

  constructor() {
    this.task = defineTask<null, { phase: "keep" }, null>({
      name: "rph.kept",
      version: 1,
      initial: () => ({ phase: "keep" }),
      phases: {
        keep: async (task, runtime, phaseContext) => {
          const over = this.#ends.get(task.id)?.over.promise ?? Promise.resolve();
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

  holds(task: number, conversation: ConversationId): PromiseWithResolvers<void> {
    const over = Promise.withResolvers<void>();
    this.#ends.set(task, { over, conversation });
    return over;
  }

  forget(task: number): void {
    this.#ends.delete(task);
  }

  /** Ends every hold still pending, as its turn's or job's end would: any work of its agent still going is stopped first, so that nothing keeps the task from its end. */
  async endAll(seat: Seat): Promise<void> {
    const left = [...this.#ends];
    for (const [, { over, conversation }] of left) {
      seat.abort(conversation);
      over.resolve();
    }
    await Promise.allSettled(left.map(([task]) => seat.harness.waitForTask(task as TaskId, seat.own)));
    for (const [task] of left) this.#ends.delete(task);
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
  const over = anchor.holds(made.task, made.conversation as ConversationId);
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

/** Ends every kept agent's hold the seat still has, before the seat closes: a hold left pending would be ended only at the database's next open. */
export async function endKept(seat: Seat): Promise<void> {
  await KEPT.get(seat)?.endAll(seat);
}
