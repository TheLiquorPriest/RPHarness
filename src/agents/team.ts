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
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { AgentRef, AttachMoment, BodyFields, ConsentGrant, Effort, Environment, JsonValue, LimitHit, Log, ModelLimits, SentItem, ToolCtx } from "../contract";
import { givenFor, loadGuidance, purposeFields } from "../files";
import type { AgentDefinition, DefinitionLimits, Fields, Guidance, LinesPart, PromptPart, RuleRun, SkillChoices, TemplatePart } from "../files/api";
import { userMessage } from "../harness/prompt";
import { type NamedText, partsOf, sentOf } from "../harness/parts";
import { placed } from "../harness/requests";
import type { AgentSettings } from "../harness/settings";
import { type AgentOutcome, AgentRunner, type Budget, type CallTerms, type DescribeMessage, type KeepRequest, type LoopMaker, type LoopToolResult, type ParentCall, type QuestionRules, type RunnerOptions, type RunnerTexts, type RunTrace, type ToolGate, type Work, type WorkInput, type WorkOptions } from "../loop";
import { PlaceLine } from "../loop/line";
import { type CompactFacts, Compactor, saveBeforeCompaction } from "../sessions/compact";
import { tokensOf } from "../model/tokens";
import type { AgentModel, ModelSource, UserChoice } from "../model/source";
import { answer, type Held, type HeldTool, type Words } from "../tools";
import { worded } from "../tools/registry";
import { keptReaches } from "../tools/files";
import { TOOL_USE } from "../tools/search";
import { changedText, guidanceChange, guidanceChangedLine, type OpeningBlock, type OpeningMark, openingOf, ownFolderOf, pinsOf } from "../harness/opening";
import { lines } from "../harness/means";
import { attach, type Hands, joined, type Wanted } from "./attachments";
import { onConnection } from "../harness/means";
import { briefPlaced, windowed, type Windows } from "../harness/window";
import type { AskCall, ConsentArgument, DelegateCall, DropCall, MessageCall, TaskCall, TaskPiece, TeamWork } from "./tools";
import type { Hooks } from "../external/hooks";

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

/** Where the agents a call starts run, on a seat (`TeamDeps.loops`). Each answers none outside a seat's tool call. */
export interface TeamLoops {
  /** A sub-agent's or an instance's loop, on a conversation of its own that the call owns. */
  child(): Promise<LoopMaker | undefined>;
  /** A fork's loop, on a fork of its caller's conversation at the answer that made `callId`: it starts holding its caller's work up to that answer. */
  fork(callId: string): Promise<LoopMaker | undefined>;
  /** A kept agent's loop (`keep: true`), on a conversation of its own that a background task the call makes owns, which ends with the turn or job that kept it (`KeptLoop.end`). None: it runs as any sub-agent does. */
  kept?(): Promise<KeptLoop | undefined>;
}

/** A kept agent's loop on a seat, and the end of the task that holds it, once its turn's or job's work is over. */
export interface KeptLoop {
  loop: LoopMaker;
  end(): Promise<void>;
}

/** A batch of a `task` call as it ended: the handle of the agent that worked it, how its work ended, and how it came back. */
export interface KeptBatch {
  agent: string;
  outcome: AgentOutcome;
  result: LoopToolResult;
}

/**
 * The batches of a run's `task` calls (build 2, a job on a seat): each piece's end is kept as it
 * ends, by the batch it is (`key`) and the call it ended in, until that call is answered; after a
 * restart cut a call off, a call that asks for the same batch again is given it as it ended.
 */
export interface Batches {
  /** A batch that a call a restart cut off ended, taken for `call`; none where there is none. */
  take(key: string, call: string): KeptBatch | undefined;
  ended(key: string, call: string, batch: KeptBatch): void;
  /** The call is answered: its batches are kept no more. */
  settled(call: string): void;
}

/** What the turn gives its team. What the turn decides after making the team is asked for when it is needed. */
export interface TeamDeps {
  env: Pick<Environment, "files" | "chat" | "lore" | "events" | "log">;
  /** The turn's trace. Every agent of the turn writes through it, so each is counted and shown under its own name; its scope is where they work. */
  trace: RunTrace;
  /** The turn's guidance: definitions, stacks, parts. */
  guidance: Guidance;
  /** Fresh ids: a sub-agent's own session, a consent's record. */
  ids(): string;
  /** The models agents run on. */
  models: ModelSource;
  /** The connection a definition names, found as the lead's is: the model layer's choice, and the name the trace gives it. */
  connection(definition: AgentDefinition): Promise<{ choice: UserChoice; label: string }>;
  /** Where an agent of that definition goes on once a call of its was refused under its provider's policy and its retries are spent (`calls.refusalFallback`). None: such a call ends its work. */
  fallback?(definition: AgentDefinition): RunnerOptions["fallback"];
  /** The tools an agent whose definition lists `names` holds: the turn's registry, which holds these three tools too. */
  hold(names: readonly string[]): Held;
  /** Tools a sub-agent's definition lists that nobody registered: the turn says so, once in its session. */
  unregistered(definition: string, tools: readonly string[]): void;
  /** What runs around each of an agent's tool calls, made for that agent as the lead's is made for the lead; `parent` is the call its work hangs under, none for the first agent of a run the user started. */
  gate(agent: AgentRef, parent: ParentCall | undefined, tools: readonly HeldTool[]): ToolGate;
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
  /** What every model call of an agent of that definition is made on: the estimate's ratio, the answer's floor, its own sampling. */
  terms(definition: string): CallTerms;
  /** The limits an agent of that definition is held to: its header's, with what the settings set for it standing over them (`agents.<definition>.limits`). */
  limits(definition: AgentDefinition): DefinitionLimits | undefined;
  /** How skills stand before an agent of that definition as the user's settings say (`agents.<definition>.skills`), over its header's `skills:`; none where they say nothing. */
  skills(definition: string): SkillChoices | undefined;
  /** A sub-agent's work began: the turn stops it with the rest, and its time reaches it. The answer forgets the work once it ends. */
  track(entry: { runner: AgentRunner; work: Work }): () => void;
  /** A sub-agent's model's room, for its window gauge. */
  gauge?(agent: AgentRef, limits: ModelLimits): void;
  /**
   * A progress line, by its name in the progress part (`delegate`, `agents`, `question`), with its fields; `about`, the agent the
   * line is about, which the turn names as a person calls it, never by its handle.
   */
  progress?(name: string, fields: Fields, about?: AgentRef): void;
  /** A slice of the prompt by its name as written (`prompt:persona`), from the prompt map. Without it, such a name is not found. */
  slice?(ref: string, reader: AgentRef): Promise<string | undefined>;
  /** A part of the turn's reply draft (`reply:<part>`), or the whole draft (`reply:*`), as it stands now. Without it, such a name is not found. */
  draft?(name: string): string | undefined;
  /** What keeps a sub-agent's requests, as the user's setting asks (`trace.requests`); `save`, its save call's at the moment before compaction; none keeps nothing. */
  keep?(agent: AgentRef, kind?: "call" | "save"): KeepRequest | undefined;
  /** The run's compaction settings (§11): each agent the team makes is compacted at any call that would not fit, as the lead is. None: its requests go out as set. */
  compaction?(): { reserveTokens: number; overflowTries: number; keepRecentTokens: number; saveCalls: number };
  /** An agent the team made is a session of its own (§13.4): a sub-agent (`agent`), a job's first agent (`job`), or the agent the user talks with (`talk`); `by` the call that started it, none for a job the owner started or a talk. None: no file is kept. */
  session?(agent: AgentRef, kind: "agent" | "job" | "talk", by: ParentCall | undefined): void;
  /** A `delegate` call started a sub-agent: the call, its handle and its session, which a run that goes on with the turn makes it again from (`Team.goOn`). */
  delegated?(parent: ParentCall, started: { call: DelegateCall; id: string; session: string }): void;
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
  /** The runner of an agent of the run the team did not make (the lead, a job's first agent), which a fork of it starts from; none: such an agent has no fork. */
  runnerOf?(agent: AgentRef): AgentRunner | undefined;
  /**
   * The loops of the agents a call starts, where the run is on a seat (build 2, `src/durable/`): a
   * sub-agent's or an instance's, on a conversation the call owns; a fork's, on a fork of its
   * caller's conversation at the answer that made the call, which starts from its caller's work as
   * the fork sees it. None, or an answer of none: each runs in memory, as without a seat.
   */
  loops?: TeamLoops;
  /** Where the run is a job on a seat: each batch of its `task` calls kept as it ends, so that a batch that ended before a restart is not run again. None: nothing is kept. */
  batches?: Batches;
  /** How many tokens of a piece's answer its receipt holds (`tools.taskReceiptTokens`); undefined: the whole. */
  receiptTokens?(): number | undefined;
  /** How many tokens of a `delegate` or `agent_message` answer its receipt holds (`tools.answerReceiptTokens`); undefined: every answer whole. */
  answerReceiptTokens?(): number | undefined;
  /** The definition whose agent answers a question a tool is asked with (`tools.reader`); undefined: none, and a question is answered with why not. */
  reader?(): string | undefined;
  /** What the run knows that the model layer places the cache's marks by for an agent the team makes (plan 3.2 §5.1): whether the chat is in play. None: its requests take pi-ai's marks as placed. */
  cache?(): { inPlay?: boolean } | undefined;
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
  session: string;
  /** The model it runs on, which its kept work is read back for (a job that goes on). */
  model: AgentModel["model"];
  /** What its first work starts from, where it is not its brief alone: a fork's, its caller's work and its brief. */
  start?: WorkInput;
  /** On a seat, a kept agent's hold. */
  anchor?: KeptLoop;
}

/** Who an agent is made for: the agent whose call starts it, and the call its work hangs under; neither for a job the user started. */
interface Origin {
  agent?: string;
  parent?: ParentCall;
  /** Its own session with its model, where it has one already (a job's, which goes on in it). */
  session?: string;
  /** Its handle, where it is made again under the one it had (a sub-agent a stop cut off, `Team.goOn`). */
  id?: string;
  /** What its calls are for: a sub-agent's work, a piece of a task, a job's, a reader's answer, or the lead of a talk's run; and the purpose it was started for, where one is known (the start's `for`; for a job that names none, its kind: the definition it runs as). */
  operation: "sub" | "task" | "job" | "reader" | "lead";
  purpose?: string;
  /** Set where the agent whose call starts it plays a character: what that agent may hand on by name (`AttachDeps.hands`). */
  hands?: Hands;
  /** The agent the user talks with (`Team.talker`): no brief, so no frame; what its definition gives it is its fixed context, and the user's messages its work. */
  talk?: true;
  /** The loop its work runs on, where it is given one (a job's first agent on its seat, a talk's on its thread's); else a seat's child, or none. */
  loop?: LoopMaker;
  /** Where a run that goes on with an earlier one at the owner's press puts it (`JobResumeOptions`): another connection, model or effort than its definition gives. */
  on?: { connection?: string; model?: string; effort?: Effort };
  /** Told the opening block it is made with, once made: a talk's agent's, which its thread compares with the one of its next message. */
  opening?(block: OpeningBlock): void;
}

/** A start as the team makes it: a `delegate` call, or a piece of a `task` call with what every piece is told and the notes file they share, or a reader's, with the texts it is handed as they are. */
interface Start extends DelegateCall {
  shared?: string;
  notes?: string;
  /** Texts handed over as they are, each under its name, after what is handed by name: what a tool read for a reader. */
  sources?: readonly NamedText[];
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
  /** A talk's agent's first message after the user's, where what its opening block is made from changed since the thread's last message (`guidance_changed`). */
  told?: AgentMessage;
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

/** What a member is given as a message continues it (`Team.#again`): laid out, each item with its size and who chose it, and the lines its caller's answer ends with. */
interface Again {
  text: string;
  sent: SentItem[];
  reports: string[];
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

/** A piece of a `task` call as it came out: its profile, and why it was not started, or the agent made for it, how its work ended and how it came back; or, for a batch that ended before a restart, the handle of the agent that worked it. */
interface Piece {
  piece: TaskPiece;
  agent: string;
  made?: Made;
  handle?: string;
  why?: string;
  outcome?: AgentOutcome;
  result?: LoopToolResult;
}

/** Which batch a piece of a `task` call is: everything the call and the piece say of it. */
function batchKey(call: TaskCall, piece: TaskPiece): string {
  return JSON.stringify([call.agent ?? null, call.shared ?? null, call.together === true, piece]);
}

/** The fields a brief's frame lays out beside the task: what every piece is told, the notes file the pieces share, and what to send back. */
function briefFields(start: Start): Fields {
  return { ...(start.shared !== undefined ? { shared: start.shared } : {}), ...(start.notes !== undefined ? { notes: start.notes } : {}), ...(start.returns !== undefined ? { returns: start.returns } : {}) };
}

/** An answer's text, as the model is shown it. */
function resultText(result: LoopToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** A call id as a file's name. */
function fileName(id: string): string {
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
function answeredCall(id: string, tool: string, text: string, at: number): AgentMessage {
  const result: ToolResultMessage = { role: "toolResult", toolCallId: id, toolName: tool, content: [{ type: "text", text }], isError: false, timestamp: at };
  return result;
}

export class Team implements TeamWork {
  readonly #d: TeamDeps;
  /** Every sub-agent started this turn, by its handle. */
  readonly #members = new Map<string, Member>();
  /** The definition of every agent this team made, by its handle: a job's first agent among them, and those whose work has ended. */
  readonly #definitions = new Map<string, string>();
  /** How many of each definition were started, for their handles: the session's count where the turn gives it. */
  readonly #numbers: Map<string, number>;
  #started = 0;
  /** What the team reads, as each definition words it (the general files under ""): read the first time it is asked. */
  readonly #loaded = new Map<string, Promise<Loaded>>();
  /** Where a sub-agent's work waits for a place past the sub-agents at once, made at its first use. */
  #line: PlaceLine | undefined;
  /** Its members' stretches of work still going: the turn's end waits for them all. */
  readonly #going = new Set<Promise<unknown>>();

  constructor(deps: TeamDeps) {
    this.#d = deps;
    this.#numbers = deps.numbers ?? new Map();
  }

  /**
   * What `agent` may hand on by name in a call of its own, where it plays a character (§9.4): only
   * what it holds or could read itself, by the tools its definition gives it (`AttachDeps.hands`).
   * None for an agent that plays nobody, which hands on whatever it names.
   */
  async #hands(agent: AgentRef): Promise<Hands | undefined> {
    if (agent.plays === undefined) return undefined;
    const tools = new Set((await this.#d.guidance.definition(agent.definition))?.tools ?? []);
    return { plays: agent.plays, holds: (tool) => tools.has(tool) };
  }

  async delegate(call: DelegateCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    // A definition's `starts:` names the profiles its agent may start; without the line, any.
    const starts = (await d.guidance.definition(ctx.agent.definition))?.starts;
    if (starts !== undefined && !starts.includes(call.agent)) return answer(words("not_allowed", { agent: call.agent, starts, ...(starts.length > 0 ? { listed: true } : {}) }), true);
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
    try {
      const hands = await this.#hands(ctx.agent);
      made = await this.#make(call, { agent: ctx.agent.id, parent, operation: "sub", ...(call.for !== undefined ? { purpose: call.for } : {}), ...(hands !== undefined ? { hands } : {}) }, loaded);
    } catch (error) {
      this.#started -= 1;
      throw error;
    }
    if (!("runner" in made)) {
      this.#started -= 1;
      return made;
    }
    // While it waits for the agent it starts, its own place among the agents at once is another's; one past them waits for a place, and stopped in line starts nobody.
    const back = this.#away(ctx, "delegate");
    const free = await this.#place(ctx, "delegate");
    if (free === undefined || ctx.signal.aborted) {
      free?.();
      this.#started -= 1;
      await back();
      return said("");
    }
    const member = this.#member(made, level, parent, call.brief, call.keep === true, call.for);
    this.#d.delegated?.(parent, { call, id: made.ref.id, session: made.session });
    this.#working(1);
    const work = this.#begin(member, { messages: [] }, { parent: member.parent, given: made.given, sent: made.sent }, ctx.signal, free);
    return this.#hold(this.#end(member, work, ctx.signal, made.reports, loaded, { agent: ctx.agent, callId: ctx.callId }).finally(back));
  }

  /**
   * A sub-agent that a stop, a failure or a restart cut off mid-stretch, made again as a run that
   * goes on with the turn begins: under the handle it had, in its own session (its window as that
   * session kept it), from its own work as `work` reads it back on the model it is made on, marked
   * `resumed`. Its stretch goes on where it stood, and the call that started it (`parent`, of the
   * lead `by`) is answered as `delegate` answers it. None where it cannot be made again (its
   * definition or model is gone), or the run was stopped before it could start: the call stays cut off.
   */
  async goOn(call: DelegateCall, was: { id: string; session: string }, by: AgentRef, parent: ParentCall, signal: AbortSignal, work: (model: Made["model"]) => Promise<AgentMessage[]>): Promise<LoopToolResult | undefined> {
    const loaded = await this.#load(by.definition);
    this.#started += 1;
    const hands = await this.#hands(by);
    const made = await this.#make(call, { agent: by.id, parent, operation: "sub", session: was.session, id: was.id, ...(call.for !== undefined ? { purpose: call.for } : {}), ...(hands !== undefined ? { hands } : {}) }, loaded);
    if (!("runner" in made)) {
      this.#started -= 1;
      return undefined;
    }
    const messages = await work(made.model);
    const free = await this.#place({ agent: by, callId: parent.call, signal }, "delegate");
    if (free === undefined || signal.aborted) {
      free?.();
      this.#started -= 1;
      return undefined;
    }
    const member = this.#member(made, 1, parent, call.brief, call.keep === true, call.for);
    this.#d.delegated?.(parent, { call, id: made.ref.id, session: made.session });
    this.#working(1);
    const begun = this.#begin(member, { messages }, { parent, given: made.given, sent: made.sent, resumed: true }, signal, free);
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
  async task(call: TaskCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    if (call.pieces.length === 0) return answer(words("task_none"), true);
    const level = (this.#members.get(ctx.agent.id)?.level ?? 0) + 1;
    const { depth, agents } = d.settings();
    const per = d.job !== undefined ? "job" : "turn";
    const profile = call.agent ?? ctx.agent.definition;
    if (level > depth) return this.#limited(ctx, { limit: "depth", per, max: depth, value: level }, words("depth", { agent: profile, max: depth, value: level }));
    const [definition, places, mine] = await Promise.all([d.guidance.definition(ctx.agent.definition), d.env.files.places(d.trace.scope), d.env.files.places(d.trace.scope, ctx.agent)]);
    const folder = places.turn ?? places.session;
    const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
    // The notes file the pieces share (`together`): in the turn's `scratch/`, or where the run has no
    // turn (a job's), in its session's, as far as the host lets the calling agent write there and its
    // file tools reach it (an agent whose host narrows its reach to its own folder has neither); where
    // it gives no such place, the pieces work each alone, and the answer says so.
    const scratch = [...(places.turn !== undefined ? [`${places.turn}scratch/`] : []), `${places.session}scratch/`].find((at) => mine.writable.includes(at) && keptReaches(mine, at));
    const notes = call.together === true && scratch !== undefined ? `${scratch}task-${fileName(ctx.callId)}-notes.md` : undefined;
    const alone = call.together === true && scratch === undefined;
    // Why each piece is not started is decided before anything more is awaited, and each that is
    // takes its count at once, so the pieces of one step cannot pass the limit on how many together.
    // A batch that ended in a call a restart cut off is answered as it ended, and nobody is started for it; its handle stays its own.
    const decided = call.pieces.map((piece) => {
      const agent = piece.agent ?? profile;
      const key = batchKey(call, piece);
      const kept = d.batches?.take(key, ctx.callId);
      if (kept !== undefined) {
        const { definition: was } = kept.outcome.agent;
        const number = Number(kept.agent.slice(was.length + 1));
        if (kept.agent.startsWith(`${was}-`) && Number.isInteger(number)) this.#numbers.set(was, Math.max(this.#numbers.get(was) ?? 0, number));
        return { piece, agent, key, kept };
      }
      const why = this.#refusal(ctx, definition?.starts, agent, piece, agents, per, words);
      if (why === undefined) this.#started += 1;
      return { piece, agent, key, why };
    });
    const made = await Promise.all(
      decided.map(async ({ piece, agent, key, why, kept }): Promise<Piece & { key: string }> => {
        if (kept !== undefined) return { piece, agent, key, handle: kept.agent, outcome: kept.outcome, result: kept.result };
        if (why !== undefined) return { piece, agent, key, why };
        const start: Start = {
          agent,
          brief: piece.brief,
          attach: piece.attach,
          ...(piece.for !== undefined ? { for: piece.for } : {}),
          ...(piece.leave !== undefined ? { leave: piece.leave } : {}),
          ...(piece.returns !== undefined ? { returns: piece.returns } : {}),
          ...((ctx.agent.plays ?? piece.plays) !== undefined ? { plays: ctx.agent.plays ?? piece.plays } : {}),
          ...(call.shared !== undefined ? { shared: call.shared } : {}),
          ...(notes !== undefined ? { notes } : {}),
          ...(piece.keep === true ? { keep: true } : {}),
        };
        try {
          const hands = await this.#hands(ctx.agent);
          const one = piece.fork === true ? await this.#fork(start, ctx, parent, loaded) : await this.#make(start, { agent: ctx.agent.id, parent, operation: "task", ...(piece.for !== undefined ? { purpose: piece.for } : {}), ...(hands !== undefined ? { hands } : {}) }, loaded);
          if ("runner" in one) return { piece, agent, key, made: one };
          this.#started -= 1;
          return { piece, agent, key, why: resultText(one) };
        } catch (error) {
          // One piece that could not be made is answered so; the rest go on.
          this.#started -= 1;
          d.env.log.warn("A piece of a task could not be made.", { agent, error: error instanceof Error ? error.message : String(error) });
          return { piece, agent, key, why: words("failed", { agent, failure: "harness", harness: true }) ?? "" };
        }
      }),
    );
    // The caller waits for its pieces in no place of its own; each piece takes one, in line where none is free.
    const back = this.#away(ctx, "task");
    let started = 0;
    const ended = await this.#hold(
      Promise.all(
        made.map(async (one) => {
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
          const result = this.#result(member.ref, outcome, one.made.reports, loaded);
          if (outcome.status === "done") d.batches?.ended(one.key, ctx.callId, { agent: member.ref.id, outcome, result });
          return { ...one, outcome, result };
        }),
      ).finally(back),
    );
    const answered = await this.#receipts(ended, ctx, folder, loaded, alone);
    // A call the work's stop cut off is not answered: its batches stay kept, for a run that goes on with the work.
    if (!ctx.signal.aborted) d.batches?.settled(ctx.callId);
    return answered;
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
  async reader(question: string, sources: readonly NamedText[], ctx: ToolCtx): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const name = d.reader?.();
    if (name === undefined || (await d.guidance.definition(name)) === undefined) return answer(words("no_reader", name !== undefined ? { agent: name } : {}), true);
    const { agents } = d.settings();
    const per = d.job !== undefined ? "job" : "turn";
    if (agents !== undefined && this.#started >= agents) return this.#limited(ctx, { limit: "agents", per, max: agents, value: this.#started }, words("agents", { agent: name, max: agents, value: this.#started }));
    // Its place is taken before anything is awaited, as a delegate's is; a call that starts nobody gives it back.
    this.#started += 1;
    const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
    let made: Made | LoopToolResult;
    try {
      made = await this.#make({ agent: name, brief: question, attach: [], sources, ...(ctx.agent.plays !== undefined ? { plays: ctx.agent.plays } : {}) }, { agent: ctx.agent.id, parent, operation: "reader" }, loaded);
    } catch (error) {
      this.#started -= 1;
      throw error;
    }
    if (!("runner" in made)) {
      this.#started -= 1;
      return made;
    }
    const back = this.#away(ctx, "reader");
    const free = await this.#place(ctx, "reader");
    if (free === undefined || ctx.signal.aborted) {
      free?.();
      this.#started -= 1;
      await back();
      return said("");
    }
    const level = (this.#members.get(ctx.agent.id)?.level ?? 0) + 1;
    const member = this.#member(made, level, parent, question, false, undefined);
    this.#working(1);
    const work = this.#begin(member, { messages: [] }, { parent, given: made.given, sent: made.sent }, ctx.signal, free);
    const { reports } = made;
    return this.#hold(
      this.#ended(member, work, ctx.signal)
        .then((outcome) => {
          // It answers once: however its work came back, it has ended, and it leaves no handle for a message to reach.
          this.#finish(member);
          this.#members.delete(member.ref.id);
          if (outcome.status === "done") return said(joined([words("read", { ...fieldsOf(member.ref), sources: sources.length }) ?? "", outcome.text]), { details: { agent: member.ref.id, status: outcome.status }, ...(reports.length > 0 ? { reports: [...reports] } : {}) });
          // A question of its own has nobody to wait for its answer: it comes back as what it wrote, unmarked.
          const { marks: _marks, ...rest } = this.#result(member.ref, outcome, reports, loaded);
          return rest;
        })
        .finally(back),
    );
  }

  /**
   * Why a piece of a `task` is not started, in the file's words: its caller's definition does not
   * allow its profile (`starts:`), it is a fork of another profile, it is a fork that names whom it
   * plays where its caller plays nobody (a fork is its caller at work on a piece, and plays whom its
   * caller plays), it names whom it plays where its caller plays someone else, or the run has
   * started as many agents as the user allows (the trace says which limit). Undefined where it is
   * started.
   */
  #refusal(ctx: ToolCtx, starts: readonly string[] | undefined, agent: string, piece: TaskPiece, agents: number | undefined, per: "job" | "turn", words: Words): string | undefined {
    if (starts !== undefined && !starts.includes(agent)) return words("not_allowed", { agent, starts: [...starts], ...(starts.length > 0 ? { listed: true } : {}) }) ?? "";
    if (piece.fork === true && agent !== ctx.agent.definition) return words("fork_other", { agent, definition: ctx.agent.definition }) ?? "";
    if (piece.fork === true && piece.plays !== undefined && ctx.agent.plays === undefined) return words("fork_plays", { agent, asked: piece.plays }) ?? "";
    if (ctx.agent.plays !== undefined && piece.plays !== undefined && piece.plays !== ctx.agent.plays) return words("plays_held", { agent, plays: ctx.agent.plays, asked: piece.plays }) ?? "";
    if (agents !== undefined && this.#started >= agents) {
      this.#d.trace.event(ctx.agent, this.#members.get(ctx.agent.id)?.parent, { kind: "limit", hit: { limit: "agents", per, max: agents, value: this.#started } });
      return words("agents", { agent, max: agents, value: this.#started }) ?? "";
    }
    return undefined;
  }

  /** A made agent as a member of the team, its own session opened and its gauge set: it stands at `level`, under `parent`'s call, on `task`. */
  #member(made: Made, level: number, parent: ParentCall, task: string, kept: boolean, purpose: string | undefined): Member {
    const d = this.#d;
    const member: Member = { ref: made.ref, runner: made.runner, level, parent, messages: 0, waiting: false, kept, ending: false, over: false, away: 0, owed: false, task, ...(purpose !== undefined ? { for: purpose } : {}), again: made.again, found: made.found, session: made.session, ...(made.most !== undefined ? { most: made.most } : {}), ...(made.anchor !== undefined ? { anchor: made.anchor } : {}) };
    this.#members.set(member.ref.id, member);
    d.session?.(member.ref, "agent", parent);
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
   * holds no place, and the writer none of the team's: each waits as it is. Gives what ends the wait.
   */
  #away(ctx: ToolCtx, tool: string): () => Promise<void> {
    const member = this.#members.get(ctx.agent.id);
    if (member === undefined || (member.free === undefined && !member.owed)) return async () => {};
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
  async first(call: DelegateCall, by: AgentRef | undefined, parent: ParentCall | undefined, session: string, loop?: LoopMaker, on?: Origin["on"]): Promise<FirstAgent | LoopToolResult> {
    const hands = by === undefined ? undefined : await this.#hands(by);
    const made = await this.#make(call, { ...(by !== undefined ? { agent: by.id } : {}), ...(parent !== undefined ? { parent } : {}), session, operation: "job", purpose: call.for ?? call.agent, ...(hands !== undefined ? { hands } : {}), ...(loop !== undefined ? { loop } : {}), ...(on !== undefined ? { on } : {}) }, await this.#load());
    if (!("runner" in made)) return made;
    this.#d.gauge?.(made.ref, made.limits);
    this.#d.session?.(made.ref, "job", parent);
    return { ref: made.ref, runner: made.runner, given: made.given, missing: made.missing, sent: made.sent, model: made.model };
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
  async talker(agent: string, session: string, loop: LoopMaker, opened?: TalkOpened): Promise<FirstAgent | LoopToolResult> {
    const seen: { block?: OpeningBlock } = {};
    const opening = (block: OpeningBlock): void => {
      seen.block = block;
    };
    const made = await this.#make({ agent, brief: "", attach: [] }, { session, operation: "lead", talk: true, loop, opening }, await this.#load());
    if (!("runner" in made)) return made;
    this.#d.gauge?.(made.ref, made.limits);
    this.#d.session?.(made.ref, "talk", undefined);
    let told: AgentMessage | undefined;
    const { block } = seen;
    if (opened !== undefined && block !== undefined) {
      const change = opened.last === undefined ? undefined : guidanceChange(opened.last, block);
      const line = change === undefined ? "" : guidanceChangedLine(change, lines(await this.#d.guidance.as(made.ref.definition).part("notices")));
      if (line !== "") told = userMessage(line, this.#d.trace.clock.now());
      opened.made({ snapshot: block.snapshot, ...(block.skills !== "" ? { skills: block.skills } : {}) });
    }
    return { ref: made.ref, runner: made.runner, given: made.given, missing: made.missing, sent: made.sent, model: made.model, ...(told !== undefined ? { told } : {}) };
  }

  /** An agent made from its definition and ready to start, or the answer that says why none can be. */
  async #make(call: Start, origin: Origin, loaded: Loaded): Promise<Made | LoopToolResult> {
    const d = this.#d;
    const definition = await d.guidance.definition(call.agent);
    if (definition === undefined) return answer(loaded.words("no_agent", { agent: call.agent }), true);
    const on = origin.on;
    const connection = await d.connection(on?.connection !== undefined ? onConnection(definition, on.connection) : definition);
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
    const ref: AgentRef = { id: origin.id ?? `${definition.name}-${number}`, definition: definition.name, ...(origin.agent !== undefined ? { parent: origin.agent } : {}), ...(d.job !== undefined ? { job: d.job } : {}), ...(call.plays !== undefined ? { plays: call.plays } : {}) };
    this.#definitions.set(ref.id, definition.name);
    const fields = fieldsOf(ref);
    // Its tools as its definition words them, its block and its brief's frame as well (`Guidance.as`).
    const held = d.hold(definition.tools);
    const tools = await worded(held.tools, d.guidance.as(definition.name));
    const own = await this.#load(definition.name);
    const limits = d.limits(definition);
    if (held.missing.length > 0) d.unregistered(definition.name, held.missing);
    // Its opening block, made as every agent's is (§5.2), by the one builder, naming its own folder where its host gives it one.
    const ownFolder = await ownFolderOf(d.env.files, d.trace.scope, ref, tools);
    const block = await openingOf({ guidance: d.guidance, agent: definition.name, definition, tools, isTool: (name) => d.hold([name]).tools.length > 0, skills: d.skills(definition.name), fields, log: d.env.log, ...(ownFolder !== undefined ? { own: ownFolder } : {}) });
    origin.opening?.(block);
    const instructions = block.text;
    // What its definition names for the purpose the call names, less what the call leaves out; what the call attaches; and each file pinned for it, read whole now (R-174).
    const wanted = await this.#wanted(definition, call);
    const slice = d.slice?.bind(d);
    // A name of the caller's own window (`call:<id>`, `briefing:<section>`, …) is handed over as the caller's window holds it.
    const callers = origin.agent === undefined ? undefined : d.windows?.of({ id: origin.agent });
    const given = await attach({ env: d.env, scope: d.trace.scope, lines: own.lines, most: d.perCall(), moment: momentOf(call), ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(origin.hands !== undefined ? { hands: origin.hands } : {}) }, ref, wanted.list);
    // After them, the texts a tool hands a reader as they are.
    const sources = (call.sources ?? []).map(({ name, text }) => ({ name, text }));
    const attachments = [...given.blocks.map((block) => ({ name: block.name, text: block.text })), ...sources];
    // What its requests' parts find in them by name: what it is handed now, and what it is given again as it is continued.
    const found: NamedText[] = [...attachments];
    // A job the user started has nobody above its agent: its brief has a frame of its own. Without the frame, what every piece is told, the brief and what it is given go as they are, one after another.
    // An agent started within a job's run is told so (`job`): its work is no turn of the roleplay, and the frame's words follow.
    // The agent the user talks with has no brief: what its definition gives it goes as it is, and nothing when it is given nothing.
    const frame = origin.talk === true ? undefined : origin.agent === undefined ? own.jobBrief : own.brief;
    const brief = frame?.render({ ...fields, ...(ref.job !== undefined ? { job: true } : {}), task: call.brief, attachments, ...briefFields(call) }).text ?? joined([call.shared ?? "", call.brief, ...attachments.map((block) => block.text)]);
    const rules = d.rules();
    const keep = d.keep?.(ref);
    const fallback = d.fallback?.(definition);
    const questions = d.questions?.();
    const session = origin.session ?? d.ids();
    // Its brief and what it was given go with each of its requests from pi's request hook, after its opening block (§10.2).
    const briefMessage = placed(userMessage(joined([brief]), d.trace.clock.now()), "brief");
    // Its window, over its brief and each item given in it; a job's, which goes on in its own session, as that session's file kept it.
    const agentWindow = await d.windows?.open(ref, { session, placed: brief === "" ? { homes: [], things: [] } : briefPlaced(briefMessage, found), ratio: d.terms(definition.name).charsPerToken, again: origin.session !== undefined });
    const options: RunnerOptions = {
      agent: ref,
      trace: d.trace,
      model: model.model,
      streamFn: model.streamFn,
      connection: connection.label,
      session,
      thinkingLevel: model.thinkingLevel,
      ...(model.asked !== undefined ? { effortSet: model.asked } : {}),
      terms: d.terms(definition.name),
      ...(instructions !== "" ? { instructions } : {}),
      context: brief === "" ? [] : [briefMessage],
      tools,
      texts: await d.texts(definition.name),
      limits,
      turn: d.budget(),
      stream: rules.stream(ref),
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      ...(questions !== undefined ? { questions } : {}),
      gate: d.gate(ref, origin.parent, tools),
      ...(keep !== undefined ? { keep } : {}),
      ...(fallback !== undefined ? { fallback } : {}),
      ...(d.atRunEnd !== undefined ? { atRunEnd: () => d.atRunEnd?.(ref, origin.parent) ?? Promise.resolve(undefined) } : {}),
      // A run that goes on past an edit (a job's agent; one continued) is told what of its block no
      // longer stands, against its block made again from the files as they stand (R-128).
      changed: async () => {
        const now = loadGuidance(d.env.files, d.trace.scope);
        const [current, notices] = await Promise.all([now.definition(definition.name), now.as(definition.name).part("notices")]);
        return changedText(block, await openingOf({ guidance: now, agent: definition.name, definition: current, tools, isTool: (name) => d.hold([name]).tools.length > 0, skills: d.skills(definition.name), fields, ...(ownFolder !== undefined ? { own: ownFolder } : {}) }), notices);
      },
      operation: origin.operation,
      ...(origin.purpose !== undefined ? { purpose: origin.purpose } : {}),
      reader: (ctx, question, read) => this.reader(question, read, ctx),
      ...(d.cache !== undefined ? { cache: () => d.cache?.() } : {}),
      describe: agentWindow !== undefined ? windowed(agentWindow, partsOf({ given: found })) : partsOf({ given: found }),
    };
    // Compacted at any call that would not fit, as the lead is (§11, §13.3): its own older calls, after the moment before compaction where a rule names its definition.
    const compaction = d.compaction?.();
    // Never cut, never silent (§10.5): what it starts with (its block, its brief and all it is given, its tools) is counted against its model's window less the reserve for its reply; past it, nothing starts and the lead is told the sizes, to decide.
    const window = model.limits.contextWindow?.tokens;
    if (window !== undefined && window > 0) {
      const ratio = options.terms.charsPerToken;
      const size = tokensOf(instructions, ratio) + tokensOf(joined([brief]), ratio) + tokensOf(JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters }))), ratio);
      const room = window - (compaction?.reserveTokens ?? 0);
      if (size > room) {
        d.env.log.info("A sub-agent was not started: what it starts with would not fit its model.", { agent: ref.id, size, room });
        return { ...answer(loaded.words("too_large", { agent: definition.name, size, room, attachments: attachments.map((block) => ({ name: block.name, tokens: tokensOf(block.text, ratio) })) }), true), details: { tooLarge: { start: size, room } } };
      }
    }
    // What it asks of its window first at the point before each request, then compaction where it asks nothing.
    const inner = this.#compactor(ref, model, connection.label, session, options)?.point(model.limits.contextWindow?.tokens);
    const point = agentWindow !== undefined ? agentWindow.point(inner) : inner;
    // On a seat a kept one lives under a task of its own, past the call that made it, until its turn's or job's work is over.
    const anchor = origin.loop === undefined && call.keep === true && (origin.operation === "sub" || origin.operation === "task") ? await d.loops?.kept?.() : undefined;
    const loop = origin.loop ?? anchor?.loop ?? (await d.loops?.child());
    const runner = new AgentRunner({ ...options, ...(point !== undefined ? { point } : {}), ...(loop !== undefined ? { loop } : {}) });
    // Its definition's items as given now: a message that continues it gives again only those that changed.
    const again = new Map<string, string | undefined>(wanted.named.map((name) => [name, given.blocks.find((block) => block.name === name)?.text]));
    // What its caller's answer ends with: a purpose its definition does not have, then each name nobody could give, then each its caller could not hand on.
    const unknown = wanted.unknown && call.for !== undefined ? [loaded.words("no_purpose", { ...fields, ...purposeFields(definition, call.for) })] : [];
    const reports = [...unknown, ...given.missing.map((name) => loaded.words("missing", { ...fields, ref: name })), ...given.withheld.map((name) => loaded.words("withheld", { ...fields, ref: name }))].filter((line): line is string => line !== undefined);
    // Its start record names only what it was handed, each with its size and who chose it.
    // A text handed as it is was chosen by the caller's call, as an item it names is.
    const chosen: Wanted[] = [...wanted.list, ...sources.map((source): Wanted => ({ ref: source.name, from: "delegate" }))];
    return { ref, runner, given: attachments.map((block) => block.name), missing: given.missing, reports, sent: sentOf(attachments, chosen, options.terms.charsPerToken), found, limits: model.limits, again, session, model: model.model, ...(limits?.messages !== undefined ? { most: limits.messages } : {}), ...(anchor !== undefined ? { anchor } : {}) };
  }

  /** An agent's compaction at any call that would not fit, as the lead's is (§11, §13.3): its own older calls, after the moment before compaction where a rule names its definition. None where the run compacts nothing. */
  #compactor(ref: AgentRef, model: AgentModel, connection: string, session: string, options: RunnerOptions): Compactor | undefined {
    const d = this.#d;
    const compaction = d.compaction?.();
    if (compaction === undefined) return undefined;
    const rules = d.rules();
    return new Compactor({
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
      track: (entry) => d.track(entry),
      stopped: () => false,
      written: (summary, facts) => d.compacted?.(ref, summary, facts),
      ...(d.hooks !== undefined ? { hooks: d.hooks } : {}),
      before: (request) => {
        const saving = d.keep?.(ref, "save");
        return saveBeforeCompaction(request, { options, rules, saveCalls: compaction.saveCalls, ...(saving !== undefined ? { keep: saving } : {}), track: (entry) => d.track(entry), stopped: () => request.signal.aborted });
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
  async #fork(start: Start, ctx: ToolCtx, parent: ParentCall, loaded: Loaded): Promise<Made | LoopToolResult> {
    const d = this.#d;
    const caller = this.#members.get(ctx.agent.id)?.runner ?? d.runnerOf?.(ctx.agent);
    const source = caller?.forkOf(ctx.callId);
    if (source === undefined) return answer(loaded.words("fork_none", { agent: start.agent }), true);
    const definition = await d.guidance.definition(ctx.agent.definition);
    if (definition === undefined) return answer(loaded.words("no_agent", { agent: ctx.agent.definition }), true);
    const connection = await d.connection(definition);
    let model: AgentModel;
    try {
      model = await d.models.agentModel(connection.choice);
    } catch (error) {
      d.env.log.warn("A sub-agent has no model to run on.", { agent: definition.name, error: error instanceof Error ? error.message : String(error) });
      return answer(loaded.words("no_model", { agent: definition.name, definition: definition.name }), true);
    }
    const number = (this.#numbers.get(definition.name) ?? 0) + 1;
    this.#numbers.set(definition.name, number);
    const ref: AgentRef = { id: `${definition.name}-${number}`, definition: definition.name, parent: ctx.agent.id, ...(d.job !== undefined ? { job: d.job } : {}), ...(ctx.agent.plays !== undefined ? { plays: ctx.agent.plays } : {}) };
    this.#definitions.set(ref.id, definition.name);
    // Its count of messages after its first answer is its definition's as the user's settings have it, as an instance's is.
    const limits = d.limits(definition);
    const fields = fieldsOf(ref);
    // It holds everything its caller held; what the piece attaches is handed beside its brief.
    const wanted: Wanted[] = start.attach.map((name) => ({ ref: name, from: "delegate" as const }));
    const slice = d.slice?.bind(d);
    const callers = d.windows?.of({ id: ctx.agent.id });
    const hands = await this.#hands(ctx.agent);
    const given = await attach({ env: d.env, scope: d.trace.scope, lines: loaded.lines, most: d.perCall(), moment: momentOf(start), ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(hands !== undefined ? { hands } : {}) }, ref, wanted);
    const attachments = given.blocks.map((block) => ({ name: block.name, text: block.text }));
    const found: NamedText[] = [...attachments];
    const brief = loaded.brief?.render({ ...fields, fork: true, task: start.brief, attachments, ...briefFields(start) }).text ?? joined([start.shared ?? "", start.brief, ...given.blocks.map((block) => block.text)]);
    const now = d.trace.clock.now();
    const briefMessage = placed(userMessage(joined([brief]), now), "brief");
    const answered = source.calls.map(({ id, tool }) => answeredCall(id, tool, loaded.words(id === ctx.callId ? "fork_here" : "fork_elsewhere", fields) ?? "", now));
    const session = d.ids();
    const rules = d.rules();
    const keep = d.keep?.(ref);
    const questions = d.questions?.();
    const tools = source.options.tools ?? [];
    const agentWindow = await d.windows?.open(ref, { session, placed: briefPlaced(briefMessage, found), ratio: source.options.terms.charsPerToken });
    // Its caller's messages are told apart as its caller's are; its brief, by what it was handed.
    const own = partsOf({ given: found });
    const theirs = source.options.describe;
    const describe: DescribeMessage = (message, made) => (message === briefMessage || theirs === undefined ? own(message, made) : (theirs(message, made) ?? own(message, made)));
    const { agent: _agent, session: _session, cacheSession, context: _context, channel: _channel, point: _point, gate: _gate, keep: _keep, stream: _stream, runEnd: _runEnd, afterMessage: _afterMessage, questions: _questions, atRunEnd: _atRunEnd, changed: _changed, judges: _judges, describe: _describe, operation: _operation, purpose: _purpose, ...same } = source.options;
    const options: RunnerOptions = {
      ...same,
      agent: ref,
      session,
      cacheSession: cacheSession ?? source.options.session,
      context: source.context,
      stream: rules.stream(ref),
      runEnd: rules.runEnd,
      afterMessage: rules.afterMessage,
      runStart: rules.runStart,
      ...(questions !== undefined ? { questions } : {}),
      gate: d.gate(ref, parent, d.hold(tools.map((tool) => tool.name)).tools),
      ...(keep !== undefined ? { keep } : {}),
      ...(d.atRunEnd !== undefined ? { atRunEnd: () => d.atRunEnd?.(ref, parent) ?? Promise.resolve(undefined) } : {}),
      operation: "task",
      ...(start.for !== undefined ? { purpose: start.for } : {}),
      describe: agentWindow !== undefined ? windowed(agentWindow, describe) : describe,
    };
    const inner = this.#compactor(ref, model, connection.label, session, options)?.point(model.limits.contextWindow?.tokens);
    const point = agentWindow !== undefined ? agentWindow.point(inner) : inner;
    // On a seat it is a fork of its caller's conversation, which holds its caller's work up to the answer already: it starts from what follows.
    const loop = await d.loops?.fork(ctx.callId);
    const runner = new AgentRunner({ ...options, ...(point !== undefined ? { point } : {}), ...(loop !== undefined ? { loop } : {}) });
    const reports = [...given.missing.map((name) => loaded.words("missing", { ...fields, ref: name })), ...given.withheld.map((name) => loaded.words("withheld", { ...fields, ref: name }))].filter((line): line is string => line !== undefined);
    return {
      ref,
      runner,
      given: given.blocks.map((block) => block.name),
      missing: given.missing,
      reports,
      sent: sentOf(attachments, wanted, source.options.terms.charsPerToken),
      found,
      limits: model.limits,
      again: new Map(),
      session,
      model: model.model,
      start: { messages: loop !== undefined ? [...answered, briefMessage] : [...source.work, ...answered, briefMessage] },
      ...(limits?.messages !== undefined ? { most: limits.messages } : {}),
    };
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
    const ratio = d.terms(ctx.agent.definition).charsPerToken;
    const lines: string[] = [];
    const wholes = pieces.map((one) => {
      const handle = one.made?.ref.id ?? one.handle;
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
      const handle = one.made?.ref.id ?? one.handle;
      const name = one.piece.name !== undefined ? { name: one.piece.name } : {};
      if (whole === undefined || handle === undefined || one.outcome === undefined) {
        said.push(one.why !== undefined ? (words("piece_not_started", { agent: one.agent, ...name, why: one.why }) ?? one.why) : (words("piece_stopped", { agent: one.agent, ...name }) ?? ""));
        return;
      }
      const shown = most === undefined ? whole.text : receiptOf(whole.text, most * ratio);
      const used = one.outcome.usage;
      const line = words("piece", {
        agent: handle,
        ...name,
        calls: used.calls,
        // What it sent holds what the provider's cache answered and kept of it (`Usage.input`): counted once.
        sent: used.input,
        written: used.output,
        ...(named !== undefined ? { file: named, from: whole.from, to: whole.to, tokens: tokensOf(whole.text, ratio) } : {}),
        ...(shown.length < whole.text.length ? { cut: true, shown: tokensOf(shown, ratio) } : {}),
      });
      said.push(joined([line ?? "", shown]));
    });
    const asked = pieces.some((one) => one.outcome?.status === "asked");
    const text = said.filter((part) => part !== "").join("\n\n");
    return {
      content: text === "" ? [] : [{ type: "text", text }],
      ...(started === 0 ? { error: true as const } : {}),
      ...(asked ? { marks: [QUESTION_MARK] } : {}),
      ...(kept !== undefined ? { kept } : {}),
      details: { task: pieces.map((one) => ({ agent: one.made?.ref.id ?? one.handle ?? one.agent, ...(one.piece.name !== undefined ? { name: one.piece.name } : {}), status: one.outcome?.status ?? "not_started" })) },
    };
  }

  /**
   * Whether `agent` can read the file at `path`, so that an answer kept there may be cut: its file
   * places reach it (`keptReaches`), and it holds `file_read`, or `tool_use` with the file tools'
   * family not out of its reach (§6.8).
   */
  async #reads(agent: AgentRef, path: string): Promise<boolean> {
    const d = this.#d;
    const [definition, places] = await Promise.all([d.guidance.definition(agent.definition), d.env.files.places(d.trace.scope, agent)]);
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
    const ratio = d.terms(caller.agent.definition).charsPerToken;
    const text = outcome.text;
    const shown = receiptOf(text, most * ratio);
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
    const fields = fieldsOf(ref);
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
  async preview(call: DelegateCall, ctx: ToolCtx, as: "sub" | "job"): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const { words } = loaded;
    const definition = await d.guidance.definition(call.agent);
    if (definition === undefined) return answer(words("no_agent", { agent: call.agent }), true);
    // The agent a start would make, under the handle it would take, which stays free.
    const number = as === "job" ? 1 : (this.#numbers.get(definition.name) ?? 0) + 1;
    const ref: AgentRef = { id: `${definition.name}-${number}`, definition: definition.name, parent: ctx.agent.id, ...(as === "sub" && d.job !== undefined ? { job: d.job } : {}), ...(call.plays !== undefined ? { plays: call.plays } : {}) };
    const wanted = await this.#wanted(definition, call);
    const slice = d.slice?.bind(d);
    const hands = await this.#hands(ctx.agent);
    // A name of the caller's own window is measured as a start hands it over: as the caller's window holds it.
    const callers = d.windows?.of({ id: ctx.agent.id });
    const given = await attach({ env: d.env, scope: d.trace.scope, lines: loaded.lines, most: d.perCall(), moment: { ...momentOf(call), preview: true }, ...(slice !== undefined ? { slice } : {}), ...this.#draft(), ...(callers !== undefined ? { window: (name: string) => callers.text(name) } : {}), ...(hands !== undefined ? { hands } : {}) }, ref, wanted.list);
    const ratio = d.terms(definition.name).charsPerToken;
    // Each name once, as a start hands it: one named twice, under whoever named it first.
    const seen = new Set<string>();
    const items = wanted.list.flatMap((item) => {
      if (seen.has(item.ref)) return [];
      seen.add(item.ref);
      const text = given.blocks.find((block) => block.name === item.ref)?.text;
      return [{ ref: item.ref, from: item.from === "delegate" ? "caller" : item.from, ...(text !== undefined ? { tokens: tokensOf(text, ratio) } : {}) }];
    });
    const tokens = items.reduce((sum, item) => sum + (item.tokens ?? 0), 0);
    const head = words("preview", { agent: definition.name, tokens, ...(call.for !== undefined ? { for: call.for } : {}), ...(wanted.unknown && call.for !== undefined ? { unknown: true, ...purposeFields(definition, call.for) } : {}) });
    const withheld = new Set(given.withheld);
    const rows = items.map((item) => (withheld.has(item.ref) ? words("preview_withheld", { ref: item.ref }) : item.tokens === undefined ? words("preview_missing", { ref: item.ref }) : words("preview_item", { ref: item.ref, tokens: item.tokens, [item.from]: true })));
    const left = wanted.left.map((ref) => words("preview_left", { ref }));
    const text = [head, ...rows, ...left].filter((line): line is string => line !== undefined && line !== "").join("\n");
    return said(text, { details: { preview: true, agent: definition.name, ...(call.for !== undefined ? { for: call.for } : {}), items, ...(wanted.left.length > 0 ? { left: wanted.left } : {}) } });
  }

  /**
   * What a start hands over by name: its definition's list for the purpose the call names (`given:`
   * where it names none, or one its definition does not have), less the names the call leaves out;
   * then what the call attaches, and each file pinned for it.
   */
  async #wanted(definition: AgentDefinition, call: DelegateCall): Promise<Handed> {
    const d = this.#d;
    const purpose = givenFor(definition, call.for);
    const leave = new Set((call.leave ?? []).map((name) => name.trim()));
    const named = purpose.names.filter((name) => !leave.has(name));
    const list: Wanted[] = [...named.map((ref) => ({ ref, from: "definition" as const })), ...call.attach.map((ref) => ({ ref, from: "delegate" as const })), ...(await pinsOf(d.guidance, definition.name, d.env.log))];
    return { list, named, left: purpose.names.filter((name) => leave.has(name)), unknown: purpose.unknown };
  }

  async ask(call: AskCall, ctx: ToolCtx): Promise<LoopToolResult> {
    // The run's own first agent has nobody to put a question to: asking would end its run unheard.
    if (!this.#members.has(ctx.agent.id)) return answer((await this.#load(ctx.agent.definition)).words("nobody_to_ask", fieldsOf(ctx.agent)), true);
    return { content: [], ask: { question: call.question, searched: call.searched } };
  }

  async message(call: MessageCall, ctx: ToolCtx): Promise<LoopToolResult> {
    const d = this.#d;
    const loaded = await this.#load(ctx.agent.definition);
    const member = this.#members.get(call.agent);
    // A handle is held by the agent that started it (§10.5, §13.4), in the turn it started it: no other answers, continues or grants it consent.
    if (member === undefined || member.ref.parent !== ctx.agent.id) return answer(loaded.words("no_handle", { agent: call.agent }), true);
    // One the reply ended while it worked outside the team's own calls (the writer) is over once that work is.
    if (member.ending && !member.runner.working && !member.waiting) this.#finish(member);
    if (member.over) return answer(loaded.words("ended", fieldsOf(member.ref)), true);
    // On a seat, a kept agent at work, or waiting for a place to work, takes the message into its work (§2 of build 2's design): it goes in with its next request, and what it says comes back to the call that set it going.
    if (member.anchor !== undefined && (member.runner.working || member.waiting)) {
      if (member.most !== undefined && member.messages >= member.most) return answer((await d.texts(ctx.agent.definition)).pastMessageCount?.({ agent: member.ref.definition, max: member.most }), true);
      if (call.keep !== undefined) member.kept = call.keep;
      member.messages += 1;
      if (!member.runner.working || !member.runner.tell(call.message)) (member.told ??= []).push(call.message);
      if (call.consent !== undefined) await this.#consent(member, call.consent, ctx);
      return answer(loaded.words("busy", fieldsOf(member.ref)));
    }
    // Nothing is awaited between this and its place in line, so two messages to one agent cannot both begin.
    if (member.runner.working || member.waiting) return answer(loaded.words("busy", fieldsOf(member.ref)), true);
    if (ctx.signal.aborted) return said("");
    // A message past its definition's count after its first answer is answered, and the agent is not run.
    if (member.most !== undefined && member.messages >= member.most) return answer((await d.texts(ctx.agent.definition)).pastMessageCount?.({ agent: member.ref.definition, max: member.most }), true);
    if (call.keep !== undefined) member.kept = call.keep;
    member.messages += 1;
    member.waiting = true;
    const parent: ParentCall = { agent: ctx.agent.id, run: ctx.run, call: ctx.callId };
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
      if (free !== undefined && !signal.aborted) again = await this.#again(member, call, loaded);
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
    const work = this.#begin(member, { message: joined([member.before?.() ?? "", again.text, call.message]) }, { parent, sent: again.sent, ...(member.for !== undefined ? { for: member.for } : {}) }, signal, free);
    if (call.consent !== undefined) await this.#consent(member, call.consent, ctx);
    return this.#end(member, work, signal, again.reports, loaded, { agent: ctx.agent, callId: ctx.callId });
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
  async #again(member: Member, call: MessageCall, loaded: Loaded): Promise<Again> {
    // What it is given is laid out as its own definition words it.
    const own = await this.#load(member.ref.definition);
    const d = this.#d;
    const reports: string[] = [];
    let names = [...member.again.keys()];
    const definition = call.for === undefined ? undefined : await d.guidance.definition(member.ref.definition);
    if (call.for !== undefined && definition !== undefined) {
      const purpose = givenFor(definition, call.for);
      names = [...purpose.names];
      member.for = call.for;
      const line = purpose.unknown ? loaded.words("no_purpose", { ...fieldsOf(member.ref), ...purposeFields(definition, call.for) }) : undefined;
      if (line !== undefined) reports.push(line);
    }
    if (names.length === 0) return { text: "", sent: [], reports };
    const slice = d.slice?.bind(d);
    const asked: Wanted[] = names.map((ref) => ({ ref, from: member.again.has(ref) ? ("again" as const) : ("definition" as const) }));
    const moment: AttachMoment = { task: member.task, message: call.message, ...(member.for !== undefined ? { purpose: member.for } : {}) };
    const given = await attach({ env: d.env, scope: d.trace.scope, lines: own.lines, most: d.perCall(), moment, ...(slice !== undefined ? { slice } : {}), ...this.#draft() }, member.ref, asked);
    const before = member.again;
    const handed = given.blocks.filter((block) => before.get(block.name) !== block.text).map((block) => ({ name: block.name, text: block.text, had: before.get(block.name) !== undefined }));
    // What it holds from now on: each name of its list, with its text as last given.
    member.again = new Map(names.map((name) => [name, given.blocks.find((block) => block.name === name)?.text ?? before.get(name)]));
    if (handed.length === 0) return { text: "", sent: [], reports };
    member.found.push(...handed.map(({ name, text }) => ({ name, text })));
    const sent = sentOf(handed, asked, d.terms(member.ref.definition).charsPerToken);
    // Without the given part, what it is given goes as it is, one after another.
    const text = own.given?.render({ again: true, attachments: handed.map(({ name, text: body, had }) => ({ name, text: body, ...(had ? { changed: true } : { new: true }) })) }).text ?? joined(handed.map((block) => block.text));
    return { text, sent, reports };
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

  /** Whether a member has ended (its session closed), so a message to it is answered with the `ended` line; false for a handle the team did not make. */
  gone(id: string): boolean {
    return this.#members.get(id)?.over === true;
  }

  /** A member's work goes on under another call than the team set it going under (the turn's writer, asked again by `write_reply`): what it starts and waits for hangs under that call. */
  parented(id: string, parent: ParentCall): void {
    const member = this.#members.get(id);
    if (member !== undefined) member.parent = parent;
  }

  /** The turn's work is over once every agent of it has ended (§13.4): waits for each member's work still going, then ends every member, and waits for what holds a kept one on a seat to end. */
  async over(): Promise<void> {
    while (this.#going.size > 0) await Promise.allSettled([...this.#going]);
    for (const member of this.#members.values()) this.#finish(member);
    while (this.#going.size > 0) await Promise.allSettled([...this.#going]);
  }

  /** A member ends: its session closes, its model's session is let go, and on a seat what holds a kept one ends. */
  #finish(member: Member): void {
    if (member.over) return;
    member.over = true;
    member.ending = false;
    this.#d.end?.(member.ref);
    if (member.session !== undefined) this.#d.models.ended?.(this.#d.trace.scope.user, member.session);
    const anchor = member.anchor;
    if (anchor !== undefined) void this.#hold(anchor.end().catch((error: unknown) => this.#d.env.log.warn("A kept agent's hold in the session's database did not end.", { agent: member.ref.id, error: error instanceof Error ? error.message : String(error) })));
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
    const d = this.#d;
    const { words } = await this.#load(ctx.agent.definition);
    const member = this.#members.get(call.agent);
    if (member === undefined || member.ref.parent !== ctx.agent.id) return answer(words("no_handle", { agent: call.agent }), true);
    // What it writes while it works would come after the drop.
    if (member.runner.working) return answer(words("busy", fieldsOf(member.ref)), true);
    try {
      await d.env.events.dropStaged(d.trace.scope, member.ref);
    } catch (error) {
      d.env.log.error("The host could not drop a sub-agent's writes.", { agent: member.ref.id, error: error instanceof Error ? error.message : String(error) });
      return answer(words("not_dropped", fieldsOf(member.ref)), true);
    }
    return answer(words("dropped", fieldsOf(member.ref)));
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

  /**
   * A place for a sub-agent's work (`limits.turn.agentsAtOnce`), the run's: at once, or after a wait
   * the trace of the agent that called is told of as it begins and ends; undefined where `signal`
   * (its call's stop, or for work past its call the turn's) took it out of the line.
   */
  async #place(ctx: Pick<ToolCtx, "agent" | "callId" | "signal">, tool: string, signal: AbortSignal = ctx.signal): Promise<(() => void) | undefined> {
    const d = this.#d;
    const line = (this.#line ??= new PlaceLine(d.settings().agentsAtOnce));
    const parent = this.#members.get(ctx.agent.id)?.parent;
    const from = d.trace.clock.now();
    let waited = false;
    const free = await line.take(signal, () => {
      waited = true;
      d.trace.event(ctx.agent, parent, { kind: "waiting", for: "agent", callId: ctx.callId, tool });
    });
    if (free !== undefined && waited) d.trace.event(ctx.agent, parent, { kind: "waiting", for: "agent", callId: ctx.callId, tool, ms: d.trace.clock.now() - from });
    return free;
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
    const fields = fieldsOf(ref);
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
  async #consent(member: Member, consent: ConsentArgument, ctx: ToolCtx): Promise<void> {
    const d = this.#d;
    const grant: ConsentGrant = {
      id: d.ids(),
      by: ctx.agent,
      to: member.ref,
      via: { kind: "answer", callId: ctx.callId },
      topic: consent.topic,
      ...(consent.bounds !== undefined ? { bounds: consent.bounds } : {}),
      ...(consent.gapCheck !== undefined ? { gapCheck: consent.gapCheck } : {}),
    };
    try {
      await d.env.events.consent(d.trace.scope, grant);
    } catch (error) {
      d.env.log.error("The host could not be told of a consent.", { agent: member.ref.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
}
