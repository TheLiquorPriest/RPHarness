// The seats RPH holds open (build 2's design, §3; task 4.112): one for each chat something of it is
// working on, and one for each root session of no chat (a job or a talk of no chat). Where the host
// gives a `DurablePort`, a seat is over the database the port places for the chat, or for the root
// session of no chat: every conversation of the chat's agents is in the chat's, its scenes'
// sessions, its standing sessions, its talks and its jobs with everything beneath them, so that a
// wait, a signal or a fork between two of them stays inside one pi durable. A turn, a job or a talk
// holds its chat's seat while it works; once nothing holds it, it stays open for
// `durable.idleSeconds`, so the next turn opens nothing again, and is then closed. Where the host
// gives none, and for a turn or a job whose database could not be opened (`memory`), a seat is in
// memory, by the chat as over a database: pi durable's memory storage, which keeps nothing, so it is
// closed as soon as nothing holds it.
//
// One process opens a database once, whatever harness of the process asks for it and however its
// path is written: seats over a database are kept for the whole process by the file's real path,
// and every holder of the same file shares its seat (a second open of it would be a second writer).
// A seat in memory is this harness's alone. A seat whose storage failed is let go and closed at
// once, so the next hold opens the database again and what was held meanwhile is written then. At a
// harness's close the seats it opened that nothing holds are closed. A host's backup copies a
// database through its seat where one is open, and by opening the file for the copy alone where none
// is, a seat asked for meanwhile waiting for that copy as for a close; an earlier build's database
// of a root session is copied by its earlier place alone, never opened by a seat.
//
// Each seat opens Pi with telemetry: the host's context where it gives one; else, kept for
// `telemetry.keepDays`, chord's recorder of a file beside its database (`<database>.telemetry`), or for
// a seat in memory one in memory that goes with it. A file that cannot be opened or written leaves the
// work going on with none kept there, and is logged; records dropped are logged at the seat's close.
// A chat's database has one beside it, for the chat; the carry's copies of earlier databases have none.
import type { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { createSqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { openTelemetryStore } from "@earendil-works/chord/telemetry-sqlite/node";
import { InMemoryTelemetryContext, type TelemetryContext, type TelemetryStore } from "@earendil-works/pi-telemetry";
import { FileSink, guardedFile, guardedLive } from "../loop/telemetry-guard";
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Models } from "@earendil-works/pi-ai";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { AgentRef, ApprovalSettled, ApprovalsPort, CarryProgress, CompactView, DurablePort, EarlierStore, ForgetView, Log, RunScope, SeatUnkept, StoreCopy } from "../contract";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { DataMisfit } from "../loop/check";
import { type Activity, SeatActivity } from "./activity";
import type { RunRecords } from "./runs";
import { useStanding } from "./forget-intent";
import type { StandingAdmissions } from "./forget-admission";
import { compactChat, finishForgets, type ForgetHooks, forgetSession, type Owners, takenBy, type TakenOutside } from "./forget";
import { type DeadRun, type RunEntry, Seat, type SeatOptions, type SeatTelemetry } from "./seat";
import type { CompactionTerms, LoopClock, SpentAside } from "../loop/types";
import type { RetryTerms } from "../model/failure";
import { carriedRecords, carryEarlier, type CarriedRecord, type Uncarried, writtenAt } from "./carry";
import { copyDatabase, copyEarlier, copyShared, openSeatDatabase, SeatHeld } from "./sqlite";
import { causeWords, errorWords } from "../model/words";

/** A wait for a database a stop ended: an `AbortError` with the code a stopped run carries, and no words of its own. */
export class WaitStopped extends Error {
  override readonly name = "AbortError";
  readonly code = "stopped";
}

/** Rejects with `WaitStopped` once `signal` is aborted. */
export function stoppedBy(signal: AbortSignal): Promise<never> {
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = (): void => reject(new WaitStopped());
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  return promise;
}

const DAY = 24 * 60 * 60 * 1000;
/** Beside a database, the mark of a writer waiting for a reader to let it go. */
const WRITER_WAITING = ".writer-waiting";
/** How often a writer waiting on a reader tries the database again. */
const HELD_RETRY_MS = 20;
/** The log's line for a forget whose finishing failed. */
const FORGET_UNFINISHED = "A session's forgetting could not be finished. It is tried again when the chat's database closes, at the next forget or press of the chat, and at its next open.";

/** The file of Pi's telemetry the harness keeps beside a database: in its folder, named for it, so it goes where the database goes. */
export function telemetryFile(database: string): string {
  return `${database}.telemetry`;
}

/** What the seats are opened and kept by, as the latest holder read the settings (`durable.*`). */
export interface SeatSettings {
  /** Milliseconds a seat nothing holds stays open; absent: open while RPH runs. */
  idle?: number;
  /** Times in a row a task may be cut off by a crash before it ends; absent: no limit. */
  restartLimit?: number;
  contextBytes?: number;
  contextReads?: number;
  contextRetentionMs?: number;
  progressMs: number;
  persistWithinMs: number;
  /** The page size of a chat's database made now; absent: SQLite's own. */
  pageBytes?: number;
  /** The page size of a database of no chat made now (a job's or a talk's own); absent: SQLite's own. */
  ownPageBytes?: number;
  /** About how many bytes of an earlier database's records one commit of a carry writes; absent: 1 MiB. */
  carryCommitBytes?: number;
  /** How much the process may grow by while a carry runs before the memory it no longer needs is given back; absent: 64 MiB. */
  carryRoomBytes?: number;
  /** Whether a job's run a restart cut off goes on by itself at the next start (`durable.resumeJobs`); else the job is kept as interrupted, and its run ended. */
  resumeJobs: boolean;
  /** SQLite's `synchronous`. */
  synchronous: "normal" | "full";
  /** How long a statement waits on a lock; absent: no limit. */
  busyTimeout?: number;
  /** How long a writer's open waits on a process that reads the database alone before it is refused as held (`durable.readerWaitMs`); absent: none. */
  heldWaitMs?: number;
  /** The WAL's pages before SQLite folds it into the file; absent: only at close. */
  checkpointPages?: number;
  /** Milliseconds the harness's close waits for a step on a database (`durable.closeStepSeconds`) before it closes the database under it; absent: ten seconds. */
  closeStepMs?: number;
  /** Pi's telemetry kept beside each database where the host keeps none (`telemetry.*`): days kept (0: none, and no file), and finished records that may wait to be stored. Absent: none kept. */
  telemetry?: { keepDays: number; queuedSpans: number; sinkWaitMs: number };
}

/** A root session that works: whose, in which chat, and which. Its seat is its chat's; a root session of no chat has one of its own. */
export interface SeatOwner {
  user: string;
  chat?: string;
  session: string;
}

/** Where the database of `owner`'s seat is: its chat's, or the root session's of no chat. */
export function placeOf(port: DurablePort, owner: SeatOwner): Promise<string> {
  return port.file(owner.chat !== undefined ? { user: owner.user, chat: owner.chat } : { user: owner.user, session: owner.session });
}

/** What `Seats.copy` copies: a chat's database, a root session's of no chat, or an earlier build's of a root session by its earlier place. */
export type CopyOwner = { user: string; chat: string } | { user: string; session: string } | { user: string; chat?: string; session: string; earlier: true };

/** A seat held: let it go once the work is done. */
export interface HeldSeat {
  seat: Seat;
  release(): void;
  /** Lets it go, as `release`, and settles once nothing of this harness holds its database open where the harness is closing (its last hold's release closes it then); else at once. */
  letGo(): Promise<void>;
  /**
   * The chat's earlier roots its database's last open could not carry, once: the first run that asks
   * after that open tells them on its trace, and every later ask answers none until the next open.
   */
  untold?(): Uncarried[];
  /**
   * RPH stops with work on the seat that the next start takes up (a job's run, `durable.resumeJobs`):
   * the seat is closed now, whatever else holds it, which stops what runs on it where it stands and
   * leaves its tasks live in its database as a close leaves them (a close is not a crash). Resolves
   * once it is closed. A `release` after does nothing more.
   */
  close(): Promise<void>;
}

interface Open {
  port?: DurablePort;
  history?: { store?: string; observer?: object; writer?: AbortController };
  fileId?: { dev: bigint; ino: bigint };
  identity: string;
  instance: symbol;
  compareWork?: Seat["compareWork"];
  activity?: Activity;
  seat: Promise<Seat>;
  /** True once `seat` has resolved and is ready to accept background writes without waiting on open/lock/carry. */
  ready: boolean;
  holds: number;
  /** Of its holds, those of work (`HoldFor` `work`): what the harness's close closes the seat under, once every other hold is let go. */
  work: number;
  timer: Timer | undefined;
  /** Settles once the seat is closed. */
  closed: PromiseWithResolvers<void>;
  /** Whose it is: a chat's, or a root session's of no chat, as its log lines name it; its user; and whether it writes (a host that reads alone opens to read). */
  chat: boolean;
  user: string;
  writes: boolean;
  /** What its open could not carry of the chat's earlier databases (`carry.ts`), until a run told it. */
  uncarried?: Uncarried[];
  /** What its storage failed on, where pi durable reported it failed: the cause a failure after it is told with. */
  storageCause?: string;
}

/** A chat's carry under way, by its user and chat: how far it is, and who watches it, told each step. */
interface Carrying {
  progress?: CarryProgress;
  watchers: Set<(progress: CarryProgress) => void>;
}

/**
 * What a hold is for: the work of a turn, a talk, a job or a piece of a standing session (`work`),
 * which the harness's close stops or leaves where it stands, so its seat is closed under it once
 * nothing else holds it; or a step that lets go of it once done (`step`: a read, a write, a stop
 * that opens a database to stop a run there), which the close waits for.
 */
export type HoldFor = "work" | "step";

/** Every seat of the process, by its database's real path. */
const OPEN = new Map<string, Open>();
/** The closes under way, and the copies made of a file no seat holds, by the same path: a seat opens again only once the last is done. */
type Closing = Promise<void> & { initializing?: true; inspection?: Pick<Open, "port" | "identity" | "instance" | "fileId" | "history"> };
const CLOSING = new Map<string, Closing>();

// Unenrolled files under creation or historical comparison cannot wait
// for or hand off to a Seat or a copy.
export function reserveClosed(file: string) {
  if (OPEN.has(file) || CLOSING.has(file)) throw new SeatHeld(file);
  const { promise, resolve } = Promise.withResolvers<void>();
  const held: Closing = promise;
  held.initializing = true;
  CLOSING.set(file, held);
  return () => {
    if (CLOSING.get(file) === held) CLOSING.delete(file);
    resolve();
  };
}

function closingOf(file: string) {
  const closing = CLOSING.get(file);
  if (closing?.initializing) throw new SeatHeld(file);
  return closing;
}

// A writer check is synchronous. Only the guarded Pi call that supplied
// this key can vouch for it, and only until that call returns.
type Observation = {
  owner: SeatOwner;
  key?: import("./recovery").RecoveryKey;
  run?: string;
  history?(observer: { store: string }, file: string, stamp: { dev: bigint; ino: bigint }): void;
};
const observing = new WeakMap<DurablePort, Observation>();
function observe<T>(port: DurablePort, proof: Observation, read: () => T) {
  const previous = observing.get(port);
  observing.set(port, proof);
  try { return read(); }
  finally {
    if (previous) observing.set(port, previous);
    else observing.delete(port);
  }
}

export function writerAt(port: DurablePort, file: string, owner: SeatOwner, stamp: { dev: bigint; ino: bigint }, observer: { store: string }) {
  const identity = seatKey(owner);
  const proof = observing.get(port);
  if (proof?.history && seatKey(proof.owner) === identity) proof.history(observer, file, stamp);
  const held = OPEN.get(file);
  const closing = CLOSING.get(file);
  if (closing || held?.history) {
    // An inspection and its close preserve only physical presence. Neither
    // can vouch for a task, an interruption, or a recovery scan.
    const read = closing ? !held && closing.inspection : held;
    if (read && read.port === port && read.identity === identity && read.fileId?.dev === stamp.dev &&
        read.fileId.ino === stamp.ino && (!read.history || read.history.observer === observer))
      return { instance: read.instance };
    return;
  }
  if (held && (!held.writes || held.port !== port || held.identity !== identity ||
      held.storageCause || held.fileId?.dev !== stamp.dev || held.fileId.ino !== stamp.ino)) return;
  return {
    instance: held?.instance,
    seat: held?.ready ? held.seat : undefined,
    compareWork: held?.ready ? held.compareWork : undefined,
    proof: proof && seatKey(proof.owner) === identity ? proof : undefined,
  };
}

function guarded(port: DurablePort, file: string, owner: SeatOwner, opening: Open, policy: () => import("./recovery").Recovery | undefined) {
  // The host samples current() while binding its observer, before Pi's
  // first task check. Bind the existing file before asking it to do so.
  if (opening.writes) opening.fileId = statSync(file, { bigint: true, throwIfNoEntry: false });
  const recovery = policy();
  if (!recovery) return;
  return {
    ...recovery,
    check(key: import("./recovery").RecoveryKey) {
      if (OPEN.get(file) !== opening || opening.storageCause) return "unknown" as const;
      return observe(port, { owner, key: { ...key } }, () => recovery.check(key));
    },
  };
}

/** Each failure of a hold, by the database's path where the hold had found it (none where it had not). */
const FAILED_OPENS = new WeakMap<object, string | undefined>();

/** Whether `error` is the failure of a seat's hold, and the path of its database where it was found. */
export function failedOpen(error: unknown): { path?: string } | undefined {
  if (typeof error !== "object" || error === null || !FAILED_OPENS.has(error)) return undefined;
  const path = FAILED_OPENS.get(error);
  return path !== undefined ? { path } : {};
}

/** A database's path as the file system has it (its folder's real path, which a link or a letter's case cannot change), its folder made where there is none (a writer's only). */
function realFile(file: string, make: boolean): string {
  if (make) mkdirSync(dirname(file), { recursive: true });
  try {
    return join(realpathSync.native(dirname(file)), basename(file));
  } catch {
    return file;
  }
}

export class Seats {
  standingAdmissions?: StandingAdmissions;
  checkStandingCopy?: (seat: Seat, user: string, chat: string) => Promise<void>;
  missingStandingSource?: (user: string, chat: string) => Promise<void>;
  beforeStandingResume?: (seat: Seat, owner: SeatOwner, file: string) => Promise<void>;
  // Recovery authority is held only by the live operation on this exact Pi
  // Session. A conversation number in a different open has no such proof.
  readonly #claims = new WeakMap<Seat, { claims: Map<number, () => boolean>; recovery: import("./recovery").Recovery }>();
  readonly #deferredStops = new WeakMap<Seat, Set<number>>();
  #guarded = false;
  #writerObserver = false;
  guardRecovery(authority: import("../contract").AuthorityPort | undefined) {
    this.#guarded = true;
    this.#writerObserver = !!authority?.seat;
    const observer = ({ user, chat, session }: SeatOwner) => {
      try { return authority?.seat?.({ user, chat, session }); }
      catch { return undefined; }
    };
    if (this.records) this.records.interrupted = (owner, run) => {
      const read = () => observer(owner)?.interrupted(run) === true;
      try { return this.#port ? observe(this.#port, { owner, run }, read) : read(); }
      catch { return false; }
    };
    this.recovery = owner => {
      const policy = observer(owner);
      return {
        claim: policy ? "observed" : !this.#writerObserver && !authority?.seat ? "local" : undefined,
        check: key => policy?.check({ ...key }) ?? "unknown",
        until: key => policy?.until?.({ ...key }),
        report() {},
      };
    };
  }

  claimRecovery(seat: Seat, conversation: number, current: () => boolean) {
    const opened = this.#claims.get(seat);
    if (!opened || !opened.recovery.claim || this.#deferredStops.get(seat)?.has(conversation) ||
        opened.claims.has(conversation) || !current()) throw new Error("seat-authority");
    const { claims, recovery } = opened;
    let admitted = false;
    const proof = () => admitted && current();
    claims.set(conversation, proof);
    return {
      recovery,
      admit() { admitted = true; },
      release() { if (claims.get(conversation) === proof) claims.delete(conversation); },
    };
  }

  // RunSessions queues its write from agent_started. Keep the exact promise,
  // even if it fails before the protected Talk reaches Pi.
  readonly #starts = new Map<string, { write?: Promise<void> | null }>();

  watchTalkStart(scope: RunScope, turn: string, conversation: ConversationId) {
    const key = JSON.stringify([sessionKey(scope), turn, conversation]);
    if (this.#starts.has(key)) return;
    const slot: { write?: Promise<void> | null } = {};
    this.#starts.set(key, slot);
    return {
      async ready() {
        const write = slot.write;
        if (!write) throw new Error("stale");
        try { await write; }
        catch { throw new Error("stale"); }
        if (slot.write !== write) throw new Error("stale");
      },
      release: () => { if (this.#starts.get(key) === slot) this.#starts.delete(key); },
    };
  }

  startingTalk(scope: RunScope, turn: string, conversation: ConversationId, write: Promise<void>) {
    const slot = this.#starts.get(JSON.stringify([sessionKey(scope), turn, conversation]));
    // A second writer cannot satisfy this start, even with the same key.
    if (slot) slot.write = slot.write === undefined ? write : null;
  }

  readonly activity?: Activity;
  recovery?: (owner: SeatOwner) => import("./recovery").Recovery;
  talkAborted?: SeatOptions["talkAborted"];
  parkedThrough?: (about: import("./seat").RunAbout) => Promise<number>;
  endTalk?: (about: import("./seat").RunAbout, dead: DeadRun | undefined, status: "stopped" | "failed", seq: number) => void;
  readonly #port: DurablePort | undefined;
  readonly #log: Log;
  /** The tools whose data did not fit their schema, said once each in this process. */
  readonly #misfits = new Set<string>();
  /** Each seat held at least once, by its key (`seatKey`), and its database's real path: what `letGo` asks without asking the port. */
  readonly #files = new Map<string, string>();
  /** How many holds each root session has now, by its key (`sessionKey`): what `live` answers. */
  readonly #working = new Map<string, number>();
  /** The real paths of the seats this harness opened or held, which its close closes where nothing holds them. */
  readonly #mine = new Map<string, symbol>();
  /** Its seats in memory, by their owners: none is any other harness's. */
  readonly #memory = new Map<string, Open>();
  /** The settings the latest holder read, which what holds a seat with no run of its own (a session's lines, a page) is given. */
  latest: SeatSettings;
  /** Reads a user's own settings to open by, each time a database opens: absent, each holder's are taken. */
  settingsOf: ((user: string) => Promise<SeatSettings>) | undefined;
  /** Reads a user's own terms for making a failed call again (`calls.*`), each time a seat of his opens: what Pi's retries on it are given. Absent: the shipped ones. */
  retryOf: ((user: string) => Promise<RetryTerms>) | undefined;
  /** Each user's terms as `retryOf` last read them. */
  readonly #retries = new Map<string, RetryTerms>();
  /** Reads a user's own compaction settings (`compaction.*`), each time a seat of his opens (`4.86`). */
  compactionOf: ((user: string) => Promise<CompactionTerms>) | undefined;
  /** Each user's compaction terms as `compactionOf` last read them. */
  readonly #compactions = new Map<string, CompactionTerms>();

  /**
   * The chat's earlier root sessions, as the host's store names them: what each open of a chat's
   * database carries (`carry.ts`) where an earlier build kept a database of one. None: nothing is
   * carried.
   */
  roots: ((user: string, chat: string) => Promise<string[]>) | undefined;
  /** Each of the chat's sessions whose lines a build kept, by its id, and the root the host's store names for it: a database in another's place that holds one of theirs is a duplicate (`carry.ts`). None: the store names none. */
  named: ((user: string, chat: string) => Promise<ReadonlyMap<string, string>>) | undefined;
  /**
   * Takes out of the host's keeping what the harness kept for sessions and jobs a forget of the
   * chat took (`ForgetHooks.outside`), run with the forget's last step and again wherever a forget
   * not yet whole is finished. None: nothing is kept there.
   */
  outside: ((user: string, chat: string, taken: TakenOutside) => Promise<void>) | undefined;
  /**
   * The chats `chat` was branched from, nearest first, as the host's chat says (`ChatPort.source`):
   * a chat's database first opened, where it has no earlier build's of its own, begins as a copy of
   * the nearest of them that has one. None: no chat is a branch.
   */
  ancestors: ((owner: SeatOwner & { chat: string }) => Promise<string[]>) | undefined;
  /** Told at each root of a chat's carry, from its start to its end (`CarryProgress`): the chat's own record of it. None: told to no one but who waits on it. */
  carrying: ((chat: { user: string; chat: string }, progress: CarryProgress) => void) | undefined;
  /** The host's clock, in milliseconds: what a carry stamps. */
  now: () => number = () => Date.now();
  /** The user's terms for making a failed call again as a seat of his reads them (`SeatOptions.retry`): read again as it opens, and as they were last read meanwhile. */
  #retryFor(user: string): () => RetryTerms | undefined {
    const read = this.retryOf;
    if (read !== undefined)
      void read(user).then(
        (terms) => this.#retries.set(user, terms),
        () => undefined,
      );
    return () => this.#retries.get(user);
  }

  /** The user's compaction terms as a seat of his reads them (`SeatOptions.compaction`): read again as it opens, and as they were last read meanwhile. */
  #compactionFor(user: string): () => CompactionTerms | undefined {
    const read = this.compactionOf;
    if (read !== undefined)
      void read(user).then(
        (terms) => this.#compactions.set(user, terms),
        () => undefined,
      );
    return () => this.#compactions.get(user);
  }

  /** The host's clock, which every seat opens Pi with (`SeatOptions.clock`): what Pi's waits and wakes run on. None: Pi's own. */
  clock: LoopClock | undefined;
  /** Default token sizing for estimating cut requests on a user's seats (`charsPerToken`, `pictureTokens`). */
  tokensOf?: ((user: string) => Promise<{ charsPerToken: number; pictureTokens: number }> | { charsPerToken: number; pictureTokens: number }) | undefined;
  /** Told whenever a dead run (or a dead job run ended rather than resumed) is made up from Pi's record (`SeatOptions.dead`). */
  dead?: ((dead: DeadRun, seat: Seat) => Promise<void> | void) | undefined;
  /** Notified whenever an agent's loop binds to a Pi conversation on any seat (`SeatOptions.onAgentConversation`). */
  onAgentConversation?: ((info: { run: string; scope: RunScope; agent: AgentRef; conversation: ConversationId }) => void) | undefined;
  /** Notified once a writable seat opens so buffered background writers (e.g. `TraceRecorder`) can flush onto it without opening seats on their own. */
  onSeatOpened?: ((owner: SeatOwner) => void) | undefined;
  /** Run on a writable seat just before it closes so pending trace records flush onto the open seat without reopening it. */
  beforeClose?: ((seat: Seat, owner: SeatOwner) => Promise<void>) | undefined;
  /** The earlier databases these seats tried to carry and could not, since the harness started: each is tried again only where its file or its log changed. */
  readonly #tried = new Set<string>();
  /** Each chat's carry under way, or watched, by its user and chat. */
  readonly #carries = new Map<string, Carrying>();
  /** The opens of a chat's database that wait on a reader now, since when, and who is told. */
  readonly #heldWaits = new Map<string, { since?: number; watchers: Set<(since: number | undefined) => void> }>();
  /** What the last open of each chat's database in this process could not carry, by its user and chat, then its root. */
  readonly #uncarried = new Map<string, Map<string, SeatUnkept>>();
  /** The cause of the last storage failure of each database, by its real path, until a forget under way answers it. */
  readonly #storageFailed = new Map<string, string>();
  /** The forgets this process answered `unwritten` with their note kept, by the database's real path and the session, with their cause: one asked again while the database still cannot be written answers so again, and the next open that can write finishes it. */
  readonly #unfinished = new Map<string, Map<string, string>>();

  /** How a seat is opened: `Seat.open`, but for a test that must see what pi durable reports. */
  readonly #open: (options: SeatOptions) => Promise<Seat>;
  /** Where what is at work or waits on each database is kept, for a read of what waits with the database closed; none: nowhere. */
  readonly records: RunRecords | undefined;

  /** The harness is closing: a seat is closed at its last hold's release, never kept idle. */
  #closing = false;
  /** The harness's close has begun (`begin`): no seat is held for new work. */
  #begun = false;
  /** The harness has closed: no database is opened again. */
  #ended = false;
  /** What a hold is refused with once the harness is closing (new work) or closed (anything): the harness's own error for it. */
  readonly #refused: ((owner: SeatOwner) => Promise<Error>) | undefined;
  /** Each database's root session, by its real path: what a close that leaves a step behind names. */
  readonly #owners = new Map<string, SeatOwner>();
  /** The databases a close closed under a step, said once each. */
  readonly #leftUnder = new Set<string>();
  /** Who waits for a hold to be let go while the harness closes. */
  readonly #released = new Set<() => void>();

  #wake(): void {
    for (const resolve of this.#released) resolve();
    this.#released.clear();
  }

  /** The pi-ai models of each user, which his seats' conversations find their models in (`SeatOptions.models`); none: each as its agent's loop holds it. */
  readonly #models: ((user: string) => Models) | undefined;
  /** The host's own telemetry (`Environment.telemetry`), which every seat opens Pi with; none: the harness keeps its own. */
  readonly #telemetry: TelemetryContext | undefined;

  /** The harness's picture processor for each user, which each of his seats fits its calls' pictures with (`SeatOptions.pictures`). */
  readonly #pictures: ((user: string) => ImageProcessor) | undefined;

  /**
   * `port`: the host's place for each chat's database and each root session's of no chat; none, and every seat is in memory.
   * `models`: each user's pi-ai models (the model source's `models`). `refused`: the error a hold is refused with once the harness is closing (one for new work) or has closed (any). `records`: where what is at work
   * or waits on each database is kept. `approvals`: the host's questions' port, told a question taken down. `pictures`: the harness's picture processor for each user, which each of his seats fits its calls' pictures with. `telemetry`: the host's own telemetry (`Environment.telemetry`); none, and the harness keeps its own.
   */
  constructor(port: DurablePort | undefined, log: Log, settings: SeatSettings, open: (options: SeatOptions) => Promise<Seat> = (options) => Seat.open(options), means: { speech?: Pick<SeatOptions, "late" | "reverse" | "peers">; activity?: Activity; models?: (user: string) => Models; records?: RunRecords; approvals?: ApprovalsPort; telemetry?: TelemetryContext; pictures?: (user: string) => ImageProcessor; refused?: (owner: SeatOwner) => Promise<Error>; onAgentConversation?: (info: { run: string; scope: RunScope; agent: AgentRef; conversation: ConversationId }) => void } = {}) {
    this.activity = port?.readOnly ? undefined : means.activity;
    this.#pictures = means.pictures;
    this.#refused = means.refused;
    this.#port = port;
    // Nothing reaches the host's telemetry but through the harness's own context (`telemetry-guard.ts`); one the harness made already is that context.
    this.#telemetry = means.telemetry !== undefined ? guardedLive(means.telemetry, (text, fields) => log.warn(text, fields), () => this.latest.telemetry?.sinkWaitMs) : undefined;
    this.#log = log;
    this.latest = settings;
    this.#open = async options => {
      try {
        if (means.speech) options = { ...options, late: means.speech.late, reverse: means.speech.reverse, peers: means.speech.peers };
        if (!this.#guarded) return await open(options);
        const claims = new Map<number, () => boolean>();
        const recovery = options.recovery;
        const deferred = new Set<number>();
        const seat = await open({ ...options, recovery: {
          check: key => {
            const proof = claims.get(key.conversation);
            if (proof && !proof()) return "unknown";
            const state = recovery?.check(key) ?? "unknown";
            return state === "unknown" && proof && recovery?.claim === "local" && key.kind !== "reporter" ? "owned" : state;
          },
          until: key => recovery?.until?.(key),
          report: (key, result) => {
            if (key.kind === "generation" && (result === "held" || result === "unknown") &&
                options.stopsAtOpen?.has(key.conversation)) deferred.add(key.conversation);
            recovery?.report(key, result);
          },
        } });
        if (deferred.size) this.#deferredStops.set(seat, deferred);
        if (recovery) this.#claims.set(seat, { claims, recovery });
        return seat;
      }
      finally { options.activity?.ready(); }
    };
    this.records = means.records;
    if (this.records && this.activity) this.records.activity = this.activity;
    this.roots = undefined;
    this.named = undefined;
    this.outside = undefined;
    this.settingsOf = undefined;
    this.retryOf = undefined;
    this.ancestors = undefined;
    this.carrying = undefined;
    this.#models = means.models;
    this.#approvals = means.approvals;
    this.onAgentConversation = means.onAgentConversation;
  }
  /** The host's questions' port: what a question taken down is told to. */
  readonly #approvals: ApprovalsPort | undefined;

  /** What a seat of a root session is given for the questions its calls wait on: the session its questions' ids name, and the host's word that one was taken down, whose failure is logged. */
  #questionsOf(owner: SeatOwner): Pick<SeatOptions, "owner" | "settled"> {
    const settled = this.#approvals?.settled.bind(this.#approvals);
    return {
      owner: { ...(owner.chat !== undefined ? { chat: owner.chat } : {}), session: owner.session },
      ...(settled !== undefined
        ? {
            settled: async (scope: RunScope, id: string, how: ApprovalSettled) => {
              await settled(scope, id, how).catch((error: unknown) => this.#log.warn("The host could not be told a question was taken down.", { question: id, error: error instanceof Error ? error.message : String(error) }));
            },
          }
        : {}),
    };
  }

  /** Whether the host keeps its own telemetry, so the harness keeps none. */
  get hostTelemetry(): boolean {
    return this.#telemetry !== undefined;
  }

  /**
   * The telemetry a seat opens Pi with, made once its store is open: the host's; else, where
   * `telemetry.keepDays` keeps any, one in memory for a seat in memory, or chord's recorder of the file
   * beside its database for a seat that writes it; none for one that only reads.
   */
  #telemetryOf(settings: SeatSettings, file: string | undefined, readOnly: boolean): () => Promise<SeatTelemetry | undefined> {
    return async () => {
      if (this.#telemetry !== undefined) return { context: this.#telemetry };
      const kept = settings.telemetry;
      if (kept === undefined || kept.keepDays === 0 || readOnly) return undefined;
      if (file === undefined) {
        const memory = new InMemoryTelemetryContext();
        return { context: guardedLive(memory, (text, fields) => this.#log.warn(text, fields), () => this.latest.telemetry?.sinkWaitMs), store: memory };
      }
      const path = telemetryFile(file);
      const log = this.#log;
      let db: NodeSqliteDatabase | undefined;
      try {
        // Paced as its database is (`durable.*`), and never held alone, so that a host that only looks reads it while it is written.
        db = openSeatDatabase(path, { synchronous: settings.synchronous, shared: true, ...(settings.checkpointPages !== undefined ? { checkpointPages: settings.checkpointPages } : {}), ...(settings.busyTimeout !== undefined ? { busyTimeoutMs: settings.busyTimeout } : {}) });
        const recorder = await createSqliteTelemetry(db, { retentionMs: kept.keepDays * DAY, maxQueuedSpans: kept.queuedSpans });
        const opened = db;
        // Said once, when it fails: nothing more is stored in the file until the harness starts again.
        const sink = new FileSink(recorder, kept.queuedSpans, (error) => log.warn("Telemetry could not be stored in the file beside a database; none is kept there until the harness starts again.", { file: path, error: error instanceof Error ? error.message : String(error) }));
        // A read sees what was recorded: what waits is stored first.
        const read = async <T>(reading: () => Promise<T>): Promise<T> => {
          await sink.flush();
          return reading();
        };
        const store: TelemetryStore = { getTrace: (traceId) => read(() => recorder.getTrace(traceId)), findTraces: (query) => read(() => recorder.findTraces(query)), findMetrics: (query) => read(() => recorder.findMetrics(query)) };
        return {
          context: guardedFile(sink),
          store,
          close: async () => {
            await sink.close();
            // What the queue's bound dropped, and what a failed store lost.
            const dropped = sink.dropped;
            if (dropped.spans > 0 || dropped.measurements > 0) log.info("Telemetry records were dropped before they could be stored.", { file: path, spans: dropped.spans, measurements: dropped.measurements });
            // Left as one file, which a reader that may not write opens (SQLite opens a WAL file read-only only while its `-shm` is there); its next writer takes WAL up again.
            await opened.exec("PRAGMA journal_mode = DELETE").catch(() => undefined);
            await opened.close().catch(() => undefined);
          },
        };
      } catch (error) {
        await db?.close().catch(() => undefined);
        log.warn("The telemetry file beside a database could not be opened; the work goes on, and none of it is kept in telemetry until the harness starts again.", { file: path, error: error instanceof Error ? error.message : String(error) });
        return undefined;
      }
    };
  }

  /** A tool gave data that does not fit its schema to a model's call: the value was dropped, the model's answer stands; said once for the tool. */
  #misfit(tool: string, misfit: DataMisfit): void {
    if (this.#misfits.has(tool)) return;
    this.#misfits.add(tool);
    this.#log.warn("A tool's data did not fit the schema the tool declares for it and was left out; the words of its answer went to the model as they were.", { tool, at: misfit.at, kind: misfit.kind });
  }

  /** A warm read's, a picture's or a classifier's spend that could not be kept with its conversation, in the log. */
  #unkept(conversation: number, of: SpentAside["of"], error: unknown): void {
    const fields = { conversation, error: error instanceof Error ? error.message : String(error) };
    if (of === "warm") this.#log.error("A warm read's spend could not be kept with its conversation; the run's and the day's records still count it.", fields);
    else if (of === "picture") this.#log.error("A picture's spend could not be kept with its conversation; the run's and the day's records still count it.", fields);
    else this.#log.error("A classifier's spend could not be kept with its conversation; the run's and the day's records still count it.", fields);
  }

  /** The user's models, for a seat of his. */
  #modelsOf(user: string): { models?: () => Models } {
    const models = this.#models;
    return models !== undefined ? { models: () => models(user) } : {};
  }

  /** Whether the host keeps each chat's database (its `durable` port): what needs a kept store (a session's lines in its database, standing sessions, talks, a copy, a run gone on with whole) asks this, and each run its own seat's `kept`. */
  get kept(): boolean {
    return this.#port !== undefined;
  }

  /** Whether the host's `durable` port opens databases read-only. */
  get readOnly(): boolean {
    return this.#port?.readOnly === true;
  }

  /**
   * Whether something of the root session works now in this process (a run of it, or a read of it,
   * holds its seat): its folder must be left where it is until it is done. Asks the host nothing.
   */
  live(owner: SeatOwner): boolean {
    return (this.#working.get(sessionKey(owner)) ?? 0) > 0;
  }

  /** Whether the database of the root session's seat (its chat's) is open in this process: something works on it, or it waits out `durable.idleSeconds`. Asks the host nothing. */
  opened(owner: SeatOwner): boolean {
    const file = this.#files.get(seatKey(owner));
    return file !== undefined && (OPEN.has(file) || CLOSING.has(file));
  }

  /** The root sessions of the chat that something works on now in this process, as `live` answers for each. */
  working(user: string, chat: string): string[] {
    const out: string[] = [];
    for (const [key, holds] of this.#working) {
      const [who, of, session] = JSON.parse(key) as [string, string | null, string];
      if (holds > 0 && who === user && of === chat) out.push(session);
    }
    return out;
  }

  /**
   * The seat of the root session's chat (of the root session, where it has no chat), opened where it
   * is not open, held until the answer's `release`: over its database where the host gives a port,
   * else in memory. A hold that fails is known for one (`failedOpen`), with the database's path where
   * it was found.
   */
  async hold(owner: SeatOwner, settings: SeatSettings, holdFor: HoldFor = "step", signal?: AbortSignal,
    existing?: (file: string) => void): Promise<HeldSeat> {
    // Once the harness is closing no seat is held for new work, and once it has closed no database is opened at all.
    if (this.#ended || (this.#begun && holdFor === "work")) throw this.#refused !== undefined ? await this.#refused(owner) : new Error("The harness is closed.");
    const finish = this.activity?.begin(owner.user, "opening");
    if (this.#port === undefined) return this.memory(owner, settings).finally(finish);
    let held: HeldSeat;
    const holding = this.#holding(this.#port, owner, settings, holdFor, existing).then((hold) => {
      const attached = hold.seat.activity;
      if (this.activity && (attached?.ledger !== this.activity || attached.user !== owner.user)) {
        this.activity.uncertain(owner.user);
        hold.release();
        throw new Error("seat-owner");
      }
      return hold;
    }).finally(finish);
    try {
      // A stop ends the wait at once (for another process, or a carry): the open goes on for whoever else waits on it, and what it holds for this one is let go.
      held = signal === undefined ? await holding : await Promise.race([holding, stoppedBy(signal)]);
    } catch (error) {
      if (signal?.aborted === true) void holding.then((one) => one.release(), () => undefined);
      if (typeof error === "object" && error !== null) FAILED_OPENS.set(error, this.#files.get(seatKey(owner)));
      throw error;
    }
    return this.#counted(owner, held);
  }

  #inspect(file: string, owner: SeatOwner) {
    return Seat.open({
      file, chat: owner.chat, user: owner.user, readOnly: true, inspect: true,
      busyTimeoutMs: 0, progressMs: this.latest.progressMs, persistWithinMs: this.latest.persistWithinMs,
      restartLimit: this.latest.restartLimit ?? Infinity, report: () => { throw new Error("unavailable"); },
    });
  }

  // A history producer may write through the normal guarded Seat only
  // after the installed observer has admitted this existing Pi store.
  async historyWriter(owner: SeatOwner, store: string, current: () => boolean, signal?: AbortSignal) {
    const port = this.#port;
    if (!port || port.readOnly || !current()) throw new Error("forbidden");
    const path = realFile(await placeOf(port, owner), false);
    const first = lstatSync(path, { bigint: true });
    const check = (file = path) => {
      signal?.throwIfAborted();
      const now = lstatSync(path, { bigint: true });
      if (file !== path || !now.isFile() || now.nlink !== 1n || !now.size || now.dev !== first.dev || now.ino !== first.ino ||
          now.birthtimeNs !== first.birthtimeNs || this.#closing || !current()) throw new Error("forbidden");
    };
    check();
    const prior = await this.holdHistory(owner, store, current, signal, path);
    if (!prior.seat.readOnly) return { held: prior, check };
    await prior.letGo();
    check();
    // Keep the owner's authority until an in-flight open has settled,
    // including when cancellation races the inspection's close.
    const held = await this.hold(owner, this.latest, "step", undefined, check);
    try {
      check();
      return { held, check };
    } catch (error) {
      await held.letGo();
      throw error;
    }
  }

  /** A bounded Stock read may share its own writer, or inspect an existing
   * database without activating it. Only the observer sampled synchronously
   * by the grant can attest the latter, including while the reader closes. */
  async holdHistory(owner: SeatOwner, store: string, current: () => boolean, signal?: AbortSignal, expectedFile?: string): Promise<HeldSeat> {
    const port = this.#port;
    if (!port || port.readOnly || this.#closing || signal?.aborted || !current()) throw new Error("unavailable");
    const file = realFile(await placeOf(port, owner), false);
    if (expectedFile !== undefined && file !== expectedFile) throw new SeatHeld(file);
    return this.#holdReader(port, owner, file, store, current, signal);
  }

  /** §5.3. Like a copy, inspect only the host's existing file. Opening a
   * writer here would enumerate legacy roots and start restart recovery. */
  async holdStandingRead(owner: SeatOwner & { chat: string }, signal?: AbortSignal) {
    const port = this.#port;
    if (!port || this.#closing || this.#begun) throw new Error("unavailable");
    const file = realFile(await placeOf(port, owner), false);
    signal?.throwIfAborted();
    const stamp = statSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stamp) {
      await this.missingStandingSource?.(owner.user, owner.chat);
      return;
    }
    const current = () => {
      const now = statSync(file, { bigint: true, throwIfNoEntry: false });
      return !this.#begun && now?.dev === stamp.dev && now.ino === stamp.ino && now.birthtimeNs === stamp.birthtimeNs;
    };
    const held = await this.#holdReader(port, owner, file, undefined, current, signal);
    const writer = OPEN.get(file)?.history?.writer?.signal;
    return { held, current, writer, source: [stamp.dev, stamp.ino, stamp.birthtimeNs].map(String) };
  }

  async #holdReader(port: DurablePort, owner: SeatOwner, file: string, store: string | undefined,
    current: () => boolean, signal?: AbortSignal): Promise<HeldSeat> {
    while (CLOSING.has(file)) {
      await closingOf(file);
      signal?.throwIfAborted();
    }
    const identity = seatKey(owner);
    const fileId = statSync(file, { bigint: true });
    const matches = (stamp: { dev: bigint; ino: bigint }) => stamp.dev === fileId.dev && stamp.ino === fileId.ino;
    let observer: object | undefined, mismatch = false, sampled = false;
    const valid = observe(port, { owner, history(id, path, stamp) {
      sampled = true;
      if (id.store !== store) return;
      if (path !== file || !matches(stamp) || observer && observer !== id) mismatch = true;
      observer = id;
    } }, current);
    if (!valid || mismatch || sampled && !observer || this.#closing || signal?.aborted) throw new SeatHeld(file);
    let open = OPEN.get(file);
    if (open) {
      const sameOpening = open.history ? open.history.store === store && open.history.observer === observer && !open.history.writer?.signal.aborted
        : open.ready && (open.writes || store === undefined && port.readOnly);
      if (!sameOpening || open.port !== port || open.identity !== identity || open.activity !== this.activity ||
          open.storageCause || (open.fileId && !matches(open.fileId))) throw new SeatHeld(file);
    } else {
      const reader: Open = {
        port, identity, fileId, history: store === undefined ? { writer: new AbortController() } : { store, observer },
        instance: Symbol(), activity: this.activity,
        ready: false, writes: false, holds: 0, work: 0, timer: undefined, closed: Promise.withResolvers<void>(),
        chat: owner.chat !== undefined, user: owner.user,
        // Publish the observation before touching SQLite, as for a writer.
        seat: Promise.resolve().then(() => {
          if (this.#closing || (store !== undefined && signal?.aborted) || !current() || !matches(statSync(file, { bigint: true }))) throw new SeatHeld(file);
          return this.#pastReaders(file, owner, true, this.latest, () => this.#inspect(file, owner));
        }),
      };
      open = reader;
      OPEN.set(file, reader);
      reader.seat.catch(() => {
        if (OPEN.get(file) === reader) OPEN.delete(file);
        reader.closed.resolve();
        if (this.#mine.get(file) === reader.instance) this.#mine.delete(file);
        if (this.#closing) this.#wake();
      });
    }
    const held = await this.#retain(file, open, this.latest, "step");
    try {
      if (this.#closing || signal?.aborted || !current()) throw new SeatHeld(file);
      if (owner.chat !== undefined) await this.checkStandingCopy?.(held.seat, owner.user, owner.chat);
      if (OPEN.get(file) !== open || held.seat.closing || !matches(statSync(file, { bigint: true })) ||
          this.#closing || signal?.aborted || !current()) throw new SeatHeld(file);
      return held;
    } catch (error) {
      await held.letGo();
      throw error;
    }
  }

  /**
   * Holds `owner`'s seat ONLY if a writable seat is already open in this process (never opens or
   * creates a database, and does not count as active session work in `working()`). Returns
   * `undefined` if no writable seat is currently open for `owner` (or if an in-flight open fails).
   */
  async holdIfOpen(owner: SeatOwner): Promise<HeldSeat | undefined> {
    if (this.#ended) return undefined;
    if (this.#port === undefined) {
      if (!this.#memory.has(seatKey(owner))) return undefined;
      return this.#inMemory(owner, this.latest);
    }
    if (this.#port.readOnly === true) return undefined;
    const file = this.#files.get(seatKey(owner));
    if (file === undefined) return undefined;
    const held = OPEN.get(file);
    if (held === undefined || held.identity !== seatKey(owner) || held.activity !== this.activity || !held.writes || !held.ready) return undefined;
    clearTimeout(held.timer);
    held.timer = undefined;
    held.holds += 1;
    let seat: Seat;
    try {
      seat = await held.seat;
    } catch {
      held.holds -= 1;
      return undefined;
    }
    if (OPEN.get(file) !== held) {
      held.holds -= 1;
      return undefined;
    }
    let released = false;
    const settings = this.latest;
    const release = (): void => {
      if (released) return;
      released = true;
      held.holds -= 1;
      if (this.#closing) this.#wake();
      if (held.holds > 0 || OPEN.get(file) !== held) return;
      if (this.#closing) {
        this.#drop(file, held);
        this.#wake();
        return;
      }
      seat.forget();
      if (settings.idle === undefined) return;
      held.timer = setTimeout(() => {
        if (held.holds > 0 || OPEN.get(file) !== held) return;
        this.#drop(file, held);
      }, settings.idle);
      held.timer.unref?.();
    };
    return {
      seat,
      release,
      letGo: async () => {
        release();
        if (this.#closing) await held.closed.promise;
      },
      close: async () => {
        this.#drop(file, held);
        await CLOSING.get(file);
      },
    };
  }

  /**
   * Tells `watcher` how far the carry of the chat's earlier databases is at each root, while one is
   * under way, from now (where one is under way, where it stands now) until the answer is called:
   * what a turn, a job or a talk that waits on the chat's database says it waits on.
   */
  watch(user: string, chat: string, watcher: (progress: CarryProgress) => void): () => void {
    const carrying = this.#carryingOf(user, chat);
    if (carrying.progress !== undefined) watcher(carrying.progress);
    carrying.watchers.add(watcher);
    return () => {
      carrying.watchers.delete(watcher);
      if (carrying.watchers.size === 0 && carrying.progress === undefined) this.#carries.delete(JSON.stringify([user, chat]));
    };
  }

  /**
   * Tells `watcher` when the open of the chat's database waits on a process that reads it alone,
   * and since when (`undefined`: it waits no more), from now until the answer is called: what a
   * turn that waits on the chat's database says it waits on.
   */
  watchHeld(user: string, chat: string, watcher: (since: number | undefined) => void): () => void {
    const key = JSON.stringify([user, chat]);
    let waiting = this.#heldWaits.get(key);
    if (waiting === undefined) this.#heldWaits.set(key, (waiting = { watchers: new Set() }));
    if (waiting.since !== undefined) watcher(waiting.since);
    waiting.watchers.add(watcher);
    const one = waiting;
    return () => {
      one.watchers.delete(watcher);
      if (one.watchers.size === 0 && one.since === undefined && this.#heldWaits.get(key) === one) this.#heldWaits.delete(key);
    };
  }

  #heldWait(owner: SeatOwner, since: number | undefined): void {
    if (owner.chat === undefined) return;
    const key = JSON.stringify([owner.user, owner.chat]);
    let waiting = this.#heldWaits.get(key);
    if (waiting === undefined) {
      if (since === undefined) return;
      this.#heldWaits.set(key, (waiting = { watchers: new Set() }));
    }
    waiting.since = since;
    for (const watcher of waiting.watchers) watcher(since);
    if (since === undefined && waiting.watchers.size === 0) this.#heldWaits.delete(key);
  }

  /**
   * Opens the database with `open`. A writer that finds it held by a process that reads it alone
   * waits for that one to let it go, trying again until `heldWaitMs` has passed, told on the
   * chat's runs as waiting on it, and while it waits leaves a mark beside the database that a
   * reader's open takes for the writer itself: so readers looking back to back never cost the
   * writer its turn. Only then is it refused as held. A reader that finds the database held, or the
   * mark of a writer waiting not older than such a wait, is refused as held at once.
   */
  async #pastReaders<T>(file: string, owner: SeatOwner, readOnly: boolean, settings: SeatSettings, open: () => Promise<T>): Promise<T> {
    const mark = `${file}${WRITER_WAITING}`;
    const wait = settings.heldWaitMs ?? 0;
    if (readOnly) {
      const marked = statSync(mark, { throwIfNoEntry: false });
      if (marked !== undefined && Date.now() - marked.mtimeMs <= wait + HELD_RETRY_MS) throw new SeatHeld(file);
      return await open();
    }
    const since = Date.now();
    // When the wait began, by the host's clock: what the run's view says it waits since.
    const began = this.now();
    let marked = false;
    try {
      for (;;) {
        try {
          const opened = await open();
          // A mark a writer killed while it waited left is gone once a writer has the database.
          if (!marked) rmSync(mark, { force: true });
          return opened;
        } catch (error) {
          if (!(error instanceof SeatHeld) || Date.now() - since >= wait) throw error;
        }
        if (!marked) {
          marked = true;
          this.#heldWait(owner, began);
        }
        // Its time renewed at each try, so a mark a killed process left is past a reader's notice once a wait would be over.
        writeFileSync(mark, "");
        await Bun.sleep(HELD_RETRY_MS);
      }
    } finally {
      if (marked) {
        rmSync(mark, { force: true });
        this.#heldWait(owner, undefined);
      }
    }
  }

  #uncarriedOf(user: string, chat: string): Map<string, SeatUnkept> {
    const key = JSON.stringify([user, chat]);
    let told = this.#uncarried.get(key);
    if (told === undefined) this.#uncarried.set(key, (told = new Map()));
    return told;
  }

  /** Why the root's earlier database is not carried, as the last open of its chat's database in this process found: what a read says where the chat's database could not record it. */
  uncarriedNow(user: string, chat: string, root: string): SeatUnkept | undefined {
    return this.#uncarried.get(JSON.stringify([user, chat]))?.get(root);
  }

  #carryingOf(user: string, chat: string): Carrying {
    const key = JSON.stringify([user, chat]);
    let carrying = this.#carries.get(key);
    if (carrying === undefined) this.#carries.set(key, (carrying = { watchers: new Set() }));
    return carrying;
  }

  /**
   * The seat in memory of the root session's chat (of the root session, where it has no chat), held
   * until the answer's `release`: a turn's or a job's whose database could not be opened, and every
   * seat where the host gives no port. It keeps nothing: it is closed as soon as nothing holds it,
   * and the next hold begins another, empty.
   */
  async memory(owner: SeatOwner, settings: SeatSettings): Promise<HeldSeat> {
    return this.#counted(owner, await this.#inMemory(owner, settings));
  }

  /**
   * Whether anything of the root session's is kept where the host keeps databases: its chat's
   * database, or an earlier build's of any of the chat's roots (a copy of the session's folder under
   * another name holds its lines as well as its own place), which a hold carries. None is made by
   * asking. A host that opens databases to read alone reads none an earlier build kept until a writer
   * carried it.
   */
  async stored(owner: SeatOwner): Promise<boolean> {
    const port = this.#port;
    if (port === undefined) return this.#memory.has(seatKey(owner));
    if (isFile(await placeOf(port, owner))) return true;
    if (owner.chat === undefined || port.readOnly === true) return false;
    const roots = new Set([...(owner.session !== "" ? [owner.session] : []), ...((await this.roots?.(owner.user, owner.chat)) ?? [])]);
    for (const root of roots) if (isFile(await port.earlier({ user: owner.user, chat: owner.chat, session: root }))) return true;
    return false;
  }

  /** The chat's earlier databases' records in its database (`rph.carried`), by root: none where it has none. Holds the chat's seat for the read, which carries what is not carried yet. */
  async carried(user: string, chat: string, settings: SeatSettings): Promise<Map<string, CarriedRecord>> {
    const roots = (await this.roots?.(user, chat)) ?? [];
    const owner = { user, chat, session: roots[0] ?? "" };
    if (this.#port === undefined || roots.length === 0 || !(await this.stored(owner))) return new Map();
    const held = await this.hold(owner, settings);
    try {
      return await carriedRecords(held.seat, roots);
    } finally {
      held.release();
    }
  }

  /** Why a host that reads alone cannot know the state of the chat's sessions: another process holds the chat's database (`seat_held`, its path); none where it can. */
  heldElsewhere(error: unknown): SeatUnkept | undefined {
    return error instanceof SeatHeld && this.#port?.readOnly === true ? { code: "seat_held", path: error.path } : undefined;
  }

  /**
   * The chat's earlier databases and what became of each, as its database records them
   * (`SessionsApi.earlier`); where the host opens databases to read alone, each that is not carried
   * yet too, said so (`seat_carry_pending`).
   */
  async earlier(user: string, chat: string, settings: SeatSettings): Promise<EarlierStore[]> {
    const out: EarlierStore[] = [];
    let records: Map<string, CarriedRecord>;
    try {
      records = await this.carried(user, chat, settings);
    } catch (error) {
      // A host that reads alone, while a writer holds the chat's database: each earlier database stands, its state not known here.
      const held = this.heldElsewhere(error);
      if (held === undefined) throw error;
      for (const session of (await this.roots?.(user, chat)) ?? []) {
        const path = await this.#port!.earlier({ user, chat, session });
        if (isFile(path)) out.push({ session, sessions: [], keys: [], path, bytes: statSync(path).size, state: { uncarried: held } });
      }
      return out;
    }
    for (const [session, record] of records) {
      const state = record.forgotten !== undefined ? { forgotten: record.forgotten } : record.carried !== undefined ? { carried: record.at, ...(record.inPart !== undefined ? { inPart: record.inPart } : {}), ...(record.carried.namedChat !== undefined ? { namedChat: record.carried.namedChat } : {}) } : record.duplicate !== undefined ? { duplicate: { of: record.duplicate, written: writtenAt(record) } } : record.uncarried !== undefined ? { uncarried: record.uncarried } : undefined;
      if (state === undefined) continue;
      out.push({ session, sessions: Object.keys(record.carried?.sessions ?? {}), keys: record.carried?.keys ?? [], path: record.path, bytes: record.bytes, state });
    }
    // Those the chat's database could not record as uncarried, as this process found them.
    for (const [session, unkept] of this.#uncarried.get(JSON.stringify([user, chat])) ?? []) {
      if (records.has(session) || unkept.path === undefined || !isFile(unkept.path)) continue;
      out.push({ session, sessions: [], keys: [], path: unkept.path, bytes: statSync(unkept.path).size, state: { uncarried: unkept } });
    }
    if (this.#port?.readOnly === true) {
      for (const session of (await this.roots?.(user, chat)) ?? []) {
        if (records.get(session)?.carried !== undefined || records.get(session)?.forgotten !== undefined) continue;
        const pending = await this.pendingCarry({ user, chat, session }, settings);
        if (pending === undefined) continue;
        out.push({ session, sessions: [], keys: [], path: pending.path!, bytes: statSync(pending.path!).size, state: { uncarried: pending } });
      }
    }
    return out;
  }

  /**
   * Where the host opens databases to read alone, which carries nothing: an earlier build's database
   * of the root that the chat's database does not hold carried, said so (`seat_carry_pending`, its
   * path); none where the host writes, where there is none, or where it is carried.
   */
  async pendingCarry(owner: SeatOwner, settings: SeatSettings): Promise<SeatUnkept | undefined> {
    const port = this.#port;
    if (port?.readOnly !== true || owner.chat === undefined) return undefined;
    const path = await port.earlier({ user: owner.user, chat: owner.chat, session: owner.session });
    if (!isFile(path)) return undefined;
    if (isFile(await placeOf(port, owner))) {
      let held: HeldSeat;
      try {
        held = await this.hold(owner, settings);
      } catch (error) {
        // A writer holds the chat's database: whether this one is carried is not known here.
        const elsewhere = this.heldElsewhere(error);
        if (elsewhere !== undefined) return elsewhere;
        throw error;
      }
      try {
        const record = (await carriedRecords(held.seat, [owner.session])).get(owner.session);
        if (record?.carried !== undefined || record?.forgotten !== undefined) return undefined;
      } finally {
        held.release();
      }
    }
    return { code: "seat_carry_pending", path };
  }

  /**
   * Forgets a session in its chat's database (`SessionsApi.forget`, `forget.ts`), with every session
   * and job it takes (`takenBy`); `owners`, each session's root and each job's sessions;
   * `uncarried`, an earlier store of it not carried yet; `outsideHolds`, whether the host's store
   * keeps anything for what it takes, which `outside` takes out. The forget's own hold of the chat's
   * seat counts for no session's `live`. None where the chat has no database (none is made), and
   * none a host that reads alone can forget.
   */
  async forget(owner: SeatOwner & { chat: string }, how: { plan: boolean; owners: Owners; uncarried?: SeatUnkept; outsideHolds?: boolean; folders?: string[]; files?: string[]; unattributed?: string[]; treeOf?: (taken: readonly string[], kept: ReadonlySet<string>) => Promise<{ folders: string[]; files: string[]; unattributed: string[] }>; helpers?: TakenOutside["helpers"] }): Promise<ForgetView> {
    const port = this.#port;
    const extra = how.uncarried !== undefined ? { uncarried: how.uncarried } : {};
    const taken = takenBy(owner.session, how.owners);
    // The earlier builds' databases of the sessions it takes, where they stand: they still hold those sessions' records, which the forget does not touch.
    const earlier = new Map<string, string>();
    if (port !== undefined) {
      for (const session of taken.sessions) {
        const path = await port.earlier({ user: owner.user, chat: owner.chat, session });
        if (isFile(path)) earlier.set(session, path);
      }
    }
    if (port === undefined || !isFile(await placeOf(port, owner))) return { session: owner.session, refused: "none", earlier: [...earlier.values()], ...extra };
    if (port.readOnly === true) return { session: owner.session, refused: "unsupported" };
    const real = realFile(await placeOf(port, owner), false);
    let held: HeldSeat;
    try {
      await this.#shut(owner);
      held = await this.#holding(port, owner, this.latest);
    } catch (error) {
      // Another process holds the chat's database past the wait for it: refused, nothing taken.
      if (error instanceof SeatHeld) return { session: owner.session, refused: "held", code: "seat_held", path: error.path };
      // A forget of this session left unwritten with its note kept, its database still not writable (the open that would finish it failed): answered as it was.
      const unfinished = this.#unfinished.get(real)?.get(owner.session);
      if (unfinished !== undefined) return { session: owner.session, refused: "unwritten", cause: this.#storageFailed.get(real) ?? unfinished, kept: true };
      throw error;
    }
    this.#storageFailed.delete(real);
    let kept: { folders: string[]; files: string[] } | undefined;
    try {
      const view = await forgetSession(held.seat, { user: owner.user, chat: owner.chat, session: owner.session, noted: (tree) => void (kept = tree), plan: how.plan, owners: how.owners, taken, working: this.working(owner.user, owner.chat), earlier, ...extra, outsideHolds: how.outsideHolds === true, folders: how.folders ?? [], files: how.files ?? [], unattributed: how.unattributed ?? [], ...(how.treeOf !== undefined ? { treeOf: how.treeOf } : {}), helpers: how.helpers ?? [], bytes: () => sizeWithLog(real), ...this.#hooks(owner.user, owner.chat) });
      // The database took the writes: a forget left unfinished was finished at this open, or by this one.
      if (!how.plan) this.#unfinished.get(real)?.delete(owner.session);
      return view;
    } catch (error) {
      // The database's storage failed under the removal (a disk too full for it, say): pi durable let the seat go, and the next hold opens the database again; a forget whose note was kept is finished then.
      const cause = this.#storageFailed.get(real);
      if (cause === undefined) throw error;
      this.#storageFailed.delete(real);
      // A forget whose note was kept stands (this one's, or one asked before that is not finished yet): what the harness keeps of it outside the database goes now, as its finish would take it, so no read answers it meanwhile.
      const stands = kept !== undefined || this.#unfinished.get(real)?.has(owner.session) === true;
      if (kept !== undefined) await this.#hooks(owner.user, owner.chat).outside?.({ sessions: [...taken.sessions], jobs: [...taken.jobs], folders: kept.folders, files: kept.files, helpers: how.helpers ?? [] });
      if (stands) {
        const of = this.#unfinished.get(real) ?? new Map<string, string>();
        of.set(owner.session, cause);
        this.#unfinished.set(real, of);
      }
      return { session: owner.session, refused: "unwritten", cause, ...(stands ? { kept: true as const } : {}) };
    } finally {
      held.release();
    }
  }

  /** Compacts the chat's database whole (`SessionsApi.compactStore`), unless anything of the chat is at work; none where it has none, or the host reads alone. */
  async compact(user: string, chat: string, owners: Owners): Promise<CompactView> {
    const port = this.#port;
    const owner = { user, chat, session: "" };
    const file = port !== undefined ? await placeOf(port, owner) : undefined;
    if (port === undefined || file === undefined || !isFile(file) || port.readOnly === true) return { refused: "none" };
    await this.#shut(owner);
    const held = await this.#holding(port, owner, this.latest);
    try {
      const real = realFile(file, false);
      return await compactChat(held.seat, { user, chat, working: this.working(user, chat), owners, bytes: () => sizeWithLog(real), ...this.#hooks(user, chat) });
    } finally {
      held.release();
    }
  }

  /** Once the harness has closed no database is opened: what asks is refused as `hold` refuses it. */
  async #shut(owner: SeatOwner): Promise<void> {
    if (this.#ended) throw this.#refused !== undefined ? await this.#refused(owner) : new Error("The harness is closed.");
  }

  /** What finishing a forget of the chat is told (`ForgetHooks`). */
  #hooks(user: string, chat: string): ForgetHooks {
    const outside = this.outside;
    return { now: this.now, log: this.#log, ...(outside !== undefined ? { outside: (taken: TakenOutside) => outside(user, chat, taken) } : {}) };
  }

  /** `held`, counted for its root session's `live` until it is let go. */
  #counted(owner: SeatOwner, held: HeldSeat): HeldSeat {
    const key = sessionKey(owner);
    this.#working.set(key, (this.#working.get(key) ?? 0) + 1);
    const finished = this.#guarded ? this.activity?.begin(owner.user, "uncheckpointed") : undefined;
    let counted = true;
    const uncount = (): void => {
      if (!counted) return;
      counted = false;
      finished?.();
      const holds = (this.#working.get(key) ?? 1) - 1;
      if (holds > 0) this.#working.set(key, holds);
      else this.#working.delete(key);
    };
    return {
      seat: held.seat,
      ...(held.untold !== undefined ? { untold: held.untold } : {}),
      release: () => {
        uncount();
        held.release();
      },
      letGo: async () => {
        uncount();
        await held.letGo();
      },
      close: async () => {
        uncount();
        await held.close();
      },
    };
  }

  async #inMemory(owner: SeatOwner, settings: SeatSettings): Promise<HeldSeat> {
    this.latest = settings;
    const key = seatKey(owner);
    let open = this.#memory.get(key);
    if (open === undefined) {
      const opening: Open = { identity: seatKey(owner), instance: Symbol(), activity: this.activity, seat: Promise.resolve(undefined as never), ready: false, holds: 0, work: 0, timer: undefined, closed: Promise.withResolvers<void>(), chat: owner.chat !== undefined, user: owner.user, writes: false };
      opening.seat = this.#open({
        memory: true,
        user: owner.user,
        ...(owner.chat !== undefined ? { chat: owner.chat } : {}),
        telemetry: this.#telemetryOf(settings, undefined, false),
        ...this.#questionsOf(owner),
        recovery: this.recovery?.(owner),
        restartLimit: settings.restartLimit ?? Number.POSITIVE_INFINITY,
        contextRetentionMs: settings.contextRetentionMs,
        contextBytes: settings.contextBytes,
        contextReads: settings.contextReads,
        progressMs: settings.progressMs,
        persistWithinMs: settings.persistWithinMs,
        ...(this.clock !== undefined ? { clock: this.clock } : {}),
        retry: this.#retryFor(owner.user),
        compaction: this.#compactionFor(owner.user),
        ...this.#modelsOf(owner.user),
        ...(this.#pictures !== undefined ? { pictures: this.#pictures(owner.user) } : {}),
        ...(this.onAgentConversation !== undefined ? { onAgentConversation: (info) => this.onAgentConversation?.(info) } : {}),
        unkept: (conversation, of, error) => this.#unkept(conversation, of, error),
        misfit: (tool, misfit) => this.#misfit(tool, misfit),
        report: (report) => {
          const error = report.error instanceof Error ? report.error.message : String(report.error);
          if (owner.chat !== undefined) this.#log.warn("pi durable reported a failure in a chat's seat in memory.", { chat: owner.chat, session: owner.session, kind: report.kind, error });
          else this.#log.warn("pi durable reported a failure in a session's seat in memory.", { session: owner.session, kind: report.kind, error });
        },
        ...(this.activity ? { activity: new SeatActivity(this.activity, owner.user) } : {}),
      });
      open = opening;
      this.#memory.set(key, open);
      void open.seat.then(
        () => {
          opening.ready = true;
          if (this.#port === undefined) this.onSeatOpened?.(owner);
        },
        () => undefined,
      );
      open.seat.catch(() => {
        if (this.#memory.get(key) === opening) this.#memory.delete(key);
      });
    }
    const held = open;
    held.holds += 1;
    let seat: Seat;
    try {
      seat = await held.seat;
    } catch (error) {
      held.holds -= 1;
      throw error;
    }
    let released = false;
    const persistInMemory = this.#port === undefined;
    const drop = async (): Promise<void> => {
      if (this.#memory.get(key) !== held) return;
      this.#memory.delete(key);
      seat.forget();
      await seat.close().catch((error: unknown) => {
        const words = error instanceof Error ? error.message : String(error);
        if (owner.chat !== undefined) this.#log.error("A chat's seat in memory could not be closed.", { chat: owner.chat, session: owner.session, error: words });
        else this.#log.error("A session's seat in memory could not be closed.", { session: owner.session, error: words });
      });
    };
    return {
      seat,
      release: () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        if (held.holds > 0) return;
        // Without a durable port, the harness's in-memory seat holds the chat's Pi record across turns until `Seats.close()`.
        if (persistInMemory && !this.#closing) {
          seat.forget();
          return;
        }
        void drop();
      },
      letGo: async () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        if (held.holds > 0) return;
        if (persistInMemory && !this.#closing) {
          seat.forget();
          return;
        }
        await drop();
      },
      close: async () => {
        released = true;
        await drop();
      },
    };
  }

  async #holding(port: DurablePort, owner: SeatOwner, given: SeatSettings, holdFor: HoldFor = "step",
    existing?: (file: string) => void): Promise<HeldSeat> {
    // The user's own settings, read each time: the first open of a process takes them as every later one does, whoever holds it.
    const settings = (await this.settingsOf?.(owner.user)) ?? given;
    this.latest = settings;
    const readOnly = port.readOnly === true;
    const file = realFile(await placeOf(port, owner), !readOnly && !existing);
    existing?.(file);
    this.#files.set(seatKey(owner), file);

    // Checked again after each wait, and the seat made at once after the last check, so no copy or close begins between.
    while (OPEN.get(file) === undefined && CLOSING.has(file)) await closingOf(file);
    // The runs the owner stopped while a close left them, which the open ends first.
    let stops: ReadonlyMap<number, ReadonlySet<string>> = new Map();
    if (OPEN.get(file) === undefined && !readOnly && this.records !== undefined) {
      stops = await this.records.stopsOf(owner);
      while (OPEN.get(file) === undefined && CLOSING.has(file)) await closingOf(file);
    }
    const tokens = owner.chat !== undefined || owner.session !== "" ? await this.tokensOf?.(owner.user) : undefined;
    while (!OPEN.has(file) && CLOSING.has(file)) await closingOf(file);
    let open = OPEN.get(file);
    // An idle Board read may be the first opener. A writer arriving during
    // that inspection must not wait on host lookups. End those waits before
    // waiting for the inspection to release SQLite, as for a cold copy.
    while (open?.history?.writer && open.port === port && open.identity === seatKey(owner)) {
      open.history.writer.abort();
      await open.closed.promise;
      open = OPEN.get(file);
    }
    existing?.(file);
    if (open && (open.history || open.identity !== seatKey(owner) || open.activity !== this.activity || readOnly === open.writes ||
        existing && (!open.ready || open.port !== port || open.storageCause))) throw new SeatHeld(file);
    this.#owners.set(file, owner);
    if (open === undefined) {
      const opening: Open = { port, identity: seatKey(owner), instance: Symbol(), activity: this.activity, seat: Promise.resolve(undefined as never), ready: false, holds: 0, work: 0, timer: undefined, closed: Promise.withResolvers<void>(), chat: owner.chat !== undefined, user: owner.user, writes: !readOnly };
      // The history grant samples this open before guarded() binds Pi
      // recovery. Publish its checked physical identity with the opening.
      if (existing) opening.fileId = lstatSync(file, { bigint: true });
      const checkedFile = () => { existing?.(file); return file; };
      const roots = owner.chat !== undefined && !readOnly ? this.roots : undefined;
      const pageBytes = owner.chat !== undefined ? settings.pageBytes : settings.ownPageBytes;
      // A branched chat's database, the first time it is opened, begins as a copy of its nearest ancestor's, where it has no earlier build's of its own to carry.
      const begun = owner.chat !== undefined && !readOnly && !existing && !isFile(file) ? this.#branch(port, file, { ...owner, chat: owner.chat }, settings) : Promise.resolve();
      const opened = begun.then(() => this.#pastReaders(file, owner, readOnly, settings, () => this.#open({
        file: checkedFile(),
        ...(owner.chat !== undefined ? { chat: owner.chat } : {}),
        telemetry: this.#telemetryOf(settings, file, readOnly),
        ...this.#questionsOf(owner),
        recovery: this.#writerObserver ? guarded(port, file, owner, opening, () => this.recovery?.(owner)) : this.recovery?.(owner),
        ...(this.beforeStandingResume && owner.chat !== undefined ? {
          beforeResume: (seat: Seat) => this.beforeStandingResume!(seat, owner, file),
        } : {}),
        restartLimit: settings.restartLimit ?? Number.POSITIVE_INFINITY,
        contextRetentionMs: settings.contextRetentionMs,
        contextBytes: settings.contextBytes,
        contextReads: settings.contextReads,
        progressMs: settings.progressMs,
        persistWithinMs: settings.persistWithinMs,
        ...(this.clock !== undefined ? { clock: this.clock } : {}),
        user: owner.user,
        ...(tokens !== undefined ? { tokens } : {}),
        ...(this.dead !== undefined ? { dead: this.dead } : {}),
        talkAborted: this.talkAborted,
        ...(this.onAgentConversation !== undefined ? { onAgentConversation: (info) => this.onAgentConversation?.(info) } : {}),
        retry: this.#retryFor(owner.user),
        compaction: this.#compactionFor(owner.user),
        synchronous: settings.synchronous,
        ...(pageBytes !== undefined ? { pageBytes } : {}),
        ...(settings.busyTimeout !== undefined ? { busyTimeoutMs: settings.busyTimeout } : {}),
        ...(settings.checkpointPages !== undefined ? { checkpointPages: settings.checkpointPages } : {}),
        ...(readOnly ? { readOnly: true } : {}),
        ...this.#modelsOf(owner.user),
        ...(this.#pictures !== undefined ? { pictures: this.#pictures(owner.user) } : {}),
        ...(this.onAgentConversation !== undefined ? { onAgentConversation: (info) => this.onAgentConversation?.(info) } : {}),
        ended: (conversation, kind, earlier) => {
          const fields = { file, conversation, ...(kind !== undefined ? { owner: kind } : {}) };
          if (earlier) this.#log.warn("A run an earlier build left at work was ended as its database was opened; the turn, job, talk or standing session it was part of goes on from its record, where it can still be gone on with.", fields);
          else this.#log.info("A run a restart cut off was ended as its database was opened: it ran beneath a call, or apart from any call, and no such run is taken up again.", fields);
        },
        unkept: (conversation, of, error) => this.#unkept(conversation, of, error),
        misfit: (tool, misfit) => this.#misfit(tool, misfit),
        ...(stops.size > 0 ? { stopsAtOpen: stops } : {}),
        stopped: (conversation, kind) => this.#log.info("A run the owner stopped while the harness was closing was ended as its database was opened.", { file, conversation, ...(kind !== undefined ? { owner: kind } : {}) }),
        cutOff: (conversation, about, times) => this.#log.warn("A run was cut off by a restart as many times in a row as durable.restartLimit allows and was ended as its database was opened; the turn, talk or standing session it was part of goes on from its record.", { file, conversation, what: about.what, run: about.run, times }),
        ...(this.records !== undefined ? { runs: (entries: RunEntry[]) => this.records?.keep(owner, entries) ?? Promise.resolve(true) } : {}),
        report: (report) => {
          const error = report.error instanceof Error ? report.error.message : String(report.error);
          // A model call RPH's stop cut off while the model answered is no failure of the database: the call is ended there, and the work goes on from what it holds.
          if (report.kind === "task_interrupted" && report.reason === "interrupted") {
            if (owner.chat !== undefined) this.#log.info("A model call was cut off by RPH stopping while the model answered; the agent's work goes on from what its chat's database holds.", { file, chat: owner.chat, error });
            else this.#log.info("A model call was cut off by RPH stopping while the model answered; the agent's work goes on from what its session's database holds.", { file, error });
          }
          else this.#log.warn(owner.chat !== undefined ? "pi durable reported a failure in a chat's database." : "pi durable reported a failure in a session's database.", { file, kind: report.kind, error });
          // Its storage failed: pi durable closed it. It is let go now, so the next hold opens the database again; what fails after it is told with this cause.
          if (report.kind === "storage_failed") {
            opening.storageCause ??= causeWords(report.error);
            this.#storageFailed.set(file, opening.storageCause);
            this.#drop(file, opening);
          }
        },
        ...(this.activity ? { activity: new SeatActivity(this.activity, owner.user) } : {}),
      }))).then(async (seat) => {
        if (this.#writerObserver && opening.writes && !opening.fileId)
          opening.fileId = statSync(file, { bigint: true, throwIfNoEntry: false });
        // Before anything runs on it, every earlier root of the chat not carried yet is carried; one that cannot be stays a record of why, and the chat plays on.
        const chat = owner.chat;
        if (chat === undefined || readOnly) return seat;
        // A forget a kill cut, or whose fold could not be made, is finished before anything runs.
        await finishForgets(seat, this.#hooks(owner.user, chat)).catch((error: unknown) => this.#log.warn(FORGET_UNFINISHED, { user: owner.user, chat, cause: error instanceof Error ? error.message : String(error) }));
        if (roots === undefined) return seat;
        try {
          const carrying = this.#carryingOf(owner.user, chat);
          const progress = (step: CarryProgress): void => {
            carrying.progress = step.done < step.of ? step : undefined;
            this.carrying?.({ user: owner.user, chat }, step);
            for (const watcher of carrying.watchers) watcher(step);
          };
          const causeOf = (error: unknown): string => opening.storageCause ?? causeWords(error);
          const all = await roots(owner.user, chat);
          try {
            opening.uncarried = await carryEarlier(seat, { port, user: owner.user, chat, roots: all, named: (await this.named?.(owner.user, chat)) ?? new Map(), folder: dirname(file), log: this.#log, now: this.now, progressMs: settings.progressMs, persistWithinMs: settings.persistWithinMs, commitBytes: settings.carryCommitBytes ?? 1048576, roomBytes: settings.carryRoomBytes ?? 67108864, progress, tried: this.#tried, causeOf });
          } catch (error) {
            // The carry itself broke: each earlier root not carried is told as uncarried, with the cause whole.
            const cause = causeOf(error);
            const records = await carriedRecords(seat, all).catch(() => new Map<string, CarriedRecord>());
            opening.uncarried = [];
            for (const root of all) {
              const path = await port.earlier({ user: owner.user, chat, session: root });
              if (isFile(path) && records.get(root)?.carried === undefined && records.get(root)?.forgotten === undefined) opening.uncarried.push({ session: root, unkept: { code: "seat_uncarried", path, cause } });
            }
            this.#log.warn("The earlier databases of a chat could not be carried into its database; the chat plays on, and the carry is tried again once the earlier database has changed, and once at each start.", { user: owner.user, chat, cause });
          }
          // What this open could not carry, as the session's reads tell it where the chat's database could not record it.
          const told = this.#uncarriedOf(owner.user, chat);
          told.clear();
          for (const one of opening.uncarried ?? []) told.set(one.session, one.unkept);
        } catch (error) {
          this.#log.warn("The earlier databases of a chat could not be carried into its database; the chat plays on, and the carry is tried again once the earlier database has changed, and once at each start.", { user: owner.user, chat, cause: errorWords(error) });
        }
        return seat;
      });
      // Its stops ended, they are let go.
      opening.seat = stops.size > 0 ? opened.then(async seat => {
        if (!this.#deferredStops.has(seat)) await this.records?.clearStops(owner);
        return seat;
      }) : opened;
      open = opening;
      OPEN.set(file, open);
      void open.seat.then(
        seat => {
          opening.ready = true;
          if (!readOnly) {
            opening.compareWork = seat.compareWork.bind(seat);
            this.onSeatOpened?.(owner);
          }
        },
        () => undefined,
      );
      open.seat.catch(() => {
        if (OPEN.get(file) === opening) OPEN.delete(file);
      });
    }
    return this.#retain(file, open, settings, holdFor);
  }

  async #retain(file: string, held: Open, settings: SeatSettings, holdFor: HoldFor): Promise<HeldSeat> {
    this.#mine.set(file, held.instance);
    clearTimeout(held.timer);
    held.timer = undefined;
    held.holds += 1;
    if (holdFor === "work") held.work += 1;
    let seat: Seat;
    try {
      seat = await held.seat;
    } catch (error) {
      held.holds -= 1;
      if (holdFor === "work") held.work -= 1;
      throw error;
    }
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      held.holds -= 1;
      if (holdFor === "work") held.work -= 1;
      // The close waits for every step's hold to be let go.
      if (this.#closing && holdFor === "step") this.#wake();
      if (held.holds > 0 || OPEN.get(file) !== held) return;
      // While the harness closes, a seat nothing holds is closed at once: nothing of it stays open past the close, whenever its last hold began.
      if (this.#closing) {
        this.#drop(file, held);
        this.#wake();
        return;
      }
      // Nothing works on it now: the loops of the work that ended are let go, and the seat is closed once it has stayed idle.
      seat.forget();
      // One opened to be read alone holds the whole database while it is open: it is let go as soon as the read is done, so it keeps a writer waiting no longer than its read.
      if (!held.writes) {
        this.#drop(file, held);
        return;
      }
      if (settings.idle === undefined) return;
      held.timer = setTimeout(() => {
        if (held.holds > 0 || OPEN.get(file) !== held) return;
        this.#drop(file, held);
      }, settings.idle);
      held.timer.unref?.();
    };
    return {
      seat,
      untold: () => {
        const untold = held.uncarried ?? [];
        held.uncarried = undefined;
        return untold;
      },
      release,
      letGo: async () => {
        release();
        // The last history reader keeps the grant through SQLite cleanup.
        if (this.#closing || held.history && !held.holds) await held.closed.promise;
      },
      close: async () => {
        this.#drop(file, held);
        await CLOSING.get(file);
      },
    };
  }

  /**
   * Makes `file`, the chat's database where it has none, a copy of its nearest ancestor chat's,
   * between two of that one's commits, where the chat has no earlier build's databases of its own:
   * written beside it and moved into its place once whole, so a kill in the middle leaves none the
   * next open would take for one.
   */
  async #branch(port: DurablePort, file: string, owner: SeatOwner & { chat: string }, settings: SeatSettings): Promise<void> {
    const { user, chat } = owner;
    await this.missingStandingSource?.(user, chat);
    // What a kill during a copy, or before its move into place, left of it (the copy, whole or not, its journal, and the telemetry copied beside it) is never read: taken out, whether or not a copy is made now.
    const making = `${file}.copying`;
    const unmake = (): void => {
      for (const made of [making, telemetryFile(making)]) for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${made}${suffix}`, { force: true });
    };
    unmake();
    if (this.ancestors === undefined || ((await this.roots?.(user, chat)) ?? []).length > 0) return;
    for (const from of await this.ancestors(owner)) {
      if (this.missingStandingSource && !isFile(await placeOf(port, { user, chat: from, session: "" })))
        await this.missingStandingSource(user, from);
      // An ancestor this build never opened: opened first, which carries its earlier databases, so the branch begins from it as carried.
      if (!isFile(await placeOf(port, { user, chat: from, session: "" })) && ((await this.roots?.(user, from)) ?? []).length > 0) {
        const ancestor = await this.hold({ user, chat: from, session: owner.session }, this.latest);
        ancestor.release();
      }
      if (!isFile(await placeOf(port, { user, chat: from, session: "" }))) continue;
      let copied: StoreCopy | undefined;
      try {
        // Its copy waits on another process that has the source open, as any writer's open does.
        const source = realFile(await placeOf(port, { user, chat: from, session: "" }), false);
        copied = await this.#pastReaders(source, owner, false, settings, () => this.copy({ user, chat: from }, making));
      } finally {
        // A copy that failed, or was not made, leaves nothing; one made is moved into place whole, at once.
        if (copied?.copied !== true) unmake();
      }
      if (!copied.copied) continue;
      // Telemetry is the record of work as it was done, in the chat it was done in: a branch begins its own at its first work, so the source's, which the copy brought beside it, is not kept. The ledger inside the database comes with it.
      for (const suffix of ["", "-journal", "-wal", "-shm"]) rmSync(`${telemetryFile(making)}${suffix}`, { force: true });
      renameSync(making, file);
      this.#log.info("A chat's database was copied from the chat it was branched from.", { user, chat, from });
      return;
    }
  }

  /** Closes the seat of the root session's chat where it is open and nothing holds it (a look that opened it is done): the next hold opens the database again. Resolves once it is closed. */
  async letGo(owner: SeatOwner): Promise<void> {
    const file = this.#files.get(seatKey(owner));
    if (file === undefined) return;
    const open = OPEN.get(file);
    if (open !== undefined && open.holds === 0) this.#drop(file, open);
    await CLOSING.get(file);
  }

  /** Lets a seat go and closes it: the next hold of its file opens the database again, once this close is done. */
  #drop(file: string, open: Open): void {
    if (OPEN.get(file) !== open) return;
    OPEN.delete(file);
    clearTimeout(open.timer);
    const closed: Closing = open.seat
      // Flush pending trace records onto the open seat before any forget finish or close (only on idle close, never when closing under parked work).
      .then(async (seat) => {
        const owner = this.#owners.get(file);
        if (open.writes && open.holds === 0 && owner !== undefined) await this.beforeClose?.(seat, owner).catch(() => undefined);
        const chat = seat.chat;
        if (open.writes && open.holds === 0 && chat !== undefined) await finishForgets(seat, this.#hooks(open.user, chat)).catch((error: unknown) => this.#log.warn(FORGET_UNFINISHED, { user: open.user, chat, cause: error instanceof Error ? error.message : String(error) }));
        await seat.close();
      })
      .catch((error: unknown) => this.#log.error(open.chat ? "A chat's database could not be closed." : "A session's database could not be closed.", { file, error: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        if (CLOSING.get(file) === closed) CLOSING.delete(file);
        if (open.history && this.#mine.get(file) === open.instance) this.#mine.delete(file);
        open.closed.resolve();
      });
    if (open.history) closed.inspection = open;
    CLOSING.set(file, closed);
  }

  /** How many seats over a database this harness has open now. */
  get size(): number {
    let size = 0;
    for (const [file, instance] of this.#mine) if (OPEN.get(file)?.instance === instance) size += 1;
    return size;
  }

  /**
   * The telemetry the harness keeps of a root session (`Harness.telemetry`), which is its chat's where
   * it has one (one file beside the chat's database): its seat's own reader
   * where one is open in this process; else, where the file beside its database is there, a reader
   * that opens it read-only (chord's) for each read and lets it go; none where the host keeps its own,
   * or nothing of the session is kept.
   */
  async telemetry(owner: SeatOwner): Promise<TelemetryStore | undefined> {
    if (this.#telemetry !== undefined) return undefined;
    const memory = this.#memory.get(seatKey(owner));
    if (this.#port === undefined || memory !== undefined) return (await memory?.seat.catch(() => undefined))?.telemetry?.store;
    const file = realFile(await placeOf(this.#port, owner), false);
    const open = OPEN.get(file);
    const seat = open !== undefined ? await open.seat.catch(() => undefined) : undefined;
    if (seat?.telemetry?.store !== undefined) return seat.telemetry.store;
    const path = telemetryFile(file);
    if (!existsSync(path)) return undefined;
    const read = async <T>(reading: (store: TelemetryStore) => Promise<T>): Promise<T> => {
      const store = await openTelemetryStore(path);
      try {
        return await reading(store);
      } finally {
        await store.close();
      }
    };
    return { getTrace: (traceId) => read((store) => store.getTrace(traceId)), findTraces: (query) => read((store) => store.findTraces(query)), findMetrics: (query) => read((store) => store.findMetrics(query)) };
  }

  /** How many seats in memory this harness has open now. */
  get inMemory(): number {
    return this.#memory.size;
  }

  /**
   * A consistent copy of a database, written whole to `to` (`SessionsApi.copyStore`): a chat's, or a
   * root session's of no chat, through its seat where one is open in this process, between two of
   * its commits, else by opening the file for the copy alone; an earlier build's of a root session by
   * its earlier place, opened for the copy alone and never by a seat. None where there is no
   * database, and none is made, and none where the host gives no port. The telemetry kept beside a
   * chat's or a session's goes with it, beside the copy.
   */
  async copy(owner: CopyOwner, to: string): Promise<StoreCopy> {
    if (this.#port === undefined) return { copied: false, reason: "none" };
    const port = this.#port;
    if (this.standingAdmissions && "chat" in owner && !("earlier" in owner))
      return this.standingAdmissions.use(owner.user, owner.chat, [], () => this.#copy(port, owner, to));
    return this.#copy(port, owner, to);
  }

  async #copy(port: DurablePort, owner: CopyOwner, to: string): Promise<StoreCopy> {
    const seated: SeatOwner | undefined = "earlier" in owner ? undefined : "chat" in owner ? { user: owner.user, chat: owner.chat, session: "" } : { user: owner.user, session: owner.session };
    const file = realFile(seated !== undefined ? await placeOf(port, seated) : await port.earlier(owner as { user: string; chat?: string; session: string }), false);
    for (;;) {
      if (seated?.chat !== undefined) this.standingAdmissions?.checkCopy(seated.user, seated.chat);
      const open = OPEN.get(file);
      if (seated && open) {
        // Pin the exact opening before yielding. Re-entering #holding here
        // could open a replacement after an idle close or a changed path.
        if (open.history || open.identity !== seatKey(seated) || open.activity !== this.activity || !!port.readOnly === open.writes ||
            (this.standingAdmissions && open.port !== port)) throw new SeatHeld(file);
        const held = await this.#retain(file, open, this.latest, "step");
        try {
          await useStanding(held.seat, [], async () => {
            if (seated.chat !== undefined) await this.checkStandingCopy?.(held.seat, seated.user, seated.chat);
            if (OPEN.get(file) !== open || held.seat.closing || open.storageCause) throw new SeatHeld(file);
            await held.seat.copyInto(to);
            copyShared(telemetryFile(file), telemetryFile(to));
          });
        } finally {
          held.release();
        }
        return { copied: true, bytes: statSync(to).size };
      }
      const closing = closingOf(file);
      if (closing === undefined) break;
      await closing;
    }
    if (!existsSync(file)) {
      if (seated?.chat !== undefined) await this.missingStandingSource?.(seated.user, seated.chat);
      return { copied: false, reason: "none" };
    }
    // Nothing holds it: opened for the copy alone, a seat asked for meanwhile waiting for it; an earlier build's never opened, its files copied as they stand and the copy alone folded, and it has no telemetry. SQLite's work is the process's own, so the copy is made after this turn of the event loop and everything waits for it, as for any read of the store.
    const fileId = statSync(file, { bigint: true });
    const copying = Promise.resolve().then(async () => {
      if (seated === undefined) {
        copyEarlier(file, to);
        return;
      }
      if (this.standingAdmissions && seated.chat !== undefined) {
        // A frozen backup cannot run activation, carry, or an accepted
        // retirement. Inspect the original cut on the copy's reader only.
        const reader = await this.#inspect(file, seated);
        try {
          await this.checkStandingCopy?.(reader, seated.user, seated.chat);
          await useStanding(reader, [], () => {
            const current = statSync(file, { bigint: true });
            if (current.dev !== fileId.dev || current.ino !== fileId.ino) throw new SeatHeld(file);
            return reader.copyInto(to);
          });
        } finally { await reader.close(); }
      } else copyDatabase(file, to);
      copyShared(telemetryFile(file), telemetryFile(to));
    });
    const done: Closing = copying.then(
      () => undefined,
      () => undefined,
    );
    if (seated) {
      const instance = Symbol();
      this.#mine.set(file, instance);
      done.inspection = { port, identity: seatKey(seated), instance, fileId };
    }
    CLOSING.set(file, done);
    try {
      await copying;
    } finally {
      if (CLOSING.get(file) === done) CLOSING.delete(file);
      if (done.inspection && this.#mine.get(file) === done.inspection.instance) this.#mine.delete(file);
    }
    return { copied: true, bytes: statSync(to).size };
  }

  /** The harness is closing: every seat it opened or held that nothing holds now is closed, and waited for. */
  /** The harness's close begins: from now a seat is closed at its last hold's release, a step's `letGo` answers once its database is closed, and no seat is held for new work. */
  begin(): void {
    this.#closing = true;
    this.#begun = true;
  }

  /** Whether the harness has closed: nothing opens a database now. */
  get ended(): boolean {
    return this.#ended;
  }

  /**
   * Closes every seat over a database this harness opened, and waits until none is open. A seat a
   * step holds (a read, an owner's stop that opens a database to stop a run there) is closed once the
   * step lets it go, as is one a step opens while the close goes on; one only work holds (work the
   * harness's close has already stopped or left where it stands) is closed under it, as a restart
   * leaves it. A step not let go within `durable.closeStepSeconds` has its database closed under it,
   * which the log says once for that database. So nothing of the harness holds a database once this
   * resolves. Asked again, it does the same for what was opened since. `last`: the harness's close is
   * done with it, and no database is opened again.
   */
  async close(last = false): Promise<void> {
    this.#closing = true;
    const memory = [...this.#memory].filter(([, open]) => open.holds === 0);
    for (const [key] of memory) this.#memory.delete(key);
    const memoryClosed = Promise.allSettled(memory.map(([, open]) => open.seat.then((seat) => seat.close())));
    const waitMs = this.latest.closeStepMs ?? 10_000;
    const until = Date.now() + waitMs;
    for (;;) {
      const late = Date.now() >= until;
      for (const [file, instance] of this.#mine) {
        const open = OPEN.get(file);
        if (open?.instance !== instance) continue;
        if (open.holds === open.work) this.#drop(file, open);
        else if (late) {
          // A step past its time: its database is closed under it, and that is said once.
          if (!this.#leftUnder.has(file)) {
            this.#leftUnder.add(file);
            const owner = this.#owners.get(file);
            this.#log.warn("A close stopped waiting for a step on a chat's database and closed the database under it.", { user: owner?.user ?? "", chat: owner?.chat ?? "", seconds: waitMs / 1000 });
          }
          this.#drop(file, open);
        }
      }
      const held = [...this.#mine].some(([file, instance]) => OPEN.get(file)?.instance === instance);
      let timer: Timer | undefined;
      const released = held
        ? new Promise<void>((resolve) => {
            this.#released.add(resolve);
            timer = setTimeout(resolve, Math.max(0, until - Date.now()));
          })
        : undefined;
      await Promise.allSettled([...this.#mine.keys()].map((file) => CLOSING.get(file)));
      if (released === undefined) break;
      await released;
      clearTimeout(timer);
    }
    await memoryClosed;
    // What the seats told of their runs is kept before the close is done.
    await this.records?.settled();
    this.#files.clear();
    if (last) {
      this.#ended = true;
      this.activity?.close();
    }
  }
}

/** Whether a file is at `path`: a folder there is none. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A seat's key among those held: its chat's, or its root session's where it has no chat. */
function seatKey(owner: SeatOwner): string {
  return JSON.stringify(owner.chat !== undefined ? [owner.user, owner.chat] : [owner.user, null, owner.session]);
}

/** A root session's key among those that work (`live`). */
function sessionKey(owner: SeatOwner): string {
  return JSON.stringify([owner.user, owner.chat ?? null, owner.session]);
}

/** A database's size in bytes with its log beside it: what a forget and the press count before and after. */
function sizeWithLog(file: string): number {
  return statSync(file).size + (statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0);
}
