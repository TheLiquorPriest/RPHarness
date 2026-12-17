// The agent runner: one agent on a seat's work (§13.2, §13.3), whose run is Pi Durable's, with what RPH adds as the extension of that run.
// Per request, in pi's request hook (`prepareRequest`): the run's point before it, which may put
// something in place of part of what the request carries, and is asked again when the provider
// refuses the call as too long (§11); the request's context, the same for every request of the work
// (§10.2): the opening block with the agent's tools, the run's fixed context (a lead's prompt, what
// its session carries and its briefing; a sub-agent's or a job's brief), then the agent's own work,
// which alone is pi's transcript; and the call's model, effort, sampling and longest answer, decided
// for that request alone. Also per request: the user's limits, and the agent's session, which pi
// hands every request so the provider's cache knows it. Per tool call, at the moments pi
// offers for them (§13.3; on a seat, Pi's tool task: `LoopCalls`): before the call, the run's limits
// (no tool starts once one is reached, and the work ends at it) and the gate (the host's switches,
// the user's permission and word, the rules on the arguments), whose refusal or hold is the call's
// answer in the tool's place; after it, the rules on the result, the bound on what the model reads
// of the call, and whether a question ends the work; and the runner's words for a call the engine
// answered itself. A tool found through `tool_use` goes through the same steps under its own name
// (`runAs`): its arguments checked against its own schema, then before and after it. A stop waits neither on a tool
// nor on the gate. Per message: the text to the reply as it streams, rules on what is written (stop
// the call, drop what was not shown, go on), the moment each tool call began to be written, and at
// the moment the work would end, the rules due then as follow-ups. A message that makes no tool call
// ends the work, unless a rule is due then. A call that failed is made again where trying again can
// help, as the settings say: what the broken call produced leaves the transcript, and the next try
// goes on from the end of what the player was shown. Each try is an attempt of Pi Durable's one run
// of the conversation, whose `onFailedAttempt` asks this runner what follows a failed try: its wait
// is Pi's durable sleep, so a restart keeps it, and the line the next try goes on under is that
// try's input in Pi's record; a refused call is carried to the connection for refusals by
// configuring the conversation inside the same run; a rule's cut ends the call alone, and the run
// goes on under the rule's line. Pi fixes in its code whether a failure is tried again and how its
// wait grows, and asks no hook; the hook is given to Pi by a patch of the pinned package, and the
// policy it answers by (`model/failure.ts`) is the user's settings. Every event goes to the
// run's trace with the agent and the run it belongs to, and every time the runner writes is the
// host's clock's; after a stop, nothing but the agent's end. Its start says what its calls are for
// (`operation`) and what it was handed; each call's start, its request by part (each message
// measured once, the harness telling apart what it placed); each call's end, what it asked of the
// provider's cache, and whether it read nothing of a front the agent had sent before, and why.
//
// No text reaches a model that did not come from a file or from the request: where pi would answer a
// call in its own words (a tool it does not know, arguments that do not fit or are not JSON,
// arguments cut short by the length limit, a call its hook blocked, a tool or the gate that threw),
// the call is answered with the runner's texts or the gate's instead, which the harness reads from
// files. A text the file does not have leaves the answer empty.
import type { ToolAdmission } from "../contract/tools";
import { privateTool, toolProjection } from "./private-tools";
import type { StreamFn } from "../model/source";
import type { AgentEvent, AgentRequestUpdate, AgentToolResult, AgentTurnContext, AgentTurnDecision } from "./types";
import { calculateCost } from "@earendil-works/pi-ai/models";
import { evaluateCacheWarming } from "@earendil-works/pi-ai";
import { contentText, createAssistantMessageEventStream, createInitialSystemMessage, getCurrentTools, isContextOverflow, toToolDeclaration, type Api, type Tool, type AssistantMessage, type AssistantMessageEventStream, type Message, type Model, type ModelThinkingLevel, type SimpleStreamOptions, type SystemMessage, type TextContent, type ToolCall, type ToolResultMessage, type TranscriptContext, type Usage as PiUsage, type UserMessage } from "@earendil-works/pi-ai";
import type { ConversationId, RetryDecision, TaskId, ToolPark } from "@earendil-works/pi-durable";
import type { TelemetrySpan } from "@earendil-works/pi-telemetry";
import type { AgentOperation, AgentRef, CacheLifetime, CacheMark, CallBreakPoint, CallCache, CallFailureKind, CallPermission, CallRefusal, Effort, JsonObject, JsonSchema, JsonValue, LimitHit, LimitName, PartSpend, ReaderSource, RequestPart, RequestPartKind, RuleAction, SentItem, TodoItem, ToolContent, ToolCtx, ToolResult, TraceEvent, Usage } from "../contract";
import type { PromptPart } from "../files/api";
import type { SaidData } from "../durable/said";
import type { InboxEntry } from "../standing/inbox";
import { askedWaitOf, factsOn, failureOf, retried, retriesOf, retryWait, type CallFailure, type FailureFacts } from "../model/failure";
import type { CacheShape, LayerEvent, LayerOptions, NextModel } from "../model/source";
import { charsFor, charsTokens, estimateAt, estimateOf, promptChars, promptTokens, type ProviderCount, requestTokens, tokensOf } from "../model/tokens";
import { ratioOn } from "../model/ratio";
import { type ToolChanges, toolChangesOf } from "../model/tool-changes";
import { addUsage, Budget, countLimit, emptyUsage, type Left, type Room, usageOf } from "./budget";
import { type CallStamp, stamp, stampOf } from "../durable/spent";
import { PlaceLine } from "./line";
import { check, handedOnly, type Misfit } from "./check";
import type { ChannelMarks, TextChannel } from "./channel";
import type { Fired, Judged, Judgment, QuestionRules, RunEndRules, StreamFired, StreamRules } from "./rules";
import { type Counting, type ParentCall, type RunTrace, thinkingSummaryOf } from "./trace";
import type { AgentLimits, AgentWork, AgentOutcome, BeforeCompactDecision, BeforeCompactInput, Bounded, CallAnswer, CallBefore, CallCounts, CallEnding, CallPass, LoopCalls, LoopCompaction, LoopHeldTool, CallRequest, CallSettings, CallTerms, DescribeMessage, GateAfter, GateBefore, GateCall, GateHold, HelperSubmit, Joins, KeepRequest, LoopClock, WorkMaker, LoadedTools, LoopOpening, LoopOptions, LoopTool, LoopToolCtx, LoopToolResult, MadePart, NetCompactPlan, PartSize, PendingRequest, RequestPoint, RequestSpan, RunHold, RunsOn, SpentAside, ToolGate } from "./types";
import { isCutOff, isEmptyAnswer } from "./types";
import { sentOf } from "../durable/edits";
import type { RunCompactor } from "../sessions/compact";

/** Sentinel error thrown from `#gate` when an asked overflow compaction placed no summary and rescue made no room: ends the stint cleanly as provider-refused (`failure: "model"`). */
class ProviderRefused extends Error {
  constructor(message: string) {
    super(message);
  }
}

/** Normalizes `RunnerOptions.opening` / `instructions` into the `LoopOpening` stored in Pi's `SystemEntry` `sections`. */
function loopOpeningOf(o: Pick<RunnerOptions, "instructions" | "opening">): LoopOpening {
  if (o.opening !== undefined) return o.opening;
  const trimmed = o.instructions?.trimEnd() ?? "";
  return { first: true, baseline: trimmed.trim() === "" ? [] : [{ key: "opening", text: trimmed }] };
}

/** The joined baseline text of a `LoopOpening`, matching Pi's `getSystemMessageText` byte-for-byte. */
function openingTextOf(opening: LoopOpening): string {
  return opening.baseline
    .map((s) => s.text.trimEnd())
    .filter((t) => t.trim() !== "")
    .join("\n\n");
}

/** The opening block a runner lays first in every request: its instructions and the tools it declares, as pi-ai lays them. Undefined where it has neither. */
export function openingBlock(instructions: string | undefined, tools: readonly LoopTool[]): SystemMessage | undefined {
  return createInitialSystemMessage(instructions, tools.map(({ name, description, parameters }) => toToolDeclaration({ name, description, parameters })));
}

/**
 * What an agent's first request comes to, by the count its runner weighs every request at
 * (`requestTokens` of the request as it is sent): its opening block, its fixed context (a writer's
 * prompt and its brief among it), what it starts with, and a prefilled start after them. The one
 * count a fresh start of an agent is checked against before the agent is made (`AgentRunner.startTokens`
 * for one already made); a start that goes on from earlier work is weighed as its first request is
 * about to go (`WorkOptions.room`).
 */
export function firstRequestTokens(o: Pick<RunnerOptions, "instructions" | "opening" | "tools" | "context" | "prefill" | "terms">, start: readonly Message[], charsPerToken: number): number {
  const loopOpening = loopOpeningOf(o);
  const text = openingTextOf(loopOpening);
  return requestOf(openingBlock(text === "" ? undefined : text, o.tools ?? []), loopOpening.first, o.context ?? [], start, o.prefill, charsPerToken, o.terms.pictureTokens);
}

/** A first request's tokens, from its parts as a runner lays them. */
function requestOf(opening: SystemMessage | undefined, first: boolean, context: readonly Message[], start: readonly Message[], prefill: Message | undefined, charsPerToken: number, pictureTokens: number): number {
  const request = first
    ? [...(opening !== undefined ? [opening] : []), ...context, ...start, ...(prefill !== undefined ? [prefill] : [])]
    : [...context, ...(opening !== undefined ? [opening] : []), ...start, ...(prefill !== undefined ? [prefill] : [])];
  return requestTokens(request as Message[], charsPerToken, pictureTokens);
}

/** The limits a model call a tool makes is held to, as the agent's own calls are: on calls, and on tokens sent, written, and both. */
const SPENT_LIMITS: readonly LimitName[] = ["calls", "tokensIn", "tokensOut", "tokens"];

/** Texts the runner sends a model. Each comes from a file; one that gives undefined leaves its answer empty. */
export interface RunnerTexts {
  /**
   * `.prompts/continue-after-rule.md`, filled with what the player was shown (`shown`, empty where
   * nothing was) and how the reply is marked on the agent's connection (`form`, and in the tag form
   * `tags`): the line an agent goes on under after a rule stopped its call. The rule's own text comes
   * just before it.
   */
  continueAfterRule(fields: { shown: string } & Partial<ChannelMarks>): string;
  /**
   * `.prompts/continue-after-break.md`, filled as `continueAfterRule` is: the line an agent goes on
   * under when a call to its model broke off once the player had been shown some of the reply, and
   * the call is made again. Absent or empty, the call is made again as it was.
   */
  continueAfterBreak?(fields: { shown: string } & Partial<ChannelMarks>): string;
  /** The answer to a call of a tool the agent does not hold. */
  notFound?(fields: { tool: string }): string | undefined;
  /** The answer to a call of a tool the agent does not hold but can reach: not in its own list, and called through `tool_use` by that name (`RunnerOptions.reachable`). */
  notHeldReachable?(fields: { tool: string; loads?: true }): string | undefined;
  /**
   * The answer to a call whose arguments do not fit what its tool takes: what was sent, and the
   * tool's parameters, both as JSON, and each argument that did not fit and why, as pi's check found
   * them. `unparsed`: what was sent was not JSON at all (`arguments` is then the text as sent), so
   * nothing of it could be checked and no argument is named.
   */
  invalid?(fields: { tool: string; arguments: string; parameters: string; misfits: Misfit[]; unparsed?: true }): string | undefined;
  /** The answer to a call in a message that hit its length limit, whose arguments may be cut short. */
  cutShort?(fields: { tool: string }): string | undefined;
  /** The answer to a call whose tool threw. The error's own words go to the trace, never to a model. */
  failed?(fields: { tool: string }): string | undefined;
  /** The answer to a call the work stopped before it finished (a stop, or a limit), kept so the agent can be continued: it may have done its work, or not. */
  unfinished?(fields: { tool: string }): string | undefined;
  /** The answer to a call a spent limit kept from starting (R-194): it never started. */
  notStarted?(fields: { tool: string }): string | undefined;
  /** The answer to a call past the count of tool calls one answer may make (`limits.toolsPerAnswer`): it is not run. */
  pastAnswerCount?(fields: { tool: string; max: number }): string | undefined;
  /** The answer to an `agent_message` past the sub-agent's count of messages after its first answer (`limits.messages`): it is not run. */
  pastMessageCount?(fields: { agent: string; max: number }): string | undefined;
  /** What the owner said to the run's main agent, as the agent is given it: his words marked as his. Absent, the words go in bare. */
  said?(fields: { words: string }): string | undefined;
  /** Added to the answer of a call that sent arguments its tool's file leaves out (`LoopTool.leftOut`), which were dropped before it ran: the tool, and those arguments' names. */
  leftOut?(fields: { tool: string; arguments: string }): string | undefined;
  /** Added to the answer of a call whose pictures were fitted to what its model takes (`CallEnding.pictures`): the tool, the pictures it holds now and those left out, each where above nought. */
  picturesFitted?(fields: { tool: string; fitted?: number; left?: number }): string | undefined;
}

export interface RunnerOptions {
  /** Private Pi hooks. No scope or operation is accepted from tool arguments. */
  evidence?: {
    attach?(work: AgentWork): void;
    begin: import("../evidence/request").BeginRequest;
    admit: import("../evidence/tools").Admit;
    cancel?(task: TaskId): Promise<void>;
    privateTool?(name: string): boolean;
    reader?: import("../evidence/reader").SelectReader;
    edit?(request: { messages: readonly Message[]; spans: readonly RequestSpan[]; from: number; to: number }): Promise<void>;
    result?(call: GateCall, result: ToolResult, visible: readonly ToolContent[], admission: ToolAdmission): Promise<void>;
  };
  agent: AgentRef;
  /** The run it works in; every agent of the run shares it. */
  trace: RunTrace;
  model: Model<Api>;
  /** The model call: the model layer's, or a scripted model's. */
  streamFn: StreamFn;
  /** The model its next call goes on as its connection stands now (`AgentModel.next`): what its loop's conversation is configured to before that call. Absent: always `model`. */
  next?: () => Promise<NextModel>;
  /** The connection the model is reached through, for the trace. */
  connection: string;
  /**
   * Its own session (§13.4): for the trace, and on every request it makes, so the provider's cache
   * knows the session (OpenAI's prompt cache key; Anthropic's message threads where a connection
   * turns them on, let go when the model layer is told the session ended, `ModelLayer.ended`).
   */
  session: string;
  /**
   * The session its requests name to the provider's cache, where that is another agent's: a fork
   * names its caller's, so the provider's cache serves it what the caller sent (series 1.2's plan,
   * its section 7.3), while its own (`session`) is its trace's and its file's. Absent: its own.
   */
  cacheSession?: string;
  /** The effort each request is made with, where its settings give none. */
  thinkingLevel?: ModelThinkingLevel;
  /** The level its effort is set to (its definition's, a setting's or its connection's), which its model is sent, or the nearest it has (`thinkingLevel`) where it has none so high: for the record. */
  effortSet?: Effort;
  /** Its instructions, as its definition and the files it reads give them: with its tools, the opening block every request carries first. */
  instructions?: string;
  /** Structured opening sections stored in Pi's `SystemEntry` `sections` (over `instructions`). */
  opening?: LoopOpening;
  /**
   * The run's fixed context (§10.2), which every request carries right after the opening block and
   * ahead of the agent's own work: a lead's prompt, what its session carries and its briefing; a
   * sub-agent's or a job's brief. The same for every request of its work, but where the run's point
   * puts something in place of part of it.
   */
  context?: Message[];
  /**
   * A prefilled start the model goes on from (§10.2), laid after the agent's own work in each request
   * of a stretch that holds no answer of the model's yet, and kept in neither its transcript nor its
   * fixed context: a standing writer's, whose session keeps no turn's prompt.
   */
  prefill?: Message;
  tools?: LoopTool[];
  /** Whether a tool it does not hold is within its reach through `tool_use`, by its name: a call of it by name is answered so. None: no name is. */
  reachable?(name: string): boolean;
  /** The size of its fixed list as declared, in tokens, and the user's `tools.fixedTokens`, which its start record says (a lead's). */
  listSize?: { tokens: number; most: number };
  texts: RunnerTexts;
  /** The model, effort, sampling and longest answer of each model call, decided before that request alone. */
  settings?(request: CallRequest): CallSettings | undefined;
  /** The run's point before each request (window changes and rescue). None: each request goes out as set, and nothing waits. */
  point?: RequestPoint;
  /** Pi Durable compaction for this agent's run (`4.86`). Absent on uncompacted runs (`Q9`). */
  compaction?: RunCompactor;
  /** Overflow retry limit for unit tests using a custom `point` without `compaction`. */
  overflowTries?: number;
  /** Its own limits, counted afresh for each stretch of its work (each a `delegate` or an `agent_message` starts); the run's limits (`turn`) count over all of them. */
  limits?: AgentLimits;
  /** The budget it counts against besides its own: its turn's or its job's, with every budget above that one. */
  turn?: Budget;
  /** How its calls' tokens are estimated, the least room an answer is given, and its definition's own sampling. */
  terms: CallTerms;
  stream?: StreamRules;
  runEnd?: RunEndRules;
  /** The rules `at: after-message`, asked after each message that made tool calls: their texts go in with the next call. */
  afterMessage?: RunEndRules;
  /** The rules `at: run-start`, asked as a stretch of work starts from a brief or its first messages: their texts go in with its first call, after what starts it, so the opening the cache holds is as it was. */
  runStart?: RunEndRules;
  /** The `question:` rules, put to a judging model about each message it finishes. */
  questions?: QuestionRules;
  /** What is asked around each of its tool calls: permissions, rules, the bound on what the model reads. None: each call simply runs. */
  gate?: ToolGate;
  /** Where its text goes as it streams, when it writes the reply. */
  channel?: TextChannel;
  /** Keeps what its calls are sent, where the user's setting asks for it; none keeps nothing. */
  keep?: KeepRequest;
  /**
   * What is handed to it again before a request, once it has made a call (a file pinned for it that
   * changed since it was handed it, 4.103): a message that goes into its work after all its work so
   * far, so that the start of its requests does not move; none where nothing is.
   */
  again?(): Promise<Message | undefined>;
  /** A judging model's run (§5.4): the question rule it answers and the agent whose message it judges, which its start record names. */
  judges?: { rule: string; agent: string };
  /** What its calls are for, which its start record names and its run's usage is split by (`agent_started.operation`); none in a runner made bare. */
  operation?: AgentOperation;
  /** The purpose it was started for, where one is known, which its start record names (`agent_started.for`). */
  purpose?: string;
  /**
   * Hands a reader a question of this agent's with what a tool of its read (plan 3.2 §7.4), which
   * each of its tool calls is given as `ToolCtx.reader`. None: its tools are given no reader; and a
   * reader's own calls are given none, since a reader hands no question on.
   */
  reader?(ctx: ToolCtx, question: string, sources: readonly ReaderSource[]): Promise<LoopToolResult>;
  /**
   * What the run knows of this agent's requests that the model layer places its cache marks by
   * (plan 3.2 §5.1), asked at each call: whether the chat is in play, and the texts a mark at the
   * shared front goes by. None: its requests take pi-ai's marks as placed. Whether the agent still
   * works, which a warm read is made by, and whether it makes one call, the runner says itself.
   */
  cache?(): Pick<CacheShape, "inPlay" | "front"> | undefined;
  /**
   * Its conversation is read again after its work ends (the turn's lead, the turn's writer, a standing
   * session's stretch), whether or not it holds a tool: its requests ask of the cache what the settings say.
   * Absent: an agent that holds no tool makes one call (`CacheShape.oneCall`).
   */
  readAgain?: boolean;
  /**
   * Whether a warm read of its request is still made once the stretch of its work that sent it has
   * ended (the turn's writer between its stretches), asked when the read falls due. Absent: only
   * while that stretch is under way.
   */
  warmBetween?(): boolean;
  /**
   * Tells apart the messages the harness placed in its requests (`harness/parts.ts`), for each call's
   * parts (`call_started.parts`). None: each message is told apart by its role and by what the runner
   * made it for.
   */
  describe?: DescribeMessage;
  /**
   * His hooks at the moment the work would end (§5.4 "Hooks", §13.3 l.1458), asked once a stretch:
   * a hook's block gives its reason, which goes in as a follow-up, and the agent gets one more call
   * under its limits. None: nothing is asked.
   */
  atRunEnd?(): Promise<string | undefined>;
  /** The loop its work runs on: a seat's, over a conversation pi durable keeps or holds in memory (`src/durable/`). */
  loop: WorkMaker;
  /**
   * What its calls go on once one was refused under its provider's policy and its retries are spent
   * (`calls.refusalFallback`): another connection, its model, its effort; or why none could be had.
   * Asked once in the agent's life: from then on every call of its goes there. None: a refused call
   * whose retries are spent ends the work.
   */
  /** Whether this run's calls may ask for a lower-price deferred answer when nothing waits right away (`4.111`). */
  deferred?: boolean;
  /** Per-agent definition deferred override (`config.yml` `deferred`), resolved for this run (`4.111`). */
  agentDeferred?: "on" | "off";
  /** Whether the initial underlying model/provider supports `fetchDeferred` (`AgentModel.canDefer`). */
  canDefer?: boolean;
  /** Optional job clock pause callback (`pauseClock`), paused while a deferred call waits in `poll` (`4.111 (d)`). */
  pauseClock?: () => () => void;
  fallback?(): Promise<RunsOn | { error: string }>;
  /** The child's place gate (`limits.turn.agentsAtOnce` and `limits.chat.agentsAtOnce`) asked at `beforeTurn`. */
  placeAt?: () => { until: Promise<void> } | undefined;
  /** Called when a run left parked by a restart is taken up (`Seat.run`) to resume live parked helpers. */
  resumeParked?: () => Promise<void>;
  /** Called when a parked tool call of this agent is aborted while parked (`ToolRegistration.cancel`). */
  cancelParked?: (callId: string, tool: string, taskId: TaskId, checkpoint: JsonValue | undefined) => Promise<void>;
  /** Shared window whose line woke this piece of work, passed through on every `ToolCtx.wakingWindow`. */
  wakingWindow?: string;
  /** The net (`4.51 (e)`): mid-work threshold (`compactAtWorkTokens`) and planner over active pieces. */
  net?: { work?: number | null; plan(threshold: number, mode: "work" | "close", heldTokens: number): Promise<NetCompactPlan | undefined> };
  /** Passes attachments on externally steered `rph.said` entries through the recipient's attachment door (`4.51`). */
  doorSaid?(entries: readonly InboxEntry[], inboxPart: PromptPart | undefined, timestamp: number): Promise<Message | undefined>;
  /** `.prompts/inbox.md` part for grouping `rph.said` entries in `requestLaid`. */
  inboxPart?: PromptPart;
  /** Called when Pi places externally admitted `rph.said` entries during a busy run. */
  onExternalSaid?: (items: readonly SaidData[]) => void;
}

/** What a fork of an agent starts from (series 1.2's plan, its section 7.3). */
export interface ForkSource {
  /** What the agent was made with: its model, its instructions, its tools and the rest, which make a fork's opening block the same. */
  options: RunnerOptions;
  /** Its run's fixed context, as the run's point last left it. */
  context: Message[];
  /** Its own work up to and with the answer that made the call. */
  work: Message[];
  /** Every call that answer made, by its id and tool, in order: a fork's request answers each, as a provider needs every call answered. */
  calls: { id: string; tool: string }[];
}

export type WorkInput =
  /** Messages a run's first work starts from, as its own: each request carries them after the run's fixed context. None where that context is all the agent is given. */
  | { messages: Message[] }
  /** A message for an agent that stopped: the answer to its question when it asked one, else a message of its own. */
  | { message: string }
  /** The work goes on from its transcript as it stands, a run of its loop already under way included: a seat's agent after its storage was opened again. */
  | { resume: true };

export interface WorkOptions {
  /** The call that started or continued this work, for a sub-agent. */
  parent?: ParentCall;
  /** What it was given by name, for the trace. */
  given?: string[];
  /** Each item it was handed, with its size and who chose it, for the trace (`agent_started.sent`). */
  sent?: SentItem[];
  /** The purpose this work is for, where it is not the one the agent was started for (a message that named one), for the trace (`agent_started.for`). */
  for?: string;
  /** The work goes on with work that ended unfinished, from messages that rebuild it or a line that goes on under it (a turn's or a job's run the host went on with): its start record says `resumed`. */
  resumed?: boolean;
  /**
   * A start that goes on from earlier work (a helper continued or gone on with, a job that goes on, a
   * standing session's piece, a talk's agent): its first request is weighed against `tokens` as it is
   * about to go, after the run's point did what it does before any request (the summing up, the
   * rescue), whose work stands. Past it, that request is not sent and the work ends failed and
   * refused (`AgentOutcome.tooLarge`), its error `refused`'s words for the size it came to, and the
   * work is left as it stood before the start: what the start was to add (`added`) is taken out.
   */
  room?: StartRoom;
  /** Durable submission options for an awaited helper (`requestId`, `notify`, `onAdmitted`). */
  submit?: HelperSubmit;
}

/** The room a start that goes on is weighed against at its first request (`WorkOptions.room`). */
export interface StartRoom {
  tokens: number;
  refused(start: number): string;
  /**
   * What the start was to add to the work, taken out again where it is refused: everything it laid
   * after the work as it stood (`"start"`: a message to a helper, a standing piece's input, a talk's
   * message), or these of its messages alone (the line a job goes on under, its earlier work
   * staying). None: the start adds nothing (a helper gone on with starts from its work as its
   * session kept it).
   */
  added?: "start" | readonly Message[];
}

export interface Work {
  done: Promise<AgentOutcome>;
  /** Stops the work where it stands. Nothing further is emitted but the agent's end. */
  stop(): void;
  /** Lets any in-flight call and its tool writes finish, then stops before the next model request (4.45 (d)). */
  stopAtNextRequest?(): void;
}

type Halt = { status: "stopped" } | { status: "limit"; hit: LimitHit };

/**
 * What the runner made each message it put in an agent's work for, by the message: the part of a
 * request it is. Kept for the message, not for one runner, so that a run made over another's work
 * (the save before a compaction) tells its messages apart as that runner would.
 */
const made = new WeakMap<object, MadePart>();

/** Marks a message an agent's work starts from as made for `part` (the rules' text a save before a compaction starts from), as the runner marks its own; gives the message. */
export function madeAs<M extends object>(message: M, part: MadePart): M {
  made.set(message, part);
  return message;
}

/** What the runner, or whoever marked it (`madeAs`), made a message for; undefined for a message nobody marked. */
export function madeOf(message: object): MadePart | undefined {
  return made.get(message);
}

/** One stretch of an agent's work: from `start` until it stops, asks, or is done. */
interface Stint {
  readonly parent: ParentCall | undefined;
  /** The transcript's length when it began: its own messages come after. What the run's point puts in place before them moves it. */
  from: number;
  readonly startedAt: number;
  readonly usage: Usage;
  readonly resolve: (outcome: AgentOutcome) => void;
  halt?: Halt;
  /** A rule that stopped the call in flight. */
  cut?: StreamFired;
  callText: string;
  callThinking: string;
  callStartedAt: number;
  /** What the call under way was sent: the request a provider's count of it is a count of. */
  callSent: readonly Message[];
  /** Whether the run was taken up under its own run id (`resume` input): numbering continues on it. */
  readonly resumed: boolean;
  /** The limit on one call's time, while the call is under way. */
  callTimer?: unknown;
  /** Tokens of what the model reads of this batch's calls, not yet in the transcript, by call id. */
  readonly reading: Map<string, number>;
  /** The transcript's length when the call under way began: a message a rule stops is cut back to it. */
  callFrom: number;
  /** The front the call under way sends (its model, and the run's fixed context as it stands), and whether a request of this agent sent it before, a lifetime asked of the cache. */
  callFront: string;
  callFrontSent: boolean;
  /** The request of the call under way by part, in the order its provider reads it (`layoutOf`): what its provider's counts are laid over at its end. */
  callLayout: Layout | undefined;
  /** What the call under way asked of its provider's cache, as the model layer told it, and when its request went out, by the host's clock. */
  callCache?: { asked: CacheLifetime; marks: CacheMark[]; lifetime?: number; at: number };
  /**
   * A call this runner started is open. pi also ends every message it is given to start from (an
   * earlier reply in the prompt, a prefilled start), with the same event as a model's answer; only
   * the answer to an open call is a call's end.
   */
  calling: boolean;
  /** When the model began writing each tool call of the call under way (pi's `toolcall_start`), by the call's place in the message. */
  readonly writing: Map<number, number>;
  /** The text of each tool call's arguments as the model wrote it, by the call's place in the message (pi's `toolcall_delta`): what a call whose arguments are not JSON is answered with as sent. */
  readonly sent: Map<number, string>;
  /** The permission each call of a write or external tool ran under, by call id, for the record of its end. */
  readonly permissions: Map<string, CallPermission>;
  /** For a call of a tool that gives its lanes: each lane's permission, in the tool's order, by call id: given the tool (`ToolCtx.permissions`) and recorded at its end. */
  readonly lanes: Map<string, CallPermission[]>;
  /** For a call of a tool declaring `right`: the caller's resolved state of that right, by call id: given the tool (`ToolCtx.right`). */
  readonly rights: Map<string, string>;
  /** A host write consumes its gate pass once. A Pi execution wake has no new pass. */
  readonly writers: Map<string, { tool: LoopTool; recheck?: GateBefore["recheck"] }>;
  /** Why each call that never ran did not, by call id, for the record of its end (C1's note). */
  readonly refusals: Map<string, CallRefusal>;
  /** Calls pi answered in its own words, reworded by the runner and waiting to be held to the bound before the next request (`#finishTurn`), by call id. */
  readonly reworded: Map<string, { tool: string; made: AgentToolResult; ms: number }>;
  /** Calls interrupted by abort during execution or tool-slot wait so they are never mis-reworded as invalid arguments. */
  readonly abortedCalls: Set<string>;
  /** The rules on each call's arguments that remind, by call id: their texts come back with its answer. */
  readonly argued: Map<string, Fired[]>;
  /**
   * What the steps around a script's calls added for the model (the texts of the rules that remind on
   * them), by the codemode call whose script made them: said after that call's own answer, the one
   * place its model reads, since a script's calls' answers never reach it.
   */
  readonly scriptNotes: Map<string, string[]>;
  /** Each tool's own answer as it ran, by call id, until the hook after it takes it. */
  readonly ran: Map<string, LoopToolResult>;
  /** Each call's answer as it is kept, by call id: what the gate gave (the bound applied), for the trace. */
  readonly results: Map<string, LoopToolResult>;
  /** What the model reads of a call answered in its tool's place (a refusal, a hold), by call id: what pi's answer for a blocked call is given instead of its own words. */
  readonly read: Map<string, ToolContent[]>;
  /**
   * Calls that are never clean, whatever their answer now shows: a rule added its text to them or
   * answered instead of the tool, or the tool reported something the bound on what the model reads
   * left out.
   */
  readonly unclean: Set<string>;
  /**
   * What the counts said of each call of the answer under way, by call id, taken for the whole answer
   * in its order the first time any of its calls is asked about (its calls are asked about at once):
   * the loop's count of the same call (`limits.repeats`), and the place of a call past the count of
   * calls in one answer (`limits.toolsPerAnswer`). Its found tools are not counted again.
   */
  readonly counts: Map<string, CallCounts>;
  /** Each answer's counting under way or done, by its first call (`#countsOf`): its calls are asked about at once. */
  readonly counting: Map<string, Promise<void>>;
  /** What each call of the answer under way names (`LoopTool.touches`), by call id, taken for the whole answer once (`#namesOf`). */
  names: Promise<ReadonlyMap<string, readonly string[]>> | undefined;
  /** Each call of the answer under way that a later call naming the same thing waits for, by call id: settled once the call has ended. */
  readonly ends: Map<string, PromiseWithResolvers<void>>;
  /** Calls whose result ended the agent's work: a question. */
  readonly ended: Set<string>;
  /** Calls that finished before any stop. */
  readonly finished: Set<string>;
  /** Rules on the stream that remind after the message. */
  readonly reminders: StreamFired[];
  /** A carrier's calls (`tool_use`) as they began, by call id: its own arguments, traced only if it carries no tool. */
  readonly carried: Map<string, { args: JsonValue }>;
  readonly hidden: Set<string>;
  readonly admissions: Map<string, { admission: ToolAdmission; args: JsonValue; gate?: <T>(invoke: () => Promise<T>) => Promise<T>; settle?: () => Promise<void>; receipts?: ToolResult["receipts"] }>;
  /** The tool each carrier's call ran as itself (`runAs`), by the carrier's call id. */
  readonly ranAs: Map<string, string>;
  /** Questions put to the judging model about its messages, still unanswered. */
  readonly judging: Set<Judgment>;
  /** Rules a judging model's answer fired, to go in front of the agent at the end of the step under way. */
  readonly judged: Judged[];
  /** Settles when the work stops or reaches a limit, so nothing it waits for outlasts it. */
  readonly halted: PromiseWithResolvers<void>;
  /** Aborts when the work stops or reaches a limit, so what the run's point awaits ends with it. */
  readonly stopped: AbortController;
  /** How many calls in a row the provider refused as too long and went out again. */
  resent: number;
  /** How many times in a row a call that failed was made again: an answer that ends whole ends the row. */
  retried: number;
  /** What the model layer knew of the call under way's failure, as its failed answer carries it (`FACTS`), until the run sorts it. */
  facts?: FailureFacts;
  /**
   * Pi's verdict on the answer the last call ended with (`isContextOverflow`, given its model's
   * window): a request too long for its model, whether its provider refused it, cut it to fit and
   * stopped at length with nothing written, or read it past the window and answered.
   */
  overflow?: boolean;
  /** How much of the reply had been shown when the call under way began. */
  shownAt: number;
  /** What broke the call the work ended on, failed, and how many times that call was made, on every connection it was made on. */
  broke?: { failure: CallFailureKind; tries: number; category?: string; connection?: string };
  /** How many times the call under way was made on a connection before the one it is made on now: the connection for refusals took it from there. */
  before: number;
  /** The call under way ended before its request went out (the model layer's `call_unmade`): it was no call. */
  unmade: boolean;
  /** The price of the model the call under way was sent to, where the model layer said it is priced (`priced`): the cost pi-ai reckoned of it is its cost, and an estimated one is reckoned on it. */
  price: Model<Api>["cost"] | undefined;
  /** What the call under way spent was estimated, in whole or in part, where its provider counted nothing (`#complete`): no count of its provider's for the next estimate or the ratio to hear. */
  estimated: boolean;
  /** The call under way ended whole and its provider reported no usage: the harness's own estimate of what it sent and wrote (`Usage.estimated`). */
  unreported: { input: number; output: number } | undefined;
  /** The room its first request is weighed against before it goes (`WorkOptions.room`), until it is weighed. */
  room?: StartRoom;
  /** Its first request was past that room, and was not sent: its size and the room. */
  tooLarge?: { start: number; room: number };
  /** The budgets the call under way was counted into as it began (`Budget.begin`): where its end makes that count its own, or gives it back if it was no call. */
  countedIn: readonly Budget[];
  /** Its hooks at the work's end were asked this stretch. */
  hooked: boolean;
  /**
   * What failed in the harness inside pi's loop before a request went out (the run's point, the
   * call's settings). pi ends its loop on the throw with an answer of its own, which is no call's.
   */
  failure?: string;
  asked?: { call: string; question: JsonValue };
  /** Remaining run time ceiling (`limits.seconds`), active milliseconds elapsed, and when the active timer last resumed (`4.111`). */
  timeBudget?: number;
  timeActiveMs: number;
  timerStartedAt: number;
  /** Releases the outer job clock pause while waiting on a deferred poll (`4.111 (d)`). */
  resumeClock?: () => void;
  /** Set while the current call is queued asynchronously with the provider (`call_deferred` -> terminal poll or fallback). */
  deferring?: { since: number };
  /** Set once a deferred poll resolved terminally, for `call_ended.deferred` (`4.111`). */
  deferredResolved?: { waitedMs: number; billed: boolean };
  /** Set once a timed-out deferred call fell back to an immediate request, for `call_ended.deferred` (`4.111 (c)`). */
  deferredFallback?: { waitedMs: number };
  /** Set when `#overflow` asked Pi Durable for `compact: true`, cleared at `#gate` once compaction settles. */
  overflowAsked?: { rescued: boolean; refused: string; failure: CallFailure; stop?: string };
  /** True when `beforeCompact` placed a summary or made room (rescue / earlier turns) during an asked overflow compaction. */
  overflowMadeRoom?: boolean;
  /** Set when `#overflow` deferred Call-1 earlier-turns compaction until `#gate` after Pi's `delayMs` sleep. */
  overflowEarlier?: { rescued: boolean; refused: string; failure: CallFailure; stop?: string };
  last?: AssistantMessage;
  timer?: unknown;
  /** Stop at the next request (`Work.stopAtNextRequest`): let any in-flight call finish, then halt at `#gate`. */
  stopNext?: boolean;
  /** True while parked in `#held` before a request, so `stopAtNextRequest` halts immediately without stalling. */
  waitingAtGate?: boolean;
}

export class AgentRunner {
  readonly agent: AgentRef;
  readonly #o: RunnerOptions;
  readonly #pi: AgentWork;
  readonly #clock: LoopClock;
  /** Its own limits' count, for the stretch of work under way (or the next). */
  #budget: Budget;
  /** Where an answer's tool calls wait for a place past its tool calls at once (`limits.toolsAtOnce`); none: all run at once. */
  readonly #line: PlaceLine | undefined;
  /** The last tool call it made and how many times in a row, with the run's writes when it was made: the loop's count (`limits.repeats`). */
  #last: { key: string; writes: number; wrote: number; count: number } | undefined;
  /** How its model takes a tool added in the middle of a conversation (`toolChangesOf`). */
  readonly #changes: ToolChanges;
  /** Whether its model loads the tools `tool_search` finds: its tools are declared for that, and a search's finds become its own. */
  readonly #loads: boolean;
  /** The tools a search loaded for it, in the order loaded, each as its model is declared it and the calls it had made then: its own besides its list. */
  readonly #loaded = new Map<string, { declared: Tool; since: number }>();
  /** Those of them it let go (`window`): no longer offered to its model; each with its note and the line that stands for it at the request that takes it away, where it gave one. */
  readonly #letGo = new Map<string, { note: string; line: string } | undefined>();
  /** The tools a search of the answer under way claimed to load (`LoadedTools.claim`), until they are loaded. */
  readonly #claimed = new Set<string>();
  /** Whether the tools its work holds as loaded were found again in this process (`#reload`). */
  #reloaded = false;
  /** Run-level compaction adopted from Pi Durable, awaiting emission at the first request actually carrying it (`Q11`). */
  #pendingCompaction: { id?: string; entryId: number; summary: string; reason: "would-not-fit" | "background" | "refused" | "asked"; before: number } | undefined;
  /** Whether the row of the same call kept for it (`RepeatsKept`) was read in this process: a run taken up goes on from it. */
  #rowRead = false;
  /** Its tools by name, as the model was told them. */
  /** Its tools as its loop is handed them, by name, in its definition's order. */
  readonly #tools = new Map<string, LoopHeldTool>();
  /** Its tools as the runner runs them, by name. */
  readonly #own = new Map<string, LoopTool>();
  /** The calls a script of code mode is making now, each to the codemode call whose script made it, as Pi's record of the call says (`LoopCalls.script`). */
  readonly #scripts = new Map<string, string>();
  /** The found tool each carrier's call is running as itself (`runAs`), by the carrier's call id: the tool, the arguments it was sent (with what the harness added), and those its agent was handed it without that the call sent anyway. */
  readonly #found = new Map<string, { tool: LoopTool; args: JsonObject; leftOut: readonly string[] }>();
  /** Its tools that carry a call of another tool (`LoopTool.carrier`). */
  readonly #carriers = new Set<string>();
  /** The normalized opening sections stored in Pi's `SystemEntry` `sections`. */
  readonly #loopOpening: LoopOpening;
  /** The opening block laid first by Pi (`first: true`), updated when Pi lays the baseline `SystemEntry`. The run's point never touches it (R-119). */
  #opening: SystemMessage | undefined;
  /** For a `first: false` writer, its opening block for token estimation (`startTokens`, `#atPoint`). */
  readonly #writerOpening: SystemMessage | undefined;
  /** Its opening declares the tools as its loop's engine resolves them. */
  #declared = false;
  /** The run's fixed context (`RunnerOptions.context`), as the run's point last left it. */
  readonly #context: Message[];
  /** The settings decided for the request being prepared, which its call goes out with. */
  #settings: CallSettings = {};
  /** The provider's count of the last request it counted: an estimate of a later request starts from it. */
  #counted: ProviderCount | undefined;
  /** What the provider held in its cache of the last request it counted (read again, or written for later): the next request, which begins with it, likely reads that much again. */
  #cachedLast = 0;
  #calls = 0;
  /** The warm reads made of this agent's requests, each a call of the handle they are traced under. */
  #warms = 0;
  #stint: Stint | undefined;
  /** Settled once its first work begins: a call its engine took up after a restart, before that work began again, waits for it here (`#before`). */
  readonly #begun = Promise.withResolvers<void>();
  /** The call its last work ended on with a question, until a message answers it. */
  #asked: string | undefined;
  /** Each message's sizes by part, measured the first time a request carries it (`#sizes`), so that a large prompt is not measured again on every call. */
  readonly #sized = new WeakMap<object, readonly PartSize[]>();
  /** How many times the run's point put something in place of part of the run's fixed context: the front its requests send is another after each. */
  #fixed = 0;
  /** The fronts its requests sent with a lifetime asked of the cache (`Stint.callFront`). */
  readonly #fronts = new Set<string>();
  /** Its last request that went out: when, by the host's clock, and how long its provider keeps what it asked to keep, where the model layer knew it. */
  #lastSent: { at: number; lifetime?: number } | undefined;
  /** What the provider's cache held of this agent's last request whose counts its provider gave, by part (`Held`): what the next call's front is weighed against. */
  #cacheHeld: Held | undefined;
  /** When its last request ended, by the host's clock. */
  #lastEnded: number | undefined;
  /** What its calls go on: what it was made with, until a refused call moved it to the connection for refusals (`#fallBack`). */
  #on: RunsOn;
  /** It moved to the connection for refusals, or was told none could be had: never again in its life. */
  #fellBack = false;
  /** How this agent is counted: its terms, and the connection its calls go on now, by its name; the run reads it for what its tools tell this agent (`RunTrace.ratioOf`), and it holds nothing of the runner. */
  readonly #count: Counting;

  constructor(options: RunnerOptions) {
    this.agent = options.agent;
    this.#o = options;
    this.#on = { model: options.model, streamFn: options.streamFn, ...(options.next !== undefined ? { next: options.next } : {}), connection: options.connection, ...(options.thinkingLevel !== undefined ? { thinkingLevel: options.thinkingLevel } : {}), ...(options.effortSet !== undefined ? { effortSet: options.effortSet } : {}), ...(options.canDefer !== undefined ? { canDefer: options.canDefer } : {}) };
    this.#clock = options.trace.clock;
    this.#count = { terms: options.terms, connection: options.connection };
    options.trace.counts(options.agent.id, this.#count);
    this.#budget = this.#ownBudget();
    const atOnce = options.limits?.toolsAtOnce ?? options.terms.toolsAtOnce;
    this.#line = atOnce !== undefined ? new PlaceLine(atOnce) : undefined;
    this.#changes = toolChangesOf(options.model);
    this.#loads = this.#changes !== "none";
    // The tools that come with one it holds (code mode's model calls) are its own to run and its loop's to hold, never declared to its model.
    const alongside: LoopHeldTool[] = [];
    for (const tool of options.tools ?? []) {
      this.#own.set(tool.name, tool);
      this.#tools.set(tool.name, heldOf(tool, this.#loads));
      if (tool.carrier === true) this.#carriers.add(tool.name);
      for (const more of tool.alongside ?? []) {
        if (this.#own.has(more.name)) continue;
        this.#own.set(more.name, more);
        alongside.push(heldOf(more));
      }
    }
    this.#loopOpening = loopOpeningOf(options);
    const openingText = openingTextOf(this.#loopOpening);
    const initialBlock = openingBlock(openingText === "" ? undefined : openingText, options.tools ?? []);
    this.#opening = this.#loopOpening.first ? initialBlock : undefined;
    this.#writerOpening = this.#loopOpening.first ? undefined : initialBlock;
    this.#context = [...(options.context ?? [])];
    // Its opening block lives in Pi's `SystemEntry` `sections`, and the run's fixed context and work
    // go with each request as its seat lays them (`LoopOptions.laid`): a seat writes the baseline
    // `SystemEntry`, fixed context and what the gate put in place into its conversation's record,
    // and lays each request directly from it.
    const made: LoopOptions = {
      model: options.model,
      ...(options.thinkingLevel !== undefined ? { thinkingLevel: options.thinkingLevel } : {}),
      opening: this.#loopOpening,
      prepareRequest: () => this.#prepare(),
      failedAttempt: (earlier, compactable) => this.#failedAttempt(earlier, compactable),
      ...(options.compaction !== undefined
        ? {
            compaction: {
              terms: options.compaction.terms,
              beforeCompact: (input) => this.#beforeCompact(input),
              adopted: (info) => this.#adoptCompaction(info),
              unplaced: (info) => options.compaction!.unplaced(info.of, info.reason, info.before),
            } satisfies LoopCompaction,
          }
        : {}),
      gate: () => this.#gate(),
      checkNet: () => this.#checkNet(),
      ...(options.doorSaid !== undefined ? { doorSaid: options.doorSaid } : {}),
      laid: () => ({ fixed: this.#context, work: this.#pi.state.messages, after: this.#prefilled(this.#stint, []) }),
      laidOpening: (opening) => {
        if (this.#loopOpening.first) this.#opening = opening;
      },
      kept: () => this.#o.point?.kept?.(),
      restoreLoadedTools: (names) => this.#restoreLoadedTools(names),
      restarted: (partial) => this.#restarted(partial),
      streamFn: (model, context, streamOptions) => this.#call(model, context, streamOptions),
      // The session goes with every request, so the provider's cache knows it (§13.3): a fork's, its caller's.
      sessionId: options.cacheSession ?? options.session,
      finishTurn: (turn) => this.#finishTurn(turn),
      // pi's loop names itself to providers by default (OpenRouter's attribution headers); RPH's calls go out as the user's own.
      identity: { attribution: null },
      // The count its requests are made at, as it stands when asked: a seat gives it Pi Durable with the model its conversation is configured to.
      estimate: () => estimateAt(this.#ratio(), this.#o.terms.pictureTokens),
      stamp: {
        run: options.trace.run,
        scope: options.trace.scope,
        agent: options.agent,
        ...(options.operation !== undefined ? { operation: options.operation } : {}),
        connection: options.connection,
        ...(this.#opening !== undefined ? { openingTokens: requestTokens([this.#opening], options.terms.charsPerToken, options.terms.pictureTokens) } : {}),
      },
      deferred: {
        policy: () => this.#deferredPolicy(),
        onDeferred: (message) => this.#onDeferred(message),
        onResolved: (message) => this.#onDeferredResolved(message),
        onFallback: (info) => this.#onDeferredFallback(info),
      },
    };
    const calls: LoopCalls = {
      before: (callId, tool, args, signal, pass) => this.#before(callId, tool, args, signal, pass),
      script: (callId, codemode) => void (codemode === undefined ? this.#scripts.delete(callId) : this.#scripts.set(callId, codemode)),
      cut: (callId, tool) => this.#wrote(callId, tool),
      takenDown: () => (this.#stint?.halt?.status === "stopped" ? "stopped" : "ended"),
      execute: (callId, tool, args, signal) => this.#execute(callId, tool, args, signal),
      after: async (callId, tool, args, ending, signal) => {
        const stint = this.#stint;
        const protectedCall = stint?.admissions.has(callId);
        try {
          try {
            const answer = await this.#after(callId, tool, args, ending, signal);
            if (protectedCall && (stint?.halt || signal?.aborted)) throw new Error("forbidden");
            return answer;
          } finally { if (stint) await this.#settleCall(stint, callId); }
        } catch (error) {
          if (!protectedCall) throw error;
          // Pi must never fall back to raw output when the protected result
          // or its destination could not be verified. Keep the original operation.
          if (stint && this.#carriers.has(tool)) {
            // tool_execution_end also consumes the shared trace id. Discard
            // the child's cached projection before it can replace this refusal.
            stint.results.set(callId, { content: [], error: true });
            stint.read.set(callId, []);
            stint.reading.delete(callId);
          }
          return { content: [], isError: true, terminate: false };
        }
      },
      unfinished: (tool) => options.texts.unfinished?.({ tool }),
      leftOut: (tool, names) => options.texts.leftOut?.({ tool, arguments: names.join(", ") }),
    };
    this.#pi = options.loop(made, [...this.#tools.values(), ...alongside], calls, (telemetry, conversation, work) => options.trace.agentSpan(telemetry, this.agent, options.operation, conversation, work));
    options.evidence?.attach?.(this.#pi);
    this.#pi.subscribe((event) => this.#onEvent(event));
    this.#pi.heldAt = () => this.#heldAt();
    if (options.placeAt !== undefined) this.#pi.placeAt = options.placeAt;
    if (options.resumeParked !== undefined) this.#pi.resumeParked = options.resumeParked;
    if (options.evidence?.cancel) {
      this.#pi.cancelParked = async (id, name, task, checkpoint) => {
        try { await options.cancelParked?.(id, name, task, checkpoint); }
        finally { await options.evidence!.cancel!(task); }
      };
    } else if (options.cancelParked !== undefined) this.#pi.cancelParked = options.cancelParked;
    if (options.inboxPart !== undefined) this.#pi.inboxPart = options.inboxPart;
    if (options.onExternalSaid !== undefined) this.#pi.onExternalSaid = options.onExternalSaid;
    // Its loop's conversation is configured to its model at the level its calls are sent at; its runs wait on it (a seat's).
    // A configuration that failed fails the run that waits on it, with its cause.
    this.#configure(options.model, levelOf(this.#on.thinkingLevel, this.#on.effortSet)).catch(() => undefined);
  }

  /**
   * The owner's hand on the run at its gate (a seat's, before each request): where the run, or this
   * agent apart, is held, `paused` is told and its hold given to wait out, `resumed` told once it is
   * let go; none where nothing holds it, or it is stopped. What he said to it is taken at the request.
   */
  #heldAt(): GateHold | undefined {
    const stint = this.#stint;
    const run = this.#o.trace.hold;
    if (stint === undefined || run === undefined || stint.halt !== undefined || stint.stopNext === true) return undefined;
    const hold = run.held ? run : run.agent?.(this.agent, this.#o.trace.scope);
    if (hold === undefined || !hold.held) return undefined;
    const call = this.#calls + 1;
    const since = this.#clock.now();
    this.#emit(stint, { kind: "paused", call });
    const until = hold.until(stint.stopped.signal).then(() => {
      if (stint.halt === undefined) this.#emit(stint, { kind: "resumed", call, ms: this.#clock.now() - since });
    });
    return { reason: hold.reason ?? "paused", until };
  }

  /** What is left under its own limits on calls, tool rounds and tokens (the fact `limits.left`): none where it has none. */
  left(): Left {
    return this.#budget.left();
  }

  /**
   * Its window as its next request would carry it (the facts `window.tokens` and
   * `window.resultTokens`): the whole, in tokens by the model layer's own estimate, the tools its
   * opening block declares included; and the results of its own tool calls in it.
   */
  /** Its agent's `todo` list for its work (its turn, whatever run of it, or its run), as the document of its conversation holds it (`KeptDocs.todo`). */
  todo(): readonly TodoItem[] {
    return this.#pi.kept.todo.now({ scope: this.#o.trace.scope, run: this.#o.trace.run });
  }

  windowSize(): { tokens: number; results: number } {
    const ratio = this.#ratio();
    const results = this.#pi.state.messages.filter((message) => message.role === "toolResult");
    return { tokens: requestTokens(this.#prefilled(this.#stint, this.#request()), ratio, this.#o.terms.pictureTokens, this.#counted), results: promptTokens(results, ratio, this.#o.terms.pictureTokens) };
  }

  /** Its model's window, in tokens, as the run's point weighs its requests against it; undefined where nobody knows it. */
  modelWindow(): number | undefined {
    return this.#o.point?.window;
  }

  /** Whether it is working now. */
  get working(): boolean {
    return this.#stint !== undefined;
  }

  /** Whether its last work ended with a question that no message has answered yet. */
  get asking(): boolean {
    return this.#asked !== undefined;
  }

  /** A disposable helper is terminal and its reporter has the reply. Keep
   * the handle for drop and ended checks without retaining its transcript. */
  releaseContext(): void {
    if (this.working || this.asking) return;
    this.#pi.state.messages = [];
    this.#context.length = 0;
  }

  /** Its own work as it stands: pi's transcript, which holds neither the opening block nor the run's fixed context. */
  get transcript(): readonly Message[] {
    return this.#pi.state.messages;
  }

  /**
   * What a fork started by its call `callId` starts from (series 1.2's plan, its section 7.3): what
   * it was made with, its run's fixed context as the run's point last left it, and its own work up
   * to and with the answer that made the call; undefined where no answer of its work made it.
   */
  forkOf(callId: string): ForkSource | undefined {
    const work = this.#pi.state.messages;
    const at = work.findLastIndex((message) => message.role === "assistant" && message.content.some((part) => part.type === "toolCall" && part.id === callId));
    const answer = work[at];
    if (answer?.role !== "assistant") return undefined;
    // What it was made with, its model and connection as they stand now: a fork of an agent that moved to the connection for refusals goes on there too.
    const { thinkingLevel: _thinkingLevel, effortSet: _effortSet, ...made } = this.#o;
    return { options: { ...made, ...this.#on }, context: [...this.#context], work: work.slice(0, at + 1), calls: answer.content.flatMap((part) => (part.type === "toolCall" ? [{ id: part.id, tool: part.name }] : [])) };
  }

  /**
   * What its next stretch's first request comes to, started with `start` (`firstRequestTokens`): its
   * opening block, its fixed context, the work its conversation already holds, then `start`, and its
   * prefilled start. What a writer's later part, which nothing sums up, is checked against before it
   * is started.
   */
  startTokens(start: readonly Message[]): number {
    return requestOf(this.#opening ?? this.#writerOpening, this.#loopOpening.first, this.#context, [...this.#pi.state.messages, ...start], this.#o.prefill, this.#ratio(), this.#o.terms.pictureTokens);
  }

  /** Whether pi's loop has settled: nothing streaming, no tool running. */
  get idle(): boolean {
    return !this.#pi.state.isStreaming && this.#pi.state.pendingToolCalls.size === 0;
  }

  /** Its loop's conversation id on a seat, where it has one. */
  get conversation(): ConversationId | undefined {
    return this.#o.loop.conversation;
  }

  /** Capture one stretch, even if a kept runner starts another before delivery. */
  stopTarget() {
    const stint = this.#stint;
    if (!stint || stint.halt) return;
    const current = () => this.#stint === stint && !stint.halt;
    return { current, stop: () => {
      if (!current()) return false;
      this.#halt(stint, { status: "stopped" });
      return true;
    } };
  }

  #admission?: { current(): boolean; used(call: number): void };

  /** Private seated request boundary. The caller has already committed Pi's
   * selection. A cut is single use and cannot change an in-flight call. */
  requestRoute(trace: RunTrace, route?: RunsOn) {
    const stint = this.#stint;
    const calls = this.#calls;
    if (!stint || trace !== this.#o.trace || this.conversation === undefined) return;
    const on = route && { ...route };
    const prior = this.#settings.model ?? this.#on.model;
    const changed = !!on && (this.#on.connection !== on.connection || prior.provider !== on.model.provider ||
      prior.id !== on.model.id || (this.#settings.effort ?? this.#on.thinkingLevel ?? "off") !== on.thinkingLevel);
    let consumed = false;
    return {
      changed,
      activate: (first: boolean, current: () => boolean, used: (call: number) => void) => {
        if (consumed) return false;
        consumed = true;
        if (!current() || this.#stint !== stint || stint.halt || stint.failure !== undefined ||
          stint.calling || this.#calls !== calls || this.#admission) return false;
        if (on) {
          const { model, thinkingLevel } = this.#pi.state;
          if (model !== on.model || thinkingLevel !== on.thinkingLevel || !on.connection || typeof on.streamFn !== "function") return false;
          this.#on = on;
          this.#count.connection = on.connection;
          this.#settings = { ...this.#settings, model, effort: thinkingLevel };
          this.#configured = { provider: model.provider, id: model.id, level: thinkingLevel };
          if (changed) {
            this.#counted = undefined;
            this.#cachedLast = 0;
            this.#cacheHeld = undefined;
            this.#lastSent = undefined;
            this.#fronts.clear();
          }
          if (first && changed) {
            stint.retried = stint.resent = stint.before = 0;
            delete stint.broke;
            delete stint.facts;
            delete stint.overflow;
          }
        }
        this.#admission = { current, used };
        return true;
      },
    };
  }

  /** Starts a stretch of work. One at a time: an agent that is working cannot be started again. */
  start(input: WorkInput, options: WorkOptions = {}): Work {
    if (this.#stint !== undefined) throw new Error(`Agent ${this.agent.id} is already working.`);
    let first: () => Promise<void>;
    if ("message" in input) {
      const asked = this.#asked;
      if (asked !== undefined) {
        this.#answer(asked, input.message);
        first = () => this.#pi.run(undefined, options.submit);
      } else {
        const message = this.#message([input.message], "brief");
        first = () => this.#open(stint, [message], options.submit);
      }
    } else if ("resume" in input) {
      first = async () => {
        const past = await this.#pi.stampedCalls?.(this.#o.trace.run, this.agent.id);
        if (past !== undefined) this.#calls = Math.max(this.#calls, past);
        await this.#pi.run(undefined, options.submit);
      };
    } else {
      if (this.#asked !== undefined) throw new Error(`Agent ${this.agent.id} is waiting for the answer to its question; continue it with a message.`);
      first = () => this.#open(stint, input.messages, options.submit);
    }
    // The tools its work holds as loaded are its own again before its first request in this process, where its model loads them.
    if (this.#loads && !this.#reloaded) {
      const begin = first;
      first = async () => {
        await this.#reload();
        await begin();
      };
    }
    this.#asked = undefined;
    // Its own limits count per stretch of work, the run's over all of them (§13.4): a sub-agent continued has its own calls again.
    this.#budget = this.#ownBudget();
    const { promise, resolve } = Promise.withResolvers<AgentOutcome>();
    const stint: Stint = {
      parent: options.parent,
      from: this.#pi.state.messages.length,
      startedAt: this.#clock.now(),
      usage: emptyUsage(),
      resolve,
      callText: "",
      callThinking: "",
      callStartedAt: 0,
      resumed: "resume" in input,
      callSent: [],
      reading: new Map(),
      callFrom: 0,
      callFront: "",
      callFrontSent: false,
      callLayout: undefined,
      calling: false,
      writing: new Map(),
      sent: new Map(),
      permissions: new Map(),
      lanes: new Map(),
      rights: new Map(),
      writers: new Map(),
      refusals: new Map(),
      reworded: new Map(),
      abortedCalls: new Set(),
      argued: new Map(),
      scriptNotes: new Map(),
      ran: new Map(),
      results: new Map(),
      read: new Map(),
      unclean: new Set(),
      counts: new Map(),
      names: undefined,
      counting: new Map(),
      ends: new Map(),
      ended: new Set(),
      finished: new Set(),
      reminders: [],
      carried: new Map(),
      hidden: new Set(),
      admissions: new Map(),
      ranAs: new Map(),
      judging: new Set(),
      judged: [],
      halted: Promise.withResolvers<void>(),
      stopped: new AbortController(),
      resent: 0,
      retried: 0,
      before: 0,
      shownAt: 0,
      unmade: false,
      price: undefined,
      countedIn: [],
      hooked: false,
      estimated: false,
      unreported: undefined,
      timeActiveMs: 0,
      timerStartedAt: 0,
      ...(options.room !== undefined ? { room: options.room } : {}),
    };
    if (this.#o.limits?.time !== undefined) stint.timeBudget = this.#o.limits.time;
    stint.timerStartedAt = stint.startedAt;
    this.#stint = stint;
    this.#begun.resolve();
    // A run taken up after a restart goes on with the answer under way as the engine's record keeps it, and the loop's count as that record left it.
    if ("resume" in input || options.resumed === true || this.#pi.state.messages.at(-1)?.role === "assistant") this.#takeUp(stint);
    const effort = this.#on.thinkingLevel ?? this.#pi.state.thinkingLevel;
    const model = this.#on.model;
    const purpose = options.for ?? this.#o.purpose;
    this.#emit(stint, {
      kind: "agent_started",
      definition: this.agent.definition,
      connection: this.#on.connection,
      model: model.id,
      effort,
      ...(this.#on.effortSet !== undefined ? { set: this.#on.effortSet } : {}),
      session: this.#o.session,
      given: options.given ?? [],
      ...(this.#o.listSize !== undefined ? { tools: this.#o.listSize } : {}),
      ...(this.#o.judges !== undefined ? { judges: this.#o.judges } : {}),
      ...(this.#o.operation !== undefined ? { operation: this.#o.operation } : {}),
      ...(purpose !== undefined ? { for: purpose } : {}),
      ...(options.sent !== undefined ? { sent: options.sent } : {}),
      api: model.api,
      // Its work goes on where its database kept it, after RPH started again (build 2), or where a run the host went on with left it.
      ...("resume" in input || options.resumed === true ? { resumed: true as const } : {}),
    });
    if (stint.timeBudget !== undefined) this.#resumeRunTimer(stint);
    void this.#drive(stint, first);
    return {
      done: promise,
      stop: () => this.#halt(stint, { status: "stopped" }),
      stopAtNextRequest: () => {
        stint.stopNext = true;
        if (stint.waitingAtGate === true) this.#halt(stint, { status: "stopped" });
      },
    };
  }

  /**
   * What a run taken up after a restart knows of its work from the engine's record of it: its last
   * answer is the answer under way (`Stint.last`), whose calls are ordered, counted and carried by
   * it. The loop's count is kept apart (`#countAnswer`).
   */
  #takeUp(stint: Stint): void {
    const last = this.#pi.state.messages.findLast((message): message is AssistantMessage => message.role === "assistant");
    if (last !== undefined) stint.last = last;
  }

  /** A stretch's first call: what starts it, then the text of each rule due at a run's start (`at: run-start`), each as a rule's message. */
  async #open(stint: Stint, messages: Message[], submit?: HelperSubmit): Promise<void> {
    const due = (await this.#o.runStart?.due({ agent: this.agent, call: this.#calls })) ?? [];
    if (stint.halt !== undefined) return;
    for (const fired of due) this.#emit(stint, { kind: "rule_fired", firing: { ...fired.firing, agent: this.agent, action: "remind" } });
    await this.#pi.run([...messages, ...due.map((fired) => this.#message([fired.text], "rule"))], submit);
  }

  /** A fresh count of its own limits, counted into the run's budget too. */
  #ownBudget(): Budget {
    const o = this.#o;
    return new Budget("agent", o.limits ?? {}, o.turn, o.terms.cachedWeight !== undefined ? { cachedWeight: o.terms.cachedWeight } : {});
  }

  /** A message for the agent while it works, from a file, his own hooks or a talk: it goes in with its next call, or, as a follow-up, once the agent would end. False where it is not working. */
  tell(text: string, as: Joins = "steer"): boolean {
    if (this.#stint === undefined || this.#stint.halt !== undefined) return false;
    const message = this.#message([text], "reminder");
    if (as === "follow-up") this.#pi.followUp(message);
    else this.#pi.steer(message);
    return true;
  }

  /** Ends the work in flight at a limit that is not its own (the turn's time): as a stop, with that limit. */
  limit(hit: LimitHit): void {
    const stint = this.#stint;
    if (stint !== undefined) this.#halt(stint, { status: "limit", hit });
  }

  /**
   * A stretch of work: its first call, and Pi's run that it starts, to its end. Every try of a call is
   * inside that run (`#failedAttempt`): nothing here starts a second run after a failure or a cut.
   */
  async #drive(stint: Stint, first: () => Promise<void>): Promise<void> {
    let failure: string | undefined;
    try {
      await this.#follow();
      if (stint.halt === undefined) await first();
    } catch (error) {
      if (!(error instanceof ProviderRefused)) failure = error instanceof Error ? error.message : String(error);
    }
    // A cancelled Pi task can bypass afterTools. Never leave a dispatched
    // operation behind merely because its answer was discarded.
    for (const id of stint.admissions.keys()) {
      try { await this.#settleCall(stint, id); } catch { failure ??= "unresolved"; }
    }
    this.#finish(stint, failure ?? stint.failure);
  }

  /**
   * After a failed try of its run (Pi's `onFailedAttempt`), what follows it, with the tries before it
   * in this row as Pi's record of the run keeps them (`earlier`, oldest first): what the try produced
   * leaves the work, and the next try is made after the wait Pi sleeps, under the line its input
   * carries. A call a rule cut goes on at once under the rule's text and the line that says where the
   * player's view ends (§5.4); a request too long for its model is the run's point's to make room for
   * (`#resend`); any other failure, and one too long that is not sent again, is made again as the
   * settings say, or carried to the connection for refusals, or ends the work under its kind
   * (`#retry`). Nothing follows a stopped work, or one whose request hook failed.
   */
  async #failedAttempt(earlier: readonly AssistantMessage[], compactable: boolean): Promise<RetryDecision> {
    const stint = this.#stint;
    if (stint === undefined || stint.halt !== undefined || stint.failure !== undefined) return { retry: false };
    try {
      const cut = stint.cut;
      if (cut !== undefined) {
        // The call a rule stopped leaves no trace in the work, whatever the provider had sent before the match was read: its words, its calls.
        stint.cut = undefined;
        this.#pi.state.messages = this.#pi.state.messages.slice(0, stint.callFrom);
        const shown = this.#o.channel?.tail() ?? "";
        const goOn = this.#o.texts.continueAfterRule({ shown, ...this.#o.channel?.marks });
        return await this.#again(stint, 0, this.#message(goOn === "" ? [cut.text] : [cut.text, goOn], "rule"));
      }
      const broke = this.#broke(stint);
      if (broke === undefined) return { retry: false };
      // The row's counts as Pi's record of the run's tries says them: a restart that took the run up in the middle of its row counts on from where it stood.
      const row = this.#rowOf(earlier);
      stint.retried = row.retried;
      stint.resent = row.resent;
      stint.before = row.before;
      if (row.fellBack) this.#fellBack = true;
      const overflowed = broke.failure.kind === "too-long" ? await this.#overflow(stint, broke.failure, broke.stop, compactable) : undefined;
      return overflowed ?? (await this.#retry(stint, broke.failure, broke.retries, broke.stop));
    } catch (error) {
      stint.failure = error instanceof Error ? error.message : String(error);
      return { retry: false };
    }
  }

  /**
   * A request a restart cut is made again now, at once, by the run taken up after the restart: told as
   * a failed call of its own kind (`restarted`), made again with no wait, outside the count of retries
   * and with no switch; where in it the restart cut it, by what Pi kept of its answer (none: before any
   * of it came). It is numbered as the call made again in its place.
   */
  #restarted(partial: AssistantMessage | undefined): void {
    const stint = this.#stint;
    if (stint === undefined || stint.halt !== undefined) return;
    const piece = partial?.content.at(-1);
    const at: CallBreakPoint = piece === undefined ? "before" : piece.type === "toolCall" ? "tool-call" : piece.type === "thinking" ? "thinking" : "text";
    const prior = partial !== undefined ? stampOf(partial) : undefined;
    const call = stint.resumed ? (partial !== undefined && prior !== undefined ? (this.#calls = Math.max(this.#calls, prior.call)) : (this.#calls += 1)) : this.#calls + 1;
    this.#emit(stint, { kind: "call_failed", call, failure: "restarted", words: "", at, tries: 1, retries: 0, retried: true, wait: 0 });
  }

  /**
   * The counts of a row of tries, from the tries before the one that just failed, as Pi's record of the
   * run keeps them (each failed answer with what the model layer knew of it, `FACTS`), each sorted as
   * the decision after it sorted it: how many were sent again as too long (`resent`), how many times
   * the call was made again on the connection it is on now (`retried`) and on the one before it
   * (`before`), and whether a refusal carried it to the connection for refusals (`fellBack`). A call
   * a rule cut and one a restart cut (each ended `aborted`) count in none of them.
   */
  #overflowTries(): number {
    return this.#o.overflowTries ?? this.#o.compaction?.terms.overflowTries ?? 0;
  }

  #rowOf(earlier: readonly AssistantMessage[]): { retried: number; resent: number; before: number; fellBack: boolean } {
    const terms = this.#o.terms.retry;
    const triesLimit = this.#overflowTries();
    let retriedCount = 0;
    let resent = 0;
    let before = 0;
    let fellBack = false;
    for (const answer of earlier) {
      if (answer.stopReason !== "error") continue;
      const failure = this.#failureOf(answer);
      if (failure.kind === "too-long" && triesLimit > 0 && resent < triesLimit) {
        resent += 1;
        continue;
      }
      if (terms === undefined) continue;
      const retries = retriesOf(terms, failure, factsOn(answer)?.retries);
      if (retried(terms, failure, retriedCount, retries)) retriedCount += 1;
      else if (failure.kind === "refused" && !fellBack && this.#o.fallback !== undefined) {
        before += retriedCount + 1;
        retriedCount = 0;
        fellBack = true;
      }
    }
    return { retried: retriedCount, resent, before, fellBack };
  }

  /** What broke a failed answer, as `#broke` sorts the one the last call ended with: by its words, what the model layer knew of it, and Pi's verdict on it. */
  #failureOf(answer: AssistantMessage): CallFailure {
    const facts = factsOn(answer) ?? {};
    const model = this.#settings.model ?? this.#on.model;
    const overflow = factsOn(answer) !== undefined ? facts.overflow === true : isContextOverflow(answer, model.contextWindow > 0 ? model.contextWindow : undefined);
    const stop = answer.rawStopReason ?? facts.stop;
    return failureOf(answer.errorMessage ?? "", { ...facts, ...(stop !== undefined ? { stop } : {}), ...(overflow ? { overflow: true } : {}) }, this.#o.terms.retry);
  }

  #finish(stint: Stint, failure: string | undefined): void {
    if (stint.timer !== undefined) this.#clock.clearTimeout(stint.timer);
    if (stint.callTimer !== undefined) this.#clock.clearTimeout(stint.callTimer);
    stint.resumeClock?.();
    stint.resumeClock = undefined;
    // pi's own words for calls the work ended before their step finished: recorded as they are.
    for (const [id, { tool, made, ms }] of stint.reworded) this.#ended(stint, id, tool, made, true, ms);
    stint.reworded.clear();
    const last = stint.last;
    const aborted = stint.stopped.signal.aborted || this.#pi.aborted === true;
    const stopped = stint.halt !== undefined || (aborted && (last === undefined || last.stopReason === "aborted"));
    // A request cut to fit whose tries are spent ends as a refusal as too long does: failed, under its kind (`Stint.broke`).
    const failed = !stopped && (failure !== undefined || last === undefined || last.stopReason === "error" || stint.broke !== undefined);
    if (stopped || failed) this.#settle(stint);
    // An answer that failed or was stopped before anything of it came (a stop from outside the run, Pi's task aborted) is no part of the work, however the stint ended.
    if (this.#pi.state.messages.some(isEmptyAnswer)) this.#pi.state.messages = this.#pi.state.messages.filter((message) => !isEmptyAnswer(message));
    // A message its provider broke off in the middle of is no answer: none of it is the outcome's text.
    const base = { agent: this.agent, usage: stint.usage, text: last !== undefined && !stopped && last.stopReason !== "error" ? textOf(last) : "" };
    let outcome: AgentOutcome;
    const worked = { tools: stint.finished.size, wrote: last !== undefined && last.stopReason !== "error" ? textOf(last) : "" };
    if (stint.halt?.status === "limit") outcome = { ...base, status: "limit", limit: stint.halt.hit, worked };
    else if (stopped) outcome = { ...base, status: "stopped", worked };
    else if (failed) outcome = { ...base, status: "failed", error: failure ?? last?.errorMessage ?? "", failure: failure !== undefined ? "harness" : "model", ...(failure === undefined && stint.broke !== undefined ? { broke: stint.broke } : {}), ...(stint.tooLarge !== undefined ? { tooLarge: stint.tooLarge } : {}) };
    else if (stint.asked !== undefined) {
      outcome = { ...base, status: "asked", question: stint.asked.question };
      this.#asked = stint.asked.call;
    } else outcome = { ...base, status: "done" };
    this.#stint = undefined;
    this.#emit(stint, { kind: "agent_ended", status: outcome.status, ...(outcome.limit !== undefined ? { limit: outcome.limit } : {}), usage: stint.usage });
    // A rule a judging model's answer fired that the work ended before taking in goes back to the run.
    for (const judged of stint.judged.splice(0)) this.#o.questions?.late(this.agent, judged);
    stint.resolve(outcome);
  }

  #halt(stint: Stint, halt: Halt): void {
    if (this.#stint !== stint || stint.halt !== undefined) return;
    stint.halt = halt;
    stint.halted.resolve();
    stint.stopped.abort();
    if (halt.status === "limit") this.#emit(stint, { kind: "limit", hit: halt.hit });
    this.#o.channel?.cut();
    this.#pi.abort(halt.status === "limit" ? "limit" : "stopped");
  }

  /**
   * Completes a call's answer with what it spent, in pi-ai's own report, before anything reads it: Pi
   * records that report in the conversation's ledger (`pi.usage`) and every count of the harness reads
   * the same (`#spent`), so each call's spend is made once. A call stopped part-way (a rule's cut, a
   * stop, a limit) carries what its stream last said, which may be less than it spent: its record says
   * it was cut short (`call_ended.cutShort`). A call its provider broke off most often has no count
   * from its provider, which sends one at the answer's end: where something of its answer came back,
   * what it was sent and what it wrote are estimated as every request's tokens are, and where its model is priced and its
   * provider billed nothing, what those tokens cost is reckoned by pi-ai on the price of the model it
   * was sent to (a stand-in connection's, where one carried it). Where nothing of the answer came
   * back, nothing is estimated. A call no price is known for, and no bill, is marked unpriced. A call
   * whose request never went out spent nothing and is marked nothing.
   */
  #complete(stint: Stint, model: Model<Api>, message: AssistantMessage): void {
    // A copy of its own: a provider may share its live report and go on writing into it.
    const usage = { ...message.usage, cost: { ...message.usage.cost } };
    message.usage = usage;
    if (stint.unmade) return;
    const billed = usage.cost.totalFromProvider === true;
    // A call the run stopped carries what its stream last said, in every book alike (`call_ended.cutShort`); one its provider broke off is estimated.
    if (message.stopReason === "error" && message.content.length > 0) {
      const ratio = this.#ratio();
      let estimated = false;
      if (usage.input + usage.cacheRead + usage.cacheWrite === 0) {
        usage.input = requestTokens(stint.callSent, ratio, this.#o.terms.pictureTokens, this.#counted);
        estimated = true;
      }
      if (usage.output === 0) {
        const written = estimateOf([], message, ratio, this.#o.terms.pictureTokens);
        usage.output = written.out + written.reasoningOut;
        if (written.reasoningOut > 0) usage.reasoning = written.reasoningOut;
        estimated = true;
      }
      stint.estimated = estimated;
      if (estimated) {
        usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
        // A cost its provider billed stands as it is.
        if (stint.price !== undefined && !billed) calculateCost({ ...model, cost: stint.price }, usage);
      }
    }
    if (stint.price === undefined && !billed) usage.cost.unpriced = 1;
    // A whole answer its provider reported no usage for: its counts stay what the provider said (nothing), and the harness's estimate is kept beside them (`Usage.estimated`).
    if (message.stopReason !== "error" && message.stopReason !== "aborted" && usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) {
      const ratio = this.#ratio();
      const written = estimateOf([], message, ratio, this.#o.terms.pictureTokens);
      stint.unreported = { input: requestTokens(stint.callSent, ratio, this.#o.terms.pictureTokens, this.#counted), output: written.out + written.reasoningOut };
    }
  }

  /** What a call spent, as the contract counts it: its answer's own report (`#complete`), with its cost where it was priced or billed. */
  #spent(stint: Stint, message: AssistantMessage): Usage {
    const unreported = stint.unreported;
    return { ...usageOf(message.usage, stint.price !== undefined && !stint.unmade), ...(unreported !== undefined ? { estimated: { calls: 1, ...unreported } } : {}) };
  }

  /**
   * Loads `tools` a search found for it (`LoopToolResult.load`): each one of its own from now on, as
   * its model is declared it, its declaration carried by its next request after its work so far.
   */
  async #load(tools: readonly LoopTool[]): Promise<void> {
    for (const tool of tools) this.#claimed.delete(tool.name);
    const fresh = tools.filter((tool) => !this.#loaded.has(tool.name) && !this.#own.has(tool.name));
    // One let go and found again is offered again.
    const back = tools.filter((tool) => this.#letGo.delete(tool.name));
    if (fresh.length > 0) for (const declared of await this.#pi.load(this.#holdLoaded(fresh))) this.#loaded.set(declared.name, { declared, since: this.#calls });
    if (fresh.length > 0 || back.length > 0) await this.#pi.offer(this.#offered());
  }

  /**
   * Hydrates tools persisted on `AgentDoc.modelTools` from an earlier stretch into `#own`, `#tools`,
   * and `#loaded` so `Seat` and `AgentRunner` agree before the first request runs. Returns only the
   * tools that remain allowed/reachable for this agent so `Seat.#prepare` filters out any others.
   */
  async #restoreLoadedTools(names: readonly string[]): Promise<readonly LoopHeldTool[]> {
    if (!this.#loads || names.length === 0) return [];
    const finds = [...this.#own.values()].find((tool) => tool.finds !== undefined)?.finds;
    if (finds === undefined) return [];
    const declaredInWork = this.#declaredInWork();
    const declarationFor = (held: LoopHeldTool): Tool => {
      const existing = declaredInWork.get(held.name);
      if (existing !== undefined && existing.description === held.description && JSON.stringify(existing.parameters) === JSON.stringify(held.parameters)) return existing;
      return { name: held.name, description: held.description, parameters: held.parameters as Tool["parameters"] };
    };
    const out: LoopHeldTool[] = [];
    const missing: string[] = [];
    for (const name of new Set(names)) {
      if (this.#letGo.has(name)) continue;
      const existing = this.#tools.get(name);
      if (existing !== undefined && this.#own.has(name)) {
        if (!this.#loaded.has(name)) this.#loaded.set(name, { declared: declarationFor(existing), since: this.#calls });
        out.push(existing);
      } else {
        missing.push(name);
      }
    }
    if (missing.length > 0) {
      const found = await Promise.all(missing.map((name) => finds(name, this.agent, this.#o.trace.scope)));
      const tools = found.flatMap((tool) => (tool === undefined ? [] : [tool]));
      if (tools.length > 0) {
        const held = this.#holdLoaded(tools);
        for (const one of held) {
          if (!this.#loaded.has(one.name)) this.#loaded.set(one.name, { declared: declarationFor(one), since: this.#calls });
          out.push(one);
        }
      }
    }
    return out;
  }

  /**
   * The tools its work holds as loaded, found again by its searcher (`LoopTool.finds`) and made its
   * own again, where this process has not: those its work declares now, as pi-ai reads its system
   * messages (`getCurrentTools`), offered; those it declared once and declares no more, let go. A
   * tool out of its reach now stays out, and its next request takes it away.
   */
  async #reload(): Promise<void> {
    if (this.#reloaded) return;
    this.#reloaded = true;
    if (!this.#loads) return;
    const standing = this.#declaredInWork();
    const added = new Set(this.#pi.state.messages.flatMap((message) => (message.role === "system" ? (message.toolsAdded ?? []).map((tool) => tool.name) : [])));
    const finds = [...this.#own.values()].find((tool) => tool.finds !== undefined)?.finds;
    if (added.size === 0 || finds === undefined) return;
    const found = await Promise.all([...added].filter((name) => !this.#own.has(name)).map((name) => finds(name, this.agent, this.#o.trace.scope)));
    const tools = found.flatMap((tool) => (tool === undefined ? [] : [tool]));
    if (tools.length === 0) return;
    for (const declared of await this.#pi.load(this.#holdLoaded(tools))) {
      this.#loaded.set(declared.name, { declared, since: this.#calls });
      if (!standing.has(declared.name)) this.#letGo.set(declared.name, undefined);
    }
    await this.#pi.offer(this.#offered());
  }

  /** Makes `tools` loaded ones of its own, each as its loop is handed it. */
  #holdLoaded(tools: readonly LoopTool[]): LoopHeldTool[] {
    return tools.map((tool) => {
      const held = heldOf(tool, this.#loads);
      this.#own.set(tool.name, tool);
      this.#tools.set(tool.name, held);
      return held;
    });
  }

  /** The tools a search loaded for it that its model is offered now, in the order loaded. */
  #offered(): string[] {
    return [...this.#loaded.keys()].filter((name) => !this.#letGo.has(name));
  }

  /** The tools later system messages of its work declare now, as pi-ai reads them (`getCurrentTools`), by name. */
  #declaredInWork(): Map<string, Tool> {
    return new Map(getCurrentTools(this.#pi.state.messages).map((tool) => [tool.name, tool]));
  }

  /** Its tools loaded by search, as `tool_search` and `window` hold them (`LoopToolCtx.loads`). */
  #loadedTools(): LoadedTools {
    const changes = this.#changes === "native" ? "native" : "additions";
    const blockOf = (message: SystemMessage): number => promptTokens([message], this.#ratio(), this.#o.terms.pictureTokens);
    const declaredTokens = (tool: Tool): number => blockOf({ role: "system", content: "", toolsAdded: [tool], timestamp: 0 });
    return {
      changes,
      list: () =>
        [...this.#loaded].map(([name, { declared, since }]) => {
          const noted = this.#letGo.get(name);
          return { name, tokens: declaredTokens(declared), age: Math.max(0, this.#calls - since), offered: !this.#letGo.has(name), ...(noted !== undefined ? { note: noted.note } : {}) };
        }),
      claim: (names) => {
        const offered = new Set(this.#offered());
        const claimed = names.filter((name) => !offered.has(name) && !this.#claimed.has(name));
        for (const name of claimed) this.#claimed.add(name);
        return claimed;
      },
      offer: async (name, offered, noted) => {
        const loaded = this.#loaded.get(name);
        if (loaded === undefined) return { spared: 0, following: 0, block: 0, line: 0 };
        if (offered) this.#letGo.delete(name);
        else this.#letGo.set(name, noted);
        await this.#pi.offer(this.#offered());
        const tokens = declaredTokens(loaded.declared);
        const line = noted === undefined ? 0 : tokensOf(noted.line, this.#ratio());
        const block = offered ? tokens : blockOf({ role: "system", content: noted?.line ?? "", toolsRemoved: [{ name }], timestamp: 0 });
        if (changes === "native") return { spared: 0, following: block, block, line };
        if (offered) return { spared: -tokens, following: tokens, block, line };
        // Folded into the list its requests open with, the tool leaves the place it was declared at: the cache is written again from there.
        const request = this.#request();
        const at = request.findLastIndex((message) => message.role === "system" && (message.toolsAdded ?? []).some((tool) => tool.name === name));
        return { spared: tokens - line, following: at < 0 ? 0 : promptTokens(request.slice(at) as Message[], this.#ratio(), this.#o.terms.pictureTokens), block, line };
      },
    };
  }

  /**
   * pi's gate before every request (a seat's `beforeTurn`, §13.3): every step that changes what the
   * request carries, done before the request is laid from the conversation's record, so that what
   * it put in place is written there first: the owner's hold and words, a change told, what is handed
   * again, the run's point, the room of a start, and the tools its model is offered now.
   */
  async #gate(): Promise<void> {
    const stint = this.#stint;
    try {
      if (stint !== undefined && stint.stopNext === true && stint.halt === undefined) {
        this.#halt(stint, { status: "stopped" });
        return;
      }
      // The tools its requests declare are its loop's, as its engine resolves them; they never change over its life.
      if (!this.#declared && this.#pi.declared !== undefined) {
        if (this.#loopOpening.first) {
          const text = openingTextOf(this.#loopOpening);
          this.#opening = createInitialSystemMessage(text === "" ? undefined : text, await this.#pi.declared());
        }
        this.#declared = true;
      }
      const hold = this.#o.trace.hold;
      if (stint !== undefined && hold !== undefined && stint.halt === undefined) {
        await this.#held(stint, hold);
        // Its own hold besides the run's: a standing session the owner paused apart.
        const own = stint.halt === undefined ? hold.agent?.(this.agent, this.#o.trace.scope) : undefined;
        if (own !== undefined) await this.#held(stint, own);
      }
      const again = this.#o.again;
      if (stint !== undefined && again !== undefined && stint.halt === undefined && this.#calls > 0) {
        const handed = await again();
        if (handed !== undefined) this.#pi.state.messages = [...this.#pi.state.messages, handed];
      }
      // Asked overflow compaction that placed no summary and had no rescue room: end cleanly as provider-refused (`Q2`).
      if (stint !== undefined && stint.overflowAsked !== undefined && stint.halt === undefined) {
        const asked = stint.overflowAsked;
        stint.overflowAsked = undefined;
        const madeRoom = stint.overflowMadeRoom === true;
        stint.overflowMadeRoom = false;
        if (!madeRoom && !asked.rescued) {
          stint.broke = { failure: asked.failure.kind, tries: stint.before + stint.resent };
          throw new ProviderRefused(asked.refused);
        }
      }
      // Call-1 overflow with earlier turns: deferred here so Pi's `delayMs` sleep finishes before any summary call.
      if (stint !== undefined && stint.overflowEarlier !== undefined && stint.halt === undefined) {
        const earlierAsk = stint.overflowEarlier;
        stint.overflowEarlier = undefined;
        const tokens = requestTokens(this.#prefilled(stint, this.#request()), this.#ratio(), this.#o.terms.pictureTokens, this.#counted) + (this.#writerOpening !== undefined ? promptTokens([this.#writerOpening], this.#ratio(), this.#o.terms.pictureTokens) : 0);
        const done = await untilAborted(
          this.#o.compaction?.compactEarlier({
            fixed: this.#context,
            work: this.#pi.state.messages,
            tokens,
            ...(this.#o.point?.window !== undefined ? { window: this.#o.point.window } : {}),
            signal: stint.stopped.signal,
          }) ?? Promise.resolve(undefined),
          stint.stopped.signal,
        );
        if (stint.halt === undefined) {
          if (done !== undefined) {
            this.#replaceFixed(done.replaces, done.message);
          } else if (!earlierAsk.rescued) {
            stint.broke = { failure: earlierAsk.failure.kind, tries: stint.before + stint.resent };
            throw new ProviderRefused(earlierAsk.refused);
          }
        }
      }
      const point = this.#o.point;
      if (stint !== undefined && point !== undefined && stint.halt === undefined) await this.#atPoint(stint, point, undefined);
      // The tools loaded by search that its model is offered now are what its work declares: one loaded or brought back since its last request, or one a handoff or a summary left out, is declared after its work so far; one let go is taken away there; one whose declaration is no longer what the work declares (its host changed it) is taken away and declared again as it stands now.
      if (this.#loads) {
        const declared = this.#declaredInWork();
        const offered = this.#offered();
        const stale = offered.filter((name) => {
          const was = declared.get(name);
          return was !== undefined && JSON.stringify(was) !== JSON.stringify(this.#loaded.get(name)?.declared);
        });
        const added = offered.filter((name) => !declared.has(name) || stale.includes(name)).flatMap((name) => this.#loaded.get(name)?.declared ?? []);
        const removed = [...declared.keys()].filter((name) => !offered.includes(name) || stale.includes(name));
        // The agent's note on a tool it let go stands where the tool is taken away.
        const notes = removed.flatMap((name) => this.#letGo.get(name)?.line ?? []).join("\n");
        if (added.length > 0 || removed.length > 0) this.#pi.state.messages = [...this.#pi.state.messages, { role: "system", content: notes, ...(added.length > 0 ? { toolsAdded: added } : {}), ...(removed.length > 0 ? { toolsRemoved: removed.map((name) => ({ name })) } : {}), timestamp: this.#clock.now() }];
      }
    } catch (error) {
      if (!(error instanceof ProviderRefused) && stint !== undefined) stint.failure = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /**
   * pi's request hook, before every request, after its gate (`#gate`): the call's model, effort,
   * sampling and longest answer, decided for this request alone; and the request's context, the same
   * for every request of the work (the opening block, the run's fixed context, the agent's own work).
   */
  async #prepare(): Promise<AgentRequestUpdate> {
    const stint = this.#stint;
    try {
      // The rules on what it writes, as the files stand at the start of this call.
      await this.#o.stream?.fresh?.();
      const settings = this.#o.settings?.({ agent: this.agent, call: this.#calls + 1, model: this.#on.model.id }) ?? {};
      this.#settings = settings;
      // A start that goes on from earlier work, weighed as its first request is about to go, after Pi Durable's threshold compaction and the run's point did what they do: past its room it is not sent, and the work ends refused with its size.
      const room = stint?.room;
      if (stint !== undefined && room !== undefined && stint.halt === undefined) {
        stint.room = undefined;
        const start = requestTokens(this.#prefilled(stint, this.#request()), this.#ratio(), this.#o.terms.pictureTokens, this.#counted);
        if (start > room.tokens) {
          stint.tooLarge = { start, room: room.tokens };
          const added = room.added;
          if (added === "start") this.#pi.state.messages = this.#pi.state.messages.slice(0, stint.from);
          else if (added !== undefined && added.length > 0) this.#pi.state.messages = this.#pi.state.messages.filter((message) => !added.includes(message));
          throw new Error(room.refused(start));
        }
      }
      // SeatWork lays Pi's active context after this hook. Prefill goes through laid().after once.
      return { model: settings.model ?? this.#on.model, thinkingLevel: settings.effort ?? this.#on.thinkingLevel ?? "off" };
    } catch (error) {
      if (!(error instanceof ProviderRefused) && stint !== undefined) stint.failure = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /**
   * The owner's hand on the run (§14, C-19), before each request: the agent waits here while the run
   * is held, and takes in what the owner said to it as his words. A stop ends the wait and the work
   * with it.
   */
  async #held(stint: Stint, hold: RunHold): Promise<void> {
    const call = this.#calls + 1;
    if (hold.held) {
      const since = this.#clock.now();
      this.#emit(stint, { kind: "paused", call });
      stint.waitingAtGate = true;
      try {
        await hold.until(stint.stopped.signal);
      } finally {
        stint.waitingAtGate = false;
      }
      if (stint.halt !== undefined) return;
      this.#emit(stint, { kind: "resumed", call, ms: this.#clock.now() - since });
    }
    for (const words of hold.said(this.agent)) {
      this.#emit(stint, { kind: "said", call, text: words });
      this.#pi.state.messages = [...this.#pi.state.messages, this.#message([this.#o.texts.said?.({ words }) ?? words], "brief")];
    }
  }

  /** The request as it would go now: the opening block, the run's fixed context, then the agent's own work. */
  #request(): Message[] {
    return [...(this.#opening !== undefined ? [this.#opening] : []), ...this.#context, ...this.#pi.state.messages];
  }

  /** The characters to a token every count of this agent's is made at: the ratio of the connection its calls go on now (`#counting`), else the user's `tokens.charsPerToken`. */
  #ratio(): number {
    return ratioOn(this.#o.terms, this.#counting());
  }

  /** The connection this agent's calls go on now, by its name: the one a connection for refusals moved it to (`#fallBack`), else the one it was made with; while a call is carried by a stand-in for a gone one, that stand-in's, until the call ends. */
  #counting(): string {
    return this.#count.connection;
  }

  /** The request with the prefilled start after it, while the stretch under way holds no answer of the model's: what the model's first answer of the stretch goes on from. */
  #prefilled(stint: Stint | undefined, messages: Message[]): Message[] {
    const prefill = this.#o.prefill;
    if (prefill === undefined || stint === undefined || this.#pi.state.messages.slice(stint.from).some((message) => message.role === "assistant")) return messages;
    return [...messages, prefill];
  }

  /**
   * Asks the run's point about the request as it would go now (§11), with the provider's words when
   * it refused the call as too long, and puts in place what the point gives. A stop does not wait on
   * it. Whether anything was put in place.
   */
  async #atPoint(stint: Stint, point: RequestPoint, refused: string | undefined): Promise<boolean> {
    const messages = this.#request();
    const from = this.#opening !== undefined ? 1 : 0;
    const to = from + this.#context.length;
    // The model layer's own estimate of the whole request as it is sent, the tools its opening block declares and a prefilled start it goes on from included, as its limits count it.
    const estimate = requestTokens(this.#prefilled(stint, messages), this.#ratio(), this.#o.terms.pictureTokens, this.#counted) + (this.#writerOpening !== undefined ? promptTokens([this.#writerOpening], this.#ratio(), this.#o.terms.pictureTokens) : 0);
    const request: PendingRequest = {
      agent: this.agent,
      call: this.#calls + 1,
      messages,
      context: { from, to },
      window: point.window,
      reserve: point.reserve,
      tokens: estimate,
      ...(refused !== undefined ? { refused } : {}),
      signal: stint.stopped.signal,
      ...(stint.parent !== undefined ? { parent: stint.parent } : {}),
    };
    const spans = await untilAborted(Promise.resolve(point.check(request)), stint.stopped.signal);
    if (spans === undefined || spans.length === 0 || stint.halt !== undefined) return false;
    await this.#apply(stint, spans, messages, from, to);
    return true;
  }

  /**
   * Puts in place the spans the run's point gave, each over the request it was shown (`messages`,
   * whose fixed context runs from `from` up to `to`): one in the fixed context replaces messages of
   * it, and its requests send another front from then on; one in the agent's own work replaces
   * messages of pi's transcript, and what it puts there that the request did not hold stands for its
   * older work as a summary, unless whoever made it marked it otherwise (`madeAs`). What is
   * put in place holds for every later request. A span that reaches the opening block (R-119) or past
   * the request, crosses from the fixed context into the agent's own work, overlaps another, or parts
   * a tool call from its result puts nothing in place: the work fails on it.
   */
  async #apply(stint: Stint, spans: readonly RequestSpan[], messages: readonly Message[], from: number, to: number): Promise<void> {
    // From the end of the request back: of two that begin together (an empty fixed context's span, and one of the work after it), the one that reaches further first.
    const ordered = [...spans].sort((a, b) => b.from - a.from || b.to - a.to);
    let end = messages.length;
    for (const span of ordered) {
      const where = `${span.from} to ${span.to}`;
      if (!Number.isInteger(span.from) || !Number.isInteger(span.to) || span.from < from || span.from > span.to || span.to > end) throw new Error(`The run's point gave a span outside the request, over its opening block, or over another span: ${where}.`);
      if (span.from < to && span.to > to) throw new Error(`The run's point gave a span that crosses from the fixed context into the agent's own work: ${where}.`);
      if (span.to > to && partsCall(messages, span.from, span.to)) throw new Error(`The run's point gave a span that parts a tool call from its result: ${where}.`);
      end = span.from;
    }
    if (this.#o.evidence?.edit) await this.#o.evidence.edit({ messages, spans: ordered, from, to });
    const work = this.#pi.state.messages.slice();
    // What a span puts in place that the request did not hold stands for the agent's older work, unless whoever made it marked it otherwise.
    const held = new Set<Message>(messages);
    for (const span of ordered) {
      if (span.to <= to) {
        this.#context.splice(span.from - from, span.to - span.from, ...span.messages);
        this.#fixed += 1;
        continue;
      }
      for (const message of span.messages) if (!held.has(message) && !made.has(message)) made.set(message, "summary");
      const at = span.from - to;
      const gone = span.to - span.from;
      work.splice(at, gone, ...span.messages);
      if (stint.from >= at + gone) stint.from += span.messages.length - gone;
      else if (stint.from > at) stint.from = at + span.messages.length;
    }
    this.#pi.state.messages = work;
  }

  /**
   * What broke the stint's last call, judged once for its resend or its retry, its connection's own
   * count of retries, and its provider's own reason for the stop, where it gave one (the answer's, else
   * the model layer's): a failure, by `failureOf` with what the model layer knew of it (the facts the
   * failed answer carries, `FACTS`) and Pi's verdict on the answer (`Stint.overflow`), an answer its
   * provider cut to fit among them, which the connection's stream ended as a request too long with no
   * words. Undefined for any other answer.
   */
  #broke(stint: Stint): { failure: CallFailure; retries: number | undefined; stop?: string } | undefined {
    const last = stint.last;
    const facts = stint.facts ?? {};
    stint.facts = undefined;
    if (last === undefined) return undefined;
    // The provider's stop reason, where the answer kept it: a seat's loop keeps the answer as the model layer gave it.
    const stop = last.rawStopReason ?? facts.stop;
    if (last.stopReason !== "error" || last.diagnostics?.some(d => d.type === "rph.evidence")) return undefined;
    return { failure: failureOf(last.errorMessage ?? "", { ...facts, ...(stop !== undefined ? { stop } : {}), ...(stint.overflow === true ? { overflow: true } : {}) }, this.#o.terms.retry), retries: facts.retries, ...(stop !== undefined ? { stop } : {}) };
  }

  /**
   * After a call failed (§13.2), where trying again can help (its kind's switch on, a try left):
   * what the broken call produced leaves the transcript (its thinking, its text, a tool call it had
   * not finished, so no tool runs from a call that did not end whole), and after the wait the call goes
   * out again, a call like any other against every limit. Where some of the reply had been shown, it
   * goes on from where that ends, under the line that says so, and what it writes is joined to it as
   * after a rule's cut; else it goes out as it was. A request the provider refused under its own
   * policy is kept whole where the settings ask it, and once its own tries are spent goes on the
   * connection for refusals where one is named (`#fallBack`). Gives the work that sends it again.
   */
  async #retry(stint: Stint, failure: CallFailure, connectionRetries: number | undefined, stop: string | undefined): Promise<RetryDecision> {
    const terms = this.#o.terms.retry;
    const last = stint.last;
    if (terms === undefined || last === undefined) return { retry: false };
    const words = last.errorMessage ?? "";
    const retries = retriesOf(terms, failure, connectionRetries);
    const wait = retried(terms, failure, stint.retried, retries) ? retryWait(terms, stint.retried, failure.asked) : undefined;
    const tries = stint.retried + 1;
    const refused = failure.kind === "refused" ? { words, ...(failure.category !== undefined ? { category: failure.category } : {}), connection: this.#on.connection, model: last.model } : undefined;
    const kept = refused !== undefined ? this.#o.keep?.(this.#calls, stint.callSent, this.#opening, [...this.#tools.keys()], refused) : undefined;
    this.#emit(stint, {
      kind: "call_failed",
      call: this.#calls,
      failure: failure.kind,
      words,
      at: this.#brokeAt(stint, last),
      ...(failure.status !== undefined ? { status: failure.status } : {}),
      tries,
      retries,
      retried: wait !== undefined,
      ...(wait !== undefined ? { wait } : {}),
      ...(failure.asked !== undefined ? { asked: failure.asked } : {}),
      ...(failure.category !== undefined ? { category: failure.category } : {}),
      ...(kept !== undefined ? { kept } : {}),
      ...(stop !== undefined ? { stop } : {}),
    });
    if (wait === undefined) {
      if (refused !== undefined && (await this.#fallBack(stint, failure))) {
        stint.before += tries;
        stint.retried = 0;
        this.#pi.state.messages = this.#pi.state.messages.slice(0, stint.callFrom);
        return this.#again(stint, 0);
      }
      stint.broke = { failure: failure.kind, tries: stint.before + tries, ...(failure.category !== undefined ? { category: failure.category } : {}), ...(refused !== undefined ? { connection: refused.connection } : {}) };
      return { retry: false };
    }
    stint.retried = tries;
    this.#pi.state.messages = this.#pi.state.messages.slice(0, stint.callFrom);
    return this.#again(stint, wait);
  }

  /**
   * The decision that makes a broken call again after `delayMs`, which Pi sleeps: under `given` (a
   * rule's line), else on from what of the reply was shown, under the line that says so, else as it
   * was. The line joins the work, and is the next try's input in Pi's record; the conversation follows
   * the model its next call goes on first (`#follow`).
   */
  async #again(stint: Stint, delayMs: number, given?: UserMessage): Promise<RetryDecision> {
    let message = given;
    if (message === undefined) {
      const shown = this.#o.channel?.tail() ?? "";
      const goOn = shown === "" ? "" : (this.#o.texts.continueAfterBreak?.({ shown, ...this.#o.channel?.marks }) ?? "");
      if (goOn !== "") message = this.#message([goOn], "reminder");
    }
    if (message !== undefined) this.#pi.state.messages = [...this.#pi.state.messages, message];
    await this.#follow();
    if (stint.halt !== undefined) return { retry: false };
    return { retry: true, delayMs, ...(message !== undefined ? { input: typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content } : {}) };
  }

  /** What its loop's conversation was last configured to (`#configure`). */
  #configured: { provider: string; id: string; level: ModelThinkingLevel | null } | undefined;

  /** Configures its loop's conversation to `model` at `level`, where it is not configured so already: no change, no write. */
  #configure(model: Model<Api>, level: ModelThinkingLevel | null): Promise<void> {
    const was = this.#configured;
    if (was !== undefined && was.provider === model.provider && was.id === model.id && was.level === level) return Promise.resolve();
    this.#configured = { provider: model.provider, id: model.id, level };
    return this.#pi.configure(model, level);
  }

  /**
   * Before its next call (the end of a round, an answer the work goes on after, a run's start), its
   * loop's conversation is configured to the model that call goes on, where that is not the one it is
   * configured to: a setting's model for that call; else the one its connection gives now (a stand-in
   * for a connection removed, its model changed), where the model layer can say (`RunsOn.next`); else
   * its own. pi durable looks the model up before the request hook, so it is done here, not there.
   * Where the model layer cannot say (no connection to run on), the call says why itself.
   */
  async #follow(): Promise<void> {
    const on = this.#on;
    const setting = this.#o.settings?.({ agent: this.agent, call: this.#calls + 1, model: on.model.id });
    let model = setting?.model;
    let level: ModelThinkingLevel | null = setting?.effort ?? levelOf(on.thinkingLevel, on.effortSet);
    if (model === undefined) {
      let next: NextModel | undefined;
      try {
        next = await on.next?.();
      } catch {
        next = undefined;
      }
      model = next?.model ?? on.model;
      if (next !== undefined && setting?.effort === undefined) level = levelOf(next.thinkingLevel, next.asked);
      if (next?.canDefer !== undefined) this.#on = { ...on, canDefer: next.canDefer };
    }
    await this.#configure(model, level);
  }

  /**
   * A refused call whose tries are spent, on an agent given a connection for refusals: once in its
   * life it is moved there (`RunnerOptions.fallback`), and every call of its goes there from then on;
   * told in the trace (`call_fallback`), with why where none could be had. Whether the call goes again.
   */
  async #fallBack(stint: Stint, failure: CallFailure): Promise<boolean> {
    const fallback = this.#o.fallback;
    if (fallback === undefined || this.#fellBack) return false;
    this.#fellBack = true;
    const from = { connection: this.#on.connection, model: (this.#settings.model ?? this.#on.model).id };
    let found: RunsOn | { error: string } | undefined;
    try {
      found = await untilAborted(fallback(), stint.stopped.signal);
    } catch (error) {
      found = { error: error instanceof Error ? error.message : String(error) };
    }
    if (found === undefined || stint.halt !== undefined) return false;
    if ("error" in found) {
      this.#emit(stint, { kind: "call_fallback", call: this.#calls, failure: failure.kind, from, error: found.error });
      return false;
    }
    this.#on = found;
    this.#count.connection = found.connection;
    // Its conversation is configured to the connection it moved to before the call goes again.
    await this.#configure(found.model, levelOf(found.thinkingLevel, found.effortSet));
    this.#emit(stint, { kind: "call_fallback", call: this.#calls, failure: failure.kind, from, to: { connection: found.connection, model: found.model.id } });
    return true;
  }

  /** Where a call that failed broke: after some of the reply was shown in it; else in the piece it was writing (thinking, a tool call, text); else before any of its answer came. */
  #brokeAt(stint: Stint, message: AssistantMessage): CallBreakPoint {
    if ((this.#o.channel?.shown.length ?? 0) > stint.shownAt) return "shown";
    const piece = message.content.at(-1);
    return piece === undefined ? "before" : piece.type === "toolCall" ? "tool-call" : piece.type === "thinking" ? "thinking" : "text";
  }

  /** Replaces a fixed-context message (e.g. `session:carry`) in `#context` and notifies the window. */
  #replaceFixed(replaces: Message, message: Message): void {
    let at = this.#context.indexOf(replaces);
    if (at < 0) {
      const target = sentOf(replaces);
      at = this.#context.findIndex((candidate) => sentOf(candidate) === target);
    }
    if (at < 0) return;
    const prev = this.#context[at]!;
    this.#context[at] = message;
    this.#fixed += 1;
    this.#o.point?.replaceFixed?.(prev, message);
  }

  /** Call number at which mid-work net compaction was last checked/armed, preventing repeat triggers on the same call if declined. */
  #netCheckedCall = -1;

  /** Mid-work net check (`4.51 (e)`): if `sizes.compactAtWorkTokens` is set and held tokens pass it, arm Pi Durable blocking compaction over the oldest active pieces. */
  async #checkNet(): Promise<boolean> {
    const net = this.#o.net;
    const threshold = net?.work;
    const stint = this.#stint;
    if (net === undefined || typeof threshold !== "number" || threshold <= 0 || stint === undefined || stint.halt !== undefined) return false;
    if (this.#netCheckedCall === this.#calls) return false;
    const heldTokens = this.windowSize().tokens;
    if (heldTokens <= threshold) return false;
    this.#netCheckedCall = this.#calls;
    const plan = await net.plan(threshold, "work", heldTokens);
    if (plan === undefined) return false;
    return (await this.#pi.armNet?.(plan)) === true;
  }

  /** Runs an idle net compaction on Pi Durable (`4.51 (e)`, at close). */
  async compactNet(plan: NetCompactPlan): Promise<boolean> {
    return (await this.#pi.compactNet?.(plan)) ?? false;
  }

  /**
   * Pi Durable's `CompactionTask.beforeCompact` handler: rescue-first on blocking threshold (`Q13`),
   * then fork-based save, earlier turns, and `Summarizer` via `RunCompactor`. Never returns
   * `undefined`, so Pi's built-in `PI_WORDS` summarizer never runs.
   */
  async #beforeCompact(input: BeforeCompactInput): Promise<BeforeCompactDecision> {
    const compaction = this.#o.compaction;
    const stint = this.#stint;
    if (compaction === undefined) return { kind: "decline" };
      // Rescue first on blocking threshold compaction if rescuable tool results bring the request within room (`Q13`), except for net compactions (`4.51 (e)`).
      if (input.blocking && input.piReason === "threshold" && input.net === undefined && this.#o.point?.rescue !== undefined && stint !== undefined && stint.halt === undefined) {
      const rescued = await this.#rescuePoint(stint, this.#o.point, undefined, input.before);
      if (stint.halt !== undefined) return { kind: "decline" };
      if (rescued?.fits === true) {
        stint.overflowMadeRoom = true;
        return { kind: "decline", madeRoom: true };
      }
    }
    // Map `input.start` back to live `#context` references where `sentOf` matches so `session:carry` replacement keeps exact identity.
    const start = input.start.map((msg, i) => {
      const live = this.#context[i];
      return live !== undefined && sentOf(live) === sentOf(msg) ? live : msg;
    });
    const decision = await compaction.beforeCompact({ ...input, start, ...(stint?.room !== undefined ? { roomTokens: stint.room.tokens } : {}) });
    if (decision.earlierUpdated !== undefined) this.#replaceFixed(decision.earlierUpdated.replaces, decision.earlierUpdated.message);
    if (stint !== undefined && (decision.kind === "summary" || decision.madeRoom === true)) stint.overflowMadeRoom = true;
    return decision;
  }

  /**
   * Adopts Pi Durable's `CompactionEntry` into `#context`, `#pi.state.messages`, and `Window` at
   * `beforeTurn`, preserving live object identity for fixed context and kept work (`Q3`) and
   * queueing `compacted` emission for the first request actually carrying it (`Q11`).
   */
  #adoptCompaction(info: { headId: number; fixed: Message[]; work: Message[]; data: JsonObject }): void {
    const oldFixed = this.#context;
    const fixed = info.fixed.map((msg, i) => {
      const live = oldFixed[i];
      if (live !== undefined && sentOf(live) === sentOf(msg)) return live;
      const bySent = oldFixed.find((candidate) => sentOf(candidate) === sentOf(msg));
      return bySent ?? msg;
    });
    const oldWork = this.#pi.state.messages;
    const oldBySent = new Map<string, Message[]>();
    for (const msg of oldWork) {
      const key = sentOf(msg);
      const list = oldBySent.get(key) ?? [];
      list.push(msg);
      oldBySent.set(key, list);
    }
    const rescuedPending = this.#stint?.overflowAsked?.rescued === true;
    const oldResults = new Map<string, ToolResultMessage>();
    if (rescuedPending) {
      for (const msg of oldWork) if (msg.role === "toolResult") oldResults.set(msg.toolCallId, msg);
    }
    const work = info.work.map((msg, idx) => {
      if (idx === 0) return madeAs(msg, "summary");
      if (rescuedPending && msg.role === "toolResult") {
        const liveResult = oldResults.get(msg.toolCallId);
        if (liveResult !== undefined && sentOf(liveResult) !== sentOf(msg)) return liveResult;
      }
      const list = oldBySent.get(sentOf(msg));
      const matched = list?.shift();
      return matched ?? msg;
    });
    // Preserve any un-synced rescue notice appended in memory during `#overflow`.
    if (rescuedPending) {
      const lastOld = oldWork.at(-1);
      if (lastOld !== undefined && made.get(lastOld) === "reminder" && !work.some((m) => sentOf(m) === sentOf(lastOld))) {
        work.push(lastOld);
      }
    }
    this.#context.splice(0, this.#context.length, ...fixed);
    this.#fixed += 1;
    this.#pi.state.messages = work;
    this.#counted = undefined;
    if (this.#stint !== undefined && this.#stint.from > work.length) this.#stint.from = work.length;
    this.#o.point?.adopted?.(fixed, work);
    const summary = typeof info.data["summary"] === "string" ? info.data["summary"] : undefined;
    if (summary !== undefined) {
      const rawReason = info.data["rphReason"] ?? info.data["reason"];
      const reason: "would-not-fit" | "background" | "refused" | "asked" =
        rawReason === "background" || rawReason === "refused" || rawReason === "asked" || rawReason === "would-not-fit"
          ? rawReason
          : rawReason === "overflow"
            ? "refused"
            : rawReason === "manual"
              ? "asked"
              : "would-not-fit";
      const before = typeof info.data["before"] === "number" ? info.data["before"] : 0;
      const id = typeof info.data["id"] === "string" ? info.data["id"] : undefined;
      this.#pendingCompaction = { ...(id !== undefined ? { id } : {}), entryId: info.headId, summary, reason, before };
    }
  }

  /** Runs rescue alone on `point` and applies any rescued spans to `#context` / `#pi.state.messages`. */
  async #rescuePoint(stint: Stint, point: RequestPoint, refused: string | undefined, overrideTokens?: number): Promise<{ fits: boolean } | undefined> {
    if (point.rescue === undefined) return undefined;
    const messages = this.#request();
    const from = this.#opening !== undefined ? 1 : 0;
    const to = from + this.#context.length;
    const estimate = overrideTokens ?? requestTokens(this.#prefilled(stint, messages), this.#ratio(), this.#o.terms.pictureTokens, this.#counted) + (this.#writerOpening !== undefined ? promptTokens([this.#writerOpening], this.#ratio(), this.#o.terms.pictureTokens) : 0);
    const request: PendingRequest = {
      agent: this.agent,
      call: this.#calls + 1,
      messages,
      context: { from, to },
      window: point.window,
      reserve: point.reserve,
      tokens: estimate,
      ...(refused !== undefined ? { refused } : {}),
      signal: stint.stopped.signal,
      ...(stint.parent !== undefined ? { parent: stint.parent } : {}),
    };
    const rescued = await untilAborted(point.rescue(request), stint.stopped.signal);
    if (rescued === undefined || rescued.spans.length === 0 || stint.halt !== undefined) return undefined;
    await this.#apply(stint, rescued.spans, messages, from, to);
    return { fits: rescued.fits };
  }

  /**
   * After the provider refused a call as too long (§11, `failureOf`'s `too-long`), or cut its request
   * to fit and wrote nothing: past `compaction.overflowTries`, falls through to `#retry`; otherwise
   * runs rescue first (`Q13`), retrying without `compact: true` if rescue brought the request within
   * room, or asking Pi Durable for `{ retry: true, compact: true, delayMs }` (letting Pi sleep any
   * provider-asked wait durably). Call-1 overflows with earlier turns defer earlier-turns compaction
   * to `#gate` after Pi's `delayMs` sleep.
   */
  async #overflow(stint: Stint, failure: CallFailure, stop: string | undefined, compactable: boolean): Promise<RetryDecision | undefined> {
    const triesLimit = this.#overflowTries();
    const last = stint.last;
    if (last === undefined || triesLimit <= 0 || stint.resent >= triesLimit) return undefined;
    const point = this.#o.point;
    const compaction = this.#o.compaction;
    if (point === undefined && compaction === undefined) return undefined;
    const nextTry = stint.resent + 1;
    this.#pi.state.messages = this.#pi.state.messages.slice(0, stint.callFrom);
    const terms = this.#o.terms.retry;
    const wait = terms !== undefined ? askedWaitOf(terms, failure.asked) : undefined;
    const delayMs = wait ?? 0;
    const tell = (): void =>
      this.#emit(stint, {
        kind: "call_failed",
        call: this.#calls,
        failure: failure.kind,
        words: last.errorMessage ?? "",
        at: this.#brokeAt(stint, last),
        ...(failure.status !== undefined ? { status: failure.status } : {}),
        tries: nextTry,
        retries: triesLimit,
        retried: true,
        ...(wait !== undefined ? { wait } : {}),
        ...(failure.asked !== undefined ? { asked: failure.asked } : {}),
        ...(stop !== undefined ? { stop } : {}),
      });
    // Rescue first (`Q13`): if rescue answers the refusal within room, retry without asking Pi to compact.
    if (point?.rescue !== undefined) {
      const rescued = await this.#rescuePoint(stint, point, last.errorMessage ?? "");
      if (stint.halt !== undefined) return { retry: false };
      if (rescued?.fits === true) {
        stint.resent = nextTry;
        tell();
        await this.#follow();
        return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs };
      }
      if (compactable && compaction !== undefined) {
        stint.resent = nextTry;
        stint.overflowAsked = { rescued: rescued !== undefined, refused: last.errorMessage ?? "", failure, ...(stop !== undefined ? { stop } : {}) };
        stint.overflowMadeRoom = false;
        tell();
        await this.#follow();
        return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs, compact: true };
      }
      if (compaction?.earlier?.left() === true) {
        stint.resent = nextTry;
        stint.overflowEarlier = { rescued: rescued !== undefined, refused: last.errorMessage ?? "", failure, ...(stop !== undefined ? { stop } : {}) };
        tell();
        await this.#follow();
        return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs };
      }
      if (rescued !== undefined) {
        stint.resent = nextTry;
        tell();
        await this.#follow();
        return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs };
      }
      return undefined;
    }
    // Custom `RequestPoint` without `rescue` (unit tests).
    if (point !== undefined && compaction === undefined) {
      if (!(await this.#atPoint(stint, point, last.errorMessage ?? ""))) return undefined;
      if (stint.halt !== undefined) return { retry: false };
      stint.resent = nextTry;
      tell();
      await this.#follow();
      return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs };
    }
    if (compactable && compaction !== undefined) {
      stint.resent = nextTry;
      stint.overflowAsked = { rescued: false, refused: last.errorMessage ?? "", failure, ...(stop !== undefined ? { stop } : {}) };
      stint.overflowMadeRoom = false;
      tell();
      await this.#follow();
      return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs, compact: true };
    }
    if (compaction?.earlier?.left() === true) {
      stint.resent = nextTry;
      stint.overflowEarlier = { rescued: false, refused: last.errorMessage ?? "", failure, ...(stop !== undefined ? { stop } : {}) };
      tell();
      await this.#follow();
      return stint.halt !== undefined ? { retry: false } : { retry: true, delayMs };
    }
    return undefined;
  }

  /**
   * Whether a call may go out, and the room its answer has: a limit reached here or above it, the
   * call's prompt past its own limit, or less room left under a limit than the floor stops it.
   */
  #limitsBefore(model: Model<Api>, messages: readonly Message[]): Room {
    const reached = this.#budget.reached(this.agent)[0];
    if (reached !== undefined) return { hit: reached };
    const limits = this.#o.limits ?? {};
    const prompt = requestTokens(messages, this.#ratio(), this.#o.terms.pictureTokens, this.#counted);
    if (limits.callTokensIn !== undefined && prompt > limits.callTokensIn) return { hit: { limit: "callTokensIn", per: "agent", max: limits.callTokensIn, value: prompt, agent: this.agent } };
    // A limit on tokens sent and written together counts the call's own prompt before its answer's room, the part its provider will likely read again from its cache at that limit's weight.
    return this.#budget.room(this.agent, { floor: this.#o.terms.answerFloor, bounds: [model.maxTokens > 0 ? model.maxTokens : undefined, this.#settings.maxTokens, limits.callTokensOut], prompt: { tokens: prompt, cached: this.#cachedLast } });
  }

  #pauseRunTimer(stint: Stint): void {
    if (stint.timer === undefined) return;
    this.#clock.clearTimeout(stint.timer);
    stint.timer = undefined;
    stint.timeActiveMs += Math.max(0, this.#clock.now() - stint.timerStartedAt);
  }

  #resumeRunTimer(stint: Stint): void {
    if (stint.timeBudget === undefined || stint.timer !== undefined || stint.halt !== undefined) return;
    const max = stint.timeBudget;
    const left = Math.max(0, max - stint.timeActiveMs);
    stint.timerStartedAt = this.#clock.now();
    stint.timer = this.#clock.setTimeout(() => {
      this.#halt(stint, { status: "limit", hit: { limit: "time", per: "agent", max, value: max, agent: this.agent } });
    }, left);
  }

  #deferredPolicy(): { maxWaitMs?: number; pollIntervalMs?: number } {
    const d = this.#o.terms.deferred;
    return {
      ...(d?.waitMs !== undefined ? { maxWaitMs: d.waitMs } : {}),
      ...(d?.pollMs !== undefined ? { pollIntervalMs: d.pollMs } : {}),
    };
  }

  #deferAsk(): true | "15m" | "1h" | "24h" | undefined {
    if (this.#o.deferred !== true || this.#on.canDefer !== true) return undefined;
    const own = this.#o.agentDeferred;
    let enabled: boolean;
    if (own !== undefined) enabled = own === "on";
    else {
      const conn = this.#o.terms.deferred?.connections[this.#on.connection];
      enabled = conn !== undefined && conn !== null ? conn === "on" : (this.#o.terms.deferred?.enabled === true);
    }
    if (!enabled) return undefined;
    return this.#o.terms.deferred?.window ?? true;
  }

  #onDeferred(message: AssistantMessage): void {
    const stint = this.#stint;
    if (stint === undefined || stint.halt !== undefined) return;
    if (stint.callTimer !== undefined) {
      this.#clock.clearTimeout(stint.callTimer);
      stint.callTimer = undefined;
    }
    this.#pauseRunTimer(stint);
    stint.resumeClock ??= this.#o.pauseClock?.();
    const at = this.#clock.now();
    stint.deferring = { since: at };
    const pollMs = this.#o.terms.deferred?.pollMs ?? message.deferred?.pollAfterMs ?? 5000;
    this.#emit(stint, {
      kind: "call_deferred",
      call: this.#calls,
      model: message.model,
      pollAt: at + pollMs,
      ...(message.deferred?.expiresAt !== undefined ? { expiresAt: message.deferred.expiresAt } : {}),
    });
  }

  #onDeferredResolved(message: AssistantMessage): void {
    const stint = this.#stint;
    if (stint === undefined) return;
    const at = this.#clock.now();
    if (!stint.calling) {
      this.#calls += 1;
      stint.usage.calls += 1;
      stint.countedIn = this.#budget.begin();
      stint.callText = "";
      stint.callThinking = "";
      stint.callStartedAt = at;
      stint.callSent = this.#pi.state.messages;
      stint.facts = undefined;
      stint.shownAt = this.#o.channel?.shown.length ?? 0;
      stint.unmade = false;
      stint.price = undefined;
      stint.estimated = false;
      stint.unreported = undefined;
      stint.callCache = undefined;
      stint.callLayout = undefined;
      stint.callFront = `${this.#on.model.id}\n${this.#fixed}`;
      stint.callFrontSent = this.#fronts.has(stint.callFront);
      stint.callFrom = this.#pi.state.messages.length;
      stint.calling = true;
      stint.writing.clear();
      stint.sent.clear();
      this.#emit(stint, {
        kind: "call_started",
        call: this.#calls,
        connection: this.#on.connection,
        model: this.#on.model.id,
        deferred: this.#deferAsk() ?? true,
        messages: this.#pi.state.messages.length,
        tools: this.#tools.size,
      });
    }
    const waitedMs = stint.deferring !== undefined ? Math.max(0, at - stint.deferring.since) : 0;
    stint.deferring = undefined;
    stint.resumeClock?.();
    stint.resumeClock = undefined;
    this.#resumeRunTimer(stint);
    stint.callStartedAt = at;
    const billed = message.usage.cost.totalFromProvider === true;
    stint.deferredResolved = { waitedMs, billed };
    if (!billed) {
      stint.price = undefined;
      message.usage = {
        ...message.usage,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 },
      };
    }
    this.#complete(stint, this.#on.model, message);
    if (!billed) {
      message.usage = {
        ...message.usage,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 },
      };
    }
  }

  #onDeferredFallback(info: { waitedMs: number; reason: "wait" | "expired" }): void {
    const stint = this.#stint;
    if (stint === undefined) return;
    const waitedMs = stint.deferring !== undefined ? Math.max(0, this.#clock.now() - stint.deferring.since) : info.waitedMs;
    stint.deferring = undefined;
    stint.resumeClock?.();
    stint.resumeClock = undefined;
    this.#resumeRunTimer(stint);
    stint.deferredFallback = { waitedMs };
    this.#emit(stint, {
      kind: "call_deferred_fallback",
      call: stint.calling ? this.#calls : this.#calls + 1,
      waitedMs,
      reason: info.reason,
    });
  }

  /** The model call pi's loop makes, wrapped: limits first, then the settings decided for its request, then a stream that ends the moment the work stops. */
  #call(model: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions | undefined): AssistantMessageEventStream {
    const out = createAssistantMessageEventStream();
    const stint = this.#stint;
    const signal = options?.signal;
    const admission = this.#admission;
    this.#admission = undefined;
    const isFallback = stint !== undefined && stint.calling && stint.deferredFallback !== undefined && options?.deferred === false;
    let room: number | undefined;
    if (stint !== undefined && stint.halt === undefined && !isFallback) {
      const before = this.#limitsBefore(model, context.messages);
      if ("hit" in before) this.#halt(stint, { status: "limit", hit: before.hit });
      else room = before.room;
    } else if (stint !== undefined && stint.halt === undefined && isFallback) {
      const limits = this.#o.limits ?? {};
      const prompt = requestTokens(context.messages, this.#ratio(), this.#o.terms.pictureTokens, this.#counted);
      const checked = this.#budget.room(this.agent, { floor: this.#o.terms.answerFloor, bounds: [model.maxTokens > 0 ? model.maxTokens : undefined, this.#settings.maxTokens, limits.callTokensOut], prompt: { tokens: prompt, cached: this.#cachedLast } });
      if ("hit" in checked) this.#halt(stint, { status: "limit", hit: checked.hit });
      else room = checked.room;
    }
    const now = (): number => this.#clock.now();
    if (stint === undefined || stint.halt !== undefined || signal?.aborted === true) {
      // No call was made: it spent nothing, and is marked nothing.
      endAborted(out, emptyAnswer(model, now()), () => {});
      return out;
    }
    if (!isFallback) {
      this.#calls += 1;
      // Counted as it begins, its cost not yet known, in every budget its budget counts into now: its end makes this count the call's own there (`message_end`).
      stint.usage.calls += 1;
      stint.countedIn = this.#budget.begin();
    }
    const sampling = this.#settings.sampling ?? this.#o.terms.sampling;
    const settings: CallSettings = { ...this.#settings, ...(sampling !== undefined ? { sampling } : {}), ...(room !== undefined ? { maxTokens: room } : {}) };
    stint.callText = "";
    stint.callThinking = "";
    stint.callStartedAt = now();
    stint.callSent = context.messages;
    stint.facts = undefined;
    stint.shownAt = this.#o.channel?.shown.length ?? 0;
    stint.unmade = false;
    stint.price = undefined;
    stint.estimated = false;
    stint.unreported = undefined;
    stint.callCache = undefined;
    stint.callLayout = undefined;
    // The front this request sends: its model, and the run's fixed context as it stands (its opening block and its tools never change).
    stint.callFront = `${model.id}\n${this.#fixed}`;
    stint.callFrontSent = this.#fronts.has(stint.callFront);
    const callTime = this.#o.limits?.callTime;
    if (callTime !== undefined) stint.callTimer = this.#clock.setTimeout(() => this.#halt(stint, { status: "limit", hit: { limit: "callTime", per: "agent", max: callTime, value: this.#clock.now() - stint.callStartedAt, agent: this.agent } }), callTime);
    stint.callFrom = this.#pi.state.messages.length;
    stint.calling = true;
    stint.writing.clear();
    stint.sent.clear();
    if (!isFallback) {
      // Emit run-level compaction trace and session entry at the first request actually carrying Pi's summary entry (`Q11`).
      const pendingCompaction = this.#pendingCompaction;
      if (pendingCompaction !== undefined) {
        this.#pendingCompaction = undefined;
        const after = requestTokens(context.messages, this.#ratio(), this.#o.terms.pictureTokens);
        this.#o.compaction?.written(pendingCompaction.summary, {
          ...(pendingCompaction.id !== undefined ? { id: pendingCompaction.id } : {}),
          entryId: pendingCompaction.entryId,
          reason: pendingCompaction.reason,
          before: pendingCompaction.before,
          after,
        });
        this.#o.compaction?.report("run", pendingCompaction.reason, pendingCompaction.before, after);
      }
      this.#o.channel?.begin();
      // What RPH does of its own as the call begins (its request kept, its start recorded) breaking is RPH's failure, not the model's, whichever loop makes the call: it ends the work under that cause, as a request hook's does.
      try {
        const request = this.#o.keep?.(this.#calls, context.messages, this.#opening, [...this.#tools.keys()]);
        const tools = getCurrentTools(context.messages);
        const declared = JSON.stringify(tools);
        stint.callLayout = this.#layoutOf(model, context.messages, tools.length > 0 ? declared : "");
        const openingText = this.#loopOpening.first ? (this.#opening !== undefined ? contentText(this.#opening.content) : openingTextOf(this.#loopOpening)) : "";
        const deferredAsk = options?.deferred === false ? undefined : this.#deferAsk();
        this.#emit(stint, {
          kind: "call_started",
          call: this.#calls,
          connection: this.#on.connection,
          model: model.id,
          ...(deferredAsk !== undefined ? { deferred: deferredAsk } : {}),
          ...(settings.sampling !== undefined ? { sampling: settings.sampling } : {}),
          ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}),
          messages: context.messages.length,
          tools: this.#tools.size,
          ...(request !== undefined ? { request } : {}),
          // The model layer's own estimate, so these weigh as its counts of a whole request do.
          toolTokens: tokensOf(declared, this.#ratio()),
          openingTokens: tokensOf(openingText, this.#ratio()),
          parts: this.#parts(context.messages, tools.length > 0 ? declared.length : 0),
          ...(this.#lastEnded !== undefined ? { sinceLast: now() - this.#lastEnded } : {}),
        });
      } catch (error) {
        stint.failure = error instanceof Error ? error.message : String(error);
        throw error;
      }
    }
    let stampedDetails: Record<string, unknown> | undefined;
    const stampCall = (message: AssistantMessage): void => {
      const info: CallStamp = { run: this.#o.trace.run, agent: this.agent, call: callNo, connection: this.#count.connection, model: model.id, ...(this.#o.operation !== undefined ? { operation: this.#o.operation } : {}), ...(stint.price !== undefined ? { priced: true as const } : {}) };
      stampedDetails = stamp(message, stint.callStartedAt, info);
    };
    const callNo = this.#calls;
    let source: Promise<AssistantMessageEventStream>;
    try {
      const deferEligible = this.#o.deferred === true && options?.deferred !== false;
      const layered: SimpleStreamOptions & LayerOptions = {
        ...options,
        ...streamSettings(settings),
        ...(deferEligible ? { deferEligible: true } : {}),
        ...(options?.deferred === false ? { deferred: false } : {}),
        heard: (event) => {
          if (event.kind === "call_unmade") stint.unmade = true;
          else if (event.kind === "priced") {
            stint.price = event.price;
            if (stampedDetails !== undefined) stampedDetails["priced"] = true;
          }
          // A connection stood in for one that is gone: this call is heard, and this agent counted while it lasts, under the name of the one that carries it.
          else if (event.kind === "connection_stand_in") {
            this.#count.connection = event.used;
            if (stampedDetails !== undefined) stampedDetails["connection"] = event.used;
            this.#emit(stint, event);
          } else if (event.kind === "limit") this.#halt(stint, { status: "limit", hit: event.hit });
          // What its request asked of the provider's cache, as it went out: its call's end says it.
          else if (event.kind === "cache") stint.callCache = { asked: event.asked, marks: event.marks, ...(event.lifetime !== undefined ? { lifetime: event.lifetime } : {}), at: now() };
          else if (event.kind === "warm") this.#warmed(stint, event);
          // The reckoning of a read that is made is the read's own work's, before its records; one let go is this agent's.
          else if (event.kind === "warm_judged" && event.made) this.#o.trace.event({ ...this.agent, id: `${this.agent.id}-warm`, parent: this.agent.id }, stint.parent, event);
          else this.#emit(stint, event);
        },
        // Each try of the call is an attempt of Pi Durable's run, which this runner decides (`#failedAttempt`): the layer makes it once. pi-ai's own tries inside a request stay at none, or a try would be made that no one counts, traces or sees, and the count spent twice.
        ...(this.#o.terms.retry !== undefined ? { retries: 0 } : {}),
        // A warm read of this request is made while this stretch of the agent's work is still under way, or after it where the run says (the writer between its stretches); it is this agent's own, whoever else sends under its session.
        // An agent that holds no tool, and whose conversation is not read again, makes one call.
        cache: (() => {
          const text = this.#loopOpening.first ? (this.#opening !== undefined ? contentText(this.#opening.content) : openingTextOf(this.#loopOpening)) : "";
          return { ...this.#o.cache?.(), ...(text !== "" ? { opening: text } : {}), ...(this.#tools.size === 0 && this.#o.readAgain !== true ? { oneCall: true } : {}), working: () => (this.#stint === stint && stint.halt === undefined) || this.#o.warmBetween?.() === true, by: this.agent.id };
        })(),
        // The call is fitted at this agent's ratio, as every count of its own is: read once the layer has said which connection carries it, so a stand-in's call is fitted at the stand-in's.
        ratio: () => this.#ratio(),
      };
      const evidence = this.#o.evidence;
      const stream = (options: SimpleStreamOptions) => {
        if (admission && (!admission.current() || this.#stint !== stint || stint.halt || !stint.calling)) {
          stint.failure = "stale";
          throw new Error("request_lost");
        }
        const response = this.#on.streamFn(model, context, options);
        admission?.used(callNo);
        return response;
      };
      source = evidence
        ? evidence.begin({ loop: this.#pi, messages: context.messages, call: callNo, fallback: isFallback }).catch(error => {
            stint.failure = "stale";
            throw error;
          }).then((wire) => {
            signal?.throwIfAborted();
            const observed = { ...layered, evidence: wire };
            return stream(observed);
          })
        : Promise.resolve(stream(layered));
    } catch (error) {
      source = Promise.reject(error);
    }
    void pump(source, out, signal, model, now, (message) => {
      stampCall(message);
      this.#complete(stint, model, message);
    }, stampCall);
    return out;
  }

  /**
   * A request by part (`call_started.parts`): its opening block, its tools as declared (`declared`:
   * their characters, as the call's `toolTokens` counts them), then each message by what it is
   * (`#sizes`); each part's characters summed over the request, in the order each first comes, with
   * its tokens at the user's ratio. Their characters add up to the whole request.
   */
  #parts(messages: readonly Message[], declared: number): RequestPart[] {
    const sums = new Map<string, PartSize>();
    const add = ({ part, name, chars }: PartSize): void => {
      if (chars <= 0) return;
      const key = JSON.stringify([part, name ?? null]);
      const sum = sums.get(key);
      if (sum !== undefined) sum.chars += chars;
      else sums.set(key, { part, ...(name !== undefined ? { name } : {}), chars });
    };
    const opening = this.#opening;
    // The opening block is its instructions and the tools it declares: it holds no sections.
    if (opening !== undefined && messages[0] === opening) add({ part: "opening", chars: contentText(opening.content).length });
    add({ part: "tools", chars: declared });
    for (const message of messages) if (message !== opening) for (const size of this.#sizes(message)) add(size);
    const ratio = this.#ratio();
    return [...sums.values()].map((sum) => ({ ...sum, tokens: charsTokens(sum.chars, ratio) }));
  }

  /**
   * A request by part in the order its provider reads it, each stretch with its characters (`Layout`): its
   * front (its opening block and its tools as declared: the tools first where the connection's API
   * lays them first, as Anthropic's does), then each message by part (`#sizes`) in turn.
   */
  #layoutOf(model: Model<Api>, messages: readonly Message[], declared: string): Layout {
    const opening = this.#opening !== undefined && messages[0] === this.#opening ? contentText(this.#opening.content) : "";
    const front: { part: "opening" | "tools"; text: string }[] = [
      { part: "opening", text: opening },
      { part: "tools", text: declared },
    ];
    if (TOOLS_FIRST.has(model.api)) front.reverse();
    const stretches: PartSize[] = front.filter(({ text }) => text.length > 0).map(({ part, text }) => ({ part, chars: text.length }));
    const own = messages.filter((message) => message !== this.#opening);
    const starts: number[] = [];
    for (const message of own) {
      starts.push(stretches.length);
      for (const size of this.#sizes(message)) if (size.chars > 0) stretches.push(size);
    }
    return { stretches, starts, front: front.map(({ text }) => text), messages: own };
  }

  /** A message's characters by part (`sizesOf`), measured the first time a request carries it and kept for it. */
  #sizes(message: Message): readonly PartSize[] {
    let sizes = this.#sized.get(message);
    if (sizes === undefined) {
      sizes = sizesOf(message, made.get(message), this.#o.describe);
      this.#sized.set(message, sizes);
    }
    return sizes;
  }

  /**
   * What a call asked of its provider's cache and what came of it, where the model layer said what it
   * asked (`CallCache`). Cold: its request went out and its provider counted it, it read nothing from
   * the cache, and a request of this agent had sent the same front before with a lifetime asked; the
   * cause lapsed where more time passed between the agent's last request going out and this one than
   * the lifetime that request asked (this one's, where the layer did not know that one's), else
   * changed. Where its provider counted what the cache held of the agent's last request: that
   * (`expected`); of it, what this call did not read (`missed`), and what that cost beyond a read of
   * the same tokens, by pi-ai's own reckoning of a lost cache entry, where the model is priced
   * (`missCost`); and the first part of this request that differs from the last one before the point
   * the cache held (`differs`).
   */
  #cacheOf(stint: Stint, model: Model<Api>, message: AssistantMessage): CallCache | undefined {
    const asked = stint.callCache;
    if (asked === undefined) return undefined;
    const cache: CallCache = { asked: asked.asked, ...(asked.marks.length > 0 ? { marks: asked.marks } : {}) };
    const { usage } = message;
    // Only its provider's own counts say what the cache did.
    const counted = !stint.estimated && usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0;
    if (stint.unmade || asked.asked === "none" || !counted) return cache;
    const held = this.#cacheHeld;
    if (held !== undefined && held.model === model.id && held.tokens > 0) {
      cache.expected = held.tokens;
      const missed = held.tokens - usage.cacheRead;
      if (missed > 0) {
        cache.missed = missed;
        if (stint.price !== undefined) {
          const reckoned = evaluateCacheWarming({ ...model, cost: stint.price }, missed, "idle");
          if (reckoned.economicsAvailable) cache.missCost = reckoned.missCost;
        }
        const differs = departure(held, stint.callLayout);
        if (differs !== undefined) cache.differs = differs;
      }
    }
    const last = this.#lastSent;
    if (!stint.callFrontSent || usage.cacheRead > 0 || last === undefined) return cache;
    const lifetime = last.lifetime ?? asked.lifetime;
    return { ...cache, cold: true, cause: lifetime !== undefined && asked.at - last.at > lifetime ? "lapsed" : "changed" };
  }

  /**
   * A call ended: unless its request never went out, it is the agent's last request sent, and its front, sent with a lifetime asked of the cache, one the cache may hold;
   * and where its provider counted it, what the cache holds of it after it, by part (`cacheHeldOf`), or nothing where it asked the cache to keep nothing.
   */
  #wentOut(stint: Stint, model: Model<Api>, used: Usage): void {
    if (stint.unmade) return;
    const asked = stint.callCache;
    if (asked !== undefined && asked.asked !== "none") this.#fronts.add(stint.callFront);
    this.#lastSent = { at: asked?.at ?? stint.callStartedAt, ...(asked?.lifetime !== undefined ? { lifetime: asked.lifetime } : {}) };
    this.#lastEnded = this.#clock.now();
    if (asked?.asked === "none") this.#cacheHeld = undefined;
    else if (!stint.estimated && stint.callLayout !== undefined && used.input > 0) this.#cacheHeld = cacheHeldOf(stint.callLayout, model.id, used);
  }

  #onEvent(event: AgentEvent): void {
    const stint = this.#stint;
    if (stint === undefined) return;
    switch (event.type) {
      case "message_update": {
        if (stint.halt !== undefined || stint.cut !== undefined) return;
        const piece = event.assistantMessageEvent;
        if (piece.type === "text_delta") this.#onText(stint, piece.delta);
        else if (piece.type === "thinking_delta") this.#onThinking(stint, piece.delta);
        // The moment the model began writing a tool call (§17.1: the floor takes the intent record's own time from it); the message's text is working text from here.
        else if (piece.type === "toolcall_start") {
          this.#o.channel?.calling?.();
          if (stint.calling) stint.writing.set(piece.contentIndex, this.#clock.now());
        } else if (piece.type === "toolcall_delta" && stint.calling) stint.sent.set(piece.contentIndex, (stint.sent.get(piece.contentIndex) ?? "") + piece.delta);
        return;
      }
      case "message_end": {
        const message = event.message;
        if (message.role === "toolResult") {
          // A tool's answer carries the host's time, as every other message of the run does.
          message.timestamp = this.#clock.now();
          stint.reading.delete(message.toolCallId);
          return;
        }
        if (message.role !== "assistant" || !stint.calling) return;
        stint.calling = false;
        stint.counts.clear();
        stint.names = undefined;
        stint.ends.clear();
        if (stint.callTimer !== undefined) {
          this.#clock.clearTimeout(stint.callTimer);
          stint.callTimer = undefined;
        }
        // A call whose request never went out (stopped while it waited for its connection, refused before it was sent) was no call: the one counted as it began is given back where it was counted then. What it spent, its tokens and its cost, counts where its budget counts now: a piece's call begun while its turn's run was open and ended after counts in the turn, its tokens and cost in the piece alone (`Budget.end`).
        const used = { ...this.#spent(stint, message), calls: stint.unmade ? 0 : 1 };
        // The count made as the call began becomes the call's own, with its tokens and its cost.
        stint.usage.calls -= 1;
        addUsage(stint.usage, used);
        this.#budget.end(used, stint.countedIn);
        // Counted: whatever keeps a record of a count it went into keeps it now, as each call ends, whoever's it is: where it counts now, and where it began.
        this.#budget.callEnded(stint.countedIn);
        // An answer that calls tools is a tool round, the agent's and every budget's above it.
        if (stint.halt === undefined && stint.cut === undefined && message.stopReason !== "error" && message.stopReason !== "aborted" && message.content.some((part) => part.type === "toolCall")) this.#budget.round();
        // Pi's judge of the answer, with its model's window: a request too long, whether refused, cut to fit (a length stop with nothing written), or read past the window and answered.
        // A failure the model layer ended carries its facts (`FACTS`): it was judged there, once, on the answer as pi-ai gave it, before its words were rewritten, and its verdict stands. Any other answer, its words pi-ai's own, is judged here.
        const model = this.#settings.model ?? this.#on.model;
        // What the model layer knew of a failure rides on the failed answer (`FACTS`).
        stint.facts = message.stopReason === "error" ? factsOn(message) : undefined;
        const told = stint.facts;
        const overflow = !stint.unmade && (told !== undefined ? told.overflow === true : isContextOverflow(message, model.contextWindow > 0 ? model.contextWindow : undefined));
        // Cut to fit: an answer to a request its provider did not read whole, like a refusal with no words, which the connection's stream ended as the failed call it is.
        const cutToFit = told?.cutToFit === true;
        // An answer cut to fit is no part of the work, whether its request is sent again or not: it leaves the live work at once, before anything else is decided. A seat's loop takes this verdict for its own (`SeatWork`).
        if (cutToFit) this.#pi.state.messages = this.#pi.state.messages.filter((one) => one !== message);
        // A provider's count of the request: the next estimate starts from it, and its connection's ratio hears it. An answer with none leaves the last count standing, and so does one cut to fit: its count is of a request the provider cut.
        if (!cutToFit && !stint.estimated && message.usage.input + message.usage.output + message.usage.cacheRead + message.usage.cacheWrite > 0) {
          this.#counted = { messages: stint.callSent, tokens: used.input };
          this.#cachedLast = message.usage.cacheRead + message.usage.cacheWrite;
          if (message.usage.input + message.usage.cacheRead + message.usage.cacheWrite > 0) {
            // The request as this agent's runner made it, against what its provider counted: so whatever the model layer adds on its way is in the ratio, and the next estimate comes out at the provider's count.
            const sent = promptChars(stint.callSent);
            if (!sent.pictures) this.#o.terms.ratios?.heard(this.#counting(), sent.chars, used.input);
          }
        }
        // A stand-in's name holds for the call it carried and for nothing of the next: from here the agent is counted, and its next call sized and checked, at the connection it is on.
        this.#count.connection = this.#on.connection;
        // What it asked of the provider's cache and what came of it, against the request this agent sent before it; then it is the last one sent.
        const cache = this.#cacheOf(stint, model, message);
        // What each part of its request was, as its provider counted the whole.
        const parts = !stint.estimated && stint.callLayout !== undefined ? partsSpent(stint.callLayout, used) : undefined;
        this.#wentOut(stint, model, used);
        // A call the run stopped (a stop, a limit, the time) was sent, and what it spent is on its record as on Pi's: it is traced, and nothing else of the work follows from it.
        if (stint.halt === undefined && stint.cut === undefined) {
          stint.last = message;
          stint.overflow = overflow;
          // Only refusals one after another are counted against the run's setting, and only failures one after another against the retries: an answer ends the row.
          if (message.stopReason !== "error" && !cutToFit) {
            stint.resent = 0;
            stint.retried = 0;
            stint.before = 0;
          }
          // A message the provider failed in the middle of did not end whole: what of it was held back
          // is dropped, as at a cut, and no reply is released on it (§10.7). One cut to fit wrote nothing.
          if (message.stopReason === "error" || message.stopReason === "aborted" || cutToFit) this.#o.channel?.cut();
          else this.#o.channel?.end(message);
        }
        const deferredInfo =
          stint.deferredResolved !== undefined
            ? { waitedMs: stint.deferredResolved.waitedMs, ...(stint.deferredResolved.billed ? { billed: true as const } : {}) }
            : stint.deferredFallback !== undefined
              ? { waitedMs: stint.deferredFallback.waitedMs, ...(message.usage.cost.totalFromProvider === true ? { billed: true as const } : {}), fallback: true as const }
              : undefined;
        stint.deferredResolved = undefined;
        stint.deferredFallback = undefined;
        const thinking = thinkingOf(message);
        const thinkingSummary = thinkingSummaryOf(message);
        this.#emit(stint, {
          kind: "call_ended",
          call: this.#calls,
          model: message.model,
          text: textOf(message),
          ...(thinking !== "" ? { thinking } : {}),
          ...(thinkingSummary !== undefined ? { thinkingSummary } : {}),
          toolCalls: message.content.flatMap((part, at) => {
            if (part.type !== "toolCall") return [];
            const began = stint.writing.get(at);
            return [{ id: part.id, name: part.name, args: part.arguments as JsonValue, ...(began !== undefined ? { began } : {}) }];
          }),
          stop: stint.cut !== undefined ? "cut" : cutToFit ? "length" : message.stopReason,
          usage: used,
          ms: this.#clock.now() - stint.callStartedAt,
          ...(deferredInfo !== undefined ? { deferred: deferredInfo } : {}),
          ...(message.errorMessage !== undefined ? { error: message.errorMessage } : {}),
          ...(cache !== undefined ? { cache } : {}),
          ...(parts !== undefined ? { parts } : {}),
          // The answer's share of what the call cost, in the parts' terms: with theirs it adds up to its cost, its bill where it was billed.
          ...(parts !== undefined && used.cost !== undefined ? { answerCost: answerShare(used) } : {}),
          // Its provider read the request past the model's window and answered: the answer stands, and the trace says so.
          ...(overflow && message.stopReason === "stop" ? { pastWindow: true as const } : {}),
          ...(cutToFit ? { cutToFit: true as const } : {}),
          // Stopped while it went: its count is what its stream last said, of a call cut short.
          ...(message.stopReason === "aborted" && !stint.unmade ? { cutShort: true as const } : {}),
        });
        if (stint.halt === undefined && stint.cut === undefined && message.stopReason !== "error" && message.stopReason !== "aborted" && !cutToFit) this.#judge(stint, message);
        return;
      }
      case "tool_execution_start": {
        // After a cut, a call of the stopped message is never run: pi only answers it, and that answer leaves with the message.
        if (stint.halt !== undefined || stint.cut !== undefined) return;
        const args = event.args as JsonValue;
        // A carrier's call is traced as the tool it runs (`runAs`); one that runs none is traced as itself when it ends.
        if (this.#carriers.has(event.toolName)) stint.carried.set(event.toolCallId, { args });
        else this.#emit(stint, { kind: "tool_started", callId: event.toolCallId, tool: event.toolName, args, ...(this.#scripts.has(event.toolCallId) ? { via: "codemode" as const } : {}) });
        return;
      }
      case "tool_execution_end": {
        if (stint.halt !== undefined || stint.cut !== undefined) return;
        const id = event.toolCallId;
        // Ignore duplicate end events for a call that already ended (e.g. CUT_OFF followed by a late settle on abort).
        if (stint.finished.has(id)) return;
        stint.finished.add(id);
        // The very answer pi turns into the call's result message right after this event; pi types the event's field loosely.
        const made: AgentToolResult = event.result;
        const read = stint.read.get(id);
        const ms = event.durationMs ?? 0;
        const callAborted = stint.abortedCalls.has(id) || stint.stopped.signal.aborted || this.#pi.aborted === true;
        // A call the hook before it answered in its tool's place: what the model reads is the gate's, never pi's words for a blocked call.
        // One a crash or abort cut off (`CUT_OFF` / aborted call) is never reworded as invalid arguments.
        if (read !== undefined) made.content.splice(0, made.content.length, ...read);
        else if (!stint.results.has(id) && !isCutOff(made.details) && !callAborted) {
          this.#reword(stint, id, event.toolName, made);
          // The runner's words for it are held to the bound as a tool's own answer is, and recorded then, before the next request (`#finishTurn`).
          if (this.#o.gate?.bound !== undefined) {
            stint.reworded.set(id, { tool: event.toolName, made, ms });
            return;
          }
        }
        this.#ended(stint, id, event.toolName, made, event.isError, ms);
        return;
      }
      default:
        return;
    }
  }

  /**
   * A call's end record. A found tool is recorded as itself: through `runAs`, or, where its carrier
   * ran nothing because the tool it names was kept from starting, by the name the carrier gave.
   */
  #ended(stint: Stint, id: string, toolName: string, made: AgentToolResult, isError: boolean, ms: number): void {
    const ranAs = stint.ranAs.get(id);
    const own = stint.results.get(id);
    const carried = stint.carried.get(id);
    const refused = own?.refused ?? stint.refusals.get(id);
    const named = carried !== undefined && ranAs === undefined && own?.refused !== undefined ? foundOf(carried.args) : undefined;
    const tool = ranAs ?? named?.name ?? toolName;
    const result: ToolResult = own !== undefined ? ownPart(own) : { content: made.content, ...(isError ? { error: true as const } : {}) };
    const clean = !isError && isClean(result) && !stint.unclean.has(id);
    if (carried !== undefined && ranAs === undefined) this.#emit(stint, { kind: "tool_started", callId: id, tool, args: named?.args ?? carried.args, ...(named !== undefined ? { via: "tool_use" as const } : {}) });
    const permission = stint.permissions.get(id);
    const lanes = stint.lanes.get(id);
    this.#emit(stint, { kind: "tool_ended", callId: id, tool, result, clean, endedRun: stint.ended.has(id), ms, ...(permission !== undefined ? { permission } : {}), ...(lanes !== undefined ? { permissions: lanes } : {}), ...(refused !== undefined ? { refused } : {}) });
  }

  /** pi's own words for the calls of the step that just finished, held to the bound, then recorded: before the next request reads them. */
  async #boundReworded(stint: Stint): Promise<void> {
    const waiting = [...stint.reworded];
    stint.reworded.clear();
    for (const [id, { tool, made, ms }] of waiting) {
      const { kept, read } = await this.#bounded(stint, { agent: this.agent, callId: id, tool, args: {} }, { content: [...made.content], error: true }, []);
      made.content.splice(0, made.content.length, ...read);
      stint.results.set(id, kept);
      this.#ended(stint, id, tool, made, true, ms);
    }
  }

  /**
   * A call the engine answered itself, before the steps before it ran: a tool the agent does not
   * hold, arguments cut short by the length limit, or arguments that do not fit (or are not JSON).
   * Its answer is given the runner's text for it in place of the engine's words. The answer's content
   * is the very list the call's result message is made of right after this event, so changing it
   * here is what the model reads.
   */
  #reword(stint: Stint, callId: string, toolName: string, made: AgentToolResult): void {
    const line = this.#notRun(stint, callId, toolName, !this.#tools.has(toolName));
    const content: TextContent[] = line === undefined ? [] : [{ type: "text", text: line }];
    made.content.splice(0, made.content.length, ...content);
  }

  /** Whether a program the agent runs (a script) may call a tool of `name`: one it holds whose callers let a program call it. */
  #scriptMay(name: string): boolean {
    const tool = this.#own.get(name);
    return tool !== undefined && (tool.callers === undefined || tool.callers.includes("tools"));
  }

  /** The runner's words for a call that never ran because the agent holds no tool of its name (`unavailable`), or because its arguments were cut short or did not fit. */
  #notRun(stint: Stint, callId: string, toolName: string, unavailable: boolean): string | undefined {
    const texts = this.#o.texts;
    const tool = this.#tools.get(toolName);
    if (unavailable || tool === undefined) return this.#o.reachable?.(toolName) === true ? (texts.notHeldReachable?.({ tool: toolName, ...(this.#loads ? { loads: true as const } : {}) }) ?? texts.notFound?.({ tool: toolName })) : texts.notFound?.({ tool: toolName });
    if (stint.last?.stopReason === "length") return texts.cutShort?.({ tool: toolName });
    const content = stint.last?.content ?? [];
    const at = content.findIndex((piece) => piece.type === "toolCall" && piece.id === callId);
    const part = content[at];
    const call = part?.type === "toolCall" ? part : undefined;
    // Arguments that are not JSON were read from nothing but the text the model wrote: that text is what was sent.
    return this.#invalid(tool, (call?.arguments ?? {}) as JsonValue, call?.argumentsError === undefined ? undefined : (stint.sent.get(at) ?? ""));
  }

  /**
   * The runner's text for arguments that do not fit `tool`: the check pi ran, run again on what it
   * was given, so its findings come as data a file can lay out. `unparsed`: the arguments were not
   * JSON, and this is the text the model wrote; nothing of it could be checked, so it names no misfit.
   */
  #invalid(tool: Pick<LoopTool, "name" | "parameters">, raw: JsonValue, unparsed: string | undefined): string | undefined {
    const checked = unparsed === undefined ? check(tool.parameters, raw) : undefined;
    const misfits = checked !== undefined && "misfits" in checked ? checked.misfits : [];
    return this.#o.texts.invalid?.({
      tool: tool.name,
      arguments: unparsed ?? JSON.stringify(raw),
      parameters: JSON.stringify(tool.parameters),
      misfits,
      ...(unparsed !== undefined ? { unparsed: true as const } : {}),
    });
  }

  #onText(stint: Stint, piece: string): void {
    stint.callText += piece;
    this.#o.trace.delta(this.agent, this.#calls, { text: piece });
    this.#o.channel?.write(piece);
    // The rules look before anything is released, so a match stops what it matched from being shown.
    if (this.#check(stint, "text")) return;
    this.#o.channel?.release();
  }

  #onThinking(stint: Stint, piece: string): void {
    stint.callThinking += piece;
    this.#o.trace.delta(this.agent, this.#calls, { thinking: piece });
    this.#check(stint, "thinking");
  }

  /** Asks the rules on the stream about what was written; true when one stopped the call. */
  #check(stint: Stint, piece: "text" | "thinking"): boolean {
    const rules = this.#o.stream;
    if (rules === undefined) return false;
    const reply = this.#o.channel?.reply;
    const fired = rules.check({ agent: this.agent, call: this.#calls, piece, text: stint.callText, thinking: stint.callThinking, ...(reply !== undefined ? { reply } : {}) });
    if (fired === undefined) return false;
    if (!fired.interrupt) {
      stint.reminders.push(fired);
      return false;
    }
    stint.cut = fired;
    const dropped = this.#o.channel !== undefined ? this.#o.channel.cut() : stint.callText;
    this.#emit(stint, { kind: "rule_fired", firing: { ...fired.firing, agent: this.agent, action: "cut", ...(dropped !== "" ? { dropped } : {}) } });
    // The call alone ends: the run goes on under the rule's line (`#failedAttempt`).
    this.#pi.cut();
    return true;
  }

  /**
   * pi's hook before a tool runs (§13.3), for a call of the agent's own list and, through `runAs`,
   * for a tool found by `tool_use`, as itself. Once a limit is reached no tool starts, and the work
   * ends at that limit (§10.11); the call it kept from running still ends in the trace. Then the
   * gate: a call it refuses or holds is answered in its tool's place (pi blocks it), in the gate's
   * words; the rules on its arguments that remind come back with its answer; the permission it runs
   * under is kept for the record of its end. A carrier's own call passes: the tool it carries comes
   * back here as itself. A stop does not wait on the gate (a permission still asked, say): the call
   * never runs.
   */
  async #before(id: string, name: string, given: JsonValue, signal: AbortSignal | undefined, pass?: CallPass): Promise<CallBefore> {
    // A call the engine took up after a restart (a parked call, the seat opened first by another session's run) is asked about once its agent's work has begun again, which knows it: it waits for that, as long as its task does.
    if (this.#stint === undefined) await untilAborted(this.#begun.promise, signal);
    const stint = this.#stint;
    // A found tool's call taken up after a restart is known again by its carrier's call, before its carrier runs again.
    if (stint !== undefined && !this.#found.has(id) && !this.#own.has(name)) await this.#foundAgain(stint, id, name);
    // A found tool is asked about with the arguments its carrier sent it, those the harness added with them.
    const args = this.#argsOf(id, name, given);
    if (stint === undefined || stint.halt !== undefined || stint.cut !== undefined) return { block: true };
    // A limit the work has spent past (tokens), here or above it, holds the tool and is named. A count of calls or of tool rounds is reached by the very call that asked for it, which was within the limit: it holds the next call (`#call`), not this call's tools (R-194).
    // The same call again, nothing written since, as many times in a row as `limits.repeats` says, ends the work at the loop's count, as a limit spent does.
    // Its answer's counts, taken once for the answer in its order: a wake, or a process taken up after a restart, finds them as they were.
    const counted = await this.#countsOf(stint, id);
    const hit = this.#budget.reached(this.agent).find((reached) => !countLimit(reached)) ?? counted.repeats;
    if (hit !== undefined) {
      this.#halt(stint, { status: "limit", hit });
      // A found tool is recorded as itself, whether its carrier had begun or not.
      const carried = this.#carriers.has(name) ? stint.carried.get(id) : undefined;
      const named = carried === undefined ? undefined : foundOf(carried.args);
      const tool = named?.name ?? name;
      if (carried !== undefined) this.#emit(stint, { kind: "tool_started", callId: id, tool, args: named?.args ?? carried.args, ...(named !== undefined ? { via: "tool_use" as const } : {}) });
      const refused: CallRefusal = { by: "limit", hit };
      stint.refusals.set(id, refused);
      // A write so stopped still names its lane and the permission it would have run under.
      const permission = await this.#o.gate?.permissionOf?.({ agent: this.agent, callId: id, tool, args: named?.args ?? args });
      // It never started: answered with a line of its own, the one the transcript keeps for it (`#settle`); the `limit` record before it says which.
      const line = this.#o.texts.notStarted?.({ tool });
      this.#emit(stint, { kind: "tool_ended", callId: id, tool, result: { content: line === undefined ? [] : [{ type: "text", text: line }], error: true }, clean: false, endedRun: false, ms: 0, ...(permission !== undefined ? { permission } : {}), refused });
      return { block: true };
    }
    // A call of the answer past its count of tool calls (`limits.toolsPerAnswer`) is answered, not run: a carrier's call counts, the tool it carries does not count again.
    if (counted.past !== undefined) {
      stint.refusals.set(id, { by: "answer", max: counted.past });
      const line = this.#o.texts.pastAnswerCount?.({ tool: name, max: counted.past });
      return this.#blocked(stint, { agent: this.agent, callId: id, tool: name, args }, { content: line === undefined ? [] : [{ type: "text", text: line }] }, []);
    }
    // A script's call of a tool it may not call (one the model alone calls, or one its agent does not hold) is answered as a call of a tool nobody holds, and never runs.
    if (this.#scripts.has(id) && !this.#scriptMay(name)) {
      const line = this.#o.texts.notFound?.({ tool: name });
      return this.#blocked(stint, { agent: this.agent, callId: id, tool: name, args }, { content: line === undefined ? [] : [{ type: "text", text: line }] }, []);
    }
    if (this.#carriers.has(name)) return undefined;
    const nested = this.#found.get(id);
    const tool = nested?.tool.name === name ? nested.tool : this.#own.get(name);
    // Preview a protected write with precisely what reaches the host, including a
    // found tool's omitted arguments and the harness's own argument stripping.
    const effective = tool?.tier === "write" && tool.right === "records.world" && args !== null && typeof args === "object" && !Array.isArray(args)
      ? handedOnly(tool, args).args : args;
    const call: GateCall = { agent: this.agent, callId: id, tool: name, args: effective, ...(pass !== undefined ? { pass } : {}) };
    const gate = this.#o.gate;
    if (gate === undefined) return undefined;
    let before: GateBefore | undefined;
    try {
      before = await untilAborted(gate.before(call, signal ?? new AbortController().signal), signal);
    } catch (error) {
      if (stint.halt !== undefined) return { block: true };
      // What fails around the tool (a permission or a rule that could not be asked) is answered as a tool that failed, never in pi's words; the record says why.
      stint.refusals.set(id, { by: "unasked", error: error instanceof Error ? error.message : String(error) });
      return this.#blocked(stint, call, this.#failed(name, error), []);
    }
    // The engine's own end (its host closing it) cuts the steps off: the call is left as it stood, to be asked about again where the engine takes it up, never answered.
    if (before === undefined && stint.halt === undefined && signal?.aborted === true) throw signal.reason;
    if (before === undefined || stint.halt !== undefined) return { block: true };
    if (before.permission !== undefined) stint.permissions.set(id, before.permission);
    // It waits for the user's word: asked about again when it comes, or at the next wake.
    if (before.wait !== undefined) return { sleep: before.wait };
    if (before.permissions !== undefined) stint.lanes.set(id, before.permissions);
    if (before.right !== undefined) stint.rights.set(id, before.right);
    if (before.refuse !== undefined) {
      if (before.refused !== undefined) stint.refusals.set(id, before.refused);
      return this.#blocked(stint, call, before.refuse, []);
    }
    if (before.hold !== undefined) {
      // Answered with the rule's text in its tool's place, the texts of the rules that remind after it: never clean. A script gets the rule's text; the reminders are said to the model after its codemode call's answer.
      stint.unclean.add(id);
      stint.refusals.set(id, { by: "hold", rule: before.hold.firing.rule });
      this.#ruled(stint, call, before.hold, "hold");
      for (const fired of before.remind) this.#ruled(stint, call, fired, "remind");
      const reminded = before.remind.map((fired) => fired.text.trimEnd());
      const script = this.#scripts.get(id);
      if (script !== undefined) this.#noted(stint, script, reminded);
      return this.#blocked(stint, call, { content: [{ type: "text", text: before.hold.text.trimEnd() }] }, script !== undefined ? [] : reminded);
    }
    if (before.remind.length > 0) stint.argued.set(id, before.remind);
    if (tool?.from === "host" && tool.tier === "write") stint.writers.set(id, { tool, recheck: before.recheck });
    // Only a hook change that fits the schema takes effect. A protected write
    // still has to match the approved arguments after Pi's final validation.
    const fitted = before.args === undefined || tool === undefined ? undefined : check(tool.parameters, before.args);
    if (!fitted || !("args" in fitted) || typeof fitted.args !== "object" || fitted.args === null || Array.isArray(fitted.args)) return;
    if (nested?.tool.name === name) {
      const handed = handedOnly(nested.tool, fitted.args);
      this.#found.set(id, { ...nested, args: fitted.args, leftOut: handed.leftOut });
      return { args: handed.args };
    }
    return { args: fitted.args };
  }

  /**
   * What each call of the answer under way names (`LoopTool.touches`), taken once for the whole
   * answer: a carrier's is what its found tool's call names. A tool whose naming fails names nothing.
   */
  #namesOf(stint: Stint): Promise<ReadonlyMap<string, readonly string[]>> {
    stint.names ??= (async () => {
      const named = new Map<string, readonly string[]>();
      const calls = (stint.last?.content ?? []).filter((part): part is ToolCall => part.type === "toolCall");
      await Promise.all(
        calls.map(async (call) => {
          const touches = this.#own.get(call.name)?.touches;
          named.set(call.id, touches === undefined ? [] : await Promise.resolve(touches(call.arguments as JsonValue, this.agent, call.id)).catch(() => []));
        }),
      );
      return named;
    })();
    return stint.names;
  }

  /** The end of a call of the answer under way, which later calls naming the same thing wait for. */
  #endOf(stint: Stint, id: string): PromiseWithResolvers<void> {
    let end = stint.ends.get(id);
    if (end === undefined) {
      end = Promise.withResolvers<void>();
      stint.ends.set(id, end);
    }
    return end;
  }

  /**
   * Waits, before a call runs, for the earlier calls of its answer that name something it names to
   * end, so what they do to the same thing takes effect in the answer's order; one whose answer the
   * work already holds (ended before a restart) is not waited for. A stop ends the wait.
   */
  async #inTurn(stint: Stint, id: string, signal: AbortSignal | undefined): Promise<void> {
    const named = await this.#namesOf(stint);
    const own = named.get(id) ?? [];
    if (own.length === 0) return;
    const calls = (stint.last?.content ?? []).filter((part): part is ToolCall => part.type === "toolCall");
    const answered = new Set(this.#pi.state.messages.flatMap((message) => (message.role === "toolResult" ? [message.toolCallId] : [])));
    const earlier = calls.slice(0, Math.max(0, calls.findIndex((call) => call.id === id))).filter((call) => !answered.has(call.id) && (named.get(call.id) ?? []).some((name) => own.some((mine) => overlaps(name, mine))));
    if (earlier.length === 0) return;
    await untilAborted(Promise.race([Promise.all(earlier.map((call) => this.#endOf(stint, call.id).promise)), stint.halted.promise]), signal);
  }

  /**
   * What the counts say of a call of the answer under way (`Stint.counts`), taken for the whole answer
   * in its order at the first call of it asked about, since its calls are asked about at once: each
   * call of the answer counts once, in its place, whenever and however often it is asked about. A
   * found tool (carried) is counted as its carrier was.
   */
  async #countsOf(stint: Stint, id: string): Promise<CallCounts> {
    const known = stint.counts.get(id);
    if (known !== undefined) return known;
    const calls = (stint.last?.content ?? []).filter((part): part is ToolCall => part.type === "toolCall");
    const answer = calls[0]?.id;
    if (answer === undefined) return {};
    let counting = stint.counting.get(answer);
    if (counting === undefined) {
      counting = this.#countAnswer(stint, answer, calls);
      stint.counting.set(answer, counting);
    }
    await counting;
    return stint.counts.get(id) ?? {};
  }

  /**
   * Counts an answer's calls in its order (`#countsOf`). Where the loop counts the same call in a row
   * (`limits.repeats`), the row is kept (`AgentWork.repeats`) before any call of the answer is decided:
   * an answer a dead process counted is found counted, each call as it was; the row a run taken up
   * goes on from is the one the dead process kept; and the writes it kept break a row as the run's
   * writes do in one process.
   */
  async #countAnswer(stint: Stint, answer: string, calls: readonly ToolCall[]): Promise<void> {
    const most = this.#o.limits?.toolsPerAnswer;
    const kept = this.#o.terms.repeats === undefined ? undefined : this.#pi.repeats(this.#o.trace.run, this.agent.id);
    const row = await kept?.read();
    const writes = this.#o.gate?.writes?.() ?? 0;
    if (row !== undefined && !this.#rowRead) this.#last = row.after === undefined ? undefined : { ...row.after, writes };
    this.#rowRead = true;
    if (row?.answer === answer && row.counts !== undefined) {
      for (const call of calls) stint.counts.set(call.id, row.counts[call.id] ?? {});
      this.#last = row.after === undefined ? undefined : { ...row.after, writes };
      return;
    }
    const counts: Record<string, CallCounts> = {};
    calls.forEach((call, at) => {
      const repeats = this.#looped(call.name, call.arguments as JsonValue, row?.wrote ?? 0);
      counts[call.id] = { ...(repeats !== undefined ? { repeats } : {}), ...(most !== undefined && at >= most ? { past: most } : {}) };
    });
    const last = this.#last;
    await kept?.counted(answer, counts, last === undefined ? undefined : { key: last.key, count: last.count, wrote: last.wrote });
    for (const call of calls) stint.counts.set(call.id, counts[call.id] ?? {});
  }

  /**
   * The loop's count (`limits.repeats`): a call of the same tool with the same arguments as its last,
   * with no write by any agent of the run since (the run's in this process, and those kept: `wrote`),
   * counts one more in a row; at the count, the limit it ends the work at. A carrier's call is not
   * counted: the tool it carries is, as itself.
   */
  #looped(name: string, args: JsonValue, wrote: number): LimitHit | undefined {
    const most = this.#o.terms.repeats;
    if (most === undefined || this.#carriers.has(name)) return undefined;
    const key = JSON.stringify([name, args]);
    const writes = this.#o.gate?.writes?.() ?? 0;
    const last = this.#last;
    const count = last !== undefined && last.key === key && last.writes === writes && last.wrote === wrote ? last.count + 1 : 1;
    this.#last = { key, writes, wrote, count };
    return count >= most ? { limit: "repeats", per: "agent", max: most, value: count, agent: this.agent } : undefined;
  }

  /** Keeps a write of the run by `callId` where the loop counts the same call in a row: one of `tool` that ran without failing, or that a restart cut off. */
  async #wrote(callId: string, tool: string): Promise<void> {
    if (this.#o.terms.repeats === undefined || this.#o.gate?.writing?.(tool) !== true) return;
    await this.#pi.repeats(this.#o.trace.run, this.agent.id).wrote(callId);
  }

  /**
   * A call answered in its tool's place (the engine blocks it): its answer and the texts after it held
   * to the bound, kept as a blocked call's answer is (failed); what the model reads of it is given
   * after it (`#after`), in place of the engine's words for a blocked call.
   */
  async #blocked(stint: Stint, call: GateCall, answer: LoopToolResult, added: string[]): Promise<CallBefore> {
    const { kept, read } = await this.#bounded(stint, call, answer, added);
    if (stint.halt !== undefined) return { block: true };
    stint.results.set(call.callId, { ...kept, error: true });
    stint.read.set(call.callId, read);
    const text = read.map((part) => (part.type === "text" ? part.text : "")).join("");
    // What a script gets is no part of the model's request.
    if (!this.#scripts.has(call.callId)) stint.reading.set(call.callId, tokensOf(text, this.#ratio()));
    return { block: true };
  }

  /** What the model reads of a call, held to the gate's bound and to the room left of its prompt per call; where the bound itself fails, the runner's failure line, as it is. */
  async #bounded(stint: Stint, call: GateCall, answer: LoopToolResult, added: readonly string[]): Promise<{ kept: LoopToolResult; read: ToolContent[] }> {
    const gate = this.#o.gate;
    let bounded: Bounded = { result: answer, read: readOf(answer, added) };
    if (gate !== undefined && gate.bound !== undefined) {
      try {
        bounded = await gate.bound(call, answer, added, this.#promptRoom(stint));
      } catch (error) {
        const failed = this.#failed(call.tool, error);
        bounded = { result: failed, read: failed.content };
      }
    }
    return { kept: bounded.result, read: bounded.read };
  }

  /**
   * Characters left for what the model reads of a call: the least of the model's window less the
   * reserve (the run's point gives both) and the agent's prompt per call (`limits.callTokensIn`), less
   * the request as it stands and what it reads of this batch's other calls (§10.2: nothing is cut
   * until it would not fit). Undefined with neither.
   */
  #promptRoom(stint: Stint): number | undefined {
    const point = this.#o.point;
    const fits = point?.window !== undefined && point.window > 0 ? point.window - point.reserve : undefined;
    const limit = this.#o.limits?.callTokensIn;
    const most = fits === undefined ? limit : limit === undefined ? fits : Math.min(fits, limit);
    if (most === undefined) return undefined;
    const ratio = this.#ratio();
    let taken = requestTokens(this.#prefilled(stint, this.#request()), ratio, this.#o.terms.pictureTokens, this.#counted);
    for (const tokens of stint.reading.values()) taken += tokens;
    return charsFor(most - taken, ratio);
  }

  async #settleCall(stint: Stint, id: string) {
    const pending = stint.admissions.get(id);
    if (pending) {
      stint.admissions.delete(id);
      await pending.settle?.();
    }
    return pending;
  }

  #afterCall(stint: Stint, call: GateCall, ran: LoopToolResult, signal: AbortSignal | undefined, texts: string[], room?: number) {
    const gate = this.#o.gate;
    const pending = stint.admissions.get(call.callId);
    if (!gate) {
      if (pending?.gate) throw new Error("forbidden");
      return Promise.resolve({ result: ran, remind: [] });
    }
    const given = pending ? Object.defineProperty({ ...call, args: structuredClone(pending.args) },
      "admission", { value: structuredClone(pending.admission) }) : call;
    const invoke = () => gate.after(given, ran, signal ?? new AbortController().signal, texts, room);
    // A protected placement owns the writer until the gate itself settles.
    // The signal still cancels the gate, including its hooks.
    return pending?.gate ? pending.gate(invoke) : untilAborted(invoke(), signal);
  }

  async #recordAnswer(stint: Stint, call: GateCall, ran: LoopToolResult, kept: LoopToolResult, read: readonly ToolContent[]) {
    const pending = await this.#settleCall(stint, call.callId);
    if (!pending) return kept;
    // The gate may have committed an additional destination (into). Keep
    // those receipts private, even when the original tool result is frozen.
    const { receipts, ...answer } = kept;
    const earlier = pending.receipts?.filter(r => !receipts?.some(g => g.op === r.op && g.index === r.index)) ?? [];
    const proof = [...earlier, ...receipts ?? []];
    await this.#o.evidence?.result?.(call, proof.length ? { ...ran, receipts: proof } : ran, read, pending.admission);
    return answer;
  }

  /**
   * The steps after a call (§13.3), however it ended. One whose tool ran: the rules on its result,
   * and what the model reads of the call held to the bound with the texts of every rule on it; then
   * whether the call ends the work. A carrier's call that ran a found tool already holds that tool's
   * answer as the model reads it; one that ran none is held to the bound as it is. One the engine
   * answered itself (a tool the agent does not hold, arguments that do not fit, a call the steps
   * before it blocked, a tool that failed in the engine's hands): the runner's words for it, held
   * to the bound as a tool's own answer is.
   */
  async #after(id: string, name: string, given: JsonValue, ending: CallEnding, signal: AbortSignal | undefined): Promise<CallAnswer> {
    const script = this.#scripts.get(id);
    if (script !== undefined) return this.#scriptAfter(id, script, name, given, ending, signal);
    const stint = this.#stint;
    const args = this.#argsOf(id, name, given);
    // The call has ended (a found tool's, once its carrier's has): the later calls of its answer that name what it names go on.
    if (stint !== undefined && (this.#carriers.has(name) || !stint.carried.has(id))) this.#endOf(stint, id).resolve();
    const own = "ran" in ending ? stint?.ran.get(id) : undefined;
    // A tool that answered after the work stopped: nothing more goes around its late answer.
    if (stint === undefined || stint.halt !== undefined || ("ran" in ending && own === undefined)) return { content: "ran" in ending ? ending.ran : [], isError: "ran" in ending ? ending.isError : true, terminate: false };
    const call: GateCall = { agent: this.agent, callId: id, tool: name, args };
    if (!("ran" in ending)) {
      const read = ending.not === "blocked" ? stint.read.get(id) : undefined;
      if (read !== undefined) return { content: read, isError: true, terminate: false };
      const line = ending.not === "failed" ? this.#o.texts.failed?.({ tool: name }) : this.#notRun(stint, id, name, ending.not === "unavailable");
      const taken = await this.#bounded(stint, { ...call, args: {} }, { content: line === undefined ? [] : [{ type: "text", text: line }], error: true }, []);
      if (stint.halt !== undefined) return { content: [], isError: true, terminate: false };
      stint.results.set(id, taken.kept);
      stint.read.set(id, taken.read);
      return { content: taken.read, isError: true, terminate: false };
    }
    stint.ran.delete(id);
    // Pictures fitted to its model are said so after what the tool gave, where its engine's own note on them would stand.
    const fitted = ending.pictures === undefined ? undefined : this.#o.texts.picturesFitted?.({ tool: name, ...(ending.pictures.fitted > 0 ? { fitted: ending.pictures.fitted } : {}), ...(ending.pictures.left > 0 ? { left: ending.pictures.left } : {}) });
    // What the steps around its script's calls added for the model, where it ran one: after what the tool gave.
    const notes = stint.scriptNotes.get(id) ?? [];
    stint.scriptNotes.delete(id);
    const added: ToolContent[] = [...(fitted === undefined || fitted === "" ? [] : [{ type: "text" as const, text: fitted }]), ...notes.map((text) => ({ type: "text" as const, text }))];
    // What the tool gave, as it reaches the steps after it (with the line for what it was handed without).
    const ran: LoopToolResult = { ...(own as LoopToolResult), content: added.length === 0 ? ending.ran : [...ending.ran, ...added] };
    const carrier = this.#carriers.has(name);
    const found = !carrier && stint.carried.has(id);
    let taken: { kept: LoopToolResult; read: ToolContent[] } | undefined;
    if (carrier && stint.ranAs.has(id)) {
      // A refused carrier wake cannot inherit a successful child's outcome.
      const child = stint.results.get(id);
      taken = { kept: ran.error && !child?.error ? ran : child ?? ran, read: ran.content };
    } else if (carrier) taken = await this.#bounded(stint, call, ran, []);
    else {
      const argued = stint.argued.get(id) ?? [];
      stint.argued.delete(id);
      taken = await this.#gateAfter(stint, call, ran, argued, signal);
    }
    // A write that ran without failing breaks the row of the same call, kept before the engine records the call as done.
    if (!carrier && ran.error !== true) await this.#wrote(id, name);
    if (taken) taken.kept = await this.#recordAnswer(stint, call, ran, taken.kept, carrier ? [] : taken.read);
    if (taken === undefined || stint.halt !== undefined) return { content: ran.content, isError: ran.error === true, terminate: false };
    stint.results.set(id, taken.kept);
    stint.read.set(id, taken.read);
    stint.reading.set(id, tokensOf(taken.read.map((part) => (part.type === "text" ? part.text : "")).join(""), this.#ratio()));
    const keptText = taken.kept.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const readText = taken.read.map((part) => (part.type === "text" ? part.text : "")).join("");
    const ranAs = carrier ? stint.ranAs.get(id) : undefined;
    const carriedCall = carrier ? stint.carried.get(id) : undefined;
    const namedCall = carriedCall !== undefined ? foundOf(carriedCall.args) : undefined;
    const recordedTool = ranAs ?? (taken.kept.refused !== undefined ? namedCall?.name : undefined);
    const hidden = this.#hidden(stint, id, recordedTool ?? name);
    const recorded = hidden ? (recordedTool ? { tool: recordedTool, via: "tool_use" as const } : {}) : {
      ...(keptText !== readText ? { text: keptText } : {}),
      ...(taken.kept.reports !== undefined && taken.kept.reports.length > 0 ? { reports: [...taken.kept.reports] } : {}),
      ...(taken.kept.kept !== undefined ? { file: taken.kept.kept } : {}),
      ...(taken.kept.notKept === true ? { notKept: true as const } : {}),
      ...(recordedTool !== undefined ? { tool: recordedTool, ...(namedCall !== undefined ? { args: namedCall.args, via: "tool_use" as const } : {}) } : {}),
    };
    const answer: CallAnswer = {
      content: taken.read,
      ...(!hidden && taken.kept.details !== undefined ? { details: taken.kept.details } : {}),
      ...(Object.keys(recorded).length > 0 ? { recorded } : {}),
      isError: taken.kept.error === true,
      terminate: false,
    };
    // A found tool's answer goes back through its carrier's call, which decides whether the work ends.
    if (found) return answer;
    return { ...answer, terminate: this.#ending(stint, id, ran) };
  }

  /**
   * The steps after a call a script of code mode made (`LoopCalls.script`): the rules on its result and his
   * hooks after it, as after a call of the agent's own, each firing traced under the call's own id.
   * What the script gets is the tool's answer whole as the gate kept it: the door does not cut it, and
   * no part of it is the model's request. The texts of the rules that remind on it are said after the
   * codemode call's answer (`Stint.scriptNotes`). It never ends the work: the tools that do are the
   * model's alone. One that never ran gets the runner's words for that, as the model would.
   */
  async #scriptAfter(id: string, script: string, name: string, given: JsonValue, ending: CallEnding, signal: AbortSignal | undefined): Promise<CallAnswer> {
    const stint = this.#stint;
    const own = "ran" in ending ? stint?.ran.get(id) : undefined;
    if (stint === undefined || stint.halt !== undefined || ("ran" in ending && own === undefined)) return { content: "ran" in ending ? ending.ran : [], isError: "ran" in ending ? ending.isError : true, terminate: false };
    const call: GateCall = { agent: this.agent, callId: id, tool: name, args: given };
    if (!("ran" in ending)) {
      const read = ending.not === "blocked" ? stint.read.get(id) : undefined;
      if (read !== undefined) return { content: read, isError: true, terminate: false };
      const line = ending.not === "failed" ? this.#o.texts.failed?.({ tool: name }) : this.#notRun(stint, id, name, ending.not === "unavailable");
      const content: ToolContent[] = line === undefined ? [] : [{ type: "text", text: line }];
      stint.results.set(id, { content, error: true });
      stint.read.set(id, content);
      return { content, isError: true, terminate: false };
    }
    stint.ran.delete(id);
    const ran: LoopToolResult = { ...own, content: ending.ran };
    const argued = stint.argued.get(id) ?? [];
    stint.argued.delete(id);
    let after: GateAfter | undefined;
    try {
      after = await this.#afterCall(stint, call, ran, signal, []);
    } catch (error) {
      if (stint.admissions.get(id)?.gate) throw error;
      if (stint.halt !== undefined) return { content: ran.content, isError: ran.error === true, terminate: false };
      // Failing whole, the tool's answer goes as it gave it; the gate logs what it could not do.
      after = { result: ran, remind: [] };
      stint.unclean.add(id);
    }
    if (ran.error !== true) await this.#wrote(id, name);
    if (after === undefined || stint.halt !== undefined) return { content: ran.content, isError: ran.error === true, terminate: false };
    if (!isClean(ran)) stint.unclean.add(id);
    const reminders = [...argued, ...after.remind];
    if (reminders.length > 0) stint.unclean.add(id);
    for (const fired of reminders) this.#ruled(stint, call, fired, "remind");
    this.#noted(stint, script, reminders.map((fired) => fired.text.trimEnd()));
    const answer = await this.#recordAnswer(stint, call, ran, after.result, []);
    stint.results.set(id, answer);
    stint.read.set(id, answer.content);
    return { content: answer.content, ...(answer.details !== undefined ? { details: answer.details } : {}), isError: answer.error === true, terminate: false };
  }

  /** Texts the steps around a script's calls added for the model, kept for its codemode call's answer. */
  #noted(stint: Stint, script: string, texts: readonly string[]): void {
    const kept = texts.filter((text) => text !== "");
    if (kept.length === 0) return;
    stint.scriptNotes.set(script, [...(stint.scriptNotes.get(script) ?? []), ...kept]);
  }

  /**
   * A call that ran, through the gate after it: the rules on its result, and its answer held to the
   * bound with the texts of every rule on the call, each firing traced. Whatever fails around it, the
   * tool's own answer stands (§6.1): a write that went through is never told as failed. Undefined once
   * the work stopped.
   */
  async #gateAfter(stint: Stint, call: GateCall, ran: LoopToolResult, argued: Fired[], signal: AbortSignal | undefined): Promise<{ kept: LoopToolResult; read: ToolContent[] } | undefined> {
    const texts = argued.map((fired) => fired.text.trimEnd());
    let after: GateAfter | undefined;
    try {
      after = await this.#afterCall(stint, call, ran, signal, texts, this.#promptRoom(stint));
    } catch (error) {
      if (stint.admissions.get(call.callId)?.gate) throw error;
      if (stint.halt !== undefined) return undefined;
      // The gate says what it could not do beside the answer, and logs it; failing whole, the answer goes as the tool gave it.
      if (!isClean(ran) || argued.length > 0) stint.unclean.add(call.callId);
      for (const fired of argued) this.#ruled(stint, call, fired, "remind");
      return this.#bounded(stint, call, ran, texts);
    }
    if (after === undefined || stint.halt !== undefined) return undefined;
    // Whether an answer is clean is the tool's own: what it reported counts though the model reads none of it.
    if (!isClean(ran)) stint.unclean.add(call.callId);
    const reminders = [...argued, ...after.remind];
    if (reminders.length > 0) stint.unclean.add(call.callId);
    for (const fired of reminders) this.#ruled(stint, call, fired, "remind");
    return { kept: after.result, read: after.read ?? readOf(after.result, reminders.map((fired) => fired.text.trimEnd())) };
  }

  /**
   * Whether the call ends the work: a question that ends it (`ask_author`, §10.5), and nothing else.
   * A message that makes no tool call ends the work too, which pi's loop does by itself; what is due
   * at the run's end is asked then (`#finishTurn`).
   */
  #ending(stint: Stint, id: string, ran: LoopToolResult): boolean {
    if (ran.ask === undefined) return false;
    stint.asked ??= { call: id, question: ran.ask };
    stint.ended.add(id);
    return true;
  }

  /** pi's `finishTurn`: what the work does after a message (`#turnDecision`); where it goes on, its conversation follows the model its next call goes on first (`#follow`). */
  async #finishTurn(turn: AgentTurnContext): Promise<AgentTurnDecision | undefined> {
    const decision = await this.#turnDecision(turn);
    const stint = this.#stint;
    if (decision?.action !== "end" && turn.message.stopReason !== "error" && turn.message.stopReason !== "aborted" && stint !== undefined && stint.halt === undefined) await this.#follow();
    return decision;
  }

  async #turnDecision(turn: AgentTurnContext): Promise<AgentTurnDecision | undefined> {
    const stint = this.#stint;
    if (stint === undefined) return undefined;
    await this.#boundReworded(stint);
    const { message } = turn;
    // A message a rule stopped ends pi's loop as it stands, whatever end the provider gave it: no
    // call of it is answered and no run ends on it. `#drive` goes on from before it.
    if (stint.cut !== undefined) return { action: "end" };
    if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
    if (stint.stopNext === true && stint.halt === undefined) {
      stint.halt = { status: "stopped" };
      stint.halted.resolve();
      return { action: "end" };
    }
    if (stint.halt !== undefined || stint.asked !== undefined) return { action: "end" };
    // The answers the agent waits for (`interrupt: always`) come in before its next call; a stop does not wait on them.
    const waited = [...stint.judging].filter((judgment) => judgment.wait);
    if (waited.length > 0) {
      await Promise.race([Promise.allSettled(waited.map((judgment) => judgment.answer)), stint.halted.promise]);
      if (stint.halt !== undefined) return { action: "end" };
    }
    const reminders = stint.reminders.splice(0);
    // A reply waiting for his before-release hooks went out, or was kept back with their reason, before the agent goes on.
    await Promise.race([this.#o.channel?.settled?.(), stint.halted.promise]);
    if (stint.halt !== undefined) return { action: "end" };
    const answers = this.#o.channel?.answers?.() ?? [];
    if (turn.toolResults.length > 0) {
      // A message that made tool calls: the work goes on, and a reminder, what the reply's form has to say, the rules a judging model's answer fired and the rules due after a message (a fact at its threshold: the last rounds) go in with the next call.
      const due = (await this.#o.afterMessage?.due({ agent: this.agent, call: this.#calls })) ?? [];
      if (stint.halt !== undefined) return { action: "end" };
      for (const fired of reminders) this.#add(stint, fired, "remind", "steer");
      for (const text of answers) this.#pi.steer(this.#message([text], "reminder"));
      for (const judged of stint.judged.splice(0)) this.#judged(stint, judged, "steer");
      for (const fired of due) this.#add(stint, fired, "remind", "steer");
      return undefined;
    }
    // The message made no tool call: the work would end here. What is due at a run's end goes in as a follow-up, and the agent
    // gets one more call. It does not end while a question about its messages is unanswered (§5.4):
    // it waits for the judging model, racing a stop, and a yes gives it one more call too.
    if (stint.judging.size > 0) {
      await Promise.race([Promise.allSettled([...stint.judging].map((judgment) => judgment.answer)), stint.halted.promise]);
      if (stint.halt !== undefined) return { action: "end" };
    }
    const due = (await this.#o.runEnd?.due({ agent: this.agent, call: this.#calls })) ?? [];
    if (stint.halt !== undefined) return { action: "end" };
    const kept = stint.hooked ? undefined : await this.#o.atRunEnd?.();
    stint.hooked = true;
    if (stint.halt !== undefined) return { action: "end" };
    for (const fired of reminders) this.#add(stint, fired, "remind", "follow-up");
    for (const text of answers) this.#pi.followUp(this.#message([text], "reminder"));
    for (const fired of due) this.#add(stint, fired, "follow-up", "follow-up");
    for (const judged of stint.judged.splice(0)) this.#judged(stint, judged, "follow-up");
    if (kept !== undefined) this.#pi.followUp(this.#message([kept], "reminder"));
    return undefined;
  }

  /**
   * Puts the `question:` rules due on a message just finished to the judging model. A rule its
   * answer fires goes in front of the agent at the end of the step under way; one that comes once
   * the work has ended goes back to the run (`QuestionRules.late`).
   */
  #judge(stint: Stint, message: AssistantMessage): void {
    const questions = this.#o.questions;
    if (questions === undefined) return;
    for (const judgment of questions.ask({ agent: this.agent, call: this.#calls, text: textOf(message), thinking: thinkingOf(message) })) {
      stint.judging.add(judgment);
      const settle = (judged: Judged | undefined): void => {
        stint.judging.delete(judgment);
        if (judged === undefined) return;
        if (this.#stint === stint && stint.halt === undefined) stint.judged.push(judged);
        else questions.late(this.agent, judged);
      };
      // A judgment that failed is an answer that fires nothing; the run that made it says why.
      void judgment.answer.then(settle, () => settle(undefined));
    }
  }

  /** A rule a judging model's answer fired: its text goes in with the next call (a reply already shown: it was held for the next briefing). */
  #judged(stint: Stint, judged: Judged, how: "steer" | "follow-up"): void {
    if (judged.deliver === "briefing") this.#emit(stint, { kind: "rule_fired", firing: { ...judged.fired.firing, agent: this.agent, action: "briefing" } });
    else this.#add(stint, judged.fired, how === "steer" ? "remind" : "follow-up", how);
  }

  #add(stint: Stint, fired: Fired, action: "remind" | "follow-up", how: "steer" | "follow-up"): void {
    const message = this.#message([fired.text], "rule");
    if (how === "steer") this.#pi.steer(message);
    else this.#pi.followUp(message);
    this.#emit(stint, { kind: "rule_fired", firing: { ...fired.firing, agent: this.agent, action } });
  }

  /**
   * After a stop or a failure: a message cut short or failed leaves the transcript, and the step
   * before it stays, its calls that finished with their answers and each that did not with the
   * runner's text for it. So the agent can be continued as it stands, and no write that went through
   * vanishes from what it knows. (pi-ai would skip such a message and invent results for unanswered
   * calls, in its own words; this way it never has to.)
   */
  #settle(stint: Stint): void {
    const messages = this.#pi.state.messages.slice();
    for (let last = messages.at(-1); messages.length > stint.from && last?.role === "assistant" && (last.stopReason === "aborted" || last.stopReason === "error"); last = messages.at(-1)) {
      messages.pop();
    }
    for (let at = messages.length - 1; at >= stint.from; at -= 1) {
      const message = messages[at];
      if (message?.role !== "assistant") continue;
      const calls = message.content.flatMap((part) => (part.type === "toolCall" ? [part] : []));
      if (calls.every((call) => stint.finished.has(call.id))) break;
      const answers = new Map(messages.slice(at + 1).flatMap((after) => (after.role === "toolResult" ? [[after.toolCallId, after] as const] : [])));
      // What pi holds for a call that did not finish is the empty answer the stop gave it, or pi's own words: neither is kept.
      messages.splice(at + 1, messages.length, ...calls.map((call) => (stint.finished.has(call.id) ? answers.get(call.id) : undefined) ?? this.#unfinished(stint, call)));
      break;
    }
    this.#pi.state.messages = messages;
  }

  /** The answer the transcript keeps for a call the work ended before it finished: never started, where a spent limit kept it from starting; else it may have done its work, or not. */
  #unfinished(stint: Stint, call: ToolCall): ToolResultMessage {
    const line = stint.refusals.get(call.id)?.by === "limit" ? this.#o.texts.notStarted?.({ tool: call.name }) : this.#o.texts.unfinished?.({ tool: call.name });
    return { role: "toolResult", toolCallId: call.id, toolName: call.name, content: line === undefined ? [] : [{ type: "text", text: line }], isError: true, timestamp: this.#clock.now() };
  }

  /** The answer to the question the agent stopped on becomes that call's result, at the time it came. */
  #answer(call: string, text: string): void {
    const messages = this.#pi.state.messages;
    const index = messages.findLastIndex((message) => message.role === "toolResult" && message.toolCallId === call);
    const result = messages[index];
    if (result?.role !== "toolResult") return;
    this.#pi.state.messages = messages.with(index, { ...result, content: [{ type: "text", text }], timestamp: this.#clock.now() });
  }

  /**
   * A call's tool, with its arguments as they stand after the steps before it: a tool of the agent's
   * own list (`own`) waits for a place among its tool calls at once; a found tool runs in its
   * carrier's place (§6.8). Its answer is kept for the steps after it (`Stint.ran`).
   */
  async #execute(callId: string, name: string, args: JsonValue, signal: AbortSignal | undefined): Promise<LoopToolResult> {
    const stint = this.#stint;
    // Pi may re-enter a found call directly at execute after restart.
    if (stint && !this.#found.has(callId) && !this.#own.has(name) && this.#pi.piCall?.()?.api.parent?.key === "found") {
      const decision = await this.#before(callId, name, args, signal);
      if (decision !== undefined || !this.#found.has(callId)) return { content: [], error: true };
    }
    const found = this.#found.get(callId);
    const own = found === undefined || found.tool.name !== name;
    const tool = own ? this.#own.get(name) : found.tool;
    // Only a call of the work in flight runs; the engine makes no other.
    if (stint === undefined || tool === undefined) return { content: [], error: true };
    // A parked or replayed nested call can resume at execution without another beforeTool pass.
    if (this.#scripts.has(callId) && !this.#scriptMay(name)) {
      const line = this.#o.texts.notFound?.({ tool: name });
      return { content: line === undefined ? [] : [{ type: "text", text: line }], error: true };
    }
    let answered = false;
    const telemetry = this.#pi.callTelemetry?.();
    const pi = this.#pi.piCall?.();
    const ctx: LoopToolCtx = {
      ...(telemetry !== undefined ? { telemetry } : {}),
      ...(pi !== undefined ? { pi } : {}),
      pictured: (usage, model) => this.#pi.spent?.(usage, { of: "picture", model }),
      classified: (usage, model) => this.#pi.spent?.(usage, { of: "classify", model }),
      scriptMay: (held) => this.#scriptMay(held),
      scope: this.#o.trace.scope,
      agent: this.agent,
      run: this.#o.trace.run,
      callId,
      signal: signal ?? new AbortController().signal,
      onUpdate: (partial) => {
        if (answered || stint.halt !== undefined) return;
        this.#emit(stint, { kind: "tool_update", callId, tool: tool.name, partial: ownPart(partial) });
      },
      // A model call the tool makes (a picture) is held to the limits on calls and tokens as the agent's own calls are, and counted where they are: in its budgets and in what its run spent.
      spend: {
        reached: () => this.#budget.reached(this.agent).filter((hit) => SPENT_LIMITS.includes(hit.limit)),
        begin: () => {
          const budget = this.#budget;
          const begun = budget.begin();
          return (spent) => {
            addUsage(stint.usage, spent);
            budget.end(spent, begun);
            budget.callEnded(begun);
          };
        },
      },
      record: (event) => this.#emit(stint, event),
      model: this.#settings.model ?? this.#on.model,
      ...(this.#loads ? { loads: this.#loadedTools() } : {}),
      ...(this.#o.wakingWindow !== undefined ? { wakingWindow: this.#o.wakingWindow } : {}),
      kept: this.#pi.kept,
    };
    // A tool that gave its lanes is given each lane's permission, his word among them, and holds back what it must itself.
    // A carrier skips the gate. The permissions under its trace id belong
    // to the discovered tool alone, even on the carrier's keyed wake.
    const lanes = this.#carriers.has(name) ? undefined : stint.lanes.get(callId);
    if (lanes !== undefined) ctx.permissions = Object.fromEntries(lanes.map((one) => [one.lane, one]));
    const right = tool.right !== undefined ? stint.rights.get(callId) : undefined;
    if (right !== undefined) ctx.right = right;
    // A question a tool is asked with is a reader's to answer; a reader's own calls hand none on.
    const reader = this.#o.operation === "reader" ? undefined : this.#o.reader;
    let readerPark: ToolPark | undefined;
    if (reader !== undefined) {
      ctx.reader = async (question, sources) => {
        const select = this.#o.evidence?.reader;
        if (this.#o.evidence && !select) throw new Error("forbidden");
        const selected = select ? await select(question, sources, ctx.signal) : sources;
        const res = await reader(ctx, question, selected);
        if (res.park !== undefined) readerPark = res.park;
        return res;
      };
    }
    // Calls of its answer that name what it names take effect in the answer's order: it waits for the earlier ones to end. A carrier waits in its found tool's place, which names what the carrier does.
    if (!this.#carriers.has(tool.name)) await this.#inTurn(stint, callId, signal);
    if (stint.halt !== undefined || signal?.aborted === true) {
      stint.abortedCalls.add(callId);
      return { content: [], error: true };
    }
    // One past the agent's tool calls at once waits for a place, in line; a found tool runs in its carrier's place; a tool whose call only waits on the calls it makes (code mode) takes none, and each call it makes takes one.
    const free = own && tool.takesNoPlace !== true ? await this.#place(stint, callId, tool.name, signal) : () => {};
    if (free === undefined) {
      stint.abortedCalls.add(callId);
      return { content: [], error: true };
    }
    try {
      // The engine waits on a tool until it settles; a stop does not.
      const done = await untilAborted(this.#run(stint, tool, args, ctx, () => readerPark), signal);
      answered = true;
      if (done === undefined) {
        stint.abortedCalls.add(callId);
        return { content: [], error: true };
      }
      // A call that parked on a nested task or on Pi Durable signals has no answer yet: it runs again once woken.
      if (done.parked !== undefined || done.park !== undefined) return done;
      if (readerPark !== undefined) return { content: [], park: readerPark };
      // A search's finds become its own: offered to its model from its next request, and run as its own when called by name.
      if (done.load !== undefined && done.load.length > 0) await this.#load(done.load);
      // A found tool's answer says which arguments it was sent that its agent was handed it without, as a call of the agent's own list does.
      const line = own || found.leftOut.length === 0 ? undefined : this.#o.texts.leftOut?.({ tool: tool.name, arguments: found.leftOut.join(", ") });
      const ran = line === undefined || line === "" ? done : { ...done, content: [...done.content, { type: "text" as const, text: line }] };
      stint.ran.set(callId, ran);
      return ran;
    } finally {
      free();
    }
  }

  /** A place for one of an answer's tool calls (`limits.toolsAtOnce`): at once, or after a wait the trace is told of as it begins and ends; undefined where a stop took it out of the line. */
  async #place(stint: Stint, callId: string, tool: string, signal: AbortSignal | undefined): Promise<(() => void) | undefined> {
    const line = this.#line;
    if (line === undefined) return () => {};
    const from = this.#clock.now();
    let waited = false;
    const free = await line.take(signal, () => {
      waited = true;
      this.#emit(stint, { kind: "waiting", for: "tool", callId, tool });
    });
    if (free !== undefined && waited) this.#emit(stint, { kind: "waiting", for: "tool", callId, tool, ms: this.#clock.now() - from });
    return free;
  }

  /**
   * A found tool's call nested under the carrier's call `id`, taken up after a restart, when its
   * carrier has not run again in this process: its tool found again by the carrier
   * (`LoopTool.found`), with the arguments its carrier sent it, as `runAs` keeps them.
   */
  async #foundAgain(stint: Stint, id: string, name: string): Promise<void> {
    const call = this.#pi.state.messages.flatMap((message) => (message.role === "assistant" ? message.content : [])).find((part): part is ToolCall => part.type === "toolCall" && part.id === id);
    const carrier = call === undefined ? undefined : this.#own.get(call.name);
    const named = call === undefined ? undefined : foundOf(call.arguments as JsonValue);
    if (carrier?.carrier !== true || named?.name !== name) return;
    const tool = await carrier.found?.(call!.arguments as JsonValue, this.agent, this.#o.trace.scope);
    if (tool === undefined || tool.name !== name) return;
    const checked = check(tool.parameters, named.args);
    if ("misfits" in checked) return;
    const sent = typeof checked.args === "object" && checked.args !== null && !Array.isArray(checked.args) ? checked.args : {};
    if (privateTool(name, tool)) stint.hidden.add(id);
    this.#found.set(id, { tool, args: sent, leftOut: handedOnly(tool, sent).leftOut });
    stint.ranAs.set(id, name);
  }

  /** The arguments the steps around a call see: a found tool's, those its carrier sent it (with what the harness added); any other's, as given. */
  #argsOf(id: string, name: string, given: JsonValue): JsonValue {
    const found = this.#found.get(id);
    return found !== undefined && found.tool.name === name ? found.args : given;
  }

  /**
   * Runs the tool a carrier's call names (`tool_use`, §6.8) as itself, from inside that call: its
   * arguments checked against its own schema, then a call nested under the carrier's, which its
   * loop's engine runs by its own steps for a call (`AgentWork.found`), asking the runner's steps
   * before and after it under its own name and the carrier's call id. It gives what the model reads
   * of the call. Outside a carrier's call of the work in flight it runs nothing.
   */
  async runAs(tool: LoopTool, args: JsonValue, ctx: LoopToolCtx): Promise<LoopToolResult> {
    const stint = this.#stint;
    const callId = ctx.callId;
    const carried = stint?.carried.get(callId);
    if (stint === undefined || carried === undefined || stint.last === undefined || stint.halt !== undefined) return { content: [] };
    // Run again once its found tool's call ended, it is that same call: it began once.
    if (privateTool(tool.name, tool)) stint.hidden.add(callId);
    if (!stint.ranAs.has(callId)) this.#emit(stint, { kind: "tool_started", callId, tool: tool.name, args, via: "tool_use" });
    stint.ranAs.set(callId, tool.name);
    const checked = check(tool.parameters, args);
    if ("misfits" in checked) {
      // Arguments that do not fit the found tool are answered in the runner's words, never the engine's.
      const line = this.#invalid(tool, args, undefined);
      const answer: LoopToolResult = { content: line === undefined ? [] : [{ type: "text", text: line }], error: true };
      stint.results.set(callId, answer);
      return answer;
    }
    const sent = typeof checked.args === "object" && checked.args !== null && !Array.isArray(checked.args) ? checked.args : {};
    // What its agent was handed it without reaches neither the engine nor the tool.
    const handed = handedOnly(tool, sent);
    // Its found call reads, while it runs, what its carrier sent it; it is let go once its carrier has its answer.
    this.#found.set(callId, { tool, args: sent, leftOut: handed.leftOut });
    const found = await this.#pi.found(callId, heldOf(tool), handed.args);
    if ("parked" in found) return { content: [], parked: found.parked };
    this.#found.delete(callId);
    if (stint.halt !== undefined) return { content: [] };
    // What the model reads of it, as the steps after it gave it: kept here while this process lasts, else with the call's own record (run again after a restart).
    const kept = stint.results.get(callId);
    const read = stint.read.get(callId) ?? found.read;
    const error = kept !== undefined ? kept.error === true : found.isError;
    const details = kept !== undefined ? kept.details : found.details;
    return {
      content: read,
      ...(error ? { error: true as const } : {}),
      ...(details !== undefined ? { details } : {}),
      ...(kept?.ask !== undefined ? { ask: kept.ask } : {}),
    };
  }

  /** Runs the tool; one that throws is answered with the runner's text for it, the error's own words kept in the call's details, for the trace alone. */
  async #run(stint: Stint, tool: LoopTool, args: JsonValue, ctx: LoopToolCtx, readerPark: () => ToolPark | undefined): Promise<LoopToolResult> {
    try {
      // After queueing and Pi's final validation, authorize only the original effect.
      // Do not rerun hooks or reuse a pass after a writer parks or restarts.
      const writer = tool.tier === "write" ? stint.writers.get(ctx.callId) : undefined;
      const refused = (): LoopToolResult => {
        if (tool.right) stint.refusals.set(ctx.callId, { by: "right", right: tool.right });
        const line = this.#o.texts.notFound?.({ tool: tool.name });
        return { content: line === undefined ? [] : [{ type: "text", text: line }], error: true };
      };
      if (tool.tier === "write" && (tool.from === "host" || tool.right === "records.world")) {
        stint.writers.delete(ctx.callId);
        if (writer?.tool !== tool || (tool.right === "records.world" && (!writer.recheck || !ctx.right))) {
          if (ctx.pi?.api.wake) await this.#o.evidence?.cancel?.(ctx.pi.api.taskId);
          return refused();
        }
        if (writer.recheck && !await writer.recheck(args, ctx).catch(() => false)) return refused();
        ctx.signal.throwIfAborted();
      }
      if (tool.admission || this.#o.evidence) {
        const gateArgs = this.#argsOf(ctx.callId, tool.name, args);
        const effective = structuredClone(gateArgs);
        const permission = this.#carriers.has(tool.name) ? undefined : stint.permissions.get(ctx.callId);
        const decision = await this.#o.evidence?.admit({ tool, args, ctx, ...(gateArgs !== args && { gateArgs }), permission });
        if (!decision) throw new Error("forbidden");
        let retained = false;
        try {
          if (writer?.recheck && !await writer.recheck(args, ctx).catch(() => false)) return refused();
          ctx.signal.throwIfAborted();
          const invoke = async () => {
            ctx.signal.throwIfAborted();
            return tool.run(args, { ...ctx, admission: structuredClone(decision.admission) });
          };
          const answer = decision.replay ?? (decision.execute ? await decision.execute(invoke) : await invoke());
          const park = answer.park ?? readerPark();
          if (park || answer.parked !== undefined) {
            await decision.park?.(park ? { ...answer, park } : answer);
            retained = true;
            return answer;
          }
          ctx.signal.throwIfAborted();
          if (stint.halt || this.#stint !== stint || stint.admissions.has(ctx.callId)) throw new Error("conflict");
          const { receipts, ...publicAnswer } = answer;
          stint.admissions.set(ctx.callId, { admission: decision.admission, args: effective, receipts: structuredClone(receipts),
            gate: decision.gate, settle: decision.replay ? undefined : decision.settle });
          retained = true;
          return publicAnswer;
        } finally {
          // Pi owns a parked checkpoint. Only the final wake reaches the gate.
          if (!decision.replay && !retained) await decision.settle?.();
        }
      }
      return await tool.run(args, ctx);
    } catch (error) {
      return this.#failed(tool.name, error);
    }
  }

  #failed(tool: string, error: unknown): LoopToolResult {
    const words = error instanceof Error ? error.message : String(error);
    const line = this.#o.texts.failed?.({ tool });
    return { content: line === undefined ? [] : [{ type: "text", text: line }], error: true, details: { error: words } };
  }

  #ruled(stint: Stint, call: GateCall, fired: Fired, action: RuleAction): void {
    if (stint.halt !== undefined) return;
    this.#emit(stint, { kind: "rule_fired", firing: { callId: call.callId, tool: call.tool, ...fired.firing, agent: this.agent, action } });
  }

  #hidden(stint: Stint, id: string, name: string): boolean {
    return stint.hidden.has(id) || privateTool(name, this.#own.get(name)) || this.#scripts.has(id) ||
      this.#o.evidence?.privateTool?.(name) === true;
  }

  #emit(stint: Stint, event: TraceEvent): void {
    const safe = toolProjection(event, (id, name, original) => {
      if (!this.#carriers.has(name)) {
        if (stint.carried.has(id) && !this.#own.has(name) && !stint.ranAs.has(id)) return true;
        return this.#hidden(stint, id, name);
      }
      const args = original ?? stint.carried.get(id)?.args;
      const named = args === undefined ? undefined : foundOf(args);
      return !named || !this.#own.has(named.name) || this.#hidden(stint, id, named.name);
    });
    try {
      this.#o.trace.event(this.agent, stint.parent, safe);
    } catch (error) {
      if (!this.#o.evidence || !(error instanceof Error) || error.message !== "forbidden") throw error;
      // A revoked writer can no longer publish even the final event. Stop
      // its Pi generation without stranding the runner's completion promise.
      stint.failure = "forbidden";
      this.#halt(stint, { status: "stopped" });
    }
  }

  /** A call made for this agent beside its runs (a classifier's answer to a question about what it wrote) spent `usage`: kept with its conversation's spend, where its seat keeps one, under the model it was asked of. */
  spentAside(usage: PiUsage, aside: SpentAside): void {
    this.#pi.spent?.(usage, aside);
  }

  /** The span a call made for this agent beside its runs is observed under, where its seat keeps telemetry. */
  callTelemetry(): TelemetrySpan | undefined {
    return this.#pi.callTelemetry?.();
  }

  /**
   * A warm read of this agent's last request was made (plan 3.2 §5.1): traced as work of its own
   * under a handle of its own (`<agent>-warm`, its parent this agent), one call for each read, with
   * the operation `warm`, so that what keeping the cache warm used is counted apart from the agent's
   * own calls and none of its own records is touched. What it sent and wrote counts against the
   * run's limits on tokens as any call's does; it is no call of the agent's own work, so a limit on
   * the agent's calls is not spent on it. Its four records go out together, when the read has ended.
   */
  #warmed(stint: Stint, event: Extract<LayerEvent, { kind: "warm" }>): void {
    const ref: AgentRef = { ...this.agent, id: `${this.agent.id}-warm`, parent: this.agent.id };
    this.#warms += 1;
    // The provider's own counts, kept as a call's are (`usageOf`): what was sent holds what the cache answered and kept of it.
    const { input, cacheRead, cacheWrite, output } = event.usage;
    const usage: Usage = { ...emptyUsage(), calls: 1, input: input + cacheRead + cacheWrite, cacheRead, cacheWrite, output, ...(event.cost !== undefined ? { cost: event.cost } : {}) };
    // Its own call is counted beside the agent's work's, in no limit on calls.
    this.#budget.aside(usage);
    this.#budget.callEnded();
    // Kept with the agent's conversation's spend in pi's own form: what was sent apart from what the cache answered and kept, and a read no price is known for, and no bill, marked unpriced.
    const cost = event.cost;
    this.#pi.spent?.({
      input,
      cacheRead,
      cacheWrite,
      output,
      totalTokens: input + cacheRead + cacheWrite + output,
      cost: cost !== undefined ? { input: cost.input, output: cost.output, cacheRead: cost.cacheRead, cacheWrite: cost.cacheWrite, total: cost.total, ...(cost.totalFromProvider === true ? { totalFromProvider: true } : {}) } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 },
    }, { of: "warm" });
    const tell = (record: TraceEvent): void => this.#o.trace.event(ref, stint.parent, record);
    tell({ kind: "agent_started", definition: this.agent.definition, connection: this.#on.connection, model: event.model, session: this.#o.session, given: [], operation: "warm" });
    tell({ kind: "call_started", call: this.#warms, connection: this.#on.connection, model: event.model, messages: 0, tools: this.#tools.size, sinceLast: event.after });
    tell({ kind: "call_ended", call: this.#warms, model: event.model, text: "", toolCalls: [], stop: event.error !== undefined ? "error" : "stop", usage, ms: event.ms, ...(event.error !== undefined ? { error: event.error } : {}) });
    tell({ kind: "agent_ended", status: event.error !== undefined ? "failed" : "done", usage });
  }

  /**
   * A message to the agent of texts from files, each without the line break its file ends on, at the
   * host's clock's time, kept as made for `part` (what it is in a request's parts).
   */
  #message(texts: string[], part: MadePart): UserMessage {
    const message: UserMessage = { role: "user", content: texts.map((text) => ({ type: "text", text: text.trimEnd() })), timestamp: this.#clock.now() };
    made.set(message, part);
    return message;
  }
}

/** Clean: no failure and nothing reported. */
function isClean(result: ToolResult): boolean {
  return result.error !== true && (result.reports?.length ?? 0) === 0;
}

/** A call's answer as the trace keeps it: what only RPH's own tools add to an answer (a question, why it never ran, what it spent in pi's report, which its own records carry) stays out. */
function ownPart(result: LoopToolResult): ToolResult {
  // A program's data is no part of the record: it goes to Pi beside the words, and no page shows it.
  const { content, error, reports, marks, details, kept, notKept } = result;
  return { content, ...(error ? { error } : {}), ...(reports ? { reports } : {}), ...(marks ? { marks } : {}),
    ...(details !== undefined ? { details } : {}), ...(kept !== undefined ? { kept } : {}), ...(notKept ? { notKept } : {}) };
}

/** The tool a carrier's call names (`tool_use`'s `name` and `args`), as itself: undefined where it names none. */
/** Whether two names of what calls touch (`LoopTool.touches`) name one thing, or one names what is below the other: `file:notes` and `file:notes/a.md`; `file:` and any file. */
function overlaps(a: string, b: string): boolean {
  const below = (name: string, over: string) => name.startsWith(over.endsWith(":") ? over : `${over}/`);
  return a === b || below(a, b) || below(b, a);
}

function foundOf(args: JsonValue): { name: string; args: JsonValue } | undefined {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return undefined;
  const name = args["name"];
  return typeof name === "string" && name !== "" ? { name, args: args["args"] ?? {} } : undefined;
}

/** What the model reads of a call: its answer's content, then its reports and the texts that go after it, one part each. */
function readOf(result: ToolResult, added: readonly string[]): ToolContent[] {
  return [...result.content, ...[...(result.reports ?? []), ...added].map((text) => ({ type: "text" as const, text }))];
}

function textOf(message: AssistantMessage): string {
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function thinkingOf(message: AssistantMessage): string {
  return message.content.map((part) => (part.type === "thinking" ? part.thinking : "")).join("");
}

/**
 * A message's characters by the part each is: as the harness that placed it tells it apart, its
 * pieces first and what they leave its part's own; else as its role and what the runner made it for
 * tell them (`ownSizes`).
 */
function sizesOf(message: Message, as: MadePart | undefined, describe: DescribeMessage | undefined): PartSize[] {
  const own = ownSizes(message, as);
  const described = describe?.(message, as);
  if (described === undefined) return own;
  let left = own.reduce((chars, size) => chars + size.chars, 0);
  const sizes: PartSize[] = [];
  for (const piece of described.pieces ?? []) {
    const chars = Math.min(piece.chars, left);
    if (chars <= 0) continue;
    sizes.push({ part: piece.part, ...(piece.name !== undefined ? { name: piece.name } : {}), chars });
    left -= chars;
  }
  if (left > 0) sizes.push({ part: described.part, ...(described.name !== undefined ? { name: described.name } : {}), chars: left });
  return sizes;
}

/**
 * A message's characters as a request's parts count them, by its role and what the runner made it
 * for: what the agent said and thought, each call it made (the tool's name and its arguments as
 * JSON) by its tool, each result by its tool, and any other message (a system message's sections
 * with its text) as what the runner made it for, else as what the agent was given to start from, its
 * brief. A picture counts none; the tools a system message declares are counted apart.
 */
function ownSizes(message: Message, as: MadePart | undefined): PartSize[] {
  switch (message.role) {
    case "assistant":
      return message.content.map((block): PartSize => (block.type === "text" ? { part: "said", chars: block.text.length } : block.type === "thinking" ? { part: "thinking", chars: block.thinking.length } : { part: "calls", name: block.name, chars: block.name.length + JSON.stringify(block.arguments).length }));
    case "toolResult":
      return [{ part: "results", name: message.toolName, chars: contentText(message.content).length }];
    case "system":
      return [{ part: as ?? "brief", chars: contentText(message.content).length + Object.values(message.sections ?? {}).reduce((chars, text) => chars + (text?.length ?? 0), 0) }];
    case "user":
      return [{ part: as ?? "brief", chars: contentText(message.content).length }];
  }
}

/** The APIs whose requests lay the tools declared before the system text, as their providers read them (Anthropic's Messages, and Claude's on Bedrock). */
const TOOLS_FIRST: ReadonlySet<string> = new Set(["anthropic-messages", "bedrock-converse-stream"]);

/**
 * A request by part, in the order its provider reads it: each stretch with its characters, the
 * stretch each of its messages (the opening block aside) begins at, its front's texts in that order
 * (the opening block and the tools as declared), and its messages, for the next request to be
 * weighed against.
 */
interface Layout {
  stretches: PartSize[];
  starts: number[];
  front: string[];
  messages: readonly Message[];
}

/** What the provider's cache held of a request after it (its `cacheRead` and `cacheWrite`), with the request by part and where each stretch ended in its tokens. */
interface Held {
  layout: Layout;
  model: string;
  tokens: number;
  ends: number[];
}

/** The tokens of each stretch of `layout`, the estimate of each scaled so that together they are `total`, whole, the remainders given to the largest parts of a token. */
function spread(layout: Layout, total: number): number[] {
  const chars = layout.stretches.reduce((sum, stretch) => sum + stretch.chars, 0);
  if (chars === 0) return layout.stretches.map(() => 0);
  const exact = layout.stretches.map((stretch) => (stretch.chars * total) / chars);
  const whole = exact.map(Math.floor);
  let left = total - whole.reduce((sum, n) => sum + n, 0);
  const order = exact.map((value, at) => ({ at, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest);
  for (const { at } of order) {
    if (left <= 0) break;
    whole[at] = (whole[at] ?? 0) + 1;
    left -= 1;
  }
  return whole;
}

/**
 * Each part of a request as its provider counted it (`call_ended.parts`): its counts of what was
 * sent, read and written laid over the parts in the order it reads them, the cache being a prefix
 * (what it read first, then what it wrote, then what it was sent fresh); each part's share of what
 * the request cost, where the call was priced or billed. Summed by part and name, in the order each
 * first comes. None where nothing was counted.
 */
function partsSpent(layout: Layout, used: Usage): PartSpend[] | undefined {
  if (used.input <= 0 || layout.stretches.length === 0) return undefined;
  const tokens = spread(layout, used.input);
  const fresh = used.input - used.cacheRead - used.cacheWrite;
  const cost = used.cost;
  // What each kind of token sent cost the request: its own cost of it; on a billed call, the bill laid
  // over the kinds in the proportions pi-ai's reckoning gives them (over every token alike where it
  // gives none), so the parts' shares are the bill's.
  const { scale, perToken } = billOf(used);
  const sums = new Map<string, PartSpend>();
  let at = 0;
  layout.stretches.forEach((stretch, i) => {
    const own = tokens[i] ?? 0;
    const read = Math.max(0, Math.min(own, used.cacheRead - at));
    const written = Math.max(0, Math.min(own - read, used.cacheRead + used.cacheWrite - at - read));
    at += own;
    const key = JSON.stringify([stretch.part, stretch.name ?? null]);
    const sum = sums.get(key) ?? { part: stretch.part, ...(stretch.name !== undefined ? { name: stretch.name } : {}), tokens: 0, cacheRead: 0, cacheWrite: 0, ...(cost !== undefined ? { cost: 0 } : {}) };
    sum.tokens += own;
    sum.cacheRead += read;
    sum.cacheWrite += written;
    if (cost !== undefined) {
      const share = (part: number, of: number, spent: number): number => (of > 0 ? (part * spent * scale) / of : 0);
      sum.cost = (sum.cost ?? 0) + (perToken !== undefined ? own * perToken : share(read, used.cacheRead, cost.cacheRead) + share(written, used.cacheWrite, cost.cacheWrite) + share(own - read - written, fresh, cost.input));
    }
    sums.set(key, sum);
  });
  return [...sums.values()];
}

/**
 * How a call's bill is laid over what it sent and wrote: in the proportions pi-ai's reckoning of its
 * tokens gives them (`scale`, the bill over that reckoning), or over every token alike where the model
 * has no price (`perToken`). A call not billed is at its own cost: a scale of 1.
 */
function billOf(used: Usage): { scale: number; perToken?: number } {
  const cost = used.cost;
  if (cost?.totalFromProvider !== true) return { scale: 1 };
  const listed = cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
  if (listed > 0) return { scale: cost.total / listed };
  return used.input + used.output > 0 ? { scale: 1, perToken: cost.total / (used.input + used.output) } : { scale: 1 };
}

/** The answer's share of what a call cost, in the terms its parts' shares are (`partsSpent`). */
function answerShare(used: Usage): number {
  const { scale, perToken } = billOf(used);
  return perToken !== undefined ? used.output * perToken : (used.cost?.output ?? 0) * scale;
}

/** What the provider's cache holds of a request after it, by part. */
function cacheHeldOf(layout: Layout, model: string, used: Usage): Held {
  const ends: number[] = [];
  let at = 0;
  for (const tokens of spread(layout, used.input)) ends.push((at += tokens));
  return { layout, model, tokens: used.cacheRead + used.cacheWrite, ends };
}

/** Whether a request carries the same message in this place: the same one, or one written the same. */
function sameMessage(a: Message | undefined, b: Message | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

/** The first part of `now` that differs from the request `held` was of, before the point the cache held of it; none where none does. */
function departure(held: Held, now: Layout | undefined): { part: RequestPartKind; name?: string } | undefined {
  if (now === undefined) return undefined;
  const { layout } = held;
  // The stretch of the held request where `now` first departs from it.
  let stretch: number | undefined;
  let front = 0;
  for (const [at, text] of layout.front.entries()) {
    if (text !== now.front[at]) {
      stretch = front;
      break;
    }
    if (text.length > 0) front += 1;
  }
  if (stretch === undefined) {
    const at = layout.messages.findIndex((message, i) => !sameMessage(message, now.messages[i]));
    if (at >= 0) stretch = layout.starts[at];
  }
  if (stretch === undefined || stretch >= layout.stretches.length) return undefined;
  const begins = stretch === 0 ? 0 : (held.ends[stretch - 1] ?? 0);
  if (begins >= held.tokens) return undefined;
  const part = layout.stretches[stretch]!;
  return { part: part.part, ...(part.name !== undefined ? { name: part.name } : {}) };
}

/** The call's settings in pi-ai's terms: temperature by name, the other sampling parameters as given, the longest answer as `maxTokens`. */
function streamSettings(settings: CallSettings): Partial<SimpleStreamOptions> {
  const { temperature, ...rest } = settings.sampling ?? {};
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(Object.keys(rest).length > 0 ? { samplingParams: rest } : {}),
    ...(settings.maxTokens !== undefined ? { maxTokens: settings.maxTokens } : {}),
  };
}

/** An answer with nothing in it, stopped, at `at` by the host's clock. */
function emptyAnswer(model: Model<Api>, at: number): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "aborted",
    timestamp: at,
  };
}

function endAborted(out: AssistantMessageEventStream, partial: AssistantMessage, complete: (message: AssistantMessage) => void): void {
  // A provider may share its live blocks and go on writing into them: the aborted message keeps them as they stood.
  const message: AssistantMessage = { ...partial, content: partial.content.map((part) => ({ ...part })), stopReason: "aborted" };
  complete(message);
  out.push({ type: "error", reason: "aborted", error: message });
  out.end(message);
}

/**
 * Passes a model's stream on to pi's loop, and ends it the moment the work's signal fires, whatever
 * the provider does: a provider slow to notice can neither keep the run open nor add to it. An answer
 * it has to make up itself carries the host's clock's time (`now`). Every answer it ends with is
 * first given what its call spent (`complete`), so that pi records what the harness counts.
 */
async function pump(source: Promise<AssistantMessageEventStream>, out: AssistantMessageEventStream, signal: AbortSignal | undefined, model: Model<Api>, now: () => number, complete: (message: AssistantMessage) => void, onPartial?: (partial: AssistantMessage) => void): Promise<void> {
  let partial: AssistantMessage | undefined;
  let open = true;
  const abort = (): void => {
    if (!open) return;
    open = false;
    endAborted(out, partial ?? emptyAnswer(model, now()), complete);
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted === true) return abort();
    const inner = await source;
    for await (const event of inner) {
      if (!open) return;
      if (event.type === "done" || event.type === "error") {
        open = false;
        const message = event.type === "done" ? event.message : event.error;
        if (message.stopReason !== "deferred") complete(message);
        out.push(event);
        out.end(message);
        return;
      }
      onPartial?.(event.partial);
      partial = event.partial;
      out.push(event);
    }
    if (!open) return;
    const message = await inner.result();
    open = false;
    if (message.stopReason !== "deferred") complete(message);
    if (message.stopReason === "error" || message.stopReason === "aborted") out.push({ type: "error", reason: message.stopReason, error: message });
    else out.push({ type: "done", reason: message.stopReason === "pending" || message.stopReason === "deferred" ? "stop" : message.stopReason, message });
    out.end(message);
  } catch (error) {
    if (!open) return;
    open = false;
    const failed: AssistantMessage = { ...(partial ?? emptyAnswer(model, now())), stopReason: "error", errorMessage: error instanceof Error ? error.message : String(error) };
    complete(failed);
    out.push({ type: "error", reason: "error", error: failed });
    out.end(failed);
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

/** The work's result, or undefined when the signal fires first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (signal === undefined) return work;
  const { promise, resolve, reject } = Promise.withResolvers<T | undefined>();
  const onAbort = (): void => resolve(undefined);
  if (signal.aborted) onAbort();
  else signal.addEventListener("abort", onAbort, { once: true });
  work.then(
    (value) => {
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    },
    (error: unknown) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    },
  );
  return promise;
}

/** Whether putting something in place of `messages` from `from` up to `to` would part a tool call from its result. */
function partsCall(messages: readonly Message[], from: number, to: number): boolean {
  const calls = new Set<string>();
  for (const message of messages.slice(from, to)) {
    if (message.role === "assistant") for (const part of message.content) if (part.type === "toolCall") calls.add(part.id);
  }
  return messages.some((message, at) => message.role === "toolResult" && calls.has(message.toolCallId) !== (at >= from && at < to));
}

/** A tool as its loop is handed it (`LoopHeldTool`): as the agent holds it, and as it is declared to every agent of the run. */
/** A tool as its loop is handed it, its description as its file words it for an agent whose model loads found tools (`loads`) or for any other; the declaration every agent of the run is declared it as is the latter. */
function heldOf(tool: LoopTool, loads = false): LoopHeldTool {
  return {
    name: tool.name,
    description: loads && tool.describedWith !== undefined ? tool.describedWith({ loads }) : tool.description,
    parameters: tool.parameters,
    general: tool.general ?? { description: tool.description, parameters: tool.parameters },
    ...(tool.sequential === true ? { sequential: true as const } : {}),
    ...(tool.replay !== undefined ? { replay: tool.replay } : {}),
    ...(tool.callers !== undefined ? { callers: tool.callers } : {}),
    ...(tool.constrainedSampling !== undefined ? { constrainedSampling: tool.constrainedSampling } : {}),
    ...(tool.dataSchema !== undefined ? { dataSchema: tool.dataSchema } : {}),
    ...(tool.leftOut !== undefined && tool.leftOut.length > 0 ? { leftOut: tool.leftOut } : {}),
    ...(tool.added !== undefined && tool.added.length > 0 ? { added: tool.added } : {}),
  };
}

/** The level an agent's conversation is configured to: the one its calls are sent at, or none (the provider's own default) where nothing was set and nothing is sent. */
function levelOf(sent: ModelThinkingLevel | undefined, set: Effort | ModelThinkingLevel | undefined): ModelThinkingLevel | null {
  const level = sent ?? "off";
  return set === undefined && level === "off" ? null : level;
}
