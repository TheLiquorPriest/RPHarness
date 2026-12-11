// RPH's own tools for sub-agents (§10.5, §13.3, §13.4): `delegate` starts an agent on a brief with
// what it is given, for the purpose it names, or with `preview` says what a start would hand over and
// starts nobody; `task` starts several pieces of work at once, each an instance of a profile or a
// fork of the caller, and answers once they have all ended (series 1.2's plan, its section 7.3);
// `ask_author` ends a sub-agent's work with its question for the agent that set it going (in a
// standing session's stretch, it says the question to whoever woke it, and waits);
// `agent_message` goes on with one where it stopped; `agent_drop` drops what one wrote, which the
// host staged under the turn; `say` speaks to a standing session or into a shared window, and
// `listen` takes what was said back (`say.ts`, `listen.ts`). Each is described by its file in
// `.tools/`; what they do is the turn's team's (`TeamWork`).
import type { AgentRef, JsonValue, ToolCtx } from "../contract";
import type { LoopToolResult } from "../loop/types";
import { argumentsOf, fieldsOf, type OwnTool, text, type ToolText, touchedBy } from "../tools/kit";

/** The names of these tools, whose files the harness reads with its other tools' (`.tools/<name>.md`). */
export const AGENT_TOOLS = ["delegate", "task", "ask_author", "agent_message", "agent_drop", "say", "listen"] as const;

/**
 * A `delegate` call: which definition, the brief, what it is given by name, the purpose it is
 * started for and the names of its definition's list for it left out, the character it plays, what
 * to send back, and whether it is kept past the turn's reply.
 */
export interface DelegateCall {
  agent: string;
  brief: string;
  attach: string[];
  /** The purpose it is started for (`for`): its definition's list for it (`purposes:`) is handed in place of its `given:`. */
  for?: string;
  /** Names of its definition's list that are not handed over (`leave`), as the definition writes them. */
  leave?: string[];
  plays?: string;
  returns?: string;
  keep?: boolean;
  /** `false` to start the helper and return immediately with its handle; omitted or `true` holds until done. */
  wait?: boolean;
}

/**
 * One piece of a `task` call: what to do; another profile for it, what it is handed by name, the
 * purpose it is started for and the names left out, as `delegate` takes them; or a fork of the
 * caller; whether it is kept past the turn's reply, a short name for it, whom it plays where the
 * caller plays nobody, and what its answer should hold.
 */
export interface TaskPiece {
  brief: string;
  agent?: string;
  attach: string[];
  for?: string;
  leave?: string[];
  fork?: boolean;
  keep?: boolean;
  name?: string;
  plays?: string;
  returns?: string;
}

/** A `task` call: what every piece is told, said once; whether the pieces share a notes file; the profile of every piece; and the pieces. */
export interface TaskCall {
  shared?: string;
  together?: boolean;
  agent?: string;
  /** `false` to start all pieces and return immediately with their handles; omitted or `true` holds until all end. */
  wait?: boolean;
  pieces: TaskPiece[];
}

/** An `ask_author` call: the question, and what was looked for, and where, before asking. */
export interface AskCall {
  question: string;
  searched: string;
}

/** What may be invented, within what bounds, and the gap check it rests on (§10.5 step 5): recorded as a `ConsentGrant`. */
export interface ConsentArgument {
  topic: string;
  bounds?: string;
  gapCheck?: string;
}

/**
 * An `agent_message` call: the agent by its handle, the message, the purpose it names (its
 * definition's list for it goes with the message, each item the agent was not handed or whose text
 * changed), a consent given with it, and whether it is kept past the turn's reply (absent: as it was).
 */
export interface MessageCall {
  agent: string;
  message: string;
  for?: string;
  consent?: ConsentArgument;
  keep?: boolean;
}

/** An `agent_drop` call: the agent, by its handle, whose writes this turn are dropped. */
export interface DropCall {
  agent: string;
}

/**
 * A `say` call: to whom (`@<key>`, `@<definition>:<words>`, or a shared window's name), the words,
 * what goes with them by name, whether the call waits for the answer, whether they wake a session
 * that is idle (absent: to a session yes, into a window no), whether they go before a session at
 * work at its next request, and the purpose its stretch is given for and the names it leaves out.
 */
export interface SayCall {
  to: string;
  text: string;
  attach: string[];
  /** Into a shared window: the members the line wakes (`owner`, session key / `@<key>`, character name/id, or handle). Empty wakes nobody; omitted wakes owner and every writer. */
  hear?: string[];
  wait?: boolean;
  wake?: boolean;
  urgent?: boolean;
  for?: string;
  leave?: string[];
}

/** A `listen` call: whose words to take (sessions as `say` writes them, windows by name; none: anyone's), and the sessions to wait for until they are idle. */
export interface ListenCall {
  from: string[];
  until: string[];
}

/** What the tools do, which is the turn's team's. */
export interface TeamWork {
  delegate(call: DelegateCall, ctx: ToolCtx): Promise<LoopToolResult>;
  /** Every piece started at once, and one answer once all have ended. */
  task(call: TaskCall, ctx: ToolCtx): Promise<LoopToolResult>;
  /** What a start would hand over (`preview`), name by name with sizes, starting nobody: a sub-agent's start (`sub`), or a job's agent's (`job`). */
  preview(call: DelegateCall, ctx: ToolCtx, as: "sub" | "job"): Promise<LoopToolResult>;
  ask(call: AskCall, ctx: ToolCtx): Promise<LoopToolResult>;
  message(call: MessageCall, ctx: ToolCtx): Promise<LoopToolResult>;
  drop(call: DropCall, ctx: ToolCtx): Promise<LoopToolResult>;
  say(call: SayCall, ctx: ToolCtx): Promise<LoopToolResult>;
  listen(call: ListenCall, ctx: ToolCtx): Promise<LoopToolResult>;
  /**
   * What `say`'s `to` (`say`) or `agent_message`'s and `agent_drop`'s `agent` (`agent`) names, as
   * that tool finds it, for the order of one answer's calls (`LoopTool.touches`): a shared window is
   * one of `windows`; a session is `agent:<its key>`, whether named by its name or the host's id; a
   * helper is `agent:<its id>`. A say's session is found once for its call (`callId`), the say
   * itself taking what was found.
   */
  named(as: "say" | "agent", words: string, agent: AgentRef, callId: string): Promise<string[]>;
}

/** A text argument with something in it. */
export function filled(args: Readonly<Record<string, JsonValue>>, name: string): string | undefined {
  const value = text(args, name);
  return value !== undefined && value.trim() !== "" ? value : undefined;
}

/** A yes-or-no argument, as JSON or as its text; absent where it is neither. */
export function yesNo(args: Readonly<Record<string, JsonValue>>, name: string): boolean | undefined {
  const value = args[name];
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return undefined;
}

/** A list of names, each as written; empty where the argument is no list. */
export function namesOf(args: Readonly<Record<string, JsonValue>>, name: string): string[] {
  const value = args[name];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function delegate(work: TeamWork, own: ToolText | undefined): OwnTool {
  return {
    name: "delegate",
    family: "agents",
    tier: "read",
    right: "start",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        agent: { type: "string" },
        brief: { type: "string" },
        attach: { type: "array", items: { type: "string" } },
        plays: { type: "string" },
        returns: { type: "string" },
        keep: { type: "boolean" },
        for: { type: "string" },
        leave: { type: "array", items: { type: "string" } },
        wait: { type: "boolean" },
        preview: { type: "boolean" },
      },
      ["agent", "brief"],
      own,
    ),
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const purpose = filled(given, "for");
      const leave = namesOf(given, "leave");
      const plays = filled(given, "plays");
      const returns = filled(given, "returns");
      const keep = yesNo(given, "keep");
      const wait = yesNo(given, "wait");
      const call: DelegateCall = {
        agent: text(given, "agent") ?? "",
        brief: text(given, "brief") ?? "",
        attach: namesOf(given, "attach"),
        ...(purpose !== undefined ? { for: purpose.trim() } : {}),
        ...(leave.length > 0 ? { leave } : {}),
        ...(plays !== undefined ? { plays } : {}),
        ...(returns !== undefined ? { returns } : {}),
        ...(keep !== undefined ? { keep } : {}),
        ...(wait !== undefined ? { wait } : {}),
      };
      return yesNo(given, "preview") === true ? work.preview(call, ctx, "sub") : work.delegate(call, ctx);
    },
  };
}

/** A piece of a `task` call as the model sent it; none where it is no object. */
function pieceOf(value: JsonValue): TaskPiece[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const given = fieldsOf(value);
  const agent = filled(given, "agent");
  const purpose = filled(given, "for");
  const leave = namesOf(given, "leave");
  const fork = yesNo(given, "fork");
  const keep = yesNo(given, "keep");
  const name = filled(given, "name");
  const plays = filled(given, "plays");
  const returns = filled(given, "returns");
  return [
    {
      brief: text(given, "brief") ?? "",
      attach: namesOf(given, "attach"),
      ...(agent !== undefined ? { agent: agent.trim() } : {}),
      ...(purpose !== undefined ? { for: purpose.trim() } : {}),
      ...(leave.length > 0 ? { leave } : {}),
      ...(fork !== undefined ? { fork } : {}),
      ...(keep !== undefined ? { keep } : {}),
      ...(name !== undefined ? { name: name.trim() } : {}),
      ...(plays !== undefined ? { plays } : {}),
      ...(returns !== undefined ? { returns } : {}),
    },
  ];
}

export function task(work: TeamWork, own: ToolText | undefined): OwnTool {
  const names = { type: "array", items: { type: "string" } };
  const piece = {
    type: "object",
    properties: { brief: { type: "string" }, agent: { type: "string" }, attach: names, for: { type: "string" }, leave: names, fork: { type: "boolean" }, keep: { type: "boolean" }, name: { type: "string" }, plays: { type: "string" }, returns: { type: "string" } },
    required: ["brief"],
  };
  return {
    name: "task",
    family: "agents",
    tier: "read",
    right: "start",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf({ shared: { type: "string" }, together: { type: "boolean" }, agent: { type: "string" }, wait: { type: "boolean" }, pieces: { type: "array", items: piece } }, ["pieces"], own),
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const pieces = given["pieces"];
      const shared = filled(given, "shared");
      const together = yesNo(given, "together");
      const agent = filled(given, "agent");
      const wait = yesNo(given, "wait");
      const call: TaskCall = {
        pieces: Array.isArray(pieces) ? pieces.flatMap(pieceOf) : [],
        ...(shared !== undefined ? { shared } : {}),
        ...(together !== undefined ? { together } : {}),
        ...(agent !== undefined ? { agent: agent.trim() } : {}),
        ...(wait !== undefined ? { wait } : {}),
      };
      return work.task(call, ctx);
    },
  };
}

export function askAuthor(work: TeamWork, own: ToolText | undefined): OwnTool {
  return {
    name: "ask_author",
    // The model's alone: it ends its agent's work with a question, which a script's call cannot end.
    callers: ["model"],
    family: "agents",
    tier: "read",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf({ question: { type: "string" }, searched: { type: "string" } }, ["question", "searched"], own),
    run: (args, ctx) => {
      const given = fieldsOf(args);
      return work.ask({ question: text(given, "question") ?? "", searched: text(given, "searched") ?? "" }, ctx);
    },
  };
}

export function agentMessage(work: TeamWork, own: ToolText | undefined): OwnTool {
  return {
    name: "agent_message",
    // It speaks to the agent it names, as it finds it (a helper by its handle, a session by its name or the host's id for it): calls of one answer that name that agent take effect in the answer's order.
    touches: (args, agent, callId) => work.named("agent", text(fieldsOf(args), "agent") ?? "", agent, callId),
    family: "agents",
    tier: "read",
    replay: "safe",
    description: own?.description ?? "",
    parameters: argumentsOf(
      {
        agent: { type: "string" },
        message: { type: "string" },
        consent: { type: "object", properties: { topic: { type: "string" }, bounds: { type: "string" }, gap_check: { type: "string" } }, required: ["topic"] },
        keep: { type: "boolean" },
        for: { type: "string" },
      },
      ["agent", "message"],
      own,
    ),
    run: (args, ctx) => {
      const given = fieldsOf(args);
      const consent = fieldsOf(given["consent"] ?? null);
      const topic = filled(consent, "topic");
      const bounds = filled(consent, "bounds");
      const gapCheck = filled(consent, "gap_check");
      const keep = yesNo(given, "keep");
      const purpose = filled(given, "for");
      return work.message(
        {
          agent: text(given, "agent") ?? "",
          message: text(given, "message") ?? "",
          ...(purpose !== undefined ? { for: purpose.trim() } : {}),
          ...(topic !== undefined ? { consent: { topic, ...(bounds !== undefined ? { bounds } : {}), ...(gapCheck !== undefined ? { gapCheck } : {}) } } : {}),
          ...(keep !== undefined ? { keep } : {}),
        },
        ctx,
      );
    },
  };
}

export function agentDrop(work: TeamWork, own: ToolText | undefined): OwnTool {
  return {
    name: "agent_drop",
    // It lets go of the agent it names, as it finds it (a helper by its handle, a session by its name or the host's id for it): calls of one answer that name that agent take effect in the answer's order.
    touches: (args, agent, callId) => work.named("agent", text(fieldsOf(args), "agent") ?? "", agent, callId),
    family: "agents",
    tier: "read",
    description: own?.description ?? "",
    parameters: argumentsOf({ agent: { type: "string" } }, ["agent"], own),
    run: (args, ctx) => work.drop({ agent: text(fieldsOf(args), "agent") ?? "" }, ctx),
  };
}
