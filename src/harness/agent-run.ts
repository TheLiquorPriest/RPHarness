// One way to make an agent's run (§13.2 l.1434: sub-agents, jobs and transcripts on pi's loop,
// once): a turn and a job each make their agents' gates and keep their requests here, so a fix to
// one is a fix to both. Every write of a run is handed to the run (`tell`), so a run's end waits for
// its request files and transcripts as a turn's does. Every agent of a run made here writes its
// transcript (`transcripts.ts`), and each sub-agent and job's agent its own session's file
// (`sessions/runs.ts`), closed at the run's end (`close`).
import type { ConversationId } from "@earendil-works/pi-durable";
import type { AgentRef, Environment, Places, RunAs, RunScope } from "../contract";
import type { PiSessionStore } from "../durable/session-record";
import type { Seat } from "../durable/seat";
import type { Guidance, RuleRun } from "../files/api";
import type { ParentCall, RunTrace } from "../loop/trace";
import type { GateCall, KeepRequest, LoopToolResult, ToolGate } from "../loop/types";
import type { HeldTool } from "../tools/registry";
import type { SharedWindows } from "../windows/api";
import type { Words } from "../tools/kit";
import { FailingWrites } from "./failing";
import { doorOf, type GateOwn } from "./door";
import { TurnGate } from "./gate";
import { type PointedFile, pointerForm, refusedForm, refusedPath, requestPath, sentMessages } from "./requests";
import type { Settings } from "./settings";
import { Transcripts } from "./transcripts";
import { RunSessions } from "../sessions/runs";
import type { CompactFacts } from "../sessions/compact";
import type { RecordedAnswer } from "../sessions/file";
import type { Hooks } from "../external/hooks";

export interface AgentRunDeps {
  env: Environment;
  scope: RunScope;
  trace: RunTrace;
  places: Places;
  /** The guidance of the run: where each of RPH's own tools' descriptions comes from. */
  guidance: Pick<Guidance, "tool">;
  /** The run's settings: which requests are kept (`trace.requests`), whether a refused one is kept whole (`trace.keepRefused`), the bound on one call (`results.clipChars`), the door (`results.doorTokens`, `results.door.<tool>`, `results.doorOutlineLines`, `results.doorOutlineLineChars`), the tokens a picture counts as (`tokens.pictureTokens`), and the reader (`tools.reader`). */
  settings(): Pick<Settings, "requests" | "keepRefused" | "clipChars" | "doorTokens" | "doors" | "doorOutlineLines" | "doorOutlineLineChars" | "reader" | "tokens">;
  rules(): RuleRun;
  words: Words;
  /** Every tool an agent of the run may reach, so a tool found by `tool_use` is gated by its own tier and lane. */
  tools(): readonly HeldTool[];
  /** Where each write still under way is handed: the run's end waits for it. */
  tell(written: Promise<unknown>): void;
  /** The files of the turn's folder a kept request may point into, as they are written (the views, `briefing.md`); none: every message is kept as its text. */
  sources?(): Promise<readonly PointedFile[]>;
  /** Told of each call that ran, as its gate takes it after the tool: a job's record of its writes. */
  ran?(call: GateCall, result: LoopToolResult, tool: HeldTool | undefined): void;
  /** The Pi session store, where each sub-agent's and job's agent's run is kept as a session of its own (§13.4); none keeps none. */
  sessions?: PiSessionStore;
  /** Current seat and conversation lookup for recording entries on agent conversations. */
  seat?(): Seat | undefined;
  conversationOf?(agentId: string): ConversationId | undefined;
  /** His hooks, which run before and after each tool of the run's agents; none runs none. */
  hooks?: Hooks;
  /** The run's shared windows, which a reading tool's answer may go into (`into`); none: there are none here. */
  shared?(): SharedWindows | undefined;
  /** What an agent's session keeps of a call's answer, for an agent whose session is not one of the run's own (the turn's lead's, in the turn's file); none: only those. */
  recorded?(agent: AgentRef, callId: string): Promise<RecordedAnswer | undefined>;
  /** Resolves a tool's declared `right` (`permissions.yml` key) for `agent` in its scenario (`4.01-definitions.md`, section 5): returns its state string when open, or `undefined` when closed. */
  resolveRight?(agent: AgentRef, tool: HeldTool): Promise<string | undefined>;
  runAs?(agent: AgentRef): RunAs | undefined;
}

/** What every agent of one run is made with: its gate, its kept requests, its transcript, its session. */
export class AgentRuns {
  readonly #d: AgentRunDeps;
  /** Calls of a write tool that ran without failing, by any agent of the run: the loop's count of the same call starts again after one. */
  #writes = 0;
  /** The sessions of the run's agents that are sessions of their own. */
  readonly #sessions: RunSessions | undefined;
  /** The places the run's gates save at that fail now, each said once while it lasts. */
  readonly #failing: FailingWrites;

  constructor(deps: AgentRunDeps) {
    this.#d = deps;
    this.#failing = new FailingWrites(deps.env.log);
    const { env, scope, places } = deps;
    new Transcripts({ files: env.files, scope, folder: places.turn ?? places.session, log: env.log, tell: (written) => deps.tell(written) }).follow(deps.trace);
    if (deps.sessions !== undefined) {
      this.#sessions = new RunSessions({
        store: deps.sessions,
        scope,
        run: deps.trace.run,
        log: env.log,
        tell: (written) => deps.tell(written),
        ...(deps.seat !== undefined ? { seat: deps.seat } : {}),
        ...(deps.conversationOf !== undefined ? { conversationOf: deps.conversationOf } : {}),
      });
      this.#sessions.follow(deps.trace);
    }
  }

  /** An agent's run is a session of its own: a sub-agent's (`agent`), a job's first agent (`job`), the agent the user talks with (`talk`), or a standing session's stretch (`standing`, whose record lives on its own root); `by` the call that started it, none for a job the owner started or a talk. */
  session(agent: AgentRef, kind: "agent" | "job" | "talk" | "standing", by: ParentCall | undefined, laidAt?: number, conversation?: ConversationId): void {
    if (conversation !== undefined) this.#sessions?.attach(agent.id, conversation);
    this.#sessions?.open(agent, kind, by, laidAt);
  }

  /** Associates a Pi conversation id with an agent handle once its loop is created. */
  attach(agentId: string, conversationId: ConversationId): void {
    this.#sessions?.attach(agentId, conversationId);
  }

  /** The characters to a token a session's start was laid at, as its opening names it (`RunSessions.laidAt`). */
  laidAt(session: string, standing: boolean): Promise<number | undefined> {
    return this.#sessions?.laidAt(session, standing) ?? Promise.resolve(undefined);
  }

  /** A summary of such an agent's own older calls (§11), kept in its session's file. */
  compacted(agent: AgentRef, summary: string, facts: CompactFacts): void {
    this.#sessions?.compacted(agent, summary, facts);
  }

  /** The session one of the run's agents belongs to (`RunSessions.rootOf`); undefined for the run's own lead, and where the run keeps no sessions. */
  rootOf(agent: AgentRef): string | undefined {
    return this.#sessions?.rootOf(agent.id);
  }

  /** One agent ended before the run did (a sub-agent at the turn's reply): its session is closed and written now. */
  end(agent: AgentRef): void {
    this.#sessions?.end(agent);
  }

  /** The run ended, whatever the end: each of its agents' sessions is closed and written. */
  async close(): Promise<void> {
    await this.#sessions?.close();
  }

  /**
   * The gate around each tool call of an agent (§13.3), which counts the run's writes. `own`: the
   * characters to a token the agent's connection is counted at, the tools it holds or reaches, and
   * the arguments its own schema of each takes, which the door and its lines go by (`ownOf`).
   */
  gate(agent: AgentRef, parent: ParentCall | undefined, own: GateOwn, options?: { doorFloor?: number }): ToolGate {
    const d = this.#d;
    const { env } = d;
    const tools = new Map(d.tools().map((tool) => [tool.name, tool]));
    const settings = d.settings();
    const clip = settings.clipChars;
    const shared = d.shared?.();
    const floor = options?.doorFloor !== undefined && options.doorFloor > 0 ? options.doorFloor : undefined;
    const gate = new TurnGate({
      scope: d.scope,
      agent,
      ...(parent !== undefined ? { parent } : {}),
      trace: d.trace,
      clock: env.clock,
      files: env.files,
      log: env.log,
      failing: this.#failing,
      ...(env.approvals !== undefined ? { approvals: env.approvals } : {}),
      ...(env.switches !== undefined ? { switches: env.switches } : {}),
      places: d.places,
      rules: d.rules(),
      words: d.words,
      tools,
      ...(clip !== undefined ? { clipChars: clip } : {}),
      ...(d.hooks !== undefined ? { hooks: d.hooks } : {}),
      // A tool's own door where one is set or shipped (none: laid whole), else the door for every tool (raised to `doorFloor` when set).
      door: {
        tokens: (tool) => {
          const base = doorOf(settings, tool);
          if (floor === undefined || base === undefined) return base;
          const explicit = Object.hasOwn(settings.doors, tool) ? settings.doors[tool] : undefined;
          if (explicit !== undefined && Object.hasOwn(explicit, "tokens")) return base;
          return Math.max(base, floor);
        },
        every: floor !== undefined && settings.doorTokens !== null && settings.doorTokens !== undefined ? Math.max(settings.doorTokens, floor) : settings.doorTokens,
        outlineLines: settings.doorOutlineLines ?? null,
        outlineLineChars: settings.doorOutlineLineChars ?? null,
      },
      ratio: () => own.ratio(),
      pictureTokens: settings.tokens.pictureTokens,
      reaches: (tool: string) => own.reaches(tool),
      takes: (tool: string, argument: string) => own.takes(tool, argument),
      // A question has a reader to answer it where one is set and this agent is not that reader.
      reader: settings.reader !== null && settings.reader !== undefined && settings.reader !== agent.definition,
      // Where its session keeps each answer whole: its own session's file, else the turn's.
      recorded: async (callId: string) => (await this.#sessions?.result(agent, callId)) ?? (await d.recorded?.(agent, callId)),
      ...(shared !== undefined ? { shared } : {}),
      ...(d.resolveRight !== undefined ? { resolveRight: (tool: HeldTool) => d.resolveRight!(agent, tool) } : {}),
      hostTools: env.tools,
      ...(d.runAs !== undefined ? { runAs: () => d.runAs!(agent) } : {}),
    });
    const ran = d.ran;
    return {
      before: (call, signal) => gate.before(call, signal),
      after: (call, result, signal, added, room) => {
        const tool = tools.get(call.tool);
        if (tool?.tier === "write" && result.error !== true) this.#writes += 1;
        ran?.(call, result, tool);
        return gate.after(call, result, signal, added, room);
      },
      bound: (call, answer, added, room) => gate.bound(call, answer, added, room),
      door: (call, text, size, scale) => gate.door(call, text, size, scale),
      rescued: (items) => gate.rescued(items),
      attached: (name, text, atHand, ratio) => gate.attached(name, text, atHand, ratio),
      permissionOf: (call) => gate.permissionOf(call),
      writes: () => this.#writes,
      writing: (tool) => tools.get(tool)?.tier === "write",
    };
  }

  /**
   * Keeps what an agent's calls are sent, as `trace.requests` names them, in the turn's folder beside
   * the transcripts, in the pointer form (`requests.ts`), with each declared tool and the file its
   * description came from; none for a run with no turn. A lead's call before a compaction is kept as
   * `save`, apart from its run's own calls. A request its provider refused is kept whole, apart from
   * them, where `trace.keepRefused` asks it, whatever `trace.requests` says.
   */
  keep(agent: AgentRef, kind: "call" | "save" = "call"): KeepRequest | undefined {
    const d = this.#d;
    const { requests: which, keepRefused } = d.settings();
    const turn = d.places.turn;
    if ((which === "none" && !keepRefused) || turn === undefined) return undefined;
    const { env } = d;
    /** Writes a kept file, the harness waiting for the write as it closes; what could not be written is logged. */
    const write = (call: number, path: string, text: () => Promise<string> | string): void => {
      const kept = (async () => env.files.write(d.scope, path, { op: "write", text: await text() }, "harness"))();
      d.tell(
        kept.then(
          (done) => {
            if (done.status !== "written") env.log.warn("What a model call was sent could not be kept.", { agent: agent.id, call, path, status: done.status });
          },
          (error: unknown) => env.log.warn("What a model call was sent could not be kept.", { agent: agent.id, call, path, error: error instanceof Error ? error.message : String(error) }),
        ),
      );
    };
    return (call, messages, opening, declared, refused) => {
      if (refused !== undefined) {
        if (!keepRefused) return undefined;
        const path = refusedPath(turn, agent, call, kind);
        write(call, path, () => refusedForm(messages, refused));
        return path;
      }
      if (which === "none" || (which === "first" && call !== 1)) return undefined;
      const path = requestPath(turn, agent, call, kind);
      const sent = sentMessages(messages, opening);
      write(call, path, async () => {
        const own = new Set(d.tools().flatMap((tool) => (tool.from === "rph" ? [tool.name] : [])));
        const [sources, tools] = await Promise.all([d.sources?.() ?? [], Promise.all(declared.map(async (name) => ({ name, ...(own.has(name) ? await describedBy(d.guidance, name) : {}) })))]);
        return pointerForm(sent, sources, tools);
      });
      return path;
    };
  }
}

/** The file one of RPH's own tools is described by, where it has one. */
async function describedBy(guidance: Pick<Guidance, "tool">, name: string): Promise<{ file?: string }> {
  const file = (await guidance.tool(name))?.source.path;
  return file === undefined ? {} : { file };
}
