// What the agent runner takes and gives, beyond the contract's own types.
import type { Api, AssistantMessage, AssistantMessageEvent, ImageContent, Message, Model, ModelThinkingLevel, SimpleStreamOptions, SystemMessage, TextContent, Tool, ToolResultMessage, Usage as PiUsage } from "@earendil-works/pi-ai";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, RetryDecision, SubmissionNotify, TaskId, ToolExecutionApi, ToolPark } from "@earendil-works/pi-durable";
import type { EstimateOptions } from "@earendil-works/pi-ai/utils/estimate";
import type { AgentOperation, AgentRef, AgentStatus, ApprovalAnswer, CallFailureKind, CallPermission, CallRefusal, Clock, Effort, JsonObject, JsonSchema, JsonValue, LimitHit, RequestPartKind, RunScope, Sampling, TodoItem, ToolContent, ToolCtx, ToolResult, TraceEvent, Usage } from "../contract";
import type { RetryTerms } from "../model/failure";
import type { NextModel, StreamFn } from "../model/source";
import type { ConnectionRatios } from "../model/ratio";
import type { Fired } from "./rules";
import type { TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { OpeningKey } from "../durable/context";
import type { SaidData } from "../durable/said";
import type { InboxEntry } from "../standing/inbox";
import type { PromptPart } from "../files/api";
import type { KeptWindow } from "./window";
import type { AgentSpan } from "./telemetry";
import type { ParentCall } from "./trace";

/** What the loop needs of the host's clock: the time, and timers. */
export type LoopClock = Pick<Clock, "now" | "setTimeout" | "clearTimeout">;

/** How a message given to an agent at work joins its work: at its next call (steered in), or once it would end (a follow-up). */
export type Joins = "steer" | "follow-up";

/**
 * An agent's work on a seat as the runner holds it (`src/durable/work.ts`): its conversation, which pi
 * durable keeps or holds in memory, whose run is Pi Durable's generation, one run for a stretch of
 * work with every try of a call inside it; the runner's steps are the hooks that run asks, and the
 * events it hears (`AgentEvent`) are told in the order the work does each thing.
 */
export interface AgentWork {
  /** What its agent keeps for its work in documents of its conversation: `todo`'s list and `workflow`'s choices. */
  readonly kept: KeptDocs;
  readonly state: {
    messages: Message[];
    readonly model: Model<Api>;
    readonly thinkingLevel: ModelThinkingLevel;
    readonly isStreaming: boolean;
    readonly pendingToolCalls: ReadonlySet<string>;
  };
  subscribe(listener: (event: AgentEvent) => void): () => void;
  /** One run of its conversation for a stretch of work, Pi's: `messages` written first where given; settled once the run has ended, every try of its calls made inside it. */
  run(messages?: Message[], submit?: HelperSubmit): Promise<void>;
  steer(message: Message): void;
  followUp(message: Message): void;
  /** Stops the run under way, and the call in flight with it. */
  abort(status?: "limit" | "failed" | "stopped"): void;
  /** Ends the call in flight alone, for a rule's cut: the run goes on as the runner decides after that failed try (`LoopOptions.failedAttempt`). */
  cut(): void;
  /**
   * Runs a tool found through `tool_use` as a call nested under the carrier's call `callId`, by the
   * engine's own steps for a call (a seat's: Pi's `executeTool`, through the same hooks as any call,
   * which ask the runner's steps for it under the carrier's call), with `args` as its tool takes them;
   * settles once it has started or ended. Started (`parked`): the carrier waits on it holding nothing,
   * and its run is made again once it has ended, which finds the same call by its key and gives its
   * answer: what the model reads of it as the runner's steps after it gave it (kept under the
   * carrier's call while this process lasts, and with the call's own record after a restart).
   */
  found(callId: string, tool: LoopHeldTool, args: JsonObject): Promise<FoundCall>;
  /**
   * Makes `tools`, loaded by a search, tools of the agent's own besides its list: each registered and
   * enabled for its conversation (`offer` offers them to its model). Gives each as its request
   * declares it, in order.
   */
  load(tools: readonly LoopHeldTool[]): Promise<Tool[]>;
  /** The tools loaded by search its model is offered now besides its own, by name, in order: every other is let go. */
  offer(names: readonly string[]): Promise<void>;
  /** Where the loop's count of the same call in a row (`limits.repeats`) is kept for `agent` of `run`, so a restart finds it as it stood. */
  repeats(run: string, agent: string): RepeatsKept;
  /**
   * The tools its requests offer, each as a request declares it, as the engine under it resolves
   * them (a seat's loop: Pi, with each tool as its agent holds it): what the runner's opening declares
   * from its first request on. None: the runner declares its own.
   */
  declared?(): Promise<Tool[]>;
  /**
   * The model its agent runs on, as the user's pi-ai models list it (`AgentModel.model`), and the level
   * its calls are sent at (null: the provider's own default): what its conversation is configured to,
   * from its next request (a seat's). Settled once it is.
   */
  configure(model: Model<Api>, thinkingLevel: ModelThinkingLevel | null): Promise<void>;
  /** The span the tool call being run here is made in, where its loop's seat keeps telemetry (Pi's phase of the call): what a model call the tool makes is observed under. */
  callTelemetry?(): TelemetrySpan | undefined;
  /** The Pi tool call being run here, where its loop's seat runs it (`PiCall`): none outside one. */
  piCall?(): PiCall | undefined;
  /**
   * A call outside its runs' requests spent `usage` (pi-ai's form, an unpriced one marked): a warm
   * read of its last request, a picture a tool of its drew, or a classifier's answer to a question about
   * what it wrote. Kept with its conversation's spend, where its seat keeps one, under the model it was
   * asked of (`provider/modelId`; a warm read's, its conversation's own).
   */
  spent?(usage: PiUsage, aside: SpentAside): void;
  /**
   * The owner's hold on the run or its agent, asked by the gate before each of its requests (a seat's
   * `beforeTurn`), set by the runner that drives it: what holds it and when that ends, `paused`
   * already told and `resumed` told at the end; none where nothing holds it.
   */
  heldAt?: () => GateHold | undefined;
  /**
   * The child's place gate (`limits.turn.agentsAtOnce` and `limits.chat.agentsAtOnce`), asked by the
   * gate before each of its requests (a seat's `beforeTurn`): takes a place synchronously where one is
   * free (returning undefined), else queues and returns a promise settling once a place is granted.
   */
  placeAt?: () => { until: Promise<void> } | undefined;
  /**
   * Called when a run left parked by a restart is taken up (`Seat.run`), so any parked helper tool
   * calls of this conversation can reconstruct and take up their live child conversations.
   */
  resumeParked?: () => Promise<void>;
  /**
   * Called when a parked tool call of this conversation is aborted while parked (`ToolRegistration.cancel`),
   * so the caller can release any away place and abort helper conversations not owned by the tool task.
   */
  cancelParked?: (callId: string, tool: string, taskId: TaskId, checkpoint: JsonValue | undefined) => Promise<void>;
  /** Highest sequential call number stored in Pi's conversation record for `agent` under `run`: taken up under the same run id, `AgentRunner` continues numbering from here. */
  stampedCalls?(run: string, agent: string): Promise<number>;
  /** `.prompts/inbox.md` part for grouping `rph.said` entries in `requestLaid` and adopting externally steered `rph.said` entries. */
  inboxPart?: PromptPart;
  /** Called when Pi places externally admitted `rph.said` entries during a busy run (urgent steers at `postTools`). */
  onExternalSaid?: (items: readonly SaidData[]) => void;
  /** Arms a blocking net compaction on Pi Durable for the next `GenerationTask.prepare` (`4.51 (e)`, mid-work). */
  armNet?(plan: NetCompactPlan): Promise<boolean>;
  /** Runs an idle net compaction on Pi Durable (`4.51 (e)`, at close) via `handle.compact("net")`. */
  compactNet?(plan: NetCompactPlan): Promise<boolean>;
  /** Whether the run under way was aborted (explicitly or via parent/conversation cascade). */
  readonly aborted?: boolean;
}

/** Submission options for an awaited helper's run: idempotent request id, parent notification, and admission signal. */
export interface HelperSubmit {
  requestId: string;
  notify: SubmissionNotify;
  /** Called once the submission is durably admitted in Pi Durable (before waiting for the helper's run to settle). */
  onAdmitted?: () => void;
}

/** A hold the gate before a request found: why, and what settles once it is let go, or the work stopped. */
export interface GateHold {
  reason: "paused" | "all" | "asking";
  until: Promise<void>;
}

/** What an agent's work tells its runner as it goes, in the order it does each thing: its run, each round of it (a request and the tool calls its answer made), each message, each tool call. */
export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: Message[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: Message; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: Message }
  | { type: "message_update"; message: Message; assistantMessageEvent: AssistantMessageEvent }
  | { type: "message_end"; message: Message }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result: AgentToolResult; isError: boolean; durationMs?: number };

/** What a tool call of an agent's work gave: what its model reads, and the details kept beside it. */
export interface AgentToolResult<T = unknown> {
  content: (TextContent | ImageContent)[];
  details: T;
}

/** A round of an agent's work as it ends: the answer, the results of its tool calls, the work's messages, and those this round added. */
export interface AgentTurnContext {
  message: AssistantMessage;
  toolResults: ToolResultMessage[];
  context: { messages: Message[] };
  newMessages: Message[];
}

/** Whether an agent's work goes on after a round of it, or ends there. */
export type AgentTurnDecision = { action: "continue" } | { action: "end" };

/** What a request about to be made is made with, where the runner's request hook changes it: the messages it carries, its model and its level. */
export interface AgentRequestUpdate {
  context?: { messages: Message[] };
  model?: Model<Api>;
  thinkingLevel?: ModelThinkingLevel;
}

/**
 * What the runner makes its work with: the model its agent's work starts on and the level its calls
 * are sent at; the model call its requests go through (`streamFn`), and what each call is sent with
 * beside its messages (`sessionId`, `identity`); its request hook (`prepareRequest`) and its end of a
 * round (`finishTurn`); the count its agent's requests are made at, as it stands each time it is
 * asked (`estimate`: its connection's characters to a token, a picture at `tokens.pictureTokens`),
 * which a seat gives Pi Durable with its model; and its decision after a failed try of its run
 * (`failedAttempt`), which a seat gives Pi Durable as its `onFailedAttempt`, with the tries before it
 * in the row, oldest first, as Pi's record of the run keeps them.
 */
/** One section of an agent's opening block, kept in Pi's `SystemEntry` `sections`. */
export interface OpeningSection {
  readonly key: string;
  readonly text: string;
  readonly of?: OpeningKey;
}

/** Current opening sections and notices part, returned when files are checked for updates. */
export interface OpeningState {
  readonly sections: readonly OpeningSection[];
  readonly notices?: PromptPart;
}

/** How an agent's opening block lives in Pi's `SystemEntry` `sections`. */
export interface LoopOpening {
  /** Whether the opening stands first in requests (true for every agent except a writer whose prompt precedes its opening). */
  readonly first: boolean;
  /** Baseline sections that open a fresh context (the session's kept opening K for a lead). */
  readonly baseline: readonly OpeningSection[];
  /** Notices part used to word updates of the opening (`file_changed`, `file_off`, `skills_changed`, `workflows_changed`). */
  readonly notices?: PromptPart;
  /** Current sections as the files stand now, checked at the gate so Pi computes section updates. */
  current?(): Promise<OpeningState>;
  /** Check `current()` even before the first call of this run (a lead continuing a session whose cached opening K differs from current files). */
  readonly checkFirst?: boolean;
  /** Replace an existing baseline `SystemEntry` on a continuing conversation (a talk whose opening was made afresh between messages). */
  readonly replaceBaseline?: boolean;
}

export interface LoopOptions {
  model: Model<Api>;
  /** Absent: its calls are sent with no level of thinking asked. */
  thinkingLevel?: ModelThinkingLevel;
  streamFn: StreamFn;
  sessionId?: string;
  identity?: SimpleStreamOptions["identity"];
  /** The agent's opening block as Pi `SystemEntry` sections. */
  opening?: LoopOpening;
  prepareRequest?(request: { context: { messages: Message[] }; model: Model<Api>; thinkingLevel: ModelThinkingLevel }): Promise<AgentRequestUpdate | undefined>;
  /** At the gate before each request (a seat's `beforeTurn`), before the request is laid: the runner's steps that change what it carries (the owner's hold and words, a change told, what is handed again, the run's point, the room of a start, the tools offered now). */
  gate?(): Promise<void>;
  /** Mid-work net check run right after `Seat.sync` finishes before returning from `beforeTurn` (`4.51 (e)`). Returns true when net compaction was armed so the gate yields once and `GenerationTask.prepare` re-resolves `AgentDoc.compaction`. */
  checkNet?(): Promise<boolean>;
  /** Passes attachments on externally steered `rph.said` entries through the recipient's attachment door (`4.51`), returning the formatted message when any attachment was doored. */
  doorSaid?(entries: readonly InboxEntry[], inboxPart: PromptPart | undefined, timestamp: number): Promise<Message | undefined>;
  /** The run's fixed context, the agent's own work, and what follows them for this request alone (a prefilled start); the opening comes from Pi's baseline `SystemEntry`. */
  laid?(): { fixed: readonly Message[]; work: readonly Message[]; after: readonly Message[] };
  /** Told the baseline opening `SystemMessage` Pi laid for the request about to go out (`first: true`), so the runner measures and keeps it. */
  laidOpening?(opening: SystemMessage | undefined): void;
  /** What its window kept whole since this was last asked, taken out (`RequestPoint.kept`): what a seat keeps in its conversation's record, with the gate's next write or alone. */
  kept?(): KeptHeld | undefined;
  /** Restores previously loaded tools (`AgentDoc.modelTools`) into the runner when continuing an existing conversation, returning the tools that remain allowed and hydrated. */
  restoreLoadedTools?(names: readonly string[]): Promise<readonly LoopHeldTool[]>;
  finishTurn?(turn: AgentTurnContext): Promise<AgentTurnDecision | undefined>;
  estimate?(): EstimateOptions;
  failedAttempt?(earlier: readonly AssistantMessage[], compactable: boolean): Promise<RetryDecision>;
  /** Pi Durable compaction configuration and hooks when this agent's run compacts on Pi (`4.86`). Absent on uncompacted runs (`Q9`). */
  compaction?: LoopCompaction;
  /** The request about to be made makes again one a restart cut (a seat's run taken up after the restart), with what Pi kept of that request's answer, where anything of it had come. */
  restarted?(partial: AssistantMessage | undefined): void;
  /** Run, scope, agent, operation, connection and opening size of this work: kept once per run so a crash before any piece of a call is stored still knows its key. */
  stamp?: { run: string; scope: RunScope; agent: AgentRef; operation?: AgentOperation; connection: string; openingTokens?: number };
  /** Deferred polling lifecycle hooks between `SeatWork` and `AgentRunner` (`4.111`). */
  deferred?: {
    policy?(): { maxWaitMs?: number; pollIntervalMs?: number };
    onDeferred?(message: AssistantMessage): void | Promise<void>;
    onResolved?(message: AssistantMessage): void | Promise<void>;
    onFallback?(info: { waitedMs: number; reason: "wait" | "expired" }): void | Promise<void>;
  };
}

/** What spent outside an agent's runs' requests, and the model it was asked of where that is not its conversation's (`AgentWork.spent`). */
export type SpentAside = { of: "warm" } | { of: "picture"; model: string } | { of: "classify"; model: string };

/**
 * Makes an agent's work on a seat, from the options the runner makes for it (`LoopOptions`: its
 * request hook, its stream, its end of a round, its decision after a failed try, and its count), the
 * tools it holds, and the runner's steps around each call (`LoopCalls`), which Pi runs each call
 * through; and how each run of its work is made in its agent's span (`AgentSpan`), where its seat
 * keeps telemetry. `held`: the work it starts holding, where it goes on with a conversation's earlier
 * work (its next request carries it), which its start is checked with; `window`: what its window
 * kept in the conversation's record there, which its window is made again from; `inMemory`: its
 * seat keeps nothing past its close, so its window keeps its state in files of its own.
 */
export type WorkMaker = ((options: LoopOptions, tools: readonly LoopHeldTool[], calls: LoopCalls, span?: AgentSpan) => AgentWork) & { readonly conversation?: ConversationId; readonly held?: readonly Message[]; readonly window?: KeptWindow; readonly inMemory?: true };

/**
 * A tool as a loop is handed it: as its agent holds it (its description and schema, the arguments
 * its file leaves out and those the harness added), and as it is declared to every agent of the run
 * (`general`). How a call of it runs is the runner's (`LoopCalls`).
 */
export interface LoopHeldTool extends Declaration {
  name: string;
  general: Declaration;
  /** Runs alone: a message that calls it runs its calls one after another. */
  sequential?: true;
  /** A call a crash cut off may simply run again (`LoopTool.replay`). */
  replay?: "safe";
  /** Who may call it (`LoopTool.callers`). */
  callers?: LoopTool["callers"];
  /** How a provider that takes it is held to its input's form (`LoopTool.constrainedSampling`). */
  constrainedSampling?: LoopTool["constrainedSampling"];
  /** The schema of the data its answers give a program that calls it (`LoopTool.dataSchema`). */
  dataSchema?: JsonSchema;
  /** The arguments its schema leaves out of what the agent is handed, dropped from a call that sends them anyway (`LoopTool.leftOut`). */
  leftOut?: readonly string[];
  /** The arguments the harness added to its schema (`whole`, `into`), taken out of a call before its tool runs (`LoopTool.added`). */
  added?: readonly string[];
}

/**
 * What the steps before a call decided: it does not run (`block`: its answer is the runner's, given
 * after), it waits for the user's word on these keys (`sleep`: asked about again when one comes), it
 * runs with these arguments (a hook's change that fits its tool), or it runs as it was sent.
 */
export type CallBefore = { block: true } | { sleep: string[] } | { args: JsonObject } | undefined;

/**
 * How a call ended before the steps after it, as the loop's engine ended it: its tool ran and gave
 * `output` (what the model would read of it, before the gate after it); or it never ran, because the
 * agent holds no tool of its name (`unavailable`), its arguments did not fit (`invalid`), the steps
 * before it blocked it (`blocked`), or its tool failed in a way the engine answered itself (`failed`).
 */
/** How a call ended: its tool ran, with what it gave (`pictures`: its pictures were fitted to what the agent's model takes, how many it holds now and how many were left out), or it did not run, and why. */
export type CallEnding = { ran: ToolContent[]; isError: boolean; pictures?: { fitted: number; left: number } } | { not: "unavailable" | "invalid" | "blocked" | "failed" };

/** Metadata carried onto Pi's `pi.tool-result` entry so Pi is the single session record (4.90). */
export interface CallRecorded {
  /** Result text before reports and reminders were appended for the model. */
  text?: string;
  reports?: string[];
  /** Path, as agents see the files, of the file holding the whole answer (`ToolResult.kept`). */
  file?: string;
  /** The answer was cut to fit and its whole kept nowhere (`ToolResult.notKept`). */
  notKept?: true;
  /** When invoked through `tool_use`, the real tool name, arguments, and carrier marker. */
  tool?: string;
  args?: JsonValue;
  via?: "tool_use";
}

/** What the model reads of a call, whether it failed, what the tool gave beside it, and whether the call ends the agent's work (a question, `ask_author`). */
export interface CallAnswer {
  content: ToolContent[];
  isError: boolean;
  details?: JsonValue;
  recorded?: CallRecorded;
  terminate: boolean;
}

/**
 * The runner's steps around a call, as a loop's engine runs them (a seat's: Pi's tool task, its
 * `beforeTool` and `afterTool` hooks and the tool's `execute`). `callId` is the model's id of the call.
 */
export interface LoopCalls {
  /**
   * The limits, then the gate before the call. The engine asks again at each wake of a call that
   * waited: its counts are its answer's, taken once for the answer, so they stand as they were.
   */
  before(callId: string, tool: string, args: JsonValue, signal: AbortSignal | undefined, pass?: CallPass): Promise<CallBefore>;
  /**
   * The call `callId` is one a script of the codemode call `codemode` made, as Pi's record of the call
   * says (its parent and its key), never as its id looks: its steps are a script's until it is
   * forgotten (`codemode` undefined), once its steps after are done.
   */
  script(callId: string, codemode: string | undefined): void;
  /** A call a restart cut off in its tool (`callId`: a found tool's, its carrier's): a write of its tool may have been made. */
  cut(callId: string, tool: string): Promise<void>;
  /** How a question of a call the work's end cut off was taken down: `stopped` where the work was stopped, else `ended`. */
  takenDown(): "stopped" | "ended";
  /** The call's tool, with `args` as they stand after the steps before it and without what its agent was handed without (`LoopHeldTool.leftOut`, `added`). */
  execute(callId: string, tool: string, args: JsonObject, signal: AbortSignal | undefined): Promise<LoopToolResult>;
  /** The gate after the call, or the runner's words for a call that never ran, held to the bound. */
  after(callId: string, tool: string, args: JsonValue, ending: CallEnding, signal: AbortSignal | undefined): Promise<CallAnswer>;
  /** The runner's words for a call cut off before it finished (its file's `unfinished`; none leaves the answer empty). */
  unfinished(tool: string): string | undefined;
  /** The runner's words after an answer for the arguments a call sent that its tool was handed without (`left_out`; none says nothing). */
  leftOut(tool: string, names: readonly string[]): string | undefined;
}

/**
 * What a loop marks the end of a call with (`tool_execution_end`'s `result.details`) when the call
 * was cut off before it finished and is answered in the runner's words for that, which the loop gave
 * it already: a crash cut it off, and the run taken up again ends it so in the trace.
 */
export const CUT_OFF = "rph.cutOff";


/**
 * An answer that failed or was stopped before anything of it came: no text, no thinking, no call. It is
 * no part of an agent's work, on any path (a run's next request, a rebuilt or recorded work, a fork's
 * start, a summary's material); Pi's ledger alone keeps what it spent.
 */
export function isEmptyAnswer(message: Message): boolean {
  if (!("role" in message) || message.role !== "assistant" || (message.stopReason !== "aborted" && message.stopReason !== "error")) return false;
  return message.content.every((part) => (part.type === "text" ? part.text === "" : part.type === "thinking" ? part.thinking === "" && part.redacted !== true : false));
}

/** Whether a call's end is one a loop marked as cut off (`CUT_OFF`). */
export function isCutOff(details: unknown): boolean {
  return typeof details === "object" && details !== null && (details as { [CUT_OFF]?: unknown })[CUT_OFF] === true;
}

/**
 * How a tool counts a call it makes on a model of its own (a picture drawn) as a call of the agent's:
 * `reached`, the limits on calls or tokens, of the agent's or any count above it, already reached, where
 * such a call is not made; `begin`, the call counted as it begins in every budget the agent's counts
 * into, its answer the end that makes the count its own with what it spent (its `calls` the tries made,
 * 0 for one never made, which gives the count back).
 */
export interface CallSpend {
  reached(): readonly LimitHit[];
  begin(): (spent: Usage) => void;
}

/**
 * A tool call's context as the runner gives it: the contract's, and, for a call of an agent's run, the
 * means to count a model call the tool makes (`spend`), to record what that call did on the agent's
 * trace (`record`: a picture drawn, a try that failed), where the usage book and the pages read it, and
 * the model the agent runs on (`model`: whether it takes pictures, and how big).
 */
export interface LoopToolCtx extends ToolCtx {
  spend?: CallSpend;
  /** The span the call is made in (`AgentWork.callTelemetry`), for a model call the tool makes. */
  telemetry?: TelemetrySpan;
  /** A picture the tool drew spent `usage` (pi-ai's form), asked of `model` (`provider/modelId`): kept with the agent's conversation's spend under that model (`AgentWork.spent`). */
  pictured?(usage: PiUsage, model: string): void;
  /** A question the tool put to a classifier spent `usage`, asked of `model`: kept with the agent's conversation's spend under that model, as a rule's question is. */
  classified?(usage: PiUsage, model: string): void;
  /** Whether a program the agent runs (a script) may call a tool of `name`: one it holds in its run whose `callers` let a program call it. */
  scriptMay?(name: string): boolean;
  record?(event: TraceEvent): void;
  model?: Model<Api>;
  /** Where the agent's model loads the tools `tool_search` finds: those it loaded, and its hand on them. Absent on any other model. */
  loads?: LoadedTools;
  /** What the agent keeps for its work in documents of its conversation (`AgentWork.kept`). Absent where a tool is run apart from any agent's loop. */
  kept?: KeptDocs;
  /** The Pi tool call this call runs as, on a seat (`AgentWork.piCall`): what a tool of Pi's own that the tool runs (code mode's) is run with. */
  pi?: PiCall;
}

/** A Pi tool call as a seat runs it: its api and its context, as Pi hands them to the tool's `execute`. */
export interface PiCall {
  api: ToolExecutionApi;
  context: Context;
}

/** A tool a search loaded for an agent (`LoadedTools`). */
export interface LoadedTool {
  name: string;
  /** Its declaration's size, in tokens at the agent's ratio. */
  tokens: number;
  /** How many of the agent's calls have gone since it was loaded. */
  age: number;
  /** Offered to its model now; else let go. */
  offered: boolean;
  /** The agent's note, where it let it go with one. */
  note?: string;
}

/**
 * An agent's tools loaded by search, on a model that takes tools added in the middle of a
 * conversation (`toolChangesOf`): what `tool_search` loads beside and `window` lists, lets go of and
 * brings back. Each change stands from the agent's next request, a system message after its work.
 */
export interface LoadedTools {
  /** How its model takes the change: in its place in the conversation, where the cache reads it (`native`), or folded into the list its requests open with (`additions`). */
  readonly changes: "native" | "additions";
  /** Each tool loaded, in the order loaded. */
  list(): LoadedTool[];
  /**
   * Of `names`, a search's finds, those it loads: each not offered now and not claimed by another
   * search already, claimed by this one at once, so that two searches of one answer that show the
   * same tool load it once and the second says it is loaded already.
   */
  claim(names: readonly string[]): string[];
  /**
   * Lets go of `name` (`offered` false), with the agent's note and the line it stands as where it
   * gave one (`noted`), or offers it again: what the change spares each later call (less than 0 where
   * it adds), what the next call writes again from the first message it moves on, the block the
   * change is sent in, and the note's line, each in tokens at the agent's ratio, as its work stands.
   */
  offer(name: string, offered: boolean, noted?: { note: string; line: string }): Promise<{ spared: number; following: number; block: number; line: number }>;
}

/**
 * A tool as the runner takes it. A host's tool (`HostTool`) has this shape; so do RPH's own base
 * tools, which may also end their agent's work with a question.
 */
export interface LoopTool {
  admission?: import("../contract/tools").HostTool["admission"];
  tier?: import("../contract/tools").ToolTier;
  from?: "rph" | "host" | "owner";
  right?: string;
  switchable?: import("../contract/switches").Switchable;
  name: string;
  description: string;
  /** Its description for an agent whose model loads the tools `tool_search` finds, where its file says something else then (`ToolText.describedWith`). */
  describedWith?(fields: { loads: boolean }): string;
  /**
   * A searcher's (`tool_search`): the tool of `name` within its agent's reach now, as a search finds
   * it, to load (none where it reaches none of that name). A tool it loaded is the agent's own from
   * then on, and is found again by its name when the agent's work is taken up.
   */
  finds?(name: string, agent: AgentRef, scope: RunScope): Promise<LoopTool | undefined>;
  /** Its arguments, as an object schema: the model is told them as they are, and the tool is called with them. */
  parameters: JsonSchema;
  run(args: JsonValue, ctx: LoopToolCtx): Promise<LoopToolResult>;
  /**
   * Runs alone, with nothing beside it (Pi's `executionMode: "sequential"`): an answer that calls it
   * runs all its calls one after another. Only for a tool that must have nothing beside it at all.
   */
  sequential?: boolean;
  /**
   * What a call of it (`callId`) reads or changes, named from its arguments (`file:<path>`, `todo`):
   * the calls of one answer that name the same thing take effect in the answer's order, each waiting,
   * before it runs, for the earlier ones of that answer to end. A name is a path below its kind
   * (`file:notes/a.md`): one names what is below another too (`file:notes`, and `file:` names every
   * file). None, or nothing named: it runs beside the others.
   */
  touches?(args: JsonValue, agent: AgentRef, callId: string): readonly string[] | Promise<readonly string[]>;
  /**
   * A call of it a crash cut off may simply run again (Pi's `replay: "safe"`): it only reads, and a
   * second run of it changes nothing anyone keeps. Declared by the tool's maker, never derived. None:
   * such a call is answered as cut off, and never runs again.
   */
  replay?: "safe";
  /**
   * Who may call it (Pi's `callers`): the model, a program through `executeTool` (a script in code
   * mode), or both, which is every tool but those said here, tool by tool. Code mode is the model's
   * alone, so that a script starts no script.
   */
  callers?: readonly ("model" | "tools")[];
  /** How a provider that takes it is held to its input's form (pi-ai's `constrainedSampling`): code mode's grammar, so a model that takes raw input writes its script as text. */
  constrainedSampling?: Tool["constrainedSampling"];
  /**
   * Its call only waits on the calls it makes (code mode, whose script calls the agent's tools): it
   * takes no place among the agent's tool calls at once (`limits.toolsAtOnce`), and each call it makes
   * takes one, so a script under a bound of one does not wait on itself.
   */
  takesNoPlace?: true;
  /**
   * Tools that come with it, a program's alone (`callers: ["tools"]`): code mode's model calls. Held wherever it
   * is, each run as a call of the agent's own, never declared to its model.
   */
  alongside?: readonly LoopTool[];
  /** The schema of the data every answer of it not marked an error gives a program that calls it (`ToolResult.data`): Pi's `structuredOutputSchema`. */
  dataSchema?: JsonSchema;
  /**
   * Carries a call of another tool (`tool_use`): the tool it carries runs through
   * `AgentRunner.runAs`, gated, ruled on and traced as itself, so the carrier itself is never gated
   * and is traced only when it ran nothing.
   */
  carrier?: boolean;
  /**
   * A carrier's: the tool a call of it with `args` carries, found again as its run found it, for its
   * agent in `scope` (none where it reaches none of that name now). A found tool's call taken up after
   * a restart is asked about and run as itself before its carrier runs again.
   */
  found?(args: JsonValue, agent: AgentRef, scope: RunScope): Promise<LoopTool | undefined>;
  /**
   * The arguments its schema leaves out of what the agent is handed (a tool file's `leaves_out`):
   * one a call sends anyway is dropped before the tool runs, and the answer says so.
   */
  leftOut?: readonly string[];
  /** Its answer is something it read (`HostTool.reading`): the harness adds `whole` and `into` to its schema. */
  reading?: true;
  /** The arguments the harness added to its schema (`whole`, `into`): taken out of a call before the tool runs, its own arguments alone reaching it. */
  added?: readonly string[];
  /**
   * The tool as the registry declares it to every agent of the run: its general file's description or
   * its host's, and its own schema, before any agent's wording, what a file leaves out and the
   * arguments the harness adds. What a seat registers it as (`rph`), whichever agent holds it first.
   * None: the tool as it is here is its general declaration.
   */
  general?: Declaration;
}

/** A tool's description and schema, as a request declares them. */
export interface Declaration {
  description: string;
  parameters: JsonSchema;
}

/** A tool's answer, with what only RPH's own tools may add. */
/** A found tool's call nested under its carrier's (`AgentWork.found`): started, the task the carrier waits on; or ended, with what the model reads of it. */
export type FoundCall = { parked: number } | { read: ToolContent[]; isError: boolean; details?: JsonValue };

/** A call's counts in its answer (`limits.repeats`, `limits.toolsPerAnswer`): the limit the same call in a row reached, and the count of the answer's calls it was past. */
export type CallCounts = { repeats?: LimitHit; past?: number };

/** One agent's row of the same call (`limits.repeats`): the call, how many times in a row, and how many writes of the run were kept when it was counted. */
export interface RepeatsRow {
  key: string;
  count: number;
  wrote: number;
}

/**
 * The loop's count of the same call in a row as it is kept for one agent of a run: what it counts
 * and what breaks its row, each kept by what it is (the answer it counted, by its first call; a
 * write, by its call) and before the engine records that thing as done, so that a kill on either
 * side leaves it saying no more and no less than happened.
 */
/**
 * What an agent keeps for its work in a document of its conversation, so that a restart finds it as it
 * stood, a fork of the conversation has it as it stood at the fork, and a handoff or a compaction
 * leaves it be. Its work is the turn it is part of, whatever run of the turn (a turn gone on with is the
 * same turn under a new run), or else its run (a job's, a talk's): read for other work, it is as
 * nothing was written.
 */
export interface Kept<T> {
  /** As it stands for the work of `at` (a call's `ToolCtx`, or a runner's scope and run). */
  now(at: KeptAt): T;
  /** Written for the work of `at`, in the call being run where there is one. */
  write(at: KeptAt, value: T): Promise<void>;
}

/** Whose work a kept document is read or written for: the scope (its turn, where it has one) and the run. */
export type KeptAt = { scope: RunScope; run: string };

/** What `workflow` keeps of an agent's run: the workflow it follows now, those whose body it was given, and the skills their phases gave it whole. */
export interface WorkflowKept {
  chosen?: string;
  loaded: readonly string[];
  skills: readonly string[];
}

/** The documents of an agent's conversation that its own tools keep (`AgentWork.kept`). */
export interface KeptDocs {
  /** `todo`'s list. */
  todo: Kept<readonly TodoItem[]>;
  workflow: Kept<WorkflowKept>;
}

export interface RepeatsKept {
  /** The writes of the run kept so far, and the agent's row: the answer it last counted, each of that answer's calls' counts, and the row after it (none: no row). */
  read(): Promise<{ wrote: number; answer?: string; counts?: Record<string, CallCounts>; after?: RepeatsRow }>;
  /** An answer counted: each of its calls' counts and the row after it. */
  counted(answer: string, counts: Record<string, CallCounts>, after: RepeatsRow | undefined): Promise<void>;
  /** A write of the run, by its call: one that ran without failing, or one a restart cut off (it may have written). Kept once. */
  wrote(callId: string): Promise<void>;
}

export interface LoopToolResult extends ToolResult {
  /** The call waits on this task of its engine's (a found tool's call it started) and is run again once that has ended: it has no answer yet. */
  parked?: number;
  /** The call parks on Pi Durable signals/tasks (`ToolPark`) and runs again once woken: it has no answer yet. */
  park?: ToolPark;
  /** The tools a search found to load for its agent (`tool_search`, on a model that loads them): from its next call each is one of its own. */
  load?: readonly LoopTool[];
  /** A handoff the call asked (`window`): the text of the message its agent's work goes on from, which its engine puts in place of its whole context at the round's end (a seat's: Pi's `ToolControl.handoff`, a new context of the conversation). */
  handoff?: string;
  /**
   * Ends the agent's work with this question for whoever started it (`ask_author`, §10.5): the
   * outcome is `asked`, and the next message the agent is given becomes this call's answer. A
   * host's tool never sets it: a host cannot end a run.
   */
  ask?: JsonValue;
  /**
   * A carrier's answer when it ran no tool because the one it names is kept from starting (`tool_use`
   * naming a tool not switched on): why, for the end record, which then names that tool as itself.
   */
  refused?: CallRefusal;
  /**
   * What the call itself spent, in pi-ai's own report, where it has no model it was asked of: handed to
   * pi as the tool result's usage, which Pi keeps in the conversation's ledger (`pi.usage.tools`). A
   * picture's is kept under the model that drew it instead (`LoopToolCtx.pictured`). Never sent to the
   * model. The harness's own counts of it are the tool's to make, as it spends.
   */
  usage?: PiUsage;
}

/** A tool call as the gate sees it: who made it, the model's id for it, the tool, and its arguments. */
export interface GateCall {
  /** Non-enumerable on the private after-call gate only. */
  readonly admission?: import("../contract").ToolAdmission;
  agent: AgentRef;
  callId: string;
  tool: string;
  args: JsonValue;
  /** What a pass of the steps before it holds of the call's own task, where its engine keeps one: what an earlier pass decided, and the user's word on a question of it. */
  pass?: CallPass;
}

/**
 * What a pass of the steps before a call holds of the call's own task, where its engine keeps one (a
 * seat's: Pi's tool task, through its hook's API). The steps before a call run again at each wake of
 * a call that waited on the user's word, so what they decided once is read back here, and the word
 * given on a key the call waited on is read here.
 */
export interface CallPass {
  /**
   * The id a question asked of the call on `key` is known by (`ApprovalAsk.id`), which the harness
   * answers it by (`ApprovalsApi.answer`): the same at every pass.
   */
  question(key: string): string;
  /** What an earlier pass kept under `name`, where one did. */
  kept<T extends JsonValue>(name: string): Promise<T | undefined>;
  /** Keeps `value` under `name` for the passes after this one. */
  keep(name: string, value: JsonValue): Promise<void>;
  /** The user's word given on `key`, where it came. */
  answer(key: string): Promise<ApprovalAnswer | undefined>;
  /** Whether the question `id` is to be told to the host now: once in a process, the first time it is asked there. */
  tell(id: string): boolean;
}

/**
 * Before a call runs. `refuse`: it does not run, and this is its answer (the host's switches or the
 * user's permission said no, in a file's words), with `refused`, why, as a fact. `hold`: a rule on
 * its arguments holds it, and the rule's text is its answer. `remind`: rules on its arguments whose
 * texts come back with its answer. `permission`: for a write or external tool, the permission it
 * runs (or was refused, or would have run) under.
 */
export interface GateBefore {
  /** A writer's live authority check, valid only for this pass and these effective arguments. */
  recheck?(args: JsonValue, ctx: LoopToolCtx): Promise<boolean>;
  refuse?: LoopToolResult;
  refused?: CallRefusal;
  hold?: Fired;
  remind: Fired[];
  permission?: CallPermission;
  /** For a tool that gives `lanes` (`HostTool.lanes`): each lane's permission, in the order the tool gave them, the user's word among them where he was asked. */
  permissions?: CallPermission[];
  /** The call's arguments as a hook before it changed them (§5.4 "Hooks"): the tool runs with these, where they still fit its schema. */
  args?: JsonValue;
  /** It waits for the user's word on these keys (`CallPass.answer`), each a question kept by the host: asked about again at the next pass. */
  wait?: string[];
  /** For a tool declaring `right`: the caller's resolved state of that right in `permissions.yml` (`ToolCtx.right`). */
  right?: string;
}

/**
 * One call held to the user's bound on what the model reads of a call (`results.clipChars`): `result`, its
 * answer as it is kept (cut to the bound where it is longer, with the file's line on what was left
 * out and where the whole is, among its reports where it has any); `read`, what the model reads of
 * the call, in order: the answer's text, its reports and the texts that go after it, as far as the
 * bound left them, then that line.
 */
export interface Bounded {
  result: LoopToolResult;
  read: ToolContent[];
}

/**
 * After a call ran: its answer as it is kept, what the model reads of the call (absent: the answer,
 * then its reports and the rules' texts, as they are), and the rules on its result.
 */
export interface GateAfter {
  result: LoopToolResult;
  read?: ToolContent[];
  remind: Fired[];
}

/**
 * What is asked around every tool call besides the tool (§13.3), from the runner's steps around it
 * (`LoopCalls`, on a seat Pi's own hooks): before it, the host's switches, the user's permissions
 * and the rules on its arguments; after it, the rules on its result and the bound on what the model reads of it.
 * A tool found through `tool_use` is asked about as itself. The gate says what is so; the runner
 * traces the firings, and puts their texts and the answer in front of the agent.
 */
export interface ToolGate {
  before(call: GateCall, signal: AbortSignal): Promise<GateBefore>;
  /**
   * `added`: texts already due after the answer (the rules on its arguments), held to the bound with
   * it. `room`: characters left of the agent's prompt per call (`limits.callTokensIn`); what the model
   * reads is held to the least of it and the bound, whole kept as a clipped result is.
   */
  after(call: GateCall, result: LoopToolResult, signal: AbortSignal, added?: readonly string[], room?: number): Promise<GateAfter>;
  /**
   * The bound on what the model reads of a call answered without running its tool (a refusal, a
   * hold, a failure around it), as `after` holds an answer to it, `room` too. Absent: such an answer goes as it is.
   */
  bound?(call: GateCall, answer: LoopToolResult, added?: readonly string[], room?: number): Promise<Bounded>;
  /** For a write or external tool, the lane and the user's setting it would run under, asking him nothing: the record of a call a limit kept from starting. */
  permissionOf?(call: GateCall): Promise<CallPermission | undefined>;
  /** Calls of a write tool that ran without failing so far, by any agent of the run: the same call again after one is not a loop. Absent: none counted. */
  writes?(): number;
  /** Whether a call of `tool` that ran without failing is one of those writes. */
  writing?(tool: string): boolean;
  /**
   * The line an answer of this call is turned into where the rescue lets it go (release 3.2.2's
   * means, section 2.3): the door's line and outline, naming the file its whole stands in, with the
   * size and outline of what that file holds, and the file each of its pictures is kept in beside it;
   * and that file. `size`: the answer as the request counts it, its pictures among it (`AnswerSize`),
   * which is what the door weighs. Absent, or undefined: no line would be true of it (among them an
   * answer whose pictures could not all be kept), and it stays as it is.
   */
  door?(call: GateCall, text: string, size: AnswerSize, scale?: number): Promise<{ text: string; path: string } | undefined>;
  /** What the agent is told when the rescue turned answers into their lines, each by its name and the file its line names. Absent, or undefined: nothing is told. */
  rescued?(items: readonly { name: string; path: string }[]): Promise<string | undefined>;
  /**
   * The line a thing handed to this agent by name stands as where it is past the door for every tool
   * (its outline under it, its whole kept where the agent may read it); `atHand`: it stands at hand in
   * the agent's window; `ratio`: the characters to a token its fixed context is laid at, so that what
   * is laid again of a thing that has not changed is the same bytes. Absent, or undefined: it is given whole.
   */
  attached?(name: string, text: string, atHand: boolean, ratio?: number): Promise<string | undefined>;
}

/** An answer's size as the request counts it: its tokens, its pictures among them at `tokens.pictureTokens` each, and the pictures it holds. */
export interface AnswerSize {
  tokens: number;
  pictures: readonly ImageContent[];
}

/** What one model call is sent with besides its messages, decided in pi's request hook before that request alone. */
export interface CallSettings {
  /** The model the call is made on; absent: the agent's own. */
  model?: Model<Api>;
  /** The effort the call is made with; absent: the agent's own. */
  effort?: ModelThinkingLevel;
  sampling?: Sampling;
  /** The longest answer the call may give, in tokens. */
  maxTokens?: number;
}

/** What every model call of an agent is made on, from the settings: how its tokens are estimated, the least room an answer is given, how its run's own controls stand where its definition sets none, and its definition's own sampling. */
export interface CallTerms {
  /** Characters per token on a connection that has reported no call (`tokens.charsPerToken`). */
  charsPerToken: number;
  /** The tokens a picture counts as in every count of the harness's, whatever the characters to a token (`tokens.pictureTokens`). */
  pictureTokens: number;
  /** The ratio each connection's own reports show (`model/ratio.ts`): asked before `charsPerToken`, and told each call its provider reported. Absent: every count is at `charsPerToken`. */
  ratios?: ConnectionRatios;
  /** The least room an answer is given (`limits.minAnswerTokens`): with less left under a limit, no call is made. */
  answerFloor: number;
  /** What a token read again from a provider's cache counts for against every limit on tokens sent (`limits.cachedWeight`); absent, in full. */
  cachedWeight?: number;
  /** An answer's tool calls that run at once where the definition sets none (`limits.toolsAtOnce`); absent, all of them. */
  toolsAtOnce?: number;
  /** The same call with the same arguments this many times in a row, nothing written between, ends the run (`limits.repeats`); absent, never. */
  repeats?: number;
  /** Its own sampling, as its files set it for its run (`RunMeans.sampling`), on each call whose settings give none. */
  sampling?: Sampling;
  /** How a call that failed is made again (`calls.retries` and the settings beside it); absent, never. */
  retry?: RetryTerms;
  /** Deferred execution policy from settings (`calls.deferred*`), read for background runs (`4.111`). */
  deferred?: {
    enabled: boolean;
    connections: Readonly<Record<string, "on" | "off" | null>>;
    window?: "15m" | "1h" | "24h";
    waitMs: number;
    pollMs?: number;
  };
}

/** Which call is about to be made, for deciding its settings. */
export interface CallRequest {
  agent: AgentRef;
  /** The agent's call number, from 1. */
  call: number;
  /** The agent's own model's id. */
  model: string;
}

/**
 * Keeps what a call is sent, where the user's setting asks for it (`trace.requests`): given the
 * call's number, its messages as sent, the agent's opening block among them (none when it has
 * none), and the names of the tools it declared, the path of the file they are kept in, which the
 * call's `call_started` names; undefined when this call's are not kept. With `refused`, the call's
 * request was refused under its provider's policy: it is kept whole, apart from the requests kept,
 * where `trace.keepRefused` asks it, and the path names the file for the refusal's `call_failed`.
 */
export type KeepRequest = (call: number, messages: readonly Message[], opening: Message | undefined, tools: readonly string[], refused?: RefusedRequest) => string | undefined;

/** What is known of a refused request, kept with it: the provider's words, the category it gave where one reached RPH, and the connection and model it was sent to. */
export interface RefusedRequest {
  words: string;
  category?: string;
  connection: string;
  model: string;
}

/** What an agent's calls go on: its model, the stream function its calls go through, the connection's name for the trace, the effort its requests are made with, and the level that effort was set to, for the record. */
export interface RunsOn {
  model: Model<Api>;
  streamFn: StreamFn;
  /** The model its next call goes on as its connection stands now (`AgentModel.next`); absent: always `model`. */
  next?: () => Promise<NextModel>;
  connection: string;
  thinkingLevel?: ModelThinkingLevel;
  effortSet?: Effort;
  canDefer?: boolean;
}

/** A stretch of a request by the part it is (`call_started.parts`), before its tokens: its part, which one, and its characters. */
export interface PartSize {
  part: RequestPartKind;
  name?: string;
  chars: number;
}

/** What the runner made a message it put in an agent's work for: what it was started or continued with, a rule's text, a reminder or notice of RPH's own, a summary of its older work. */
export type MadePart = Extract<RequestPartKind, "brief" | "rule" | "reminder" | "summary">;

/**
 * What a message of a request is, as the harness that placed it tells it apart: its part (and which
 * one), and the named pieces of other parts it holds, each with its characters, in order. What the
 * pieces leave of the message is its part's own.
 */
export interface Described {
  part: RequestPartKind;
  name?: string;
  pieces?: readonly PartSize[];
}

/**
 * Tells apart a message of an agent's request (`harness/parts.ts`), given what the runner made it for
 * where it made it; undefined for a message it does not know, which the runner then tells apart by its
 * role and by what it made it for. Asked once a message: its answer holds for every request that
 * carries the message.
 */
export type DescribeMessage = (message: Message, made: MadePart | undefined) => Described | undefined;

/**
 * The run's point before each of an agent's requests: the agent's window changes and rescue before
 * each request, and rescue on a refusal as too long.
 */
export interface RequestPoint {
  /** The model's window, in tokens; absent where nobody knows it. */
  window?: number;
  /** The tokens kept free for the answer: the reserve's setting. */
  reserve: number;
  /** What to put in place before the request goes out: nothing, or spans of `request.messages` with what stands in their place. */
  check(request: PendingRequest): Promise<readonly RequestSpan[] | undefined> | readonly RequestSpan[] | undefined;
  /** Rescue on a refusal as too long: turns large answers into their lines and says whether the rescued request now fits its room. */
  rescue?(request: PendingRequest): Promise<{ spans: readonly RequestSpan[]; fits: boolean } | undefined>;
  /** Notifies the window when Pi Durable's compaction replaced older work with a summary. */
  adopted?(fixed: readonly Message[], work: readonly Message[]): void;
  /** Notifies the window when a message of fixed context (e.g. `session:carry`) was replaced. */
  replaceFixed?(replaces: Message, message: Message): void;
  /** What the agent's window kept whole since this was last asked, taken out: what its loop keeps with the next change it writes to its conversation's record, or alone. None: nothing new. */
  kept?(): KeptHeld | undefined;
}

/** The user's compaction settings for an agent's conversation (`compaction.*`). */
export interface CompactionTerms {
  reserveTokens: number;
  keepRecentTokens: number;
  keepRecentShare: number;
  backgroundTokens: number;
  overflowTries: number;
}

/** Durable task-scoped key/value memo across restarts (`HookApi.memo`, `Q12`). */
export interface CompactionMemo {
  get<T extends JsonValue>(name: string): Promise<T | undefined>;
  set(name: string, value: JsonValue): Promise<void>;
}

/** Metadata for a net compaction (`4.51 (e)`): threshold passed, piece names being summarized, their combined tokens, and the `net_before` / `net_done` words. */
export interface NetCompactInfo {
  at: number;
  names: readonly string[];
  tokens: number;
  netBefore: string;
  formatDone(summaryTokens: number): string;
}

/** Plan for a net compaction (`4.51 (e)`), either mid-work (blocking before next call) or at close (idle after stretch ends). */
export interface NetCompactPlan {
  /** Entry ID of the first kept entry (the boundary where Pi Durable cuts). */
  firstKeptEntryId?: number;
  /** Latest entry ID of the last summarized piece, used when summarizing all earlier pieces so the cut lands on the first candidate after it. */
  afterEntryId?: number;
  mode: "work" | "close";
  info: NetCompactInfo;
}

/** What a seat's `beforeCompact` hook hands the runner's compaction handler (`4.86`). */
export interface BeforeCompactInput {
  /** RPH's reason mapped from Pi's trigger and whether the compaction blocks the run. */
  reason: "would-not-fit" | "background" | "refused" | "asked";
  /** Pi's own trigger reason. */
  piReason: "manual" | "threshold" | "overflow";
  /** True when the generation waits for this compaction; false for a background compaction. */
  blocking: boolean;
  /** The run's fixed context at the front (re-laid verbatim in `model` before `carriedRun(summary)`). */
  start: readonly Message[];
  /** Prior summary text when compacting on top of an earlier `pi.compaction` entry. */
  prior?: string;
  /** The run's own older work entries being summarized (after `start` and any prior summary, before `firstKept`). */
  work: readonly Message[];
  /** Current total request size in tokens before compaction. */
  before: number;
  /** The model's context window (0 or undefined if unknown). */
  window?: number;
  /** Fork the conversation at its newest entry for a save call (`Q10`). */
  forkSave(): Promise<WorkMaker | undefined>;
  /** Durable task-scoped memo across restarts (`Q12`). */
  memo: CompactionMemo;
  /** Aborts if the compaction task or run is stopped/closed. */
  signal?: AbortSignal;
  /** Present when this compaction was triggered by the net (`sizes.compactAtWorkTokens` / `sizes.compactAtCloseTokens`). */
  net?: NetCompactInfo;
  /** Room ceiling (`WorkOptions.room.tokens`) when weighing a start that goes on from earlier work: if the uncompacted tail alone already exceeds it, summarizing older work cannot make the start fit. */
  roomTokens?: number;
}

/** What the runner's compaction handler answers to `beforeCompact`: decline, or a summary with RPH's model messages and metadata. */
export type BeforeCompactDecision =
  | { kind: "decline"; madeRoom?: boolean; earlierUpdated?: { replaces: Message; message: Message } }
  | { kind: "summary"; summary: string; model: Message[]; data: JsonObject; before: number; reason: "would-not-fit" | "background" | "refused" | "asked"; earlierUpdated?: { replaces: Message; message: Message } };

/** Compaction hooks wired onto a conversation's `LoopOptions` when the agent's run compacts on Pi. */
export interface LoopCompaction {
  terms: CompactionTerms;
  beforeCompact(input: BeforeCompactInput): Promise<BeforeCompactDecision>;
  /** Called at the gate when Pi's `CompactionEntry` becomes the conversation's active head. */
  adopted(info: { headId: number; fixed: Message[]; work: Message[]; data: JsonObject }): void;
  /** Called when a background compaction's summary write was dropped stale without being placed. */
  unplaced(info: { reason: "background"; of: "turns" | "run"; before: number }): void;
}

/** What a window kept whole (`RequestPoint.kept`): its state, whether only the sizes of answers changed since it was last kept, and the point of the agent's work it was kept at, where its work can be gone back to. */
export interface KeptHeld {
  state: JsonObject;
  sizesOnly: boolean;
  at?: number;
}

/**
 * The owner's hand on a run (§14 Live, C-19), the same for every agent of it. A run that is held
 * makes no further request until it is let go; what the owner said goes to its main agent at its
 * next request, as his words. The runner asks at the point before each request. None: nothing waits.
 */
export interface RunHold {
  /** Whether the run is held now. */
  readonly held: boolean;
  /** Why it is held now: the owner's pause, every job held, or a job's ask point; none where it is not held. */
  readonly reason?: "paused" | "all" | "asking";
  /** Settles once the run is not held, at once where it is not; settles too when `signal` aborts. */
  until(signal: AbortSignal): Promise<void>;
  /** What the owner said to this agent since it last asked, in the order he said it, taken out: only the run's main agent is given any. */
  said(agent: AgentRef): string[];
  /**
   * The hold of one agent of the run besides the run's own: a standing session's, by its key, which
   * the owner pauses apart from the run (`LiveApi.pauseSession`). Asked at each request after the
   * run's own; undefined where nothing holds that agent apart.
   */
  agent?(agent: AgentRef, scope: RunScope): RunHold | undefined;
}

/** A request about to go out, as the run's point is shown it. */
export interface PendingRequest {
  agent: AgentRef;
  /** The agent's call it would be, from 1. */
  call: number;
  /** Its messages as they would go: the opening block, the run's fixed context, then the agent's own work. */
  messages: readonly Message[];
  /** Where the run's fixed context lies in `messages`, from `from` up to `to`: after the opening block (when there is one), before the agent's own work. */
  context: { from: number; to: number };
  window: number | undefined;
  reserve: number;
  /** What the request weighs, in tokens, by the model layer's own estimate. */
  tokens: number;
  /** The provider's words, when it refused this request as too long. */
  refused?: string;
  /** Aborts when the work stops or reaches a limit: a call of the point's own ends with it. */
  signal: AbortSignal;
  /** The call the agent's work under way hangs under, for a sub-agent: what the point's own records name. */
  parent?: ParentCall;
}

/**
 * Messages that stand in place of a span of the request the run's point was shown, from `from` up to
 * but not including `to`. It lies in the run's fixed context or in the agent's own work, never
 * across the two, never over the opening block, and in the agent's own work it never parts a tool
 * call from its result. What is put in place holds for the run's later requests.
 */
export interface RequestSpan {
  from: number;
  to: number;
  messages: readonly Message[];
}

/** The limits a user sets for one agent's work (§10.11). Each absent is no limit. */
export interface AgentLimits {
  calls?: number;
  tokensIn?: number;
  tokensOut?: number;
  /** Wall time, in milliseconds. */
  time?: number;
  /** The prompt of one call, as estimated before it is sent. */
  callTokensIn?: number;
  /** The answer of one call. */
  callTokensOut?: number;
  /** One call's wall time, in milliseconds, apart from the model layer's silent wait. */
  callTime?: number;
  /** Its answers that call tools. */
  toolRounds?: number;
  /** The tool calls one answer may make: the calls past it are answered and not run. */
  toolsPerAnswer?: number;
  /** An answer's tool calls that run at once (absent: the setting's); one more waits for a place. */
  toolsAtOnce?: number;
  /** For a sub-agent: the messages it may be sent after its first answer; one past it is answered and it is not run. */
  messages?: number;
}

/** How one stretch of an agent's work ended. */
export interface AgentOutcome {
  agent: AgentRef;
  status: AgentStatus;
  /** For `limit`: which. */
  limit?: LimitHit;
  /** For `failed`: the model's or the runner's words. */
  error?: string;
  /** For `failed`: whether the model's provider failed, or RPH's own work around it. */
  failure?: "model" | "harness";
  /**
   * For a `failed` model: what broke its last call, and how many times that call was made in all, its
   * retries and any on the connection for refusals among them; for `refused`, the category the
   * provider gave where one reached RPH and the connection the last try was made on.
   */
  broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string };
  /** For `failed`: a start that goes on from earlier work whose first request was past its room once its point had done its work (`WorkOptions.room`), not sent; its size and the room. `error` says so in the words of a start refused for its size. */
  tooLarge?: { start: number; room: number };
  /** The text of its last message: a sub-agent's answer. Empty when it stopped first, or when its last call broke off. */
  text: string;
  /** For `limit` and `stopped`: what it had done by then: how many of its tool calls had finished, and the text of its last whole message (empty where it wrote none). */
  worked?: { tools: number; wrote: string };
  /** For `asked`: the question, as its tool gave it. */
  question?: JsonValue;
  usage: Usage;
}

/**
 * A model call's key in its run: the run, its agent's handle there and the call's number in that
 * agent's work (`call_started.call`). The number goes on from the highest its conversation's record
 * holds when a run is taken up after a restart, so no number is used twice in a run, and each book of
 * spend counts a call once by its key.
 */
export interface CallKey {
  run: string;
  agent: string;
  call: number;
}

/** A call key as one string, for a set of the keys a book counted. */
export function callKeyText(key: CallKey): string {
  return JSON.stringify([key.run, key.agent, key.call]);
}

/**
 * A call of a run that a restart cut off, as its conversation's record keeps it (`durable/spent.ts`):
 * its key, its agent, what its calls were for, the connection and model it went out on, when it was
 * made (its answer's time), and what it spent, as the books count it. `cutShort`: its answer stopped
 * before its end (cut by the restart, a stop or a rule), so its count is what its stream last said.
 */
export interface RunCall {
  key: CallKey;
  agent: AgentRef;
  operation?: AgentOperation;
  connection: string;
  model: string;
  at: number;
  usage: Usage;
  cutShort?: true;
}

/** The highest call number of each agent's (by its handle) that a book of a run has counted. */
export type CallsThrough = Readonly<Record<string, number>>;
