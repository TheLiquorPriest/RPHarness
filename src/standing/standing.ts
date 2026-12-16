// A standing session's life (release 1.2.2's design, section 6; build 3's section 2.0; the patch's
// design, 4.01 section 2.2): the agents of a chat that live across turns, each keyed by what it is
// (`character:c-12`, `gm`), with its work on a seat of its own (`SessionRecord`), an inbox, and
// stretches. What is said to a session is stored in its inbox before anything else happens to it. An
// idle session that is said words that wake begins a stretch at once: a fresh run of its agent on its
// own work, in a run of its own whoever woke it (`StandingDeps.ownerRun`; a job whose agent stands
// runs its session's stretch itself, `CauseRun.own`), tagged with the turn its waking words were said
// under, given what waits for it on its line, laid out by `.prompts/inbox.md`. It works one stretch at
// a time, and the next begins when one ends and waking words wait on its line. Words to it at work
// wait for its next stretch, or, urgent, go before it at its next request. Nothing here starts by a
// timer or by itself: a stretch begins because something was said to the session, and after a
// restart the next words go on from the work as it was cut. A stretch ends when its agent's work
// does, and nothing else ends it: the stop of the run that woke it, a turn's stop reaching every
// stretch tagged with its turn but one a job began, and its own stop, stop it.
//
// A say that waits is answered once by the stretch that took its words, with the words that stretch
// ends with, or early where the one waited on speaks back meanwhile; the answer an early end passed
// over comes later as words said to the waiter, as the answer to a say that did not wait does. A
// cause (a turn's run, a job's, or the run of a stretch the owner's words woke) is settled once every
// stretch it caused, through every session those woke, has ended and no waking words of it wait. A
// stretch's words carry its cause. Each stretch holds a place in the chat's line
// (`limits.chat.agentsAtOnce`) while it works, given back while it waits on others.
//
// This process holds a session only while it is at work: a stretch of it at work or being begun,
// words being given to it or waking it, its last words on their way back, or a say waiting on it.
// At rest it is let go, its seat closed where nothing else holds it, and the next words open it
// again. A listing reads each session's record and holds none of it.
//
// When the harness closes, no stretch begins after, each at work is stopped where it stands and its
// end recorded, and the close waits for everything begun here that no caller waits for (a session's
// stretches, each stretch's run to its end, an answer given back, words kept): nothing of it
// writes after the close.
import { AsyncLocalStorage } from "node:async_hooks";
import type { ConversationId, EntryId, SubmissionId, TaskId } from "@earendil-works/pi-durable";
import type { AgentRef, BeginAtResult, CallFailureKind, ChatPort, JsonObject, JsonValue, LimitHit, Log, NamesPort, RunOutcome, Scope, SeatUnkept, SessionAtWork, StandingHandoffResult, StandingLetGoResult, StandingView, StandingWindowView, StorePort, StretchView, TraceEvent, TurnReleasePoint, Usage } from "../contract";
import { heardOfSaid, inboxItemOf, type SaidData } from "../durable/said";
import { accounted, type Activity } from "../durable/activity";
import type { HelperReporterInput } from "../durable/helpers";
import { outsideCall } from "../durable/seat";
import type { RunTrace } from "../loop/trace";
import type { WindowLife } from "../windows/api";
import { chatSegment, keySegment } from "../keys";
import type { RunAbout } from "../durable/seat";
import type { StandingAdmissions } from "../durable/forget-admission";
import { failedOpen } from "../durable/seats";
import { unkeptOf } from "../durable/unkept";
import { SeatCarryPending } from "../durable/carry";
import { effectivePlace, standingSession } from "../durable/standing";
import { speakPermission } from "../files/definitions";
import type { Guidance } from "../files/api";
import type { Moves } from "../files/moved";
import type { Holds } from "../jobs/hold";
import { emptyUsage } from "../loop/budget";
import { HeldPlace, PlaceLine } from "../loop/line";
import type { AgentRunner, Work } from "../loop/runner";
import type { LoopToolResult } from "../loop/types";
import type { GiveOptions, BegunStretch, CauseHandle, CauseIds, CauseRun, Heard, InboxItem, LineOf, MadeStretch, OwnerWords, ParkedSayPlan, ParkedSayTarget, PieceBond, Resolved, ReverseMatch, Say, SayAnswer, SessionKey, SessionRecord, SessionRecords, Speaker, StandingApi, StretchInput, StretchRecord, StretchStatus, StretchTeam, TurnEnd, WindowActor } from "./api";
import { lines, template } from "../harness/means";
import { DEFAULT_SETTINGS } from "../harness/settings";
import { joined } from "../agents/attachments";
import { entryOf, heardEntry, INBOX_PART, inboxText, speakerId } from "./inbox";

/**
 * The async context of no run, as this module is loaded: a session's stretches begin in it, so a
 * piece of work, a run of its own, carries nothing of what was current where its waking words were
 * said (the tool call of the waker's that said them, which a seat keeps its own beneath).
 */
const NO_RUN = AsyncLocalStorage.snapshot();

/** A run of its own for a stretch, whoever woke it (`run_started {run: "stretch"}`), which the standing sessions end with its `run_ended` once the stretch has ended. */
export interface OwnerRun extends CauseRun {
  trace: RunTrace;
  team(key: SessionKey): StretchTeam;
  /** What binds its stretch while the run that binds it is open (the job whose words woke it, else the turn it is tagged with); none after, and none where neither is. */
  bound(): PieceBond | undefined;
  /** The run is over: its trace is flushed, the live view told, its writes waited for. */
  end(): Promise<void>;
  /** Release local registration when the seat parks without a terminal event. */
  retire?(): Promise<void>;
}

/** What the standing sessions of a process are made with (RPH 3.6 gives each). */
export interface StandingDeps {
  activity?: Activity;
  /** The chat port: the line a stretch follows (`line`), the chat a branch was made from (`source`), and the scene a piece belongs to (`scene`). */
  chat: Pick<ChatPort, "line" | "source" | "scene">;
  /** Optional scene explicitly set on an active turn (`TurnRequest.scene`). */
  turnScene?(scope: Scope): string | undefined;
  /** What a call's `plays` names (`played`), and the names nearest one it finds nobody for (`near`); without `played`, no call that names one reaches a standing session. */
  names?: Pick<NamesPort, "played" | "near">;
  /** The host store: the chat's standing keys (`standing/<chat>/keys`), and the words said to a lead while no run of it works (`standing/<chat>/<key>/inbox`). */
  store: StorePort;
  now(): number;
  ids(): string;
  log: Log;
  /** The records of the sessions, each on its own seat; none where the host gives no `durable` port, and then no call reaches a standing session. */
  records?: SessionRecords;
  /** The guidance for a scope: whether a definition stands, `.prompts/inbox.md`, and the names that moved, where it gives them. */
  guidance(scope: Scope): Pick<Guidance, "definition" | "part"> & Partial<Pick<Guidance, "moved">>;
  /**
   * The chat at its head: the session of its newest scene, and its newest turn on its line (none
   * where it has played none; no session, `""`, where no scene of it is known). The owner's words
   * between turns are recorded under that turn (`InboxItem.turn`), so a swipe of that reply takes
   * them back, and the stretch they wake is tagged with it.
   */
  head(user: string, chat: string): Promise<{ session: string; turn?: string }>;
  /**
   * A run of its own for a stretch, whoever woke it, working in `scope` (the session its waking words
   * were said in) and recorded under `scope.turn`: held to its definition's limits and the user's day,
   * and, while the run that binds it is open (`OwnerRun.bound`: `piece.job`, the run of the job whose
   * words woke it, else the turn it is tagged with), to that run's limits and hold. `piece.id` is its
   * id; `piece.cause`, the cause its agents' words carry, the stretch's.
   */
  ownerRun(scope: Scope & { turn: string }, key: SessionKey, definition: string, piece: { id: string; cause: () => CauseHandle | undefined; job?: CauseRun }): Promise<OwnerRun>;
  /** Records of the host's word that belong to no run at work: a run of their own, numbered from 1, with no agent, told to the host's trace and the chat's live view. */
  hostWord(scope: Scope, events: readonly TraceEvent[]): void;
  /** The owner's hand on runs and on sessions apart (the live hub's). */
  holds: Holds;
  /** The model layer told a stretch's session ended, as a sub-agent's is, so no warm read runs between its stretches; one its maker keeps warm after it (`MadeStretch.warmAfter`) is that maker's to end. */
  ended?(user: string, session: string): void;
  /** Called once a stretch tagged with a turn ends (after its own run ends), so the harness can persist post-release scratch and check whether the turn has settled (`4.45 (b)`). */
  onStretchEnded?(scope: Scope): Promise<void>;
  /** Characters-per-token ratio for reading or editing a standing session's window (`4.48 (d)`). */
  windowRatio?(scope: Scope): Promise<number>;
}

/** The turn of words said before the chat played any: on every line, before every turn. */
const BEFORE_ANY = "";

/** Normalizes a host `Scope` so `BEFORE_ANY` (`""`) never leaks as `turn: ""` to host ports. */
function scopeOf(user: string, chat: string, session: string, turn?: string): Scope {
  return turn !== undefined && turn !== BEFORE_ANY ? { user, chat, session, turn } : { user, chat, session };
}

/** A key's safe form, for a handle: every character outside `[A-Za-z0-9_-]` written `-`. */
function safeKey(key: SessionKey): string {
  return key.replace(/[^A-Za-z0-9_-]/g, "-");
}

/** The definition a key is of, and the id it plays where it plays one. */
function splitKey(key: SessionKey): { definition: string; plays?: string } {
  const colon = key.indexOf(":");
  return colon < 0 ? { definition: key } : { definition: key.slice(0, colon), plays: key.slice(colon + 1) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether an inbox item carries direct owner words (`LiveApi.tell`), as opposed to a turn's standing-lead wake (which carries the turn's cause). */
function isOwnerWords(item: { from: Speaker; cause?: unknown }): boolean {
  return "owner" in item.from && item.cause === undefined;
}

function leadWake(item: SaidData): boolean {
  return item.wake && "owner" in item.from && item.cause !== undefined;
}

/** A restarted stretch must have both its original wake and the purpose #stretch will run under. */
function samePurpose(items: readonly SaidData[], wake: SaidData, purpose: string | undefined): boolean {
  return wake.purpose === purpose && items.findLast((item) => item.wake && item.purpose !== undefined)?.purpose === purpose;
}

/** New words can wake an independent piece. A turn lead or job needs its own
 * restart request. Otherwise admit the words normally behind the parked work.
 * An interrupted say already has its answer and supplies no replacement intent. */
async function messageRestart(record: SessionRecord, words?: { purpose?: string }): Promise<SubmissionId | undefined> {
  const run = await record.fromRestart?.();
  if (run === undefined) return;
  const items = (await record.generationSaid?.(run))?.map(({ data }) => data);
  const wake = items?.find((item) => item.wake);
  if (!items || !wake || items.some((item) => leadWake(item) || item.cause?.job !== undefined)) return;
  if (!samePurpose(items, wake, words === undefined ? wake.purpose : words.purpose)) return;
  return run;
}

/** Whether a queued `rph.said` item is an urgent owner steer that must immediately unpark `listen`. */
function isUrgentOwnerSaid(data: SaidData): boolean {
  return data.urgent === true && typeof data.from === "object" && data.from !== null && "owner" in data.from;
}

/** A cause as this process keeps it: its run (once the run has ended, only what the words that still carry it need), what of it waits and what of it works. */
interface CauseState {
  run: CauseRun;
  readonly handle: CauseHandle;
  /** Waking words it caused that no stretch took yet. */
  readonly pending: Set<string>;
  /** Stretches at work that took words of it, or that it began. */
  readonly stretches: Set<Stretch>;
  /** How many stretches of each session it began: a handle names one stretch. */
  readonly nth: Map<SessionKey, number>;
  stopped: boolean;
  ended?: boolean;
}

/** A stretch at work. */
interface Stretch {
  readonly id: string;
  readonly key: SessionKey;
  /** The turn it is tagged with: the turn its waking words were said under. */
  readonly turn: string;
  readonly began: number;
  /** The cause that began it, whose words woke it; the words it says carry it unless owner words overrode its onward cause. */
  readonly cause: CauseState;
  /** Owner-originated onward cause when this stretch took owner words beside a turn's words (4.45 (d)): onward words carry this so woken sessions do not stall on a turn that ended at a limit. */
  onwardCause?: CauseState;
  /** Every cause it counts to: the one that began it, and those of the words it took. */
  readonly causes: Set<CauseState>;
  /** The run it is run by, once it is made: its own, or the job's whose agent's session it is. */
  run?: CauseRun;
  /** The stretch's team, once made: reached by `stopAtNextRequest`. */
  team?: StretchTeam;
  readonly session: string;
  ref?: AgentRef;
  runner?: AgentRunner;
  work?: Work;
  /** The job's first call was refused: only its own waiting start gets the runner's limit. */
  firstDenial?: LimitHit;
  stopped: boolean;
  /** RPH stopped in order while its agent worked: its run is left parked in its session's database, as a restart leaves it. */
  left?: boolean;
  /** The run its run's record names (`RunAbout.run`), where one is kept: what a stop of it while the close leaves it names. */
  about?: string;
  /** Its stop: what it waits for (a place) stops waiting. */
  readonly halt: AbortController;
  /** The items it took, in the order taken. */
  readonly took: InboxItem[];
  /** Item ids taken by this stretch whose caller is parked on `SAID_REPORTER` (`data.waits === true`): `SAID_REPORTER` owns answering them. */
  readonly waitedItems: Set<string>;
  /** Caller keys already answered mid-piece before this stretch ended (prevents duplicate answer on end). */
  readonly answeredMidPiece: Set<string>;
  /** Who it answers when it ends: the speakers of the words it took that woke it or that someone waits on, by id. */
  readonly callers: Map<string, Speaker>;
  /** The speakers whose words woke it, by id. */
  readonly wokenBy: Set<string>;
  /** Its place in the chat's line, where the run that runs it gives the line. */
  place?: HeldPlace;
  /** What this piece of work is for (`for`), when woken with a purpose (such as `tidy`). */
  purpose?: string;
  /** Its maker let go of its warm session while it worked (`StandingApi.cold`): its end ends that session with the model layer. */
  cold: boolean;
}

/** A waking item no stretch took yet, as this process knows it. */
interface Waking {
  from: string;
  owner: boolean;
  turn: string;
  /** The session its words were said in: the stretch it wakes works there. */
  session: string;
  purpose?: string;
  cause?: CauseState;
}

/** A standing session of a chat, as this process holds it. */
interface Session {
  readonly key: SessionKey;
  readonly definition: string;
  readonly session: string;
  plays?: { id: string; name: string; user?: true };
  readonly record: Promise<SessionRecord>;
  /** Resolved `SessionRecord` once settled, so close-time `stopLeft` can invoke `stopAtOpen` synchronously. */
  recordNow?: SessionRecord;
  stretch?: Stretch;
  /** Number of Pi generations currently queued/running in sequence on this session (`#onGeneration` / `#resumeGeneration`). */
  activeGenerations: number;
  /** Tail promise serializing consecutive generations on one session so `record.end` precedes the next `record.begin`. */
  tail: Promise<void>;
  /** Generation task ids already claimed by this process on this session. */
  readonly claimed: Set<string>;
  /** Fallback fake-record driver flag (used only when `record.pi !== true` in unit tests). */
  drivingFake: boolean;
  readonly waking: Map<string, Waking>;
  wakeDone?: () => void;
  /** Says of its agent that wait now, and what they wait on (keys). */
  waits: number;
  readonly waitingOn: Map<string, number>;
  listening: number;
  /** Pi Durable parked `listen` tool task ids currently sleeping for this session. */
  readonly parkedListens: Set<number>;
  /** Its last words on their way back to those it answers: it is not idle until they are given. */
  answering: number;
  /** Replies in flight after the producing stretch has left the session. */
  readonly replyingTo: Map<string, number>;
  /** Words being given to it now, until its record holds them. */
  giving: number;
  /** The items a stretch that failed before its input was laid gave back and were woken again for once: a second such failure leaves them waiting. */
  readonly again: Set<string>;
}

/** Fallback in-memory mail entry used ONLY when `SessionRecords` is a non-Pi test fake (`records.admitOn === undefined`). */
interface Mail {
  heard: Heard;
  wake: boolean;
}

/** A turn's lead while its run works. */
interface Lead {
  readonly key: SessionKey;
  readonly ref: AgentRef;
  readonly runner: AgentRunner;
  readonly cause: CauseState | undefined;
  readonly scope: Scope & { turn: string };
  /** The lead's Pi Durable conversation id on its chat's seat (`scope.session`). */
  readonly conversation?: ConversationId;
}

/** A say that waits. */
interface Waiter {
  readonly from: string;
  /** What it waits on: a key, or a window. */
  readonly target: string;
  readonly window?: string;
  readonly items: Set<string>;
  /** For a window: each member its words woke, with its answer once it gave one. */
  readonly members: Map<SessionKey, { by: SessionKey; stretch: string; status: StretchStatus; words: string } | undefined>;
  done: boolean;
  readonly resolve: (answer: SayAnswer) => void;
  readonly answer: Promise<SayAnswer>;
}

/** Words said into a window in this process: for `listen` of its members that are not sessions. */
interface WindowLine {
  id: string;
  from: Speaker;
  text: string;
  turn: string;
  urgent: boolean;
  at: number;
  /** Delivered into these sessions' inboxes, by key: they hear it there. */
  readonly delivered: Set<string>;
  readonly heardBy: Set<string>;
}

/** An active `wait: false` helper of a standing session that may outlast the piece that started it. */
interface TrackedAsyncHelper {
  readonly key: SessionKey;
  readonly turn: string;
  readonly conversation: ConversationId;
  readonly stop: () => void;
  readonly done: Promise<unknown>;
  owed?: boolean;
  held?: { release(): void; close(): Promise<void> };
  left?: boolean;
}

/** One chat's standing sessions, leads and helpers at work, and what waits between them. */
interface ChatState {
  readonly user: string;
  readonly chat: string;
  readonly sessions: Map<SessionKey, Session>;
  readonly leads: Map<SessionKey, Lead>;
  /** Lead session key per turn (standing lead or open turn-run lead), for `ask_author` fallback and `said_failed` notification. */
  readonly turnLead: Map<string, SessionKey>;
  /** Most recently active lead session key in this chat (fallback when a piece runs outside a named turn). */
  lastLead?: SessionKey;
  /** One-off helpers that spoke or listened in this process, mapped to their Pi Durable conversation id (if on a seat). */
  readonly helperConversations: Map<string, ConversationId | undefined>;
  /** Active `wait: false` helpers of standing sessions that may outlast their starting piece. */
  readonly asyncHelpers: Set<TrackedAsyncHelper>;
  /** Surviving helper conversation ids already scheduled for recovery in this process. */
  readonly resumedHelpers: Set<ConversationId>;
  /** Pi Durable parked `listen` tool task ids currently sleeping in this chat (standing sessions and helpers). */
  readonly parkedListens: Set<number>;
  readonly waiters: Set<Waiter>;
  readonly windows: Map<string, WindowLine[]>;
  /** What `plays` each routed key names. */
  readonly named: Map<SessionKey, { id: string; name: string; user?: true }>;
  /** The owner's records of words that woke a stretch, traced in that stretch's run once it begins. */
  readonly untold: Map<string, TraceEvent[]>;
  /** Without the host's line: each turn in the order first met. */
  readonly met: Map<string, number>;
  /** Turns for which the host's `chat.line` has returned a non-null place (used to distinguish unreleased in-flight turns from genuinely discarded turns). */
  readonly knownOnLineTurns: Set<string>;
  /** Every session key this process has met in the chat (spoken to, or listed), held or not: what the owner may pause. */
  readonly known: Set<SessionKey>;
  /** Each turn of the chat whose latest run ended stopped or at its time's limit, as it ended: what a piece of that turn's own work that begins after is held to, until a later run of the turn is open (`turnEnded`). */
  readonly over: Map<string, TurnEnd>;
  places?: PlaceLine;
  readerPlaces?: PlaceLine;
}

type Named = NonNullable<Awaited<ReturnType<NonNullable<NamesPort["played"]>>>>;
type Destination = Extract<Resolved, { key: string }>;
type Recipient = Destination & { who: string; kind: "lead" | "helper" | "session" | "stored" };

/** Words as `#deliver` takes them. */
interface Words {
  signal?: AbortSignal;
  authorize?: Say["authorize"];
  writer?: Say["writer"];
  recipient?: Recipient;
  scope: Scope;
  from: Speaker;
  text: string;
  attached: { name: string; text: string }[];
  attachedBy?: ReadonlyMap<SessionKey, { name: string; text: string }[]>;
  wake: boolean;
  urgent: boolean;
  turn: string;
  window?: string;
  askWindow?: string;
  weighty?: true;
  onBehalfOf?: SessionKey;
  purpose?: string;
  leave?: string[];
  cause?: CauseState;
  waiter?: Waiter;
  /** Already heard by the one it goes to (its wait ended on it). */
  heard?: boolean;
  /** An answer coming back: it ends no wait early. */
  answer?: boolean;
  /** Deterministic requestId for idempotent Pi submission admission. */
  requestId?: string;
  /** Pre-allocated item id (used by `wakeLead` so its waiter is registered before admission). */
  id?: string;
}

/** Words kept for a lead between its runs (legacy pre-patch store format, read once for migration). */
type StoredWord = Heard & { wake: boolean };

export class Standing implements StandingApi {
  retirement?: {
    admissions: StandingAdmissions;
    listed(user: string, chat: string, keys: readonly string[]): Promise<Set<string>>;
  };

  retirementState(user: string, chat: string, names: readonly string[], limit: number) {
    const id = chatKey(user, chat);
    const state = this.#chats.get(id);
    let left = limit - names.length;
    if (state) {
      left -= state.asyncHelpers.size + state.waiters.size + state.turnLead.size;
      if (left < 0) return "unresolved";
      const selected = new Set(names);
      for (const helper of state.asyncHelpers) if (selected.has(helper.key)) return "dependent";
      for (const wait of state.waiters) {
        if (wait.done) continue;
        left -= wait.members.size;
        if (left < 0) return "unresolved";
        if (selected.has(wait.from) || selected.has(wait.target)) return "dependent";
        for (const member of wait.members.keys()) if (selected.has(member)) return "dependent";
      }
    }
    for (const key of names) {
      if (this.#d.holds.sessionHeld(user, chat, key) || this.#leftStretches.has(`${id}\u0000${key}`)) return "at-work";
      if (!state) continue;
      const session = state.sessions.get(key);
      if (state.leads.has(key) || state.helperConversations.has(key) ||
        (session && (!session.recordNow || this.#busy(state, session)))) return "at-work";
    }
    return "ready";
  }

  retired(user: string, chat: string, key: string) {
    const state = this.#chats.get(chatKey(user, chat));
    if (!state) return;
    state.sessions.delete(key);
    state.known.delete(key);
    state.named.delete(key);
    if (state.lastLead === key) delete state.lastLead;
    for (const [turn, lead] of state.turnLead) if (lead === key) state.turnLead.delete(turn);
  }

  readonly #d: StandingDeps;
  readonly #chats = new Map<string, ChatState>();
  readonly #causes = new Map<string, CauseState>();
  /** The cause of each waking item no stretch took. */
  readonly #itemCause = new Map<string, CauseState>();
  /** Fallback mail map used ONLY in non-Pi unit test rigs (`records.admitOn === undefined`). */
  readonly #fakeMail = new Map<string, Mail[]>();
  /** Settles when anything of any session changes, and is replaced then. */
  #changed = Promise.withResolvers<void>();
  /** The harness closed: no stretch begins, and a listen gives back what it has. */
  #closed = false;
  /** Stretches left parked by `close()`, kept past `#rest` so an owner's `stop` during the rest of `harness.close()` still reaches `stopLeft`. */
  readonly #leftStretches = new Map<string, { stretch: Stretch; record: Promise<SessionRecord>; recordNow?: SessionRecord }>();
  /** What was begun here that no caller waits for, until it ends: `close` waits for each. */
  readonly #going = new Set<Promise<unknown>>();
  /** Waiters for standing-lead stretches (`wakeLead`), keyed by the waking item id. */
  readonly #leadWaiters = new Map<string, (end: { status: StretchStatus; words: string; error?: string; limit?: LimitHit; usage: Usage }) => void>();

  constructor(deps: StandingDeps) {
    this.#d = deps;
    this.#d.records?.onWake?.((user, chat, key, taskId) => this.#onGeneration(user, chat, key, taskId));
    this.#d.records?.onSurvivingHelper?.((user, chat, helper) => this.#onSurvivingHelper(user, chat, helper));
  }

  /** The session records port, for job restart recovery of standing sessions. */
  get records(): SessionRecords | undefined {
    return this.#d.records;
  }

  // ---------------------------------------------------------------- routing

  async route(scope: Scope, definition: string, plays: string | undefined, caller: AgentRef): Promise<Destination | undefined> {
    const routed = await this.#resolved(scope, definition, plays);
    return routed === undefined || !("key" in routed) || routed.key === caller.key ? undefined : routed;
  }

  async resolve(scope: Scope, definition: string, plays: string | undefined, usage: "address" | "grant" = "address"): Promise<Resolved> {
    const found = await this.#resolved(scope, definition, plays, usage === "address");
    if (usage === "grant" && found && "key" in found && found.plays) {
      // A grant for a person cannot follow that person into a collective.
      const moves = await this.#d.guidance(scope).moved?.();
      const actual = splitKey(found.key).definition;
      if ((moves?.definition(actual) ?? actual) !== (moves?.definition(definition) ?? definition)) return { nobody: true };
    }
    return found;
  }

  async #resolved(scope: Scope, asked: string, plays: string | undefined, address = false): Promise<Resolved> {
    const run = () => this.#admittedResolved(scope, asked, plays, address);
    return this.retirement ? this.retirement.admissions.use(scope.user, scope.chat, plays ? [asked, `${asked}:${plays}`] : [asked], run) : run();
  }

  async #admittedResolved(scope: Scope, asked: string, plays: string | undefined, address = false): Promise<Resolved> {
    if (asked === "player") return { nobody: true };
    if (this.#d.records === undefined) return undefined;
    const normScope = scopeOf(scope.user, scope.chat, scope.session, scope.turn);
    const guidance = this.#d.guidance(normScope);
    const found = await guidance.definition(asked);
    if (found === undefined) {
      if (plays !== undefined) return undefined;
      const moves = await guidance.moved?.();
      return this.#resolveBareName(this.#chat(normScope.user, normScope.chat), normScope, asked, moves);
    }
    if (found.standing !== true) return undefined;
    // A definition named by a name that moved is the new one; a session kept under its old name goes on there, reached by the new.
    const moves = await guidance.moved?.();
    const definition = moves?.definition(asked) ?? asked;
    if (definition === "player") return { nobody: true };
    if (plays === undefined) return { key: await this.#kept(normScope, moves, definition, definition) };
    const names = this.#d.names;
    if (names?.played === undefined) return undefined;
    const named = await names.played(normScope, plays, definition);
    if (named === undefined) {
      // Only an address of an actual previous personal session can follow a recasting.
      // An explicit start or permission pattern never changes definition.
      if (address && definition === "character") {
        const key = await this.#kept(normScope, moves, definition, `${definition}:${plays}`);
        if (await this.#d.records.exists(normScope, key)) {
          const current = await names.played(normScope, plays);
          if (current?.playedBy?.definition === "ensemble" && !current.user) {
            return this.#canonical(normScope, moves, current);
          }
        }
      }
      const near = await names.near?.(normScope, definition, plays);
      return { nobody: true, ...(near !== undefined && near.length > 0 ? { near } : {}) };
    }
    if (named.playedBy !== undefined || named.membershipRev !== undefined) {
      return this.#canonical(normScope, moves, named, definition);
    }
    const parsed = splitKey(named.id);
    let targetDef = definition;
    let targetId = named.id;
    if (parsed.plays !== undefined) {
      if (parsed.definition !== definition && (definition !== "character" || parsed.definition !== "ensemble" || named.user)) return { nobody: true };
      const routedDef = await guidance.definition(parsed.definition);
      if (routedDef?.standing !== true) return { nobody: true };
      targetDef = moves?.definition(parsed.definition) ?? parsed.definition;
      targetId = parsed.plays;
    }
    const resolvedPlays = targetId === named.id ? named : { ...named, id: targetId };
    const candidate = `${targetDef}:${targetId}`;
    const key = await this.#kept(normScope, moves, targetDef, candidate);
    this.#chat(normScope.user, normScope.chat).named.set(key, resolvedPlays);
    return { key, plays: resolvedPlays };
  }

  /** Canonical identity belongs to this reading of the cast. The old record provides
   * storage only for a rename of the same definition, never for a recasting. */
  async #canonical(scope: Scope, moves: Moves | undefined, named: Named, asked?: string): Promise<Destination | { nobody: true }> {
    const { playedBy, membershipRev } = named;
    if (!playedBy || !membershipRev?.trim()) return { nobody: true };
    const { definition, plays } = splitKey(playedBy.key);
    if (!plays?.trim() || definition !== playedBy.definition || (definition !== "character" && definition !== "ensemble")) return { nobody: true };
    if (asked !== undefined && definition !== asked) return { nobody: true };
    if (named.user && definition !== "character") return { nobody: true };
    if ((await this.#d.guidance(scope).definition(definition))?.standing !== true) return { nobody: true };
    // A bare member may carry its own display fields. Get the actual player's fields
    // by typed id, avoiding a collision with an unrelated character of that name.
    if (named.id !== plays) {
      if (asked !== undefined || definition !== "ensemble") return { nobody: true };
      const group = await this.#d.names?.played?.(scope, plays, definition);
      if (group?.playedBy?.key !== playedBy.key || group.playedBy.definition !== definition || group.membershipRev !== membershipRev || group.id !== plays || group.user) return { nobody: true };
      named = group;
    }
    const key = await this.#kept(scope, moves, definition, playedBy.key);
    const person = { id: plays, name: named.name, ...(named.user ? { user: true as const } : {}) };
    this.#chat(scope.user, scope.chat).named.set(key, person);
    return { key, plays: person, membershipRev };
  }

  async #resolveBareName(chat: ChatState, scope: Scope, bare: string, moves: Moves | undefined, preloaded?: Named): Promise<Resolved> {
    if (this.#d.records === undefined || this.#d.names?.played === undefined) return undefined;
    const named = preloaded ?? (await this.#d.names.played(scope, bare));
    if (named === undefined) return undefined;
    if (named.playedBy !== undefined || named.membershipRev !== undefined) return this.#canonical(scope, moves, named);
    // Earlier hosts returned a qualified id, or distinguished the user's existing
    // understudy by its key. Never search every other definition for a matching suffix.
    const parsed = splitKey(named.id);
    if (parsed.plays !== undefined) {
      const definition = moves?.definition(parsed.definition) ?? parsed.definition;
      if ((await this.#d.guidance(scope).definition(definition))?.standing !== true) return { nobody: true };
      const key = await this.#kept(scope, moves, definition, `${definition}:${parsed.plays}`);
      const plays = { ...named, id: parsed.plays };
      chat.named.set(key, plays);
      return { key, plays };
    }
    if (named.user) {
      const key = await this.#kept(scope, moves, "understudy", `understudy:${named.id}`);
      if (await this.#d.records.exists(scope, key)) {
        chat.named.set(key, named);
        return { key, plays: named };
      }
    }
    const person = await this.#resolved(scope, "character", bare);
    if (person && "key" in person) return person;
    return (await this.#resolved(scope, "ensemble", bare)) ?? person;
  }

  /** The key a session of `definition` goes on under: `key`, or that key under a name the definition moved from, where a session is kept under that one and none under `key`. */
  async #kept(scope: Scope, moves: Moves | undefined, definition: string, key: SessionKey): Promise<SessionKey> {
    const records = this.#d.records;
    if (records === undefined) return key;
    for (const old of moves?.formerly(definition) ?? []) {
      const was = `${old}${key.slice(definition.length)}`;
      if (!(await records.exists(scope, key)) && (await records.exists(scope, was))) return was;
    }
    return key;
  }

  /** Resolve addresses afresh, including those saved on a window or a parked listen. */
  async #keyOf(chat: ChatState, scope: Scope, key: SessionKey): Promise<NonNullable<Resolved>> {
    if (key === "player") return { nobody: true };
    if (chat.leads.has(key) || chat.helperConversations.has(key)) return { key };
    const { definition, plays } = splitKey(key);
    const guidance = this.#d.guidance(scope);
    const moves = await guidance.moved?.();
    if (plays !== undefined) {
      const resolved = await this.resolve(scope, definition, plays);
      if (resolved !== undefined) return resolved;
      return this.#d.names?.played === undefined ? { key } : { nobody: true };
    }
    if (this.#d.names?.played && this.#d.records) {
      const named = await this.#d.names.played(scope, key);
      if (named && !(await guidance.definition(definition))) {
        return (await this.#resolveBareName(chat, scope, key, moves, named)) ?? { nobody: true };
      }
    }
    if (moves === undefined || moves.none) return { key };
    const now = moves.definition(definition);
    return { key: await this.#kept(scope, moves, now, now) };
  }

  async member(scope: Scope, who: string): Promise<{ who: string } | { nobody: true; near?: string[] }> {
    if (!who.startsWith("@")) return { who };
    const { definition, plays } = splitKey(who.slice(1).trim());
    const resolved = await this.resolve(scope, definition.trim(), plays?.trim());
    if (resolved === undefined) return plays !== undefined && this.#d.names?.played ? { nobody: true } : { who };
    return "key" in resolved ? { who: `@${resolved.key}` } : resolved;
  }

  /** The key the owner's `to` names (`@<key>`, `@<definition>:<words>`, routed as a call's `plays` is): a standing session, or a lead's definition; none where it names neither. Looked up where `at` says the words are said. */
  async ownerKey(user: string, chat: string, to: string, at: Pick<OwnerWords, "session" | "turn"> = {}): Promise<SessionKey | undefined> {
    const run = () => this.#admittedOwnerKey(user, chat, to, at);
    return this.retirement ? this.retirement.admissions.use(user, chat, [to.trim()], run) : run();
  }

  async #admittedOwnerKey(user: string, chat: string, to: string, at: Pick<OwnerWords, "session" | "turn"> = {}): Promise<SessionKey | undefined> {
    if (!to.startsWith("@")) return undefined;
    const written = to.slice(1).trim();
    const scope = await this.#ownerScope(user, chat, written, at);
    const state = this.#chat(user, chat);
    const resolved = await this.#keyOf(state, scope, written);
    if ("nobody" in resolved) return undefined;
    return (await this.#target(state, resolved.key, scope)) !== undefined ? resolved.key : undefined;
  }

  /**
   * Where the owner's words to `key` are said: in the session and under the turn `at` names, else at
   * the chat's head; where neither names a session (no scene of the chat is known: a process that has
   * played no turn), in the root session of `key`, the session they go to, so that no host is asked
   * with an empty id.
   */
  async #ownerScope(user: string, chat: string, key: SessionKey, at: Pick<OwnerWords, "session" | "turn">): Promise<Scope> {
    const head = at.session !== undefined && at.turn !== undefined ? undefined : await this.#d.head(user, chat);
    const known = head === undefined || head.session === "" ? undefined : head.session;
    const session = at.session ?? known ?? this.#d.records?.sessionOf(key) ?? "";
    const turn = at.turn ?? head?.turn;
    return scopeOf(user, chat, session, turn);
  }

  /** A seat on a window is resolved at use, under the turn that sent the words.
   * Keep the written name for a refusal after lookup. */
  async #recipients(chat: ChatState, scope: Scope, from: string, hear: readonly string[]) {
    const members = new Map<SessionKey, Recipient>();
    const nobody: { who: SessionKey; near?: string[] }[] = [];
    for (const who of new Set(hear)) {
      const found = await this.#keyOf(chat, scope, who);
      if ("nobody" in found) {
        nobody.push({ who, ...(found.near ? { near: found.near } : {}) });
        continue;
      }
      if (found.key === from || members.has(found.key)) continue;
      const kind = await this.#target(chat, found.key, scope);
      if (kind === undefined) nobody.push({ who });
      else members.set(found.key, { ...found, who, kind });
    }
    return { members, nobody };
  }

  /** A personal permission cannot authorize a group. Check the current definition
   * even when Team already resolved a name to schedule the tool. */
  async #eligible(chat: ChatState, peer: Recipient, words: Words): Promise<boolean> {
    const { key, who, membershipRev } = peer;
    const { scope, window, from } = words;
    if (this.#closed || words.cause?.stopped || words.signal?.aborted) return false;
    if (peer.plays) {
      if (membershipRev && words.attached.length && key !== who && splitKey(who).definition === "character" && splitKey(key).definition === "ensemble" && !words.authorize) return false;
      const now = await this.#keyOf(chat, scope, who);
      if ("nobody" in now || now.key !== key || now.membershipRev !== membershipRev || now.plays?.user !== peer.plays.user) return false;
      if (membershipRev && !("owner" in from) && !words.authorize) {
        const agent = "key" in from ? from.agent : from.helper;
        const speaker = await this.#d.guidance(scope).definition(agent.definition);
        if (!speaker) return false;
        const perm = await speakPermission(speaker, [window ?? `@${key}`], async (name) => {
          if (window !== undefined || !name.startsWith("@")) return false;
          const target = splitKey(name.slice(1));
          const grant = await this.resolve(scope, target.definition, target.plays, "grant");
          return !!grant && "key" in grant && grant.key === key;
        });
        if (!perm.allowed) return false;
      }
    }
    if (words.authorize && !await words.authorize({ key, ...(membershipRev ? { membershipRev } : {}), ...(window ? { window } : {}), attached: words.attached.map((a) => a.name) })) return false;
    return await this.#target(chat, key, scope) === peer.kind && !this.#closed && !words.cause?.stopped && !words.signal?.aborted;
  }

  /** A matched but denied wait must not fall through to a fresh admission. */
  async #interrupt(chat: ChatState, writer: Say["writer"], match: ReverseMatch) {
    let denied = false;
    const keys = await this.#d.records?.interruptParkedSay?.(chat.user, chat.chat, {
      ...match, ...(writer ? { current: writer.current, pinned: writer.pinned, producer: writer.task } : {}),
      rejected: () => { denied = true; },
    }) ?? [];
    return denied && !keys.length ? undefined : keys;
  }

  /** Interrupt only an actual reverse edge. A line on the same window does not
   * grant the speaker access to an unrelated waiter. The reply is already delivered. */
  async #reverse(chat: ChatState, peer: Recipient, words: Words): Promise<boolean | undefined> {
    const from = speakerId(words.from);
    const window = words.window!;
    const interrupted = await this.#interrupt(chat, words.writer, { target: peer.key, askWindow: window, from, ...(words.onBehalfOf ? { onBehalfOf: words.onBehalfOf } : {}), words: words.text, wait: true });
    if (!interrupted) return;
    let heard = false;
    for (const other of chat.waiters) {
      if (other.done || other.from !== peer.key) continue;
      if (other.window === undefined ? other.target !== from : other.window !== window || !other.members.has(from)) continue;
      this.#finish(other, { kind: "asked", by: from, words: words.text, window });
      heard = true;
    }
    if (interrupted.includes(peer.key)) {
      await this.#resumeInterrupted(chat, peer.key, words.scope, words.turn);
      heard = true;
    }
    return heard;
  }

  // ---------------------------------------------------------------- saying and listening

  #participants(say: Say) {
    return [...(typeof say.to === "string" ? [say.to] : say.to.hear),
      ...("key" in say.from ? [say.from.key] : []), ...(say.onBehalfOf ? [say.onBehalfOf] : [])];
  }

  say(say: Say): Promise<SayAnswer> {
    return accounted(this.#d.activity, say.scope.user, "uncheckpointed", () => this.#say(say));
  }

  async #say(say: Say): Promise<SayAnswer> {
    const run = () => this.#admittedSay(say);
    return this.retirement ? this.retirement.admissions.use(say.scope.user, say.scope.chat, this.#participants(say), run) : run();
  }

  async #admittedSay(say: Say): Promise<SayAnswer> {
    const scope = scopeOf(say.scope.user, say.scope.chat, say.scope.session, say.scope.turn);
    const chat = this.#chat(scope.user, scope.chat);
    const fromId = speakerId(say.from);
    if ("helper" in say.from) {
      if (!chat.helperConversations.has(fromId) || say.callerConversation !== undefined) chat.helperConversations.set(fromId, say.callerConversation);
    }
    const cause = this.#causeOf(chat, say);
    const turn = scope.turn ?? (await this.#d.head(chat.user, chat.chat)).turn ?? BEFORE_ANY;
    if (say.signal.aborted || this.#closed) return { kind: "off", why: "stopped" };
    let recipient: Recipient | undefined;
    let to = say.to;
    if (typeof to === "string") {
      const found = await this.#keyOf(chat, scope, to);
      if ("nobody" in found) return { kind: "off", why: "no-session" };
      const kind = await this.#target(chat, found.key, scope);
      if (!kind || found.key === fromId) return { kind: "off", why: "no-session" };
      recipient = { ...found, who: to, kind };
      to = found.key;
    }
    const waiter = say.wait && say.wake && recipient?.kind !== "stored" ? this.#waiter(chat, fromId, typeof to === "string" ? to : to.window, typeof to === "string" ? undefined : to.window) : undefined;
    const words: Words = {
      signal: say.signal,
      ...(say.authorize ? { authorize: say.authorize } : {}),
      ...(say.writer ? { writer: say.writer } : {}),
      ...(recipient ? { recipient } : {}),
      scope,
      from: say.from,
      text: say.text,
      attached: say.attached,
      ...(say.attachedBy !== undefined ? { attachedBy: say.attachedBy } : {}),
      wake: say.wake,
      urgent: say.urgent,
      turn,
      ...(say.askWindow !== undefined ? { askWindow: say.askWindow } : {}),
      ...(say.weighty === true ? { weighty: true as const } : {}),
      ...(say.onBehalfOf !== undefined ? { onBehalfOf: say.onBehalfOf } : {}),
      ...(say.purpose !== undefined ? { purpose: say.purpose } : {}),
      ...(say.leave !== undefined ? { leave: say.leave } : {}),
      ...(cause !== undefined ? { cause } : {}),
      ...(waiter !== undefined ? { waiter } : {}),
      ...(say.requestId !== undefined ? { requestId: say.requestId } : {}),
    };
    let given: { id: string; became: "at-work" | "inbox" | "woken" } | undefined;
    let nobody: { who: SessionKey; near?: string[] }[] = [];
    try {
      if (typeof to === "string") {
        given = await this.#deliver(chat, to, words);
        if (given === undefined) {
          this.#unwait(chat, waiter);
          return { kind: "off", why: "no-session" };
        }
      } else {
        const into = await this.#intoWindow(chat, to.window, to.hear, words, say.wait);
        nobody = into.nobody;
        if (into.reached === 0) {
          // Given to no member: every name found nobody, the answer is that alone; else, waited for, that no member was woken. Nobody is waited on.
          if (nobody.length > 0) {
            this.#unwait(chat, waiter);
            return { kind: "off", why: "no-session", nobody };
          }
          if (waiter !== undefined) {
            this.#unwait(chat, waiter);
            return { kind: "window", window: to.window, answers: [] };
          }
        }
        given = into;
      }
    } catch (error) {
      // Words that could not be given are waited on by nobody: the speaker is told of the failure, and no wait is left behind it.
      this.#unwait(chat, waiter);
      throw error;
    }
    const unfound = nobody.length > 0 ? { nobody } : {};
    if (waiter === undefined) return { kind: "given", item: given.id, became: given.became, ...unfound };
    return { ...(await this.#waitOn(chat, say.from, waiter, say.signal)), ...unfound };
  }

  prepareParkedSay(say: Say & { callerConversation: ConversationId; requestId: string }): Promise<ParkedSayPlan> {
    return accounted(this.#d.activity, say.scope.user, "uncheckpointed", () => this.#prepareParkedSay(say));
  }

  async #prepareParkedSay(say: Parameters<Standing["prepareParkedSay"]>[0]): ReturnType<Standing["prepareParkedSay"]> {
    const run = () => this.#admittedPrepareParkedSay(say);
    return this.retirement ? this.retirement.admissions.use(say.scope.user, say.scope.chat, this.#participants(say), run) : run();
  }

  async #admittedPrepareParkedSay(say: Say & { callerConversation: ConversationId; requestId: string }): Promise<ParkedSayPlan> {
    const records = this.#d.records;
    if (say.signal.aborted || this.#closed) return { kind: "immediate", answer: { kind: "off", why: "stopped" } };
    if (!say.wake || records?.ensureConversation === undefined) return { kind: "immediate", answer: await this.say(say) };
    const scope = scopeOf(say.scope.user, say.scope.chat, say.scope.session, say.scope.turn);
    const chat = this.#chat(scope.user, scope.chat);
    const fromId = speakerId(say.from);
    if ("helper" in say.from) chat.helperConversations.set(fromId, say.callerConversation);
    const cause = this.#causeOf(chat, say);
    const turn = scope.turn ?? (await this.#d.head(chat.user, chat.chat)).turn ?? BEFORE_ANY;
    const at = this.#d.now();

    if (typeof say.to === "string") {
      const found = await this.#keyOf(chat, scope, say.to);
      if ("nobody" in found) return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
      const key = found.key;
      const kind = await this.#target(chat, key, scope);
      if (kind === undefined) return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
      if (kind === "stored" || kind === "helper") return { kind: "immediate", answer: await this.say(say) };
      const peer = { ...found, who: say.to, kind };
      const delivery: Words = { scope, turn, from: say.from, text: say.text, attached: say.attached, wake: say.wake, urgent: say.urgent, ...(cause ? { cause } : {}), ...(say.authorize ? { authorize: say.authorize } : {}) };
      const eligible = () => say.signal.aborted ? Promise.resolve(false) : this.#eligible(chat, peer, delivery);
      if (key === fromId || !await eligible()) return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
      // Check early `asked` / mid-piece `answered` against both in-memory waiters and durable parked `say`/`ask_author` tasks.
      const interrupted = await this.#interrupt(chat, say.writer, { target: key, from: fromId, ...(say.askWindow !== undefined ? { askWindow: say.askWindow } : {}), ...(say.onBehalfOf !== undefined ? { onBehalfOf: say.onBehalfOf } : {}), words: say.text, wait: true });
      if (!interrupted) return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
      let heard = false;
      const speakers = say.onBehalfOf !== undefined ? [fromId, say.onBehalfOf] : [fromId];
      for (const waiter of chat.waiters) {
        if (waiter.done || waiter.from !== key) continue;
        if (say.askWindow !== undefined) {
          if (waiter.window !== undefined && waiter.window !== say.askWindow) continue;
          if (waiter.window === undefined && !speakers.includes(waiter.target)) continue;
          if (waiter.window === say.askWindow && !speakers.some((s) => waiter.members.has(s))) continue;
        } else {
          if (waiter.window !== undefined || !speakers.includes(waiter.target)) continue;
        }
        heard = true;
        this.#finish(waiter, { kind: "asked", by: fromId, words: say.text, ...(say.askWindow !== undefined ? { window: say.askWindow } : {}) });
      }
      if (interrupted.includes(key)) {
        heard = true;
        await this.#resumeInterrupted(chat, key, scope, turn);
      }
      if (heard) {
        // Target already received the words via early `asked` or mid-piece answer; record on active stretch if running, and park waiting on reply `say` or stretch end.
        const targetSession = chat.sessions.get(key);
        const working = targetSession?.stretch;
        if (targetSession !== undefined && working !== undefined && working.ref !== undefined) {
          const itemId = say.writer?.id(key) ?? this.#d.ids();
          const item: InboxItem = { id: itemId, to: key, from: say.from, text: say.text, attached: say.attached, turn, wake: say.wake, urgent: say.urgent, ...(say.askWindow !== undefined ? { window: say.askWindow } : {}), ...(say.purpose !== undefined ? { purpose: say.purpose } : {}), ...(say.leave !== undefined ? { leave: say.leave } : {}), ...(cause !== undefined ? { cause: cause.run.ids } : {}), at };
          const record = await targetSession.record;
          await record.take([item.id], working.id);
          working.waitedItems.add(item.id);
          this.#took(chat, targetSession, working, item);
          working.run?.trace?.event(working.ref, undefined, heardEvent(heardOf(item), item.wake, "listen"));
          this.#pulse();
        }
        return { kind: "park", callerKey: fromId, turn, session: say.scope.session, ...(say.writer ? { writer: say.writer } : {}), targets: [], directTargets: [key], waitingOn: [key] };
      }
      if (kind === "lead") {
        const lead = chat.leads.get(key);
        if (lead?.conversation === undefined || records.admitOn === undefined) return { kind: "immediate", answer: await this.say(say) };
        const hearsAtWork = await this.#hearsAtWork(scope, key);
        const steer = say.urgent || hearsAtWork;
        if (!await eligible() || chat.leads.get(key) !== lead) return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
        const itemId = say.writer?.id(key) ?? this.#d.ids();
        const leadData: SaidData = {
          id: itemId,
          to: key,
          from: say.from,
          text: say.text,
          attached: say.attached,
          turn,
          wake: say.wake,
          urgent: say.urgent,
          ...(steer ? { waits: true } : {}),
          ...(say.askWindow !== undefined ? { window: say.askWindow } : {}),
          ...(say.purpose !== undefined ? { purpose: say.purpose } : {}),
          ...(say.leave !== undefined ? { leave: say.leave } : {}),
          ...(cause !== undefined ? { cause: cause.run.ids } : {}),
          session: say.scope.session,
          at,
        };
        const options: GiveOptions = {
          requestId: `${say.requestId}:${key}`, ...(steer ? { passive: false, whenBusy: "steer" } : { passive: true }),
        };
        const result = say.writer ? await say.writer.admit(lead.conversation, leadData, options)
          : await records.admitOn(chat.user, chat.chat, lead.conversation, leadData, options);
        if (!result || result.status === "unanswered") return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
        if (steer) lead.cause?.run.trace?.event(lead.ref, undefined, heardEvent(heardOfSaid(leadData), leadData.wake, "request"));
        this.#pulse();
        this.#notifyHeard(chat);
        if (!steer || result.status === "done" || chat.leads.get(key) !== lead) {
          return { kind: "immediate", answer: { kind: "given", item: itemId, became: steer ? "at-work" : "inbox" } };
        }
        return { kind: "park", callerKey: fromId, turn, session: say.scope.session, targets: [], directTargets: [key], waitingOn: [key] };
      }
      const session = this.#session(chat, key);
      const record = await session.record;
      await records.waitForReadyReporters?.(chat.user, chat.chat, key);
      const conv = await records.ensureConversation(chat.user, chat.chat, key);
      const restartRun = session.stretch === undefined ? await messageRestart(record, say) : undefined;
      const hearsAtWork = await this.#hearsAtWork(scope, key);
      if (!await eligible()) {
        this.#rest(chat, session);
        return { kind: "immediate", answer: { kind: "off", why: "no-session" } };
      }
      const itemId = say.writer?.id(key) ?? this.#d.ids();
      const data: SaidData = {
        id: itemId,
        to: key,
        from: say.from,
        text: say.text,
        attached: say.attached,
        turn,
        wake: say.wake,
        urgent: say.urgent,
        waits: true,
        ...(say.askWindow !== undefined ? { window: say.askWindow } : {}),
        ...(say.weighty === true ? { weighty: true as const } : {}),
        ...(say.purpose !== undefined ? { purpose: say.purpose } : {}),
        ...(say.leave !== undefined ? { leave: say.leave } : {}),
        ...(cause !== undefined ? { cause: cause.run.ids } : {}),
        session: say.scope.session,
        at,
      };
      if (say.wake) {
        this.#wake(chat, session, itemId, { from: fromId, owner: "owner" in say.from, turn, session: say.scope.session, ...(say.purpose !== undefined ? { purpose: say.purpose } : {}), ...(cause !== undefined ? { cause } : {}) });
        if (cause !== undefined) {
          cause.pending.add(itemId);
          this.#itemCause.set(itemId, cause);
        }
      }
      const whenBusy: "steer" | "followUp" = say.urgent || hearsAtWork ? "steer" : "followUp";
      const target: ParkedSayTarget = {
        who: peer.who,
        ...(peer.membershipRev ? { membershipRev: peer.membershipRev } : {}),
        eligible,
        drop: () => this.#dropWake(chat, session, itemId),
        key,
        conversation: conv,
        signalKey: "t:0",
        requestId: `${say.requestId}:${key}`,
        data,
        ...(restartRun !== undefined && say.wake ? { passive: false, whenBusy: "steer" as const, restartRun } : say.wake ? { whenBusy } : { passive: true }),
      };
      const wordsForResume: Words = { scope, from: say.from, text: say.text, attached: say.attached, wake: say.wake, urgent: say.urgent, turn, ...(say.purpose !== undefined ? { purpose: say.purpose } : {}), ...(say.leave !== undefined ? { leave: say.leave } : {}), ...(cause !== undefined ? { cause } : {}) };
      const afterAdmit = restartRun !== undefined && say.wake ? () => this.#resumeGeneration(chat, session, restartRun, wordsForResume, inboxItemOf(data)) : undefined;
      return { kind: "park", callerKey: fromId, turn, session: say.scope.session, targets: [target], directTargets: [], waitingOn: [key], ...(say.writer ? { writer: say.writer } : {}), ...(afterAdmit !== undefined ? { afterAdmit } : {}) };
    }

    // Window wait (`say` or `ask_author` into a shared window).
    const { window: winName, hear } = say.to;
    const line: WindowLine = { id: this.#d.ids(), from: say.from, text: say.text, turn, urgent: say.urgent, at, delivered: new Set(), heardBy: new Set([fromId]) };
    let lines = chat.windows.get(winName);
    if (lines === undefined) chat.windows.set(winName, (lines = []));
    const { members, nobody } = await this.#recipients(chat, scope, fromId, hear);
    // A selected recipient must pass delivery checks, even if a listen races admission.
    if (say.authorize || say.writer) for (const key of members.keys()) line.heardBy.add(key);
    lines.push(line);
    if (members.size === 0) {
      this.#pulse();
      if (nobody.length > 0) return { kind: "immediate", answer: { kind: "off", why: "no-session", nobody } };
      return { kind: "immediate", answer: { kind: "window", window: winName, answers: [] } };
    }
    const targets: ParkedSayTarget[] = [];
    const directTargets: SessionKey[] = [];
    const resumes = new Map<string, () => void>();
    const baseWords: Words = { scope, signal: say.signal, from: say.from, text: say.text, attached: say.attached, ...(say.authorize ? { authorize: say.authorize } : {}), ...(say.writer ? { writer: say.writer } : {}), wake: say.wake, urgent: say.urgent, turn, window: winName, ...(say.onBehalfOf ? { onBehalfOf: say.onBehalfOf } : {}), ...(say.weighty === true ? { weighty: true as const } : {}), ...(say.purpose !== undefined ? { purpose: say.purpose } : {}), ...(say.leave !== undefined ? { leave: say.leave } : {}), ...(cause !== undefined ? { cause } : {}) };
    try {
      for (const [key, peer] of members) {
        const memberAttached = this.#attachments(peer, say);
        const words = { ...baseWords, attached: memberAttached };
        const eligible = () => say.signal.aborted ? Promise.resolve(false) : this.#eligible(chat, peer, words);
        if (!await eligible()) {
          nobody.push({ who: peer.who });
          continue;
        }
        const reversed = await this.#reverse(chat, peer, words);
        if (reversed === undefined) {
          line.heardBy.add(key);
          nobody.push({ who: peer.who });
          continue;
        }
        if (reversed) {
          line.delivered.add(key);
          continue;
        }
        if (peer.kind !== "session") {
          const got = await this.#deliver(chat, key, { ...words, recipient: peer, requestId: `${say.requestId}:${key}` });
          if (got) line.delivered.add(key);
          else nobody.push({ who: peer.who });
          continue;
        }
        const session = this.#session(chat, key);
        const record = await session.record;
        await records.waitForReadyReporters?.(chat.user, chat.chat, key);
        const conv = await records.ensureConversation(chat.user, chat.chat, key);
        const restartRun = session.stretch === undefined ? await messageRestart(record, say) : undefined;
        const hearsAtWork = await this.#hearsAtWork(scope, key);
        const itemId = say.writer?.id(key) ?? this.#d.ids();
        const data: SaidData = {
          id: itemId,
          to: key,
          from: say.from,
          text: say.text,
          attached: memberAttached,
          turn,
          wake: true,
          urgent: say.urgent,
          waits: true,
          window: winName,
          ...(say.weighty === true ? { weighty: true as const } : {}),
          ...(say.purpose !== undefined ? { purpose: say.purpose } : {}),
          ...(say.leave !== undefined ? { leave: say.leave } : {}),
          ...(cause !== undefined ? { cause: cause.run.ids } : {}),
          session: say.scope.session,
          at,
        };
        if (!await eligible()) {
          this.#rest(chat, session);
          nobody.push({ who: peer.who });
          continue;
        }
        this.#wake(chat, session, itemId, { from: fromId, owner: "owner" in say.from, turn, session: say.scope.session, ...(say.purpose !== undefined ? { purpose: say.purpose } : {}), ...(cause !== undefined ? { cause } : {}) });
        if (cause !== undefined) {
          cause.pending.add(itemId);
          this.#itemCause.set(itemId, cause);
        }
        const signalKey = `t:${targets.length}`;
        const whenBusy: "steer" | "followUp" = say.urgent || hearsAtWork ? "steer" : "followUp";
        targets.push({
          who: peer.who,
          ...(peer.membershipRev ? { membershipRev: peer.membershipRev } : {}),
          eligible,
          drop: () => {
            resumes.delete(key);
            line.delivered.delete(key);
            this.#dropWake(chat, session, itemId);
          },
          key,
          conversation: conv,
          signalKey,
          requestId: `${say.requestId}:${key}`,
          data,
          ...(restartRun !== undefined ? { passive: false, whenBusy: "steer" as const, restartRun } : { whenBusy }),
        });
        line.delivered.add(key);
        if (restartRun !== undefined) resumes.set(key, () => this.#resumeGeneration(chat, session, restartRun, baseWords, inboxItemOf(data)));
      }
    } catch (error) {
      for (const target of targets) target.drop();
      throw error;
    }
    this.#pulse();
    const unfound = nobody.length > 0 ? { nobody } : {};
    if (line.delivered.size === 0 && nobody.length) return { kind: "immediate", answer: { kind: "off", why: "no-session", nobody } };
    if (targets.length === 0 && directTargets.length === 0) return { kind: "immediate", answer: { kind: "window", window: winName, answers: [], ...unfound } };
    const waitingOn = [...targets.map((t) => t.key), ...directTargets];
    return {
      kind: "park",
      callerKey: fromId,
      turn,
      session: say.scope.session,
      window: winName,
      ...(say.writer ? { writer: say.writer } : {}),
      targets,
      directTargets,
      waitingOn,
      ...unfound,
      ...(resumes.size > 0 ? { afterAdmit: () => { for (const fn of resumes.values()) fn(); } } : {}),
    };
  }

  #dropWake(chat: ChatState, session: Session, itemId: string): void {
    this.#unwake(session, itemId);
    this.#rest(chat, session);
    this.#pulse();
  }

  /** Takes up a surviving `#fromRestart` run on `key` after its parked `say`/`ask_author` tool call received an early `asked` signal. */
  async #resumeInterrupted(chat: ChatState, key: SessionKey, scope: Scope, turn: string): Promise<void> {
    if (this.#d.records === undefined) return;
    const kind = await this.#target(chat, key, scope);
    if (kind !== "session") return;
    const session = this.#session(chat, key);
    if (session.stretch !== undefined) return;
    const record = await session.record;
    const restartRun = await messageRestart(record);
    if (restartRun === undefined) return;
    const placeholder: InboxItem = { id: this.#d.ids(), to: key, from: { owner: true }, text: "", attached: [], turn, wake: true, urgent: false, at: this.#d.now() };
    const dummyWords: Words = { scope, from: { owner: true }, text: "", attached: [], wake: true, urgent: false, turn };
    this.#resumeGeneration(chat, session, restartRun, dummyWords, placeholder);
  }

  /** A wait taken back before it was waited on: it ends, and is gone from the chat's waits. */
  #unwait(chat: ChatState, waiter: Waiter | undefined): void {
    if (waiter === undefined) return;
    waiter.done = true;
    chat.waiters.delete(waiter);
  }

  /**
   * Words into a window: a line of it for those who listen to it, and to each session of `hear` but the
   * speaker. Register the whole set before dispatch so a quick answer cannot end
   * the wait before the last member is on it. A name that finds nobody is given nothing, and comes back with the names nearest it.
   */
  async #intoWindow(chat: ChatState, window: string, hear: readonly SessionKey[], words: Words, wait: boolean): Promise<{ id: string; became: "at-work" | "inbox" | "woken"; reached: number; nobody: { who: SessionKey; near?: string[] }[] }> {
    const fromId = speakerId(words.from);
    const line: WindowLine = { id: this.#d.ids(), from: words.from, text: words.text, turn: words.turn, urgent: words.urgent, at: this.#d.now(), delivered: new Set(), heardBy: new Set([fromId]) };
    let lines = chat.windows.get(window);
    if (lines === undefined) chat.windows.set(window, (lines = []));
    const { members, nobody } = await this.#recipients(chat, words.scope, fromId, hear);
    // A selected recipient must pass delivery checks, even if a listen races admission.
    if (words.authorize || words.writer) for (const key of members.keys()) line.heardBy.add(key);
    lines.push(line);
    const waiter = words.waiter;
    if (waiter) for (const [key, peer] of members) if (peer.kind === "session") waiter.members.set(key, undefined);
    let became: "at-work" | "inbox" | "woken" = "inbox";
    for (const [key, peer] of members) {
      const memberReqId = words.requestId !== undefined ? `${words.requestId}:${key}` : undefined;
      const delivery = { ...words, recipient: peer, attached: this.#attachments(peer, words), window, ...(memberReqId ? { requestId: memberReqId } : {}) };
      if (wait && words.wake && !await this.#eligible(chat, peer, delivery)) {
        nobody.push({ who: peer.who });
        waiter?.members.delete(key);
        continue;
      }
      const reversed = wait && words.wake && await this.#reverse(chat, peer, delivery);
      if (reversed === undefined) {
        line.heardBy.add(key);
        nobody.push({ who: peer.who });
        waiter?.members.delete(key);
        continue;
      }
      if (reversed) {
        line.delivered.add(key);
        waiter?.members.delete(key);
        continue;
      }
      const got = await this.#deliver(chat, key, delivery);
      if (got === undefined) {
        nobody.push({ who: peer.who });
        waiter?.members.delete(key);
        continue;
      }
      line.delivered.add(key);
      if (got.became === "woken" || (became === "inbox" && got.became === "at-work")) became = got.became;
    }
    if (waiter !== undefined && !waiter.done && [...waiter.members.values()].every((one) => one !== undefined)) this.#finish(waiter, { kind: "window", window, answers: [...waiter.members.values()].map((one) => one!) });
    this.#pulse();
    if (!members.size || line.delivered.size) this.#notifyHeard(chat);
    return { id: line.id, became, reached: line.delivered.size, nobody };
  }

  /** A filter computed for one reader must never be reused for a different one. */
  #attachments(peer: Recipient, words: Pick<Say, "attached" | "attachedBy">) {
    if (!peer.plays) return words.attached;
    return words.attachedBy?.get(peer.key) ?? (words.attachedBy || peer.key !== peer.who ? [] : words.attached);
  }

  /** A say that waits, registered before its words go anywhere, so no stretch can end before it is known. */
  #waiter(chat: ChatState, from: string, target: string, window: string | undefined): Waiter {
    const { promise, resolve } = Promise.withResolvers<SayAnswer>();
    const waiter: Waiter = { from, target, ...(window !== undefined ? { window } : {}), items: new Set(), members: new Map(), done: false, resolve, answer: promise };
    chat.waiters.add(waiter);
    return waiter;
  }

  #finish(waiter: Waiter, answer: SayAnswer): void {
    if (waiter.done) return;
    waiter.done = true;
    waiter.resolve(answer);
    this.#pulse();
  }

  /** Waits for a say's answer; a session at work waiting is `waiting`, and gives back its place in the chat's line while it waits. */
  async #waitOn(chat: ChatState, from: Speaker, waiter: Waiter, signal: AbortSignal): Promise<SayAnswer> {
    const session = "key" in from ? chat.sessions.get(from.key) : undefined;
    const targets = waiter.window === undefined ? [waiter.target] : [...waiter.members.keys()];
    const working = session?.stretch;
    let back: (() => Promise<void>) | undefined;
    if (session !== undefined && working !== undefined) {
      session.waits += 1;
      for (const target of targets) session.waitingOn.set(target, (session.waitingOn.get(target) ?? 0) + 1);
      back = working.place?.away();
      this.#pulse();
    }
    const stop = Promise.withResolvers<SayAnswer>();
    const onAbort = (): void => stop.resolve({ kind: "off", why: "stopped" });
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([waiter.answer, stop.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
      waiter.done = true;
      chat.waiters.delete(waiter);
      if (session !== undefined && working !== undefined) {
        session.waits -= 1;
        for (const target of targets) {
          const left = (session.waitingOn.get(target) ?? 1) - 1;
          if (left > 0) session.waitingOn.set(target, left);
          else session.waitingOn.delete(target);
        }
        await back?.();
      }
      // A session no longer waited on, and at rest, is let go.
      for (const target of targets) {
        const waited = chat.sessions.get(target);
        if (waited !== undefined) this.#rest(chat, waited);
      }
      this.#pulse();
    }
  }

  /** Signals sleeping parked `listen` tool tasks on `chat`'s seat whenever new words arrive or a session finishes work. */
  #notifyHeard(chat: ChatState, options?: { waitForTask?: TaskId; excludeTaskId?: TaskId; onlyOpenBusy?: boolean }): void {
    if (this.#closed || this.#d.records?.notifyHeard === undefined) return;
    this.#hold(chat.user, this.#d.records.notifyHeard(chat.user, chat.chat, options).catch(() => undefined));
  }

  /** Registers a Pi Durable parked `listen` tool task on `who`'s standing session and notifies sleeping peers once parked. */
  enterParkedListen(scope: Scope, who: Speaker, taskId: number, options?: { notify?: boolean }): void {
    const chat = this.#chat(scope.user, scope.chat);
    if (chat.parkedListens.has(taskId)) return;
    if ("key" in who) this.retirement?.admissions.check(scope.user, scope.chat, who.key);
    chat.parkedListens.add(taskId);
    if ("key" in who) {
      const session = chat.sessions.get(who.key);
      if (session !== undefined) session.parkedListens.add(taskId);
    }
    this.#pulse();
    if (options?.notify !== false) {
      NO_RUN(() => this.#notifyHeard(chat, { waitForTask: taskId as TaskId, excludeTaskId: taskId as TaskId, onlyOpenBusy: true }));
    }
  }

  /** Clears a Pi Durable parked `listen` tool task from `who`'s standing session when resumed, cancelled, or finished. */
  leaveParkedListen(scope: Scope, who: Speaker, taskId: number): void {
    const chat = this.#chats.get(chatKey(scope.user, scope.chat));
    if (chat === undefined) return;
    let removed = chat.parkedListens.delete(taskId);
    if ("key" in who) {
      if (chat.sessions.get(who.key)?.parkedListens.delete(taskId) === true) removed = true;
    }
    if (removed) this.#pulse();
  }

  /** Parked calls can retain an old personal key. Never widen an explicit
   * filter to all speakers if the cast can no longer resolve it. */
  async #listenKeys(chat: ChatState, scope: Scope, keys: readonly SessionKey[] | undefined): Promise<SessionKey[]> {
    const result = new Set<SessionKey>();
    for (const key of keys ?? []) {
      if (!key.includes(":") && !key.startsWith("@")) {
        if (key !== "player") result.add(key);
        continue;
      }
      const found = await this.#keyOf(chat, scope, key.startsWith("@") ? key.slice(1) : key);
      if ("key" in found) result.add(found.key);
    }
    return [...result];
  }

  /** Non-blocking poll for parked `listen`: returns `{ ready: true, heard }` when ready to answer, or `{ ready: false }` when caller should park on `HEARD_SIGNAL`. */
  async pollListen(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; onlyUnheard?: boolean; helpersPending?: boolean; ignoreBusy?: SessionKey; windows?: string[]; conversation?: ConversationId }): Promise<{ ready: true; heard: Heard[]; steered?: true } | { ready: false }> {
    const run = () => this.#admittedPollListen(listen);
    return this.retirement ? this.retirement.admissions.use(listen.scope.user, listen.scope.chat, [speakerId(listen.who), ...listen.from ?? [], ...listen.until ?? []], run) : run();
  }

  async #admittedPollListen(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; onlyUnheard?: boolean; helpersPending?: boolean; ignoreBusy?: SessionKey; windows?: string[]; conversation?: ConversationId }): Promise<{ ready: true; heard: Heard[]; steered?: true } | { ready: false }> {
    const chat = this.#chat(listen.scope.user, listen.scope.chat);
    const whoId = speakerId(listen.who);
    if ("helper" in listen.who) {
      if (!chat.helperConversations.has(whoId) || listen.conversation !== undefined) chat.helperConversations.set(whoId, listen.conversation);
    }
    const session = "key" in listen.who ? chat.sessions.get(listen.who.key) : undefined;
    const working = session?.stretch;
    const cause = listen.cause !== undefined ? this.#causes.get(listen.cause.ids.run) : (working?.cause ?? chat.leads.get(whoId)?.cause);
    const changed = this.#changed;
    const from = await this.#listenKeys(chat, listen.scope, listen.from);
    if (listen.from?.length && !from.length) return { ready: true, heard: [] };
    const { items: found, steered } = await this.#unheard(chat, listen.who, whoId, from, listen.windows ?? [], listen.conversation);
    // If a waiting `say(wait: true)` / `ask_author` or urgent owner steer is already queued to steer into `whoId`'s next request,
    // never park in `listen` (and never withdraw that submission — Pi will lay it immediately at the next request).
    if (steered) return { ready: true, heard: await this.#hear(chat, listen.who, whoId, found, cause, listen.conversation), steered: true };
    if (listen.helpersPending === true) return { ready: false };
    if (listen.onlyUnheard === true) {
      return { ready: true, heard: await this.#hear(chat, listen.who, whoId, found, cause, listen.conversation) };
    }
    if (listen.until !== undefined && listen.until.length > 0) {
      let allIdle = true;
      for (const key of await this.#listenKeys(chat, listen.scope, listen.until)) {
        if (key === whoId || key === listen.ignoreBusy) continue;
        if (!this.#idle(chat, key)) {
          allIdle = false;
          break;
        }
        if (this.#d.records?.isSessionLive !== undefined && (await this.#d.records.isSessionLive(chat.user, chat.chat, key))) {
          allIdle = false;
          break;
        }
      }
      if (allIdle) return { ready: true, heard: await this.#hear(chat, listen.who, whoId, found, cause, listen.conversation) };
      return { ready: false };
    }
    if (found.length > 0) return { ready: true, heard: await this.#hear(chat, listen.who, whoId, found, cause, listen.conversation) };
    const parked = await this.#d.records?.parkedStates?.(chat.user, chat.chat);
    if (this.#busyFor(chat, whoId, cause, parked, listen.ignoreBusy)) return { ready: false };
    // The final reply can land between the inbox read and the producer check.
    if (changed === this.#changed) return { ready: true, heard: [] };
    const last = await this.#unheard(chat, listen.who, whoId, from, listen.windows ?? [], listen.conversation);
    return { ready: true, heard: await this.#hear(chat, listen.who, whoId, last.items, cause, listen.conversation), ...(last.steered ? { steered: true } : {}) };
  }

  async listen(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; onlyUnheard?: boolean; ignoreBusy?: SessionKey; windows?: string[]; signal: AbortSignal; conversation?: ConversationId }): Promise<Heard[]> {
    const run = () => this.#admittedListen(listen);
    return this.retirement ? this.retirement.admissions.use(listen.scope.user, listen.scope.chat, [speakerId(listen.who), ...listen.from ?? [], ...listen.until ?? []], run) : run();
  }

  async #admittedListen(listen: { scope: Scope; who: Speaker; cause?: CauseHandle; from?: SessionKey[]; until?: SessionKey[]; onlyUnheard?: boolean; ignoreBusy?: SessionKey; windows?: string[]; signal: AbortSignal; conversation?: ConversationId }): Promise<Heard[]> {
    const chat = this.#chat(listen.scope.user, listen.scope.chat);
    const whoId = speakerId(listen.who);
    if ("helper" in listen.who) {
      if (!chat.helperConversations.has(whoId) || listen.conversation !== undefined) chat.helperConversations.set(whoId, listen.conversation);
    }
    const session = "key" in listen.who ? chat.sessions.get(listen.who.key) : undefined;
    const working = session?.stretch;
    const cause = listen.cause !== undefined ? this.#causes.get(listen.cause.ids.run) : (working?.cause ?? chat.leads.get(whoId)?.cause);
    let back: (() => Promise<void>) | undefined;
    if (session !== undefined && working !== undefined) {
      session.listening += 1;
      back = working.place?.away();
      this.#pulse();
    }
    try {
      for (;;) {
        if (listen.signal.aborted || this.#closed) return [];
        const changed = this.#changed.promise;
        const from = await this.#listenKeys(chat, listen.scope, listen.from);
        if (listen.from?.length && !from.length) return [];
        const { items: found } = await this.#unheard(chat, listen.who, whoId, from, listen.windows ?? [], listen.conversation);
        if (listen.onlyUnheard === true) {
          return await this.#hear(chat, listen.who, whoId, found, cause);
        } else if (listen.until !== undefined && listen.until.length > 0) {
          const until = await this.#listenKeys(chat, listen.scope, listen.until);
          if (until.every((key) => key === whoId || key === listen.ignoreBusy || this.#idle(chat, key))) return await this.#hear(chat, listen.who, whoId, found, cause);
        } else if (found.length > 0) {
          return await this.#hear(chat, listen.who, whoId, found, cause);
        } else if (!this.#busyFor(chat, whoId, cause, undefined, listen.ignoreBusy)) {
          if (changed !== this.#changed.promise) continue;
          return [];
        }
        await this.#until(changed, listen.signal);
      }
    } finally {
      if (session !== undefined && working !== undefined) {
        session.listening -= 1;
        await back?.();
        this.#pulse();
      }
    }
  }

  /** What was said to `who` that it has not heard: queued `rph.said` submissions in its conversation's `pi.inbox`, and the lines of the windows given said by others, from those `from` names. */
  async #unheard(
    chat: ChatState,
    who: Speaker,
    whoId: string,
    from: readonly string[] | undefined,
    windows: readonly string[],
    conversation?: ConversationId,
  ): Promise<{ items: { heard: Heard; item?: InboxItem; submissionId?: SubmissionId; target?: "session" | "chat"; mail?: Mail; line?: WindowLine }[]; steered: boolean }> {
    const out: { heard: Heard; item?: InboxItem; submissionId?: SubmissionId; target?: "session" | "chat"; mail?: Mail; line?: WindowLine }[] = [];
    let steered = false;
    const named = (speaker: Speaker): boolean => from === undefined || from.length === 0 || from.includes(speakerId(speaker));
    const session = "key" in who ? chat.sessions.get(who.key) : undefined;
    const working = session?.stretch;
    if (session !== undefined && working !== undefined) {
      const record = await session.record;
      if (record.queuedSaid !== undefined) {
        const queued = await record.queuedSaid();
        const turns = [...new Set(queued.map((one) => one.data.turn))];
        const places = turns.length > 0 ? await this.#lineOf(chat, working.session, working.turn)(turns) : [];
        const on = new Set(turns.filter((_, at) => places[at] !== null && places[at] !== undefined));
        for (const one of queued) {
          if (isUrgentOwnerSaid(one.data)) {
            steered = true;
            continue;
          }
          if (!on.has(one.data.turn)) continue;
          if (one.data.waits === true) {
            steered = true;
            continue;
          }
          if (!named(one.data.from)) continue;
          const item = inboxItemOf(one.data);
          out.push({ heard: heardOf(item), item, submissionId: one.submissionId, target: "session" });
        }
      } else {
        for (const item of await record.waiting(this.#lineOf(chat, working.session, working.turn))) {
          if (named(item.from)) out.push({ heard: heardOf(item), item });
        }
      }
    }
    const lead = chat.leads.get(whoId);
    const piConv = lead?.conversation ?? conversation ?? chat.helperConversations.get(whoId);
    if (session === undefined && this.#d.records?.queuedOn !== undefined) {
      const seenSubs = new Set<SubmissionId>();
      const sources: (ConversationId | string)[] = [];
      if (piConv !== undefined) sources.push(piConv);
      sources.push(`lead:${whoId}`);
      for (const src of sources) {
        const queued = await this.#d.records.queuedOn(chat.user, chat.chat, src);
        for (const one of queued) {
          if (seenSubs.has(one.submissionId)) continue;
          seenSubs.add(one.submissionId);
          if (isUrgentOwnerSaid(one.data) || one.data.waits === true) {
            steered = true;
            continue;
          }
          if (!named(one.data.from)) continue;
          out.push({ heard: heardOfSaid(one.data), item: inboxItemOf(one.data), submissionId: one.submissionId, target: "chat" });
        }
      }
    } else if (session === undefined) {
      const mail = this.#fakeMail.get(mailKey(chat, whoId));
      for (const one of mail ?? []) if (named(one.heard.from)) out.push({ heard: one.heard, mail: one });
    }
    for (const window of windows) {
      for (const line of chat.windows.get(window) ?? []) {
        if (line.delivered.has(whoId) || line.heardBy.has(whoId) || !named(line.from)) continue;
        out.push({ heard: { item: line.id, from: line.from, text: line.text, turn: line.turn, window, urgent: line.urgent, at: line.at }, line });
      }
    }
    return { items: out, steered };
  }

  /** Takes what `listen` found: withdrawn from `pi.inbox` / marked heard where kept, and traced on the hearer's record. */
  async #hear(
    chat: ChatState,
    who: Speaker,
    whoId: string,
    found: readonly { heard: Heard; item?: InboxItem; submissionId?: SubmissionId; target?: "session" | "chat"; mail?: Mail; line?: WindowLine }[],
    cause: CauseState | undefined,
    conversation?: ConversationId,
  ): Promise<Heard[]> {
    const session = "key" in who ? chat.sessions.get(who.key) : undefined;
    const working = session?.stretch;
    const sessionItems = found.flatMap((one) => (one.item !== undefined && one.target !== "chat" ? [one.item] : []));
    const sessionSubs = found.flatMap((one) => (one.submissionId !== undefined && one.target === "session" ? [one.submissionId] : []));
    if (session !== undefined && working !== undefined && sessionItems.length > 0) {
      const record = await session.record;
      if (sessionSubs.length > 0) await record.withdrawSaid?.(sessionSubs);
      await record.take(
        sessionItems.map((item) => item.id),
        working.id,
      );
      for (const item of sessionItems) this.#took(chat, session, working, item);
    }
    const chatSubs = found.flatMap((one) => (one.submissionId !== undefined && one.target === "chat" ? [one.submissionId] : []));
    if (chatSubs.length > 0) await this.#d.records?.withdrawOn?.(chat.user, chat.chat, chatSubs);
    // Omit any placed `rph.said` entries in `conversation` already consumed by `listen` so the request hook never lays them twice.
    if (conversation !== undefined && found.length > 0 && this.#d.records?.omitHeardSaid !== undefined) {
      await this.#d.records.omitHeardSaid(chat.user, chat.chat, conversation, found.map((one) => one.heard.item));
    }
    const mail = this.#fakeMail.get(mailKey(chat, whoId));
    for (const one of found) {
      if (one.mail !== undefined && mail !== undefined) {
        const at = mail.indexOf(one.mail);
        if (at >= 0) mail.splice(at, 1);
      }
      one.line?.heardBy.add(whoId);
    }
    const lead = chat.leads.get(whoId);
    const on = working !== undefined && working.ref !== undefined ? { trace: working.run?.trace, ref: working.ref } : lead !== undefined ? (lead.cause !== undefined ? { trace: lead.cause.run.trace, ref: lead.ref } : undefined) : "helper" in who && cause !== undefined ? { trace: cause.run.trace, ref: who.helper } : undefined;
    for (const { heard, item } of found) on?.trace?.event(on.ref, undefined, heardEvent(heard, item?.wake ?? true, "listen"));
    this.#pulse();
    return found.map((one) => one.heard);
  }

  /** Whether a session is idle: no stretch of it at work, none being begun, no waking words of it waiting in this process. */
  #idle(chat: ChatState, key: SessionKey): boolean {
    const session = chat.sessions.get(key);
    return session === undefined || (session.stretch === undefined && session.activeGenerations === 0 && !session.drivingFake && session.waking.size === 0 && session.answering === 0);
  }

  /**
   * Whether a stretch the listener's own words woke is at work: directly, or through the stretches
   * those woke; for a lead or a job's first agent, any stretch of its cause. A stretch that is
   * listening, or waiting in a say on one that is, is not at work.
   */
  #busyFor(
    chat: ChatState,
    whoId: string,
    cause: CauseState | undefined,
    parked?: { listening: ReadonlySet<SessionKey>; waitingOn: ReadonlyMap<SessionKey, ReadonlySet<SessionKey>> },
    ignoreBusy?: SessionKey,
  ): boolean {
    const found = new Set([whoId]);
    const marked = new Set<Session>();
    for (let grew = true; grew; ) {
      grew = false;
      for (const session of chat.sessions.values()) {
        if (session.replyingTo.has(whoId) && session.key !== ignoreBusy) return true;
        if (marked.has(session) || session.key === whoId) continue;
        const woken = [...(session.stretch?.wokenBy ?? []), ...[...session.waking.values()].map((one) => one.from)];
        const ofCause = cause !== undefined && (session.stretch?.causes.has(cause) === true || [...session.waking.values()].some((one) => one.cause === cause));
        if ((session.stretch === undefined && session.activeGenerations === 0 && !session.drivingFake) || !(ofCause || woken.some((id) => found.has(id)))) continue;
        marked.add(session);
        found.add(session.key);
        grew = true;
      }
    }
    return [...marked].some((session) => !this.#resting(chat, session, new Set(), parked, whoId, ignoreBusy));
  }

  /** Whether a session at work is not at work for `listen`: it listens, or waits in a say on sessions that all are not. */
  #resting(
    chat: ChatState,
    session: Session,
    seen: Set<Session>,
    parked?: { listening: ReadonlySet<SessionKey>; waitingOn: ReadonlyMap<SessionKey, ReadonlySet<SessionKey>> },
    listener?: string,
    ignoreBusy?: SessionKey,
  ): boolean {
    if (
      session.key === listener ||
      (ignoreBusy !== undefined && session.key === ignoreBusy) ||
      session.listening > 0 ||
      session.parkedListens.size > 0 ||
      parked?.listening.has(session.key) === true
    ) return true;
    const parkedOn = parked?.waitingOn.get(session.key);
    const hasWaits = session.waits > 0 || (parkedOn !== undefined && parkedOn.size > 0);
    if (!hasWaits) return false;
    if (seen.has(session)) return true;
    seen.add(session);
    const on = new Set<SessionKey>(session.waitingOn.keys());
    if (parkedOn !== undefined) for (const key of parkedOn) on.add(key);
    return (
      on.size > 0 &&
      [...on].every((key) => {
        if (key === listener || (ignoreBusy !== undefined && key === ignoreBusy)) return true;
        const other = chat.sessions.get(key);
        if (other !== undefined && other.stretch !== undefined) return this.#resting(chat, other, seen, parked, listener, ignoreBusy);
        if (parked?.listening.has(key) === true) return true;
        return false;
      })
    );
  }

  // ---------------------------------------------------------------- delivering words

  /** Who a key reaches: a lead at work, a helper that spoke, a standing session, a lead's definition between its runs; none. */
  async #target(chat: ChatState, key: SessionKey, scope: Scope): Promise<"lead" | "helper" | "session" | "stored" | undefined> {
    if (chat.leads.has(key)) return "lead";
    if (chat.helperConversations.has(key)) return "helper";
    const { definition, plays } = splitKey(key);
    const found = await this.#d.guidance(scope).definition(definition);
    if (found === undefined) return undefined;
    if (found.standing === true) return this.#d.records !== undefined ? "session" : undefined;
    return plays === undefined ? "stored" : undefined;
  }

  async #hearsAtWork(scope: Scope, key: SessionKey): Promise<boolean> {
    const { definition } = splitKey(key);
    const def = await this.#d.guidance(scope).definition(definition, { session: key, ways: ["session"] });
    return def?.hearsAtWork !== false;
  }

  turnLead(scope: Scope): SessionKey | undefined {
    const chat = this.#chats.get(chatKey(scope.user, scope.chat));
    if (chat === undefined) return undefined;
    if (scope.turn !== undefined) {
      const named = chat.turnLead.get(scope.turn);
      if (named !== undefined) return named;
      for (const lead of chat.leads.values()) if (lead.scope.turn === scope.turn) return lead.key;
    }
    return chat.lastLead ?? [...chat.leads.keys()].at(-1);
  }

  async answerParked(scope: Scope, match: Parameters<NonNullable<StandingApi["answerParked"]>>[1]): Promise<boolean> {
    const run = () => this.#admittedAnswerParked(scope, match);
    return this.retirement ? this.retirement.admissions.use(scope.user, scope.chat, [match.from, match.target, ...(match.onBehalfOf ? [match.onBehalfOf] : [])], run) : run();
  }

  async #admittedAnswerParked(scope: Scope, match: Parameters<NonNullable<StandingApi["answerParked"]>>[1]): Promise<boolean> {
    const chat = this.#chats.get(chatKey(scope.user, scope.chat));
    if (chat === undefined) return false;
    const { writer, rejected, ...edge } = match;
    const interrupted = await this.#interrupt(chat, writer, { ...edge, wait: false });
    if (!interrupted) {
      rejected?.();
      return false;
    }
    const speakers = match.onBehalfOf !== undefined ? [match.from, match.onBehalfOf] : [match.from];
    let hit = false;
    for (const waiter of chat.waiters) {
      if (waiter.done || waiter.window !== undefined || waiter.from !== match.target || !speakers.includes(waiter.target)) continue;
      hit = true;
      this.#finish(waiter, { kind: "answered", by: match.from, stretch: "", status: "done", words: match.words });
    }
    if (interrupted.includes(match.target)) {
      hit = true;
      await this.#resumeInterrupted(chat, match.target, scope, scope.turn ?? BEFORE_ANY);
    }
    return hit;
  }

  /**
   * Gives words to whoever `key` reaches, stored before anything else happens to them, and says what
   * became of them: heard at its next request (`at-work`), taken at its next stretch (`inbox`), a
   * stretch begun (`woken`). Undefined where `key` reaches nobody.
   */
  async #deliver(chat: ChatState, key: SessionKey, words: Words, untold?: TraceEvent[]): Promise<{ id: string; became: "at-work" | "inbox" | "woken" } | undefined> {
    const peer = words.recipient;
    if (peer && !await this.#eligible(chat, peer, words)) return undefined;
    const kind = peer?.kind ?? await this.#target(chat, key, words.scope);
    if (kind === undefined || (words.writer && !this.#d.records?.admitOn)) return undefined;
    if (!peer && words.answer && splitKey(key).plays !== undefined && this.#d.names?.played) {
      const current = await this.#keyOf(chat, words.scope, key);
      if ("nobody" in current || current.key !== key) return undefined;
    }
    // Non-waiting, unpurposed agent `say` to the turn's resting standing lead after the turn has already ended/released waits passively in its inbox for the player's next turn rather than waking a ghost turn.
    if (
      words.wake &&
      words.waiter === undefined &&
      words.purpose === undefined &&
      words.answer !== true &&
      !("owner" in words.from) &&
      chat.over.has(words.turn) &&
      !chat.leads.has(key) &&
      key === this.turnLead({ ...words.scope, turn: words.turn })
    ) {
      words = { ...words, wake: false, urgent: false };
    }
    const fromId = speakerId(words.from);
    // The one it goes to waits on its speaker: the words end that wait, and are heard there.
    let heard = words.heard === true;
    const speakers = words.onBehalfOf !== undefined ? [fromId, words.onBehalfOf] : [fromId];
    const speakerStretch = "key" in words.from ? chat.sessions.get(words.from.key)?.stretch : undefined;
    if (words.answer !== true && words.window === undefined) {
      const interrupted = await this.#interrupt(chat, words.writer, { target: key, from: fromId, ...(words.askWindow !== undefined ? { askWindow: words.askWindow } : {}), ...(words.onBehalfOf !== undefined ? { onBehalfOf: words.onBehalfOf } : {}), words: words.text, wait: words.waiter !== undefined });
      if (!interrupted) return;
      for (const waiter of chat.waiters) {
        if (waiter.done || waiter.from !== key) continue;
        if (words.askWindow !== undefined) {
          if (waiter.window !== undefined && waiter.window !== words.askWindow) continue;
          if (waiter.window === undefined && !speakers.includes(waiter.target)) continue;
          if (waiter.window === words.askWindow && !speakers.some((s) => waiter.members.has(s))) continue;
        } else {
          if (waiter.window !== undefined || !speakers.includes(waiter.target)) continue;
        }
        heard = true;
        if (words.waiter === undefined && words.askWindow === undefined) {
          this.#finish(waiter, { kind: "answered", by: fromId, stretch: speakerStretch?.id ?? "", status: "done", words: words.text });
          speakerStretch?.answeredMidPiece.add(key);
        } else {
          this.#finish(waiter, { kind: "asked", by: fromId, words: words.text, ...(words.askWindow !== undefined ? { window: words.askWindow } : {}) });
        }
      }
      if (interrupted.includes(key)) {
        heard = true;
        if (words.waiter === undefined && words.askWindow === undefined) speakerStretch?.answeredMidPiece.add(key);
        await this.#resumeInterrupted(chat, key, words.scope, words.turn);
      }
    }
    if (kind === "session") return await this.#toSession(chat, key, words, heard, untold);
    const at = this.#d.now();
    const id = words.writer?.id(key) ?? this.#d.ids();
    const saidData: SaidData = {
      id,
      to: key,
      from: words.from,
      text: words.text,
      attached: words.attached,
      turn: words.turn,
      wake: words.wake,
      urgent: words.urgent,
      ...(words.window !== undefined ? { window: words.window } : words.askWindow !== undefined ? { window: words.askWindow } : {}),
      ...(words.weighty === true ? { weighty: true as const } : {}),
      ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
      ...(words.leave !== undefined ? { leave: words.leave } : {}),
      ...(words.cause !== undefined ? { cause: words.cause.run.ids } : {}),
      ...(words.answer === true ? { answer: true } : {}),
      at,
    };
    const one: Mail = { heard: heardOfSaid(saidData), wake: words.wake };
    words.waiter?.items.add(id);
    const records = this.#d.records;
    if (kind === "stored") {
      if (records?.admitOn !== undefined) {
        const options = { passive: true, requestId: words.requestId ?? `said:${id}` };
        const result = words.writer ? await words.writer.admit(`lead:${key}`, saidData, options)
          : await records.admitOn(chat.user, chat.chat, `lead:${key}`, saidData, options);
        if (!result || result.status === "unanswered") return undefined;
      } else {
        await this.#update({ user: chat.user }, leadInbox(chat.chat, key), (current) => [...storedWords(current), { ...one.heard, wake: one.wake }] as unknown as JsonValue);
      }
      this.#told(chat, words.scope, untold);
      this.#notifyHeard(chat);
      return { id, became: "inbox" };
    }
    const lead = kind === "lead" ? chat.leads.get(key) : undefined;
    const conv = lead?.conversation ?? (kind === "helper" ? chat.helperConversations.get(key) : undefined);
    if (words.writer && !heard && conv === undefined) return undefined;
    const steerLead = lead !== undefined && (words.urgent || (words.waiter !== undefined && (await this.#hearsAtWork(words.scope, key))));
    let became: "at-work" | "inbox" = heard || steerLead ? "at-work" : "inbox";
    if (heard) {
      if (lead?.cause !== undefined) lead.cause.run.trace?.event(lead.ref, undefined, heardEvent(one.heard, one.wake, "listen"));
    } else if (records?.admitOn !== undefined && conv !== undefined) {
      if (lead && chat.leads.get(key) !== lead) return undefined;
      if (kind === "helper" && chat.helperConversations.get(key) !== conv) return undefined;
      const options: GiveOptions = {
        requestId: words.requestId ?? `said:${id}`, ...(steerLead ? { passive: false, whenBusy: "steer" } : { passive: true }),
      };
      const result = words.writer ? await words.writer.admit(conv, saidData, options)
        : await records.admitOn(chat.user, chat.chat, conv, saidData, options);
      if (!result || result.status === "unanswered") return undefined;
      if (steerLead) {
        if (lead.cause !== undefined) {
          for (const event of untold ?? []) lead.cause.run.trace?.host(event);
          untold = undefined;
          lead.cause.run.trace?.event(lead.ref, undefined, heardEvent(one.heard, one.wake, "request"));
        }
      }
      if (words.waiter && words.window === undefined && (result.status === "done" || (lead && !steerLead))) {
        this.#finish(words.waiter, { kind: "given", item: id, became });
      }
    } else if (steerLead && lead.runner.tell(inboxText(await this.#inboxPart(words.scope), [heardEntry(one.heard)]), "steer")) {
      if (lead.cause !== undefined) {
        for (const event of untold ?? []) lead.cause.run.trace?.host(event);
        untold = undefined;
        lead.cause.run.trace?.event(lead.ref, undefined, heardEvent(one.heard, one.wake, "request"));
      }
    } else {
      became = "inbox";
      const boxKey = mailKey(chat, key);
      let box = this.#fakeMail.get(boxKey);
      if (box === undefined) this.#fakeMail.set(boxKey, (box = []));
      box.push(one);
    }
    this.#told(chat, words.scope, untold);
    this.#pulse();
    this.#notifyHeard(chat);
    return { id, became };
  }

  /** Words to a session, given while it counts them as being given (`Session.giving`): it is live meanwhile. */
  async #toSession(chat: ChatState, key: SessionKey, words: Words, heard: boolean, untold: TraceEvent[] | undefined): Promise<{ id: string; became: "at-work" | "inbox" | "woken" } | undefined> {
    const session = this.#session(chat, key);
    session.giving += 1;
    try {
      return await this.#give(chat, session, words, heard, untold);
    } finally {
      session.giving -= 1;
      this.#rest(chat, session);
    }
  }

  async #give(chat: ChatState, session: Session, words: Words, heard: boolean, untold: TraceEvent[] | undefined): Promise<{ id: string; became: "at-work" | "inbox" | "woken" } | undefined> {
    const key = session.key;
    const record = await session.record;
    if (words.writer && (!record.pi || !record.giveSaid)) return undefined;
    const payload: Omit<InboxItem, "id" | "at"> = {
      to: key,
      from: words.from,
      text: words.text,
      attached: words.attached,
      turn: words.turn,
      wake: words.wake,
      urgent: words.urgent,
      ...(words.window !== undefined ? { window: words.window } : words.askWindow !== undefined ? { window: words.askWindow } : {}),
      ...(words.weighty === true ? { weighty: true as const } : {}),
      ...(words.purpose !== undefined ? { purpose: words.purpose } : {}),
      ...(words.leave !== undefined ? { leave: words.leave } : {}),
      ...(words.cause !== undefined ? { cause: words.cause.run.ids } : {}),
      ...(words.answer === true ? { answer: true as const } : {}),
    };
    const hearsAtWork = words.waiter !== undefined ? await this.#hearsAtWork(words.scope, key) : false;
    const steered = words.wake && (words.urgent || (words.waiter !== undefined && hearsAtWork));
    if (record.pi === true && record.giveSaid !== undefined) {
      const working = session.stretch;
      if (heard && working === undefined) {
        // Interrupted a parked `say`/`ask_author` on a `#fromRestart` session (already resumed via `#resumeInterrupted`): do not admit a duplicate inbox word.
        const id = this.#d.ids();
        words.waiter?.items.add(id);
        this.#told(chat, words.scope, untold);
        this.#pulse();
        return { id, became: "at-work" };
      }
      if (working !== undefined && working.ref !== undefined && heard) {
        const id = this.#d.ids();
        words.waiter?.items.add(id);
        const item: InboxItem = { ...payload, id, at: this.#d.now() };
        await record.take([item.id], working.id);
        this.#took(chat, session, working, item);
        const trace = working.run?.trace;
        for (const event of untold ?? []) trace?.host(event);
        trace?.event(working.ref, undefined, heardEvent(heardOf(item), item.wake, "listen"));
        this.#pulse();
        return { id: item.id, became: "at-work" };
      }
      if (words.wake) await this.#d.records?.waitForReadyReporters?.(chat.user, chat.chat, key);
      // Check if a surviving parked generation from a restart is waiting on this session's conversation.
      const restartTask = working === undefined && words.id === undefined && words.cause?.run.own !== key ? await messageRestart(record, words) : undefined;
      if (words.recipient && (words.authorize || words.recipient.membershipRev) && !await this.#eligible(chat, words.recipient, words)) return undefined;
      const give = async (options: GiveOptions) => {
        if (!words.writer) return record.giveSaid!(payload, options);
        const conversation = await this.#d.records?.ensureConversation?.(chat.user, chat.chat, key);
        if (conversation === undefined) return;
        return words.writer.admit(conversation, {
          ...payload, id: options.id ?? words.writer.id(key), at: this.#d.now(), session: words.scope.session,
          ...(options.waits ? { waits: true } : {}),
        }, options);
      };
      if (restartTask !== undefined) {
        const admitted = await give({
          ...(words.requestId !== undefined ? { requestId: words.requestId } : {}),
          waits: words.waiter !== undefined,
          session: words.scope.session,
          ...(words.answer === true ? { answer: true } : {}),
          ...(words.wake ? { passive: false, whenBusy: "steer" } : { passive: true }),
        });
        if (!admitted || admitted.status === "unanswered") return undefined;
        const item = admitted.item;
        if (admitted.replay) return { id: item.id, became: admitted.status === "queued" ? "inbox" : "at-work" };
        words.waiter?.items.add(item.id);
        if (words.wake) {
          if (untold !== undefined) chat.untold.set(item.id, untold);
          untold = undefined;
          this.#wake(chat, session, item.id, { from: speakerId(words.from), owner: "owner" in words.from, turn: item.turn, session: words.scope.session, ...(words.purpose !== undefined ? { purpose: words.purpose } : {}), ...(words.cause !== undefined ? { cause: words.cause } : {}) });
          if (words.cause !== undefined) {
            words.cause.pending.add(item.id);
            this.#itemCause.set(item.id, words.cause);
          }
          this.#resumeGeneration(chat, session, restartTask, words, item);
          this.#pulse();
          return { id: item.id, became: "woken" };
        }
        this.#told(chat, words.scope, untold);
        this.#pulse();
        return { id: item.id, became: "inbox" };
      }
      const preId = words.id ?? words.writer?.id(key) ?? this.#d.ids();
      words.waiter?.items.add(preId);
      if (words.wake) {
        if (untold !== undefined) chat.untold.set(preId, untold);
        this.#wake(chat, session, preId, { from: speakerId(words.from), owner: "owner" in words.from, turn: payload.turn, session: words.scope.session, ...(payload.purpose !== undefined ? { purpose: payload.purpose } : {}), ...(words.cause !== undefined ? { cause: words.cause } : {}) });
        if (words.cause !== undefined) {
          words.cause.pending.add(preId);
          this.#itemCause.set(preId, words.cause);
        }
      }
      let admitted;
      try {
        admitted = await give({
          id: preId,
          ...(words.requestId !== undefined ? { requestId: words.requestId } : {}),
          waits: words.waiter !== undefined,
          session: words.scope.session,
          ...(words.answer === true ? { answer: true } : {}),
          ...(words.wake ? { whenBusy: steered ? "steer" : "followUp" } : {}),
        });
      } catch (error) {
        chat.untold.delete(preId);
        this.#unwake(session, preId, { keepWaiter: true });
        throw error;
      }
      if (!admitted || admitted.replay) {
        chat.untold.delete(preId);
        this.#unwake(session, preId);
        if (!admitted || admitted.status === "unanswered") return undefined;
        return { id: preId, became: admitted.status === "queued" ? "inbox" : "at-work" };
      }
      const item = admitted.item;
      if (words.wake && (admitted.status === "done" || admitted.status === "unanswered")) {
        // A replay of an already settled submission has no future producer.
        chat.untold.delete(preId);
        this.#unwake(session, preId);
        const waiter = words.waiter;
        if (waiter && !waiter.done) {
          if (waiter.window === undefined) this.#finish(waiter, { kind: "off", why: "stopped" });
          else if (!waiter.members.get(key)) waiter.members.delete(key);
        }
        return admitted.status === "done" ? { id: item.id, became: "at-work" } : undefined;
      }
      if (words.wake && admitted.status === "placed") {
        untold = undefined;
        this.#pulse();
        this.#notifyHeard(chat);
        return { id: item.id, became: "woken" };
      }
      if (steered && working !== undefined && working.ref !== undefined) {
        chat.untold.delete(preId);
        for (const event of untold ?? []) working.run?.trace?.host(event);
        untold = undefined;
        this.#pulse();
        this.#notifyHeard(chat);
        return { id: item.id, became: "at-work" };
      }
      let became: "at-work" | "inbox" | "woken" = steered || session.listening > 0 ? "at-work" : "inbox";
      if (words.wake) chat.untold.delete(preId);
      this.#told(chat, words.scope, untold);
      this.#pulse();
      this.#notifyHeard(chat);
      return { id: item.id, became };
    }
    // Non-Pi fallback for unit-test fake records (`FakeRecord`).
    if (!heard && words.recipient && (words.authorize || words.recipient.membershipRev) && !await this.#eligible(chat, words.recipient, words)) return undefined;
    const item = await record.give(words.waiter && words.window ? { ...payload, waits: true } : payload);
    words.waiter?.items.add(item.id);
    const working = session.stretch;
    if (working !== undefined && working.ref !== undefined && (heard || (steered && working.runner?.working === true))) {
      await record.take([item.id], working.id);
      this.#took(chat, session, working, item);
      if (!heard) working.runner!.tell(inboxText(await this.#inboxPart(words.scope), [entryOf(item, item.waits === true || this.#waited(chat, item.id))]), "steer");
      const trace = working.run?.trace;
      for (const event of untold ?? []) trace?.host(event);
      trace?.event(working.ref, undefined, heardEvent(heardOf(item), item.wake, heard ? "listen" : "request"));
      this.#pulse();
      return { id: item.id, became: "at-work" };
    }
    let became: "at-work" | "inbox" | "woken" = session.listening > 0 ? "at-work" : "inbox";
    if (words.wake) {
      this.#wake(chat, session, item.id, { from: speakerId(words.from), owner: "owner" in words.from, turn: item.turn, session: words.scope.session, ...(payload.purpose !== undefined ? { purpose: payload.purpose } : {}), ...(words.cause !== undefined ? { cause: words.cause } : {}) });
      if (words.cause !== undefined) {
        words.cause.pending.add(item.id);
        this.#itemCause.set(item.id, words.cause);
      }
      if (session.stretch === undefined && !session.drivingFake) {
        became = "woken";
        if (untold !== undefined) chat.untold.set(item.id, untold);
        untold = undefined;
        this.#driveFake(chat, session);
      }
    }
    this.#told(chat, words.scope, untold);
    this.#pulse();
    return { id: item.id, became };
  }

  /** The owner's records of words that woke no stretch: a run of the host's word. */
  #told(chat: ChatState, scope: Scope, untold: readonly TraceEvent[] | undefined): void {
    if (untold !== undefined && untold.length > 0) this.#d.hostWord({ ...scope, user: chat.user, chat: chat.chat }, untold);
  }

  /** Whether someone waits on an item now. */
  #waited(chat: ChatState, item: string): boolean {
    for (const waiter of chat.waiters) if (!waiter.done && waiter.items.has(item)) return true;
    return false;
  }

  /** The cause words are said under: the one the call names, else the speaker's stretch's (its owner-originated onward cause if it took owner words) or lead's. */
  #causeOf(chat: ChatState, say: Say): CauseState | undefined {
    if (say.cause !== undefined) return this.#causes.get(say.cause.ids.run);
    if ("key" in say.from) {
      const stretch = chat.sessions.get(say.from.key)?.stretch;
      return (stretch?.onwardCause ?? stretch?.cause) ?? chat.leads.get(say.from.key)?.cause;
    }
    return undefined;
  }

  // ---------------------------------------------------------------- stretches

  /** Handles a newly created unclaimed Pi run (`runKey = pi.live.run.inputs[0]`) on standing session `key` (not from a restart): serializes after any active stretch on `session` so `record.end` precedes the next `record.begin`. */
  #onGeneration(user: string, chatId: string, key: SessionKey, runKey: SubmissionId): void {
    if (this.#closed) return;
    const chat = this.#chat(user, chatId);
    const session = this.#session(chat, key);
    const id = String(runKey);
    if (session.claimed.has(id)) return;
    session.claimed.add(id);
    session.activeGenerations += 1;
    const prev = session.tail;
    const next = outsideCall(() =>
      prev
        .catch(() => undefined)
        .then(() => this.#runGeneration(chat, session, runKey))
        .finally(() => {
          session.activeGenerations -= 1;
          this.#rest(chat, session);
          this.#pulse();
          this.#notifyHeard(chat);
        }),
    );
    session.tail = next;
    NO_RUN(() => this.#hold(chat.user, next));
  }

  /** Picks the anchor item governing a Pi generation's chat line: newest active lead waiter, else newest waking item, else newest item. */
  #pickAnchor(list: readonly SaidData[]): SaidData {
    return list.findLast((one) => this.#leadWaiters.has(one.id)) ?? list.findLast((one) => one.wake) ?? list.at(-1)!;
  }

  /** Resolves and removes a pending `wakeLead` waiter for `id`, if one exists. */
  #resolveLeadWaiter(id: string, end: { status: StretchStatus; words?: string; error?: string; limit?: LimitHit; usage?: Usage }): void {
    const waiter = this.#leadWaiters.get(id);
    if (waiter === undefined) return;
    this.#leadWaiters.delete(id);
    waiter({
      status: end.status,
      words: end.words ?? "",
      ...(end.error !== undefined && end.error !== "" ? { error: end.error } : {}),
      ...(end.limit !== undefined ? { limit: end.limit } : {}),
      usage: end.usage ?? emptyUsage(),
    });
  }

  /** Settles in-memory waiters (`#leadWaiters` and `chat.waiters`) and durable `waits: true` submissions for items that will not run a stretch. */
  async #settleDropped(
    chat: ChatState,
    session: Session,
    record: SessionRecord | undefined,
    dropped: readonly { submissionId?: SubmissionId; data: SaidData }[],
    status: "stopped" | "failed",
    why?: string,
  ): Promise<void> {
    if (dropped.length === 0) return;
    const answer = { by: session.key, stretch: "", status, words: "", ...(why !== undefined && why !== "" ? { why } : {}) };
    const subIds: SubmissionId[] = [];
    for (const one of dropped) {
      this.#unwake(session, one.data.id, { end: { status, ...(why !== undefined ? { error: why } : {}) } });
      if (one.data.waits === true && one.submissionId !== undefined) subIds.push(one.submissionId);
      for (const waiter of chat.waiters) {
        if (waiter.done || !waiter.items.has(one.data.id)) continue;
        if (waiter.window !== undefined) {
          if (!waiter.members.has(session.key)) continue;
          waiter.members.set(session.key, answer);
          if ([...waiter.members.values()].every((entry) => entry !== undefined)) {
            this.#finish(waiter, { kind: "window", window: waiter.window, answers: [...waiter.members.values()].map((entry) => entry!) });
          }
        } else {
          this.#finish(waiter, { kind: "answered", ...answer });
        }
      }
    }
    if (subIds.length > 0 && record?.settleSaid !== undefined) {
      await record.settleSaid(subIds, status, why !== undefined ? { why } : undefined).catch(() => undefined);
    }
  }

  /** Takes up a surviving `#fromRestart` run on `session` when waking words arrive for it. */
  #resumeGeneration(chat: ChatState, session: Session, runKey: SubmissionId, words: Words, item: InboxItem): void {
    if (this.#closed) {
      this.#resolveLeadWaiter(item.id, { status: "stopped" });
      return;
    }
    const id = String(runKey);
    if (session.claimed.has(id)) return;
    session.claimed.add(id);
    session.activeGenerations += 1;
    const prev = session.tail;
    let record: SessionRecord | undefined;
    let placed: { submissionId: SubmissionId; entryId: EntryId; data: SaidData }[] | undefined;
    const next = outsideCall(() =>
      prev
        .catch(() => undefined)
        .then(async () => {
          if (this.#closed) {
            this.#resolveLeadWaiter(item.id, { status: "stopped" });
            return;
          }
          record = await session.record;
          placed = await record.generationSaid?.(runKey);
          // A new message cannot replace missing input for a parked generation.
          if (!placed?.length) {
            await this.#settleDropped(chat, session, record, [{ data: item }], "failed");
            return;
          }
          const dataList = placed.map((one) => one.data);
          const items = dataList.map(inboxItemOf);
          const entryIds = placed.map((one) => one.entryId);
          const waker = this.#pickAnchor(dataList);
          const wakerCause = words.cause ?? (waker.cause !== undefined ? this.#causes.get(waker.cause.run) : undefined);
          const turn = words.turn !== BEFORE_ANY ? words.turn : waker.turn;
          const pickSession = words.scope.session || waker.session || record.session;
          await this.#stretch(chat, session, { turn, session: pickSession, ...(wakerCause !== undefined ? { cause: wakerCause } : {}) }, { runKey, items, entryIds, data: dataList, resume: true });
        })
        .catch(async (error: unknown) => {
          if (this.#closed) {
            this.#resolveLeadWaiter(item.id, { status: "stopped" });
            return;
          }
          const why = errorText(error);
          this.#d.log.error("A standing session's resumed piece could not be taken up.", { user: chat.user, chat: chat.chat, key: session.key, error: why });
          const toSettle = placed !== undefined && placed.length > 0 ? placed : [{ data: { ...item, session: words.scope.session } as SaidData }];
          await this.#settleDropped(chat, session, record, toSettle, "failed", why);
          await this.#reportStretchFailure(chat, session, words.cause?.run, words.turn, error, why);
        })
        .finally(() => {
          session.activeGenerations -= 1;
          this.#rest(chat, session);
          this.#pulse();
          this.#notifyHeard(chat);
        }),
    );
    session.tail = next;
    NO_RUN(() => this.#hold(chat.user, next));
  }

  /** Runs one newly created Pi run on `session` from its placed `rph.said` entries. */
  async #runGeneration(chat: ChatState, session: Session, runKey: SubmissionId): Promise<void> {
    if (this.#closed) return;
    let wakerCause: CauseState | undefined;
    let record: SessionRecord | undefined;
    let placed: { submissionId: SubmissionId; entryId: EntryId; data: SaidData }[] | undefined;
    try {
      record = await session.record;
      placed = await record.generationSaid?.(runKey);
      if (placed === undefined || placed.length === 0) return;
      const wakingData = this.#pickAnchor(placed.map((one) => one.data));
      const turn = wakingData.turn;
      const line = this.#lineOf(chat, record.session, turn);
      const turns = [...new Set(placed.map((one) => one.data.turn))];
      const places = await line(turns);
      const on = new Set(turns.filter((_, at) => places[at] !== null && places[at] !== undefined));
      if (turn !== BEFORE_ANY && !on.has(turn) && chat.knownOnLineTurns.size === 0 && this.#d.chat.line !== undefined) {
        const past = await record.stretches();
        const priorTurns = [...new Set(past.map((s) => s.turn).filter((t) => t !== BEFORE_ANY && t !== turn))];
        if (priorTurns.length > 0) {
          const priorPlaces = await line(priorTurns);
          if (priorPlaces.some((p) => p !== null && p !== undefined)) on.add(turn);
        }
      }
      const kept = placed.filter((one) => on.has(one.data.turn));
      const off = placed.filter((one) => !on.has(one.data.turn));
      if (off.length > 0) {
        await record.omitEntries?.(off.map((one) => one.entryId));
        await this.#settleDropped(chat, session, record, off, "stopped");
      }
      if (!kept.some((one) => one.data.wake)) {
        await this.#settleDropped(chat, session, record, kept, "stopped");
        await record.giveBackSaid?.(
          runKey,
          kept.map((one) => one.entryId),
          kept.map((one) => ({ data: one.data, wake: false })),
          { status: "stopped", words: "", stretch: "" },
        );
        return;
      }
      const dataList = kept.map((one) => one.data);
      const items = dataList.map(inboxItemOf);
      const entryIds = kept.map((one) => one.entryId);
      // Resolve the waking cause: prefer any active lead waiter first, else newest-to-oldest waking item,
      // so a live newer turn governs `#stretch` even when an older batched item's cause already ended.
      const orderedWakers: SaidData[] = [];
      const seenWakers = new Set<string>();
      for (let i = dataList.length - 1; i >= 0; i -= 1) {
        const one = dataList[i]!;
        if (this.#leadWaiters.has(one.id)) {
          orderedWakers.push(one);
          seenWakers.add(one.id);
        }
      }
      for (let i = dataList.length - 1; i >= 0; i -= 1) {
        const one = dataList[i]!;
        if (one.wake && !seenWakers.has(one.id)) {
          orderedWakers.push(one);
          seenWakers.add(one.id);
        }
      }
      let hasOwnerWake = false;
      let hasStoppedCauseOnly = true;
      let pickWaker: SaidData | undefined;
      for (const one of orderedWakers) {
        if (isOwnerWords(one)) {
          hasOwnerWake = true;
          hasStoppedCauseOnly = false;
          pickWaker ??= one;
          continue;
        }
        const local = session.waking.get(one.id)?.cause ?? (one.cause !== undefined ? this.#causes.get(one.cause.run) : undefined);
        const turnStopped = one.cause !== undefined && one.cause.job === undefined && chat.over.get(one.turn)?.stopped === true;
        if (local !== undefined && !local.stopped && !local.run.signal.aborted && !turnStopped) {
          if (wakerCause === undefined) {
            wakerCause = local;
            pickWaker = one;
          }
          hasStoppedCauseOnly = false;
        } else if (local === undefined && !turnStopped) {
          pickWaker ??= one;
          hasStoppedCauseOnly = false;
        }
      }
      if (wakerCause === undefined && !hasOwnerWake && hasStoppedCauseOnly) {
        await this.#settleDropped(chat, session, record, kept, "stopped");
        await record.giveBackSaid?.(
          runKey,
          entryIds,
          dataList.map((data) => ({ data, wake: false })),
          { status: "stopped", words: "", stretch: "" },
        );
        return;
      }
      const chosenWaker = pickWaker ?? this.#pickAnchor(dataList);
      const stretchTurn = chosenWaker.turn !== BEFORE_ANY ? chosenWaker.turn : turn;
      const pickSession = (chosenWaker.session ?? (await this.#d.head(chat.user, chat.chat)).session) || record.session;
      await this.#stretch(chat, session, { turn: stretchTurn, session: pickSession, ...(wakerCause !== undefined ? { cause: wakerCause } : {}) }, { runKey, items, entryIds, data: dataList, resume: false });
    } catch (error) {
      if (this.#closed) return;
      const why = errorText(error);
      this.#d.log.error("A standing session's stretch could not be begun; its words wait in its inbox.", { user: chat.user, chat: chat.chat, key: session.key, error: why });
      if (placed !== undefined && placed.length > 0) {
        await this.#settleDropped(chat, session, record, placed, "failed", why);
      } else {
        for (const id of [...session.waking.keys()]) {
          this.#unwake(session, id, { end: { status: "failed", error: why } });
        }
      }
      const run = wakerCause?.run;
      const placedTurn = placed?.find((one) => one.data.turn !== BEFORE_ANY)?.data.turn;
      await this.#reportStretchFailure(chat, session, run, placedTurn, error, why);
    }
  }

  /** Emits a visible trace/ledger session fault event when a standing stretch fails to open or begin (`unkept` for seat open failures, `unreadable` with `reason` for any other begin/startup error). */
  async #reportStretchFailure(chat: ChatState, session: Session, run: CauseRun | undefined, turn: string | undefined, error: unknown, why: string): Promise<void> {
    const turnId = run?.ids.turn ?? (turn !== undefined && turn !== BEFORE_ANY ? turn : undefined);
    const scope = scopeOf(chat.user, chat.chat, session.session, turnId);
    const event: TraceEvent =
      failedOpen(error) !== undefined
        ? { kind: "session", session: session.session, change: "unkept", key: session.key, ...(turnId !== undefined ? { turn: turnId } : {}), ...unkeptOf(error) }
        : { kind: "session", session: session.session, change: "unreadable", key: session.key, ...(turnId !== undefined ? { turn: turnId } : {}), reason: why };
    if (run?.trace !== undefined) {
      const definition = await this.#runsAs(scope, session.definition).catch(() => session.definition);
      const as: AgentRef = { id: session.key, definition, ...(session.plays !== undefined ? { plays: session.plays.id } : {}) };
      run.trace.event(as, undefined, event);
    } else {
      this.#d.hostWord(scope, [event]);
    }
  }

  /** Fallback driver for unit tests using non-Pi `FakeRecord` mocks (`record.pi !== true`). */
  #driveFake(chat: ChatState, session: Session): void {
    if (session.stretch !== undefined || session.drivingFake) return;
    session.drivingFake = true;
    NO_RUN(() =>
      this.#hold(chat.user,
        (async () => {
          let picked: { turn: string; session: string; cause?: CauseState } | undefined;
          try {
            for (;;) {
              if (this.#closed) return;
              picked = this.#pick(session);
              if (picked === undefined) return;
              await this.#stretch(chat, session, picked);
            }
          } catch (error) {
            const why = errorText(error);
            this.#d.log.error("A standing session's stretch could not be begun; its words wait in its inbox.", { user: chat.user, chat: chat.chat, key: session.key, error: why });
            await this.#reportStretchFailure(chat, session, picked?.cause?.run, picked?.turn, error, why);
          } finally {
            session.drivingFake = false;
            this.#rest(chat, session);
            this.#pulse();
          }
        })(),
      ),
    );
  }

  /**
   * What the next fake-record stretch begins with (used only when `record.pi !== true`).
   */
  #pick(session: Session): { turn: string; session: string; cause?: CauseState } | undefined {
    let owner: Waking | undefined;
    for (const [id, waking] of session.waking) {
      if (waking.cause !== undefined && !waking.cause.stopped && !waking.cause.run.signal.aborted) return { turn: waking.turn, session: waking.session, cause: waking.cause };
      if (waking.owner) owner ??= waking;
      else this.#unwake(session, id);
    }
    return owner === undefined ? undefined : { turn: owner.turn, session: owner.session };
  }

  #wake(chat: ChatState, session: Session, id: string, waking: Waking) {
    session.wakeDone ??= this.#d.activity?.begin(chat.user, "uncheckpointed");
    session.waking.set(id, waking);
  }

  /** An item no longer counts as waking in this process: a stretch took it, or it waits off the line or for its cause's next words. */
  #unwake(session: Session, item: string, options?: { keepWaiter?: boolean; end?: { status: StretchStatus; error?: string } }): void {
    session.waking.delete(item);
    if (!session.waking.size) {
      session.wakeDone?.();
      session.wakeDone = undefined;
    }
    if (options?.keepWaiter !== true) {
      this.#resolveLeadWaiter(item, options?.end ?? { status: "stopped" });
    }
    const cause = this.#itemCause.get(item);
    if (cause === undefined) return;
    cause.pending.delete(item);
    this.#itemCause.delete(item);
    this.#pruneCause(cause);
  }

  /** One stretch, from its start on its line to its end and its answers, in a run of its own, or in the job's run where the job is its session's work. */
  async #stretch(
    chat: ChatState,
    session: Session,
    pick: { turn: string; session: string; cause?: CauseState },
    piRun?: { runKey: SubmissionId; items: InboxItem[]; entryIds: EntryId[]; data: SaidData[]; resume: boolean },
  ): Promise<SayAnswer> {
    const admitted = pick.cause?.run.lead;
    if (admitted?.key === session.key && piRun?.data.some(item => leadWake(item) &&
      this.#leadWaiters.has(item.id) && item.to === session.key && item.turn === pick.turn &&
      item.session === pick.session && item.cause?.run === pick.cause?.run.ids.run)) {
      return admitted.enter(() => this.#runStretch(chat, session, pick, piRun, admitted));
    }
    const writer = pick.cause?.run.writer?.(session.key);
    if (writer && piRun) {
      const at = piRun.data.findIndex(item => item.id === writer.item);
      if (at >= 0) {
        const run = this.#d.ids();
        const handle = this.#d.ids();
        return writer.enter(piRun.data[at]!, piRun.entryIds[at]!, run, handle,
          () => this.#runStretch(chat, session, pick, piRun, undefined, { run, handle }));
      }
    }
    return this.#runStretch(chat, session, pick, piRun);
  }

  async #runStretch(
    chat: ChatState,
    session: Session,
    pick: { turn: string; session: string; cause?: CauseState },
    piRun?: { runKey: SubmissionId; items: InboxItem[]; entryIds: EntryId[]; data: SaidData[]; resume: boolean },
    lead?: CauseRun["lead"],
    writer?: { run: string; handle: string },
  ): Promise<SayAnswer> {
    const record = await session.record;
    // Tagged with the turn its waking words were said under, whoever woke it and whenever it begins.
    const { turn } = pick;
    const line = this.#lineOf(chat, record.session, turn, { pinTurn: true });
    const items = piRun !== undefined ? [...piRun.items] : await record.waiting(line);
    if (piRun === undefined) {
      const onLine = new Set(items.map((item) => item.id));
      for (const id of [...session.waking.keys()]) if (!onLine.has(id)) this.#unwake(session, id);
      if (!items.some((item) => item.wake)) return { kind: "answered", by: session.key, stretch: "", status: "nothing_to_answer", words: "" };
    }
    // The host is asked with no turn where the stretch's is before any turn: the chat has played none.
    const asked: Scope = scopeOf(chat.user, chat.chat, record.session, turn);
    const [definition, inboxPart] = await Promise.all([this.#runsAs(asked, session.definition), this.#inboxPart(asked)]);
    const wakerCause = pick.cause;
    // A job whose agent stands runs its session's stretch itself: the job's limits, hold, stop and report are the stretch's.
    const job = wakerCause !== undefined && wakerCause.run.own === session.key ? wakerCause.run.team : undefined;
    // Any other is run by a run of its own, made for it here, which works where its waking words were said.
    const where: Scope & { turn: string } = { user: chat.user, chat: chat.chat, session: pick.session, turn };
    const whereScope: Scope = scopeOf(chat.user, chat.chat, pick.session, turn);
    // The id of the run of its own it is run by, taken once where it has one (not where a job runs it).
    let runId: string | undefined = writer?.run;
    const ownId = (): string => (runId ??= this.#d.ids());
    // The cause the words its agents say carry: the one whose words woke it, else its own, whose run is the stretch's own run and which stands whether or not that run can be made.
    const cause = wakerCause ?? this.#ownCause(ownId(), where);
    // Its agent's handle in the run that runs it, taken before its record is begun, which says where that run keeps its agent's files and as whom (`StretchRecord.ran`): what a forget of the session names them by.
    const nth = (cause.nth.get(session.key) ?? 0) + 1;
    cause.nth.set(session.key, nth);
    const handle = lead?.handle ?? writer?.handle ?? (nth > 1 ? `${safeKey(session.key)}-${nth}` : safeKey(session.key));
    const ranAt: { session: string; turn?: string } = job !== undefined ? wakerCause!.run.scope : whereScope;
    // What its run is, once its agent is made, for what a host is shown of it should a restart leave it to be taken up: a run of its own's, or the job's whose agent stands, which goes on with it; without it, the open ends the run as one no work of this build began.
    let about: (() => RunAbout | undefined) | undefined;
    const resolvedScene =
      this.#d.turnScene?.(whereScope) ??
      (await this.#d.chat.scene?.(whereScope).catch(() => undefined)) ??
      (whereScope.session !== "" ? whereScope.session : undefined);
    const begun = await record.begin({
      turn,
      ...(resolvedScene !== undefined ? { scene: resolvedScene } : {}),
      cause: wakerCause === undefined ? { owner: true } : wakerCause.run.ids,
      line,
      took: items.map((item) => item.id),
      ran: { session: ranAt.session, ...(ranAt.turn !== undefined && ranAt.turn !== BEFORE_ANY ? { turn: ranAt.turn } : {}), handle },
      about: () => about?.(),
      ...(inboxPart !== undefined ? { inbox: inboxPart } : {}),
      ...(piRun?.resume === true ? { resume: true } : {}),
    });
    const extra = (begun.migratedItems ?? []).filter((one) => !items.some((existing) => existing.id === one.id));
    if (extra.length > 0) {
      items.push(...extra);
      items.sort((a, b) => a.at - b.at);
    }
    if (piRun?.resume !== true) {
      await record.take(
        items.map((item) => item.id),
        begun.record.id,
      );
    }
    const stretch: Stretch = {
      id: begun.record.id,
      key: session.key,
      turn,
      began: begun.record.began,
      cause,
      ...(job === undefined && wakerCause !== undefined && items.some(isOwnerWords) ? { onwardCause: this.#ownCause(this.#d.ids(), where) } : {}),
      causes: new Set([cause]),
      session: record.session,
      stopped: false,
      halt: new AbortController(),
      took: [],
      waitedItems: new Set((piRun?.data ?? []).filter((one) => one.waits === true).map((one) => one.id)),
      answeredMidPiece: new Set(),
      callers: new Map(),
      wokenBy: new Set(),
      cold: false,
    };
    cause.stretches.add(stretch);
    session.stretch = stretch;
    // Begun as the harness closed or its cause stopped: it ends stopped before its agent works.
    const causeStopped = (cause.stopped || cause.run.signal.aborted) && !(cause.run.owed === true && cause.run.own !== undefined && session.key !== cause.run.own);
    if (this.#closed || causeStopped) this.#stopStretch(stretch);
    // How each item woke the session, should a failure before its input give it back to be tried again.
    const wakings = new Map(items.flatMap((item) => (session.waking.has(item.id) ? [[item.id, session.waking.get(item.id)!] as const] : [])));
    for (const item of items) this.#took(chat, session, stretch, item);
    this.#pulse();
    let status: StretchStatus = "failed";
    let words = "";
    let failure: string | undefined;
    let failureKind: CallFailureKind | undefined;
    let givenBack = false;
    let ended: StretchRecord["status"] | undefined;
    let outcome: RunOutcome | undefined;
    let own: OwnerRun | undefined;
    let team: StretchTeam | undefined;
    /** Its maker keeps its session warm after it (`MadeStretch.warmAfter`); and whether its end told the model layer its session ended. */
    let warm = false;
    let endedWithIt = false;
    const isLeft = (): boolean => stretch.left === true || (this.#closed && !stretch.stopped);
    try {
      let run: CauseRun;
      if (lead && wakerCause) {
        run = wakerCause.run;
        team = lead.team;
      } else if (job !== undefined && wakerCause !== undefined) {
        run = wakerCause.run;
        team = job(session.key);
      } else {
        // A run that cannot be made fails the stretch as a failure before its input does: recorded failed with its cause, its words given back to its inbox and woken again once.
        own = await this.#d.ownerRun(where, session.key, definition, { id: ownId(), cause: () => (stretch.onwardCause ?? cause).handle, ...(wakerCause?.run.ids.job !== undefined ? { job: wakerCause.run } : {}) });
        run = own;
        team = own.team(session.key);
      }
      stretch.run = run;
      stretch.team = team;
      // Its place in the chat's line, in line where none is free: a stop takes it out of the line. A stretch of a job's own session waits there with the job's time held.
      const places = run.places?.();
      if (places !== undefined) {
        stretch.place = new HeldPlace(places, stretch.halt.signal, run.lined);
        await stretch.place.take();
      }
      if (isLeft()) {
        stretch.left = true;
        return { kind: "off", why: "stopped" };
      }
      // A job without a turn is placed on the latest turn for history.
      // Resolve its own player at the job's current scope, even on rejoin.
      const cast = job !== undefined && ranAt.turn === undefined ? scopeOf(chat.user, chat.chat, ranAt.session) : asked;
      const plays = await this.#plays(cast, session);
      if (splitKey(session.key).plays !== undefined && this.#d.names?.played && !plays) throw new Error("no-session");
      const purposed = items.findLast((item) => item.wake && item.purpose !== undefined);
      if (purposed?.purpose !== undefined) stretch.purpose = purposed.purpose;
      // The earliest of the items it begins with that wakes: who it answers a question to, and whether its window was weighty.
      const waker = items.find((item) => item.wake);
      const weighty = items.some((item) => item.wake && item.weighty === true);
      const onExternalSaid = (fresh: readonly SaidData[]): void => {
        if (fresh.length === 0) return;
        const freshItems = fresh.map(inboxItemOf);
        void record.take(
          freshItems.map((one) => one.id),
          stretch.id,
        );
        for (let i = 0; i < freshItems.length; i += 1) {
          const one = freshItems[i]!;
          if (fresh[i]?.waits === true) stretch.waitedItems.add(one.id);
          this.#took(chat, session, stretch, one);
          if (stretch.ref !== undefined) stretch.run?.trace?.event(stretch.ref, undefined, heardEvent(heardOf(one), one.wake, "request"));
        }
        this.#pulse();
      };
      const chatClosed = await this.#closedScenes(chat.user, chat.chat, line);
      const shownClosed = new Set(begun.shownClosedScenes ?? []);
      const livedScenes = new Set((begun.pieces ?? []).flatMap((piece) => (piece.scene !== undefined ? [piece.scene] : [])));
      const pendingClosedScenes = chatClosed.filter((scene) => livedScenes.has(scene) && !shownClosed.has(scene));
      const start: StretchInput = {
        definition,
        key: session.key,
        session: record.session,
        ...(plays !== undefined ? { plays } : {}),
        ...(run.ids.job !== undefined ? { asJob: true as const } : {}),
        handle,
        loop: begun.loop,
        loops: begun.loops,
        ...(purposed?.purpose !== undefined ? { purpose: purposed.purpose } : {}),
        ...(purposed?.leave !== undefined ? { leave: purposed.leave } : {}),
        stretch: { id: stretch.id, first: begun.first, ...(begun.since !== undefined ? { since: begun.since } : {}), ...(begun.sinceAt !== undefined ? { sinceAt: begun.sinceAt } : {}) },
        held: begun.held,
        rules: { fired: begun.fired, ...(begun.older === true ? { older: true } : {}), fire: (key) => void record.fired(stretch.id, [key]).catch((error: unknown) => this.#d.log.warn("A rule given to a standing session could not be kept with its record; a later stretch may be given it again.", { key: session.key, stretch: stretch.id, error: errorText(error) })) },
        window: { ...(begun.window !== undefined ? { kept: begun.window } : {}), ...(begun.pieces !== undefined ? { pieces: begun.pieces } : {}) },
        ...(resolvedScene !== undefined ? { scene: resolvedScene } : {}),
        ...(pendingClosedScenes.length > 0 ? { closedScenes: pendingClosedScenes } : {}),
        ...(waker !== undefined && (!("owner" in waker.from) || waker.window !== undefined) ? { woke: { from: waker.from, ...(waker.window !== undefined ? { window: waker.window } : {}) } } : {}),
        ...(weighty ? { weighty: true as const } : {}),
        ...(inboxPart !== undefined ? { inboxPart } : {}),
        onExternalSaid,
      };
      const made = await this.#make(team, wakerCause, run, session.key, start);
      if (isLeft()) {
        stretch.left = true;
        return { kind: "off", why: "stopped" };
      }
      if (!("runner" in made)) {
        // Its agent could not be made: why is its failure's cause, on its record and in its run's outcome; it said nothing, and whoever waits on it is told it failed.
        const why = made.content.map((part) => (part.type === "text" ? part.text : "")).join("");
        if (why !== "") failure = why;
        await record.end(stretch.id, "failed", { usage: emptyUsage(), words, ...(failure !== undefined ? { error: failure } : {}), ...(piRun !== undefined ? { keepLive: true as const } : {}) });
        ended = "failed";
        if (own !== undefined) outcome = { status: "failed", released: false, error: { code: "failed", ...(failure !== undefined ? { detail: failure } : {}) }, usage: emptyUsage() };
        return { kind: "answered", by: session.key, stretch: stretch.id, status: "failed", words };
      }
      stretch.ref = made.ref;
      if (own !== undefined) {
        about = () => ({
          run: ownId(),
          what: "stretch",
          scope: whereScope,
          agent: made.ref,
          ...(stretch.purpose !== undefined ? { purpose: stretch.purpose } : {}),
          ...(this.#isOwedStretch(stretch) ? { owed: true as const } : {}),
        });
      } else if (lead && wakerCause) {
        about = () => ({ run: run.ids.run, what: "turn", scope: run.scope, agent: made.ref, operation: "stretch" });
      } else if (job !== undefined && wakerCause !== undefined) {
        about = () => ({
          run: wakerCause.run.ids.job ?? wakerCause.run.ids.run,
          what: "job",
          scope: wakerCause.run.scope,
          agent: made.ref,
          ...(stretch.purpose !== undefined ? { purpose: stretch.purpose } : {}),
          ...(wakerCause.run.owed === true ? { owed: true as const } : {}),
        });
      }
      stretch.about = about?.()?.run;
      stretch.runner = made.runner;
      warm = made.warmAfter === true;
      const { trace } = run;
      if (own !== undefined) trace?.event(made.ref, undefined, { kind: "run_started", run: "stretch", lead: definition });
      for (const item of items) {
        for (const event of chat.untold.get(item.id) ?? []) trace?.host(event);
        chat.untold.delete(item.id);
      }
      // It does not work where the run that binds it was stopped before its agent's first request: the job whose words woke it, or its turn, while that run is open; once its turn's run has ended, where that run ended on a stop and every word that woke it is a turn's own work. Those carry the turn's run's cause: its agents', and those of every piece its words woke, whose own words carry it on. The owner's words, and all they go on to wake, carry causes of their own: where they woke it, it works, whatever else it takes and however any turn ended; so does one a job's words woke.
      const ofTurn = wakerCause?.run.tags === true && !items.some(isOwnerWords) && [...wakings.values()].every((waking) => waking.cause?.run.tags === true);
      const causeStoppedNow = (cause.stopped || cause.run.signal.aborted) && !(cause.run.owed === true && cause.run.own !== undefined && session.key !== cause.run.own);
      if ((own !== undefined && this.#binding(chat, own, turn, ofTurn)?.stopped === true) || causeStoppedNow || run.signal.aborted) this.#stopStretch(stretch);
      // The owner's pause of the session that a restart came after is in before its agent's first request.
      await this.#d.holds.ready(chat.user);
      if (isLeft()) {
        stretch.left = true;
        return { kind: "off", why: "stopped" };
      }
      const usage = emptyUsage();
      if (piRun?.resume === true) {
        if (stretch.stopped) {
          if (!this.#closed) await this.#d.records?.stopParked(chat.user, chat.chat, session.key);
          status = "stopped";
        } else {
          stretch.work = made.runner.start({ resume: true }, { given: made.given, sent: made.sent, resumed: true, ...(purposed?.purpose !== undefined ? { for: purposed.purpose } : {}) });
          const done = await stretch.work.done;
          if (stretch.left === true || (this.#closed && !stretch.stopped && done.status === "failed")) {
            stretch.left = true;
            return { kind: "off", why: "stopped" };
          }
          if (stretch.stopped && !this.#closed) await this.#d.records?.stopParked(chat.user, chat.chat, session.key);
          status = done.status;
          words = done.text !== "" ? done.text : (done.worked?.wrote ?? "");
          Object.assign(usage, done.usage);
          if (status === "failed") {
            failureKind = done.broke?.failure;
            if (done.error !== undefined && done.error !== "") {
              failure = done.error;
              this.#d.log.error("A standing session's stretch failed.", { user: chat.user, chat: chat.chat, key: session.key, stretch: stretch.id, error: failure });
            }
          }
          if (own !== undefined) outcome = { status: status === "done" || status === "asked" ? "no-reply" : status, released: false, ...(done.limit !== undefined ? { limit: done.limit } : {}), ...(status === "failed" ? { error: { code: done.failure === "model" ? "provider" : "failed", ...(failure !== undefined ? { detail: failure } : {}), ...(done.broke !== undefined ? { broke: done.broke } : {}) } } : {}), usage: done.usage };
        }
      } else {
        // What it is handed is part of its work: laid in its input, before its inbox's words, and recorded as handed, so the stretches after it on its line hold it there and are not handed it again. The record counts it held only while the work holds that input: a stop or a kill before the input is laid leaves it held by nothing, and the words it took go back to the inbox as it ends.
        const inboxEntries = items.map((item) => entryOf(item, item.waits === true || this.#waited(chat, item.id)));
        let shownClosedNow: string[] | undefined;
        let first: { messages: import("@earendil-works/pi-ai").Message[] } | { message: string } | undefined;
        if (!stretch.stopped) {
          if (made.input !== undefined) {
            const built = await made.input(made.handed, inboxEntries, begun.hand);
            first = { messages: [built.message] };
            shownClosedNow = built.shownClosedScenes;
          } else {
            first = { message: joined([made.handed, inboxText(inboxPart, inboxEntries, begun.hand)]) };
          }
        }
        if (isLeft()) {
          stretch.left = true;
          return { kind: "off", why: "stopped" };
        }
        if (first !== undefined && !stretch.stopped) {
          await record.handed(stretch.id, made.items);
          if (shownClosedNow !== undefined && shownClosedNow.length > 0) {
            await record.markScenesClosedShown?.(stretch.id, shownClosedNow);
          }
          if (begun.hand !== undefined && begun.hand.length > 0) await record.clearHand?.(begun.hand.map((item) => item.id));
          if (purposed?.purpose === "tidy") await record.markTidy?.(this.#d.now());
        }
        if (isLeft()) {
          stretch.left = true;
          return { kind: "off", why: "stopped" };
        }
        if (first === undefined || stretch.stopped) status = "stopped";
        else {
          // Begun and heard where its input is laid, in the same step: a stretch stopped before it is never shown to have heard the words it gives back.
          const woke = items.filter((item) => item.wake).length;
          trace?.event(made.ref, undefined, {
            kind: "stretch_began",
            stretch: { id: stretch.id, key: session.key, turn, cause: begun.record.cause, ...(begun.record.base !== undefined ? { base: begun.record.base } : {}), ...(begun.record.replayed.length > 0 ? { replayed: begun.record.replayed } : {}), took: { words: woke, payloads: items.length - woke } },
          });
          for (const item of items) trace?.event(made.ref, undefined, heardEvent(heardOf(item), item.wake, "start"));
          // Its first request, the work its conversation goes on from and this input among it, is weighed as it is about to go, once its run's point did what it does: past its room it is not sent, and the stretch fails with the words that say the sizes.
          stretch.work = made.runner.start(first, { given: made.given, sent: made.sent, ...(purposed?.purpose !== undefined ? { for: purposed.purpose } : {}), ...(made.room !== undefined ? { room: made.room } : {}) });
          // Nor where that run's time ran out by then, or, for the turn's own work, its turn's run ended at its time's limit: it ends at that limit before its first request.
          const hit = own === undefined ? undefined : this.#binding(chat, own, turn, ofTurn)?.timeUp;
          if (hit !== undefined) made.runner.limit(hit);
          const done = await stretch.work.done;
          // Left by RPH's orderly stop: its run stays parked in its session's database, its record at work, as a restart leaves it; nothing of its end is written or told here.
          if (stretch.left === true || (this.#closed && !stretch.stopped && done.status === "failed")) {
            stretch.left = true;
            return { kind: "off", why: "stopped" };
          }
          // Refused for its size as its first request was about to go: its input was taken out of its work, and what it took goes back to the inbox for its next piece.
          if (done.tooLarge !== undefined) givenBack = true;
          // As its work ended: a stop that reached it once its agent's work had ended whole stopped nothing of it.
          status = done.status;
          words = done.text !== "" ? done.text : (done.worked?.wrote ?? "");
          Object.assign(usage, done.usage);
          if (job !== undefined && done.usage.calls === 0 && done.limit?.per === "job" && done.limit.limit === "calls") stretch.firstDenial = done.limit;
          // A stretch that failed keeps its cause whole: on its record, in the outcome of the owner's run that caused it, and in the log; never in its words, which go back to whoever spoke to it.
          if (status === "failed") {
            failureKind = done.broke?.failure;
            if (done.error !== undefined && done.error !== "") {
              failure = done.error;
              this.#d.log.error("A standing session's stretch failed.", { user: chat.user, chat: chat.chat, key: session.key, stretch: stretch.id, error: failure });
            }
          }
          if (own !== undefined) outcome = { status: status === "done" || status === "asked" ? "no-reply" : status, released: false, ...(done.limit !== undefined ? { limit: done.limit } : {}), ...(status === "failed" ? { error: { code: done.failure === "model" ? "provider" : "failed", ...(failure !== undefined ? { detail: failure } : {}), ...(done.broke !== undefined ? { broke: done.broke } : {}) } } : {}), usage: done.usage };
        }
      }
      if (status === "done" && !givenBack && !stretch.stopped && !isLeft() && made.compactAtClose !== undefined) {
        await made.compactAtClose();
      }
      const tokens = made.runner.windowSize().tokens;
      await record.end(stretch.id, status, { usage, words, ...(failure !== undefined ? { error: failure } : {}), window: { tokens, of: made.runner.modelWindow() ?? null }, ...(givenBack ? { givenBack: true as const } : {}), ...(piRun !== undefined && !(piRun.resume === true && stretch.stopped && !this.#closed) && (stretch.work === undefined || givenBack) ? { keepLive: true as const } : {}) });
      ended = status;
      if (!warm) {
        this.#d.ended?.(chat.user, record.session);
        endedWithIt = true;
      }
    } catch (error) {
      if (isLeft()) {
        stretch.left = true;
        return { kind: "off", why: "stopped" };
      }
      // A failure's cause goes on its record, in its run's outcome and in the log; never in its words, which go back to whoever spoke to it.
      failure = errorText(error);
      this.#d.log.error("A standing session's stretch failed.", { user: chat.user, chat: chat.chat, key: session.key, stretch: stretch.id, error: failure });
      if (ended === undefined) await record.end(stretch.id, "failed", { usage: emptyUsage(), words, error: failure, ...(piRun !== undefined ? { keepLive: true as const } : {}) }).catch(() => undefined);
      status = "failed";
      if (own !== undefined) outcome ??= { status: "failed", released: false, error: { code: "failed", detail: failure }, usage: emptyUsage() };
    } finally {
      await team?.over().catch((error: unknown) => this.#d.log.warn("A standing session's stretch's helpers did not end cleanly.", { key: session.key, stretch: stretch.id, error: errorText(error) }));
      stretch.place?.end();
      // Its stop's signal ends any wait for a place it was in line for again.
      stretch.halt.abort();
      session.stretch = undefined;
      for (const id of session.parkedListens) chat.parkedListens.delete(id);
      session.parkedListens.clear();
      for (const one of stretch.causes) {
        one.stretches.delete(stretch);
        this.#pruneCause(one);
      }
      if (wakerCause === undefined) {
        cause.ended = true;
        this.#pruneCause(cause);
      }
      if (stretch.onwardCause !== undefined) {
        stretch.onwardCause.ended = true;
        this.#pruneCause(stretch.onwardCause);
      }
      // Its maker let go of the session it kept warm while it worked: with it over, the model layer is told the session ended.
      if (stretch.cold && !endedWithIt) this.#d.ended?.(chat.user, record.session);
      const finalStatus = ended ?? status;
      const beforeFirst = stretch.work === undefined || givenBack;
      if (piRun !== undefined && !piRun.resume && beforeFirst && stretch.left !== true && record.giveBackSaid !== undefined) {
        // Give back placed `rph.said` entries to Pi's inbox (waking once on first pre-start failure, else passive).
        const retryable = !lead && !writer && finalStatus === "failed" && !givenBack && !stretch.stopped && !this.#closed;
        const retried = new Set<string>();
        const reItems = piRun.data.map((data) => {
          const waking = wakings.get(data.id);
          const causeStopped = waking?.cause !== undefined && (waking.cause.stopped || waking.cause.run.signal.aborted);
          const wake = retryable && data.wake && !session.again.has(data.id) && !causeStopped;
          if (wake) {
            session.again.add(data.id);
            retried.add(data.id);
            if (waking !== undefined) {
              this.#wake(chat, session, data.id, waking);
              if (waking.cause !== undefined) {
                waking.cause.pending.add(data.id);
                this.#itemCause.set(data.id, waking.cause);
              }
            }
          }
          return { data, wake };
        });
        if (retried.size > 0) {
          const kept = stretch.took.filter((item) => !retried.has(item.id));
          stretch.took.splice(0, stretch.took.length, ...kept);
          for (const id of [...stretch.callers.keys()]) if (!kept.some((item) => speakerId(item.from) === id)) stretch.callers.delete(id);
        }
        await record.giveBackSaid(piRun.runKey, piRun.entryIds, reItems, { status: finalStatus, words, stretch: stretch.id, ...(failure !== undefined ? { why: failure } : {}), back: true }).catch((error: unknown) => this.#d.log.warn("Words from a stretch that ended before its first request could not be returned to Pi's inbox.", { key: session.key, stretch: stretch.id, error: errorText(error) }));
      } else if (piRun === undefined && finalStatus === "failed" && stretch.work === undefined && !stretch.stopped && !this.#closed) {
        // Non-Pi fallback retry for `FakeRecord` unit tests.
        this.#again(chat, session, stretch, wakings);
      }
      for (const item of stretch.took) {
        this.#resolveLeadWaiter(item.id, {
          status: stretch.left === true ? "stopped" : finalStatus,
          words,
          ...(failure !== undefined ? { error: failure } : {}),
          ...(outcome?.limit !== undefined ? { limit: outcome.limit } : {}),
          usage: outcome?.usage ?? emptyUsage(),
        });
      }
      if (stretch.left === true) {
        if (own?.retire) this.#hold(chat.user, own.retire());
      } else {
        this.#answer(chat, session, stretch, finalStatus, words, failure, beforeFirst, failureKind);
        this.#pulse();
        const endedRun = own !== undefined ? this.#ownerEnded(own, stretch.ref, outcome ?? { status: "failed", released: false, usage: emptyUsage() }) : Promise.resolve();
        if (own !== undefined) this.#hold(chat.user, endedRun);
        if (turn !== BEFORE_ANY && this.#d.onStretchEnded !== undefined) {
          this.#hold(chat.user, endedRun.then(() => this.#d.onStretchEnded?.(whereScope)));
        }
      }
    }
    return { kind: "answered", by: session.key, stretch: stretch.id, status: ended ?? status, words, ...(failure !== undefined && failure !== "" ? { why: failure } : {}) };
  }

  /** The definition a session runs as: a session kept under a definition's old name keeps its key and its record; its agent is of the definition's new name. */
  async #runsAs(scope: Scope, definition: string): Promise<string> {
    return (await this.#d.guidance(scope).moved?.())?.definition(definition) ?? definition;
  }

  /**
   * Wakes the session again, once, for the words a stretch that failed before its input was laid gave
   * back: each that woke it and was not woken again so before. They leave the stretch's answers, so
   * whoever said them is answered by the stretch that takes them; words woken again once already wait.
   */
  #again(chat: ChatState, session: Session, stretch: Stretch, wakings: ReadonlyMap<string, Waking>): void {
    const again = new Set<string>();
    for (const [id, waking] of wakings) {
      if (session.again.has(id) || (waking.cause !== undefined && (waking.cause.stopped || waking.cause.run.signal.aborted))) continue;
      session.again.add(id);
      again.add(id);
      this.#wake(chat, session, id, waking);
      if (waking.cause !== undefined) {
        waking.cause.pending.add(id);
        this.#itemCause.set(id, waking.cause);
      }
    }
    if (again.size === 0) return;
    const kept = stretch.took.filter((item) => !again.has(item.id));
    stretch.took.splice(0, stretch.took.length, ...kept);
    for (const id of [...stretch.callers.keys()]) if (!kept.some((item) => speakerId(item.from) === id)) stretch.callers.delete(id);
  }

  /**
   * A stretch's agent, made with what the run that woke it lays besides (the turn's writer that stands
   * is laid the turn's prompt, and where its text goes), and that run told once it is made. What was
   * laid is let go here: the stretch's own frame holds nothing of the run that laid it.
   */
  async #make(team: StretchTeam, cause: CauseState | undefined, run: CauseRun, key: SessionKey, start: StretchInput): Promise<MadeStretch | LoopToolResult> {
    const lead = cause?.run.lead;
    const laid = lead?.key === key && team !== lead.team ? undefined : cause?.run.lay?.(key, start);
    const made = await team.make(laid?.input ?? start);
    if ("runner" in made) await laid?.made?.(made.ref, run.trace, made.runner);
    return made;
  }

  /**
   * What holds a stretch run by a run of its own as it begins: while the run that binds it is open (the
   * job whose words woke it, else the turn it is tagged with), whether that run was stopped and the
   * limit its time reached; once its turn's run has ended, for a stretch of that turn's own work
   * (`ofTurn`), how that run ended, where it ended stopped or at its time's limit (`turnEnded`). None
   * for any other once the run that bound it is over: the owner's words and all they wake work on
   * whatever the turn's end, as does what a job's words woke.
   */
  #binding(chat: ChatState, own: OwnerRun, turn: string, ofTurn: boolean): TurnEnd | undefined {
    const bond = own.bound();
    if (bond === undefined) return ofTurn ? chat.over.get(turn) : undefined;
    const timeUp = bond.timeUp();
    return { stopped: bond.stopped(), ...(timeUp !== undefined ? { timeUp } : {}) };
  }

  /** The run of its own a stretch ran in is over with it: its `run_ended`, then its end. What the stretch's words woke is no work of this run's, and goes on. */
  async #ownerEnded(owner: OwnerRun, ref: AgentRef | undefined, outcome: RunOutcome): Promise<void> {
    try {
      if (ref !== undefined) owner.trace.event(ref, undefined, { kind: "run_ended", outcome });
    } finally {
      await owner.end().catch((error: unknown) => this.#d.log.error("A standing session's stretch's run could not be ended.", { run: owner.ids.run, error: errorText(error) }));
    }
  }

  /** What a session plays, by the id its key names, where the host names it. */
  async #plays(scope: Scope, session: Session): Promise<Destination["plays"]> {
    const { definition, plays } = splitKey(session.key);
    if (plays === undefined) return undefined;
    const now = await this.#resolved(scope, definition, plays);
    if (!now || !("key" in now) || now.key !== session.key) return undefined;
    if (now.plays) session.plays = now.plays;
    return now.plays;
  }

  /** A stretch took an item: it no longer wakes, its speaker is answered where it woke the stretch or is waited on, and its cause counts the stretch. */
  #took(chat: ChatState, session: Session, stretch: Stretch, item: InboxItem): void {
    stretch.took.push(item);
    const cause = this.#itemCause.get(item.id);
    this.#unwake(session, item.id, { keepWaiter: true });
    const from = speakerId(item.from);
    if (item.wake) stretch.wokenBy.add(from);
    if (!("owner" in item.from) && item.window === undefined && (item.wake || item.waits === true || this.#waited(chat, item.id))) stretch.callers.set(from, item.from);
    const of = cause ?? (item.cause !== undefined ? this.#causes.get(item.cause.run) : undefined);
    if (of !== undefined) {
      stretch.causes.add(of);
      of.stretches.add(stretch);
    }
    // Owner words taken beside a turn's words switch onward words to an owner-originated cause so sessions woken onward do not stall on a turn that ended at a limit (4.45 (d)).
    if (isOwnerWords(item) && stretch.onwardCause === undefined && stretch.cause.run.ids.job === undefined) {
      const where: Scope & { turn: string } = { user: chat.user, chat: chat.chat, session: stretch.session, turn: stretch.turn };
      stretch.onwardCause = this.#ownCause(this.#d.ids(), where);
    }
  }

  /**
   * A stretch ended: each caller answered once, by the wait on its words where one waits, else by
   * its last words said to it; each member of a window whose words it took counted to that wait.
   * When the piece did not finish (`failed`, `limit`, `stopped`, `cut`), each non-waiting speaker
   * and the turn's lead (where not already notified) are told in one line (`said_failed`).
   */
  #answer(chat: ChatState, session: Session, stretch: Stretch, status: StretchStatus, words: string, failure?: string, givenBack = false, failureKind?: CallFailureKind): void {
    const answer = {
      by: session.key,
      stretch: stretch.id,
      status,
      words,
      ...(failure !== undefined && failure !== "" ? { why: failure } : {}),
      ...(givenBack ? { back: true as const } : {}),
    };
    const scope: Scope = scopeOf(chat.user, chat.chat, stretch.session, stretch.turn);
    const back = new Map<string, Speaker>();
    const waitedSpeakers = new Set<string>();
    for (const item of stretch.took) {
      const fromId = speakerId(item.from);
      if (stretch.waitedItems.has(item.id)) waitedSpeakers.add(fromId);
      if (item.window === undefined) continue;
      // An ordinary wait can have been interrupted and removed before the
      // stretch finishes. Durable waits already have their own reporter.
      if (item.waits && !stretch.waitedItems.has(item.id) && !this.#waited(chat, item.id)) back.set(fromId, item.from);
      for (const waiter of chat.waiters) {
        if (waiter.window !== item.window || !waiter.items.has(item.id)) continue;
        if (waiter.done) {
          if (waiter.from !== fromId) continue;
          back.set(waiter.from, item.from);
          continue;
        }
        if (!waiter.members.has(session.key)) continue;
        waitedSpeakers.add(waiter.from);
        waiter.members.set(session.key, answer);
        if ([...waiter.members.values()].every((one) => one !== undefined)) this.#finish(waiter, { kind: "window", window: item.window, answers: [...waiter.members.values()].map((one) => one!) });
      }
    }
    for (const [id, from] of stretch.callers) {
      const waiting = [...chat.waiters].filter((waiter) => !waiter.done && waiter.from === id && waiter.window === undefined && stretch.took.some((item) => waiter.items.has(item.id)));
      const hasUnwaited = stretch.took.some((item) => speakerId(item.from) === id && !stretch.waitedItems.has(item.id));
      if (waiting.length > 0) waitedSpeakers.add(id);
      if (waiting.length === 0 && hasUnwaited && !stretch.answeredMidPiece.has(id)) back.set(id, from);
      const limit = id === stretch.run?.ids.job ? stretch.firstDenial : undefined;
      for (const waiter of waiting) this.#finish(waiter, { kind: "answered", ...answer, ...(limit !== undefined ? { limit } : {}) });
    }
    if (this.#d.records?.answerDirectParkedSay !== undefined) {
      const run = stretch.about ?? stretch.run?.ids.run;
      const producer = stretch.ref && run ? { agent: stretch.ref, run } : undefined;
      this.#hold(chat.user,
        this.#d.records
          .answerDirectParkedSay(chat.user, chat.chat, { ...answer, ...(producer ? { producer } : {}) })
          .then(async (signaled) => {
            for (const callerKey of signaled) await this.#resumeInterrupted(chat, callerKey, scope, stretch.turn);
          })
          .catch(() => undefined),
      );
    }
    if (this.#d.records?.parkedWaitersOf !== undefined) {
      this.#hold(chat.user,
        this.#d.records
          .parkedWaitersOf(chat.user, chat.chat, session.key)
          .then(async (waiters) => {
            if (waiters.length === 0) return;
            await this.#d.records?.waitForReadyReporters?.(chat.user, chat.chat, session.key);
            for (const callerKey of waiters) await this.#resumeInterrupted(chat, callerKey, scope, stretch.turn);
          })
          .catch(() => undefined),
      );
    }
    const isFailure = status === "failed" || status === "limit" || status === "stopped" || status === "cut";
    if (isFailure && !this.#closed) {
      const onlyAnswers = stretch.took.length > 0 && stretch.took.every((item) => item.answer === true);
      const failNotify = new Set<string>();
      if (!onlyAnswers) {
        for (const item of stretch.took) {
          if ("owner" in item.from || item.answer === true) continue;
          const fromId = speakerId(item.from);
          if (stretch.waitedItems.has(item.id)) {
            waitedSpeakers.add(fromId);
            continue;
          }
          if (fromId === session.key || waitedSpeakers.has(fromId) || stretch.answeredMidPiece.has(fromId)) continue;
          failNotify.add(fromId);
        }
        const leadKey = this.turnLead(scope);
        if (leadKey !== undefined && leadKey !== session.key && !waitedSpeakers.has(leadKey) && !failNotify.has(leadKey) && (status !== "stopped" || !stretch.cause.stopped)) {
          failNotify.add(leadKey);
        }
      }
      if (failNotify.size > 0) {
        const accountFailure = failureKind === "credit" || failureKind === "key";
        const fromRef: AgentRef = stretch.ref ?? { id: `@${session.key}`, definition: session.definition, key: session.key };
        const deliverScope: Scope = scopeOf(chat.user, chat.chat, stretch.session, stretch.turn);
        session.answering += 1;
        this.#hold(chat.user,
          (async () => {
            const delegation = await this.#d.guidance(deliverScope).part("delegation");
            const line =
              delegation?.format === "lines"
                ? delegation.line("said_failed", {
                    to: `@${session.key}`,
                    [status]: true,
                    ...(failure !== undefined && failure !== "" ? { why: failure } : {}),
                    ...(givenBack ? { back: true } : {}),
                  })
                : undefined;
            if (line === undefined || line.trim() === "") return;
            for (const targetId of failNotify) {
              const isLeadAtWork = chat.leads.has(targetId);
              const isHelper = chat.helperConversations.has(targetId);
              await this.#deliver(chat, targetId, {
                scope: deliverScope,
                from: { key: session.key, agent: fromRef },
                text: line,
                attached: [],
                wake: status !== "stopped" && !isHelper && !accountFailure,
                urgent: status !== "stopped" && isLeadAtWork,
                turn: stretch.turn,
                cause: stretch.cause,
                answer: true,
              }).catch((error: unknown) => this.#d.log.error("A standing session's failure notice could not be given.", { key: session.key, to: targetId, error: errorText(error) }));
            }
          })().finally(() => {
            session.answering -= 1;
            this.#rest(chat, session);
            this.#pulse();
            this.#notifyHeard(chat);
          }),
        );
      }
      return;
    }
    const ref = stretch.ref;
    if (ref === undefined || words.trim() === "") return;
    const deliverScope: Scope = scopeOf(chat.user, chat.chat, stretch.session, stretch.turn);
    for (const id of back.keys()) {
      session.answering += 1;
      session.replyingTo.set(id, (session.replyingTo.get(id) ?? 0) + 1);
      this.#hold(chat.user,
        this.#deliver(chat, id, { scope: deliverScope, from: { key: session.key, agent: ref }, text: words, attached: [], wake: false, urgent: false, turn: stretch.turn, cause: stretch.cause, answer: true })
          .catch((error: unknown) => this.#d.log.error("A standing session's last words could not be given back to whoever spoke to it.", { key: session.key, to: id, error: errorText(error) }))
          .finally(() => {
            const left = session.replyingTo.get(id)! - 1;
            if (left) session.replyingTo.set(id, left);
            else session.replyingTo.delete(id);
            session.answering -= 1;
            this.#rest(chat, session);
            this.#pulse();
            this.#notifyHeard(chat);
          }),
      );
    }
  }

  away(user: string, chat: string, agent: AgentRef): (() => Promise<void>) | undefined {
    const stretch = agent.key === undefined ? undefined : this.#chats.get(chatKey(user, chat))?.sessions.get(agent.key)?.stretch;
    return stretch?.ref?.id === agent.id ? stretch.place?.away() : undefined;
  }

  limit(scope: Scope, hit: LimitHit): void {
    for (const stretch of this.#tagged(scope)) stretch.runner?.limit(hit);
  }

  turnEnded(scope: Scope, end: TurnEnd): void {
    if (scope.turn === undefined) return;
    const chat = this.#chat(scope.user, scope.chat);
    chat.over.set(scope.turn, end);
    while (chat.over.size > 64) {
      const oldest = chat.over.keys().next().value;
      if (oldest === undefined) break;
      chat.over.delete(oldest);
    }
  }

  /** Open the same standing record that will accept the turn's wake. */
  async openLead(scope: Scope, key: SessionKey) {
    const records = this.#d.records;
    const { user, chat } = scope;
    if (!records?.ensureConversation || !chat) throw new Error("forbidden");
    const open = async () => {
      const record = await this.#session(this.#chat(user, chat), key).record;
      const conversation = await records.ensureConversation!(user, chat, key);
      return { key, session: record.session, conversation };
    };
    return this.retirement ? this.retirement.admissions.use(user, chat, [key], open) : open();
  }

  /** Wakes a standing lead session for a turn (`4.45 (a)`): delivers the turn's message under the turn's cause and resolves when the stretch ends. */
  wakeLead(wake: { scope: Scope & { turn: string }; key: SessionKey; text: string; cause: CauseHandle; purpose?: string; resume?: boolean }): Promise<{ item: string; done: Promise<{ status: StretchStatus; words: string; error?: string; limit?: LimitHit; usage: Usage }> }> {
    return accounted(this.#d.activity, wake.scope.user, "uncheckpointed", () => this.#wakeLead(wake));
  }

  async #wakeLead(wake: Parameters<Standing["wakeLead"]>[0]): ReturnType<Standing["wakeLead"]> {
    const run = () => this.#admittedWakeLead(wake);
    return this.retirement ? this.retirement.admissions.use(wake.scope.user, wake.scope.chat, [wake.key], run) : run();
  }

  async #admittedWakeLead(wake: { scope: Scope & { turn: string }; key: SessionKey; text: string; cause: CauseHandle; purpose?: string; resume?: boolean }): Promise<{ item: string; done: Promise<{ status: StretchStatus; words: string; error?: string; limit?: LimitHit; usage: Usage }> }> {
    const chat = this.#chat(wake.scope.user, wake.scope.chat);
    const register = () => {
      chat.over.delete(wake.scope.turn);
      chat.turnLead.set(wake.scope.turn, wake.key);
      chat.lastLead = wake.key;
    };
    const cause = this.#causes.get(wake.cause.ids.run);

    if (this.#d.records !== undefined) {
      const session = this.#session(chat, wake.key);
      const record = await session.record;
      const restartRun = session.stretch === undefined ? await record.fromRestart?.() : undefined;
      if (restartRun !== undefined) {
        const placed = await record.generationSaid?.(restartRun);
        // Only the turn's own placed wake proves the intent. A later steer, a job or a
        // peer on this turn cannot stand in for it. Leave the original work parked on
        // mismatch, before claiming any peer or admitting another copy of the prompt.
        const items = placed?.map((one) => one.data) ?? [];
        const lead = items.find(leadWake);
        if (
          wake.resume !== true || !placed || !cause || !lead || lead.to !== wake.key ||
          lead.session !== wake.scope.session || lead.turn !== wake.scope.turn || lead.cause?.turn !== wake.scope.turn ||
          items.some((item) => item.cause?.job !== undefined) || !samePurpose(items, lead, wake.purpose)
        ) {
          this.#rest(chat, session);
          return { item: lead?.id ?? this.#d.ids(), done: Promise.resolve({ status: "failed", words: "", usage: emptyUsage() }) };
        }
        register();
        // First resume any peer standing sessions on this chat that have surviving parked runs for this turn
        // (e.g. `@gm` or `@director` that the standing lead was parked waiting on when orderly close hit).
        const allRestartRuns = (await this.#d.records.standingRestartRuns?.(chat.user, chat.chat)) ?? [];
        const seenPeers = new Set<SessionKey>([wake.key]);
        for (const peer of allRestartRuns) {
          if (seenPeers.has(peer.key)) continue;
          seenPeers.add(peer.key);
          const peerSession = this.#session(chat, peer.key);
          if (peerSession.stretch !== undefined || peerSession.claimed.has(String(peer.runKey))) continue;
          const peerRecord = await peerSession.record;
          const peerPlaced = await peerRecord.generationSaid?.(peer.runKey);
          // A peer keeps its own purpose. Neither another lead nor a job belongs to this wake.
          if (!peerPlaced || peerPlaced.some(({ data }) => data.cause?.job !== undefined || leadWake(data))) continue;
          const peerWake = peerPlaced.find(({ data }) => data.wake && data.cause !== undefined)?.data;
          if (!peerWake || peerWake.cause?.turn !== wake.scope.turn || peerWake.turn !== wake.scope.turn || peerWake.session !== wake.scope.session || peerWake.to !== peer.key) continue;
          this.#resumeTurnRun(chat, peerSession, peer.runKey, {
            scope: wake.scope,
            cause,
            placed: peerPlaced,
          });
        }

        // Now resume the standing lead's own surviving parked run without admitting a duplicate user message.
        const waitId = lead.id;
        const { promise, resolve } = Promise.withResolvers<{ status: StretchStatus; words: string; error?: string; limit?: LimitHit; usage: Usage }>();
        this.#leadWaiters.set(waitId, resolve);
        this.#resumeTurnRun(chat, session, restartRun, {
          scope: wake.scope,
          cause,
          placed,
          leadWaiterId: waitId,
        });
        return { item: waitId, done: promise };
      }
    }

    register();
    const itemId = this.#d.ids();
    const { promise, resolve } = Promise.withResolvers<{ status: StretchStatus; words: string; error?: string; limit?: LimitHit; usage: Usage }>();
    this.#leadWaiters.set(itemId, resolve);
    try {
      const given = await this.#toSession(
        chat,
        wake.key,
        {
          id: itemId,
          scope: wake.scope,
          from: { owner: true },
          text: wake.text,
          attached: [],
          wake: true,
          urgent: false,
          turn: wake.scope.turn,
          ...(wake.purpose !== undefined ? { purpose: wake.purpose } : {}),
          ...(cause !== undefined ? { cause } : {}),
        },
        false,
        undefined,
      );
      if (!given) throw new Error("no-session");
      if (given.id !== itemId) {
        this.#leadWaiters.delete(itemId);
        this.#leadWaiters.set(given.id, resolve);
      }
      return { item: given.id, done: promise };
    } catch (error) {
      this.#leadWaiters.delete(itemId);
      throw error;
    }
  }

  /** Takes up a surviving `#fromRestart` run on `session` for a resumed standing-lead turn (or one of its parked peer sessions). */
  #resumeTurnRun(
    chat: ChatState,
    session: Session,
    runKey: SubmissionId,
    options: {
      scope: Scope & { turn: string };
      cause: CauseState;
      placed: { submissionId: SubmissionId; entryId: EntryId; data: SaidData }[];
      leadWaiterId?: string;
    },
  ): void {
    const id = String(runKey);
    if (this.#closed || session.claimed.has(id)) {
      if (options.leadWaiterId !== undefined) this.#resolveLeadWaiter(options.leadWaiterId, { status: "stopped" });
      return;
    }
    session.claimed.add(id);
    session.activeGenerations += 1;
    const prev = session.tail;
    const next = outsideCall(() =>
      prev
        .catch(() => undefined)
        .then(async () => {
          if (this.#closed) {
            if (options.leadWaiterId !== undefined) this.#resolveLeadWaiter(options.leadWaiterId, { status: "stopped" });
            return;
          }
          const dataList = options.placed.map((one) => one.data);
          const items = dataList.map(inboxItemOf);
          const entryIds = options.placed.map((one) => one.entryId);
          const done = await this.#stretch(
            chat,
            session,
            { turn: options.scope.turn, session: options.scope.session, cause: options.cause },
            { runKey, items, entryIds, data: dataList, resume: true },
          );
          if (options.leadWaiterId !== undefined) {
            this.#resolveLeadWaiter(options.leadWaiterId, {
              status: done.kind === "answered" ? (done.status as StretchStatus) : "stopped",
              words: done.kind === "answered" ? done.words : "",
              ...(done.kind === "answered" && done.why !== undefined ? { error: done.why } : {}),
            });
          }
        })
        .catch((error: unknown) => {
          if (this.#closed) {
            if (options.leadWaiterId !== undefined) this.#resolveLeadWaiter(options.leadWaiterId, { status: "stopped" });
            return;
          }
          const why = errorText(error);
          this.#d.log.error("A standing session's resumed piece could not be taken up.", { user: chat.user, chat: chat.chat, key: session.key, error: why });
          if (options.leadWaiterId !== undefined) {
            this.#resolveLeadWaiter(options.leadWaiterId, { status: "failed", error: why });
          }
        })
        .finally(() => {
          session.activeGenerations -= 1;
          this.#rest(chat, session);
          this.#pulse();
          this.#notifyHeard(chat);
        }),
    );
    session.tail = next;
    NO_RUN(() => this.#hold(chat.user, next));
  }

  /** Takes up a surviving parked Pi generation of a standing job after a restart (`4.45 (c)`). */
  resumeJobStretch(resume: { scope: Scope & { chat: string }; key: SessionKey; runKey: SubmissionId; cause: CauseHandle; purpose?: string; leave?: string[]; signal?: AbortSignal }): Promise<SayAnswer> {
    return accounted(this.#d.activity, resume.scope.user, "uncheckpointed", () => this.#resumeJobStretch(resume));
  }

  async #resumeJobStretch(resume: Parameters<Standing["resumeJobStretch"]>[0]): ReturnType<Standing["resumeJobStretch"]> {
    const run = () => this.#admittedResumeJobStretch(resume);
    return this.retirement ? this.retirement.admissions.use(resume.scope.user, resume.scope.chat, [resume.key], run) : run();
  }

  async #admittedResumeJobStretch(resume: { scope: Scope & { chat: string }; key: SessionKey; runKey: SubmissionId; cause: CauseHandle; purpose?: string; leave?: string[]; signal?: AbortSignal }): Promise<SayAnswer> {
    if (this.#closed) return { kind: "off", why: "stopped" };
    const chat = this.#chat(resume.scope.user, resume.scope.chat);
    const session = this.#session(chat, resume.key);
    const cause = this.#causes.get(resume.cause.ids.run);
    const stopped = (): boolean => resume.signal?.aborted === true || cause?.stopped === true || cause?.run.signal.aborted === true;
    if (stopped()) {
      await this.#d.records?.stopParked(chat.user, chat.chat, session.key);
      return { kind: "off", why: "stopped" };
    }
    const id = String(resume.runKey);
    if (session.claimed.has(id)) return { kind: "off", why: "stopped" };
    session.claimed.add(id);
    session.activeGenerations += 1;
    const { promise, resolve } = Promise.withResolvers<SayAnswer>();
    const onAbort = (): void => {
      if (cause !== undefined) this.#stopCause(cause);
      else if (session.stretch !== undefined) this.#stopStretch(session.stretch);
    };
    resume.signal?.addEventListener("abort", onAbort, { once: true });
    const prev = session.tail;
    const next = outsideCall(() =>
      prev
        .catch(() => undefined)
        .then(async () => {
          if (this.#closed) {
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          if (stopped()) {
            await this.#d.records?.stopParked(chat.user, chat.chat, session.key);
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          const record = await session.record;
          if (this.#closed) {
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          if (stopped()) {
            await this.#d.records?.stopParked(chat.user, chat.chat, session.key);
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          const placed = await record.generationSaid?.(resume.runKey);
          if (this.#closed) {
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          if (stopped()) {
            await this.#d.records?.stopParked(chat.user, chat.chat, session.key);
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          const dataList = placed?.map((one) => one.data) ?? [];
          // A conversation key alone does not establish which job owns its parked run.
          const job = cause?.run.ids.job;
          const waker = dataList.find((item) => item.wake && item.cause?.job !== undefined);
          if (
            !placed || job === undefined || cause?.run.own !== resume.key || waker?.cause?.job !== job ||
            waker.to !== resume.key || waker.session !== resume.scope.session || waker.cause.turn !== resume.scope.turn ||
            (resume.scope.turn !== undefined && waker.turn !== resume.scope.turn) ||
            dataList.some(leadWake) || !samePurpose(dataList, waker, resume.purpose)
          ) {
            resolve({ kind: "answered", by: session.key, stretch: "", status: "failed", words: "" });
            return;
          }
          const items = dataList.map(inboxItemOf);
          const entryIds = placed.map((one) => one.entryId);
          const done = await this.#stretch(chat, session, { turn: waker.turn, session: resume.scope.session, cause }, { runKey: resume.runKey, items, entryIds, data: dataList, resume: true });
          resolve(done);
        })
        .catch((error: unknown) => {
          if (this.#closed) {
            resolve({ kind: "off", why: "stopped" });
            return;
          }
          this.#d.log.error("A standing job's resumed piece could not be taken up.", { user: chat.user, chat: chat.chat, key: session.key, error: errorText(error) });
          resolve({ kind: "answered", by: session.key, stretch: "", status: "failed", words: errorText(error) });
        })
        .finally(() => {
          resume.signal?.removeEventListener("abort", onAbort);
          session.activeGenerations -= 1;
          this.#rest(chat, session);
          this.#pulse();
          this.#notifyHeard(chat);
        }),
    );
    session.tail = next;
    NO_RUN(() => this.#hold(chat.user, next));
    return promise;
  }

  /** Leaves an active stretch parked in its database on orderly close (`4.45 (c)`). */
  async leaveStretch(user: string, chatId: string, key: SessionKey): Promise<boolean> {
    const run = () => this.#admittedLeaveStretch(user, chatId, key);
    return this.retirement ? this.retirement.admissions.use(user, chatId, [key], run) : run();
  }

  async #admittedLeaveStretch(user: string, chatId: string, key: SessionKey): Promise<boolean> {
    const chat = this.#chats.get(chatKey(user, chatId));
    const session = chat?.sessions.get(key);
    const stretch = session?.stretch;
    if (session === undefined || stretch === undefined || stretch.work === undefined || stretch.stopped) return false;
    if (stretch.left === true) return true;
    stretch.left = true;
    const record = await session.record;
    await record.leave(stretch.id);
    return true;
  }

  /** Whether `stretch` is owed work (`purpose === "owed"` or an owed job's own session stretch). */
  #isOwedStretch(stretch: Stretch | undefined): boolean {
    if (stretch === undefined) return false;
    if (stretch.purpose === "owed") return true;
    return stretch.cause.run.owed === true && (stretch.cause.run.own === undefined || stretch.key === stretch.cause.run.own);
  }

  /** Whether a queued waking item on `session` is owed work. */
  #isOwedWaking(session: Session, waking: Waking): boolean {
    if (waking.purpose === "owed") return true;
    return waking.cause?.run.owed === true && (waking.cause.run.own === undefined || session.key === waking.cause.run.own);
  }

  /** Stops live or parked pieces tagged with `turn` (all, or only owed work when `only: "owed"`), immediately or before their next request (`4.45 (d)`). */
  async stopTurn(user: string, chatId: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean> {
    const run = () => this.#admittedStopTurn(user, chatId, turn, options);
    return this.retirement ? this.retirement.admissions.use(user, chatId, [], run) : run();
  }

  async #admittedStopTurn(user: string, chatId: string, turn: string, options?: { only?: "owed"; atNextRequest?: boolean }): Promise<boolean> {
    const atNext = options?.atNextRequest === true;
    const onlyOwed = options?.only === "owed";
    let hit = false;
    const durableOptions = { excludeJobs: false, ...(onlyOwed ? { only: "owed" as const } : {}) };
    // Disarm matching queued waking `rph.said` submissions BEFORE aborting active stretches so Pi Durable does not spawn follow-up waves.
    if (!atNext && this.#d.records?.disarmTurnSaid !== undefined) {
      if (await this.#d.records.disarmTurnSaid(user, chatId, turn, durableOptions)) hit = true;
    }
    if (!atNext && !onlyOwed) {
      this.turnEnded({ user, chat: chatId, session: "", turn }, { stopped: true });
      for (const cause of this.#causes.values()) {
        if (cause.run.scope.user === user && cause.run.scope.chat === chatId && cause.run.ids.turn === turn) {
          cause.stopped = true;
        }
      }
    } else if (!atNext && onlyOwed) {
      for (const cause of this.#causes.values()) {
        if (cause.run.scope.user === user && cause.run.scope.chat === chatId && cause.run.ids.turn === turn && cause.run.owed === true) {
          cause.stopped = true;
        }
      }
    }
    const chat = this.#chats.get(chatKey(user, chatId));
    const owedSessions = new Set<SessionKey>();
    if (chat !== undefined) {
      for (const session of [...chat.sessions.values()]) {
        const stretch = session.stretch;
        if (stretch !== undefined && stretch.turn === turn) {
          if (!onlyOwed || this.#isOwedStretch(stretch)) {
            hit = true;
            if (onlyOwed) owedSessions.add(session.key);
            this.#stopStretch(stretch, atNext);
          }
        }
      }
      if (!atNext) {
        for (const helper of chat.asyncHelpers) {
          if (helper.turn !== turn) continue;
          if (onlyOwed && helper.owed !== true) continue;
          hit = true;
          helper.stop();
        }
        for (const session of [...chat.sessions.values()]) {
          for (const [id, waking] of [...session.waking]) {
            if (waking.turn !== turn) continue;
            if (onlyOwed && !this.#isOwedWaking(session, waking)) continue;
            hit = true;
            if (onlyOwed) owedSessions.add(session.key);
            this.#unwake(session, id);
          }
          this.#rest(chat, session);
        }
      }
    }
    if (!atNext) {
      if (!onlyOwed && this.#d.records?.abortTurnHelpers !== undefined) {
        await this.#d.records.abortTurnHelpers(user, chatId, turn);
      } else if (onlyOwed && this.#d.records?.abortSessionHelpers !== undefined) {
        for (const key of owedSessions) await this.#d.records.abortSessionHelpers(user, chatId, key);
      }
      if (this.#d.records?.stopTurnParked !== undefined) {
        if (await this.#d.records.stopTurnParked(user, chatId, turn, durableOptions)) hit = true;
      }
    }
    if (hit) this.#pulse();
    return hit;
  }

  /** Whether any in-memory stretch, async helper, or waking item in `chatId` is still active for `turn`. */
  hasActiveForTurn(user: string, chatId: string, turn: string): boolean {
    const chat = this.#chats.get(chatKey(user, chatId));
    if (chat === undefined) return false;
    for (const helper of chat.asyncHelpers) if (helper.turn === turn) return true;
    for (const session of chat.sessions.values()) {
      if (session.stretch?.turn === turn) return true;
      for (const waking of session.waking.values()) if (waking.turn === turn) return true;
    }
    return false;
  }

  /** Releases per-turn in-memory structures once a turn has completely settled (`4.45 (d)`). */
  forgetTurn(user: string, chatId: string, turn: string): void {
    const chat = this.#chats.get(chatKey(user, chatId));
    if (chat === undefined) return;
    chat.turnLead.delete(turn);
    for (const [win, lines] of [...chat.windows]) {
      const kept = lines.filter((line) => line.turn !== turn);
      if (kept.length === 0) chat.windows.delete(win);
      else if (kept.length !== lines.length) chat.windows.set(win, kept);
    }
    while (chat.over.size > 64) {
      const oldest = chat.over.keys().next().value;
      if (oldest === undefined) break;
      chat.over.delete(oldest);
    }
    while (chat.helperConversations.size > 128) {
      const oldest = chat.helperConversations.keys().next().value;
      if (oldest === undefined) break;
      chat.helperConversations.delete(oldest);
    }
  }

  cold(user: string, chat: string, key: SessionKey): boolean {
    const stretch = this.#chats.get(chatKey(user, chat))?.sessions.get(key)?.stretch;
    if (stretch === undefined) return false;
    stretch.cold = true;
    return true;
  }

  /** The stretches of a chat at work now tagged with `scope.turn`, but those a job's words woke (its own work, with its own limits, stop and hold). */
  #tagged(scope: Pick<Scope, "user" | "chat" | "turn">): Stretch[] {
    const chat = scope.turn === undefined ? undefined : this.#chats.get(chatKey(scope.user, scope.chat));
    return [...(chat?.sessions.values() ?? [])].flatMap((session) => {
      const stretch = session.stretch;
      return stretch !== undefined && stretch.turn === scope.turn && stretch.cause.run.ids.job === undefined ? [stretch] : [];
    });
  }

  // ---------------------------------------------------------------- causes

  cause(run: CauseRun): CauseHandle {
    return (this.#causes.get(run.ids.run) ?? this.#causeOfRun(run)).handle;
  }

  #causeOfRun(run: CauseRun): CauseState {
    const handle: CauseHandle = {
      ids: run.ids,
      settled: () => this.#settled(state),
      stop: () => this.#stopCause(state),
      stopAtNextRequest: () => this.#stopCause(state, { atNextRequest: true }),
      limit: (hit) => this.#limitCause(state, hit),
      ended: () => this.#thin(state),
    };
    const state: CauseState = { run, handle, pending: new Set(), stretches: new Set(), nth: new Map(), stopped: false };
    this.#causes.set(run.ids.run, state);
    if (run.signal.aborted) state.stopped = true;
    else run.signal.addEventListener("abort", () => this.#stopCause(state), { once: true });
    return state;
  }

  /** The cause of a stretch the owner's words woke, made with it: its own run's id, scope and turn, and nothing else of a run, so it stands whether or not that run can be made. */
  #ownCause(run: string, where: Scope & { turn: string }): CauseState {
    const { turn, ...root } = where;
    return this.#causeOfRun({ ids: { run, ...(turn !== BEFORE_ANY ? { turn } : {}) }, scope: turn !== BEFORE_ANY ? where : root, signal: new AbortController().signal });
  }

  /** A limit of its run's that is no agent's own (a job's time) ends each stretch it began at that limit. */
  #limitCause(state: CauseState, hit: LimitHit): void {
    for (const stretch of state.stretches) if (stretch.cause === state) stretch.runner?.limit(hit);
  }

  /** Its run has ended: the cause keeps its ids, its scope, its signal and whether it tags, for the words that still carry it, and nothing else of the run; once no stretch or waking item holds it, it is evicted. */
  #thin(state: CauseState): void {
    const { ids, scope, signal, tags, owed, own } = state.run;
    state.run = { ids, scope, signal, ...(tags === true ? { tags } : {}), ...(owed === true ? { owed } : {}), ...(own !== undefined ? { own } : {}) };
    state.ended = true;
    this.#pruneCause(state);
  }

  #pruneCause(state: CauseState): void {
    if (state.ended === true && state.stretches.size === 0 && state.pending.size === 0) {
      this.#causes.delete(state.run.ids.run);
    }
  }

  async #settled(state: CauseState): Promise<void> {
    for (;;) {
      const changed = this.#changed.promise;
      if (state.stretches.size === 0 && (state.stopped || state.pending.size === 0)) return;
      await changed;
    }
  }

  #stopCause(state: CauseState, options?: { atNextRequest?: boolean }): void {
    const atNext = options?.atNextRequest === true;
    if (!atNext) state.stopped = true;
    const ownOnly = state.run.owed === true ? state.run.own : undefined;
    for (const stretch of state.stretches) {
      if (stretch.cause !== state) continue;
      if (ownOnly !== undefined && stretch.key !== ownOnly) continue;
      this.#stopStretch(stretch, atNext);
    }
    // A turn's stop reaches every stretch tagged with its turn, whoever woke it.
    const { scope } = state.run;
    if (!atNext && state.run.tags === true && scope.chat !== undefined) {
      const turn = state.run.ids.turn;
      for (const stretch of this.#tagged({ user: scope.user, chat: scope.chat, ...(turn !== undefined ? { turn } : {}) })) {
        this.#stopStretch(stretch);
      }
      if (turn !== undefined) {
        const chat = this.#chats.get(chatKey(scope.user, scope.chat));
        for (const helper of chat?.asyncHelpers ?? []) if (helper.turn === turn) helper.stop();
        if (this.#d.records?.abortTurnHelpers !== undefined) this.#hold(scope.user, this.#d.records.abortTurnHelpers(scope.user, scope.chat, turn).catch(() => undefined));
      }
    }
    if (ownOnly === undefined && !atNext) {
      for (const item of [...state.pending]) {
        for (const chat of this.#chats.values()) {
          for (const session of [...chat.sessions.values()]) {
            if (!session.waking.has(item)) continue;
            this.#unwake(session, item);
            this.#rest(chat, session);
          }
        }
      }
    }
    this.#pruneCause(state);
    this.#pulse();
  }

  #stopStretch(stretch: Stretch, atNextRequest = false): void {
    if (atNextRequest && stretch.work !== undefined) {
      stretch.work.stopAtNextRequest?.();
      stretch.team?.stopAtNextRequest?.();
      return;
    }
    stretch.stopped = true;
    stretch.halt.abort();
    stretch.work?.stop();
  }

  // ---------------------------------------------------------------- the lead

  lead(scope: Scope & { turn: string }, ref: AgentRef, runner: AgentRunner, cause: CauseHandle, conversation?: ConversationId): { waiting(): Promise<Heard[]>; end(): void } {
    const chat = this.#chat(scope.user, scope.chat);
    chat.over.delete(scope.turn);
    const key = ref.key ?? ref.definition;
    this.retirement?.admissions.check(scope.user, scope.chat, key);
    const lead: Lead = { key, ref, runner, cause: this.#causes.get(cause.ids.run), scope, ...(conversation !== undefined ? { conversation } : {}) };
    chat.leads.set(key, lead);
    chat.turnLead.set(scope.turn, key);
    chat.lastLead = key;
    this.#pulse();
    return {
      waiting: async () => {
        const line = this.#lineOf(chat, scope.session, scope.turn);
        const out: { heard: Heard; wake: boolean }[] = [];
        // One-time read/cleanup of any pre-patch legacy host-store lead inbox items.
        const store = this.#d.store;
        const legacy = storedWords(await store.get({ user: chat.user }, leadInbox(chat.chat, key)));
        if (legacy.length > 0) {
          const places = await line(legacy.map((word) => word.turn));
          const taken = legacy.filter((_, at) => places[at] !== null);
          if (taken.length > 0) {
            const ids = new Set(taken.map((word) => word.item));
            await this.#update({ user: chat.user }, leadInbox(chat.chat, key), (current) => {
              const left = storedWords(current).filter((word) => !ids.has(word.item));
              return left.length > 0 ? (left as unknown as JsonValue) : undefined;
            });
            for (const { wake, ...heard } of taken) out.push({ heard, wake });
          }
        }
        // Read queued `rph.said` items from `lead:<key>` on the chat's seat (Pi Durable inbox).
        const records = this.#d.records;
        if (records?.queuedOn !== undefined) {
          const queued = await records.queuedOn(chat.user, chat.chat, `lead:${key}`);
          if (queued.length > 0) {
            const places = await line(queued.map((one) => one.data.turn));
            const taken = queued.filter((_, at) => places[at] !== null && places[at] !== undefined);
            if (taken.length > 0) {
              await records.withdrawOn?.(chat.user, chat.chat, taken.map((one) => one.submissionId));
              for (const one of taken) out.push({ heard: heardOfSaid(one.data), wake: one.data.wake });
            }
          }
        }
        for (const { heard, wake } of out) lead.cause?.run.trace?.event(ref, undefined, heardEvent(heard, wake, "start"));
        return out.map(({ heard }) => heard);
      },
      end: () => {
        if (chat.leads.get(key) !== lead) return;
        chat.leads.delete(key);
        for (const waiter of chat.waiters) if (!waiter.done && waiter.target === key && waiter.window === undefined) this.#finish(waiter, { kind: "off", why: "left" });
        const records = this.#d.records;
        if (records?.answerDirectParkedSay !== undefined) this.#hold(chat.user, records.answerDirectParkedSay(chat.user, chat.chat, { by: key, off: "left" }).catch(() => undefined));
        if (lead.conversation !== undefined && records?.queuedOn !== undefined && records.admitOn !== undefined) {
          const conv = lead.conversation;
          this.#hold(chat.user,
            (async () => {
              const left = await records.queuedOn!(chat.user, chat.chat, conv);
              if (left.length === 0) return;
              await records.withdrawOn?.(chat.user, chat.chat, left.map((one) => one.submissionId));
              for (const one of left) {
                await records.admitOn!(chat.user, chat.chat, `lead:${key}`, one.data, { passive: true, requestId: `keep:${one.data.id}` });
              }
            })().catch((error: unknown) => this.#d.log.error("Words said to a lead its run did not hear could not be kept for its next run.", { chat: chat.chat, key, error: errorText(error) })),
          );
        } else {
          const boxKey = mailKey(chat, key);
          const left = this.#fakeMail.get(boxKey);
          this.#fakeMail.delete(boxKey);
          if (left !== undefined && left.length > 0) {
            const kept = left.map(({ heard, wake }) => ({ ...heard, wake }));
            this.#hold(chat.user,
              this.#update({ user: chat.user }, leadInbox(chat.chat, key), (current) => [...storedWords(current), ...kept] as unknown as JsonValue)
                .catch((error: unknown) => this.#d.log.error("Words said to a lead its run did not hear could not be kept for its next run.", { chat: chat.chat, key, error: errorText(error) })),
            );
          }
        }
        this.#pulse();
      },
    };
  }

  // ---------------------------------------------------------------- places, views, controls

  chatPlaces(user: string, chat: string, size: number): PlaceLine {
    const state = this.#chat(user, chat);
    if (state.places === undefined) state.places = new PlaceLine(size);
    else if (state.places.size !== size) state.places.resize(size);
    return state.places;
  }

  readerPlaces(user: string, chat: string, size: number): PlaceLine {
    const state = this.#chat(user, chat);
    if (state.readerPlaces === undefined) state.readerPlaces = new PlaceLine(size);
    else if (state.readerPlaces.size !== size) state.readerPlaces.resize(size);
    return state.readerPlaces;
  }

  /** Each of the chat's sessions as its record stands, read and not held: one this process does not hold now is opened for the read and let go after it; `live` only for one at work, waited on, or being given words now. */
  async views(user: string, chat: string): Promise<StandingView[]> {
    const run = () => this.#admittedViews(user, chat);
    return this.retirement ? this.retirement.admissions.use(user, chat, [], run) : run();
  }

  /** Like views, make the persisted key known to pause even before its first stretch here. */
  controlState(user: string, chat: string, key: string) {
    this.retirement?.admissions.check(user, chat, key);
    const state = this.#chat(user, chat);
    state.known.add(key);
    return this.#stateOf(user, chat, key, state.sessions.get(key));
  }

  async #admittedViews(user: string, chat: string): Promise<StandingView[]> {
    if (this.#d.records === undefined) return [];
    const state = this.#chat(user, chat);
    const known = await this.#keys(user, chat);
    // The chat's line at its head, asked in its newest scene's session: a host keeps its chat's turns by the sessions it was asked them in. Where no scene of the chat is known (a process that has played no turn), in each session's own root, so that no host is asked with an empty id.
    const at = (await this.#d.head(user, chat)).session;
    // Each named by the definition it runs as; a session kept under a name its definition moved from keeps its key. The names that moved are asked where the line is: in the head's session, else in each session's own root.
    const headMoves = at !== "" ? await this.#d.guidance({ user, chat, session: at }).moved?.() : undefined;
    const out: StandingView[] = [];
    for (const [key, about] of Object.entries(known)) {
      state.known.add(key);
      // A session whose database cannot be opened is listed from what this process knows of it, with why; it never fails the list.
      let read: { session: string; stretches: StretchRecord[]; waiting: InboxItem[]; line: LineOf };
      let unkept: SeatUnkept | undefined;
      try {
        read = await this.#read(state, key, async (record) => {
          const line = this.#lineOf(state, at !== "" ? at : record.session, undefined);
          const [stretches, waiting, uncarried] = await Promise.all([record.stretches(), record.waiting(line), record.uncarried?.()]);
          // Its earlier build's record, not carried yet: listed with why, from what its chat's database holds of it.
          if (uncarried !== undefined) unkept = uncarried;
          return { session: record.session, stretches, waiting, line };
        });
      } catch (error) {
        if (failedOpen(error) === undefined && !(error instanceof SeatCarryPending)) throw error;
        unkept = unkeptOf(error);
        const session = this.#d.records.sessionOf(key);
        read = { session, stretches: [], waiting: [], line: this.#lineOf(state, at !== "" ? at : session, undefined) };
      }
      const { session, stretches, waiting, line } = read;
      const turns = [...new Set(stretches.map((stretch) => stretch.turn))];
      const placed = turns.length > 0 ? await line(turns) : [];
      const placeMap = new Map<string, number>();
      turns.forEach((turn, idx) => {
        const p = placed[idx];
        if (p !== null && p !== undefined) placeMap.set(turn, p);
      });
      const byId = new Map(stretches.map((stretch) => [stretch.id, stretch]));
      let last: { stretch: StretchRecord; place: number } | undefined;
      for (const stretch of stretches) {
        if (stretch.status === "working") continue;
        const place = effectivePlace(stretch, placeMap, byId);
        if (place === undefined) continue;
        if (last === undefined || place > last.place || (place === last.place && stretch.began >= last.stretch.began)) last = { stretch, place };
      }
      const words = waiting.filter((item) => item.wake).length;
      const newest = last?.stretch;
      // As it stands once the read is done: it may have been woken meanwhile.
      const held = state.sessions.get(key);
      const moves = at !== "" ? headMoves : await this.#d.guidance({ user, chat, session }).moved?.();
      out.push({
        key,
        session,
        definition: moves?.definition(about.definition) ?? about.definition,
        ...(about.plays !== undefined ? { plays: about.plays } : {}),
        state: this.#stateOf(user, chat, key, held),
        stretches: stretches.length,
        ...(newest !== undefined
          ? { last: { stretch: newest.id, turn: newest.turn, ...("job" in newest.cause && newest.cause.job !== undefined ? { job: newest.cause.job } : {}), status: newest.status, began: newest.began, ...(newest.ended !== undefined ? { ended: newest.ended } : {}), usage: newest.usage ?? emptyUsage(), words: newest.words ?? "", ...(newest.error !== undefined ? { error: newest.error } : {}) } }
          : {}),
        ...(newest?.window !== undefined ? { window: newest.window } : {}),
        waiting: { words, payloads: waiting.length - words },
        ...(held !== undefined && this.#busy(state, held) ? { live: true as const } : {}),
        ...(unkept !== undefined ? { unkept } : {}),
      });
    }
    return out;
  }

  async stretches(user: string, chat: string, turn: string): Promise<StretchView[]> {
    const run = () => this.#admittedStretches(user, chat, turn);
    return this.retirement ? this.retirement.admissions.use(user, chat, [], run) : run();
  }

  async #admittedStretches(user: string, chat: string, turn: string): Promise<StretchView[]> {
    if (this.#d.records === undefined) return [];
    const state = this.#chat(user, chat);
    const out: StretchView[] = [];
    for (const key of Object.keys(await this.#keys(user, chat))) {
      for (const stretch of await this.#read(state, key, (record) => record.stretches())) {
        if (stretch.turn !== turn) continue;
        out.push({ key, stretch: stretch.id, turn: stretch.turn, cause: stretch.cause, status: stretch.status, began: stretch.began, ...(stretch.ended !== undefined ? { ended: stretch.ended } : {}), ...(stretch.error !== undefined ? { error: stretch.error } : {}) });
      }
    }
    return out;
  }

  /** Reads a session's record: the one this process holds, or one opened for the read alone and let go after it, so a look holds nothing. */
  async #read<T>(state: ChatState, key: SessionKey, read: (record: SessionRecord) => Promise<T>): Promise<T> {
    const held = state.sessions.get(key);
    if (held !== undefined) return read(await held.record);
    const records = this.#d.records!;
    const scope: Scope = { user: state.user, chat: state.chat, session: records.sessionOf(key) };
    const record = await records.open(scope, key);
    try {
      return await read(record);
    } finally {
      // Unless words reached it meanwhile and it is held now, or an async helper is running/resuming on its seat.
      if (!state.sessions.has(key) && state.asyncHelpers.size === 0 && state.resumedHelpers.size === 0) await record.letGo();
    }
  }

  /** The sessions at work in `run`: each stretch once, under the run it is run by (its own, or the job's whose agent's session it is). */
  atWork(run: string): SessionAtWork[] {
    const out: SessionAtWork[] = [];
    for (const chat of this.#chats.values()) {
      for (const session of chat.sessions.values()) {
        const stretch = session.stretch;
        if (stretch?.ref === undefined || stretch.run?.ids.run !== run) continue;
        const state = this.#stateOf(chat.user, chat.chat, session.key, session);
        out.push({
          key: session.key,
          agent: stretch.ref.id,
          ...(stretch.ref.agentLane !== undefined ? { agentLane: stretch.ref.agentLane } : {}),
          ...(stretch.ref.tier !== undefined ? { tier: stretch.ref.tier } : {}),
          state: state === undefined || state === "idle" ? "working" : state,
          stretch: stretch.id,
          since: stretch.began,
        });
      }
    }
    return out;
  }

  /** Where a session stands now: held by the owner, listening, waiting in a say, working; idle where none of these, or where this process holds none of it. */
  #stateOf(user: string, chat: string, key: SessionKey, session: Session | undefined): StandingView["state"] {
    if (this.#d.holds.sessionHeld(user, chat, key)) return "paused";
    if (session?.stretch === undefined) return "idle";
    if (session.listening > 0 || session.parkedListens.size > 0) return "listening";
    return session.waits > 0 ? "waiting" : "working";
  }

  /** Whether a session is at work: a stretch of it at work or being begun, words of it waking or being given, its last words on their way back, or a say waiting on it. */
  #busy(chat: ChatState, session: Session): boolean {
    if (session.stretch !== undefined || session.activeGenerations > 0 || session.drivingFake || session.waking.size > 0 || session.answering > 0 || session.giving > 0 || session.waits > 0 || session.listening > 0 || session.parkedListens.size > 0) return true;
    for (const waiter of chat.waiters) if (!waiter.done && (waiter.target === session.key || waiter.members.has(session.key))) return true;
    return false;
  }

  /** A session at rest is let go: this process holds nothing of it; its chat's database stays open for `durable.idleSeconds`, as after any work of the chat, and the next words find it there. */
  #rest(chat: ChatState, session: Session): void {
    if (chat.sessions.get(session.key) !== session || this.#busy(chat, session)) return;
    chat.sessions.delete(session.key);
  }

  tell(user: string, chat: string, named: SessionKey, words: string, options: OwnerWords = {}): Promise<"at-work" | "inbox" | "woken" | false> {
    return accounted(this.#d.activity, user, "uncheckpointed", () => this.#tell(user, chat, named, words, options));
  }

  async #tell(user: string, chat: string, named: SessionKey, words: string, options: OwnerWords): Promise<"at-work" | "inbox" | "woken" | false> {
    const run = () => this.#admittedTell(user, chat, named, words, options);
    return this.retirement ? this.retirement.admissions.use(user, chat, [named], run) : run();
  }

  async #admittedTell(user: string, chat: string, named: SessionKey, words: string, options: OwnerWords = {}): Promise<"at-work" | "inbox" | "woken" | false> {
    if (words.trim() === "") return false;
    const state = this.#chat(user, chat);
    const scope = await this.#ownerScope(user, chat, named, options);
    const found = await this.#keyOf(state, scope, named);
    if ("nobody" in found) return false;
    const key = found.key;
    const kind = await this.#target(state, key, scope);
    if (!kind) return false;
    const wake = options.wake ?? true;
    const urgent = options.urgent ?? false;
    // Where no turn of the chat is known (a process that has played none), under the turn of the newest piece of the session's own work, so that they come after it on the line.
    const turn = scope.turn ?? (await this.#newestTurn(state, key)) ?? BEFORE_ANY;
    const spoke: TraceEvent = { kind: "spoke", to: key, text: words, wait: false, wake, urgent, from: "owner" };
    const got = await this.#deliver(
      state,
      key,
      {
        scope,
        from: { owner: true },
        recipient: { ...found, who: named, kind },
        text: words,
        attached: [],
        wake,
        urgent,
        turn,
        ...(options.purpose !== undefined ? { purpose: options.purpose } : {}),
        ...(options.leave !== undefined ? { leave: options.leave } : {}),
      },
      [spoke],
    );
    return got?.became ?? false;
  }

  /** The turn of the newest piece of a session's own work, as its record keeps it; none where it has done none under a turn, or no records are kept. */
  async #newestTurn(state: ChatState, key: SessionKey): Promise<string | undefined> {
    if (this.#d.records === undefined || (this.retirement && !(await this.retirement.listed(state.user, state.chat, [key])).has(key))) return undefined;
    const stretches = await this.#read(state, key, (record) => record.stretches());
    let newest: StretchRecord | undefined;
    for (const stretch of stretches) if (stretch.turn !== BEFORE_ANY && (newest === undefined || stretch.began >= newest.began)) newest = stretch;
    return newest?.turn;
  }

  /** The owner's words said into a window (`LiveApi.tell`), after the window took them (`SharedWindows.say` by the owner): to the sessions of `hear` as payloads unless `wake`, and traced as a run of the host's word; in the session and under the turn the host names, else at the chat's head. */
  tellWindow(user: string, chat: string, window: string, life: WindowLife, hear: readonly SessionKey[], words: string, options: OwnerWords & { weighty?: true } = {}): Promise<"window"> {
    return accounted(this.#d.activity, user, "uncheckpointed", () => this.#tellWindow(user, chat, window, life, hear, words, options));
  }

  async #tellWindow(user: string, chat: string, window: string, life: WindowLife, hear: readonly SessionKey[], words: string, options: OwnerWords & { weighty?: true }): Promise<"window"> {
    const run = () => this.#admittedTellWindow(user, chat, window, life, hear, words, options);
    return this.retirement ? this.retirement.admissions.use(user, chat, hear, run) : run();
  }

  async #admittedTellWindow(user: string, chat: string, window: string, life: WindowLife, hear: readonly SessionKey[], words: string, options: OwnerWords & { weighty?: true } = {}): Promise<"window"> {
    const state = this.#chat(user, chat);
    const head = options.session !== undefined && options.turn !== undefined ? undefined : await this.#d.head(user, chat);
    const turn = options.turn ?? head?.turn;
    const scope: Scope = scopeOf(user, chat, options.session ?? head?.session ?? "", turn);
    const wake = options.wake ?? false;
    const urgent = options.urgent ?? false;
    this.#d.hostWord(scope, [
      { kind: "spoke", to: window, window: true, text: words, wait: false, wake, urgent, from: "owner" },
      { kind: "window_changed", window, life, op: "said", length: words.length, by: "owner" },
    ]);
    await this.#intoWindow(
      state,
      window,
      hear,
      {
        scope,
        from: { owner: true },
        text: words,
        attached: [],
        wake,
        urgent,
        turn: turn ?? BEFORE_ANY,
        ...(options.purpose !== undefined ? { purpose: options.purpose } : {}),
        ...(options.leave !== undefined ? { leave: options.leave } : {}),
        ...(options.weighty === true ? { weighty: true as const } : {}),
      },
      false,
    );
    return "window";
  }

  pause(user: string, chat: string, key: SessionKey): boolean {
    if (this.retirement?.admissions.blocked(user, chat, key)) return false;
    return this.#known(user, chat, key) && this.#d.holds.holdSession(user, chat, key);
  }

  letGo(user: string, chat: string, key: SessionKey): boolean {
    if (this.retirement?.admissions.blocked(user, chat, key)) return false;
    return this.#d.holds.letGoSession(user, chat, key);
  }

  async stop(user: string, chat: string, key: SessionKey): Promise<boolean> {
    const run = () => this.#admittedStop(user, chat, key);
    return this.retirement ? this.retirement.admissions.use(user, chat, [key], run) : run();
  }

  async #admittedStop(user: string, chat: string, key: SessionKey): Promise<boolean> {
    const cKey = chatKey(user, chat);
    const chatState = this.#chats.get(cKey);
    let stoppedAsync = false;
    for (const helper of chatState?.asyncHelpers ?? []) {
      if (helper.key !== key) continue;
      helper.stop();
      stoppedAsync = true;
    }
    const session = chatState?.sessions.get(key);
    const left = this.#leftStretches.get(`${cKey}\u0000${key}`);
    const stretch = session?.stretch ?? left?.stretch;
    let clearedWaking = false;
    if (session !== undefined) {
      for (const id of [...session.waking.keys()]) {
        clearedWaking = true;
        this.#unwake(session, id);
      }
    }
    if (stretch !== undefined) {
      // One RPH's close is leaving, or left, parked: his stop is kept for the next open, which ends its run before anything can take it up. One the close is done with is stopped in its database, below.
      if (stretch.left === true) {
        let kept = false;
        if (stretch.about !== undefined) {
          const rec = session?.recordNow ?? left?.recordNow ?? (await (session?.record ?? left!.record));
          kept = await rec.stopLeft(stretch.id, stretch.about);
        }
        this.#stopStretch(stretch);
        if (!this.#closed) await this.#d.records?.abortSessionHelpers?.(user, chat, key);
        if (kept) {
          if (chatState !== undefined && session !== undefined) this.#rest(chatState, session);
          this.#pulse();
          return true;
        }
      } else {
        if (!this.#closed) await this.#d.records?.disarmSession?.(user, chat, key);
        this.#stopStretch(stretch);
        if (!this.#closed) {
          await this.#d.records?.abortSessionHelpers?.(user, chat, key);
          await this.#d.records?.stopParked(user, chat, key);
        }
        if (chatState !== undefined && session !== undefined) this.#rest(chatState, session);
        this.#pulse();
        return true;
      }
    } else if (!this.#closed) {
      await this.#d.records?.abortSessionHelpers?.(user, chat, key);
    }
    // None at work in this process: a piece a restart or a close left parked is found in its session's database, opened for it where it must be.
    const stoppedParked = (await this.#d.records?.stopParked(user, chat, key)) ?? false;
    if (chatState !== undefined && session !== undefined) this.#rest(chatState, session);
    if (clearedWaking || stoppedParked || stoppedAsync) this.#pulse();
    return stoppedParked || stoppedAsync || clearedWaking;
  }

  /** Whether a standing session is currently at work and what piece/purpose it is working on (`4.48 (d)`). */
  doing(user: string, chat: string, key: SessionKey): { atWork: boolean; on?: string } {
    const stretch = this.#chats.get(chatKey(user, chat))?.sessions.get(key)?.stretch;
    if (stretch === undefined) return { atWork: false };
    const on = stretch.purpose ?? (stretch.turn !== BEFORE_ANY ? stretch.turn : undefined);
    return { atWork: true, ...(on !== undefined ? { on } : {}) };
  }

  /** Resolves a standing session key for window operations (`@gm`, `@Mara`, `gm`, `character:c1`). */
  async #windowKey(user: string, chat: string, named: SessionKey, actor?: WindowActor): Promise<{ key: SessionKey; scope: Scope } | undefined> {
    const head = await this.#d.head(user, chat);
    const headSession = head?.session !== undefined && head.session !== "" ? head.session : undefined;
    let key: SessionKey = named;
    if (named.startsWith("@") || named.includes(":")) {
      const written = named.startsWith("@") ? named.slice(1).trim() : named;
      const lookupSession = headSession ?? this.#d.records?.sessionOf(written) ?? "standing";
      const resolved = await this.ownerKey(user, chat, `@${written}`, { session: lookupSession, ...(head?.turn !== undefined ? { turn: head.turn } : {}) });
      if (resolved === undefined) return undefined;
      if (actor && "by" in actor && written !== resolved) {
        const { definition, plays } = splitKey(written);
        const scope = scopeOf(user, chat, lookupSession, head?.turn);
        const grant = await this.resolve(scope, definition, plays, "grant");
        if (!grant || !("key" in grant) || grant.key !== resolved) return undefined;
      }
      key = resolved;
    }
    if (this.retirement && !(await this.retirement.listed(user, chat, [key])).has(key)) return undefined;
    const session = headSession ?? this.#d.records?.sessionOf(key) ?? "standing";
    const scope: Scope = scopeOf(user, chat, session, head?.turn);
    return { key, scope };
  }

  /** Collects live in-flight turn(s) for `chat`, preferring `key`'s own active stretch turn over the chat's active lead/cause turns. */
  #activeWindowTurns(chat: ChatState, key: SessionKey): { activeTurn?: string; activeTurns: string[] } {
    const turns = new Set<string>();
    const add = (turn: string | undefined): void => {
      if (turn !== undefined && turn !== BEFORE_ANY) turns.add(turn);
    };
    const ownTurn = chat.sessions.get(key)?.stretch?.turn;
    const preferredOwn = ownTurn !== undefined && ownTurn !== BEFORE_ANY ? ownTurn : undefined;
    add(preferredOwn);
    let leadTurn: string | undefined;
    for (const lead of chat.leads.values()) {
      add(lead.scope.turn);
      if (lead.scope.turn !== BEFORE_ANY) leadTurn = lead.scope.turn;
    }
    let otherStretchTurn: string | undefined;
    for (const session of chat.sessions.values()) {
      const t = session.stretch?.turn;
      add(t);
      if (t !== undefined && t !== BEFORE_ANY) otherStretchTurn = t;
    }
    let causeTurn: string | undefined;
    for (const cause of this.#causes.values()) {
      if (cause.stopped || cause.ended) continue;
      if (cause.run.scope.user !== chat.user || cause.run.scope.chat !== chat.chat) continue;
      const t = cause.run.ids.turn;
      add(t);
      if (t !== undefined && t !== BEFORE_ANY) causeTurn = t;
    }
    const activeTurn = preferredOwn ?? leadTurn ?? otherStretchTurn ?? causeTurn;
    return { ...(activeTurn !== undefined ? { activeTurn } : {}), activeTurns: [...turns] };
  }

  /** Reads what a standing session currently holds in its Pi conversation window, largest first (`4.48 (d)`). */
  async holding(user: string, chat: string, named: SessionKey): Promise<StandingWindowView> {
    const run = () => this.#admittedHolding(user, chat, named);
    return this.retirement ? this.retirement.admissions.use(user, chat, [named], run) : run();
  }

  async #admittedHolding(user: string, chat: string, named: SessionKey): Promise<StandingWindowView> {
    const target = await this.#windowKey(user, chat, named);
    if (!target) return { key: named, tokens: 0, count: 0, atWork: false, items: [] };
    const { key, scope } = target;
    const chatState = this.#chat(user, chat);
    const { activeTurn, activeTurns } = this.#activeWindowTurns(chatState, key);
    const effectiveScope = activeTurn !== undefined ? scopeOf(user, chat, scope.session, activeTurn) : scope;
    const live = this.doing(user, chat, key);
    if (this.#d.records?.holding === undefined) return { key, tokens: 0, count: 0, ...live, items: [] };
    const guidance = this.#d.guidance(effectiveScope);
    const [windowPart, ratio] = await Promise.all([guidance.part("window"), this.#d.windowRatio?.(effectiveScope) ?? Promise.resolve(DEFAULT_SETTINGS.tokens.charsPerToken)]);
    const windowLines = lines(windowPart);
    const whatOf = (kind: string, what: JsonObject): string => {
      const rendered = windowLines?.line("item", { name: "", [kind]: true, ...what, tokens: 0, age: 0, carried: true }) ?? "";
      const prefix = ": ";
      const marker = ", 0 tokens";
      const start = rendered.indexOf(prefix);
      const end = rendered.indexOf(marker);
      return start >= 0 && end > start + prefix.length ? rendered.slice(start + prefix.length, end) : kind;
    };
    const line = this.#lineOf(chatState, effectiveScope.session, effectiveScope.turn, activeTurn !== undefined ? { pinTurn: true } : undefined);
    const view = await this.#d.records.holding(user, chat, key, { ratio, whatOf, line, ...(activeTurns.length > 0 ? { activeTurns } : {}) });
    return { ...view, ...live };
  }

  /** Lets named items go in a standing session's Pi conversation by another's hand — calling no model (`4.48 (d)`). */
  async letGoWindow(user: string, chat: string, named: SessionKey, items: readonly { name: string; note?: string }[], actor: WindowActor, why?: string): Promise<StandingLetGoResult> {
    const run = () => this.#admittedLetGoWindow(user, chat, named, items, actor, why);
    return this.retirement ? this.retirement.admissions.use(user, chat, [named], run) : run();
  }

  async #admittedLetGoWindow(user: string, chat: string, named: SessionKey, items: readonly { name: string; note?: string }[], actor: WindowActor, why?: string): Promise<StandingLetGoResult> {
    const target = await this.#windowKey(user, chat, named, actor);
    if (!target) return { ok: false, why: "not_held", name: items[0]?.name ?? "" };
    const { key, scope } = target;
    if (this.#d.records?.letGoWindow === undefined) return { ok: false, why: "not_held", name: items[0]?.name ?? "" };
    const guidance = this.#d.guidance(scope);
    const [windowPart, ratio] = await Promise.all([guidance.part("window"), this.#d.windowRatio?.(scope) ?? Promise.resolve(DEFAULT_SETTINGS.tokens.charsPerToken)]);
    const windowLines = lines(windowPart);
    return await this.#d.records.letGoWindow(user, chat, key, items, actor, {
      ratio,
      letGoByLine: (fields) => windowLines?.line("let_go_by", fields) ?? "",
      ...(why !== undefined && why !== "" ? { why } : {}),
    });
  }

  /** Hands off a standing session's Pi conversation via `pi.reset` by another's hand — calling no model (`4.48 (d)`). */
  async handoffWindow(user: string, chat: string, named: SessionKey, handoff: { note: string; keep?: readonly string[] }, actor: WindowActor, why?: string): Promise<StandingHandoffResult> {
    const run = () => this.#admittedHandoffWindow(user, chat, named, handoff, actor, why);
    return this.retirement ? this.retirement.admissions.use(user, chat, [named], run) : run();
  }

  async #admittedHandoffWindow(user: string, chat: string, named: SessionKey, handoff: { note: string; keep?: readonly string[] }, actor: WindowActor, why?: string): Promise<StandingHandoffResult> {
    const target = await this.#windowKey(user, chat, named, actor);
    if (!target) return { ok: false, why: "not_held", name: handoff.keep?.[0] ?? "" };
    const { key, scope } = target;
    const chatState = this.#chat(user, chat);
    const { activeTurn, activeTurns } = this.#activeWindowTurns(chatState, key);
    const effectiveScope = activeTurn !== undefined ? scopeOf(user, chat, scope.session, activeTurn) : scope;
    if (this.#d.records?.handoffWindow === undefined) return { ok: false, why: "not_held", name: handoff.keep?.[0] ?? "" };
    const guidance = this.#d.guidance(effectiveScope);
    const [keptPart, ratio] = await Promise.all([guidance.part("window-kept"), this.#d.windowRatio?.(effectiveScope) ?? Promise.resolve(DEFAULT_SETTINGS.tokens.charsPerToken)]);
    const keptTemplate = template(keptPart);
    const line = this.#lineOf(chatState, effectiveScope.session, effectiveScope.turn, activeTurn !== undefined ? { pinTurn: true } : undefined);
    return await this.#d.records.handoffWindow(user, chat, key, handoff, actor, {
      ratio,
      renderKept: (fields) => keptTemplate?.render(fields).text.trim() ?? fields.note,
      ...(why !== undefined && why !== "" ? { why } : {}),
      line,
      ...(activeTurns.length > 0 ? { activeTurns } : {}),
    });
  }

  trackAsyncHelper(entry: { scope: Scope; key: SessionKey; turn: string; conversation: ConversationId; stop: () => void; done: Promise<unknown> }): void {
    const chat = this.#chat(entry.scope.user, entry.scope.chat);
    this.retirement?.admissions.check(chat.user, chat.chat, entry.key);
    const owed = this.#isOwedStretch(chat.sessions.get(entry.key)?.stretch);
    const tracked: TrackedAsyncHelper = { key: entry.key, turn: entry.turn, conversation: entry.conversation, stop: entry.stop, done: entry.done, ...(owed ? { owed: true } : {}) };
    chat.asyncHelpers.add(tracked);
    const holdPromise = this.#d.records?.holdWork?.(chat.user, chat.chat, entry.key);
    const finish = (async () => {
      try {
        if (holdPromise !== undefined) {
          tracked.held = await holdPromise.catch(() => undefined);
          if (this.#closed && tracked.held !== undefined && tracked.left !== true) {
            tracked.left = true;
            await tracked.held.close().catch(() => undefined);
          }
        }
        await entry.done.catch(() => undefined);
      } finally {
        chat.asyncHelpers.delete(tracked);
        if (tracked.left !== true) tracked.held?.release();
        this.#pulse();
        this.#notifyHeard(chat);
      }
    })();
    NO_RUN(() => this.#hold(chat.user, finish));
  }

  /** Takes up a surviving `wait: false` helper (`rph.helper` with `wakeStarter: true`) found on a newly opened chat seat when its starter standing session is at rest. */
  #onSurvivingHelper(user: string, chatId: string, helper: { taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }): void {
    if (this.#closed) return;
    const chat = this.#chat(user, chatId);
    if (chat.resumedHelpers.has(helper.helperConversation)) return;
    chat.resumedHelpers.add(helper.helperConversation);
    const work = NO_RUN(() =>
      (async () => {
        if (this.#closed) return;
        const hold = await this.#d.records?.holdWork?.(user, chatId, helper.input.callerKey);
        if (hold === undefined) return;
        let own: OwnerRun | undefined;
        try {
          const { input } = helper;
          const turn = input.turn || BEFORE_ANY;
          const helperSession = input.session || this.#d.records!.sessionOf(input.callerKey);
          const where: Scope & { turn: string } = { user, chat: chatId, session: helperSession, turn };
          const whereScope: Scope = scopeOf(user, chatId, helperSession, turn);
          const { definition } = splitKey(input.callerKey);
          const ownId = this.#d.ids();
          const cause = this.#ownCause(ownId, where);
          own = await this.#d.ownerRun(where, input.callerKey, await this.#runsAs(whereScope, definition), { id: ownId, cause: () => cause.handle });
          const team = own.team(input.callerKey);
          await team.resumeHelper?.({ conversation: helper.helperConversation, input, loops: hold.loops });
        } catch (error) {
          this.#d.log.warn("A surviving async helper could not be resumed after restart.", { user, chat: chatId, key: helper.input.callerKey, helper: helper.input.agent.id, error: errorText(error) });
        } finally {
          hold.release();
          if (own !== undefined) await own.end().catch(() => undefined);
        }
      })(),
    );
    this.#hold(chat.user, work);
  }

  async turnLeft(scope: Scope): Promise<void> {
    const run = () => this.#admittedTurnLeft(scope);
    return this.retirement ? this.retirement.admissions.use(scope.user, scope.chat, [], run) : run();
  }

  async #admittedTurnLeft(scope: Scope): Promise<void> {
    const turn = scope.turn;
    if (turn === undefined) return;
    for (const cause of this.#causes.values()) {
      const at = cause.run.scope;
      if (at.user === scope.user && at.chat === scope.chat && cause.run.ids.turn === turn) this.#stopCause(cause);
    }
    const chat = this.#chats.get(chatKey(scope.user, scope.chat));
    chat?.knownOnLineTurns.delete(turn);
    for (const helper of chat?.asyncHelpers ?? []) if (helper.turn === turn) helper.stop();
    await this.#d.records?.abortTurnHelpers?.(scope.user, scope.chat, turn);
    for (const session of [...(chat?.sessions.values() ?? [])]) {
      if (session.stretch?.turn === turn) this.#stopStretch(session.stretch);
      for (const [id, waking] of [...session.waking]) if (waking.turn === turn) this.#unwake(session, id);
      this.#rest(chat!, session);
    }
    await this.#d.records?.leaveTurn?.(scope.user, scope.chat, turn);
    await this.#update({ user: scope.user }, closedScenesKey(scope.chat), (current) => {
      if (!Array.isArray(current)) return current;
      const kept = current.filter((one) => !(typeof one === "object" && one !== null && !Array.isArray(one) && (one as { turn?: unknown }).turn === turn));
      return kept as unknown as JsonValue;
    });
    this.#pulse();
  }

  async turnShown(scope: Scope): Promise<void> {
    const run = () => this.#admittedTurnShown(scope);
    return this.retirement ? this.retirement.admissions.use(scope.user, scope.chat, [], run) : run();
  }

  async #admittedTurnShown(scope: Scope): Promise<void> {
    const turn = scope.turn;
    if (turn === undefined) return;
    await this.#d.records?.showTurn?.(scope.user, scope.chat, turn);
    this.#pulse();
  }

  /** Sets a sub-turn begin/fork point for one standing session (`SessionsApi.beginAt`, RPE 4.75). */
  async beginStandingAt(scope: Scope & { turn: string }, key: SessionKey, point: { turn: string; at: "release" | number }, release?: TurnReleasePoint): Promise<BeginAtResult> {
    const run = () => this.#admittedBeginStandingAt(scope, key, point, release);
    return this.retirement ? this.retirement.admissions.use(scope.user, scope.chat, [key], run) : run();
  }

  async #admittedBeginStandingAt(scope: Scope & { turn: string }, key: SessionKey, point: { turn: string; at: "release" | number }, release?: TurnReleasePoint): Promise<BeginAtResult> {
    const fn = this.#d.records?.beginStandingAt;
    if (fn === undefined) return { target: key, applied: false, cutWords: 0 };
    return fn.call(this.#d.records, scope, key, point, release);
  }

  /** Snapshots latest entry cursors and queued `rph.said` IDs for all standing sessions of a chat on the already-held seat (at reply release). */
  async snapshotCursors(user: string, chat: string, seat: import("../durable/seat").Seat): Promise<{ standing: NonNullable<TurnReleasePoint["standing"]>; queuedSaid: Record<string, string[]> }> {
    const run = () => this.#admittedSnapshotCursors(user, chat, seat);
    return this.retirement ? this.retirement.admissions.use(user, chat, [], run) : run();
  }

  async #admittedSnapshotCursors(user: string, chat: string, seat: import("../durable/seat").Seat): Promise<{ standing: NonNullable<TurnReleasePoint["standing"]>; queuedSaid: Record<string, string[]> }> {
    const fn = this.#d.records?.snapshotCursors;
    if (fn === undefined) return { standing: {}, queuedSaid: {} };
    return fn.call(this.#d.records, user, chat, seat);
  }

  /** Whether a key is a session this process has met or a lead it holds. */
  #known(user: string, chat: string, key: SessionKey): boolean {
    const state = this.#chats.get(chatKey(user, chat));
    return state !== undefined && (state.known.has(key) || state.leads.has(key));
  }

  /** Lets go of what this process holds of the chat's standing sessions a forget took (`sessions`, by their own ids): their records, their leads, what names them. */
  forgotten(user: string, chat: string, sessions: ReadonlySet<string>): void {
    const state = this.#chats.get(chatKey(user, chat));
    if (state === undefined) return;
    for (const [key, one] of state.sessions) {
      if (!sessions.has(one.session)) continue;
      for (const id of one.parkedListens) state.parkedListens.delete(id);
      one.wakeDone?.();
      state.sessions.delete(key);
      state.leads.delete(key);
      state.named.delete(key);
      state.known.delete(key);
    }
  }

  // ---------------------------------------------------------------- the registry

  #chat(user: string, chat: string): ChatState {
    const key = chatKey(user, chat);
    let state = this.#chats.get(key);
    if (state === undefined) {
      state = { user, chat, sessions: new Map(), leads: new Map(), turnLead: new Map(), helperConversations: new Map(), asyncHelpers: new Set(), resumedHelpers: new Set(), parkedListens: new Set(), waiters: new Set(), windows: new Map(), named: new Map(), untold: new Map(), met: new Map(), knownOnLineTurns: new Set(), known: new Set(), over: new Map() };
      this.#chats.set(key, state);
    }
    return state;
  }

  /** A session of the chat, its record opened at the first words (copied from the nearest chat it was branched from where this one has none), a stretch a restart cut settled. */
  #session(chat: ChatState, key: SessionKey): Session {
    const known = chat.sessions.get(key);
    if (known !== undefined) {
      this.retirement?.admissions.check(chat.user, chat.chat, key);
      return known;
    }
    const records = this.#d.records;
    if (records === undefined) throw new Error("No standing session is kept where the host gives no durable port.");
    const { definition } = splitKey(key);
    const sessionId = records.sessionOf(key);
    const scope: Scope = { user: chat.user, chat: chat.chat, session: sessionId };
    const release = this.retirement?.admissions.enter(chat.user, chat.chat, [key]);
    const record = (async () => {
      const opened = await records.open(scope, key);
      await opened.settle();
      return opened;
    })();
    const plays = chat.named.get(key);
    const session: Session = { key, definition, session: sessionId, ...(plays !== undefined ? { plays } : {}), record, activeGenerations: 0, tail: Promise.resolve(), claimed: new Set(), drivingFake: false, waking: new Map(), waits: 0, waitingOn: new Map(), listening: 0, parkedListens: new Set(), answering: 0, replyingTo: new Map(), giving: 0, again: new Set() };
    void record.then(
      (opened) => {
        session.recordNow = opened;
      },
      () => undefined,
    );
    chat.sessions.set(key, session);
    // Its key is kept for the chat once: a session met again after it was let go is listed already.
    const met = chat.known.has(key);
    chat.known.add(key);
    record.catch(() => {
      session.wakeDone?.();
      if (chat.sessions.get(key) === session) {
        chat.sessions.delete(key);
        if (release) chat.known.delete(key);
      }
    });
    this.#hold(chat.user, record);
    if (release) {
      this.#hold(chat.user, record.then(async () => {
        if (!met) await this.#remember(chat, key, definition, plays?.id);
      }).finally(release));
    } else if (!met) this.#hold(chat.user, this.#remember(chat, key, definition, plays?.id));
    return session;
  }

  #update(...args: Parameters<StorePort["update"]>) {
    return accounted(this.#d.activity, args[0].user, "pendingWrites", () => this.#d.store.update(...args));
  }

  /** Keeps the chat's standing keys, so its sessions are listed whether or not this process opened them. */
  async #remember(chat: ChatState, key: SessionKey, definition: string, plays: string | undefined): Promise<void> {
    try {
      await this.#update({ user: chat.user }, chatKeys(chat.chat), (current) => {
        const known = keysOf(current);
        if (known[key] !== undefined && (plays === undefined || known[key].plays === plays)) return current;
        return { ...known, [key]: { definition, ...(plays !== undefined ? { plays } : {}) } } as unknown as JsonValue;
      });
    } catch (error) {
      this.#d.log.warn("A chat's list of its standing sessions could not be kept.", { chat: chat.chat, key, error: errorText(error) });
    }
  }

  async #keys(user: string, chat: string): Promise<Record<string, { definition: string; plays?: string }>> {
    const keys = keysOf(await this.#d.store.get({ user }, chatKeys(chat)));
    if (!this.retirement) return keys;
    const kept = { ...keys };
    const listed = await this.retirement.listed(user, chat, Object.keys(keys));
    for (const key of Object.keys(keys)) if (!listed.has(key)) delete kept[key];
    return kept;
  }

  /** Each turn's place on the line of `scope.turn` (the chat's head where none), as a stretch reads it: what the chat's shared windows are read by, so a window and a session follow one line. */
  line(scope: Scope): LineOf {
    return this.#lineOf(this.#chat(scope.user, scope.chat), scope.session, scope.turn);
  }

  /** Each turn's place on the line of `turn` (the chat's head where none), from the host where it says; else every turn stands, in the order first met. Words said before any turn stand on every line, before all. */
  #lineOf(chat: ChatState, session: string, turn: string | undefined, options?: { pinTurn?: boolean }): LineOf {
    const port = this.#d.chat.line;
    const recordKnown = (t: string): void => {
      if (t === BEFORE_ANY) return;
      chat.knownOnLineTurns.delete(t);
      chat.knownOnLineTurns.add(t);
      while (chat.knownOnLineTurns.size > 16) {
        const oldest = chat.knownOnLineTurns.values().next().value;
        if (oldest === undefined) break;
        chat.knownOnLineTurns.delete(oldest);
      }
    };
    return async (turns) => {
      const asked = turns.filter((one) => one !== BEFORE_ANY);
      let places: (number | null)[];
      if (port !== undefined) {
        places = asked.length > 0 ? await port.call(this.#d.chat, scopeOf(chat.user, chat.chat, session, turn), asked) : [];
        let maxPlace = -1;
        let missingSelf = false;
        for (let i = 0; i < asked.length; i += 1) {
          const p = places[i];
          if (typeof p === "number") {
            recordKnown(asked[i]!);
            if (p > maxPlace) maxPlace = p;
          } else if (turn !== undefined && turn !== BEFORE_ANY && asked[i] === turn) {
            missingSelf = true;
          }
        }
        // When a host returns `null` for an unreleased in-flight `scope.turn`, pin `turn` at the tip
        // if `options.pinTurn` is set, another turn on the same query resolved on-line, or a known
        // prior on-line turn resolves on `scope.turn`'s line (leaving genuinely discarded turns null).
        if (missingSelf && turn !== undefined && turn !== BEFORE_ANY) {
          let tip = maxPlace;
          let alive = options?.pinTurn === true || maxPlace >= 0;
          if (!alive && chat.knownOnLineTurns.size > 0) {
            const probes = [...chat.knownOnLineTurns].filter((t) => t !== turn);
            if (probes.length > 0) {
              const probed = await port.call(this.#d.chat, scopeOf(chat.user, chat.chat, session, turn), probes);
              for (const p of probed) {
                if (typeof p === "number") {
                  alive = true;
                  if (p > tip) tip = p;
                }
              }
            }
          }
          if (alive) {
            places = places.map((p, i) => (asked[i] === turn && (p === null || p === undefined) ? tip + 1 : p));
          }
        }
      } else {
        if (turn !== undefined && turn !== BEFORE_ANY && !chat.met.has(turn)) chat.met.set(turn, chat.met.size);
        places = asked.map((one) => {
          if (!chat.met.has(one)) chat.met.set(one, chat.met.size);
          return chat.met.get(one)!;
        });
      }
      let at = 0;
      return turns.map((one) => (one === BEFORE_ANY ? -1 : (places[at++] ?? null)));
    };
  }

  async #inboxPart(scope: Scope) {
    return await this.#d.guidance(scope).part(INBOX_PART);
  }

  #pulse(): void {
    const changed = this.#changed;
    this.#changed = Promise.withResolvers<void>();
    changed.resolve();
  }

  /**
   * The harness closes: no stretch begins after. Each whose agent is at work is left where it stands,
   * as a restart leaves it, never stopped: its session's seat is closed, which cuts a model call under
   * way and leaves its run parked in the database, its record at work, for the session's next words to
   * take up. One not yet at work (in line for a place) is stopped. Each say still waiting is answered
   * as stopped, and each listen gives back what it has. Resolves once all of it, and everything begun
   * here that no caller waits for, has ended. Asked again, it does the same to what began meanwhile and
   * waits for that too (the harness asks again once its turns' and jobs' ends have given their last
   * words).
   */
  async close(): Promise<void> {
    this.#closed = true;
    for (const chat of this.#chats.values()) {
      for (const session of chat.sessions.values()) {
        const stretch = session.stretch;
        if (stretch === undefined) continue;
        if (!stretch.stopped) this.#leave(chat, session, stretch);
        else this.#stopStretch(stretch);
      }
      for (const helper of chat.asyncHelpers) {
        if (helper.left === true) continue;
        helper.left = true;
        if (helper.held !== undefined) this.#hold(chat.user, helper.held.close());
        else helper.stop();
      }
      for (const waiter of chat.waiters) this.#finish(waiter, { kind: "off", why: "stopped" });
    }
    this.#pulse();
    while (this.#going.size > 0) await Promise.allSettled([...this.#going]);
    for (const chat of this.#chats.values()) for (const session of chat.sessions.values()) session.wakeDone?.();
    for (const [id] of [...this.#leadWaiters]) this.#resolveLeadWaiter(id, { status: "stopped" });
  }

  /** Leaves a stretch at work for the next start: its seat closed under it (`SessionRecord.leave`), waited for with the rest of the close. */
  #leave(chat: ChatState, session: Session, stretch: Stretch): void {
    if (stretch.left === true) return;
    stretch.left = true;
    if (stretch.work === undefined) stretch.halt.abort();
    const entry: { stretch: Stretch; record: Promise<SessionRecord>; recordNow?: SessionRecord } = {
      stretch,
      record: session.record,
      ...(session.recordNow !== undefined ? { recordNow: session.recordNow } : {}),
    };
    this.#leftStretches.set(`${chatKey(chat.user, chat.chat)}\u0000${session.key}`, entry);
    this.#hold(chat.user,
      session.record.then((record) => {
        entry.recordNow = record;
        return record.leave(stretch.id);
      }),
    );
  }

  /** Work begun here that no caller waits for: `close` waits for it. */
  #hold(user: string, work: Promise<unknown>): void {
    const release = this.#d.activity?.begin(user, "uncheckpointed") ?? (() => undefined);
    const going = work.then(release, release);
    this.#going.add(going);
    void going.then(() => this.#going.delete(going));
  }

  async sceneClosed(user: string, chat: string, scene: string, turn?: string): Promise<void> {
    if (scene === "") return;
    const rawTurn = turn ?? (await this.#d.head(user, chat)).turn;
    const closingTurn = rawTurn !== undefined && rawTurn !== BEFORE_ANY ? rawTurn : undefined;
    await this.#update({ user }, closedScenesKey(chat), (current) => {
      const list: (string | { scene: string; turn?: string })[] = Array.isArray(current)
        ? current.filter((one): one is string | { scene: string; turn?: string } =>
            typeof one === "string" || (typeof one === "object" && one !== null && !Array.isArray(one) && typeof (one as { scene?: unknown }).scene === "string"),
          )
        : [];
      const already = list.some((one) => (typeof one === "string" ? one === scene && closingTurn === undefined : one.scene === scene && one.turn === closingTurn));
      if (already) return list as unknown as JsonValue;
      const entry = closingTurn !== undefined ? { scene, turn: closingTurn } : scene;
      return [...list, entry] as unknown as JsonValue;
    });
  }

  async #closedScenes(user: string, chat: string, line?: LineOf): Promise<string[]> {
    const raw = await this.#d.store.get({ user }, closedScenesKey(chat));
    if (!Array.isArray(raw)) return [];
    const entries = raw.flatMap((one): { scene: string; turn?: string }[] => {
      if (typeof one === "string") return [{ scene: one }];
      if (typeof one === "object" && one !== null && !Array.isArray(one) && typeof (one as { scene?: unknown }).scene === "string") {
        const t = (one as { turn?: unknown }).turn;
        return [{ scene: (one as { scene: string }).scene, ...(typeof t === "string" && t !== BEFORE_ANY ? { turn: t } : {}) }];
      }
      return [];
    });
    const turns = [...new Set(entries.flatMap((one) => (one.turn !== undefined ? [one.turn] : [])))];
    let onLine: Set<string> | undefined;
    if (line !== undefined && turns.length > 0) {
      const places = await line(turns);
      onLine = new Set(turns.filter((_, idx) => places[idx] !== null && places[idx] !== undefined));
    }
    const out: string[] = [];
    for (const one of entries) {
      if (one.turn !== undefined && onLine !== undefined && !onLine.has(one.turn)) continue;
      if (!out.includes(one.scene)) out.push(one.scene);
    }
    return out;
  }

  async #until(changed: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const onAbort = (): void => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await Promise.race([changed, promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function chatKey(user: string, chat: string): string {
  return JSON.stringify([user, chat]);
}

function mailKey(chat: ChatState, key: string): string {
  return JSON.stringify([chat.user, chat.chat, key]);
}

/** The store key of a chat's standing keys: the chat's id and a session's key are written as key segments (`src/keys.ts`), whatever they hold. */
function chatKeys(chat: string): string {
  return `standing/${chatSegment(chat)}/keys`;
}

function leadInbox(chat: string, key: SessionKey): string {
  return `standing/${chatSegment(chat)}/${keySegment(key)}/inbox`;
}

function closedScenesKey(chat: string): string {
  return `standing/${chatSegment(chat)}/closed-scenes`;
}

/**
 * Takes the standing sessions of `keys` out of what the host's store keeps for the chat (a forget of
 * them): their place in the chat's list of standing keys and their lead's inbox. With `plan`, only
 * counts what it would take. Answers how many records it takes or would take.
 */
export async function forgetStanding(store: StorePort, user: string, chat: string, sessions: ReadonlySet<string>, plan: boolean): Promise<number> {
  const known = keysOf(await store.get({ user }, chatKeys(chat)));
  const gone = Object.keys(known).filter((key) => sessions.has(standingSession(key)));
  let count = 0;
  for (const key of gone) {
    count += 1 + ((await store.get({ user }, leadInbox(chat, key))) !== undefined ? 1 : 0);
    if (!plan) await store.delete({ user }, leadInbox(chat, key));
  }
  if (!plan && gone.length > 0) {
    await store.update({ user }, chatKeys(chat), (current) => {
      const left = { ...keysOf(current) };
      for (const key of gone) delete left[key];
      return left as unknown as JsonValue;
    });
  }
  return count;
}

/** The agents of the chat's standing sessions, among `sessions` where it is given: each one's key, its session, its definition and its first handle in a run (`safeKey`; a later stretch of the same run `-<n>` after it). */
export async function standingAgentsOf(store: StorePort, user: string, chat: string, sessions?: ReadonlySet<string>): Promise<{ key: string; session: string; definition: string; handle: string }[]> {
  const known = keysOf(await store.get({ user }, chatKeys(chat)));
  return Object.entries(known).flatMap(([key, one]) => (sessions === undefined || sessions.has(standingSession(key)) ? [{ key, session: standingSession(key), definition: one.definition, handle: safeKey(key) }] : []));
}

function keysOf(value: JsonValue | undefined): Record<string, { definition: string; plays?: string }> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as unknown as Record<string, { definition: string; plays?: string }>) : {};
}

function storedWords(value: JsonValue | undefined): StoredWord[] {
  return Array.isArray(value) ? (value as unknown as StoredWord[]) : [];
}

function heardOf(item: InboxItem): Heard {
  return { item: item.id, from: item.from, text: item.text, ...(item.attached.length > 0 ? { attached: item.attached.map((one) => ({ ...one })) } : {}), turn: item.turn, ...(item.window !== undefined ? { window: item.window } : {}), urgent: item.urgent, at: item.at };
}

function heardEvent(heard: Heard, wake: boolean, taken: "start" | "request" | "listen"): TraceEvent {
  return { kind: "heard", item: heard.item, from: speakerId(heard.from), text: heard.text, wake, urgent: heard.urgent, ...(heard.window !== undefined ? { window: heard.window } : {}), taken };
}

export type { CauseIds };

/** Every standing session's key the chat's list names. */
export async function standingKeysOf(store: StorePort, user: string, chat: string): Promise<string[]> {
  return Object.keys(keysOf(await store.get({ user }, chatKeys(chat))));
}
