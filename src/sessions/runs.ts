// Every agent's run, a session of its own (§11, §13.4, §13.5, task 4.90): sub-agents, jobs,
// talks, and standing stretches keep their metadata in Pi Durable's `rph.session` document and
// their work directly in their Pi conversations (`pi.assistant`, `pi.tool-result`, `pi.compaction`,
// `rph.intent`, `rph.closed`) — zero `.jsonl` files written.
import type { ConversationId } from "@earendil-works/pi-durable";
import type { AgentRef, Log, RunScope, SessionParent, TraceEvent } from "../contract";
import type { PiSessionStore } from "../durable/session-record";
import type { Seat } from "../durable/seat";
import type { AgentRecord, ParentCall, RunTrace } from "../loop/trace";
import { sessionScope } from "./book";
import type { CompactFacts } from "./compact";
import type { RecordedAnswer } from "./file";

export interface RunSessionsDeps {
  store: PiSessionStore;
  /** The run's own scope: its user, chat, session and turn. */
  scope: RunScope;
  /** The run's id: what a run with no turn (a job the owner started) keys its sessions' work by. */
  run: string;
  log: Log;
  /** Where each write still under way is handed: the run's end waits for it. */
  tell(written: Promise<unknown>): void;
  /** Optional current seat + conversation lookup so entries write directly onto the agent's Pi conversation. */
  seat?(): Seat | undefined;
  conversationOf?(agentId: string): ConversationId | undefined;
}

interface Opened {
  scope: RunScope;
  /** The root session its records belong to: a standing session's own; a helper's, its starter's; else the run's. */
  root: string;
  /** A talk's thread, or a standing session: its run's end leaves it open. */
  open?: true;
  /** Serialized promise chain for writes to this agent's session record. */
  chain: Promise<void>;
  conversationId?: ConversationId;
  /** Call counter for tagging `rph.intent` entries cleanly. */
  call: number;
}

type Began = Extract<TraceEvent, { kind: "stretch_began" }>["stretch"];

/** The sessions of one run's agents (a turn's sub-agents; a job's agent and its sub-agents), kept in Pi Durable. */
export class RunSessions {
  readonly #d: RunSessionsDeps;
  readonly #sessions = new Map<string, string>();
  readonly #conversations = new Map<string, ConversationId>();
  readonly #asked = new Map<string, { kind: "agent" | "job" | "talk" | "standing"; parent: SessionParent; stretch?: Began; laidAt?: number }>();
  readonly #opened = new Map<string, Opened>();
  readonly #turn: string;

  constructor(deps: RunSessionsDeps) {
    this.#d = deps;
    this.#turn = deps.scope.turn ?? deps.run;
  }

  /** Follows the run's trace to record agent session metadata and `rph.intent` entries in Pi Durable. */
  follow(trace: RunTrace): void {
    trace.watch((record) => this.#take(record));
  }

  /** Registers an agent's run as a session of its own (`agent`, `job`, `talk`, or `standing`). */
  open(agent: AgentRef, kind: "agent" | "job" | "talk" | "standing", by: ParentCall | undefined, laidAt?: number): void {
    const session = by === undefined ? undefined : this.#sessions.get(by.agent);
    const turn = this.#d.scope.turn;
    const parent: SessionParent = by === undefined ? { owner: true } : { agent: by.agent, call: by.call, ...(session !== undefined ? { session } : {}), ...(turn !== undefined ? { turn } : {}) };
    const asked = this.#asked.get(agent.id);
    this.#asked.set(agent.id, { kind, parent, ...(asked?.stretch !== undefined ? { stretch: asked.stretch } : {}), ...(laidAt !== undefined ? { laidAt } : {}) });
  }

  /** Associates a Pi conversation id with an agent handle once its loop is created. */
  attach(agentId: string, conversationId: ConversationId): void {
    this.#conversations.set(agentId, conversationId);
    const opened = this.#opened.get(agentId);
    if (opened !== undefined) opened.conversationId = conversationId;
  }

  /** The characters to a token a session's start was laid at (`SessionHeader.laidAt`). */
  laidAt(session: string, standing: boolean): Promise<number | undefined> {
    const own = sessionScope(this.#d.scope, session);
    return this.#d.store.laidAt(own, standing ? own.session : this.#d.scope.session);
  }

  #take(record: AgentRecord): void {
    const { event, agent } = record;
    if (event.kind === "stretch_began") {
      const asked = this.#asked.get(agent.id);
      this.#asked.set(agent.id, {
        kind: "standing",
        parent: asked?.parent ?? (record.parent !== undefined ? { agent: record.parent.agent, call: record.parent.call } : { owner: true }),
        stretch: event.stretch,
      });
      return;
    }
    if (event.kind === "agent_started") {
      this.#sessions.set(agent.id, event.session);
      this.#begin(agent, event.session);
      return;
    }
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return;
    if (event.kind === "call_started") {
      opened.call = event.call;
      return;
    }
    if (event.kind === "intent") {
      const seat = this.#d.seat?.();
      const conv = opened.conversationId ?? this.#conversations.get(agent.id) ?? this.#d.conversationOf?.(agent.id);
      if (seat !== undefined && conv !== undefined) {
        const call = opened.call > 0 ? opened.call : undefined;
        this.#queue(opened, () => this.#d.store.recordIntent(seat, conv, this.#turn, event.text, this.#d.run, call).then(() => undefined));
      }
    }
  }

  #begin(agent: AgentRef, session: string): void {
    const asked = this.#asked.get(agent.id);
    if (asked === undefined || this.#opened.has(agent.id)) return;
    const own = sessionScope(this.#d.scope, session);
    const began = asked.stretch;
    const conv = this.#conversations.get(agent.id) ?? this.#d.conversationOf?.(agent.id);
    const seat = this.#d.seat?.();
    if (began !== undefined) {
      const opened: Opened = { scope: own, root: own.session, open: true, chain: Promise.resolve(), ...(conv !== undefined ? { conversationId: conv } : {}), call: 0 };
      this.#opened.set(agent.id, opened);
      this.#queue(opened, () =>
        this.#d.store.beginAgentSession(
          own,
          own.session,
          { kind: "standing", parent: asked.parent, agent: agent.definition, key: began.key, ...(asked.laidAt !== undefined ? { laidAt: asked.laidAt } : {}) },
          began.turn,
          opened.conversationId ?? this.#conversations.get(agent.id) ?? this.#d.conversationOf?.(agent.id),
          seat,
        ),
      );
      return;
    }
    const starter = "agent" in asked.parent ? this.#opened.get(asked.parent.agent) : undefined;
    const root = starter?.root ?? this.#d.scope.session;
    const opened: Opened = { scope: own, root, ...(asked.kind === "talk" ? { open: true as const } : {}), chain: Promise.resolve(), ...(conv !== undefined ? { conversationId: conv } : {}), call: 0 };
    this.#opened.set(agent.id, opened);
    this.#queue(opened, () =>
      this.#d.store.beginAgentSession(
        own,
        root,
        {
          kind: asked.kind,
          parent: asked.parent,
          agent: agent.definition,
          handle: agent.id,
          ranIn: { session: this.#d.scope.session, ...(this.#d.scope.turn !== undefined ? { turn: this.#d.scope.turn } : {}) },
          ...(asked.laidAt !== undefined ? { laidAt: asked.laidAt } : {}),
        },
        this.#turn,
        opened.conversationId ?? this.#conversations.get(agent.id) ?? this.#d.conversationOf?.(agent.id),
        seat,
      ),
    );
  }

  /** The root session `agent` belongs to (`Opened.root`). */
  rootOf(agent: string): string | undefined {
    return this.#opened.get(agent)?.root;
  }

  /** Recorded answer metadata (`file`, `notKept`) for a call id in an agent's Pi conversation (for rescue). */
  async result(agent: AgentRef, callId: string): Promise<RecordedAnswer | undefined> {
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return undefined;
    await opened.chain;
    const seat = this.#d.seat?.();
    const conv = opened.conversationId ?? this.#conversations.get(agent.id) ?? this.#d.conversationOf?.(agent.id);
    return this.#d.store.recordedResult(opened.scope, callId, {
      root: opened.root,
      ...(seat !== undefined ? { seat } : {}),
      ...(conv !== undefined ? { conversationId: conv } : {}),
    });
  }

  /** Records a run compaction's facts (`4.86` Commit 8) onto the agent's Pi session record. */
  compacted(agent: AgentRef, summary: string, facts: CompactFacts): void {
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return;
    const seat = this.#d.seat?.();
    if (seat === undefined) return;
    const conv = opened.conversationId ?? this.#conversations.get(agent.id) ?? this.#d.conversationOf?.(agent.id);
    this.#queue(opened, () =>
      this.#d.store.recordRunCompaction(
        seat,
        opened.scope,
        this.#turn,
        {
          ...(facts.id !== undefined ? { id: facts.id } : {}),
          summary,
          reason: facts.reason,
          before: facts.before,
          after: facts.after,
          ...(conv !== undefined ? { conversationId: conv as number } : {}),
          ...(facts.entryId !== undefined ? { entryId: facts.entryId } : {}),
        },
        opened.root,
      ),
    );
  }

  #queue(opened: Opened, work: () => Promise<void>): void {
    const next = opened.chain
      .then(work)
      .catch((error: unknown) => {
        this.#d.log.error("An agent's session record could not be updated.", { session: opened.scope.session, error: error instanceof Error ? error.message : String(error) });
      });
    opened.chain = next;
    this.#d.tell(next);
  }

  /** One agent ended before its run did: closes its Pi session record now. */
  end(agent: AgentRef): void {
    this.#conversations.delete(agent.id);
    const opened = this.#opened.get(agent.id);
    if (opened === undefined) return;
    this.#opened.delete(agent.id);
    this.#d.tell(this.#closed(opened));
  }

  /** The run ended: closes every remaining non-talk, non-standing agent session. */
  async close(): Promise<void> {
    const opened = [...this.#opened.values()];
    this.#opened.clear();
    this.#conversations.clear();
    await Promise.allSettled(opened.map((one) => this.#closed(one)));
  }

  async #closed(one: Opened): Promise<void> {
    await one.chain;
    if (one.open === true) return;
    const seat = this.#d.seat?.();
    await this.#d.store.closeAgentSession(one.scope, one.root, this.#turn, one.conversationId, seat).catch((error: unknown) => {
      this.#d.log.error("An agent's session record could not be closed.", { session: one.scope.session, error: error instanceof Error ? error.message : String(error) });
    });
  }
}
