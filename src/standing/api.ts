// The types a standing session is built on (release 1.2.2's design, section 6; the patch's design,
// 4.01 section 2.2): an agent that lives across turns as a session of the chat, keyed by what it is
// (`character:c-12`, `gm`), with its own work on a seat of its own, an inbox, and stretches (each a
// fresh run of its agent on that work, in a run of its own) recorded under the turn its waking words
// were said under. Types only: the record on its seat (`src/durable/`), the life of a session
// (`Standing`), the team that makes a stretch's agent and the harness that puts them together meet
// here.

import type { Message } from "@earendil-works/pi-ai";
import type { ConversationId, EntryId, SubmissionId, SubmissionNotify, TaskId, Tx } from "@earendil-works/pi-durable";
import type { AgentRef, BeginAtResult, ContextBlock, JsonObject, LimitHit, PromptMessage, RunScope, Sampling, Scope, SeatUnkept, SentItem, SessionAtWork, StandingHandoffResult, StandingLetGoResult, StandingView, StandingWindowView, StretchStatus, StretchView, TurnReleasePoint, Usage } from "../contract/index";
import type { PromptPart, TemplatePart } from "../files/api";
import type { ReplyFormSetting } from "../harness/settings";
import type { SaidData } from "../durable/said";
import type { HelperReporterInput } from "../durable/helpers";
import type { TeamLoops } from "../agents/team";
import type { PictureFit, RoleMark } from "../harness/prompt";
import type { Placed } from "../harness/window";
import type { Budget } from "../loop/budget";
import type { PlaceLine } from "../loop/line";
import type { TextChannel } from "../loop/channel";
import type { AgentRunner, WorkOptions } from "../loop/runner";
import type { ParentCall, RunTrace } from "../loop/trace";
import type { WorkMaker, LoopToolResult } from "../loop/types";
import type { KeptWindow, PastPiece, Window, WindowDeps } from "../loop/window";
import type { TurnPrompt } from "../prompt/prompt";
import type { RunAbout } from "../durable/seat";
import type { HandNotice } from "./inbox";

export type { StretchStatus };

/** A standing session's key: `<definition>` (`gm`, `author` for a turn's lead), or `<definition>:<id>` for one that plays a character or a group (`character:c-12`). */
export type SessionKey = string;

/** The run that caused a stretch: a turn's (with its turn), or a job's (with the job, and its turn where it has one). */
export interface CauseIds {
  run: string;
  turn?: string;
  job?: string;
}

/** Who said words: a session or a lead (its key and its agent), a one-off helper, or the owner. */
export type Speaker = { key: SessionKey; agent: AgentRef } | { helper: AgentRef } | { owner: true };

/** Words in a session's inbox, stored before anything else happens to them. */
export interface InboxItem {
  id: string;
  to: SessionKey;
  from: Speaker;
  text: string;
  /** What was handed with the words, resolved when they were said. */
  attached: { name: string; text: string }[];
  /** The turn it was said under: the speaker's; for the owner's words between turns, the chat's newest turn on its line, so a swipe of that reply takes them back. */
  turn: string;
  /** Whether it wakes an idle session (false: a payload, read at the next stretch). */
  wake: boolean;
  /** Whether it goes before a session at work at its next request. */
  urgent: boolean;
  /** Whether the speaker is waiting on the answer to these words (`say { wait: true }` / `ask_author`). */
  waits?: true;
  /** The shared window it was said into, where it was. */
  window?: string;
  /** True when the waking line came from a shared window created with `weighty: true`. */
  weighty?: true;
  /** What the stretch is given for (`for`), and the names of its definition's list it leaves out (`leave`). */
  purpose?: string;
  leave?: string[];
  /** The run whose work said it; absent for the owner's words. */
  cause?: CauseIds;
  /** Whether these words are a terminal answer or failure notice coming back (`said_failed` or a non-waited stretch's last words). */
  answer?: true;
  at: number;
}

/** What a stretch ends with: its usage, its last words, its window's size at its last request, and, where it failed, its cause whole (absent in a record written before it was kept). */
export interface StretchEnd {
  usage: Usage;
  words: string;
  window?: { tokens: number; of: number | null };
  error?: string;
  /** Its input was taken out of its work before any request of it went (a piece refused for its size as its first request was about to go): what it took goes back to the inbox, as for one whose input was never laid. */
  givenBack?: true;
  /** Caller (`Standing`) handles returning any unrun Pi generation's placed `rph.said` entries itself (for pre-first-request retry). */
  keepLive?: true;
}

/** One stretch as the session's record keeps it. */
export interface StretchRecord extends Partial<StretchEnd> {
  id: string;
  /** The turn it is recorded under. */
  turn: string;
  /** The scene this piece belongs to (4.51 / 4.55 (c)), told by the host or falling back to its session. */
  scene?: string;
  cause: CauseIds | { owner: true };
  /** The stretch whose end it starts from; absent for the session's first. */
  base?: string;
  /** Stretches laid after its start by their own work alone. */
  replayed: string[];
  /** The inbox items it took. */
  took: string[];
  status: StretchStatus;
  began: number;
  ended?: number;
  /** Where its agent ran, as the run that ran it keeps its files (that run's session and turn), and its handle there; absent on a stretch an earlier build recorded. */
  ran?: StretchRan;
}

/** Where a stretch's agent ran and as whom: what its files in that run's folder are named by (`agentFileName`). */
export interface StretchRan {
  session: string;
  turn?: string;
  handle: string;
}

/** Each turn's place on a line (oldest first, from 0), or null where it is not on it. */
export type LineOf = (turns: readonly string[]) => Promise<(number | null)[]>;

/** Items an agent was handed, each by its name with the sha-256 of its text, in hex. */
export type HandedItems = Record<string, string>;

/** `since`, `sinceAt`: the turn of the stretch whose end is the start, and when that stretch began (its items were read then). */
export interface BegunStretch {
  record: StretchRecord;
  loop: WorkMaker;
  /** The loops of what the stretch's agent starts and of its runs apart from a call, on its session's seat. */
  loops: TeamLoops;
  window?: KeptWindow;
  since?: string;
  sinceAt?: number;
  first: boolean;
  /**
   * The items the session's work on the stretch's line holds, each by its name with the hash of the
   * text it holds (`HandedItems`): what each stretch of that work was handed in its input, the later
   * over the earlier, where that work still holds the input (a compaction or a handoff that put
   * something in place of it, or an input never laid, holds none). An item held with the same text is not laid again.
   */
  held: HandedItems;
  /** The rules `repeat: once per session` given to the session in the work the stretch is laid, by `<rule> <definition>`: none where it is opened afresh on its line. */
  fired: string[];
  /** Some stretch of that work was recorded by a build before rules were kept with the record: what the run's rule memory notes as given counts too. */
  older?: true;
  /** Earlier pieces of this standing session on the active path (4.51 (a)), oldest first, derived from Pi's entry log. */
  pieces?: PastPiece[];
  /** Scenes for which this session has already been shown `scene_closed` (`sizes.tellAtSceneEnd`, 4.51 (d)). */
  shownClosedScenes?: string[];
  /** Changes made to this session's window by another's hand since its last piece (`4.48 (d)`), laid once in `inbox.md`'s `{{#hand}}` section. */
  hand?: HandNotice[];
  /** Queued `rph.said` items migrated from `baseConv` onto a forked conversation during `begin()`. */
  migratedItems?: InboxItem[];
}

/** Result of admitting words as a Pi `input` submission (`rph.said`). */
export interface GivenSaid {
  item: InboxItem;
  replay?: boolean;
  submissionId?: SubmissionId;
  status?: "queued" | "placed" | "done" | "unanswered";
}

/** Options when giving words to a standing session's record (`SessionRecord.give`). */
export interface GiveOptions {
  id?: string;
  requestId?: string;
  notify?: SubmissionNotify;
  waits?: boolean;
  waitedBefore?: boolean;
  session?: string;
  answer?: boolean;
  passive?: boolean;
  whenBusy?: "steer" | "followUp" | "reject";
}

/** One standing session's record on its own seat. */
export interface SessionRecord {
  readonly key: SessionKey;
  /** Its root session's id. */
  readonly session: string;
  /** True when backed by Pi Durable `rph.said` submissions (absent on in-memory test fakes). */
  readonly pi?: true;
  /** Where an earlier build kept its record in a database of its own that its chat's could not carry yet: why (`seat_uncarried`); none where it was carried, or there was none. */
  uncarried?(): Promise<SeatUnkept | undefined>;
  /** Stores words for it, settled before it answers. */
  give(item: Omit<InboxItem, "id" | "at">, options?: GiveOptions): Promise<InboxItem>;
  /** Admits words as an `rph.said` Pi `input` submission, returning its item, submission id, and admission status. */
  giveSaid?(item: Omit<InboxItem, "id" | "at">, options?: GiveOptions): Promise<GivenSaid>;
  /** The items no stretch took whose turn stands on the line, oldest first. */
  waiting(line: LineOf): Promise<InboxItem[]>;
  /** Queued `rph.said` items in `pi.inbox` with their submission ids (for `listen` withdrawal). */
  queuedSaid?(): Promise<{ submissionId: SubmissionId; data: SaidData }[]>;
  /** Withdraws queued `rph.said` submissions by id (e.g. consumed by `listen`). */
  withdrawSaid?(ids: readonly SubmissionId[]): Promise<void>;
  /** Placed `rph.said` entries belonging to live run `runKey` (`pi.live.run.inputs[0]`); undefined if `runKey` is no longer live. */
  generationSaid?(runKey: SubmissionId): Promise<{ submissionId: SubmissionId; entryId: EntryId; data: SaidData }[] | undefined>;
  /** Live run (`pi.live.run.inputs[0]`) left parked from a restart on this session's conversation, if any. */
  fromRestart?(): Promise<SubmissionId | undefined>;
  /** Omits entries from this session's conversation context (e.g. off-line items placed by a boundary). */
  omitEntries?(entryIds: readonly EntryId[]): Promise<void>;
  /** Signals `SAID_UPDATE` (`status`) on dropped/omitted `rph.said` submissions so parked `say(wait: true)` callers wake immediately. */
  settleSaid?(submissionIds: readonly SubmissionId[], status: "stopped" | "failed" | "limit", options?: { words?: string; why?: string }): Promise<void>;
  /** Aborts a pre-first-request failed/stopped run, omits its placed `rph.said` entries, and re-submits them (waking for retry or passive for waiting). */
  giveBackSaid?(runKey: SubmissionId, entryIds: readonly EntryId[], items: readonly { data: SaidData; wake: boolean }[], end?: { status: StretchStatus; words: string; stretch: string; why?: string; back?: boolean }): Promise<void>;
  /** Marks items taken by a stretch (at its start, at a request, or by `listen`). */
  take(ids: readonly string[], stretch: string): Promise<void>;
  /** Begins a stretch on the line: its start by the line rule, recorded `working`. `about`: what its run is, kept on its seat while it works, for what a host is shown of it should a restart leave it to be taken up. */
  begin(start: { turn: string; scene?: string; cause: StretchRecord["cause"]; line: LineOf; took: readonly string[]; ran?: StretchRan; about?: () => RunAbout | undefined; inbox?: PromptPart; resume?: boolean }): Promise<BegunStretch>;
  /** Records that `scene_closed` was shown to this session for `scenes` (`sizes.tellAtSceneEnd`, 4.51 (d)). */
  markScenesClosedShown?(stretch: string, scenes: readonly string[]): Promise<void>;
  /** Ends a stretch; one whose input is not in its work gives back every item it took to the inbox, untaken, in the order given, and holds nothing it was handed. */
  end(stretch: string, status: StretchStatus, end: StretchEnd): Promise<void>;
  /** RPH stops in order while the stretch works: the seat it holds is closed under it, its run left parked and its record at work, as a restart leaves them; nothing of its end is written. */
  leave(stretch: string): Promise<void>;
  /** The owner stopped the stretch of `run` while RPH's close was leaving it: kept so that the database's next open ends that run before anything can take it up. Whether it was kept (none is once the close is done). */
  stopLeft(stretch: string, run: string): Promise<boolean>;
  /** What the stretch was handed in its input, by name with each text's hash: its successors on its line hold them while their work holds that input. */
  handed(stretch: string, items: HandedItems): Promise<void>;
  /** A rule `repeat: once per session` given to the session in the stretch, by `<rule> <definition>`: never again to it on that stretch's line. */
  fired(stretch: string, keys: readonly string[]): Promise<void>;
  stretches(): Promise<StretchRecord[]>;
  /** At the seat's open: a stretch left `working` marked `cut`, its work and the items it took kept (given back where its input was never laid). Answers those it settled. */
  settle(): Promise<StretchRecord[]>;
  /** Clears delivered `{{#hand}}` notices once a stretch's input is laid (`4.48 (d)`). */
  clearHand?(ids: readonly string[]): Promise<void>;
  /** Records the timestamp when this session was asked to put itself in order (`purpose: "tidy"`). */
  markTidy?(at: number): Promise<void>;
  /** Nothing of this process works on it now: its seat is closed where nothing holds it, and opened again at its next read or write. */
  letGo(): Promise<void>;
}

/** Who acted on a standing session's window by another's hand: the player on the Sessions page, or another agent (`@<key>` / definition). */
export type WindowActor = { owner: true } | { by: string };

/** The records of a process's standing sessions, each on its own seat. */
export interface SessionRecords {
  /** The root session's id a key is kept under (`st-character-c-12`). */
  sessionOf(key: SessionKey): string;
  exists(scope: Scope, key: SessionKey): Promise<boolean>;
  /** Opens a key's record, its index made at the first (its chat's database too, which a branched chat begins as a copy of its nearest ancestor's). */
  open(scope: Scope, key: SessionKey): Promise<SessionRecord>;
  /** Stops the key's piece that a restart or a close left parked in its chat's database (and disarms any queued waking `rph.said` submissions on it), opening it where no seat of this process has it open: whether there was one. Settles once it has ended. */
  stopParked(user: string, chat: string, key: SessionKey): Promise<boolean>;
  /** Disarms queued unplaced waking `rph.said` submissions on `key`'s conversation without blocking on any active generation. */
  disarmSession?(user: string, chat: string, key: SessionKey): Promise<boolean>;
  /** Subscribes to newly created unclaimed runs (`pi.live.run.inputs[0]`) on standing conversations (not from restarts). */
  onWake?(listener: (user: string, chat: string, key: SessionKey, runKey: SubmissionId) => void): () => void;
  /** Admits `rph.said` directly to a conversation on the chat's seat (a lead's, a helper's, or `lead:<key>` between runs). */
  admitOn?(user: string, chat: string, target: ConversationId | string, data: SaidData, options?: { requestId?: string; notify?: SubmissionNotify; passive?: boolean; whenBusy?: "steer" | "followUp" | "reject"; whenIdle?: "reject" }): Promise<{ id: SubmissionId; status: "queued" | "placed" | "done" | "unanswered" }>;
  /** Reads queued `rph.said` items on a conversation of the chat's seat (`ConversationId` or key like `lead:<key>`). */
  queuedOn?(user: string, chat: string, target: ConversationId | string): Promise<{ submissionId: SubmissionId; data: SaidData }[]>;
  /** Withdraws queued `rph.said` submissions by id on the chat's seat. */
  withdrawOn?(user: string, chat: string, ids: readonly SubmissionId[]): Promise<void>;
  /** Moves queued `rph.said` items of `turn` on the chat's seat into `LEFT_SAID`. */
  leaveTurn?(user: string, chat: string, turn: string): Promise<void>;
  /** Re-submits passively (`startsRun: false`) all `LEFT_SAID` items of `turn` on the chat's seat. */
  showTurn?(user: string, chat: string, turn: string): Promise<void>;
  /** Ensures a standing session's conversation (`standing:<key>`) exists on the chat's seat and returns its `ConversationId`. */
  ensureConversation?(user: string, chat: string, key: SessionKey): Promise<ConversationId>;
  /** Signals any live parked `say` / `ask_author` tool tasks on the chat's seat that are interrupted early (`asked`) or answered mid-piece (`answered`) by `words` from `from`; returns signaled caller keys. */
  interruptParkedSay?(user: string, chat: string, match: ReverseMatch): Promise<SessionKey[]>;
  /** Signals any live parked `say` / `ask_author` tool tasks that asked `by` directly (no new submission) when `by`'s stretch or lead ends; returns signaled caller keys. */
  answerDirectParkedSay?(user: string, chat: string, answer: DirectAnswer): Promise<SessionKey[]>;
  /** Signals `SAID_UPDATE` (`status`) on any live submission in `key`'s active run before aborting on limit/failure. */
  signalRunStatus?(user: string, chat: string, key: SessionKey, status: "limit" | "failed" | "stopped", words?: string, stretch?: string, why?: string, back?: boolean): Promise<void>;
  /** Returns standing session keys with a parked `say` / `ask_author` task waiting on `by` (for resuming `#fromRestart` callers once `by` settles). */
  parkedWaitersOf?(user: string, chat: string, by: SessionKey): Promise<SessionKey[]>;
  /** Waits for any running `rph.said` reporter tasks on `key`'s conversation to finish delivering late answers before opening a new stretch. */
  waitForReadyReporters?(user: string, chat: string, key: SessionKey): Promise<void>;
  /** Signals `HEARD_SIGNAL` (`rph.heard`) on live sleeping `listen` tool tasks on the chat's seat. */
  notifyHeard?(user: string, chat: string, options?: { waitForTask?: TaskId; excludeTaskId?: TaskId; onlyOpenBusy?: boolean }): Promise<void>;
  /** Returns caller keys currently sleeping in parked `listen` or `say` tool tasks on the chat's seat. */
  parkedStates?(user: string, chat: string): Promise<{ listening: ReadonlySet<SessionKey>; waitingOn: ReadonlyMap<SessionKey, ReadonlySet<SessionKey>> }>;
  /** Whether `standing:<key>` currently has a live Pi generation on the chat's seat (including one surviving a restart). */
  isSessionLive?(user: string, chat: string, key: SessionKey): Promise<boolean>;
  /** Omits any placed `rph.said` entries in `conversation` whose `data.id` is in `itemIds` so `listen`ed words are never laid twice. */
  omitHeardSaid?(user: string, chat: string, conversation: ConversationId, itemIds: readonly string[]): Promise<void>;
  /** Subscribes to surviving `wait: false` helpers (`rph.helper` with `wakeStarter: true`) found on a newly opened chat seat whose starter session is at rest. */
  onSurvivingHelper?(listener: (user: string, chat: string, helper: { taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }) => void): () => void;
  /** Aborts all live `rph.helper` tasks owned by standing session `key` on `chat`'s seat. */
  abortSessionHelpers?(user: string, chat: string, key: SessionKey): Promise<void>;
  /** Aborts all live `rph.helper` tasks tagged with `turn` on `chat`'s seat. */
  abortTurnHelpers?(user: string, chat: string, turn: string): Promise<void>;
  /** Acquires a `"work"` hold on `chat`'s seat for an active `wait: false` helper that may outlast its starting piece. */
  holdWork?(user: string, chat: string, key: SessionKey): Promise<{ loops: TeamLoops; release(): void; close(): Promise<void> }>;
  /** Whether Pi Durable's record on the chat's seat holds any live generation, async helper, or queued waking words tagged with `turn`. */
  hasLiveTurnWork?(user: string, chat: string, turn: string): Promise<boolean>;
  /** Disarms queued unplaced waking `rph.said` submissions tagged with `turn` on the chat's seat without blocking on any active generation. */
  disarmTurnSaid?(user: string, chat: string, turn: string, options?: { excludeJobs?: boolean; only?: "owed" }): Promise<boolean>;
  /** Stops every live or parked generation on the chat's seat tagged with `turn` through Pi Durable and disarms queued waking `rph.said` waves. */
  stopTurnParked?(user: string, chat: string, turn: string, options?: { excludeJobs?: boolean; only?: "owed" }): Promise<boolean>;
  /** Surviving parked run (`fromRestart`) on `standing:<key>` after a restart, if any. */
  standingRestartRun?(user: string, chat: string, key: SessionKey): Promise<SubmissionId | undefined>;
  /** All standing sessions on `chat`'s seat that currently have a surviving parked run (`fromRestart`). */
  standingRestartRuns?(user: string, chat: string): Promise<{ key: SessionKey; runKey: SubmissionId }[]>;
  /** Latest stretch record of `standing:<key>` caused by `jobId`, if any. */
  standingJobStretch?(user: string, chat: string, key: SessionKey, jobId: string): Promise<StretchRecord | undefined>;
  /** Sets a sub-turn begin/fork point for one standing session (`SessionsApi.beginAt`, RPE 4.75), forking at that entry and cutting untaken post-cutoff `rph.said` words. */
  beginStandingAt?(scope: Scope & { turn: string }, key: SessionKey, point: { turn: string; at: "release" | number }, release?: TurnReleasePoint): Promise<BeginAtResult>;
  /** Snapshots latest entry cursors and queued `rph.said` IDs for all standing sessions of a chat on the already-held seat (called at reply release). */
  snapshotCursors?(user: string, chat: string, seat: import("../durable/seat").Seat): Promise<{ standing: NonNullable<TurnReleasePoint["standing"]>; queuedSaid: Record<string, string[]> }>;
  /** Reads what a standing session currently holds in its Pi conversation window, largest item first (`4.48 (d)`). */
  holding?(user: string, chat: string, key: SessionKey, options: { ratio: number; whatOf(kind: string, what: JsonObject): string; line?: LineOf; activeTurns?: readonly string[] }): Promise<StandingWindowView>;
  /** Lets named items go in a standing session's Pi conversation by another's hand — calling no model — and records a durable `{{#hand}}` notice (`4.48 (d)`). */
  letGoWindow?(
    user: string,
    chat: string,
    key: SessionKey,
    items: readonly { name: string; note?: string }[],
    actor: WindowActor,
    options: { ratio: number; letGoByLine(fields: { name: string; tokens: number; note?: string; why?: string; owner?: true; by?: string }): string; why?: string },
  ): Promise<StandingLetGoResult>;
  /** Hands off a standing session's Pi conversation to a fresh window via `pi.reset` — calling no model — keeping any named `keep` items whole and recording a durable `{{#hand}}` notice (`4.48 (d)`). */
  handoffWindow?(
    user: string,
    chat: string,
    key: SessionKey,
    handoff: { note: string; keep?: readonly string[] },
    actor: WindowActor,
    options: { ratio: number; renderKept(fields: { note: string; things: { name: string; text: string }[] }): string; why?: string; line?: LineOf; activeTurns?: readonly string[] },
  ): Promise<StandingHandoffResult>;
}

/** Opens a stretch's own window, restored from what its start kept. */
export interface StretchWindows {
  open(agent: AgentRef, made: { session: string; placed: Placed; ratio(): number; laidAt?: number; kept?: KeptWindow; rescue?: WindowDeps["rescue"]; pieces?: readonly PastPiece[]; plays?: boolean; thinkingCrosses?: boolean }): Promise<Window>;
}

/** What a stretch's agent is made from (`StretchTeam.make`). */
export interface StretchInput {
  definition: string;
  key: SessionKey;
  session: string;
  plays?: { id: string; name: string; user?: true };
  /** True when this standing session stretch runs as a job's first agent (`RunAs.ways = ["session", "job"]`). */
  asJob?: true;
  /** Its handle in the run: the key's safe form, `-<n>` added for the session's nth stretch in the same run. */
  handle: string;
  loop: WorkMaker;
  /** What its agent starts runs on its session's seat: a helper as a child of the call that starts it, a fork as a fork of its conversation (`BegunStretch.loops`). */
  loops: TeamLoops;
  parent?: ParentCall;
  purpose?: string;
  leave?: string[];
  stretch: { id?: string; first: boolean; since?: string; sinceAt?: number };
  /** The items its session's work on its line holds already (`BegunStretch.held`): one held with the same text is not handed again. */
  held?: HandedItems;
  /** The rules `repeat: once per session` given to its session over its life (`BegunStretch.fired`), and where one given now is told: such a rule counts for this session alone. */
  rules?: { fired: readonly string[]; fire(key: string): void; older?: boolean };
  window: { kept?: KeptWindow; pieces?: PastPiece[] };
  /** The scene this stretch belongs to (4.51 (a), (d)). */
  scene?: string;
  /** Unshown closed scenes this session lived work in (4.51 (d)): if `sizes.tellAtSceneEnd` is true, `scene_closed` is laid once at this piece's first input. */
  closedScenes?: string[];
  /**
   * Who said the words that woke the stretch, and the shared window they were said into where they
   * were said into one: taken from the item that woke it, the earliest of the items it begins with.
   * Absent where that item was the owner's word, or where nothing said woke it.
   */
  woke?: { from: Speaker; window?: string };
  /** True when woken by a line in a shared window created with `weighty: true` (`RunAs.weighty`). */
  weighty?: true;
  /**
   * Laid before the stretch's work at each request and kept in neither its conversation nor its
   * record's view: a writer's prompt as sent (`messages`, the host's, converted for the model the
   * stretch runs on, each message whose role no model's API places marked by `mark`; `prompt`, the
   * turn's prompt with its slices found, for each request's parts), with the preset's sampling, the
   * reply's longest answer and the prefilled start, which is laid after the work while the stretch
   * has written nothing yet. The definition's `prompt:*` items are not handed besides.
   */
  fixed?: {
    givenProof?: import("../agents/attachments").GivenProof;
    messages: readonly PromptMessage[];
    mark?: RoleMark;
    fit?: PictureFit;
    prompt?: TurnPrompt;
    sampling?: Sampling;
    maxTokens?: number;
    prefill?: string;
    /** For a standing lead: keep the opening block first (ahead of the prompt), with its frame, briefing, reply contract and excluded lead-only given refs. */
    openingFirst?: true;
    frame?: string;
    briefing?: string;
    briefingBlocks?: readonly ContextBlock[];
    contract?: { part: TemplatePart; form: ReplyFormSetting };
    excludeGiven?: readonly string[];
    letGo?: readonly string[];
  };
  /** Where its text goes as it streams, where it writes the turn's reply (a writer's stretch). */
  channel?: TextChannel;
  /** Whether a warm read of its agent's request is still made once the stretch has ended (the turn's writer between its `write_reply` calls), asked when the read falls due. Absent: only while the stretch is under way. */
  warmBetween?(agent: AgentRef): boolean;
  /** `.prompts/inbox.md` part for grouping `rph.said` entries in `requestLaid`. */
  inboxPart?: PromptPart;
  /** Called when Pi places externally admitted `rph.said` entries during this stretch (urgent steers at `postTools`). */
  onExternalSaid?: (items: readonly SaidData[]) => void;
  /** For a standing writer's stretch (`write_reply`, 4.48 (b)): the part being written and any beats named for it. */
  reply?: { part: string; beats?: string[] };
}

/** A stretch's agent, made: its ref and runner, and what it was handed by name. */
export interface MadeStretch {
  ref: AgentRef;
  runner: AgentRunner;
  given: string[];
  missing: string[];
  sent: SentItem[];
  /** What it is handed, laid at the head of its input before its inbox's words: its items as it is given them now, those its work holds with the same text left out. Empty where it is handed none. */
  handed: string;
  /** Each item laid in `handed`, by the thing of its window it is with its text's hash, for its record (`SessionRecord.handed`). */
  items: HandedItems;
  /** Its input, `handed` and its inbox's words, as the message its work starts from: each item it is handed in it a thing of its window, one given at hand its line. */
  input?(text: string, inbox?: readonly import("./inbox").InboxEntry[], hand?: readonly import("./inbox").HandNotice[]): Promise<{ message: Message; shownClosedScenes?: string[] }>;
  /** Runs the net at a piece's close when `sizes.compactAtCloseTokens` is exceeded (4.51 (e)). */
  compactAtClose?(): Promise<void>;
  /** The room its first request, the work its conversation goes on from and its input among it, is weighed against as it is about to go, once its run's point did what it does (`WorkOptions.room`); none where its model's window is not known. */
  room?: WorkOptions["room"];
  /** Kept warm after the stretch by whoever made it (`StretchInput.warmBetween`): the stretch's end does not end its session with the model layer, the maker does, or, where the maker let it go while the stretch was at work (`StandingApi.cold`), the stretch's end. */
  warmAfter?: boolean;
}

/** The team a stretch's agent stands in, made by the run that runs the stretch: a refusal comes back as a tool's answer. */
export interface StretchTeam {
  make(input: StretchInput): Promise<MadeStretch | LoopToolResult>;
  /** Resumes a surviving `wait: false` helper conversation on its session's seat after a restart. */
  resumeHelper?(helper: { conversation: ConversationId; input: HelperReporterInput; loops: TeamLoops }): Promise<void>;
  over(): Promise<void>;
  /** Tells every active helper in this stretch's team to stop before its next request (4.45 (d)). */
  stopAtNextRequest?(): void;
}

/**
 * A run whose words wake stretches (a turn's, a job's, a talk's, or a stretch's own): its ids, scope
 * and signal, and while it is open its trace. A stretch is run by a run of its own, made for it
 * (`StandingDeps.ownerRun`), which gives `team` and `places`; a job whose agent stands runs that
 * session's stretch itself (`own`). Once the run has ended its cause keeps only its ids, its scope,
 * its signal and `tags`, for the words that still carry it (`CauseHandle.ended`).
 */
export interface CauseRun {
  ids: CauseIds;
  scope: RunScope;
  /** Its trace, which its lead's and its own stretches' records go on; none for the cause of a stretch the owner's words woke, and once the run has ended. */
  trace?: RunTrace;
  signal: AbortSignal;
  /** The team a stretch this run runs stands in, made with the run's own means. */
  team?(key: SessionKey): StretchTeam;
  /** A named writer runs a separate standing stretch for this exact placed request. */
  writer?(key: SessionKey): {
    item: string;
    enter(data: SaidData, entry: EntryId, run: string, handle: string, start: () => Promise<SayAnswer>): Promise<SayAnswer>;
  } | undefined;
  /** Only a placed lead wake with a live waiter can use this turn's enrollment. */
  lead?: { key: SessionKey; handle: string; enter<T>(run: () => Promise<T>): Promise<T>; team: StretchTeam };
  /** The session whose stretch this run runs as its own work, in `team`: a job whose agent stands. None: each stretch its words wake is run by a run of its own. */
  own?: SessionKey;
  /** The chat's line of places, sized as this run reads `limits.chat.agentsAtOnce`: a stretch it runs takes its place there. */
  places?(): PlaceLine;
  /** A stretch it runs must wait in the chat's line: called as the wait begins, and what it gives as the wait ends (a job's time does not run meanwhile). */
  lined?(): () => void;
  /** What a stretch its words woke is made with besides, and what is told once its agent is made (the turn's writer that stands, or a standing lead: the turn's prompt, briefing, reply contract and where its text goes); undefined: nothing. */
  lay?(key: SessionKey, input: StretchInput): { input: StretchInput; made?(ref: AgentRef, trace?: RunTrace, runner?: AgentRunner): Promise<void> } | undefined;
  /** A turn's own run: its stop reaches every stretch tagged with its turn, whoever woke it, but one a job's words woke. */
  tags?: true;
  /** A work-owed job: its stop reaches its own session's stretch and helpers, and leaves other standing sessions its words woke to finish (`4.45 (d)`). */
  owed?: true;
  /** While the run is open, what binds a piece its words wake that is its work (a job's): its limits, its run, its stop and its time; none once it has ended, and none for a run whose pieces are bound by the turn they are tagged with. */
  bond?(): PieceBond | undefined;
}

/** What binds a piece of a session's work while the run that binds it is open (the turn it is tagged with, or the job whose words woke it): it counts toward its limits and is held while its run is, and it does not work where that run was stopped or its time ran out. */
export interface PieceBond {
  readonly run: string;
  readonly limits: Budget;
  stopped(): boolean;
  /** The limit its time reached, once it has. */
  timeUp(): LimitHit | undefined;
}

/** How a turn's run ended, for the pieces of its own work that begin after it: stopped, or at its time's limit (`timeUp`), or neither. */
export interface TurnEnd {
  stopped: boolean;
  timeUp?: LimitHit;
}

/** A cause as its run holds it: settled once every stretch it caused, through every session those woke, has ended with no waking words of it left waiting. */
export interface CauseHandle {
  readonly ids: CauseIds;
  settled(): Promise<void>;
  stop(): void;
  /** A limit of its run's that is no agent's own (a job's time) ends every stretch of its at work at that limit. */
  limit(hit: LimitHit): void;
  /** Stops each stretch it caused (or only its own session for work owed) before its next request (`4.45 (d)`). */
  stopAtNextRequest?(): void;
  /** Its run has ended: the cause keeps only what the words that still carry it need (its ids, scope, signal and `tags`), and nothing of the run. */
  ended(): void;
}

/** Rechecked by the caller against the current grant, window role and attachment rights.
 * A change of definition or revision invalidates the earlier decision. */
export type DeliveryCheck = (target: { key: SessionKey; membershipRev?: string; window?: string; attached: readonly string[] }) => Promise<boolean>;

/** Scoped to one tool invocation. A denied writer never falls through to an
 * unguarded admission. A reverse edge has no submission of its own. */
export interface DeliveryWriter {
  readonly task?: TaskId;
  id(key: SessionKey): string;
  pinned(key: SessionKey): boolean;
  sent?(tx: Tx, key: SessionKey, requestId: string, data: SaidData): Promise<void>;
  current(tx: Tx, key: SessionKey, destination?: ConversationId): Promise<boolean>;
  admit(conversation: ConversationId | string, data: SaidData, options: GiveOptions): Promise<GivenSaid | undefined>;
}

export interface ReverseMatch {
  current?: DeliveryWriter["current"];
  pinned?: DeliveryWriter["pinned"];
  producer?: TaskId;
  rejected?(): void;
  target?: SessionKey;
  window?: string;
  askWindow?: string;
  from: SessionKey;
  onBehalfOf?: SessionKey;
  words: string;
  wait: boolean;
}

export type DirectAnswer =
  | { by: SessionKey; stretch: string; status: SaidStatus; words: string; why?: string; back?: boolean;
      producer?: { agent: AgentRef; run: string } }
  | { by: SessionKey; off: "left" | "stopped" };

/** Words said to a session, or into a shared window. */
export interface Say {
  authorize?: DeliveryCheck;
  writer?: DeliveryWriter;
  scope: Scope;
  cause?: CauseHandle;
  from: Speaker;
  /** A session, or a window with the sessions its words go to: its owner and its writers that are sessions, never a reader and never the speaker. */
  to: SessionKey | { window: string; hear: SessionKey[] };
  text: string;
  attached: { name: string; text: string }[];
  /** Optional per-recipient attachments for window speech (when played persons receive filtered attachments). */
  attachedBy?: ReadonlyMap<SessionKey, { name: string; text: string }[]>;
  wait: boolean;
  wake: boolean;
  urgent: boolean;
  /** Shared window named in an `ask_author` routed directly to that window's owner (metadata only; never written into the window). */
  askWindow?: string;
  /** True when spoken into a shared window created with `weighty: true`. */
  weighty?: true;
  /** Starter session key when a helper speaks on its starter's behalf (allows answering an asker waiting on that starter). */
  onBehalfOf?: SessionKey;
  purpose?: string;
  leave?: string[];
  signal: AbortSignal;
  /** Caller's Pi Durable conversation id when spoken by a tool call (used for helper return delivery and idempotency). */
  callerConversation?: ConversationId;
  /** Deterministic requestId prefix when spoken by a tool call. */
  requestId?: string;
}

/** Status a waited `say` / `ask_author` answer carries, including Pi Durable settled causes `reset` and `nothing_to_answer`. */
export type SaidStatus = StretchStatus | "reset" | "nothing_to_answer";

/**
 * What became of words said: the stretch that took them answered (`answered`), each woken member of a
 * window did (`window`), the one waited on asked back first (`asked`), they were given and the call
 * did not wait (`given`), or they reached nobody (`off`). Words into a window carry each member's name
 * the host found nobody for (`nobody`), with the names nearest it where it gives them; where every
 * name found nobody, the answer is `off` with them alone. Only the job whose brief the stretch
 * runs gets the limit that denied its first call.
 */
export type SayAnswer = (
  | { kind: "answered"; by: SessionKey; stretch: string; status: SaidStatus; words: string; why?: string; back?: true; limit?: LimitHit }
  | { kind: "window"; window: string; answers: { by: SessionKey; stretch: string; status: SaidStatus; words: string; why?: string; back?: true }[] }
  | { kind: "asked"; by: SessionKey; words: string; window?: string }
  | { kind: "given"; item: string; became: "at-work" | "inbox" | "woken" }
  | { kind: "off"; why: "left" | "stopped" | "no-session" }
) & { nobody?: { who: SessionKey; near?: string[] }[] };

/** One target prepared for a parked `say` / `ask_author` tool call (`StandingApi.prepareParkedSay`). */
export interface ParkedSayTarget {
  /** Check just before Pi admission. Drop releases any prepared wake that was not admitted. */
  eligible(): Promise<boolean>;
  drop(): void;
  who: string;
  membershipRev?: string;
  key: SessionKey;
  conversation: ConversationId;
  signalKey: string;
  requestId: string;
  data: SaidData;
  passive?: boolean;
  whenBusy?: "steer" | "followUp" | "reject";
  /** Surviving `#fromRestart` run on `conversation` to resume after admitting. */
  restartRun?: SubmissionId;
}

/** Plan returned by `StandingApi.prepareParkedSay`: either an immediate answer (nothing to park on) or targets to admit inside the caller's tool commit and park on `SAID_SIGNAL`. */
export type ParkedSayPlan =
  | { kind: "immediate"; answer: SayAnswer }
  | {
      kind: "park";
      writer?: DeliveryWriter;
      callerKey: SessionKey;
      turn: string;
      session: string;
      window?: string;
      /** Targets admitted as `rph.said` submissions watched by `SAID_REPORTER`. */
      targets: ParkedSayTarget[];
      /** Target keys waited on directly via early `asked` (no new submission admitted; answered by reply `say` or stretch end). */
      directTargets: SessionKey[];
      /** All session keys waited on (for early `asked` interruption matching). */
      waitingOn: SessionKey[];
      nobody?: { who: SessionKey; near?: string[] }[];
      /** Called after `admit` commits so any surviving `#fromRestart` targets are resumed cleanly. */
      afterAdmit?: () => void;
    };

/** Words heard (`listen`): each with who said them, under which turn, and the window they were said into. */
export interface Heard {
  item: string;
  from: Speaker;
  text: string;
  /** Attachments carried with the words, where any were attached (`say` / `ask_author`). */
  attached?: { name: string; text: string }[];
  turn: string;
  window?: string;
  urgent: boolean;
  at: number;
}

/**
 * What a session's name comes to (`StandingApi.resolve`): the session's key, and whom it plays where
 * it plays one; nobody the host knows, with the names nearest it the host gives (`NamesPort.near`);
 * none where the definition does not stand, the host gives no `durable` port, or a name is given and
 * the host gives no `NamesPort.played`.
 */
export type Resolved = { key: SessionKey; membershipRev?: string; plays?: { id: string; name: string; user?: true } } | { nobody: true; near?: string[] } | undefined;

/**
 * How the owner's words are said (`LiveApi.tell`): waking or not, urgent or not, and the session and
 * the turn they are said under where the host names them (a cut turn going on, in a process that has
 * played no turn); else the chat's head as the harness knows it.
 */
export interface OwnerWords {
  wake?: boolean;
  urgent?: boolean;
  session?: string;
  turn?: string;
  /** Optional purpose (`"tidy"` for Housekeeping from the Sessions page, 4.48 (d) / 4.60). */
  purpose?: string;
  /** Optional names from the definition's `given:` list to leave out for this piece. */
  leave?: string[];
}

/** The standing sessions of a process (`Standing`). */
export interface StandingApi {
  /** The key a call reaches: where `definition` stands, the host gives `durable`, and `plays` (where named) is named by `NamesPort.played(scope, plays, definition)`; none where the key is the caller's own, or any of these is missing. */
  route(scope: Scope, definition: string, plays: string | undefined, caller: AgentRef): Promise<Extract<Resolved, { key: string }> | undefined>;
  /** What `definition` playing `plays` names, as `route` finds it, the caller's own included; nobody, with the nearest names, where the host finds none. */
  resolve(scope: Scope, definition: string, plays: string | undefined, usage?: "address" | "grant"): Promise<Resolved>;
  say(say: Say): Promise<SayAnswer>;
  /** Prepares a parked `say` / `ask_author` (`wait: true`) inside a Pi tool call: resolves targets, handles early `asked` interruptions, registers waking metadata, and returns target conversations/drafts to admit inside the caller's tool commit. */
  prepareParkedSay?(say: Say & { callerConversation: ConversationId; requestId: string }): Promise<ParkedSayPlan>;
  /** Words said to `who`, or into the windows given it is the owner or a writer of, not yet heard. */
  listen(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; onlyUnheard?: boolean; ignoreBusy?: SessionKey; windows?: string[]; signal: AbortSignal; conversation?: ConversationId }): Promise<Heard[]>;
  /** Non-blocking poll for parked `listen`: returns `{ ready: true, heard, steered? }` when ready to answer, or `{ ready: false }` when caller should park on `HEARD_SIGNAL`. */
  pollListen?(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; onlyUnheard?: boolean; helpersPending?: boolean; ignoreBusy?: SessionKey; windows?: string[]; conversation?: ConversationId }): Promise<{ ready: true; heard: Heard[]; steered?: true } | { ready: false }>;
  /** Registers a Pi Durable parked `listen` tool task on `who`'s standing session and notifies sleeping peers once parked. */
  enterParkedListen?(scope: Scope, who: Speaker, taskId: number, options?: { notify?: boolean }): void;
  /** Clears a Pi Durable parked `listen` tool task from `who`'s standing session when resumed, cancelled, or finished. */
  leaveParkedListen?(scope: Scope, who: Speaker, taskId: number): void;
  cause(run: CauseRun): CauseHandle;
  /** A turn's lead as session `<its definition>` while its run works: `waiting()`, the words said to it between its runs, laid out in its next run's first request. */
  lead(scope: Scope & { turn: string }, ref: AgentRef, runner: AgentRunner, cause: CauseHandle, conversation?: ConversationId): { waiting(): Promise<Heard[]>; end(): void };
  /** The chat's line of places (`limits.chat.agentsAtOnce`). */
  chatPlaces(user: string, chat: string, size: number): PlaceLine;
  /** The chat's line of reader places (`tools.readersAtOnce`). */
  readerPlaces?(user: string, chat: string, size: number): PlaceLine;
  /** A stretch's agent waits on agents it started: its place in the chat's line is another's until what this answers is called. Undefined where `agent` is no stretch's agent of the chat. */
  away(user: string, chat: string, agent: AgentRef): (() => Promise<void>) | undefined;
  /** A turn's own time ran out: every stretch tagged with its turn still at work, but one a job's words woke, ends at that limit. */
  limit(scope: Scope, hit: LimitHit): void;
  /** A turn's run has ended, as `end` says: a piece of the turn's own work (woken by words its run's cause carries: its agents', and those of the pieces their words woke) that begins after it does not work where it was stopped, and ends at its time's limit where its time ran out, until a later run of the turn is open. A piece the owner's words woke, or a job's, is not held so. */
  turnEnded(scope: Scope, end: TurnEnd): void;
  /** The maker of a session's stretches kept warm (`MadeStretch.warmAfter`) keeps them warm no more: true where a stretch of it is at work, whose end then ends its session with the model layer; false where none is, and the maker ends it now. */
  cold(user: string, chat: string, key: SessionKey): boolean;
  views(user: string, chat: string): Promise<StandingView[]>;
  stretches(user: string, chat: string, turn: string): Promise<StretchView[]>;
  /** The sessions at work in `run`: each stretch under the run it is run by, its own (or a job's, where the job's agent stands), once. */
  atWork(run: string): SessionAtWork[];
  tell(user: string, chat: string, key: SessionKey, words: string, options?: OwnerWords): Promise<"at-work" | "inbox" | "woken" | false>;
  pause(user: string, chat: string, key: SessionKey): boolean;
  letGo(user: string, chat: string, key: SessionKey): boolean;
  /** Stops the session's stretch at work here, or its piece parked in its database (`LiveApi.stopSession`). */
  stop(user: string, chat: string, key: SessionKey): Promise<boolean>;
  /** Stops what the turn caused and moves its queued words off-line (`LEFT_SAID`). */
  turnLeft(scope: Scope): Promise<void>;
  /** Re-submits passively (`startsRun: false`) any queued words moved off-line when the turn was left. */
  turnShown?(scope: Scope): Promise<void>;
  /** Tracks a `wait: false` helper started by a standing session (or resumed after restart) so it can outlast its starting piece, hold the chat seat open, stop with its session or turn, and be left cleanly on harness close. */
  trackAsyncHelper?(entry: { scope: Scope; key: SessionKey; turn: string; conversation: ConversationId; stop: () => void; done: Promise<unknown> }): void;
  /** Wakes a standing lead's session for a turn's message (`4.45 (a)`): resolves `done` when the stretch that took it ends. */
  wakeLead?(ask: { scope: Scope & { turn: string }; key: SessionKey; text: string; cause: CauseHandle; purpose?: string; resume?: boolean }): Promise<{ item: string; done: Promise<{ status: StretchStatus; words: string; error?: string; limit?: LimitHit; usage: Usage }> }>;
  /** Takes up a surviving parked standing generation for a resumed job (`4.45 (c)`), resolving when that stretch ends. */
  resumeJobStretch?(ask: { scope: Scope & { chat: string }; key: SessionKey; runKey: SubmissionId; cause: CauseHandle; purpose?: string; leave?: string[]; signal?: AbortSignal }): Promise<SayAnswer>;
  /** Leaves an active stretch parked in its database on orderly close (`4.45 (c)`). */
  leaveStretch?(user: string, chat: string, key: SessionKey): Promise<boolean>;
  /** Stops live or parked standing stretches tagged with `turn` (all, or only owed work when `only: "owed"`); with `atNextRequest`, lets in-flight calls finish before stopping. */
  stopTurn?(user: string, chat: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean>;
  /** Evicts per-turn in-memory state for a turn that has settled (`4.45`). */
  forgetTurn?(user: string, chat: string, turn: string): void;
  /** The session key of the lead of the turn `scope.turn` (standing lead or open turn-run lead), or the chat's most recent lead if none. */
  turnLead?(scope: Scope): SessionKey | undefined;
  /** Answers a live parked `ask_author` / `say(wait: true)` task directly (e.g. `agent_message` answering an async helper's parked `ask_author`). */
  answerParked?(scope: Scope, match: { target: SessionKey; from: SessionKey; onBehalfOf?: SessionKey; words: string; writer?: DeliveryWriter; rejected?(): void }): Promise<boolean>;
  /** Records that `scene` has closed in `(user, chat)` (4.51 (d) / 4.55 (c)): sessions with `sizes.tellAtSceneEnd` that lived work in `scene` receive `scene_closed` once at their next piece. */
  sceneClosed?(user: string, chat: string, scene: string, turn?: string): Promise<void>;
  /** What a standing session currently holds in its Pi conversation window (`4.48 (d)`). */
  holding?(user: string, chat: string, key: SessionKey): Promise<StandingWindowView>;
  /** Lets named items go in a standing session's Pi conversation by another's hand — calling no model (`4.48 (d)`). */
  letGoWindow?(user: string, chat: string, key: SessionKey, items: readonly { name: string; note?: string }[], actor: WindowActor, why?: string): Promise<StandingLetGoResult>;
  /** Hands off a standing session's Pi conversation via `pi.reset` by another's hand — calling no model (`4.48 (d)`). */
  handoffWindow?(user: string, chat: string, key: SessionKey, handoff: { note: string; keep?: readonly string[] }, actor: WindowActor, why?: string): Promise<StandingHandoffResult>;
  /** Whether a standing session is currently at work and what piece/purpose it is working on (`4.48 (d)`). */
  doing?(user: string, chat: string, key: SessionKey): { atWork: boolean; on?: string };
}
