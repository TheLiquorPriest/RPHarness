// Every agent's run, a session of its own (§11, §13.4, §13.5): a sub-agent's and a job's agent's
// work is kept in a file in its own session's folder, as a lead's is kept in its scene's. Its first
// line says what it is (`agent`, `job`) and what started it (the session, turn, agent and call, or
// the owner); then, as the work goes, what the agent wrote in each call, its calls and what came
// back, never its thinking (`entryOf`, the one way a record becomes an entry, the lead's too).
// `agent_message` writes on in the same file. The run's end closes each of its sessions, whatever
// the end, so a job a restart cut off leaves every entry written before it. A standing session's
// stretch (release 1.2.2) writes into its session's own file, which no run's end closes: a `stretch`
// entry under the last line of the stretch it goes on from, then its work under it.
import type { AgentRef, Log, RunScope, SessionParent, TraceEvent } from "../contract";
import type { AgentRecord, ParentCall, RunTrace } from "../loop/trace";
import { type HeldFile, type NewEntry, type SessionBook, sessionScope } from "./book";
import type { CompactFacts } from "./compact";
import { type RecordedAnswer, recordedOf } from "./file";

/** What a record of an agent's work is in its session's file: its intent record, what it wrote in a call, a call, what came back; nothing for any other record. */
export function entryOf(event: TraceEvent, turn: string, parent: string | null): NewEntry | undefined {
  switch (event.kind) {
    case "intent":
      return { type: "intent", parent, turn, text: event.text };
    case "call_ended":
      return { type: "message", parent, turn, call: event.call, text: event.text, stop: event.stop, ...(event.error !== undefined ? { error: event.error } : {}), ...(event.cutToFit === true ? { cutToFit: true as const } : {}) };
    case "tool_started":
      return { type: "call", parent, turn, callId: event.callId, tool: event.tool, args: event.args, ...(event.via !== undefined ? { via: event.via } : {}) };
    case "tool_ended": {
      const { result } = event;
      const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      return {
        type: "result",
        parent,
        turn,
        callId: event.callId,
        tool: event.tool,
        text,
        ...(result.reports !== undefined && result.reports.length > 0 ? { reports: result.reports } : {}),
        ...(result.error === true ? { error: true as const } : {}),
        ...(result.kept !== undefined ? { file: result.kept } : {}),
        ...(result.notKept === true ? { notKept: true as const } : {}),
      };
    }
    default:
      return undefined;
  }
}

export interface RunSessionsDeps {
  book: SessionBook;
  /** The run's own scope: its user, chat, session and turn. */
  scope: RunScope;
  /** The run's id: what a run with no turn (a job the owner started) keys its sessions' work by. */
  run: string;
  log: Log;
  /** Where each write still under way is handed: the run's end waits for it. */
  tell(written: Promise<unknown>): void;
}

/** One agent's run that is a session of its own: its file, held while the run goes on. */
interface Opened {
  scope: RunScope;
  /** The root session its lines are kept under: a standing session's own; a helper's, its starter's, however deep; else the run's. */
  root: string;
  held: Promise<HeldFile>;
  /** A talk's thread, or a standing session: its run's end leaves it open. */
  open?: true;
  /** A standing session's stretch: the stretch, and its last entry so far, which its next hangs under. */
  stretch?: { id: string; turn: string; last: string | null };
}

/** What a standing session's stretch is, as its `stretch_began` record says it. */
type Began = Extract<TraceEvent, { kind: "stretch_began" }>["stretch"];

/** The sessions of one run's agents (a turn's sub-agents; a job's agent and its sub-agents). */
export class RunSessions {
  readonly #d: RunSessionsDeps;
  /** Each agent's session, by its id, as its start record names it: what a sub-agent's file names as the session it was started from. */
  readonly #sessions = new Map<string, string>();
  /** The runs that are sessions of their own, by agent id: what they are, until each begins. */
  readonly #asked = new Map<string, { kind: "agent" | "job" | "talk" | "standing"; parent: SessionParent; stretch?: Began; laidAt?: number }>();
  readonly #opened = new Map<string, Opened>();
  /** The turn their work is kept under: the run's turn, or the run itself where it has none. */
  readonly #turn: string;

  constructor(deps: RunSessionsDeps) {
    this.#d = deps;
    this.#turn = deps.scope.turn ?? deps.run;
  }

  /** Writes every record of the run's agents that are sessions of their own into their files. */
  follow(trace: RunTrace): void {
    trace.watch((record) => this.#take(record));
  }

  /**
   * An agent's run is a session of its own: a sub-agent (`agent`), a job's first agent (`job`), or
   * the agent the user talks with (`talk`), whose thread stays open past its run, each message a turn
   * of it. `by` is the call that started it, none for a job the owner started or a talk. Its file
   * begins when its work does, its opening naming `laidAt` where its start laid a size
   * (`SessionHeader.laidAt`).
   */
  open(agent: AgentRef, kind: "agent" | "job" | "talk" | "standing", by: ParentCall | undefined, laidAt?: number): void {
    const session = by === undefined ? undefined : this.#sessions.get(by.agent);
    const turn = this.#d.scope.turn;
    const parent: SessionParent = by === undefined ? { owner: true } : { agent: by.agent, call: by.call, ...(session !== undefined ? { session } : {}), ...(turn !== undefined ? { turn } : {}) };
    const asked = this.#asked.get(agent.id);
    this.#asked.set(agent.id, { kind, parent, ...(asked?.stretch !== undefined ? { stretch: asked.stretch } : {}), ...(laidAt !== undefined ? { laidAt } : {}) });
  }

  /**
   * The characters to a token a session's start was laid at, as its opening names it
   * (`SessionHeader.laidAt`): what it is laid at again as it goes on. Undefined where it names none,
   * there is no such session yet, or its lines cannot be read (its database cannot be opened): this
   * keeps a provider's cache warm, and never fails a run. `standing`: it is a standing session, a
   * root of its own.
   */
  async laidAt(session: string, standing: boolean): Promise<number | undefined> {
    const own = sessionScope(this.#d.scope, session);
    let held: HeldFile;
    try {
      held = await (standing ? this.#d.book.hold(own) : this.#d.book.hold(own, this.#d.scope.session));
    } catch {
      return undefined;
    }
    try {
      return held.file.header?.laidAt;
    } finally {
      held.release();
    }
  }

  #take(record: AgentRecord): void {
    const { event, agent } = record;
    if (event.kind === "stretch_began") {
      // A standing session's stretch is a session of its own whatever opened it: its file is its session's.
      const asked = this.#asked.get(agent.id);
      this.#asked.set(agent.id, { kind: "standing", parent: asked?.parent ?? (record.parent !== undefined ? { agent: record.parent.agent, call: record.parent.call } : { owner: true }), stretch: event.stretch });
      return;
    }
    if (event.kind === "agent_started") {
      this.#sessions.set(agent.id, event.session);
      this.#begin(agent, event.session);
      return;
    }
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return;
    this.#on(opened, (file) => {
      const stretch = opened.stretch;
      const entry = entryOf(event, stretch?.turn ?? this.#turn, stretch !== undefined ? stretch.last : (file.log.tip(this.#turn) ?? null));
      if (entry === undefined) return;
      const added = file.add(entry);
      if (stretch !== undefined) stretch.last = added.id;
    });
  }

  /** Its file, begun at its first start, and its work as a turn of it; a later start (`agent_message`) writes on under the same. */
  #begin(agent: AgentRef, session: string): void {
    const asked = this.#asked.get(agent.id);
    if (asked === undefined || this.#opened.has(agent.id)) return;
    const own = sessionScope(this.#d.scope, session);
    const began = asked.stretch;
    if (began !== undefined) {
      // A standing session is a root of its own: its lines are kept in its own database.
      const opened: Opened = { scope: own, root: own.session, held: this.#d.book.hold(own), open: true, stretch: { id: began.id, turn: began.turn, last: null } };
      this.#opened.set(agent.id, opened);
      this.#on(opened, (file) => {
        file.begin({ kind: "standing", parent: asked.parent, agent: agent.definition, key: began.key, ...(asked.laidAt !== undefined ? { laidAt: asked.laidAt } : {}) });
        const base = began.base === undefined ? null : (file.log.stretchTip(began.base) ?? null);
        const added = file.add({ type: "stretch", parent: base, turn: began.turn, stretch: began.id, key: began.key, ...(began.base !== undefined ? { base: began.base } : {}), ...(began.replayed !== undefined && began.replayed.length > 0 ? { replayed: began.replayed } : {}), cause: began.cause });
        opened.stretch!.last = added.id;
      });
      return;
    }
    // Its lines are kept with its starter's root session, where a database keeps them: a helper is its starter's, so a standing session's helper is that session's; else the run's, the turn's session or a job's own.
    const starter = "agent" in asked.parent ? this.#opened.get(asked.parent.agent) : undefined;
    const root = starter?.root ?? this.#d.scope.session;
    const opened: Opened = { scope: own, root, held: this.#d.book.hold(own, root), ...(asked.kind === "talk" ? { open: true as const } : {}) };
    this.#opened.set(agent.id, opened);
    this.#on(opened, (file) => {
      file.begin({ kind: asked.kind, parent: asked.parent, agent: agent.definition, handle: agent.id, ranIn: { session: this.#d.scope.session, ...(this.#d.scope.turn !== undefined ? { turn: this.#d.scope.turn } : {}) }, ...(asked.laidAt !== undefined ? { laidAt: asked.laidAt } : {}) });
      if (file.log.turn(this.#turn) === undefined) file.add({ type: "turn", parent: file.log.leaf, turn: this.#turn, kind: "new", lead: agent.definition });
    });
  }

  /** The session `agent` belongs to, by the chain a helper's session follows (`Opened.root`): a standing session's agent, its own; a helper, its starter's; undefined for the run's own lead, which is the run's. */
  rootOf(agent: string): string | undefined {
    return this.#opened.get(agent)?.root;
  }

  /**
   * What an agent's session file keeps of a call's answer (`ResultEntry`), its earlier runs' with
   * this one's: the file that holds it whole, where one does, or that it was cut and its whole kept
   * nowhere. Undefined for an agent that is no session of its own here, or a call its file keeps
   * nothing of.
   */
  async result(agent: AgentRef, callId: string): Promise<RecordedAnswer | undefined> {
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return undefined;
    const entry = (await opened.held).file.log.result(callId);
    return entry === undefined ? undefined : recordedOf(entry);
  }

  /** A summary of such an agent's own older calls (§11), kept in its file as its run's compaction; it stands for those entries, which the file keeps. */
  compacted(agent: AgentRef, summary: string, facts: CompactFacts): void {
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return;
    this.#on(opened, (file) => {
      const begun = file.log.turn(this.#turn);
      if (begun !== undefined) file.add({ type: "compacted", parent: file.log.tip(this.#turn) ?? begun.id, turn: this.#turn, summary, kept: begun.id, of: "run", ...facts });
    });
  }

  /** Works on an opened file, in the order asked (each waits on the one hold); a failure is logged, and the run goes on. */
  #on(opened: Opened, work: (file: HeldFile["file"]) => void): void {
    const done = opened.held.then(({ file }) => work(file));
    this.#d.tell(done.catch((error: unknown) => this.#d.log.error("An agent's session file could not be written.", { session: opened.scope.session, error: error instanceof Error ? error.message : String(error) })));
  }

  /** One agent ended before its run did (a sub-agent at the turn's reply, §13.4): its session is closed now, and let go once written. */
  end(agent: AgentRef): void {
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return;
    this.#opened.delete(agent.id);
    this.#d.tell(this.#closed(opened).catch((error: unknown) => this.#d.log.error("An agent's session file could not be written.", { session: opened.scope.session, error: error instanceof Error ? error.message : String(error) })));
  }

  /** The run ended: each of its sessions is closed as the work of its turn (a talk's thread stays open), and let go once written. */
  async close(): Promise<void> {
    const opened = [...this.#opened.values()];
    this.#opened.clear();
    await Promise.allSettled(opened.map((one) => this.#closed(one)));
  }

  /** Closes one session as the work of its turn, and lets it go once written; a talk's thread is only let go. */
  async #closed(one: Opened): Promise<void> {
    const { file, release } = await one.held;
    try {
      if (one.open !== true && file.log.entries.every((entry) => entry.type !== "closed")) file.add({ type: "closed", parent: file.log.tip(this.#turn) ?? file.log.leaf, turn: this.#turn });
      await file.settled();
    } finally {
      release();
    }
  }
}
