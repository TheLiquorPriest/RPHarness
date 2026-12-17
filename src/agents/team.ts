// A turn's sub-agents (§13.4, §10.5). `delegate` starts an agent from its definition, with its own
// model and effort, its own tools, its own instruction stack and its own session, on the brief laid
// out by the brief's part with everything it is given in full: what its definition names for the
// purpose the call names (its `given:` where it names none), less what the call leaves out, with
// what the call attaches. It runs to its end, and its last message is the call's answer. Asked for a
// preview, it starts nobody and answers what a start would hand over. A sub-agent that asks
// (`ask_author`) ends its work with the question, which comes back through the call that set it
// going, marked as a question; `agent_message` continues it where it stopped, with everything it
// had, the message its answer. Several run at once. Each is an agent of the turn's run: its events
// carry the call that started or continued it, it is counted and shown under its own name, and its
// writes go through the gate the lead's do, as itself.
// A sub-agent's work ends with the turn's reply unless the agent that started it keeps it (`keep`):
// a kept one may be continued after the reply, given what of its definition's items changed since
// it was last given them, and what its definition names for a purpose the message names; a message
// waits for its answer (§13.4). Its own limits count per stretch of work, the turn's over all of
// them. A handle is its turn's: the session numbers each definition's agents on, and a preview
// takes none.
//
// Code holds a sub-agent to the user's limits on how deep, how many and how many at once (one past
// it waits for a place), and to its definition's count of messages after its first answer, and to
// nothing else. Every word an agent is told comes from a file: the brief's frame, the question's,
// the lines of `.prompts/delegation.md`, and a message past its count in `.prompts/tool-notices.md`.
//
// A definition that stands (`standing: true`, release 1.2.2's design, section 6) is the chat's own
// session, keyed by what it plays: `delegate`, a piece of `task` and `agent_message` that reach one
// (`StandingApi.route`) say to it and wait for its answer, as `say` with `wait` does; a session's own
// pieces of its own definition stay instances. `say` speaks to a session or into a shared window,
// `listen` takes what was said back; each speaks to whom its definition's `speaks:` lets it, and a
// one-off helper only into the windows it is a member of. Words said carry what goes with them,
// found when they are said, as a start's are. Each stretch of a session's work is an agent the
// team makes (`stretch`), standing where a lead stands; its `ask_author` says the question to
// whoever woke it, and waits.
import { runnerControls } from "../harness/stock-controls";
import { createHash } from "node:crypto";
import { playerQuestionId, type Speech, type SpeechProof, type WriterFrame } from "./player";
import { admitSayTargets, registerSayTargets, isPlayerCheckpoint, type PlayerCheckpoint, type PlayerCaller } from "./say";
import { digest, execution } from "../harness/controls/identity";
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { ConversationIdle, SubmissionSettled, type ConversationId, type JsonObject, type SettledSubmissionRecord, type TaskId } from "@earendil-works/pi-durable";
import { HEARD_SIGNAL, isParkedListenCheckpoint, isParkedSayCheckpoint, type ParkedListenCheckpoint, type ParkedSayCheckpoint, SAID_SIGNAL, saidDraft } from "../durable/said";
import type { HelperReporterInput } from "../durable/helpers";
import { same } from "../work/records";
import { runScope, type ChildPin, type workChildren } from "../work/children";
import type { AssignmentChild } from "../contract";
import type { AttachWork, Placement } from "../work/team";
import { outsideCall } from "../durable/seat";
import type { AgentRef, AttachMoment, BodyFields, ConsentGrant, DefinitionKeySource, Effort, Environment, JsonValue, LimitHit, Log, ModelLimits, Receipt, RunAs, Sampling, Scope, SentItem, ToolCtx } from "../contract";
import { canUseTool, filterPermittedTools, givenFor, loadGuidance, type PermissionCheck, permittedNames, purposeFields, type RightRegistry, rightState, speakPermission, startPermission } from "../files";
import { noteGeneralRun, type RecordGeneralRun } from "../harness/general-runs";
import type { AgentDefinition, DefinitionLimits, Fields, Guidance, LinesPart, PromptPart, RuleRun, SkillChoices, TemplatePart } from "../files/api";
import { listOnce } from "../files/template";
import { assistantMessage, promptMessages, systemMessage, userMessage } from "../harness/prompt";
import { type NamedText, partsOf, sentOf } from "../harness/parts";
import { placed } from "../harness/requests";
import type { AgentSettings } from "../harness/settings";
import { type AgentOutcome, AgentRunner, Budget, firstRequestTokens, madeAs, type CallTerms, type DescribeMessage, type HelperSubmit, type KeepRequest, type LoopToolCtx, type WorkMaker, type LoopToolResult, type NetCompactPlan, type ParentCall, type QuestionRules, type RunnerOptions, type RunnerTexts, type RunTrace, type ToolGate, type Work, type WorkInput, type WorkOptions } from "../loop";
import { PlaceLine } from "../loop/line";
import { type CompactFacts, type CompactionSettingsTerms, RunCompactor, saveBeforeCompaction } from "../sessions/compact";
import { charsFor, promptTokens, tokensOf } from "../model/tokens";
import { ratioOn } from "../model/ratio";
import { type GateOwn, leavesOf, ownOf, rescueOf } from "../harness/door";
import { attachedPathFor, gateToolSchemas } from "../harness/gate";
import type { AgentModel, ModelSource, UserChoice } from "../model/source";
import { answer, type Held, type HeldTool, type Words } from "../tools";
import { worded } from "../tools/registry";
import { confineReader, fileReadSource, keptReaches } from "../tools/files";
import { reachableName, TOOL_USE } from "../tools/search";
import type { Watches } from "../harness/watches";
import { layAgain, pinsAgain } from "../harness/pins";
import { desiredSections, guidanceChange, guidanceChangedLine, type OpeningBlock, type OpeningMark, openingOf, ownFolderOf, pinsOf } from "../harness/opening";
import { lines, type RunMeans } from "../harness/means";
import { attach, type Given, type GivenBlock, type Hands, joined, headed, type KindSlice, marksOff, thingOf, type Wanted } from "./attachments";
import { briefPlaced, doorInboxEntries, givenThings, type HandedText, windowed, type Windows } from "../harness/window";
import type { KeptWindow, PlacedHome } from "../loop/window";
import type { AskCall, ConsentArgument, DelegateCall, DropCall, ListenCall, MessageCall, SayCall, TaskCall, TaskPiece, TeamWork } from "./tools";
import type { CauseHandle, HandedItems, Heard, MadeStretch, ParkedSayPlan, Resolved, Say, SaidStatus, SayAnswer, SessionKey, Speaker, StandingApi, StretchInput, StretchWindows } from "../standing/api";
import { type HandNotice, type InboxEntry, inboxText } from "../standing/inbox";
import type { SharedWindows } from "../windows/api";
import type { Hooks } from "../external/hooks";
import type { JobsWork } from "../jobs/tool";

/** The frame every brief is laid out by (`.prompts/delegate-brief.md`). */
const BRIEF_PART = "delegate-brief";
/** The frame of the brief of a job the user started, whose agent works for nobody above it, in no turn (`.prompts/job-brief.md`). */
const JOB_BRIEF_PART = "job-brief";
/** How a question comes back to the agent that asked for the work (`.prompts/question.md`). */
const QUESTION_PART = "question";
/** The lines of the team's answers, and how a chat message and a lore entry are laid out in what an agent is given (`.prompts/delegation.md`). */
const LINES_PART = "delegation";
/** How a definition's items given again are laid out when a message continues its agent (`.prompts/given.md`). */
const GIVEN_PART = "given";
/** The mark on a result that is a sub-agent's question (§10.5), which a rule's condition can name (`marked question`). */
const QUESTION_MARK = "question";

/** Where the agents a call starts run, on a seat (`TeamDeps.loops`). `child`, `fork` and `kept` answer none outside a seat's tool call. */
export interface TeamLoops {
  attachWork?: AttachWork;
  /** A sub-agent's or an instance's loop, on a conversation of its own that the call owns. With `slot`, reuses an existing owned conversation at that slot (`scanConversations({ ownerTaskId })`). */
  child(slot?: number): Promise<WorkMaker | undefined>;
  /** A fork's loop, on a fork of its caller's conversation at the answer that made `callId`: it starts holding its caller's work up to that answer. */
  fork(callId: string, slot?: number): Promise<WorkMaker | undefined>;
  /** A `wait: false` helper's loop, on a conversation owned by a conversation-scoped background `rph.helper` task on the caller's session conversation so it outlasts the tool call and piece. */
  asyncChild?(input: HelperReporterInput, slot?: number): Promise<{ loop: WorkMaker; reporterTaskId: TaskId } | undefined>;
  /** A `wait: false` fork's loop, on a fork owned by a conversation-scoped background `rph.helper` task on the caller's session conversation. */
  asyncFork?(callId: string, input: HelperReporterInput, slot?: number): Promise<{ loop: WorkMaker; reporterTaskId: TaskId } | undefined>;
  /** A kept agent's loop (`keep: true`), on a conversation of its own that a background task the call makes owns, which ends with the turn or job that kept it (`KeptLoop.end`). None: it runs as any sub-agent does. */
  kept?(): Promise<KeptLoop | undefined>;
  /** The loop of a run of `agent` apart from any call (an agent started outside one, a writer, a judge, a compaction's save or summary, a tag check): a conversation of its own, owned by nobody, on the run's seat. */
  own(agent: AgentRef): Promise<WorkMaker>;
  /** Opens an existing helper conversation after a restart (`fresh: false`) along with its leading fixed-context messages. */
  resume?(conversation: ConversationId, placement?: Placement): Promise<{ loop: WorkMaker; fixed: Message[] }>;
  /** Live tool tasks of `conversation` that are parked (`sleeping` in phase `parked`) with a checkpoint. */
  parkedTasks?(conversation: ConversationId): Promise<{ taskId: TaskId; callId: string; checkpoint: JsonObject }[]>;
  /** Whether `conversation` has a live generation run under way. */
  isLive?(conversation: ConversationId): Promise<boolean>;
  /** Whether a run of this process currently holds `conversation` taken up. */
  isTaken?(conversation: ConversationId): boolean;
  /** All live (non-terminal) `rph.helper` tasks on the seat (optionally filtered to those owned by `conversation`). */
  activeHelpers?(conversation?: ConversationId): Promise<{ taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }[]>;
  /** Aborts live `rph.helper` tasks matching `filter`. */
  abortHelpers?(filter: { conversation?: ConversationId; turn?: string; taskId?: TaskId }): Promise<void>;
  /** Signals `HEARD_SIGNAL` on sleeping parked `listen` tool tasks on the seat. */
  notifyHeard?(): Promise<void>;
  /** Persists a helper stretch's outcome on its conversation so a parked caller waking after a restart reads it without re-running the helper. */
  saveOutcome?(conversation: ConversationId, requestId: string, outcome: JsonObject): Promise<void>;
  /** Reads a helper stretch's outcome from its conversation (with fallback to Pi's settled submission answer and `pi.usage`). */
  readOutcome?(conversation: ConversationId, requestId: string, settled?: SettledSubmissionRecord): Promise<JsonObject | undefined>;
  /** Records a started sub-agent member on its caller's conversation so handles survive restarts. */
  saveMember?(parentConversation: ConversationId, id: string, data: JsonObject): Promise<void>;
  /** Reads all recorded sub-agent members of a caller's conversation. */
  readMembers?(parentConversation: ConversationId): Promise<Record<string, JsonObject>>;
  /** Aborts a helper conversation (for parked calls cancelled while waiting on a conversation not owned by the tool task). */
  abort?(conversation: ConversationId): void;
  /** Evicts a finished ephemeral conversation's in-memory loop and caches on its seat so completed readers/tasks do not pin memory until turn end. */
  evict?(conversation: ConversationId): void;
}

/** Reader behavior and concurrency settings forwarded from `tools.reader*`. */
export interface ReaderSettings {
  minTokens: number;
  inTasks: boolean;
  inlineTokens?: number;
  maxCalls?: number;
  atOnce?: number;
  perStretch?: number;
}

const DEFAULT_READER_SETTINGS: ReaderSettings = { minTokens: 0, inTasks: true, atOnce: 3 };
const stripAt = (name: string): string => (name.startsWith("@") && !name.includes(":") ? name.slice(1) : name);

/** Builds `ReaderSettings` from resolved harness `Settings`. */
export function readerSettingsOf(settings: {
  readerMinTokens: number;
  readerInTasks: boolean;
  readerInlineTokens?: number;
  readerMaxCalls?: number;
  readersAtOnce?: number;
  readersPerStretch?: number;
}): ReaderSettings {
  return {
    minTokens: settings.readerMinTokens,
    inTasks: settings.readerInTasks,
    ...(settings.readerInlineTokens !== undefined ? { inlineTokens: settings.readerInlineTokens } : {}),
    ...(settings.readerMaxCalls !== undefined ? { maxCalls: settings.readerMaxCalls } : {}),
    ...(settings.readersAtOnce !== undefined ? { atOnce: settings.readersAtOnce } : {}),
    ...(settings.readersPerStretch !== undefined ? { perStretch: settings.readersPerStretch } : {}),
  };
}

/** Formats reader sources directly as text when skipping a reader sub-agent. */
function inlineSourcesText(sources: readonly NamedText[]): string {
  if (sources.length === 0) return "";
  if (sources.length === 1) return sources[0]!.text;
  return sources.map((source) => `### ${source.name}\n\n${source.text}`).join("\n\n");
}

/** A kept agent's loop on a seat, and the end of the task that holds it, once its turn's or job's work is over. */
export interface KeptLoop {
  loop: WorkMaker;
  end(): Promise<void>;
}

/** What the turn gives its team. What the turn decides after making the team is asked for when it is needed. */
export interface TeamDeps {
  cancelWork?(options: Pick<RunnerOptions, "agent" | "operation" | "session">, loop: WorkMaker):
    (callId: string, task: TaskId, checkpoint: JsonValue | undefined) => Promise<void>;
  /** Private actor and controls binding for the authenticated factory. */
  speech?: Speech;
  playerSpeech?: Speech;
  children?: ReturnType<typeof workChildren>;
  jobOpening?<T>(agent: AgentRef, loop: WorkMaker, capture: () => T): Promise<T>;
  evidence?: import("../harness/stock-evidence").RunnerEvidence;
  env: Pick<Environment, "files" | "chat" | "lore" | "events" | "log" | "names">;
  /** The watches on the files guidance is loaded from: an agent's check before each request of what of its opening block no longer stands reads again only where they say a file changed. None: it reads every time. */
  watches?: Watches;
  /** The turn's trace. Every agent of the turn writes through it, so each is counted and shown under its own name; its scope is where they work. */
  trace: RunTrace;
  /** The turn's guidance: definitions, stacks, parts. */
  guidance: Guidance;
  /** Fresh ids: a sub-agent's own session, a consent's record. */
  ids(): string;
  /** The models agents run on. */
  models: ModelSource;
  /**
   * What an agent of a definition runs on and is held to in `run`, by the one order (`runMeans`): its
   * connection (the model layer's choice, and the name the trace gives it), its limits, its sampling
   * and how skills stand before it. The team gives each agent the run it is made for: a standing
   * session's piece its session's, a job's first agent a job's, the agent the user talks with a
   * talk's, any other the general run; a run going on on a connection named for it, that one outright.
   */
  means(definition: string, run: RunAs): Promise<RunMeans>;
  /** Where an agent of that definition goes on once a call of its was refused under its provider's policy and its retries are spent (`calls.refusalFallback`). None: such a call ends its work. */
  fallback?(definition: AgentDefinition): RunnerOptions["fallback"];
  /** The tools an agent whose definition lists `names` holds: the turn's registry, which holds these three tools too. */
  hold(names: readonly string[]): Held;
  /** Tools a sub-agent's definition lists that nobody registered: the turn says so, once in its session. */
  unregistered(definition: string, tools: readonly string[]): void;
  /** What runs around each of an agent's tool calls, made for that agent as the lead's is made for the lead; `parent` is the call its work hangs under, none for the first agent of a run the user started. */
  /** The gate around each call of an agent holding `tools`; `own`: the ratio its connection is counted at, the tools it holds or reaches and the arguments its schema of each takes, which the door and its lines go by (`ownOf`). */
  gate(agent: AgentRef, parent: ParentCall | undefined, tools: readonly HeldTool[], own: GateOwn, options?: { doorFloor?: number }): ToolGate;
  /** The texts the runners of agents of `definition` send a model, as it words them (its own `tool-notices`, `continue-after-*`); without one, the run's. */
  texts(definition?: string): RunnerTexts | Promise<RunnerTexts>;
  /** The turn's rules. */
  rules(): RuleRun;
  /** The `question:` rules' judging model, which every agent of the run is asked about; none asks nothing. */
  questions?(): QuestionRules | undefined;
  /** The turn's limits, shared by every agent of it. */
  budget(): Budget;
  /** The user's limits on how deep sub-agents may stand, how many the run may start and how many may work at once: the turn's settings, or the job's (`job`), whose count is its own. */
  settings(): AgentSettings;
  /** The most one call takes (the user's `tools.perCall`), which a stretch of the chat an agent is given is held to. */
  perCall(): number;
  /** What every model call of an agent is made on: the estimate's ratio, the answer's floor, and `sampling`, its own (`RunMeans.sampling`). */
  terms(sampling?: Sampling): CallTerms;
  /** A sub-agent's work began: the turn stops it with the rest, and its time reaches it. The answer forgets the work once it ends. */
  track(entry: { runner: AgentRunner; work: Work }): () => void;
  /** A sub-agent's model's room, for its window gauge. */
  gauge?(agent: AgentRef, limits: ModelLimits): void;
  /**
   * A progress line, by its name in the progress part (`delegate`, `agents`, `question`), with its fields; `about`, the agent the
   * line is about, which the turn names as a person calls it, never by its handle.
   */
  progress?(name: string, fields: Fields, about?: AgentRef): void;
  /** An agent's writes were dropped (`agent_drop`): what the run holds of that agent's that follows its writes goes with them, its pictures off the reply's list (`Release.pictures`). Without it, nothing else follows. */
  dropped?(agent: AgentRef): void;
  /** A slice of the prompt by its name as written (`prompt:persona`), from the prompt map. Without it, such a name is not found. */
  slice?(ref: string, reader: AgentRef, signal?: AbortSignal): Promise<string | undefined>;
  /** Each slice of a kind by itself, from the prompt map, for `at-hand:prompt:kind(<kind>)`. Without it, such a name gives the kind's slices as one text. */
  slices?(kind: string, reader: AgentRef): Promise<KindSlice[]>;
  /** A part of the turn's reply draft (`reply:<part>`), or the whole draft (`reply:*`), as it stands now. Without it, such a name is not found. */
  draft?(name: string): string | undefined;
  /** What keeps a sub-agent's requests, as the user's setting asks (`trace.requests`); `save`, its save call's at the moment before compaction; none keeps nothing. */
  keep?(agent: AgentRef, kind?: "call" | "save"): KeepRequest | undefined;
  /** The run's compaction settings (§11): each agent the team makes is compacted on Pi Durable at any call that would not fit, as the lead is. None: its requests go out as set. */
  compaction?(): CompactionSettingsTerms;
  /** An agent the team made is a session of its own (§13.4): a sub-agent (`agent`), a job's first agent (`job`), the agent the user talks with (`talk`), or a standing session's stretch (`standing`); `by` the call that started it, none for a job the owner started or a talk. None: no record is kept. */
  session?(agent: AgentRef, kind: "agent" | "job" | "talk" | "standing", by: ParentCall | undefined, laidAt?: number, conversation?: ConversationId): void;
  /** The characters to a token a session's start was laid at, as its opening names it (`SessionHeader.laidAt`); `standing` for a standing session's. Undefined where it names none. */
  laidAt?(session: string, standing: boolean): Promise<number | undefined>;
  /** A `delegate` call started a sub-agent: the call, its handle and its session, which a run that goes on with the turn makes it again from (`Team.goOn`). */
  delegated?(parent: ParentCall, started: { call: DelegateCall; id: string; session: string; conversation?: number }): void;
  /** A summary of such an agent's own older calls (§11), kept in its session's file as its run's compaction. */
  compacted?(agent: AgentRef, summary: string, facts: CompactFacts): void;
  /** The job this team's run is, when it is one: every agent the team makes carries it (`AgentRef.job`), so the host keeps their writes as the job's. */
  job?: string;
  /** How many agents of each definition the session has started, for their handles, so a handle names an agent of one turn alone. None: counted in this team. */
  numbers?: Map<string, number>;
  /** A sub-agent ended before its run did (at the reply, §13.4): its session closes now. */
  end?(agent: AgentRef): void;
  /** His run-end hooks for an agent the team made, at the moment its work would end (§5.4, §13.3): a block's reason, which it goes on with for one more call. None asks nothing. */
  atRunEnd?(agent: AgentRef, parent: ParentCall | undefined): Promise<string | undefined>;
  /** His hooks, asked before each compaction of an agent the team made; none asks none. */
  hooks?: Hooks;
  /** Each agent's window this run (series 1.2's plan, its section 7.2): every agent the team makes has one, over its brief; and a start may hand over a thing of its caller's by its name there. None: no agent has one. */
  windows?: Windows;
  /** Whether agents started in this run are eligible for deferred provider execution (detached background jobs and work owed with no open turn). Never set for foreground turns or talks. */
  deferred?(): boolean;
  /** Pauses the run's clock while an agent waits for a deferred provider answer. */
  pauseClock?(): () => void;
  /** The runner of an agent of the run the team did not make (the lead, a job's first agent), which a fork of it starts from; none: such an agent has no fork. */
  runnerOf?(agent: AgentRef): AgentRunner | undefined;
  /**
   * Where the agents a call starts run, on the run's seat (build 2, `src/durable/`): a sub-agent's or
   * an instance's, on a conversation the call owns; a fork's, on a fork of its caller's conversation
   * at the answer that made the call, which starts from its caller's work as the fork sees it; one
   * started apart from a call, on a conversation of its own.
   */
  loops: TeamLoops;
  /** How many tokens of a piece's answer its receipt holds (`tools.taskReceiptTokens`); undefined: the whole. */
  receiptTokens?(): number | undefined;
  /** How many tokens of a `delegate` or `agent_message` answer its receipt holds (`tools.answerReceiptTokens`); undefined: every answer whole. */
  answerReceiptTokens?(): number | undefined;
  /** The definition whose agent answers a question a tool is asked with (`tools.reader`); undefined: none, and a question is answered with why not. */
  reader?(): string | undefined;
  /** Reader thresholds, caps, and concurrency settings (`tools.readerMinTokens`, `tools.readerInTasks`, `tools.readerInlineTokens`, `tools.readerMaxCalls`, `tools.readersAtOnce`, `tools.readersPerStretch`). */
  readerSettings?(): ReaderSettings;
  /** Shared chat-scoped semaphore for concurrent reader sub-agents (`tools.readersAtOnce`). */
  readerPlaces?(size: number): PlaceLine;
  /** What the run knows that the model layer places the cache's marks by for an agent the team makes (plan 3.2 §5.1): whether the chat is in play. None: its requests take pi-ai's marks as placed. */
  cache?(): { inPlay?: boolean } | undefined;
  /** The chat's standing sessions (release 1.2.2): a call that reaches one says to it, and `say` and `listen` work through them. None: no call reaches a session, and `say` and `listen` find nobody. */
  standing?: StandingApi;
  /** The run's shared windows: `say` into one, `listen` to those its caller owns or writes, and one given by name (`window:<name>`). None: no window is found. Named apart from `windows`, each agent's own window. */
  sharedWindows?: SharedWindows;
  /** Opens a stretch's own window, restored from what its start kept (`Team.stretch`). None: a stretch's agent has its window as any agent the team makes has one (`windows`). */
  stretchWindows?: StretchWindows;
  standingLead?: { id: string; turn: NonNullable<Parameters<typeof runnerControls>[1]["turn"]> };
  /** The chat's line of places (`limits.chat.agentsAtOnce`): an agent the team starts takes a place there beside one of the team's own. None: the team's own alone. */
  chatPlaces?(): PlaceLine;
  /**
   * The count of agents started and the line of places the team shares with others (a run's own team
   * and each of its stretches' teams: `limits.turn.agents`, `limits.turn.agentsAtOnce`), and the
   * handles each session's stretches took in the run (`agent_drop` of a session drops each), which
   * `stretch` adds to, and the name each character a stretch plays is told by, by the host's id its
   * `plays` carries (`names`), which `stretch` adds to: what the stretch starts that plays the same is
   * told the same name, and the host is asked by the id. None: the team counts and lines up its own.
   */
  shared?: { started: { n: number }; places: PlaceLine; handles?: Map<SessionKey, string[]>; names?: Map<string, string>; playsUsers?: Map<string, boolean>; stretches?: Map<string, { key: SessionKey; stretch?: string; woke?: StretchInput["woke"]; loops?: TeamLoops }> };
  /** The standing session whose stretch the team's run works for (a stretch's team): its helpers' calls are that session's, so its own pieces of its own definition stay instances. None for a run's own team. */
  key?: SessionKey;
  /** The run's cause (`StandingApi.cause`): the words its agents say carry it, and a lead's or a job's first agent's `listen` waits on what it woke. None: they carry none. */
  cause?(): CauseHandle | undefined;
  /** For an agent the team did not start (a job's first agent, a stretch's agent): gives back the place its run holds for it in the chat's line, and gives what takes it again, in line. None, or undefined: it holds none, and waits as it is. */
  away?(agent: AgentRef): (() => Promise<void>) | undefined;
  /** Begins work owed on a standing session when an agent calls `say` with `for: "owed"` (`4.45 (c)`). */
  oweFor?: JobsWork["oweFor"];
  /** Full tool registry for checking whole-file record rights (`4.01-definitions.md`, section 8.2). */
  registry?: RightRegistry;
  /** Records runs that fell back to general keys for `DefinitionsApi.generalRuns`. */
  recordGeneralRun?: RecordGeneralRun;
}

interface Member {
  ref: AgentRef;
  runner: AgentRunner;
  /** How deep it stands: the lead's own at 1. */
  level: number;
  /** The call its latest work hangs under. */
  parent: ParentCall;
  /** Hears how each stretch of its work that a message set going ended, and the call it hung under. */
  ended?(outcome: AgentOutcome, parent: ParentCall): void;
  /** For the turn's writer: what goes before a message's own text when one continues it (what was changed in the reply's draft since it last saw it); empty where nothing does. */
  before?(): string;
  /** Its definition's count of messages after its first answer (`limits.messages`); absent, none. */
  most?: number;
  /** The messages it was sent after its first answer. */
  messages: number;
  /** A message to it waits for a place: another is answered as one to an agent at work. */
  waiting: boolean;
  /** A sponsored placement is taking custody of this idle runner. */
  replacing?: boolean;
  retired?: boolean;
  /** The agent that started it asked to keep it past the turn's reply (`keep`). */
  kept: boolean;
  /** It ends once the stretch of work under way does: the reply went out while it worked. */
  ending: boolean;
  /** It ended: its session is closed, and a message to it is answered with the `ended` line. */
  over: boolean;
  /** The task its brief gave it, told to the host each time its items are asked (C-T13). */
  task: string;
  /** The purpose it was started for, or the one a message to it named since: told to the host with its task, and named by each stretch's start record. */
  for?: string;
  /** Its definition's names it was handed (its list for its purpose), asked again when a message continues it, each with its text as last given. */
  again: Map<string, string | undefined>;
  /** Each text it was handed by name, by the name it was found under (each slice `at-hand:prompt:kind(<kind>)` gave by its own), as last given: what a message that continues it compares with. None: `again` is. */
  texts?: Map<string, string>;
  /** Its model's limits: what each start of its work is weighed against (`#tooLarge`). Absent for one the team was handed made (the turn's writer), whose starts its maker weighs. */
  limits?: ModelLimits;
  /** It holds `window` and has a window: what it is given at hand on a continuation is its line, a thing of its window. */
  holds?: boolean;
  /** Its gate and the ratio it is counted at: what it is given again is laid through its door and measured at its ratio, as at its start. */
  door?: { gate: ToolGate; ratio(): number };
  /** Each item it was handed by name, as found, and each given again since: what its requests' parts tell apart in them. */
  found: NamedText[];
  /** Its own session with its model, let go when it ends; none for one the team did not make. */
  session?: string;
  /** What frees the place among the agents at once its work under way holds; none while it holds none. */
  free?: () => void;
  /** How many of its calls are waiting for agents it started: while any is, its place is another's. */
  away: number;
  /** It gave its place back to wait, and takes one again as its last wait ends. */
  owed: boolean;
  /** On a seat, a kept agent's hold (`TeamLoops.kept`): ended with the member. */
  anchor?: KeptLoop;
  /** On a seat, what its caller told it while it waited for a place to work: told as its work begins. */
  told?: string[];
  /** Mutable gate hook wired into the member's runner (`beforeTurn`), acquiring turn/chat places on demand. */
  placeHolder?: { gate?: () => { until: Promise<void> } | undefined };
  /** Pending place acquisition promise while waiting at `beforeTurn`. */
  placing?: Promise<void>;
  /** Caller context and tool name for tracing `{ kind: "waiting", for: "agent" }` at the child's gate. */
  waitCtx?: Pick<ToolCtx, "agent" | "callId" | "signal">;
  waitTool?: string;
  /** Aborted when the active stretch stops or ends, cancelling any in-flight place wait at the child's gate. */
  stretchStop?: AbortController;
  /** The conversation id of this member on its seat, where it has one. */
  conversation?: ConversationId;
  /** Cache session id (for forks, the caller's session id). */
  cacheSession?: string;
  /** Whether a reader was made in single-shot tool-less inline mode (`tools.readerInlineTokens`). */
  singleShot?: true;
  /** Optional piece name given by `task` (for `listen` matching). */
  name?: string;
  /** Started with `wait: false` (may outlast its starting piece on a standing session). */
  async?: boolean;
}

/** One awaited helper recorded in a parked tool task's durable checkpoint. */
interface ParkedHelperEntry {
  key: string;
  requestId: string;
  conversation: number;
  agent: AgentRef;
  session: string;
  cacheSession?: string;
  level: number;
  kept: boolean;
  task: string;
  for?: string;
  operation: "sub" | "task" | "reader";
  fork?: boolean;
  reports: string[];
  notice?: string;
  sources?: number;
  allowedPaths?: string[];
  singleShot?: true;
  pieceIndex?: number;
  continued?: boolean;
}

/** One piece of a parked `task` call recorded in its durable checkpoint. */
interface ParkedTaskPiece {
  agent: string;
  name?: string;
  /** Index into `checkpoint.helpers` if started as a parked helper. */
  helper?: number;
  /** Refusal reason if not started. */
  why?: string;
  /** Standing session answer collected before parking. */
  session?: { handle: string; text: string; reports?: string[]; marks?: string[] };
}

/** Durable checkpoint kept on a parked `delegate`, `task`, `reader`, or `agent_message` tool task. */
interface ParkedCallCheckpoint {
  rphHelper: 1;
  kind: "delegate" | "task" | "reader" | "message";
  tool: string;
  callId: string;
  parent: ParentCall;
  caller: AgentRef;
  helpers: ParkedHelperEntry[];
  folder?: string;
  alone?: boolean;
  pieces?: ParkedTaskPiece[];
}

/** Persisted summary of a started sub-agent member on its caller's conversation (`rph.members`). */
interface StoredMember {
  child?: ChildPin;
  parent?: ParentCall;
  ref: AgentRef;
  conversation: number;
  session: string;
  cacheSession?: string;
  level: number;
  kept: boolean;
  over: boolean;
  task: string;
  for?: string;
  most?: number;
  messages: number;
  operation: "sub" | "task" | "reader";
  fork?: boolean;
  name?: string;
}

function isParkedCheckpoint(value: unknown): value is ParkedCallCheckpoint {
  return typeof value === "object" && value !== null && !Array.isArray(value) && (value as { rphHelper?: unknown }).rphHelper === 1 && Array.isArray((value as { helpers?: unknown }).helpers);
}

/**
 * A sub-agent made and ready to start, its brief its runner's fixed context: itself, what it was
 * given by name, what nobody could give, the lines its caller's answer ends with (what nobody could
 * give, a purpose its definition does not have), and its model's room.
 */
interface Made {
  ref: AgentRef;
  runner: AgentRunner;
  given: string[];
  missing: string[];
  reports: string[];
  /** Each item it was handed by name, with its size and who chose it, which its start record names. */
  sent: SentItem[];
  /** Each item it was handed by name, as found: a list its requests' parts keep reading, which grows with what it is given again. */
  found: NamedText[];
  /** Its definition's count of messages after its first answer. */
  most?: number;
  limits: ModelLimits;
  again: Map<string, string | undefined>;
  /** Each text it was handed, by the name it was found under, and whether it holds a window for what is given at hand (`Member.texts`, `Member.holds`). */
  texts?: Map<string, string>;
  holds?: boolean;
  /** Its gate and the ratio it is counted at (`Member.door`). */
  door?: { gate: ToolGate; ratio(): number };
  session: string;
  /** The characters to a token what it was handed was laid at, where that laying held a size (an item at hand, one past the door): what its session's opening names (`SessionHeader.laidAt`). */
  laidAt?: number;
  /** The model it runs on, which its kept work is read back for (a job that goes on). */
  model: AgentModel["model"];
  /** What its first work starts from, where it is not its brief alone: a fork's, its caller's work and its brief. */
  start?: WorkInput;
  /** On a seat, a kept agent's hold. */
  anchor?: KeptLoop;
  /** Mutable place-gate holder wired into the runner's `beforeTurn`. */
  placeHolder?: { gate?: () => { until: Promise<void> } | undefined };
  /** Cache session id (for forks, the caller's session id). */
  cacheSession?: string;
  /** Whether a reader was made in single-shot tool-less inline mode (`tools.readerInlineTokens`). */
  singleShot?: true;
  /** A stretch's: what it is handed, which its input lays before its inbox's words (`MadeStretch.handed`), and each item in it by name with its text's hash. */
  handed?: { text: string; items: HandedItems };
  /** A stretch's: its input as its first message, what it is handed and any doored inbox attachments in it things of its window (`MadeStretch.input`), plus any `scene_closed` notices shown. */
  input?: (text: string, inbox?: readonly InboxEntry[], hand?: readonly HandNotice[]) => Promise<{ message: Message; shownClosedScenes?: string[] }>;
  /** At-close net compaction (`sizes.compactAtCloseTokens`), run after the stretch finishes (`4.51 (e)`). */
  compactAtClose?: () => Promise<void>;
  /** Durable `rph.helper` reporter task id for `wait: false` helpers. */
  reporterTaskId?: TaskId;
  /** Exact file path(s) a `reader` run is confined to. */
  allowedPaths?: string[];
}

/** Factory passed via `Origin.async` so `#make` / `#fork` create an async helper conversation owned by `rph.helper`. */
interface AsyncHelperSpec {
  slot: number;
  buildInput(info: { ref: AgentRef; helperSession: string; cacheSession?: string; fork?: boolean; reports: readonly string[] }): HelperReporterInput;
}

/** Who an agent is made for: the agent whose call starts it, and the call its work hangs under; neither for a job the user started. */
type Launch = Pick<AssignmentChild, "parent" | "task" | "slot">;

interface Origin {
  launch?: Launch;
  agent?: string;
  parent?: ParentCall;
  /** Its own session with its model, where it has one already (a job's, which goes on in it). */
  session?: string;
  /** Its handle, where it is made again under the one it had (a sub-agent a stop cut off, `Team.goOn`). */
  id?: string;
  /** What its calls are for: a sub-agent's work, a piece of a task, a job's, a reader's answer, or the lead of a talk's run; and the purpose it was started for, where one is known (the start's `for`; for a job that names none, its kind: the definition it runs as). */
  operation: "sub" | "task" | "job" | "reader" | "lead" | "stretch";
  purpose?: string;
  /** Set where the agent whose call starts it plays a character: what that agent may hand on by name (`AttachDeps.hands`). */
  hands?: Hands;
  /** The agent the user talks with (`Team.talker`): no brief, so no frame; what its definition gives it is its fixed context, and the user's messages its work. */
  talk?: true;
  /** The loop its work runs on, where it is given one (a job's first agent on its seat, a talk's on its thread's); else a seat's child, or none. */
  loop?: WorkMaker;
  /** Where a run that goes on with an earlier one at the owner's press puts it (`JobResumeOptions`): another connection, model or effort than its definition gives. */
  on?: { connection?: string; model?: string; effort?: Effort };
  /** Told the opening block it is made with, once made: a talk's agent's, which its thread compares with the one of its next message. */
  opening?(block: OpeningBlock): void;
  /** Slot index for idempotent child conversation creation (`seat.child(slot)`). */
  slot?: number;
  /** Async (`wait: false`) helper reporter spec: creates a conversation owned by `rph.helper` instead of the ephemeral tool task. */
  async?: AsyncHelperSpec;
  /** Replace the conversation's existing baseline `SystemEntry` (a talk whose opening block was made afresh between messages). */
  replaceBaseline?(block: OpeningBlock): boolean;
  /**
   * A standing session's stretch (`Team.stretch`): its key, the name of whom it plays (its body's `{{plays}}`), whether it is the session's first, what it goes on from, and its window as its start kept it. No brief, so no frame.
   * A writer's stretch is laid the prompt as sent before its work (`fixed`) and streams where `channel` says.
   */
  standing?: { key: SessionKey; name?: string; playsUser?: true; asJob?: true; first: boolean; since?: string; sinceAt?: number; window: StretchInput["window"]; held?: HandedItems; rules?: StretchInput["rules"]; fixed?: StretchInput["fixed"]; channel?: StretchInput["channel"]; warmBetween?: StretchInput["warmBetween"]; inboxPart?: StretchInput["inboxPart"]; onExternalSaid?: StretchInput["onExternalSaid"]; weighty?: true; wakingWindow?: string; closedScenes?: string[]; reply?: { part: string; beats?: string[] } };
  /** Who began this agent, for `GeneralRunView.startedBy`. */
  startedBy?: AgentRef | "user" | "host";
}

/** A start as the team makes it: a `delegate` call, or a piece of a `task` call with what every piece is told and the notes file they share, or a reader's, with the texts it is handed as they are. */
interface Start extends DelegateCall {
  shared?: string;
  notes?: string;
  /** Texts handed over as they are, each under its name, after what is handed by name: what a tool read for a reader. */
  sources?: readonly NamedText[];
  /** Underlying file path(s) a `reader` was spawned from (e.g. `file_read`'s target path). */
  sourcePaths?: readonly string[];
}

/** The first agent of a run of its own, made and ready to start (`Team.first`), its brief its runner's fixed context. */
export interface FirstAgent {
  ref: AgentRef;
  runner: AgentRunner;
  /** What it was given by name, and what of it nobody could give. */
  given: string[];
  missing: string[];
  /** Each item it was handed by name, with its size and who chose it, which its start record names. */
  sent: SentItem[];
  /** The model it runs on. */
  model: AgentModel["model"];
  /** Its model's limits: what a start of it that goes on from earlier work is weighed against as its first request is about to go (`room`). */
  limits: ModelLimits;
  /** A talk's agent's first message after the user's, where what its opening block is made from changed since the thread's last message (`guidance_changed`). */
  told?: Message;
}

/**
 * What a talk's agent was made with at the thread's last message (`last`; none at its first, or in a
 * thread kept before RPH kept it), and where the one it is made with now is told (`made`), for its
 * thread to keep for the next.
 */
export interface TalkOpened {
  last?: OpeningMark;
  made(now: OpeningMark): void;
}

/** What the team reads once a turn, the first time it is asked to do anything. */
interface Loaded {
  brief: TemplatePart | undefined;
  jobBrief: TemplatePart | undefined;
  question: TemplatePart | undefined;
  lines: LinesPart | undefined;
  words: Words;
  given: TemplatePart | undefined;
}

/** What a start hands over by name (`Team.#wanted`). */
interface Handed {
  /** Every name, in the order handed: its definition's, the call's, then the files pinned for it. */
  list: Wanted[];
  /** Its definition's names it hands: its list for the purpose, less those the call leaves out. */
  named: string[];
  /** Its definition's names the call leaves out. */
  left: string[];
  /** The call named a purpose its definition does not have, so its `given:` stands in. */
  unknown: boolean;
}

/** The moment a start's items are asked for: the task its brief gives, and the purpose it names. */
function momentOf(call: DelegateCall): AttachMoment {
  return { task: call.brief, ...(call.for !== undefined ? { purpose: call.for } : {}) };
}

/** Its definition's lane and tier on an agent's ref, each absent where its header gives none or `none`. */
export function laneOf(definition: AgentDefinition | undefined): Pick<AgentRef, "agentLane" | "tier"> {
  const lane = definition?.lane;
  const tier = definition?.tier;
  return { ...(lane !== undefined && lane !== "none" ? { agentLane: lane } : {}), ...(tier !== undefined && tier !== "none" ? { tier } : {}) };
}

/** A `say` target as written: a session (`@<key>`, `@<definition>:<words>`), or a shared window's name. */
type Target = { session: { definition: string; words?: string; written: string } } | { window: string };

function targetOf(to: string): Target {
  if (!to.startsWith("@")) return { window: to };
  const body = to.slice(1).trim();
  const colon = body.indexOf(":");
  return colon < 0 ? { session: { definition: body, written: body } } : { session: { definition: body.slice(0, colon).trim(), words: body.slice(colon + 1).trim(), written: body } };
}

/** A session as an agent is shown it, and as it speaks to it: `@<key>`. */
function addressOf(key: SessionKey): string {
  return `@${key}`;
}

/** Normalizes a relative file path (resolving `.` and `..` and stripping leading `/`) for agent-folder containment checks. */
function plainFilePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** Who said words, as the lines name them: a session's or a lead's address, a helper's handle, or the owner. */
function speakerFields(from: Speaker): Fields {
  if ("owner" in from) return { owner: true };
  return "key" in from ? { from: addressOf(from.key) } : { from: from.helper.id };
}

/** What a member is given as a message continues it (`Team.#again`): laid out, each item with its size and who chose it, and the lines its caller's answer ends with. */
interface Again {
  text: string;
  sent: SentItem[];
  reports: string[];
  /** What of it is given at hand: each a thing of the member's window in the message that continues it, its line there. */
  atHand?: HandedText[];
}

/** A stretch of a member's work under way: the turn forgets it when it ends, and the call's stop is let go then. Its place is the member's (`Member.free`). */
interface Begun {
  work: Work;
  untrack: () => void;
  stop: () => void;
}

function template(part: PromptPart | undefined): TemplatePart | undefined {
  return part?.format === "template" ? part : undefined;
}

/** What every text about an agent is filled from, its body among them: the contract's `BodyFields`, its handle, its definition, and the character it plays. */
export function fieldsOf(ref: AgentRef): Fields {
  const fields: BodyFields = { agent: ref.id, definition: ref.definition, ...(ref.plays !== undefined ? { plays: ref.plays } : {}) };
  return { ...fields };
}

/** An item's text as a record keeps it to know it again: its sha-256, in hex. */
function textHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** The items a stretch's window kept that its work holds (carried, let go or at hand, not gone), each by the thing it is with its text's hash. */
function heldBy(kept: KeptWindow | undefined): HandedItems {
  const held: HandedItems = {};
  for (const thing of kept?.things ?? []) if (thing.hash !== undefined && thing.state !== "gone") held[thing.name] = thing.hash;
  return held;
}

/**
 * A text found for a name as its window takes it: given at hand where it was so found, said to have
 * changed where a stretch is handed it again because its text changed; a stretch's with its hash.
 */
function handedText(block: GivenBlock, stretch: { hash: string; changed: boolean } | undefined, changed = stretch?.changed === true): HandedText {
  return {
    name: block.name,
    text: block.text,
    ...(block.thing !== undefined ? { thing: block.thing } : {}),
    ...(block.title !== undefined ? { title: block.title } : {}),
    ...(block.slice !== undefined ? { slice: block.slice } : {}),
    ...(block.atHand === true ? { atHand: changed ? { changed: true as const } : {} } : {}),
    ...(stretch !== undefined ? { hash: stretch.hash } : {}),
    ...(block.adds === true ? { adds: true as const } : {}),
  };
}

/**
 * What an agent is handed by name, past the door for every tool (release 3.2.2's means, section
 * 2.1), as its line and its outline (`ToolGate.attached`), its whole kept where it may read it: at
 * hand, where it holds a window (`holds`), so that it comes back whole by its name; else in its
 * place. One given at hand is a line already; one within the door goes whole.
 */
async function doored(gate: ToolGate, items: readonly HandedText[], holds: boolean, laidAt?: number): Promise<HandedText[]> {
  return Promise.all(
    items.map(async (item) => {
      if (item.atHand !== undefined) return item;
      const line = await gate.attached?.(item.thing ?? `given:${marksOff(item.name)}`, item.text, holds, laidAt);
      if (line === undefined) return item;
      return holds ? { ...item, atHand: {}, line } : { ...item, text: line };
    }),
  );
}

/** What a sub-agent stopped short had done by then, for its line: its model calls, its tool calls that finished, and what it last wrote, where it wrote anything. */
function workedFields(outcome: AgentOutcome): Fields {
  const wrote = outcome.worked?.wrote.trim() ?? "";
  return { calls: outcome.usage.calls, tools: outcome.worked?.tools ?? 0, ...(wrote !== "" ? { wrote } : {}) };
}

/** An answer of one text, or of none when it is empty. */
function said(text: string, extra: Omit<LoopToolResult, "content"> = {}): LoopToolResult {
  return { content: text === "" ? [] : [{ type: "text", text }], ...extra };
}

/**
 * A question as `ask_author` gave it, in the fields the question's part names: the question, and
 * what was looked for before asking as `searched`, under the name the tool's argument has (the brief
 * is the part's `task`).
 */
function questionFields(question: JsonValue | undefined): { question: string; searched: string } {
  const given = typeof question === "object" && question !== null && !Array.isArray(question) ? question : {};
  const text = given["question"];
  const searched = given["searched"];
  return { question: typeof text === "string" ? text : "", searched: typeof searched === "string" ? searched : "" };
}

/** A standing session a call reaches (`StandingApi.route`): its key, and whom it plays, where it plays one. */
type Reached = Extract<Resolved, { key: SessionKey }>;

/** Words as an agent says them: the text, what goes with it by name, whether the call waits, whether they wake a session that is idle and go before one at work, and the purpose its stretch is given for and the names it leaves out. */
interface Spoken {
  address?: string;
  text: string;
  attach: readonly string[];
  hear?: readonly string[];
  wait: boolean;
  wake: boolean;
  urgent: boolean;
  askWindow?: string;
  onBehalfOf?: SessionKey;
  purpose?: string;
  leave?: string[];
}

/** A piece of a `task` call as it came out: its profile, and why it was not started, or the agent made for it, how its work ended and how it came back; or the session it was said to, and its start, and how that session answered. */
interface Piece {
  piece: TaskPiece;
  agent: string;
  /** Original asked definition when redirected by the played-person invariant (`4.46 (d)`). */
  askedAgent?: string;
  /** Optional `started_as_own` notice when redirected by the played-person invariant. */
  notice?: string;
  made?: Made;
  handle?: string;
  why?: string;
  outcome?: AgentOutcome;
  result?: LoopToolResult;
  session?: { to: Reached; start: Start };
  /** True when the piece was a standing session restored from a parked checkpoint. */
  sessionHandle?: string;
}

/** The fields a brief's frame lays out beside the task: what every piece is told, the notes file the pieces share, and what to send back. */
function briefFields(start: Start): Fields {
  return { ...(start.shared !== undefined ? { shared: start.shared } : {}), ...(start.notes !== undefined ? { notes: start.notes } : {}), ...(start.returns !== undefined ? { returns: start.returns } : {}) };
}

/** Prepends `notice` to a tool result's text content when non-empty. */
function withNotice(result: LoopToolResult, notice: string | undefined): LoopToolResult {
  if (notice === undefined || notice === "") return result;
  const body = resultText(result);
  return { ...result, content: [{ type: "text", text: joined([notice, body]) }] };
}

/** An answer's text, as the model is shown it. */
function resultText(result: LoopToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** A call id as a file's name: an answer kept whole is `cache/answers/<this>.md` in the turn's folder of the run. */
export function fileName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, "_");
}

/** As much of `text` as `room` characters hold, from its start: whole lines, and where its first line alone is longer, that line up to the last space that fits. */
function receiptOf(text: string, room: number): string {
  if (text.length <= room) return text;
  const [first = "", ...rest] = text.split("\n");
  if (first.length > room) {
    const space = first.lastIndexOf(" ", Math.floor(room));
    return first.slice(0, space > 0 ? space : Math.max(1, Math.floor(room))).trimEnd();
  }
  let shown = first;
  for (const line of rest) {
    if (shown.length + 1 + line.length > room) break;
    shown += `\n${line}`;
  }
  return shown.trimEnd();
}

/** The tool that reads a file, and the family of the file tools, which a definition's `out_of_reach:` may keep from a search. */
const FILE_READ = "file_read";
const FILES_FAMILY = "files";

/** A call of the answer a fork starts from, answered with `text`. */
function answeredCall(id: string, tool: string, text: string, at: number): Message {
  const result: ToolResultMessage = { role: "toolResult", toolCallId: id, toolName: tool, content: [{ type: "text", text }], isError: false, timestamp: at };
  return result;
}

export class Team implements TeamWork {
  readonly #d: TeamDeps;
  /** Every sub-agent started this turn, by its handle. */
  readonly #members = new Map<string, Member>();
  /** The definition of every agent this team made, by its handle: a job's first agent among them, and those whose work has ended. */
  readonly #definitions = new Map<string, string>();
  /** The run each agent it made from a start was made for, by its handle. */
  readonly #runs = new Map<string, RunAs>();
  /** How many of each definition were started, for their handles: the session's count where the turn gives it. */
  readonly #numbers: Map<string, number>;
  /** How many agents the run has started: the count the team shares (`TeamDeps.shared`), or its own. */
  readonly #count: { n: number };
  /** The stretches' agents the team made (`stretch`), by handle: the session each is, who woke it, and its seat's loops. */
  readonly #stretches: Map<string, { key: SessionKey; stretch?: string; woke?: StretchInput["woke"]; loops?: TeamLoops }>;
  /** Cached `NamesPort.played(...).user === true` answers by character id or written name, seeded from standing stretches. */
  readonly #playsUsers: Map<string, boolean>;
  /** The sessions each agent said words to this run, by its handle: whose writes its `agent_drop` may drop. */
  readonly #spoken = new Map<string, Set<SessionKey>>();
  /** The session each `say` call's words found, by its agent and call, until the say takes it (`#resolve`). */
  readonly #resolved = new Map<string, Promise<Resolved>>();
  /** What the team reads, as each definition words it (the general files under ""): read the first time it is asked. */
  readonly #loaded = new Map<string, Promise<Loaded>>();
  /** Where a sub-agent's work waits for a place past the sub-agents at once, made at its first use. */
  #line: PlaceLine | undefined;
  /** Fallback per-team semaphore for concurrent readers (`tools.readersAtOnce`) when no chat-level line is provided. */
  #readerLine: PlaceLine | undefined;
  /** Unkept disposable `task` piece handles (`operation === "task"` and `keep !== true`) for `tools.readerInTasks: false`. */
  readonly #unkeptTasks = new Set<string>();
  /** Number of reader sub-agents spawned by each caller stretch (`${run}:${agent.id}`) for `tools.readersPerStretch`. */
  readonly #readersSpawned = new Map<string, number>();
  /** Its members' stretches of work still going: the turn's end waits for them all. */
  readonly #going = new Set<Promise<unknown>>();
  /** Standing-session `wait: false` helpers that may outlast their starting piece: `over()` does not wait for them; `asyncOver()` does (for `ownerRun.end`). */
  readonly #asyncGoing = new Set<Promise<unknown>>();
  /** In-process helper outcomes keyed by submission `requestId`, awaited on wake so `agent_end` and budget settle first. */
  readonly #outcomes = new Map<string, Promise<AgentOutcome>>();
  /** Yielded places of callers while their parked tool tasks sleep on `SubmissionSettled`, keyed by `taskId`. */
  readonly #awayHolds = new Map<number, { back: () => Promise<void>; drop: () => void }>();
  readonly #questions = new Map<TaskId, PlayerCheckpoint>();
  readonly #parkedListens = new Map<number, () => void>();

  constructor(deps: TeamDeps) {
    this.#d = deps;
    this.#numbers = deps.numbers ?? new Map();
    this.#count = deps.shared?.started ?? { n: 0 };
    this.#stretches = deps.shared?.stretches ?? new Map();
    this.#playsUsers = deps.shared?.playsUsers ?? new Map();
  }

  /** The seat loops for `agentId` (a stretch's own `input.loops` where one was given, walking up through members, else the team's own). */
  #loopsOf(agentId?: string): TeamLoops {
    let cur = agentId;
    for (let hop = 0; hop < 16 && cur !== undefined; hop += 1) {
      const stretch = this.#stretches.get(cur);
      if (stretch?.loops !== undefined) return stretch.loops;
      cur = this.#members.get(cur)?.parent.agent;
    }
    return this.#d.loops;
  }

  get #started(): number {
    return this.#count.n;
  }

  set #started(n: number) {
    this.#count.n = n;
  }

  /**
   * What `agent` may hand on by name in a call of its own, where it plays a character (§9.4): only
   * what it holds or could read itself, by the tools its definition gives it (`AttachDeps.hands`).
   * None for an agent that plays nobody, which hands on whatever it names.
   */
  async #hands(agent: AgentRef): Promise<Hands | undefined> {
    if (agent.plays === undefined) return undefined;
    const tools = new Set((await this.#d.guidance.definition(agent.definition, this.runOf(agent.id)))?.tools ?? []);
    return { plays: agent.plays, holds: (tool) => tools.has(tool) };
  }

  /** Whether `plays` names the user's own character (`NamesPort.played` returning `user: true`). */
  async #playsUser(definition: string, plays: string | undefined): Promise<boolean> {
    if (plays === undefined) return false;
    const known = this.#playsUsers.get(plays);
    if (known !== undefined) return known;
    const scope = this.#chat();
    const played = this.#d.env.names?.played;
    if (scope === undefined || played === undefined) return false;
    const resolved = await played(scope, plays, definition);
    const isUser = resolved?.user === true;
    this.#playsUsers.set(plays, isUser);
    if (resolved?.id !== undefined) this.#playsUsers.set(resolved.id, isUser);
    return isUser;
  }

  /**
   * Hard code invariant (`4.46 (d)`): a session or agent that plays a person starts ONLY instances
   * of its own definition, playing that same person and holding only that person's reads. Asking to
   * play a *different* person is still refused (`plays_held`); asking for a different definition
   * redirects to the caller's own definition and records `redirected` so the answer includes
   * `started_as_own`.
   */
  #personOwn(
    ctx: ToolCtx,
    askedAgent: string,
    askedPlays: string | undefined,
    words: Words,
  ): { agent: string; plays: string | undefined; redirected?: string; ownPlays?: string } | { refused: string } {
    if (ctx.agent.plays === undefined) return { agent: askedAgent, plays: askedPlays };
    const ownPlays = this.#fields(ctx.agent)["plays"];
    if (askedPlays !== undefined && askedPlays !== ctx.agent.plays && askedPlays !== ownPlays) {
      return { refused: words("plays_held", { agent: askedAgent, plays: ownPlays, asked: askedPlays }) ?? "" };
    }
    const redirected = askedAgent !== ctx.agent.definition ? askedAgent : undefined;
    return {
      agent: ctx.agent.definition,
      plays: ctx.agent.plays,
      ...(redirected !== undefined ? { redirected, ownPlays: String(ownPlays ?? ctx.agent.plays) } : {}),
    };
  }

  /** Builds the `AsyncHelperSpec` that creates a conversation-owned `rph.helper` reporter task for a `wait: false` helper. */
  #asyncSpec(
    ctx: ToolCtx,
    pi: NonNullable<LoopToolCtx["pi"]>,
    parent: ParentCall,
    tool: "delegate" | "task",
    operation: "sub" | "task",
    level: number,
    call: { brief: string; keep?: boolean; for?: string },
    loaded: Loaded,
    slot: number,
    pieceName?: string,
  ): AsyncHelperSpec {
    const d = this.#d;
    const wakeStarter = this.#stretches.has(ctx.agent.id);
    const callerKey = ctx.agent.key ?? ctx.agent.id;
    const signalKey = "helper:0";
    const requestId = `async:${pi.api.taskId}:${ctx.callId}:${slot}`;
    const failedTemplate = loaded.lines?.lines.get("helper_failed")?.text ?? "";
    const questionTemplate = loaded.question?.template.text;
    return {
      slot,
      buildInput: ({ ref, helperSession, cacheSession, fork, reports }): HelperReporterInput => ({
        callerConversation: pi.api.conversationId,
        callerKey,
        caller: ctx.agent,
        turn: d.trace.scope.turn ?? "",
        session: d.trace.scope.session,
        ...(d.cause?.()?.ids !== undefined ? { cause: d.cause()!.ids } : {}),
        callId: ctx.callId,
        tool,
        parent,
        agent: ref,
        ...(pieceName !== undefined ? { name: pieceName } : {}),
        helperSession,
        ...(cacheSession !== undefined ? { cacheSession } : {}),
        level,
        kept: call.keep === true,
        task: call.brief,
        ...(call.for !== undefined ? { for: call.for } : {}),
        operation,
        ...(fork === true ? { fork: true } : {}),
        signalKey,
        requestId,
        answerLine: loaded.words("helper_answer", { agent: ref.id, ...(pieceName !== undefined ? { name: pieceName } : {}) }) ?? "",
        failedTemplate,
        ...(questionTemplate !== undefined ? { questionTemplate } : {}),
        wakeStarter,
        ...(reports.length > 0 ? { reports: [...reports] } : {}),
      }),
    };
  }

  async delegate(asked: DelegateCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && isParkedCheckpoint(pi.api.checkpoint)) return this.#wakeParked(pi.api.checkpoint, ctx, pi);
    if (pi !== undefined && isParkedSayCheckpoint(pi.api.checkpoint)) return this.#wakeParkedSay(pi.api.checkpoint, ctx, pi);
    const d = this.#d;
    // A definition named by a name that moved is the new one.
    const movedCall: DelegateCall = { ...asked, agent: (await d.guidance.moved()).definition(stripAt(asked.agent)) };
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const rs = d.readerSettings?.() ?? DEFAULT_READER_SETTINGS;
    if (rs.inTasks === false && this.#unkeptTasks.has(ctx.agent.id)) {
      return answer(words("not_allowed", { agent: movedCall.agent, starts: [] }), true);
    }
    const person = this.#personOwn(ctx, movedCall.agent, movedCall.plays, words);
    if ("refused" in person) return answer(person.refused, true);
    const call: DelegateCall = { ...movedCall, agent: person.agent, ...(person.plays !== undefined ? { plays: person.plays } : {}) };
    const noticeFor = (handle: string): string | undefined =>
      person.redirected !== undefined ? words("started_as_own", { plays: person.ownPlays, agent: handle, asked: person.redirected }) : undefined;
    // A definition's `start` (a whole file's `starts:`) names the profiles its agent may start; a whole file without the line, any.
    const own = await d.guidance.definition(ctx.agent.definition, this.runOf(ctx.agent.id));
    const perm = own === undefined ? { allowed: true } : startPermission(own, call.agent);
    if (!perm.allowed) {
      const starts = own === undefined ? [] : permittedNames(own, "start");
      return answer(
        words(
          "not_allowed",
          perm.closed !== undefined ? { agent: call.agent, closed: true, file: perm.closed.path, level: perm.closed.level } : { agent: call.agent, starts, ...(starts.length > 0 ? { listed: true } : {}) },
        ),
        true,
      );
    }
    // A definition that stands is reached as its session: the call says the brief to it, and waits for its answer unless `wait: false`.
    const session = await this.#reach(call.agent, call.plays, ctx.agent);
    if (session && "nobody" in session) return answer(words("said_off", { to: addressOf(`${call.agent}:${call.plays}`), no_session: true }), true);
    if (session !== undefined) return this.#toSession(session, call, ctx, loaded, call.wait !== false, true, "delegate", call.wait !== false);
    const level = (this.#members.get(ctx.agent.id)?.level ?? 0) + 1;
    const { depth, agents } = d.settings();
    const per = d.job !== undefined ? "job" : "turn";
    if (level > depth) return this.#limited(ctx, { limit: "depth", per, max: depth, value: level }, words("depth", { agent: call.agent, max: depth, value: level }));
    if (agents !== undefined && this.#started >= agents) return this.#limited(ctx, { limit: "agents", per, max: agents, value: this.#started }, words("agents", { agent: call.agent, max: agents, value: this.#started }));
    // Its place is taken before anything is awaited, so the calls of one step cannot pass the limit
    // together; a call that starts nobody gives it back.
    this.#started += 1;
    let made: Made | LoopToolResult;
    const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
    const loops = this.#loopsOf(ctx.agent.id);
    const isAsync = call.wait === false && pi !== undefined && loops.asyncChild !== undefined;
    const asyncSpec = isAsync ? this.#asyncSpec(ctx, pi, parent, "delegate", "sub", level, call, loaded, 0) : undefined;
    try {
      const hands = await this.#hands(ctx.agent);
      made = await this.#make(call, { agent: ctx.agent.id, parent, startedBy: ctx.agent, operation: "sub", launch: pi && { parent: pi.api.conversationId, task: pi.api.taskId, slot: 0 }, ...(call.for !== undefined ? { purpose: call.for } : {}), ...(hands !== undefined ? { hands } : {}), ...(asyncSpec !== undefined ? { async: asyncSpec } : pi !== undefined ? { slot: 0 } : {}) }, loaded, ctx.signal);
    } catch (error) {
      this.#started -= 1;
      throw error;
    }
    if (!("runner" in made)) {
      this.#started -= 1;
      return made;
    }
    const notice = noticeFor(made.ref.id);
    const conversation = made.runner.conversation;
    if (isAsync && pi !== undefined && conversation !== undefined && made.reporterTaskId !== undefined) {
      if (ctx.signal.aborted) {
        this.#started -= 1;
        await loops.abortHelpers?.({ conversation: pi.api.conversationId, taskId: made.reporterTaskId });
        return said("");
      }
      const member = this.#member(made, level, parent, call.brief, call.keep === true, call.for);
      member.async = true;
      this.#d.delegated?.(parent, { call, id: made.ref.id, session: made.session, ...(made.runner.conversation !== undefined ? { conversation: made.runner.conversation as number } : {}) });
      await this.#saveMember(pi.api.conversationId, member, "sub", false);
      this.#working(1);
      const requestId = `async:${pi.api.taskId}:${ctx.callId}:0`;
      const wakeStarter = this.#stretches.has(ctx.agent.id);
      const launched = this.#beginAsync(member, { messages: [] }, { parent: member.parent, given: made.given, sent: made.sent }, requestId, { taskId: made.reporterTaskId, key: "helper:0" }, ctx, "delegate", wakeStarter, d.trace.scope.turn ?? "", ctx.agent.key ?? ctx.agent.id);
      const early = await launched.admitted;
      if (early !== undefined) {
        await loops.abortHelpers?.({ conversation: pi.api.conversationId, taskId: made.reporterTaskId });
        return withNotice(await this.#receipted(member.ref, early, this.#result(member.ref, early, made.reports, loaded), { agent: ctx.agent, callId: ctx.callId }, loaded), notice);
      }
      const startedLine = words("started", { one: true, count: 1, names: listOnce([member.ref.id]) }) ?? "";
      return said(joined([notice ?? "", startedLine]), { details: { agent: member.ref.id, status: "started" }, ...(made.reports.length > 0 ? { reports: [...made.reports] } : {}) });
    }
    if (pi !== undefined && conversation !== undefined) {
      if (ctx.signal.aborted) {
        this.#started -= 1;
        return said("");
      }
      const member = this.#member(made, level, parent, call.brief, call.keep === true, call.for);
      this.#d.delegated?.(parent, { call, id: made.ref.id, session: made.session, ...(made.runner.conversation !== undefined ? { conversation: made.runner.conversation as number } : {}) });
      await this.#saveMember(pi.api.conversationId, member, "sub", false);
      this.#parkAway(pi.api.taskId, ctx, "delegate");
      this.#working(1);
      const key = "helper:0";
      const requestId = `delegate:${pi.api.taskId}:${ctx.callId}:0`;
      const launched = this.#beginParked(member, { messages: [] }, { parent: member.parent, given: made.given, sent: made.sent }, requestId, { taskId: pi.api.taskId, key }, ctx, "delegate");
      const early = await launched.admitted;
      if (early !== undefined) {
        await this.#unparkAway(pi.api.taskId);
        return withNotice(await this.#receipted(member.ref, early, this.#result(member.ref, early, made.reports, loaded), { agent: ctx.agent, callId: ctx.callId }, loaded), notice);
      }
      const helper: ParkedHelperEntry = {
        key,
        requestId,
        conversation: conversation as number,
        agent: member.ref,
        session: made.session,
        level,
        kept: call.keep === true,
        task: call.brief,
        ...(call.for !== undefined ? { for: call.for } : {}),
        operation: "sub",
        reports: [...made.reports],
        ...(notice !== undefined ? { notice } : {}),
      };
      const checkpoint: ParkedCallCheckpoint = { rphHelper: 1, kind: "delegate", tool: "delegate", callId: ctx.callId, parent, caller: ctx.agent, helpers: [helper] };
      return { content: [], park: { kind: "sleep", signals: [SubmissionSettled.key(key)], checkpoint: checkpoint as unknown as JsonValue } };
    }
    // Fallback outside a Pi tool call: hold directly in memory.
    const back = this.#away(ctx, "delegate");
    const free = await this.#place(ctx, "delegate");
    if (free === undefined || ctx.signal.aborted) {
      free?.();
      this.#started -= 1;
      await back();
      return said("");
    }
    const member = this.#member(made, level, parent, call.brief, call.keep === true, call.for);
    this.#d.delegated?.(parent, { call, id: made.ref.id, session: made.session, ...(made.runner.conversation !== undefined ? { conversation: made.runner.conversation as number } : {}) });
    this.#working(1);
    const work = this.#begin(member, { messages: [] }, { parent: member.parent, given: made.given, sent: made.sent }, ctx.signal, free);
    return this.#hold(this.#end(member, work, ctx.signal, made.reports, loaded, { agent: ctx.agent, callId: ctx.callId }).then((res) => withNotice(res, notice)).finally(back));
  }

  /**
   * A sub-agent that a stop, a failure or a restart cut off mid-stretch, made again as a run that
   * goes on with the turn begins: under the handle it had, in its own session (its window as that
   * session kept it), from its own work as `work` reads it back on the model it is made on, marked
   * `resumed`. Its stretch goes on where it stood, and the call that started it (`parent`, of the
   * lead `by`) is answered as `delegate` answers it. Its first request, the work it goes on from
   * among it, is weighed as it is about to go, once its run's point did what it does (`WorkOptions.room`):
   * past its room it is not sent, and the call is answered with the sizes, as a new one's would be.
   * None where it cannot be made again (its definition or model is gone), or the run was stopped
   * before it could start: the call stays cut off.
   */
  async goOn(call: DelegateCall, was: { id: string; session: string }, by: AgentRef, parent: ParentCall, signal: AbortSignal, work: (model: Made["model"]) => Promise<Message[]>): Promise<LoopToolResult | undefined> {
    const loaded = await this.#load(by.definition);
    this.#started += 1;
    const hands = await this.#hands(by);
    const made = await this.#make(call, { agent: by.id, parent, startedBy: by, operation: "sub", session: was.session, id: was.id, ...(call.for !== undefined ? { purpose: call.for } : {}), ...(hands !== undefined ? { hands } : {}) }, loaded, signal);
    if (!("runner" in made)) {
      this.#started -= 1;
      // Refused for its size, its call is answered with the sizes, as a new one's is; else it stays cut off.
      const details = made.details;
      return typeof details === "object" && details !== null && !Array.isArray(details) && details.tooLarge !== undefined ? made : undefined;
    }
    const messages = await work(made.model);
    const free = await this.#place({ agent: by, callId: parent.call, signal }, "delegate");
    if (free === undefined || signal.aborted) {
      free?.();
      this.#started -= 1;
      return undefined;
    }
    const member = this.#member(made, 1, parent, call.brief, call.keep === true, call.for);
    this.#d.delegated?.(parent, { call, id: made.ref.id, session: made.session, ...(made.runner.conversation !== undefined ? { conversation: made.runner.conversation as number } : {}) });
    this.#working(1);
    const room = this.#room(made.ref, made.ref.definition, made.limits, [], () => made.door?.ratio() ?? this.#ratioOf(made.ref), loaded);
    const begun = this.#begin(member, { messages }, { parent, given: made.given, sent: made.sent, resumed: true, ...(room !== undefined ? { room } : {}) }, signal, free);
    return this.#hold(this.#end(member, begun, signal, made.reports, loaded, { agent: by, callId: parent.call }));
  }

  /**
   * Starts every piece of a `task` call at once (series 1.2's plan, its section 7.3): each an
   * instance of a profile (the call's, else the caller's own) made as `delegate` makes one, or a
   * fork of the caller, and each reads as its caller reads (the character it plays, it plays). It
   * answers once all have ended: for each piece how it came back, cut to a receipt, the lines of
   * the file that holds its whole answer, and what it used. A piece the caller's definition does
   * not allow, a fork of another profile, or one past the user's limits is answered with why, and
   * the rest are started. While it waits, the caller's place among the agents at once is another's.
   */
  async task(asked: TaskCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && isParkedCheckpoint(pi.api.checkpoint)) return this.#wakeParked(pi.api.checkpoint, ctx, pi);
    const d = this.#d;
    // A profile named by a name that moved is the new one.
    const moves = await d.guidance.moved();
    const call: TaskCall = { ...asked, ...(asked.agent !== undefined ? { agent: moves.definition(stripAt(asked.agent)) } : {}), pieces: asked.pieces.map((piece) => (piece.agent !== undefined ? { ...piece, agent: moves.definition(stripAt(piece.agent)) } : piece)) };
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    if (call.pieces.length === 0) return answer(words("task_none"), true);
    const rs = d.readerSettings?.() ?? DEFAULT_READER_SETTINGS;
    if (rs.inTasks === false && this.#unkeptTasks.has(ctx.agent.id)) {
      return answer(words("not_allowed", { agent: call.agent ?? call.pieces[0]?.agent ?? ctx.agent.definition, starts: [] }), true);
    }
    const level = (this.#members.get(ctx.agent.id)?.level ?? 0) + 1;
    const { depth, agents } = d.settings();
    const per = d.job !== undefined ? "job" : "turn";
    const profile = call.agent ?? ctx.agent.definition;
    if (level > depth) return this.#limited(ctx, { limit: "depth", per, max: depth, value: level }, words("depth", { agent: profile, max: depth, value: level }));
    const [definition, places, mine] = await Promise.all([d.guidance.definition(ctx.agent.definition, this.runOf(ctx.agent.id)), d.env.files.places(d.trace.scope), d.env.files.places(d.trace.scope, ctx.agent)]);
    const folder = places.turn ?? places.session;
    const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
    // The notes file the pieces share (`together`): in the turn's `scratch/`, or where the run has no
    // turn (a job's), in its session's, as far as the host lets the calling agent write there and its
    // file tools reach it (an agent whose host narrows its reach to its own folder has neither); where
    // it gives no such place, the pieces work each alone, and the answer says so.
    const scratch = [...(places.turn !== undefined ? [`${places.turn}scratch/`] : []), `${places.session}scratch/`].find((at) => mine.writable.includes(at) && keptReaches(mine, at));
    const notes = call.together === true && scratch !== undefined ? `${scratch}task-${fileName(ctx.callId)}-notes.md` : undefined;
    const alone = call.together === true && scratch === undefined;
    // Enforce the played-person invariant (`4.46 (d)`) before routing to standing sessions or checking refusals, so a played person never leaks to another definition or standing session.
    const resolvedPieces = call.pieces.map((piece) => {
      const askedAgent = stripAt(piece.agent ?? profile);
      const person = this.#personOwn(ctx, askedAgent, piece.plays, words);
      return { piece, askedAgent, person };
    });
    // A piece of a definition that stands (no fork: a fork is the caller at work) is said to its session, which counts as no agent the call starts; a session's own pieces of its own definition stay instances.
    const sessions = await Promise.all(
      resolvedPieces.map(({ piece, person }) => ("refused" in person || piece.fork === true ? undefined : this.#reach(person.agent, person.plays, ctx.agent))),
    );
    const loops = this.#loopsOf(ctx.agent.id);
    const isAsync = call.wait === false && pi !== undefined && loops.asyncChild !== undefined;
    // Why each piece is not started is decided before anything more is awaited, and each that is
    // takes its count at once, so the pieces of one step cannot pass the limit on how many together.
    let nextSlot = 0;
    const decided = resolvedPieces.map(({ piece, askedAgent, person }, at): { piece: TaskPiece; agent: string; askedAgent: string; plays?: string; redirected?: string; ownPlays?: string; why?: string | undefined; session?: Reached; slot?: number } => {
      if ("refused" in person) return { piece, agent: askedAgent, askedAgent, why: person.refused };
      const agent = person.agent;
      const session = sessions[at];
      if (session && "nobody" in session) return { piece, agent, askedAgent, why: words("said_off", { to: addressOf(`${agent}:${person.plays}`), no_session: true }) ?? "" };
      const why = this.#refusal(ctx, definition, agent, piece, session === undefined ? agents : undefined, per, words);
      if (why === undefined && session === undefined) {
        this.#started += 1;
        return {
          piece,
          agent,
          askedAgent,
          ...(person.plays !== undefined ? { plays: person.plays } : {}),
          ...(person.redirected !== undefined ? { redirected: person.redirected, ownPlays: person.ownPlays } : {}),
          why,
          ...(pi !== undefined && (isAsync || piece.keep !== true) ? { slot: nextSlot++ } : {}),
        };
      }
      return {
        piece,
        agent,
        askedAgent,
        ...(person.plays !== undefined ? { plays: person.plays } : {}),
        ...(person.redirected !== undefined ? { redirected: person.redirected, ownPlays: person.ownPlays } : {}),
        why,
        ...(session !== undefined ? { session } : {}),
      };
    });
    const made = await Promise.all(
      decided.map(async ({ piece, agent, askedAgent, plays, redirected, ownPlays, why, session, slot }, index): Promise<Piece> => {
        if (why !== undefined) return { piece, agent, askedAgent, why };
        const start: Start = {
          agent,
          brief: piece.brief,
          attach: piece.attach,
          ...(piece.for !== undefined ? { for: piece.for } : {}),
          ...(piece.leave !== undefined ? { leave: piece.leave } : {}),
          ...(piece.returns !== undefined ? { returns: piece.returns } : {}),
          ...(plays !== undefined ? { plays } : {}),
          ...(call.shared !== undefined ? { shared: call.shared } : {}),
          ...(notes !== undefined ? { notes } : {}),
          ...(piece.keep === true ? { keep: true } : {}),
        };
        if (session !== undefined) return { piece, agent, askedAgent, session: { to: session, start } };
        const asyncSpec = isAsync && pi !== undefined && slot !== undefined ? this.#asyncSpec(ctx, pi, parent, "task", "task", level, { brief: piece.brief, ...(piece.keep !== undefined ? { keep: piece.keep } : {}), ...(piece.for !== undefined ? { for: piece.for } : {}) }, loaded, slot, piece.name) : undefined;
        try {
          const hands = await this.#hands(ctx.agent);
          const launch = pi && { parent: pi.api.conversationId, task: pi.api.taskId, slot: index };
          const one = piece.fork === true ? await this.#fork(start, ctx, parent, loaded, slot, asyncSpec, launch) : await this.#make(start, { agent: ctx.agent.id, parent, startedBy: ctx.agent, operation: "task", launch, ...(piece.for !== undefined ? { purpose: piece.for } : {}), ...(hands !== undefined ? { hands } : {}), ...(asyncSpec !== undefined ? { async: asyncSpec } : slot !== undefined ? { slot } : {}) }, loaded, ctx.signal);
          if ("runner" in one) {
            const notice = redirected !== undefined ? words("started_as_own", { plays: ownPlays, agent: one.ref.id, asked: redirected }) : undefined;
            return { piece, agent, askedAgent, ...(notice !== undefined ? { notice } : {}), made: one };
          }
          this.#started -= 1;
          return { piece, agent, askedAgent, why: resultText(one) };
        } catch (error) {
          // One piece that could not be made is answered so; the rest go on.
          this.#started -= 1;
          d.env.log.warn("A piece of a task could not be made.", { agent, error: error instanceof Error ? error.message : String(error) });
          return { piece, agent, askedAgent, why: words("failed", { agent, failure: "harness", harness: true }) ?? "" };
        }
      }),
    );
    if (isAsync && pi !== undefined) {
      const wakeStarter = this.#stretches.has(ctx.agent.id);
      const turnTag = d.trace.scope.turn ?? "";
      const callerKey = ctx.agent.key ?? ctx.agent.id;
      const startedNames: string[] = [];
      const notices: string[] = [];
      const reports: string[] = [];
      const notStarted: { agent: string; name?: string; why: string }[] = [];
      const detailPieces: { agent: string; name?: string; status: string }[] = [];
      const admittedPromises: { idx: number; handle: string; label: string; member: Member; one: Piece; admitted: Promise<AgentOutcome | undefined> }[] = [];

      const sessionPieces = await Promise.all(
        made.map(async (one) => {
          if (one.session === undefined) return undefined;
          const result = await this.#toSession(one.session.to, one.session.start, ctx, loaded, false, true, "delegate", false);
          return { handle: addressOf(one.session.to.key), result };
        }),
      );

      for (let at = 0; at < made.length; at += 1) {
        const one = made[at]!;
        const sp = sessionPieces[at];
        if (sp !== undefined) {
          const label = one.piece.name !== undefined ? `${sp.handle} (${one.piece.name})` : sp.handle;
          if (sp.result.error === true) {
            notStarted.push({ agent: one.askedAgent ?? one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), why: resultText(sp.result) });
            detailPieces.push({ agent: sp.handle, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: "not_started" });
          } else {
            startedNames.push(label);
            if (sp.result.reports !== undefined) reports.push(...sp.result.reports);
            detailPieces.push({ agent: sp.handle, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: "started" });
          }
          continue;
        }
        const conversation = one.made?.runner.conversation;
        if (one.made === undefined || conversation === undefined || one.made.reporterTaskId === undefined) {
          notStarted.push({ agent: one.askedAgent ?? one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), why: one.why ?? (words("piece_stopped", { agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}) }) ?? "") });
          detailPieces.push({ agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: "not_started" });
          continue;
        }
        if (ctx.signal.aborted) {
          this.#started -= 1;
          await loops.abortHelpers?.({ conversation: pi.api.conversationId, taskId: one.made.reporterTaskId });
          notStarted.push({ agent: one.askedAgent ?? one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), why: words("piece_stopped", { agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}) }) ?? "" });
          detailPieces.push({ agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: "not_started" });
          continue;
        }
        const slot = decided[at]!.slot ?? at;
        const member = this.#member(one.made, level, parent, one.piece.brief, one.piece.keep === true, one.piece.for, one.piece.name);
        member.async = true;
        await this.#saveMember(pi.api.conversationId, member, "task", one.piece.fork === true);
        this.#working(1);
        const requestId = `async:${pi.api.taskId}:${ctx.callId}:${slot}`;
        const label = one.piece.name !== undefined ? `${member.ref.id} (${one.piece.name})` : member.ref.id;
        const begun = this.#beginAsync(member, one.made.start ?? { messages: [] }, { parent, given: one.made.given, sent: one.made.sent, ...(one.piece.for !== undefined ? { for: one.piece.for } : {}) }, requestId, { taskId: one.made.reporterTaskId, key: "helper:0" }, ctx, "task", wakeStarter, turnTag, callerKey);
        const detailIdx = detailPieces.length;
        detailPieces.push({ agent: member.ref.id, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: "started" });
        admittedPromises.push({ idx: detailIdx, handle: member.ref.id, label, member, one, admitted: begun.admitted });
      }

      const admissions = await Promise.all(admittedPromises.map((item) => item.admitted));
      for (let i = 0; i < admittedPromises.length; i += 1) {
        const item = admittedPromises[i]!;
        const early = admissions[i];
        if (early !== undefined) {
          const taskId = item.one.made?.reporterTaskId;
          if (taskId !== undefined) await loops.abortHelpers?.({ conversation: pi.api.conversationId, taskId });
          notStarted.push({ agent: item.one.askedAgent ?? item.one.agent, ...(item.one.piece.name !== undefined ? { name: item.one.piece.name } : {}), why: resultText(this.#result(item.member.ref, early, [], loaded)) });
          detailPieces[item.idx]!.status = "not_started";
        } else {
          startedNames.push(item.label);
          if (item.one.notice !== undefined) notices.push(item.one.notice);
          if (item.one.made !== undefined && item.one.made.reports.length > 0) reports.push(...item.one.made.reports);
        }
      }

      if (startedNames.length === 0) {
        const lines = notStarted.map((one) => words("piece_not_started", { agent: one.agent, ...(one.name !== undefined ? { name: one.name } : {}), why: one.why }) ?? one.why);
        return said(joined(lines), { error: true, details: { task: detailPieces } });
      }
      const startedLine = words("started", { one: startedNames.length === 1, count: startedNames.length, names: listOnce(startedNames) }) ?? "";
      const notStartedLines = notStarted.map((one) => words("started_not", { ...(one.name !== undefined ? { name: one.name } : {}), agent: one.agent, why: one.why }) ?? one.why);
      return said(joined([...notices, startedLine, ...(alone ? [words("notes_none") ?? ""] : []), ...notStartedLines]), {
        details: { task: detailPieces },
        ...(reports.length > 0 ? { reports } : {}),
      });
    }
    if (pi !== undefined) {
      this.#parkAway(pi.api.taskId, ctx, "task");
      const helpers: ParkedHelperEntry[] = [];
      const pieces: ParkedTaskPiece[] = [];
      const launched: { helperIndex: number; pieceIndex: number; member: Member; one: Piece; admitted: Promise<AgentOutcome | undefined> }[] = [];
      const sessionPieces = await Promise.all(
        made.map(async (one, at) => {
          if (one.session === undefined) return undefined;
          const result = await this.#toSession(one.session.to, one.session.start, ctx, loaded, false);
          return { at, handle: addressOf(one.session.to.key), result };
        }),
      );
      for (let at = 0; at < made.length; at += 1) {
        const one = made[at]!;
        const sp = sessionPieces[at];
        if (sp !== undefined) {
          pieces.push({
            agent: one.agent,
            ...(one.piece.name !== undefined ? { name: one.piece.name } : {}),
            session: {
              handle: sp.handle,
              text: resultText(sp.result),
              ...(sp.result.reports !== undefined ? { reports: [...sp.result.reports] } : {}),
              ...(sp.result.marks !== undefined ? { marks: [...sp.result.marks] } : {}),
            },
          });
          continue;
        }
        const conversation = one.made?.runner.conversation;
        if (one.made === undefined || conversation === undefined) {
          pieces.push({ agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), ...(one.why !== undefined ? { why: one.why } : {}) });
          continue;
        }
        if (ctx.signal.aborted) {
          this.#started -= 1;
          pieces.push({ agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}) });
          continue;
        }
        const helperIndex = helpers.length;
        const member = this.#member(one.made, level, parent, one.piece.brief, one.piece.keep === true, one.piece.for, one.piece.name);
        await this.#saveMember(pi.api.conversationId, member, "task", one.piece.fork === true);
        this.#working(1);
        const key = `helper:${helperIndex}`;
        const requestId = `task:${pi.api.taskId}:${ctx.callId}:${helperIndex}`;
        const entry: ParkedHelperEntry = {
          key,
          requestId,
          conversation: conversation as number,
          agent: member.ref,
          session: one.made.session,
          ...(one.made.cacheSession !== undefined ? { cacheSession: one.made.cacheSession } : {}),
          level,
          kept: one.piece.keep === true,
          task: one.piece.brief,
          ...(one.piece.for !== undefined ? { for: one.piece.for } : {}),
          operation: "task",
          ...(one.piece.fork === true ? { fork: true } : {}),
          reports: [...one.made.reports],
          ...(one.notice !== undefined ? { notice: one.notice } : {}),
          pieceIndex: at,
        };
        helpers.push(entry);
        pieces.push({ agent: one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), helper: helperIndex });
        const begun = this.#beginParked(member, one.made.start ?? { messages: [] }, { parent, given: one.made.given, sent: one.made.sent, ...(one.piece.for !== undefined ? { for: one.piece.for } : {}) }, requestId, { taskId: pi.api.taskId, key }, ctx, "task");
        launched.push({ helperIndex, pieceIndex: at, member, one, admitted: begun.admitted });
      }
      if (launched.length === 0) {
        await this.#unparkAway(pi.api.taskId);
        const direct: Piece[] = made.map((one, at) => (sessionPieces[at] !== undefined ? { ...one, result: sessionPieces[at]!.result } : one));
        return this.#receipts(direct, ctx, folder, loaded, alone);
      }
      const admissions = await Promise.all(launched.map((item) => item.admitted));
      const earlyOutcomes = new Map<number, AgentOutcome>();
      const pendingKeys: string[] = [];
      for (let i = 0; i < launched.length; i += 1) {
        const early = admissions[i];
        const h = helpers[launched[i]!.helperIndex]!;
        if (early !== undefined) earlyOutcomes.set(launched[i]!.helperIndex, early);
        else pendingKeys.push(h.key);
      }
      if (pendingKeys.length === 0) {
        await this.#unparkAway(pi.api.taskId);
        const direct: Piece[] = made.map((one, at) => {
          if (sessionPieces[at] !== undefined) return { ...one, result: sessionPieces[at]!.result };
          const hit = launched.find((item) => item.pieceIndex === at);
          const outcome = hit !== undefined ? earlyOutcomes.get(hit.helperIndex) : undefined;
          if (hit === undefined || outcome === undefined) return one;
          return { ...one, outcome, result: this.#result(hit.member.ref, outcome, one.made!.reports, loaded) };
        });
        return this.#receipts(direct, ctx, folder, loaded, alone);
      }
      const checkpoint: ParkedCallCheckpoint = { rphHelper: 1, kind: "task", tool: "task", callId: ctx.callId, parent, caller: ctx.agent, helpers, folder, alone, pieces };
      return { content: [], park: { kind: "sleep", signals: pendingKeys.map((key) => SubmissionSettled.key(key)), checkpoint: checkpoint as unknown as JsonValue } };
    }
    // Fallback outside a Pi tool call.
    const back = this.#away(ctx, "task");
    let started = 0;
    const ended = await this.#hold(
      Promise.all(
        made.map(async (one) => {
          if (one.session !== undefined) return { ...one, result: await this.#toSession(one.session.to, one.session.start, ctx, loaded, false) };
          if (one.made === undefined) return one;
          const free = await this.#place(ctx, "task");
          if (free === undefined || ctx.signal.aborted) {
            free?.();
            this.#started -= 1;
            return { ...one, made: undefined, why: undefined };
          }
          const member = this.#member(one.made, level, parent, one.piece.brief, one.piece.keep === true, one.piece.for);
          started += 1;
          this.#working(started);
          const begun = this.#begin(member, one.made.start ?? { messages: [] }, { parent, given: one.made.given, sent: one.made.sent, ...(one.piece.for !== undefined ? { for: one.piece.for } : {}) }, ctx.signal, free);
          const outcome = await this.#ended(member, begun, ctx.signal);
          if (one.piece.keep !== true && outcome.status !== "asked" && member.conversation !== undefined) this.#loopsOf(ctx.agent.id).evict?.(member.conversation);
          const result = this.#result(member.ref, outcome, one.made.reports, loaded);
          return { ...one, outcome, result };
        }),
      ).finally(back),
    );
    return this.#receipts(ended, ctx, folder, loaded, alone);
  }

  /**
   * A reader for a tool's caller (series 1.2's plan, its section 7.4): an agent of the definition
   * the user's `tools.reader` names, handed `sources` whole under `question`, which answers once
   * and leaves no handle. It reads as its caller reads (the character it plays, it plays), stands
   * one deeper than its caller, and counts among the agents the run starts and those at work at
   * once; while its caller waits, the caller's place is another's. A definition's `starts:` and the
   * limit on how deep do not bear on it: a tool starts it, on the user's setting, and whatever it
   * would start itself is held to both. Gives the reader's answer under the line that says who
   * answered, or the line that says why nobody did.
   */
  /** Shared reader concurrency semaphore (`tools.readersAtOnce`). */
  #readerSemaphore(size: number): PlaceLine {
    if (this.#d.readerPlaces !== undefined) return this.#d.readerPlaces(size);
    if (this.#readerLine === undefined) this.#readerLine = new PlaceLine(size);
    else if (this.#readerLine.size !== size) this.#readerLine.resize(size);
    return this.#readerLine;
  }

  async reader(question: string, sources: readonly NamedText[], ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && isParkedCheckpoint(pi.api.checkpoint)) return this.#wakeParked(pi.api.checkpoint, ctx, pi);
    const d = this.#d;
    const rs = d.readerSettings?.() ?? DEFAULT_READER_SETTINGS;
    // Unkept disposable task pieces with `tools.readerInTasks: false` never spawn readers: return source text directly.
    if (rs.inTasks === false && this.#unkeptTasks.has(ctx.agent.id)) return said(inlineSourcesText(sources));
    // Short-circuit tiny payloads at or below `tools.readerMinTokens` with zero reader model calls.
    if (rs.minTokens > 0) {
      const ratio = this.#ratioOf(ctx.agent);
      const totalTokens = sources.reduce((sum, source) => sum + tokensOf(source.text, ratio), 0);
      if (totalTokens <= rs.minTokens) return said(inlineSourcesText(sources));
    }
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const name = d.reader?.();
    if (name === undefined || (await d.guidance.definition(name, { ways: ["reader"] })) === undefined) return answer(words("no_reader", name !== undefined ? { agent: name } : {}), true);
    const { agents } = d.settings();
    const per = d.job !== undefined ? "job" : "turn";
    if (agents !== undefined && this.#started >= agents) return this.#limited(ctx, { limit: "agents", per, max: agents, value: this.#started }, words("agents", { agent: name, max: agents, value: this.#started }));
    // Per-stretch reader ceiling (`tools.readersPerStretch`): once reached, return the source text directly.
    const stretchKey = `${ctx.run}:${ctx.agent.id}`;
    const spawnedSoFar = this.#readersSpawned.get(stretchKey) ?? 0;
    if (rs.perStretch !== undefined && spawnedSoFar >= rs.perStretch) return said(inlineSourcesText(sources));
    // Its place is taken before anything is awaited, as a delegate's is; a call that starts nobody gives it back.
    this.#started += 1;
    this.#readersSpawned.set(stretchKey, spawnedSoFar + 1);
    let countersHeld = true;
    const releaseCounters = (): void => {
      if (!countersHeld) return;
      countersHeld = false;
      this.#started -= 1;
      const cur = this.#readersSpawned.get(stretchKey) ?? 0;
      if (cur <= 1) this.#readersSpawned.delete(stretchKey);
      else this.#readersSpawned.set(stretchKey, cur - 1);
    };
    // Acquire shared reader concurrency slot (`tools.readersAtOnce`) BEFORE `#make` / conversation allocation.
    let freeReader: (() => void) | undefined;
    if (rs.atOnce !== undefined) {
      const sem = this.#readerSemaphore(rs.atOnce);
      freeReader = await sem.take(ctx.signal, () => undefined);
      if (freeReader === undefined || ctx.signal.aborted) {
        freeReader?.();
        releaseCounters();
        return said("");
      }
    }
    let readerSlotTransferred = false;
    try {
      const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
      const sourcePath = fileReadSource(ctx);
      let made: Made | LoopToolResult;
      try {
        made = await this.#make({ agent: name, brief: question, attach: [], sources, ...(sourcePath !== undefined ? { sourcePaths: [sourcePath] } : {}), ...(ctx.agent.plays !== undefined ? { plays: ctx.agent.plays } : {}) }, { agent: ctx.agent.id, parent, startedBy: ctx.agent, operation: "reader", ...(pi !== undefined ? { slot: 0 } : {}) }, loaded, ctx.signal);
      } catch (error) {
        releaseCounters();
        throw error;
      }
      if (!("runner" in made)) {
        releaseCounters();
        return made;
      }
      const conversation = made.runner.conversation;
      const level = (this.#members.get(ctx.agent.id)?.level ?? 0) + 1;
      if (pi !== undefined && conversation !== undefined) {
        if (ctx.signal.aborted) {
          releaseCounters();
          return said("");
        }
        const member = this.#member(made, level, parent, question, false, undefined);
        this.#parkAway(pi.api.taskId, ctx, "reader");
        this.#working(1);
        const key = "helper:0";
        const requestId = `reader:${pi.api.taskId}:${ctx.callId}:0`;
        const launched = this.#beginParked(member, { messages: [] }, { parent, given: made.given, sent: made.sent }, requestId, { taskId: pi.api.taskId, key }, ctx, "reader");
        readerSlotTransferred = true;
        void launched.done.finally(() => freeReader?.());
        const early = await launched.admitted;
        if (early !== undefined) {
          await this.#unparkAway(pi.api.taskId);
          this.#finish(member);
          this.#members.delete(member.ref.id);
          return this.#readerResult(member.ref, early, sources.length, made.reports, loaded);
        }
        const helper: ParkedHelperEntry = {
          key,
          requestId,
          conversation: conversation as number,
          agent: member.ref,
          session: made.session,
          level,
          kept: false,
          task: question,
          operation: "reader",
          reports: [...made.reports],
          sources: sources.length,
          ...(made.allowedPaths !== undefined ? { allowedPaths: made.allowedPaths } : {}),
          ...(made.singleShot === true ? { singleShot: true as const } : {}),
        };
        const checkpoint: ParkedCallCheckpoint = { rphHelper: 1, kind: "reader", tool: "reader", callId: ctx.callId, parent, caller: ctx.agent, helpers: [helper] };
        return { content: [], park: { kind: "sleep", signals: [SubmissionSettled.key(key)], checkpoint: checkpoint as unknown as JsonValue } };
      }
      const back = this.#away(ctx, "reader");
      const free = await this.#place(ctx, "reader");
      if (free === undefined || ctx.signal.aborted) {
        free?.();
        releaseCounters();
        await back();
        return said("");
      }
      const member = this.#member(made, level, parent, question, false, undefined);
      this.#working(1);
      const work = this.#begin(member, { messages: [] }, { parent, given: made.given, sent: made.sent }, ctx.signal, free);
      const { reports } = made;
      readerSlotTransferred = true;
      return this.#hold(
        this.#ended(member, work, ctx.signal)
          .then((outcome) => {
            // It answers once: however its work came back, it has ended, and it leaves no handle for a message to reach.
            this.#finish(member);
            this.#members.delete(member.ref.id);
            return this.#readerResult(member.ref, outcome, sources.length, reports, loaded);
          })
          .finally(() => {
            freeReader?.();
            return back();
          }),
      );
    } finally {
      if (!readerSlotTransferred) freeReader?.();
    }
  }

  /** Formats a reader helper's outcome in the file's words. */
  #readerResult(ref: AgentRef, outcome: AgentOutcome, sources: number, reports: readonly string[], loaded: Loaded): LoopToolResult {
    if (outcome.status === "done") return said(joined([loaded.words("read", { ...fieldsOf(ref), sources }) ?? "", outcome.text]), { details: { agent: ref.id, status: outcome.status }, ...(reports.length > 0 ? { reports: [...reports] } : {}) });
    // A question of its own has nobody to wait for its answer: it comes back as what it wrote, unmarked.
    const { marks: _marks, ...rest } = this.#result(ref, outcome, reports, loaded);
    return rest;
  }

  /**
   * Why a piece of a `task` is not started, in the file's words: its caller's definition does not
   * allow its profile (`starts:`), it is a fork of another profile, it is a fork that names whom it
   * plays where its caller plays nobody (a fork is its caller at work on a piece, and plays whom its
   * caller plays), it names whom it plays where its caller plays someone else, or the run has
   * started as many agents as the user allows (the trace says which limit). Undefined where it is
   * started.
   */
  #refusal(ctx: ToolCtx, definition: AgentDefinition | undefined, agent: string, piece: TaskPiece, agents: number | undefined, per: "job" | "turn", words: Words): string | undefined {
    const perm = definition === undefined ? { allowed: true } : startPermission(definition, agent);
    if (!perm.allowed) {
      const starts = definition === undefined ? [] : permittedNames(definition, "start");
      return words(
        "not_allowed",
        perm.closed !== undefined ? { agent, closed: true, file: perm.closed.path, level: perm.closed.level } : { agent, starts, ...(starts.length > 0 ? { listed: true } : {}) },
      ) ?? "";
    }
    if (piece.fork === true && agent !== ctx.agent.definition) return words("fork_other", { agent, definition: ctx.agent.definition }) ?? "";
    if (piece.fork === true && piece.plays !== undefined && ctx.agent.plays === undefined) return words("fork_plays", { agent, asked: piece.plays }) ?? "";
    // Whom the caller plays, by the name it is told (`#fields`), never by the host's id its ref keeps: a piece that names it by that name plays the same.
    const own = ctx.agent.plays !== undefined ? this.#fields(ctx.agent)["plays"] : undefined;
    if (ctx.agent.plays !== undefined && piece.plays !== undefined && piece.plays !== ctx.agent.plays && piece.plays !== own) return words("plays_held", { agent, plays: own, asked: piece.plays }) ?? "";
    if (agents !== undefined && this.#started >= agents) {
      this.#d.trace.event(ctx.agent, this.#members.get(ctx.agent.id)?.parent, { kind: "limit", hit: { limit: "agents", per, max: agents, value: this.#started } });
      return words("agents", { agent, max: agents, value: this.#started }) ?? "";
    }
    return undefined;
  }

  /** A made agent as a member of the team, its own session opened and its gauge set: it stands at `level`, under `parent`'s call, on `task`. */
  #member(made: Made, level: number, parent: ParentCall, task: string, kept: boolean, purpose: string | undefined, name?: string): Member {
    const d = this.#d;
    const member: Member = { ref: made.ref, runner: made.runner, level, parent, messages: 0, waiting: false, kept, ending: false, over: false, away: 0, owed: false, task, ...(purpose !== undefined ? { for: purpose } : {}), ...(name !== undefined ? { name } : {}), again: made.again, ...(made.texts !== undefined ? { texts: made.texts } : {}), ...(made.holds !== undefined ? { holds: made.holds } : {}), ...(made.door !== undefined ? { door: made.door } : {}), found: made.found, session: made.session, ...(made.most !== undefined ? { most: made.most } : {}), ...(made.anchor !== undefined ? { anchor: made.anchor } : {}), limits: made.limits, ...(made.placeHolder !== undefined ? { placeHolder: made.placeHolder } : {}), ...(made.runner.conversation !== undefined ? { conversation: made.runner.conversation } : {}), ...(made.cacheSession !== undefined ? { cacheSession: made.cacheSession } : {}) };
    if (member.placeHolder !== undefined) member.placeHolder.gate = () => this.#placeGate(member);
    this.#members.set(member.ref.id, member);
    d.session?.(member.ref, "agent", parent, made.laidAt, made.runner.conversation);
    d.gauge?.(member.ref, made.limits);
    d.progress?.("delegate", {}, member.ref);
    return member;
  }

  /** The progress line of how many agents are at work, where more than one is: those working, and `starting` about to. */
  #working(starting: number): void {
    const working = [...this.#members.values()].filter((other) => other.runner.working).length + starting;
    if (working > 1) this.#d.progress?.("agents", { count: working });
  }

  /**
   * While an agent waits for agents it started, its place among the agents at once is another's
   * (series 1.2's plan, its section 7.3): given back as its first wait begins, and taken again, in
   * line, as its last wait ends, unless its work has ended or holds a place again by then. The lead
   * holds no place, and the writer none of the team's: each waits as it is. An agent the team did not
   * start gives back the place its run holds for it (`TeamDeps.away`). Gives what ends the wait.
   */
  #away(ctx: ToolCtx, tool: string): () => Promise<void> {
    const member = this.#members.get(ctx.agent.id);
    if (member === undefined) return this.#d.away?.(ctx.agent) ?? (async () => {});
    if (member.free === undefined && !member.owed) return async () => {};
    member.away += 1;
    if (member.free !== undefined) {
      const free = member.free;
      member.free = undefined;
      member.owed = true;
      free();
    }
    return async () => {
      member.away -= 1;
      if (member.away > 0 || !member.owed) return;
      const free = await this.#place(ctx, tool);
      if (free === undefined) return;
      // A wait that began meanwhile gives it back at once; work that ended, or that took a place since, keeps none more.
      if (member.away > 0) free();
      else if (member.free !== undefined || !member.runner.working) {
        free();
        member.owed = false;
      } else {
        member.free = free;
        member.owed = false;
      }
    };
  }

  /**
   * The first agent of a run of its own (a job, §13.5), made from a definition and a brief as
   * `delegate` makes a sub-agent. It stands where a turn's lead does: the user's limits on how deep
   * and how many hold for the agents it starts and not for it, and it has nobody above it to ask.
   * `by` is the agent whose call starts it and `parent` that call; neither when the user starts it.
   * `session` is its own session (the job's), which its work is kept in, and goes on in when the job
   * is carried on or resumed; `loop`, the loop it runs on where it has one (its job's on a seat).
   * Gives it ready to start, or the answer that says why none can be made.
   */
  async first(call: DelegateCall, by: AgentRef | undefined, parent: ParentCall | undefined, session: string, loop?: WorkMaker, on?: Origin["on"]): Promise<FirstAgent | LoopToolResult> {
    const hands = by === undefined ? undefined : await this.#hands(by);
    const made = await this.#make(call, { ...(by !== undefined ? { agent: by.id, startedBy: by } : { startedBy: "user" }), ...(parent !== undefined ? { parent } : {}), session, operation: "job", purpose: call.for ?? call.agent, ...(hands !== undefined ? { hands } : {}), ...(loop !== undefined ? { loop } : {}), ...(on !== undefined ? { on } : {}) }, await this.#load());
    if (!("runner" in made)) return made;
    this.#d.gauge?.(made.ref, made.limits);
    this.#d.session?.(made.ref, "job", parent, made.laidAt, made.runner.conversation);
    return { ref: made.ref, runner: made.runner, given: made.given, missing: made.missing, sent: made.sent, model: made.model, limits: made.limits };
  }

  /**
   * The room a job's first agent or a talk's agent that goes on from its earlier work is weighed
   * against as its first request is about to go (`WorkOptions.room`), with the words of a start
   * refused for its size; none where its model's window is not known.
   */
  async room(first: FirstAgent): Promise<WorkOptions["room"]> {
    const loaded = await this.#load();
    return this.#room(first.ref, first.ref.definition, first.limits, [], () => this.#ratioOf(first.ref), loaded);
  }

  /**
   * The agent the user talks with (a talk, §13.4), the first agent of its run: made from its
   * definition with no brief, so what its definition gives it is its fixed context and the user's
   * messages are its work, on `loop` (its thread's conversation on its seat), which keeps that work
   * from one message to the next. `session` is the thread's. It stands where a turn's lead does. Its
   * opening block is made at each run from the files as they stand; where `opened` says what it was
   * made from at the thread's last message and that changed, its work is told so after the user's
   * message, as a lead's briefing tells it (`guidance_changed`).
   */
  async talker(agent: string, session: string, loop: WorkMaker, opened?: TalkOpened, purpose?: string): Promise<FirstAgent | LoopToolResult> {
    const seen: { block?: OpeningBlock } = {};
    const opening = (block: OpeningBlock): void => {
      seen.block = block;
    };
    const replaceBaseline = (block: OpeningBlock): boolean => opened?.last !== undefined && guidanceChange(opened.last, block) !== undefined;
    const made = await this.#make({ agent, brief: "", attach: [], ...(purpose !== undefined ? { for: purpose } : {}) }, { session, operation: "lead", talk: true, startedBy: "user", ...(purpose !== undefined ? { purpose } : {}), loop, opening, replaceBaseline }, await this.#load());
    if (!("runner" in made)) return made;
    this.#d.gauge?.(made.ref, made.limits);
    this.#d.session?.(made.ref, "talk", undefined, made.laidAt, made.runner.conversation);
    let told: Message | undefined;
    const { block } = seen;
    if (opened !== undefined && block !== undefined) {
      const change = opened.last === undefined ? undefined : guidanceChange(opened.last, block);
      const line = change === undefined ? "" : guidanceChangedLine(change, lines(await this.#d.guidance.as(made.ref.definition).part("notices")));
      if (line !== "") told = userMessage(line, this.#d.trace.clock.now());
      opened.made({ snapshot: block.snapshot, ...(block.skills !== "" ? { skills: block.skills } : {}) });
    }
    return { ref: made.ref, runner: made.runner, given: made.given, missing: made.missing, sent: made.sent, model: made.model, limits: made.limits, ...(told !== undefined ? { told } : {}) };
  }

  /** An agent made from its definition and ready to start, or the answer that says why none can be. */
  async #make(call: Start, origin: Origin, loaded: Loaded, signal?: AbortSignal): Promise<Made | LoopToolResult> {
    const d = this.#d;
    const on = origin.on;
    let playsUser: boolean;
    if (origin.standing !== undefined) {
      playsUser = origin.standing.playsUser === true;
      if (call.plays !== undefined) this.#playsUsers.set(call.plays, playsUser);
    } else {
      playsUser = await this.#playsUser(call.agent, call.plays);
    }
    const ways: RunAs["ways"] =
      origin.standing !== undefined
        ? origin.standing.asJob === true
          ? (["session", "job"] as const)
          : (["session"] as const)
        : origin.operation === "job"
          ? (["job"] as const)
          : origin.talk === true
            ? (["talk"] as const)
            : origin.operation === "reader"
              ? (["reader"] as const)
              : ([d.job !== undefined ? "job-helper" : "helper"] as const);
    const runPurpose = call.for ?? (origin.talk === true ? origin.purpose : undefined);
    // The run it is made for: every way (`session`, `helper`, `job`, `job-helper`, `reader`, `talk`), its purpose where explicitly named, `playsUser`, `session`, `weighty`, and an explicit connection.
    const run: RunAs = {
      ways,
      ...(origin.standing !== undefined ? { session: origin.standing.key, ...(origin.standing.weighty === true ? { weighty: true as const } : {}) } : {}),
      ...(runPurpose !== undefined ? { purpose: runPurpose } : {}),
      ...(playsUser ? { playsUser: true as const } : {}),
      ...(on?.connection !== undefined ? { connection: on.connection } : {}),
    };
    const definition = await d.guidance.definition(call.agent, run);
    if (definition === undefined) return answer(loaded.words("no_agent", { agent: call.agent }), true);
    noteGeneralRun(definition, run, {
      scope: d.trace.scope,
      at: d.trace.clock.now(),
      startedBy: origin.startedBy ?? (origin.talk === true ? "user" : "host"),
      log: d.env.log,
      ...(d.recordGeneralRun !== undefined ? { record: d.recordGeneralRun } : {}),
    });
    const means = await d.means(definition.name, run);
    const { connection } = means;
    let model: AgentModel;
    try {
      model = await d.models.agentModel({ ...connection.choice, ...(on?.model !== undefined ? { model: on.model } : {}), ...(on?.effort !== undefined ? { effort: on.effort } : {}) });
    } catch (error) {
      // The model layer's words are for whoever runs the host, not for a model.
      d.env.log.warn("A sub-agent has no model to run on.", { agent: definition.name, error: error instanceof Error ? error.message : String(error) });
      return answer(loaded.words("no_model", { agent: definition.name, definition: definition.name }), true);
    }
    const number = (this.#numbers.get(definition.name) ?? 0) + 1;
    if (origin.id === undefined) this.#numbers.set(definition.name, number);
    const stand = origin.standing;
    // A stretch's agent is its session (`key`); every agent carries its definition's lane and tier.
    const ref: AgentRef = { id: origin.id ?? `${definition.name}-${number}`, definition: definition.name, ...(origin.agent !== undefined ? { parent: origin.agent } : {}), ...(d.job !== undefined ? { job: d.job } : {}), ...(call.plays !== undefined ? { plays: call.plays } : {}), ...(stand !== undefined ? { key: stand.key } : {}), ...laneOf(definition) };
    this.#definitions.set(ref.id, definition.name);
    this.#runs.set(ref.id, run);
    // A stretch's body names whom it plays by name; its ref, by the host's id. What a stretch starts that plays the same (a piece of it, a reader for it) is told the same name.
    if (stand?.name !== undefined && call.plays !== undefined) d.shared?.names?.set(call.plays, stand.name);
    const fields = this.#fields(ref, stand?.name);
    // The moment its items are for: a stretch's, with whether it is its session's first and what it goes on from, and any reply part/beats.
    const moment: AttachMoment =
      stand === undefined
        ? momentOf(call)
        : {
            ...momentOf(call),
            stretch: { key: stand.key, first: stand.first, ...(stand.since !== undefined ? { since: stand.since } : {}), ...(stand.sinceAt !== undefined ? { sinceAt: stand.sinceAt } : {}) },
            ...(stand.reply !== undefined ? { reply: stand.reply } : {}),
          };
    // Its tools as its definition words them, filtered by its rights (`4.01-definitions.md`, section 5), its block and its brief's frame as well (`Guidance.as`).
    const held = d.hold(definition.tools);
    const permitted = filterPermittedTools(held.tools, definition, { ...(d.registry !== undefined ? { registry: d.registry } : {}), played: ref.plays !== undefined });
    const rawTools = await worded(permitted, d.guidance.as(definition.name));
    const own = await this.#load(definition.name);
    const { limits } = means;
    if (held.missing.length > 0) d.unregistered(definition.name, held.missing);
    // Every count of its own is made at the ratio its connection's own reports show (`model/ratio.ts`), else the user's `tokens.charsPerToken`.
    const terms = d.terms(means.sampling);
    // Once its runner counts it, at the connection its calls go on now (`RunTrace.ratioOf`).
    const ratio = (): number => d.trace.ratioOf(ref.id) ?? ratioOn(terms, connection.label);
    // What its opening block is counted at: the ratio as the block is made, which the block made again for a change is counted at too.
    const opensAt = ratio();
    const isReader = origin.operation === "reader" || run.ways?.includes("reader") === true;
    const rs = d.readerSettings?.() ?? DEFAULT_READER_SETTINGS;
    const isDisposableTask = origin.operation === "task" && call.keep !== true;
    if (isDisposableTask) this.#unkeptTasks.add(ref.id);
    const noReader = isDisposableTask && rs.inTasks === false;
    const leafTools = noReader ? rawTools.filter((tool) => tool.name !== "task" && tool.name !== "delegate") : rawTools;
    // A tool it does not hold, but reaches through `tool_use`, is answered so when it calls it by name; the door's lines name only a tool it holds or reaches.
    const canUse = (tool: { name: string; family: string; right?: string }): boolean => (!noReader || (tool.name !== "task" && tool.name !== "delegate")) && canUseTool(definition, tool, { ...(d.registry !== undefined ? { registry: d.registry } : {}), played: ref.plays !== undefined });
    const reachable = reachableName(leafTools, definition.outOfReach, (name) => d.hold([name]).tools[0], definition.toolStates, canUse);
    const reachesWindow = leafTools.some((tool) => tool.name === "window") || reachable("window");
    // Laid at the ratio its session's start was laid at, where it goes on in a session whose opening names one: an unchanged thing is the same bytes, and the provider's cache holds.
    const laidAt = (origin.session !== undefined ? await d.laidAt?.(origin.session, stand !== undefined) : undefined) ?? ratio();
    const totalSourceTokens = isReader ? (call.sources ?? []).reduce((sum, source) => sum + tokensOf(source.text, laidAt), 0) : 0;
    const singleShotReader = isReader && rs.inlineTokens !== undefined && rs.inlineTokens > 0 && totalSourceTokens <= rs.inlineTokens;
    const tools = singleShotReader ? [] : gateToolSchemas(leafTools, { reachesWindow, isReader, noReader });
    const effectiveLimits = singleShotReader
      ? { ...limits, calls: 1 }
      : isReader && rs.maxCalls !== undefined
        ? { ...limits, calls: limits?.calls !== undefined ? Math.min(limits.calls, rs.maxCalls) : rs.maxCalls }
        : limits;
    const doorFloor = noReader && rs.inlineTokens !== undefined && rs.inlineTokens > 0 ? rs.inlineTokens : undefined;
    const gate = d.gate(
      ref,
      origin.parent,
      tools,
      ownOf(ratio, tools, reachable, (name) => d.hold([name]).tools[0], (name) => leavesOf(d.guidance.as(definition.name), name)),
      doorFloor !== undefined ? { doorFloor } : undefined,
    );
    // Its opening block, made as every agent's is (§5.2), by the one builder, naming its own folder where its host gives it one.
    const ownFolder = await ownFolderOf(d.env.files, d.trace.scope, ref, tools);
    // What its definition's `opening:` names, found for it now, as its `given:` is, and laid in its opening block: every agent's, whether it stands or not (a stretch's at each stretch). A fork holds them already, in the block its caller's window holds.
    const opened = definition.opening.length === 0 ? undefined : await this.#opened(definition, ref, moment, own, signal);
    const fixed = stand?.fixed;
    const block = await openingOf({ guidance: d.guidance, agent: definition.name, definition, tools, ratio: opensAt, isTool: (name) => d.hold([name]).tools.length > 0, skills: means.skills, fields, log: d.env.log, ...(fixed?.contract !== undefined ? { contract: fixed.contract } : {}), ...(ownFolder !== undefined ? { own: ownFolder } : {}), ...(opened !== undefined ? { items: { given: opened, layout: own.given } } : {}), run });
    origin.opening?.(block);
    const instructions = block.text;
    // What its definition names for the purpose the call names, less what the call leaves out; what the call attaches; and each file pinned for it, read whole now (R-174).
    // A writer's or standing lead's stretch is laid the prompt (and briefing) as sent (`StretchInput.fixed`): its definition's `prompt:*` (and excluded lead-only refs) are not handed besides.
    const asked = await this.#wanted(definition, call, run);
    const subPart = (ref: string): string => (stand?.reply !== undefined ? ref.replaceAll("<part>", stand.reply.part) : ref);
    const excluded = new Set(fixed?.excludeGiven ?? []);
    const promptRefs = fixed === undefined ? [] : asked.named.filter((ref) => ref.startsWith("prompt:*"));
    const wanted: Handed =
      fixed === undefined
        ? {
            ...asked,
            list: asked.list.map((item) => ({ ...item, ref: subPart(item.ref) })),
            named: asked.named.map(subPart),
          }
        : {
            ...asked,
            list: asked.list
              .filter((item) => item.from !== "definition" || (!item.ref.startsWith("prompt:*") && !excluded.has(item.ref)))
              .map((item) => ({ ...item, ref: subPart(item.ref) })),
            named: asked.named.filter((ref) => !ref.startsWith("prompt:*") && !excluded.has(ref)).map(subPart),
          };
    const slice = d.slice?.bind(d);
    const slices = d.slices?.bind(d);
    // A name of the caller's own window (`call:<id>`, `briefing:<section>`, …) is handed over as the caller's window holds it.
    const callers = origin.agent === undefined ? undefined : d.windows?.of({ id: origin.agent });
    // What it is given at hand stays a line in its window until it brings it back, where it holds `window` and has a window to hold it in; else it is given whole.
    const holds = tools.some((tool) => tool.name === "window") && (stand !== undefined ? d.stretchWindows !== undefined : d.windows !== undefined);
    const given = await attach({ givenProof: fixed?.givenProof, signal, env: d.env, scope: d.trace.scope, lines: own.lines, most: d.perCall(), moment, ...(slice !== undefined ? { slice } : {}), ...(holds && slices !== undefined ? { slices } : {}), ...(holds ? { atHand: true as const } : {}), ...this.#draft(), ...this.#sharedText(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(origin.hands !== undefined ? { hands: origin.hands } : {}) }, ref, wanted.list);
    // A stretch is handed what its session's work on its line does not hold already with the same text: an item it holds as it stands now is not laid again; one whose text changed is laid as it stands, and its window puts it in the place of the copy before it.
    // What the work holds is each item its window kept, as it kept it, over what its record says each stretch was handed, by the thing of the window each is.
    const holding: HandedItems | undefined = stand === undefined ? undefined : { ...(stand.held ?? {}), ...heldBy(stand.window.kept) };
    const hashed = given.blocks.map((block) => ({ block, thing: thingOf(block), hash: textHash(block.text) }));
    // A record a build before this one wrote keeps each item under its name as written (`file:<path>`): one held so with the same text is not handed again. That copy has no place kept in the window, so where the item later changes it cannot be replaced: it is then handed as new, as that build handed it.
    const fresh = holding === undefined ? undefined : hashed.filter(({ block, thing, hash }) => holding[thing] !== hash && stand?.held?.[block.name] !== hash);
    const handedTexts = (fresh ?? hashed).map(({ block, thing, hash }): HandedText => handedText(block, holding === undefined ? undefined : { hash, changed: holding[thing] !== undefined }));
    // A thing given whole past the door (release 3.2.2's means, section 2.1) is laid as its line and its outline (`doored`).
    const blocks = await doored(gate, handedTexts, holds, laidAt);
    // After them, the texts a tool hands a reader (series 1.2's plan, its section 7.4): when `tools.readerInlineTokens` covers the total size, lay sources whole inline for a single-shot tool-less answer; otherwise one past the door is laid as its line, its outline and its size, its whole where the reader reads its parts.
    const readerPaths = new Set<string>(call.sourcePaths ?? []);
    const sources = singleShotReader
      ? (call.sources ?? []).map(({ name, text }) => ({ name, text }))
      : await Promise.all(
          (call.sources ?? []).map(async ({ name, text }) => {
            const laid = await gate.attached?.(name, text, false, laidAt);
            if (laid !== undefined) {
              const kept = attachedPathFor(ref, name);
              if (kept !== undefined) readerPaths.add(kept);
            }
            return { name, text: laid ?? text };
          }),
        );
    const allowedPaths = isReader ? [...readerPaths] : undefined;
    if (allowedPaths !== undefined) confineReader(ref, allowedPaths);
    const attachments: HandedText[] = [...blocks, ...sources];
    // A laying that holds a size (an item at hand, one laid as its door's line) names its ratio in its session's opening.
    const sized = blocks.some((block, at) => block.atHand !== undefined || block !== handedTexts[at]) || sources.some((source, at) => source.text !== call.sources?.[at]?.text);
    // Each as it is laid, which is what it is measured by: one given at hand, its line.
    const laidText = await this.#laidTexts(blocks, laidAt);
    const asLaid = attachments.map((item) => ({ name: item.name, text: laidText.get(item.name) ?? item.text }));
    // What its requests' parts find in them by name: what it is handed now, and what it is given again as it is continued.
    const found: NamedText[] = [...attachments];
    // A job the user started has nobody above its agent: its brief has a frame of its own. Without the frame, what every piece is told, the brief and what it is given go as they are, one after another.
    // An agent started within a job's run is told so (`job`): its work is no turn of the roleplay, and the frame's words follow.
    // The agent the user talks with has no brief: what its definition gives it goes as it is, and nothing when it is given nothing.
    // A stretch has no brief either: what its definition gives it goes as it is.
    const frame = origin.talk === true || stand !== undefined ? undefined : origin.agent === undefined ? own.jobBrief : own.brief;
    const renderBrief = (task: string) => frame?.render({ ...fields, ...(ref.job !== undefined ? { job: true } : {}), task, attachments: headed(attachments), ...briefFields(call) }).text ?? joined([call.shared ?? "", task, ...attachments.map((block) => block.text)]);
    const brief = renderBrief(call.brief);
    const rules = d.rules();
    // A stretch's rules `repeat: once per session` count for its session alone, over its life.
    if (stand?.rules !== undefined) rules.standing(ref, stand.rules);
    const keep = d.keep?.(ref);
    const fallback = d.fallback?.(definition);
    const questions = d.questions?.();
    const session = origin.session ?? d.ids();
    // Its brief and what it was given go with each of its requests from pi's request hook, after its opening block (§10.2).
    // A stretch's are no message of its own before its work: what it is handed is laid in its input, with its inbox's words, and so is its work, which the stretches after it on its line are laid.
    const briefMessage = placed(userMessage(joined([brief]), d.trace.clock.now()), "brief");
    const inBrief = brief !== "" && stand === undefined;
    // Its window, over its brief and each item given in it; a job's, which goes on in its own session, as that session's file kept it.
    // A stretch's, opened through the session's own windows, restored from what its start kept.
    const placedBrief = inBrief ? briefPlaced(briefMessage, found) : { homes: [], things: [] };
    // Its window counts at its connection's ratio; where a request would not fit its model, or its provider refused it as too long, its largest answers are turned into their door's lines first (release 3.2.2's means, section 2.3).
    const rescue = rescueOf(gate, ref);
    // On a seat a kept one lives under a task of its own, past the call that made it, until its turn's or job's work is over.
    // An async (`wait: false`) helper creates its `rph.helper` task and conversation AFTER `#tooLarge` passes so a rejected piece leaves no dangling reporter task.
    const loops = this.#loopsOf(typeof origin.startedBy === "object" ? origin.startedBy.id : origin.agent);
    const keepAlive = origin.loop === undefined && origin.async === undefined && call.keep === true &&
      (origin.operation === "sub" || origin.operation === "task");
    // An enrolled helper can carry a sponsored placement across close. Its
    // original conversation must outlive the abandon-on-restart kept task.
    if (keepAlive && d.children && (!d.children.enabled || !loops.attachWork || !origin.launch)) throw new Error("work_child");
    const independent = keepAlive && d.children;
    const anchor = keepAlive && !independent ? await loops.kept?.() : undefined;
    let loop: WorkMaker | undefined = independent ? await loops.own(ref) : origin.async !== undefined ? undefined :
      (origin.loop ?? anchor?.loop ?? (await loops.child(origin.slot)) ?? (await loops.own(ref)));
    const placeHolder: { gate?: () => { until: Promise<void> } | undefined } = {};
    // One that goes on in its conversation is made again from what its window kept there (`WorkMaker.window`).
    const sizes = means.sizes ?? definition.sizes;
    const isPlaying = stand?.name !== undefined || call.plays !== undefined;
    const agentWindow =
      stand !== undefined && d.stretchWindows !== undefined
        ? await d.stretchWindows.open(ref, {
            session,
            placed: placedBrief,
            ratio,
            laidAt,
            rescue,
            ...(stand.window.kept !== undefined ? { kept: stand.window.kept } : {}),
            ...(stand.window.pieces !== undefined ? { pieces: stand.window.pieces } : {}),
            ...(isPlaying ? { plays: true as const } : {}),
            ...(sizes?.thinkingCrosses !== undefined ? { thinkingCrosses: sizes.thinkingCrosses } : {}),
          })
        : await d.windows?.open(ref, { session, placed: placedBrief, ratio, laidAt, rescue, again: origin.session !== undefined, ...(loop?.window !== undefined ? { kept: loop.window } : {}), ...(loop?.inMemory === true ? { files: true } : {}) });
    // Its brief as it is laid: each item given at hand a line in it.
    const briefLaid = inBrief && agentWindow !== undefined ? await agentWindow.lay(briefMessage) : briefMessage;
    // Identify the rendered task field itself. A matching attachment, a
    // repeated field or a window rewrite cannot stand in for this position.
    let position: ChildPin["brief"];
    if (d.children && origin.launch && call.keep && inBrief && typeof briefLaid.content === "string") {
      const marker = crypto.randomUUID();
      const layout = joined([renderBrief(marker)]);
      const from = layout.indexOf(marker);
      if (from >= 0 && layout.lastIndexOf(marker) === from && layout.replace(marker, () => call.brief) === briefLaid.content)
        position = { from, task: textHash(call.brief), frame: textHash(briefLaid.content) };
    }
    // A writer's stretch: the prompt as sent first, converted for the model it runs on, then its opening block, as a writer is laid them (§10.2); the prefilled start after its work; none of it kept in its work.
    const at = d.trace.clock.now();
    const made = fixed === undefined || fixed.messages.length === 0 ? undefined : promptMessages(fixed.messages, model.model, at, fixed.mark);
    const fit = fixed?.fit;
    const laid = made === undefined || fit === undefined ? made : { ...made, messages: await fit(made.messages, model.model) };
    if (laid !== undefined && laid.pictures.length > 0) d.trace.event(ref, origin.parent, { kind: "prompt_notices", notices: [], pictures: [...laid.pictures] });
    const promptAt = new Map<Message, number>();
    const frameContext = laid !== undefined && fixed?.frame !== undefined && fixed.frame !== "" ? [placed(systemMessage(fixed.frame, at), "frame")] : [];
    const promptContext = (laid?.messages ?? []).map((message, index) => {
      promptAt.set(message, index);
      return placed(message, "prompt");
    });
    const briefingContext = fixed?.briefing !== undefined && fixed.briefing !== "" ? [placed(systemMessage(fixed.briefing, at), "briefing")] : [];
    const prefill = fixed?.prefill !== undefined && fixed.prefill !== "" ? placed(assistantMessage(fixed.prefill, model.model, at), "prompt") : undefined;
    if (prefill !== undefined && laid !== undefined) promptAt.set(prefill, laid.messages.length);
    const openingLaid = fixed?.openingFirst === true ? false : laid !== undefined && instructions !== "";
    const notices = await d.guidance.as(definition.name).part("notices");
    const replaceBaseline = origin.replaceBaseline?.(block) === true;
    const settings = fixed === undefined ? undefined : { ...(fixed.sampling !== undefined ? { sampling: fixed.sampling } : {}), ...(fixed.maxTokens !== undefined ? { maxTokens: fixed.maxTokens } : {}) };
    const parts = partsOf({ given: found, ...(laid !== undefined ? { prompt: { at: promptAt, turn: fixed?.prompt } } : {}), ...(fixed?.briefingBlocks !== undefined ? { briefing: fixed.briefingBlocks } : {}) });
    // Each file pinned for it, handed again before its next request where it changed (4.103): read as it was at its start, through its door, laid by its given part after its work so far, in the place of the copy before it in its window.
    const watching = d.watches;
    const where = d.trace.scope;
    const handedAgain =
      watching === undefined || where.chat === undefined
        ? undefined
        : pinsAgain({
            watches: watching,
            scope: { user: where.user, chat: where.chat, session: where.session, ...(where.turn !== undefined ? { turn: where.turn } : {}) },
            handed: given.blocks,
            pins: wanted.list.filter((item) => item.from === "pin").map((item) => item.ref),
            find: async (names) => {
              const now = await attach({ env: d.env, scope: where, lines: own.lines, most: d.perCall(), moment, ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...this.#sharedText() }, ref, names.map((name) => ({ ref: name, from: "again" as const })));
              return { found: now.blocks.map((block) => handedText(block, undefined)), missing: now.missing };
            },
            lay: async (again) => layAgain({ ...again, items: await doored(gate, again.items, holds, laidAt) }, own.given, agentWindow, d.trace.clock.now()),
          });
    const options: Omit<RunnerOptions, "loop"> = {
      ...(handedAgain !== undefined ? { again: handedAgain } : {}),
      agent: ref,
      trace: d.trace,
      model: model.model,
      streamFn: model.streamFn,
      ...(model.next !== undefined ? { next: model.next } : {}),
      ...(model.canDefer === true ? { canDefer: true } : {}),
      ...(connection.choice.deferred !== undefined ? { agentDeferred: connection.choice.deferred } : {}),
      ...(d.deferred?.() === true ? { deferred: true } : {}),
      ...(d.deferred?.() === true && d.pauseClock !== undefined ? { pauseClock: d.pauseClock } : {}),
      connection: connection.label,
      session,
      thinkingLevel: model.thinkingLevel,
      ...(model.asked !== undefined ? { effortSet: model.asked } : {}),
      terms,
      opening: {
        first: !openingLaid,
        baseline: block.sections,
        ...(notices !== undefined ? { notices } : {}),
        ...(replaceBaseline ? { replaceBaseline: true } : {}),
        // An ongoing run (a job, a continued sub-agent, a standing stretch, a talk) updates its opening via Pi's `PromptSection`s after its work so far without invalidating the cached opening.
        current: this.#kept(async () => {
          const now = loadGuidance(d.env.files, d.trace.scope);
          const [forRun, curNotices] = await Promise.all([now.definition(definition.name, run), now.as(definition.name).part("notices")]);
          const nowBlock = await openingOf({ guidance: now, agent: definition.name, definition: forRun, tools, ratio: opensAt, isTool: (name) => d.hold([name]).tools.length > 0, skills: forRun?.skills, fields, ...(fixed?.contract !== undefined ? { contract: fixed.contract } : {}), ...(ownFolder !== undefined ? { own: ownFolder } : {}), run });
          return { sections: desiredSections(block, nowBlock), ...(curNotices !== undefined ? { notices: curNotices } : {}) };
        }),
      },
      context: [...frameContext, ...promptContext, ...briefingContext, ...(inBrief ? [briefLaid] : [])],
      ...(prefill !== undefined ? { prefill } : {}),
      ...(settings !== undefined ? { settings: () => settings } : {}),
      ...(stand?.channel !== undefined ? { channel: stand.channel } : {}),
      // A stretch's conversation is its session's, read again at its next stretch, whether or not it holds a tool.
      ...(stand !== undefined ? { readAgain: true } : {}),
      ...(stand?.warmBetween !== undefined ? { warmBetween: () => stand.warmBetween?.(ref) === true } : {}),
      ...(stand?.inboxPart !== undefined ? { inboxPart: stand.inboxPart } : {}),
      ...(stand?.onExternalSaid !== undefined ? { onExternalSaid: stand.onExternalSaid } : {}),
      ...(stand?.wakingWindow !== undefined ? { wakingWindow: stand.wakingWindow } : {}),
      doorSaid: (entries, inboxPart, timestamp) => doorInboxEntries({ entries, inboxPart, gate, window: agentWindow, holds, laidAt, timestamp, onlyIfDoored: true }),
      tools,
      // A tool it does not hold, but reaches through `tool_use`, is answered so when it calls it by name.
      reachable,
      texts: await d.texts(definition.name),
      limits: effectiveLimits,
      turn: d.budget(),
      stream: rules.stream(ref),
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      ...(questions !== undefined ? { questions } : {}),
      gate,
      ...(keep !== undefined ? { keep } : {}),
      ...(fallback !== undefined ? { fallback } : {}),
      ...(d.atRunEnd !== undefined ? { atRunEnd: () => d.atRunEnd?.(ref, origin.parent) ?? Promise.resolve(undefined) } : {}),
      operation: origin.operation,
      ...(origin.purpose !== undefined ? { purpose: origin.purpose } : {}),
      reader: (ctx, question, read) => this.reader(question, read, ctx),
      ...(d.cache !== undefined ? { cache: () => d.cache?.() } : {}),
      describe: agentWindow !== undefined ? windowed(agentWindow, parts) : parts,
    };
    // Never cut, never silent (§10.5): its first request (its block, a writer's prompt and opening, its brief and all it is given, its tools, a prefilled start) is counted as its runner will count it; past its room, nothing starts and its caller is told the sizes, to decide. The work its conversation goes on from (a job's taken up, a standing session's next stretch, a talk's thread) is weighed with it as its first request is about to go, once its run's point did what it does (`WorkOptions.room`).
    const per = ratio();
    // A stretch's input is laid as its first message, where an agent of a brief has its brief in its fixed context.
    const start = inBrief ? [] : [userMessage(joined([call.shared ?? "", call.brief, ...asLaid.map((item) => item.text)]), d.trace.clock.now())];
    const tooLarge = this.#tooLarge(ref, definition.name, model.limits, () => firstRequestTokens(options, start, per), asLaid, per, loaded);
    if (tooLarge !== undefined) return tooLarge;
    // What its caller's answer ends with: a purpose its definition does not have, then each name nobody could give, then each its caller could not hand on.
    const unknown = wanted.unknown && call.for !== undefined ? [loaded.words("no_purpose", { ...fields, ...purposeFields(definition, call.for) })] : [];
    const reports = [...unknown.filter((line): line is string => line !== undefined), ...(opened !== undefined ? this.#lost(opened, fields, loaded) : []), ...this.#lost(given, fields, loaded)];
    let reporterTaskId: TaskId | undefined;
    if (loop === undefined) {
      if (origin.async !== undefined && loops.asyncChild !== undefined) {
        const asyncMade = await loops.asyncChild(origin.async.buildInput({ ref, helperSession: session, reports }), origin.async.slot);
        if (asyncMade !== undefined) {
          loop = asyncMade.loop;
          reporterTaskId = asyncMade.reporterTaskId;
        }
      }
      loop ??= (await loops.child(origin.slot)) ?? (await loops.own(ref));
    }
    // Window changes and rescue at the point before each request; Pi Durable handles run compaction (`4.86`).
    const compactor = this.#compactor(ref, model, connection.label, session, options);
    const modelWindow = model.limits.contextWindow?.tokens;
    const room = compactor !== undefined ? { ...(modelWindow !== undefined ? { window: modelWindow } : {}), reserve: compactor.terms.reserveTokens } : undefined;
    const point = agentWindow !== undefined ? agentWindow.point(room) : undefined;
    // The net (`4.51 (e)`): picks the oldest active pieces whose removal brings held tokens under `threshold`, with `net_before` and `net_done` from `.prompts/window.md`.
    const planNet = async (threshold: number, mode: "work" | "close", heldTokens: number): Promise<NetCompactPlan | undefined> => {
      if (agentWindow === undefined) return undefined;
      const active = agentWindow.activePieces();
      if (active.length === 0) return undefined;
      const chosen: typeof active = [];
      let sum = 0;
      for (const piece of active) {
        chosen.push(piece);
        sum += piece.tokens;
        if (heldTokens - sum <= threshold) break;
      }
      if (chosen.length === 0) return undefined;
      const nextKept = active[chosen.length];
      const lastChosen = chosen.at(-1)!;
      const firstKeptEntryId = nextKept?.firstEntryId;
      const afterEntryId = firstKeptEntryId === undefined ? lastChosen.lastEntryId : undefined;
      if (firstKeptEntryId === undefined && afterEntryId === undefined) return undefined;
      const windowLines = lines(await d.guidance.as(definition.name).part("window"));
      const names = chosen.map((p) => p.name);
      const nameList = names.join(", ");
      const netBefore = windowLines?.line("net_before", { at: threshold, names: nameList }) ?? "";
      return {
        ...(firstKeptEntryId !== undefined ? { firstKeptEntryId } : {}),
        ...(afterEntryId !== undefined ? { afterEntryId } : {}),
        mode,
        info: {
          at: threshold,
          names,
          tokens: sum,
          netBefore,
          formatDone: (summaryTokens) => windowLines?.line("net_done", { names: nameList, tokens: sum, summary: summaryTokens }) ?? "",
        },
      };
    };
    const netWork = sizes?.compactAtWorkTokens;
    const netClose = sizes?.compactAtCloseTokens;
    const runner = new AgentRunner({
      ...options,
      ...await this.#hooks(options, loop, loops, origin.parent,
        { launch: origin.launch, kept: call.keep === true, fork: false, reporterTaskId, anchor, brief: position }),
      ...(point !== undefined ? { point } : {}),
      ...(compactor !== undefined ? { compaction: compactor } : {}),
      ...(stand !== undefined && typeof netWork === "number" && netWork > 0 ? { net: { work: netWork, plan: planNet } } : {}),
      loop,
      placeAt: () => placeHolder.gate?.(),
    });
    const enrolled = runnerControls(d.trace, { runner, connection, model, child: this.#children.get(ref.id),
      turn: stand && ref.id === d.standingLead?.id ? d.standingLead.turn : undefined });
    if (enrolled) await enrolled;
    const compactAtClose =
      stand !== undefined && typeof netClose === "number" && netClose > 0
        ? async (): Promise<void> => {
            const heldTokens = runner.windowSize().tokens;
            if (heldTokens <= netClose) return;
            const plan = await planNet(netClose, "close", heldTokens);
            if (plan !== undefined) await runner.compactNet(plan);
          }
        : undefined;
    // Its definition's items as given now: a message that continues it gives again only those that changed.
    const again = new Map<string, string | undefined>(wanted.named.map((name) => [name, given.blocks.find((block) => block.name === name)?.text]));
    // Its start record names only what it was handed, each with its size and who chose it.
    // A text handed as it is was chosen by the caller's call, as an item it names is.
    const chosen: Wanted[] = [...wanted.list, ...sources.map((source): Wanted => ({ ref: source.name, from: "delegate" }))];
    // Its opening block's items first, as a lead's start record names them.
    const openedSent: SentItem[] = (opened?.blocks ?? []).map((block) => ({ name: block.name, tokens: tokensOf(block.text, ratio()), from: "opening" }));
    // A writer's prompt, by the names its definition gives it, sized with its prefilled start.
    const promptSent = laid === undefined ? [] : promptRefs.map((name): SentItem => ({ name, tokens: promptTokens(laid.messages, ratio(), terms.pictureTokens) + tokensOf(fixed?.prefill ?? "", ratio()), from: "definition" }));
    const handed = fresh !== undefined ? { handed: { text: brief, items: Object.fromEntries(fresh.map(({ thing, hash }) => [thing, hash])) } } : {};
    // A stretch's input, its first message: each item it is handed in it a thing of its window, one given at hand its line; attachments on words said to it pass the door (`4.51`); and `scene_closed` is laid once when `sizes.tellAtSceneEnd` is set.
    const input = async (handedStr: string, inboxEntries?: readonly InboxEntry[], hand?: readonly HandNotice[]): Promise<{ message: Message; shownClosedScenes?: string[] }> => {
      const inboxDoored: HandedText[] = [];
      let formattedInbox = "";
      if ((inboxEntries !== undefined && inboxEntries.length > 0) || (hand !== undefined && hand.length > 0)) {
        const processed: InboxEntry[] = await Promise.all(
          (inboxEntries ?? []).map(async (entry) => {
            if (entry.attached.length === 0) return entry;
            const nextAttached = await Promise.all(
              entry.attached.map(async (att) => {
                const thingName = `given:${marksOff(att.name)}`;
                const line = await gate.attached?.(thingName, att.text, holds && agentWindow !== undefined, laidAt);
                if (line === undefined) return att;
                if (holds && agentWindow !== undefined) {
                  inboxDoored.push({ name: att.name, text: att.text, thing: thingName, atHand: {}, line });
                  return att;
                }
                return { ...att, text: line };
              }),
            );
            return { ...entry, attached: nextAttached };
          }),
        );
        formattedInbox = inboxText(stand?.inboxPart, processed, hand);
      }
      let shownClosedScenes: string[] | undefined;
      let closedNotice = "";
      if (sizes?.tellAtSceneEnd === true && stand?.closedScenes !== undefined && stand.closedScenes.length > 0 && agentWindow !== undefined) {
        const windowLines = lines(await d.guidance.as(definition.name).part("window"));
        const notice = windowLines?.line("scene_closed", { things: agentWindow.heldSummary() });
        if (notice !== undefined && notice.trim() !== "") {
          closedNotice = notice.trim();
          shownClosedScenes = [...stand.closedScenes];
        }
      }
      const combined = joined([closedNotice, handedStr, formattedInbox]);
      const message = madeAs({ role: "user", content: [{ type: "text", text: combined.trimEnd() }], timestamp: d.trace.clock.now() } as Message, "brief");
      const allWindowItems = [...blocks, ...inboxDoored];
      let laid = message;
      if (agentWindow !== undefined && allWindowItems.length > 0) {
        const homes: PlacedHome[] = [];
        agentWindow.place(homes, givenThings(message, allWindowItems, homes, "brief"));
        laid = await agentWindow.lay(message);
      }
      const proof = fixed?.givenProof;
      if (proof) {
        // Follow the fresh item through the same join that placed it. A
        // previously held copy, door line or identical inbox text cannot count.
        const at = fresh?.findIndex(({ block }) => block.name === proof.name) ?? -1;
        const item = blocks[at];
        if (!item || item !== handedTexts[at] || item.atHand || laid !== message ||
          handedStr !== brief || brief !== joined(attachments.map(a => a.text))) throw new Error("unknown");
        const prefix = joined([closedNotice, ...attachments.slice(0, at).map(a => a.text)]);
        proof.placed(laid, prefix ? prefix.length + 2 : 0);
      }
      return { message: laid, ...(shownClosedScenes !== undefined ? { shownClosedScenes } : {}) };
    };
    return { ref, runner, given: [...promptSent.map((item) => item.name), ...attachments.map((block) => block.name)], missing: given.missing, reports, sent: [...openedSent, ...promptSent, ...sentOf(asLaid, chosen, ratio())], found, limits: model.limits, again, texts: new Map(given.blocks.map((block) => [block.name, block.text])), holds: holds && agentWindow !== undefined, door: { gate, ratio }, session, ...(sized ? { laidAt } : {}), model: model.model, ...(limits?.messages !== undefined ? { most: limits.messages } : {}), ...(anchor !== undefined ? { anchor } : {}), ...(reporterTaskId !== undefined ? { reporterTaskId } : {}), ...(allowedPaths !== undefined ? { allowedPaths } : {}), ...(singleShotReader ? { singleShot: true as const } : {}), placeHolder, ...handed, ...(stand !== undefined ? { input } : {}), ...(compactAtClose !== undefined ? { compactAtClose } : {}) };
  }

  /**
   * Each item as it would be laid, by its name as written, where that is not its text: one given at
   * hand, its at-hand line (`.prompts/window.md`), or the door's where it came past the door, as the
   * window lays it. What a start is measured by, and what its record and its preview say of each
   * item's size.
   */
  async #laidTexts(items: readonly HandedText[], ratio: number): Promise<Map<string, string>> {
    const laid = new Map<string, string>();
    const windows = this.#d.windows;
    if (windows === undefined || !items.some((item) => item.atHand !== undefined)) return laid;
    const words = (await windows.words()).window;
    for (const item of items) {
      if (item.atHand === undefined) continue;
      const line = item.line ?? words.line("at_hand", { name: item.thing ?? `given:${marksOff(item.name)}`, tokens: tokensOf(item.text.trim(), ratio), ...(item.slice !== undefined ? { slice: item.slice } : {}), ...(item.title !== undefined ? { title: item.title } : {}), [item.thing !== undefined ? "prompt" : "given"]: true, ...(item.atHand.changed === true ? { changed: true } : {}) });
      if (line !== undefined) laid.set(item.name, line);
    }
    return laid;
  }

  /** An agent's fields as it and its caller are told them: whom it plays by the name a stretch of the run that plays the same was told (`name`, a stretch's own), never by the host's id its ref keeps. */
  #fields(ref: AgentRef, name?: string): Fields {
    const plays = name ?? (ref.plays !== undefined ? this.#d.shared?.names?.get(ref.plays) : undefined);
    return plays !== undefined ? { ...fieldsOf(ref), plays } : fieldsOf(ref);
  }

  /** What a definition's `opening:` names, found for the agent's moment (a stretch's, or its call's), each under its name as the definition writes it, so that its opening block finds it. */
  async #opened(definition: AgentDefinition, ref: AgentRef, moment: AttachMoment, own: Loaded, signal?: AbortSignal): Promise<Given> {
    const d = this.#d;
    const slice = d.slice?.bind(d);
    return attach({ signal, env: d.env, scope: d.trace.scope, lines: own.lines, most: d.perCall(), moment, ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...this.#sharedText() }, ref, definition.opening.map((name) => ({ ref: name, from: "opening" as const })));
  }

  /** How an item named `window:<name>` or `window:<name>/<part>` is found: as the agent given it may read that shared window, where the team was given the run's windows. */
  #sharedText(): { windows?: (name: string, part: string | undefined, reader: AgentRef) => Promise<string | undefined> } {
    const windows = this.#d.sharedWindows;
    return windows === undefined ? {} : { windows: (name, part, reader) => windows.text(reader, name, part) };
  }

  /** The lines a call's answer ends with for what was named and not handed over: each name nobody could give (a shared window it may not read, or none, apart), then each its caller could not hand on. */
  #lost(given: Given, fields: Fields, loaded: Loaded): string[] {
    const { words } = loaded;
    return [...given.missing.map((ref) => words(marksOff(ref).startsWith("window:") ? "missing_window" : "missing", { ...fields, ref })), ...given.withheld.map((ref) => words("withheld", { ...fields, ref }))].filter((line): line is string => line !== undefined);
  }

  /** An agent's compaction on Pi Durable (`4.86`): its own older calls, after the moment before compaction where a rule names its definition. None where the run compacts nothing. */
  #compactor(ref: AgentRef, model: AgentModel, connection: string, session: string, options: Omit<RunnerOptions, "loop">): RunCompactor | undefined {
    const d = this.#d;
    const compaction = d.compaction?.();
    if (compaction === undefined) return undefined;
    const rules = d.rules();
    return new RunCompactor({
      agent: ref,
      trace: d.trace,
      model,
      connection,
      session,
      terms: options.terms,
      texts: options.texts,
      budget: d.budget(),
      settings: compaction,
      parts: async () => {
        const [compacting, carried] = await Promise.all([d.guidance.part("compaction"), d.guidance.part("carried")]);
        return { compaction: template(compacting), carried: template(carried) };
      },
      ids: () => d.ids(),
      log: d.env.log,
      ended: (summary) => d.models.ended?.(d.trace.scope.user, summary),
      keep: (agent) => d.keep?.(agent),
      loop: (agent) => d.loops.own(agent),
      track: (entry) => d.track(entry),
      stopped: () => false,
      written: (summary, facts) => d.compacted?.(ref, summary, facts),
      ...(d.hooks !== undefined ? { hooks: d.hooks } : {}),
      before: (ctx) => {
        const saving = d.keep?.(ref, "save");
        return saveBeforeCompaction(ctx, { options, rules, saveCalls: compaction.saveCalls, ...(saving !== undefined ? { keep: saving } : {}), loop: (agent) => d.loops.own(agent), track: (entry) => d.track(entry), stopped: () => false });
      },
    });
  }

  /**
   * A fork of the agent whose call starts it (series 1.2's plan, its section 7.3): an instance of its
   * own definition, made with what it was made with (its model, its instructions and its tools, so
   * its opening block is the same), that starts from its request as it stands: its run's fixed
   * context, its own work up to and with the answer that made the call, each call of that answer
   * answered in the file's words (a provider needs every call answered), then its brief. So its
   * first request is the caller's last, byte for byte, up to the answer that made the call. It names
   * the caller's session to the provider's cache, and has a session, a file and a window of its own;
   * it plays whom its caller plays. Ready to start, or the answer that says why none can be.
   */
  async #fork(start: Start, ctx: ToolCtx, parent: ParentCall, loaded: Loaded, slot?: number, asyncSpec?: AsyncHelperSpec, launch?: Launch): Promise<Made | LoopToolResult> {
    const d = this.#d;
    const caller = this.#members.get(ctx.agent.id)?.runner ?? d.runnerOf?.(ctx.agent);
    const source = caller?.forkOf(ctx.callId);
    if (source === undefined) return answer(loaded.words("fork_none", { agent: start.agent }), true);
    const playsUser = await this.#playsUser(ctx.agent.definition, ctx.agent.plays);
    const forkRun: RunAs = {
      ways: d.job !== undefined ? (["fork", "job-helper"] as const) : (["fork"] as const),
      ...(start.for !== undefined ? { purpose: start.for } : {}),
      ...(playsUser ? { playsUser: true as const } : {}),
    };
    const definition = await d.guidance.definition(ctx.agent.definition, forkRun);
    if (definition === undefined) return answer(loaded.words("no_agent", { agent: ctx.agent.definition }), true);
    noteGeneralRun(definition, forkRun, {
      scope: d.trace.scope,
      at: d.trace.clock.now(),
      startedBy: ctx.agent,
      log: d.env.log,
      ...(d.recordGeneralRun !== undefined ? { record: d.recordGeneralRun } : {}),
    });
    const means = await d.means(definition.name, forkRun);
    const { connection } = means;
    let model: AgentModel;
    try {
      model = await d.models.agentModel(connection.choice);
    } catch (error) {
      d.env.log.warn("A sub-agent has no model to run on.", { agent: definition.name, error: error instanceof Error ? error.message : String(error) });
      return answer(loaded.words("no_model", { agent: definition.name, definition: definition.name }), true);
    }
    const number = (this.#numbers.get(definition.name) ?? 0) + 1;
    this.#numbers.set(definition.name, number);
    const ref: AgentRef = { id: `${definition.name}-${number}`, definition: definition.name, parent: ctx.agent.id, ...(d.job !== undefined ? { job: d.job } : {}), ...(ctx.agent.plays !== undefined ? { plays: ctx.agent.plays } : {}), ...laneOf(definition) };
    this.#definitions.set(ref.id, definition.name);
    this.#runs.set(ref.id, forkRun);
    // Its count of messages after its first answer is its definition's as the user's settings have it, as an instance's is.
    const { limits } = means;
    const fields = this.#fields(ref);
    // It holds everything its caller held that its fork scenario's rights permit, and is counted at its caller's connection's ratio.
    const callerTools = source.options.tools ?? [];
    const permittedNames = new Set(filterPermittedTools(d.hold(callerTools.map((t) => t.name)).tools, definition, { ...(d.registry !== undefined ? { registry: d.registry } : {}), played: ref.plays !== undefined }).map((t) => t.name));
    const rs = d.readerSettings?.() ?? DEFAULT_READER_SETTINGS;
    const isDisposableTask = start.keep !== true;
    if (isDisposableTask) this.#unkeptTasks.add(ref.id);
    const noReader = isDisposableTask && rs.inTasks === false;
    const filteredTools = callerTools.filter((t) => permittedNames.has(t.name) && (!noReader || (t.name !== "task" && t.name !== "delegate")));
    const tools = noReader ? gateToolSchemas(filteredTools, { reachesWindow: true, isReader: false, noReader: true }) : filteredTools;
    const ratio = (): number => d.trace.ratioOf(ref.id) ?? ratioOn(source.options.terms, source.options.connection);
    const canUse = (tool: { name: string; family: string; right?: string }): boolean => (!noReader || (tool.name !== "task" && tool.name !== "delegate")) && canUseTool(definition, tool, { ...(d.registry !== undefined ? { registry: d.registry } : {}), played: ref.plays !== undefined });
    const reachable = reachableName(tools, definition.outOfReach, (name) => d.hold([name]).tools[0], definition.toolStates, canUse);
    const doorFloor = noReader && rs.inlineTokens !== undefined && rs.inlineTokens > 0 ? rs.inlineTokens : undefined;
    const gate = d.gate(
      ref,
      parent,
      d.hold(tools.map((tool) => tool.name)).tools,
      ownOf(ratio, tools, reachable, (name) => d.hold([name]).tools[0], (name) => leavesOf(d.guidance.as(ctx.agent.definition), name)),
      doorFloor !== undefined ? { doorFloor } : undefined,
    );
    // What the piece attaches is handed beside its brief, through its door as any agent's is: at hand where it holds a window.
    const wanted: Wanted[] = start.attach.map((name) => ({ ref: name, from: "delegate" as const }));
    const slice = d.slice?.bind(d);
    const callers = d.windows?.of({ id: ctx.agent.id });
    const hands = await this.#hands(ctx.agent);
    const holds = tools.some((tool) => tool.name === "window") && d.windows !== undefined;
    const given = await attach({ signal: ctx.signal, env: d.env, scope: d.trace.scope, lines: loaded.lines, most: d.perCall(), moment: momentOf(start), ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...this.#sharedText(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(hands !== undefined ? { hands } : {}) }, ref, wanted);
    const attachments = await doored(gate, given.blocks.map((block) => handedText(block, undefined)), holds);
    const found: NamedText[] = [...attachments];
    const brief = loaded.brief?.render({ ...fields, fork: true, task: start.brief, attachments: headed(attachments), ...briefFields(start) }).text ?? joined([start.shared ?? "", start.brief, ...attachments.map((block) => block.text)]);
    const now = d.trace.clock.now();
    const briefMessage = placed(userMessage(joined([brief]), now), "brief");
    const answered = source.calls.map(({ id, tool }) => answeredCall(id, tool, loaded.words(id === ctx.callId ? "fork_here" : "fork_elsewhere", fields) ?? "", now));
    const session = d.ids();
    const rules = d.rules();
    const keep = d.keep?.(ref);
    const questions = d.questions?.();
    // Its window counts at its ratio, and rescues as every agent's does.
    const agentWindow = await d.windows?.open(ref, { session, placed: briefPlaced(briefMessage, found), ratio, rescue: rescueOf(gate, ref) });
    // Its brief as it is laid: each item given at hand a line in it.
    const briefLaid = agentWindow !== undefined ? await agentWindow.lay(briefMessage) : briefMessage;
    // Its caller's messages are told apart as its caller's are; its brief, by what it was handed.
    const own = partsOf({ given: found });
    const theirs = source.options.describe;
    const describe: DescribeMessage = (message, made) => (message === briefMessage || message === briefLaid || theirs === undefined ? own(message, made) : (theirs(message, made) ?? own(message, made)));
    // Its caller's loop is its caller's conversation, whose run is the call that starts it: a fork on it would wait on that call for good. It gets its own below.
    const { agent: _agent, session: _session, cacheSession, context: _context, channel: _channel, prefill: _prefill, point: _point, compaction: _compaction, gate: _gate, keep: _keep, stream: _stream, runEnd: _runEnd, afterMessage: _afterMessage, questions: _questions, atRunEnd: _atRunEnd, opening: callerOpening, judges: _judges, describe: _describe, operation: _operation, purpose: _purpose, canDefer: _canDefer, agentDeferred: _agentDeferred, deferred: _deferred, pauseClock: _pauseClock, loop: _loop, ...same } = source.options;
    const defer = d.deferred?.() === true;
    const options: Omit<RunnerOptions, "loop"> = {
      ...same,
      ...(callerOpening !== undefined ? { opening: { first: callerOpening.first, baseline: callerOpening.baseline, ...(callerOpening.notices !== undefined ? { notices: callerOpening.notices } : {}) } } : {}),
      ...(model.canDefer === true ? { canDefer: true } : {}),
      ...(connection.choice.deferred !== undefined ? { agentDeferred: connection.choice.deferred } : {}),
      ...(defer ? { deferred: true } : {}),
      ...(defer && d.pauseClock !== undefined ? { pauseClock: d.pauseClock } : {}),
      agent: ref,
      session,
      cacheSession: cacheSession ?? source.options.session,
      context: source.context,
      stream: rules.stream(ref),
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      ...(questions !== undefined ? { questions } : {}),
      gate,
      ...(keep !== undefined ? { keep } : {}),
      ...(d.atRunEnd !== undefined ? { atRunEnd: () => d.atRunEnd?.(ref, parent) ?? Promise.resolve(undefined) } : {}),
      operation: "task",
      ...(start.for !== undefined ? { purpose: start.for } : {}),
      describe: agentWindow !== undefined ? windowed(agentWindow, describe) : describe,
    };
    const compactor = this.#compactor(ref, model, connection.label, session, options);
    const modelWindow = model.limits.contextWindow?.tokens;
    const room = compactor !== undefined ? { ...(modelWindow !== undefined ? { window: modelWindow } : {}), reserve: compactor.terms.reserveTokens } : undefined;
    const point = agentWindow !== undefined ? agentWindow.point(room) : undefined;
    // Its first request holds everything its caller's did up to the call, its answers to the calls and its brief, which its run's point does not sum up: weighed whole, as every fresh start is, before its conversation is made.
    const tooLarge = this.#tooLarge(ref, definition.name, model.limits, () => firstRequestTokens(options, [...source.work, ...answered, briefLaid], ratio()), attachments, ratio(), loaded);
    if (tooLarge !== undefined) return tooLarge;
    const reports = this.#lost(given, fields, loaded);
    // On a seat it is a fork of its caller's conversation, which holds its caller's work up to the answer already: it starts from what follows. Asked apart from a seat's call, it is a conversation of its own, which starts from its caller's work as the fork sees it.
    let forked: WorkMaker | undefined;
    let reporterTaskId: TaskId | undefined;
    const loops = this.#loopsOf(ctx.agent.id);
    if (asyncSpec !== undefined && loops.asyncFork !== undefined) {
      const asyncForked = await loops.asyncFork(ctx.callId, asyncSpec.buildInput({ ref, helperSession: session, ...(options.cacheSession !== undefined ? { cacheSession: options.cacheSession } : {}), fork: true, reports }), asyncSpec.slot);
      if (asyncForked !== undefined) {
        forked = asyncForked.loop;
        reporterTaskId = asyncForked.reporterTaskId;
      }
    } else {
      forked = await loops.fork(ctx.callId, slot);
    }
    const loop = forked ?? (await loops.own(ref));
    const placeHolder: { gate?: () => { until: Promise<void> } | undefined } = {};
    const runner = new AgentRunner({
      ...options,
      ...await this.#hooks(options, loop, loops, parent,
        { launch, kept: start.keep === true, fork: true, reporterTaskId }),
      ...(point !== undefined ? { point } : {}),
      ...(compactor !== undefined ? { compaction: compactor } : {}),
      loop,
      placeAt: () => placeHolder.gate?.(),
    });
    // Each as it is laid, which is what it is measured by: one given at hand, its line; at its ratio.
    const enrolled = runnerControls(d.trace, { runner, connection, model, child: this.#children.get(ref.id) });
    if (enrolled) await enrolled;
    const laidText = await this.#laidTexts(attachments, ratio());
    return {
      ref,
      runner,
      given: given.blocks.map((block) => block.name),
      missing: given.missing,
      reports,
      sent: sentOf(attachments.map((item) => ({ name: item.name, text: laidText.get(item.name) ?? item.text })), wanted, ratio()),
      found,
      limits: model.limits,
      again: new Map(),
      ...(holds && agentWindow !== undefined ? { holds: true } : {}),
      door: { gate, ratio },
      session,
      cacheSession: options.cacheSession,
      model: model.model,
      start: { messages: forked !== undefined ? [...answered, briefLaid] : [...source.work, ...answered, briefLaid] },
      ...(limits?.messages !== undefined ? { most: limits.messages } : {}),
      ...(reporterTaskId !== undefined ? { reporterTaskId } : {}),
      placeHolder,
    };
  }

  /**
   * Where a fresh start of an agent of the team is weighed (§10.5), whatever its kind: a helper, a
   * fork, a job's first agent, a standing session's piece, a talk's agent, before it is made. `size`
   * is its first request by the one count of a first request (`firstRequestTokens`): the request that
   * will be sent, a fork's inherited work among it. Its room is its model's window less the reserve
   * for its reply (`#roomOf`). Past it, nothing starts, and the answer tells its caller the sizes, to
   * decide (`#sizeRefusal`); undefined where it fits, or its model's window is not known.
   */
  #tooLarge(ref: AgentRef, name: string, limits: ModelLimits, size: () => number, attachments: readonly NamedText[], ratio: number, loaded: Loaded): LoopToolResult | undefined {
    const room = this.#roomOf(limits);
    if (room === undefined) return undefined;
    const start = size();
    if (start <= room) return undefined;
    return { ...answer(this.#sizeRefusal(ref, name, start, room, attachments, ratio, loaded), true), details: { tooLarge: { start, room } } };
  }

  /**
   * The room a start of an agent that goes on from earlier work (a helper continued or gone on with,
   * a job's or a talk's agent, a standing session's piece) is weighed against as its first request is
   * about to go, once its run's point did what it does (`WorkOptions.room`), and the words that
   * refuse it there (`#sizeRefusal`); none where its model's window is not known.
   */
  #room(ref: AgentRef, name: string, limits: ModelLimits | undefined, attachments: readonly NamedText[], ratio: () => number, loaded: Loaded): WorkOptions["room"] {
    const room = limits === undefined ? undefined : this.#roomOf(limits);
    return room === undefined ? undefined : { tokens: room, refused: (start) => this.#sizeRefusal(ref, name, start, room, attachments, ratio(), loaded) };
  }

  /** An agent's room: its model's window less the reserve for its reply; undefined where its model's window is not known. */
  #roomOf(limits: ModelLimits): number | undefined {
    const window = limits.contextWindow?.tokens;
    return window === undefined || window <= 0 ? undefined : window - (this.#d.compaction?.()?.reserveTokens ?? 0);
  }

  /** The words of a start refused for its size (`too_large`), with the size it came to, its room and each thing handed to it by name with its size; the log says so. One refusal for every start, before it is made or as its first request is about to go. */
  #sizeRefusal(ref: AgentRef, name: string, start: number, room: number, attachments: readonly NamedText[], ratio: number, loaded: Loaded): string {
    this.#d.env.log.info("A sub-agent was not started: what it starts with would not fit its model.", { agent: ref.id, size: start, room });
    return loaded.words("too_large", { agent: name, size: start, room, attachments: attachments.map((block) => ({ name: block.name, tokens: tokensOf(block.text, ratio) })) }) ?? "";
  }

  /** The characters to a token an agent of the run is counted at, as its runner counts it; one with no runner of the run's, its definition's setting. */
  #ratioOf(agent: AgentRef): number {
    return this.#d.trace.ratioOf(agent.id) ?? this.#d.terms().charsPerToken;
  }

  /**
   * The answer to a `task` call: how many of its pieces were started, then for each piece in the
   * order asked why it was not started, or its receipt: a line of what it used and where its whole
   * answer is, then how it came back, cut to `tools.taskReceiptTokens`. Every whole answer is kept in
   * one file of the turn's `cache/task/` (the session's for a run with no turn), each under its
   * heading, which the answer names (`kept`) and each receipt by its lines. Where that file cannot be
   * written, or the caller cannot read it (`#reads`), each receipt holds its piece's whole answer. `alone`: the pieces were to share a notes
   * file and no place was there for one, which the answer says after its count.
   */
  async #receipts(pieces: readonly Piece[], ctx: ToolCtx, folder: string, loaded: Loaded, alone: boolean): Promise<LoopToolResult> {
    const d = this.#d;
    const { words } = loaded;
    const ratio = this.#ratioOf(ctx.agent);
    const lines: string[] = [];
    const wholes = pieces.map((one) => {
      const handle = one.made?.ref.id ?? one.handle ?? one.sessionHandle ?? (one.session !== undefined ? addressOf(one.session.to.key) : undefined);
      if (one.result === undefined || handle === undefined) return undefined;
      const text = joined([resultText(one.result), ...(one.result.reports ?? [])]);
      if (lines.length > 0) lines.push("");
      lines.push(words("piece_heading", { agent: handle, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}) }) ?? handle, "");
      const from = lines.length + 1;
      lines.push(...text.split("\n"));
      return { text, from, to: lines.length };
    });
    let kept: string | undefined;
    if (lines.length > 0) {
      const path = `${folder}cache/task/${fileName(ctx.callId)}.md`;
      const failed = "A task's answers could not be kept whole; each receipt holds its piece's whole answer.";
      try {
        const written = await d.env.files.write(d.trace.scope, path, { op: "write", text: `${lines.join("\n")}\n` }, "harness");
        if (written.status === "written") kept = written.path;
        else d.env.log.warn(failed, { path, status: written.status });
      } catch (error) {
        d.env.log.warn(failed, { path, error: error instanceof Error ? error.message : String(error) });
      }
    }
    // The receipts name the file, and are cut, only where the caller can read it (`#reads`); where it cannot, each receipt holds its piece's whole answer, and the file is kept for the user and the record.
    const named = kept !== undefined && (await this.#reads(ctx.agent, kept)) ? kept : undefined;
    const most = named === undefined ? undefined : d.receiptTokens?.();
    const started = wholes.filter((whole) => whole !== undefined).length;
    const said: string[] = [words("task", { count: pieces.length, started }) ?? "", ...(alone ? [words("notes_none") ?? ""] : [])];
    pieces.forEach((one, at) => {
      const whole = wholes[at];
      const handle = one.made?.ref.id ?? one.handle ?? one.sessionHandle ?? (one.session !== undefined ? addressOf(one.session.to.key) : undefined);
      const name = one.piece.name !== undefined ? { name: one.piece.name } : {};
      const where = named !== undefined && whole !== undefined ? { file: named, from: whole.from, to: whole.to, tokens: tokensOf(whole.text, ratio) } : {};
      // A session's piece: what the session said, as its receipt, with no account of its work, which is its own.
      if (whole !== undefined && handle !== undefined && (one.session !== undefined || one.sessionHandle !== undefined)) {
        const shown = most === undefined ? whole.text : receiptOf(whole.text, charsFor(most, ratio));
        said.push(joined([words("piece_session", { agent: handle, ...name, ...where, ...(shown.length < whole.text.length ? { cut: true, shown: tokensOf(shown, ratio) } : {}) }) ?? "", shown]));
        return;
      }
      if (whole === undefined || handle === undefined || one.outcome === undefined) {
        said.push(one.why !== undefined ? (words("piece_not_started", { agent: one.agent, ...name, why: one.why }) ?? one.why) : (words("piece_stopped", { agent: one.agent, ...name }) ?? ""));
        return;
      }
      const shown = most === undefined ? whole.text : receiptOf(whole.text, charsFor(most, ratio));
      const used = one.outcome.usage;
      const line = words("piece", {
        agent: handle,
        ...name,
        calls: used.calls,
        // What it sent holds what the provider's cache answered and kept of it (`Usage.input`): counted once.
        sent: used.input,
        written: used.output,
        ...where,
        ...(shown.length < whole.text.length ? { cut: true, shown: tokensOf(shown, ratio) } : {}),
      });
      said.push(joined([one.notice ?? "", line ?? "", shown]));
    });
    const asked = pieces.some((one) => one.outcome?.status === "asked" || one.result?.marks?.includes(QUESTION_MARK) === true);
    const text = said.filter((part) => part !== "").join("\n\n");
    return {
      content: text === "" ? [] : [{ type: "text", text }],
      ...(started === 0 ? { error: true as const } : {}),
      ...(asked ? { marks: [QUESTION_MARK] } : {}),
      ...(kept !== undefined ? { kept } : {}),
      details: { task: pieces.map((one) => ({ agent: one.made?.ref.id ?? one.handle ?? one.sessionHandle ?? (one.session !== undefined ? addressOf(one.session.to.key) : one.agent), ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: one.outcome?.status ?? ((one.session !== undefined || one.sessionHandle !== undefined) && one.result !== undefined ? "said" : "not_started") })) },
    };
  }

  /**
   * Whether `agent` can read the file at `path`, so that an answer kept there may be cut: its file
   * places reach it (`keptReaches`), and it holds `file_read`, or `tool_use` with the file tools'
   * family not out of its reach (§6.8).
   */
  async #reads(agent: AgentRef, path: string): Promise<boolean> {
    const d = this.#d;
    const [definition, places] = await Promise.all([d.guidance.definition(agent.definition, this.runOf(agent.id)), d.env.files.places(d.trace.scope, agent)]);
    const tools = definition?.tools ?? [];
    const holds = tools.includes(FILE_READ) || (tools.includes(TOOL_USE) && !(definition?.outOfReach ?? []).includes(FILES_FAMILY));
    return holds && keptReaches(places, path);
  }

  /**
   * A `delegate` or `agent_message` call's answer as its caller is given it. An answer longer than
   * `tools.answerReceiptTokens` is kept whole in the turn's `cache/answers/<call>.md` (the session's
   * for a run with no turn), which the result names (`kept`); where the caller can read that file
   * (`#reads`), the call answers with its `answered` line, a receipt (what the agent used, the
   * file's lines and tokens, where the rest is read from) and the answer cut to the setting, as a
   * piece's is; elsewhere whole. A question, an end with no answer, a short answer, every answer
   * where the setting is `~`, and one whose file could not be written come back as they came.
   */
  async #receipted(ref: AgentRef, outcome: AgentOutcome, result: LoopToolResult, caller: { agent: AgentRef; callId: string }, loaded: Loaded): Promise<LoopToolResult> {
    const d = this.#d;
    const most = d.answerReceiptTokens?.();
    if (outcome.status !== "done" || most === undefined) return result;
    const ratio = this.#ratioOf(caller.agent);
    const text = outcome.text;
    const shown = receiptOf(text, charsFor(most, ratio));
    if (shown.length >= text.length) return result;
    const places = await d.env.files.places(d.trace.scope);
    const path = `${places.turn ?? places.session}cache/answers/${fileName(caller.callId)}.md`;
    const failed = "An agent's answer could not be kept whole; its caller is given it whole.";
    let kept: string | undefined;
    try {
      const written = await d.env.files.write(d.trace.scope, path, { op: "write", text: text.endsWith("\n") ? text : `${text}\n` }, "harness");
      if (written.status === "written") kept = written.path;
      else d.env.log.warn(failed, { path, status: written.status });
    } catch (error) {
      d.env.log.warn(failed, { path, error: error instanceof Error ? error.message : String(error) });
    }
    if (kept === undefined) return result;
    if (!(await this.#reads(caller.agent, kept))) return { ...result, kept };
    const whole = text.split("\n");
    const cut = shown.split("\n");
    // The line the rest begins on: the one after the last shown, or the first where only a part of it is shown.
    const next = whole[cut.length - 1]?.trimEnd() === cut.at(-1) ? cut.length + 1 : cut.length;
    const fields = this.#fields(ref);
    const used = outcome.usage;
    const line = loaded.words("receipt", { ...fields, calls: used.calls, sent: used.input, written: used.output, file: kept, from: 1, to: whole.length, tokens: tokensOf(text, ratio), shown: tokensOf(shown, ratio), next });
    return { ...result, content: [{ type: "text", text: joined([loaded.words("answered", fields) ?? "", line ?? "", shown]) }], kept };
  }

  /**
   * What a start would hand over (`preview`), starting nobody: name by name, each with its size in
   * tokens by RPH's own estimate and who named it, what nobody could give, and what the call leaves
   * out of its definition's list. No handle is taken, no session opened and nothing traced; the host
   * is asked for its views' text as for a start, marked a preview, so it keeps no list. `as`: a
   * sub-agent's start, or a job's agent's, the first of its definition in a run of its own.
   */
  async preview(asked: DelegateCall, ctx: ToolCtx, as: "sub" | "job"): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const person = this.#personOwn(ctx, asked.agent, asked.plays, words);
    if ("refused" in person) return answer(person.refused, true);
    const call: DelegateCall = { ...asked, agent: person.agent, ...(person.plays !== undefined ? { plays: person.plays } : {}) };
    const playsUser = await this.#playsUser(call.agent, call.plays);
    const previewRun: RunAs = {
      ways: as === "job" ? (["job"] as const) : ([d.job !== undefined ? "job-helper" : "helper"] as const),
      ...(call.for !== undefined ? { purpose: call.for } : {}),
      ...(playsUser ? { playsUser: true as const } : {}),
    };
    const definition = await d.guidance.definition(call.agent, previewRun);
    if (definition === undefined) return answer(words("no_agent", { agent: call.agent }), true);
    // The agent a start would make, under the handle it would take, which stays free.
    const number = as === "job" ? 1 : (this.#numbers.get(definition.name) ?? 0) + 1;
    const ref: AgentRef = { id: `${definition.name}-${number}`, definition: definition.name, parent: ctx.agent.id, ...(as === "sub" && d.job !== undefined ? { job: d.job } : {}), ...(call.plays !== undefined ? { plays: call.plays } : {}), ...laneOf(definition) };
    const wanted = await this.#wanted(definition, call, previewRun);
    const slice = d.slice?.bind(d);
    const hands = await this.#hands(ctx.agent);
    // A name of the caller's own window is measured as a start hands it over: as the caller's window holds it.
    const callers = d.windows?.of({ id: ctx.agent.id });
    // What it would be given at hand is measured as it would be laid, where it would hold `window`.
    const holds = definition.tools.includes("window") && d.windows !== undefined;
    const slices = d.slices?.bind(d);
    const given = await attach({ signal: ctx.signal, env: d.env, scope: d.trace.scope, lines: loaded.lines, most: d.perCall(), moment: { ...momentOf(call), preview: true }, ...(slice !== undefined ? { slice } : {}), ...(holds && slices !== undefined ? { slices } : {}), ...(holds ? { atHand: true as const } : {}), ...this.#draft(), ...this.#sharedText(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(hands !== undefined ? { hands } : {}) }, ref, wanted.list);
    // Measured as the agent it would make would be laid them: at the ratio its connection's reports show.
    const ratio = ratioOn(d.terms(), (await d.means(definition.name, previewRun)).connection.label);
    const laidText = await this.#laidTexts(given.blocks.map((block) => handedText(block, undefined)), ratio);
    // Each name once, as a start hands it: one named twice, under whoever named it first; one that gives each slice of a kind, all of them.
    const seen = new Set<string>();
    const items = wanted.list.flatMap((item) => {
      if (seen.has(item.ref)) return [];
      seen.add(item.ref);
      const found = given.blocks.filter((block) => (block.of ?? block.name) === item.ref);
      const tokens = found.length === 0 ? undefined : found.reduce((sum, block) => sum + tokensOf(laidText.get(block.name) ?? block.text, ratio), 0);
      return [{ ref: item.ref, from: item.from === "delegate" ? "caller" : item.from, ...(tokens !== undefined ? { tokens } : {}) }];
    });
    const tokens = items.reduce((sum, item) => sum + (item.tokens ?? 0), 0);
    const head = words("preview", { agent: definition.name, tokens, ...(call.for !== undefined ? { for: call.for } : {}), ...(wanted.unknown && call.for !== undefined ? { unknown: true, ...purposeFields(definition, call.for) } : {}) });
    const withheld = new Set(given.withheld);
    const rows = items.map((item) => (withheld.has(item.ref) ? words("preview_withheld", { ref: item.ref }) : item.tokens === undefined ? words("preview_missing", { ref: item.ref }) : words("preview_item", { ref: item.ref, tokens: item.tokens, [item.from]: true })));
    const left = wanted.left.map((ref) => words("preview_left", { ref }));
    const text = [head, ...rows, ...left].filter((line): line is string => line !== undefined && line !== "").join("\n");
    return said(text, { details: { preview: true, agent: definition.name, ...(call.for !== undefined ? { for: call.for } : {}), items, ...(wanted.left.length > 0 ? { left: wanted.left } : {}) } });
  }

  /** A read of the run's guidance kept by the watches (`Watches.fresh`): read again only where they say a file changed; read every time where there are none, or no chat. */
  #kept<T>(read: () => Promise<T>): () => Promise<T> {
    const scope = this.#d.trace.scope;
    const watches = this.#d.watches;
    return watches !== undefined && scope.chat !== undefined ? watches.fresh({ user: scope.user, chat: scope.chat, session: scope.session }, read) : read;
  }

  /**
   * What a start hands over by name: its definition's list for the purpose the call names (`given:`
   * where it names none, or one its definition does not have), less the names the call leaves out;
   * then what the call attaches, and each file pinned for it.
   */
  async #wanted(definition: AgentDefinition, call: DelegateCall, run?: RunAs): Promise<Handed> {
    const d = this.#d;
    const purpose = givenFor(definition, call.for);
    const leave = new Set((call.leave ?? []).map((name) => name.trim()));
    const named = purpose.names.filter((name) => !leave.has(name));
    const list: Wanted[] = [...named.map((ref) => ({ ref, from: "definition" as const })), ...call.attach.map((ref) => ({ ref, from: "delegate" as const })), ...(await pinsOf(d.guidance, definition.name, d.env.log, run))];
    return { list, named, left: purpose.names.filter((name) => leave.has(name)), unknown: purpose.unknown };
  }

  /**
   * A standing session's agent for one stretch of its work (`StretchTeam.make`), made as the agent
   * the user talks with is (no brief, so no frame: what its definition gives it is its fixed
   * context, its inbox's words its work), standing where a lead stands (no member of the team above
   * it, so its helpers stand at the first level of `limits.turn.depth`), on the stretch's loop, its
   * opening and tools made now, its window opened through `stretchWindows` as its start kept it, and
   * its definition's `opening:` and `given:` items (for its purpose, less what it leaves out) found
   * for the stretch's moment (`AttachMoment.stretch`: an item written `first:` only on its first).
   * Its ref is its handle and its session's key; it plays the host's id, its body's `{{plays}}` the
   * name. It runs its definition's `run-start` and `run-end` rules, as every run of an agent does.
   * Who woke it is where its `ask_author` goes. A writer's stretch is laid the turn's prompt, with the
   * preset's sampling and prefilled start, before its work at each request (`StretchInput.fixed`),
   * kept in neither its conversation nor its record's view, and streams where `channel` says.
   */
  async stretch(input: StretchInput): Promise<MadeStretch | LoopToolResult> {
    const d = this.#d;
    const call: Start = { agent: input.definition, brief: "", attach: [], ...(input.purpose !== undefined ? { for: input.purpose } : {}), ...(input.leave !== undefined ? { leave: input.leave } : {}), ...(input.plays !== undefined ? { plays: input.plays.id } : {}) };
    const standing = {
      key: input.key,
      ...(input.plays !== undefined ? { name: input.plays.name, ...(input.plays.user === true ? { playsUser: true as const } : {}) } : {}),
      ...(input.asJob === true ? { asJob: true as const } : {}),
      first: input.stretch.first,
      ...(input.stretch.since !== undefined ? { since: input.stretch.since } : {}),
      ...(input.stretch.sinceAt !== undefined ? { sinceAt: input.stretch.sinceAt } : {}),
      window: input.window,
      ...(input.held !== undefined ? { held: input.held } : {}),
      ...(input.rules !== undefined ? { rules: input.rules } : {}),
      ...(input.fixed !== undefined ? { fixed: input.fixed } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      ...(input.warmBetween !== undefined ? { warmBetween: input.warmBetween } : {}),
      ...(input.inboxPart !== undefined ? { inboxPart: input.inboxPart } : {}),
      ...(input.onExternalSaid !== undefined ? { onExternalSaid: input.onExternalSaid } : {}),
      ...(input.weighty === true ? { weighty: true as const } : {}),
      ...(input.woke?.window !== undefined ? { wakingWindow: input.woke.window } : {}),
      ...(input.closedScenes !== undefined ? { closedScenes: input.closedScenes } : {}),
      ...(input.reply !== undefined ? { reply: input.reply } : {}),
    };
    const made = await this.#make(call, { session: input.session, id: input.handle, operation: "stretch", loop: input.loop, ...(input.parent !== undefined ? { parent: input.parent } : {}), ...(input.purpose !== undefined ? { purpose: input.purpose } : {}), standing }, await this.#load());
    if (!("runner" in made)) return made;
    this.#stretches.set(made.ref.id, { key: input.key, ...(input.stretch.id ? { stretch: input.stretch.id } : {}), ...(input.woke !== undefined ? { woke: input.woke } : {}), loops: input.loops });
    const handles = d.shared?.handles;
    if (handles !== undefined) {
      const taken = handles.get(input.key) ?? [];
      if (!taken.includes(made.ref.id)) taken.push(made.ref.id);
      handles.set(input.key, taken);
    }
    d.gauge?.(made.ref, made.limits);
    d.session?.(made.ref, "standing", input.parent, made.laidAt, made.runner.conversation);
    // Its first request, the work its conversation goes on from and its input among it, is weighed as it is about to go, once its run's point did what it does; refused there, its input is taken out of its work, and its words go back to its inbox.
    const room = this.#room(made.ref, made.ref.definition, made.limits, [], () => this.#ratioOf(made.ref), await this.#load());
    return { ref: made.ref, runner: made.runner, given: made.given, missing: made.missing, sent: made.sent, handed: made.handed?.text ?? "", items: made.handed?.items ?? {}, ...(made.input !== undefined ? { input: made.input } : {}), ...(made.compactAtClose !== undefined ? { compactAtClose: made.compactAtClose } : {}), ...(input.warmBetween !== undefined ? { warmAfter: true } : {}), ...(room !== undefined ? { room: { ...room, added: "start" as const } } : {}) };
  }

  withSpeech(ctx: LoopToolCtx, run: () => Promise<LoopToolResult>) {
    return this.#d.speech?.enter?.(ctx, run) ?? run();
  }

  async playerRight(ctx: LoopToolCtx) {
    const speaker = await this.#d.guidance.definition(ctx.agent.definition, this.runOf(ctx.agent.id));
    return speaker && rightState(speaker, "speak");
  }

  /** The player's private question service runs on this exact Pi tool task. */
  async player(ctx: LoopToolCtx): Promise<PlayerCaller | undefined> {
    const { guidance } = this.#d;
    const speech = this.#d.speech ?? this.#d.playerSpeech;
    if (!speech || !ctx.pi) return;
    const { api } = ctx.pi;
    const actor = await speech.actor(ctx);
    const withdraw = async () => {
      if (isPlayerCheckpoint(api.checkpoint)) {
        await this.#unparkAway(api.taskId, true);
        await speech.recover(api.taskId, api.checkpoint, "withdrawn");
      }
      return undefined;
    };
    if (!actor) return withdraw();
    const { scope, checkpoint, agent, run } = actor;
    const [speaker, conflict, moves, loaded, notices] = await Promise.all([
      guidance.definition(agent.definition, this.runOf(agent.id)), guidance.definition("player"), guidance.moved(),
      this.#load(agent.definition), guidance.as(agent.definition).part("tool-notices"),
    ]);
    const op = actor.op ?? digest([execution(scope), checkpoint, api.taskId, run, agent.id, ctx.callId, "spoke"]);
    // A crash can leave the opening commit without a park checkpoint.
    const owner = digest(actor.participant ? [op, scope, agent, actor.participant] : [op, scope, agent]);
    if (await api.memo("rph.player.actor", owner, ctx.pi.context) !== owner) return withdraw();
    if (actor.participant && actor.op) {
      const id = playerQuestionId(scope, api.taskId);
      if (await api.memo("rph.player.question", id, ctx.pi.context) !== id) return withdraw();
    }
    let attachments: SpeechProof["attachments"] = [];
    return {
      scope, op, speaker, reserved: !conflict && moves.definition("player") === "player" && !moves.formerly("player").length,
      notices: (key, fields) => notices?.format === "lines" ? notices.line(key, fields) : undefined,
      words: loaded.words,
      handed: async (refs, text) => {
        const found = await this.#handed({ text, attach: refs, wait: false, wake: false, urgent: false }, agent, ctx, loaded);
        attachments = found.attached.map(({ name, text }) => ({ name, digest: digest(text) }));
        return found;
      },
      deliver: (tx, delivery) => speech.deliver(tx, actor, {
        scope, agent, run, checkpoint, call: ctx.callId, task: api.taskId, conversation: api.conversationId,
        target: "@player", binding: delivery.binding, attachments, input: digest(delivery.event),
        content: digest(delivery.event.text), waits: delivery.event.wait, participant: actor.participant, op: actor.op,
      }, delivery),
      withdraw: async (task, cp) => { await speech.recover(task, cp, "withdrawn"); },
      projected: async task => { await speech.project(actor, task); },
      current: () => actor.current(),
      spoke: event => {
        if (actor.current()) this.#d.trace.event(agent, this.#members.get(agent.id)?.parent, event);
      },
      answered: text => speech.answered?.(this.#d.trace, actor, ctx.callId, text),
      away: (task, cp) => {
        this.#questions.set(task, cp);
        this.#parkAway(task, ctx, "say");
      },
      back: task => this.#unparkAway(task),
    };
  }

  /**
   * `say` (release 1.2.2's design, section 6.2): words to a standing session (`@<key>`, or
   * `@<definition>:<words>` routed as `delegate`'s `plays` is), or into a shared window by its name,
   * with what goes with them found now. Each speaker speaks to whom its definition's `speak` lets it
   * (a whole file's `speaks:`, absent: every session, and every window it is a member of); a one-off
   * helper only into windows. A session or a window named by a name that moved is the new one.
   * To a session they wake it unless `wake` is false; into a window they go to its owner and its
   * writers as payloads unless `wake` is true. With `wait`, the call answers with what came of them.
   */
  async say(asked: SayCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && isParkedSayCheckpoint(pi.api.checkpoint)) return this.#wakeParkedSay(pi.api.checkpoint, ctx, pi);
    const d = this.#d;
    const call: SayCall = { ...asked, to: (await d.guidance.moved()).address(asked.to) };
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const scope = this.#chat();
    const standing = d.standing;
    if (call.to === "" || scope === undefined || standing === undefined) return answer(words("said_off", { to: call.to, no_session: true }), true);
    const target = targetOf(call.to);
    const speaker = await d.guidance.definition(ctx.agent.definition, this.runOf(ctx.agent.id));
    const refused = (to: string, closed?: DefinitionKeySource): LoopToolResult => {
      if (closed !== undefined) return answer(words("speaks", { to, closed: true, file: closed.path, level: closed.level }), true);
      const speaks = speaker === undefined ? [] : permittedNames(speaker, "speak");
      return answer(words("speaks", { to, speaks, ...(speaks.length > 0 ? { listed: true } : {}) }), true);
    };
    const wait = call.wait === true;
    const urgent = call.urgent === true;
    const purpose = { ...(call.for !== undefined ? { purpose: call.for } : {}), ...(call.leave !== undefined ? { leave: call.leave } : {}) };
    const onBehalfOf = this.#members.has(ctx.agent.id) ? this.#starterKey(ctx.agent) : undefined;
    if ("window" in target) {
      if (speaker !== undefined) {
        const perm = await speakPermission(speaker, [target.window]);
        if (!perm.allowed) return refused(target.window, perm.closed);
      }
      return this.#intoWindow(target.window, { text: call.text, attach: call.attach, ...(call.hear !== undefined ? { hear: call.hear } : {}), wait, wake: call.wake !== false, urgent, ...(onBehalfOf !== undefined ? { onBehalfOf } : {}), ...purpose }, ctx, scope, standing, loaded);
    }
    const resolved = await this.#resolve(standing, scope, target.session.definition, target.session.words, ctx.agent, ctx.callId, true);
    // A name the host finds nobody for reaches no session, and none is made for it.
    if (resolved !== undefined && "nobody" in resolved) return answer(words("said_off", { to: call.to, no_session: true, ...(resolved.near !== undefined ? { near: listOnce(resolved.near) } : {}) }), true);
    const key = resolved?.key ?? target.session.written;
    if (key === ctx.agent.key) return answer(words("said_self", { to: addressOf(key) }), true);
    const speakCheck = await this.#speaks(speaker, call.to, key, scope, standing);
    if (!speakCheck.allowed) return refused(call.to, speakCheck.closed);
    const to: Reached = resolved ?? { key };
    const ancestorKey = this.#ancestorStandingKey(ctx.agent);
    const downgradeWait = wait && ancestorKey !== undefined && key === ancestorKey;
    const effectiveWait = downgradeWait ? false : wait;
    const effectiveWake = downgradeWait ? false : call.wake !== false;
    if (call.for === "owed" && call.wake !== false && d.oweFor !== undefined) {
      const reader = await this.#sessionRef(to);
      const { allowedRefs, notLaid } = await this.#checkPlayedAttachments(call.attach, reader, to.plays?.name ?? reader.plays ?? "", ctx.agent, scope);
      const notLaidNotices = notLaid.length > 0 ? [words("said_not_laid", { to: addressOf(key), refs: listOnce(notLaid), one: notLaid.length === 1 }) ?? ""].filter((l) => l !== "") : [];
      // Pi may replay this very tool before it has committed its answer. Reserve the job's
      // identity in the invocation *before* admission, even if its first write outlives the call.
      const prior = await pi?.api.memo<string>("rph.owed.job", pi.context);
      const id = prior ?? (pi === undefined ? d.ids() : await pi.api.memo("rph.owed.job", d.ids(), pi.context));
      if (prior === undefined) {
        d.trace.event(ctx.agent, undefined, { kind: "spoke", to: key, text: call.text, ...(call.attach.length > 0 ? { attach: [...call.attach] } : {}), wait: effectiveWait, wake: true, urgent, callId: ctx.callId });
      } else {
        const refusal = await pi?.api.memo<string>("rph.owed.refusal", pi.context);
        if (refusal !== undefined) return answer(refusal, true);
      }
      const owed = await d.oweFor({ id, replay: prior !== undefined, to: key, ...(resolved?.plays !== undefined ? { plays: resolved.plays.name } : {}), text: call.text, attach: allowedRefs, ...(call.leave !== undefined ? { leave: call.leave } : {}), ...(effectiveWait ? { wait: true } : {}) }, ctx);
      if ("error" in owed) {
        await pi?.api.memo("rph.owed.refusal", owed.error, pi.context);
        return answer(owed.error, true);
      }
      const meta = notLaidNotices.length > 0 ? { notices: notLaidNotices } : undefined;
      if (effectiveWait && owed.waitDone !== undefined) return this.#sayAnswer(await owed.waitDone, addressOf(key), [], loaded, meta);
      return this.#sayAnswer({ kind: "given", item: owed.item, became: owed.became }, addressOf(key), [], loaded, meta);
    }
    const spoken: Spoken = { address: call.to, text: call.text, attach: call.attach, wait: effectiveWait, wake: effectiveWake, urgent, ...(onBehalfOf !== undefined ? { onBehalfOf } : {}), ...purpose };
    if (effectiveWait && pi !== undefined && standing.prepareParkedSay !== undefined) {
      return this.#tellParked(to, await this.#sessionRef(to), spoken, ctx, scope, standing, loaded, pi, "say");
    }
    const { answer: back, reports, notices } = await this.#tell(to, await this.#sessionRef(to), spoken, ctx, scope, standing, loaded);
    return this.#sayAnswer(back, addressOf(key), reports, loaded, notices.length > 0 ? { notices } : undefined);
  }

  /**
   * `listen`: the words said to the caller, or into the shared windows it owns or writes (every one
   * of them, or those `from` names), that it has not heard: from whom `from` names, and waiting
   * until the sessions `until` names are idle. A lead's or a job's first agent's waits on what its
   * run woke (its cause); a stretch's and a helper's on what was said to it. While it waits, its
   * place among the agents at once is another's.
   */
  async listen(call: ListenCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const scope = this.#chat();
    const standing = d.standing;
    if (scope === undefined || standing === undefined) return answer(words("listen_none"));
    const pi = (ctx as LoopToolCtx).pi;
    const saved = pi?.api.checkpoint;
    if (d.speech || (isParkedListenCheckpoint(saved) && saved.authenticated)) {
      const actor = await d.speech?.actor(ctx as LoopToolCtx);
      const binding = actor && digest([actor.scope, actor.run, actor.agent, actor.checkpoint,
        ...(actor.participant ? [actor.participant] : []), ctx.callId, call]);
      if (!pi || !actor || !binding || (isParkedListenCheckpoint(saved) && (!saved.authenticated ||
          !await d.speech?.listening(ctx as LoopToolCtx, saved, actor))) ||
          await pi.api.memo("rph.listen.actor", binding, pi.context) !== binding || !actor.current()) {
        if (pi) await this.#unparkAway(pi.api.taskId, true);
        return answer(words("listen_none"), true);
      }
    }
    const first = !this.#members.has(ctx.agent.id) && !this.#stretches.has(ctx.agent.id);
    const cause = first ? d.cause?.() : undefined;

    const ancestorKey = this.#ancestorStandingKey(ctx.agent);
    if (pi !== undefined && standing.pollListen !== undefined) {
      let from: SessionKey[];
      let until: SessionKey[];
      let untilHelpers: string[];
      let windows: string[];
      let unfound: string[];
      let seq: number;
      let explicitUntilFiltered = false;
      if (isParkedListenCheckpoint(pi.api.checkpoint)) {
        const cp = pi.api.checkpoint;
        const woke = await pi.api.readSignal(HEARD_SIGNAL, `heard:${cp.seq}`, pi.context);
        if (woke?.kind === "value" && woke.value.asked !== undefined) {
          await this.#unparkAway(pi.api.taskId);
          const asked = woke.value.asked;
          if (asked.window && d.speech && !["owner", "writer"].includes(d.sharedWindows?.role(ctx.agent, asked.window) ?? "")) {
            return answer(words("listen_none"), true);
          }
          const who = this.#members.has(asked.by) ? asked.by : addressOf(asked.by);
          return said(joined([words("said_asked", { agent: who, ...(asked.window !== undefined ? { window: asked.window } : {}) }) ?? "", asked.words]), { marks: [QUESTION_MARK] });
        }
        from = cp.from;
        until = ancestorKey !== undefined ? cp.until.filter((k) => k !== ancestorKey) : cp.until;
        untilHelpers = cp.untilHelpers ?? [];
        windows = cp.windows.filter(name => ["owner", "writer"].includes(d.sharedWindows?.role(ctx.agent, name) ?? ""));
        if (call.from.length && !from.length && !windows.length) {
          await this.#unparkAway(pi.api.taskId);
          return answer(words("listen_none"));
        }
        unfound = cp.unfound;
        seq = cp.seq + 1;
      } else {
        const nobody: { who: string; near?: string[] }[] = [];
        const sessions = async (names: readonly string[]): Promise<SessionKey[]> =>
          (
            await Promise.all(
              names.map(async (name) => {
                const target = targetOf(name);
                if (!("session" in target)) return [];
                const resolved = await standing.resolve(scope, target.session.definition, target.session.words);
                if (resolved === undefined || "nobody" in resolved) {
                  nobody.push({ who: name, ...(resolved?.near !== undefined ? { near: resolved.near } : {}) });
                  return [];
                }
                return [resolved.key];
              }),
            )
          ).flat();
        [from, until] = await Promise.all([sessions(call.from), sessions(call.until)]);
        if (ancestorKey !== undefined) {
          const before = until.length;
          until = until.filter((k) => k !== ancestorKey);
          if (before > 0 && until.length === 0) explicitUntilFiltered = true;
        }
        // Resolve helper handles and piece names (non-`@` names) from in-memory members, persisted `rph.members`, and live `rph.helper` tasks.
        const helperHandlesOf = await this.#helperLookup(pi.api.conversationId, ctx.agent.id);
        const namedFrom = call.from.filter((name) => !name.startsWith("@"));
        const fromHelpers: string[] = [];
        const windowCandidates: string[] = [];
        for (const name of namedFrom) {
          const handles = helperHandlesOf(name);
          if (handles.length > 0) fromHelpers.push(...handles);
          else windowCandidates.push(name);
        }
        from = [...new Set([...from, ...fromHelpers])];
        const namedUntil = call.until.filter((name) => !name.startsWith("@"));
        untilHelpers = [...new Set(namedUntil.flatMap(helperHandlesOf))];
        unfound = nobody.map((one) => words("listen_nobody", { who: one.who, ...(one.near !== undefined ? { near: listOnce(one.near) } : {}) }) ?? "").filter((line) => line !== "");
        const shared = d.sharedWindows;
        windows = shared === undefined ? [] : call.from.length === 0 ? await shared.writes(ctx.agent) : windowCandidates.filter((name) => ["owner", "writer"].includes(shared.role(ctx.agent, name) ?? ""));
        const missing = new Set([...windowCandidates.filter((name) => !windows.includes(name)), ...namedUntil.filter((name) => helperHandlesOf(name).length === 0)]);
        for (const agent of missing) unfound.push(words("no_handle", { agent }) ?? "");
        if (call.from.length > 0 && from.length === 0 && windows.length === 0) return answer(joined(unfound), true);
        if (call.until.length > 0 && until.length === 0 && untilHelpers.length === 0 && !explicitUntilFiltered) return answer(joined(unfound), true);
        seq = 0;
      }
      await pi.api.memo("rph.listening", until.length + untilHelpers.length === 0 ? "open" : "until", pi.context);
      const active = (await this.#loopsOf(ctx.agent.id).activeHelpers?.(pi.api.conversationId)) ?? [];
      const helpersPending = untilHelpers.some((u) => active.some((h) => h.input.agent.id === u || h.input.name === u));
      const hasExplicitHelperUntil = untilHelpers.length > 0 && until.length === 0;
      const parkListen = async (): Promise<LoopToolResult> => {
        this.#parkAway(pi.api.taskId, ctx, "listen");
        if (standing.enterParkedListen !== undefined) {
          const tid = pi.api.taskId as number;
          if (!this.#parkedListens.has(tid)) {
            const who = this.#speaker(ctx.agent);
            this.#parkedListens.set(tid, () => standing.leaveParkedListen?.(scope, who, tid));
            standing.enterParkedListen(scope, who, tid);
          }
        }
        const checkpoint: ParkedListenCheckpoint = {
          rphListen: 1,
          ...(d.speech ? { authenticated: true } : {}),
          callId: ctx.callId,
          caller: ctx.agent,
          callerKey: ctx.agent.key ?? ctx.agent.id,
          from,
          until,
          ...(untilHelpers.length > 0 ? { untilHelpers } : {}),
          windows,
          unfound,
          seq,
        };
        if (d.speech && !await d.speech.park(ctx as LoopToolCtx, checkpoint, this.#stretches.get(ctx.agent.id)?.stretch)) {
          await this.#unparkAway(pi.api.taskId, true);
          return answer(words("listen_none"), true);
        }
        return {
          content: [],
          park: {
            kind: "sleep",
            signals: [HEARD_SIGNAL.key(`heard:${seq}`)],
            checkpoint: checkpoint as unknown as JsonObject,
          },
        };
      };
      const helperFrom = call.from.length > 0 && call.from.every((name) => !name.startsWith("@")) && windows.length === 0 && until.length === 0 && untilHelpers.length === 0;
      const onlyUnheard = helperFrom || hasExplicitHelperUntil || (explicitUntilFiltered && until.length === 0 && untilHelpers.length === 0);
      const polled = await standing.pollListen({
        scope,
        who: this.#speaker(ctx.agent),
        ...(cause !== undefined ? { cause } : {}),
        ...(from.length > 0 ? { from } : {}),
        ...(until.length > 0 ? { until } : {}),
        ...(onlyUnheard ? { onlyUnheard: true } : {}),
        ...(helpersPending ? { helpersPending: true } : {}),
        ...(ancestorKey !== undefined ? { ignoreBusy: ancestorKey } : {}),
        ...(windows.length > 0 ? { windows } : {}),
        conversation: pi.api.conversationId,
      });
      if (!polled.ready) return parkListen();
      if (polled.steered !== true && helpersPending) return parkListen();
      if (polled.steered !== true && polled.heard.length === 0 && until.length === 0 && untilHelpers.length === 0) {
        if (helperFrom ? active.some((h) => from.includes(h.input.agent.id)) : !onlyUnheard && active.length > 0) return parkListen();
      }
      await this.#unparkAway(pi.api.taskId);
      const heard = polled.heard;
      if (heard.length === 0) return answer(joined([...unfound, words("listen_none") ?? ""].filter((line) => line !== "")));
      const text = joined([...unfound, ...heard.map((one) => words("heard", { ...speakerFields(one.from), text: one.text, ...(one.window !== undefined ? { window: one.window } : {}), ...(one.urgent ? { urgent: true } : {}) }) ?? one.text)]);
      return said(text, { details: { heard: heard.map((one) => one.item) } });
    }

    // Non-Pi fallback (`FakeRecord` / unseated runs).
    const nobody: { who: string; near?: string[] }[] = [];
    const sessions = async (names: readonly string[]): Promise<SessionKey[]> =>
      (
        await Promise.all(
          names.map(async (name) => {
            const target = targetOf(name);
            if (!("session" in target)) return [];
            const resolved = await standing.resolve(scope, target.session.definition, target.session.words);
            if (resolved !== undefined && "nobody" in resolved) {
              nobody.push({ who: name, ...(resolved.near !== undefined ? { near: resolved.near } : {}) });
              return [];
            }
            return [resolved?.key ?? target.session.written];
          }),
        )
      ).flat();
    const [from, rawUntil] = await Promise.all([sessions(call.from), sessions(call.until)]);
    const until = ancestorKey !== undefined ? rawUntil.filter((k) => k !== ancestorKey) : rawUntil;
    const onlyUnheard = rawUntil.length > 0 && until.length === 0;
    const unfound = nobody.map((one) => words("listen_nobody", { who: one.who, ...(one.near !== undefined ? { near: listOnce(one.near) } : {}) }) ?? "").filter((line) => line !== "");
    const named = call.from.filter((name) => !name.startsWith("@"));
    if (call.from.length > 0 && from.length === 0 && named.length === 0) return answer(joined(unfound), true);
    const shared = d.sharedWindows;
    const windows = shared === undefined ? [] : call.from.length === 0 ? await shared.writes(ctx.agent) : named.filter((name) => ["owner", "writer"].includes(shared.role(ctx.agent, name) ?? ""));
    if ((call.from.length && !from.length && !windows.length) || (call.until.length && !rawUntil.length)) return answer(joined(unfound), true);
    const heard: Heard[] = await this.#waited(ctx, "listen", standing.listen({ scope, who: this.#speaker(ctx.agent), ...(cause !== undefined ? { cause } : {}), ...(from.length > 0 ? { from } : {}), ...(until.length > 0 ? { until } : {}), ...(onlyUnheard ? { onlyUnheard: true } : {}), ...(ancestorKey !== undefined ? { ignoreBusy: ancestorKey } : {}), ...(windows.length > 0 ? { windows } : {}), signal: ctx.signal }));
    if (heard.length === 0) return answer(joined([...unfound, words("listen_none") ?? ""].filter((line) => line !== "")));
    const text = joined([...unfound, ...heard.map((one) => words("heard", { ...speakerFields(one.from), text: one.text, ...(one.window !== undefined ? { window: one.window } : {}), ...(one.urgent ? { urgent: true } : {}) }) ?? one.text)]);
    return said(text, { details: { heard: heard.map((one) => one.item) } });
  }

  async ask(call: AskCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && isParkedSayCheckpoint(pi.api.checkpoint)) return this.#wakeParkedSay(pi.api.checkpoint, ctx, pi);
    const loaded = await this.#load(ctx.agent.definition);
    const stretch = this.#stretches.get(ctx.agent.id);
    const member = this.#members.get(ctx.agent.id);
    const scope = this.#chat();
    const standing = this.#d.standing;
    const callerKey = ctx.agent.key ?? ctx.agent.id;

    // 1. Window owner (referee): if this standing session piece was woken by a line in a shared window,
    //    ask the owner of that window alone (never writing into the shared window or showing any other member).
    if (stretch?.woke?.window !== undefined && scope !== undefined && standing !== undefined) {
      const ownerRaw = await this.#d.sharedWindows?.owner?.(stretch.woke.window);
      const ownerKey = ownerRaw !== undefined && ownerRaw !== "" && ownerRaw !== "*" ? (ownerRaw.startsWith("@") ? ownerRaw.slice(1) : ownerRaw) : undefined;
      if (ownerKey !== undefined && ownerKey !== stretch.key) {
        const asked = await this.#askDirect(ownerKey, call, ctx, scope, standing, loaded, stretch.woke.window);
        if (asked !== undefined) return asked;
      }
    }

    // 2. Starter: for a helper (`delegate` / `task`), if its starter is parked awaiting it, interrupt the starter
    //    with `QUESTION_MARK` (`agent_message` answers it); if its starter is NOT parked on it (`wait: false` helper),
    //    deliver the question to its starter's conversation and park until answered via `agent_message` or `say`.
    if (member !== undefined) {
      if (member.async !== true) return { content: [], ask: { question: call.question, searched: call.searched } };
      const starterKey = ctx.agent.parent !== undefined && this.#members.has(ctx.agent.parent) ? ctx.agent.parent : this.#starterKey(ctx.agent);
      if (starterKey !== undefined && starterKey !== callerKey && scope !== undefined && standing !== undefined) {
        const asked = await this.#askDirect(starterKey, call, ctx, scope, standing, loaded);
        if (asked !== undefined) return asked;
      }
    }

    // 3. Waking speaker: for a standing session piece woken directly by another session or helper.
    if (stretch?.woke !== undefined && !("owner" in stretch.woke.from) && scope !== undefined && standing !== undefined) {
      const wakerKey = "key" in stretch.woke.from ? stretch.woke.from.key : stretch.woke.from.helper.id;
      if (wakerKey !== stretch.key) {
        const asked = await this.#askDirect(wakerKey, call, ctx, scope, standing, loaded);
        if (asked !== undefined) return asked;
      }
    }

    // 4. Turn lead: for a head, a piece woken by the owner or work owed, or anyone none of (1)-(3) holds for.
    const leadKey = scope !== undefined ? standing?.turnLead?.(scope) : undefined;
    if (leadKey !== undefined && leadKey !== callerKey && leadKey !== ctx.agent.definition && scope !== undefined && standing !== undefined) {
      const asked = await this.#askDirect(leadKey, call, ctx, scope, standing, loaded);
      if (asked !== undefined) return asked;
    }

    // The turn's own lead itself with no one above it: never self-deadlock and never emit `nobody_to_ask`.
    return answer(loaded.words("said_self", { to: addressOf(ctx.agent.key ?? ctx.agent.definition) }), true);
  }

  /**
   * Routes `ask_author` directly to `targetKey` (never into a shared window), returning `undefined`
   * if `targetKey` is gone (`off: no-session`) so the caller can fall through to the next tier (e.g. turn lead).
   */
  async #askDirect(
    targetKey: SessionKey,
    call: AskCall,
    ctx: ToolCtx,
    scope: Scope,
    standing: StandingApi,
    loaded: Loaded,
    askWindow?: string,
  ): Promise<LoopToolResult | undefined> {
    const callerDisplay = ctx.agent.key !== undefined ? addressOf(ctx.agent.key) : ctx.agent.id;
    const text = loaded.question?.render({ ...fieldsOf(ctx.agent), agent: callerDisplay, question: call.question, searched: call.searched }).text ?? joined([call.question, call.searched]);
    const words: Spoken = { text, attach: [], wait: true, wake: true, urgent: false, ...(askWindow !== undefined ? { askWindow } : {}) };
    const address = targetOf(addressOf(targetKey));
    const current = "session" in address && address.session.words !== undefined
      ? await standing.resolve(scope, address.session.definition, address.session.words) : undefined;
    if (current && "nobody" in current) return;
    const to: Reached = current ?? { key: targetKey };
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && standing.prepareParkedSay !== undefined) {
      const reader = await this.#sessionRef(to);
      this.#spoke(ctx, to.key, false, words, []);
      const spoken = this.#spoken.get(ctx.agent.id) ?? new Set<SessionKey>();
      spoken.add(to.key);
      this.#spoken.set(ctx.agent.id, spoken);
      const cause = this.#d.cause?.();
      const requestId = `said:${pi.api.taskId}:${ctx.callId}`;
      const plan = await standing.prepareParkedSay({
        scope,
        ...await this.#delivery(ctx, scope, standing, words, new Map([[to.key, to]]), []),
        ...(cause !== undefined ? { cause } : {}),
        from: this.#speaker(ctx.agent),
        to: to.key,
        text: words.text,
        attached: [],
        wait: true,
        wake: true,
        urgent: false,
        ...(askWindow !== undefined ? { askWindow } : {}),
        callerConversation: pi.api.conversationId,
        requestId,
        signal: ctx.signal,
      });
      if (plan.kind === "immediate" && plan.answer.kind === "off" && plan.answer.why === "no-session") return undefined;
      return this.#commitParkedSay(plan, addressOf(to.key), [], "ask_author", ctx, loaded, pi);
    }
    const { answer: back, reports, notices } = await this.#tell(to, await this.#sessionRef(to), words, ctx, scope, standing, loaded);
    if (back.kind === "off" && back.why === "no-session") return undefined;
    return this.#sayAnswer(back, addressOf(to.key), reports, loaded, notices.length > 0 ? { notices } : undefined);
  }

  /** Finds the standing session or lead key that started a helper (walking up nested helpers). */
  #starterKey(agent: AgentRef): SessionKey | undefined {
    let cur: string | undefined = agent.parent;
    const seen = new Set<string>();
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const stretch = this.#stretches.get(cur);
      if (stretch !== undefined) return stretch.key;
      const member = this.#members.get(cur);
      if (member !== undefined) {
        if (member.ref.key !== undefined) return member.ref.key;
        cur = member.ref.parent;
        continue;
      }
      return this.#d.key ?? this.#definitions.get(cur) ?? cur;
    }
    return this.#d.key;
  }

  /** The standing session or lead key that started a helper, when a standing chat is active. */
  #ancestorStandingKey(agent: AgentRef): SessionKey | undefined {
    if (agent.key !== undefined || this.#d.standing === undefined || this.#chat() === undefined) return undefined;
    if (!this.#members.has(agent.id) && agent.parent === undefined) return undefined;
    return this.#starterKey(agent);
  }

  /** The chat the run is in, where it is one: standing sessions and shared windows are a chat's. */
  #chat(): Scope | undefined {
    const scope = this.#d.trace.scope;
    return scope.chat === undefined ? undefined : scope;
  }

  /** Who an agent speaks as: its session or the lead it is (its key), or a one-off agent (a helper, or a job's first agent of a definition that does not stand). */
  #speaker(agent: AgentRef): Speaker {
    return agent.key !== undefined ? { key: agent.key, agent } : { helper: agent };
  }

  /** The session a call to `definition` playing `plays` reaches, where one stands for it and it is not the caller's own; a helper of a stretch's team calls as that session. */
  async #reach(definition: string, plays: string | undefined, caller: AgentRef): Promise<Resolved> {
    const d = this.#d;
    const scope = this.#chat();
    if (d.standing === undefined || scope === undefined) return undefined;
    const starter = caller.key === undefined ? (this.#members.has(caller.id) || caller.parent !== undefined ? this.#starterKey(caller) : d.key) : undefined;
    const as = starter !== undefined ? { ...caller, key: starter } : caller;
    // Keep a typed miss distinct from the caller's own session. A second
    // lookup could turn a refusal into permission to start a local piece.
    if (plays !== undefined && (definition === "character" || definition === "ensemble")) {
      const current = await d.standing.resolve(scope, definition, plays, "grant");
      return current && "key" in current && current.key === as.key ? undefined : current;
    }
    return d.standing.route(scope, definition, plays, as);
  }

  /** Whether the caller's definition lets it speak to the session `key`, written `to`: an entry that names either, or one written with a name (`@character:Wren`) the host resolves to that same session; no definition, any. */
  async #speaks(speaker: AgentDefinition | undefined, to: string, key: SessionKey, scope: Scope, standing: StandingApi): Promise<PermissionCheck> {
    if (speaker === undefined) return { allowed: true };
    const moves = await this.#d.guidance.moved();
    const written = targetOf(to);
    const definition = key.split(":", 1)[0]!;
    const names = "session" in written && moves.definition(written.session.definition) === moves.definition(definition)
      ? [addressOf(key), to] : [addressOf(key)];
    return speakPermission(speaker, names, async (pattern) => {
      const target = targetOf(pattern);
      if (!("session" in target) || target.session.words === undefined) return false;
      const resolved = await standing.resolve(scope, target.session.definition, target.session.words, "grant");
      return resolved !== undefined && "key" in resolved && resolved.key === key;
    });
  }

  /** A session a handle names to `agent_message` or `agent_drop`: `@<key>` or `@<definition>:<words>` as `say` writes it, a session the caller said words to, or the handle of a stretch of one this run. */
  async #named(handle: string, agent: AgentRef): Promise<Reached | undefined> {
    if (this.#d.standing === undefined || this.#chat() === undefined) return undefined;
    const target = targetOf(handle);
    if ("session" in target) {
      const reached = await this.#reach(target.session.definition, target.session.words, agent);
      if (reached !== undefined) return "key" in reached ? reached : undefined;
      return this.#spoken.get(agent.id)?.has(target.session.written) === true ? { key: target.session.written } : undefined;
    }
    if (this.#spoken.get(agent.id)?.has(handle) === true) return { key: handle };
    for (const [key, handles] of this.#d.shared?.handles ?? []) if (handles.includes(handle) && this.#spoken.get(agent.id)?.has(key) === true) return { key };
    return undefined;
  }

  /**
   * The session the host finds for one `say` call's words, found once for that call: the order of its
   * answer's calls and the say itself ask the host once, and each call asks it anew. `taken`: the say
   * itself, which lets it go.
   */
  #resolve(standing: StandingApi, scope: Scope, definition: string, plays: string | undefined, agent: AgentRef, callId: string, taken = false): Promise<Resolved> {
    const key = `${agent.id}\u0000${callId}`;
    const found = this.#resolved.get(key) ?? standing.resolve(scope, definition, plays);
    if (taken) this.#resolved.delete(key);
    else this.#resolved.set(key, found);
    return found;
  }

  async named(as: "say" | "agent", words: string, agent: AgentRef, callId: string): Promise<string[]> {
    if (as === "agent") {
      // As `agent_message` and `agent_drop` find it: a helper by its handle, else a session its caller said words to.
      const handle = words.trim();
      if (handle === "") return [];
      const member = this.#members.get(handle);
      if (member !== undefined) return [`agent:${member.ref.id}`];
      return [`agent:${(await this.#named(handle, agent))?.key ?? handle}`];
    }
    // As `say` finds it: a shared window by its name, else the session the host finds for the words.
    const to = (await this.#d.guidance.moved()).address(words.trim());
    if (to === "") return [];
    const target = targetOf(to);
    if ("window" in target) return ["windows"];
    const scope = this.#chat();
    const standing = this.#d.standing;
    const resolved = scope === undefined || standing === undefined ? undefined : await this.#resolve(standing, scope, target.session.definition, target.session.words, agent, callId);
    return [`agent:${resolved !== undefined && !("nobody" in resolved) ? resolved.key : target.session.written}`];
  }

  /** A session as the one what goes with words is found for (as `delegate` finds it for the agent it starts): its address, its definition, its key, whom it plays, its lane and tier. */
  async #sessionRef(to: Reached): Promise<AgentRef> {
    const colon = to.key.indexOf(":");
    const definition = colon < 0 ? to.key : to.key.slice(0, colon);
    const plays = to.plays?.id ?? (colon < 0 ? undefined : to.key.slice(colon + 1));
    return { id: addressOf(to.key), definition, key: to.key, ...(plays !== undefined ? { plays } : {}), ...laneOf(await this.#d.guidance.definition(definition)) };
  }

  /**
   * A call that reaches a session (`delegate`, a piece of `task`, `agent_message`): `say` with
   * `wait`, its brief laid out by the frame a start's is (`framed`; a message goes as it is), what
   * it attaches found for the session, and its purpose and what it leaves out for its stretch. A
   * piece's caller already waits in no place of its own (`away` false).
   */
  async #toSession(to: Reached, start: Start, ctx: ToolCtx, loaded: Loaded, away = true, framed = true, tool: "delegate" | "agent_message" = "delegate", wait = true): Promise<LoopToolResult> {
    const scope = this.#chat();
    const standing = this.#d.standing;
    if (scope === undefined || standing === undefined) return answer(loaded.words("said_off", { to: addressOf(to.key), no_session: true }), true);
    const ancestorKey = this.#ancestorStandingKey(ctx.agent);
    const downgradeWait = wait && ancestorKey !== undefined && to.key === ancestorKey;
    const effectiveWait = downgradeWait ? false : wait;
    const effectiveWake = downgradeWait ? false : true;
    const pi = (ctx as LoopToolCtx).pi;
    if (effectiveWait && away && pi !== undefined && standing.prepareParkedSay !== undefined) {
      const reader = await this.#sessionRef(to);
      const own = await this.#load(reader.definition);
      const fields = { ...fieldsOf(reader), ...(to.plays !== undefined ? { plays: to.plays.name } : {}) };
      const text = framed ? (own.brief?.render({ ...fields, task: start.brief, attachments: [], ...briefFields(start) }).text ?? joined([start.shared ?? "", start.brief])) : start.brief;
      const words = { text, attach: start.attach, wait: true, wake: true, urgent: false, ...(start.for !== undefined ? { purpose: start.for } : {}), ...(start.leave !== undefined ? { leave: start.leave } : {}) };
      return this.#tellParked(to, reader, words, ctx, scope, standing, loaded, pi, tool);
    }
    const { answer: back, reports, notices } = await this.#said(to, start, ctx, scope, standing, loaded, away, framed, effectiveWait, effectiveWake);
    return this.#sayAnswer(back, addressOf(to.key), reports, loaded, notices.length > 0 ? { notices } : undefined);
  }

  /**
   * A job whose agent's definition stands (RPH 3.6): its brief said to that session as `delegate`
   * says one, with `wait`, by the job itself (`ctx.agent`, a one-off speaker), the session's stretch
   * its work. What came of it whole, and the lines for what was not handed over with it.
   */
  async startSession(to: Reached, start: DelegateCall, ctx: ToolCtx): Promise<{ answer: SayAnswer; reports: string[] }> {
    const scope = this.#chat();
    const standing = this.#d.standing;
    if (scope === undefined || standing === undefined) return { answer: { kind: "off", why: "no-session" }, reports: [] };
    const res = await this.#said(to, start, ctx, scope, standing, await this.#load(ctx.agent.definition), false, true);
    return { answer: res.answer, reports: [...res.reports, ...res.notices] };
  }

  /**
   * `write_reply` to a writer that stands (RPH 4.1): its words, laid out by the caller, said to that
   * session as `say` says them, with `wait`, and what `write_reply` attaches found for it. What came
   * of them, and as the caller is given it where the stretch did not answer.
   */
  async writeTo(key: SessionKey, words: { text: string; attach: readonly string[]; purpose?: string }, ctx: ToolCtx,
    frame?: WriterFrame): Promise<{ answer: SayAnswer; reports: string[]; said: LoopToolResult }> {
    const loaded = await this.#load(ctx.agent.definition);
    const scope = this.#chat();
    const standing = this.#d.standing;
    const to: Reached = { key };
    const res = scope === undefined || standing === undefined ? { answer: { kind: "off", why: "no-session" } as const, reports: [], notices: [] } : await this.#tell(to, await this.#sessionRef(to), { text: words.text, attach: words.attach, wait: true, wake: true, urgent: false, purpose: words.purpose ?? "part" }, ctx, scope, standing, loaded, true, frame);
    return { answer: res.answer, reports: res.reports, said: this.#sayAnswer(res.answer, addressOf(key), res.reports, loaded, res.notices.length > 0 ? { notices: res.notices } : undefined) };
  }

  /** A call's brief said to a session with `wait`, laid out by the frame a start's is (`framed`; a message goes as it is), with its purpose and what it leaves out for the stretch: what came of it. */
  async #said(to: Reached, start: Start, ctx: ToolCtx, scope: Scope, standing: StandingApi, loaded: Loaded, away: boolean, framed: boolean, wait = true, wake = true): Promise<{ answer: SayAnswer; reports: string[]; notices: string[] }> {
    const reader = await this.#sessionRef(to);
    const own = await this.#load(reader.definition);
    const fields = { ...fieldsOf(reader), ...(to.plays !== undefined ? { plays: to.plays.name } : {}) };
    const text = framed ? (own.brief?.render({ ...fields, task: start.brief, attachments: [], ...briefFields(start) }).text ?? joined([start.shared ?? "", start.brief])) : start.brief;
    const words = { text, attach: start.attach, wait, wake, urgent: false, ...(start.for !== undefined ? { purpose: start.for } : {}), ...(start.leave !== undefined ? { leave: start.leave } : {}) };
    return this.#tell(to, reader, words, ctx, scope, standing, loaded, away);
  }

  /** Recheck the recipient actually seated, including a moved player or a
   * writer selected by a window. The authority lease is checked again in the
   * admission transaction. No lease is inferred from a saved key. */
  async #delivery(
    ctx: ToolCtx, scope: Scope, standing: StandingApi, words: Spoken, targets: ReadonlyMap<string, Reached>,
    attached: Say["attached"], window?: string, attachedBy?: Say["attachedBy"], frame?: WriterFrame, sent?: () => void,
  ): Promise<Pick<Say, "authorize" | "writer">> {
    const speech = this.#d.speech;
    if (!speech && ![...targets.values()].some(t => t.membershipRev)) return {};
    const call = ctx as LoopToolCtx;
    const pi = call.pi;
    const actor = await speech?.actor(call);
    if (speech && (!actor || !pi)) return { authorize: async () => false };
    if (actor && pi && (words.address || window)) {
      const selection = digest([actor.scope, actor.agent, actor.run, actor.checkpoint, ...(actor.participant ? [actor.participant] : []), words, window,
        [...targets].map(([key, t]) => [key, t.membershipRev, digest(attachedBy?.get(key) ?? attached)])]);
      if (await pi.api.memo("rph.speech.selection", selection, pi.context) !== selection) return { authorize: async () => false };
    }
    const proofs = new Map<string, SpeechProof>();
    if (frame && (!actor?.reply || !same(frame.reply, actor.reply) || frame.reply.content !== digest(words.text) ||
      targets.size !== 1 || !targets.has(frame.reply.target))) throw new Error("forbidden");
    const writer = actor && speech ? speech.writer(call, actor, proofs, frame, sent) : undefined;
    return {
      ...(writer ? { writer } : {}),
      authorize: async ({ key, membershipRev, attached: names }) => {
        const target = targets.get(key);
        if (!target || target.membershipRev !== membershipRev || ctx.signal.aborted) return false;
        const items = attachedBy?.get(key) ?? attached;
        if (digest(names) !== digest(items.map(a => a.name))) return false;
        if (words.address && membershipRev) {
          const written = targetOf(words.address);
          if (!("session" in written)) return false;
          const latest = await standing.resolve(scope, written.session.definition, written.session.words);
          if (!latest || !("key" in latest) || latest.key !== key || latest.membershipRev !== membershipRev) return false;
        }
        if (words.address || window) {
          const speaker = await this.#d.guidance.definition(ctx.agent.definition, this.runOf(ctx.agent.id));
          if (!speaker && (speech || membershipRev)) return false;
          if (window) {
            const rooms = this.#d.sharedWindows;
            if (speaker && !(await speakPermission(speaker, [window])).allowed) return false;
            if (!["owner", "writer"].includes(rooms?.role(ctx.agent, window) ?? "")) return false;
            if (speech && !["owner", "writer"].includes(rooms?.role(await this.#sessionRef(target), window) ?? "")) return false;
          } else if (!(await this.#speaks(speaker, words.address!, key, scope, standing)).allowed) return false;
        }
        if (!writer || !actor || !pi) return !speech;
        const { api, context } = pi;
        proofs.set(key, {
          scope: actor.scope, agent: actor.agent, run: actor.run, checkpoint: actor.checkpoint, participant: actor.participant, op: actor.op,
          call: ctx.callId, task: api.taskId, conversation: api.conversationId, target: key,
          requestId: `said:${api.taskId}:${ctx.callId}:${key}`,
          ...(words.address ? { address: words.address } : {}),
          ...(window || words.askWindow ? { window: window ?? words.askWindow } : {}),
          ...(membershipRev ? { membershipRev } : {}),
          content: digest(words.text), waits: words.wait, ...(words.onBehalfOf ? { onBehalfOf: words.onBehalfOf } : {}),
          attachments: items.map(({ name, text }) => ({ name, digest: digest(text) })), input: digest(words),
        });
        return api.commit(tx => writer.current(tx, key), context);
      },
    };
  }

  /** Words to one session, with what goes with them found for `reader` (the session) as the caller may hand it on: traced on the caller's record, said, and, with `wait`, waited for in no place of the caller's own. */
  async #tell(to: Reached, reader: AgentRef, words: Spoken, ctx: ToolCtx, scope: Scope, standing: StandingApi, loaded: Loaded, away = true,
    frame?: WriterFrame): Promise<{ answer: SayAnswer; reports: string[]; notices: string[] }> {
    const { attached, reports, notices } = await this.#handedFor(words, reader, to.plays?.name ?? reader.plays ?? "", ctx, scope, loaded);
    const sent = () => {
      this.#spoke(ctx, to.key, false, words, attached);
      const spoken = this.#spoken.get(ctx.agent.id) ?? new Set<SessionKey>();
      spoken.add(to.key);
      this.#spoken.set(ctx.agent.id, spoken);
    };
    if (!frame) sent();
    const pi = (ctx as LoopToolCtx).pi;
    const cause = this.#d.cause?.();
    const requestId = pi !== undefined ? `said:${pi.api.taskId}:${ctx.callId}:${to.key}` : undefined;
    const delivery = await this.#delivery(ctx, scope, standing, words, new Map([[to.key, to]]), attached,
      undefined, undefined, frame, frame && sent);
    frame?.placed(delivery.writer);
    const saying = standing.say({
      scope,
      ...delivery,
      ...(cause !== undefined ? { cause } : {}),
      from: this.#speaker(ctx.agent),
      to: to.key,
      text: words.text,
      attached,
      wait: words.wait,
      wake: words.wake,
      urgent: words.urgent,
      ...(words.askWindow !== undefined ? { askWindow: words.askWindow } : {}),
      ...(words.onBehalfOf !== undefined ? { onBehalfOf: words.onBehalfOf } : {}),
      ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
      ...(words.leave !== undefined ? { leave: words.leave } : {}),
      ...(pi !== undefined ? { callerConversation: pi.api.conversationId } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
      signal: ctx.signal,
    });
    const answered = words.wait && away ? await this.#waited(ctx, "say", saying) : await this.#hold(saying);
    return { answer: answered, reports, notices };
  }

  /** Parked `say`/`ask_author`/`delegate`/`agent_message` to one session: admits `rph.said` with `SAID_REPORTER` inside the caller's commit and sleeps on `SAID_SIGNAL`. */
  async #tellParked(to: Reached, reader: AgentRef, words: Spoken, ctx: ToolCtx, scope: Scope, standing: StandingApi, loaded: Loaded, pi: NonNullable<LoopToolCtx["pi"]>, tool: ParkedSayCheckpoint["tool"]): Promise<LoopToolResult> {
    const { attached, reports, notices } = await this.#handedFor(words, reader, to.plays?.name ?? reader.plays ?? "", ctx, scope, loaded);
    this.#spoke(ctx, to.key, false, words, attached);
    const spoken = this.#spoken.get(ctx.agent.id) ?? new Set<SessionKey>();
    spoken.add(to.key);
    this.#spoken.set(ctx.agent.id, spoken);
    const cause = this.#d.cause?.();
    const requestId = `said:${pi.api.taskId}:${ctx.callId}`;
    const plan = await standing.prepareParkedSay!({
      scope,
      ...await this.#delivery(ctx, scope, standing, words, new Map([[to.key, to]]), attached),
      ...(cause !== undefined ? { cause } : {}),
      from: this.#speaker(ctx.agent),
      to: to.key,
      text: words.text,
      attached,
      wait: true,
      wake: words.wake,
      urgent: words.urgent,
      ...(words.askWindow !== undefined ? { askWindow: words.askWindow } : {}),
      ...(words.onBehalfOf !== undefined ? { onBehalfOf: words.onBehalfOf } : {}),
      ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
      ...(words.leave !== undefined ? { leave: words.leave } : {}),
      callerConversation: pi.api.conversationId,
      requestId,
      signal: ctx.signal,
    });
    return this.#commitParkedSay(plan, addressOf(to.key), reports, tool, ctx, loaded, pi, notices.length > 0 ? { notices } : undefined);
  }

  /** Commits `SAID_REPORTER` + target `rph.said` admissions inside the caller's tool invocation and parks on `SAID_SIGNAL`, yielding the caller's chat place. */
  async #commitParkedSay(
    plan: ParkedSayPlan,
    to: string,
    reports: readonly string[],
    tool: ParkedSayCheckpoint["tool"],
    ctx: ToolCtx,
    loaded: Loaded,
    pi: NonNullable<LoopToolCtx["pi"]>,
    meta?: { line?: string; notices?: readonly string[]; receipt?: Receipt },
  ): Promise<LoopToolResult> {
    if (plan.kind === "immediate") return this.#sayAnswer(plan.answer, to, reports, loaded, meta);
    let reporterTaskId: TaskId | undefined;
    if (plan.targets.length > 0) {
      const { reporter, selected } = await registerSayTargets(plan, pi);
      reporterTaskId = reporter;
      const bound = !this.#d.speech || !!plan.writer;
      plan = await admitSayTargets(selected, reporter, pi, async () => bound && !ctx.signal.aborted);
      if (plan.kind === "immediate") return this.#sayAnswer(plan.answer, to, reports, loaded, meta);
    }
    const checkpoint: ParkedSayCheckpoint = {
      rphSay: 1,
      ...(this.#d.speech ? { authenticated: true } : {}),
      ...(meta?.receipt ? { receipt: meta.receipt } : {}),
      tool,
      callId: ctx.callId,
      caller: ctx.agent,
      callerKey: plan.callerKey,
      to,
      ...(plan.window !== undefined ? { window: plan.window } : {}),
      ...(meta?.line !== undefined ? { line: meta.line } : {}),
      waitingOn: plan.waitingOn,
      ...(plan.targets.length === 0 && plan.directTargets.length > 0 ? { direct: true as const } : {}),
      ...(reporterTaskId !== undefined ? { reporterTaskId: reporterTaskId as number } : {}),
      reports: [...reports],
      ...(meta?.notices !== undefined && meta.notices.length > 0 ? { notices: [...meta.notices] } : {}),
      ...(plan.nobody !== undefined ? { nobody: plan.nobody } : {}),
    };
    if (this.#d.speech && !await this.#d.speech.park(ctx as LoopToolCtx, checkpoint, this.#stretches.get(ctx.agent.id)?.stretch)) {
      return this.#sayAnswer({ kind: "off", why: "stopped" }, to, [], loaded, meta?.receipt ? { receipt: meta.receipt } : undefined);
    }
    this.#parkAway(pi.api.taskId, ctx, tool);
    return {
      content: [],
      park: {
        kind: "sleep",
        signals: [SAID_SIGNAL.key("said")],
        checkpoint: checkpoint as unknown as JsonObject,
      },
    };
  }

  /** Resumes a parked `say` / `ask_author` / `delegate` / `agent_message` tool task when `SAID_SIGNAL` arrives (including across a process restart). */
  async #wakeParkedSay(cp: ParkedSayCheckpoint, ctx: ToolCtx, pi: NonNullable<LoopToolCtx["pi"]>): Promise<LoopToolResult> {
    await this.#unparkAway(pi.api.taskId);
    const loaded = await this.#load(ctx.agent.definition);
    const sameCall = cp.callId === ctx.callId && cp.caller?.id === ctx.agent.id;
    const stopped = () => this.#sayAnswer({ kind: "off", why: "stopped" }, cp.to, [], loaded,
      sameCall && cp.receipt ? { receipt: cp.receipt } : undefined);
    let sig;
    try {
      sig = await pi.api.readSignal(SAID_SIGNAL, "said", pi.context);
      if ((cp.authenticated || this.#d.speech) && (!cp.authenticated || !sameCall ||
          !await this.#d.speech?.resume(ctx as LoopToolCtx, cp))) return stopped();
    } catch (error) {
      if (!sameCall || cp.receipt?.state !== "committed") throw error;
      return stopped();
    }
    const unfound = cp.nobody !== undefined ? { nobody: cp.nobody } : {};
    const meta = cp.receipt || cp.line !== undefined || (cp.notices !== undefined && cp.notices.length > 0) ? { ...(cp.receipt ? { receipt: cp.receipt } : {}), ...(cp.line !== undefined ? { line: cp.line } : {}), ...(cp.notices !== undefined ? { notices: cp.notices } : {}) } : undefined;
    if (sig?.kind !== "value") return this.#sayAnswer({ kind: "off", why: "stopped", ...unfound }, cp.to, cp.reports, loaded, meta);
    const val = sig.value;
    let back: SayAnswer;
    if (val.kind === "answered") {
      back = {
        kind: "answered",
        by: val.by,
        stretch: val.stretch,
        status: val.status as SaidStatus,
        words: val.words,
        ...(val.why !== undefined && val.why !== "" ? { why: val.why } : {}),
        ...(val.back === true ? { back: true as const } : {}),
        ...unfound,
      };
    } else if (val.kind === "window") {
      back = {
        kind: "window",
        window: val.window,
        answers: val.answers.filter(one => cp.waitingOn.includes(one.by)).map((one) => ({
          by: one.by,
          stretch: one.stretch,
          status: one.status as SaidStatus,
          words: one.words,
          ...(one.why !== undefined && one.why !== "" ? { why: one.why } : {}),
          ...(one.back === true ? { back: true as const } : {}),
        })),
        ...unfound,
      };
    } else if (val.kind === "asked") {
      back = { kind: "asked", by: val.by, words: val.words, ...(val.window !== undefined ? { window: val.window } : {}), ...unfound };
    } else {
      back = { kind: "off", why: val.why, ...unfound };
    }
    return this.#sayAnswer(back, cp.to, cp.reports, loaded, meta);
  }

  /** Words into a shared window: a line of its conversation (with monotonic id), then to the resolved wakeable members (`hear`, or owner + writers when omitted; never a reader, never the speaker). */
  async #intoWindow(name: string, words: Spoken, ctx: ToolCtx, scope: Scope, standing: StandingApi, loaded: Loaded, tool: ParkedSayCheckpoint["tool"] = "say"): Promise<LoopToolResult> {
    const shared = this.#d.sharedWindows;
    const windows = shared?.forCall ? shared.forCall(ctx.admission) : shared;
    const lines = loaded.words;
    if (this.#d.speech && !await this.#d.speech.actor(ctx as LoopToolCtx)) return answer(lines("said_off", { to: name, stopped: true }), true);
    if (windows === undefined) return answer(lines("said_refused", { window: name, no_window: true }), true);
    const into = await windows.say(ctx.agent, name, words.text);
    const receipt = into.receipt;
    const withheld = () => answer(lines("said_committed_unavailable", { window: name }));
    const deliver = async (): Promise<LoopToolResult> => {
      if ("refused" in into) return answer(lines("said_refused", { window: name, [into.refused]: true, ...(into.owner !== undefined ? { owner: into.owner } : {}) }), true);
      if (!("hear" in into)) return answer(lines("said_refused", { window: name, no_window: true }), true);
      const { line, members, weighty } = into;
      const { hear, targets, notices: hearNotices } = await this.#resolveWindowHear(name, words.hear, words.wake, into.hear, members, ctx.agent, scope, standing, loaded);
      const { attached, reports } = await this.#handed(words, ctx.agent, ctx, loaded);
      const notices = [...hearNotices];
      const attachedBy = new Map<SessionKey, { name: string; text: string }[]>();
      if (words.attach.length > 0 && hear.length > 0) {
        for (const key of hear) {
          const reader = await this.#sessionRef(targets.get(key) ?? { key });
          if (reader.plays === undefined) continue;
          const playedName = targets.get(key)?.plays?.name ?? this.#d.shared?.names?.get(reader.plays) ?? reader.plays;
          const filtered = await this.#handedFor(words, reader, playedName, ctx, scope, loaded);
          attachedBy.set(key, filtered.attached);
          notices.push(...filtered.notices);
        }
      }
      if (receipt && !await windows.delivery?.(name, receipt, ctx.agent)) return withheld();
      this.#spoke(ctx, name, true, words, attached);
      const meta = { line, ...(notices.length > 0 ? { notices } : {}) };
      if (hear.length === 0) {
        return this.#sayAnswer({ kind: "window", window: name, answers: [] }, name, reports, loaded, meta);
      }
      const pi = (ctx as LoopToolCtx).pi;
      const cause = this.#d.cause?.();
      const requestId = pi !== undefined ? `said:${pi.api.taskId}:${ctx.callId}` : undefined;
      const delivery = await this.#delivery(ctx, scope, standing, words, targets, attached, name, attachedBy);
      if (words.wait && pi !== undefined && standing.prepareParkedSay !== undefined) {
        const plan = await standing.prepareParkedSay({
          scope,
          ...delivery,
          ...(cause !== undefined ? { cause } : {}),
          from: this.#speaker(ctx.agent),
          to: { window: name, hear },
          text: words.text,
          attached,
          ...(attachedBy.size > 0 ? { attachedBy } : {}),
          wait: true,
          wake: words.wake,
          urgent: words.urgent,
          ...(weighty === true ? { weighty: true as const } : {}),
          ...(words.onBehalfOf !== undefined ? { onBehalfOf: words.onBehalfOf } : {}),
          ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
          ...(words.leave !== undefined ? { leave: words.leave } : {}),
          callerConversation: pi.api.conversationId,
          requestId: requestId!,
          signal: ctx.signal,
        });
        return this.#commitParkedSay(plan, name, reports, tool, ctx, loaded, pi, { ...meta, ...(receipt ? { receipt } : {}) });
      }
      const saying = standing.say({
        scope,
        ...delivery,
        ...(cause !== undefined ? { cause } : {}),
        from: this.#speaker(ctx.agent),
        to: { window: name, hear },
        text: words.text,
        attached,
        ...(attachedBy.size > 0 ? { attachedBy } : {}),
        wait: words.wait,
        wake: words.wake,
        urgent: words.urgent,
        ...(weighty === true ? { weighty: true as const } : {}),
        ...(words.onBehalfOf !== undefined ? { onBehalfOf: words.onBehalfOf } : {}),
        ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
        ...(words.leave !== undefined ? { leave: words.leave } : {}),
        ...(pi !== undefined ? { callerConversation: pi.api.conversationId } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        signal: ctx.signal,
      });
      const answered = words.wait ? await this.#waited(ctx, "say", saying) : await this.#hold(saying);
      return this.#sayAnswer(answered, name, reports, loaded, meta);
    };
    if (!receipt || receipt.state !== "committed") return deliver();
    // A committed line cannot be submitted again after a lost answer or a lost grant.
    try {
      const result = into.replay || !("hear" in into) ? withheld() : await deliver();
      const others = result.receipts?.filter(r => r.op !== receipt.op || r.index !== receipt.index) ?? [];
      return { ...result, receipts: [...others, receipt] };
    } catch {
      return { ...withheld(), receipts: [receipt] };
    }
  }

  /**
   * Resolves `say`'s `hear` list against a shared window's wakeable members (owner + writers, never
   * readers and never the speaker itself). Unmatched entries produce `hear_nobody` notices while
   * valid entries still wake.
   */
  async #resolveWindowHear(
    windowName: string,
    asked: readonly string[] | undefined,
    wake: boolean,
    defaultHear: readonly SessionKey[],
    members: { owner: string; writers: string[]; readers: string[] },
    speaker: AgentRef,
    scope: Scope,
    standing: StandingApi,
    loaded: Loaded,
  ): Promise<{ hear: SessionKey[]; targets: Map<string, Reached>; notices: string[] }> {
    const targets = new Map<string, Reached>();
    if (!wake && asked === undefined) return { hear: [], targets, notices: [] };
    const selfKeys = new Set([speaker.key, speaker.id]);
    const moves = await this.#d.guidance.moved();
    const resolve = async (name: string) => {
      const address = moves.address(name.startsWith("@") ? name : addressOf(name));
      const parsed = targetOf(address);
      if (!("session" in parsed)) return;
      const { definition, words, written } = parsed.session;
      if (this.#members.has(written)) return { key: written };
      return await standing.resolve(scope, definition, words) ?? { key: written };
    };
    let ownerKey: string | undefined;
    const missing = new Set<string>();
    for (const name of new Set([members.owner, ...members.writers, ...defaultHear])) {
      if (!name || name === "*") continue;
      const member = await resolve(name);
      if (!member || "nobody" in member) {
        missing.add(name.replace(/^@/, ""));
        continue;
      }
      if (name === members.owner) ownerKey = member.key;
      targets.set(member.key, member);
    }
    const wakeableKeys = [...targets.keys()].filter(k => !selfKeys.has(k));
    if (asked === undefined) return { hear: [...wakeableKeys, ...missing], targets, notices: [] };
    const handles = this.#d.shared?.handles;
    const matchOne = async (entry: string) => {
      const trimmed = entry.trim();
      if (!trimmed) return;
      if (trimmed.toLowerCase() === "owner") return ownerKey ? targets.get(ownerKey) : undefined;
      const result = await resolve(trimmed);
      if (!result || "nobody" in result) return;
      if (targets.has(result.key)) return targets.get(result.key);
      if (trimmed.includes(":") || "plays" in result) return;
      const bare = trimmed.replace(/^@/, "");
      for (const key of targets.keys()) if (handles?.get(key)?.includes(bare)) return targets.get(key);
      // Older hosts may require a typed lookup. Only an unambiguous legacy
      // result can fill a bare name which the scoped cast did not resolve.
      let found: Reached | undefined;
      for (const definition of new Set(wakeableKeys.filter(k => k.includes(":")).map(k => k.split(":", 1)[0]!))) {
        const candidate = await standing.resolve(scope, definition, bare);
        if (!candidate || !("key" in candidate) || candidate.membershipRev || !targets.has(candidate.key)) continue;
        if (found && found.key !== candidate.key) return;
        found = candidate;
      }
      return found;
    };

    const nearList = wakeableKeys.map(addressOf);
    const near = nearList.length > 0 ? listOnce(nearList) : undefined;
    const selected: SessionKey[] = [];
    const seen = new Set<SessionKey>();
    const notices: string[] = [];
    for (const entry of asked) {
      const matched = await matchOne(entry);
      if (matched === undefined) {
        const line = loaded.words("hear_nobody", { who: entry, window: windowName, ...(near !== undefined ? { near } : {}) });
        if (line !== undefined && line !== "") notices.push(line);
        continue;
      }
      if (selfKeys.has(matched.key) || seen.has(matched.key)) continue;
      seen.add(matched.key);
      if (wake) selected.push(matched.key);
    }
    return { hear: selected, targets, notices };
  }

  /**
   * Checks each attachment ref against what a played person (`reader.plays !== undefined`) could
   * read themselves (`4.01-means.md`, section 1.2): asks `NamesPort.canRead` when provided, then
   * applies the harness's built-in rules (shared window membership, file inside the person's own
   * agent folder, or caller already playing the same person).
   */
  async #checkPlayedAttachments(
    refs: readonly string[],
    reader: AgentRef,
    playedName: string,
    caller: AgentRef,
    scope: Scope,
  ): Promise<{ allowedRefs: string[]; notLaid: string[] }> {
    if (reader.plays === undefined || refs.length === 0) return { allowedRefs: [...refs], notLaid: [] };
    if (caller.plays !== undefined && caller.plays === reader.plays) return { allowedRefs: [...refs], notLaid: [] };
    const d = this.#d;
    const played = { id: reader.plays, name: playedName, definition: reader.definition };
    let ownFolder: string | undefined | null = null;
    const getOwnFolder = async (): Promise<string | undefined> => {
      if (ownFolder !== null) return ownFolder;
      const places = await d.env.files.places(scope, reader).catch(() => undefined);
      const raw = places?.own;
      ownFolder = raw !== undefined && raw !== "" ? `${plainFilePath(raw).replace(/\/+$/, "")}/` : undefined;
      return ownFolder;
    };
    const allowedRefs: string[] = [];
    const notLaid: string[] = [];
    for (const rawRef of refs) {
      const hostAllowed = await d.env.names?.canRead?.(scope, played, rawRef);
      if (hostAllowed === true) {
        allowedRefs.push(rawRef);
        continue;
      }
      if (hostAllowed === false) {
        notLaid.push(rawRef);
        continue;
      }
      const ref = marksOff(rawRef);
      if (ref.startsWith("window:")) {
        const path = ref.slice("window:".length);
        const shared = d.sharedWindows;
        if (shared === undefined) {
          notLaid.push(rawRef);
          continue;
        }
        const cut = path.lastIndexOf("/");
        const firstCheck = cut > 0 ? await shared.read(reader, path.slice(0, cut)) : await shared.read(reader, path);
        const check = "refused" in firstCheck && firstCheck.refused === "no_window" && cut > 0 ? await shared.read(reader, path) : firstCheck;
        if ("ok" in check) allowedRefs.push(rawRef);
        else if (check.refused === "no_window") allowedRefs.push(rawRef);
        else notLaid.push(rawRef);
        continue;
      }
      if (ref.startsWith("file:")) {
        const filePath = plainFilePath(ref.slice("file:".length));
        const own = await getOwnFolder();
        if (own !== undefined && (filePath.startsWith(own) || `${filePath}/` === own)) allowedRefs.push(rawRef);
        else notLaid.push(rawRef);
        continue;
      }
      notLaid.push(rawRef);
    }
    return { allowedRefs, notLaid };
  }

  /** Resolves attachments for `reader`, enforcing played-person bounds (`said_not_laid`) where `reader.plays !== undefined`. */
  async #handedFor(
    words: Spoken,
    reader: AgentRef,
    playedName: string,
    ctx: ToolCtx,
    scope: Scope,
    loaded: Loaded,
  ): Promise<{ attached: { name: string; text: string }[]; reports: string[]; notices: string[] }> {
    if (words.attach.length === 0) return { attached: [], reports: [], notices: [] };
    if (reader.plays === undefined) {
      const { attached, reports } = await this.#handed(words, reader, ctx, loaded);
      return { attached, reports, notices: [] };
    }
    const { allowedRefs, notLaid } = await this.#checkPlayedAttachments(words.attach, reader, playedName, ctx.agent, scope);
    const resolved = allowedRefs.length > 0 ? await this.#handed({ ...words, attach: allowedRefs }, reader, ctx, loaded) : { attached: [], reports: [] };
    const byName = new Map(resolved.attached.map((item) => [item.name, item]));
    const notLaidSet = new Set(notLaid);
    const attached: { name: string; text: string }[] = [];
    for (const rawRef of words.attach) {
      if (notLaidSet.has(rawRef)) {
        // Lay only its name and zero content before the played person.
        attached.push({ name: rawRef, text: "" });
      } else {
        const hit = byName.get(rawRef);
        if (hit !== undefined) attached.push(hit);
      }
    }
    const notices: string[] = [];
    if (notLaid.length > 0) {
      const line = loaded.words("said_not_laid", { to: addressOf(reader.key ?? reader.id), refs: listOnce(notLaid), one: notLaid.length === 1 });
      if (line !== undefined && line !== "") notices.push(line);
    }
    return { attached, reports: resolved.reports, notices };
  }

  /** What goes with words, found when they are said, as `delegate` finds what it attaches: for `reader`, against the caller's own window and the host, handed on only as the caller may (`hands`). The texts, and the lines for what was not handed over. */
  async #handed(words: Spoken, reader: AgentRef, ctx: ToolCtx, loaded: Loaded): Promise<{ attached: { name: string; text: string }[]; reports: string[] }> {
    if (words.attach.length === 0) return { attached: [], reports: [] };
    const d = this.#d;
    const slice = d.slice?.bind(d);
    const hands = await this.#hands(ctx.agent);
    const callers = d.windows?.of({ id: ctx.agent.id });
    const moment: AttachMoment = { task: words.text, ...(words.purpose !== undefined ? { purpose: words.purpose } : {}) };
    const given = await attach({ signal: ctx.signal, env: d.env, scope: d.trace.scope, lines: loaded.lines, most: d.perCall(), moment, ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...this.#sharedText(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(hands !== undefined ? { hands } : {}) }, reader, words.attach.map((ref) => ({ ref, from: "delegate" as const })));
    return { attached: given.blocks.map((block) => ({ name: block.name, text: block.text })), reports: this.#lost(given, fieldsOf(reader), loaded) };
  }

  /** Words said, on the speaker's record, with the call that said them. */
  #spoke(ctx: ToolCtx, to: string, window: boolean, words: Spoken, attached: readonly { name: string }[]): void {
    this.#d.trace.event(ctx.agent, this.#members.get(ctx.agent.id)?.parent, { kind: "spoke", to, ...(window ? { window: true as const } : {}), text: words.text, ...(attached.length > 0 ? { attach: attached.map((item) => item.name) } : {}), wait: words.wait, wake: words.wake, urgent: words.urgent, callId: ctx.callId });
  }

  /** A wait of the caller's for what it said or listens for: while it waits, its place among the agents at once is another's (`#away`), and the turn's end waits for it. */
  #waited<T>(ctx: ToolCtx, tool: string, work: Promise<T>): Promise<T> {
    const back = this.#away(ctx, tool);
    return this.#hold(work.finally(back));
  }

  /** What came of words said, as the caller is given it: a session's answer, each woken member's of a window, a question back (marked), where they wait, or that they reached nobody; after it, any `hear_nobody` / `said_not_laid` notices and unfound window member lines; then what was not handed over with them. */
  #sayAnswer(back: SayAnswer, to: string, reports: readonly string[], loaded: Loaded, meta?: { line?: string; notices?: readonly string[]; receipt?: Receipt }): LoopToolResult {
    const { words } = loaded;
    const line = meta?.line;
    const extra = { ...(meta?.receipt ? { receipts: [meta.receipt] } : {}), details: { said: to, answer: back.kind, ...(line !== undefined ? { line } : {}) }, ...(reports.length > 0 ? { reports: [...reports] } : {}) };
    const unfound = (back.nobody ?? []).map((one) => words("said_off", { to: addressOf(one.who), no_session: true, ...(one.near !== undefined ? { near: listOnce(one.near) } : {}) }) ?? "");
    const notices = meta?.notices ?? [];
    const withUnfound = (text: string): string => joined([text, ...notices, ...unfound]);
    switch (back.kind) {
      case "answered":
        return said(withUnfound(this.#stretchText(back, loaded)), { ...(back.status !== "done" ? { error: true } : {}), ...extra });
      case "window":
        return said(withUnfound(joined([words("said_window", { window: back.window, ...(line !== undefined ? { line } : {}), count: back.answers.length, ...(back.answers.length === 0 ? { none: true } : {}) }) ?? "", ...back.answers.map((one) => this.#stretchText(one, loaded))])), extra);
      case "asked":
        return said(withUnfound(joined([words("said_asked", { agent: addressOf(back.by), ...(back.window !== undefined ? { window: back.window } : {}) }) ?? "", back.words])), { marks: [QUESTION_MARK], ...extra });
      case "given":
        return said(withUnfound(words("said_given", { to, ...(line !== undefined ? { line } : {}), [back.became === "at-work" ? "at_work" : back.became]: true }) ?? ""), extra);
      case "off":
        // Words into a window whose every name found nobody: those lines alone.
        return said(withUnfound(back.why === "no-session" && back.nobody !== undefined ? "" : (words("said_off", { to, [back.why === "no-session" ? "no_session" : back.why]: true }) ?? "")), { error: true, ...extra });
    }
  }

  /** How one session's stretch came back: its last words under the `answered` line, or why it ended as it did (with `why` and `back` where set), with what it last said. */
  #stretchText(one: { by: SessionKey; status: string; words: string; why?: string; back?: true }, loaded: Loaded): string {
    const agent = addressOf(one.by);
    if (one.status === "done") return joined([loaded.words("answered", { agent }) ?? "", one.words]);
    return joined([
      loaded.words("said_ended", {
        agent,
        status: one.status,
        [one.status]: true,
        ...(one.why !== undefined && one.why !== "" ? { why: one.why } : {}),
        ...(one.back === true ? { back: true } : {}),
        ...(one.words.trim() !== "" ? { said: true } : {}),
      }) ?? "",
      one.words,
    ]);
  }

  async message(call: MessageCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    if (pi !== undefined && isParkedCheckpoint(pi.api.checkpoint)) return this.#wakeParked(pi.api.checkpoint, ctx, pi);
    if (pi !== undefined && isParkedSayCheckpoint(pi.api.checkpoint)) return this.#wakeParkedSay(pi.api.checkpoint, ctx, pi);
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    let member = this.#members.get(call.agent);
    if (member === undefined && pi !== undefined) member = await this.#restoreMember(pi.api.conversationId, call.agent);
    // A session (`@<key>`, or one the caller said words to) goes on from its own work: the message is said to it, and the call waits for its answer. `keep` changes nothing there.
    if (member === undefined) {
      const session = await this.#named(call.agent, ctx.agent);
      if (session !== undefined) {
        if (call.consent !== undefined) await this.#consent(await this.#sessionRef(session), call.consent, ctx);
        return this.#toSession(session, { agent: session.key, brief: call.message, attach: [], ...(call.for !== undefined ? { for: call.for } : {}) }, ctx, loaded, true, false, "agent_message");
      }
    }
    // A handle is held by the agent that started it (§10.5, §13.4), in the turn it started it: no other answers, continues or grants it consent.
    if (member === undefined || member.ref.parent !== ctx.agent.id) return answer(loaded.words("no_handle", { agent: call.agent }), true);
    // One the reply ended while it worked outside the team's own calls (the writer) is over once that work is.
    if (member.ending && !member.runner.working && !member.waiting) this.#finish(member);
    if (member.over) return answer(loaded.words("ended", fieldsOf(member.ref)), true);
    if (member.retired) return answer(loaded.words("busy", fieldsOf(member.ref)), true);
    // On a seat, a kept agent at work, or waiting for a place to work, takes the message into its work as an `rph.said` Pi `input` submission admitted inside the caller's commit when called from a tool call.
    if (member.anchor !== undefined && (member.runner.working || member.waiting)) {
      if (member.most !== undefined && member.messages >= member.most) return answer((await d.texts(ctx.agent.definition)).pastMessageCount?.({ agent: member.ref.definition, max: member.most }), true);
      if (call.keep !== undefined) member.kept = call.keep;
      member.messages += 1;
      if (pi !== undefined && member.conversation !== undefined) {
        const handle = await pi.api.conversation(member.conversation, pi.context);
        if (handle !== undefined) {
          const data = {
            id: `${pi.api.taskId}:${ctx.callId}`,
            to: member.ref.id,
            from: this.#speaker(ctx.agent),
            text: call.message,
            attached: [],
            turn: d.trace.scope.turn ?? "",
            wake: false,
            urgent: true,
            at: d.trace.clock.now(),
          };
          const requestId = `msg:${pi.api.taskId}:${ctx.callId}`;
          try {
            await pi.api.commit((tx) => handle.admit(tx, saidDraft(data, { passive: false, whenBusy: "steer", whenIdle: "reject", requestId })), pi.context);
          } catch (error) {
            if (!(error instanceof ConversationIdle)) throw error;
            await pi.api.commit((tx) => handle.admit(tx, saidDraft(data, { passive: true, requestId })), pi.context);
          }
        } else if (!member.runner.working || !member.runner.tell(call.message)) {
          (member.told ??= []).push(call.message);
        }
      } else if (!member.runner.working || !member.runner.tell(call.message)) {
        (member.told ??= []).push(call.message);
      }
      if (call.consent !== undefined) await this.#consent(member.ref, call.consent, ctx);
      return answer(loaded.words("busy", fieldsOf(member.ref)));
    }
    // If an async (`wait: false`) helper is currently parked on `ask_author` waiting for this caller, deliver the message as its answer.
    if (d.standing?.answerParked !== undefined) {
      const chatScope = this.#chat();
      if (chatScope !== undefined) {
        const target = member.ref.id;
        const from = ctx.agent.key ?? (d.speech ? ctx.agent.id : ctx.agent.definition);
        const delivery = await this.#delivery(ctx, chatScope, d.standing,
          { text: call.message, attach: [], wait: false, wake: false, urgent: false }, new Map([[target, { key: target }]]), []);
        const stopped = () => answer(loaded.words("said_off", { to: target, stopped: true }), true);
        if (d.speech && (!delivery.writer || !await delivery.authorize?.({ key: target, attached: [] }))) return stopped();
        let denied = false;
        if (await d.standing.answerParked(chatScope, { target, from, words: call.message,
          ...(delivery.writer ? { writer: delivery.writer } : {}), rejected: () => { denied = true; } })) {
          if (call.consent !== undefined) await this.#consent(member.ref, call.consent, ctx);
          return answer(loaded.words("said_given", { to: target, at_work: true }));
        }
        if (denied) return stopped();
      }
    }
    // Nothing is awaited between this and its place in line, so two messages to one agent cannot both begin.
    if (member.retired || member.replacing || member.runner.working || member.waiting || this.#members.get(call.agent) !== member)
      return answer(loaded.words("busy", fieldsOf(member.ref)), true);
    if (ctx.signal.aborted) return said("");
    // A message past its definition's count after its first answer is answered, and the agent is not run.
    if (member.most !== undefined && member.messages >= member.most) return answer((await d.texts(ctx.agent.definition)).pastMessageCount?.({ agent: member.ref.definition, max: member.most }), true);
    if (call.keep !== undefined) member.kept = call.keep;
    member.messages += 1;
    const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
    if (pi !== undefined && member.conversation !== undefined) {
      member.waiting = true;
      let again: Again;
      let input: WorkInput;
      try {
        again = await this.#again(member, call, loaded, ctx.signal);
        if (ctx.signal.aborted) {
          member.messages -= 1;
          return said("");
        }
        const text = joined([member.before?.() ?? "", again.text, call.message]);
        input = await this.#continuing(member, text, again.atHand);
      } catch (error) {
        member.messages -= 1;
        throw error;
      } finally {
        member.waiting = false;
      }
      await this.#saveMember(pi.api.conversationId, member, "sub", false);
      const room = this.#room(member.ref, member.ref.definition, member.limits, again.atHand ?? [], () => member.door?.ratio() ?? this.#ratioOf(member.ref), loaded);
      if (call.consent !== undefined) await this.#consent(member.ref, call.consent, ctx);
      if (member.retired || member.replacing || this.#members.get(call.agent) !== member) return answer(loaded.words("busy", fieldsOf(member.ref)), true);
      this.#parkAway(pi.api.taskId, ctx, "agent_message");
      const key = "helper:0";
      const requestId = `message:${pi.api.taskId}:${ctx.callId}:0`;
      const launched = this.#beginParked(member, input, { parent, sent: again.sent, ...(member.for !== undefined ? { for: member.for } : {}), ...(room !== undefined ? { room: { ...room, added: "start" as const } } : {}) }, requestId, { taskId: pi.api.taskId, key }, ctx, "agent_message");
      const early = await launched.admitted;
      if (early !== undefined) {
        await this.#unparkAway(pi.api.taskId);
        return this.#receipted(member.ref, early, this.#result(member.ref, early, again.reports, loaded), { agent: ctx.agent, callId: ctx.callId }, loaded);
      }
      const helper: ParkedHelperEntry = {
        key,
        requestId,
        conversation: member.conversation as number,
        agent: member.ref,
        session: member.session ?? this.#d.ids(),
        ...(member.cacheSession !== undefined ? { cacheSession: member.cacheSession } : {}),
        level: member.level,
        kept: member.kept,
        task: member.task,
        ...(member.for !== undefined ? { for: member.for } : {}),
        operation: "sub",
        reports: [...again.reports],
        continued: true,
      };
      const checkpoint: ParkedCallCheckpoint = { rphHelper: 1, kind: "message", tool: "agent_message", callId: ctx.callId, parent, caller: ctx.agent, helpers: [helper] };
      return { content: [], park: { kind: "sleep", signals: [SubmissionSettled.key(key)], checkpoint: checkpoint as unknown as JsonValue } };
    }
    member.waiting = true;
    // While it waits for the agent's answer, the caller's own place among the agents at once is another's.
    const back = this.#away(ctx, "agent_message");
    return this.#hold(this.#continued(member, call, ctx, parent, ctx.signal, loaded).finally(back));
  }

  /**
   * Continues a member with a message, under `parent`'s call, in a place it waits for (in the order
   * asked, its wait traced, `signal` taking it out of the line): what of its definition's items it
   * is to be given comes with the message, and its start record says it was handed them. Its answer,
   * or none where it was stopped before it began.
   */
  async #continued(member: Member, call: MessageCall, ctx: ToolCtx, parent: ParentCall, signal: AbortSignal, loaded: Loaded): Promise<LoopToolResult> {
    let free: (() => void) | undefined;
    let again: Again = { text: "", sent: [], reports: [] };
    try {
      free = await this.#place(ctx, "agent_message", signal);
      if (free !== undefined && !signal.aborted) again = await this.#again(member, call, loaded, signal);
    } catch (error) {
      free?.();
      throw error;
    } finally {
      member.waiting = false;
    }
    if (free === undefined || signal.aborted) {
      free?.();
      member.messages -= 1;
      return said("");
    }
    const text = joined([member.before?.() ?? "", again.text, call.message]);
    const input = await this.#continuing(member, text, again.atHand);
    // Its next stretch's first request holds all its work so far: weighed as it is about to go, once its run's point did what it does; refused there, the message is taken out of its work again, so the next is weighed on its own.
    const room = this.#room(member.ref, member.ref.definition, member.limits, again.atHand ?? [], () => member.door?.ratio() ?? this.#ratioOf(member.ref), loaded);
    const work = this.#begin(member, input, { parent, sent: again.sent, ...(member.for !== undefined ? { for: member.for } : {}), ...(room !== undefined ? { room: { ...room, added: "start" as const } } : {}) }, signal, free);
    if (call.consent !== undefined) await this.#consent(member.ref, call.consent, ctx);
    return this.#end(member, work, signal, again.reports, loaded, { agent: ctx.agent, callId: ctx.callId });
  }

  /**
   * The message that continues a member: where it is given items at hand, a message of its own whose
   * items are things of its window, each its at-hand line, each taking the place of the copy before
   * it; else the text, as a message for it.
   */
  async #continuing(member: Member, text: string, atHand: readonly HandedText[] | undefined): Promise<WorkInput> {
    const window = this.#d.windows?.of(member.ref);
    if (window === undefined || atHand === undefined || atHand.length === 0 || member.runner.asking) return { message: text };
    const message = madeAs({ role: "user", content: [{ type: "text", text: text.trimEnd() }], timestamp: this.#d.trace.clock.now() } as Message, "brief");
    const homes: PlacedHome[] = [];
    window.place(homes, givenThings(message, atHand, homes, "brief").map((thing) => ({ ...thing, replaces: true as const })));
    return { messages: [await window.lay(message)] };
  }

  /**
   * What of its definition's items a member is to be given as a message continues it, with the
   * moment it is for (its task, the message and its purpose, C-T13): its definition's list for the
   * purpose the message names (`for`), which is its purpose from then on, else the list it was
   * handed. Each is asked again (`from: "again"`, C-T11) where it was handed it, else handed now
   * (`from: "definition"`), and laid out by the given part: each whose text changed since it was last
   * given, marked changed, and each it was not handed, marked new; nothing unchanged is given again.
   * Empty where nothing is. With it, each item given, with its size, which its requests' parts find
   * in them from then on; and the line for a purpose its definition does not have.
   */
  async #again(member: Member, call: MessageCall, loaded: Loaded, signal: AbortSignal): Promise<Again> {
    // What it is given is laid out as its own definition words it.
    const own = await this.#load(member.ref.definition);
    const d = this.#d;
    const reports: string[] = [];
    let names = [...member.again.keys()];
    const definition = call.for === undefined ? undefined : await d.guidance.definition(member.ref.definition, { ...this.runOf(member.ref.id), purpose: call.for });
    if (call.for !== undefined && definition !== undefined) {
      const purpose = givenFor(definition, call.for);
      names = [...purpose.names];
      member.for = call.for;
      const line = purpose.unknown ? loaded.words("no_purpose", { ...fieldsOf(member.ref), ...purposeFields(definition, call.for) }) : undefined;
      if (line !== undefined) reports.push(line);
    }
    if (names.length === 0) return { text: "", sent: [], reports };
    const slice = d.slice?.bind(d);
    const slices = d.slices?.bind(d);
    const asked: Wanted[] = names.map((ref) => ({ ref, from: member.again.has(ref) ? ("again" as const) : ("definition" as const) }));
    const moment: AttachMoment = { task: member.task, message: call.message, ...(member.for !== undefined ? { purpose: member.for } : {}) };
    // What it is given at hand stays at hand: a member that holds a window is given it as its line, saying whether it changed.
    const holds = member.holds === true;
    const given = await attach({ signal, env: d.env, scope: d.trace.scope, lines: own.lines, most: d.perCall(), moment, ...(slice !== undefined ? { slice } : {}), ...(holds && slices !== undefined ? { slices } : {}), ...(holds ? { atHand: true as const } : {}), ...this.#draft(), ...this.#sharedText() }, member.ref, asked);
    // Each text by the name it was found under: each slice of a kind given at hand by its own, so one unchanged is not given again.
    const before = member.texts ?? new Map([...member.again].flatMap(([name, text]) => (text !== undefined ? [[name, text] as const] : [])));
    // One given at hand waits while it is asking: the answer to its question is the message, which holds no thing of its window.
    const asking = member.runner.asking;
    const handed = given.blocks.filter((block) => before.get(block.name) !== block.text && !(asking && block.atHand === true)).map((block) => ({ block, name: block.name, text: block.text, had: before.has(block.name) }));
    // What it holds from now on: each name of its list, with its text as last given.
    member.again = new Map(names.map((name) => [name, given.blocks.find((block) => block.name === name)?.text ?? member.again.get(name)]));
    member.texts = new Map([...before, ...handed.map(({ name, text }) => [name, text] as const)]);
    if (handed.length === 0) return { text: "", sent: [], reports };
    member.found.push(...handed.map(({ name, text }) => ({ name, text })));
    // Through its door, as at its start: one past it, its line and its outline, at hand where it holds a window.
    const fresh = handed.map(({ block, had }) => handedText(block, undefined, had));
    const items = member.door === undefined ? fresh : await doored(member.door.gate, fresh, holds);
    const ratio = member.door?.ratio() ?? this.#ratioOf(member.ref);
    const laidText = await this.#laidTexts(items, ratio);
    const sent = sentOf(items.map((item) => ({ name: item.name, text: laidText.get(item.name) ?? item.text })), asked, ratio);
    // Without the given part, what it is given goes as it is, one after another.
    const text = own.given?.render({ again: true, attachments: items.map((item, at) => ({ name: marksOff(item.name), text: item.text, ...(handed[at]?.had === true ? { changed: true } : { new: true }) })) }).text ?? joined(items.map((item) => item.text));
    const atHand = items.filter((item) => item.atHand !== undefined);
    return { text, sent, reports, ...(atHand.length > 0 ? { atHand } : {}) };
  }

  /**
   * The turn's reply went out (§13.4): each sub-agent not kept ends, its session closing, and a later
   * message to it is answered with the `ended` line; one at work or waiting for a place ends once
   * that work does.
   */
  released(): void {
    for (const member of this.#members.values()) {
      if (member.kept || member.over) continue;
      if (member.runner.working || member.waiting) member.ending = true;
      else this.#finish(member);
    }
  }

  /** The definition of an agent this team made, by its handle; none for a handle it did not make (the turn's lead is the harness's own). */
  definitionOf(id: string): string | undefined {
    return this.#definitions.get(id);
  }

  /** The run an agent this team made was made for, by its handle: its definition is read for it. The general run for one it did not make, or made as a fork. */
  runOf(id: string): RunAs {
    return this.#runs.get(id) ?? {};
  }

  /** Whether a member has ended (its session closed), so a message to it is answered with the `ended` line; false for a handle the team did not make. */
  gone(id: string): boolean {
    return this.#members.get(id)?.over === true;
  }

  /** A member's work goes on under another call than the team set it going under (the turn's writer, asked again by `write_reply`): what it starts and waits for hangs under that call. */
  parented(id: string, parent: ParentCall): void {
    const member = this.#members.get(id);
    if (member !== undefined) member.parent = parent;
  }

  /** The turn's work is over once every agent of it has ended (§13.4): waits for each member's work still going, then ends every member, and waits for what holds a kept one on a seat to end. Standing-session `wait: false` helpers outlast their starting piece and are awaited separately via `asyncOver()`. */
  async over(): Promise<void> {
    for (const [id, release] of this.#workReleases) if (!this.#members.has(id)) {
      release();
      this.#workReleases.delete(id);
    }
    for (const [task, cp] of this.#questions) await (this.#d.speech ?? this.#d.playerSpeech)?.recover(task, cp, "ended");
    this.#questions.clear();
    for (const leave of [...this.#parkedListens.values()]) leave();
    this.#parkedListens.clear();
    while (this.#going.size > 0) await Promise.allSettled([...this.#going]);
    for (const member of this.#members.values()) {
      if (member.async === true && member.runner.working) continue;
      this.#finish(member);
    }
    while (this.#going.size > 0) await Promise.allSettled([...this.#going]);
  }

  /** Waits for any `wait: false` helpers of a standing session stretch that outlasted their starting piece (`ownerRun.end`). */
  async asyncOver(): Promise<void> {
    while (this.#asyncGoing.size > 0) await Promise.allSettled([...this.#asyncGoing]);
    for (const member of this.#members.values()) this.#finish(member);
  }

  /** A member ends: its session closes, its model's session is let go, and on a seat what holds a kept one ends. */
  #finish(member: Member): void {
    if (member.over) return;
    this.#workReleases.get(member.ref.id)?.();
    this.#workReleases.delete(member.ref.id);
    this.#notifying.delete(member.ref.id);
    this.#children.delete(member.ref.id);
    member.over = true;
    member.ending = false;
    if (member.async && !member.kept && !member.runner.asking) {
      member.runner.releaseContext();
      member.again.clear();
      member.texts?.clear();
    }
    this.#unkeptTasks.delete(member.ref.id);
    if (member.conversation !== undefined) this.#loopsOf(member.parent.agent).evict?.(member.conversation);
    this.#d.end?.(member.ref);
    if (member.session !== undefined) this.#d.models.ended?.(this.#d.trace.scope.user, member.session);
    const anchor = member.anchor;
    if (anchor !== undefined)
      void this.#hold(
        anchor.end().catch((error: unknown) => {
          const words = error instanceof Error ? error.message : String(error);
          const chat = this.#d.trace.scope.chat;
          if (chat !== undefined) this.#d.env.log.warn("A kept agent's hold in the chat's database did not end.", { agent: member.ref.id, chat, error: words });
          else this.#d.env.log.warn("A kept agent's hold in the session's database did not end.", { agent: member.ref.id, error: words });
        }),
      );
  }

  /** Work the turn's end waits for, until it settles. */
  #hold<T>(work: Promise<T>): Promise<T> {
    this.#going.add(work);
    void work.then(
      () => this.#going.delete(work),
      () => this.#going.delete(work),
    );
    return work;
  }

  /** Drops what an agent the caller started wrote this turn, which the host staged under the turn (§13.4); the host says what that undoes. */
  async drop(call: DropCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const pi = (ctx as LoopToolCtx).pi;
    const d = this.#d;
    const { words } = await this.#load(ctx.agent.definition);
    let member = this.#members.get(call.agent);
    if (member === undefined && pi !== undefined) member = await this.#restoreMember(pi.api.conversationId, call.agent);
    // A session the caller said words to: what each stretch of it wrote this turn is dropped, by its handle, as any agent's.
    if (member === undefined) {
      const session = await this.#named(call.agent, ctx.agent);
      if (session !== undefined) return this.#dropSession(session, ctx, words);
    }
    if (member === undefined || member.ref.parent !== ctx.agent.id) return answer(words("no_handle", { agent: call.agent }), true);
    // What it writes while it works would come after the drop.
    if (member.runner.working) return answer(words("busy", fieldsOf(member.ref)), true);
    try {
      await d.env.events.dropStaged(d.trace.scope, member.ref);
      d.dropped?.(member.ref);
    } catch (error) {
      d.env.log.error("The host could not drop a sub-agent's writes.", { agent: member.ref.id, error: error instanceof Error ? error.message : String(error) });
      return answer(words("not_dropped", fieldsOf(member.ref)), true);
    }
    return answer(words("dropped", fieldsOf(member.ref)));
  }

  /** Drops what each stretch of a session wrote this turn, by the handles its stretches took in the run (`TeamDeps.shared`); none known: no handle of it. */
  async #dropSession(session: Reached, ctx: ToolCtx, words: Words): Promise<LoopToolResult> {
    const d = this.#d;
    const ref = await this.#sessionRef(session);
    const fields = { ...fieldsOf(ref), agent: addressOf(session.key) };
    const handles = d.shared?.handles?.get(session.key) ?? [];
    // Only a session the caller said words to this run, as only the agent that started one drops its writes.
    if (handles.length === 0 || this.#spoken.get(ctx.agent.id)?.has(session.key) !== true) return answer(words("no_handle", { agent: addressOf(session.key) }), true);
    try {
      for (const id of handles) {
        await d.env.events.dropStaged(d.trace.scope, { ...ref, id });
        d.dropped?.({ ...ref, id });
      }
    } catch (error) {
      d.env.log.error("The host could not drop a standing session's writes.", { agent: session.key, error: error instanceof Error ? error.message : String(error) });
      return answer(words("not_dropped", fields), true);
    }
    return answer(words("dropped", fields));
  }

  /** How an item named `reply:<part>` or `reply:*` is found: in the turn's draft, where the team was given it. */
  #draft(): { draft?: (name: string) => string | undefined } {
    const draft = this.#d.draft;
    return draft === undefined ? {} : { draft: (name) => draft.call(this.#d, name) };
  }

  /** What the team reads, as `definition` words it (`Guidance.as`), or the general files where none is named. */
  #load(definition?: string): Promise<Loaded> {
    const key = definition ?? "";
    let loading = this.#loaded.get(key);
    if (loading !== undefined) return loading;
    loading = (async (): Promise<Loaded> => {
      const guidance = definition === undefined ? this.#d.guidance : this.#d.guidance.as(definition);
      const [brief, jobBrief, question, lines, given] = await Promise.all([guidance.part(BRIEF_PART), guidance.part(JOB_BRIEF_PART), guidance.part(QUESTION_PART), guidance.part(LINES_PART), guidance.part(GIVEN_PART)]);
      const wordLines = lines?.format === "lines" ? lines : undefined;
      return { brief: template(brief), jobBrief: template(jobBrief), question: template(question), lines: wordLines, given: template(given), words: (name, fields) => wordLines?.line(name, fields) };
    })().catch((error: unknown) => {
      // A read that failed is tried again by the next call.
      this.#loaded.delete(key);
      throw error;
    });
    this.#loaded.set(key, loading);
    return loading;
  }

  /** Synchronously takes one turn place and one chat place where both are free; undefined otherwise. */
  #tryTakePlace(): (() => void) | undefined {
    const d = this.#d;
    const line = (this.#line ??= d.shared?.places ?? new PlaceLine(d.settings().agentsAtOnce));
    const free = line.tryTake();
    if (free === undefined) return undefined;
    const chat = d.chatPlaces?.();
    if (chat === undefined) return free;
    const freeChat = chat.tryTake();
    if (freeChat === undefined) {
      free();
      return undefined;
    }
    return () => {
      free();
      freeChat();
    };
  }

  /**
   * The child's concurrency gate at `beforeTurn`: takes a place synchronously where one is free
   * (passing the gate immediately), else queues in the turn and chat lines and returns `{ until }`
   * so Pi Durable parks the child's generation on `PLACE` until a place is granted.
   */
  #placeGate(member: Member): { until: Promise<void> } | undefined {
    if (member.free !== undefined || member.over) return undefined;
    if (member.placing !== undefined) return { until: member.placing };
    const taken = this.#tryTakePlace();
    if (taken !== undefined) {
      member.free = taken;
      return undefined;
    }
    const signal = member.stretchStop?.signal;
    const waitCtx = member.waitCtx ?? { agent: member.ref, callId: member.parent.call, signal: signal ?? new AbortController().signal };
    const promise = this.#place(waitCtx, member.waitTool ?? "delegate", signal).then((free) => {
      member.placing = undefined;
      if (free === undefined) return;
      if (member.over || member.away > 0 || !member.runner.working || member.free !== undefined) free();
      else member.free = free;
    });
    member.placing = promise;
    return { until: promise };
  }

  /**
   * Yields the caller's place while its tool task `taskId` is parked on `SubmissionSettled`: for a
   * sub-agent `Member`, frees its place immediately (its own `beforeTurn` gate re-acquires one before
   * its next model request); for a non-member (standing stretch, job first agent), yields via
   * `TeamDeps.away` and records the reclaim hook under `taskId`.
   */
  #parkAway(taskId: TaskId, ctx: Pick<ToolCtx, "agent" | "callId" | "signal">, tool: string): void {
    const id = taskId as number;
    if (this.#awayHolds.has(id)) return;
    const member = this.#members.get(ctx.agent.id);
    if (member !== undefined) {
      member.away += 1;
      const free = member.free;
      if (free !== undefined) {
        member.free = undefined;
        free();
      }
      let released = false;
      const done = (): void => {
        if (released) return;
        released = true;
        member.away = Math.max(0, member.away - 1);
      };
      this.#awayHolds.set(id, { back: async () => done(), drop: done });
      return;
    }
    const away = this.#d.away?.(ctx.agent);
    if (away === undefined) return;
    let released = false;
    this.#awayHolds.set(id, {
      back: async () => {
        if (released) return;
        released = true;
        await away();
      },
      drop: () => {
        released = true;
      },
    });
  }

  /** Reclaims (or drops on abort) the caller's yielded place for parked tool task `taskId`. */
  async #unparkAway(taskId: TaskId, aborted = false): Promise<void> {
    const id = taskId as number;
    this.#questions.delete(taskId);
    const leaveListen = this.#parkedListens.get(id);
    if (leaveListen !== undefined) {
      this.#parkedListens.delete(id);
      leaveListen();
    }
    const hold = this.#awayHolds.get(id);
    if (hold === undefined) return;
    this.#awayHolds.delete(id);
    if (aborted) hold.drop();
    else await hold.back();
  }

  /** Builds a lookup from helper handle or piece name to matching helper handle(s) on `conversation`. */
  async #helperLookup(conversation: ConversationId, callerId: string): Promise<(name: string) => string[]> {
    const byName = new Map<string, Set<string>>();
    const add = (key: string, handle: string): void => {
      let set = byName.get(key);
      if (set === undefined) {
        set = new Set();
        byName.set(key, set);
      }
      set.add(handle);
    };
    for (const m of this.#members.values()) {
      if (m.ref.parent !== callerId) continue;
      add(m.ref.id, m.ref.id);
      if (m.name !== undefined) add(m.name, m.ref.id);
    }
    const loops = this.#loopsOf(callerId);
    const stored = (await loops.readMembers?.(conversation)) ?? {};
    for (const raw of Object.values(stored)) {
      const m = raw as unknown as StoredMember;
      if (typeof m?.ref?.id !== "string") continue;
      add(m.ref.id, m.ref.id);
      if (typeof m.name === "string") add(m.name, m.ref.id);
    }
    const active = (await loops.activeHelpers?.(conversation)) ?? [];
    for (const h of active) {
      add(h.input.agent.id, h.input.agent.id);
      if (h.input.name !== undefined) add(h.input.name, h.input.agent.id);
    }
    return (name: string) => [...(byName.get(name) ?? [])];
  }

  /**
   * Starts a `wait: false` helper stretch backed by a conversation-owned `rph.helper` reporter task:
   * acquires places via `#placeGate`, admits its submission with `notify` pointing to `rph.helper`,
   * and settles in the background (outlasting its starting piece when `wakeStarter` is true).
   */
  #beginAsync(
    member: Member,
    input: WorkInput,
    options: WorkOptions & { parent: ParentCall },
    requestId: string,
    notify: HelperSubmit["notify"] | undefined,
    waitCtx: Pick<ToolCtx, "agent" | "callId" | "signal">,
    tool: string,
    wakeStarter: boolean,
    turnTag: string,
    callerKey: SessionKey,
  ): { admitted: Promise<AgentOutcome | undefined>; done: Promise<AgentOutcome> } {
    member.parent = options.parent;
    member.waitCtx = waitCtx;
    member.waitTool = tool;
    const stretchStop = new AbortController();
    member.stretchStop = stretchStop;
    const admission = Promise.withResolvers<void>();
    let wasAdmitted = false;
    const submit: HelperSubmit | undefined =
      notify !== undefined
        ? {
            requestId,
            notify,
            onAdmitted: () => {
              wasAdmitted = true;
              admission.resolve();
            },
          }
        : undefined;
    const { stopHelper, run } = outsideCall(() => {
      const work = member.runner.start(input, { ...options, ...(submit !== undefined ? { submit } : {}) });
      for (const text of member.told?.splice(0) ?? []) member.runner.tell(text);
      const stopHelper = (): void => {
        stretchStop.abort();
        work.stop();
      };
      const untrack = this.#d.track({
        runner: member.runner,
        work: { done: work.done, stop: stopHelper },
      });
      const run = (async (): Promise<AgentOutcome> => {
        let outcome: AgentOutcome;
        try {
          outcome = await work.done;
        } finally {
          stretchStop.abort();
          const free = member.free;
          member.free = undefined;
          member.owed = false;
          member.placing = undefined;
          free?.();
          untrack();
        }
        member.ended?.(outcome, member.parent);
        if (outcome.status === "asked") this.#d.progress?.("question", {}, member.ref);
        if (outcome.status === "failed") this.#d.env.log.warn("A sub-agent's work failed.", { agent: member.ref.id, failure: outcome.failure ?? "harness", error: outcome.error ?? "" });
        if (member.conversation !== undefined) {
          await this.#loopsOf(member.parent.agent).saveOutcome?.(member.conversation, requestId, outcome as unknown as JsonObject).catch(() => undefined);
          await this.#notifySaved(member, outcome);
        }
        if (!member.kept) this.#finish(member);
        await this.#d.loops.notifyHeard?.().catch(() => undefined);
        return outcome;
      })();
      return { stopHelper, run };
    });
    const done = wakeStarter ? this.#holdAsync(run) : this.#hold(run);
    this.#outcomes.set(requestId, done);
    const chatScope = this.#chat();
    if (wakeStarter && member.conversation !== undefined && chatScope !== undefined) {
      this.#d.standing?.trackAsyncHelper?.({
        scope: chatScope,
        key: callerKey,
        turn: turnTag,
        conversation: member.conversation,
        stop: stopHelper,
        done,
      });
    }
    const admitted = Promise.race([
      admission.promise.then(() => undefined),
      done.then((outcome) => (wasAdmitted ? undefined : outcome)),
    ]);
    return { admitted, done };
  }

  /** Tracks a standing-session `wait: false` helper separately from `#going` so `over()` does not block its starting piece. */
  #holdAsync<T>(work: Promise<T>): Promise<T> {
    this.#asyncGoing.add(work);
    void work.then(
      () => this.#asyncGoing.delete(work),
      () => this.#asyncGoing.delete(work),
    );
    return work;
  }

  /** Resumes a surviving `wait: false` helper conversation on its session's seat after a restart (called for resting standing sessions when the chat seat opens, or from `resumeParked`). */
  async resumeAsyncHelper(helperConversation: ConversationId, input: HelperReporterInput, wait = false): Promise<void> {
    this.#recordHandle(input.agent);
    if (this.#outcomes.has(input.requestId)) return;
    const loops = this.#loopsOf(input.parent.agent);
    if (loops.isTaken?.(helperConversation) === true) return;
    const live = (await loops.isLive?.(helperConversation)) === true;
    if (!live) return;
    const cp: ParkedCallCheckpoint = { rphHelper: 1, kind: input.tool, tool: input.tool, callId: input.callId, parent: input.parent, caller: input.caller, helpers: [] };
    const entry: ParkedHelperEntry = {
      key: input.signalKey,
      requestId: input.requestId,
      conversation: helperConversation as number,
      agent: input.agent,
      session: input.helperSession,
      ...(input.cacheSession !== undefined ? { cacheSession: input.cacheSession } : {}),
      level: input.level,
      kept: input.kept,
      task: input.task,
      ...(input.for !== undefined ? { for: input.for } : {}),
      operation: input.operation,
      ...(input.fork === true ? { fork: true } : {}),
      reports: input.reports ?? [],
    };
    if (this.#d.children) {
      const all = await loops.readMembers?.(input.callerConversation);
      const row = all?.[input.agent.id] as unknown as StoredMember | undefined;
      if (!row?.child || !this.#matches(input.callerConversation, row) || row.child.call !== input.callId ||
        row.conversation !== helperConversation || !same(row.ref, input.agent)) return;
      this.#children.set(input.agent.id, row.child);
      if (row.kept && loops.attachWork && !this.#workReleases.has(input.agent.id))
        await this.attachWork(input.callerConversation, input.agent.id, loops);
    }
    const member = await this.#reconstructHelper(entry, cp);
    if (member === undefined) {
      loops.abort?.(helperConversation);
      return;
    }
    member.async = true;
    if (input.name !== undefined) member.name = input.name;
    const begun = this.#beginAsync(member, { resume: true }, { parent: input.parent, resumed: true }, input.requestId, undefined, { agent: input.caller, callId: input.callId, signal: new AbortController().signal }, input.tool, input.wakeStarter, input.turn, input.callerKey);
    if (wait) await begun.done;
  }

  /**
   * Starts a helper stretch whose caller tool call parks on `SubmissionSettled`: the helper acquires
   * its turn/chat place at its own `beforeTurn` gate (`#placeGate`), admits its submission with
   * `requestId` and `notify`, persists its `AgentOutcome` to its conversation when done, and settles
   * in the background. `admitted` resolves to `undefined` once the submission is durably admitted, or
   * to the `AgentOutcome` if the stretch ended before admitting a submission.
   */
  #beginParked(
    member: Member,
    input: WorkInput,
    options: WorkOptions & { parent: ParentCall },
    requestId: string,
    notify: HelperSubmit["notify"] | undefined,
    waitCtx: Pick<ToolCtx, "agent" | "callId" | "signal">,
    tool: string,
  ): { admitted: Promise<AgentOutcome | undefined>; done: Promise<AgentOutcome> } {
    member.parent = options.parent;
    member.waitCtx = waitCtx;
    member.waitTool = tool;
    const stretchStop = new AbortController();
    member.stretchStop = stretchStop;
    const admission = Promise.withResolvers<void>();
    let wasAdmitted = false;
    const submit: HelperSubmit | undefined =
      notify !== undefined
        ? {
            requestId,
            notify,
            onAdmitted: () => {
              wasAdmitted = true;
              admission.resolve();
            },
          }
        : undefined;
    const done = outsideCall(() => {
      const work = member.runner.start(input, { ...options, ...(submit !== undefined ? { submit } : {}) });
      for (const text of member.told?.splice(0) ?? []) member.runner.tell(text);
      const untrack = this.#d.track({
        runner: member.runner,
        work: {
          done: work.done,
          stop: () => {
            stretchStop.abort();
            work.stop();
          },
          stopAtNextRequest: () => work.stopAtNextRequest?.(),
        },
      });
      return this.#hold(
        (async (): Promise<AgentOutcome> => {
          let outcome: AgentOutcome;
          try {
            outcome = await work.done;
          } finally {
            stretchStop.abort();
            const free = member.free;
            member.free = undefined;
            member.owed = false;
            member.placing = undefined;
            free?.();
            untrack();
          }
          member.ended?.(outcome, member.parent);
          if (member.ending) this.#finish(member);
          if (outcome.status === "asked") this.#d.progress?.("question", {}, member.ref);
          if (outcome.status === "failed") this.#d.env.log.warn("A sub-agent's work failed.", { agent: member.ref.id, failure: outcome.failure ?? "harness", error: outcome.error ?? "" });
          if (member.conversation !== undefined) {
            await this.#loopsOf(member.parent.agent).saveOutcome?.(member.conversation, requestId, outcome as unknown as JsonObject).catch(() => undefined);
            await this.#notifySaved(member, outcome);
          }
          return outcome;
        })(),
      );
    });
    this.#outcomes.set(requestId, done);
    const admitted = Promise.race([
      admission.promise.then(() => undefined),
      done.then((outcome) => (wasAdmitted ? undefined : outcome)),
    ]);
    return { admitted, done };
  }

  /**
   * Resumes a parked `delegate`, `task`, `reader`, or `agent_message` call once woken on
   * `SubmissionSettled`: if any helper has not yet settled, sleeps on the remaining unsettled keys;
   * once all have settled, collects every outcome (in-process or persisted from before a restart) and
   * formats the exact tool answer.
   */
  async #wakeParked(cp: ParkedCallCheckpoint, ctx: ToolCtx, pi: NonNullable<LoopToolCtx["pi"]>): Promise<LoopToolResult> {
    const settled = new Map<string, SettledSubmissionRecord>();
    const pending: ParkedHelperEntry[] = [];
    for (const h of cp.helpers) {
      const sig = await pi.api.readSignal(SubmissionSettled, h.key, pi.context);
      if (sig?.kind === "value") settled.set(h.key, sig.value);
      else pending.push(h);
    }
    if (pending.length > 0) {
      return { content: [], park: { kind: "sleep", signals: pending.map((h) => SubmissionSettled.key(h.key)), checkpoint: cp as unknown as JsonValue } };
    }
    await this.#unparkAway(pi.api.taskId);
    const outcomes = new Map<string, AgentOutcome>();
    for (const h of cp.helpers) {
      this.#recordHandle(h.agent);
      const inProcess = this.#outcomes.get(h.requestId);
      if (inProcess !== undefined) {
        this.#outcomes.delete(h.requestId);
        outcomes.set(h.key, await inProcess);
      } else {
        const stored = await this.#loopsOf(ctx.agent.id).readOutcome?.(h.conversation as ConversationId, h.requestId, settled.get(h.key));
        outcomes.set(h.key, this.#outcomeFrom(h.agent, stored, settled.get(h.key)));
      }
    }
    const loaded = await this.#load(ctx.agent.definition);
    if (cp.kind === "delegate" || cp.kind === "message") {
      const h = cp.helpers[0]!;
      const outcome = outcomes.get(h.key)!;
      return withNotice(await this.#receipted(h.agent, outcome, this.#result(h.agent, outcome, h.reports, loaded), { agent: ctx.agent, callId: ctx.callId }, loaded), h.notice);
    }
    if (cp.kind === "reader") {
      const h = cp.helpers[0]!;
      const outcome = outcomes.get(h.key)!;
      const member = this.#members.get(h.agent.id);
      if (member !== undefined) {
        this.#finish(member);
        this.#members.delete(member.ref.id);
      }
      return this.#readerResult(h.agent, outcome, h.sources ?? 0, h.reports, loaded);
    }
    // `task`: assemble each piece in its asked order and format the exact receipts.
    const pieces: Piece[] = (cp.pieces ?? []).map((p): Piece => {
      const base: TaskPiece = { brief: "", attach: [], ...(p.name !== undefined ? { name: p.name } : {}) };
      if (p.session !== undefined) {
        const result: LoopToolResult = {
          content: p.session.text === "" ? [] : [{ type: "text", text: p.session.text }],
          ...(p.session.reports !== undefined ? { reports: p.session.reports } : {}),
          ...(p.session.marks !== undefined ? { marks: p.session.marks } : {}),
        };
        return { piece: base, agent: p.agent, sessionHandle: p.session.handle, result };
      }
      if (p.helper !== undefined) {
        const h = cp.helpers[p.helper]!;
        const outcome = outcomes.get(h.key)!;
        if (!h.kept && outcome.status !== "asked") this.#loopsOf(ctx.agent.id).evict?.(h.conversation as ConversationId);
        return { piece: { ...base, brief: h.task }, agent: p.agent, ...(h.notice !== undefined ? { notice: h.notice } : {}), handle: h.agent.id, outcome, result: this.#result(h.agent, outcome, h.reports, loaded) };
      }
      return { piece: base, agent: p.agent, ...(p.why !== undefined ? { why: p.why } : {}) };
    });
    return this.#receipts(pieces, ctx, cp.folder ?? "", loaded, cp.alone === true);
  }

  /**
   * Called when a conversation left parked by a restart is taken up (`Seat.run`): finds every parked
   * helper tool task AND every live `wait: false` `rph.helper` task on `conversation` and reconstructs
   * and wakes any child helper conversation that is still live, without re-running completed helpers.
   */
  parkedRunner(conversation: ConversationId, loops = this.#d.loops) {
    const captured = this.#d.children?.capture();
    const resume = () => this.resumeParked(conversation, loops);
    return captured ? () => captured(resume) : resume;
  }

  async resumeParked(conversation: ConversationId, loops = this.#d.loops): Promise<void> {
    const { children, trace } = this.#d;
    if (children && loops.attachWork && loops.readMembers) {
      const saved = await children.members(trace.scope, trace.run, conversation, () => loops.readMembers!(conversation));
      if (saved) {
        const { rows: all, actor } = saved;
        let left = saved.scan;
        for (const id in all) {
          if (--left < 0) throw new Error("work_scan");
          if (!Object.hasOwn(all, id) || this.#children.has(id)) continue;
          const row = all[id] as unknown as StoredMember;
          if (!row?.child || row.ref?.id !== id || row.ref.parent !== actor || !this.#matches(conversation, row)) continue;
          this.#recordHandle(row.ref);
          this.#children.set(id, row.child);
          this.#started += 1;
          if (row.kept && !row.over) await this.attachWork(conversation, id, loops);
        }
      }
    }
    const tasks = (await loops.parkedTasks?.(conversation)) ?? [];
    for (const task of tasks) {
      if (isPlayerCheckpoint(task.checkpoint)) {
        const agent = await (this.#d.speech ?? this.#d.playerSpeech)?.recover(task.taskId, task.checkpoint);
        if (agent) {
          this.#questions.set(task.taskId, task.checkpoint);
          this.#parkAway(task.taskId, { agent, callId: task.callId, signal: new AbortController().signal }, "say");
        }
        continue;
      }
      if (isParkedSayCheckpoint(task.checkpoint)) {
        const cp = task.checkpoint;
        this.#parkAway(task.taskId, { agent: cp.caller, callId: cp.callId, signal: new AbortController().signal }, cp.tool);
        continue;
      }
      if (isParkedListenCheckpoint(task.checkpoint)) {
        const cp = task.checkpoint;
        this.#parkAway(task.taskId, { agent: cp.caller, callId: cp.callId, signal: new AbortController().signal }, "listen");
        const scope = this.#chat();
        const standing = this.#d.standing;
        if (scope !== undefined && standing?.enterParkedListen !== undefined) {
          const tid = task.taskId as number;
          if (!this.#parkedListens.has(tid)) {
            const who = this.#speaker(cp.caller);
            this.#parkedListens.set(tid, () => standing.leaveParkedListen?.(scope, who, tid));
            standing.enterParkedListen(scope, who, tid, { notify: false });
          }
        }
        continue;
      }
      if (!isParkedCheckpoint(task.checkpoint)) continue;
      const cp = task.checkpoint;
      for (const h of cp.helpers) {
        this.#recordHandle(h.agent);
        if (this.#outcomes.has(h.requestId)) continue;
        const live = (await loops.isLive?.(h.conversation as ConversationId)) === true;
        if (!live) continue;
        this.#parkAway(task.taskId, { agent: cp.caller, callId: cp.callId, signal: new AbortController().signal }, cp.tool);
        const member = await this.#reconstructHelper(h, cp);
        if (member === undefined) {
          loops.abort?.(h.conversation as ConversationId);
          continue;
        }
        this.#beginParked(member, { resume: true }, { parent: cp.parent, resumed: true }, h.requestId, undefined, { agent: cp.caller, callId: cp.callId, signal: new AbortController().signal }, cp.tool);
      }
    }
    const asyncTasks = (await loops.activeHelpers?.(conversation)) ?? [];
    for (const item of asyncTasks) {
      await this.resumeAsyncHelper(item.helperConversation, item.input);
    }
  }

  #matches(parent: ConversationId, row: StoredMember): boolean {
    const { child, ref } = row;
    const { trace } = this.#d;
    return !!child?.custody && child.parent === parent && child.run === trace.run && child.call === row.parent?.call &&
      child.run === row.parent?.run && row.parent?.agent === ref.parent && child.session === row.session &&
      child.role === row.operation && child.kept === row.kept && child.fork === !!row.fork &&
      child.conversation === row.conversation && same(child.agent, ref) && same(child.scope, runScope(trace.scope)) &&
      Number.isSafeInteger(child.task) && child.task > 0 && Number.isSafeInteger(child.slot) && child.slot >= 0;
  }

  readonly #children = new Map<string, ChildPin>();
  readonly #notifying = new Set<string>();

  async #hooks(options: Omit<RunnerOptions, "loop">, loop: WorkMaker, loops: TeamLoops, parent?: ParentCall,
    start?: { launch?: Launch; kept: boolean; fork: boolean; reporterTaskId?: TaskId; anchor?: KeptLoop; brief?: ChildPin["brief"] }) {
    const { children, evidence, trace } = this.#d;
    const capture = (child?: ChildPin) => ({
      evidence: evidence?.(options, loop, child), cancelParked: this.parkCleanup(options, loop),
      ...(loop.conversation !== undefined && { resumeParked: this.parkedRunner(loop.conversation, loops) })
    });
    const { agent, session, operation } = options;
    if (operation === "job" && this.#d.jobOpening) return this.#d.jobOpening(agent, loop, capture);
    if (!children || operation !== "sub" && operation !== "task") return capture();
    const launch = start?.launch;
    try {
      if (!parent || !loop.conversation || !session || start && !launch) throw new Error("work_child");
      const facts = launch && start ? {
        ...launch, agent, role: operation, kept: start.kept, fork: start.fork, conversation: loop.conversation,
        session, call: parent.call, scope: runScope(trace.scope), run: trace.run
      } as const : this.#children.get(agent.id);
      if (!facts || !evidence || facts.run !== trace.run || facts.role !== operation ||
        parent.agent !== agent.parent || parent.run !== trace.run || facts.session !== session ||
        facts.conversation !== loop.conversation || !same(agent, facts.agent) ||
        !same(runScope(trace.scope), facts.scope)) throw new Error("work_child");
      const brief = start ? start.brief : this.#children.get(agent.id)?.brief;
      const { pin, hooks } = await children.bind(facts, held => {
        const pin = brief ? Object.freeze({ ...held, brief: Object.freeze({ ...brief }) }) : held;
        return { pin, hooks: capture(pin) };
      });
      if (launch) this.#children.set(agent.id, pin);
      return hooks;
    } catch (error) {
      await start?.anchor?.end();
      if (start?.reporterTaskId !== undefined && launch)
        await loops.abortHelpers?.({ conversation: launch.parent as ConversationId, taskId: start.reporterTaskId });
      throw error;
    }
  }

  async #notifySaved(member: Member, outcome: AgentOutcome) {
    if (!this.#notifying.delete(member.ref.id) || member.over || !member.kept || outcome.status !== "done") return;
    const facts = this.#children.get(member.ref.id);
    if (facts) await this.#d.children?.saved(facts);
  }

  /** Capture the same producer as this runner, including a resumed member. */
  parkCleanup(options: Pick<RunnerOptions, "agent" | "operation" | "session">, loop: WorkMaker): NonNullable<RunnerOptions["cancelParked"]> {
    const cancel = this.#d.cancelWork?.(options, loop);
    return (id, tool, task, cp) => tool === "work_wait" && cancel ? cancel(id, task, cp) : this.cancelParked(id, tool, task, cp);
  }

  /** Called when a parked tool task is aborted while parked: releases caller away holds and aborts helper conversations not owned by the task. */
  async cancelParked(_callId: string, _tool: string, taskId: TaskId, checkpoint: JsonValue | undefined): Promise<void> {
    await this.#unparkAway(taskId, true);
    if (isPlayerCheckpoint(checkpoint)) {
      await (this.#d.speech ?? this.#d.playerSpeech)?.recover(taskId, checkpoint, "stopped");
      return;
    }
    if (!isParkedCheckpoint(checkpoint)) return;
    for (const h of checkpoint.helpers) {
      if (h.continued === true || h.kept) this.#d.loops.abort?.(h.conversation as ConversationId);
    }
  }

  /** Bind a specific saved helper on this Team's own seat. A new opening
   * must attach again. Only the authenticated placement callback can launch. */
  async attachWork(parent: ConversationId, id: string, loops = this.#d.loops) {
    const attach = loops.attachWork;
    if (!attach) throw new Error("work_unavailable");
    const { trace } = this.#d;
    const release = await attach(parent, id, {
      standing: this.#d.key,
      status: (route, data, limits) => {
        const member = data as unknown as StoredMember;
        const { supervisor, agent, run, scope } = route;
        const budget = limits.budgetLimit;
        if (this.#d.children && (!this.#matches(parent, member) || !same(member.child, this.#children.get(id)))) return;
        if (!agent || !same(agent, member.ref) || member.kept !== true || member.over !== false ||
          !["sub", "task"].includes(member.operation) || !Number.isSafeInteger(member.level) || member.level < 1 ||
          !Number.isSafeInteger(member.messages) || member.messages < 0 ||
          !member.parent?.call || member.parent.agent !== agent.parent || member.parent.run !== run || run !== trace.run ||
          member.session !== scope.session || member.conversation !== route.conversation || this.#members.get(id)?.over ||
          trace.scope.user !== supervisor.user || trace.scope.chat !== supervisor.chat ||
          trace.scope.session !== supervisor.session || trace.scope.turn !== supervisor.turn || agent.job !== this.#d.job ||
          member.level > Math.min(this.#d.settings().depth, budget.depth ?? Infinity) || this.#d.budget().reached(agent).length ||
          budget.cost !== undefined || budget.askAt !== undefined || budget.calls === 0 || budget.atOnce === 0 ||
          limits.lifetime !== route.limits.lifetime ||
          !(limits.lifetime === "scoped" || limits.lifetime === "standing" && this.#d.key && trace.scope.chat !== undefined ||
            limits.lifetime === "job" && agent.job && agent.job === run && this.#d.budget().per === "job")) return;
        return trace.hold?.held || trace.hold?.agent?.(agent, trace.scope)?.held ? "held" : "ready";
      },
      resume: async (route, data, placed, current, validate) => {
        const saved = data as unknown as StoredMember;
        const { parent, ref } = saved;
        const conversation = route.conversation as ConversationId;
        if (!parent || !current() || this.#outcomes.has(placed.request) || loops.isTaken?.(conversation) ||
          this.#members.get(id)?.runner.working) return;
        const cp = { callId: parent.call, parent };
        const entry: ParkedHelperEntry = { key: placed.notify.key, requestId: placed.request, conversation,
          agent: ref, session: saved.session, cacheSession: saved.cacheSession, level: saved.level,
          kept: saved.kept, task: saved.task, for: saved.for, operation: saved.operation, fork: saved.fork, reports: [] };
        let done: Promise<AgentOutcome> | undefined;
        await this.#reconstructHelper(entry, cp, { placement: placed, limits: placed.limits, current, validate, loops,
          start: member => {
            member.messages = saved.messages;
            member.owed = route.owed;
            done = this.#beginAsync(member, { resume: true }, { parent, resumed: true }, placed.request,
              undefined, { agent: ref, callId: parent.call, signal: new AbortController().signal }, "agent_message",
              false, trace.scope.turn ?? "", parent.agent).done;
          },
        });
        await done;
      }
    });
    this.#workReleases.set(id, release);
    return () => {
      if (this.#workReleases.get(id) === release) this.#workReleases.delete(id);
      release();
    };
  }

  readonly #workReleases = new Map<string, () => void>();

  /** Reconstruct over the existing Pi conversation. */
  async #reconstructHelper(h: ParkedHelperEntry,
    cp: Pick<ParkedCallCheckpoint, "parent" | "callId"> & { caller?: AgentRef },
    assignment?: { placement: Placement; limits: Placement["limits"]; loops: TeamLoops; current(): boolean; validate(): Promise<boolean>;
      start(member: Member): void }): Promise<Member | undefined> {
    const existing = this.#members.get(h.agent.id);
    if (existing !== undefined && !assignment) return existing;
    const available = () => this.#members.get(h.agent.id) === existing &&
      (!existing || existing.kept && !existing.over && !existing.ending && !existing.waiting && !existing.placing &&
        !existing.runner.working && existing.runner.idle && !existing.runner.asking);
    if (assignment && (existing?.replacing || !available() || !assignment.current())) return;
    const d = this.#d;
    const loops = assignment?.loops ?? this.#loopsOf(cp.parent.agent);
    const resumed = await loops.resume?.(h.conversation as ConversationId, assignment?.placement);
    if (resumed === undefined) return undefined;
    const playsUser = await this.#playsUser(h.agent.definition, h.agent.plays);
    const run: RunAs = {
      ways: h.fork === true ? (d.job !== undefined ? (["fork", "job-helper"] as const) : (["fork"] as const)) : h.operation === "reader" ? (["reader"] as const) : ([d.job !== undefined ? "job-helper" : "helper"] as const),
      ...(h.for !== undefined ? { purpose: h.for } : {}),
      ...(playsUser ? { playsUser: true as const } : {}),
    };
    const definition = await d.guidance.definition(h.agent.definition, run);
    if (definition === undefined) return undefined;
    const means = await d.means(definition.name, run);
    const { connection, limits } = means;
    let model: AgentModel;
    try {
      model = await d.models.agentModel(connection.choice);
    } catch (error) {
      d.env.log.warn("A resumed sub-agent has no model to run on.", { agent: definition.name, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
    const ref = h.agent;
    if (h.operation === "reader") confineReader(ref, h.allowedPaths ?? []);
    if (!assignment) {
      this.#recordHandle(ref);
      this.#runs.set(ref.id, run);
    }
    const held = d.hold(definition.tools);
    const permitted = filterPermittedTools(held.tools, definition, { ...(d.registry !== undefined ? { registry: d.registry } : {}), played: ref.plays !== undefined });
    const allowed = (tool: { right?: string }) => !assignment || !!tool.right && assignment.limits.rightsLimit.includes(tool.right);
    const rawTools = await worded(assignment ? permitted.filter(allowed) : permitted, d.guidance.as(definition.name));
    const terms = d.terms(means.sampling);
    const ratio = (): number => d.trace.ratioOf(ref.id) ?? ratioOn(terms, connection.label);
    const opensAt = ratio();
    const isReader = h.operation === "reader" || run.ways?.includes("reader") === true;
    const rs = d.readerSettings?.() ?? DEFAULT_READER_SETTINGS;
    const isDisposableTask = h.operation === "task" && !h.kept;
    if (isDisposableTask) this.#unkeptTasks.add(ref.id);
    const noReader = isDisposableTask && rs.inTasks === false;
    const leafTools = noReader ? rawTools.filter((tool) => tool.name !== "task" && tool.name !== "delegate") : rawTools;
    const canUse = (tool: { name: string; family: string; right?: string }): boolean => allowed(tool) && (!noReader || (tool.name !== "task" && tool.name !== "delegate")) && canUseTool(definition, tool, { ...(d.registry !== undefined ? { registry: d.registry } : {}), played: ref.plays !== undefined });
    const reachable = reachableName(leafTools, definition.outOfReach, (name) => d.hold([name]).tools[0], definition.toolStates, canUse);
    const reachesWindow = leafTools.some((tool) => tool.name === "window") || reachable("window");
    const singleShotReader = isReader && h.singleShot === true;
    const tools = singleShotReader ? [] : gateToolSchemas(leafTools, { reachesWindow, isReader, noReader });
    let effectiveLimits = singleShotReader
      ? { ...limits, calls: 1 }
      : isReader && rs.maxCalls !== undefined
        ? { ...limits, calls: limits?.calls !== undefined ? Math.min(limits.calls, rs.maxCalls) : rs.maxCalls }
        : limits;
    if (assignment) {
      const cap = assignment.limits.budgetLimit;
      effectiveLimits = { ...effectiveLimits };
      for (const key of ["calls", "tokensIn", "tokensOut", "time"] as const) {
        const value = cap[key];
        if (value !== undefined) effectiveLimits[key] = Math.min(effectiveLimits[key] ?? Infinity, key === "time" ? value * 1000 : value);
      }
    }
    const doorFloor = noReader && rs.inlineTokens !== undefined && rs.inlineTokens > 0 ? rs.inlineTokens : undefined;
    const gate = d.gate(
      ref,
      cp.parent,
      tools,
      ownOf(ratio, tools, reachable, (name) => d.hold([name]).tools[0], (name) => leavesOf(d.guidance.as(definition.name), name)),
      doorFloor !== undefined ? { doorFloor } : undefined,
    );
    const fields = this.#fields(ref);
    const own = await this.#load(definition.name);
    const ownFolder = await ownFolderOf(d.env.files, d.trace.scope, ref, tools);
    const opened = definition.opening.length === 0 ? undefined : await this.#opened(definition, ref, { task: h.task, ...(h.for !== undefined ? { purpose: h.for } : {}) }, own);
    const block = await openingOf({ guidance: d.guidance, agent: definition.name, definition, tools, ratio: opensAt, isTool: (name) => d.hold([name]).tools.length > 0, skills: means.skills, fields, log: d.env.log, ...(ownFolder !== undefined ? { own: ownFolder } : {}), ...(opened !== undefined ? { items: { given: opened, layout: own.given } } : {}), run });
    const forkInstructions = !assignment && cp.caller && h.fork === true ? d.runnerOf?.(cp.caller)?.forkOf(cp.callId)?.options.instructions : undefined;
    const instructions = forkInstructions ?? block.text;
    const rescue = rescueOf(gate, ref);
    const agentWindow = await d.windows?.open(ref, { session: h.session, placed: { homes: [], things: [] }, ratio, rescue, again: true, ...(resumed.loop.window !== undefined ? { kept: resumed.loop.window } : {}), ...(resumed.loop.inMemory === true ? { files: true } : {}) });
    const rules = d.rules();
    const keep = d.keep?.(ref);
    const fallback = d.fallback?.(definition);
    const questions = d.questions?.();
    const parts = partsOf({ given: [] });
    const placeHolder: { gate?: () => { until: Promise<void> } | undefined } = {};
    const options: Omit<RunnerOptions, "loop"> = {
      agent: ref,
      trace: d.trace,
      model: model.model,
      streamFn: model.streamFn,
      ...(model.next !== undefined ? { next: model.next } : {}),
      connection: connection.label,
      session: h.session,
      ...(h.cacheSession !== undefined ? { cacheSession: h.cacheSession } : {}),
      thinkingLevel: model.thinkingLevel,
      ...(model.asked !== undefined ? { effortSet: model.asked } : {}),
      terms,
      ...(instructions !== "" ? { instructions } : {}),
      context: resumed.fixed,
      tools,
      reachable,
      texts: await d.texts(definition.name),
      limits: effectiveLimits,
      turn: assignment ? new Budget("agent", assignment.limits.budgetLimit, d.budget()) : d.budget(),
      stream: rules.stream(ref),
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      ...(questions !== undefined ? { questions } : {}),
      gate,
      ...(keep !== undefined ? { keep } : {}),
      ...(fallback !== undefined ? { fallback } : {}),
      ...(d.atRunEnd !== undefined ? { atRunEnd: () => d.atRunEnd?.(ref, cp.parent) ?? Promise.resolve(undefined) } : {}),
      operation: h.operation,
      ...(h.for !== undefined ? { purpose: h.for } : {}),
      reader: (ctx, question, read) => this.reader(question, read, ctx),
      ...(d.cache !== undefined ? { cache: () => d.cache?.() } : {}),
      describe: agentWindow !== undefined ? windowed(agentWindow, parts) : parts,
    };
    const compactor = this.#compactor(ref, model, connection.label, h.session, options);
    const modelWindow = model.limits.contextWindow?.tokens;
    const room = compactor !== undefined ? { ...(modelWindow !== undefined ? { window: modelWindow } : {}), reserve: compactor.terms.reserveTokens } : undefined;
    const point = agentWindow !== undefined ? agentWindow.point(room) : undefined;
    const conv = h.conversation as ConversationId;
    const hooks = await this.#hooks(options, resumed.loop, loops, cp.parent);
    const current = () => !!assignment && assignment.current() && available() && !loops.isTaken?.(conv) &&
      !this.#outcomes.has(assignment.placement.request);
    if (assignment && (!await assignment.validate() || existing?.replacing || !current())) return;
    const runner = new AgentRunner({
      ...options,
      ...hooks,
      ...(point !== undefined ? { point } : {}),
      ...(compactor !== undefined ? { compaction: compactor } : {}),
      loop: resumed.loop,
      placeAt: () => placeHolder.gate?.(),
    });
    const holds = tools.some((tool) => tool.name === "window") && agentWindow !== undefined;
    const member: Member = {
      ref,
      runner,
      level: h.level,
      parent: cp.parent,
      messages: 0,
      waiting: false,
      kept: h.kept,
      ending: false,
      over: false,
      away: 0,
      owed: false,
      task: h.task,
      ...(h.for !== undefined ? { for: h.for } : {}),
      again: new Map(),
      ...(holds ? { holds: true } : {}),
      door: { gate, ratio },
      found: [],
      session: h.session,
      ...(limits?.messages !== undefined ? { most: limits.messages } : {}),
      limits: model.limits,
      placeHolder,
      conversation: conv,
      ...(h.cacheSession !== undefined ? { cacheSession: h.cacheSession } : {}),
    };
    placeHolder.gate = () => this.#placeGate(member);
    const start = () => {
      if (assignment) {
        if (!current()) throw new Error("work_claim");
        this.#recordHandle(ref);
        this.#runs.set(ref.id, run);
        if (existing) {
          member.anchor = existing.anchor;
          member.ended = existing.ended;
          member.before = existing.before;
        }
      }
      this.#members.set(ref.id, member);
      try {
        d.gauge?.(ref, model.limits);
        assignment?.start(member);
      } catch (error) {
        if (!runner.working && this.#members.get(ref.id) === member) {
          if (existing) this.#members.set(ref.id, existing);
          else this.#members.delete(ref.id);
        }
        throw error;
      }
    };
    if (assignment && existing) existing.replacing = true;
    try {
      const enrolled = runnerControls(d.trace, {
        runner, connection, model, child: this.#children.get(ref.id),
        placement: assignment && { placed: assignment.placement, previous: existing?.runner, validate: assignment.validate,
          current: assignment.current, retire() { if (existing) existing.retired = true; }, start },
      });
      if (enrolled) await enrolled;
      if (!assignment || !enrolled) start();
      return member;
    } finally {
      if (assignment && existing) existing.replacing = false;
    }
  }

  /** Persists a member's summary on its caller's conversation so later `agent_message` / `agent_drop` calls after a restart find it. */
  async #saveMember(parentConversation: ConversationId, member: Member, operation: "sub" | "task" | "reader", fork: boolean): Promise<void> {
    const loops = this.#loopsOf(member.parent.agent);
    const { saveMember } = loops;
    const child = this.#children.get(member.ref.id);
    if (member.conversation === undefined || saveMember === undefined) return;
    const data: StoredMember = {
      ...(loops.attachWork && { parent: member.parent }),
      ...(child && { child, parent: { ...member.parent, call: child.call } }),
      ref: member.ref,
      conversation: member.conversation as number,
      session: member.session ?? "",
      ...(member.cacheSession !== undefined ? { cacheSession: member.cacheSession } : {}),
      level: member.level,
      kept: member.kept,
      over: member.over,
      task: member.task,
      ...(member.for !== undefined ? { for: member.for } : {}),
      ...(member.most !== undefined ? { most: member.most } : {}),
      messages: member.messages,
      operation: child?.role ?? operation,
      ...((child?.fork ?? fork) ? { fork: true } : {}),
      ...(member.name !== undefined ? { name: member.name } : {}),
    };
    const saving = saveMember(parentConversation, member.ref.id, data as unknown as JsonObject);
    if (child) await saving;
    else await saving.catch(() => undefined);
    if (member.kept && loops.attachWork && !this.#workReleases.has(member.ref.id)) {
      await this.attachWork(parentConversation, member.ref.id, loops);
      if (child?.kept) this.#notifying.add(member.ref.id);
    }
  }

  /** Restores a previously created member from its caller's conversation (`rph.members`) after a restart. */
  async #restoreMember(parentConversation: ConversationId, id: string): Promise<Member | undefined> {
    const all = await this.#d.loops.readMembers?.(parentConversation);
    const raw = all?.[id] as unknown as StoredMember | undefined;
    if (raw === undefined || typeof raw.conversation !== "number") return undefined;
    if (this.#d.children) {
      if (!raw.child || !this.#matches(parentConversation, raw) || raw.ref.id !== id) return;
      this.#children.set(id, raw.child);
    }
    const fakeCp: ParkedCallCheckpoint = { rphHelper: 1, kind: "delegate", tool: "delegate", callId: "", parent: { agent: raw.ref.parent ?? "", run: this.#d.trace.run, call: "" }, caller: raw.ref, helpers: [] };
    const helper: ParkedHelperEntry = {
      key: "helper:0",
      requestId: "",
      conversation: raw.conversation,
      agent: raw.ref,
      session: raw.session,
      ...(raw.cacheSession !== undefined ? { cacheSession: raw.cacheSession } : {}),
      level: raw.level,
      kept: raw.kept,
      task: raw.task,
      ...(raw.for !== undefined ? { for: raw.for } : {}),
      operation: raw.operation,
      ...(raw.fork === true ? { fork: true } : {}),
      reports: [],
    };
    const member = await this.#reconstructHelper(helper, raw.parent ? { parent: raw.parent, callId: raw.parent.call } : fakeCp);
    if (member !== undefined) {
      member.messages = raw.messages;
      member.over = raw.over;
    }
    return member;
  }

  /** Bumps handle numbering and records definition for a helper restored from a checkpoint. */
  #recordHandle(ref: AgentRef): void {
    this.#definitions.set(ref.id, ref.definition);
    const prefix = `${ref.definition}-`;
    if (ref.id.startsWith(prefix)) {
      const n = Number(ref.id.slice(prefix.length));
      if (Number.isInteger(n)) this.#numbers.set(ref.definition, Math.max(this.#numbers.get(ref.definition) ?? 0, n));
    }
  }

  /** Normalizes a stored or fallback helper outcome into an `AgentOutcome`. */
  #outcomeFrom(agent: AgentRef, stored: JsonObject | undefined, settled: SettledSubmissionRecord | undefined): AgentOutcome {
    if (stored !== undefined && typeof stored["status"] === "string") {
      return { ...(stored as unknown as AgentOutcome), agent };
    }
    const status = settled?.status === "unanswered" && settled.reason === "aborted" ? "stopped" : "failed";
    return { agent, status, text: "", ...(status === "failed" ? { failure: "harness" as const } : {}), usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  }

  /**
   * A place for a sub-agent's work (`limits.turn.agentsAtOnce`), the run's (the line the team shares,
   * where it shares one), and beside it one in the chat's line (`limits.chat.agentsAtOnce`), where
   * the team was given it: at once, or after a wait the trace of the agent that called is told of as
   * it begins and ends; undefined where `signal` (its call's stop, or for work past its call the
   * turn's) took it out of either line. What it gives frees both.
   */
  async #place(ctx: Pick<ToolCtx, "agent" | "callId" | "signal">, tool: string, signal: AbortSignal = ctx.signal): Promise<(() => void) | undefined> {
    const d = this.#d;
    const line = (this.#line ??= d.shared?.places ?? new PlaceLine(d.settings().agentsAtOnce));
    const chat = d.chatPlaces?.();
    const parent = this.#members.get(ctx.agent.id)?.parent;
    const from = d.trace.clock.now();
    let waited = false;
    const waits = (): void => {
      if (waited) return;
      waited = true;
      d.trace.event(ctx.agent, parent, { kind: "waiting", for: "agent", callId: ctx.callId, tool });
    };
    const free = await line.take(signal, waits);
    if (free === undefined) return undefined;
    const freeChat = chat === undefined ? undefined : await chat.take(signal, waits);
    if (chat !== undefined && freeChat === undefined) {
      free();
      return undefined;
    }
    if (waited) d.trace.event(ctx.agent, parent, { kind: "waiting", for: "agent", callId: ctx.callId, tool, ms: d.trace.clock.now() - from });
    return freeChat === undefined
      ? free
      : () => {
          free();
          freeChat();
        };
  }

  /** Starts a stretch of a member's work under `parent`'s call, in the place it took, which it holds until the stretch ends: the turn tracks it, and `signal` stops it. */
  #begin(member: Member, input: WorkInput, options: WorkOptions & { parent: ParentCall }, signal: AbortSignal, free: () => void): Begun {
    member.parent = options.parent;
    member.free = free;
    const work = member.runner.start(input, options);
    for (const text of member.told?.splice(0) ?? []) member.runner.tell(text);
    const untrack = this.#d.track({ runner: member.runner, work });
    const stop = (): void => work.stop();
    signal.addEventListener("abort", stop, { once: true });
    // A call stopped while its member was being made ready: the member is stopped at once, and nothing of it is sent.
    if (signal.aborted) stop();
    return { work, untrack, stop };
  }

  /** Waits for the stretch of work to end, gives back the place it holds, ends the member where the reply ended it meanwhile, and gives `caller`'s call its answer, which `reports` end: a long one as a receipt (`#receipted`). */
  async #end(member: Member, begun: Begun, signal: AbortSignal, reports: readonly string[], loaded: Loaded, caller: { agent: AgentRef; callId: string }): Promise<LoopToolResult> {
    const outcome = await this.#ended(member, begun, signal);
    return this.#receipted(member.ref, outcome, this.#result(member.ref, outcome, reports, loaded), caller, loaded);
  }

  /** Waits for the stretch of work to end, gives back the place it holds (nothing more is owed it), and ends the member where the reply ended it meanwhile: how the stretch ended. */
  async #ended(member: Member, begun: Begun, signal: AbortSignal): Promise<AgentOutcome> {
    let outcome: AgentOutcome;
    try {
      outcome = await begun.work.done;
    } finally {
      const free = member.free;
      member.free = undefined;
      member.owed = false;
      free?.();
      begun.untrack();
      signal.removeEventListener("abort", begun.stop);
    }
    member.ended?.(outcome, member.parent);
    if (member.ending) this.#finish(member);
    if (outcome.status === "asked") this.#d.progress?.("question", {}, member.ref);
    if (outcome.status === "failed") this.#d.env.log.warn("A sub-agent's work failed.", { agent: member.ref.id, failure: outcome.failure ?? "harness", error: outcome.error ?? "" });
    return outcome;
  }

  /**
   * Takes the writer `write_reply` starts into the team (§10.6), as `delegate` takes a sub-agent: one
   * deeper than the agent that called, and counted among the turn's agents, so the user's limits hold
   * for it and for whatever it starts, and it may ask the agent that called, which answers it with
   * `agent_message`. `writer.ended` hears how each later stretch of its work ended, `writer.before`
   * gives what goes before a message to it, and `writer.session`, its own session with its model, is
   * let go when it ends. Gives the answer that says why it cannot start, or undefined once it is a member.
   */
  async enlist(ref: AgentRef, runner: AgentRunner, parent: ParentCall, ctx: ToolCtx, writer?: { session: string; ended(outcome: AgentOutcome, parent: ParentCall): void; before(): string }): Promise<LoopToolResult | undefined> {
    const level = (this.#members.get(ctx.agent.id)?.level ?? 0) + 1;
    const { depth, agents } = this.#d.settings();
    const per = this.#d.job !== undefined ? "job" : "turn";
    // Its place is taken before anything is awaited, as a delegate's is.
    const hit: LimitHit | undefined = level > depth ? { limit: "depth", per, max: depth, value: level } : agents !== undefined && this.#started >= agents ? { limit: "agents", per, max: agents, value: this.#started } : undefined;
    if (hit === undefined) {
      this.#started += 1;
      this.#members.set(ref.id, { ref, runner, level, parent, messages: 0, waiting: false, kept: false, ending: false, over: false, away: 0, owed: false, task: "", again: new Map(), found: [], ...(writer !== undefined ? { session: writer.session, ended: writer.ended, before: writer.before } : {}) });
      return undefined;
    }
    const { words } = await this.#load();
    return this.#limited(ctx, hit, words(hit.limit, { agent: ref.definition, max: hit.max, value: hit.value }));
  }

  /** A member's work that ended on a question, as the answer to the call that started it: the question laid out by its part, and marked (§10.5). */
  async asked(ref: AgentRef, outcome: AgentOutcome): Promise<LoopToolResult> {
    this.#d.progress?.("question", {}, ref);
    return this.#result(ref, outcome, [], await this.#load());
  }

  /** How a stretch of a sub-agent's work came back: its answer, or its question, or why it ended without one; then `reports`, each line a call's answer ends with (a purpose its definition does not have, each attachment nobody could give). */
  #result(ref: AgentRef, outcome: AgentOutcome, reports: readonly string[], loaded: Loaded): LoopToolResult {
    const { words } = loaded;
    const fields = this.#fields(ref);
    const extra = { details: { agent: ref.id, status: outcome.status }, ...(reports.length > 0 ? { reports: [...reports] } : {}) };
    switch (outcome.status) {
      case "asked": {
        const asked = questionFields(outcome.question);
        // Without the question's part, the question and what was looked for go as the agent wrote them.
        const text = loaded.question?.render({ ...fields, ...asked }).text ?? joined([asked.question, asked.searched]);
        return said(joined([text]), { marks: [QUESTION_MARK], ...extra });
      }
      case "done":
        return said(joined([words("answered", fields) ?? "", outcome.text]), extra);
      case "limit": {
        // Which limit, its count, and what it had done by then (calls, tool calls, its last words), for the line to say; stopped by the
        // least room for an answer, with the limit not passed, what was left under it and that least room, for its own line.
        const hit = outcome.limit;
        const floor = hit?.floor !== undefined ? { floor: hit.floor, left: hit.max - hit.value } : {};
        const line = words(hit?.floor !== undefined ? "limit_floor" : "limit", { ...fields, ...workedFields(outcome), ...(hit !== undefined ? { limit: hit.limit, is: { [hit.limit]: true }, per: hit.per, max: hit.max, value: hit.value, ...floor } : {}) });
        return said(line ?? "", { error: true, ...extra });
      }
      case "stopped":
        return said(words("stopped", { ...fields, ...workedFields(outcome) }) ?? "", { error: true, ...extra });
      case "failed": {
        // A start that goes on, refused for its size as its first request was about to go: the words of every start refused for its size, which its error holds.
        if (outcome.tooLarge !== undefined) return said(outcome.error ?? "", { error: true, details: { ...extra.details, tooLarge: outcome.tooLarge }, ...(reports.length > 0 ? { reports: [...reports] } : {}) });
        // Which failed, its model or RPH's own work under it, by name, for the line to say.
        const failure = outcome.failure ?? "harness";
        return said(words("failed", { ...fields, failure, [failure]: true }) ?? "", { error: true, ...extra });
      }
    }
  }

  /** A delegate past the user's limit on how deep or how many: the trace says which limit, and the call is answered in the file's words. */
  #limited(ctx: ToolCtx, hit: LimitHit, line: string | undefined): LoopToolResult {
    this.#d.trace.event(ctx.agent, this.#members.get(ctx.agent.id)?.parent, { kind: "limit", hit });
    return answer(line, true);
  }

  /** The consent given with a message, for the record and the Turn page (§10.5 step 6). */
  async #consent(to: AgentRef, consent: ConsentArgument, ctx: ToolCtx): Promise<void> {
    const d = this.#d;
    const grant: ConsentGrant = {
      id: d.ids(),
      by: ctx.agent,
      to,
      via: { kind: "answer", callId: ctx.callId },
      topic: consent.topic,
      ...(consent.bounds !== undefined ? { bounds: consent.bounds } : {}),
      ...(consent.gapCheck !== undefined ? { gapCheck: consent.gapCheck } : {}),
    };
    try {
      await d.env.events.consent(d.trace.scope, grant);
    } catch (error) {
      d.env.log.error("The host could not be told of a consent.", { agent: to.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
}
