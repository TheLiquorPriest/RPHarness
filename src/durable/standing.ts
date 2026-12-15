// A standing session's record on its chat's seat (release 1.2.2's design, §6.1; build 3's tasks, 2.0;
// task 4.112): each standing session is a root session of its own, `st-<key>`, kept in its chat's
// database, which the host's `DurablePort` places. In it, one conversation, `standing:<key>`, holds every stretch's entries in
// the order they ran, and pi durable documents beside it hold the rest, so that a fresh loop's start
// never touches them: the session's index (its stretches in the order they began, its inbox in the
// order given, and the items no stretch took), each stretch's record (`rph.stretch`: the turn it is
// recorded under, what caused it, the stretch whose end it starts from, those laid after that start
// by their own work, the items it took, the items it was handed in its input (each by name with its
// text's hash), the rules `repeat: once per session` given to its session in it, its status and end,
// and its first and last entry), and each inbox item (`rph.inbox`, with the stretch that took it).
// Each stretch's window state is kept in the conversation's own `rph.window` entries (`data.kept`
// and hashed `data.texts`); the earlier-build documents `rph.stretch-window` and `rph.window-text`
// are no longer written and are read only when continuing from earlier-build stretches. Every write is
// one commit, so a kill in the middle of one leaves the record as it stood before it or after it.
// Nothing is deleted or rewritten but a stretch's record as it ends, and as it is handed its items,
// and an item a stretch gave back.
//
// A stretch that ends, for any reason, before its input is in its work (a stop, a close, a failure,
// a kill, settled at the next open) gives back every item it took (marked `givenBack` on its stretch
// record): each is untaken again and waits in the inbox in the order given, so that the next stretch
// takes it; its record keeps none of them and nothing it was handed. One whose input was laid keeps
// them. An item handed to a stretch is held by the work a later stretch begins from only while that
// work still holds the input that carried it by its place in the conversation: once a compaction or a
// handoff put something in place of that input, the item is laid again as it stands.
//
// A stretch begins by the line rule: of the session's ended stretches, those whose turn stands on the
// line of the stretch's turn (asked once of the host), in the line's order and then as they began.
// The start is the last of them whose work stands whole on that line: itself, the stretch it started
// from, and those laid after that start, back to the first, every one on the line. Its work as it
// stood at its last entry is read from Pi's context at that entry (`Conversation.context({ at })`,
// falling back to `rph.view` for earlier builds); each other stretch on the line is laid after it by
// its own work alone (its input, its answers, its calls' results, and the urgent words its agent
// heard at work, where it heard them), in the line's order. An earlier-build standing conversation
// is carried once under a `pi.reset` head and `rph.carried-work` when its next stretch begins. So a
// swipe begins from where the session stood before the swiped turn, an attempt shown again from its
// own last stretch, a flipped earlier swipe from where the unbroken chain ends with the later turns'
// stretches laid again on it, and a stretch of an earlier turn that ran after a later one is laid
// after that later one's work on its line.
//
// A record that cannot be read fails with what it holds and why (`StandingRecordUnreadable`): it is
// never passed over or made again empty. An older seat holds none of these documents, and opens as it is.
//
// Every read and write of these records runs under the seat's own context (`Seat.own`): a record of
// the session (an item given, a stretch begun, taken or ended) is written whole, and none of its
// callers has a stop that should cut one short; a stretch's work is stopped by its runner, not here.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { CompactionEntry, defineDocFamily, ResetEntry, type ContextEdit, type ContextView, type Conversation, type ConversationId, type EntryId, type EntryRecord, type JsonObject, type SubmissionId, type SubmissionNotify, type TaskId } from "@earendil-works/pi-durable";
import type { BeginAtResult, Clock, DurablePort, HeldWindowItem, JsonValue, Log, Scope, SeatUnkept, StandingHandoffResult, StandingLetGoResult, StandingWindowView, TurnReleasePoint } from "../contract";
import type { PromptPart } from "../files/api";
import { carriedRecords, SeatCarryPending } from "./carry";
import type { KeptThing, KeptWindow, PastPiece } from "../loop/window";
import type { BegunStretch, GiveOptions, GivenSaid, HandedItems, InboxItem, LineOf, DirectAnswer, ReverseMatch, SessionKey, SessionRecord, SessionRecords, StretchEnd, StretchRan, StretchRecord, StretchStatus, WindowActor } from "../standing/api";
import type { HandNotice } from "../standing/inbox";
import { inboxItemOf, SAID, SAID_UPDATE, type SaidData, saidDataOf } from "./said";
import type { HelperReporterInput } from "./helpers";
import type { TeamLoops } from "../agents/team";
import { itemsOf, keptData, keptState, KEYS, laidWork, type RunAbout, type Seat, textsIn, workItems, workLaid } from "./seat";
import { type HeldSeat, type HoldFor, placeOf, type SeatOwner, type SeatSettings, type Seats } from "./seats";
import type { Message } from "@earendil-works/pi-ai";
import { entriesOf, INPUT, type Item, messageOf, natural, ownInput, QUEUED, VIEW } from "./view";
import { standingHold } from "./forget-admission";
import { standingCutoff } from "./forget-intent";
import { StandingRefusal } from "./forget-standing";
import { WINDOW as WINDOW_KEPT } from "./edits";
import { emptyUsage } from "../loop/budget";
import { tokensOf } from "../model/tokens";

/** Entry marking a standing session's stretch boundary on its Pi conversation (data-only). */
export const ENTRY_STRETCH = "rph.stretch";
/** Entry carrying a replayed stretch's own work copied once whole onto a forked standing conversation (4.90 Commit 9). */
export const ENTRY_RELAID = "rph.relaid";

/** Pending sub-turn begin/fork point for a standing session (`SessionsApi.beginAt`, RPE 4.75). */
export type StandingBeginAt = {
  forTurn: string;
  conversation: number;
  entry: number;
  fromTurn: string;
  fromStretch?: string;
  at: number;
};

/** A session's index, by its key: its stretches as they began, its inbox as given, the items of it no stretch took, all forked conversation ids, any pending sub-turn beginAt, scenes already shown `scene_closed`, any pending `{{#hand}}` notices from another's hand, when it was last asked to tidy itself, and when another's hand last edited its window. */
export type IndexDoc = {
  stretches: string[];
  inbox: string[];
  open: string[];
  conversations?: number[];
  beginAt?: StandingBeginAt;
  shownClosedScenes?: string[];
  hand?: HandNotice[];
  lastTidyAt?: number;
  lastHandAt?: number;
};

export const INDEX = defineDocFamily<IndexDoc, null>({
  kind: "rph.standing",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({ stretches: [], inbox: [], open: [] }),
  checkpointWhen: () => true,
});

/** A stretch's record, by its id (`StoredStretch`). */
export const STRETCH = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.stretch",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/** An inbox item, by its id (`StoredItem`). */
export const ITEM = defineDocFamily<JsonObject, JsonObject>({
  kind: "rph.inbox",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/**
 * A stretch's window as an earlier build kept it, by the stretch's id: `{ kept }`, the `KeptWindow`
 * as JSON, each thing's text named by the hash it is kept under (`textHash`, a `TEXT` document), or,
 * by a build before that, held inline (`text`). Read where the stretch's work keeps no state of its
 * window in its conversation's record (`rph.window`), and written no more.
 */
export const WINDOW = defineDocFamily<JsonObject, null>({
  kind: "rph.stretch-window",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
});

/**
 * A text an earlier build's stretch window kept of a thing let go or at hand, by its sha-256 in hex:
 * `{ text }`. Read for the window documents that name it; written no more.
 */
export const TEXT = defineDocFamily<JsonObject, null>({
  kind: "rph.window-text",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
});

/**
 * A stretch as its document keeps it: its entries are those of the conversation after `from`, to
 * `last` once it ended; `opening`, how many of the items it took it took at its start (those after
 * were taken at work: urgent words at a request, or by `listen`); `handed`, the items laid in its
 * input, by name with each text's hash (absent in a record written before it was kept: none; held by
 * a later stretch only while its work holds that input); `fired`, the rules `repeat: once per
 * session` given to its session in it, by `<rule> <definition>` (absent: none); `givenBack`, it gave
 * back what it took, its input never laid or taken out of its work before any request went (absent:
 * it did not, or a build before this one wrote it).
 */
type StoredStretch = StretchRecord & { from: number; last?: number; conversation?: number; opening?: number; handed?: HandedItems; fired?: string[]; givenBack?: true; handoff?: true };

/** An inbox item as its document keeps it, with the stretch that took it. */
type StoredItem = InboxItem & { taken?: { stretch: string; at: number } };

/** A part of a session's record that cannot be read: which, what it holds, and why. Nothing is made in its place. */
export class StandingRecordUnreadable extends Error {
  readonly code = "standing_record_unreadable";
  readonly session: string;
  readonly part: "index" | "stretch" | "item" | "window" | "work";
  readonly id: string;
  readonly why: string;
  readonly value: unknown;

  constructor(session: string, part: StandingRecordUnreadable["part"], id: string, why: string, value: unknown) {
    super(`The record of standing session ${session} cannot be read: its ${part} ${id} ${why}.`);
    this.session = session;
    this.part = part;
    this.id = id;
    this.why = why;
    this.value = value;
  }
}

const STATUSES: Record<StretchStatus, true> = { working: true, done: true, asked: true, limit: true, stopped: true, failed: true, cut: true };

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((one) => typeof one === "string");
}

/** A value as JSON, copied whole: what a document stores. */
function plain<T>(value: T): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

/** The root session's id a standing session's key is kept under (`st-character-c-12`). */
export function standingSession(key: SessionKey): string {
  return `st-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

/** Each process's state of a seat holding standing sessions: its stretches at work here, its settle at its open, and its standing conversation keys. */
interface SeatState {
  live: Set<string>;
  settled?: Promise<void>;
  /** What the open's settle marked `cut`, until a record's `settle` answers it. */
  unanswered: StretchRecord[];
  /** Standing conversation id -> session key, for waking listeners when a new generation parks at `beforeTurn`. */
  keys: Map<ConversationId, SessionKey>;
  /** Whether this `StandingRecords` has attached its `onUnclaimed` listener to this seat. */
  watched?: WeakSet<StandingRecords>;
}

const STATES = new WeakMap<Seat, SeatState>();

function stateOf(seat: Seat): SeatState {
  let state = STATES.get(seat);
  if (state === undefined) {
    state = { live: new Set(), unanswered: [], keys: new Map() };
    STATES.set(seat, state);
  }
  return state;
}

/** The key of a standing session's conversation on its chat's seat. */
function conversationKey(key: SessionKey): string {
  return `standing:${key}`;
}

/** A new stretch can reuse a conversation whose last run still has an ABOUT.
 * Pin that identity to the placed submission until the runner records its own. */
async function openingPin(seat: Seat, conversation: ConversationId, input: SubmissionId | undefined) {
  if (input === undefined) return {};
  return { opening: { input, prior: (await seat.about(conversation, seat.own))?.run ?? null } };
}

/** Only the original, still untouched opening can be cut before a runner claimed it. */
export async function unclaimedOpening(seat: Seat, conversation: ConversationId, first: EntryId, inputs: readonly SubmissionId[], run: unknown): Promise<boolean> {
  const handle = await seat.harness.conversation(conversation, seat.own);
  const last = (await handle?.entries({ minEntryId: first, order: "descending" }, 1, undefined, seat.own))?.items[0];
  if (last?.kind !== ENTRY_STRETCH || !isObject(last.data) || typeof last.data.id !== "string" || !inputs.length) return false;
  const stretch = await seat.harness.snapshot(STRETCH, last.data.id, seat.own);
  const took = stretch?.took;
  if (stretch?.status !== "working" || stretch.id !== last.data.id || stretch.conversation !== conversation ||
      stretch.from !== first - 1 || stretch.opening !== inputs.length || !isStrings(took) || took.length !== inputs.length) return false;
  const pin = last.data.opening;
  if (!isObject(pin) || pin.input !== inputs[0] || pin.prior !== (run ?? null)) return false;
  const placed = await seat.placedSaidOf(conversation, inputs, seat.own);
  const key = placed[0]?.data.to;
  return !!key && placed[0]?.entryId === first && placed.length === inputs.length &&
    placed.every((p, i) => p.data.to === key && p.data.id === took[i]) &&
    await seat.find(conversationKey(key), seat.own) === conversation;
}

/** The records of a process's standing sessions, each on its chat's seat, held through the harness's seats and the host's port; every time they stamp is the host's `clock`'s. */
export class StandingRecords implements SessionRecords {
  readonly #seats: Seats;
  readonly #port: DurablePort;
  readonly #settings: () => SeatSettings;
  readonly #log: Log;
  readonly #clock: Clock;
  readonly #wakeListeners = new Set<(user: string, chat: string, key: SessionKey, runKey: SubmissionId) => void>();
  readonly #helperListeners = new Set<(user: string, chat: string, helper: { taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }) => void>();

  constructor(seats: Seats, port: DurablePort, settings: () => SeatSettings, log: Log, clock: Clock) {
    this.#seats = seats;
    this.#port = port;
    this.#settings = settings;
    this.#log = log;
    this.#clock = clock;
  }

  onWake(listener: (user: string, chat: string, key: SessionKey, runKey: SubmissionId) => void): () => void {
    this.#wakeListeners.add(listener);
    return () => this.#wakeListeners.delete(listener);
  }

  onSurvivingHelper(listener: (user: string, chat: string, helper: { taskId: TaskId; helperConversation: ConversationId; input: HelperReporterInput }) => void): () => void {
    this.#helperListeners.add(listener);
    return () => this.#helperListeners.delete(listener);
  }

  /** Attaches the unclaimed-run watcher for `user`/`chat` to `seat` once, and notifies surviving `wait: false` helpers of resting standing sessions. */
  watchSeat(seat: Seat, user: string, chat: string): void {
    const state = stateOf(seat);
    state.watched ??= new WeakSet();
    if (state.watched.has(this)) return;
    state.watched.add(this);
    seat.onUnclaimed((conversation, runKey) => {
      if (this.#wakeListeners.size === 0) return;
      void (async () => {
        let key = state.keys.get(conversation);
        if (key === undefined) {
          const named = await seat.keyOfConversation(conversation, seat.own);
          if (named !== undefined && named.startsWith("standing:")) {
            key = named.slice("standing:".length);
          }
        }
        if (key === undefined) return;
        const end = this.#seats.standingAdmissions?.enter(user, chat, [key]);
        try {
          if (end && await seat.find(conversationKey(key), seat.own) !== conversation) return;
          state.keys.set(conversation, key);
          for (const listener of [...this.#wakeListeners]) listener(user, chat, key, runKey);
        } finally { end?.(); }
      })().catch(() => undefined);
    });
    if (this.#helperListeners.size > 0) {
      void (async () => {
        const active = await seat.activeHelpers(undefined, seat.own);
        for (const helper of active) {
          if (!helper.input.wakeStarter) continue;
          if (seat.isTaken(helper.helperConversation)) continue;
          if (!(await seat.isLive(helper.helperConversation, seat.own))) continue;
          // If the starter standing session itself has a surviving `#fromRestart` generation, let its own `resumeParked` take up the helper when it resumes.
          if ((await seat.fromRestart(helper.input.callerConversation, seat.own)) !== undefined) continue;
          for (const listener of [...this.#helperListeners]) listener(user, chat, helper);
        }
      })().catch(() => undefined);
    }
  }

  async admitOn(
    user: string,
    chat: string,
    target: ConversationId | string,
    data: SaidData,
    options?: { requestId?: string; notify?: SubmissionNotify; passive?: boolean; whenBusy?: "steer" | "followUp" | "reject"; whenIdle?: "reject" },
  ): Promise<{ id: SubmissionId; status: "queued" | "placed" | "done" | "unanswered" }> {
    const owner = this.#owner(user, chat, typeof target === "string" && target.startsWith("standing:") ? target.slice(9) : "_");
    const held = await standingHold(this.#seats, owner, this.#settings());
    try {
      this.watchSeat(held.seat, user, chat);
      const conv = typeof target === "string" ? await held.seat.conversation(target, held.seat.own) : target;
      return await held.seat.admitSaid(conv, data, options);
    } finally {
      held.release();
    }
  }

  async queuedOn(user: string, chat: string, target: ConversationId | string): Promise<{ submissionId: SubmissionId; data: SaidData }[]> {
    const owner = this.#owner(user, chat, typeof target === "string" && target.startsWith("standing:") ? target.slice(9) : "_");
    const held = await (typeof target === "string" ? this.#stored(owner) : standingHold(this.#seats, owner, this.#settings()));
    if (!held) return [];
    try {
      this.watchSeat(held.seat, user, chat);
      const conv = typeof target === "string" ? await held.seat.find(target, held.seat.own) : target;
      if (conv === undefined) return [];
      return (await held.seat.queuedSaid(conv, held.seat.own)).map(({ submissionId, data }) => ({ submissionId, data }));
    } finally {
      held.release();
    }
  }

  async withdrawOn(user: string, chat: string, ids: readonly SubmissionId[]): Promise<void> {
    if (ids.length === 0) return;
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      for (const id of ids) await held.seat.withdraw(id);
    } finally {
      held.release();
    }
  }

  async leaveTurn(user: string, chat: string, turn: string): Promise<void> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      await held.seat.leaveTurnSaid(turn, held.seat.own);
    } finally {
      held.release();
    }
  }

  async showTurn(user: string, chat: string, turn: string): Promise<void> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      await held.seat.showTurnSaid(turn, held.seat.own);
    } finally {
      held.release();
    }
  }

  async ensureConversation(user: string, chat: string, key: SessionKey): Promise<ConversationId> {
    const owner = this.#owner(user, chat, key);
    const held = await standingHold(this.#seats, owner, this.#settings());
    try {
      this.watchSeat(held.seat, user, chat);
      const conv = await held.seat.conversation(conversationKey(key), held.seat.own);
      stateOf(held.seat).keys.set(conv, key);
      return conv;
    } finally {
      held.release();
    }
  }

  async interruptParkedSay(user: string, chat: string, match: ReverseMatch): Promise<SessionKey[]> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return [];
    try {
      return await held.seat.interruptParkedSay(match);
    } finally {
      held.release();
    }
  }

  async answerDirectParkedSay(user: string, chat: string, answer: DirectAnswer): Promise<SessionKey[]> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return [];
    try {
      return await held.seat.answerDirectParkedSay(answer);
    } finally {
      held.release();
    }
  }

  async parkedWaitersOf(user: string, chat: string, by: SessionKey): Promise<SessionKey[]> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return [];
    try {
      return await held.seat.parkedWaitersOf(by);
    } finally {
      held.release();
    }
  }

  async signalRunStatus(user: string, chat: string, key: SessionKey, status: "limit" | "failed" | "stopped", words = "", stretch?: string, why?: string, back?: boolean): Promise<void> {
    const owner = this.#owner(user, chat, key);
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      const conv = await held.seat.find(conversationKey(key), held.seat.own);
      if (conv !== undefined) await held.seat.signalRunStatus(conv, status, words, stretch, why, back);
    } finally {
      held.release();
    }
  }

  async waitForReadyReporters(user: string, chat: string, key: SessionKey): Promise<void> {
    const owner = this.#owner(user, chat, key);
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      const conv = await held.seat.find(conversationKey(key), held.seat.own);
      if (conv !== undefined) await held.seat.waitForReadyReporters(conv);
    } finally {
      held.release();
    }
  }

  async notifyHeard(user: string, chat: string, options?: { waitForTask?: TaskId; excludeTaskId?: TaskId; onlyOpenBusy?: boolean }): Promise<void> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      await held.seat.notifyHeard(options);
    } finally {
      held.release();
    }
  }

  async parkedStates(user: string, chat: string): Promise<{ listening: ReadonlySet<SessionKey>; waitingOn: ReadonlyMap<SessionKey, ReadonlySet<SessionKey>> }> {
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return { listening: new Set(), waitingOn: new Map() };
    try {
      return await held.seat.parkedStates();
    } finally {
      held.release();
    }
  }

  async isSessionLive(user: string, chat: string, key: SessionKey): Promise<boolean> {
    const owner = this.#owner(user, chat, key);
    const held = await this.#stored(owner);
    if (!held) return false;
    try {
      const conv = await held.seat.find(conversationKey(key), held.seat.own);
      if (conv === undefined) return false;
      return (await held.seat.liveGeneration(conv, held.seat.own)) !== undefined;
    } finally {
      held.release();
    }
  }

  async omitHeardSaid(user: string, chat: string, conversation: ConversationId, itemIds: readonly string[]): Promise<void> {
    if (itemIds.length === 0) return;
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return;
    try {
      await held.seat.omitHeardSaid(conversation, itemIds);
    } finally {
      held.release();
    }
  }

  async abortSessionHelpers(user: string, chat: string, key: SessionKey): Promise<void> {
    if (this.#seats.ended) return;
    const owner = this.#owner(user, chat, key);
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner);
      if (!held) return;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return;
      throw error;
    }
    try {
      const conv = await held.seat.find(conversationKey(key), held.seat.own);
      if (conv !== undefined) await held.seat.abortHelpers({ conversation: conv }, held.seat.own);
    } finally {
      await held.letGo();
    }
  }

  async abortTurnHelpers(user: string, chat: string, turn: string): Promise<void> {
    if (this.#seats.ended) return;
    const owner = this.#owner(user, chat, "_");
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner);
      if (!held) return;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return;
      throw error;
    }
    try {
      await held.seat.abortHelpers({ turn }, held.seat.own);
    } finally {
      await held.letGo();
    }
  }

  async holdWork(user: string, chat: string, key: SessionKey): Promise<{ loops: TeamLoops; release(): void; close(): Promise<void> }> {
    const owner = this.#owner(user, chat, key);
    const held = await standingHold(this.#seats, owner, this.#settings(), "work");
    this.watchSeat(held.seat, user, chat);
    return {
      loops: held.seat.teamLoops(standingSession(key)),
      release: () => held.release(),
      close: () => held.close(),
    };
  }

  invalidate(seat: Seat, key: SessionKey, conversations: readonly number[]) {
    const state = stateOf(seat);
    for (const id of conversations) {
      if (state.keys.get(id as ConversationId) === key) state.keys.delete(id as ConversationId);
    }
  }

  sessionOf(key: SessionKey): string {
    return standingSession(key);
  }

  async exists(scope: Scope, key: SessionKey): Promise<boolean> {
    const owner = this.#owner(scope.user, scope.chat, key);
    // A look makes nothing: nothing kept of the chat's (its database, or an earlier build's of the session, which a hold carries), no record.
    const held = await this.#stored(owner);
    if (!held) return false;
    try {
      return (await held.seat.harness.snapshot(INDEX, key, held.seat.own)) !== undefined;
    } finally {
      held.release();
    }
  }

  async open(scope: Scope, key: SessionKey): Promise<SessionRecord> {
    const owner = this.#owner(scope.user, scope.chat, key);
    const work = () => this.#open(owner, scope, key);
    const guard = this.#seats.standingAdmissions;
    return guard ? guard.use(scope.user, scope.chat, [key], work) : work();
  }

  async #open(owner: SeatOwner, scope: Scope, key: SessionKey) {
    const file = await placeOf(this.#port, owner);
    // A host that reads alone carries nothing: where the chat has no database yet and an earlier build kept this session in one of its own, it is said so, never read as empty.
    if (this.#port.readOnly === true && !existsSync(file)) {
      const pending = await this.#seats.pendingCarry(owner, this.#settings());
      if (pending !== undefined) throw new SeatCarryPending(pending.path!);
    }
    const record = new StandingRecord(key, owner, this.#seats, this.#settings, this.#log, this.#clock, (seat) => this.watchSeat(seat, scope.user, scope.chat!));
    // Its index made in its chat's database where there is none (the database too), and a stretch an earlier process left at work settled.
    await record.ready(this.#port.readOnly !== true);
    return record;
  }

  async stopParked(user: string, chat: string, key: SessionKey): Promise<boolean> {
    // Once the harness has closed nothing is at work, and no database is opened to look.
    if (this.#seats.ended) return false;
    const owner = this.#owner(user, chat, key);
    // A chat with no database has nothing parked: none is made by looking.
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner, true);
      if (!held) return false;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return false;
      throw error;
    }
    try {
      const conversation = await held.seat.find(conversationKey(key), held.seat.own);
      if (conversation === undefined) return false;
      const disarmedBefore = await held.seat.disarmQueuedSaid(conversation, held.seat.own);
      const stoppedGen = await held.seat.stop(conversation, held.seat.own);
      const disarmedAfter = stoppedGen ? await held.seat.disarmQueuedSaid(conversation, held.seat.own) : false;
      return stoppedGen || disarmedBefore || disarmedAfter;
    } finally {
      await held.letGo();
    }
  }

  /** Disarms queued unplaced waking `rph.said` submissions on `key`'s conversation without blocking on any active generation. */
  async disarmSession(user: string, chat: string, key: SessionKey): Promise<boolean> {
    if (this.#seats.ended) return false;
    const owner = this.#owner(user, chat, key);
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner, true);
      if (!held) return false;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return false;
      throw error;
    }
    try {
      const conversation = await held.seat.find(conversationKey(key), held.seat.own);
      if (conversation === undefined) return false;
      return await held.seat.disarmQueuedSaid(conversation, held.seat.own);
    } finally {
      await held.letGo();
    }
  }

  /** Whether Pi Durable's record on the chat's seat holds any live generation or queued waking words tagged with `turn`. */
  async hasLiveTurnWork(user: string, chat: string, turn: string): Promise<boolean> {
    if (this.#seats.ended) return false;
    const owner = this.#owner(user, chat, "_");
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner);
      if (!held) return false;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return false;
      throw error;
    }
    try {
      return await held.seat.hasLiveTurnWork(turn, held.seat.own);
    } finally {
      held.release();
    }
  }

  /** Disarms queued unplaced waking `rph.said` submissions tagged with `turn` on the chat's seat without blocking on active generations. */
  async disarmTurnSaid(user: string, chat: string, turn: string, options?: { excludeJobs?: boolean; only?: "owed" }): Promise<boolean> {
    if (this.#seats.ended) return false;
    const owner = this.#owner(user, chat, "_");
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner, true);
      if (!held) return false;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return false;
      throw error;
    }
    try {
      return await held.seat.disarmTurnSaid(turn, held.seat.own, options);
    } finally {
      await held.letGo();
    }
  }

  /** Stops every live or parked generation on the chat's seat tagged with `turn` through Pi Durable and disarms queued waking `rph.said` waves. */
  async stopTurnParked(user: string, chat: string, turn: string, options?: { excludeJobs?: boolean; only?: "owed" }): Promise<boolean> {
    if (this.#seats.ended) return false;
    const owner = this.#owner(user, chat, "_");
    let held: HeldSeat | undefined;
    try {
      held = await this.#stored(owner, true);
      if (!held) return false;
    } catch (error) {
      if (this.#seats.ended || (error instanceof Error && (error as { code?: unknown }).code === "harness_closed")) return false;
      throw error;
    }
    try {
      return await held.seat.stopTurnGenerations(turn, held.seat.own, options);
    } finally {
      await held.letGo();
    }
  }

  /** Surviving parked run (`fromRestart`) on `standing:<key>` after a restart, if any. */
  async standingRestartRun(user: string, chat: string, key: SessionKey): Promise<SubmissionId | undefined> {
    if (this.#seats.ended) return undefined;
    const owner = this.#owner(user, chat, key);
    const held = await this.#stored(owner);
    if (!held) return undefined;
    try {
      const conv = await held.seat.find(conversationKey(key), held.seat.own);
      if (conv === undefined) return undefined;
      return await held.seat.fromRestart(conv, held.seat.own);
    } finally {
      held.release();
    }
  }

  /** All standing sessions on `chat`'s seat that currently have a surviving parked run (`fromRestart`). */
  async standingRestartRuns(user: string, chat: string): Promise<{ key: SessionKey; runKey: SubmissionId }[]> {
    if (this.#seats.ended) return [];
    const owner = this.#owner(user, chat, "_");
    const held = await this.#stored(owner);
    if (!held) return [];
    try {
      const out: { key: SessionKey; runKey: SubmissionId }[] = [];
      for (const docKey of await held.seat.scanDocKeys(KEYS.definition.kind, held.seat.own)) {
        if (!docKey.startsWith("standing:")) continue;
        const conv = await held.seat.find(docKey, held.seat.own);
        if (conv === undefined) continue;
        const runKey = await held.seat.fromRestart(conv, held.seat.own);
        if (runKey !== undefined) out.push({ key: docKey.slice("standing:".length), runKey });
      }
      return out;
    } finally {
      held.release();
    }
  }

  /** Latest stretch record of `standing:<key>` caused by `jobId`, if any (used after restart to detect already-finished standing jobs). */
  async standingJobStretch(user: string, chat: string, key: SessionKey, jobId: string): Promise<StretchRecord | undefined> {
    if (this.#seats.ended) return undefined;
    const owner = this.#owner(user, chat, key);
    const held = await this.#stored(owner);
    if (!held) return undefined;
    try {
      const index = await held.seat.harness.snapshot(INDEX, key, held.seat.own);
      const ids = Array.isArray(index?.["stretches"]) ? (index["stretches"] as string[]) : [];
      for (let i = ids.length - 1; i >= 0; i -= 1) {
        const snap = await held.seat.harness.snapshot(STRETCH, ids[i]!, held.seat.own);
        if (snap === undefined) continue;
        const cause = snap["cause"] as Record<string, unknown> | undefined;
        if (cause !== undefined && cause["job"] === jobId) return stretchRecord(snap as unknown as StoredStretch);
      }
      return undefined;
    } finally {
      held.release();
    }
  }

  /**
   * Each stretch of the standing sessions `keys` with where its agent ran and as whom, as its record
   * says (`StretchRecord.ran`; none on a stretch an earlier build recorded): read alone, settling
   * nothing and making nothing, where the chat keeps a database.
   */
  async ranOf(user: string, chat: string, keys: readonly SessionKey[]): Promise<{ key: SessionKey; ran?: StretchRan }[]> {
    const [first] = keys;
    if (first === undefined) return [];
    const owner = this.#owner(user, chat, first);
    owner.names = [...keys];
    const held = await this.#stored(owner);
    if (!held) return [];
    try {
      const out: { key: SessionKey; ran?: StretchRan }[] = [];
      for (const key of keys) {
        const index = await held.seat.harness.snapshot(INDEX, key, held.seat.own);
        const ids = Array.isArray(index?.["stretches"]) ? (index["stretches"] as string[]) : [];
        for (const id of ids) {
          const ran = (await held.seat.harness.snapshot(STRETCH, id, held.seat.own))?.["ran"] as StretchRan | undefined;
          out.push({ key, ...(ran !== undefined ? { ran } : {}) });
        }
      }
      return out;
    } finally {
      held.release();
    }
  }

  /**
   * Captures current conversation/entry cursors and queued `rph.said` IDs for every standing
   * session on `seat` at reply release (RPE 4.75). Reuses the already-held chat seat with zero
   * extra DB opens.
   */
  async snapshotCursors(
    _user: string,
    _chat: string,
    seat: Seat,
  ): Promise<{ standing: NonNullable<TurnReleasePoint["standing"]>; queuedSaid: Record<string, string[]> }> {
    const standing: NonNullable<TurnReleasePoint["standing"]> = {};
    const queuedSaid: Record<string, string[]> = {};
    const keys = await seat.keysOf(INDEX.definition.kind);
    for (const key of keys) {
      const conv = await seat.find(conversationKey(key), seat.own);
      if (conv === undefined) continue;
      const handle = await seat.harness.conversation(conv, seat.own);
      if (handle === undefined) continue;
      const page = await handle.entries({ order: "descending" }, 1, undefined, seat.own);
      const latest = page.items[0]?.id as number | undefined;
      const indexSnap = await seat.harness.snapshot(INDEX, key, seat.own);
      const stretches = Array.isArray(indexSnap?.["stretches"]) ? (indexSnap["stretches"] as string[]) : [];
      const stretch = stretches.at(-1);
      if (latest !== undefined && latest > 0) {
        standing[key] = { conversation: conv as number, entry: latest, ...(stretch !== undefined ? { stretch } : {}) };
      }
      const queued = await seat.queuedSaid(conv, seat.own);
      queuedSaid[String(conv)] = queued.map((q) => q.data.id);
    }
    return { standing, queuedSaid };
  }

  /**
   * Sets a sub-turn begin/fork point for standing session `key` (`SessionsApi.beginAt`, RPE 4.75):
   * forks `key`'s conversation at the exact release/explicit entry, withdraws any untaken
   * `rph.said` inbox words queued after that point, updates `KEYS("standing:" + key)` to the fork
   * so the new attempt's waking words land directly on it, and records `INDEX.beginAt`.
   */
  async beginStandingAt(
    scope: Scope & { turn: string },
    key: SessionKey,
    point: { turn: string; at: "release" | number },
    release?: TurnReleasePoint,
  ): Promise<BeginAtResult> {
    const owner = this.#owner(scope.user, scope.chat, key);
    const held = await this.#stored(owner);
    if (!held) return { target: key, applied: false, cutWords: 0 };
    try {
      const seat = held.seat;
      const currentConv = await seat.find(conversationKey(key), seat.own);
      const indexSnap = await seat.harness.snapshot(INDEX, key, seat.own);
      const stretchIds = Array.isArray(indexSnap?.["stretches"]) ? (indexSnap["stretches"] as string[]) : [];
      let sourceConv: ConversationId | undefined;
      let cutEntryId: number | undefined;
      let cutAt: number = release?.at ?? this.#clock.now();
      let fromStretch: string | undefined;
      let keepQueuedIds: ReadonlySet<string> | undefined;

      if (point.at === "release") {
        const rel = release?.standing?.[key];
        if (rel === undefined) return { target: key, applied: false, cutWords: 0 };
        if (await standingCutoff(seat, key) && rel.conversation !== currentConv &&
          !indexSnap?.conversations?.includes(rel.conversation)) return { target: key, applied: false, cutWords: 0 };
        sourceConv = rel.conversation as ConversationId;
        cutEntryId = rel.entry;
        fromStretch = rel.stretch;
        const kept = release?.queuedSaid?.[String(sourceConv)];
        if (kept !== undefined) keepQueuedIds = new Set(kept);
      } else {
        // Explicit numeric entry id: find the stretch on `point.turn` (or current conversation) holding that entry.
        const candidates = new Set<ConversationId>();
        if (currentConv !== undefined) candidates.add(currentConv);
        for (const sid of [...stretchIds].reverse()) {
          const snap = await seat.harness.snapshot(STRETCH, sid, seat.own);
          if (snap === undefined) continue;
          const conv = (typeof snap["conversation"] === "number" ? snap["conversation"] : currentConv) as ConversationId | undefined;
          if (conv !== undefined) candidates.add(conv);
          if (snap["turn"] === point.turn && fromStretch === undefined) fromStretch = sid;
        }
        for (const conv of candidates) {
          const handle = await seat.harness.conversation(conv, seat.own);
          if (handle === undefined) continue;
          const all = await entriesOf(handle, seat.own);
          const matched = all.find((e) => (e.id as number) === point.at);
          if (matched !== undefined) {
            sourceConv = conv;
            cutEntryId = point.at;
            const dataAt = isObject(matched.data) && typeof matched.data["at"] === "number" ? matched.data["at"] : undefined;
            const modelAt = matched.model?.[0] && "timestamp" in matched.model[0] && typeof matched.model[0].timestamp === "number" ? matched.model[0].timestamp : undefined;
            cutAt = dataAt ?? modelAt ?? cutAt;
            break;
          }
        }
        if (sourceConv === undefined || cutEntryId === undefined) return { target: key, applied: false, cutWords: 0 };
      }

      // Inspect queued `rph.said` submissions on `sourceConv` (and `currentConv` if different) and cut any queued after the cutoff.
      const checkConvs = new Set<ConversationId>([sourceConv]);
      if (currentConv !== undefined) checkConvs.add(currentConv);
      let cutWords = 0;
      const carriedWords: { submissionId: SubmissionId; data: SaidData }[] = [];
      for (const conv of checkConvs) {
        const queued = await seat.queuedSaid(conv, seat.own);
        for (const one of queued) {
          const afterCut =
            keepQueuedIds !== undefined
              ? !keepQueuedIds.has(one.data.id) && (one.data.turn === point.turn || one.data.at >= cutAt)
              : one.data.at > cutAt;
          if (afterCut) {
            await seat.withdraw(one.submissionId);
            cutWords += 1;
          } else {
            await seat.withdraw(one.submissionId);
            carriedWords.push({ submissionId: one.submissionId, data: one.data });
          }
        }
      }

      const targetConv = await seat.harness.commit(async (tx) => {
        const forked = await tx.forkConversation(sourceConv, cutEntryId as EntryId, { ownership: { kind: "ownerless" } });
        const keyDoc = await tx.doc(KEYS, conversationKey(key), forked.id as number);
        keyDoc.id = forked.id as number;
        const idx = await tx.doc(INDEX, key, null);
        const existingConvs = Array.isArray(idx.conversations) ? [...idx.conversations] : [];
        if (currentConv !== undefined && !existingConvs.includes(currentConv as number)) existingConvs.push(currentConv as number);
        if (!existingConvs.includes(forked.id as number)) existingConvs.push(forked.id as number);
        idx.conversations = existingConvs;
        idx.beginAt = {
          forTurn: scope.turn,
          conversation: forked.id as number,
          entry: cutEntryId,
          fromTurn: point.turn,
          ...(fromStretch !== undefined ? { fromStretch } : {}),
          at: cutAt,
        };
        return forked.id;
      }, seat.own);

      stateOf(seat).keys.set(targetConv, key);
      for (const one of carriedWords) {
        await seat.admitSaid(targetConv, one.data, { passive: true, requestId: `carry:${one.data.id}:${scope.turn}`, standalone: true });
      }
      return { target: key, applied: true, entry: cutEntryId, cutWords };
    } finally {
      held.release();
    }
  }

  /**
   * Reads what standing session `key` currently holds in its Pi conversation window (`4.48 (d)`):
   * `call:<id>` tool results in Pi's live `ContextView` and handed/back/work things tracked in the
   * latest `rph.window` entry, sorted largest `tokens` first. Calls no model.
   */
  async holding(
    user: string,
    chat: string,
    key: SessionKey,
    options: { ratio: number; whatOf(kind: string, what: JsonObject): string; line?: LineOf; activeTurns?: readonly string[] },
  ): Promise<StandingWindowView> {
    const held = await standingHold(this.#seats, this.#owner(user, chat, key), this.#settings(), "step");
    try {
      const seat = held.seat;
      const idxSnap = await seat.harness.snapshot(INDEX, key, seat.own);
      const lastTidyAt = typeof idxSnap?.["lastTidyAt"] === "number" ? idxSnap["lastTidyAt"] : undefined;
      const lastHandAt = typeof idxSnap?.["lastHandAt"] === "number" ? idxSnap["lastHandAt"] : undefined;
      const stamps = { ...(lastTidyAt !== undefined ? { lastTidyAt } : {}), ...(lastHandAt !== undefined ? { lastHandAt } : {}) };
      const conversation = await seat.find(conversationKey(key), seat.own);
      if (conversation === undefined) {
        return { key, tokens: 0, count: 0, atWork: false, items: [], ...stamps };
      }
      const handle = await seat.harness.conversation(conversation, seat.own);
      if (handle === undefined) {
        return { key, tokens: 0, count: 0, atWork: false, items: [], ...stamps };
      }
      const [view, allEntries] = await Promise.all([handle.context(seat.own), entriesOf(handle, seat.own)]);
      const tipStretch = await this.#tipEndedStretch(seat, key, conversation, allEntries, idxSnap);
      const latestKept = latestKeptOf(allEntries);
      const kept = latestKept ?? (tipStretch !== undefined ? await readEarlierStretchKept(seat, tipStretch.id, this.#log, this.sessionOf(key)) : undefined);
      const lastView = lastEarlierViewIndex(allEntries);
      const activeView = activeContextView(view, allEntries, lastView);
      const collected = collectHeld(activeView, kept, options.ratio);
      if (options.line !== undefined) {
        const offFilter = await this.#offPathFilter(seat, idxSnap, conversation, allEntries, options.line, kept, [...collected.keys()], options.activeTurns);
        for (const name of [...collected.keys()]) if (offFilter.isOffPath(name)) collected.delete(name);
      }
      const items: HeldWindowItem[] = [...collected.values()]
        .map((item): HeldWindowItem => ({
          name: item.name,
          kind: item.kind,
          what: options.whatOf(item.kind, item.what),
          tokens: item.tokens,
          state: item.state,
          ...(item.lineTokens !== undefined ? { line: item.lineTokens } : {}),
        }))
        .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
      const itemsTokens = items.reduce((sum, item) => sum + (item.state === "let_go" ? (item.line ?? 0) : item.tokens), 0);
      const tipWindow = tipStretch !== undefined && isObject(tipStretch.snap["window"]) ? tipStretch.snap["window"] : undefined;
      const tipWindowTokens = typeof tipWindow?.["tokens"] === "number" ? tipWindow["tokens"] : undefined;
      const tokens =
        lastView >= 0 && tipWindowTokens !== undefined
          ? latestKept === undefined
            ? tipWindowTokens
            : Math.max(itemsTokens, tipWindowTokens)
          : Math.max(itemsTokens, contextTokensOf(activeView, options.ratio));
      return { key, tokens, count: items.length, atWork: false, items, ...stamps };
    } finally {
      held.release();
    }
  }

  /**
   * Another's hand `let_go` (`4.48 (d)`): writes durable Pi `ContextEdit`s (`rph.window`) directly on
   * `standing:<key>` replacing each named item with `let_go_by` — calling no model — and records a
   * durable `{{#hand}}` notice in `rph.standing` for the session's next piece of work. Every item
   * keeps its full original text in `rph.window` so `window {"bring_back": ["<name>"]}` restores it whole.
   */
  async letGoWindow(
    user: string,
    chat: string,
    key: SessionKey,
    items: readonly { name: string; note?: string }[],
    actor: WindowActor,
    options: { ratio: number; letGoByLine(fields: { name: string; tokens: number; note?: string; why?: string; owner?: true; by?: string }): string; why?: string },
  ): Promise<StandingLetGoResult> {
    if (items.length === 0) return { ok: true, key, names: [], tokens: 0 };
    const held = await standingHold(this.#seats, this.#owner(user, chat, key), this.#settings(), "step");
    try {
      const seat = held.seat;
      const conversation = await seat.find(conversationKey(key), seat.own);
      if (conversation === undefined) return { ok: false, why: "not_held", name: items[0]!.name };
      const handle = await seat.harness.conversation(conversation, seat.own);
      if (handle === undefined) return { ok: false, why: "not_held", name: items[0]!.name };
      const [view, allEntries, idxSnap] = await Promise.all([handle.context(seat.own), entriesOf(handle, seat.own), seat.harness.snapshot(INDEX, key, seat.own)]);
      const texts = textsIn(allEntries);
      const tipStretch = await this.#tipEndedStretch(seat, key, conversation, allEntries, idxSnap);
      const kept = latestKeptOf(allEntries, texts) ?? (tipStretch !== undefined ? await readEarlierStretchKept(seat, tipStretch.id, this.#log, this.sessionOf(key)) : undefined) ?? { things: [] };
      const activeView = activeContextView(view, allEntries, lastEarlierViewIndex(allEntries));
      const collected = collectHeld(activeView, kept, options.ratio);

      // Validate every named item is currently in the session's window before mutating anything.
      const targets: { item: CollectedItem; note?: string }[] = [];
      const seenNames = new Set<string>();
      for (const req of items) {
        if (seenNames.has(req.name)) continue;
        seenNames.add(req.name);
        const found = collected.get(req.name);
        if (found === undefined) return { ok: false, why: "not_held", name: req.name };
        targets.push({ item: found, ...(req.note !== undefined ? { note: req.note } : {}) });
      }

      const nextThings: KeptThing[] = kept.things.map((t) => JSON.parse(JSON.stringify(t)) as KeptThing);
      const upsertThing = (next: KeptThing): void => {
        const idx = nextThings.findIndex((t) => t.name === next.name);
        if (idx >= 0) nextThings[idx] = next;
        else nextThings.push(next);
      };

      const edits: ContextEdit[] = [];
      const replacedEntryContribs = new Map<EntryId, Message[]>();
      const getContrib = (entryId: EntryId, fallback: readonly Message[]): Message[] => {
        let copy = replacedEntryContribs.get(entryId);
        if (copy === undefined) {
          copy = [...fallback];
          replacedEntryContribs.set(entryId, copy);
        }
        return copy;
      };

      // Group slice targets by (entryId, msgIndex) so multiple cuts in one user message update sibling offsets cleanly.
      const sliceGroups = new Map<string, { entryId: EntryId; msgIndex: number; contribution: readonly Message[]; message: Message; cuts: { item: CollectedItem; note?: string; line: string }[] }>();
      let totalTokens = 0;
      let savedDeltaTokens = 0;
      const doneNames: string[] = [];

      for (const { item, note } of targets) {
        const line = options.letGoByLine({
          name: item.name,
          tokens: item.tokens,
          ...(note !== undefined && note !== "" ? { note } : {}),
          ...(options.why !== undefined && options.why !== "" ? { why: options.why } : {}),
          ...actor,
        });
        totalTokens += item.tokens;
        savedDeltaTokens += item.tokens - tokensOf(line, options.ratio);
        doneNames.push(item.name);

        if (item.source === "call") {
          const contrib = getContrib(item.entryId, item.contribution);
          const orig = contrib[item.msgIndex];
          if (orig !== undefined && orig.role === "toolResult") {
            contrib[item.msgIndex] = { ...orig, content: [{ type: "text", text: line }] };
          }
          upsertThing({
            name: item.name,
            kind: "call",
            what: item.what,
            since: item.since,
            text: item.fullText,
            tokens: item.tokens,
            state: "let_go",
            door: line,
          });
        } else if (item.source === "slice" && item.saved?.at !== undefined) {
          const groupKey = `${item.entryId}:${item.msgIndex}`;
          let group = sliceGroups.get(groupKey);
          if (group === undefined) {
            group = { entryId: item.entryId, msgIndex: item.msgIndex, contribution: item.contribution, message: item.message, cuts: [] };
            sliceGroups.set(groupKey, group);
          }
          group.cuts.push({ item, ...(note !== undefined ? { note } : {}), line });
        }
      }

      for (const group of sliceGroups.values()) {
        const origText = messageBodyText(group.message);
        const origHash = hashOf(origText);
        const sortedCuts = group.cuts
          .map((c) => ({ ...c, start: c.item.saved!.at!.start, end: c.item.saved!.at!.end }))
          .sort((a, b) => a.start - b.start);
        // Apply all cuts in order and compute offset mapping for sibling items in the same message.
        let cursor = 0;
        let out = "";
        const applied: { oldStart: number; oldEnd: number; newStart: number; newEnd: number; cut: (typeof sortedCuts)[number] }[] = [];
        for (const cut of sortedCuts) {
          if (cut.start < cursor) continue;
          out += origText.slice(cursor, cut.start);
          const newStart = out.length;
          out += cut.line;
          const newEnd = out.length;
          applied.push({ oldStart: cut.start, oldEnd: cut.end, newStart, newEnd, cut });
          cursor = cut.end;
        }
        out += origText.slice(cursor);
        const newHash = hashOf(out);
        const shiftOffset = (pos: number): number => {
          let delta = 0;
          for (const a of applied) {
            if (a.oldEnd <= pos) delta += (a.newEnd - a.newStart) - (a.oldEnd - a.oldStart);
          }
          return pos + delta;
        };
        // Update sibling KeptThings pointing into this message so `Window.#refind` still locates them.
        const cutNames = new Set(applied.map((a) => a.cut.item.name));
        for (const t of nextThings) {
          if (t.at === undefined || t.at.message !== origHash || cutNames.has(t.name)) continue;
          const ns = shiftOffset(t.at.start);
          const ne = shiftOffset(t.at.end);
          t.at = { message: newHash, start: ns, end: ne, hash: hashOf(out.slice(ns, ne)) };
        }
        for (const a of applied) {
          const { item, line } = a.cut;
          const baseSaved = item.saved!;
          upsertThing({
            ...baseSaved,
            text: item.fullText,
            state: "let_go",
            door: line,
            at: { message: newHash, start: a.newStart, end: a.newEnd, hash: hashOf(line) },
          });
          // Remove any `note` field from the replaced KeptThing so `door` (`let_go_by`) renders cleanly without duplicating notes.
          const updated = nextThings.find((t) => t.name === item.name);
          if (updated !== undefined) delete updated.note;
        }
        const contrib = getContrib(group.entryId, group.contribution);
        const orig = contrib[group.msgIndex];
        if (orig !== undefined && orig.role === "user") {
          contrib[group.msgIndex] = replaceUserMessageText(orig, out);
        }
      }

      for (const [entryId, messages] of replacedEntryContribs) {
        edits.push({ target: entryId, action: "replace", messages });
      }

      const nextKept: KeptWindow = { ...kept, things: nextThings };
      const data = keptData({ state: plain(nextKept), at: 0, sizesOnly: false }, new Set(texts.keys()));
      const notice: HandNotice = {
        id: crypto.randomUUID(),
        at: this.#clock.now(),
        ...actor,
        kind: "let_go",
        names: doneNames,
        ...(options.why !== undefined && options.why !== "" ? { why: options.why } : {}),
      };

      await seat.harness.commit(async (tx) => {
        const entry = await tx.appendEntry(conversation, {
          kind: WINDOW_KEPT,
          ...(edits.length > 0 ? { edits } : {}),
          ...(data !== undefined ? { data } : {}),
        });
        const idx = await tx.doc(INDEX, key, null);
        const existingHand = Array.isArray(idx.hand) ? [...(idx.hand as HandNotice[])] : [];
        idx.hand = [...existingHand, notice];
        idx.lastHandAt = notice.at;
        if (tipStretch !== undefined) {
          const stretchDoc = await tx.doc(STRETCH, tipStretch.id, {});
          if (stretchDoc["id"] === tipStretch.id) {
            stretchDoc["last"] = entry.id as number;
            if (isObject(stretchDoc["window"]) && typeof stretchDoc["window"]["tokens"] === "number") {
              stretchDoc["window"] = { ...stretchDoc["window"], tokens: Math.max(0, (stretchDoc["window"]["tokens"] as number) - savedDeltaTokens) };
            }
          }
        }
      }, seat.own);

      return { ok: true, key, names: doneNames, tokens: totalTokens };
    } finally {
      held.release();
    }
  }

  /**
   * Another's hand `handoff` (`4.48 (d)`): commits Pi's own `pi.reset` (`ResetEntry`, `head: "self"`),
   * a fresh handoff `rph.input` from `handoff.note` + any `keep` items, and an `rph.window` keeping
   * every pre-handoff item's full text recoverable by name via `window {"bring_back": [...]}` — calling
   * no model — plus a durable `{{#hand}}` notice in `rph.standing` for the session's next piece.
   */
  async handoffWindow(
    user: string,
    chat: string,
    key: SessionKey,
    handoff: { note: string; keep?: readonly string[] },
    actor: WindowActor,
    options: { ratio: number; renderKept(fields: { note: string; things: { name: string; text: string }[] }): string; why?: string; line?: LineOf; activeTurns?: readonly string[] },
  ): Promise<StandingHandoffResult> {
    const held = await standingHold(this.#seats, this.#owner(user, chat, key), this.#settings(), "step");
    try {
      const seat = held.seat;
      const keepNames = [...new Set(handoff.keep ?? [])];
      const existingConv = await seat.find(conversationKey(key), seat.own);
      if (existingConv === undefined && keepNames.length > 0) {
        return { ok: false, why: "not_held", name: keepNames[0]! };
      }
      const conversation = existingConv ?? (await seat.conversation(conversationKey(key), seat.own));
      stateOf(seat).keys.set(conversation, key);
      const handle = await seat.harness.conversation(conversation, seat.own);
      if (handle === undefined) {
        return { ok: false, why: "not_held", name: keepNames[0] ?? "" };
      }
      const [view, allEntries, idxSnap] = await Promise.all([handle.context(seat.own), entriesOf(handle, seat.own), seat.harness.snapshot(INDEX, key, seat.own)]);
      const texts = textsIn(allEntries);
      const tipStretch = await this.#tipEndedStretch(seat, key, conversation, allEntries, idxSnap);
      const kept = latestKeptOf(allEntries, texts) ?? (tipStretch !== undefined ? await readEarlierStretchKept(seat, tipStretch.id, this.#log, this.sessionOf(key)) : undefined) ?? { things: [] };
      const activeView = activeContextView(view, allEntries, lastEarlierViewIndex(allEntries));
      const collected = collectHeld(activeView, kept, options.ratio);
      const offFilter = options.line !== undefined ? await this.#offPathFilter(seat, idxSnap, conversation, allEntries, options.line, kept, [...collected.keys()], options.activeTurns) : undefined;
      if (offFilter !== undefined) {
        for (const name of [...collected.keys()]) if (offFilter.isOffPath(name)) collected.delete(name);
      }
      const goneByName = new Map(kept.things.filter((t) => t.state === "gone" && t.text !== undefined && offFilter?.isOffPath(t.name) !== true).map((t) => [t.name, t] as const));

      const keptList: { name: string; kind: KeptThing["kind"]; what: JsonObject; since: number; text: string; tokens: number; hash?: string }[] = [];
      for (const name of keepNames) {
        const found = collected.get(name);
        if (found !== undefined) {
          keptList.push({ name: found.name, kind: found.kind, what: found.what, since: found.since, text: found.fullText, tokens: found.tokens, ...(found.saved?.hash !== undefined ? { hash: found.saved.hash } : {}) });
          continue;
        }
        const gone = goneByName.get(name);
        if (gone !== undefined && gone.text !== undefined) {
          keptList.push({ name: gone.name, kind: gone.kind, what: gone.what, since: gone.since, text: gone.text, tokens: gone.tokens, ...(gone.hash !== undefined ? { hash: gone.hash } : {}) });
          continue;
        }
        return { ok: false, why: "not_held", name };
      }

      const handoffText = options.renderKept({ note: handoff.note, things: keptList.map((k) => ({ name: k.name, text: k.text })) });
      const handoffHash = hashOf(handoffText);
      const keepSet = new Set(keepNames);
      const nextThings: KeptThing[] = [];
      let searchFrom = 0;

      for (const k of keptList) {
        const start = handoffText.indexOf(k.text, searchFrom);
        const end = start >= 0 ? start + k.text.length : undefined;
        if (end !== undefined) searchFrom = end;
        nextThings.push({
          name: k.name,
          kind: k.kind,
          what: k.what,
          since: k.since,
          text: k.text,
          tokens: k.tokens,
          state: "carried",
          back: {},
          ...(k.hash !== undefined ? { hash: k.hash } : {}),
          ...(start >= 0 && end !== undefined ? { at: { message: handoffHash, start, end, hash: hashOf(k.text) } } : {}),
        });
      }

      // Every held item not kept becomes `gone` (`left: "handoff"`) with its full text preserved so `window {"bring_back": ["<name>"]}` restores it whole.
      for (const item of collected.values()) {
        if (keepSet.has(item.name)) continue;
        nextThings.push({
          name: item.name,
          kind: item.kind,
          what: item.what,
          since: item.since,
          text: item.fullText,
          tokens: item.tokens,
          state: "gone",
          left: "handoff",
          ...(item.saved?.hash !== undefined ? { hash: item.saved.hash } : {}),
        });
      }

      // Preserve any previously gone items on the active line so nothing earlier stops being recoverable by name, while excluding discarded off-path turns.
      const seen = new Set(nextThings.map((t) => t.name));
      for (const old of kept.things) {
        if (seen.has(old.name) || old.text === undefined || offFilter?.isOffPath(old.name) === true) continue;
        seen.add(old.name);
        nextThings.push({
          name: old.name,
          kind: old.kind,
          what: old.what,
          since: old.since,
          text: old.text,
          tokens: old.tokens,
          state: "gone",
          left: old.left ?? "handoff",
          ...(old.hash !== undefined ? { hash: old.hash } : {}),
        });
      }

      const nextKept: KeptWindow = {
        things: nextThings,
        ...(kept.earlier !== undefined ? { earlier: kept.earlier } : {}),
      };
      const data = keptData({ state: plain(nextKept), at: 0, sizesOnly: false }, new Set(texts.keys()));
      const now = this.#clock.now();
      const notice: HandNotice = {
        id: crypto.randomUUID(),
        at: now,
        ...actor,
        kind: "handoff",
        note: handoff.note,
        ...(options.why !== undefined && options.why !== "" ? { why: options.why } : {}),
      };

      const prevLast = (allEntries.at(-1)?.id as number | undefined) ?? 0;
      const prevWindowOf =
        tipStretch !== undefined && isObject(tipStretch.snap["window"]) && (typeof tipStretch.snap["window"]["of"] === "number" || tipStretch.snap["window"]["of"] === null)
          ? (tipStretch.snap["window"]["of"] as number | null)
          : null;
      const prevBegan = tipStretch !== undefined && typeof tipStretch.snap["began"] === "number" ? (tipStretch.snap["began"] as number) : 0;
      const handoffBegan = Math.max(now, prevBegan);
      const handoffId = crypto.randomUUID();
      const postTokens = tokensOf(handoffText, options.ratio);
      await seat.harness.commit(async (tx) => {
        await tx.appendEntry(conversation, { kind: ResetEntry.kind, head: "self" });
        await tx.appendEntry(conversation, {
          kind: INPUT,
          model: [{ role: "user", content: handoffText, timestamp: now }],
          data: { handoff: true },
        });
        const entry = await tx.appendEntry(conversation, {
          kind: WINDOW_KEPT,
          ...(data !== undefined ? { data } : {}),
        });
        const handoffStretch: StoredStretch = {
          id: handoffId,
          turn: "",
          cause: "owner" in actor ? { owner: true } : { run: `hand:${notice.id}` },
          ...(tipStretch !== undefined ? { base: tipStretch.id } : {}),
          replayed: [],
          took: [],
          status: "done",
          began: handoffBegan,
          ended: handoffBegan,
          from: prevLast,
          last: entry.id as number,
          conversation: conversation as number,
          window: { tokens: postTokens, of: prevWindowOf },
          fired: [],
          handoff: true,
        };
        await tx.doc(STRETCH, handoffId, plain(handoffStretch));
        const idx = await tx.doc(INDEX, key, null);
        const existingHand = Array.isArray(idx.hand) ? [...(idx.hand as HandNotice[])] : [];
        idx.hand = [...existingHand, notice];
        idx.lastHandAt = now;
        const existingStretches = Array.isArray(idx.stretches) ? [...(idx.stretches as string[])] : [];
        idx.stretches = [...existingStretches, handoffId];
        const existingConvs = Array.isArray(idx.conversations) ? [...(idx.conversations as number[])] : [];
        if (!existingConvs.includes(conversation as number)) existingConvs.push(conversation as number);
        idx.conversations = existingConvs;
      }, seat.own);

      return { ok: true, key, kept: keptList.map((k) => k.name) };
    } finally {
      held.release();
    }
  }

  /** Builds an off-path window-item filter for `holding` and `handoffWindow` when `line` is provided. */
  async #offPathFilter(
    seat: Seat,
    idxSnap: Readonly<JsonObject> | undefined,
    conversation: ConversationId,
    allEntries: readonly EntryRecord[],
    line: LineOf,
    kept: KeptWindow | undefined,
    extraNames: readonly string[],
    activeTurns?: readonly string[],
  ): Promise<OffPathWindowFilter> {
    const stretchIds = Array.isArray(idxSnap?.["stretches"]) ? idxSnap["stretches"].filter((id): id is string => typeof id === "string") : [];
    const indexConvs = Array.isArray(idxSnap?.["conversations"]) ? idxSnap["conversations"].filter((cid): cid is number => typeof cid === "number") : [];
    const stretches: StoredStretch[] = [];
    for (const id of stretchIds) {
      const snap = await seat.harness.snapshot(STRETCH, id, seat.own);
      if (snap !== undefined && whyNotStretch(id, snap) === undefined) stretches.push(JSON.parse(JSON.stringify(snap)) as StoredStretch);
    }
    const entriesByConv = new Map<number, EntryRecord[]>([[conversation as number, [...allEntries]]]);
    const loadEntries = async (convId: ConversationId): Promise<readonly EntryRecord[]> => {
      const cached = entriesByConv.get(convId as number);
      if (cached !== undefined) return cached;
      const h = await seat.harness.conversation(convId, seat.own);
      if (h === undefined) return [];
      const list = await entriesOf(h, seat.own);
      entriesByConv.set(convId as number, list);
      return list;
    };
    const convOf = (s: StoredStretch): ConversationId => {
      if (s.conversation !== undefined) return s.conversation as ConversationId;
      return (indexConvs[0] ?? (conversation as number)) as ConversationId;
    };
    const pinnedTurns = new Set<string>((activeTurns ?? []).filter((t) => t !== ""));
    for (const s of stretches) {
      if (s.status === "working" && s.turn !== "") pinnedTurns.add(s.turn);
    }
    const ended = stretches.filter((s) => s.status !== "working");
    const turns = [...new Set(ended.map((s) => s.turn).filter((t) => t !== ""))];
    const placed = turns.length > 0 ? await line(turns) : [];
    const places = new Map<string, number>();
    turns.forEach((turn, at) => {
      const place = placed[at];
      if (place !== null && place !== undefined) places.set(turn, place);
    });
    for (const turn of pinnedTurns) pinTurnPlace(places, turn);
    return buildOffPathWindowFilter({ all: stretches, places, queriedTurns: new Set(turns), activeTurns: pinnedTurns, line, kept, extraNames, loadEntries, convOfStretch: convOf });
  }

  /** Finds the latest ended stretch whose tip is the current end of `conversation`, so another's-hand writes advance its `last` atomically and stay on tip without forking. */
  async #tipEndedStretch(seat: Seat, _key: SessionKey, conversation: ConversationId, allEntries: readonly EntryRecord[], idxSnap: Readonly<JsonObject> | undefined): Promise<{ id: string; snap: Readonly<JsonObject> } | undefined> {
    const stretchIds = Array.isArray(idxSnap?.["stretches"]) ? idxSnap["stretches"].filter((id): id is string => typeof id === "string") : [];
    for (let i = stretchIds.length - 1; i >= 0; i -= 1) {
      const id = stretchIds[i]!;
      const snap = await seat.harness.snapshot(STRETCH, id, seat.own);
      if (snap === undefined || snap["status"] === "working") continue;
      const conv = typeof snap["conversation"] === "number" ? snap["conversation"] : (conversation as number);
      const last = typeof snap["last"] === "number" ? snap["last"] : undefined;
      if (conv !== (conversation as number) || last === undefined) continue;
      const hasWorkAfter = allEntries.some((e) => (e.id as number) > last && (e.kind === "pi.assistant" || ownInput(e)));
      if (!hasWorkAfter) return { id, snap };
      return undefined;
    }
    return undefined;
  }

  /** Keep the admission over the path lookup, then transfer it to the hold. */
  async #stored(owner: SeatOwner & { chat: string; names: string[] }, existingOnly = false) {
    const guard = this.#seats.standingAdmissions;
    const work = async () => {
      if (existingOnly ? !this.#seats.opened(owner) && !existsSync(await placeOf(this.#port, owner))
        : !await this.#seats.stored(owner)) return;
      return standingHold(this.#seats, owner, this.#settings());
    };
    return guard ? guard.use(owner.user, owner.chat, owner.names, work) : work();
  }

  #owner(user: string, chat: string, key: SessionKey): SeatOwner & { chat: string; names: string[] } {
    return { user, chat, session: this.sessionOf(key), names: key === "_" ? [] : [key] };
  }
}

/** One standing session's record: its seat held for each read and write, and from a stretch's begin to its end. */
class StandingRecord implements SessionRecord {
  readonly key: SessionKey;
  readonly session: string;
  readonly pi = true as const;
  readonly #owner: SeatOwner;
  readonly #seats: Seats;
  readonly #settings: () => SeatSettings;
  readonly #log: Log;
  readonly #clock: Clock;
  readonly #watch: (seat: Seat) => void;
  /** The seat each stretch begun here holds until it ends. */
  readonly #held = new Map<string, HeldSeat>();
  /** The conversation each stretch begun here runs on, until it ends: what an owner's stop of one a close left names. */
  readonly #conversations = new Map<string, number>();

  constructor(key: SessionKey, owner: SeatOwner, seats: Seats, settings: () => SeatSettings, log: Log, clock: Clock, watch: (seat: Seat) => void) {
    this.key = key;
    this.session = owner.session;
    this.#owner = owner;
    this.#seats = seats;
    this.#settings = settings;
    this.#log = log;
    this.#clock = clock;
    this.#watch = watch;
  }

  /** Its seat held once, which settles what an earlier process left at work; with `make`, its index made where there is none, and any pre-patch untaken `rph.inbox` items migrated once idempotently onto `pi.inbox`. */
  #incarnation?: string;
  async ready(make: boolean): Promise<void> {
    await this.#use(async (seat) => {
      if (!make) return;
      const open = await seat.harness.commit(async (tx) => {
        const doc = await tx.doc(INDEX, this.key, null);
        return [...this.#index(doc).open];
      }, seat.own);
      if (this.#seats.standingAdmissions) {
        this.#incarnation = await seat.standingReader.incarnation(seat, this.#owner.user, this.key);
        if (!this.#incarnation) throw new StandingRefusal("unresolved");
      }
      if (open.length === 0) return;
      const conv = await this.#ensureConversation(seat);
      for (const id of open) {
        const snap = await seat.harness.snapshot(ITEM, id, seat.own);
        if (snap === undefined) continue;
        const item = this.#item(id, snap);
        if (item.taken !== undefined) continue;
        const { taken: _taken, ...data } = item;
        await seat.admitSaid(conv, data, { passive: true, requestId: `migrate:${item.id}`, standalone: true });
      }
      await seat.harness.commit(async (tx) => {
        const doc = await tx.doc(INDEX, this.key, null);
        doc.open = [];
      }, seat.own);
    });
  }

  async give(item: Omit<InboxItem, "id" | "at">, options?: GiveOptions): Promise<InboxItem> {
    return (await this.giveSaid(item, options)).item;
  }

  async giveSaid(item: Omit<InboxItem, "id" | "at">, options?: GiveOptions): Promise<GivenSaid> {
    const id = options?.id ?? crypto.randomUUID();
    const at = this.#clock.now();
    const data: SaidData = {
      ...item,
      id,
      at,
      ...(options?.waits ? { waits: true } : {}),
      ...(options?.waitedBefore ? { waitedBefore: true } : {}),
      ...(options?.session !== undefined ? { session: options.session } : {}),
      ...(options?.answer ? { answer: true } : {}),
    };
    const admitted = await this.#use(async (seat) => {
      const conv = await this.#ensureConversation(seat);
      return await seat.admitSaid(conv, data, {
        requestId: options?.requestId ?? `said:${id}`,
        ...(options?.notify !== undefined ? { notify: options.notify } : {}),
        ...(options?.passive !== undefined ? { passive: options.passive } : {}),
        ...(options?.whenBusy !== undefined ? { whenBusy: options.whenBusy } : {}),
      });
    });
    return { item: inboxItemOf(data), submissionId: admitted.id, status: admitted.status };
  }

  async waiting(line: LineOf): Promise<InboxItem[]> {
    const queued = await this.queuedSaid();
    if (queued.length === 0) return [];
    const turns = [...new Set(queued.map((one) => one.data.turn))];
    const places = await line(turns);
    const on = new Set(turns.filter((_, at) => places[at] !== null && places[at] !== undefined));
    return queued
      .filter((one) => on.has(one.data.turn))
      .map((one, at) => ({ item: inboxItemOf(one.data), at }))
      .sort((a, b) => a.item.at - b.item.at || a.at - b.at)
      .map(({ item }) => item);
  }

  async queuedSaid(): Promise<{ submissionId: SubmissionId; data: SaidData }[]> {
    return this.#use(async (seat) => {
      const conv = await seat.find(this.#conversationKey(), seat.own);
      if (conv === undefined) return [];
      return (await seat.queuedSaid(conv, seat.own)).map(({ submissionId, data }) => ({ submissionId, data }));
    });
  }

  async withdrawSaid(ids: readonly SubmissionId[]): Promise<void> {
    if (ids.length === 0) return;
    await this.#use(async (seat) => {
      for (const id of ids) await seat.withdraw(id);
    });
  }

  async generationSaid(runKey: SubmissionId): Promise<{ submissionId: SubmissionId; entryId: EntryId; data: SaidData }[] | undefined> {
    return this.#use(async (seat) => {
      const conv = await seat.find(this.#conversationKey(), seat.own);
      if (conv === undefined) return undefined;
      const live = await seat.liveGeneration(conv, seat.own);
      if (live?.inputs[0] !== runKey) return undefined;
      return await seat.placedSaidOf(conv, live.inputs, seat.own);
    });
  }

  async fromRestart(): Promise<SubmissionId | undefined> {
    return this.#use(async (seat) => {
      const conv = await seat.find(this.#conversationKey(), seat.own);
      if (conv === undefined) return undefined;
      return await seat.fromRestart(conv, seat.own);
    });
  }

  async omitEntries(entryIds: readonly EntryId[]): Promise<void> {
    if (entryIds.length === 0) return;
    await this.#use(async (seat) => {
      const conv = await seat.find(this.#conversationKey(), seat.own);
      if (conv !== undefined) await seat.omitEntries(conv, entryIds, seat.own);
    });
  }

  async settleSaid(submissionIds: readonly SubmissionId[], status: "stopped" | "failed" | "limit", options?: { words?: string; why?: string }): Promise<void> {
    if (submissionIds.length === 0) return;
    await this.#use(async (seat) => {
      await seat.settleSaidSubmissions(submissionIds, status, options);
    });
  }

  async giveBackSaid(runKey: SubmissionId, entryIds: readonly EntryId[], items: readonly { data: SaidData; wake: boolean }[], end?: { status: StretchStatus; words: string; stretch: string; why?: string; back?: boolean }): Promise<void> {
    await this.#use(async (seat) => {
      const conv = await this.#ensureConversation(seat);
      const live = await seat.liveGeneration(conv, seat.own);
      // Inspect existing `notify` metadata before aborting so any `SAID_REPORTER` learns about retries (`retry`) or RPH's exact failure/limit status (`status`).
      const byItem = new Map(items.map((one) => [one.data.id, one]));
      const retryNotifies = new Map<string, SubmissionNotify>();
      const notified = new Set<string>();
      const handleNotify = async (submissionId: SubmissionId, itemId: string): Promise<void> => {
        if (notified.has(itemId)) return;
        const sub = await seat.submitted(submissionId);
        if (sub?.notify === undefined) return;
        notified.add(itemId);
        const re = byItem.get(itemId);
        if (re?.wake === true) {
          const nextKey = `${sub.notify.key}:r`;
          retryNotifies.set(itemId, { taskId: sub.notify.taskId, key: nextKey });
          await seat.harness.signal(sub.notify.taskId, SAID_UPDATE, sub.notify.key, { action: "retry", nextKey, nextConversation: conv as number }, seat.own);
        } else if (end !== undefined && (end.status === "failed" || end.status === "limit" || end.status === "stopped")) {
          await seat.harness.signal(
            sub.notify.taskId,
            SAID_UPDATE,
            sub.notify.key,
            {
              action: "status",
              status: end.status,
              words: end.words,
              stretch: end.stretch,
              ...(end.why !== undefined && end.why !== "" ? { why: end.why } : {}),
              ...(end.back === true ? { back: true } : {}),
            },
            seat.own,
          );
        }
      };
      if (live?.inputs[0] === runKey) {
        const placed = await seat.placedSaidOf(conv, live.inputs, seat.own);
        for (const one of placed) await handleNotify(one.submissionId, one.data.id);
        await seat.harness.abortTask(live.taskId, seat.own);
        await seat.harness.waitForTask(live.taskId, seat.own);
      }
      const allQueued = await seat.queuedSaid(conv, seat.own);
      for (const one of allQueued) {
        if (byItem.has(one.data.id)) await handleNotify(one.submissionId, one.data.id);
        await seat.withdraw(one.submissionId);
      }
      const existing = allQueued.filter((one) => !byItem.has(one.data.id));
      // Resolve every entryId to the conversation that actually holds it (pre-fork C1 vs post-fork C2) so omitting pre-fork entries never throws on C2.
      const toOmitByConv = new Map<ConversationId, Set<EntryId>>();
      const addOmit = (targetConv: ConversationId, eid: EntryId): void => {
        let bucket = toOmitByConv.get(targetConv);
        if (bucket === undefined) {
          bucket = new Set<EntryId>();
          toOmitByConv.set(targetConv, bucket);
        }
        bucket.add(eid);
      };
      if (entryIds.length > 0) {
        const convHandle = await this.#conversation(seat, conv);
        const convEntryIds = new Set((await entriesOf(convHandle, seat.own)).map((e) => e.id as number));
        const missing: EntryId[] = [];
        for (const eid of entryIds) {
          if (convEntryIds.has(eid as number)) addOmit(conv, eid);
          else missing.push(eid);
        }
        if (missing.length > 0) {
          const idxSnap = await seat.harness.snapshot(INDEX, this.key, seat.own);
          const otherConvs = (Array.isArray(idxSnap?.["conversations"]) ? idxSnap["conversations"] : [])
            .filter((cid): cid is number => typeof cid === "number" && cid !== (conv as number))
            .reverse();
          const remaining = new Set<number>(missing.map((e) => e as number));
          for (const cid of otherConvs) {
            if (remaining.size === 0) break;
            const handle = await seat.harness.conversation(cid as ConversationId, seat.own);
            if (handle === undefined) continue;
            const list = await entriesOf(handle, seat.own);
            for (const entry of list) {
              if (!remaining.has(entry.id as number)) continue;
              addOmit(cid as ConversationId, entry.id);
              remaining.delete(entry.id as number);
            }
          }
        }
      }
      if (end?.back === true && end.stretch !== "") {
        const stretchSnap = await seat.harness.snapshot(STRETCH, end.stretch, seat.own);
        const fromId = typeof stretchSnap?.["from"] === "number" ? stretchSnap["from"] : undefined;
        const stretchConv = (typeof stretchSnap?.["conversation"] === "number" ? stretchSnap["conversation"] : (conv as number)) as ConversationId;
        if (fromId !== undefined) {
          const handle = await this.#conversation(seat, stretchConv);
          const afterFrom = await entriesOf(handle, seat.own, fromId);
          for (const entry of afterFrom) {
            if ((entry.model?.length ?? 0) > 0 && entry.kind !== "pi.system") addOmit(stretchConv, entry.id);
          }
        }
      }
      for (const [targetConv, ids] of toOmitByConv) {
        if (ids.size > 0) await seat.omitEntries(targetConv, [...ids], seat.own);
      }
      for (const { data, wake } of items) {
        const notify = retryNotifies.get(data.id);
        await seat.admitSaid(conv, data, { passive: !wake, requestId: `retry:${crypto.randomUUID()}`, ...(notify !== undefined ? { notify } : {}), standalone: true });
      }
      for (const one of existing) {
        await seat.admitSaid(conv, one.data, { passive: !one.startsRun, requestId: `requeue:${crypto.randomUUID()}`, standalone: true });
      }
    });
  }

  async take(ids: readonly string[], stretch: string): Promise<void> {
    if (ids.length === 0) return;
    await this.#onSeat(stretch, (seat) => seat.harness.commit((tx) => this.#taking(tx, ids, stretch), seat.own));
  }

  async begin(start: { turn: string; scene?: string; cause: StretchRecord["cause"]; line: LineOf; took: readonly string[]; ran?: StretchRan; about?: () => RunAbout | undefined; inbox?: PromptPart; resume?: boolean }): Promise<BegunStretch> {
    // Held by the stretch's work until it ends or is left.
    const held = await this.#hold("work");
    const state = stateOf(held.seat);
    let id: string = crypto.randomUUID();
    let recorded = false;
    let activeConv: ConversationId | undefined;
    let migratedSubIds: SubmissionId[] = [];
    let migratedPlaced: { data: SaidData }[] = [];
    try {
      const seat = held.seat;
      const conversation = await this.#ensureConversation(seat);
      activeConv = conversation;
      const all = await this.#stretches(seat);
      const existingWorking = start.resume === true ? all.findLast((one) => (one.status === "working" || one.status === "cut") && !state.live.has(one.id)) : undefined;
      if (existingWorking !== undefined) {
        id = existingWorking.id;
        state.live.add(id);
        if (existingWorking.status !== "working") {
          await seat.harness.commit(async (tx) => {
            const doc = await tx.doc(STRETCH, id, plain(existingWorking));
            doc.status = "working";
          }, seat.own);
          existingWorking.status = "working";
        }
        recorded = true;
        const workingConv = (existingWorking.conversation ?? conversation) as ConversationId;
        const loop = await seat.loop(workingConv, { fresh: false }, seat.own, start.about, start.inbox);
        this.#held.set(id, held);
        this.#conversations.set(id, workingConv);
        const byId = new Map(all.map((one) => [one.id, one]));
        const base = existingWorking.base !== undefined ? byId.get(existingWorking.base) : undefined;
        const replayed = existingWorking.replayed.flatMap((rid) => {
          const found = byId.get(rid);
          return found !== undefined ? [found] : [];
        });
        const indexSnapResume = await seat.harness.snapshot(INDEX, this.key, seat.own);
        const shownClosedScenes = isStrings(indexSnapResume?.["shownClosedScenes"]) ? [...indexSnapResume["shownClosedScenes"]] : [];
        const workingHandle = await this.#conversation(seat, workingConv);
        const workingEntries = await entriesOf(workingHandle, seat.own);
        const workingCtx = await workingHandle.context(seat.own);
        const resumeEnded = all.filter((one) => one.status !== "working");
        const resumeTurns = [...new Set(resumeEnded.map((one) => one.turn))];
        const resumePlaced = resumeTurns.length > 0 ? await start.line(resumeTurns) : [];
        const resumePlaces = new Map<string, number>();
        resumeTurns.forEach((turn, at) => {
          const place = resumePlaced[at];
          if (place !== null && place !== undefined) resumePlaces.set(turn, place);
        });
        const resumeActiveTurns = new Set<string>();
        if (start.turn !== "") resumeActiveTurns.add(start.turn);
        if (existingWorking.turn !== "") resumeActiveTurns.add(existingWorking.turn);
        for (const one of all) {
          if (one.status === "working" && one.turn !== "") resumeActiveTurns.add(one.turn);
        }
        for (const turn of resumeActiveTurns) pinTurnPlace(resumePlaces, turn);
        const resumeConvs = Array.isArray(indexSnapResume?.["conversations"]) ? indexSnapResume["conversations"].filter((cid): cid is number => typeof cid === "number") : [];
        const resumeEntriesByConv = new Map<number, EntryRecord[]>([[workingConv as number, workingEntries]]);
        const loadResumeEntries = async (convId: ConversationId): Promise<readonly EntryRecord[]> => {
          const cached = resumeEntriesByConv.get(convId as number);
          if (cached !== undefined) return cached;
          const h = await seat.harness.conversation(convId, seat.own);
          if (h === undefined) return [];
          const list = await entriesOf(h, seat.own);
          resumeEntriesByConv.set(convId as number, list);
          return list;
        };
        const resumeFilter = await buildOffPathWindowFilter({
          all,
          places: resumePlaces,
          queriedTurns: new Set(resumeTurns),
          activeTurns: resumeActiveTurns,
          line: start.line,
          kept: loop.window,
          loadEntries: loadResumeEntries,
          convOfStretch: (s) => (s.conversation ?? resumeConvs[0] ?? (workingConv as number)) as ConversationId,
        });
        const filteredResumeWindow = resumeFilter.filterKept(loop.window);
        const pieces = await buildPastPieces({
          handle: workingHandle,
          seat,
          entries: workingEntries.filter((e) => e.id <= existingWorking.from),
          view: workingCtx,
          under: await seat.callsUnderWay(workingConv, seat.own),
          inbox: start.inbox,
          base,
          replayed,
          byId,
          places: resumePlaces,
        });
        return {
          record: stretchRecord(existingWorking),
          loop,
          loops: seat.teamLoops(this.session),
          ...(filteredResumeWindow !== undefined ? { window: filteredResumeWindow } : {}),
          ...(base !== undefined ? { since: base.turn, sinceAt: base.began } : {}),
          first: base === undefined && replayed.length === 0,
          held: heldOf(base, replayed, byId, () => true),
          ...firedOf(base, replayed, byId),
          ...(pieces.length > 0 ? { pieces } : {}),
          ...(shownClosedScenes.length > 0 ? { shownClosedScenes } : {}),
        };
      }
      // Live before it is written, so no settle of this process takes it for one an earlier process left.
      state.live.add(id);
      const indexSnap = await seat.harness.snapshot(INDEX, this.key, seat.own);
      const shownClosedScenes = isStrings(indexSnap?.["shownClosedScenes"]) ? [...indexSnap["shownClosedScenes"]] : [];
      const pendingBeginAt = isObject(indexSnap?.["beginAt"]) && indexSnap["beginAt"]["forTurn"] === start.turn ? (indexSnap["beginAt"] as unknown as StandingBeginAt) : undefined;
      const ended = all.filter((one) => one.status !== "working");
      const turns = [...new Set(ended.map((one) => one.turn))];
      const placed = turns.length > 0 ? await start.line(turns) : [];
      const places = new Map<string, number>();
      turns.forEach((turn, at) => {
        const place = placed[at];
        if (place !== null && place !== undefined) places.set(turn, place);
      });
      const activeTurns = new Set<string>();
      if (start.turn !== "") activeTurns.add(start.turn);
      for (const one of all) {
        if (one.status === "working" && one.turn !== "") activeTurns.add(one.turn);
      }
      for (const turn of activeTurns) pinTurnPlace(places, turn);
      const byId = new Map(all.map((one) => [one.id, one]));

      // Helper: load entries once per referenced conversation id.
      const entriesByConv = new Map<number, EntryRecord[]>();
      const loadEntries = async (convId: ConversationId): Promise<EntryRecord[]> => {
        const cached = entriesByConv.get(convId as number);
        if (cached !== undefined) return cached;
        const h = await this.#conversation(seat, convId);
        const list = await entriesOf(h, seat.own);
        entriesByConv.set(convId as number, list);
        return list;
      };
      const entries = await loadEntries(conversation);

      // Case 1: Sub-turn `beginAt` fork (RPE 4.75) — already forked onto `pendingBeginAt.conversation`!
      if (pendingBeginAt !== undefined) {
        const targetConv = pendingBeginAt.conversation as ConversationId;
        const targetHandle = await this.#conversation(seat, targetConv);
        const targetEntries = await loadEntries(targetConv);
        const base = pendingBeginAt.fromStretch !== undefined ? byId.get(pendingBeginAt.fromStretch) : undefined;
        const liveNow = await seat.liveGeneration(targetConv, seat.own);
        const record: StoredStretch = {
          id,
          turn: start.turn,
          ...(start.scene !== undefined ? { scene: start.scene } : {}),
          cause: start.cause,
          ...(base !== undefined ? { base: base.id } : {}),
          replayed: [],
          took: [],
          status: "working",
          began: this.#clock.now(),
          from: liveNow?.first !== undefined ? (liveNow.first as number) - 1 : (targetEntries.at(-1)?.id ?? 0),
          conversation: targetConv as number,
          ...(start.ran !== undefined ? { ran: start.ran } : {}),
          fired: [],
        };
        const pin = await openingPin(seat, targetConv, liveNow?.inputs[0]);
        record.took = await seat.harness.commit(async (tx) => {
          await tx.appendEntry(targetConv, { kind: ENTRY_STRETCH, data: plain({ id, ...pin, turn: start.turn, ...(start.scene !== undefined ? { scene: start.scene } : {}), ...(base !== undefined ? { base: base.id } : {}), replayed: [], at: record.began }) });
          await tx.doc(STRETCH, id, plain(record));
          const idx = await tx.doc(INDEX, this.key, null);
          idx.stretches = [...this.#index(idx).stretches, id];
          delete idx.beginAt;
          const took = await this.#taking(tx, start.took, id);
          (await tx.doc(STRETCH, id, {})).opening = took.length;
          return took;
        }, seat.own);
        record.opening = record.took.length;
        recorded = true;
        const cutCtx = await targetHandle.context(seat.own, { at: pendingBeginAt.entry as EntryId });
        const view = laidWork(cutCtx, await seat.callsUnderWay(targetConv, seat.own), start.inbox);
        const rawBeginAtWindow = await seat.windowKept(targetConv, undefined, seat.own);
        const beginAtConvs = Array.isArray(indexSnap?.["conversations"]) ? indexSnap["conversations"].filter((cid): cid is number => typeof cid === "number") : [];
        const beginAtFilter = await buildOffPathWindowFilter({
          all,
          places,
          queriedTurns: new Set(turns),
          activeTurns,
          line: start.line,
          kept: rawBeginAtWindow,
          loadEntries,
          convOfStretch: (s) => (s.conversation ?? beginAtConvs[0] ?? (targetConv as number)) as ConversationId,
        });
        const window = beginAtFilter.filterKept(rawBeginAtWindow);
        const loop = liveNow !== undefined
          ? await seat.loop(targetConv, { fresh: true, view }, seat.own, start.about, start.inbox)
          : await seat.loop(targetConv, { fresh: false }, seat.own, start.about, start.inbox);
        this.#held.set(id, held);
        this.#conversations.set(id, targetConv);
        stateOf(seat).keys.set(targetConv, this.key);
        const underBeginAt = await seat.callsUnderWay(targetConv, seat.own);
        const holding = new Set(workItems(cutCtx, underBeginAt, start.inbox).flatMap((item) => ("e" in item ? [item.e] : [])));
        const piecesBeginAt = await buildPastPieces({
          handle: targetHandle,
          seat,
          entries: targetEntries.filter((e) => (e.id as number) <= pendingBeginAt.entry),
          view: cutCtx,
          under: underBeginAt,
          inbox: start.inbox,
          base,
          replayed: [],
          byId,
          places,
        });
        const pendingHand = this.#index(await seat.harness.snapshot(INDEX, this.key, seat.own)).hand;
        return {
          record: stretchRecord(record),
          loop,
          loops: seat.teamLoops(this.session),
          ...(window !== undefined ? { window } : {}),
          ...(base !== undefined ? { since: base.turn, sinceAt: base.began } : {}),
          first: false,
          held: heldOf(base, [], byId, (one) => {
            const convEntries = entriesByConv.get(one.conversation ?? (targetConv as number)) ?? targetEntries;
            const input = convEntries.find((e) => ownInput(e) && e.id > one.from && (one.last === undefined || e.id <= one.last))?.id;
            return input !== undefined && holding.has(input);
          }),
          ...firedOf(base, [], byId),
          ...(piecesBeginAt.length > 0 ? { pieces: piecesBeginAt } : {}),
          ...(shownClosedScenes.length > 0 ? { shownClosedScenes } : {}),
          ...(pendingHand !== undefined && pendingHand.length > 0 ? { hand: pendingHand } : {}),
        };
      }

      const { base, replayed } = lineRule(ended, places, byId);
      const indexConvs = Array.isArray(indexSnap?.["conversations"])
        ? indexSnap["conversations"].filter((cid): cid is number => typeof cid === "number")
        : [];
      // Pre-load conversations for `base`, its entire ancestor cover, and `replayed` (may span multiple conversations after forks or legacy pre-patch carries without `conversation`).
      const neededConvs = new Set<number>([conversation as number]);
      let needsAllConvs = false;
      const collectConv = (s: StoredStretch | undefined): void => {
        if (s === undefined) return;
        if (s.conversation !== undefined) neededConvs.add(s.conversation);
        else needsAllConvs = true;
      };
      if (base !== undefined) {
        const covered = coverOf(base, byId);
        if (covered !== undefined) {
          for (const cid of covered) collectConv(byId.get(cid));
        } else {
          collectConv(base);
        }
      }
      for (const one of replayed) collectConv(one);
      if (needsAllConvs) {
        for (const cid of indexConvs) neededConvs.add(cid);
      }
      for (const cid of neededConvs) await loadEntries(cid as ConversationId);

      // Resolve the conversation holding a stretch: explicit `s.conversation`, else (for legacy carried stretches with `conversation === undefined`) the loaded conversation actually holding `s.last`, preferring `conversation` then `indexConvs` (with `C_orig` first).
      const convOfStretch = (s: StoredStretch): ConversationId => {
        if (s.conversation !== undefined) return s.conversation as ConversationId;
        if (s.last !== undefined) {
          if (entries.some((e) => (e.id as number) === s.last)) return conversation;
          for (const cid of indexConvs) {
            const list = entriesByConv.get(cid);
            if (list !== undefined && list.some((e) => (e.id as number) === s.last)) return cid as ConversationId;
          }
          for (const cid of indexConvs) {
            const list = entriesByConv.get(cid);
            if (list !== undefined && list.some((e) => (e.id as number) > s.from && (e.id as number) <= s.last!)) return cid as ConversationId;
          }
        }
        return (indexConvs[0] ?? (conversation as number)) as ConversationId;
      };
      const entriesOfStretch = (s: StoredStretch): readonly EntryRecord[] => entriesByConv.get(convOfStretch(s) as number) ?? entries;

      // Items stretches took at work: pre-patch `rph.inbox` records where present, else `rph.said` entries carry them.
      const takenAtWork = new Map<string, StoredItem>();
      for (const one of ended) {
        if (!places.has(one.turn)) continue;
        for (const item of one.took.slice(one.opening ?? one.took.length)) {
          const snap = await seat.harness.snapshot(ITEM, item, seat.own);
          if (snap !== undefined) takenAtWork.set(item, this.#item(item, snap));
        }
      }
      for (const list of entriesByConv.values()) {
        for (const entry of list) {
          const data = saidDataOf(entry);
          if (data !== undefined && !takenAtWork.has(data.id)) takenAtWork.set(data.id, inboxItemOf(data));
        }
      }
      // Check whether `base` is an earlier-build (`rph.view`) stretch.
      const baseConv = base !== undefined ? convOfStretch(base) : conversation;
      const queuedNow = await seat.queuedSaid(conversation, seat.own);
      for (const one of queuedNow) {
        if (!takenAtWork.has(one.data.id)) takenAtWork.set(one.data.id, inboxItemOf(one.data));
      }
      if (baseConv !== conversation) {
        for (const one of await seat.queuedSaid(baseConv, seat.own)) {
          if (places.has(one.data.turn) && !takenAtWork.has(one.data.id)) takenAtWork.set(one.data.id, inboxItemOf(one.data));
        }
      }
      const baseEntries = entriesByConv.get(baseConv as number) ?? entries;
      let isEarlierBuild = false;
      for (let at = base; at?.last !== undefined; at = at.base !== undefined ? byId.get(at.base) : undefined) {
        const range = entriesOfStretch(at).filter((entry) => entry.id > at.from && entry.id <= at.last!);
        const lastReset = range.findLastIndex((entry) => entry.kind === ResetEntry.kind);
        const lastView = range.findLastIndex((entry) => entry.kind === VIEW);
        if (lastReset >= 0 && lastReset > lastView) break;
        if (lastView >= 0 && lastView > lastReset) {
          isEarlierBuild = true;
          break;
        }
      }
      if (isEarlierBuild) {
        // Ensure every recorded conversation of this session is loaded so `seat.byReference` resolves cross-conversation references cleanly (auto-heals 1.2.2.4.11 forked sessions).
        for (const cid of indexConvs) await loadEntries(cid as ConversationId);
      }

      // Build `Work` helper (for `replayed` messages and legacy `rph.view` carry).
      const laidAt = new Map<string, Item[]>();
      for (let at = base; at?.last !== undefined; at = at.base !== undefined ? byId.get(at.base) : undefined) {
        const { from, last } = at;
        const range = entriesOfStretch(at).filter((entry) => entry.id > from && entry.id <= last);
        const lastReset = range.findLastIndex((entry) => entry.kind === ResetEntry.kind);
        const lastView = range.findLastIndex((entry) => entry.kind === VIEW);
        if (lastView >= 0 && lastView > lastReset) break;
        if (at.givenBack === true || !range.some((entry) => entry.kind === "pi.assistant" || entry.kind === ResetEntry.kind)) continue;
        const end = range.at(-1);
        if (end !== undefined) {
          const atConv = convOfStretch(at);
          const h = await this.#conversation(seat, atConv);
          laidAt.set(at.id, workItems(await h.context(seat.own, { at: end.id }), await seat.callsUnderWay(atConv, seat.own), start.inbox));
        }
        break;
      }
      const work = new Work(this.session, entriesOfStretch, byId, takenAtWork, laidAt);
      const rawWindow = base !== undefined ? await this.#kept(seat, base, baseEntries) : undefined;
      const offFilter = await buildOffPathWindowFilter({
        all,
        places,
        queriedTurns: new Set(turns),
        activeTurns,
        line: start.line,
        kept: rawWindow,
        loadEntries,
        convOfStretch,
      });
      const window = offFilter.filterKept(rawWindow);
      const liveNow = await seat.liveGeneration(conversation, seat.own);

      // Decide whether to continue on `conversation`, fork `baseConv` at `base.last`, or create a fresh conversation (4.90 Commit 9).
      // EntryIds are global across the chat DB, so inspect active model context strictly before `liveNow.first` rather than raw entries (omitted `rph.said` entries and `rph.stretch` metadata from failed pre-input stretches carry no active model context).
      const beforeLive = liveNow?.first !== undefined ? entries.filter((e) => (e.id as number) < (liveNow.first as number)) : entries;
      const latestOnCurrentBeforeLive = (beforeLive.at(-1)?.id as number | undefined) ?? 0;
      const latestOnBase = (baseEntries.at(-1)?.id as number | undefined) ?? 0;
      const currentCtx = await (await this.#conversation(seat, conversation)).context(seat.own);
      const beforeLiveModel = currentCtx.entries.filter(
        (e, idx) => (liveNow?.first === undefined || (e.id as number) < (liveNow.first as number)) && (currentCtx.contributions[idx]?.length ?? 0) > 0,
      );
      const latestModelBeforeLive = (beforeLiveModel.at(-1)?.id as number | undefined) ?? 0;
      const baseModel =
        base !== undefined && base.last !== undefined && baseConv === conversation
          ? currentCtx.entries.filter((e, idx) => (e.id as number) <= base.last! && (currentCtx.contributions[idx]?.length ?? 0) > 0)
          : [];
      const latestModelAtBase = (baseModel.at(-1)?.id as number | undefined) ?? 0;
      const baseIsTip =
        base !== undefined &&
        base.last !== undefined &&
        baseConv === conversation &&
        replayed.length === 0 &&
        (latestOnCurrentBeforeLive === base.last || latestOnBase === base.last || (latestModelBeforeLive > 0 && latestModelBeforeLive === latestModelAtBase));
      const freshSessionEmpty = base === undefined && replayed.length === 0 && beforeLiveModel.length === 0;
      // Never suppress forking on `isEarlierBuild`: if `conversation` holds entries past `base`'s end (or `baseConv !== conversation` or `replayed.length > 0`), fork cleanly so earlier stretches and other branches are never clobbered in place.
      const needsFork = !baseIsTip && !freshSessionEmpty;

      let targetConv: ConversationId = conversation;
      let migratedLive = false;
      const replayedDrafts: { stretch: string; turn: string; scene?: string; messages: Message[] }[] = [];
      if (!isEarlierBuild) {
        for (const one of replayed) {
          const ownItems = work.own(one);
          if (ownItems.length > 0) {
            replayedDrafts.push({ stretch: one.id, turn: one.turn, ...(one.scene !== undefined ? { scene: one.scene } : {}), messages: seat.byReference(entriesByConv, ownItems) });
          }
        }
      }

      let migratedFromBase: InboxItem[] = [];
      if (needsFork) {
        // Create the forked/fresh target conversation first so `SAID_UPDATE` `retry` signals carry `nextConversation: targetConv`.
        targetConv = await seat.harness.commit(async (tx) => {
          const created =
            base !== undefined && base.last !== undefined
              ? await tx.forkConversation(baseConv, base.last as EntryId, { ownership: { kind: "ownerless" } })
              : await tx.createConversation({ ownership: { kind: "ownerless" } });
          for (const relaid of replayedDrafts) {
            await tx.appendEntry(created.id, {
              kind: ENTRY_RELAID,
              model: relaid.messages,
              data: plain({ stretch: relaid.stretch, turn: relaid.turn, ...(relaid.scene !== undefined ? { scene: relaid.scene } : {}) }),
            });
          }
          const keyDoc = await tx.doc(KEYS, this.#conversationKey(), created.id as number);
          keyDoc.id = created.id as number;
          const idx = await tx.doc(INDEX, this.key, null);
          const convs = Array.isArray(idx.conversations) ? [...idx.conversations] : [];
          if (!convs.includes(conversation as number)) convs.push(conversation as number);
          if (!convs.includes(created.id as number)) convs.push(created.id as number);
          idx.conversations = convs;
          return created.id;
        }, seat.own);

        activeConv = targetConv;
        stateOf(seat).keys.set(targetConv, this.key);

        // Migrate any live waking `rph.said` generation + queued `rph.said` off `conversation` onto the forked/fresh conversation cleanly.
        const retryNotifies = new Map<string, SubmissionNotify>();
        const placedToMove: { data: SaidData; notify?: SubmissionNotify }[] = [];
        const queuedToMove: { data: SaidData; notify?: SubmissionNotify }[] = [];
        if (liveNow !== undefined) {
          const placedNow = await seat.placedSaidOf(conversation, liveNow.inputs, seat.own);
          for (const one of placedNow) {
            const sub = await seat.submitted(one.submissionId);
            if (sub?.notify !== undefined) {
              const nextKey = `${sub.notify.key}:f`;
              retryNotifies.set(one.data.id, { taskId: sub.notify.taskId, key: nextKey });
              await seat.harness.signal(sub.notify.taskId, SAID_UPDATE, sub.notify.key, { action: "retry", nextKey, nextConversation: targetConv as number }, seat.own);
            }
            const notify = retryNotifies.get(one.data.id);
            placedToMove.push({ data: one.data, ...(notify !== undefined ? { notify } : {}) });
          }
          await seat.harness.abortTask(liveNow.taskId, seat.own);
          await seat.harness.waitForTask(liveNow.taskId, seat.own);
          migratedLive = true;
        }
        const queuedExisting = await seat.queuedSaid(conversation, seat.own);
        const movedIds = new Set<string>();
        for (const one of queuedExisting) {
          const sub = await seat.submitted(one.submissionId);
          let notify: SubmissionNotify | undefined;
          if (sub?.notify !== undefined) {
            const nextKey = `${sub.notify.key}:f`;
            notify = { taskId: sub.notify.taskId, key: nextKey };
            await seat.harness.signal(sub.notify.taskId, SAID_UPDATE, sub.notify.key, { action: "retry", nextKey, nextConversation: targetConv as number }, seat.own);
          }
          await seat.withdraw(one.submissionId);
          queuedToMove.push({ data: one.data, ...(notify !== undefined ? { notify } : {}) });
          movedIds.add(one.data.id);
        }
        // `turnShown` re-submits withdrawn `rph.said` items onto the conversation they left (`baseConv`).
        if (baseConv !== conversation) {
          for (const one of await seat.queuedSaid(baseConv, seat.own)) {
            if (!places.has(one.data.turn) || movedIds.has(one.data.id)) continue;
            await seat.withdraw(one.submissionId);
            queuedToMove.push({ data: one.data });
            movedIds.add(one.data.id);
            migratedFromBase.push(inboxItemOf(one.data));
          }
        }

        for (const one of placedToMove) {
          if (one.notify !== undefined) {
            const admitted = await seat.admitSaid(targetConv, one.data, { passive: true, requestId: `fork:${crypto.randomUUID()}`, notify: one.notify, standalone: true });
            migratedSubIds.push(admitted.id);
            migratedPlaced.push({ data: one.data });
          }
        }
        for (const one of queuedToMove) {
          await seat.admitSaid(targetConv, one.data, { passive: true, requestId: `requeue:${crypto.randomUUID()}`, ...(one.notify !== undefined ? { notify: one.notify } : {}), standalone: true });
        }
      }

      const targetEntries = targetConv === conversation ? entries : await loadEntries(targetConv);
      const fromEntry = !migratedLive && liveNow?.first !== undefined ? (liveNow.first as number) - 1 : ((targetEntries.at(-1)?.id as number | undefined) ?? 0);
      const record: StoredStretch = {
        id,
        turn: start.turn,
        ...(start.scene !== undefined ? { scene: start.scene } : {}),
        cause: start.cause,
        ...(base !== undefined ? { base: base.id } : {}),
        replayed: replayed.map((one) => one.id),
        took: [],
        status: "working",
        began: this.#clock.now(),
        from: fromEntry,
        conversation: targetConv as number,
        ...(start.ran !== undefined ? { ran: start.ran } : {}),
        // Kept from its start, so a stretch with none was recorded by a build before rules were kept here.
        fired: [],
      };
      const pin = await openingPin(seat, targetConv, migratedLive ? undefined : liveNow?.inputs[0]);
      record.took = await seat.harness.commit(async (tx) => {
        await tx.appendEntry(targetConv, {
          kind: ENTRY_STRETCH,
          data: plain({ id, ...pin, turn: start.turn, ...(start.scene !== undefined ? { scene: start.scene } : {}), ...(base !== undefined ? { base: base.id } : {}), replayed: record.replayed, at: record.began }),
        });
        await tx.doc(STRETCH, id, plain(record));
        const index = await tx.doc(INDEX, this.key, null);
        index.stretches = [...this.#index(index).stretches, id];
        const convs = Array.isArray(index.conversations) ? [...index.conversations] : [];
        if (!convs.includes(targetConv as number)) convs.push(targetConv as number);
        index.conversations = convs;
        const took = await this.#taking(tx, start.took, id);
        (await tx.doc(STRETCH, id, {})).opening = took.length;
        return took;
      }, seat.own);
      record.opening = record.took.length;
      recorded = true;

      let loop: BegunStretch["loop"];
      let holding = new Set<number>();
      let pastView: ContextView | undefined;
      let pastUnder: ReadonlySet<string> = new Set();
      let pastEntries: readonly EntryRecord[] = targetEntries;
      if (isEarlierBuild) {
        const items = [...(base !== undefined ? work.of(base) : []), ...replayed.flatMap((one) => work.own(one))];
        holding = new Set(items.flatMap((item) => ("e" in item ? [item.e] : [])));
        const view = seat.byReference(entriesByConv, items);
        loop = await seat.loop(targetConv, start.resume === true ? { fresh: false } : { fresh: true, view, carry: true }, seat.own, start.about, start.inbox);
      } else if (!migratedLive && liveNow !== undefined) {
        // Staying on tip with a waking `liveNow` already placed at `liveNow.first`: read context strictly up to `fromEntry` (`liveNow.first - 1`, falling back to `base.last` if `fromEntry` is 0) so recovery entries committed after `base.last` (such as a cut stretch's late `pi.tool-result`) are included while `liveNow`'s raw `rph.said` is not duplicated before the formatted inbox input.
        const targetHandle = await this.#conversation(seat, targetConv);
        const cutoff = fromEntry > 0 && fromEntry >= (base?.last ?? 0) ? fromEntry : (base?.last ?? 0);
        const pastList = cutoff > 0 ? targetEntries.filter((e) => (e.id as number) <= cutoff) : [];
        const readAt = pastList.at(-1)?.id;
        const ctxAt = readAt !== undefined ? await targetHandle.context(seat.own, { at: readAt }) : undefined;
        const under = await seat.callsUnderWay(targetConv, seat.own);
        const view = ctxAt !== undefined ? laidWork(ctxAt, under, start.inbox) : [];
        if (ctxAt !== undefined) holding = new Set(workItems(ctxAt, under, start.inbox).flatMap((item) => ("e" in item ? [item.e] : [])));
        pastView = ctxAt;
        pastUnder = under;
        pastEntries = pastList;
        loop = await seat.loop(targetConv, { fresh: true, view }, seat.own, start.about, start.inbox);
      } else {
        // Forked or idle tip: Pi's `ContextView` on `targetConv` ALREADY holds exact `[...base, ...replayed]` natively!
        const targetHandle = await this.#conversation(seat, targetConv);
        const ctxNow = await targetHandle.context(seat.own);
        const under = await seat.callsUnderWay(targetConv, seat.own);
        holding = new Set(workItems(ctxNow, under, start.inbox).flatMap((item) => ("e" in item ? [item.e] : [])));
        pastView = ctxNow;
        pastUnder = under;
        pastEntries = targetEntries;
        loop = await seat.loop(targetConv, { fresh: false }, seat.own, start.about, start.inbox);
      }
      const pieces =
        pastView !== undefined && (base !== undefined || replayed.length > 0)
          ? await buildPastPieces({
              handle: await this.#conversation(seat, targetConv),
              seat,
              entries: pastEntries,
              view: pastView,
              under: pastUnder,
              inbox: start.inbox,
              base,
              replayed,
              byId,
              places,
            })
          : [];
      this.#held.set(id, held);
      this.#conversations.set(id, targetConv);
      const replayedIds = new Set(replayed.map((one) => one.id));
      const pendingHand = this.#index(await seat.harness.snapshot(INDEX, this.key, seat.own)).hand;
      const sinceBase = ((): StoredStretch | undefined => {
        const seen = new Set<string>();
        for (let at = base; at !== undefined && !seen.has(at.id); at = at.base !== undefined ? byId.get(at.base) : undefined) {
          seen.add(at.id);
          if (at.turn !== "" && places.has(at.turn)) return at;
        }
        return base !== undefined && base.turn !== "" ? base : undefined;
      })();
      return {
        record: stretchRecord(record),
        loop,
        loops: seat.teamLoops(this.session),
        ...(window !== undefined ? { window } : {}),
        ...(sinceBase !== undefined ? { since: sinceBase.turn, sinceAt: sinceBase.began } : base !== undefined ? { sinceAt: base.began } : {}),
        first: base === undefined && replayed.length === 0,
        held: heldOf(base, replayed, byId, (one) => {
          if (replayedIds.has(one.id)) return true;
          const input = work.input(one);
          return input !== undefined && holding.has(input);
        }),
        ...firedOf(base, replayed, byId),
        ...(pieces.length > 0 ? { pieces } : {}),
        ...(shownClosedScenes.length > 0 ? { shownClosedScenes } : {}),
        ...(pendingHand !== undefined && pendingHand.length > 0 ? { hand: pendingHand } : {}),
        ...(migratedFromBase.length > 0 ? { migratedItems: migratedFromBase } : {}),
      };
    } catch (error) {
      // A stretch recorded that cannot begin ends failed, signaling `SAID_UPDATE(failed, why)` before aborting any parked generation so callers receive the real failure reason rather than `"it was stopped"`.
      const why = error instanceof Error ? error.message : String(error);
      if (migratedSubIds.length > 0 && activeConv !== undefined) {
        await held.seat.settleSaidSubmissions(migratedSubIds, "failed", { words: "", ...(recorded ? { stretch: id } : {}), why, back: true }).catch(() => undefined);
        for (const subId of migratedSubIds) await held.seat.withdraw(subId).catch(() => undefined);
        for (const one of migratedPlaced) {
          await held.seat.admitSaid(activeConv, one.data, { passive: true, requestId: `back:${crypto.randomUUID()}`, standalone: true }).catch(() => undefined);
        }
      }
      if (recorded) {
        await this.#ended(held.seat, id, "failed", { usage: emptyUsage(), words: "", error: why }).catch((failure: unknown) => this.#log.warn("A standing session's stretch that could not begin could not be ended; its seat's next open ends it.", { session: this.session, stretch: id, error: failure instanceof Error ? failure.message : String(failure) }));
      } else if (activeConv !== undefined) {
        const live = await held.seat.liveGeneration(activeConv, held.seat.own).catch(() => undefined);
        if (live !== undefined) {
          const placed = await held.seat.placedSaidOf(activeConv, live.inputs, held.seat.own).catch(() => []);
          await held.seat.settleSaidSubmissions(live.inputs, "failed", { words: "", why, back: true }).catch(() => undefined);
          await held.seat.harness.abortTask(live.taskId, held.seat.own).catch(() => undefined);
          await held.seat.harness.waitForTask(live.taskId, held.seat.own).catch(() => undefined);
          if (placed.length > 0) {
            const existing = await held.seat.queuedSaid(activeConv, held.seat.own).catch(() => []);
            for (const one of existing) await held.seat.withdraw(one.submissionId).catch(() => undefined);
            await held.seat.omitEntries(activeConv, placed.map((one) => one.entryId), held.seat.own).catch(() => undefined);
            for (const one of placed) await held.seat.admitSaid(activeConv, one.data, { passive: true, requestId: `back:${crypto.randomUUID()}`, standalone: true }).catch(() => undefined);
            for (const one of existing) await held.seat.admitSaid(activeConv, one.data, { passive: !one.data.wake, requestId: `requeue:${crypto.randomUUID()}`, standalone: true }).catch(() => undefined);
          }
        }
      }
      state.live.delete(id);
      held.release();
      throw error;
    }
  }

  async letGo(): Promise<void> {
    await this.#seats.letGo(this.#owner);
  }

  async markScenesClosedShown(stretch: string, scenes: readonly string[]): Promise<void> {
    if (scenes.length === 0) return;
    await this.#onSeat(stretch, (seat) =>
      seat.harness.commit(async (tx) => {
        const idx = await tx.doc(INDEX, this.key, null);
        const prev = isStrings(idx.shownClosedScenes) ? idx.shownClosedScenes : [];
        idx.shownClosedScenes = [...new Set([...prev, ...scenes])];
      }, seat.own),
    );
  }

  async clearHand(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const drop = new Set(ids);
    await this.#use((seat) =>
      seat.harness.commit(async (tx) => {
        const idx = await tx.doc(INDEX, this.key, null);
        const existing = Array.isArray(idx.hand) ? (idx.hand as HandNotice[]) : [];
        const left = existing.filter((item) => !drop.has(item.id));
        if (left.length === 0) delete idx.hand;
        else idx.hand = left;
      }, seat.own),
    );
  }

  async markTidy(at: number): Promise<void> {
    await this.#use((seat) =>
      seat.harness.commit(async (tx) => {
        const idx = await tx.doc(INDEX, this.key, null);
        idx.lastTidyAt = at;
      }, seat.own),
    );
  }

  async fired(stretch: string, keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    await this.#onSeat(stretch, (seat) =>
      seat.harness.commit(async (tx) => {
        const doc = await tx.doc(STRETCH, stretch, {});
        doc.fired = [...new Set([...(this.#stretch(stretch, doc).fired ?? []), ...keys])];
      }, seat.own),
    );
  }

  async handed(stretch: string, items: HandedItems): Promise<void> {
    if (Object.keys(items).length === 0) return;
    await this.#onSeat(stretch, (seat) =>
      seat.harness.commit(async (tx) => {
        const doc = await tx.doc(STRETCH, stretch, {});
        doc.handed = { ...(this.#stretch(stretch, doc).handed ?? {}), ...items };
      }, seat.own),
    );
  }

  async end(stretch: string, status: StretchStatus, end: StretchEnd): Promise<void> {
    const held = this.#held.get(stretch);
    try {
      await this.#onSeat(stretch, (seat) => this.#ended(seat, stretch, status, end));
    } finally {
      if (held !== undefined) {
        this.#held.delete(stretch);
        this.#conversations.delete(stretch);
        stateOf(held.seat).live.delete(stretch);
        held.release();
      }
    }
  }

  async stopLeft(stretch: string, run: string): Promise<boolean> {
    const conversation = this.#conversations.get(stretch);
    return conversation !== undefined && (await this.#seats.records?.stopAtOpen(this.#owner, conversation, run)) === true;
  }

  async leave(stretch: string): Promise<void> {
    const held = this.#held.get(stretch);
    if (held === undefined) return;
    this.#held.delete(stretch);
    stateOf(held.seat).live.delete(stretch);
    await held.close();
  }

  async stretches(): Promise<StretchRecord[]> {
    return this.#use(async (seat) => (await this.#stretches(seat)).map(stretchRecord));
  }

  async uncarried(): Promise<SeatUnkept | undefined> {
    return (await this.#seats.pendingCarry(this.#owner, this.#settings())) ?? this.#use(async (seat) => {
      const record = (await carriedRecords(seat, [this.session])).get(this.session);
      return record?.uncarried ?? record?.inPart;
    });
  }

  async settle(): Promise<StretchRecord[]> {
    return this.#use(async (seat) => {
      const state = stateOf(seat);
      const now = await this.#settleOn(seat);
      const settled = [...state.unanswered, ...now];
      state.unanswered = [];
      return settled;
    });
  }

  /** The seat held, settled at its open: a stretch an earlier process left `working` whose generation did not survive is marked `cut` before anything else reads the record. */
  async #hold(holdFor: HoldFor = "step"): Promise<HeldSeat> {
    const held = await standingHold(this.#seats, this.#owner, this.#settings(), holdFor);
    try {
      if (this.#incarnation && await held.seat.standingReader.incarnation(held.seat, this.#owner.user, this.key) !== this.#incarnation)
        throw new StandingRefusal("stale");
      this.#watch(held.seat);
      const state = stateOf(held.seat);
      state.settled ??= this.#settleOn(held.seat).then((settled) => void state.unanswered.push(...settled));
      await state.settled;
      return held;
    } catch (error) {
      held.release();
      throw error;
    }
  }

  /** Ensures this session's `standing:<key>` conversation exists on `seat` and caches its key for unclaimed-generation routing. */
  async #ensureConversation(seat: Seat): Promise<ConversationId> {
    const conv = await seat.conversation(this.#conversationKey(), seat.own);
    stateOf(seat).keys.set(conv, this.key);
    return conv;
  }

  async #use<T>(work: (seat: Seat) => Promise<T>): Promise<T> {
    const held = await this.#hold();
    try {
      return await work(held.seat);
    } finally {
      held.release();
    }
  }

  /** On the seat a stretch begun here holds, else held for this alone. */
  async #onSeat<T>(stretch: string, work: (seat: Seat) => Promise<T>): Promise<T> {
    const held = this.#held.get(stretch);
    return held !== undefined ? work(held.seat) : this.#use(work);
  }

  /** Marks every stretch left `working` that no stretch of this process works on `cut`; when its conversation still holds a surviving parked generation from a restart or orderly close, its placed `rph.said` entries remain untouched so taking it up restores the stretch cleanly. */
  async #settleOn(seat: Seat): Promise<StretchRecord[]> {
    const live = stateOf(seat).live;
    const left = (await this.#stretches(seat)).filter((one) => one.status === "working" && !live.has(one.id));
    if (left.length === 0) return [];
    const conversation = await seat.find(this.#conversationKey(), seat.own);
    const hasSurvivingLive = conversation !== undefined && (await seat.liveGeneration(conversation, seat.own)) !== undefined;
    const last = await this.#lastEntry(seat);
    const laid = new Map<string, boolean>();
    if (!hasSurvivingLive) {
      for (const one of left) laid.set(one.id, await this.#laid(seat, one.from, last));
    }
    const settled: StretchRecord[] = [];
    const unlaid: { id: string; from: number }[] = [];
    await seat.harness.commit(async (tx) => {
      for (const one of left) {
        const doc = await tx.doc(STRETCH, one.id, plain(one));
        const stored = this.#stretch(one.id, doc);
        if (stored.status !== "working") continue;
        doc.status = "cut";
        doc.last = Math.max(last, stored.from);
        const wasLaid = hasSurvivingLive || laid.get(one.id) === true;
        const kept = wasLaid ? stored : await this.#givingBack(tx, one.id, doc, stored);
        if (!wasLaid) unlaid.push({ id: one.id, from: stored.from });
        settled.push(stretchRecord({ ...kept, status: "cut" }));
      }
    }, seat.own);
    // Return `rph.said` entries placed for a stretch that was cut before its first gate/request back to Pi's inbox passively, preserving FIFO order.
    if (conversation !== undefined && unlaid.length > 0) {
      const handle = await this.#conversation(seat, conversation);
      const minFrom = Math.min(...unlaid.map((one) => one.from));
      const entries = await entriesOf(handle, seat.own, minFrom);
      const unlaidSaid = entries.flatMap((entry) => {
        if (entry.id > last || entry.kind !== SAID) return [];
        const data = saidDataOf(entry);
        return data !== undefined ? [{ entryId: entry.id, data }] : [];
      });
      if (unlaidSaid.length > 0) {
        const existing = await seat.queuedSaid(conversation, seat.own);
        for (const one of existing) await seat.withdraw(one.submissionId);
        await seat.omitEntries(conversation, unlaidSaid.map((one) => one.entryId), seat.own);
        for (const one of unlaidSaid) await seat.admitSaid(conversation, one.data, { passive: true, requestId: `cut-back:${one.entryId}`, standalone: true });
        for (const one of existing) await seat.admitSaid(conversation, one.data, { passive: !one.data.wake, requestId: `requeue:${crypto.randomUUID()}`, standalone: true });
      }
    }
    if (settled.length > 0) {
      this.#log.info("Stretches of a standing session an earlier process left at work were marked cut; their work stands, with the words each took once its input was laid, and each whose input was not gave its words back to the inbox.", { session: this.session, stretches: settled.map((one) => one.id) });
    }
    return settled;
  }

  /** Writes a stretch's end: its status, the time, what it ended with and its last entry. One whose input is not in its work gives back what it took. */
  async #ended(seat: Seat, stretch: string, status: StretchStatus, end: StretchEnd | undefined): Promise<void> {
    const storedSnap = this.#stretch(stretch, await seat.harness.snapshot(STRETCH, stretch, seat.own));
    const conversation = (storedSnap.conversation ?? this.#conversations.get(stretch) ?? (await seat.conversation(this.#conversationKey(), seat.own))) as ConversationId;
    // What was given to it while it worked is stored before its last entry is read.
    await seat.queued(conversation, seat.own);
    // If Pi's `concludeAnswer` already started the next generation in the same commit as this stretch's answer, stop before its first entry so the next stretch's `rph.said` inputs are not included in this stretch's `last`.
    const live = await seat.liveGeneration(conversation, seat.own);
    const last = live?.first !== undefined ? (live.first as number) - 1 : await this.#lastEntry(seat, conversation);
    const laid = await this.#laid(seat, storedSnap.from, last, conversation);
    await seat.harness.commit(async (tx) => {
      const existing = await tx.doc(STRETCH, stretch, {});
      const stored = this.#stretch(stretch, existing);
      existing.status = status;
      existing.ended = this.#clock.now();
      existing.last = Math.max(last, stored.from);
      if (end !== undefined) {
        existing.usage = plain(end.usage);
        existing.words = end.words;
        if (end.window !== undefined) existing.window = plain(end.window);
        if (end.error !== undefined) existing.error = end.error;
      }
      if (!laid || end?.givenBack === true) await this.#givingBack(tx, stretch, existing, stored);
    }, seat.own);
    // When a stretch ended before any input was laid (and the caller did not opt to handle retry itself), signal `SAID_UPDATE` with its real status/error BEFORE aborting any unrun live generation, then return its placed `rph.said` entries passively to Pi's inbox.
    if ((!laid || end?.givenBack === true) && end?.keepLive !== true && live !== undefined) {
      const placed = await seat.placedSaidOf(conversation, live.inputs, seat.own);
      if (status === "failed" || status === "limit" || status === "stopped") {
        await seat.settleSaidSubmissions(live.inputs, status, {
          words: end?.words ?? "",
          stretch,
          ...(end?.error !== undefined && end.error !== "" ? { why: end.error } : {}),
          back: true,
        });
      }
      await seat.harness.abortTask(live.taskId, seat.own);
      await seat.harness.waitForTask(live.taskId, seat.own);
      if (placed.length > 0) {
        const existing = await seat.queuedSaid(conversation, seat.own);
        for (const one of existing) await seat.withdraw(one.submissionId);
        await seat.omitEntries(conversation, placed.map((one) => one.entryId), seat.own);
        for (const one of placed) await seat.admitSaid(conversation, one.data, { passive: true, requestId: `back:${crypto.randomUUID()}`, standalone: true });
        for (const one of existing) await seat.admitSaid(conversation, one.data, { passive: !one.data.wake, requestId: `requeue:${crypto.randomUUID()}`, standalone: true });
      }
    }
  }

  /** Whether a stretch's input is in its work: its gate ran (`rph.window`), it wrote a non-`rph.said` input, or its model answered after `from`, up to `last`. */
  async #laid(seat: Seat, from: number, last: number, conv?: ConversationId): Promise<boolean> {
    const target = conv ?? (await seat.conversation(this.#conversationKey(), seat.own));
    const entries = await entriesOf(await this.#conversation(seat, target), seat.own, from);
    return entries.some((entry) => entry.id <= last && (entry.kind === "pi.assistant" || entry.kind === WINDOW_KEPT || (entry.kind !== SAID && ownInput(entry))));
  }

  /** Marks a stretch as having given back what it took (no `rph.inbox` writes; Pi's `pi.inbox` holds returned words). */
  async #givingBack(_tx: Parameters<Parameters<Seat["harness"]["commit"]>[0]>[0], _stretch: string, doc: JsonObject, stored: StoredStretch): Promise<StoredStretch> {
    const { handed: _handed, ...rest } = stored;
    const after: StoredStretch = { ...rest, took: [], opening: 0, givenBack: true };
    doc.took = [];
    doc.opening = 0;
    doc.givenBack = true;
    delete doc.handed;
    return after;
  }

  /** Records taken item ids onto the stretch's record without writing legacy `rph.inbox` documents. */
  async #taking(tx: Parameters<Parameters<Seat["harness"]["commit"]>[0]>[0], ids: readonly string[], stretch: string): Promise<string[]> {
    const doc = await tx.doc(STRETCH, stretch, {});
    const took = [...this.#stretch(stretch, doc).took];
    if (ids.length === 0) return took;
    let added = false;
    for (const id of ids) {
      if (took.includes(id)) continue;
      took.push(id);
      added = true;
    }
    if (added) doc.took = took;
    return took;
  }

  /** Every stretch of the session, as they began. */
  async #stretches(seat: Seat): Promise<StoredStretch[]> {
    const index = this.#index(await seat.harness.snapshot(INDEX, this.key, seat.own));
    return Promise.all(index.stretches.map(async (id) => this.#stretch(id, await seat.harness.snapshot(STRETCH, id, seat.own))));
  }

  /**
   * The window a stretch left: the newest state its loop kept in its conversation's record within its
   * work (`rph.window`), or, where it kept none there, the document an earlier build kept it in.
   */
  async #kept(seat: Seat, stretch: StoredStretch, entries: readonly EntryRecord[]): Promise<KeptWindow | undefined> {
    const { from, last } = stretch;
    for (const entry of entries.toReversed()) {
      if (entry.id <= from || (last !== undefined && entry.id > last) || entry.kind !== WINDOW_KEPT) continue;
      const kept = isObject(entry.data) ? entry.data["kept"] : undefined;
      if (isObject(kept) && isObject(entry.data)) return keptState(entry.data as JsonObject, textsIn(entries));
    }
    return readEarlierStretchKept(seat, stretch.id, this.#log, this.session);
  }

  async #lastEntry(seat: Seat, conv?: ConversationId): Promise<number> {
    const conversation = await this.#conversation(seat, conv ?? (await seat.conversation(this.#conversationKey(), seat.own)));
    const page = await conversation.entries({ order: "descending" }, 1, undefined, seat.own);
    return (page.items[0]?.id as number | undefined) ?? 0;
  }

  async #conversation(seat: Seat, id: ConversationId): Promise<Conversation> {
    const handle = await seat.harness.conversation(id, seat.own);
    if (handle === undefined) throw new Error(`The seat of standing session ${this.session} holds no conversation ${id}.`);
    return handle;
  }

  #conversationKey(): string {
    return conversationKey(this.key);
  }

  #index(value: Readonly<JsonObject> | undefined): IndexDoc {
    if (value === undefined) return { stretches: [], inbox: [], open: [] };
    const { stretches, inbox, open, shownClosedScenes, hand, lastTidyAt, lastHandAt } = value;
    if (!isStrings(stretches) || !isStrings(inbox) || !isStrings(open)) throw new StandingRecordUnreadable(this.session, "index", this.key, "does not list its stretches, its inbox and its open items as ids", value);
    const parsedHand = Array.isArray(hand)
      ? hand.filter((item): item is HandNotice => isObject(item) && typeof item["id"] === "string" && typeof item["at"] === "number" && (item["kind"] === "let_go" || item["kind"] === "handoff"))
      : undefined;
    return {
      stretches: [...stretches],
      inbox: [...inbox],
      open: [...open],
      ...(isStrings(shownClosedScenes) && shownClosedScenes.length > 0 ? { shownClosedScenes: [...shownClosedScenes] } : {}),
      ...(parsedHand !== undefined && parsedHand.length > 0 ? { hand: parsedHand } : {}),
      ...(typeof lastTidyAt === "number" ? { lastTidyAt } : {}),
      ...(typeof lastHandAt === "number" ? { lastHandAt } : {}),
    };
  }

  #stretch(id: string, value: Readonly<JsonObject> | undefined): StoredStretch {
    const why = whyNotStretch(id, value);
    if (why !== undefined) throw new StandingRecordUnreadable(this.session, "stretch", id, why, value ?? null);
    const stored = JSON.parse(JSON.stringify(value)) as StoredStretch;
    return stored;
  }

  #item(id: string, value: Readonly<JsonObject> | undefined): StoredItem {
    const why = whyNotItem(id, value);
    if (why !== undefined) throw new StandingRecordUnreadable(this.session, "item", id, why, value ?? null);
    return JSON.parse(JSON.stringify(value)) as StoredItem;
  }
}

/** Why a stored stretch cannot be read; none where it can. Fields it holds besides these are kept as they are. */
function whyNotStretch(id: string, value: Readonly<{ [key: string]: JsonValue }> | undefined): string | undefined {
  if (value === undefined) return "is not stored";
  if (value["id"] !== id) return "names another id";
  if (typeof value["turn"] !== "string") return "names no turn";
  if (!isObject(value["cause"])) return "names no cause";
  if (value["base"] !== undefined && typeof value["base"] !== "string") return "names a base that is not an id";
  if (!isStrings(value["replayed"])) return "does not list what it laid after its start";
  if (!isStrings(value["took"])) return "does not list the items it took";
  const status = value["status"];
  if (typeof status !== "string" || STATUSES[status as StretchStatus] !== true) return "has no status this build knows";
  if (typeof value["began"] !== "number") return "has no time it began";
  if (typeof value["from"] !== "number") return "names no entry its work begins after";
  if (value["last"] !== undefined && typeof value["last"] !== "number") return "names a last entry that is not one";
  if (value["opening"] !== undefined && typeof value["opening"] !== "number") return "says how many items it took at its start in a form that is not a count";
  const handed = value["handed"];
  if (handed !== undefined && (!isObject(handed) || !Object.values(handed).every((hash) => typeof hash === "string"))) return "names what it was handed in a form that is not each item's name with its text's hash";
  if (value["fired"] !== undefined && !isStrings(value["fired"])) return "names the rules given to its session in a form that is not a list of names";
  return undefined;
}

/** Why a stored inbox item cannot be read; none where it can. */
function whyNotItem(id: string, value: Readonly<{ [key: string]: JsonValue }> | undefined): string | undefined {
  if (value === undefined) return "is not stored";
  if (value["id"] !== id) return "names another id";
  if (typeof value["to"] !== "string" || !isObject(value["from"])) return "names no speaker or no session";
  if (typeof value["text"] !== "string" || !Array.isArray(value["attached"])) return "holds no words";
  if (typeof value["turn"] !== "string") return "names no turn";
  if (typeof value["wake"] !== "boolean" || typeof value["urgent"] !== "boolean") return "does not say whether it wakes or is urgent";
  if (typeof value["at"] !== "number") return "has no time it was given";
  if (value["taken"] !== undefined && (!isObject(value["taken"]) || typeof value["taken"]["stretch"] !== "string")) return "names a taker that is not a stretch";
  return undefined;
}

function stretchRecord(stored: StoredStretch): StretchRecord {
  const { from: _from, last: _last, conversation: _conversation, opening: _opening, handed: _handed, fired: _fired, givenBack: _givenBack, handoff: _handoff, ...record } = stored;
  return record;
}

/**
 * Builds the ordered list of earlier pieces (`PastPiece[]`) on the active line before the current
 * stretch, derived from Pi's conversation entries and `ContextView` (4.51 (a)).
 */
async function buildPastPieces(input: {
  handle: Conversation;
  seat: Seat;
  entries: readonly EntryRecord[];
  view: ContextView;
  under: ReadonlySet<string>;
  inbox?: PromptPart;
  base: StoredStretch | undefined;
  replayed: readonly StoredStretch[];
  byId: ReadonlyMap<string, StoredStretch>;
  places?: ReadonlyMap<string, number>;
}): Promise<PastPiece[]> {
  const { handle, seat, entries, view, under, inbox, base, replayed, byId, places } = input;
  // Walk base chain oldest-first, then any replayed stretches on this line.
  const chain: StoredStretch[] = [];
  const seen = new Set<string>();
  const walk = (stretch: StoredStretch | undefined): void => {
    if (stretch === undefined || seen.has(stretch.id)) return;
    seen.add(stretch.id);
    if (stretch.handoff === true) return;
    if (stretch.base !== undefined) walk(byId.get(stretch.base));
    for (const rid of stretch.replayed) walk(byId.get(rid));
    chain.push(stretch);
  };
  walk(base);
  for (const one of replayed) walk(one);
  const ended = chain.filter((s) => s.givenBack !== true && s.last !== undefined);
  if (ended.length === 0) return [];

  const laid = workLaid(view, under, inbox);
  const entryIdsInConv = new Set(entries.map((e) => e.id as number));
  const entryById = new Map<number, EntryRecord>();
  const toolResultEntryByCallId = new Map<string, number>();
  const relaidByStretch = new Map<string, EntryRecord>();
  for (const e of entries) {
    entryById.set(e.id as number, e);
    if (e.kind === "pi.tool-result" && e.model !== undefined) {
      for (const m of e.model) {
        if (m.role === "toolResult") toolResultEntryByCallId.set(m.toolCallId, e.id as number);
      }
    }
    if (e.kind === ENTRY_RELAID && isObject(e.data) && typeof e.data["stretch"] === "string") {
      relaidByStretch.set(e.data["stretch"], e);
    }
  }
  const sourceEntryId = (src: (typeof laid)[number]["source"]): number | undefined => {
    if (src === undefined) return undefined;
    return "entry" in src ? (src.entry as number) : (src.of as number);
  };
  const viewContribById = new Map<number, readonly Message[]>();
  const activeEntryIds = new Set<number>();
  view.entries.forEach((e, idx) => {
    const id = e.id as number;
    activeEntryIds.add(id);
    viewContribById.set(id, view.contributions[idx] ?? []);
  });

  type RawSegment = {
    stretchId: string;
    turn: string;
    scene?: string;
    range?: [number, number];
    original: Message[];
    firstEntryId?: number;
    lastEntryId?: number;
    summarized?: true;
  };
  const segments: RawSegment[] = [];

  for (const stretch of ended) {
    if (stretch.handoff === true) continue;
    if (places !== undefined && stretch.turn !== "" && !places.has(stretch.turn)) continue;
    const relaidEntry = relaidByStretch.get(stretch.id);
    let ownEntryIds: Set<number>;
    let original: Message[] = [];
    if (relaidEntry !== undefined) {
      ownEntryIds = new Set([relaidEntry.id as number]);
      original = [...(relaidEntry.model ?? [])];
    } else {
      const ownEntries = entries.filter(
        (e) => (e.id as number) > stretch.from && (e.id as number) <= stretch.last! && e.kind !== ENTRY_STRETCH && e.kind !== WINDOW_KEPT && e.kind !== "pi.system" && e.kind !== CompactionEntry.kind && e.kind !== "pi.reset",
      );
      if (ownEntries.length === 0) continue;
      ownEntryIds = new Set(ownEntries.map((e) => e.id as number));
      // Read the stretch's exact messages as of its own end (`at: stretch.last`) so original formatted inputs and unstripped thinking blocks are preserved intact even after later `let_go`, `thinkingCrosses: false`, or compaction!
      const lastId = ownEntries.at(-1)!.id;
      if (entryIdsInConv.has(lastId as number)) {
        const atId = lastId as EntryId;
        try {
          const ctxAtEnd = await handle.context(seat.own, { at: atId });
          const atEndLaid = workLaid(ctxAtEnd, new Set(), inbox);
          original = atEndLaid
            .filter(({ source }) => {
              const eid = sourceEntryId(source);
              return eid !== undefined && ownEntryIds.has(eid);
            })
            .map(({ message }) => message);
        } catch {
          original = natural(ownEntries).map(({ message }) => message);
        }
      } else {
        original = natural(ownEntries).map(({ message }) => message);
      }
      // Ensure any `pi.assistant` entry in `ownEntries` keeps its original unedited thinking blocks (in case an earlier `rph.window` inside the same stretch touched anything else).
      const rawAssistants = new Map<number, Message>();
      for (const e of ownEntries) {
        if (e.kind === "pi.assistant" && e.model?.[0]?.role === "assistant") rawAssistants.set(e.id as number, e.model[0]);
      }
      if (rawAssistants.size > 0 && original.length > 0) {
        // Match assistant messages in order against raw `pi.assistant` entries of this stretch.
        const rawList = [...rawAssistants.values()];
        let rIdx = 0;
        original = original.map((m) => {
          if (m.role !== "assistant") return m;
          const raw = rawList[rIdx];
          if (raw !== undefined) {
            rIdx += 1;
            return raw;
          }
          return m;
        });
      }
    }
    if (original.length === 0) continue;

    // Locate where this stretch currently stands in `laid` (active `ContextView`).
    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    let firstEntryId: number | undefined;
    const pieceLast = relaidEntry !== undefined ? (relaidEntry.id as number) : stretch.last!;
    laid.forEach(({ message, source }, idx) => {
      const eid = sourceEntryId(source);
      const grouped = source !== undefined && "entry" in source && source.entries !== undefined ? source.entries.map((x) => x as number) : undefined;
      const matches = (eid !== undefined && ownEntryIds.has(eid)) || (grouped?.some((id) => ownEntryIds.has(id)) === true);
      if (!matches) return;
      // Guard against any pre-existing merged `replace` entry (`entry.id <= pieceLast`) whose messages include a later stretch's `assistant` message whose `toolCall` IDs belong to `pi.tool-result` entries `> pieceLast`.
      if (message.role === "assistant" && eid !== undefined) {
        const rawEntry = entryById.get(eid);
        const ownCallIds = new Set(
          (rawEntry?.model ?? []).flatMap((m) =>
            m.role === "assistant" ? m.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])) : [],
          ),
        );
        const mergedFromLater = message.content.some((part) => {
          if (part.type !== "toolCall" || ownCallIds.has(part.id)) return false;
          const resEntry = toolResultEntryByCallId.get(part.id);
          return resEntry !== undefined && resEntry > pieceLast;
        });
        if (mergedFromLater) return;
      }
      if (idx < minIdx) {
        minIdx = idx;
        firstEntryId = eid;
      }
      if (idx > maxIdx) maxIdx = idx;
    });

    if (maxIdx >= 0) {
      // Find earliest and latest contributing entry in `view.entries` belonging to `ownEntryIds` for exact compaction cut boundaries.
      let lastEntryId: number | undefined;
      for (const e of view.entries) {
        if (ownEntryIds.has(e.id as number) && (viewContribById.get(e.id as number)?.length ?? 0) > 0) {
          if (firstEntryId === undefined) firstEntryId = e.id as number;
          lastEntryId = e.id as number;
        }
      }
      segments.push({
        stretchId: stretch.id,
        turn: stretch.turn,
        ...(stretch.scene !== undefined ? { scene: stretch.scene } : {}),
        range: [minIdx, maxIdx + 1],
        original,
        ...(firstEntryId !== undefined ? { firstEntryId } : {}),
        ...(lastEntryId !== undefined ? { lastEntryId } : {}),
      });
    } else {
      const inView = [...ownEntryIds].some((id) => activeEntryIds.has(id));
      if (!inView && view.head !== undefined) {
        segments.push({
          stretchId: stretch.id,
          turn: stretch.turn,
          ...(stretch.scene !== undefined ? { scene: stretch.scene } : {}),
          original,
          summarized: true,
        });
      } else {
        // Still on the active side of `view.head`, omitted from `laid` by an outer edit (e.g. `scene:<scene>` let-go).
        segments.push({
          stretchId: stretch.id,
          turn: stretch.turn,
          ...(stretch.scene !== undefined ? { scene: stretch.scene } : {}),
          original,
        });
      }
    }
  }

  // Merge contiguous segments of the same turn into one `piece:<turn>` (disambiguating only if non-contiguous).
  const out: PastPiece[] = [];
  const usedNames = new Map<string, number>();
  for (const seg of segments) {
    const prev = out.at(-1);
    const contiguous =
      prev !== undefined &&
      prev.turn === seg.turn &&
      prev.summarized === seg.summarized &&
      ((prev.range !== undefined && seg.range !== undefined && prev.range[1] === seg.range[0]) || (prev.summarized === true && seg.summarized === true));
    if (contiguous && prev !== undefined) {
      prev.stretchIds.push(seg.stretchId);
      prev.original.push(...seg.original);
      if (prev.range !== undefined && seg.range !== undefined) prev.range = [prev.range[0], seg.range[1]];
      if (seg.lastEntryId !== undefined) prev.lastEntryId = seg.lastEntryId;
      if (prev.scene === undefined && seg.scene !== undefined) prev.scene = seg.scene;
      continue;
    }
    const baseName = `piece:${seg.turn}`;
    const count = (usedNames.get(baseName) ?? 0) + 1;
    usedNames.set(baseName, count);
    const name = count === 1 ? baseName : `${baseName}#${count}`;
    out.push({
      name,
      turn: seg.turn,
      ...(seg.scene !== undefined ? { scene: seg.scene } : {}),
      stretchIds: [seg.stretchId],
      ...(seg.range !== undefined ? { range: seg.range } : {}),
      original: seg.original,
      ...(seg.firstEntryId !== undefined ? { firstEntryId: seg.firstEntryId } : {}),
      ...(seg.lastEntryId !== undefined ? { lastEntryId: seg.lastEntryId } : {}),
      ...(seg.summarized === true ? { summarized: true as const } : {}),
    });
  }
  return out;
}

/** A message's words, its text parts joined: what is matched against an item's words. */
function wordsOf(message: Message): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/**
 * Effective line position of a stretch: its turn's place on `places` when `stretch.turn !== ""`,
 * else (for an off-turn or housekeeping stretch with `turn === ""`) the place of its nearest
 * on-line turn ancestor along `base` so post-turn off-turn stretches stay ordered at the tip
 * where they ran instead of sorting before Turn 1 (`-1`); `-1` only when no on-line turn ancestor
 * exists (truly before any turn).
 */
export function effectivePlace(
  stretch: Pick<StoredStretch, "id" | "turn" | "base">,
  places: ReadonlyMap<string, number>,
  byId: ReadonlyMap<string, Pick<StoredStretch, "id" | "turn" | "base">>,
): number | undefined {
  if (stretch.turn !== "") return places.get(stretch.turn);
  if (!places.has("")) return undefined;
  const seen = new Set<string>([stretch.id]);
  let at = stretch.base !== undefined ? byId.get(stretch.base) : undefined;
  while (at !== undefined && !seen.has(at.id)) {
    seen.add(at.id);
    if (at.turn !== "") {
      const p = places.get(at.turn);
      if (p !== undefined) return p;
    }
    at = at.base !== undefined ? byId.get(at.base) : undefined;
  }
  return places.get("");
}

/**
 * The line rule: of the ended stretches whose turn stands on the line (`places`), in the line's order
 * and then as they began, the start is the last whose live context stands whole on the line
 * (`requiredCoverOf`, stopping at any `handoff` reset checkpoint); every other one on the line not
 * superseded by its full cover (`coverOf`) is laid after it by its own work, in that order. None
 * where none stands.
 */
export function lineRule(ended: readonly StoredStretch[], places: ReadonlyMap<string, number>, byId: ReadonlyMap<string, StoredStretch>): { base?: StoredStretch; replayed: StoredStretch[] } {
  const on = ended
    .filter((stretch) => stretch.givenBack !== true)
    .map((stretch, at) => ({ stretch, at, place: effectivePlace(stretch, places, byId) }))
    .filter((one): one is { stretch: StoredStretch; at: number; place: number } => one.place !== undefined)
    .sort((a, b) => a.place - b.place || a.stretch.began - b.stretch.began || a.at - b.at)
    .map(({ stretch }) => stretch);
  const onLine = new Set(on.map((stretch) => stretch.id));
  for (let at = on.length - 1; at >= 0; at -= 1) {
    const candidate = on[at]!;
    const required = requiredCoverOf(candidate, byId);
    const cover = coverOf(candidate, byId);
    if (required === undefined || cover === undefined || ![...required].every((id) => onLine.has(id))) continue;
    return { base: candidate, replayed: on.filter((stretch) => !cover.has(stretch.id)) };
  }
  return { replayed: on };
}

/** The stretches whose live context `stretch` actually depends on: walks `base` and `replayed`, stopping at any `handoff: true` reset checkpoint (which starts a fresh `pi.reset` head independent of earlier turns). */
function requiredCoverOf(stretch: StoredStretch, byId: ReadonlyMap<string, StoredStretch>): Set<string> | undefined {
  const required = new Set<string>();
  let at: StoredStretch | undefined = stretch;
  while (at !== undefined) {
    if (required.has(at.id)) return undefined;
    required.add(at.id);
    if (at.handoff === true) return required;
    for (const id of at.replayed) required.add(id);
    if (at.base === undefined) return required;
    at = byId.get(at.base);
  }
  return undefined;
}

/** The stretches a stretch's work holds or supersedes: itself, those it laid after its start, and its base's, back to the first; none where one of them is not recorded. */
function coverOf(stretch: StoredStretch, byId: ReadonlyMap<string, StoredStretch>): Set<string> | undefined {
  const cover = new Set<string>();
  let at: StoredStretch | undefined = stretch;
  while (at !== undefined) {
    if (cover.has(at.id)) return undefined;
    cover.add(at.id);
    for (const id of at.replayed) cover.add(id);
    if (at.base === undefined) return cover;
    at = byId.get(at.base);
  }
  return undefined;
}

/**
 * The items the work a new stretch is laid holds, by name with the hash of the text it holds: those
 * handed to each stretch of its start's work (back to the first: its base's, those it laid after its
 * start, its own), then to each stretch laid after the start, the later over the earlier; as the work
 * itself is laid (`Work`). Only a stretch whose input that work still holds (`holds`) counts: what a
 * compaction or a handoff put in place of its input, or what was handed to one whose input was never
 * laid, is held no more.
 */
function heldOf(base: StoredStretch | undefined, replayed: readonly StoredStretch[], byId: ReadonlyMap<string, StoredStretch>, holds: (stretch: StoredStretch) => boolean): HandedItems {
  const chain: StoredStretch[] = [];
  const seen = new Set<string>();
  for (let at = base; at !== undefined && !seen.has(at.id); at = at.base !== undefined ? byId.get(at.base) : undefined) {
    seen.add(at.id);
    chain.push(at);
  }
  const held: HandedItems = {};
  const add = (stretch: StoredStretch | undefined): void => {
    if (stretch?.handed !== undefined && holds(stretch)) Object.assign(held, stretch.handed);
  };
  for (const stretch of chain.reverse()) {
    for (const id of stretch.replayed) add(byId.get(id));
    add(stretch);
  }
  for (const stretch of replayed) add(stretch);
  return held;
}

/**
 * The rules `repeat: once per session` given to the session in the work a new stretch is laid: those
 * given in each stretch of its start's work, back to the first, and in each stretch laid after the
 * start. A session opened afresh on its line (none of them) has been given none. `older`: one of them
 * was recorded by a build before these were kept, which kept them in the run's rule memory instead.
 */
function firedOf(base: StoredStretch | undefined, replayed: readonly StoredStretch[], byId: ReadonlyMap<string, StoredStretch>): { fired: string[]; older?: true } {
  const fired = new Set<string>();
  const seen = new Set<string>();
  let older = false;
  const add = (stretch: StoredStretch | undefined): void => {
    if (stretch === undefined) return;
    if (stretch.fired === undefined) older = true;
    for (const key of stretch.fired ?? []) fired.add(key);
  };
  for (let at = base; at !== undefined && !seen.has(at.id); at = at.base !== undefined ? byId.get(at.base) : undefined) {
    seen.add(at.id);
    add(at);
    for (const id of at.replayed) add(byId.get(id));
  }
  for (const stretch of replayed) add(stretch);
  return { fired: [...fired], ...(older ? { older: true as const } : {}) };
}

interface OffPathWindowFilter {
  isOffPath(name: string): boolean;
  filterKept(kept: KeptWindow | undefined): KeptWindow | undefined;
}

/** Extracts the turn id named by a `piece:<turn>` or `thinking:<turn>` window item (stripping `#<n>` disambiguators). */
function turnNamedInThing(name: string): string | undefined {
  const match = /^(?:piece|thinking):(.+?)(?:#\d+)?$/.exec(name);
  const turn = match?.[1];
  return turn !== undefined && turn !== "" ? turn : undefined;
}

/** Extracts `[firstCallId, lastCallId]` from a `work:<first>..<last>` window item. */
function workCallIdsInThing(name: string): [string, string] | undefined {
  const match = /^work:(.+?)\.\.(.+)$/.exec(name);
  return match !== null && match[1] !== undefined && match[2] !== undefined ? [match[1], match[2]] : undefined;
}

/** Collects every `toolCall.id` and `toolCallId` inside a stretch's entry range `(from, upper]`. */
function callIdsInRange(entries: readonly EntryRecord[], from: number, upper: number | undefined): string[] {
  const ids: string[] = [];
  for (const entry of entries) {
    const eid = entry.id as number;
    if (eid <= from || (upper !== undefined && eid > upper)) continue;
    if (entry.kind === "pi.assistant" && entry.model !== undefined) {
      for (const msg of entry.model) {
        if (msg.role !== "assistant") continue;
        for (const part of msg.content) if (part.type === "toolCall") ids.push(part.id);
      }
    } else if (entry.kind === "pi.tool-result" && entry.model !== undefined) {
      for (const msg of entry.model) {
        if (msg.role === "toolResult") ids.push(msg.toolCallId);
      }
    }
  }
  return ids;
}

/** Pins a non-empty in-flight turn at the tip of `places` when `ChatPort.line` has not yet placed it. */
function pinTurnPlace(places: Map<string, number>, turn: string): void {
  if (turn === "" || places.has(turn)) return;
  let tip = -1;
  for (const place of places.values()) if (place > tip) tip = place;
  places.set(turn, tip + 1);
}

/**
 * Builds a filter identifying `call:*`, `piece:*`, `thinking:*`, and `work:*` window items that
 * belong to turns displaced off the chat's active path (`places`), so standing heads are not shown
 * bring-back candidates from discarded stopped swipes.
 */
async function buildOffPathWindowFilter(input: {
  all: readonly StoredStretch[];
  places: ReadonlyMap<string, number>;
  queriedTurns: ReadonlySet<string>;
  activeTurns?: ReadonlySet<string>;
  line?: LineOf;
  kept?: KeptWindow;
  extraNames?: readonly string[];
  loadEntries(convId: ConversationId): Promise<readonly EntryRecord[]>;
  convOfStretch(s: StoredStretch): ConversationId;
}): Promise<OffPathWindowFilter> {
  const pinnedTurns = new Set<string>();
  for (const turn of input.activeTurns ?? []) {
    if (turn !== "") pinnedTurns.add(turn);
  }
  for (const s of input.all) {
    if (s.status === "working" && s.turn !== "") pinnedTurns.add(s.turn);
  }
  const resolvedPlaces = new Map(input.places);
  const queried = new Set(input.queriedTurns);
  for (const turn of pinnedTurns) {
    queried.add(turn);
    pinTurnPlace(resolvedPlaces, turn);
  }
  const endedStretches = input.all.filter((s) => s.status !== "working");
  const candidateNames = [...(input.kept?.things.map((t) => t.name) ?? []), ...(input.extraNames ?? [])];
  if (input.line !== undefined) {
    const extraTurnsSet = new Set<string>();
    for (const s of endedStretches) {
      if (s.turn !== "" && !queried.has(s.turn)) extraTurnsSet.add(s.turn);
    }
    for (const name of candidateNames) {
      const turn = turnNamedInThing(name);
      if (turn !== undefined && !queried.has(turn)) extraTurnsSet.add(turn);
    }
    const extraTurns = [...extraTurnsSet];
    if (extraTurns.length > 0) {
      const placed = await input.line(extraTurns);
      extraTurns.forEach((turn, at) => {
        queried.add(turn);
        const place = placed[at];
        if (place !== null && place !== undefined) resolvedPlaces.set(turn, place);
      });
    }
  }

  const offStretches = endedStretches.filter((s) => s.turn !== "" && !pinnedTurns.has(s.turn) && !resolvedPlaces.has(s.turn));
  const offPathCallIds = new Set<string>();
  if (offStretches.length > 0) {
    const onStretches = input.all.filter(
      (s) => s.status === "working" || s.turn === "" || pinnedTurns.has(s.turn) || resolvedPlaces.has(s.turn),
    );
    // Bound stretches whose `last` was not recorded by the next stretch's `from` in the same conversation.
    const byConv = new Map<number, StoredStretch[]>();
    for (const s of input.all) {
      const cid = input.convOfStretch(s) as number;
      const list = byConv.get(cid);
      if (list !== undefined) list.push(s);
      else byConv.set(cid, [s]);
    }
    for (const list of byConv.values()) list.sort((a, b) => a.from - b.from || a.began - b.began);
    const upperOf = (s: StoredStretch): number | undefined => {
      if (s.last !== undefined) return s.last;
      const list = byConv.get(input.convOfStretch(s) as number) ?? [];
      const next = list.find((other) => other.id !== s.id && other.from > s.from);
      return next?.from;
    };

    const onPathCallIds = new Set<string>();
    for (const s of onStretches) {
      const entries = await input.loadEntries(input.convOfStretch(s));
      for (const cid of callIdsInRange(entries, s.from, upperOf(s))) onPathCallIds.add(cid);
    }
    for (const s of offStretches) {
      const entries = await input.loadEntries(input.convOfStretch(s));
      for (const cid of callIdsInRange(entries, s.from, upperOf(s))) {
        if (!onPathCallIds.has(cid)) offPathCallIds.add(cid);
      }
    }
  }

  const isOffPath = (name: string): boolean => {
    if (name.startsWith("call:")) return offPathCallIds.has(name.slice("call:".length));
    const namedTurn = turnNamedInThing(name);
    if (namedTurn !== undefined) return !pinnedTurns.has(namedTurn) && queried.has(namedTurn) && !resolvedPlaces.has(namedTurn);
    const workIds = workCallIdsInThing(name);
    if (workIds !== undefined) return offPathCallIds.has(workIds[0]) || offPathCallIds.has(workIds[1]);
    return false;
  };

  const filterKept = (kept: KeptWindow | undefined): KeptWindow | undefined => {
    if (kept === undefined) return undefined;
    const things = kept.things.filter((t) => !isOffPath(t.name));
    const droppedThings = things.length !== kept.things.length;
    let sizes = kept.sizes;
    let droppedSizes = false;
    if (sizes !== undefined) {
      const entries = Object.entries(sizes).filter(([name]) => !isOffPath(name));
      if (entries.length !== Object.keys(sizes).length) {
        sizes = Object.fromEntries(entries);
        droppedSizes = true;
      }
    }
    let handoff = kept.handoff;
    let droppedHandoff = false;
    if (handoff !== undefined) {
      const keep = handoff.keep.filter((name) => !isOffPath(name));
      if (keep.length !== handoff.keep.length) {
        handoff = { ...handoff, keep };
        droppedHandoff = true;
      }
    }
    if (!droppedThings && !droppedSizes && !droppedHandoff) return kept;
    return {
      ...kept,
      things,
      ...(sizes !== undefined ? { sizes } : {}),
      ...(handoff !== undefined ? { handoff } : {}),
    };
  };

  return { isOffPath, filterKept };
}

/** A stretch's work as items of its conversation: as it stood at its last entry, or its own work alone. */
class Work {
  readonly #session: string;
  readonly #entriesOf: (stretch: StoredStretch) => readonly EntryRecord[];
  readonly #byId: ReadonlyMap<string, StoredStretch>;
  /** The items stretches took at work, by their ids. */
  readonly #takenAtWork: ReadonlyMap<string, StoredItem>;
  /** The work stretches held as Pi's context held it at their last entries, by their ids (`StandingRecord.begin`). */
  readonly #laidAt: ReadonlyMap<string, Item[]>;
  readonly #of = new Map<string, Item[]>();

  constructor(session: string, entriesOf: (stretch: StoredStretch) => readonly EntryRecord[], byId: ReadonlyMap<string, StoredStretch>, takenAtWork: ReadonlyMap<string, StoredItem>, laidAt: ReadonlyMap<string, Item[]>) {
    this.#session = session;
    this.#entriesOf = entriesOf;
    this.#byId = byId;
    this.#takenAtWork = takenAtWork;
    this.#laidAt = laidAt;
  }

  /** Its work as it stood at its last entry: as Pi's context held it there; an earlier build's, its last record of its work and the entries after it; or, where neither says, the work it began from with its own. */
  of(stretch: StoredStretch): Item[] {
    const known = this.#of.get(stretch.id) ?? this.#laidAt.get(stretch.id);
    if (known !== undefined) return known;
    const range = this.#range(stretch);
    const at = range.findLastIndex((entry) => entry.kind === VIEW);
    let items: Item[];
    if (at >= 0) items = [...itemsOf(range[at]), ...natural(range.slice(at + 1)).map(({ item }) => item)];
    else {
      const base = stretch.base !== undefined ? this.#stretch(stretch.base) : undefined;
      items = [...(base !== undefined ? this.of(base) : []), ...stretch.replayed.flatMap((id) => this.own(this.#stretch(id))), ...this.own(stretch)];
    }
    this.#of.set(stretch.id, items);
    return items;
  }

  /**
   * Its own work alone: its input, its answers and its calls' results, in their natural order, with
   * what was given to its agent at work: placed by Pi where it joined (a steer, as an input of its
   * own; a follow-up, as an answer's continuation), or, by an earlier build, held whole by a record
   * of its work (`rph.queued`) and laid after the message of its own it followed there. Urgent words
   * it took at work that no message of that work holds go straight after its input, in the order
   * taken, so that its work never reads as if it turned without cause.
   */
  own(stretch: StoredStretch): Item[] {
    // One that gave back what it took had its input taken out of its work before any request of it went: it has no work of its own.
    if (stretch.givenBack === true) return [];
    const rawRange = this.#range(stretch);
    // Respect `omit` edits written within this stretch's range (e.g. `Seat.#sync` omitting a raw `rph.said` replaced by `rph.input`).
    const omitted = new Set<number>();
    for (const entry of rawRange) {
      for (const edit of entry.edits ?? []) {
        if (edit.action === "omit") omitted.add(edit.target as number);
      }
    }
    const range = omitted.size === 0 ? rawRange : rawRange.filter((entry) => !omitted.has(entry.id as number));
    const queued = new Set<string>();
    for (const entry of range) {
      const message = isObject(entry.data) ? entry.data["message"] : undefined;
      if (entry.kind === QUEUED && message !== undefined) queued.add(JSON.stringify(message));
    }
    // An earlier build gave what was followed up as data of its own; this one, Pi's continuation.
    const found = natural(range, queued.size === 0);
    // Each one heard, once, where a record of the work first held it: after the message of this stretch's own before it there.
    const heard: { m: Message; after?: { e: number; i: number } }[] = [];
    const placed = new Set<string>();
    for (const entry of range) {
      if (entry.kind !== VIEW) continue;
      let after: { e: number; i: number } | undefined;
      for (const item of itemsOf(entry)) {
        if ("e" in item) {
          if (item.e > stretch.from) after = item;
          continue;
        }
        const key = JSON.stringify(item.m);
        if (!queued.has(key) || placed.has(key)) continue;
        placed.add(key);
        heard.push({ m: item.m, ...(after !== undefined ? { after } : {}) });
      }
    }
    const told = [...found.map(({ message }) => wordsOf(message)), ...heard.map(({ m }) => wordsOf(m))];
    const unheard: Item[] = [];
    for (const id of stretch.took.slice(stretch.opening ?? stretch.took.length)) {
      const item = this.#takenAtWork.get(id);
      if (item === undefined || !item.urgent || item.text === "" || told.some((words) => words.includes(item.text))) continue;
      unheard.push({ m: { role: "user", content: item.text, timestamp: item.taken?.at ?? item.at } });
    }
    const own = found.map(({ item }) => item);
    const input = range.find(ownInput)?.id;
    let inputEnd = 0;
    while (inputEnd < own.length && own[inputEnd]!.e === input) inputEnd += 1;
    const anchored = new Set(own.map(({ e, i }) => `${e}:${i}`));
    const afterInput = [...heard.filter(({ after }) => after === undefined || !anchored.has(`${after.e}:${after.i}`)).map(({ m }) => ({ m })), ...unheard];
    const out: Item[] = inputEnd === 0 ? [...afterInput] : [];
    own.forEach((item, at) => {
      out.push(item);
      if (at === inputEnd - 1) out.push(...afterInput);
      for (const one of heard) if (one.after !== undefined && one.after.e === item.e && one.after.i === item.i) out.push({ m: one.m });
    });
    return out;
  }

  /** The entry its input was written in: the first after its start within its work; none where it laid none. */
  input(stretch: StoredStretch): number | undefined {
    if (stretch.givenBack === true) return undefined;
    const last = stretch.last;
    if (last === undefined) return undefined;
    return this.#entriesOf(stretch).find((entry) => ownInput(entry) && entry.id > stretch.from && entry.id <= last)?.id;
  }

  #range(stretch: StoredStretch): EntryRecord[] {
    const last = stretch.last;
    if (last === undefined) throw new StandingRecordUnreadable(this.#session, "work", stretch.id, "has ended with no last entry", stretch);
    return this.#entriesOf(stretch).filter((entry) => entry.id > stretch.from && entry.id <= last);
  }

  #stretch(id: string): StoredStretch {
    const stretch = this.#byId.get(id);
    if (stretch === undefined) throw new StandingRecordUnreadable(this.#session, "work", id, "is named as a stretch but is not recorded", null);
    return stretch;
  }
}

function hashOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function messageBodyText(message: Message): string {
  if (typeof message.content === "string") return message.content;
  let text = "";
  for (const part of message.content) if (part.type === "text") text += part.text;
  return text;
}

function toolResultText(message: Extract<Message, { role: "toolResult" }>): string {
  return message.content
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function replaceUserMessageText(message: Extract<Message, { role: "user" }>, nextText: string): Extract<Message, { role: "user" }> {
  if (typeof message.content === "string") return { ...message, content: nextText };
  const nonText = message.content.filter((part) => part.type !== "text");
  return { ...message, content: [{ type: "text", text: nextText }, ...nonText] };
}

function latestKeptOf(entries: readonly EntryRecord[], texts?: ReadonlyMap<string, string>): KeptWindow | undefined {
  const knownTexts = texts ?? textsIn(entries);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    if (entry.kind !== WINDOW_KEPT || !isObject(entry.data) || !isObject(entry.data["kept"])) continue;
    return keptState(entry.data as JsonObject, knownTexts);
  }
  return undefined;
}

/** Reads an earlier build's `rph.stretch-window` document and resolves each `textHash` from `rph.window-text`. */
async function readEarlierStretchKept(seat: Seat, stretchId: string, log: Log, session: string): Promise<KeptWindow | undefined> {
  const doc = await seat.harness.snapshot(WINDOW, stretchId, seat.own);
  if (doc === undefined || doc["kept"] === undefined) return undefined;
  const kept = doc["kept"];
  if (!isObject(kept)) throw new StandingRecordUnreadable(session, "window", stretchId, "is not an object", doc);
  const read = JSON.parse(JSON.stringify(kept)) as { things?: unknown };
  // Each text named by its hash, read from its own document; one that cannot be read leaves its thing listed, and unreadable.
  if (Array.isArray(read.things)) {
    for (const thing of read.things) {
      if (!isObject(thing) || typeof thing["textHash"] !== "string") continue;
      const hash = thing["textHash"];
      const text = await seat.harness.snapshot(TEXT, hash, seat.own).catch(() => undefined);
      if (typeof text?.["text"] === "string") {
        delete thing["textHash"];
        thing["text"] = text["text"];
      } else {
        // It keeps naming its text: the window keeps the hash with it, and the next read of the store tries again.
        thing["unreadable"] = true;
        log.warn("A text a standing session's window keeps could not be read; its thing stays listed and cannot be brought back.", { session, stretch: stretchId, hash });
      }
    }
  }
  return read as unknown as KeptWindow;
}

/** Returns the index in `entries` of the latest `rph.view` entry when no later `pi.reset` exists; `-1` otherwise. */
function lastEarlierViewIndex(entries: readonly EntryRecord[]): number {
  const lastView = entries.findLastIndex((entry) => entry.kind === VIEW);
  if (lastView < 0) return -1;
  const lastReset = entries.findLastIndex((entry) => entry.kind === ResetEntry.kind);
  return lastView > lastReset ? lastView : -1;
}

/**
 * On an un-reset earlier-build conversation (`lastView >= 0`), `handle.context()` includes raw
 * entries from earlier stretches that Build 4 had already dropped in `rph.view`. Restricts the
 * active context slice to entries referenced by `itemsOf(allEntries[lastView])`, any inline `{ m }`
 * messages on that `rph.view` entry, and `natural(allEntries.slice(lastView + 1))`.
 */
function activeContextView(view: ContextView, allEntries: readonly EntryRecord[], lastView: number): Pick<ContextView, "entries" | "contributions"> {
  if (lastView < 0) return view;
  const viewEntry = allEntries[lastView]!;
  const viewIndexById = new Map<number, number>();
  view.entries.forEach((entry, idx) => viewIndexById.set(entry.id as number, idx));
  const entryById = new Map<number, EntryRecord>();
  for (const entry of allEntries) entryById.set(entry.id as number, entry);

  const rawItems: Item[] = [...itemsOf(viewEntry), ...natural(allEntries.slice(lastView + 1)).map(({ item }) => item)];
  const referencedIndices = new Map<number, Set<number>>();
  const entryOrder: number[] = [];
  const inlineMessages: Message[] = [];

  for (const item of rawItems) {
    if ("m" in item) {
      inlineMessages.push(item.m);
      continue;
    }
    let indices = referencedIndices.get(item.e);
    if (indices === undefined) {
      indices = new Set<number>();
      referencedIndices.set(item.e, indices);
      entryOrder.push(item.e);
    }
    indices.add(item.i);
  }

  const entries: EntryRecord[] = [];
  const contributions: (readonly Message[])[] = [];
  for (const id of entryOrder) {
    const viewIdx = viewIndexById.get(id);
    if (viewIdx !== undefined) {
      const contrib = view.contributions[viewIdx] ?? [];
      if (contrib.length > 0) {
        entries.push(view.entries[viewIdx]!);
        contributions.push(contrib);
      }
      continue;
    }
    const entry = entryById.get(id);
    if (entry === undefined) continue;
    const msgs: Message[] = [];
    for (const i of [...(referencedIndices.get(id) ?? [])].sort((a, b) => a - b)) {
      const msg = messageOf(entry, i);
      if (msg !== undefined) msgs.push(msg);
    }
    if (msgs.length > 0) {
      entries.push(entry);
      contributions.push(msgs);
    }
  }

  if (inlineMessages.length > 0) {
    const viewIdx = viewIndexById.get(viewEntry.id as number);
    const edited = viewIdx !== undefined ? (view.contributions[viewIdx] ?? []) : [];
    entries.push(viewEntry);
    contributions.push(edited.length > 0 ? edited : inlineMessages);
  }

  return { entries, contributions };
}

/** Sums `tokensOf` across all message contents in `activeView.contributions`. */
function contextTokensOf(activeView: Pick<ContextView, "contributions">, ratio: number): number {
  let total = 0;
  for (const contrib of activeView.contributions) {
    for (const msg of contrib) {
      if (msg.role === "user") {
        total += tokensOf(messageBodyText(msg), ratio);
      } else if (msg.role === "toolResult") {
        total += tokensOf(toolResultText(msg), ratio);
      } else if (msg.role === "assistant") {
        for (const part of msg.content) {
          if (part.type === "text") total += tokensOf(part.text, ratio);
          else if (part.type === "thinking") total += tokensOf(part.thinking, ratio);
          else if (part.type === "toolCall") total += tokensOf(JSON.stringify(part.arguments ?? {}), ratio);
        }
      } else if (msg.role === "system") {
        total += tokensOf(messageBodyText(msg), ratio);
      }
    }
  }
  return total;
}

interface CollectedItem {
  source: "call" | "slice";
  name: string;
  kind: KeptThing["kind"];
  what: JsonObject;
  since: number;
  tokens: number;
  fullText: string;
  currentText: string;
  state: "carried" | "let_go";
  lineTokens?: number;
  entryId: EntryId;
  msgIndex: number;
  message: Message;
  contribution: readonly Message[];
  saved?: KeptThing;
}

function collectHeld(view: Pick<ContextView, "entries" | "contributions">, kept: KeptWindow | undefined, ratio: number): Map<string, CollectedItem> {
  const out = new Map<string, CollectedItem>();
  const savedByName = new Map((kept?.things ?? []).map((t) => [t.name, t] as const));

  // 1. Collect every `call:<toolCallId>` tool result currently in Pi's live context.
  view.entries.forEach((entry, idx) => {
    const contrib = view.contributions[idx] ?? [];
    contrib.forEach((msg, msgIndex) => {
      if (msg.role !== "toolResult") return;
      const name = `call:${msg.toolCallId}`;
      const currentText = toolResultText(msg);
      const saved = savedByName.get(name);
      if (saved !== undefined && saved.state === "let_go") {
        out.set(name, {
          source: "call",
          name,
          kind: "call",
          what: saved.what,
          since: saved.since,
          tokens: saved.tokens,
          fullText: saved.text ?? currentText,
          currentText,
          state: "let_go",
          lineTokens: tokensOf(currentText, ratio),
          entryId: entry.id,
          msgIndex,
          message: msg,
          contribution: contrib,
          saved,
        });
      } else {
        const tokens = kept?.sizes?.[name] ?? tokensOf(currentText, ratio);
        out.set(name, {
          source: "call",
          name,
          kind: "call",
          what: saved?.what ?? { tool: msg.toolName },
          since: saved?.since ?? 0,
          tokens,
          fullText: currentText,
          currentText,
          state: "carried",
          entryId: entry.id,
          msgIndex,
          message: msg,
          contribution: contrib,
          ...(saved !== undefined ? { saved } : {}),
        });
      }
    });
  });

  // 2. Collect every handed / brought-back / work item tracked in `KeptWindow` that stands in Pi's live context.
  for (const saved of kept?.things ?? []) {
    if (saved.state === "gone" || out.has(saved.name)) continue;
    let found: { entryId: EntryId; msgIndex: number; message: Message; contribution: readonly Message[]; body: string; at: NonNullable<KeptThing["at"]> } | undefined;
    if (saved.at !== undefined) {
      for (let idx = 0; idx < view.entries.length && found === undefined; idx += 1) {
        const entry = view.entries[idx]!;
        const contrib = view.contributions[idx] ?? [];
        for (let msgIndex = 0; msgIndex < contrib.length; msgIndex += 1) {
          const msg = contrib[msgIndex]!;
          if (msg.role !== "user") continue;
          const body = messageBodyText(msg);
          if (hashOf(body) !== saved.at.message) continue;
          const slice = body.slice(saved.at.start, saved.at.end);
          if (hashOf(slice) !== saved.at.hash) continue;
          found = { entryId: entry.id, msgIndex, message: msg, contribution: contrib, body, at: saved.at };
          break;
        }
      }
    } else if (saved.state === "carried" && saved.text !== undefined && saved.text.length > 0) {
      for (let idx = 0; idx < view.entries.length && found === undefined; idx += 1) {
        const entry = view.entries[idx]!;
        const contrib = view.contributions[idx] ?? [];
        for (let msgIndex = 0; msgIndex < contrib.length; msgIndex += 1) {
          const msg = contrib[msgIndex]!;
          if (msg.role !== "user") continue;
          const body = messageBodyText(msg);
          const start = body.indexOf(saved.text);
          if (start < 0) continue;
          const end = start + saved.text.length;
          found = {
            entryId: entry.id,
            msgIndex,
            message: msg,
            contribution: contrib,
            body,
            at: { message: hashOf(body), start, end, hash: hashOf(saved.text) },
          };
          break;
        }
      }
    }
    if (found === undefined) continue;
    const currentSlice = found.body.slice(found.at.start, found.at.end);
    const isLetGo = saved.state === "let_go";
    out.set(saved.name, {
      source: "slice",
      name: saved.name,
      kind: saved.kind,
      what: saved.what,
      since: saved.since,
      tokens: saved.tokens,
      fullText: isLetGo && saved.text !== undefined ? saved.text : currentSlice,
      currentText: currentSlice,
      state: isLetGo ? "let_go" : "carried",
      ...(isLetGo ? { lineTokens: tokensOf(currentSlice, ratio) } : {}),
      entryId: found.entryId,
      msgIndex: found.msgIndex,
      message: found.message,
      contribution: found.contribution,
      saved: saved.at !== undefined ? saved : { ...saved, at: found.at },
    });
  }

  return out;
}
