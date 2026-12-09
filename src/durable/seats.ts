// The seats RPH holds open (build 2's design, §3): one for each root session something is working
// on. Where the host gives a `DurablePort`, a seat is over the root session's database the port
// places: a turn, a job or a talk holds it while it works; once nothing holds it, it stays open for
// `durable.idleSeconds`, so the next turn of a scene opens nothing again, and is then closed. Where
// the host gives none, and for a turn or a job whose database could not be opened (`memory`), a
// seat is in memory: pi durable's memory storage, which keeps nothing, so it is closed as soon as
// nothing holds it.
//
// One process opens a database once, whatever harness of the process asks for it and however its
// path is written: seats over a database are kept for the whole process by the file's real path,
// and every holder of the same file shares its seat (a second open of it would be a second writer).
// A seat in memory is this harness's alone. A seat whose storage failed is let go and closed at
// once, so the next hold opens the database again and what was held meanwhile is written then. At a
// harness's close the seats it opened that nothing holds are closed. A host's backup copies a
// database through its seat where one is open, and by opening the file for the copy alone where none
// is, a seat asked for meanwhile waiting for that copy as for a close.
//
// Each seat opens Pi with telemetry: the host's context where it gives one; else, kept for
// `telemetry.keepDays`, chord's recorder of a file beside its database (`<database>.telemetry`), or for
// a seat in memory one in memory that goes with it. A file that cannot be opened or written leaves the
// work going on with none kept there, and is logged; records dropped are logged at the seat's close.
import { createSqliteTelemetry } from "@earendil-works/chord/telemetry-sqlite";
import { openTelemetryStore } from "@earendil-works/chord/telemetry-sqlite/node";
import { InMemoryTelemetryContext, type TelemetryContext, type TelemetryStore } from "@earendil-works/pi-telemetry";
import { FileSink, guardedFile, guardedLive } from "../loop/telemetry-guard";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Models } from "@earendil-works/pi-ai";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { ApprovalSettled, ApprovalsPort, DurablePort, Log, RunScope, StoreCopy } from "../contract";
import type { DataMisfit } from "../loop/check";
import type { RunRecords } from "./runs";
import { type RunEntry, Seat, type SeatOptions, type SeatTelemetry } from "./seat";
import type { SpentAside } from "../loop/types";
import { copyDatabase, copyShared, openBunSqlite } from "./sqlite";

const DAY = 24 * 60 * 60 * 1000;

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
  progressMs: number;
  persistWithinMs: number;
  /** The page size of a database made now; absent: SQLite's own. */
  pageBytes?: number;
  /** Whether a job's run a restart cut off goes on by itself at the next start (`durable.resumeJobs`); else the job is kept as interrupted, and its run ended. */
  resumeJobs: boolean;
  /** SQLite's `synchronous`. */
  synchronous: "normal" | "full";
  /** How long a statement waits on a lock; absent: no limit. */
  busyTimeout?: number;
  /** The WAL's pages before SQLite folds it into the file; absent: only at close. */
  checkpointPages?: number;
  /** Milliseconds the harness's close waits for a step on a database (`durable.closeStepSeconds`) before it closes the database under it; absent: ten seconds. */
  closeStepMs?: number;
  /** Pi's telemetry kept beside each database where the host keeps none (`telemetry.*`): days kept (0: none, and no file), and finished records that may wait to be stored. Absent: none kept. */
  telemetry?: { keepDays: number; queuedSpans: number; sinkWaitMs: number };
}

/** A root session: whose, in which chat, and which. */
export interface SeatOwner {
  user: string;
  chat?: string;
  session: string;
}

/** A seat held: let it go once the work is done. */
export interface HeldSeat {
  seat: Seat;
  release(): void;
  /** Lets it go, as `release`, and settles once nothing of this harness holds its database open where the harness is closing (its last hold's release closes it then); else at once. */
  letGo(): Promise<void>;
  /**
   * RPH stops with work on the seat that the next start takes up (a job's run, `durable.resumeJobs`):
   * the seat is closed now, whatever else holds it, which stops what runs on it where it stands and
   * leaves its tasks live in its database as a close leaves them (a close is not a crash). Resolves
   * once it is closed. A `release` after does nothing more.
   */
  close(): Promise<void>;
}

interface Open {
  seat: Promise<Seat>;
  holds: number;
  /** Of its holds, those of work (`HoldFor` `work`): what the harness's close closes the seat under, once every other hold is let go. */
  work: number;
  timer: Timer | undefined;
  /** Settles once the seat is closed. */
  closed: PromiseWithResolvers<void>;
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
const CLOSING = new Map<string, Promise<void>>();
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
  readonly #port: DurablePort | undefined;
  readonly #log: Log;
  /** The tools whose data did not fit their schema, said once each in this process. */
  readonly #misfits = new Set<string>();
  /** Each root session held at least once, by its owner, and its database's real path: what `live` asks without asking the port, so a look at a session makes nothing. */
  readonly #files = new Map<string, string>();
  /** The real paths of the seats this harness opened or held, which its close closes where nothing holds them. */
  readonly #mine = new Set<string>();
  /** Its seats in memory, by their owners: none is any other harness's. */
  readonly #memory = new Map<string, Open>();
  /** The settings the latest holder read, which what holds a seat with no run of its own (a session's lines, a page) is given. */
  latest: SeatSettings;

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
  /** The settings a root session's database is opened with, as its owner's read now (`durable.*`), while no holder has read them yet; none: the holder's. */
  readonly #settingsOf: ((owner: SeatOwner) => Promise<SeatSettings>) | undefined;
  /** The settings the seats were made with, which a holder with none of its own read gives (`latest` before any run read them). */
  readonly #made: SeatSettings;

  /**
   * `port`: the host's place for each root session's database; none, and every seat is in memory.
   * `models`: each user's pi-ai models (the model source's `models`). `refused`: the error a hold is refused with once the harness is closing (one for new work) or has closed (any). `records`: where what is at work
   * or waits on each database is kept. `approvals`: the host's questions' port, told a question taken down. `pictures`: the harness's picture processor for each user, which each of his seats fits its calls' pictures with. `telemetry`: the host's own telemetry (`Environment.telemetry`); none, and the harness keeps its own. `settings`: the settings a database is opened with where its
   * holder read none (before any run of the process read them, as after a restart), read for its
   * owner at the open, so a run cut off is counted against the limit its owner set
   * (`durable.restartLimit`) whether a turn, a page or a read of what waits opens it first.
   */
  constructor(port: DurablePort | undefined, log: Log, settings: SeatSettings, open: (options: SeatOptions) => Promise<Seat> = (options) => Seat.open(options), means: { models?: (user: string) => Models; records?: RunRecords; settings?: (owner: SeatOwner) => Promise<SeatSettings>; approvals?: ApprovalsPort; telemetry?: TelemetryContext; pictures?: (user: string) => ImageProcessor; refused?: (owner: SeatOwner) => Promise<Error> } = {}) {
    this.#pictures = means.pictures;
    this.#refused = means.refused;
    this.#port = port;
    // Nothing reaches the host's telemetry but through the harness's own context (`telemetry-guard.ts`); one the harness made already is that context.
    this.#telemetry = means.telemetry !== undefined ? guardedLive(means.telemetry, (text, fields) => log.warn(text, fields), () => this.latest.telemetry?.sinkWaitMs) : undefined;
    this.#log = log;
    this.latest = settings;
    this.#made = settings;
    this.#open = open;
    this.records = means.records;
    this.#models = means.models;
    this.#settingsOf = means.settings;
    this.#approvals = means.approvals;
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
      let db: ReturnType<typeof openBunSqlite> | undefined;
      try {
        // Paced as its database is (`durable.*`), and never held alone, so that a host that only looks reads it while it is written.
        db = openBunSqlite(path, { synchronous: settings.synchronous, shared: true, ...(settings.checkpointPages !== undefined ? { checkpointPages: settings.checkpointPages } : {}), ...(settings.busyTimeout !== undefined ? { busyTimeoutMs: settings.busyTimeout } : {}) });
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

  /** Whether the host keeps each root session's database (its `durable` port): what needs a kept store (a session's lines in its database, standing sessions, talks, a copy, a run gone on with whole) asks this, and each run its own seat's `kept`. */
  get kept(): boolean {
    return this.#port !== undefined;
  }

  /**
   * Whether the root session's database is open in this process (something works on it, or it waits
   * out `durable.idleSeconds`): its folder must be left where it is until the seat has closed. Asks
   * the host nothing.
   */
  live(owner: SeatOwner): boolean {
    const file = this.#files.get(ownerKey(owner));
    return file !== undefined && (OPEN.has(file) || CLOSING.has(file));
  }

  /**
   * The root session's seat, opened where it is not open, held until the answer's `release`: over
   * its database where the host gives a port, else in memory. A hold that fails is known for one
   * (`failedOpen`), with the database's path where it was found.
   */
  async hold(owner: SeatOwner, settings: SeatSettings, holdFor: HoldFor = "step"): Promise<HeldSeat> {
    if (this.#port === undefined) return this.memory(owner, settings);
    // Once the harness is closing no seat is held for new work, and once it has closed no database is opened at all.
    if (this.#ended || (this.#begun && holdFor === "work")) throw this.#refused !== undefined ? await this.#refused(owner) : new Error("The harness is closed.");
    try {
      return await this.#holding(this.#port, owner, settings, holdFor);
    } catch (error) {
      if (typeof error === "object" && error !== null) FAILED_OPENS.set(error, this.#files.get(ownerKey(owner)));
      throw error;
    }
  }

  /**
   * The root session's seat in memory, held until the answer's `release`: a turn's or a job's whose
   * database could not be opened, and every seat where the host gives no port. It keeps nothing: it
   * is closed as soon as nothing holds it, and the next hold begins another, empty.
   */
  async memory(owner: SeatOwner, settings: SeatSettings): Promise<HeldSeat> {
    this.latest = settings;
    const key = ownerKey(owner);
    let open = this.#memory.get(key);
    if (open === undefined) {
      const opening: Open = { seat: Promise.resolve(undefined as never), holds: 0, work: 0, timer: undefined, closed: Promise.withResolvers<void>() };
      opening.seat = this.#open({
        memory: true,
        telemetry: this.#telemetryOf(settings, undefined, false),
        ...this.#questionsOf(owner),
        restartLimit: settings.restartLimit ?? Number.POSITIVE_INFINITY,
        progressMs: settings.progressMs,
        persistWithinMs: settings.persistWithinMs,
        ...this.#modelsOf(owner.user),
        ...(this.#pictures !== undefined ? { pictures: this.#pictures(owner.user) } : {}),
        unkept: (conversation, of, error) => this.#unkept(conversation, of, error),
        misfit: (tool, misfit) => this.#misfit(tool, misfit),
        report: (report) => this.#log.warn("pi durable reported a failure in a session's seat in memory.", { session: owner.session, kind: report.kind, error: report.error instanceof Error ? report.error.message : String(report.error) }),
      });
      open = opening;
      this.#memory.set(key, open);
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
    const drop = async (): Promise<void> => {
      if (this.#memory.get(key) !== held) return;
      this.#memory.delete(key);
      seat.forget();
      await seat.close().catch((error: unknown) => this.#log.error("A session's seat in memory could not be closed.", { session: owner.session, error: error instanceof Error ? error.message : String(error) }));
    };
    return {
      seat,
      release: () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        // Nothing works on it now, and nothing of it is kept: it is closed.
        if (held.holds === 0) void drop();
      },
      letGo: async () => {
        if (released) return;
        released = true;
        held.holds -= 1;
        if (held.holds === 0) await drop();
      },
      close: async () => {
        released = true;
        await drop();
      },
    };
  }

  async #holding(port: DurablePort, owner: SeatOwner, settings: SeatSettings, holdFor: HoldFor): Promise<HeldSeat> {
    this.latest = settings;
    const readOnly = port.readOnly === true;
    const file = realFile(await port.file(owner), !readOnly);
    this.#files.set(ownerKey(owner), file);
    this.#owners.set(file, owner);
    this.#mine.add(file);
    // Checked again after each wait, and the seat made at once after the last check, so no copy or close begins between.
    while (OPEN.get(file) === undefined && CLOSING.has(file)) await CLOSING.get(file);
    if (OPEN.get(file) === undefined && this.#settingsOf !== undefined && settings === this.#made) {
      settings = await this.#settingsOf(owner);
      this.latest = settings;
      while (OPEN.get(file) === undefined && CLOSING.has(file)) await CLOSING.get(file);
    }
    // The runs the owner stopped while a close left them, which the open ends first.
    let stops: ReadonlyMap<number, ReadonlySet<string>> = new Map();
    if (OPEN.get(file) === undefined && !readOnly && this.records !== undefined) {
      stops = await this.records.stopsOf(owner);
      while (OPEN.get(file) === undefined && CLOSING.has(file)) await CLOSING.get(file);
    }
    let open = OPEN.get(file);
    if (open === undefined) {
      const opening: Open = { seat: Promise.resolve(undefined as never), holds: 0, work: 0, timer: undefined, closed: Promise.withResolvers<void>() };
      const opened = this.#open({
        file,
        telemetry: this.#telemetryOf(settings, file, readOnly),
        ...this.#questionsOf(owner),
        restartLimit: settings.restartLimit ?? Number.POSITIVE_INFINITY,
        progressMs: settings.progressMs,
        persistWithinMs: settings.persistWithinMs,
        synchronous: settings.synchronous,
        ...(settings.pageBytes !== undefined ? { pageBytes: settings.pageBytes } : {}),
        ...(settings.busyTimeout !== undefined ? { busyTimeoutMs: settings.busyTimeout } : {}),
        ...(settings.checkpointPages !== undefined ? { checkpointPages: settings.checkpointPages } : {}),
        ...(readOnly ? { readOnly: true } : {}),
        ...this.#modelsOf(owner.user),
        ...(this.#pictures !== undefined ? { pictures: this.#pictures(owner.user) } : {}),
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
          if (report.kind === "task_interrupted" && report.reason === "interrupted") this.#log.info("A model call was cut off by RPH stopping while the model answered; the agent's work goes on from what its session's database holds.", { file, error });
          else this.#log.warn("pi durable reported a failure in a session's database.", { file, kind: report.kind, error });
          // Its storage failed: pi durable closed it. It is let go now, so the next hold opens the database again.
          if (report.kind === "storage_failed") this.#drop(file, opening);
        },
      });
      // Its stops ended, they are let go.
      opening.seat = stops.size > 0 ? opened.then(async (seat) => (await this.records?.clearStops(owner), seat)) : opened;
      open = opening;
      OPEN.set(file, open);
      open.seat.catch(() => {
        if (OPEN.get(file) === opening) OPEN.delete(file);
      });
    }
    const held = open;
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
        // While the harness closes, a step answers once its database is closed again, whoever let go of it last.
        if (this.#closing) await held.closed.promise;
      },
      close: async () => {
        this.#drop(file, held);
        await CLOSING.get(file);
      },
    };
  }

  /** Closes the root session's seat where it is open and nothing holds it (a look that opened it is done): the next hold opens the database again. Resolves once it is closed. */
  async letGo(owner: SeatOwner): Promise<void> {
    const file = this.#files.get(ownerKey(owner));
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
    const closed = open.seat
      .then((seat) => seat.close())
      .catch((error: unknown) => this.#log.error("A session's database could not be closed.", { file, error: error instanceof Error ? error.message : String(error) }))
      .finally(() => {
        if (CLOSING.get(file) === closed) CLOSING.delete(file);
        open.closed.resolve();
      });
    CLOSING.set(file, closed);
  }

  /** How many seats over a database this harness has open now. */
  get size(): number {
    let size = 0;
    for (const file of this.#mine) if (OPEN.has(file)) size += 1;
    return size;
  }

  /**
   * The telemetry the harness keeps of a root session (`Harness.telemetry`): its seat's own reader
   * where one is open in this process; else, where the file beside its database is there, a reader
   * that opens it read-only (chord's) for each read and lets it go; none where the host keeps its own,
   * or nothing of the session is kept.
   */
  async telemetry(owner: SeatOwner): Promise<TelemetryStore | undefined> {
    if (this.#telemetry !== undefined) return undefined;
    const memory = this.#memory.get(ownerKey(owner));
    if (this.#port === undefined || memory !== undefined) return (await memory?.seat.catch(() => undefined))?.telemetry?.store;
    const file = realFile(await this.#port.file(owner), false);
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
   * A consistent copy of the root session's database, written whole to `to` (`SessionsApi.copyStore`):
   * through its seat where one is open in this process, between two of its commits; by opening the
   * file for the copy alone where none is; none where the session has no database, and none is made,
   * and none where the host gives no port. The telemetry kept beside it goes with it, beside the copy.
   */
  async copy(owner: SeatOwner, to: string): Promise<StoreCopy> {
    if (this.#port === undefined) return { copied: false, reason: "none" };
    const file = realFile(await this.#port.file(owner), false);
    for (;;) {
      if (OPEN.has(file)) {
        const held = await this.hold(owner, this.latest);
        try {
          await held.seat.copyInto(to);
          copyShared(telemetryFile(file), telemetryFile(to));
        } finally {
          held.release();
        }
        return { copied: true, bytes: statSync(to).size };
      }
      const closing = CLOSING.get(file);
      if (closing === undefined) break;
      await closing;
    }
    if (!existsSync(file)) return { copied: false, reason: "none" };
    // Nothing holds it: opened for the copy alone, a seat asked for meanwhile waiting for it. SQLite's work is the process's own, so the copy is made after this turn of the event loop and everything waits for it, as for any read of the store.
    const copying = Promise.resolve().then(() => {
      copyDatabase(file, to);
      copyShared(telemetryFile(file), telemetryFile(to));
    });
    const done = copying.then(
      () => undefined,
      () => undefined,
    );
    CLOSING.set(file, done);
    try {
      await copying;
    } finally {
      if (CLOSING.get(file) === done) CLOSING.delete(file);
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
      for (const file of this.#mine) {
        const open = OPEN.get(file);
        if (open === undefined) continue;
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
      const held = [...this.#mine].some((file) => OPEN.has(file));
      let timer: Timer | undefined;
      const released = held
        ? new Promise<void>((resolve) => {
            this.#released.add(resolve);
            timer = setTimeout(resolve, Math.max(0, until - Date.now()));
          })
        : undefined;
      await Promise.allSettled([...this.#mine].map((file) => CLOSING.get(file)));
      if (released === undefined) break;
      await released;
      clearTimeout(timer);
    }
    await memoryClosed;
    // What the seats told of their runs is kept before the close is done.
    await this.records?.settled();
    this.#files.clear();
    if (last) this.#ended = true;
  }
}

/** A root session's key among those held. */
function ownerKey(owner: SeatOwner): string {
  return JSON.stringify([owner.user, owner.chat ?? null, owner.session]);
}
