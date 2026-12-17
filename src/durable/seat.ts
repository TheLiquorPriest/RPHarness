// A seat (build 2's design, §2 and §3): one root session's store, opened by pi durable as one
// Harness, and what RPH puts on it. Every conversation of the root session is in it: the scene's or
// the job's own, and everything owned beneath it (a sub-agent, an instance of `task`, a reader, a
// fork). Its registry holds one extension of RPH's own, `rph`: a tool for each name an agent on the
// seat holds, whose call is Pi's own tool task, its hooks before and after it and its tool asking
// the runner's steps for it through the agent's work (`work.ts`); and hooks that ask that work's
// runner at each request, after each failed try, at the end of each round and at each answer. Each
// conversation is configured to the model its agent runs on as the user's pi-ai models list it
// (`connection:<id>` and the model, the rig's in tests), at the level its calls are sent at, and pi
// durable finds it in the user's models (`SeatOptions.models`) or, where they no longer list it (a
// connection removed while its agent works), as the agent's own work holds it. The seat's models
// are a wrapper of the user's, in the pattern of Pi's own (`withClientIdentity`): a request goes to
// the work of the conversation whose provider session it names, which gives the connection's own
// stream what its run asks of that call (its room, its sampling, its cache, the session's key, which a
// fork shares with its caller) and hears it as it passes. Pi gives a provider's stream nothing of one
// conversation but its session, so this wrapper is the harness's own; it starts nothing.
//
// Each tool is Pi's own, declared as it is: the base registration of a name in `rph` carries the
// description and schema it is declared with to every agent of the run (its general declaration,
// whichever agent holds it first), and every conversation selects, besides `rph`, one extension of
// wraps (`rph.as.<digest>`) that makes each tool it holds what its agent holds: its definition's
// wording, the arguments its file leaves out taken out, those the harness adds put in, and none of
// either reaching the tool. A tool that only reads is safe for Pi to run again after a crash. A conversation is offered exactly its agent's tools, in its definition's
// order (`modelTools`), and the opening of its requests declares them as Pi resolves them, so that
// what Pi keeps of a conversation (its system entries) is what its agent was offered.
//
// A tool an agent finds and calls through `tool_use` is a call Pi nests under the carrier's, started
// by its key: the carrier waits on it holding nothing (it parks), and runs again once it has ended,
// finding the same call. On Pi: a registry keeps nothing, and a nested call resolves its tool among
// those its conversation enables. So the seat keeps, of its own, each tool's declaration as it offers
// it (`TOOLS`: an agent's own and a found one, by the conversation that offered it, so a forget of the
// conversation's session takes it), offers those from its open, and keeps found ones
// enabled on a conversation that enabled them: a call a close or a restart left (its question
// waiting on the user's word) resolves when the open takes it up, before any agent's loop is made.
//
// A call on a lane set to Confirm sleeps on Pi's signal (`APPROVAL`) under its question's key, its
// question kept as a memo of its task; the user's word is that signal (`approvals.ts`). A call that
// ends without his word has its question taken down, and its host told.
//
// Its store is one of pi durable's two a seat opens: its SQLite storage over the database the host's
// `durable` port places (kept), or its memory storage (`MemoryStorage`), where the host gives no
// such port or the database could not be opened, which keeps nothing past the seat's close. Every
// agent runs on a seat of one or the other: one engine, pi durable's, runs every run.
//
// What each request carries is Pi's context of the conversation (`Conversation.context`, laid in
// the runner's opening and words by `context.ts` and verified against the runner's work by `laid`).
// Before each request, the `beforeTurn` gate runs `sync`: window changes become stored `ContextEdit`
// entries in `rph.window` (with `data.kept`, texts hashed once in `data.texts`, and `data.fixed`
// counting the leading fixed-context messages), and messages laid after the work become `rph.input`
// (`data.laid`). A handoff is Pi's own reset head (`pi.reset` via `ToolControl.handoff`). Messages
// given at work or to a talk are Pi inputs (`rph.input`, `data.as` naming `steer`, `follow-up` or
// `message`); refused talk messages are omitted via `rph.passed` (`data.size`, `data.room`). An
// earlier build's conversation (`rph.view` or `rph.queued`) is carried once under a `pi.reset` head
// and `rph.carried-work` (`carried-work.ts`) without changing its earlier entries; `rph.view`,
// `rph.start` and `rph.queued` are no longer written.
//
// Pi Durable's retries are on, their numbers the user's (`calls.*`): every try of a call is an
// attempt of the conversation's one run, and its wait Pi's durable sleep on the host's clock, so a
// restart keeps it. What follows a failed try is the runner's (`onFailedAttempt`), since the
// product's policy is more than Pi's (a switch for each kind of failure, a count for each connection
// and for refusals, the wait a provider asked, a reply that goes on from where it was shown, a refusal
// carried to the connection for refusals); the hook is given to Pi by a patch of the pinned package.
// Pi's compaction is off: the run's point compacts (4.86). Everything of pi durable that RPH reaches
// is in this folder.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { awaitWithContext, BACKGROUND_CONTEXT, type Context, withCancel, withTelemetry } from "@earendil-works/chord/context";
import type { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import type { TelemetryContext, TelemetryStore } from "@earendil-works/pi-telemetry";
import type { Api, AssistantMessage, AssistantMessageEventStream, Context as PiContext, DeferredCancelOptions, DeferredFetchOptions, DeferredHandle, Message, Model, Models, SimpleStreamOptions, SystemMessage, Tool, ToolCall, ToolResultMessage, Usage as PiUsage, UserMessage } from "@earendil-works/pi-ai";
import { AssistantEntry, CompactionEntry, CompactionTask, ConversationIdle, InboxDoc, MemoryStorage, recordUsage, ResetEntry, section, SystemEntry, UsageDoc, UserEntry, type CompactionSettings, type ContextView, type Cursor, type EntryDraft, type HarnessInspection, type SessionDocumentAddress, type SettledSubmissionRecord, type Storage, type SubmissionId, type SubmissionRecord, type TaskId, type Tx } from "@earendil-works/pi-durable";
import { DEFAULT_SETTINGS } from "../harness/settings";
import { type RetryTerms, retryTermsOf } from "../model/failure";
import { contentText, createAssistantMessageEventStream, toToolDeclaration } from "@earendil-works/pi-ai";
import { calculateContextTokens, estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import { createModels } from "@earendil-works/pi-ai/models";
import type { RequestCut, RequestGate, RequestPin } from "./retry";
import { AgentDoc, configure, createRegistry, defineDoc, defineDocFamily, defineExtension, defineSignal, defineTask, defineTool, GenerationTask, Harness, hook, hookTask, LiveDoc, ProviderDoc, ToolTask, wrapTool, type AfterToolsDecision, type AgentChange, type HookApi, type AnyTask, type Conversation, type ConversationId, type EntryId, type EntryRecord, type Extension, type JsonObject, type Registry, type Report, type SubmissionNotify, type ToolExecutionApi, type ToolExecutionResult, type ToolPark, type SetTimer, type ToolRegistration, type ToolTaskInput } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION, SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { createSession, type Session } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { type CallStamp, cutCall, type ReadCall, runCalls, stampOf } from "./spent";
import type { AgentOperation, AgentRef, ApprovalSettled, CallBreakPoint, JsonValue, RunScope, ToolContent, WaitOn } from "../contract";
import { estimateOf, requestTokens } from "../model/tokens";
import type { RunCall } from "../loop/types";
import type { TeamLoops } from "../agents/team";
import type { AgentSpan } from "../loop/telemetry";
import { type DataMisfit, dataMisfit, handedOnly, listsRead, unreadSchema } from "../loop/check";
import { ASKED, LANES as LANES_KEPT, QUESTION, questionId, SETTLED } from "../loop/questions";
import { bool, opt, str } from "@earendil-works/pi-schema";
import { isEmptyAnswer, type BeforeCompactDecision, type CompactionMemo, type CompactionTerms, type HelperSubmit, type KeptHeld, type CallCounts, type CallPass, type FoundCall, type GateHold, type LoopCalls, type LoopHeldTool, type WorkMaker, type LoopOptions, type NetCompactPlan, type OpeningSection, type RepeatsKept, type RepeatsRow, type SpentAside } from "../loop/types";
import { madeAs } from "../loop/runner";
import { placed } from "../harness/requests";
import { SeatWork, FITTED, FOUND_DETAILS, FOUND_FAILED, FOUND_READ, wasCut } from "./work";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import { copyInto, openSeatDatabase, SeatMigrationRefused } from "./sqlite";
import { SeatDatabase } from "./work-observation";
import { keepBeforeMigration, schemaVersion } from "./schema";
import { closeAnchors, JOBS } from "./jobs";
import { endKept, keptLoop } from "./kept";
import { CUT_RESULTS, entriesOf, INPUT, type Item, messageOf, PASSED, rebuilt, unplaced } from "./view";
import { type OpeningKey, requestLaid } from "./context";
import { editsOf, type LaidRequest, sentOf, type Source, spansBetween, WINDOW } from "./edits";
import { carriedDrafts, carriedViewDrafts, earlier } from "./carried-work";
import { HEARD_SIGNAL, heardSequence, isParkedListenCheckpoint, isParkedSayCheckpoint, LEFT_SAID, leftSaidItemsOf, plainJson, SAID, SAID_REPORTER, saidReporter, SAID_SIGNAL, SAID_UPDATE, type ParkedSpeech, type ReverseGuard, type SaidReporterInput, type SaidData, saidDataOf, saidDraft } from "./said";
import { HELPER, HELPER_OUTCOME, HELPER_REPORTER, type HelperReporterInput } from "./helpers";
import { isDeepStrictEqual } from "node:util";
import { unclaimedOpening } from "./standing";
import type { DirectAnswer, ReverseMatch, SessionKey } from "../standing/api";
import type { PromptPart } from "../files/api";
import type { Joins, KeptAt, KeptDocs, LoopClock } from "../loop/types";
import { activeTasks, helperOf, Rearm, reconcileGeneration, reconcileListen, reconcileReporter, reporterInput, type Recovery, type RecoveryKey, type RecoveryResult } from "./recovery";
import { StandingRefusal, standingReader, type StandingReader } from "./forget-standing";
import { standingMetadata } from "./standing-summary";
import type { SeatActivity } from "./activity";
import type { KeptWindow } from "../loop/window";

/** Pi's telemetry a seat opens Pi with: the host's context, or one the harness keeps for the seat (a recorder of a file beside its database, or one in memory), with its reader and, for one it keeps, its close after Pi's. */
export interface SeatTelemetry {
  context: TelemetryContext;
  store?: TelemetryStore;
  close?(): Promise<void>;
}

/** What every seat is opened with: the user's settings for pi durable's own pacing and limits, and what it is told. */
interface SeatRunOptions {
  /** Check a late reply against the original enrolled caller on this writer. */
  late?: Parameters<typeof saidReporter>[0];
  reverse?: ReverseGuard;
  peers?(tx: Tx, kind: "caller" | "target", key: string): Promise<TaskId[]>;
  /** Bound by the authenticated writer opener only. Install before recovery can resume Pi. */
  work?: { teams?: import("../work/team").WorkTeams; task: (seat: Seat) => AnyTask; store: string; owner: object; user: string; root: string };
  activity?: SeatActivity;
  beforeResume?(seat: Seat): Promise<void>;
  recovery?: Recovery;
  /** The session whose seat it is, where the seat is a session's own (a root session's database of no chat, a seat in memory): what the id of a question asked of a call on it names (`questionId`). A chat's database's seat is named by its chat. */
  owner?: { chat?: string; session: string };
  /**
   * Tells the host a question it kept no longer waits (`ApprovalsPort.settled`), where a call the
   * work's end cut off waited on one: taken down. Told from what the call's task kept, so at an open
   * too. Answered questions are settled by the gate that read the answer.
   */
  settled?(scope: RunScope, id: string, how: ApprovalSettled): Promise<void>;
  /** How many times in a row a task may be cut off by a crash before it ends (`durable.restartLimit`); `Infinity` for none. */
  restartLimit: number;
  contextBytes?: number;
  contextReads?: number;
  contextRetentionMs?: number;
  /** The least pause between two stored pieces of an answer being written or of a tool's output (`durable.progressMs`). */
  progressMs: number;
  /** How long such pieces may wait in memory before they are stored (`durable.persistWithinMs`): what a crash may lose of an answer. */
  persistWithinMs: number;
  /**
   * The host's clock, which Pi is opened with (`now`, `setTimer`): the clock its sleeping tasks keep
   * their deadlines on (a retry's wait among them) and the one that wakes them, so a test's clock
   * drives every wait. Absent: Pi's own, `Date.now` and `setTimeout`.
   */
  clock?: LoopClock;
  /** The user's terms for making a failed call again (`calls.*`) as they stand when Pi reads its settings, which its retries are given. None: the shipped ones. */
  retry?: () => RetryTerms | undefined;
  /** The user's compaction settings (`compaction.*`) as they stand when Pi reads its settings (`4.86`). Absent: disabled at the harness level (per-conversation settings still apply). */
  compaction?: () => CompactionTerms | undefined;
  /**
   * Told of each run the open ended because nothing can take it up: its conversation and the kind of
   * the task that owns it (none for one nobody owns). Every other run the open finds under way is left
   * as pi durable keeps it, and parks before its next request until a run of this process takes it
   * up (`run`): a turn's, a piece's, a talk's, a job's first agent's. Those it ends are the runs
   * beneath a call (a helper, a reader, a fork, a kept agent), whose call a restart answered as cut
   * off, and the runs apart from any call (the writer, a judge, a tag check, a compaction's), whose
   * next run is made in a conversation of its own. `earlier`: a run no work of this build began, which
   * it ends whoever would take it up: one on the model an earlier build gave every conversation, and
   * one whose conversation has no record of what its run is (a build before this one wrote none).
   */
  ended?(conversation: ConversationId, owner: string | undefined, earlier: boolean): void;
  /**
   * Told of each run the open ended because RPH stopping cut it off `restartLimit` times in a row
   * (`durable.restartLimit`), counted at each open that finds it cut and begun again from naught once it
   * takes an answer: a turn's, a piece's or a talk's (a job's ends by pi durable's own count). What it
   * is, and how many times. What it was part of goes on from its record, as after any run the open ends.
   */
  cutOff?(conversation: ConversationId, about: RunAbout, times: number): void;
  /**
   * Told the runs of the seat at work or waiting, each time that list changes, for the record a host's
   * read of what waits finds after the seat has closed (`RunEntry`); answers, once the store has
   * answered, whether it kept the list. A run is listed, and its list written, before it is submitted,
   * and let go once the database holds it no more: a kill leaves a record that says more than the
   * database, never less. A list the store refused is written again at each round of a run, until
   * one is kept: the run still goes out, since a store that fails does not stop play.
   */
  runs?(entries: RunEntry[]): Promise<boolean>;
  /** The runs the owner stopped while RPH's close left them, by their ids, by their conversations (`RunRecords.stopAtOpen`): the open ends each first, before anything can take it up, and only while its conversation's run is that run. */
  stopsAtOpen?: ReadonlyMap<number, ReadonlySet<string>>;
  /** Told of each run the open ended because the owner stopped it while RPH's close left it. */
  stopped?(conversation: ConversationId, owner: string | undefined): void;
  /** Told of a warm read's or a picture's spend that could not be kept with its conversation (`spent`): the run's and the day's records still count it. */
  unkept?(conversation: ConversationId, of: SpentAside["of"], error: unknown): void;
  /** Failures pi durable reports that fail no call of RPH's: a hook that threw, a task that faulted, the storage failing. */
  report(report: Report): void;
  /** The user owning this root session (`SeatOptions.user`). */
  user?: string;
  /** Tokens defaults on this seat for estimating cut requests (`charsPerToken`, `pictureTokens`). */
  tokens?: { charsPerToken: number; pictureTokens: number };
  /** Told as a dead run (or a dead job run ended rather than resumed) is made up from Pi's record (`DeadRun`). */
  dead?(run: DeadRun, seat: Seat): Promise<void> | void;
  talkAborted?(seat: Seat, about: RunAbout, dead: DeadRun | undefined, status: "stopped" | "failed", settle: () => Promise<void>): Promise<void>;
  /** The chat whose seat it is; none for a root session's of no chat. What its log lines name. */
  chat?: string;
  /** Pi's telemetry it opens Pi with, made once its store is open (`SeatTelemetry`); none, or none made: Pi's own no-op. */
  telemetry?(): Promise<SeatTelemetry | undefined>;
  /** The pi-ai models of the user whose root session it is (the model layer's `models`), which its conversations' models are found in. None: only as each agent's own loop holds its model. */
  models?(): Models;
  /**
   * Told of a model's call whose tool gave data that does not fit the tool's `dataSchema` (or gave
   * none where it gives some): the value is dropped, and what the model reads stands as it is. Pi's
   * own report of it is not passed on (`report`): this is it.
   */
  misfit?(tool: string, misfit: DataMisfit): void;
  /** The harness's picture processor for fitting (`Images.fitting`), which fits the pictures of every call's answer to what its agent's model takes, through Pi's `fit-images`. None: pictures go as their tools gave them. */
  pictures?: ImageProcessor;
  /** Notified when an agent's loop is bound to a Pi conversation on this seat (`run`, `scope`, `agent`, `conversation`). */
  onAgentConversation?: (info: { run: string; scope: RunScope; agent: AgentRef; conversation: ConversationId }) => void;
}

/** A seat over the root session's database, which the host's `DurablePort` places: kept. */
export interface SqliteSeatOptions extends SeatRunOptions {
  /** The root session's database, as the host's `DurablePort` answers its path. */
  file: string;
  /** The page size a database made now is given (`durable.pageBytes`); none: SQLite's own. One that is there keeps its own. */
  pageBytes?: number;
  /** SQLite's `synchronous` (`durable.synchronous`); none: `normal`. */
  synchronous?: "normal" | "full";
  /** How long a statement waits on a lock (`durable.busyTimeoutMs`); none: no limit. */
  busyTimeoutMs?: number;
  /** The WAL's pages before SQLite folds it into the file (`durable.checkpointPages`); none: only at close. */
  checkpointPages?: number;
  /** Opened to read alone: nothing is made, written, taken up or stopped. */
  readOnly?: boolean;
  /** Require an existing current schema before a read-only inspection. */
  inspect?: true;
  /** A copy of the harness's own, which nothing keeps (a carry's): moved to pi durable's schema with no copy of it kept beside it first, and read as it lies: its open ends no run and starts none. */
  ownCopy?: true;
}

/** A seat in memory: pi durable's memory storage, which keeps nothing past the seat's close. */
export interface MemorySeatOptions extends SeatRunOptions {
  memory: true;
}

/** What a seat is opened with: its store, and the user's settings for pi durable's own pacing and limits. */
export type SeatOptions = SqliteSeatOptions | MemorySeatOptions;

/** The provider an earlier build's conversations name, the seat's own then: a run of one left under way at the open is ended, since nothing of this build answers for it. */
const EARLIER = "rph";

/** The key of a run apart from any call, for the root session `session` (an id with no ":"): `agent:<session>:<agent>`. */
export function sideKey(session: string, agent: string): string {
  return `agent:${session}:${agent}`;
}

/** The extension of RPH's own on every seat: its tools, tasks and hooks. */
const RPH = "rph";

/** The key of the one call a carrier's call (`tool_use`) nests under itself: its found tool, as itself. Pi names the nested call `<the carrier's call id>/found`. */
const FOUND = "found";

/** The user's word on a call's question (`ApprovalsApi.answer`), delivered to the call's task under the key it waits on. */
export const APPROVAL = defineSignal({ name: "rph.approval", version: 1, schema: obj({ go: bool(), reason: opt(str()) }) });

/**
 * Every tool a conversation of the seat has offered (an agent's own, and one found and called through
 * a carrier, `AgentWork.found`), by name, as each was last declared there, keyed by the
 * conversation's id: a seat opened again offers those of every conversation from its start, so a
 * call that a close or a restart left (a question waiting on the user's word) resolves when the open
 * takes it up, before any agent's loop is made again; and a forget of a session takes those of its
 * conversations with them.
 */
export const TOOLS = defineDocFamily<{ tools: { [name: string]: JsonObject } }, null>({
  kind: "rph.tools",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ tools: {} }),
  checkpointWhen: () => true,
});

/**
 * The loop's count of the same call in a row (`limits.repeats`) for a job's run, a document of the
 * job's task, which Pi lets go with the task as the job ends: each agent's row as its last counted
 * answer left it (that answer, by its first call, with each of its calls' counts), and every write of
 * the run, by its agent and call. Kept by what it counts, before the engine records that thing as
 * done (`RepeatsKept`). Only a job's run is taken up after a restart; any other run's count is its
 * process's alone.
 */
const REPEATS = defineDoc<{ wrote: string[]; rows: { [agent: string]: JsonObject } }>({
  kind: "rph.job-repeats",
  version: 1,
  scope: "task",
  initial: () => ({ wrote: [], rows: {} }),
  checkpointWhen: () => true,
});

/**
 * An agent's `todo` list, a document of its conversation: the work it was written for (`workOf`: a
 * turn, whatever run of it, or a job's or a talk's run) and its items. Rewindable, so a fork of the
 * conversation starts with it as it stood at the fork; a handoff and a compaction change no document.
 * A list of other work reads as none.
 */
const TODO = defineDoc<{ work: string | null; items: { text: string; done: boolean }[] }>({
  kind: "rph.todo",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ work: null, items: [] }),
  checkpointWhen: () => true,
});

/** What `workflow` keeps of an agent's work, a document of its conversation as `TODO` is: the work, the workflow chosen, those given whole, and the skills their phases gave. */
const WORKFLOW = defineDoc<{ work: string | null; chosen: string | null; loaded: string[]; skills: string[] }>({
  kind: "rph.workflow",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ work: null, chosen: null, loaded: [], skills: [] }),
  checkpointWhen: () => true,
});

/** What each opening `PromptSection` key in a conversation stands for (`file_changed`, `file_off`, `skills_changed`, `workflows_changed`), so historical section updates remain worded across restarts and forks even after a section is switched off. */
const SECTION_KEYS = defineDoc<{ keys: { [key: string]: OpeningKey } }>({
  kind: "rph.section-keys",
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ keys: {} }),
  checkpointWhen: () => true,
});

/** The work a kept document is for (`Kept`): the turn, whatever run of it, or else the run. */
function workOf(at: KeptAt): string {
  return at.scope.turn !== undefined ? `turn ${at.scope.turn}` : `run ${at.run}`;
}

/** Each RPH key's conversation (a session's, an agent's), so a key finds its conversation again after a reopen. */
export const KEYS = defineDocFamily<{ id: number }, number>({
  kind: "rph.key",
  version: 1,
  scope: "session",
  family: true,
  initial: (id) => ({ id }),
  checkpointWhen: () => true,
});

/** What a run of the seat is, for what a host is shown of it while it waits: given by the work that runs it (`loop`'s `about`), and kept in the database. */
export interface RunAbout {
  run: string;
  what: "turn" | "job" | "talk" | "stretch";
  scope: RunScope;
  agent: AgentRef;
  /** Harness clock when the run began on this conversation. */
  started?: number;
  /** Estimated tokens of the agent's opening block + declared tools, if known. */
  openingTokens?: number;
  /** What the agent's calls are for (`agent_started.operation`). */
  operation?: AgentOperation;
  /** The connection its calls start on. */
  connection?: string;
  /** What the piece or job is for (`for`), e.g. `"owed"`, `"offscreen"`, `"tidy"`. */
  purpose?: string;
  /** True when this run is work owed (`JobsApi.owe` / `say { for: "owed" }`). */
  owed?: true;
}

/** What a dead run spent on one conversation, read from Pi's entries and active task state (`spent.ts`). */
export interface DeadRun {
  /** Published and durable prefix before recovered calls are emitted. */
  afterSeq?: number;
  run: string;
  what?: RunAbout["what"];
  scope: RunScope;
  agent: AgentRef;
  calls: RunCall[];
  answers: ReadCall[];
  /** Present when a restart interrupted a request attempt (`call_failed` of kind `restarted`). */
  cut?: {
    call: number;
    at: CallBreakPoint;
    takenUp: boolean;
  };
  /** Estimated elapsed wall ms from `started` to settlement (`SpentEntry.ms`). */
  ms?: number;
}

/** A run of the seat at work or waiting: what it is, its conversation, since when it is so, and what it waits on, where it waits. */
export interface RunEntry extends RunAbout {
  conversation: number;
  since: number;
  wait?: WaitOn;
}

/** Each conversation's run, as the work that ran it last said what it is: what a run a restart left is shown as. */
const ABOUT = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.about",
  version: 1,
  scope: "session",
  family: true,
  initial: (about) => ({ ...about }),
  checkpointWhen: () => true,
});

/** The conversations made for one run apart from any call (`side`): a restart ends their run, as nothing takes it up. */
const SIDES = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.side",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ side: true }),
  checkpointWhen: () => true,
});

/** Run identity and timing kept for conversations without `ABOUT` (sub-agents, sides, judges, compactions). */
const RUN_META = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.run-meta",
  version: 1,
  scope: "session",
  family: true,
  initial: (meta) => ({ ...meta }),
  checkpointWhen: () => true,
});

/** Runs and cut request attempts already made up on a conversation (`Seat`), so double crashes never double-count. */
const MADE_UP = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.made-up",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ runs: [], cuts: [] }),
  checkpointWhen: () => true,
});

/** How many opens in a row found a conversation's run cut off by RPH stopping (`SeatOptions.cutOff`), of which run: begun again once it takes an answer. */
const CUTS = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.cuts",
  version: 1,
  scope: "session",
  family: true,
  initial: (cuts) => ({ ...cuts }),
  checkpointWhen: () => true,
});

/** Raised to a run's gate when a run of this process takes it up (`Seat.run`): until then it makes no request. */
const TAKEN_UP = defineSignal({ name: "rph.taken-up", version: 1, schema: obj({}) });

/** Raised to a run's gate when the owner lets go of what held it (his pause, every job held, a job's ask): it asks again. */
const HOLD = defineSignal({ name: "rph.hold", version: 1, schema: obj({}) });

/** Raised to a helper's gate when its place among the agents at once (`limits.turn.agentsAtOnce` / `limits.chat.agentsAtOnce`) is granted. */
const PLACE = defineSignal({ name: "rph.place", version: 1, schema: obj({}) });

// Immutable entry ids, scoped like the history they index. Forks see only
// the prefix through their own cutoff and never inherit a parent's later map.
const WINDOW_TEXTS = defineDoc<{ through: number; locations: Record<string, number> }>({
  kind: "rph.window-locations", version: 1, scope: "conversation",
  history: "latest", fork: "initial", checkpointWhen: () => true,
  initial: () => ({ through: 0, locations: {} }),
});

/** Started sub-agent members of a caller's conversation, by handle, so a restart keeps handles reachable for `agent_message` and `agent_drop`. */
const MEMBERS = defineDoc<{ members: Record<string, JsonObject> }>({
  kind: "rph.members",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ members: {} }),
  checkpointWhen: () => true,
});

/** Ends a round's run (the runner's `finishTurn` said "end": a question, a limit), as pi durable ends a run that a hook's task asks to. */
const END = defineTask<null, { phase: "end" }, AfterToolsDecision>({
  name: "rph.end",
  version: 1,
  initial: () => ({ phase: "end" }),
  phases: {
    end: async (_task, runtime, context) => {
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { terminate: true } } }), context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context);
  },
});

/** The tool call being run, for what a call starts beneath itself (a sub-agent, an instance, a fork), and the call's own context. */
interface Call {
  /** Only the current Pi tool execution shares this promise, never a later attempt. */
  fork?: Promise<{ at: EntryId; work: Message[] } | undefined>;
  seat: Seat;
  api: ToolExecutionApi;
  loop: SeatWork;
  context: Context;
  active: boolean;
}

/**
 * The tool call being run, of whichever seat, one store for the process: where one seat's run works
 * inside another's call (a standing session's stretch a turn's `say` woke), the innermost call is the
 * one being run, and each seat answers for its own call alone.
 */
const CALLS = new AsyncLocalStorage<Call | undefined>();

/** Runs `work` detached from any active tool-call AsyncLocalStorage context so background work never commits through a finished tool invocation. */
export function outsideCall<T>(work: () => T): T {
  return CALLS.run(undefined, work);
}

function isMessage(message: Message): message is Message {
  if (!("role" in message)) return false;
  const role: unknown = message.role;
  return role === "user" || role === "assistant" || role === "toolResult" || role === "system";
}

/**
 * How a loop's work begins (`Seat.loop`), which its first run writes before its own messages
 * (`Seat.#begin`): a fresh agent's, which starts a new context of its conversation; one from work
 * the conversation holds already (`view`); the work it holds as a reopen finds it (`on`); or an
 * earlier build's work, from its records, carried once (`carry`, every entry the conversation sees).
 */
type Begin = ({ from: "fresh" } | { from: "view" } | { from: "on" } | { from: "carry"; entries: EntryRecord[] } | { from: "carry-view"; work: Message[] }) & { resumedTalk?: (previousRun: string) => void; claimTalk?: (tx: Tx) => Promise<void> };

/** What a root session's database is opened with: its file and the user's settings for SQLite (`SqliteSeatOptions`). */
export type SeatStoreOptions = Pick<SqliteSeatOptions, "file" | "pageBytes" | "synchronous" | "busyTimeoutMs" | "checkpointPages" | "readOnly" | "ownCopy" | "inspect">;

/**
 * The one place a seat's database is opened: the file through Pi's SQLite adapter, prepared as the
 * harness's settings ask (`sqlite.ts`), and pi durable's storage over it (`SqliteStorage`), as
 * `Seat.open` takes them. An earlier build's database is first kept beside itself as it stood
 * (`schema.ts`), and one pi durable refuses to move on is refused with its cause whole
 * (`SeatMigrationRefused`). The kit opens the databases it holds to Pi's storage suite here too, so
 * that what a seat opens on is what the suite is run on. The caller closes `db`.
 */
export async function openSeatStore(options: SeatStoreOptions): Promise<{ db: NodeSqliteDatabase; storage: Storage }> {
  const readOnly = options.readOnly === true;
  if (options.inspect && !readOnly) throw new Error("unavailable");
  const opened = openSeatDatabase(options.file, {
    synchronous: options.synchronous ?? "normal",
    ...(options.pageBytes !== undefined ? { pageBytes: options.pageBytes } : {}),
    ...(options.busyTimeoutMs !== undefined ? { busyTimeoutMs: options.busyTimeoutMs } : {}),
    ...(options.checkpointPages !== undefined ? { checkpointPages: options.checkpointPages } : {}),
    ...(readOnly ? { readOnly: true } : {}),
  });
  let behind: number | undefined;
  try {
    if (options.inspect) {
      // Pi checks its schema on open. An inspection must never initialize
      // missing metadata, run a migration or trigger a user write.
      if (await schemaVersion(opened) !== CURRENT_SQLITE_SCHEMA_VERSION ||
          !await opened.get("SELECT 1 FROM pragma_table_info('durable_schema') WHERE name = 'singleton' AND type = 'INTEGER' AND pk = 1") ||
          await opened.get("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'durable_schema' COLLATE NOCASE LIMIT 1"))
        throw new Error("unavailable");
    } else if (options.ownCopy === true) {
      const version = await schemaVersion(opened);
      behind = version !== undefined && version < CURRENT_SQLITE_SCHEMA_VERSION ? version : undefined;
    } else behind = await keepBeforeMigration(opened, options.file, readOnly);
  } catch (error) {
    await opened.close();
    throw error;
  }
  // pi durable closes the database where its open fails; one it would have moved on and did not is refused by pi durable, its cause whole.
  const storage = await SqliteStorage.open(opened).catch((cause: unknown) => {
    throw behind !== undefined ? new SeatMigrationRefused(options.file, behind, CURRENT_SQLITE_SCHEMA_VERSION, cause) : cause;
  });
  // A reader changes nothing past the storage's own check of its schema.
  if (readOnly) {
    try { await opened.exec("PRAGMA query_only = 1"); }
    catch (error) { await storage.close(BACKGROUND_CONTEXT); throw error; }
  }
  return { db: opened, storage };
}

export class Seat {
  #activity?: SeatActivity;
  #recovery?: Recovery;
  #authority(key: RecoveryKey): ReturnType<Recovery["check"]> {
    if (this.#readOnly || this.#closing || this.own.abortSignal?.aborted) return "unknown";
    if (!this.#recovery) return "owned";
    try { return this.#recovery.check(key) ?? "unknown"; }
    catch { return "unknown"; }
  }
  #reportRecovery(key: RecoveryKey, result: RecoveryResult) {
    if (result === "unknown") this.activity?.uncertain();
    this.#recovery?.report(key, result);
  }
  get activity() { return this.#activity; }
  #readOnly = false;
  get readOnly(): boolean { return this.#readOnly; }
  readonly #session: Session;
  readonly #harness?: Harness;
  readonly reader: Pick<Session, "snapshot">;
  get harness(): Harness {
    if (!this.#harness) throw new Error("unavailable");
    return this.#harness;
  }
  readonly #registry: Registry;
  readonly #loops = new Map<ConversationId, SeatWork>();
  readonly #requests = new WeakMap<SeatWork, RequestGate>();
  readonly #cuts = new WeakMap<SeatWork, RequestCut>();
  readonly #ready = new WeakMap<SeatWork, Promise<void>>();
  /** How each loop's work begins, until its first run has written it. */
  readonly #begins = new WeakMap<SeatWork, Begin>();
  /** Earlier-build carry deferred to the first `beforeTurn` gate when an `rph.said` submission started the generation ahead of `Seat.run`. */
  readonly #carryAtGate = new WeakMap<SeatWork, Extract<Begin, { from: "carry" | "carry-view" }>>();
  /** What a run taken up was started with, which its gate writes as the work's own inputs. */
  readonly #written = new WeakSet<Message>();
  readonly #locating = new Map<ConversationId, Promise<void>>();
  /** Each tool by its name, registered in `rph` as it is declared to every agent of the run (`LoopTool.general`). */
  readonly #tools = new Map<string, ToolRegistration>();
  /** The questions this process told its host, at their first pass here: a wake tells none again. */
  readonly #told = new Set<string>();
  /** The questions this process told its host were taken down. */
  readonly #takenDown = new Set<string>();
  /** Each job's task, by the job's id, as `repeats` found it. */
  readonly #jobTasks = new Map<string, Promise<TaskId | undefined>>();
  /** Each tool's declaration as this process kept it in `TOOLS`, by its conversation and its name. */
  readonly #offered = new Map<string, string>();
  /** The found tools each loop's conversation has enabled beyond its agent's own (`found`), in the order they were found: a loop made later on the conversation begins from its agent's own again (`#prepare`). */
  readonly #enabled = new WeakMap<SeatWork, string[]>();
  /** A loop not yet made for a conversation that a call of it waits for (a call a restart left to run again), by the conversation. */
  readonly #made = new Map<ConversationId, PromiseWithResolvers<SeatWork>>();
  /** The extensions of wraps installed, by name (`rph.as.<digest>`): one for each set of tools as agents hold them. */
  readonly #wraps = new Set<string>();
  /** Each loop's wraps extension (`#prepare`), kept so reconfiguring prompt sections preserves it. */
  readonly #wrapExt = new WeakMap<SeatWork, Extension>();
  /** The extensions of opening prompt sections installed, by name (`rph.sections.<digest>`). */
  readonly #sections = new Set<string>();
  /** The name of the prompt-sections extension last configured on each loop's conversation. */
  readonly #sectionExt = new WeakMap<SeatWork, string>();
  /** Tasks of RPH's own the seat runs beside its agents' work (a job, a kept agent's anchor), by their names. */
  readonly #tasks = new Map<string, AnyTask>();
  #said = SAID_REPORTER;
  #reverse?: ReverseGuard;
  #peers?: SeatRunOptions["peers"];
  /** Each conversation's messages given while its agent worked, as their storing goes: one after another, in the order given. */
  readonly #queued = new Map<ConversationId, Promise<void | { error: unknown }>>();
  readonly #report: (report: Report) => void;
  /**
   * Its own context, cancelled once it has closed: pi durable's invocations run under it, as its
   * own application opens its harness, and so does what must be done whoever stopped waiting for it
   * (a record of an agent's work, a message given to it, a stop, a run's own steps). A caller's wait
   * is bounded by the caller's own context, which every method that waits for a caller takes: a
   * cancelled context ends that wait, never the work (pi durable's own rule).
   */
  readonly own: Context;
  readonly #cancel: () => void;
  /** The database's own connection, which a copy of it is made through; none for a seat in memory. */
  readonly #db: NodeSqliteDatabase | undefined;
  /** Whether what it holds is kept past its close: a seat over a database is; one in memory is not. */
  readonly kept: boolean;
  /** A name for this open of the database, which every gate a run parks on in it carries, so a park of an earlier process is never mistaken for one of this. */
  readonly #openId = crypto.randomUUID();
  /** The conversations a run of this process works on now (`run`), by how many: a run of any other parks before its next request. */
  readonly #taken = new Map<ConversationId, number>();
  /** The specific run (`pi.live.run.inputs[0]`) claimed by the active `run` on each conversation: a newer run started at a `final` boundary has a different first input id and parks until claimed. */
  readonly #takenRun = new Map<ConversationId, SubmissionId>();
  /** Conversations currently submitting a `continue` run in `Seat.run()`, before `markSaidSeen` + `take()`: `beforeTurn` parks silently without announcing them as unclaimed. */
  readonly #claiming = new Set<ConversationId>();
  /** Surviving runs (`pi.live.run.inputs[0]`) found at `#recover()`: they stay parked until explicitly taken up, never triggering `#unclaimedListeners`. */
  readonly #fromRestart = new Set<SubmissionId>();
  /** Untouched standing openings whose reset this writer could not authorize. */
  readonly #deferredOpenings = new Set<ConversationId>();
  /** Newly created unclaimed runs already announced to `#unclaimedListeners`. */
  readonly #notifiedUnclaimed = new Set<SubmissionId>();
  /** Listeners notified when a newly created run (not from a restart) parks unclaimed at `beforeTurn`. */
  readonly #unclaimedListeners = new Set<(conversation: ConversationId, runKey: SubmissionId) => void>();
  readonly #claimant = new Map<ConversationId, SeatWork>();
  readonly #arms = new Map<ConversationId, {
    task: TaskId; claimed: SubmissionId; gate: string; signal: typeof TAKEN_UP | typeof HOLD; rearm: Rearm;
  }>();
  /** Each park in this open has its own signal key. */
  #holds = 0;
  /** The runs of the seat at work or waiting, of the work that said what each is (`loop`'s `about`), by their conversations. */
  readonly #entries = new Map<ConversationId, RunEntry>();
  /** Model keys (`provider/modelId`) of surviving conversations whose generation was cleanly closed mid-request (`phase: "request"`), so Pi routes them through `unclaimed` to park at `beforeTurn` even if the model is not yet in the catalog. */
  readonly #waitingModels = new Set<string>();
  /** The conversations whose run parked at its gate in this open and was not taken up since; and who waits for a park. */
  readonly #parks = new Set<ConversationId>();
  readonly #parked = new Map<ConversationId, PromiseWithResolvers<void>>();
  /** First request publication belongs to this loop, never its conversation's next occupant. */
  readonly #talkStarts = new WeakMap<SeatWork, (tx: Tx) => Promise<void>>();
  /** What each loop's run is, as the work that made it says once it begins. */
  readonly #abouts = new WeakMap<SeatWork, () => RunAbout | undefined>();
  /** Settles once the open has ended what nothing can take up. */
  #recovered: Promise<void> = Promise.resolve();
  readonly #runs: ((entries: RunEntry[]) => Promise<boolean>) | undefined;
  /** The store refused the list's last write: it is written again at the next round of any run. */
  #listUnkept = false;
  /** How many lists were told: only the latest one's answer says whether the list is kept. */
  #listed = 0;
  /** How many times in a row RPH stopping may cut a run off before the open ends it (`durable.restartLimit`). */
  #restartLimit = Number.POSITIVE_INFINITY;
  #contextBytes: number = DEFAULT_SETTINGS.durable.contextBytes;
  #contextReads: number = DEFAULT_SETTINGS.durable.contextReads;
  #reading = 0;
  #decoding = 0;
  readonly #readers = new Set<() => void>();
  // Charge Pi's storage reads for both opening a fork and preparing
  // later requests. Release before any hook can start a child.
  async #readPage<T>(bytes: number, context: Context, read: () => Promise<T>) {
    const signal = context.abortSignal;
    while (this.#reading && (this.#reading >= this.#contextReads || this.#decoding + bytes > this.#contextBytes)) {
      signal?.throwIfAborted();
      await new Promise<void>(resolve => {
        const wake = () => {
          this.#readers.delete(wake);
          signal?.removeEventListener("abort", wake);
          resolve();
        };
        this.#readers.add(wake);
        signal?.addEventListener("abort", wake, { once: true });
      });
    }
    signal?.throwIfAborted();
    this.#reading++;
    this.#decoding += bytes;
    try {
      if (this.#readers.size || bytes >= this.#contextBytes / this.#contextReads)
        await new Promise<void>(resolve => setImmediate(resolve));
      signal?.throwIfAborted();
      return await read();
    }
    finally {
      this.#reading--;
      this.#decoding -= bytes;
      for (const wake of this.#readers) wake();
    }
  }
  /** The conversations whose run the open ended because the owner stopped it while a close left it: their questions are taken down as stopped. */
  readonly #stoppedAtOpen = new Set<ConversationId>();
  /** Conversations whose earlier-build generation was ended at open so their job/session resumes from its record on the real model. */
  readonly #endedEarlier = new Set<ConversationId>();
  /** The stops under way, by their conversations: a second stop of one waits for the first. */
  readonly #stopping = new Map<ConversationId, Promise<void>>();
  /** The conversations whose run an open found cut off and counted, until it takes an answer. */
  readonly #cut = new Set<ConversationId>();
  /** The chat whose seat it is; none for a root session's of no chat. */
  readonly chat: string | undefined;
  /** Pi's telemetry it opened Pi with; none: Pi's own no-op. */
  readonly telemetry: SeatTelemetry | undefined;
  #unkept: SeatOptions["unkept"];
  #misfit: SeatOptions["misfit"];
  /** The schema of each tool's data, by its name, as it is declared (`LoopHeldTool.dataSchema`). */
  readonly #dataSchemas = new Map<string, JsonObject>();
  /** The tasks of the model's calls whose data was dropped as not fitting, until Pi's report of each is heard and kept from the host (`misfit` told it). */
  readonly #dropped = new Set<TaskId>();
  /** The root session it holds (`SeatOptions.owner`). */
  #owner: SeatOptions["owner"];
  #work?: SeatOptions["work"];

  readonly #placements = new WeakMap<SeatWork, import("../work/team").Placement>();
  get workTeams() { return this.#work?.teams; }

  workWriter(owner: object, store: string, user: string, root: string): boolean {
    return this.#work?.owner === owner && this.#work.store === store && this.#work.user === user &&
      (this.chat !== undefined || this.#work.root === root) && !this.closing;
  }
  /** The user owning this root session (`SeatOptions.user`). */
  #user: string | undefined;
  /** Tells the host a question it kept was taken down (`SeatOptions.settled`). */
  #settled: SeatOptions["settled"];
  /** Host clock for timing dead runs when present. */
  #clock: LoopClock | undefined;
  /** Default token sizing on this seat for estimating cut requests (`charsPerToken`, `pictureTokens`). */
  #tokens: { charsPerToken: number; pictureTokens: number } = { charsPerToken: 4, pictureTokens: 1600 };
  /** Listener told whenever a dead run (or a dead job run ended rather than resumed) is made up (`SeatRunOptions.dead`). */
  #dead: SeatOptions["dead"];
  #talkAborted: SeatOptions["talkAborted"];
  /** Dead non-takeable runs of live `rph.job` tasks aborted at `#recover`, buffered by job id until the job resumes or ends. */
  readonly #jobDead = new Map<string, DeadRun[]>();
  /** Dead runs already settled on this seat instance. */
  readonly #settledRuns = new Set<string>();
  /** Dead turn runs settled on this seat awaiting persistence into their turn's `SpentEntry`. */
  readonly #turnDead: DeadRun[] = [];
  readonly #storage: Storage;
  async pendingRecovery(request: import("./inventory").Inspection) {
    const { inspectPending } = await import("./inventory");
    if (this.closing || this.#readOnly) throw new Error("unavailable");
    return inspectPending(this.#storage, request);
  }
  readonly standingReader: StandingReader;
  readonly standingMetadata: ReturnType<typeof standingMetadata>;
  #closing = false;
  /** Completed tool-round results whose `afterTools` hook ran before a `SeatWork` started in this process (e.g. a non-idempotent tool cut off at open). */
  readonly #missedAfterTools = new Map<ConversationId, EntryRecord[]>();
  #onAgentConversation: SeatRunOptions["onAgentConversation"];

  private constructor(engine: Harness | { inspection: Session }, storage: Storage, registry: Registry, report: (report: Report) => void, db: NodeSqliteDatabase | undefined, own: { context: Context; cancel: () => void }, runs: ((entries: RunEntry[]) => Promise<boolean>) | undefined, chat: string | undefined, telemetry: SeatTelemetry | undefined) {
    if ("inspection" in engine) this.#session = engine.inspection;
    else this.#session = this.#harness = engine;
    this.reader = this.#harness ?? { snapshot: this.#session.snapshot.bind(this.#session) };
    this.#storage = storage;
    this.standingReader = standingReader(storage);
    this.standingMetadata = standingMetadata(db);
    this.telemetry = telemetry;
    this.#registry = registry;
    this.#report = report;
    this.#db = db;
    this.kept = db !== undefined;
    this.chat = chat;
    this.own = own.context;
    this.#cancel = own.cancel;
    this.#runs = runs;
  }

  /**
   * Opens the root session's store. A database is made where there is none, held alone while it is
   * open (`SeatHeld` where another process has it). One an earlier build wrote, below pi durable's
   * schema, is first kept beside itself as it stood (`schema.ts`; `SeatCopyFailed` where it
   * cannot be, `SeatBehind` for a reader). A seat in memory begins empty. Before anything runs, every
   * run a restart cut off that nothing can take up is ended (`SeatOptions.ended`); every other parks
   * before its next request until a run of this process takes it up (`run`).
   */
  static async open(options: SeatOptions): Promise<Seat> {
    try { return await Seat.#open(options); }
    finally { options.activity?.ready(); }
  }

  static async #open(options: SeatOptions): Promise<Seat> {
    let storage: Storage;
    let db: NodeSqliteDatabase | undefined;
    const readOnly = "file" in options && options.readOnly === true;
    if ("file" in options) ({ db, storage } = await openSeatStore(options));
    else storage = new MemoryStorage();
    if (readOnly && "inspect" in options && options.inspect) {
      // Even a read-only Harness scans all live tasks on open. Inspection
      // needs only Pi Session snapshots on the query_only connection.
      const reader = new Seat({ inspection: createSession(storage) }, storage, createRegistry(), options.report, db,
        withCancel(BACKGROUND_CONTEXT), undefined, options.chat, undefined);
      reader.#readOnly = true;
      return reader;
    }
    if (!readOnly) options.activity?.observeStorage(storage);
    const telemetry = await options.telemetry?.();
    const own = withCancel(BACKGROUND_CONTEXT);
    const registry = createRegistry();
    // Pi's own fitting of an answer's pictures comes first, so that RPH's steps after a call see them fitted.
    const fitting = options.pictures === undefined ? undefined : createFitImagesExtension(options.pictures);
    if (fitting !== undefined) registry.install(fitting);
    const holder: {
      dropped?: (task: TaskId) => boolean;
      loops?: () => Iterable<SeatWork>;
      waiting?: (provider: string, id: string) => boolean;
      stream?: (model: Model<Api>, options: Pick<SimpleStreamOptions, "sessionId" | "signal" | "telemetry" | "deferred"> | undefined) => AssistantMessageEventStream;
      fetchDeferred?: (models: Models, model: Model<Api>, handle: DeferredHandle, options: DeferredFetchOptions | undefined) => AssistantMessageEventStream;
      cancelDeferred?: (models: Models, model: Model<Api>, handle: DeferredHandle, options: DeferredCancelOptions | undefined) => Promise<void>;
    } = {};
    const models = seatModels(
      options.models,
      () => holder.loops?.() ?? [],
      (model, streamOptions) => holder.stream?.(model, streamOptions) ?? unclaimed(model),
      (inner, model, handle, fetchOptions) => holder.fetchDeferred?.(inner, model, handle, fetchOptions) ?? unclaimed(model),
      (inner, model, handle, cancelOptions) => holder.cancelDeferred?.(inner, model, handle, cancelOptions) ?? Promise.resolve(),
      (provider, id) => holder.waiting?.(provider, id) === true,
    );
    const harness = await Harness.open(
      storage,
      {
        models,
        registry,
        identity: { attribution: null },
        // Read at each use, so that a try is made under the user's terms as they stand.
        settings: () => ({
          // Pi's retries, their numbers the user's (`calls.*`): every failed try of a run of this process is decided by its runner (`onFailedAttempt`), so these say what a try is made under where no hook answers.
          retry: retryPolicy(options.retry?.()),
          // Pi Durable compaction (`4.86`): per-conversation `AgentDoc.compaction` enables it with `keepRecentShare` overrides for compacted runs and sets `{ enabled: false }` on uncompacted runs (`Q9`).
          compaction: compactionPolicyOf(options.compaction?.()),
          restartLimit: options.restartLimit,
          contextRetentionMs: options.contextRetentionMs ?? DEFAULT_SETTINGS.durable.contextRetentionMs,
          progress: { partialIntervalMs: options.progressMs, outputIntervalMs: options.progressMs, persistWithinMs: options.persistWithinMs },
          steeringMode: "all",
          followUpMode: "all",
          afterFailedRun: "keep",
          // A conversation selects `rph` and, by its own configuration, its agent's wraps alone: never another agent's. The extension is found by its name as it is installed.
          extensions: [...(fitting !== undefined ? [defineExtension({ name: fitting.name })] : []), defineExtension({ name: RPH })],
        }),
        // Pi's report of a tool whose data it dropped from a model's call is the seat's `misfit`, told already.
        onReport: (report) => {
          if (report.kind === "extension_error" && report.task !== undefined && holder.dropped?.(report.task.id) === true) return;
          options.report(report);
        },
        ...(readOnly ? { readOnly: true } : {}),
        ...(telemetry !== undefined ? { telemetry: telemetry.context } : {}),
        // The host's clock is Pi's: its sleeping tasks keep their deadlines on it and are woken by its timers, so a wait before a try runs on the clock every other wait of the harness runs on. No `onWake`: a host of the harness is a process, which Pi's own timer on that clock wakes.
        ...(options.clock !== undefined ? { now: () => options.clock?.now() ?? Date.now(), setTimer: timerOn(options.clock) } : {}),
      },
      own.context,
    ).catch(async (error: unknown) => {
      await telemetry?.close?.();
      throw error;
    });
    const seat = new Seat(harness, storage, registry, options.report, db, own, options.runs, options.chat, telemetry);
    seat.#readOnly = readOnly;
    if (!readOnly) {
      seat.#activity = options.activity;
      seat.#recovery = options.recovery;
    }
    seat.#restartLimit = options.restartLimit;
    seat.#contextBytes = options.contextBytes ?? DEFAULT_SETTINGS.durable.contextBytes;
    seat.#contextReads = options.contextReads ?? DEFAULT_SETTINGS.durable.contextReads;
    if (db && !readOnly && storage instanceof SqliteStorage) {
      const source = db;
      const sqlite = storage;
      sqlite.scanEntries = async (query, limit, cursor, context) => {
        // Estimate from bounded record lengths including non-model entries.
        // Unknown inherited offsets run alone. Never parse Pi's cursor.
        const sample = cursor ? undefined : await source.get<{ bytes: number | null }>(
          "SELECT CASE WHEN json_extract(record, '$.parent') IS NULL THEN (SELECT sum(n) FROM " +
          "(SELECT octet_length(record) AS n FROM entries WHERE conversation_id=? AND id BETWEEN ? AND ? ORDER BY id " +
          (query.order === "ascending" ? "ASC" : "DESC") + " LIMIT ?)) END AS bytes FROM conversations WHERE id=?",
          query.conversationId, query.minEntryId ?? 0, query.maxEntryId ?? Number.MAX_SAFE_INTEGER,
          Math.min(limit + 1, Number.MAX_SAFE_INTEGER), query.conversationId);
        const bytes = sample?.bytes ? 4 * sample.bytes : seat.#contextBytes;
        return seat.#readPage(bytes, context, () => SqliteStorage.prototype.scanEntries.call(sqlite, query, limit, cursor, context));
      };
    }
    seat.#misfit = options.misfit;
    holder.dropped = (task) => seat.#dropped.delete(task);
    seat.#unkept = options.unkept;
    seat.#owner = options.owner;
    seat.#user = options.user;
    seat.#settled = options.settled;
    seat.#clock = options.clock;
    if (options.tokens !== undefined) seat.#tokens = options.tokens;
    seat.#dead = options.dead;
    seat.#talkAborted = options.talkAborted;
    seat.#onAgentConversation = options.onAgentConversation;
    holder.loops = () => seat.#loops.values();
    holder.waiting = (provider, id) => seat.#waitingModels.has(`${provider}/${id}`);
    holder.stream = (model, streamOptions) => seat.#stream(model, streamOptions);
    holder.fetchDeferred = (inner, model, handle, fetchOptions) => seat.#fetchDeferred(inner, model, handle, fetchOptions);
    holder.cancelDeferred = (inner, model, handle, cancelOptions) => seat.#cancelDeferred(inner, model, handle, cancelOptions);
    if (!readOnly && options.beforeResume) {
      try {
        await options.beforeResume(seat);
      } catch (error) {
        await seat.close();
        throw error;
      }
    }
    // The tools the seat's conversations offered before, those their calls still live call, are offered from the start, as they were.
    const offered = await liveOffered(harness, await seat.keysOf(TOOLS.definition.kind), readOnly, own.context);
    for (const [name, kept] of Object.entries(offered)) seat.#tools.set(name, seat.#tool(heldFrom(name, kept)));
    if (!readOnly && !("ownCopy" in options && options.ownCopy)) {
      if (options.late) seat.#said = saidReporter(options.late);
      seat.#reverse = options.reverse;
      seat.#peers = options.peers;
    }
    seat.#install();
    // A copy a carry reads is read as it lies: nothing in it is ended, taken up or run.
    if (!readOnly && !("ownCopy" in options && options.ownCopy === true)) {
      if (options.work) {
        seat.#work = options.work;
        seat.addTasks([options.work.task(seat)]);
      }
      seat.#recovered = seat.#recover(storage, options);
      await seat.#recovered;
      if (seat.#work) seat.harness.resume();
    }
    return seat;
  }

  /**
   * The runs a restart cut off, found at the open: each that nothing can take up (`SeatOptions.ended`)
   * is aborted, and waited for, so the next work on its conversation begins from a run that ended;
   * each other is left as pi durable keeps it, and listed as waiting to be taken up. The scheduler is
   * then started, so each cut call is answered, and each run left reaches its gate and parks there.
   */
  async #recover(storage: Storage, options: Pick<SeatOptions, "ended" | "cutOff" | "stopsAtOpen" | "stopped">): Promise<void> {
    const { ended, cutOff, stopsAtOpen, stopped } = options;
    const context = this.own;
    const inspection = await this.harness.inspect(context);
    this.activity?.observe(this.harness, inspection);
    const { tasks, submissions } = inspection;
    const generations = tasks.filter((task) => task.record.kind === "pi.generation");
    if (generations.length === 0 && !tasks.some(({ record }) => record.kind === HELPER)) {
      if (this.kept) await this.#changed();
      return;
    }
    const owners = new Map<ConversationId, TaskId>();
    const cuts = new Set<ConversationId>();
    const launchers = new Map<TaskId, TaskId[]>();
    const notify = new Map<ConversationId, TaskId[]>();
    for (const { record } of tasks) {
      if (record.restarts !== undefined) cuts.add(record.conversationId);
      if (record.kind !== "pi.tool") continue;
      for (const [name, memo] of Object.entries(record.memos ?? {})) {
        if (!name.startsWith("rph.async.") || !memo || typeof memo !== "object" || Array.isArray(memo) || typeof memo["reporter"] !== "number") continue;
        const id = memo["reporter"] as TaskId;
        const list = launchers.get(id) ?? [];
        list.push(record.id);
        launchers.set(id, list);
      }
    }
    for (const sub of submissions) {
      if (!sub.notify) continue;
      const list = notify.get(sub.conversationId) ?? [];
      list.push(sub.notify.taskId);
      notify.set(sub.conversationId, list);
    }
    for (const { record } of generations) {
      const owner = await this.harness.commit(async tx => (await tx.conversation(record.conversationId))?.owner, context);
      if (owner) owners.set(record.conversationId, owner.taskId);
    }
    const named = await this.#named(storage);
    const aborted: TaskId[] = [];
    const surviving = new Set<ConversationId>();
    const deferred: { generation: (typeof generations)[number]; owner: TaskId | undefined; kind: string | undefined }[] = [];
    const parkedJobRuns = new Set<string>();
    const preAborted: PreAbortCapture[] = [];
    // Re-read after every asynchronous classification. Opening owns the writer
    // exclusively and has yet to hand out a hold. Pi alone records the abort.
    const endGeneration = async (generation: (typeof generations)[number], skipCapture: boolean) => {
      const { id: task, conversationId: conversation } = generation.record;
      const key: RecoveryKey = { task, conversation, kind: "generation" };
      const snap = skipCapture ? undefined : await this.#captureState(conversation, generation.record);
      const same = await this.harness.commit(async tx => {
        const current = await tx.task(task);
        const run = (await tx.doc(LiveDoc, conversation)).run;
        if (!current || current.kind !== "pi.generation" || current.conversationId !== conversation ||
            current.state.status === "terminal" || current.state.status === "completing" ||
            run?.taskId !== task || current.state.status !== generation.record.state.status) return false;
        const input = run.inputs[0];
        if (input === undefined) return false;
        const submission = await tx.submission(input);
        return submission?.conversationId === conversation && submission.status === "placed";
      }, context);
      const permission = this.#authority(key);
      if (!same || permission !== "owned") {
        this.#reportRecovery(key, permission === "held" ? permission : "unknown");
        surviving.add(conversation);
        return false;
      }
      await this.harness.abortTask(task, context);
      if (snap) preAborted.push({ ...snap, task });
      aborted.push(task);
      return true;
    };
    const now = Date.now();
    // First pass: classify root/top-level conversations (turns, jobs, talks, standing stretches); defer potential helper/target conversations owned or awaited by parked tool tasks, `rph.said` reporters, or `rph.helper` async helper reporters.
    const parkedTools = new Map<TaskId, (typeof tasks)[number]>();
    const asyncHelpers = new Map<TaskId, (typeof tasks)[number]>();
    for (const task of tasks) {
      const status = task.record.state.status;
      if (status === "terminal" || status === "completing") continue;
      if (task.record.kind === SAID) {
        parkedTools.set(task.record.id, task);
        continue;
      }
      if (task.record.kind === HELPER) {
        asyncHelpers.set(task.record.id, task);
        parkedTools.set(task.record.id, task);
        continue;
      }
      if (task.record.kind !== "pi.tool") continue;
      const checkpoint = task.record.state.checkpoint as { phase?: unknown; replay?: unknown; checkpoint?: unknown } | undefined;
      if (checkpoint?.phase === "parked" || (checkpoint?.phase === "execute" && checkpoint.replay === "safe" && checkpoint.checkpoint !== undefined)) {
        parkedTools.set(task.record.id, task);
      }
    }
    const awaitedByParked = (conversation: ConversationId): boolean => {
      const owner = owners.get(conversation);
      if (owner !== undefined && parkedTools.has(owner)) return true;
      return notify.get(conversation)?.some(id => parkedTools.has(id)) === true;
    };
    const interruptedOpening = async (generation: (typeof generations)[number], active: Awaited<ReturnType<Seat["liveGeneration"]>>) => {
      const { conversationId: conversation, state, id } = generation.record;
      if (active?.taskId !== id || !active.first || !active.inputs[0] || state.status !== "sleeping" ||
          owners.has(conversation) || !named.has(conversation) || awaitedByParked(conversation)) return false;
      const cp = state.checkpoint as { phase?: unknown; gated?: unknown; attempt?: unknown } | undefined;
      if (cp?.phase !== "prepare" || cp.gated !== true || cp.attempt !== 1 || state.signals?.length !== 1 ||
          state.signals[0]?.signal !== TAKEN_UP.name || await this.#earlier(conversation, context) ||
          (await this.harness.snapshot(SIDES, String(conversation), context)) !== undefined) return false;
      const prior = await this.about(conversation, context);
      return await unclaimedOpening(this, conversation, active.first, active.inputs, prior?.run) &&
        !(await this.workTeams?.owns(conversation, active.inputs[0]));
    };
    for (const generation of generations) {
      const conversation = generation.record.conversationId;
      const key: RecoveryKey = { task: generation.record.id, conversation, kind: "generation" };
      const active = (await this.harness.snapshot(LiveDoc, conversation, context))?.run;
      const permission = this.#authority(key);
      // An untouched standing input has no runner. ABOUT (and any Stop naming
      // it) belongs to the preceding stretch. If ownership is missing or lost,
      // preserve the opening proof for the next authenticated writer.
      const opening = await interruptedOpening(generation, active);
      if (permission !== "owned" || active?.taskId !== generation.record.id || generation.state.kind === "blocked" ||
          generation.record.state.status === "completing" || generation.record.abortRequested) {
        this.#reportRecovery(key, permission === "held" ? permission : "unknown");
        surviving.add(conversation);
        if (opening) {
          this.#deferredOpenings.add(conversation);
          continue;
        }
        const held = await this.harness.snapshot(ABOUT, String(conversation), context);
        if (held) this.#entries.set(conversation, { ...held as unknown as RunAbout, conversation, since: now,
          wait: permission === "held" ? { on: "hold", reason: "paused" } : { on: "taken-up" } });
        continue;
      }
      if (opening) {
        if (!(await endGeneration(generation, true))) this.#deferredOpenings.add(conversation);
        continue;
      }
      const owner = owners.get(conversation);
      const kind = owner !== undefined ? (await this.harness.getTask(owner, context))?.kind : undefined;
      // One the owner stopped while RPH's close left it is ended first: his stop stands. A stop names its run: one kept for a run the conversation holds no more ends nothing.
      const stops = stopsAtOpen?.get(conversation);
      const run = stops === undefined ? undefined : ((await this.harness.snapshot(ABOUT, String(conversation), context)) as unknown as RunAbout | undefined)?.run;
      if (run !== undefined && stops?.has(run) === true) {
        if (!(await endGeneration(generation, false))) continue;
        this.#stoppedAtOpen.add(conversation);
        stopped?.(conversation, kind);
        continue;
      }
      // A run an earlier build left, on its own model, is ended whoever would take it up: its work goes on from its record, its conversation configured to its real model when its loop is next made.
      const earlier = await this.#earlier(conversation, context);
      if (!earlier && active.inputs[0] && await this.workTeams?.owns(conversation, active.inputs[0])) {
        // A kept member can have neither a session key nor ABOUT. Its
        // original placement is taken up by the attached Team after open.
        surviving.add(conversation);
        continue;
      }
      // A job's first agent, and a conversation nobody owns that a key of a session, a standing session or a thread names (not a side's): taken up by the next run of its own, where the work that began it said what it is.
      const takeable = !earlier && (owner !== undefined ? kind === "rph.job" : named.has(conversation) && (await this.harness.snapshot(SIDES, String(conversation), context)) === undefined);
      const about = takeable ? await this.harness.snapshot(ABOUT, String(conversation), context) : undefined;
      if (about !== undefined) {
        // Cut off by RPH stopping while it ran (pi durable counts that at its open, its model call or a tool call under way): counted with the run, and ended at the limit. A job's ends by pi durable's own count.
        const cut = kind !== "rph.job" && cuts.has(conversation);
        const times = cut ? await this.#counted(conversation, generation.record.id, context) : 0;
        const pendingTalk = cut && times >= this.#restartLimit && (about as unknown as RunAbout).what === "talk" &&
          (await this.harness.snapshot(InboxDoc, conversation, context))?.items.some(i => i.mode !== "write" && i.entry?.kind === INPUT && i.onAbort === "keep");
        if (times < this.#restartLimit || pendingTalk) {
          const entryAbout = about as unknown as RunAbout;
          this.#entries.set(conversation, { ...entryAbout, conversation, since: now, wait: { on: "taken-up" } });
          surviving.add(conversation);
          if (kind === "rph.job") parkedJobRuns.add(entryAbout.run);
          continue;
        }
        if (!(await endGeneration(generation, earlier))) continue;
        cutOff?.(conversation, about as unknown as RunAbout, times);
        continue;
      }
      if (!earlier && generation.record.state.status === "sleeping" && !awaitedByParked(conversation)) {
        this.#reportRecovery(key, "unknown");
        surviving.add(conversation);
        continue;
      }
      if (!earlier && awaitedByParked(conversation)) {
        deferred.push({ generation, owner, kind });
        continue;
      }
      if (!(await endGeneration(generation, earlier))) continue;
      // One with no record of what it is was begun by no work of this build (a build before it wrote none): it is ended as an earlier build's is, and what it was part of goes on from its own record.
      if (earlier || takeable) this.#endedEarlier.add(conversation);
      ended?.(conversation, kind, earlier || takeable);
    }
    // Second pass: propagate survival from surviving parent conversations to helper conversations awaited by their parked tool tasks (transitively for nested helpers), plus `rph.helper` conversations belonging to standing sessions at rest (`wakeStarter: true`).
    const asyncSurvives = (task: (typeof tasks)[number] | undefined): boolean => {
      if (task === undefined || !asyncHelpers.has(task.record.id)) return false;
      const input = task.record.input as Partial<HelperReporterInput> | undefined;
      return input?.wakeStarter === true && named.has(task.record.conversationId);
    };
    const children = new Map<ConversationId, Set<ConversationId>>();
    for (const { generation, owner } of deferred) {
      const child = generation.record.conversationId;
      const parents = new Set(notify.get(child));
      if (owner !== undefined) parents.add(owner);
      for (const id of parents) {
        const waiting = parkedTools.get(id);
        if (!waiting) continue;
        if (asyncSurvives(waiting)) surviving.add(child);
        const parent = waiting.record.conversationId;
        const list = children.get(parent) ?? new Set<ConversationId>();
        list.add(child);
        children.set(parent, list);
      }
    }
    // Set iteration also visits newly added descendants. Each edge is visited once.
    for (const parent of surviving) for (const child of children.get(parent) ?? []) surviving.add(child);
    for (const item of deferred) {
      const conversation = item.generation.record.conversationId;
      if (surviving.has(conversation)) continue;
      if (!(await endGeneration(item.generation, false))) continue;
      ended?.(conversation, item.kind, false);
    }
    for (const generation of generations) {
      if (!surviving.has(generation.record.conversationId)) continue;
      const liveDoc = await this.harness.snapshot(LiveDoc, generation.record.conversationId, context);
      const runKey = liveDoc?.run?.inputs[0];
      if (runKey !== undefined) this.#fromRestart.add(runKey);
      const cp = generation.record.state.checkpoint as { phase?: unknown; model?: { provider?: unknown; modelId?: unknown } } | undefined;
      if (cp?.phase === "request" && typeof cp.model?.provider === "string" && typeof cp.model.modelId === "string" && cp.model.provider !== "rph") {
        this.#waitingModels.add(`${cp.model.provider}/${cp.model.modelId}`);
      }
    }
    // A reporter can be cut off before admission or between settlement and
    // delivery. Inspect it again on its own Session after parent recovery.
    for (const { record } of asyncHelpers.values()) {
      const key: RecoveryKey = { task: record.id, conversation: record.conversationId, kind: "reporter" };
      const check = () => this.#authority(key);
      const before = check();
      const result = before === "owned" ? await this.harness.commit(
        tx => reconcileReporter(tx, key, launchers.get(record.id) ?? [], check), context) : before;
      this.#reportRecovery(key, result);
      if (result === "impossible" && check() === "owned") {
        await this.harness.abortTask(record.id, context);
        aborted.push(record.id);
      }
    }
    await Promise.all(aborted.map((id) => this.harness.waitForTask(id, context)));
    for (const snap of preAborted) {
      const dead = await this.#collectDead(snap.conversation, snap, false);
      if (snap.meta?.what === "talk") {
        await this.#afterAbort(snap, dead, this.#stoppedAtOpen.has(snap.conversation) ? "stopped" : "failed");
        continue;
      }
      if (dead === undefined) continue;
      const jobId = dead.agent.job ?? ("job" in dead.scope && typeof dead.scope.job === "string" ? dead.scope.job : undefined);
      if (jobId !== undefined && parkedJobRuns.has(jobId)) {
        const list = this.#jobDead.get(jobId) ?? [];
        list.push(dead);
        this.#jobDead.set(jobId, list);
      } else {
        await this.#notifyDead(dead);
      }
    }
    this.harness.resume();
    await this.#changed();
  }

  /** One more open found the conversation's run `task` cut off: how many in a row now, counted afresh for another run. */
  async #counted(conversation: ConversationId, task: TaskId, context: Context): Promise<number> {
    const kept = await this.harness.snapshot(CUTS, String(conversation), context);
    const times = (kept !== undefined && kept["task"] === task && typeof kept["times"] === "number" ? kept["times"] : 0) + 1;
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(CUTS, String(conversation), { task, times });
      Object.assign(doc, { task, times });
    }, context);
    this.#cut.add(conversation);
    return times;
  }

  /** The conversations a key of RPH names. */
  async #named(storage: Storage): Promise<Set<ConversationId>> {
    const context = this.own;
    const named = new Set<ConversationId>();
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind: "rph.key" }, 64, cursor, context);
      for (const record of page.items) {
        if (record.key === undefined) continue;
        const known = await this.harness.snapshot(KEYS, record.key, context);
        if (known !== undefined) named.add(known.id as ConversationId);
      }
      cursor = page.next;
      if (cursor !== undefined) await new Promise<void>(resolve => setImmediate(resolve));
    } while (cursor !== undefined);
    return named;
  }

  /** Whether a conversation names the model an earlier build gave every conversation (`EARLIER`): its root's, which pi durable copies into each it owns. */
  async #earlier(conversation: ConversationId, context: Context): Promise<boolean> {
    return (await this.harness.snapshot(AgentDoc, conversation, context))?.model?.provider === EARLIER;
  }

  /** The conversation of an RPH key (a session's, an agent's), ownerless, made with the key's first use: looked for under `context`, made under the seat's own, whole. */
  async conversation(key: string, context: Context): Promise<ConversationId> {
    const known = await this.harness.snapshot(KEYS, key, context);
    if (known !== undefined) return known.id as ConversationId;
    const made = await this.harness.createConversation({ ownership: { kind: "ownerless" } }, this.own);
    await this.harness.commit(async (tx) => {
      await tx.doc(KEYS, key, made.id);
    }, this.own);
    return made.id;
  }

  /** The conversation of an RPH key made in `tx`, ownerless: a carry's, which writes all it makes in one commit (`carry.ts`). The key must have none yet. */
  async keyIn(tx: Tx, key: string): Promise<ConversationId> {
    // Only the legacy carrier uses this path. A deliberate new writer
    // creates its record through StandingRecord.ready instead.
    if (key.startsWith("standing:") && await this.standingReader.cut(this, key.slice(9)))
      throw new StandingRefusal("stale");
    const made = await tx.createConversation({ ownership: { kind: "ownerless" } });
    const doc = await tx.doc(KEYS, key, made.id);
    doc.id = made.id;
    return made.id;
  }

  /** Identify the current Pi session document across opens and replacements. */
  async leadIncarnation(session: string): Promise<string | undefined> {
    const record = await this.#storage.findDocument({ scope: { kind: "session" }, kind: "rph.session", key: session }, "current", this.own);
    if (record) return createHash("sha256").update(JSON.stringify([this.#user, this.chat, session, record.id, record.createdAt])).digest("hex");
  }

  /** The conversation of an RPH key where one was made; none, and nothing made, where none was. */
  async find(key: string, context: Context): Promise<ConversationId | undefined> {
    return (await this.harness.snapshot(KEYS, key, context))?.id as ConversationId | undefined;
  }

  /**
   * A conversation of its own for one run of an agent apart from any tool call (a writer, a judge, a
   * tag check, a compaction's save or summary, an agent started outside a call): ownerless, so it
   * holds no other run until it ends, and made anew each time, so it begins empty; its key names the
   * newest made under it. Made under the seat's own context, whole: no caller waits on it alone. It is
   * marked a side's (`rph.side`), so a restart that cuts its run ends it: its next run is made anew.
   */
  async side(key: string): Promise<ConversationId> {
    const made = await this.harness.createConversation({ ownership: { kind: "ownerless" } }, this.own);
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(KEYS, key, made.id);
      doc.id = made.id;
      await tx.doc(SIDES, String(made.id), {});
    }, this.own);
    return made.id;
  }

  /**
   * The loop of an agent on `conversation`. Fresh (`fresh`): a new agent's work begins here, either
   * from nothing, its first run starting a new context of the conversation with its fixed context
   * (`Seat.run`), or from `view`, work the conversation already holds (a fork's, a run that goes back
   * to a point of its own, a standing session's stretch), which its first gate brings the record to.
   * Else the work the conversation holds, as a reopen finds it, read under `context`: Pi's context of
   * it as the runner lays it, without its opening and fixed context, with what its window kept there
   * (`WorkMaker.window`); or an earlier build's records,
   * rebuilt (`view.ts`) and carried once at its first run (`carried-work.ts`). Give it as the
   * runner's `loop`. `about`: what its run is, asked as each run of it begins, where a restart may
   * leave it to be taken up (a turn's, a piece's, a talk's, a job's first agent's); kept, so a host
   * is shown it while it waits.
   */
  async loop(conversation: ConversationId, start: { fresh: true; view?: Message[]; carry?: boolean } | { fresh: false; placement?: import("../work/team").Placement; readyTalk?: (tx: Tx) => Promise<void>; claimTalk?: (tx: Tx) => Promise<void>; resumedTalk?: (previousRun: string) => void }, context: Context, about?: () => RunAbout | undefined, inbox?: PromptPart): Promise<WorkMaker> {
    const placement = !start.fresh ? start.placement : undefined;
    if (this.workTeams) await this.workTeams.require(conversation, placement);
    let view: Message[];
    let left: Message[] = [];
    let begin: Begin;
    let window: KeptWindow | undefined;
    let initialCompactionHead: number | undefined;
    if (start.fresh) {
      const raw = [...(start.view ?? [])];
      const now = start.view !== undefined ? await (await this.#conversation(conversation, context)).context(context) : undefined;
      if (now !== undefined && (start.carry === true || earlier(now))) {
        view = everyResult(raw);
        begin = { from: "carry-view", work: raw };
      } else {
        view = raw;
        if (now?.head?.kind === CompactionEntry.kind) initialCompactionHead = now.head.id as number;
        begin = start.view !== undefined ? { from: "view" } : { from: "fresh" };
      }
    } else {
      const handle = await this.#conversation(conversation, context);
      const now = await handle.context(context);
      if (earlier(now)) {
        const entries = await entriesOf(handle, context);
        view = everyResult(rebuilt(entries));
        left = unplaced(entries).map(({ message }) => message);
        begin = { from: "carry", entries };
      } else {
        view = laidWork(now, await this.callsUnderWay(conversation, context), inbox);
        window = await this.windowKept(conversation, undefined, context);
        if (now.head?.kind === CompactionEntry.kind) initialCompactionHead = now.head.id as number;
        begin = { from: "on" };
      }
      if (start.claimTalk) begin.claimTalk = start.claimTalk;
      if (start.resumedTalk !== undefined) begin.resumedTalk = start.resumedTalk;
    }
    const queued = await this.inbox(conversation, context);
    const kept = await this.#kept(conversation, context);
    // What its next request carries before what it is started with: the work it goes on from, then what was given to it and went into no request.
    const held = [...view, ...left, ...queued.map(({ message }) => message)];
    const make = (options: LoopOptions, tools: readonly LoopHeldTool[], calls: LoopCalls, span?: AgentSpan) => {
      // A call pi durable ended itself as cut off (a crash, a stop, a run ended at an open) is answered in the runner's words for that, never in pi durable's.
      for (const message of view) {
        if (message.role !== "toolResult" || !CUT_RESULTS.has(message)) continue;
        const text = calls.unfinished(message.toolName);
        message.content = text !== undefined && text !== "" ? [{ type: "text", text }] : [];
        message.isError = true;
      }
      const loop = new SeatWork(this, conversation, options, tools, view, calls, kept, left, queued, span);
      if (placement) this.#placements.set(loop, placement);
      if (inbox !== undefined) loop.inboxPart = inbox;
      if (initialCompactionHead !== undefined) loop.adoptedHead = initialCompactionHead;
      if (options.stamp !== undefined) {
        this.#onAgentConversation?.({ run: options.stamp.run, scope: options.stamp.scope, agent: options.stamp.agent, conversation });
      }
      this.#loops.set(conversation, loop);
      this.#made.get(conversation)?.resolve(loop);
      this.#made.delete(conversation);
      this.#begins.set(loop, begin);
      if (about !== undefined) this.#abouts.set(loop, about);
      if (!start.fresh && start.readyTalk) this.#talkStarts.set(loop, start.readyTalk);
      const ready = this.#prepare(loop);
      // Its run awaits it and fails with what it failed with; a loop no run took (its work stopped before it began, its seat closed under it) leaves it to nobody.
      ready.catch(() => undefined);
      this.#ready.set(loop, ready);
      return loop;
    };
    return Object.assign(make, { conversation, held, ...(window !== undefined ? { window } : {}), ...(this.kept ? {} : { inMemory: true as const }) });
  }

  /**
   * The work the conversation holds, as a reopen finds it (a loop with `fresh: false` starts from it):
   * what a run that goes back to a point cuts, and begins a fresh loop from, without an answer that
   * failed or was cut off (the call it was is made again).
   */
  async work(conversation: ConversationId, context: Context): Promise<Message[]> {
    const handle = await this.#conversation(conversation, context);
    const now = await handle.context(context);
    const work = earlier(now) ? everyResult(rebuilt(await entriesOf(handle, context))) : laidWork(now, await this.callsUnderWay(conversation, context));
    return work.filter((message) => message.role !== "assistant" || (message.stopReason !== "error" && message.stopReason !== "aborted"));
  }

  /**
   * The messages of `items`, read from `entries` of one or more conversations (`entriesOf` or a
   * conversation-keyed map of entries), each an entry's message by its place (an earlier build's
   * record of a standing session's stretch, or stretches spanning forked conversations). An item
   * whose entry is not among `entries` fails with its place, since entries are never removed.
   */
  byReference(entries: readonly EntryRecord[] | ReadonlyMap<number, readonly EntryRecord[]>, items: readonly Item[]): Message[] {
    const byId = new Map<number, EntryRecord>();
    if (entries instanceof Map) {
      for (const list of entries.values()) {
        for (const entry of list) byId.set(entry.id as number, entry);
      }
    } else {
      for (const entry of entries as readonly EntryRecord[]) byId.set(entry.id as number, entry);
    }
    // An answer stopped before anything of it came, which a record written before the runner settled its work may name, is no part of the work.
    return items.flatMap((item) => {
      if ("m" in item) return isEmptyAnswer(item.m) ? [] : [item.m];
      const entry = byId.get(item.e);
      const message = entry !== undefined ? messageOf(entry, item.i) : undefined;
      if (message === undefined) throw new Error(`The seat's conversation holds no message at entry ${item.e}, place ${item.i}, which a record of its work names.`);
      return isEmptyAnswer(message) ? [] : [message];
    });
  }

  /** What Pi keeps queued for the conversation's next run (its inputs no boundary placed yet, excluding `rph.said` words), in the order given, each with how it was given (`data.as`). */
  async inbox(conversation: ConversationId, context: Context): Promise<{ id: SubmissionId; message: Message; passive: boolean; as: string }[]> {
    const inbox = await this.harness.snapshot(InboxDoc, conversation, context);
    return (inbox?.items ?? []).flatMap((item) => {
      if (item.mode === "write" || item.entry?.kind === SAID) return [];
      const as = givenAs(item.entry);
      return [{ id: item.id, message: { role: "user" as const, content: item.content as UserMessage["content"], timestamp: Date.now() }, passive: item.startsRun === false, as: typeof as === "string" ? as : "steer" }];
    });
  }

  /** Subscribes to newly created unclaimed runs (not from a restart) parking at `beforeTurn`. */
  onUnclaimed(listener: (conversation: ConversationId, runKey: SubmissionId) => void): () => void {
    this.#unclaimedListeners.add(listener);
    return () => this.#unclaimedListeners.delete(listener);
  }

  /** Live run (`pi.live.run.inputs[0]`) of `conversation` left parked from a restart (and not yet taken up); none otherwise. */
  async fromRestart(conversation: ConversationId, context: Context): Promise<SubmissionId | undefined> {
    if (this.#deferredOpenings.has(conversation)) return undefined;
    const live = await this.harness.snapshot(LiveDoc, conversation, context);
    const runKey = live?.run?.inputs[0];
    if (runKey === undefined || !this.#fromRestart.has(runKey)) return undefined;
    if (this.#takenRun.get(conversation) === runKey) return undefined;
    return runKey;
  }

  /** Compare the original placement and the one undelivered owner input
   * on the same Pi commit as admission or takeover. Reporter mail is separate. */
  async pendingTalk(tx: Tx, conversation: ConversationId, scope: RunScope, agent: string, previous: string, limit: number, promote = false) {
    const live = (await tx.doc(LiveDoc, conversation)).run;
    const input = live?.inputs[0];
    if (!live || !input || !this.#fromRestart.has(input) || this.#taken.has(conversation) ||
        this.#deferredOpenings.has(conversation) || this.#stopping.has(conversation) ||
        this.#entries.get(conversation)?.run !== previous || live.afterRun || live.yield) return;
    const task = await tx.task(live.taskId);
    const first = await tx.submission(input);
    const about = await tx.doc(ABOUT, String(conversation), {}) as unknown as RunAbout;
    if (!task || task.kind !== "pi.generation" || task.conversationId !== conversation || task.abortRequested ||
        task.owner !== undefined || task.background || task.state.status === "terminal" || task.state.status === "completing" ||
        first?.status !== "placed" || first.conversationId !== conversation ||
        about.what !== "talk" || about.run !== previous || about.agent?.definition !== agent ||
        about.scope?.user !== scope.user || about.scope.chat !== scope.chat || about.scope.session !== scope.session ||
        about.scope.turn !== undefined) return;
    const inbox = (await tx.doc(InboxDoc, conversation)).items;
    if (inbox.length > limit || this.#entries.get(conversation)?.agent.id !== about.agent.id) return;
    const pending = inbox.filter(item => item.entry?.kind !== SAID);
    const item = pending[0];
    if (!item || pending.length !== 1 || item.mode === "write" ||
        !(item.mode === "followUp" && item.startsRun === false || item.mode === "steer" && item.startsRun === undefined) ||
        item.onAbort !== "keep" || item.entry?.kind !== INPUT ||
        (givenAs(item.entry) !== "message" && givenAs(item.entry) !== "follow-up")) return;
    const queued = await tx.submission(item.id);
    if (queued?.conversationId !== conversation || queued.status !== "queued" || queued.type !== "input" ||
        queued.notify || queued.requestId || this.#authority({ kind: "generation", conversation, task: live.taskId }) !== "owned") return;
    // Pi selects steers at the next boundary. Change the placement mode on
    // the claim commit, keeping the same submission across a second crash.
    if (promote) {
      item.mode = "steer";
      delete item.startsRun;
    }
    const cp = task.state.checkpoint as { phase?: string; assistant?: number; tools?: number[] } | undefined;
    if (!cp?.phase) return;
    const phase = JSON.stringify([live.taskId, input, item.id, cp.phase, cp.assistant, cp.tools, inbox.map(i => i.id)]);
    return { task: live.taskId, input, queued: item.id, phase };
  }

  /** Called inside the original placement check, before opening the loop.
   * A new Pi round, placement or reporter delivery starts a new count. */
  async takeover(tx: Tx, conversation: ConversationId, generation: string, phase: string) {
    const doc = await tx.doc(CUTS, String(conversation), { times: 0 });
    const previous = doc.generation === generation && doc.phase === phase && typeof doc.takeovers === "number"
      ? doc.takeovers : 0;
    if (previous >= this.#restartLimit) return previous;
    Object.assign(doc, { generation, phase, takeovers: previous + 1 });
    this.#cut.add(conversation);
    return 0;
  }

  /** Live generation run info on `conversation` (`pi.live.run`), if any. */
  async liveGeneration(conversation: ConversationId, context: Context): Promise<{ taskId: TaskId; inputs: readonly SubmissionId[]; first?: EntryId } | undefined> {
    // Settling a stretch while this input is still placed would mark it cut
    // and destroy the proof needed to return its words on a later open.
    if (this.#deferredOpenings.has(conversation)) throw new StandingRefusal("unresolved");
    return (await this.harness.snapshot(LiveDoc, conversation, context))?.run;
  }

  /**
   * Admits an `rph.said` Pi `input` submission to `conversation`: inside the caller's commit
   * (`api.conversation(id).admit(tx, draft)`) when called from a tool call on this seat, else via
   * `Conversation.submit()`. Returns the submission id and its current status (`queued` | `placed` | `done` | `unanswered`).
   */
  async admitSaid(
    conversation: ConversationId,
    data: SaidData,
    options: { requestId?: string; notify?: SubmissionNotify; passive?: boolean; whenBusy?: "steer" | "followUp" | "reject"; whenIdle?: "reject"; standalone?: boolean } = {},
  ): Promise<{ id: SubmissionId; status: "queued" | "placed" | "done" | "unanswered" }> {
    const submitDraft = async (draft: ReturnType<typeof saidDraft>): Promise<SubmissionId> => {
      const call = options.standalone === true ? undefined : this.#call();
      if (call !== undefined) {
        const handle = await call.api.conversation(conversation, call.context);
        if (handle !== undefined) return call.api.commit((tx) => handle.admit(tx, draft), call.context);
      }
      const handle = await this.#conversation(conversation, this.own);
      return (await handle.submit(draft, this.own)).id;
    };
    let id: SubmissionId;
    if (!data.wake && data.urgent && options.passive === undefined) {
      try {
        id = await submitDraft(saidDraft(data, { ...options, passive: false, whenBusy: "steer", whenIdle: "reject" }));
      } catch (error) {
        if (!(error instanceof ConversationIdle)) throw error;
        id = await submitDraft(saidDraft(data, { ...options, passive: true }));
      }
    } else {
      id = await submitDraft(saidDraft(data, options));
    }
    const record = await this.submitted(id);
    return { id, status: record?.status ?? "queued" };
  }

  /** Queued `rph.said` items currently in `conversation`'s `pi.inbox`, oldest first. */
  async queuedSaid(conversation: ConversationId, context: Context): Promise<{ submissionId: SubmissionId; requestId?: string; startsRun: boolean; data: SaidData }[]> {
    const inbox = await this.harness.snapshot(InboxDoc, conversation, context);
    const out: { submissionId: SubmissionId; requestId?: string; startsRun: boolean; data: SaidData }[] = [];
    for (const item of inbox?.items ?? []) {
      if (item.mode === "write") continue;
      const data = saidDataOf(item.entry);
      if (data === undefined) continue;
      const record = await this.submitted(item.id);
      out.push({ submissionId: item.id, ...(record?.requestId !== undefined ? { requestId: record.requestId } : {}), startsRun: item.startsRun !== false, data });
    }
    return out;
  }

  /** Placed `rph.said` entries belonging to submission ids `inputs` on `conversation`. */
  async placedSaidOf(conversation: ConversationId, inputs: readonly SubmissionId[], context: Context): Promise<{ submissionId: SubmissionId; entryId: EntryId; data: SaidData }[]> {
    if (inputs.length === 0) return [];
    const handle = await this.#conversation(conversation, context);
    const out: { submissionId: SubmissionId; entryId: EntryId; data: SaidData }[] = [];
    for (const submissionId of inputs) {
      const record = await this.submitted(submissionId);
      if (record?.entry === undefined) continue;
      const page = await handle.entries({ minEntryId: record.entry, maxEntryId: record.entry }, 1, undefined, context);
      const entry = page.items[0];
      const data = saidDataOf(entry);
      if (data !== undefined) out.push({ submissionId, entryId: record.entry, data });
    }
    return out;
  }

  /** Whether `close()` has begun on this seat. */
  get closing(): boolean {
    return this.#closing;
  }

  /** Unedited active `rph.said` entries in `conversation`'s current context whose ids are not in `seen` (and whose item `data.id`s are not in `seenIds`), grouped into consecutive same-`byTaskId` runs matching `requestLaid`, each with any immediately preceding consecutive unedited `rph.said` entries with the same `byTaskId` that `requestLaid` coalesces into the same inbox user message. */
  async newSaidEntries(
    conversation: ConversationId,
    seen: ReadonlySet<number>,
    seenIds?: ReadonlySet<string>,
  ): Promise<{ groups: { fresh: { entryId: EntryId; data: SaidData; timestamp: number }[]; prefix: { entryId: EntryId; data: SaidData; timestamp: number }[] }[] }> {
    const handle = await this.#conversation(conversation, this.own);
    const view = await handle.context(this.own);
    const out: { entryId: EntryId; data: SaidData; timestamp: number; index: number; byTaskId: TaskId | undefined }[] = [];
    view.entries.forEach((entry, index) => {
      if (entry.kind !== SAID || seen.has(entry.id as number)) return;
      const contrib = view.contributions[index];
      if (contrib?.length !== 1 || entry.model?.length !== 1) return;
      if (sentOf(contrib[0]!) !== sentOf(entry.model[0]!)) return;
      const data = saidDataOf(entry);
      if (data === undefined || seenIds?.has(data.id)) return;
      out.push({ entryId: entry.id, data, timestamp: contrib[0]!.timestamp, index, byTaskId: entry.byTaskId });
    });
    const groups: { fresh: { entryId: EntryId; data: SaidData; timestamp: number }[]; prefix: { entryId: EntryId; data: SaidData; timestamp: number }[] }[] = [];
    let pos = 0;
    while (pos < out.length) {
      const first = out[pos]!;
      const run = [first];
      while (pos + 1 < out.length) {
        const next = out[pos + 1]!;
        if (next.byTaskId !== first.byTaskId) break;
        let contiguous = true;
        for (let k = run.at(-1)!.index + 1; k < next.index; k += 1) {
          if ((view.contributions[k]?.length ?? 0) > 0) {
            contiguous = false;
            break;
          }
        }
        if (!contiguous) break;
        run.push(next);
        pos += 1;
      }
      const prefix: { entryId: EntryId; data: SaidData; timestamp: number }[] = [];
      for (let j = first.index - 1; j >= 0; j -= 1) {
        const contrib = view.contributions[j];
        if (contrib === undefined || contrib.length === 0) continue;
        const prev = view.entries[j]!;
        if (prev.kind !== SAID || prev.byTaskId !== first.byTaskId || contrib.length !== 1 || prev.model?.length !== 1) break;
        if (sentOf(contrib[0]!) !== sentOf(prev.model[0]!)) break;
        const data = saidDataOf(prev);
        if (data === undefined) break;
        prefix.unshift({ entryId: prev.id, data, timestamp: contrib[0]!.timestamp });
      }
      groups.push({
        fresh: run.map(({ entryId, data, timestamp }) => ({ entryId, data, timestamp })),
        prefix,
      });
      pos += 1;
    }
    return { groups };
  }

  /** Omits entries from `conversation`'s context via an `rph.window` write. */
  async omitEntries(conversation: ConversationId, entryIds: readonly EntryId[], context: Context): Promise<void> {
    if (entryIds.length === 0) return;
    const handle = await this.#conversation(conversation, context);
    const sub = await handle.submit({ type: "write", entry: { kind: WINDOW, edits: entryIds.map((target) => ({ target, action: "omit" as const })) } }, context);
    await sub.status(context);
  }

  /** Withdraws queued `rph.said` items of `turn` across all keyed conversations into `LEFT_SAID` documents. */
  async leaveTurnSaid(turn: string, context: Context): Promise<void> {
    const keys = await this.keysOf(KEYS.definition.kind);
    const conversations = new Set<ConversationId>();
    for (const key of keys) {
      const id = await this.find(key, context);
      if (id !== undefined) conversations.add(id);
    }
    for (const conversation of conversations) {
      const queued = await this.queuedSaid(conversation, context);
      const left: { requestId: string; data: SaidData }[] = [];
      for (const one of queued) {
        if (one.data.turn !== turn) continue;
        if ((await this.withdraw(one.submissionId)) === "aborted") left.push({ requestId: one.requestId ?? one.data.id, data: one.data });
      }
      if (left.length === 0) continue;
      await this.harness.commit(async (tx) => {
        const doc = await tx.doc(LEFT_SAID, `${conversation}:${turn}`, null);
        doc["items"] = [...leftSaidItemsOf(doc), ...left].map((item) => plainJson(item));
      }, this.own);
    }
  }

  /** Re-submits passively (`startsRun: false`) all `LEFT_SAID` items recorded for `turn` on this seat. */
  async showTurnSaid(turn: string, context: Context): Promise<void> {
    const suffix = `:${turn}`;
    for (const key of await this.keysOf(LEFT_SAID.definition.kind)) {
      if (!key.endsWith(suffix)) continue;
      const convId = Number(key.slice(0, -suffix.length)) as ConversationId;
      if (!Number.isFinite(convId)) continue;
      const doc = await this.harness.snapshot(LEFT_SAID, key, context);
      const items = leftSaidItemsOf(doc);
      if (items.length === 0) continue;
      const handle = await this.harness.conversation(convId, this.own);
      if (handle !== undefined) {
        for (const item of items) {
          await handle.submit(saidDraft(item.data, { passive: true, requestId: `shown:${item.requestId}` }), this.own);
        }
      }
      await this.harness.commit(async (tx) => {
        const current = await tx.doc(LEFT_SAID, key, null);
        current["items"] = [];
      }, this.own);
    }
  }

  /** Finds the RPH key name (e.g. `standing:gm`) for `conversation`, if any. */
  async keyOfConversation(conversation: ConversationId, context: Context): Promise<string | undefined> {
    for (const key of await this.keysOf(KEYS.definition.kind)) {
      if ((await this.find(key, context)) === conversation) return key;
    }
    return undefined;
  }

  /**
   * Whether Pi Durable's record on this seat currently holds any live generation, async `rph.helper`,
   * or queued waking `rph.said` submission tagged with `turn` (standing lead, woken session pieces,
   * async helpers, or work owed).
   */
  async hasLiveTurnWork(turn: string, context: Context): Promise<boolean> {
    await this.#recovered;
    const inspected = await this.harness.inspect(context);
    for (const task of inspected.tasks) {
      if (task.record.kind === HELPER && task.record.state.status !== "terminal" && task.record.state.status !== "completing") {
        const input = task.record.input as Partial<HelperReporterInput> | undefined;
        if (input?.turn === turn) return true;
        continue;
      }
      if (task.record.kind !== "pi.generation" || task.record.conversationId === undefined) continue;
      const conv = task.record.conversationId;
      const about = await this.about(conv, context);
      if (about?.scope.turn === turn && about.what !== "turn") return true;
      const live = await this.liveGeneration(conv, context);
      if (live !== undefined) {
        const placed = await this.placedSaidOf(conv, live.inputs, context);
        if (placed.some((one) => one.data.turn === turn)) return true;
      }
    }
    for (const key of await this.scanDocKeys(KEYS.definition.kind, context)) {
      if (!key.startsWith("standing:")) continue;
      const conv = await this.find(key, context);
      if (conv === undefined) continue;
      const queued = await this.queuedSaid(conv, context);
      if (queued.some((one) => one.startsRun && one.data.wake && one.data.turn === turn)) return true;
    }
    return false;
  }

  /**
   * Disarms queued unplaced waking `rph.said` submissions on `conversation` matching `predicate`:
   * signals `SAID_UPDATE` (`stopped`) and withdraws each matching submission (settling any `waits: true`
   * waiter immediately as `"stopped"`), then re-admits the words passively (`wake: false`, `startsRun: false`)
   * so Pi Durable never spawns follow-up stretches from them. Returns true if any submission was disarmed.
   */
  async disarmQueuedSaid(
    conversation: ConversationId,
    context: Context,
    predicate: (item: { submissionId: SubmissionId; startsRun: boolean; data: SaidData }) => boolean = (item) => item.startsRun || item.data.wake,
  ): Promise<boolean> {
    if (this.#deferredOpenings.has(conversation)) return false;
    const queued = await this.queuedSaid(conversation, context);
    let disarmed = false;
    for (const one of queued) {
      if (!predicate(one)) continue;
      if (one.data.waits === true) await this.settleSaidSubmissions([one.submissionId], "stopped");
      const res = await this.withdraw(one.submissionId);
      if (res !== "aborted") continue;
      disarmed = true;
      const passiveData: SaidData = { ...one.data, wake: false };
      await this.admitSaid(conversation, passiveData, {
        passive: true,
        requestId: `disarm:${one.data.id}:${crypto.randomUUID()}`,
        standalone: true,
      });
    }
    return disarmed;
  }

  /** Disarms queued unplaced waking `rph.said` submissions matching `turn` (and `only: "owed"` when set) across standing conversations on this seat. */
  async disarmTurnSaid(turn: string, context: Context, options?: { excludeJobs?: boolean; only?: "owed" }): Promise<boolean> {
    await this.#recovered;
    const onlyOwed = options?.only === "owed";
    const matchesSaid = (data: SaidData, about?: RunAbout): boolean => {
      if (data.turn !== turn) return false;
      if (onlyOwed) return data.purpose === "owed" || about?.purpose === "owed" || about?.owed === true;
      if (options?.excludeJobs === true && data.cause?.job !== undefined) return false;
      return true;
    };
    let disarmed = false;
    for (const key of await this.scanDocKeys(KEYS.definition.kind, context)) {
      if (!key.startsWith("standing:")) continue;
      const conv = await this.find(key, context);
      if (conv === undefined) continue;
      const about = onlyOwed ? await this.about(conv, context) : undefined;
      const did = await this.disarmQueuedSaid(
        conv,
        context,
        (one) => (one.startsRun || one.data.wake) && matchesSaid(one.data, onlyOwed && one.data.cause?.job !== undefined ? about : undefined),
      );
      if (did) disarmed = true;
    }
    return disarmed;
  }

  /**
   * Stops every live or parked generation on this seat tagged with `turn` through Pi Durable
   * (reaching all child helper tasks each generation owns) and disarms queued waking `rph.said`
   * submissions of `turn` on standing conversations so Pi Durable spawns no follow-up waves.
   * Returns true where any generation was stopped or queued wave disarmed.
   */
  async stopTurnGenerations(turn: string, context: Context, options?: { excludeJobs?: boolean; only?: "owed" }): Promise<boolean> {
    await this.#recovered;
    const onlyOwed = options?.only === "owed";
    const matchesSaid = (data: SaidData, about?: RunAbout): boolean => {
      if (data.turn !== turn) return false;
      if (onlyOwed) return data.purpose === "owed" || about?.purpose === "owed" || about?.owed === true;
      if (options?.excludeJobs === true && data.cause?.job !== undefined) return false;
      return true;
    };
    const matchesAbout = (about: RunAbout | undefined): boolean => {
      if (about === undefined || about.scope.turn !== turn) return false;
      if (onlyOwed) return about.purpose === "owed" || about.owed === true;
      if (options?.excludeJobs === true && about.what === "job") return false;
      return true;
    };
    let stopped = await this.disarmTurnSaid(turn, context, options);
    const inspected = await this.harness.inspect(context);
    const targets = new Set<ConversationId>();
    for (const task of inspected.tasks) {
      if (task.record.kind !== "pi.generation" || task.record.conversationId === undefined) continue;
      const conv = task.record.conversationId;
      const about = await this.about(conv, context);
      if (options?.excludeJobs === true && about?.what === "job") continue;
      if (matchesAbout(about)) {
        targets.add(conv);
        continue;
      }
      const live = await this.liveGeneration(conv, context);
      if (live !== undefined) {
        const placed = await this.placedSaidOf(conv, live.inputs, context);
        if (placed.some((one) => matchesSaid(one.data, about))) targets.add(conv);
      }
    }
    for (const conv of targets) {
      if (await this.stop(conv, context)) stopped = true;
    }
    if (targets.size > 0 && (await this.disarmTurnSaid(turn, context, options))) stopped = true;
    return stopped;
  }

  async *#sleepingTools(kind: "caller" | "target", key?: string) {
    if (this.#readOnly || this.#closing) return;
    const peers = this.#peers;
    if (peers) {
      if (!key?.trim()) return;
      const records = await this.harness.commit(async tx => {
        const rows = [];
        for (const id of await peers(tx, kind, key)) {
          const row = await tx.task(id);
          if (row?.kind === "pi.tool" && row.state.status === "sleeping") rows.push(row);
        }
        return rows;
      }, this.own);
      yield* records;
      return;
    }
    let cursor: Cursor | undefined;
    do {
      const page = await this.harness.commit(tx => tx.scanTasks({ kind: "pi.tool", status: "sleeping", order: "descending" }, 64, cursor), this.own);
      yield* page.items;
      cursor = page.next;
    } while (cursor !== undefined);
  }

  /** A scan selects candidates only. Both ends and the exact sleep must still
   * be current on the same writer which publishes the signal. */
  async #signalParked(id: TaskId, conversation: ConversationId, cp: ParkedSpeech, selected: SessionKey,
    source: ReverseMatch | DirectAnswer, send: (tx: Tx) => Promise<string>) {
    const match = "from" in source ? source : undefined;
    const refused = new Error("speech_revoked");
    try {
      return await this.harness.commit(async tx => {
        const task = await tx.task(id);
        if (task?.kind !== "pi.tool" || task.state.status !== "sleeping" || task.abortRequested ||
            task.conversationId !== conversation) throw refused;
        const intent = task.state.checkpoint as { phase?: string; checkpoint?: unknown } | undefined;
        const input = task.input as unknown as ToolTaskInput;
        const key = "rphSay" in cp ? SAID_SIGNAL.key("said") : HEARD_SIGNAL.key(`heard:${cp.seq}`);
        if (intent?.phase !== "parked" || !isDeepStrictEqual(intent.checkpoint, cp) ||
            !task.state.signals?.some(s => s.key === key.key && s.signal === key.signal) ||
            (input.kind === "nested" ? input.call.id : input.callId) !== cp.callId) throw refused;
        if ("rphSay" in cp && cp.reporterTaskId !== undefined) {
          const reporter = await tx.task(cp.reporterTaskId as TaskId);
          const saved = reporter?.input as unknown as SaidReporterInput | undefined;
          if (reporter?.kind !== SAID || reporter.conversationId !== conversation || saved?.callerTaskId !== id ||
              saved.callerConversation !== conversation || saved.callerKey !== cp.callerKey ||
              saved.authenticated !== cp.authenticated || !saved.targets.some(t => t.key === selected)) throw refused;
        }
        let pin: (() => boolean) | undefined;
        if (cp.authenticated || this.#reverse || this.#said !== SAID_REPORTER || match?.current) {
          if (!cp.authenticated || !this.#reverse || !cp.caller || (cp.caller.key ?? cp.caller.id) !== cp.callerKey ||
              ("rphSay" in cp && !cp.waitingOn.includes(selected)) ||
              (match && (!match.pinned || !await match.current?.(tx, cp.callerKey, conversation)))) throw refused;
          pin = await this.#reverse(tx, { task: id, conversation, checkpoint: cp, selected }, source);
          if (!pin) throw refused;
        }
        const allowed = () => !this.#closing && !this.#readOnly && !this.own.abortSignal?.aborted &&
          (!pin || (pin() && (!match || match.pinned?.(cp.callerKey) === true)));
        if (!allowed()) throw refused;
        const result = await send(tx);
        if (!allowed() || result !== "delivered") throw refused;
        return result;
      }, this.own);
    } catch (error) {
      if (error !== refused) throw error;
      match?.rejected?.();
      return;
    }
  }

  /** Signals any live sleeping parked `say`/`ask_author` tool task on this seat interrupted early (`asked`) or answered mid-piece (`answered`) by `match`; returns signaled caller keys. */
  async interruptParkedSay(match: ReverseMatch): Promise<SessionKey[]> {
    const interrupted: SessionKey[] = [];
    let denied = false;
    const rejected = match.rejected;
    match = { ...match, rejected: () => { denied = true; rejected?.(); } };
    const speakers = match.onBehalfOf !== undefined ? [match.from, match.onBehalfOf] : [match.from];
    for await (const record of this.#sleepingTools("caller", match.target)) {
      if (record.kind !== "pi.tool" || record.state.status !== "sleeping") continue;
      const toolState = record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
      if (toolState?.phase !== "parked" || !isParkedSayCheckpoint(toolState.checkpoint)) continue;
      const cp = toolState.checkpoint;
      if (cp.authenticated && (interrupted.includes(cp.callerKey) || denied)) continue;
      let answerPayload:
        | { kind: "asked"; by: SessionKey; words: string; window?: string }
        | { kind: "answered"; by: SessionKey; stretch: string; status: string; words: string };
      let abortReporter = false;
      if (match.window !== undefined) {
        if (cp.window !== match.window || cp.callerKey === match.from) continue;
        if (cp.authenticated && (cp.callerKey !== match.target || !speakers.some(key => cp.waitingOn.includes(key)))) continue;
        if (!match.wait && cp.waitingOn.length > 0) continue;
        answerPayload = { kind: "asked", by: match.from, words: match.words, window: match.window };
      } else {
        if (cp.callerKey !== match.target || !speakers.some((s) => cp.waitingOn.includes(s))) continue;
        if (match.askWindow !== undefined) {
          if (cp.window !== undefined && cp.window !== match.askWindow) continue;
        } else if (cp.window !== undefined) {
          continue;
        }
        const isAnswer = cp.tool === "ask_author" || (!match.wait && match.askWindow === undefined);
        if (isAnswer) {
          answerPayload = { kind: "answered", by: match.from, stretch: "", status: "done", words: match.words };
          abortReporter = true;
        } else {
          answerPayload = { kind: "asked", by: match.from, words: match.words, ...(match.askWindow !== undefined ? { window: match.askWindow } : {}) };
        }
      }
      const selected = speakers.find(key => cp.waitingOn.includes(key)) ?? match.from;
      const res = await this.#signalParked(record.id, record.conversationId, cp, selected, match,
        tx => tx.signal(record.id, SAID_SIGNAL, "said", answerPayload));
      if (res === "delivered") {
        interrupted.push(cp.callerKey);
        if (abortReporter && cp.reporterTaskId !== undefined) {
          await this.harness.abortTask(cp.reporterTaskId as TaskId, this.own).catch(() => undefined);
        }
      }
    }
    // Also interrupt a sleeping `listen` on `match.target` when someone asks it (`wait: true`), so `listen` never deadlocks waiting for a session or helper that is parked asking the listener.
    if (!denied && match.window === undefined && match.wait && match.target !== undefined && !interrupted.includes(match.target)) {
      for await (const record of this.#sleepingTools("caller", match.target)) {
        if (record.kind !== "pi.tool" || record.state.status !== "sleeping") continue;
        const toolState = record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
        if (toolState?.phase !== "parked" || !isParkedListenCheckpoint(toolState.checkpoint)) continue;
        const cp = toolState.checkpoint;
        if (cp.callerKey !== match.target) continue;
        if (cp.authenticated && (denied || interrupted.length)) break;
        if (cp.authenticated && (cp.from.length || cp.windows.length) &&
            !speakers.some(key => cp.from.includes(key)) && !(match.askWindow && cp.windows.includes(match.askWindow))) continue;
        const res = await this.#signalParked(record.id, record.conversationId, cp, match.from, match, tx => tx.signal(
          record.id,
          HEARD_SIGNAL,
          `heard:${cp.seq}`,
          { asked: { by: match.from, words: match.words, ...(match.askWindow !== undefined ? { window: match.askWindow } : {}) } },
        ));
        if (res === "delivered") interrupted.push(cp.callerKey);
      }
    }
    return interrupted;
  }

  /** Signals any live sleeping parked `say`/`ask_author` tool task waiting directly on `answer.by` (after early `asked`, with no new submission); returns signaled caller keys. */
  async answerDirectParkedSay(answer: DirectAnswer): Promise<SessionKey[]> {
    const signaled: SessionKey[] = [];
    for await (const record of this.#sleepingTools("target", answer.by)) {
      if (record.kind !== "pi.tool" || record.state.status !== "sleeping") continue;
      const toolState = record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
      if (toolState?.phase !== "parked" || !isParkedSayCheckpoint(toolState.checkpoint)) continue;
      const cp = toolState.checkpoint;
      if (cp.direct !== true || !cp.waitingOn.includes(answer.by)) continue;
      if ("off" in answer && cp.window !== undefined) continue;
      const payload =
        "off" in answer
          ? { kind: "off" as const, why: answer.off }
          : {
              kind: "answered" as const,
              by: answer.by,
              stretch: answer.stretch,
              status: answer.status,
              words: answer.words,
              ...(answer.why !== undefined && answer.why !== "" ? { why: answer.why } : {}),
              ...(answer.back === true ? { back: true } : {}),
            };
      const res = await this.#signalParked(record.id, record.conversationId, cp, answer.by, answer,
        tx => tx.signal(record.id, SAID_SIGNAL, "said", payload));
      if (res === "delivered") signaled.push(cp.callerKey);
    }
    return signaled;
  }

  /** Returns standing session keys with a parked `say` / `ask_author` task waiting on `by`. */
  async parkedWaitersOf(by: SessionKey): Promise<SessionKey[]> {
    const waiters: SessionKey[] = [];
    for await (const record of this.#sleepingTools("target", by)) {
      if (record.state.status !== "sleeping") continue;
      const toolState = record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
      if (toolState?.phase !== "parked" || !isParkedSayCheckpoint(toolState.checkpoint)) continue;
      if (toolState.checkpoint.authenticated && toolState.checkpoint.direct) continue;
      if (toolState.checkpoint.waitingOn.includes(by)) waiters.push(toolState.checkpoint.callerKey);
    }
    return waiters;
  }

  /** Signals `SAID_UPDATE` (`status`) on specific `rph.said` submissions whose `notify` points to a `SAID_REPORTER`. */
  async settleSaidSubmissions(
    submissionIds: readonly SubmissionId[],
    status: "limit" | "failed" | "stopped",
    options?: { words?: string; stretch?: string; why?: string; back?: boolean },
  ): Promise<void> {
    for (const subId of submissionIds) {
      const sub = await this.submitted(subId);
      if (sub?.notify === undefined) continue;
      await this.harness.signal(
        sub.notify.taskId,
        SAID_UPDATE,
        sub.notify.key,
        {
          action: "status",
          status,
          words: options?.words ?? "",
          ...(options?.stretch !== undefined ? { stretch: options.stretch } : {}),
          ...(options?.why !== undefined && options.why !== "" ? { why: options.why } : {}),
          ...(options?.back === true ? { back: true } : {}),
        },
        this.own,
      );
    }
  }

  /** Signals `SAID_UPDATE` (`status`) on any submission in `conversation`'s active run whose `notify` points to a `SAID_REPORTER` before aborting on limit/failure. */
  async signalRunStatus(conversation: ConversationId, status: "limit" | "failed" | "stopped", words = "", stretch?: string, why?: string, back?: boolean): Promise<void> {
    const live = await this.liveGeneration(conversation, this.own);
    if (live === undefined) return;
    await this.settleSaidSubmissions(live.inputs, status, { words, ...(stretch !== undefined ? { stretch } : {}), ...(why !== undefined ? { why } : {}), ...(back === true ? { back: true } : {}) });
  }

  /** Waits briefly for any active (non-sleeping) `rph.said` reporter tasks on `conversation` to finish committing late answers. */
  async waitForReadyReporters(conversation: ConversationId): Promise<void> {
    for (let step = 0; step < 50; step += 1) {
      const inspection = await this.harness.inspect(this.own);
      const active = inspection.tasks.filter(
        (task) => task.record.kind === SAID && task.record.conversationId === conversation && (task.record.state.status === "pending" || task.record.state.status === "running"),
      );
      if (active.length === 0) return;
      await Bun.sleep(2);
    }
  }

  /** Signals `HEARD_SIGNAL` (`rph.heard`) on listeners that are polling or parked on this seat. */
  async notifyHeard(options?: { waitForTask?: TaskId; excludeTaskId?: TaskId; onlyOpenBusy?: boolean }): Promise<void> {
    if (options?.waitForTask !== undefined) {
      for (let step = 0; step < 50; step += 1) {
        if (this.#closing) return;
        const current = await this.harness.getTask(options.waitForTask, this.own);
        if (current === undefined || current.state.status !== "running") break;
        await Bun.sleep(2);
      }
    }
    if (this.#closing) return;
    const inspection = await this.harness.inspect(this.own);
    for (const task of inspection.tasks) {
      if (options?.excludeTaskId !== undefined && task.record.id === options.excludeTaskId) continue;
      if (task.record.kind !== "pi.tool") continue;
      const seq = heardSequence(task.record, options?.onlyOpenBusy);
      if (seq !== undefined) await this.harness.signal(task.record.id, HEARD_SIGNAL, `heard:${seq}`, {}, this.own);
    }
  }

  /** Returns caller keys currently sleeping in parked `listen` or `say` tool tasks on this seat. */
  async parkedStates(): Promise<{ listening: Set<SessionKey>; waitingOn: Map<SessionKey, Set<SessionKey>> }> {
    const listening = new Set<SessionKey>();
    const waitingOn = new Map<SessionKey, Set<SessionKey>>();
    if (this.#closing) return { listening, waitingOn };
    const inspection = await this.harness.inspect(this.own);
    for (const task of inspection.tasks) {
      if (task.record.kind !== "pi.tool" || task.record.state.status !== "sleeping") continue;
      const toolState = task.record.state.checkpoint as { phase?: unknown; checkpoint?: unknown } | undefined;
      if (toolState?.phase !== "parked") continue;
      if (isParkedListenCheckpoint(toolState.checkpoint)) {
        listening.add(toolState.checkpoint.callerKey);
      } else if (isParkedSayCheckpoint(toolState.checkpoint)) {
        let targets = waitingOn.get(toolState.checkpoint.callerKey);
        if (targets === undefined) {
          targets = new Set();
          waitingOn.set(toolState.checkpoint.callerKey, targets);
        }
        for (const key of toolState.checkpoint.waitingOn) targets.add(key);
      }
    }
    return { listening, waitingOn };
  }

  /** Omits any placed `rph.said` entries in `conversation`'s active context whose `data.id` is in `itemIds`. */
  async omitHeardSaid(conversation: ConversationId, itemIds: readonly string[]): Promise<void> {
    if (itemIds.length === 0) return;
    const wanted = new Set(itemIds);
    const handle = await this.#conversation(conversation, this.own);
    const view = await handle.context(this.own);
    const toOmit: EntryId[] = [];
    view.entries.forEach((entry, idx) => {
      if (entry.kind !== SAID || (view.contributions[idx]?.length ?? 0) === 0) return;
      const data = saidDataOf(entry);
      if (data !== undefined && wanted.has(data.id)) toOmit.push(entry.id);
    });
    if (toOmit.length > 0) await this.omitEntries(conversation, toOmit, this.own);
  }

  /**
   * Gives a message to a loop's agent while it works, as Pi's input placed as an entry of its own
   * (`rph.input`, `as`), stored at once and after any given before it, so that a crash before a
   * request carries it leaves it queued for the next run: a steer steers the run under way (one
   * given while none is waits for the next run's start), a follow-up (`passive`) waits for the next
   * run, or for its run's answer to take it back (`withdraw`). A message only an input can carry is
   * a user's; any other, or one that cannot be stored (reported), is placed by the next gate.
   */
  input(loop: SeatWork, message: Message, as: string, passive = as === "follow-up"): Promise<{ id: SubmissionId; passive: boolean } | undefined> {
    if (message.role !== "user") return Promise.resolve(undefined);
    const before = this.#queued.get(loop.conversation) ?? Promise.resolve();
    const entry = { kind: INPUT, data: { as } };
    const waiting = { type: "input" as const, content: message.content, startsRun: false as const, onAbort: "keep" as const, entry };
    // Stored under the seat's own context: a message given is kept whatever its giver does next.
    const written = this.activity?.begin("pendingWrites");
    const admitted = before.then(async () => {
      await this.#ready.get(loop);
      const handle = await this.#conversation(loop.conversation, this.own);
      if (passive) return { id: (await handle.submit(waiting, this.own)).id, passive: true };
      try {
        return { id: (await handle.submit({ type: "input", content: message.content, whenBusy: "steer", whenIdle: "reject", onAbort: "keep", entry }, this.own)).id, passive: false };
      } catch (error) {
        if (!(error instanceof ConversationIdle)) throw error;
        return { id: (await handle.submit(waiting, this.own)).id, passive: true };
      }
    });
    const settled = admitted.finally(written).catch((error: unknown) => {
      this.#report({ kind: "storage_failed", error });
      return undefined;
    });
    // The runner can still carry a failed input at the gate. That is not a durable admission.
    this.#queued.set(loop.conversation, admitted.then(() => undefined, (error: unknown) => ({ error })));
    return settled;
  }

  /** Where Pi has a submission of the seat's now: queued, placed (its entry), or settled. */
  async submitted(id: SubmissionId): Promise<SubmissionRecord | undefined> {
    return (await this.harness.submission(id, this.own))?.status(this.own);
  }

  /** Takes a queued input back from Pi: `aborted` where it was still queued, and so is no longer Pi's to place. */
  async withdraw(id: SubmissionId): Promise<"aborted" | "already_placed" | "settled" | undefined> {
    return (await this.harness.submission(id, this.own))?.abort(this.own);
  }

  /** Measures storage footprint directly without rejecting on passive queued inbox submissions (for `SessionsApi.forget({ plan: true })`). */
  async planFootprint(
    ids: readonly ConversationId[],
    documents: readonly SessionDocumentAddress[],
  ): Promise<{ conversations: number; entries: number; bytes: number } | undefined> {
    if (this.#storage.footprint === undefined) return undefined;
    const all: { id: ConversationId; owner?: { conversationId: ConversationId }; parent?: { conversationId: ConversationId; at: EntryId } }[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await this.harness.commit((tx) => tx.scanConversations({}, 500, cursor), this.own);
      all.push(...page.items);
      if (page.next === undefined) break;
      cursor = page.next;
    }
    const going = new Set(ids);
    for (const record of all) if (record.owner !== undefined && going.has(record.owner.conversationId)) going.add(record.id);
    const keep = new Map<ConversationId, EntryId>();
    const need = (id: ConversationId, at: EntryId): void => {
      const cur = keep.get(id);
      keep.set(id, cur === undefined || at > cur ? at : cur);
    };
    for (const record of all) if (!going.has(record.id) && record.parent !== undefined && going.has(record.parent.conversationId)) need(record.parent.conversationId, record.parent.at);
    for (const record of [...all].reverse()) {
      const through = keep.get(record.id);
      if (through !== undefined && going.has(record.id) && record.parent !== undefined && going.has(record.parent.conversationId)) need(record.parent.conversationId, through < record.parent.at ? through : record.parent.at);
    }
    const removals = [...going].map((id) => {
      const keepThrough = keep.get(id);
      return keepThrough !== undefined ? { id, keepThrough } : { id };
    });
    const fp = await this.#storage.footprint(removals, this.own, documents);
    return { conversations: fp.conversations, entries: fp.entries, bytes: fp.bytes };
  }

  /** Waits for pending submissions. A busy talk captures its own submission synchronously and needs its actual verdict. */
  async queued(conversation: ConversationId, context: Context, requireStored = false): Promise<void> {
    const result = await awaitWithContext(this.#queued.get(conversation) ?? Promise.resolve(), context);
    if (requireStored && result !== undefined) throw result.error;
  }

  /**
   * Stores a message for the conversation's agent that begins a run of its own (a talk's message), as
   * Pi's input that waits for its next run (`as: "message"`), before any run of it: a stop, a failure
   * or a crash before a run takes it leaves it queued, and the next run of it places it first.
   * Settles once it is stored; `context` bounds the wait, and the message is stored under the seat's
   * own whoever stops waiting.
   */
  async give(conversation: ConversationId, message: Message, context: Context): Promise<void> {
    if (message.role !== "user") throw new Error("Only a user's message begins a run of its own.");
    const before = this.#queued.get(conversation) ?? Promise.resolve();
    const written = this.activity?.begin("pendingWrites");
    const stored = before.then(async () => {
      const handle = await this.#conversation(conversation, this.own);
      await handle.submit({ type: "input", content: message.content, startsRun: false, onAbort: "keep", entry: { kind: INPUT, data: { as: "message" } } }, this.own);
    });
    this.#queued.set(
      conversation,
      stored.finally(written).catch(() => undefined),
    );
    await awaitWithContext(stored, context);
  }

  /**
   * Passes over every message given to the conversation's agent that began a run no answer took (a
   * talk's message whose start was refused for its size: `tooLarge`, what its request came to and its
   * model's room): one still queued is taken back and written as an entry of its own, as Pi would
   * have placed it, and each is left out of the context by an edit (`PASSED`), so no later run takes
   * it; each stays in the conversation as it was given. Settles once that is stored; `context`
   * bounds the wait.
   */
  async passOver(conversation: ConversationId, tooLarge: { size: number; room: number }, context: Context): Promise<void> {
    await this.queued(conversation, context);
    const stored = (async () => {
      const handle = await this.#conversation(conversation, this.own);
      for (const item of (await this.harness.snapshot(InboxDoc, conversation, this.own))?.items ?? []) {
        if (item.mode === "write" || givenAs(item.entry) !== "message" || (await this.withdraw(item.id)) !== "aborted") continue;
        const written = await handle.submit({ type: "write", entry: { kind: INPUT, model: [{ role: "user", content: item.content as UserMessage["content"], timestamp: Date.now() }], data: { as: "message" } } }, this.own);
        await written.status(this.own);
      }
      const view = await handle.context(this.own);
      // The last answer the agent gave: one that failed or was cut off answered nothing (the answer a refused start ends in among them).
      const answered = view.entries.findLastIndex((entry) => {
        const message = entry.kind === AssistantEntry.kind ? entry.model?.[0] : undefined;
        return message?.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted";
      });
      const passed = view.entries.slice(answered + 1).filter((entry) => entry.kind === INPUT && givenAs(entry) === "message");
      if (passed.length === 0) return;
      const entry = await handle.submit({ type: "write", entry: { kind: PASSED, edits: passed.map((one) => ({ target: one.id, action: "omit" as const })), data: { size: tooLarge.size, room: tooLarge.room } } }, this.own);
      await entry.status(this.own);
    })();
    await awaitWithContext(stored, context);
  }

  /**
   * Whether the conversation's agent owes an answer: Pi keeps an input queued for it, or its work
   * ends in a message no answer came after (a run halted at a limit before the request that would
   * have carried it, or failed first; an answer that ended in a failure or was cut off is none).
   */
  async owed(conversation: ConversationId, context: Context): Promise<boolean> {
    await this.queued(conversation, context);
    if (((await this.harness.snapshot(InboxDoc, conversation, context))?.items ?? []).some((item) => item.mode !== "write")) return true;
    const handle = await this.#conversation(conversation, context);
    const now = await handle.context(context);
    if (earlier(now) && unplaced(await entriesOf(handle, context)).length > 0) return true;
    for (const message of (earlier(now) ? rebuilt(await entriesOf(handle, context)) : laidWork(now)).toReversed()) {
      if (message.role === "system" || (message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted"))) continue;
      return message.role === "user";
    }
    return false;
  }

  /**
   * Adopts a newly placed `pi.compaction` head entry into `loop`'s runner and window before `#gate`
   * and `sync`, so the runner's `#context` and `#pi.state.messages` match Pi's compacted context and
   * `compacted` is queued for the first request actually carrying it (`Q3`, `Q11`).
   */
  async adoptCompaction(loop: SeatWork): Promise<void> {
    const handle = await this.#conversation(loop.conversation, this.own);
    const view = await handle.context(this.own);
    if (view.head?.kind !== CompactionEntry.kind) return;
    const headId = view.head.id as number;
    if (loop.adoptedHead === headId) return;
    const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
    const laid = requestLaid(view, { first: loop.openingFirst, keyOf: (key) => loop.keyOf(key), notices: loop.openingNotices(), ...(loop.inboxPart !== undefined ? { inbox: loop.inboxPart } : {}), words: loop.words() });
    const messages: Message[] = [];
    const sources: Source[] = [];
    laid.messages.forEach((message, i) => {
      const source = laid.sources[i];
      if (isSystemOnlyRecordMessage(message, source, entries)) return;
      messages.push(message);
      sources.push(source);
    });
    const saidEntries: { entryId: number; data: SaidData }[] = [];
    view.entries.forEach((entry, idx) => {
      if (entry.kind !== SAID || (view.contributions[idx]?.length ?? 0) === 0) return;
      const data = saidDataOf(entry);
      if (data !== undefined) saidEntries.push({ entryId: entry.id as number, data });
    });
    const startCount = fixedCount(view, { messages, sources });
    const fixed = messages.slice(0, startCount);
    const work = messages.slice(startCount);
    const rawData = view.head.data;
    const data: JsonObject = typeof rawData === "object" && rawData !== null && !Array.isArray(rawData) ? (rawData as JsonObject) : {};
    loop.adoptCompaction({ headId, fixed, work, data, saidEntries });
  }

  /** Computes the exact Pi `keepRecentTokens` and current Pi `estimateContext` for a net compaction cut (`4.51 (e)`). */
  #netCut(view: ContextView, plan: NetCompactPlan, loop: SeatWork): { keepRecentTokens: number; piEstimate: number } | undefined {
    const start = view.head === undefined ? 0 : 1;
    const isCandidate = (idx: number): boolean => {
      const first = view.contributions[idx]?.[0];
      return first !== undefined && (first.role === "user" || first.role === "assistant");
    };
    let cutIndex: number | undefined;
    for (let i = start; i < view.entries.length; i += 1) {
      const id = view.entries[i]!.id as number;
      if (!isCandidate(i)) continue;
      if (plan.firstKeptEntryId !== undefined) {
        if (id >= plan.firstKeptEntryId) {
          cutIndex = i;
          break;
        }
      } else if (plan.afterEntryId !== undefined) {
        if (id > plan.afterEntryId) {
          cutIndex = i;
          break;
        }
      }
    }
    if (cutIndex === undefined) {
      // Mid-work before `placeAfterGate` appends the current stretch's input: keep the incoming tail entry (`keepRecentTokens: 1`) so all entries currently in `view` up to `afterEntryId` are summarized.
      if (plan.mode !== "work" || plan.afterEntryId === undefined) return undefined;
      let hasAny = false;
      for (let i = start; i < view.entries.length; i += 1) {
        if ((view.contributions[i]?.length ?? 0) > 0) {
          hasAny = true;
          break;
        }
      }
      if (!hasAny) return undefined;
      const estimate = loop.estimate();
      let measured: Message | undefined;
      const after = view.head?.id ?? Number.NEGATIVE_INFINITY;
      for (let i = view.entries.length - 1; i >= 0 && measured === undefined; i -= 1) {
        if (view.entries[i]!.id <= after) continue;
        measured = (view.contributions[i] ?? []).findLast((m) => m.role === "assistant" && calculateContextTokens(m.usage) > 0);
      }
      const from = measured === undefined ? 0 : view.messages.lastIndexOf(measured) + 1;
      let piEstimate = measured !== undefined && measured.role === "assistant" ? calculateContextTokens(measured.usage) : 0;
      for (const m of view.messages.slice(from)) piEstimate += estimateMessageTokens(m, estimate);
      return { keepRecentTokens: 1, piEstimate: Math.max(1, piEstimate) };
    }
    if (cutIndex <= start) return undefined;
    let hasPrefix = false;
    for (let i = start; i < cutIndex; i += 1) {
      if ((view.contributions[i]?.length ?? 0) > 0) {
        hasPrefix = true;
        break;
      }
    }
    if (!hasPrefix) return undefined;
    const estimate = loop.estimate();
    const lastWork = plan.mode === "work" ? loop.laidNow().work.at(-1) : undefined;
    let lastUserIdx = -1;
    if (lastWork?.role === "user") {
      for (let i = view.contributions.length - 1; i > cutIndex; i -= 1) {
        if (view.contributions[i]?.[0]?.role === "user") {
          lastUserIdx = i;
          break;
        }
      }
    }
    let keepRecentTokens = 0;
    for (let i = cutIndex; i < view.contributions.length; i += 1) {
      let entryTokens = 0;
      for (const m of view.contributions[i] ?? []) entryTokens += estimateMessageTokens(m, estimate);
      if (i === lastUserIdx && lastWork !== undefined) {
        entryTokens = Math.max(entryTokens, estimateMessageTokens(lastWork, estimate));
      }
      keepRecentTokens += entryTokens;
    }
    // Mirror Pi Durable's `estimateContext(view, [], estimate)` so our temporary blocking threshold always triggers regardless of provider usage reporting.
    let measured: Message | undefined;
    const after = view.head?.id ?? Number.NEGATIVE_INFINITY;
    for (let i = view.entries.length - 1; i >= 0 && measured === undefined; i -= 1) {
      if (view.entries[i]!.id <= after) continue;
      measured = (view.contributions[i] ?? []).findLast((m) => m.role === "assistant" && calculateContextTokens(m.usage) > 0);
    }
    const from = measured === undefined ? 0 : view.messages.lastIndexOf(measured) + 1;
    let piEstimate = measured !== undefined && measured.role === "assistant" ? calculateContextTokens(measured.usage) : 0;
    for (const m of view.messages.slice(from)) piEstimate += estimateMessageTokens(m, estimate);
    return { keepRecentTokens: Math.max(1, keepRecentTokens), piEstimate: Math.max(1, piEstimate) };
  }

  /** Arms a blocking net compaction on Pi Durable for the next `GenerationTask.prepare` (`4.51 (e)`, mid-work). */
  async armNet(loop: SeatWork, plan: NetCompactPlan): Promise<boolean> {
    if (!loop.hasCompaction) return false;
    await this.#ready.get(loop);
    const handle = await this.#conversation(loop.conversation, this.own);
    const view = await handle.context(this.own);
    const cut = this.#netCut(view, plan, loop);
    if (cut === undefined) return false;
    const model = loop.configuredModel;
    if (model.contextWindow <= 0) return false;
    const agent = await handle.agent(this.own);
    const modelKey = agent.model !== undefined ? `${agent.model.provider}/${agent.model.modelId}` : `${model.provider}/${model.id}`;
    // Setting `reserveTokens = model.contextWindow` makes `blocking = 0` so Pi Durable's `thresholdCompaction` triggers blocking compaction immediately on this prepare, while `RunCompactor` still uses RPH's own reserve setting and `beforeCompact` restores the normal policy in `finally`.
    const reserveTokens = model.contextWindow;
    const policy: CompactionSettings = {
      enabled: true,
      reserveTokens,
      keepRecentTokens: cut.keepRecentTokens,
      backgroundTokens: 0,
      modelOverrides: { [modelKey]: { enabled: true, reserveTokens, keepRecentTokens: cut.keepRecentTokens, backgroundTokens: 0 } },
    };
    loop.setPendingNet(plan.info);
    await handle.configure({ compaction: policy }, this.own);
    return true;
  }

  /** Runs an idle net compaction on Pi Durable (`4.51 (e)`, at close) via `handle.compact("net")` and adopts the resulting `CompactionEntry`. */
  async compactNet(loop: SeatWork, plan: NetCompactPlan): Promise<boolean> {
    if (!loop.hasCompaction) return false;
    await this.#ready.get(loop);
    const handle = await this.#conversation(loop.conversation, this.own);
    const view = await handle.context(this.own);
    const cut = this.#netCut(view, plan, loop);
    if (cut === undefined) return false;
    const model = loop.configuredModel;
    const modelKey = `${model.provider}/${model.id}`;
    const normal = loop.compactionPolicy(model);
    const policy: CompactionSettings = {
      ...normal,
      enabled: true,
      keepRecentTokens: cut.keepRecentTokens,
      backgroundTokens: 0,
      modelOverrides: { [modelKey]: { enabled: true, keepRecentTokens: cut.keepRecentTokens, backgroundTokens: 0 } },
    };
    loop.setPendingNet(plan.info);
    await handle.configure({ compaction: policy }, this.own);
    try {
      const taskId = await handle.compact("net", this.own);
      await this.harness.waitForTask(taskId, this.own);
      await this.adoptCompaction(loop);
      return true;
    } finally {
      loop.setPendingNet(undefined);
      await handle.configure({ compaction: loop.compactionPolicy() }, this.own).catch(() => undefined);
    }
  }

  /** Watches a non-blocking (background) compaction task's write submission and emits `compaction_unplaced` if Pi drops it stale (`Q5`). */
  #watchBackgroundCompaction(taskId: TaskId, loop: SeatWork, before: number): void {
    void (async () => {
      try {
        const settledTask = await this.harness.waitForTask(taskId, this.own);
        const outcome = settledTask.state.outcome;
        if (outcome.status !== "completed") return;
        const result = outcome.result as { submissionId?: SubmissionId } | undefined;
        if (result?.submissionId === undefined) return;
        const sub = await this.harness.submission(result.submissionId, this.own);
        if (sub === undefined) return;
        const settled = await sub.wait(this.own);
        if (settled.status === "unanswered" && settled.reason === "stale") {
          loop.compactionUnplaced({ reason: "background", of: "run", before });
        }
      } catch {
        // Seat closed or cancelled while watching: nothing to emit.
      }
    })();
  }

  /**
   * Flushes an earlier-build carry (`rph.carried-work` under a fresh `pi.reset` head, plus baseline
   * `SystemEntry` and re-placed waking `rph.said` entries) at the first `beforeTurn` gate when an
   * `rph.said` submission woke the conversation before `Seat.run` could run `#begin`.
   */
  async syncCarry(loop: SeatWork): Promise<boolean> {
    const carry = this.#carryAtGate.get(loop);
    if (carry === undefined) return false;
    this.#carryAtGate.delete(loop);
    const context = this.own;
    const handle = await this.#conversation(loop.conversation, context);
    const keys = await loop.refreshOpening();
    const newKeys = loop.unpersistedOpeningKeys();
    if (newKeys !== undefined) {
      await this.harness.commit(async (tx) => {
        const doc = await tx.doc(SECTION_KEYS, loop.conversation);
        doc.keys = { ...doc.keys, ...newKeys };
      }, context);
      loop.markOpeningKeysPersisted(Object.keys(newKeys));
    }
    const sectionsExt = this.#sectionsOf(keys);
    if (this.#sectionExt.get(loop) !== sectionsExt.name) {
      const wraps = this.#wrapExt.get(loop);
      await handle.configure({ extensions: { add: wraps !== undefined ? [wraps, sectionsExt] : [sectionsExt] } }, context);
      this.#sectionExt.set(loop, sectionsExt.name);
    }
    const view = await handle.context(context);
    const live = await this.harness.snapshot(LiveDoc, loop.conversation, context);
    const liveFirst = live?.run?.first;
    const liveSaid = liveFirst !== undefined ? view.entries.filter((entry) => entry.kind === SAID && entry.id >= liveFirst) : [];
    const [head, ...carried] = carry.from === "carry" ? carriedDrafts(carry.entries) : carriedViewDrafts(carry.work);
    const fixed = loop
      .laidNow()
      .fixed.filter(isMessage)
      .map((message): EntryDraft => ({ kind: INPUT, model: [message], data: { fixed: true } }));
    const baseline = this.#baselineDraft(loop.openingBaseline(), await this.declared(loop));
    const drafts: EntryDraft[] = [];
    if (head !== undefined) drafts.push(head);
    if (loop.openingFirst) {
      if (baseline !== undefined) drafts.push(baseline);
      drafts.push(...fixed);
    } else {
      drafts.push(...fixed);
      if (baseline !== undefined) drafts.push(baseline);
    }
    drafts.push(...carried);
    for (const entry of liveSaid) {
      drafts.push({
        kind: SAID,
        ...(entry.model !== undefined ? { model: entry.model } : {}),
        ...(entry.data !== undefined ? { data: entry.data } : {}),
      });
    }
    if (drafts.length > 0) {
      await handle.commit(async (tx) => {
        for (const draft of drafts) await tx.appendEntry(handle.id, draft);
      }, context);
    }
    return drafts.length > 0;
  }

  /**
   * The gate's write (`SeatWork.gate`): what the runner's steps put in place in its request that
   * the record does not hold, written there as one change Pi places at the gate. Edits of the
   * entries whose messages it changed (`editsOf`), with how many messages at the front of the
   * context are the run's fixed context now (`fixed`, which an edit may have put in any entry) and
   * the window's state where it changed (`WINDOW`); and what stands after every entry, as entries of
   * their own (`rph.input`, `data.laid`: none of the work's own inputs). A handoff is no change
   * here: its call gave Pi's own (`LoopToolResult.handoff`). Whether anything was submitted.
   */
  async sync(loop: SeatWork): Promise<boolean> {
    const context = this.own;
    const handle = await this.#conversation(loop.conversation, context);
    // Refresh desired opening sections from the files and ensure the conversation's Pi `PromptSection`s match the current key set.
    const keys = await loop.refreshOpening();
    const newKeys = loop.unpersistedOpeningKeys();
    if (newKeys !== undefined) {
      await this.harness.commit(async (tx) => {
        const doc = await tx.doc(SECTION_KEYS, loop.conversation);
        doc.keys = { ...doc.keys, ...newKeys };
      }, context);
      loop.markOpeningKeysPersisted(Object.keys(newKeys));
    }
    const sectionsExt = this.#sectionsOf(keys);
    if (this.#sectionExt.get(loop) !== sectionsExt.name) {
      const wraps = this.#wrapExt.get(loop);
      await handle.configure({ extensions: { add: wraps !== undefined ? [wraps, sectionsExt] : [sectionsExt] } }, context);
      this.#sectionExt.set(loop, sectionsExt.name);
    }
    const view = await handle.context(context);
    // Ensure a baseline `SystemEntry` exists in the active range (after a handoff `pi.reset`, or on a conversation's very first run started by an `rph.said` input) before Pi runs `planSystemEntries`, so the cached opening/tools start holds.
    const headId = view.head?.id;
    let wroteBaseline = false;
    const hasBaseline = view.entries.some((entry, idx) => entry.kind === SystemEntry.kind && (headId === undefined || entry.id > headId) && view.contributions[idx]?.some((message) => message.role === "system") === true);
    if (!hasBaseline) {
      const omits = headId !== undefined ? view.entries.filter((entry) => entry.kind === SystemEntry.kind).map((entry) => entry.id as number) : undefined;
      const draft = this.#baselineDraft(loop.openingBaseline(), await this.declared(loop), omits);
      if (draft !== undefined) {
        await handle.submit({ type: "write", entry: draft }, context);
        wroteBaseline = true;
      }
    }
    const { record, wanted } = this.#compared(view, loop);
    const spans = spansBetween(record.messages, wanted);
    const held = loop.keptWindow();
    const kept = held && this.#windowChange(loop, held, view.entries);
    const placed = spans.length > 0 ? editsOf(view, record, spans) : { edits: [], appended: [] };
    const fixed = loop.laidNow().fixed.filter(sent).length;
    const data: JsonObject = { ...kept, ...(spans.length > 0 || fixed !== fixedCount(view, record) ? { fixed } : {}) };
    const wrote = placed.edits.length > 0 || Object.keys(data).length > 0;
    if (wrote) await handle.submit({ type: "write", entry: { kind: WINDOW, ...(placed.edits.length > 0 ? { edits: placed.edits } : {}), data } }, context);
    for (const message of placed.appended) await handle.submit({ type: "write", entry: { kind: INPUT, model: [message], ...(this.#written.has(message) ? {} : { data: { laid: true } }) } }, context);
    return wroteBaseline || wrote || placed.appended.length > 0;
  }

  readonly #windows = new WeakMap<SeatWork, { revision: string; sizes: JsonObject }>();

  #windowChange(loop: SeatWork, held: KeptHeld, entries: readonly EntryRecord[]) {
    const known = this.#windows.get(loop);
    const prior = held.sizesOnly && known && entries.findLast(isWindowState);
    const sizes = windowObject(held.state.sizes) ? held.state.sizes : {};
    const revision = randomUUID();
    // Only the exact preceding write of this loop can justify the fast
    // path. A branch, reset, undo or interrupted write misses the fence.
    const change = prior && known && prior.data.revision === known.revision
      ? { ...(held.at !== undefined && { at: held.at }), sizesOnly: true, base: prior.id, sized: sizeDelta(known.sizes, sizes) }
      : windowChange(held, entries);
    this.#windows.set(loop, { revision, sizes: { ...sizes } });
    return { ...change, revision };
  }

  /** What a loop's window kept since the gate last wrote, kept alone in its conversation's record (a change after its last request, as its run ends). */
  async #keepWindow(loop: SeatWork): Promise<void> {
    const held = loop.keptWindow();
    if (!held) return;
    const handle = await this.#conversation(loop.conversation, this.own);
    const data = this.#windowChange(loop, held, (await handle.context(this.own)).entries);
    await handle.submit({ type: "write", entry: { kind: WINDOW, data } }, this.own);
  }

  // A legacy text may predate the active head. Walk the immutable prefix in
  // small pages, checkpointing offsets even for stretches with no new texts.
  // Only pointers survive the page. A cancelled reader never cancels a peer.
  async #locate(handle: Conversation, high: EntryId, needed: Set<string>, context: Context) {
    const id = handle.id;
    const before = await this.harness.snapshot(WINDOW_TEXTS, id, context);
    let through = before?.through ?? 0;
    const locations = { ...before?.locations };
    let dirty = new Map<string, number>();
    let slices = 0;
    while (through < high && [...needed].some(hash => !locations[hash])) {
      context.abortSignal?.throwIfAborted();
      const page = await handle.entries({ order: "ascending", minEntryId: (through + 1) as EntryId, maxEntryId: high }, 4, undefined, context);
      for (const entry of page.items) {
        for (const [hash, text] of textsIn([entry])) {
          if (locations[hash] || createHash("sha256").update(text).digest("hex") !== hash) continue;
          locations[hash] = entry.id;
          dirty.set(hash, entry.id);
        }
      }
      through = page.next ? page.items.at(-1)!.id : high;
      if (!this.readOnly && (++slices >= 16 || through >= high || [...needed].every(hash => locations[hash]))) {
        await this.harness.commit(async tx => {
          const doc = await tx.doc(WINDOW_TEXTS, id);
          for (const [hash, at] of dirty) doc.locations[hash] = at;
          doc.through = Math.max(through, doc.through);
        }, context);
        dirty.clear();
        slices = 0;
      }
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    return locations;
  }

  async #selectedTexts(handle: Conversation, entries: readonly EntryRecord[], state: JsonObject, high: EntryId, context: Context) {
    const needed = new Set<string>();
    for (const item of Array.isArray(state.things) ? state.things : []) {
      if (windowObject(item) && typeof item.textHash === "string") needed.add(item.textHash);
    }
    const texts = new Map<string, string>();
    const take = (entry: EntryRecord) => {
      for (const [hash, text] of textsIn([entry])) {
        if (needed.has(hash) && createHash("sha256").update(text).digest("hex") === hash) {
          texts.set(hash, text);
          needed.delete(hash);
        }
      }
    };
    for (let i = entries.length - 1; i >= 0 && needed.size; i--) if (entries[i]!.id <= high) take(entries[i]!);
    if (!needed.size) return texts;
    const id = handle.id;
    let locations: Record<string, number>;
    if (this.readOnly) locations = await this.#locate(handle, high, needed, context);
    else {
      for (;;) {
        context.abortSignal?.throwIfAborted();
        const other = this.#locating.get(id);
        if (other) { await other; continue; }
        const scan = this.#locate(handle, high, needed, this.own);
        const waiting = scan.then(() => {});
        this.#locating.set(id, waiting);
        try { await waiting; locations = await scan; } finally { this.#locating.delete(id); }
        break;
      }
    }
    for (const at of new Set([...needed].map(hash => locations[hash]))) {
      if (!at || at > high) continue;
      const entry = (await handle.entries({ minEntryId: at as EntryId, maxEntryId: at as EntryId }, 1, undefined, context)).items[0];
      if (entry) take(entry);
    }
    return texts;
  }

  /**
   * The window an agent's work kept in its conversation's record (`WINDOW`), in its context as it
   * stands: the newest, or with `upTo`, as it stood at that point of the work (the newest kept at a
   * point not past it that changed the window, with the sizes its answers were first counted at; none
   * where it changed at none). None where the record keeps none. Each text it names is read from
   * where the record wrote it (`keptState`).
   */
  async windowKept(conversation: ConversationId, upTo: number | undefined, context: Context): Promise<KeptWindow | undefined> {
    const handle = await this.#conversation(conversation, context);
    const view = await handle.context(context);
    const entries = view.entries;
    const newest = entries.findLast(isWindowState);
    if (!newest) return;
    // A compaction can put the checkpoint just outside the active head.
    // Follow only the named, strictly older links visible on this branch.
    const byId = new Map(entries.map(entry => [Number(entry.id), entry]));
    let first = newest;
    while (windowObject(first.data) && typeof first.data.base === "number") {
      const at = first.data.base as EntryId;
      if (at >= first.id) throw new Error("Invalid window checkpoint order");
      const prior = byId.get(at) ?? (await handle.entries({ minEntryId: at, maxEntryId: at }, 1, undefined, context)).items[0];
      if (!prior || !isWindowState(prior)) throw new Error(`Missing window checkpoint ${at}`);
      byId.set(at, prior);
      first = prior;
    }
    const last = windowState(newest, byId);
    const sizes = last.sizes as KeptWindow["sizes"];
    const selected = upTo === undefined || (Number(newest.data.at) || 0) <= upTo ? newest :
      entries.findLast(entry => isWindowState(entry) && !entry.data.sizesOnly && (Number(entry.data.at) || 0) <= upTo);
    if (!selected) return sizes ? { things: [], sizes } : undefined;
    const state = selected === newest ? last : windowState(selected, byId);
    const texts = await this.#selectedTexts(handle, entries, state, newest.id, context);
    const restored = keptState({ kept: state }, texts);
    return selected === newest || !sizes ? restored : { ...restored, sizes: { ...sizes, ...restored.sizes } };
  }

  /**
   * The request a loop's next call sends: Pi's context of its conversation, laid directly from Pi's
   * baseline `SystemEntry` and section updates (`requestLaid`). Non-system messages are verified
   * against the runner's `fixed + work` (a difference left is a fault of the harness's) and sent as
   * the runner's own message references so WeakMaps and `requestTokens` identity hold; the baseline
   * opening and section updates are memoized per entry so their object identity holds too.
   */
  async laid(loop: SeatWork): Promise<Message[]> {
    const view = await (await this.#conversation(loop.conversation, this.own)).context(this.own);
    const { laid, entries, record, wanted } = this.#compared(view, loop);
    const spans = spansBetween(record.messages, wanted);
    const first = spans[0];
    if (first !== undefined) throw new Error(`The request laid from the conversation's record differs from the agent's work at message ${first.from} of ${record.messages.length}: the record holds ${JSON.stringify(record.messages.slice(first.from, first.to)).slice(0, 400)}, the work ${JSON.stringify(first.messages).slice(0, 400)}.`);
    const out: Message[] = [];
    let regular = 0;
    let sawOpening = false;
    laid.messages.forEach((message, i) => {
      const source = laid.sources[i];
      if (source === undefined && message.role === "system") {
        sawOpening = true;
        const opening = loop.memoOpening(message, loop.openingFirst ? undefined : (m) => void placed(m, "opening"));
        if (opening !== undefined) out.push(opening);
        return;
      }
      if (source !== undefined && "entry" in source && message.role === "system" && (entries.get(source.entry)?.kind === SystemEntry.kind || isEmptyToolSystem(message))) {
        out.push(loop.memoUpdate(source.entry as number, message, (m) => void madeAs(m, "reminder")));
        return;
      }
      const next = wanted[regular];
      regular += 1;
      if (next !== undefined) out.push(next);
    });
    if (!sawOpening) loop.memoOpening(undefined);
    return out;
  }

  /** Pi's context laid via `requestLaid`, the non-`SystemEntry` messages (`record`), and what the runner holds there now (`wanted`). */
  #compared(view: ContextView, loop: SeatWork): { laid: LaidRequest; entries: Map<EntryId, EntryRecord>; record: LaidRequest; wanted: Message[] } {
    const now = loop.laidNow();
    const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
    const laid = requestLaid(view, { first: loop.openingFirst, keyOf: (key) => loop.keyOf(key), notices: loop.openingNotices(), ...(loop.inboxPart !== undefined ? { inbox: loop.inboxPart } : {}), words: loop.words() });
    const messages: Message[] = [];
    const sources: Source[] = [];
    laid.messages.forEach((message, i) => {
      const source = laid.sources[i];
      if (isSystemOnlyRecordMessage(message, source, entries)) return;
      messages.push(message);
      sources.push(source);
    });
    return { laid, entries, record: { messages, sources }, wanted: alignToolResults([...now.fixed, ...now.work].filter(sent)) };
  }

  /** The conversations of the seat with a run under way: what a reopen finds cut off, which their agents' loops go on with (`WorkInput.resume`). */
  async live(context: Context): Promise<ConversationId[]> {
    const inspection = await this.harness.inspect(context);
    const ids = new Set<ConversationId>();
    for (const task of inspection.tasks) if (task.record.kind === "pi.generation") ids.add(task.record.conversationId);
    return [...ids];
  }

  /** The calls of `conversation` whose tasks a run of it still works on (one a restart left waiting on the owner's word): a run gone on with whole answers none of them as cut off, as each goes on to its own answer. */
  async callsUnderWay(conversation: ConversationId, context: Context): Promise<Set<string>> {
    const calls = new Set<string>();
    for (const task of (await this.harness.inspect(context)).tasks) {
      if (task.record.kind !== "pi.tool" || task.record.conversationId !== conversation) continue;
      const input = task.record.input as { kind?: unknown; callId?: unknown };
      if (input.kind === "model" && typeof input.callId === "string") calls.add(input.callId);
    }
    return calls;
  }

  /** What a call of the tool being run starts beneath itself: a conversation of its own, owned by the call, so that a stop of the caller reaches it. With `slot`, reuses the conversation recorded for that slot so parallel slots never collide and replays stay idempotent. None outside a seat's tool call. */
  async child(slot?: number): Promise<ConversationId | undefined> {
    const call = this.#call();
    if (call === undefined) return undefined;
    if (slot !== undefined) {
      const known = await call.api.memo<number>(`rph.child.${slot}`, call.context);
      if (known !== undefined) return known as ConversationId;
    }
    const id = await call.api.commit(async (tx) => (await tx.createConversation({ ownership: { kind: "task", taskId: call.api.taskId } })).id, call.context);
    if (slot !== undefined) return (await call.api.memo<number>(`rph.child.${slot}`, id as number, call.context)) as ConversationId;
    return id;
  }

  async #forkPoint(call: Call, callId: string, memo?: { conversation: number; reporter?: number }) {
    const caller = call.loop.conversation;
    const input = await call.api.commit(async tx => {
      const task = await tx.task(call.api.taskId);
      if (task?.kind !== "pi.tool" || task.conversationId !== caller) return;
      const source = task.input as unknown as ToolTaskInput;
      if (source.kind !== "model" || source.callId !== callId) return;
      if (memo) {
        const child = await tx.conversation(memo.conversation as ConversationId);
        if (child?.parent?.conversationId !== caller || child.parent.at !== source.assistant ||
            child.owner?.conversationId !== caller || child.owner.taskId !== (memo.reporter ?? task.id)) return;
      }
      return source;
    }, call.context);
    if (!input) return;
    return call.fork ??= (async () => {
      const issued = (message: Message) => message.role === "assistant" &&
        message.content.some(part => part.type === "toolCall" && part.id === callId);
      const messages = call.loop.state.messages.filter(message => !isEmptyAnswer(message));
      const index = messages.findLastIndex(issued);
      if (index < 0) return;
      // A matching durable fork already witnesses the cutoff. Otherwise verify Pi's
      // exact submission, without searching inherited history by a reusable call id.
      if (!memo) {
        const entry = await call.api.commit(tx => tx.entry(input.assistant), call.context);
        if (entry?.conversationId !== caller || entry.kind !== "pi.assistant" || !entry.model?.some(issued)) return;
      }
      return { at: input.assistant, work: messages.slice(0, index + 1) };
    })();
  }

  /**
   * A fork of the caller of the tool being run, at the answer that made the call `callId`, owned by
   * that call: it sees the caller's entries up to that answer without a copy of them. With the
   * caller's work up to and with that answer, which it starts from. With `slot`, reuses the
   * conversation recorded for that slot. None outside a seat's tool call.
   */
  async fork(callId: string, slot?: number): Promise<{ conversation: ConversationId; work: Message[] } | undefined> {
    const call = this.#call();
    if (call === undefined) return undefined;
    const caller = call.loop;
    const known = slot === undefined ? undefined : await call.api.memo<number>(`rph.child.${slot}`, call.context);
    const point = await this.#forkPoint(call, callId, known === undefined ? undefined : { conversation: known });
    if (!point) return;
    if (known !== undefined) return { conversation: known as ConversationId, work: point.work.slice() };
    const conversation = await call.api.commit(async (tx) => (await tx.forkConversation(caller.conversation, point.at, { ownership: { kind: "task", taskId: call.api.taskId } })).id, call.context);
    const kept = slot !== undefined ? ((await call.api.memo<number>(`rph.child.${slot}`, conversation as number, call.context)) as ConversationId) : conversation;
    return { conversation: kept, work: point.work.slice() };
  }

  async #sameHelper(memo: { conversation: number; reporter: number }, input: HelperReporterInput, context: Context) {
    return this.harness.commit(async tx => {
      const task = await tx.task(memo.reporter as TaskId);
      const prior = task && reporterInput(task);
      return !!task && prior?.requestId === input.requestId && prior.callId === input.callId &&
        prior.callerConversation === input.callerConversation && prior.agent.id === input.agent.id &&
        await helperOf(tx, task) === memo.conversation;
    }, context);
  }

  /**
   * A `wait: false` helper conversation owned by a conversation-scoped background `rph.helper` task
   * on the caller's session conversation: outlasts both the tool call and the caller's piece, and
   * survives restarts. Idempotent by `slot` via tool memo. None outside a seat's tool call.
   */
  async asyncChild(input: HelperReporterInput, slot?: number): Promise<{ conversation: ConversationId; reporterTaskId: TaskId } | undefined> {
    const call = this.#call();
    if (call === undefined) return undefined;
    if (call.loop.conversation !== input.callerConversation) return undefined;
    if (slot !== undefined) {
      const known = await call.api.memo<{ conversation: number; reporter: number }>(`rph.async.${slot}`, call.context);
      if (known !== undefined && !(await this.#sameHelper(known, input, call.context))) return;
      if (known !== undefined) return { conversation: known.conversation as ConversationId, reporterTaskId: known.reporter as TaskId };
    }
    const made = await call.api.commit(async (tx) => {
      const reporterTaskId = await tx.createTask(HELPER_REPORTER, input, {
        ownership: { kind: "conversation" },
        background: true,
        abandonOnRestart: false,
      });
      const owned = await tx.createConversation({ ownership: { kind: "task", taskId: reporterTaskId } });
      return { conversation: owned.id, reporterTaskId };
    }, call.context);
    if (slot !== undefined) {
      const kept = await call.api.memo<{ conversation: number; reporter: number }>(
        `rph.async.${slot}`,
        { conversation: made.conversation as number, reporter: made.reporterTaskId as number },
        call.context,
      );
      return { conversation: kept.conversation as ConversationId, reporterTaskId: kept.reporter as TaskId };
    }
    return made;
  }

  /**
   * A `wait: false` fork of the caller's conversation at the answer that made `callId`, owned by a
   * conversation-scoped background `rph.helper` task so it outlasts the tool call and piece.
   * Idempotent by `slot` via tool memo. None outside a seat's tool call.
   */
  async asyncFork(callId: string, input: HelperReporterInput, slot?: number): Promise<{ conversation: ConversationId; reporterTaskId: TaskId; work: Message[] } | undefined> {
    const call = this.#call();
    if (call === undefined || call.loop.conversation !== input.callerConversation || input.callId !== callId) return undefined;
    const caller = call.loop;
    const known = slot === undefined ? undefined : await call.api.memo<{ conversation: number; reporter: number }>(`rph.async.${slot}`, call.context);
    if (known && !await this.#sameHelper(known, input, call.context)) return;
    const point = await this.#forkPoint(call, callId, known);
    if (!point) return;
    if (known) return { conversation: known.conversation as ConversationId, reporterTaskId: known.reporter as TaskId, work: point.work.slice() };
    const made = await call.api.commit(async (tx) => {
      const reporterTaskId = await tx.createTask(HELPER_REPORTER, input, {
        ownership: { kind: "conversation" },
        background: true,
        abandonOnRestart: false,
      });
      const owned = await tx.forkConversation(caller.conversation, point.at, { ownership: { kind: "task", taskId: reporterTaskId } });
      return { conversation: owned.id, reporterTaskId };
    }, call.context);
    if (slot !== undefined) {
      const kept = await call.api.memo<{ conversation: number; reporter: number }>(
        `rph.async.${slot}`,
        { conversation: made.conversation as number, reporter: made.reporterTaskId as number },
        call.context,
      );
      return { conversation: kept.conversation as ConversationId, reporterTaskId: kept.reporter as TaskId, work: point.work.slice() };
    }
    return { ...made, work: point.work.slice() };
  }

  /** Whether a run of this process currently holds `conversation` taken up. */
  isTaken(conversation: ConversationId): boolean {
    return this.#taken.has(conversation);
  }

  compareWork(owner: Parameters<SeatDatabase["compareWork"]>[0], query: import("./work-observation").Comparison) {
    if (this.closing || this.readOnly || !(this.#db instanceof SeatDatabase)) return "unknown";
    const locator = query.kind === "placement" ? query.locator : undefined;
    const arm = locator?.conversation && this.#arms.get(locator.conversation as ConversationId);
    const gate = arm && arm.signal === TAKEN_UP && arm.task === locator?.generationTask && arm.claimed === locator.input
      ? arm.gate : undefined;
    return this.#db.compareWork(owner, query, gate);
  }

  // Called at the Stop reservation after the writer matched LiveDoc, the
  // generation and its placed input. Only this opening can witness the key.
  activeTalk(conversation: ConversationId, task: TaskId, input: SubmissionId, run: string, agent: AgentRef) {
    const loop = this.#loops.get(conversation);
    const active = () => !!loop && this.#owns(loop, input) && !this.#parks.has(conversation) &&
      !this.#arms.has(conversation) && loop.stamp?.run === run && isDeepStrictEqual(loop.stamp.agent, agent);
    return !!this.#recovery && active() && this.#authority({ kind: "generation", conversation, task }) === "owned" && active();
  }

  /** All live (non-terminal) `rph.helper` tasks on this seat (optionally filtered to those owned by `conversation`). */
  async activeHelpers(conversation?: ConversationId, context: Context = this.own): Promise<{ taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }[]> {
    const out: { taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }[] = [];
    for await (const candidate of activeTasks(this.harness, context, HELPER, conversation)) {
      const item = await this.harness.commit(async tx => {
        const task = await tx.task(candidate.id);
        if (!task || task.conversationId !== candidate.conversationId || task.state.status === "terminal" ||
            task.state.status === "completing" || task.memos?.["rph.reported"] === true) return;
        const input = reporterInput(task);
        if (!input) return;
        const helperConversation = await helperOf(tx, task);
        if (helperConversation !== undefined) return { taskId: task.id, helperConversation, input };
      }, context);
      if (item) out.push(item);
    }
    return out;
  }

  /** Aborts live `rph.helper` tasks matching `filter` (by owner conversation and/or turn); Pi cascades each abort to the helper's conversation. */
  async abortHelpers(filter: { conversation?: ConversationId; turn?: string; taskId?: TaskId }, context: Context = this.own): Promise<void> {
    const active = await this.activeHelpers(filter.conversation, context);
    for (const item of active) {
      if (filter.taskId !== undefined && item.taskId !== filter.taskId) continue;
      if (filter.turn !== undefined && item.input.turn !== filter.turn) continue;
      await this.harness.abortTask(item.taskId, context).catch(() => undefined);
    }
  }

  /** The leading fixed-context messages of `conversation` as Pi's context holds them (a helper's brief or a fork's inherited fixed context), for reconstructing a resumed helper's runner after a restart. */
  async fixedContext(conversation: ConversationId, context: Context): Promise<Message[]> {
    const handle = await this.#conversation(conversation, context);
    const view = await handle.context(context);
    const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
    const laid = requestLaid(view, { first: true, keyOf: () => undefined, notices: undefined, words: {} });
    const nonSystem = laid.messages.flatMap((message, at) => {
      const source = laid.sources[at];
      if (isSystemOnlyRecordMessage(message, source, entries)) return [];
      return [{ message, source }];
    });
    const fixed = fixedCount(view, { messages: nonSystem.map(({ message }) => message), sources: nonSystem.map(({ source }) => source) });
    return nonSystem.slice(0, fixed).map(({ message }) => message);
  }

  /** Whether `conversation` has a live generation run under way (`pi.live.run`). */
  async isLive(conversation: ConversationId, context: Context): Promise<boolean> {
    return (await this.harness.snapshot(LiveDoc, conversation, context))?.run !== undefined;
  }

  /** Live tool tasks of `conversation` that are parked (`phase: "parked"`, sleeping or waking) with a JSON checkpoint. */
  async parkedTasks(conversation: ConversationId, context: Context): Promise<{ taskId: TaskId; callId: string; checkpoint: JsonObject }[]> {
    const out: { taskId: TaskId; callId: string; checkpoint: JsonObject }[] = [];
    for await (const record of activeTasks(this.harness, context, "pi.tool", conversation)) {
      if (record.abortRequested) continue;
      const task = { record };
      const cp = task.record.state.checkpoint as { phase?: unknown; replay?: unknown; checkpoint?: unknown } | undefined;
      const isParked = cp?.phase === "parked" || (cp?.phase === "execute" && cp.replay === "safe");
      if (!isParked || typeof cp?.checkpoint !== "object" || cp.checkpoint === null || Array.isArray(cp.checkpoint)) continue;
      const input = task.record.input as { kind?: unknown; callId?: unknown; call?: { id?: unknown } };
      const callId = input.kind === "nested" ? (typeof input.call?.id === "string" ? input.call.id : "") : typeof input.callId === "string" ? input.callId : "";
      out.push({ taskId: task.record.id, callId, checkpoint: cp.checkpoint as JsonObject });
    }
    return out;
  }

  /** Whether `conversation` has a live (non-terminal) `pi.tool` task executing `name`, whether parked, waking, or running. */
  async hasLiveTool(conversation: ConversationId, name: string, context: Context): Promise<boolean> {
    const inspection = await this.harness.inspect(context);
    for (const task of inspection.tasks) {
      if (task.record.kind !== "pi.tool" || task.record.conversationId !== conversation) continue;
      const status = task.record.state.status;
      if (status === "terminal" || status === "completing") continue;
      const input = task.record.input as { kind?: unknown; assistant?: unknown; callId?: unknown; call?: { name?: unknown } };
      if (input.kind === "nested") {
        if (input.call?.name === name) return true;
        continue;
      }
      if (input.kind === "model" && typeof input.assistant === "number" && typeof input.callId === "string") {
        const entry = await this.harness.commit((tx) => tx.entry(input.assistant as EntryId), context);
        const msg = entry?.model?.[0];
        if (msg?.role === "assistant" && Array.isArray(msg.content)) {
          for (const part of msg.content) {
            if (part.type === "toolCall" && part.id === input.callId && part.name === name) return true;
          }
        }
      }
    }
    return false;
  }

  /** Stores a helper stretch's final outcome on its conversation so a parked caller waking after a restart reads it without re-running the helper. */
  async saveOutcome(conversation: ConversationId, requestId: string, outcome: JsonObject): Promise<void> {
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(HELPER_OUTCOME, conversation);
      doc.requestId = requestId;
      doc.outcome = JSON.parse(JSON.stringify(outcome)) as JsonObject;
    }, this.own);
  }

  /** Reads a helper stretch's outcome from its conversation, falling back to Pi's settled submission answer entry and `pi.usage` if a crash happened right after Pi settled the submission. */
  async readOutcome(conversation: ConversationId, requestId: string, settled?: SettledSubmissionRecord): Promise<JsonObject | undefined> {
    const doc = await this.harness.snapshot(HELPER_OUTCOME, conversation, this.own);
    if (doc?.requestId === requestId && doc.outcome !== undefined) return doc.outcome;
    if (settled === undefined) return undefined;
    const usageDoc = await this.harness.snapshot(UsageDoc, conversation, this.own);
    const usage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    for (const one of [...Object.values(usageDoc?.models ?? {}), ...Object.values(usageDoc?.tools ?? {})]) {
      usage.input += one.input;
      usage.output += one.output;
      usage.cacheRead += one.cacheRead;
      usage.cacheWrite += one.cacheWrite;
    }
    if (settled.status === "done" && "answer" in settled && settled.answer !== undefined) {
      const entry = await this.harness.commit((tx) => tx.entry(settled.answer!), this.own);
      const message = entry?.model?.[0];
      const text = message?.role === "assistant" ? contentText(message.content) : "";
      return { status: "done", text, usage } as unknown as JsonObject;
    }
    const reason = settled.status === "unanswered" ? settled.reason : undefined;
    return { status: reason === "aborted" ? "stopped" : "failed", text: "", usage, ...(reason !== "aborted" ? { failure: "harness" } : {}) } as unknown as JsonObject;
  }

  async workMember(tx: Tx, parent: ConversationId, actor: string) {
    const members = (await tx.doc(MEMBERS, parent)).members;
    return Object.hasOwn(members, actor) ? plainJson(members[actor]) : undefined;
  }

  /** Records a sub-agent member on its caller's conversation so handles survive restarts for `agent_message` and `agent_drop`. */
  async saveMember(parentConversation: ConversationId, id: string, data: JsonObject): Promise<void> {
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(MEMBERS, parentConversation);
      doc.members[id] = JSON.parse(JSON.stringify(data)) as JsonObject;
    }, this.own);
  }

  /** Reads all sub-agent member records stored on a caller's conversation. */
  async readMembers(parentConversation: ConversationId): Promise<Record<string, JsonObject>> {
    const doc = await this.harness.snapshot(MEMBERS, parentConversation, this.own);
    return doc?.members ?? {};
  }

  /** Installs tasks of RPH's own (`defineTask`) for the seat to run: a job's, a kept agent's anchor. One of a name already installed is replaced. */
  addTasks(tasks: readonly AnyTask[]): void {
    for (const task of tasks) this.#tasks.set(task.definition.name, task);
    this.#install();
  }

  /** The tool call of the seat being run where this is asked, and its context, for what that call starts beneath itself in its own commits; none outside one. */
  current(): { api: ToolExecutionApi; context: Context } | undefined {
    const call = this.#call();
    return call === undefined ? undefined : { api: call.api, context: call.context };
  }

  /** The tool call being run where this is asked, where it is this seat's and still live: none outside one, after it finishes, or inside another seat's. */
  #call(): Call | undefined {
    const call = CALLS.getStore();
    return call?.seat === this && call.active && call.context.abortSignal?.aborted !== true ? call : undefined;
  }

  /** Evicts a finished ephemeral sub-agent's in-memory loop and per-conversation caches so completed readers and unkept tasks do not pin memory until turn end. */
  evictLoop(conversation: ConversationId): void {
    if (this.#taken.has(conversation)) return;
    this.#loops.delete(conversation);
    this.#locating.delete(conversation);
    this.#takenRun.delete(conversation);
    const entry = this.#entries.get(conversation);
    if (entry === undefined || entry.wait?.on !== "taken-up") {
      this.#entries.delete(conversation);
      this.#missedAfterTools.delete(conversation);
    }
  }

  /** Lets go of every agent's loop and per-work caches: nothing holds the seat, so no agent's work on it goes on. */
  forget(): void {
    this.#loops.clear();
    this.#locating.clear();
    this.#wraps.clear();
    this.#sections.clear();
    this.#told.clear();
    this.#takenDown.clear();
    this.#settledRuns.clear();
    for (const [conv, entry] of this.#entries) {
      if (entry.wait?.on !== "taken-up") this.#entries.delete(conv);
    }
    for (const conv of [...this.#missedAfterTools.keys()]) {
      if (this.#entries.get(conv)?.wait?.on !== "taken-up") this.#missedAfterTools.delete(conv);
    }
  }

  /** Stops the work of a conversation and of everything owned beneath it, under the seat's own context: a stop is owed whole. */
  abort(conversation: ConversationId, status?: "limit" | "failed" | "stopped"): void {
    void (async () => {
      if (status === "limit" || status === "failed") await this.signalRunStatus(conversation, status).catch(() => undefined);
      const handle = await this.#conversation(conversation, this.own);
      await handle.abort(this.own);
    })().catch(() => undefined);
  }

  /** The keys of its database's own documents of `kind`, oldest first: those alive, or with `all`, every key any incarnation had, live or retired. None for a seat in memory. */
  async keysOf(kind: string, all = false): Promise<string[]> {
    if (this.#db === undefined) return [];
    const rows = await this.#db.all<{ key_value: string }>(`SELECT key_value FROM documents WHERE kind = ? AND scope_kind = 'session'${all ? "" : " AND retired_at IS NULL"} GROUP BY key_value ORDER BY MIN(id)`, kind);
    return rows.map((row) => row.key_value);
  }

  docPage(kind: string, limit: number, cursor?: Cursor) {
    return this.#storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, limit, cursor, this.own);
  }

  /** Keys of live session-scoped documents of `kind` across both SQLite and in-memory storage. */
  async scanDocKeys(kind: string, context: Context = this.own): Promise<string[]> {
    if (this.#db !== undefined) return this.keysOf(kind);
    const keys: string[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await this.#storage.scanDocuments({ scope: { kind: "session" }, at: "current", kind }, 500, cursor, context);
      for (const record of page.items) if (record.key !== undefined) keys.push(record.key);
      if (page.next === undefined) return keys;
      cursor = page.next;
    }
  }

  /**
   * The bytes of each entry a scan of a conversation's history gives, as its record is stored, oldest
   * first: the conversations `segments` name, each up to its `upper` entry where it is one a fork
   * inherits from. pi durable bounds a page of entries by a count alone, so a reader that must hold
   * about a bound's bytes at a time plans its pages by these. None for a seat in memory.
   */
  async entryBytes(segments: readonly { conversation: ConversationId; upper?: number }[]): Promise<{ ids: number[]; bytes: number[] }> {
    if (this.#db === undefined || segments.length === 0) return { ids: [], bytes: [] };
    const clauses = segments.map((segment) => (segment.upper === undefined ? "conversation_id = ?" : "(conversation_id = ? AND id <= ?)"));
    const params = segments.flatMap((segment) => (segment.upper === undefined ? [segment.conversation as number] : [segment.conversation as number, segment.upper]));
    const rows = await this.#db.all<{ id: number; bytes: number }>(`SELECT id, length(CAST(record AS BLOB)) AS bytes FROM entries WHERE ${clauses.join(" OR ")} ORDER BY id`, ...params);
    return { ids: rows.map((row) => row.id), bytes: rows.map((row) => row.bytes) };
  }

  /**
   * Gives back the room of what was taken out of its database, between two of its commits, and folds
   * its log into it, emptied: the free pages at once (`incremental_vacuum`, which a database made with
   * `auto_vacuum = NONE` takes as nothing), or with `whole`, the database rewritten (`VACUUM`), its
   * vacuum mode set incremental first. Answers whether the log was folded whole (a reader of another
   * connection may hold it). Nothing for a seat in memory.
   */
  async vacuum(whole: boolean): Promise<boolean> {
    const db = this.#db;
    if (db === undefined) return true;
    if (whole) {
      await db.exec("PRAGMA auto_vacuum = INCREMENTAL");
      await db.exec("VACUUM");
    } else await db.exec("PRAGMA incremental_vacuum");
    return (await db.get<{ busy: number }>("PRAGMA wal_checkpoint(TRUNCATE)"))?.busy === 0;
  }

  /** A copy of its database as its last commit left it, written whole to `to`, between two of its commits (`copyInto`). A seat in memory has none to copy. */
  copyInto(to: string): Promise<void> {
    if (this.#db === undefined) return Promise.reject(new Error(`A seat in memory has no database to copy to ${to}.`));
    return copyInto(this.#db, to);
  }

  /**
   * Stops the run of a conversation where one is under way, and waits for it to end: whether there
   * was one. A run a restart left parked is found in the database and stopped as one at work is. The
   * stop is made under the seat's own context; `context` bounds the wait for its end. Two stops of
   * one run at once stop it once: the later waits for the earlier's end and answers that it found none.
   */
  async stop(conversation: ConversationId, context: Context, exact?: {
    task: TaskId;
    submission: SubmissionId;
    run: string;
    current(): boolean;
    matches(tx: Tx): Promise<boolean>;
  }): Promise<boolean> {
    if (this.#deferredOpenings.has(conversation)) return false;
    const under = this.#stopping.get(conversation);
    if (under !== undefined) {
      await awaitWithContext(under, context);
      return false;
    }
    let captured: PreAbortCapture | undefined;
    const stopping = (async (): Promise<TaskId[]> => {
      await this.#recovered;
      if (exact) {
        // The caller retains this conversation's exclusive recovery claim
        // through abort. Never widen a missed placement to a conversation.
        const { task, submission, run } = exact;
        const safe = () => !!this.#recovery && !this.#closing && !this.#readOnly && !this.#taken.has(conversation) &&
          !context.abortSignal?.aborted && exact.current() &&
          this.#authority({ kind: "generation", conversation, task }) === "owned";
        if (!safe()) return [];
        const original = await this.harness.getTask(task, this.own);
        if (!original || original.kind !== "pi.generation" || original.conversationId !== conversation || !safe()) return [];
        const snap = await this.#captureState(conversation, original);
        if (snap.meta?.what !== "talk" || snap.meta.run !== run || !safe()) return [];
        const same = await this.harness.commit(async tx => {
          const placed = (await tx.doc(LiveDoc, conversation)).run;
          const current = await tx.task(task);
          const input = await tx.submission(submission);
          const about = await tx.doc(ABOUT, String(conversation), {});
          return isDeepStrictEqual(about, snap.meta) && placed?.taskId === task && placed.inputs[0] === submission &&
            current?.kind === "pi.generation" && !current.abortRequested && current.conversationId === conversation &&
            current.state.status !== "terminal" && current.state.status !== "completing" &&
            input?.conversationId === conversation && input.status === "placed" && await exact.matches(tx) && safe();
        }, this.own);
        if (!same || !safe() || await this.harness.abortTask(task, this.own) !== "marked") return [];
        captured = snap;
        return [task];
      }
      const runs = (await this.harness.inspect(this.own)).tasks.filter((task) => task.record.kind === "pi.generation" && task.record.conversationId === conversation);
      if (runs.length > 0) captured = await this.#captureState(conversation, runs[0]!.record);
      for (const run of runs) await this.harness.abortTask(run.record.id, this.own);
      return runs.map((run) => run.record.id);
    })();
    this.#stopping.set(conversation, stopping.then(() => undefined, () => undefined));
    try {
      const runs = await stopping;
      if (exact && runs.length !== 1) return false;
      await Promise.all(runs.map((run) => this.harness.waitForTask(run, context)));
      if (exact) {
        const task = await this.harness.getTask(exact.task, this.own);
        if (this.#taken.has(conversation) || task?.state.status !== "terminal" || task.state.outcome.status !== "aborted") return false;
      }
      if (!this.#taken.has(conversation)) {
        const entry = this.#entries.get(conversation);
        if (entry?.wait !== undefined) delete entry.wait;
        this.#ended(conversation);
        if (captured !== undefined) {
          const dead = await this.#collectDead(conversation, captured, false);
          await this.#afterAbort(captured, dead, "stopped");
        }
      }
      return runs.length > 0;
    } finally {
      this.#stopping.delete(conversation);
    }
  }

  /** Highest sequential call number stored in Pi's record for `agent` under `run`. */
  async stampedCalls(conversation: ConversationId, run: string, agent: string): Promise<number> {
    const handle = await this.harness.conversation(conversation, this.own);
    if (handle === undefined) return 0;
    const read = await runCalls((cursor) => handle.entries({}, 100, cursor, this.own), run);
    return read.through[agent] ?? 0;
  }

  /** Whether a run of `run` is still parked waiting to be taken up on this seat. */
  hasParkedRun(run: string): boolean {
    for (const entry of this.#entries.values()) if (entry.wait?.on === "taken-up" && entry.run === run) return true;
    return false;
  }

  parkedTalk(conversation: ConversationId, scope: RunScope, run: string) {
    const entry = this.#entries.get(conversation);
    return entry?.what === "talk" && entry.wait?.on === "taken-up" && entry.run === run &&
      entry.scope.user === scope.user && entry.scope.chat === scope.chat && entry.scope.session === scope.session &&
      !this.#taken.has(conversation) && !this.#stopping.has(conversation);
  }

  /** Settles a parked conversation's dead run once before take-up or resume (`Turn`, `Talk`), without aborting it. */
  async settleParked(conversation: ConversationId, takenUp: boolean, context: Context): Promise<DeadRun | undefined> {
    await awaitWithContext(this.#recovered, context);
    const live = await this.harness.snapshot(LiveDoc, conversation, this.own);
    if (live?.run === undefined) return undefined;
    if (!this.#taken.has(conversation)) await this.parked(conversation, context);
    const gen = (await this.harness.inspect(this.own)).tasks.find((task) => task.record.kind === "pi.generation" && task.record.conversationId === conversation);
    const snap = gen !== undefined ? await this.#captureState(conversation, gen.record) : await this.#captureMeta(conversation);
    if (snap === undefined) return undefined;
    const dead = await this.#collectDead(conversation, snap, takenUp);
    if (dead !== undefined) {
      const entry = this.#entries.get(conversation);
      if (entry?.wait !== undefined) delete entry.wait;
      await this.#notifyDead(dead);
    }
    return dead;
  }

  /** Drains settled dead runs belonging to `turn` (or any earlier turn when `turn` is omitted). */
  takeTurnDead(turn?: string): DeadRun[] {
    if (turn === undefined) return this.#turnDead.splice(0);
    const match: DeadRun[] = [];
    for (let i = this.#turnDead.length - 1; i >= 0; i -= 1) {
      const one = this.#turnDead[i]!;
      if ("turn" in one.scope && one.scope.turn === turn) {
        this.#turnDead.splice(i, 1);
        match.unshift(one);
      }
    }
    return match;
  }

  /** Drains any dead sub-agent/side runs of parked `jobRun` that `#recover` aborted on open. */
  takeJobDead(jobRun: string): DeadRun[] {
    const list = this.#jobDead.get(jobRun) ?? [];
    this.#jobDead.delete(jobRun);
    return list;
  }

  /** Reads a parked job's dead calls (sub-agents aborted at open + the job's first agent) before take-up keeps `jobRun` open. */
  async readJobTakeUp(conversation: ConversationId, jobRun: string): Promise<DeadRun[]> {
    await this.#recovered;
    if (!this.#taken.has(conversation)) await this.parked(conversation, this.own);
    const gen = (await this.harness.inspect(this.own)).tasks.find((task) => task.record.kind === "pi.generation" && task.record.conversationId === conversation);
    const snap = gen !== undefined ? await this.#captureState(conversation, gen.record) : await this.#captureMeta(conversation);
    const ownDead = snap !== undefined ? await this.#collectDead(conversation, snap, true, true) : undefined;
    const subDead = this.takeJobDead(jobRun);
    return [...subDead, ...(ownDead !== undefined ? [ownDead] : [])];
  }

  /** Stops a job's conversation cleanly (used by `endJob`) and makes up all dead runs belonging to `jobRun`. */
  async settleJobEnd(conversation: ConversationId, jobRun: string): Promise<DeadRun[]> {
    await this.#recovered;
    const out: DeadRun[] = [...this.takeJobDead(jobRun)];
    const handle = await this.harness.conversation(conversation, this.own);
    if (handle !== undefined) {
      const gen = (await this.harness.inspect(this.own)).tasks.find((task) => task.record.kind === "pi.generation" && task.record.conversationId === conversation);
      const snap = gen !== undefined ? await this.#captureState(conversation, gen.record) : await this.#captureMeta(conversation);
      if (gen !== undefined) {
        await this.harness.abortTask(gen.record.id, this.own);
        await this.harness.waitForTask(gen.record.id, this.own);
      }
      if (snap !== undefined) {
        const own = await this.#collectDead(conversation, snap, false);
        if (own !== undefined) out.push(own);
      }
    }
    for (const dead of out) await this.#notifyDead(dead);
    return out;
  }

  /** What the conversation's run is, as the work that ran it last said (`loop`'s `about`), kept in the database: none where no work of this build ran it. */
  async about(conversation: ConversationId, context: Context): Promise<RunAbout | undefined> {
    const kept = await this.harness.snapshot(ABOUT, String(conversation), context);
    return kept === undefined ? undefined : (kept as unknown as RunAbout);
  }

  /**
   * Ends the run of a conversation that a restart left parked, where one is and no run of this process
   * works on it: a new run of the conversation's own work that does not go on with it (a turn of the
   * session that is no resume of its last) lets it go first, its work kept. Whether there was one.
   */
  async endParked(conversation: ConversationId, context: Context): Promise<boolean> {
    if (this.#taken.has(conversation)) return false;
    return this.stop(conversation, context);
  }

  /**
   * Whether the conversation's run is one a restart left parked before its next request, waiting to be
   * taken up: once the open's own work on it is done (its cut calls answered), it has either parked
   * at its gate or ended (a call a restart cut is made again from the top, so its run parks at its
   * gate; a run of an earlier build's model ends).
   * False where no run of it is under way, or a run of this process works on it.
   */
  async parked(conversation: ConversationId, context: Context): Promise<boolean> {
    await awaitWithContext(this.#recovered, context);
    if (this.#deferredOpenings.has(conversation)) return false;
    for (;;) {
      if (this.#taken.has(conversation)) return false;
      if (this.#parks.has(conversation)) return true;
      const inspection = await this.harness.inspect(context);
      const runs = inspection.tasks.filter((task) => task.record.kind === "pi.generation" && task.record.conversationId === conversation);
      if (runs.length === 0) return false;
      if (this.#taken.has(conversation) || this.#stopping.has(conversation)) return false;
      if (this.#isConversationParked(conversation, inspection)) return true;
      let parked = this.#parked.get(conversation);
      if (parked === undefined) {
        parked = Promise.withResolvers<void>();
        this.#parked.set(conversation, parked);
      }
      await awaitWithContext(Promise.race([parked.promise, ...runs.map((run) => this.harness.waitForTask(run.record.id, context))]), context);
    }
  }

  /** Whether `conversation` has settled at a park (at its gate, at a tool's gate, or waiting on parked helper calls whose awaited child conversations are all parked or idle). */
  #isConversationParked(conversation: ConversationId, inspection: HarnessInspection): boolean {
    type Live = HarnessInspection["tasks"][number];
    const byId = new Map<TaskId, Live>();
    const generations = new Map<ConversationId, Live>();
    const tools = new Map<ConversationId, Live[]>();
    const awaited = new Map<TaskId, SubmissionRecord[]>();
    const reporters = new Map<ConversationId, Live[]>();
    for (const task of inspection.tasks) {
      const { id, conversationId, kind } = task.record;
      if (byId.has(id) || kind === "pi.generation" && generations.has(conversationId)) return false;
      byId.set(id, task);
      if (kind === "pi.generation") generations.set(conversationId, task);
      const index = kind === "pi.tool" ? tools : kind === HELPER ? reporters : undefined;
      if (index) {
        const group = index.get(conversationId) ?? [];
        group.push(task);
        index.set(conversationId, group);
      }
    }
    for (const sub of inspection.submissions) if (sub.notify) {
      const group = awaited.get(sub.notify.taskId) ?? [];
      group.push(sub);
      awaited.set(sub.notify.taskId, group);
    }
    const visiting = new Set<ConversationId>();
    const parked = new Set<ConversationId>();
    const passive = ({ record, state }: Live): boolean => {
      const { conversationId: id, state: saved } = record;
      const cp = saved.checkpoint as { phase?: string; checkpoint?: unknown; wake?: unknown; arguments?: { name?: string } } | undefined;
      if (record.abortRequested || ("wake" in saved && saved.wake) || cp?.wake) return false;
      if (saved.status === "waiting") {
        // A found call is the only child of its carrier. Pi still lists both
        // in this conversation, so the loop below must also prove the leaf.
        if (state.kind !== "waiting" || cp?.phase !== "parked" || saved.policy !== "allSettled" ||
            saved.on.length !== 1 || state.on.length !== 1 || state.on[0] !== saved.on[0]) return false;
        const child = byId.get(saved.on[0]!)?.record;
        const parent = record.input as ToolTaskInput;
        const nested = child?.input as ToolTaskInput | undefined;
        if (!child || child.kind !== "pi.tool" || child.owner !== record.id || child.conversationId !== id ||
            parent?.kind !== "model" || !parent.callId || nested?.kind !== "nested" || nested.parent !== record.id ||
            nested.key !== FOUND || nested.parentCallId !== parent.callId || !nested.call?.name ||
            nested.call.id !== `${parent.callId}/${FOUND}` ||
            nested.call.name !== cp.arguments?.name) return false;
      } else if (saved.status !== "sleeping" || state.kind !== "sleeping" ||
          (cp?.phase !== "call" && cp?.phase !== "parked")) return false;
      for (const sub of awaited.get(record.id) ?? []) if (!visit(sub.conversationId)) return false;
      // An asynchronous submission notifies its reporter, never the listener.
      const listen = cp?.checkpoint;
      if (isParkedListenCheckpoint(listen) && listen.untilHelpers?.length) {
        const names = new Set(listen.untilHelpers);
        for (const reporter of reporters.get(id) ?? []) {
          const input = reporterInput(reporter.record);
          if (!input || !(names.has(input.agent.id) || input.name && names.has(input.name))) continue;
          const targets = awaited.get(reporter.record.id) ?? [];
          const sub = targets[0];
          if (reporter.record.abortRequested || targets.length !== 1 || !sub || sub.requestId !== input.requestId ||
              (reporter.record.state.checkpoint as { helperConversation?: number })?.helperConversation !== sub.conversationId ||
              sub.notify?.key !== input.signalKey || !visit(sub.conversationId)) return false;
        }
      }
      return true;
    };
    const visit = (id: ConversationId): boolean => {
      if (visiting.has(id) || this.#taken.has(id) || this.#stopping.has(id)) return false;
      const generation = generations.get(id);
      if (!generation || parked.has(id)) return true;
      if (generation.record.abortRequested) return false;
      // #loopFor reserves replayed calls before the parent can rebuild the
      // child's loop. Only this process's unresolved gate proves that wait.
      if (this.#parks.has(id) && !this.#loops.has(id)) return true;
      visiting.add(id);
      const group = tools.get(id);
      if (!group?.length || !group.every(passive)) return false;
      visiting.delete(id);
      parked.add(id);
      return true;
    };
    return visit(conversation);
  }

  /** Whether `conversation` had an earlier-build generation ended at open so its job/session should resume from its record rather than be treated as pre-aborted. */
  endedEarlier(conversation: ConversationId): boolean {
    return this.#endedEarlier.has(conversation);
  }

  /** The runs of the seat at work or waiting, as the work that ran each said what it is: after the open has ended what nothing can take up. */
  async runs(context: Context): Promise<RunEntry[]> {
    await awaitWithContext(this.#recovered, context);
    return [...this.#entries.values()].map((entry) => ({ ...entry }));
  }

  /** Closes it under no caller's context, as pi durable's own application closes its harness: a close is owed whole. Every kept agent's hold still pending ends first, as its turn's end ends it. Its own context is cancelled after. */
  async close(): Promise<void> {
    this.#closing = true;
    const finished = this.activity?.closing();
    try {
      if (this.#harness) {
        closeAnchors(this);
        await endKept(this);
      }
      await this.#session.close(BACKGROUND_CONTEXT);
    } catch (error) {
      this.activity?.uncertain();
      throw error;
    } finally {
      finished?.();
      this.#cancel();
      // What Pi recorded to its close is stored before the recorder goes.
      await this.telemetry?.close?.();
    }
  }

  /**
   * One run of a loop's conversation: what it starts with joined to its work and written to its
   * record, then a run on its context; or the run a reopen found under way, waited for. A loop's
   * first run writes what its begin asks before its own messages, in one commit (`#begin`). Under the
   * seat's own context, whole: the runner that asked never waits on it past a stop (its stretch ends
   * at the stop).
   */
  async run(loop: SeatWork, messages: Message[] | undefined, submit?: HelperSubmit, checkpoint?: () => void): Promise<void> {
    const context = this.own;
    const conversation = loop.conversation;
    if (this.#deferredOpenings.has(conversation)) throw new StandingRefusal("unresolved");
    if (this.workTeams) await this.workTeams.require(conversation, this.#placements.get(loop));
    // Re-register loop in case a previously evicted unkept conversation is explicitly continued.
    this.#loops.set(conversation, loop);
    await this.#ready.get(loop);
    await loop.configured;
    if (loop.aborted) {
      if (!this.#closing && this.own.abortSignal?.aborted !== true) await this.stop(conversation, context);
      return;
    }
    const about = this.#abouts.get(loop)?.();
    const enrichedAbout: RunAbout | undefined =
      about === undefined
        ? undefined
        : {
            ...about,
            started: about.started ?? this.#clock?.now() ?? Date.now(),
            ...(loop.stamp !== undefined
              ? {
                  agent: loop.stamp.agent,
                  ...(loop.stamp.operation !== undefined ? { operation: loop.stamp.operation } : {}),
                  connection: loop.stamp.connection,
                  ...(loop.stamp.openingTokens !== undefined ? { openingTokens: loop.stamp.openingTokens } : {}),
                }
              : {}),
          };
    const oldAbout = this.kept && enrichedAbout !== undefined ? await this.about(conversation, context) : undefined;
    if (oldAbout !== undefined && enrichedAbout !== undefined && oldAbout.run !== enrichedAbout.run) await this.settleParked(conversation, true, context);
    let took = false;
    const take = (): void => {
      if (took) return;
      took = true;
      this.#claimant.set(conversation, loop);
      this.#taken.set(conversation, (this.#taken.get(conversation) ?? 0) + 1);
    };
    let claimedRun: SubmissionId | undefined;
    try {
      const handle = await this.#conversation(conversation, context);
      if (enrichedAbout !== undefined) {
        this.#onAgentConversation?.({ run: enrichedAbout.run, scope: enrichedAbout.scope, agent: enrichedAbout.agent, conversation });
      }
      if (enrichedAbout !== undefined && this.kept) await this.#began(conversation, enrichedAbout, this.#begins.get(loop)?.claimTalk);
      else if (enrichedAbout === undefined && loop.stamp !== undefined && this.kept) await this.#beganMeta(conversation, { ...loop.stamp, started: this.#clock?.now() ?? Date.now() });
      const written = (messages ?? []).filter(isMessage);
      const begin = this.#begins.get(loop);
      this.#begins.delete(loop);
      // Mark all `rph.said` entries already in the context before this run starts as seen so `#adoptExternalSaid` only adopts steers arriving during this run.
      const existingView = await handle.context(context);
      loop.markSaidSeen(
        existingView.entries.filter((entry) => entry.kind === SAID).map((entry) => entry.id as number),
        existingView.entries.flatMap((entry) => {
          const d = saidDataOf(entry);
          return d !== undefined ? [d.id] : [];
        }),
      );
      // What was followed up before the run starts, held back from its start and queued again once it is under way.
      let held: Parameters<SeatWork["requeue"]>[0] = [];
      if (loop.aborted) {
        if (!this.#closing && this.own.abortSignal?.aborted !== true) await this.stop(conversation, context);
        return;
      }
      const live = await this.harness.snapshot(LiveDoc, conversation, context);
      if (this.workTeams) await this.workTeams.requireRun(conversation, this.#placements.get(loop), live?.run);
      if (live?.run !== undefined) {
        if (begin?.from === "carry" || begin?.from === "carry-view") this.#carryAtGate.set(loop, begin);
        claimedRun = live.run.inputs[0];
        if (claimedRun !== undefined) {
          this.#takenRun.set(conversation, claimedRun);
          // Only the first claim of the surviving Pi input proves this talk continues the prior run.
          const restored = this.#fromRestart.delete(claimedRun);
          if (restored && oldAbout?.what === "talk" && enrichedAbout?.what === "talk" && oldAbout.run !== enrichedAbout.run) begin?.resumedTalk?.(oldAbout.run);
        }
        // The run a restart left or a waking `rph.said` started, taken up: what it is given joins its work now, and its gate writes any diff to the record before its next request; it goes on from its gate in this loop, its conversation configured to the model its agent has now.
        await loop.join(written, false);
        // Catch up a completed tool round whose `afterTools` hook ran before `loop` started (e.g. a non-idempotent tool cut off at open).
        const missed = this.#missedAfterTools.get(conversation);
        if (missed !== undefined) {
          this.#missedAfterTools.delete(conversation);
          const lastMsg = loop.state.messages.at(-1);
          if (lastMsg?.role === "assistant") {
            const callIds = new Set(lastMsg.content.filter((p): p is ToolCall => p.type === "toolCall").map((p) => p.id));
            if (callIds.size > 0) {
              const matching = missed.filter((entry) => {
                const msg = entry.model?.[0];
                return entry.kind === "pi.tool-result" && msg?.role === "toolResult" && callIds.has(msg.toolCallId);
              });
              if (matching.length > 0 && (await loop.afterTools(matching))) loop.abort();
            }
          }
        }
        for (const message of written) this.#written.add(message);
        await loop.steerQueued(begin?.claimTalk !== undefined);
        if (loop.aborted) {
          if (!this.#closing && this.own.abortSignal?.aborted !== true) await this.stop(conversation, context);
          await this.#keepWindow(loop);
          return;
        }
        // Mark taken only after `markSaidSeen` and `join` so a generation hitting `beforeTurn` cannot run `loop.gate()` before `this.#messages` is initialized.
        take();
        if (claimedRun !== undefined) await this.#takeUp(loop, claimedRun, live.run.taskId);
        // Any parked helper tool calls of this conversation wake and take up their live child conversations now.
        await loop.resumeParked?.();
        // A producer may have settled while this seat was closed. Re-evaluate the predicate, not the work.
        for (const task of await this.parkedTasks(conversation, context)) {
          if (claimedRun !== undefined && isParkedListenCheckpoint(task.checkpoint)) {
            await this.#restoreListen(loop, claimedRun, live.run.taskId, task.taskId, task.callId, task.checkpoint.seq);
          }
        }
        submit?.onAdmitted?.();
        const runSub = claimedRun !== undefined ? await this.harness.submission(claimedRun, context) : undefined;
        checkpoint?.();
        const settled = runSub !== undefined ? await runSub.wait(context) : undefined;
        await this.#requests.get(loop)?.settled();
        if (settled?.status === "unanswered" && settled.reason === "aborted") loop.markAborted();
        if (runSub === undefined) await handle.waitForIdle(context);
        // The run answered, terminated, or failed (including a next run started immediately at its `final` boundary): done. Only an idle conversation whose work still needs a continue goes on.
        const afterLive = await this.harness.snapshot(LiveDoc, conversation, context);
        if ((settled !== undefined && settled.status !== "done") || loop.state.messages.at(-1)?.role === "assistant" || loop.ended || loop.aborted || afterLive?.run !== undefined) {
          await this.#keepWindow(loop);
          return;
        }
        this.#takenRun.delete(conversation);
        claimedRun = undefined;
      } else {
        this.#missedAfterTools.delete(conversation);
        if (submit !== undefined) {
          // Idempotent admission: if this helper requestId was already admitted before a crash, attach to it without re-writing its start entries.
          const existing = await this.harness.commit((tx) => tx.submissionByRequest(conversation, submit.requestId), context);
          if (existing !== undefined) {
            submit.onAdmitted?.();
            if (existing.status === "queued" || existing.status === "placed") {
              const found = await this.harness.submission(existing.id, context);
              if (found !== undefined) {
                const settled = await found.wait(context);
                if (settled.status === "unanswered" && settled.reason === "aborted") loop.markAborted();
              }
              await handle.waitForIdle(context);
            } else if (existing.status === "unanswered" && existing.reason === "aborted") {
              loop.markAborted();
            }
            await this.#keepWindow(loop);
            return;
          }
        }
        held = await this.#begin(loop, handle, begin, written, context);
      }
      if (loop.aborted) {
        await this.#keepWindow(loop);
        return;
      }
      // The run is made in its agent's span where the seat keeps telemetry: Pi's trace of it is linked to that span.
      const go = async (submitIn: Context): Promise<void> => {
        const draft = submit !== undefined ? { type: "continue" as const, requestId: submit.requestId, notify: submit.notify } : { type: "continue" as const };
        this.#claiming.add(conversation);
        let generation: TaskId | undefined;
        let submitted: Awaited<ReturnType<Conversation["submit"]>>;
        try {
          submitted = await handle.submit(draft, submitIn);
          const startedLive = await this.harness.snapshot(LiveDoc, conversation, context);
          const started = startedLive?.run;
          const placed = started !== undefined && started.inputs.includes(submitted.id);
          generation = placed ? started.taskId : undefined;
          claimedRun = (placed ? started.inputs[0] : undefined) ?? submitted.id;
          this.#takenRun.set(conversation, claimedRun);
          const afterView = await handle.context(context);
          loop.markSaidSeen(
            afterView.entries.filter((entry) => entry.kind === SAID).map((entry) => entry.id as number),
            afterView.entries.flatMap((entry) => {
              const d = saidDataOf(entry);
              return d !== undefined ? [d.id] : [];
            }),
          );
          take();
        } finally {
          this.#claiming.delete(conversation);
        }
        if (generation !== undefined) await this.#takeUp(loop, claimedRun, generation);
        loop.requeue(held);
        submit?.onAdmitted?.();
        checkpoint?.();
        const settled = await submitted.wait(context);
        if (settled.status === "unanswered" && settled.reason === "aborted") loop.markAborted();
      };
      const telemetry = this.telemetry?.context;
      if (telemetry !== undefined && loop.span !== undefined) await loop.span(telemetry, loop.conversation, (span) => go(withTelemetry(span, context)));
      else await go(context);
      await this.#requests.get(loop)?.settled();
      await this.#keepWindow(loop);
    } finally {
      this.#cuts.delete(loop);
      if (claimedRun !== undefined && this.#takenRun.get(conversation) === claimedRun) this.#takenRun.delete(conversation);
      if (took) {
        const left = (this.#taken.get(conversation) ?? 1) - 1;
        if (left > 0) this.#taken.set(conversation, left);
        else {
          this.#taken.delete(conversation);
          this.#claimant.delete(conversation);
          this.#takenRun.delete(conversation);
          // Ended, unless a close cut it (the seat closing or its own context cancelled), which leaves it at work for the next open to find.
          if (!this.#closing && this.own.abortSignal?.aborted !== true) {
            this.#ended(conversation);
            // One-shot reader conversations never receive follow-up messages: evict immediately so they do not pin SeatWork closures until turn end.
            if (loop.stamp?.operation === "reader") this.evictLoop(conversation);
          }
        }
      }
    }
  }

  /**
   * What a new run writes before it is made, in one commit, and what it starts with joined to the
   * work in the order Pi's context will hold it (`SeatWork.join`). At a loop's first run, what its
   * begin asks: a fresh agent's work begins a new context of the conversation (Pi's head, where it
   * holds entries already) with the run's fixed context, each message an input of its own
   * (`data.fixed`); an earlier build's work is carried under a head of its own (`carriedDrafts`), the
   * fixed context after the head. Then the run's own messages, each an input; where Pi keeps inputs
   * queued for the run, which it places at the run's start, they are queued after those instead. A
   * run whose work would give the model nothing to answer starts from an empty input, which no
   * request sends.
   */
  async #begin(loop: SeatWork, handle: Conversation, begin: Begin | undefined, written: readonly Message[], context: Context): Promise<Parameters<SeatWork["requeue"]>[0]> {
    const drafts: EntryDraft[] = [];
    const fixed = loop
      .laidNow()
      .fixed.filter(isMessage)
      .map((message): EntryDraft => ({ kind: INPUT, model: [message], data: { fixed: true } }));
    const declared = await this.declared(loop);
    const baseline = loop.openingBaseline();
    const pushBaseline = (omits?: readonly number[]): void => {
      const draft = this.#baselineDraft(baseline, declared, omits);
      if (draft !== undefined) drafts.push(draft);
    };
    const pushFront = (): void => {
      if (loop.openingFirst) {
        pushBaseline();
        drafts.push(...fixed);
      } else {
        drafts.push(...fixed);
        pushBaseline();
      }
    };
    if (begin?.from === "carry" || begin?.from === "carry-view") {
      const [head, ...carried] = begin.from === "carry" ? carriedDrafts(begin.entries) : carriedViewDrafts(begin.work);
      if (head !== undefined) drafts.push(head);
      pushFront();
      drafts.push(...carried);
    } else if (begin?.from === "fresh") {
      if ((await handle.context(context)).entries.length > 0) drafts.push({ kind: ResetEntry.kind, head: "self" });
      pushFront();
    } else {
      const nowView = await handle.context(context);
      const headId = nowView.head?.id;
      const existing = nowView.entries.filter((entry, idx) => entry.kind === SystemEntry.kind && (headId === undefined || entry.id > headId) && nowView.contributions[idx]?.some((message) => message.role === "system") === true);
      if (existing.length === 0) pushFront();
      else if (loop.replaceBaseline) pushBaseline(existing.map((entry) => entry.id as number));
    }
    const { joined, held } = await loop.join(written, true);
    const after = joined > 0 && written.every((message) => message.role === "user");
    if (!after) for (const message of written) drafts.push({ kind: INPUT, model: [message] });
    const now = loop.laidNow();
    const last = [...now.fixed, ...now.work].filter(sent).findLast((message) => message.role !== "system");
    if (joined === 0 && last?.role !== "user" && last?.role !== "toolResult") drafts.push({ kind: INPUT, model: [{ role: "user", content: [], timestamp: Date.now() }] });
    if (drafts.length > 0)
      await handle.commit(async (tx) => {
        for (const draft of drafts) await tx.appendEntry(handle.id, draft);
      }, context);
    if (after) for (const message of written) if (message.role === "user") await handle.submit({ type: "input", content: message.content, startsRun: false, onAbort: "keep", entry: { kind: INPUT } }, context);
    return held;
  }

  /** Builds a baseline `pi.system` entry draft holding `sections` and `tools` (omitting `omits` when replacing an earlier baseline). */
  #baselineDraft(sections: readonly OpeningSection[], tools: readonly Tool[], omits?: readonly number[]): EntryDraft | undefined {
    const hasSections = sections.length > 0;
    const hasTools = tools.length > 0;
    if (!hasSections && !hasTools && (omits === undefined || omits.length === 0)) return undefined;
    const message: SystemMessage = {
      role: "system",
      content: "",
      ...(hasSections ? { sections: Object.fromEntries(sections.map((s) => [s.key, s.text])) } : {}),
      ...(hasTools ? { toolsAdded: [...tools] } : {}),
      timestamp: Date.now(),
    };
    return {
      kind: SystemEntry.kind,
      model: [message],
      ...(omits !== undefined && omits.length > 0 ? { edits: omits.map((target) => ({ target: target as EntryId, action: "omit" as const })) } : {}),
    };
  }

  /** A run of the conversation began in this process, of `about`: kept with its conversation, so a restart that cuts it finds what it was, and listed at work. */
  async #began(conversation: ConversationId, about: RunAbout, claim?: (tx: Tx) => Promise<void>): Promise<void> {
    const kept = await this.harness.snapshot(ABOUT, String(conversation), this.own);
    if (kept === undefined || kept["run"] !== about.run || kept["what"] !== about.what) {
      await this.harness.commit(async (tx) => {
        await claim?.(tx);
        const doc = await tx.doc(ABOUT, String(conversation), JSON.parse(JSON.stringify(about)) as JsonObject);
        Object.assign(doc, JSON.parse(JSON.stringify(about)));
      }, this.own);
    }
    const waiting = this.#entries.get(conversation);
    this.#entries.set(conversation, { ...about, conversation, since: waiting?.wait ? waiting.since : Date.now(), wait: waiting?.wait });
    await this.#changed();
  }

  async #beganMeta(conversation: ConversationId, meta: NonNullable<LoopOptions["stamp"]> & { started: number }): Promise<void> {
    const kept = await this.harness.snapshot(RUN_META, String(conversation), this.own);
    if (kept === undefined || kept["run"] !== meta.run) {
      await this.harness.commit(async (tx) => {
        const doc = await tx.doc(RUN_META, String(conversation), JSON.parse(JSON.stringify(meta)) as JsonObject);
        Object.assign(doc, JSON.parse(JSON.stringify(meta)));
      }, this.own);
    }
  }

  async #meta(conversation: ConversationId): Promise<StoredMeta | undefined> {
    const about = await this.harness.snapshot(ABOUT, String(conversation), this.own);
    if (about !== undefined && typeof about["run"] === "string") return about as unknown as StoredMeta;
    const meta = await this.harness.snapshot(RUN_META, String(conversation), this.own);
    if (meta !== undefined && typeof meta["run"] === "string") return meta as unknown as StoredMeta;
    return undefined;
  }

  async #captureMeta(conversation: ConversationId): Promise<PreAbortCapture | undefined> {
    const meta = await this.#meta(conversation);
    const live = await this.harness.snapshot(LiveDoc, conversation, this.own);
    return meta === undefined && live === undefined ? undefined : { conversation, meta, live };
  }

  async #captureState(conversation: ConversationId, task: { id: TaskId; state: unknown; memos?: Readonly<Record<string, JsonValue>> }): Promise<PreAbortCapture> {
    const meta = await this.#meta(conversation);
    const live = await this.harness.snapshot(LiveDoc, conversation, this.own);
    const state = task.state as { checkpoint?: { phase?: string; attempt?: number; model?: { provider: string; modelId: string }; cutoff?: number } } | undefined;
    return { conversation, task: task.id, meta, live, ...(state?.checkpoint !== undefined ? { checkpoint: state.checkpoint } : {}), ...(task.memos !== undefined ? { memos: task.memos } : {}) };
  }

  async #madeUpDoc(conversation: ConversationId): Promise<{ runs: string[]; cuts: number[] }> {
    const doc = await this.harness.snapshot(MADE_UP, String(conversation), this.own);
    const runs = Array.isArray(doc?.["runs"]) ? (doc!["runs"] as unknown[]).filter((x): x is string => typeof x === "string") : [];
    const cuts = Array.isArray(doc?.["cuts"]) ? (doc!["cuts"] as unknown[]).filter((x): x is number => typeof x === "number") : [];
    return { runs, cuts };
  }

  async #markMadeUp(conversation: ConversationId, run: string, settledCuts: readonly number[], keepRunOpen: boolean): Promise<void> {
    if (!this.kept) return;
    if (settledCuts.length === 0 && keepRunOpen) return;
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(MADE_UP, String(conversation), { runs: [], cuts: [] });
      const runs = Array.isArray(doc["runs"]) ? (doc["runs"] as string[]) : [];
      const cuts = Array.isArray(doc["cuts"]) ? (doc["cuts"] as number[]) : [];
      if (!keepRunOpen && !runs.includes(run)) runs.push(run);
      for (const a of settledCuts) if (!cuts.includes(a)) cuts.push(a);
      doc["runs"] = runs;
      doc["cuts"] = cuts;
    }, this.own);
  }

  // A parked run may have no call to account for. Only its generation's own
  // abort receipt proves Stop. A close, a gate and a take-up never reach here.
  async #afterAbort(snap: PreAbortCapture, dead: DeadRun | undefined, status: "stopped" | "failed") {
    const settle = async () => { if (dead) await this.#notifyDead(dead); };
    const { task, meta, conversation } = snap;
    if (task === undefined || meta?.what !== "talk" || !this.#talkAborted || this.#readOnly) return settle();
    const terminal = await this.harness.getTask(task, this.own);
    if (terminal?.conversationId !== conversation || terminal.kind !== "pi.generation" ||
        terminal.state.status !== "terminal" || terminal.state.outcome.status !== "aborted") return settle();
    await this.#talkAborted(this, { ...meta, what: "talk" }, dead, status, settle);
  }

  async #notifyDead(dead: DeadRun): Promise<void> {
    if ("turn" in dead.scope && dead.scope.turn !== undefined && dead.scope.turn !== "" && dead.agent.job === undefined && (dead.what === "turn" || dead.what === undefined)) {
      this.#turnDead.push(dead);
    }
    await this.#dead?.(dead, this);
  }

  async #collectDead(conversation: ConversationId, snap: PreAbortCapture, takenUp: boolean, keepRunOpen = false): Promise<DeadRun | undefined> {
    const handle = await this.harness.conversation(conversation, this.own);
    if (handle === undefined) return undefined;
    let meta = snap.meta;
    // If meta wasn't stored (e.g. legacy/child before RUN_META), recover from most recent stamped entry on the conversation.
    if (meta === undefined) {
      const page = await handle.entries({}, 50, undefined, this.own);
      for (const entry of page.items) {
        const msg = entry.model?.[0];
        if (!AssistantEntry.is(entry) || msg === undefined || msg.role !== "assistant") continue;
        const s = stampOf(msg);
        if (s !== undefined && this.#user !== undefined) {
          meta = { run: s.run, scope: { user: this.#user, ...(this.#owner?.chat !== undefined ? { chat: this.#owner.chat } : {}), session: this.#owner?.session ?? "", ...(s.agent.job !== undefined ? { job: s.agent.job } : {}) }, agent: s.agent, ...(s.operation !== undefined ? { operation: s.operation } : {}), connection: s.connection };
          break;
        }
      }
    }
    if (meta === undefined) return undefined;
    if (!keepRunOpen && this.#settledRuns.has(meta.run)) return undefined;
    const madeUp = await this.#madeUpDoc(conversation);
    if (!keepRunOpen && madeUp.runs.includes(meta.run)) return undefined;

    const read = await runCalls((cursor) => handle.entries({}, 100, cursor, this.own), meta.run);
    const { charsPerToken, pictureTokens } = this.#tokens;
    const opening = meta.openingTokens ?? 0;

    // Collect unhandled interrupted request attempts from memos + any pre-abort active request checkpoint.
    const interrupted: { attempt: number; partial: boolean; at?: number; model?: string; cutoff?: number }[] = [];
    const seenAttempts = new Set<number>();
    if (snap.memos !== undefined) {
      const attempts = Object.keys(snap.memos)
        .filter((k) => k.startsWith(RESTARTED) && snap.memos![k] === true)
        .map((k) => Number(k.slice(RESTARTED.length)))
        .filter((n) => Number.isInteger(n) && n >= 1)
        .sort((a, b) => a - b);
      for (const attempt of attempts) {
        if (madeUp.cuts.includes(attempt)) continue;
        if (snap.memos[`${RESTARTED_POLL}${attempt}`] === true) continue;
        const info = snap.memos[`${RESTARTED_INFO}${attempt}`] as { at?: number; model?: string; partial?: boolean } | undefined;
        seenAttempts.add(attempt);
        interrupted.push({ attempt, partial: info?.partial === true, ...(info?.at !== undefined ? { at: info.at } : {}), ...(info?.model !== undefined ? { model: info.model } : {}) });
      }
    }
    if (snap.checkpoint?.phase === "request" && snap.checkpoint.attempt !== undefined) {
      const attempt = snap.checkpoint.attempt;
      if (!seenAttempts.has(attempt) && !madeUp.cuts.includes(attempt)) {
        seenAttempts.add(attempt);
        interrupted.push({
          attempt,
          partial: snap.live?.generation?.message !== undefined,
          ...(snap.checkpoint.model?.modelId !== undefined ? { model: snap.checkpoint.model.modelId } : {}),
          ...(snap.checkpoint.cutoff !== undefined ? { cutoff: snap.checkpoint.cutoff } : {}),
        });
      }
    }

    const through: Record<string, number> = { ...read.through };
    const answers = [...read.calls];
    const now = this.#clock?.now() ?? Date.now();
    let cut: DeadRun["cut"];

    const estimateInputBefore = async (cutoff?: number, tailCallNo?: number): Promise<number> => {
      const view = await handle.context(this.own, cutoff !== undefined ? { at: cutoff as EntryId } : undefined).catch(() => undefined);
      if (view === undefined) return opening;
      let msgs = [...view.messages];
      if (cutoff === undefined && tailCallNo !== undefined) {
        const at = msgs.findLastIndex((m) => m.role === "assistant" && stampOf(m)?.run === meta!.run && stampOf(m)?.call === tailCallNo);
        if (at >= 0) msgs = msgs.slice(0, at);
      }
      return opening + requestTokens(msgs, charsPerToken, pictureTokens);
    };

    for (const item of interrupted) {
      if (item.partial) {
        // Find matching aborted assistant entry converted from the partial (last cutShort answer for this agent).
        const lastIdx = answers.findLastIndex((r) => r.call.key.agent === meta!.agent.id && r.call.cutShort === true);
        if (lastIdx >= 0) {
          const hit = answers[lastIdx]!;
          const estIn = await estimateInputBefore(item.cutoff, hit.call.key.call);
          const estOut = estimateOf([], hit.answer, charsPerToken, pictureTokens);
          const outTokens = estOut.out + estOut.reasoningOut;
          if (hit.call.usage.estimated === undefined) {
            hit.call = { ...hit.call, usage: { ...hit.call.usage, estimated: { calls: 1, input: estIn, output: outTokens } } };
            answers[lastIdx] = hit;
          }
          cut = { call: hit.call.key.call, at: breakPointOfAnswer(hit.answer), takenUp };
          continue;
        }
      }
      // Cut call leaving NO stored piece: zero tokens, zero cost, harness estimate only.
      const nextCall = (through[meta.agent.id] ?? 0) + 1;
      through[meta.agent.id] = nextCall;
      const estIn = await estimateInputBefore(item.cutoff);
      const lastStamp = answers.at(-1)?.call;
      const at = item.at ?? lastStamp?.at ?? meta.started ?? now;
      const stamp: CallStamp = {
        run: meta.run,
        agent: meta.agent,
        call: nextCall,
        connection: lastStamp?.connection ?? meta.connection ?? "",
        model: item.model ?? lastStamp?.model ?? "",
        ...(meta.operation !== undefined ? { operation: meta.operation } : {}),
      };
      const fakeCall = cutCall(stamp, at, { input: estIn, output: 0 });
      answers.push({ call: fakeCall, answer: emptyCutMessage(stamp.model, at) });
      cut = { call: nextCall, at: "before", takenUp };
    }

    const settledAttempts = interrupted.map((i) => i.attempt);
    if (!keepRunOpen) this.#settledRuns.add(meta.run);
    await this.#markMadeUp(conversation, meta.run, settledAttempts, keepRunOpen);

    if (answers.length === 0 && cut === undefined) return undefined;
    return {
      run: meta.run,
      ...(meta.what !== undefined ? { what: meta.what } : {}),
      scope: meta.scope,
      agent: meta.agent,
      calls: answers.map((a) => a.call),
      answers,
      ...(cut !== undefined ? { cut } : {}),
      ...(meta.started !== undefined ? { ms: Math.max(0, now - meta.started) } : {}),
    };
  }

  /** Bind the actual runner after construction and before start or resume.
   * Reusing the conversation number never transfers a binding to a new loop. */
  bindRequests(conversation: ConversationId, run: string, agent: AgentRef, scope: RunScope, gate: RequestGate) {
    const loop = this.#loops.get(conversation);
    const stamp = loop?.stamp;
    if (!loop || !stamp || stamp.run !== run || stamp.agent !== agent || stamp.scope !== scope ||
      this.#requests.has(loop) || this.#taken.has(conversation) || this.#closing || this.#readOnly) throw new Error("request_binding");
    this.#requests.set(loop, gate);
    return () => {
      if (this.#requests.get(loop) !== gate) return;
      if (this.#claimant.get(conversation) === loop) throw new Error("request_taken");
      this.#requests.delete(loop);
    };
  }

  requestGate(pin: RequestPin) {
    const { conversationId: conversation, submissionId, taskId: task } = pin;
    const loop = this.#loops.get(conversation);
    const gate = loop && this.#requests.get(loop);
    if (!gate || !loop) return;
    const current = () => this.#requests.get(loop) === gate && this.#owns(loop, submissionId) && gate.current() &&
      this.#authority({ task, conversation, kind: "generation" }) === "owned";
    return { gate, current };
  }

  #owns(loop: SeatWork, claimed: SubmissionId): boolean {
    const id = loop.conversation;
    return this.#loops.get(id) === loop && this.#claimant.get(id) === loop && this.#taken.get(id) === 1 &&
      this.#takenRun.get(id) === claimed && !loop.aborted && !this.#stopping.has(id) && !this.#closing;
  }

  #permission(key: RecoveryKey, loop: SeatWork, claimed: SubmissionId, rearm: Rearm, resume: () => Promise<void>) {
    if (!this.#owns(loop, claimed) || this.workTeams?.accepts(key.conversation, claimed, key.task) === false) return "unknown";
    const authority = this.#authority(key);
    if (authority === "unknown") return authority;
    const until = authority === "held" ? this.#recovery?.until?.(key) : undefined;
    const hold = until ? undefined : loop.heldAt?.();
    if (!hold && authority === "owned") return authority;
    this.#heldAt(key.conversation, hold?.reason ?? "paused");
    rearm.after(until ?? hold?.until, async () => {
      if (this.#owns(loop, claimed)) await resume();
    }, () => this.activity?.uncertain());
    return "held";
  }

  // The gate installs its arm synchronously after reading LiveDoc. If take-up
  // gets here first, beforeTurn itself observes the claim. Only passing that
  // gate can clear the visible wait, never an attempted or even queued signal.
  async #takeUp(loop: SeatWork, claimed: SubmissionId, task: TaskId, expected?: Rearm): Promise<void> {
    const conversation = loop.conversation;
    const arm = this.#arms.get(conversation);
    if (!arm || (expected && expected !== arm.rearm) || arm.task !== task || arm.claimed !== claimed || !this.#owns(loop, claimed)) return;
    const key: RecoveryKey = { task, conversation, kind: "generation" };
    const check = () => this.#arms.get(conversation) !== arm ? "unknown" :
      this.#permission(key, loop, claimed, arm.rearm, () => this.#takeUp(loop, claimed, task, arm.rearm));
    const result = await this.harness.commit(tx => reconcileGeneration(tx, key, claimed, arm.signal.name,
      arm.gate, check, () => tx.signal(task, arm.signal, arm.gate, {})), this.own);
    if (this.#arms.get(conversation) === arm) {
      if (result === "poll") this.#arms.delete(conversation);
      else if (result === "unknown" || result === "held") this.#reportRecovery(key, result);
    }
  }

  async #restoreListen(loop: SeatWork, claimed: SubmissionId, generation: TaskId, task: TaskId, call: string, seq: number,
    rearm = new Rearm()): Promise<void> {
    const conversation = loop.conversation;
    const key: RecoveryKey = { task, conversation, kind: "listen" };
    const check = () => this.#permission(key, loop, claimed, rearm,
      () => this.#restoreListen(loop, claimed, generation, task, call, seq, rearm));
    const before = check();
    const result = before === "owned" ? await this.harness.commit(
      tx => reconcileListen(tx, key, claimed, generation, call, seq, check), this.own) : before;
    this.#reportRecovery(key, result);
  }

  /** A run of the conversation held at its gate by the owner: listed so. */
  #heldAt(conversation: ConversationId, reason: GateHold["reason"]): void {
    const entry = this.#entries.get(conversation);
    if (entry === undefined || (entry.wait?.on === "hold" && entry.wait.reason === reason)) return;
    entry.wait = { on: "hold", reason };
    entry.since = Date.now();
    void this.#changed();
  }

  /** A run of the conversation went past its gate: listed at work. */
  #unheld(conversation: ConversationId): void {
    const entry = this.#entries.get(conversation);
    if (entry?.wait === undefined) return;
    delete entry.wait;
    entry.since = Date.now();
    void this.#changed();
  }

  /** A run of the conversation parked at its gate: listed as waiting to be taken up, and whoever waits for a park is told. */
  #parkedAt(conversation: ConversationId): void {
    this.#parks.add(conversation);
    // Resolve every waiter: a parent conversation whose parked tool task awaits this child may now be parked too.
    for (const [waiting, resolver] of [...this.#parked]) {
      this.#parked.delete(waiting);
      resolver.resolve();
    }
    const entry = this.#entries.get(conversation);
    if (entry !== undefined && entry.wait?.on !== "taken-up") {
      entry.wait = { on: "taken-up" };
      entry.since = Date.now();
      void this.#changed();
    }
  }

  /** The conversation's run ended, or was stopped: it is listed no more. */
  #ended(conversation: ConversationId): void {
    this.#arms.delete(conversation);
    this.#parks.delete(conversation);
    this.#parked.get(conversation)?.resolve();
    this.#parked.delete(conversation);
    if (this.#entries.delete(conversation)) void this.#changed();
  }

  /** The runs at work or waiting changed: their record is told, and settles once it is kept. */
  #changed(): Promise<void> {
    if (!this.kept || this.#runs === undefined) return Promise.resolve();
    const told = (this.#listed += 1);
    return this.#runs([...this.#entries.values()].map((entry) => ({ ...entry }))).then((kept) => {
      if (told === this.#listed) this.#listUnkept = !kept;
    });
  }

  /**
   * A call outside a loop's runs' requests spent `usage` (a warm read of its last request, a picture a
   * tool of its drew, a classifier's answer to a question about what it wrote): kept in its
   * conversation's ledger (`pi.usage`) in the models' part, as the requests of its runs are, under the
   * model it was asked of (a warm read's, the one its conversation is configured to), in a commit of its
   * own under the seat's own context.
   */
  spent(loop: SeatWork, usage: PiUsage, aside: SpentAside): void {
    const { provider, id } = loop.configuredModel;
    const key = aside.of === "warm" ? `${provider}/${id}` : aside.model;
    void this.harness.commit((tx) => recordUsage(tx, loop.conversation, "models", key, usage), this.own).catch((error: unknown) => this.#unkept?.(loop.conversation, aside.of, error));
  }

  /** Runs `work` as the tool call `api` is, under `context`, the call's own: what it starts beneath itself is owned by the call. */
  async inCall<T>(api: ToolExecutionApi, loop: SeatWork, context: Context, work: () => Promise<T>): Promise<T> {
    const call: Call = { seat: this, api, loop, context, active: true };
    try {
      return await CALLS.run(call, work);
    } finally {
      call.active = false;
    }
  }

  /** The loops of the agents a tool call of the seat starts, for its team (`TeamDeps.loops`); `session`, the root session the work is for, which its runs apart from any call are keyed by. */
  teamLoops(session: string): TeamLoops {
    return {
      attachWork: this.#work?.teams?.attach,
      child: async (slot) => {
        const conversation = await this.child(slot);
        return conversation !== undefined ? this.loop(conversation, { fresh: true }, this.own) : undefined;
      },
      fork: async (callId, slot) => {
        const forked = await this.fork(callId, slot);
        return forked !== undefined ? this.loop(forked.conversation, { fresh: true, view: forked.work }, this.own) : undefined;
      },
      asyncChild: async (input, slot) => {
        const made = await this.asyncChild(input, slot);
        if (made === undefined) return undefined;
        return { loop: await this.loop(made.conversation, { fresh: true }, this.own), reporterTaskId: made.reporterTaskId };
      },
      asyncFork: async (callId, input, slot) => {
        const forked = await this.asyncFork(callId, input, slot);
        if (forked === undefined) return undefined;
        return { loop: await this.loop(forked.conversation, { fresh: true, view: forked.work }, this.own), reporterTaskId: forked.reporterTaskId };
      },
      // A kept agent's conversation is owned by a background task of its own, which ends with its turn's or job's work.
      kept: () => keptLoop(this),
      // An agent of the run started apart from any call, and every other run of it apart from one: a conversation of its own, keyed by the root session it is for and the agent's id, which a forget of that session finds it by.
      own: async (agent) => this.loop(await this.side(sideKey(session, agent.id)), { fresh: true }, this.own),
      resume: async (conversation, placement) => {
        const [loop, fixed] = await Promise.all([this.loop(conversation, { fresh: false, placement }, this.own), this.fixedContext(conversation, this.own)]);
        return { loop, fixed };
      },
      parkedTasks: (conversation) => this.parkedTasks(conversation, this.own),
      isLive: (conversation) => this.isLive(conversation, this.own),
      isTaken: (conversation) => this.isTaken(conversation),
      activeHelpers: (conversation) => this.activeHelpers(conversation, this.own),
      abortHelpers: (filter) => this.abortHelpers(filter, this.own),
      notifyHeard: () => this.notifyHeard(),
      saveOutcome: (conversation, requestId, outcome) => this.saveOutcome(conversation, requestId, outcome),
      readOutcome: (conversation, requestId, settled) => this.readOutcome(conversation, requestId, settled),
      saveMember: (parentConversation, id, data) => this.saveMember(parentConversation, id, data),
      readMembers: (parentConversation) => this.readMembers(parentConversation),
      abort: (conversation) => this.abort(conversation),
      evict: (conversation) => this.evictLoop(conversation),
    };
  }

  async #conversation(id: ConversationId, context: Context): Promise<Conversation> {
    const handle = await this.harness.conversation(id, context);
    if (handle === undefined) throw new Error(`The seat holds no conversation ${id}.`);
    return handle;
  }

  /**
   * A loop's conversation offers its agent's tools as its agent holds them, through the wraps of its
   * own extension (`#wrapsOf`), exactly those and in its definition's order. Under the seat's own
   * context: its run waits on it.
   */
  async #prepare(loop: SeatWork): Promise<void> {
    const context = this.own;
    let added = false;
    for (const tool of loop.tools) {
      // Registered as it is declared to every agent of the run, so what the seat registers never turns on which agent held it first; a declaration that changed since (a host's tool reworded) replaces the one before.
      const registered = this.#tools.get(tool.name);
      if (registered !== undefined && registered.description === tool.general.description && JSON.stringify(registered.parameters) === JSON.stringify(tool.general.parameters)) continue;
      this.#tools.set(tool.name, this.#tool(tool));
      added = true;
    }
    if (added) this.#install();
    await this.#keepOffered(loop.conversation, loop.tools);
    const handle = await this.#conversation(loop.conversation, context);
    const own = loop.tools.flatMap((tool) => {
      const registered = this.#tools.get(tool.name);
      return registered !== undefined ? [registered] : [];
    });
    // A fresh conversation (including a child conversation, which Pi's `createAgent` seeds with its owner's `AgentDoc`) starts with its own agent's tools alone; a continuing conversation preserves tools found or loaded earlier on it, keeping `AgentDoc.modelTools` and the runner's `#own` in lockstep.
    const fresh = this.#begins.get(loop)?.from === "fresh";
    if (!fresh) {
      const savedKeys = await this.harness.snapshot(SECTION_KEYS, loop.conversation, context);
      if (savedKeys !== undefined) loop.seedOpeningKeys(savedKeys.keys);
    }
    const agent = fresh || this.#placements.has(loop) ? undefined : await this.harness.snapshot(AgentDoc, loop.conversation, context);
    const enabled = Array.isArray(agent?.tools) ? agent.tools : [];
    const offered = Array.isArray(agent?.modelTools) ? agent.modelTools : [];
    const ownNames = new Set(loop.tools.map((tool) => tool.name));
    const candidateLoaded = offered.filter((name) => !ownNames.has(name) && enabled.includes(name));
    let clearedByReset = false;
    if (!fresh && candidateLoaded.length > 0) {
      const ctxNow = await handle.context(context);
      const activeLoaded = new Set(
        ctxNow.entries.flatMap((entry) =>
          entry.kind === "pi.system" && entry.model !== undefined
            ? entry.model.flatMap((m) => (m.role === "system" ? (m.toolsAdded ?? []).map((t) => t.name) : []))
            : [],
        ),
      );
      if (ctxNow.head?.kind === ResetEntry.kind && activeLoaded.size === 0) clearedByReset = true;
    }
    let restored: readonly LoopHeldTool[] = [];
    if (!fresh && !clearedByReset && candidateLoaded.length > 0 && loop.hasRestoreLoadedTools) {
      restored = await loop.restoreLoadedTools(candidateLoaded);
      let restoredAdded = false;
      for (const tool of restored) {
        const registered = this.#tools.get(tool.name);
        if (registered !== undefined && registered.description === tool.general.description && JSON.stringify(registered.parameters) === JSON.stringify(tool.general.parameters)) continue;
        this.#tools.set(tool.name, this.#tool(tool));
        restoredAdded = true;
      }
      if (restoredAdded) this.#install();
      if (restored.length > 0) await this.#keepOffered(loop.conversation, restored);
    }
    const restoredNames = new Set(restored.map((tool) => tool.name));
    const loaded = clearedByReset
      ? []
      : loop.hasRestoreLoadedTools
        ? candidateLoaded.filter((name) => restoredNames.has(name) && this.#tools.has(name))
        : candidateLoaded.filter((name) => this.#tools.has(name));
    const found = enabled.filter((name) => {
      if (ownNames.has(name) || !this.#tools.has(name)) return false;
      if (offered.includes(name)) return loaded.includes(name);
      return !clearedByReset;
    });
    if (found.length > 0) this.#enabled.set(loop, found);
    else this.#enabled.delete(loop);
    const wraps = this.#wrapsOf([...loop.tools, ...restored]);
    const tools = [...own, ...found.flatMap((name) => this.#tools.get(name) ?? [])];
    const sectionsExt = this.#sectionsOf(loop.openingKeys());
    this.#wrapExt.set(loop, wraps);
    this.#sectionExt.set(loop, sectionsExt.name);
    await handle.configure({ tools, modelTools: [...own, ...loaded.flatMap((name) => this.#tools.get(name) ?? [])], extensions: { add: [wraps, sectionsExt] }, compaction: loop.compactionPolicy() }, context);
    loop.provider = (await this.harness.snapshot(ProviderDoc, loop.conversation, context))?.sessionId;
  }

  /**
   * The extension registering Pi's `PromptSection`s for `keys` (verbatim, `tag: false`), installed
   * once per ordered key list: each section renders from its conversation's active loop, or keeps
   * its shown value where no loop is attached.
   */
  #sectionsOf(keys: readonly string[]): Extension {
    const name = `${RPH}.sections.${createHash("sha256").update(JSON.stringify(keys)).digest("hex").slice(0, 16)}`;
    const extension = defineExtension({
      name,
      sections: keys.map((key) =>
        section(
          key,
          (input) => {
            const loop = this.#loops.get(input.conversationId);
            return loop === undefined ? input.shown[key] : loop.sectionText(key);
          },
          { tag: false },
        ),
      ),
    });
    if (!this.#sections.has(name)) {
      this.#registry.install(extension);
      this.#sections.add(name);
    }
    return extension;
  }

  /**
   * The extension of wraps that makes each of `tools` what its agent holds (its description and
   * schema), installed the first time an agent holds that set: one for each set, named by its digest,
   * so that two agents that hold their tools alike share one.
   */
  #wrapsOf(tools: readonly LoopHeldTool[]): Extension {
    const held = tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters, leftOut: tool.leftOut ?? [], added: tool.added ?? [] }));
    const name = `${RPH}.as.${createHash("sha256").update(JSON.stringify(held)).digest("hex").slice(0, 16)}`;
    const extension = defineExtension({
      name,
      wraps: held.flatMap((as) => {
        const base = this.#tools.get(as.name);
        if (base === undefined) return [];
        return [
          wrapTool(base, (tool) => ({
            ...tool,
            description: as.description,
            parameters: as.parameters,
            // A list given as text read as the list, by the schema the agent holds, before Pi checks the call.
            prepareArguments: (args) => listsRead(as.parameters, args),
            // What the agent was handed without never reaches the tool: an argument its file leaves out that the call sent anyway is dropped and the answer says so; one the harness added is the gate's.
            execute: async (args, api, context) => {
              const handed = handedOnly(as, argumentsOf(args));
              const result = await tool.execute(handed.args, api, context);
              if (handed.leftOut.length === 0 || "kind" in result) return result;
              const line = this.#loops.get(api.conversationId)?.leftOut(as.name, handed.leftOut);
              return line === undefined || line === "" ? result : { ...result, output: [...(result.output ?? []), { type: "text", text: line }] };
            },
          })),
        ];
      }),
    });
    if (!this.#wraps.has(name)) {
      this.#registry.install(extension);
      this.#wraps.add(name);
    }
    return extension;
  }

  /**
   * What a pass of the steps before a call holds of the call's own task (`CallPass`): its memos, the
   * word delivered on a key it waits on (`rph.approval`), and the id a question of it is known by,
   * which names the root session the seat holds, the call's task and the key.
   */
  #pass(api: HookApi, context: Context): CallPass {
    const owner = this.#owner;
    return {
      // A chat's database's seat is named by its chat alone, whichever session opened it; a seat of a session's own, by that session.
      question: (key) => questionId({ ...(this.#db !== undefined && this.chat !== undefined ? { chat: this.chat } : { ...(owner?.chat !== undefined ? { chat: owner.chat } : {}), session: owner?.session ?? "" }), conversation: api.conversationId, task: api.taskId, key }),
      kept: async <T extends JsonValue>(name: string) => api.memo<T>(name, context),
      keep: async (name, value) => {
        await api.memo(name, value as never, context);
      },
      answer: async (key) => {
        const state = await api.readSignal(APPROVAL, key, context);
        if (state?.kind !== "value") return undefined;
        return state.value.go ? { go: true } : { go: false, ...(state.value.reason !== undefined ? { reason: state.value.reason } : {}) };
      },
      tell: (id) => {
        if (this.#told.has(id)) return false;
        this.#told.add(id);
        return true;
      },
    };
  }

  /** Tells the host each question a call's task kept and no answer settled is taken down (`ApprovalSettled.takenDown`): its own and one per lane its tool gave. */
  async #takeDown(api: HookApi, context: Context, how: "stopped" | "ended"): Promise<void> {
    const settled = this.#settled;
    if (settled === undefined) return;
    const lanes = await api.memo<JsonValue>(LANES_KEPT, context);
    const keys = [QUESTION, ...(Array.isArray(lanes) ? lanes.flatMap((one) => (typeof one === "object" && one !== null && !Array.isArray(one) && typeof one["lane"] === "string" ? [`${QUESTION}:${one["lane"]}`] : [])) : [])];
    for (const key of keys) {
      const kept = await api.memo<JsonObject>(`${ASKED}:${key}`, context);
      if (kept === undefined || (await api.memo<boolean>(`${SETTLED}:${key}`, context)) === true) continue;
      const ask = kept["ask"];
      const scope = kept["scope"];
      if (typeof ask !== "object" || ask === null || Array.isArray(ask) || typeof ask["id"] !== "string" || typeof scope !== "object" || scope === null || Array.isArray(scope)) continue;
      // Told once, though the call's end is given to the steps after it more than once.
      if (this.#takenDown.has(ask["id"])) continue;
      this.#takenDown.add(ask["id"]);
      await settled(scope as unknown as RunScope, ask["id"], { takenDown: how });
      await api.memo(`${SETTLED}:${key}`, true, context);
    }
  }

  /** The loop of a conversation, made in this process; waited for where none is made yet (a call a restart left to run again, whose work is taken up later), as long as `context` lets it wait. */
  async #loopFor(conversation: ConversationId, context: Context): Promise<SeatWork> {
    const loop = this.#loops.get(conversation);
    if (loop !== undefined) return loop;
    let made = this.#made.get(conversation);
    if (made === undefined) {
      made = Promise.withResolvers<SeatWork>();
      this.#made.set(conversation, made);
    }
    // Its run waits there, as it stood, for a run of this process to take it up: parked, as one at its gate is (its call's question, where it waits on one, told again once it is).
    if (!this.#taken.has(conversation)) this.#parkedAt(conversation);
    return awaitWithContext(made.promise, context);
  }

  /**
   * Runs a tool found through `tool_use` as a call nested under the carrier's call being run (Pi's
   * `executeTool`, awaited): registered as every agent of the run is declared it, and enabled for the
   * loop's conversation (never offered to its model), so Pi resolves it among the tools a call may call.
   */
  async found(loop: SeatWork, callId: string, tool: LoopHeldTool, args: JsonObject): Promise<FoundCall> {
    const call = this.#call();
    if (call === undefined || call.api.callId !== callId) throw new Error(`A found tool runs inside its carrier's call ${callId}, which is not the call being run.`);
    if (this.#tools.get(tool.name) === undefined) {
      this.#tools.set(tool.name, this.#tool(tool));
      this.#install();
    }
    await this.#keepOffered(loop.conversation, [tool]);
    const handle = await this.#conversation(loop.conversation, call.context);
    const enabled = [...loop.tools.map((one) => one.name), ...(this.#enabled.get(loop) ?? [])];
    if (!enabled.includes(tool.name)) {
      const names = [...(this.#enabled.get(loop) ?? []), tool.name];
      this.#enabled.set(loop, names);
      const tools = [...loop.tools.map((one) => one.name), ...names].flatMap((name) => this.#tools.get(name) ?? []);
      await handle.configure({ tools }, call.context);
    }
    // Started by its key, so a carrier run again finds the call it made; the first run waits on it holding nothing (a question the found call asks may wait for days, and a restart).
    const nested = await call.api.executeTool(tool.name, args, call.context, { key: FOUND, wait: false });
    if (call.api.wake === undefined) return { parked: nested.taskId };
    const result = await nested.result(call.context);
    const details = result.details;
    const kept = typeof details === "object" && details !== null && !Array.isArray(details) ? details : {};
    const read = Array.isArray(kept[FOUND_READ]) ? (kept[FOUND_READ] as unknown as ToolContent[]) : [];
    // Whether it failed as the steps after it answered it: Pi fails a nested call whose data does not fit, which the model's answer is not.
    const isError = typeof kept[FOUND_FAILED] === "boolean" ? kept[FOUND_FAILED] : result.isError;
    return { read, isError, ...(kept[FOUND_DETAILS] !== undefined ? { details: kept[FOUND_DETAILS] } : {}) };
  }

  /**
   * A model's call's result with its data as Pi will keep it: the tool's own where it fits the tool's
   * schema; dropped where it does not, or where a tool that gives data gave none, the seat's `misfit`
   * told and Pi's report of it kept back, so that what the model reads stands as it is. A call that
   * ended without its tool's answer (`code`) has none to check.
   */
  #fitted(task: TaskId, tool: string, result: ToolExecutionResult, code: string | undefined): ToolExecutionResult {
    const misfit = this.#misfitOf(tool, result, code);
    if (misfit === undefined) return result;
    this.#dropped.add(task);
    this.#misfit?.(tool, misfit);
    const { structuredOutput: _dropped, ...rest } = result;
    return rest;
  }

  /** A script's call's answer as Pi is to judge it: the data of a tool Pi is given no schema for is left out, so the script gets the tool's words, as from a tool that gives no data. A park passes through untouched. */
  #scriptData<T extends ToolExecutionResult | ToolPark>(tool: string, result: T): T {
    if ("kind" in result) return result;
    const schema = this.#dataSchemas.get(tool);
    if (result.structuredOutput === undefined || (schema !== undefined && unreadSchema(schema) === undefined)) return result;
    const { structuredOutput: _dropped, ...rest } = result;
    return rest as T;
  }

  /** Where the data of a call of `tool` that ran (no `code`) does not fit the tool's schema, or is missing from an answer not marked an error; none for a tool that gives no data. */
  #misfitOf(tool: string, result: ToolExecutionResult, code: string | undefined): DataMisfit | undefined {
    const schema = this.#dataSchemas.get(tool);
    if (schema === undefined || code !== undefined) return undefined;
    // A schema no data can be checked by: any data its answer gives is left out, and none to leave out is no misfit.
    const unread = unreadSchema(schema);
    if (unread !== undefined) return result.structuredOutput === undefined ? undefined : unread;
    if (result.structuredOutput === undefined) return result.isError === true ? undefined : { at: "", kind: "required" };
    return dataMisfit(schema, result.structuredOutput);
  }

  /**
   * The documents of `conversation` its agent's own tools keep (`TODO`, `WORKFLOW`), read as they
   * stand now: each written through in the call that changes it (that call's commit), or the seat's
   * own commit outside one.
   */
  async #kept(conversation: ConversationId, context: Context): Promise<KeptDocs> {
    const [todo, workflow] = await Promise.all([this.harness.snapshot(TODO, conversation, context), this.harness.snapshot(WORKFLOW, conversation, context)]);
    let list = { work: todo?.work ?? null, items: [...(todo?.items ?? [])] };
    let followed = { work: workflow?.work ?? null, chosen: workflow?.chosen ?? null, loaded: [...(workflow?.loaded ?? [])], skills: [...(workflow?.skills ?? [])] };
    const commit = async (change: (tx: Parameters<Parameters<Harness["commit"]>[0]>[0]) => Promise<void>): Promise<void> => {
      const call = this.#call();
      if (call !== undefined) await call.api.commit(change, call.context);
      else await this.harness.commit(change, this.own);
    };
    return {
      todo: {
        now: (at) => (list.work === workOf(at) ? list.items : []),
        write: async (at, items) => {
          list = { work: workOf(at), items: items.map((item) => ({ text: item.text, done: item.done })) };
          const kept = list;
          await commit(async (tx) => {
            const doc = await tx.doc(TODO, conversation);
            doc.work = kept.work;
            doc.items = kept.items.map((item) => ({ ...item }));
          });
        },
      },
      workflow: {
        now: (at) => (followed.work === workOf(at) ? { ...(followed.chosen !== null ? { chosen: followed.chosen } : {}), loaded: followed.loaded, skills: followed.skills } : { loaded: [], skills: [] }),
        write: async (at, value) => {
          followed = { work: workOf(at), chosen: value.chosen ?? null, loaded: [...value.loaded], skills: [...value.skills] };
          const kept = followed;
          await commit(async (tx) => {
            const doc = await tx.doc(WORKFLOW, conversation);
            doc.work = kept.work;
            doc.chosen = kept.chosen;
            doc.loaded = [...kept.loaded];
            doc.skills = [...kept.skills];
          });
        },
      },
    };
  }

  /** Where the row of the same call is kept for `agent` of `run` (`REPEATS`). */
  repeats(run: string, agent: string): RepeatsKept {
    // The job's task the run is, found once: a run that is no job's keeps nothing here.
    let task = this.#jobTasks.get(run);
    if (task === undefined) {
      task = this.harness.snapshot(JOBS, run, this.own).then((job) => (job === undefined ? undefined : (job.task as TaskId)));
      this.#jobTasks.set(run, task);
    }
    const found = task;
    const write = async (change: (doc: { wrote: string[]; rows: { [agent: string]: JsonObject } }) => void) => {
      const on = await found;
      if (on === undefined) return;
      await this.harness.commit(async (tx) => {
        // A task that has ended keeps no documents: the job's count ends with it.
        if ((await tx.task(on))?.state.status === "terminal") return;
        change(await tx.doc(REPEATS, on));
      }, this.own);
    };
    return {
      read: async () => {
        const on = await found;
        const doc = on === undefined ? undefined : await this.harness.snapshot(REPEATS, on, this.own);
        const row = doc?.rows[agent] as { answer?: string; counts?: { [call: string]: CallCounts }; after?: RepeatsRow } | undefined;
        return { wrote: doc?.wrote.length ?? 0, ...(row ?? {}) };
      },
      counted: async (answer, counts, after) => {
        await write((doc) => {
          doc.rows[agent] = { answer, counts: counts as unknown as JsonObject, ...(after !== undefined ? { after: after as unknown as JsonObject } : {}) };
        });
      },
      wrote: async (callId) => {
        const key = `${agent}\u0000${callId}`;
        await write((doc) => {
          if (!doc.wrote.includes(key)) doc.wrote.push(key);
        });
      },
    };
  }

  /** Keeps each of `tools` in `TOOLS` under `conversation`, as it is declared now, where this process has not kept it so there: one commit for those that changed. */
  async #keepOffered(conversation: ConversationId, tools: readonly LoopHeldTool[]): Promise<void> {
    const changed = tools.flatMap((tool) => {
      const declared: JsonObject = { general: tool.general as unknown as JsonObject, ...(tool.sequential === true ? { sequential: true } : {}), ...(tool.replay !== undefined ? { replay: tool.replay } : {}), ...(tool.callers !== undefined ? { callers: [...tool.callers] } : {}), ...(tool.constrainedSampling !== undefined ? { constrainedSampling: tool.constrainedSampling as unknown as JsonObject } : {}), ...(tool.dataSchema !== undefined ? { dataSchema: tool.dataSchema } : {}) };
      const text = JSON.stringify(declared);
      const at = `${conversation}\u0000${tool.name}`;
      return this.#offered.get(at) === text ? [] : [{ at, name: tool.name, declared, text }];
    });
    if (changed.length === 0) return;
    await this.harness.commit(async (tx) => {
      const doc = await tx.doc(TOOLS, String(conversation), null);
      for (const one of changed) doc.tools[one.name] = one.declared;
    }, this.own);
    for (const one of changed) this.#offered.set(one.at, one.text);
  }

  /** The tools of a loop's own list its conversation offers now, as Pi resolves them (its wraps applied), each as a request declares it: what the loop's requests open with. A tool a search loaded is declared where it was loaded, never in the opening. */
  async declared(loop: SeatWork): Promise<Tool[]> {
    await this.#ready.get(loop);
    const handle = await this.#conversation(loop.conversation, this.own);
    return (await handle.agent(this.own)).tools.filter((tool) => loop.tools.some((one) => one.name === tool.name)).map((tool) => toToolDeclaration(tool));
  }

  /**
   * Makes `tools`, loaded by a search, a loop's besides its own list (`AgentWork.load`): each
   * registered as every agent of the run is declared it, kept for a seat opened again, and enabled for
   * the conversation. Gives each as a request declares it.
   */
  async load(loop: SeatWork, tools: readonly LoopHeldTool[]): Promise<Tool[]> {
    await this.#ready.get(loop);
    let added = false;
    for (const tool of tools) {
      // As a loop's own: a declaration that changed since (its host changed the tool) replaces the one before.
      const registered = this.#tools.get(tool.name);
      if (registered !== undefined && registered.description === tool.general.description && JSON.stringify(registered.parameters) === JSON.stringify(tool.general.parameters)) continue;
      this.#tools.set(tool.name, this.#tool(tool));
      added = true;
    }
    if (added) this.#install();
    await this.#keepOffered(loop.conversation, tools);
    const enabled = [...(this.#enabled.get(loop) ?? [])];
    for (const tool of tools) if (!enabled.includes(tool.name) && !loop.tools.some((one) => one.name === tool.name)) enabled.push(tool.name);
    this.#enabled.set(loop, enabled);
    const handle = await this.#conversation(loop.conversation, this.own);
    await handle.configure({ tools: [...loop.tools.map((tool) => tool.name), ...enabled].flatMap((name) => this.#tools.get(name) ?? []) }, this.own);
    const callable = (await handle.agent(this.own)).callable;
    return tools.flatMap((tool) => {
      const declared = callable.find((one) => one.name === tool.name);
      return declared === undefined ? [] : [toToolDeclaration(declared)];
    });
  }

  /** The tools loaded by search a loop's model is offered now besides its own list, in order (`AgentWork.offer`). */
  async offer(loop: SeatWork, names: readonly string[]): Promise<void> {
    await this.#ready.get(loop);
    const handle = await this.#conversation(loop.conversation, this.own);
    await handle.configure({ modelTools: [...loop.tools.map((tool) => tool.name), ...names].flatMap((name) => this.#tools.get(name) ?? []) }, this.own);
  }

  #install(): void {
    this.#registry.install(
      defineExtension({
        name: RPH,
        tools: [...this.#tools.values()],
        tasks: [END, this.#said, HELPER_REPORTER, ...this.#tasks.values()],
        hooks: [
          hook(GenerationTask, {
            // The gate before each request: a run no run of this process works on (one a restart left, or a fresh run started by `rph.said` at a boundary) parks here until one takes it up (`run`). Runs are identified by `pi.live.run.inputs[0]` (shared across every tool round of the same run, distinct across consecutive runs).
            beforeTurn: async (turn, api, hookContext) => {
              const conversation = api.conversationId;
              const live = await api.snapshot(LiveDoc, conversation, hookContext);
              const runKey = live?.run?.inputs[0];
              const task = api.taskId;
              const loop = this.#loops.get(conversation);
              const placement = loop && this.#placements.get(loop);
              const teams = this.workTeams;
              const ownsPlacement = () => !!loop && runKey !== undefined && live?.run?.taskId === task &&
                !hookContext.abortSignal?.aborted && this.workTeams === teams && this.#placements.get(loop) === placement &&
                this.#owns(loop, runKey);
              let admitted = true;
              if (placement && teams && runKey !== undefined && !teams.pinned(conversation, placement, task)) {
                admitted = await teams.advance(conversation, placement, runKey, task, ownsPlacement).catch(() => false);
              }
              const guard = () => {
                const taken = loop && runKey !== undefined && live?.run?.taskId === task && this.#owns(loop, runKey);
                const rearm = new Rearm();
                const refused = placement && (!admitted || !ownsPlacement() || !teams?.pinned(conversation, placement, task));
                const allowed = taken && (refused ? "unknown" : this.#permission({ task, conversation, kind: "generation" },
                  loop, runKey, rearm, () => this.#takeUp(loop, runKey, task, rearm)));
                if (allowed === "owned") return;
                const signal = allowed === "held" ? HOLD : TAKEN_UP;
                const gate = `${this.#openId}:${conversation}:${++this.#holds}`;
                if (runKey !== undefined && live?.run?.taskId === task) {
                  this.#arms.set(conversation, { task, claimed: runKey, gate, signal, rearm });
                }
                if (allowed !== "held") this.#parkedAt(conversation);
                if (allowed === "unknown") this.activity?.uncertain();
                if (!taken && runKey !== undefined && !this.#claiming.has(conversation) && !this.#fromRestart.has(runKey) && !this.#notifiedUnclaimed.has(runKey)) {
                  this.#notifiedUnclaimed.add(runKey);
                  for (const listener of [...this.#unclaimedListeners]) queueMicrotask(() => outsideCall(() => listener(conversation, runKey)));
                }
                return { sleep: { signals: [signal.key(gate)] } };
              };
              const sleep = guard();
              if (sleep) return sleep;
              this.#arms.delete(conversation);
              this.#parks.delete(conversation);
              if (turn.poll === true) {
                this.#unheld(conversation);
                return undefined;
              }
              // Held at the child's concurrency gate (`limits.turn.agentsAtOnce` / `limits.chat.agentsAtOnce`): parks on `PLACE` until a place is granted.
              const place = loop?.placeAt?.();
              if (place !== undefined) {
                const placeKey = `${this.#openId}:${conversation}:place:${(this.#holds += 1)}`;
                void place.until
                  .then(() => {
                    if (loop?.aborted !== true) return this.harness.signal(api.taskId, PLACE, placeKey, {}, this.own);
                    return undefined;
                  })
                  .catch(() => undefined);
                return { sleep: { signals: [PLACE.key(placeKey)] } };
              }
              // The runner's steps before the request, and what they put in place written to the record: the gate waits for Pi to place it, and passes when asked again.
              const wrote = loop !== undefined ? await awaitWithContext(loop.gate(), hookContext) : false;
              if (wrote) return { sleep: { until: api.now() } };
              // The runner can have yielded to a newly held owner during gate().
              const late = guard();
              if (late) return late;
              const gate = loop && this.#requests.get(loop);
              if (gate && loop && runKey !== undefined) {
                this.#cuts.delete(loop);
                const pin = { conversationId: conversation, taskId: task, submissionId: runKey, attempt: turn.attempt };
                const bound = this.requestGate(pin);
                const current = () => !hookContext.abortSignal?.aborted && bound?.current() === true && !gate.held();
                try {
                  await gate.settled();
                  const before = await api.snapshot(AgentDoc, conversation, hookContext);
                  const ready = this.#talkStarts.get(loop);
                  const cut = await this.harness.commit(async tx => {
                    const cut = await gate.prepare(tx, pin, current);
                    if (cut.on) {
                      const { model, thinkingLevel } = cut.on;
                      await configure(tx, conversation, { model: { provider: model.provider, modelId: model.id },
                        thinkingLevel, compaction: loop.compactionPolicy(model) });
                    }
                    // prepare matched this task and placed input against Pi. Publish
                    // the first cancellable Talk on that same writer, before dispatch.
                    if (ready) {
                      const about = await tx.doc(ABOUT, String(conversation), {}) as unknown as RunAbout;
                      const status = (await tx.task(task))?.state.status;
                      const scope = loop.stamp?.scope;
                      if (status !== "running" || about.what !== "talk" || !scope || about.scope.user !== scope.user ||
                          about.scope.chat !== scope.chat || about.scope.session !== scope.session || about.scope.turn !== scope.turn ||
                          !this.activeTalk(conversation, task, runKey, about.run, about.agent)) throw new Error("request_lost");
                      await ready(tx);
                    }
                    if (!current() || !cut.current()) throw new Error("request_lost");
                    return cut;
                  }, hookContext);
                  if (ready) this.#talkStarts.delete(loop);
                  const parked = guard();
                  if (parked) return parked;
                  // Pi resolves the agent once per phase, before invoking its
                  // hooks. Re-enter prepare on the same task to read the change.
                  if (cut.on) {
                    loop.configuredModel = cut.on.model;
                    if (before?.model?.provider !== cut.on.model.provider || before.model.modelId !== cut.on.model.id ||
                      before.thinkingLevel !== cut.on.thinkingLevel) return { sleep: { until: api.now() } };
                  }
                  this.#cuts.set(loop, cut);
                } catch (error) {
                  if (hookContext.abortSignal?.aborted) throw error;
                  const parked = guard();
                  if (parked) return parked;
                  // Pi reports and skips a thrown extension hook. Fail the work
                  // itself so that no request can fall through to defaults.
                  loop.fail(error);
                }
              }
              this.#unheld(conversation);
              return undefined;
            },
            deferredPolicy: async (_info, api) => this.#loops.get(api.conversationId)?.deferredPolicy(),
            onDeferredFallback: async ({ waitedMs, reason }, api) => this.#loops.get(api.conversationId)?.deferredFallback({ waitedMs, reason }),
            beforeRequest: async (_request, api, hookContext) => {
              const loop = this.#loops.get(api.conversationId);
              if (loop === undefined) return undefined;
              // A list of what is at work that the store refused is written again, round after round, until one is kept.
              if (this.#listUnkept) await this.#changed();
              try {
                // A request a restart cut, made again now (`restarted`): its run is told so first, with what Pi kept of its answer.
                const restart = await restartedBefore(api, hookContext);
                // What waits before a request (an agent held while its job asks the owner) ends with its invocation, so a close of the seat is not held up by it: the run is left as the close leaves it.
                const cut = this.#cuts.get(loop);
                if (!cut && this.#requests.has(loop)) throw new Error("request_unprepared");
                const messages = await awaitWithContext(loop.beforeRequest(restart, cut?.on), hookContext);
                if (cut) await this.harness.commit(tx => cut.verify(tx), hookContext);
                return { messages };
              } catch (error) {
                if (hookContext.abortSignal?.aborted === true) throw error;
                this.#cuts.delete(loop);
                // Anything else that throws here (the run's point, the runner's request hook, this record of the work) pi durable would pass over and make the request with nothing prepared for it: it is kept, and the run fails with it, whole, as it does off a seat.
                loop.fail(error);
                return undefined;
              }
            },
            // A run an open found cut off that takes an answer is counted from naught again.
            afterResponse: async (message, api) => {
              const conversation = api.conversationId;
              if (!this.#cut.has(conversation) || message.stopReason === "error" || message.stopReason === "aborted") return;
              this.#cut.delete(conversation);
              await this.harness.commit(async (tx) => {
                const doc = await tx.doc(CUTS, String(conversation), { times: 0 });
                Object.assign(doc, { times: 0, takeovers: 0 });
              }, this.own);
            },
            afterTools: async (_assistant, results, api, hookContext) => {
              // The round's results as Pi keeps them: what of them its work never heard (a call Pi ended at an open, before the work was made) is answered from them.
              const entries = (await Promise.all(results.map((id) => api.entry(id, hookContext)))).flatMap((entry) => (entry !== undefined ? [entry] : []));
              const loop = this.#loops.get(api.conversationId);
              if (loop === undefined || !loop.started) {
                if (entries.length > 0) this.#missedAfterTools.set(api.conversationId, entries);
                return undefined;
              }
              return (await loop.afterTools(entries)) ? { tasks: [hookTask(END, null)] } : undefined;
            },
            // A request the host stopped during (`interrupted`: a crash or a close of an earlier process cut it), and a failed request of a run no run of this process works on, are made again at once: the attempt prepares from the top, where the run parks at its gate until it is taken up, its conversation then configured to the model its agent has now; so no run found at an open asks a model before it is taken up. Every other failed try is its runner's to decide (`SeatWork.failed`), with the tries before it in this row as Pi's record of the run keeps them; the wait it answers is Pi's durable sleep. An overflow too: compaction is off on a seat, so nothing is compacted ahead of this answer.
            onFailedAttempt: async (failure, api, hookContext) => {
              const conversation = api.conversationId;
              // A request a restart cut is no failure of its connection: it is made again at once, with no switch and outside the count of retries, and the attempt that makes it again knows it by Pi's record of its run (`RESTARTED`).
              if (failure.interrupted === true) {
                const live = await api.snapshot(LiveDoc, conversation, hookContext);
                if (live?.generation?.deferred !== undefined) {
                  await api.memo(`${RESTARTED_POLL}${failure.attempt}`, true, hookContext);
                } else {
                  await api.memo(`${RESTARTED}${failure.attempt}`, true, hookContext);
                  const info: JsonObject = {
                    at: api.now(),
                    ...(live?.generation?.model?.modelId !== undefined ? { model: live.generation.model.modelId } : {}),
                    ...(failure.message !== undefined ? { partial: true } : {}),
                  };
                  await api.memo(`${RESTARTED_INFO}${failure.attempt}`, info, hookContext);
                }
                return { retry: true, delayMs: 0 };
              }
              if (!this.#taken.has(conversation)) return { retry: true, delayMs: 0 };
              const work = this.#loops.get(conversation);
              if (work === undefined) return { retry: false };
              // What the decision waits on (rescue / follow-model) ends with its invocation, so a close of the seat is not held up by it: the try is then made again at once by the run that takes it up.
              try {
                const gate = this.#requests.get(work);
                await gate?.settled();
                return await awaitWithContext(work.failed(await rowOf(api, hookContext, gate?.floor()), failure.compactable, failure.message?.errorMessage), hookContext);
              } catch (error) {
                if (hookContext.abortSignal?.aborted === true) return { retry: true, delayMs: 0 };
                throw error;
              }
            },
            onYield: async (answer, api) => {
              const loop = this.#loops.get(api.conversationId);
              if (loop === undefined) return undefined;
              const content = await loop.onYield(answer);
              return content !== undefined ? { kind: "continue", continue: content } : undefined;
            },
          }),
          hook(CompactionTask, {
            beforeCompact: async (compaction, api, hookContext) => {
              const loop = this.#loops.get(api.conversationId);
              // Always return an explicit decision (`decline` or `summary`), NEVER `undefined` (which would invoke Pi's built-in `PI_WORDS` summarizer).
              if (loop === undefined || !loop.hasCompaction) return { kind: "decline" };
              const handle = await this.#conversation(api.conversationId, hookContext);
              const view = await handle.context(hookContext);
              const live = await api.snapshot(LiveDoc, api.conversationId, hookContext);
              const status = live?.compactions?.find((c) => c.taskId === api.taskId);
              const blocking = status?.blocking ?? true;
              const reason: "would-not-fit" | "background" | "refused" | "asked" =
                compaction.reason === "overflow"
                  ? "refused"
                  : compaction.reason === "manual"
                    ? "asked"
                    : blocking
                      ? "would-not-fit"
                      : "background";
              const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
              const laid = requestLaid(view, { first: loop.openingFirst, keyOf: (key) => loop.keyOf(key), notices: loop.openingNotices(), ...(loop.inboxPart !== undefined ? { inbox: loop.inboxPart } : {}), words: loop.words() });
              const nonSystem: { message: Message; source: Source }[] = [];
              laid.messages.forEach((message, i) => {
                const source = laid.sources[i];
                if (isSystemOnlyRecordMessage(message, source, entries)) return;
                nonSystem.push({ message, source });
              });
              const startCount = fixedCount(view, { messages: nonSystem.map((x) => x.message), sources: nonSystem.map((x) => x.source) });
              const cutIds = new Set(compaction.entries.map((entry) => entry.id));
              const prefix = nonSystem
                .filter(({ source }) => {
                  const id = source === undefined ? undefined : "entry" in source ? source.entry : source.of;
                  return id !== undefined && cutIds.has(id);
                })
                .map((x) => x.message);
              const start = nonSystem.slice(0, startCount).map((x) => x.message);
              // Fixed context and opening are never compacted (`Q13`): summarize only entries strictly past `startCount`.
              let work = prefix.length > startCount ? prefix.slice(startCount) : [];
              let prior: string | undefined;
              if (view.head?.kind === CompactionEntry.kind && work.length > 0) {
                const headData = view.head.data;
                if (typeof headData === "object" && headData !== null && !Array.isArray(headData) && typeof headData["summary"] === "string") {
                  prior = headData["summary"];
                  work = work.slice(1);
                }
              }
              work = work.filter(sent);
              const est = loop.estimate();
              const ratio = est?.charsPerToken ?? this.#tokens.charsPerToken;
              const pictureTokens = est?.imageTokens ?? this.#tokens.pictureTokens;
              const before = requestTokens(laid.messages, ratio, pictureTokens);
              const window = loop.configuredModel.contextWindow > 0 ? loop.configuredModel.contextWindow : undefined;
              const forkSave = async (): Promise<WorkMaker | undefined> => {
                const latestPage = await handle.entries({ order: "descending" }, 1, undefined, this.own);
                const newest = latestPage.items[0]?.id ?? view.entries.at(-1)?.id;
                if (newest === undefined) return undefined;
                const forkedConv = await this.harness.commit(
                  async (tx) => (await tx.forkConversation(api.conversationId, newest, { ownership: { kind: "task", taskId: api.taskId } })).id,
                  this.own,
                );
                const forkWork = nonSystem.slice(startCount).map((x) => x.message).filter(sent);
                return this.loop(forkedConv, { fresh: true, view: forkWork }, this.own);
              };
              const memo: CompactionMemo = {
                get: <T extends JsonValue>(name: string) => api.memo<T>(name, hookContext),
                set: async (name: string, value: JsonValue) => {
                  await api.memo(name, value as never, hookContext);
                },
              };
              const pendingNet = loop.pendingNet;
              let decision: BeforeCompactDecision;
              try {
                decision = await awaitWithContext(
                  loop.beforeCompact({
                    reason,
                    piReason: compaction.reason,
                    blocking,
                    start,
                    ...(prior !== undefined ? { prior } : {}),
                    work,
                    before,
                    ...(window !== undefined ? { window } : {}),
                    forkSave,
                    memo,
                    ...(pendingNet !== undefined ? { net: pendingNet } : {}),
                    ...(hookContext.abortSignal !== undefined ? { signal: hookContext.abortSignal } : {}),
                  }),
                  hookContext,
                );
              } catch (error) {
                if (hookContext.abortSignal?.aborted === true) throw error;
                this.#report({ kind: "extension_error", error });
                return { kind: "decline" };
              } finally {
                if (pendingNet !== undefined) {
                  loop.setPendingNet(undefined);
                  await handle.configure({ compaction: loop.compactionPolicy() }, this.own).catch(() => undefined);
                }
              }
              if (decision.kind === "decline") return { kind: "decline" };
              if (!blocking && reason === "background") this.#watchBackgroundCompaction(api.taskId, loop, decision.before);
              return { kind: "summary", summary: decision.summary, model: decision.model, data: decision.data };
            },
          }),
          hook(ToolTask, {
            // The steps before a call of an agent's own, asked of its loop: its counts (its answer's, the same at every wake), then the gate. A call that waits for its loop (a restart left it) waits, as long as its task does.
            beforeTool: async (call, api, hookContext) => {
              // A call woken after a restart waits for its agent's loop to be made, as long as its task does.
              const loop = await this.#loopFor(api.conversationId, hookContext);
              // And for a run of it to begin here, once the run a restart left parked is taken up: its steps are a run's.
              await awaitWithContext(loop.begun(), hookContext);
              const pass = this.#pass(api, hookContext);
              // A found tool's call, nested under its carrier's, is asked about as itself, under the carrier's call; a call a script of code mode made, under its own id.
              const decided = call.parent === undefined ? await loop.before(call.id, call.name, argumentsOf(call.arguments), pass, hookContext.abortSignal) : call.parent.key !== FOUND ? await loop.beforeScript(call.id, call.parent.callId, call.name, argumentsOf(call.arguments), pass, hookContext.abortSignal) : await loop.beforeFound(call.parent.callId, call.name, argumentsOf(call.arguments), pass, hookContext.abortSignal);
              if (decided === undefined) return undefined;
              if (decided.sleep !== undefined) return { sleep: { signals: decided.sleep.map((key) => APPROVAL.key(key)) } };
              return decided.block !== undefined ? { block: decided.block } : decided.arguments !== undefined ? { arguments: decided.arguments } : undefined;
            },
            // Every result Pi writes, by its diagnostic code: what the model reads of it is the runner's, and none of Pi's words. A call of a conversation no agent of this process works on (its run ended at the open) keeps what Pi wrote, which its rebuilt work answers in the runner's words.
            afterTool: async (call, result, api, hookContext) => {
              // Pi's note that it fitted the pictures ends no call: the call ran, and the runner says it in its own words.
              const code = result.diagnostics?.find((diagnostic) => diagnostic.code !== FITTED)?.code;
              // A call nested under another (a script's, a found tool's) that a restart cut is answered as the open's scheduler reaches it, before the run it is part of is taken up; its answer goes to its parent's call, never through the rebuilt work, so it waits for its agent's loop and a run of it here, as its `beforeTool` does, and is answered in the runner's words for a call cut off.
              const cut = call.parent !== undefined && (code === "interrupted" || code === "restart_limit");
              let loop = this.#loops.get(api.conversationId);
              if (loop === undefined && cut) {
                loop = await this.#loopFor(api.conversationId, hookContext);
                await awaitWithContext(loop.begun(), hookContext);
              }
              // A question of a call that ended without its answer, whatever ended it (a stop, the work's end, a restart that cut it off, its tool gone), no longer waits: its host is told so, from what the call's task kept alone (at an open, nothing else of its run is here). One answered is settled already.
              // One of a run no loop of this process works on was ended by the owner's stop of it (a parked run he stopped, or one he stopped while a close left it), or by the open, which takes its question down as ended.
              await this.#takeDown(api, hookContext, loop?.takenDown() ?? (this.#stopping.has(api.conversationId) || this.#stoppedAtOpen.has(api.conversationId) ? "stopped" : "ended"));
              if (loop === undefined) return undefined;
              if (call.parent !== undefined) {
                // A found tool's call, carried for the model's, is a model's call: data that does not fit is left out and told as a held call's is, and its carrier reads past Pi's failure of the nested call (`FOUND_FAILED`). A program's own call keeps its data for Pi to judge, unless its schema is none, which Pi is not given.
                const misfit = this.#misfitOf(call.name, result, code);
                const carried = call.parent.key === FOUND;
                if (misfit !== undefined && (carried || misfit.kind === "schema")) {
                  this.#misfit?.(call.name, misfit);
                  const { structuredOutput: _dropped, ...rest } = result;
                  return !carried ? loop.afterScript(call.id, call.parent.callId, call.name, argumentsOf(call.arguments), rest, code, hookContext.abortSignal) : loop.afterFound(call.parent.callId, call.name, argumentsOf(call.arguments), rest, code, hookContext.abortSignal);
                }
                return !carried ? loop.afterScript(call.id, call.parent.callId, call.name, argumentsOf(call.arguments), this.#scriptData(call.name, result), code, hookContext.abortSignal) : loop.afterFound(call.parent.callId, call.name, argumentsOf(call.arguments), result, code, hookContext.abortSignal);
              }
              return loop.after(call.id, call.name, argumentsOf(call.arguments), this.#fitted(api.taskId, call.name, result, code), code, hookContext.abortSignal);
            },
          }),
        ],
      }),
    );
  }

  /**
   * The tool of one name, declared as it is to every agent of the run (each conversation's wraps
   * make it what its own agent holds), offered only where a conversation's
   * `modelTools` names it (`deferred`), and run in the loop of the conversation that made the call.
   * pi durable bounds no output of it: what the model reads of a result is RPH's to bound
   * (`results.clipChars`). What a call of RPH's tools spends on a model (a picture drawn) is kept with
   * the conversation's requests under the model it was asked of (`spent`); a result's `usage` passes
   * on what another tool says it spent, which pi durable keeps on the result and in the
   * conversation's ledger (`pi.usage.tools`).
   */
  #tool(held: LoopHeldTool): ToolRegistration {
    if (held.dataSchema !== undefined) this.#dataSchemas.set(held.name, held.dataSchema);
    else this.#dataSchemas.delete(held.name);
    return defineTool({
      name: held.name,
      description: held.general.description,
      parameters: held.general.parameters,
      // A list given as text read as the list, before Pi checks the call (Pi's own means for it).
      prepareArguments: (args) => listsRead(held.general.parameters, args),
      deferred: true,
      replay: held.replay ?? "unsafe",
      // A program's alone (code mode's model calls) is kept from the model by Pi. One the model alone calls is kept from a script by the harness (`LoopToolCtx.scriptMay`, the runner's steps), not by Pi, whose nested calls also carry a tool the model reaches through `tool_use`.
      ...(held.callers !== undefined && !held.callers.includes("model") ? { callers: held.callers } : {}),
      // Its input's form held at the provider, where the tool says one (code mode's grammar), as Pi's own tool says it.
      ...(held.constrainedSampling !== undefined ? { constrainedSampling: held.constrainedSampling } : {}),
      // A schema no data can be checked by is not given Pi, whose own check of it would fault the call: its data is left out of every answer (`#misfitOf`).
      ...(held.dataSchema !== undefined && unreadSchema(held.dataSchema) === undefined ? { structuredOutputSchema: held.dataSchema } : {}),
      ...(held.sequential === true ? { executionMode: "sequential" as const } : {}),
      outputLimits: { maxBytes: Number.POSITIVE_INFINITY, maxLines: Number.POSITIVE_INFINITY },
      execute: async (args, api, callContext): Promise<ToolExecutionResult | ToolPark> => {
        const loop = await this.#loopFor(api.conversationId, callContext);
        // By Pi's record of the call's parent and key, never its id's look: a found tool's call nested under its carrier's runs in the carrier's place; a call a script of code mode made runs as itself.
        const parent = api.parent;
        return this.inCall(api, loop, callContext, () => (parent?.key === FOUND ? loop.executeFound(parent.callId, held.name, argumentsOf(args), callContext.abortSignal) : parent !== undefined ? loop.executeScript(api.callId, parent.callId, held.name, argumentsOf(args), callContext.abortSignal).then((result) => this.#scriptData(held.name, result)) : loop.execute(api.callId, held.name, argumentsOf(args), callContext.abortSignal)));
      },
      cancel: async (_args, api) => {
        const loop = this.#loops.get(api.conversationId);
        if (loop?.cancelParked !== undefined) await loop.cancelParked(api.callId, held.name, api.taskId, api.checkpoint);
      },
    });
  }

  /**
   * Configures a loop's conversation to the model its agent runs on and the level its calls are sent at
   * (null: the provider's own default), once its tools are offered: a change applies from its next request.
   */
  async configure(loop: SeatWork, change: Pick<AgentChange, "model" | "thinkingLevel" | "compaction">): Promise<void> {
    await this.#ready.get(loop);
    const handle = await this.#conversation(loop.conversation, this.own);
    await handle.configure(change, this.own);
  }

  /** A request pi durable makes on a conversation's model: the work of the conversation whose provider session it names gives it the connection's stream with what its run asks of the call; one no work of this process makes ends unmade. */
  #stream(model: Model<Api>, options: Pick<SimpleStreamOptions, "sessionId" | "signal" | "telemetry" | "deferred"> | undefined): AssistantMessageEventStream {
    const session = options?.sessionId;
    for (const loop of this.#loops.values()) if (loop.provider === session) {
      if (this.workTeams?.accepts(loop.conversation, this.#takenRun.get(loop.conversation)) === false) return unclaimed(model);
      if (this.#requests.has(loop)) {
        const cut = this.#cuts.get(loop);
        this.#cuts.delete(loop);
        try {
          if (!cut || options?.signal?.aborted) throw new Error("request_lost");
          cut.start();
        } catch (error) { loop.fail(error); }
      }
      return loop.stream(options);
    }
    return unclaimed(model);
  }

  /** A poll of a deferred response for a conversation: routes through the conversation's `SeatWork` so the runner receives completion/error events (`4.111`). */
  #fetchDeferred(inner: Models, model: Model<Api>, handle: DeferredHandle, options: DeferredFetchOptions | undefined): AssistantMessageEventStream {
    const session = options?.sessionId;
    for (const loop of this.#loops.values()) if (loop.provider === session) return loop.fetchDeferred(model, handle, options, (cleaned) => inner.streamDeferred(model, handle, cleaned));
    return unclaimed(model);
  }

  /** Best-effort cancellation of a deferred response when aborted, expired, or cut off (`4.111`). */
  #cancelDeferred(inner: Models, model: Model<Api>, handle: DeferredHandle, options: DeferredCancelOptions | undefined): Promise<void> {
    const cleaned = options?.sessionId !== undefined ? (({ sessionId: _ignored, ...rest }) => rest)(options) : options;
    return inner.cancelDeferred(model, handle, cleaned);
  }
}

/** The items of a record of the work (`rph.view`): each an entry's message by its place, or a message whole. */
export function itemsOf(entry: EntryRecord | undefined): Item[] {
  const data = entry?.data;
  if (data === undefined || data === null || typeof data !== "object" || !("items" in data) || !Array.isArray(data.items)) return [];
  const items: Item[] = [];
  for (const value of data.items) if (isItem(value)) items.push(value);
  return items;
}

/** An item of a record this seat wrote (`record`): an entry's message by its place, or a message whole. */
function isItem(value: unknown): value is Item {
  if (typeof value !== "object" || value === null) return false;
  if ("m" in value) return typeof value.m === "object" && value.m !== null;
  return "e" in value && typeof value.e === "number" && "i" in value && typeof value.i === "number";
}

/** A call's arguments as an object: Pi hands a tool and its hooks the arguments it checked against the tool's object schema, or, where it ran no check (a tool not offered), the model's, which are an object as pi-ai parses them. */
function argumentsOf(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};
}

/**
 * What a window kept, as its conversation's record keeps it (`WINDOW`'s data): the state, each
 * thing's text named by its sha-256 in hex (`textHash`) and written once in the record, in the entry
 * that first names it (`texts`, by hash); the point of the work it was kept at; and whether only
 * sizes changed. `known`: the hashes of the texts the record holds already, which this adds to. A
 * thing whose text could not be read back keeps naming its hash, so a later read tries it again.
 */
export function keptData(held: KeptHeld | undefined, known: Set<string>): JsonObject | undefined {
  if (held === undefined) return undefined;
  const texts: JsonObject = {};
  const things = (Array.isArray(held.state.things) ? held.state.things : []).map((thing): JsonValue => {
    if (typeof thing !== "object" || thing === null || Array.isArray(thing)) return thing;
    const { text, unreadable: _unreadable, ...rest } = thing;
    if (typeof text !== "string") return rest;
    const hash = createHash("sha256").update(text, "utf8").digest("hex");
    if (!known.has(hash)) {
      texts[hash] = text;
      known.add(hash);
    }
    return { ...rest, textHash: hash };
  });
  return { kept: { ...held.state, things }, ...(Object.keys(texts).length > 0 ? { texts } : {}), ...(held.at !== undefined ? { at: held.at } : {}), ...(held.sizesOnly ? { sizesOnly: true } : {}) };
}

function windowObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWindowState(entry: EntryRecord): entry is EntryRecord & { data: JsonObject } {
  return entry.kind === WINDOW && windowObject(entry.data) &&
    (windowObject(entry.data.kept) || (typeof entry.data.base === "number" && windowObject(entry.data.sized)));
}

export function windowState(entry: EntryRecord, byId: ReadonlyMap<number, EntryRecord>): JsonObject {
  const deltas: JsonObject[] = [];
  let at: EntryRecord | undefined = entry;
  while (at && isWindowState(at)) {
    const data: JsonObject = at.data;
    if (windowObject(data.kept)) {
      if (!deltas.length) return data.kept;
      const sizes: JsonObject = windowObject(data.kept.sizes) ? { ...data.kept.sizes } : {};
      for (const patch of deltas.reverse()) for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete sizes[key];
        else sizes[key] = value;
      }
      const { sizes: _, ...rest } = data.kept;
      return Object.keys(sizes).length ? { ...rest, sizes } : rest;
    }
    deltas.push(data.sized as JsonObject);
    at = typeof data.base === "number" && data.base < at.id ? byId.get(data.base) : undefined;
  }
  throw new Error(`Broken window checkpoint for entry ${entry.id}`);
}

function sizeDelta(a: JsonObject, b: JsonObject) {
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter(key => a[key] !== b[key]).map(key => [key, b[key] ?? null]));
}

// Every structural edit is a new checkpoint. Size changes link to the
// preceding revision only within the active head, never across a reset.
export function windowChange(held: KeptHeld, entries: readonly EntryRecord[]): JsonObject {
  const prior = held.sizesOnly && entries.findLast(isWindowState);
  const known = new Set<string>();
  for (const entry of entries) if (entry.kind === WINDOW && windowObject(entry.data) && windowObject(entry.data.texts)) {
    for (const hash of Object.keys(entry.data.texts)) known.add(hash);
  }
  const data = keptData(held, known)!;
  if (!prior) return data;
  const byId = new Map(entries.map(entry => [Number(entry.id), entry]));
  let base = prior;
  while (typeof base.data.base === "number") {
    const parent = byId.get(base.data.base);
    if (!parent || parent.id >= base.id || !isWindowState(parent)) return data;
    base = parent;
  }
  const { sizes: old, ...before } = windowState(prior, byId);
  const { sizes: current, ...next } = data.kept as JsonObject;
  if (!isDeepStrictEqual(before, next)) return data;
  const a = windowObject(old) ? old : {};
  const b = windowObject(current) ? current : {};
  const sized = sizeDelta(a, b);
  const { kept: _, ...meta } = data;
  return { ...meta, base: prior.id, sized };
}

export function standingWindow(entries: readonly EntryRecord[], texts: ReadonlyMap<string, string>, from = -1, last = Infinity) {
  const latest = entries.findLast(entry => entry.id > from && entry.id <= last && isWindowState(entry));
  return latest && keptState({ kept: windowState(latest, new Map(entries.map(entry => [Number(entry.id), entry]))) }, texts);
}

/** Every text the record's kept windows name, by its hash (`WINDOW`'s `texts`). */
export function textsIn(entries: readonly EntryRecord[]): Map<string, string> {
  const texts = new Map<string, string>();
  for (const entry of entries) {
    const data = entry.kind === WINDOW ? entry.data : undefined;
    const written = typeof data === "object" && data !== null && !Array.isArray(data) ? data.texts : undefined;
    if (typeof written !== "object" || written === null || Array.isArray(written)) continue;
    for (const [hash, text] of Object.entries(written)) if (typeof text === "string") texts.set(hash, text);
  }
  return texts;
}

/**
 * A window's state as a `WINDOW` entry keeps it (`keptData`), each thing's text read by its hash
 * from `texts` (`textsIn`); one the record holds no text for stays listed, unreadable, naming its
 * hash, and cannot be brought back while that lasts.
 */
export function keptState(data: JsonObject, texts: ReadonlyMap<string, string>): KeptWindow {
  const kept = JSON.parse(JSON.stringify(data.kept)) as { things?: unknown };
  for (const thing of Array.isArray(kept.things) ? kept.things : []) {
    if (typeof thing !== "object" || thing === null || typeof thing.textHash !== "string") continue;
    const text = texts.get(thing.textHash);
    if (text === undefined) thing.unreadable = true;
    else {
      delete thing.textHash;
      thing.text = text;
    }
  }
  return kept as unknown as KeptWindow;
}

/** Whether `message` is an empty-content tool-declaration system message (`toolsAdded` / `toolsRemoved` with no text content), managed natively by Pi Durable's `pi.system` layer rather than `rph.input`. */
function isEmptyToolSystem(message: Message): boolean {
  return message.role === "system" && message.content === "" && ((message.toolsAdded?.length ?? 0) > 0 || (message.toolsRemoved?.length ?? 0) > 0);
}

/** Whether a laid context message belongs to Pi's system layer (the baseline opening, a `pi.system` entry, or a legacy empty-content tool-declaration `rph.input` entry) and is excluded from record-vs-work comparison. */
function isSystemOnlyRecordMessage(message: Message, source: Source, entries: ReadonlyMap<EntryId, EntryRecord>): boolean {
  if (source === undefined && message.role === "system") return true;
  if (source !== undefined && "entry" in source && entries.get(source.entry)?.kind === SystemEntry.kind) return true;
  return isEmptyToolSystem(message);
}

/** A message the record's copy of the work holds as the runner's does: none that failed or was stopped (Pi leaves those out of its context), no empty-content tool-declaration system message (Pi Durable writes those via `pi.system`), and no answer stopped before anything of it came. */
function sent(message: Message): boolean {
  if (!isMessage(message) || isEmptyAnswer(message) || isEmptyToolSystem(message)) return false;
  return message.role !== "assistant" || (message.stopReason !== "error" && message.stopReason !== "aborted");
}

/**
 * How many messages at the front of Pi's context, as a request lays it (`requestLaid`, without an
 * opening), are the run's fixed context: as the newest gate that wrote the context counted them
 * (`WINDOW`'s `fixed`; its edits may have put them in any entry), or where none did, those of the
 * entries a fresh agent's first run writes them in (`data.fixed`).
 */
function fixedCount(view: ContextView, laid: LaidRequest): number {
  const headId = view.head?.id;
  for (const entry of view.entries.toReversed()) {
    if (headId !== undefined && entry.id <= headId) break;
    const data = entry.kind === WINDOW ? entry.data : undefined;
    if (typeof data === "object" && data !== null && !Array.isArray(data) && typeof data.fixed === "number") return data.fixed;
  }
  if (view.head?.kind === CompactionEntry.kind) {
    const data = view.head.data;
    if (typeof data === "object" && data !== null && !Array.isArray(data) && typeof data["startCount"] === "number") return data["startCount"];
  }
  const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
  let count = 0;
  for (const source of laid.sources) {
    const entry = source !== undefined && "entry" in source ? entries.get(source.entry) : undefined;
    const data = entry?.data;
    const fixed = entry?.kind === ResetEntry.kind || (typeof data === "object" && data !== null && !Array.isArray(data) && data.fixed === true);
    if (!fixed) break;
    count += 1;
  }
  return count;
}

/** How an input was given (`data.as`): a steer, a follow-up, a message that begins a run of its own. */
function givenAs(entry: { data?: unknown } | undefined): unknown {
  const data = entry?.data;
  return typeof data === "object" && data !== null && !Array.isArray(data) && "as" in data ? data.as : undefined;
}

/**
 * The agent's work as Pi's context of its conversation holds it, laid as its requests lay it
 * (`requestLaid`), without an opening and without the run's fixed context (`fixedCount`), each
 * message with where it came from; each result Pi Durable ended as cut off marked for the loop's
 * words (`CUT_RESULTS`). A result Pi made up for a call whose task still works (`under`) is none:
 * the call's own comes, at its round's end.
 */
export function workLaid(view: ContextView, under: ReadonlySet<string>, inbox?: PromptPart): { message: Message; source: LaidRequest["sources"][number] }[] {
  const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
  const laid = requestLaid(view, { first: true, keyOf: () => undefined, notices: undefined, ...(inbox !== undefined ? { inbox } : {}), words: {}, cut: (message) => CUT_RESULTS.add(message) });
  const nonSystem = laid.messages.flatMap((message, at) => {
    const source = laid.sources[at];
    if (isSystemOnlyRecordMessage(message, source, entries)) return [];
    return [{ message, source }];
  });
  const fixed = fixedCount(view, { messages: nonSystem.map(({ message }) => message), sources: nonSystem.map(({ source }) => source) });
  return nonSystem.flatMap(({ message, source }, at) => (at >= fixed && (source === undefined || !("of" in source) || message.role !== "toolResult" || !under.has(message.toolCallId)) ? [{ message, source }] : []));
}

export function laidWork(view: ContextView, under: ReadonlySet<string> = new Set(), inbox?: PromptPart): Message[] {
  return workLaid(view, under, inbox).map(({ message }) => message);
}

/**
 * The agent's work as Pi's context of its conversation holds it (`workLaid`), as items of the
 * conversation: each message an entry holds as it was written, by its place; any other whole (one
 * an edit put in place, a result Pi made up).
 */
export function workItems(view: ContextView, under: ReadonlySet<string>, inbox?: PromptPart): Item[] {
  const entries = new Map(view.entries.map((entry) => [entry.id, entry]));
  return workLaid(view, under, inbox).map(({ message, source }): Item => {
    const entry = source !== undefined && "entry" in source ? entries.get(source.entry) : undefined;
    const sentAs = sentOf(message);
    const i = entry?.model?.findIndex((_, place) => {
      const own = messageOf(entry, place);
      return own !== undefined && sentOf(own) === sentAs;
    });
    return entry !== undefined && i !== undefined && i >= 0 ? { e: entry.id, i } : { m: message };
  });
}

/**
 * Work rebuilt from an earlier build's records with a result after every call, in the order of the
 * calls, as Pi's context of it holds it once it is carried: Pi makes one up for a call that has none
 * (the earlier build's run was cut in it), which the request hook lays in the runner's words for a
 * call stopped before it finished (marked here, `CUT_RESULTS`), or empty after an answer cut at its
 * length limit, as the runner answers those.
 */
function everyResult(work: readonly Message[]): Message[] {
  const out: Message[] = [];
  for (let at = 0; at < work.length; at += 1) {
    const message = work[at];
    if (message === undefined) continue;
    out.push(message);
    if (message.role !== "assistant") continue;
    const calls = message.content.filter((part): part is ToolCall => part.type === "toolCall");
    if (calls.length === 0) continue;
    const results = new Map<string, Message>();
    let end = at + 1;
    for (let next = work[end]; next?.role === "toolResult"; next = work[(end += 1)]) results.set(next.toolCallId, next);
    for (const call of calls) {
      const result = results.get(call.id);
      results.delete(call.id);
      if (result !== undefined) {
        out.push(result);
        continue;
      }
      const made: ToolResultMessage = { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [], isError: true, timestamp: message.timestamp };
      if (message.stopReason !== "length") CUT_RESULTS.add(made);
      out.push(made);
    }
    out.push(...results.values());
    at = end - 1;
  }
  return out;
}

/** What the seat's own answer to a request no loop makes says it is (`unclaimed`): pi durable keeps it as the failed answer's error. */
const UNCLAIMED = "No agent of this process works on this conversation.";

/** Whether an answer the conversation keeps is the seat's own for a request no loop made (`unclaimed`): no answer of the agent's, and no work of it. */
export function unclaimedAnswer(message: { role: string; stopReason?: string; errorMessage?: string }): boolean {
  return message.role === "assistant" && message.stopReason === "error" && message.errorMessage === UNCLAIMED;
}

/**
 * The models a seat's pi durable is given: the user's (`user`), every read of them his, but that a
 * model a conversation is configured to that they do not list is found as a loop of the seat holds
 * it (its agent's model, under a connection removed while it works, or the rig's in a test); and every
 * request handed to `stream`, which gives it to the loop of the conversation that makes it. A loop's
 * model is the one its conversation was last configured to (`SeatWork.configuredModel`): a request
 * of its own may go on another (a setting's model for one call), which pi durable never asks for.
 * A model a loop is configured to carries that loop's count (`Model.estimate`) as it stands when pi
 * durable asks for it, so that its threshold and its cut count as the harness does.
 */
export function seatModels(
  user: (() => Models) | undefined,
  loops: () => Iterable<Pick<SeatWork, "configuredModel" | "estimate">>,
  stream: (model: Model<Api>, options: Pick<SimpleStreamOptions, "sessionId" | "signal" | "telemetry" | "deferred"> | undefined) => AssistantMessageEventStream,
  fetchDeferred?: (inner: Models, model: Model<Api>, handle: DeferredHandle, options: DeferredFetchOptions | undefined) => AssistantMessageEventStream,
  cancelDeferred?: (inner: Models, model: Model<Api>, handle: DeferredHandle, options: DeferredCancelOptions | undefined) => Promise<void>,
  waiting?: (provider: string, id: string) => boolean,
): Models {
  const none = createModels();
  const inner = (): Models => user?.() ?? none;
  const held = (provider: string, id: string): Model<Api> | undefined => {
    for (const loop of loops()) {
      const model = loop.configuredModel;
      if (model.provider === provider && model.id === id) return model;
    }
    return undefined;
  };
  const placeholder = (provider: string, id: string): Model<Api> | undefined => {
    if (waiting?.(provider, id) !== true) return undefined;
    return { id, name: id, api: "openai-completions", provider, baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 4096 };
  };
  const counted = (model: Model<Api> | undefined): Model<Api> | undefined => {
    if (model === undefined) return undefined;
    for (const loop of loops()) {
      const on = loop.configuredModel;
      if (on.provider !== model.provider || on.id !== model.id) continue;
      const estimate = loop.estimate();
      if (estimate !== undefined) return { ...model, estimate };
    }
    return model;
  };
  // Of a request's options, the loop reads its provider session, its signal and the span Pi makes it in (its phase's, for pi-ai's span of the call) alone: everything else of the call is its runner's.
  const handed = (model: Model<Api>, _context: PiContext, options?: Pick<SimpleStreamOptions, "sessionId" | "signal" | "telemetry" | "deferred">): AssistantMessageEventStream => stream(model, options);
  const polled = (model: Model<Api>, handle: DeferredHandle, options?: DeferredFetchOptions): AssistantMessageEventStream =>
    fetchDeferred !== undefined ? fetchDeferred(inner(), model, handle, options) : inner().streamDeferred(model, handle, options);
  const own: Partial<Models> = {
    getModel: (provider, id) => counted(inner().getModel(provider, id) ?? held(provider, id) ?? placeholder(provider, id)),
    stream: handed,
    streamSimple: handed,
    complete: (model, context, options) => handed(model, context, options).result(),
    completeSimple: (model, context, options) => handed(model, context, options).result(),
    ...(fetchDeferred !== undefined ? { streamDeferred: polled, fetchDeferred: (model, handle, options) => polled(model, handle, options).result() } : {}),
    ...(cancelDeferred !== undefined ? { cancelDeferred: (model, handle, options) => cancelDeferred(inner(), model, handle, options) } : {}),
  };
  return new Proxy(none, {
    get: (_target, key) => {
      if (Object.hasOwn(own, key)) return own[key as keyof Models];
      const models = inner();
      const value: unknown = Reflect.get(models, key);
      return typeof value === "function" ? value.bind(models) : value;
    },
  });
}

/**
 * The row of tries before the one Pi asks about: the failed answers its generation task appended
 * since the last answer, input or result of its conversation, oldest first, as Pi's record keeps them
 * (each with what the model layer knew of it, `FACTS`). The lines it appended for the next try (a
 * go-on line, a rule's) and the seat's own records between them are passed over, and so is the
 * seat's own answer to a request no work made (`unclaimed`), which was no try.
 */
async function rowOf(api: HookApi, context: Context, floor?: EntryId): Promise<AssistantMessage[]> {
  const row: AssistantMessage[] = [];
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await api.entries({ order: "descending" }, ROW_PAGE, cursor, context);
    for (const entry of page.items) {
      if (floor !== undefined && entry.id <= floor) return row;
      const message = entry.model?.[0];
      if (message === undefined || (UserEntry.is(entry) && entry.byTaskId === api.taskId)) continue;
      if (!AssistantEntry.is(entry) || entry.byTaskId !== api.taskId || message.role !== "assistant" || (message.stopReason !== "error" && message.stopReason !== "aborted")) return row;
      if (!unclaimedAnswer(message)) row.unshift(message);
    }
    if (page.next === undefined) return row;
    cursor = page.next;
  }
}

/** The memo of a generation task, by the attempt it names, that marks that attempt as a request a restart cut: Pi's record holds no entry of such a try where nothing of its answer had come. */
const RESTARTED = "rph.restarted.";
const RESTARTED_POLL = "rph.restarted.poll.";
const RESTARTED_INFO = "rph.restarted.info.";

interface StoredMeta {
  run: string;
  what?: RunAbout["what"];
  scope: RunScope;
  agent: AgentRef;
  started?: number;
  openingTokens?: number;
  operation?: AgentOperation;
  connection?: string;
}

interface PreAbortCapture {
  task?: TaskId;
  conversation: ConversationId;
  meta: StoredMeta | undefined;
  live: { generation?: { message?: unknown; model?: { provider: string; modelId: string }; deferred?: unknown } } | undefined;
  checkpoint?: { phase?: string; attempt?: number; model?: { provider: string; modelId: string }; cutoff?: number };
  memos?: Readonly<Record<string, JsonValue>>;
}

function breakPointOfAnswer(message: AssistantMessage): CallBreakPoint {
  const piece = message.content.at(-1);
  return piece === undefined ? "before" : piece.type === "toolCall" ? "tool-call" : piece.type === "thinking" ? "thinking" : "text";
}

function emptyCutMessage(model: string, timestamp: number): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "anthropic-messages",
    provider: "",
    model,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "aborted",
    timestamp,
  };
}

/**
 * Whether the request about to be made makes again one a restart cut (the attempt before it is
 * marked `RESTARTED`), and what Pi kept of that request's answer, where anything of it had come:
 * none where it is not.
 */
async function restartedBefore(api: HookApi, context: Context): Promise<{ partial?: AssistantMessage } | undefined> {
  const attempt = (await api.snapshot(LiveDoc, api.conversationId, context))?.generation?.attempt;
  if (attempt === undefined || attempt < 2 || (await api.memo<boolean>(`${RESTARTED}${attempt - 1}`, context)) !== true) return undefined;
  const last = (await rowOf(api, context)).at(-1);
  return last !== undefined && last.stopReason === "aborted" && !wasCut(last) ? { partial: last } : {};
}

/** How many entries a read of a row of tries asks for at a time (`rowOf`). */
const ROW_PAGE = 16;

/** Pi's retry policy from the user's terms for making a failed call again, the shipped ones where none are given (`SeatOptions.retry`). */
function retryPolicy(terms: RetryTerms = retryTermsOf(DEFAULT_SETTINGS.model)): { enabled: true; maxRetries: number; baseDelayMs: number; maxAgentDelayMs: number } {
  return { enabled: true, maxRetries: terms.retries, baseDelayMs: terms.wait, maxAgentDelayMs: terms.most };
}

/** Harness-wide Pi Durable compaction policy from the user's compaction settings (`SeatOptions.compaction`). */
function compactionPolicyOf(terms: CompactionTerms | undefined): CompactionSettings {
  if (terms === undefined) return { enabled: false };
  return {
    enabled: true,
    reserveTokens: Math.max(0, Math.floor(terms.reserveTokens)),
    keepRecentTokens: Math.max(0, Math.floor(terms.keepRecentTokens)),
    backgroundTokens: Math.max(0, Math.floor(terms.backgroundTokens)),
  };
}

/**
 * Pi's `setTimer` on the host's clock: a timer that paces or wakes work (a sleeping task's wake, a
 * deferred commit's store) is armed on that clock; one that only frees memory is a timer of the
 * process, unreferenced so that it never keeps the process alive, as Pi's own `nativeTimer` arms it.
 */
function timerOn(clock: LoopClock): SetTimer {
  return (callback, delayMs, { background }) => {
    if (background) {
      const timer = setTimeout(callback, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    }
    const handle = clock.setTimeout(callback, delayMs);
    return () => clock.clearTimeout(handle);
  };
}

/**
 * A request no loop makes (no agent of this process works on its conversation now): it ends at once,
 * failed, and the seat's `onFailedAttempt` makes the attempt again from the top, so the run parks at
 * its gate. pi durable keeps the failed answer as an entry; it is no answer of the agent's
 * (`unclaimedAnswer`).
 */
function unclaimed(model: Model<Api>): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  const message: AssistantMessage = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "error", errorMessage: UNCLAIMED, timestamp: Date.now() };
  out.push({ type: "error", reason: "error", error: message });
  out.end(message);
  return out;
}

/**
 * The tools `TOOLS` keeps, by the conversation that offered them, that a call of that conversation
 * still live calls (a call a close or a restart left: a model's, its name read from its answer, or one
 * nested under a carrier's), and each record cut to them at the open, so it holds no more than the
 * tools offered since the last open and those an open needs. A reader's open cuts nothing.
 */
async function liveOffered(harness: Harness, keys: readonly string[], readOnly: boolean, context: Context): Promise<{ [name: string]: JsonObject }> {
  const kept = new Map<string, { [name: string]: JsonObject }>();
  for (const key of keys) {
    const tools = (await harness.snapshot(TOOLS, key, context))?.tools ?? {};
    if (Object.keys(tools).length > 0) kept.set(key, tools);
  }
  if (readOnly || kept.size === 0) return Object.assign({}, ...kept.values()) as { [name: string]: JsonObject };
  const calls = (await harness.inspect(context)).tasks.flatMap((task) => (task.record.kind === ToolTask.definition.name && task.record.state.status !== "terminal" ? [{ conversation: String(task.record.conversationId), input: task.record.input as ToolTaskInput }] : []));
  return harness.commit(async (tx) => {
    const names = new Map<string, Set<string>>();
    for (const { conversation, input } of calls) {
      const of = names.get(conversation) ?? new Set<string>();
      names.set(conversation, of);
      if (input.kind === "nested") of.add(input.call.name);
      else {
        const answer = (await tx.entry(input.assistant))?.model?.[0];
        const part = answer?.role === "assistant" ? answer.content.find((one) => one.type === "toolCall" && one.id === input.callId) : undefined;
        if (part?.type === "toolCall") of.add(part.name);
      }
    }
    const out: { [name: string]: JsonObject } = {};
    for (const [key, tools] of kept) {
      const live = Object.fromEntries(Object.entries(tools).filter(([name]) => names.get(key)?.has(name) === true));
      if (Object.keys(live).length < Object.keys(tools).length) (await tx.doc(TOOLS, key, null)).tools = live;
      Object.assign(out, live);
    }
    return out;
  }, context);
}

/** A tool as `TOOLS` keeps it, offered as it was. */
function heldFrom(name: string, kept: JsonObject): LoopHeldTool {
  const general = kept["general"] as unknown as LoopHeldTool["general"];
  const dataSchema = kept["dataSchema"];
  const callers = Array.isArray(kept["callers"]) ? kept["callers"].filter((one): one is "model" | "tools" => one === "model" || one === "tools") : undefined;
  const sampling = kept["constrainedSampling"];
  return { name, ...general, general, ...(kept["sequential"] === true ? { sequential: true } : {}), ...(kept["replay"] === "safe" ? { replay: "safe" as const } : {}), ...(callers !== undefined ? { callers } : {}), ...(typeof sampling === "object" && sampling !== null && !Array.isArray(sampling) ? { constrainedSampling: sampling as unknown as LoopHeldTool["constrainedSampling"] } : {}), ...(typeof dataSchema === "object" && dataSchema !== null && !Array.isArray(dataSchema) ? { dataSchema } : {}) };
}

/**
 * Mirrors Pi Durable's `orderToolResults` on `wanted`: places each assistant message's matching
 * `toolResult`s (from before the next assistant) immediately after it in `toolCall` order, and
 * drops any orphaned or duplicate `toolResult` whose `toolCallId` is not in the preceding
 * assistant's `toolCall`s.
 */
function alignToolResults(messages: readonly Message[]): Message[] {
  const ordered: Message[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!;
    if (message.role === "toolResult") continue;
    ordered.push(message);
    if (message.role !== "assistant") continue;
    const calls = message.content.filter((content) => content.type === "toolCall");
    if (calls.length === 0) continue;
    const results = new Map<string, Message>();
    for (let next = index + 1; next < messages.length && messages[next]!.role !== "assistant"; next += 1) {
      const candidate = messages[next]!;
      if (candidate.role === "toolResult" && !results.has(candidate.toolCallId)) {
        results.set(candidate.toolCallId, candidate);
      }
    }
    for (const call of calls) {
      const found = results.get(call.id);
      if (found !== undefined) ordered.push(found);
    }
  }
  return ordered;
}
