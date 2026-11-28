// A talk with an agent (§13.4; build 2's design, §2 "talk"): the user writes to an agent outside any
// turn, and its answer streams to the host's sink as it is written, its thinking with it. A thread is
// a talk session of its own (`scope.session`, which the host picks), with a database of its own on
// pi durable: each agent talked to in it has one conversation there, which keeps its work from one
// message to the next and through a restart. A talk is there only where the host gives each root
// session a database, since nothing else would keep a thread.
//
// Each message is a run of its own (`what: "talk"` in the live view, `run_started` with `run: "talk"`
// in the trace), made as a job's run is, with the user's limits on a job's run and the jobs' day; but
// it is no job: no job's hooks run for it, its agent has no brief (what its definition gives it is
// its fixed context, the user's messages are its work), and its session stays open after it. A
// message to a thread whose agent is at work goes into that work at its next call, as a steer, and its
// answer is part of the answer the run's own sink is given; it is not run on its own.
import type { AgentRef, ReplySink, RunScope, Usage } from "../contract";
import type { Seats } from "../durable/seats";
import { loadGuidance } from "../files";
import { type JobCore, prepareJob } from "../jobs/run";
import type { AgentOutcome } from "../loop";
import { readSettings } from "./settings";

export interface TalksDeps {
  /** What a job's run is made with: a talk's is made the same way. */
  core: JobCore;
  seats: Seats;
  /** The connections read again before a run begins, as before a turn. */
  starting(user: string): Promise<unknown>;
}

/** A thread at work: a message for its run's first agent once it is made, and the run's end. */
interface Thread {
  tell?(text: string): boolean;
  /** Settles once every message given to its agent at work is stored, so a crash after cannot lose it. */
  stored?(): Promise<void>;
  /** Settles once its agent is made, or once it could not be. */
  made: Promise<void>;
  done: Promise<void>;
}

/** Where a thread is: its user, its chat (none for a thread of no chat) and its session. */
function threadKey(scope: RunScope): string {
  return JSON.stringify([scope.user, scope.chat ?? null, scope.session]);
}

/** The talks of the harness, by thread. */
export class Talks {
  readonly #d: TalksDeps;
  readonly #threads = new Map<string, Thread>();
  readonly #running = new Set<Promise<void>>();

  constructor(deps: TalksDeps) {
    this.#d = deps;
  }

  /** How many threads have a run going on. */
  get size(): number {
    return this.#threads.size;
  }

  /**
   * The user's message to `agent` in the thread `scope.session`: a run of the thread, its answer to
   * `sink`; or, where the thread's agent is at work, a steer into that work, settled once it is given.
   */
  async talk(scope: RunScope, agent: string, message: string, sink: ReplySink, signal?: AbortSignal): Promise<void> {
    const key = threadKey(scope);
    for (;;) {
      const thread = this.#threads.get(key);
      if (thread === undefined) break;
      await thread.made;
      if (this.#threads.get(key) === thread && thread.tell?.(message) === true) {
        await thread.stored?.();
        return;
      }
      // Its work ended between: the message is a run of its own once that run is done.
      await thread.done;
    }
    const made = Promise.withResolvers<void>();
    const done = Promise.withResolvers<void>();
    const thread: Thread = { made: made.promise, done: done.promise };
    this.#threads.set(key, thread);
    const run = this.#run(scope, agent, message, sink, signal, thread, made.resolve).finally(() => {
      made.resolve();
      if (this.#threads.get(key) === thread) this.#threads.delete(key);
      done.resolve();
    });
    this.#running.add(run);
    try {
      await run;
    } finally {
      this.#running.delete(run);
    }
  }

  async #run(scope: RunScope, agent: string, message: string, sink: ReplySink, signal: AbortSignal | undefined, thread: Thread, made: () => void): Promise<void> {
    const { core, seats } = this.#d;
    const { env } = core;
    await this.#d.starting(scope.user);
    const guidance = loadGuidance(env.files, scope);
    if ((await guidance.definition(agent)) === undefined) {
      sink.error({ code: "no-definition", agent });
      return;
    }
    const settings = await readSettings(guidance, env, scope);
    const held = await seats.hold({ user: scope.user, ...(scope.chat !== undefined ? { chat: scope.chat } : {}), session: scope.session }, settings.durable);
    try {
      const { seat } = held;
      // Its agent's one conversation in the thread, its work as the conversation keeps it.
      const conversation = await seat.conversation(`talk:${agent}`);
      const loop = await seat.loop(conversation, { fresh: false });
      thread.stored = () => seat.queued(conversation);
      const id = core.ids();
      const prepared = await prepareJob(core, { id, scope, call: { agent, brief: "", attach: [] }, spend: await core.usage.spend(scope.user), talk: { loop, message } });
      if (!("run" in prepared)) {
        const said = "content" in prepared ? prepared.content.map((part) => (part.type === "text" ? part.text : "")).join("") : prepared.blocked.reason;
        sink.error({ code: "failed", detail: said });
        return;
      }
      const hit = prepared.day.reached(prepared.agent)[0];
      if (hit !== undefined) {
        prepared.trace.event(prepared.agent, undefined, { kind: "limit", hit });
        sink.error({ code: "limit", limit: hit });
        return;
      }
      const lead = prepared.agent;
      thread.tell = (text) => prepared.tell?.(text) ?? false;
      // A message that comes before its agent is at work waits for it to start, then goes into its work.
      prepared.trace.watch((record) => {
        if (record.event.kind === "agent_started" && record.agent.id === lead.id) made();
      });
      // Its answer and its thinking reach the sink as they are written; a stretch of thinking is headed again after a piece of answer came between.
      let thinking: { call: number } | undefined;
      prepared.trace.watchText((who, _call, text) => {
        if (who.id !== lead.id) return;
        thinking = undefined;
        sink.content(text);
      });
      prepared.trace.watchThinking((who, call, text) => {
        if (who.id !== lead.id || sink.thinking === undefined) return;
        const first = thinking?.call !== call;
        thinking = { call };
        sink.thinking({ agent: lead, text, first });
      });
      const end = await prepared.run(signal ?? new AbortController().signal, { text: () => undefined, spent: () => undefined, wrote: () => undefined });
      told(sink, lead, end.outcome, end.usage);
    } finally {
      held.release();
    }
  }

  /** Waits for every run going on to end. */
  async settled(): Promise<void> {
    while (this.#running.size > 0) await Promise.allSettled([...this.#running]);
  }
}

/** How a talk's run ended, as its sink is told. */
function told(sink: ReplySink, lead: AgentRef, outcome: AgentOutcome, usage: Usage): void {
  if (outcome.status === "done" || outcome.status === "asked") sink.finish(usage);
  else if (outcome.status === "stopped") sink.error({ code: "stopped", agent: lead.definition });
  else if (outcome.status === "limit") sink.error({ code: "limit", ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}), agent: lead.definition });
  else sink.error({ code: outcome.failure === "model" ? "provider" : "failed", ...(outcome.error !== undefined ? { detail: outcome.error } : {}), agent: lead.definition });
}
