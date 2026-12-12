// The harness's watches on the files guidance is loaded from (series 1.2's 4.103, (c)): one for each
// user over the levels every chat shares (shipped, global) and one for each chat over its own
// (character, chat), each over its levels' guidance folders and their tops, as the host's `layers`
// give them, through the host's `FilesPort.watch` (Pi's watch, in the view's paths).
//
// A watch is a hint, never a fact told to anyone: a reader kept by it (`fresh`) reads again only
// where a watch of its scope's files is not whole, or one of them reported a change since its last
// read; what an agent is told is still found by comparing what is read with what it holds. A watch is
// whole from the moment the host gives it (Pi establishes coverage before it answers) until it reports
// lost events (`overflow`) or stops (`failed`); from then every check reads as before until a watch
// stands again. A watch that can only poll is closed unless `files.watchPolling` is on. One that could
// not be set or stopped is said in the log once for each cause, and set again at the next run of its
// chat; one is closed after `files.watchIdleSeconds` with no check of its chat.
//
// A chat's watch covers too each file pinned for an agent of it that a run has asked for (`pinned`),
// and tells the run which of its files were reported since it last asked, or that any of them may
// have changed where the watch was not whole; a pinned file new to the watch sets it again.
//
// A file written through the files port in this process is known at once (`writes`): as the write
// answers, each watch of its user that stands over it is told as if it had reported it, so a run's
// next request, whoever's, has it without waiting on the host's watch. A change by another program is told when the
// host's watch reports it, after the time it gives itself to settle.
//
// Built on Pi: the watch is Pi's (`FileWatcher`, `FileChange`); the harness keeps only what it reads
// again by them.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { FilesPort, FileWatcher, Log, Refused, RunScope, Scope, UserScope, WatchTarget } from "../contract";
import { registerTreeWatches } from "../files/tree";
import { FILES } from "./settings/files";
import { readSettingsOf } from "./settings";

/** One watch: whether it is whole now, and how many reports it has had. */
interface Watch {
  watcher?: FileWatcher;
  /** Coverage holds: the watcher stands, and has lost nothing since it was given. */
  whole: boolean;
  /** Moves at each report: a reader that read under another count reads again. */
  count: number;
  /** Being set, where it is. */
  opening?: Promise<void>;
  idle?: Timer;
  idleMs?: number;
  /** The causes said in the log, each once. */
  said: Set<string>;
  /** Files pinned for a run, watched besides the guidance; and those the watch stands over now. */
  pins: Set<string>;
  covers: Set<string>;
  /** What the watch stands over now, as it was set. */
  targets: readonly WatchTarget[];
  /** What each run that asked for pinned files has not yet been told, held only while the run holds it. */
  told: Set<WeakRef<Pending>>;
}

/** What a run has not yet been told of its pinned files: the paths reported, or that any of them may have changed. */
interface Pending {
  all: boolean;
  paths: Set<string>;
}

/** What changed of a run's pinned files since it last asked: the view paths reported, or `all`, any of them. */
export interface PinsChanged {
  all: boolean;
  paths: ReadonlySet<string>;
}

const NOT_SET = "The files of guidance could not be watched; they are read again before each of an agent's requests.";
const STOPPED = "The watch on the files of guidance stopped; they are read again before each of an agent's requests.";
const POLLING_OFF = "The files of guidance can only be watched by looking at them again and again, which is switched off; they are read again before each of an agent's requests.";

export class Watches {
  readonly #files: FilesPort;
  readonly #log: Log;
  readonly #watches = new Map<string, Watch>();
  /** Non-guidance file paths read into cached guidance Trees, by user, so writes to them invalidate the watch stamp too. */
  readonly #tracked = new Map<string, Set<string>>();
  #closed = false;

  constructor(files: FilesPort, log: Log) {
    this.#files = files;
    this.#log = log;
  }

  /** Starts and awaits any cold watch setup for `scope` so subsequent reads immediately get a valid watcher stamp. */
  async ensure(scope: Scope | UserScope): Promise<void> {
    if (this.#files.watch === undefined || this.#closed) return;
    const shared = JSON.stringify([scope.user]);
    const own = "chat" in scope && scope.chat !== undefined ? JSON.stringify([scope.user, scope.chat]) : undefined;
    this.#open(shared, { user: scope.user });
    if (own !== undefined && "chat" in scope) this.#open(own, { user: scope.user, chat: scope.chat, session: scope.session });
    const openings = [shared, ...(own !== undefined ? [own] : [])]
      .map((key) => this.#watches.get(key)?.opening)
      .filter((p): p is Promise<void> => p !== undefined);
    if (openings.length > 0) await Promise.all(openings);
  }

  /** Bumps the stamp of any watches covering `scope` (e.g. at a new turn's start or Apply now) so files written externally between turns are read afresh. */
  invalidate(scope: Scope | UserScope): void {
    const shared = JSON.stringify([scope.user]);
    const own = "chat" in scope && scope.chat !== undefined ? JSON.stringify([scope.user, scope.chat]) : undefined;
    for (const key of [shared, ...(own !== undefined ? [own] : [])]) {
      const watch = this.#watches.get(key);
      if (watch !== undefined) watch.count += 1;
    }
  }

  /** Synchronous watcher stamp for `scope` when its watches are whole; undefined when unwatched, still opening, or broken. */
  currentStamp(scope: Scope | UserScope): string | undefined {
    if (this.#files.watch === undefined) return undefined;
    const shared = JSON.stringify([scope.user]);
    const own = "chat" in scope && scope.chat !== undefined ? JSON.stringify([scope.user, scope.chat]) : undefined;
    return this.#stamp(own === undefined ? [shared] : [shared, own]);
  }

  /**
   * A reader of `scope`'s guidance kept by the watches: each call reads again only where a watch of
   * the user's or the chat's files is not whole, or reported a change since the last read; else it
   * gives what the last read gave. Making it sets the scope's watches where they do not stand, and
   * concurrent cold calls coalesce behind `#open` and any in-flight read.
   */
  fresh<T>(scope: Scope | UserScope, read: () => Promise<T>): () => Promise<T> {
    const shared = JSON.stringify([scope.user]);
    const own = "chat" in scope && scope.chat !== undefined ? JSON.stringify([scope.user, scope.chat]) : undefined;
    const keys = own === undefined ? [shared] : [shared, own];
    if (this.#files.watch !== undefined) {
      this.#open(shared, { user: scope.user });
      if (own !== undefined && "chat" in scope) this.#open(own, { user: scope.user, chat: scope.chat, session: scope.session });
    }
    let last: { stamp: string; value: T } | undefined;
    let inflight: { stamp: string | undefined; promise: Promise<T> } | undefined;
    return async () => {
      // Wait for any in-flight cold open so the first call gets a valid stamp instead of doing an uncached full-tree read.
      if (this.#files.watch !== undefined) {
        const openings = keys.map((key) => this.#watches.get(key)?.opening).filter((p): p is Promise<void> => p !== undefined);
        if (openings.length > 0) await Promise.all(openings);
      }
      // The stamp is taken before the read, so that a change made while it reads moves it and the next call reads again.
      const stamp = this.#stamp(keys);
      if (stamp !== undefined && last !== undefined && last.stamp === stamp) return last.value;
      if (stamp !== undefined && inflight !== undefined && inflight.stamp === stamp) return inflight.promise;
      const promise = read().then((value) => {
        if (stamp !== undefined) last = { stamp, value };
        return value;
      });
      const entry = { stamp, promise };
      inflight = entry;
      try {
        return await promise;
      } finally {
        if (inflight === entry) inflight = undefined;
      }
    };
  }

  /**
   * The chat's watch over `paths` too (files pinned for a run), and a reader of what changed of them
   * since it was last asked: the paths reported; or all of them, at its first ask (a change made
   * since they were read before the run's start), and wherever the watch is not whole.
   */
  pinned(scope: Scope, paths: readonly string[]): () => PinsChanged {
    const key = JSON.stringify([scope.user, scope.chat]);
    const watch = this.#watch(key);
    const pending: Pending = { all: true, paths: new Set() };
    watch.told.add(new WeakRef(pending));
    for (const path of paths) watch.pins.add(path);
    const where = { user: scope.user, chat: scope.chat, session: scope.session };
    if (this.#files.watch !== undefined) {
      // A pinned file the watch does not stand over sets it again, once it is set.
      const again = () => {
        if (watch.watcher !== undefined && paths.some((path) => !watch.covers.has(path))) void this.#drop(watch).then(() => this.#open(key, where));
      };
      if (watch.opening !== undefined) void watch.opening.then(again);
      else if (watch.watcher !== undefined) again();
      else this.#open(key, where);
    }
    return () => {
      this.#keep(watch);
      if (!watch.whole) return { all: true, paths: new Set() };
      const changed: PinsChanged = { all: pending.all, paths: pending.paths };
      pending.all = false;
      pending.paths = new Set();
      return changed;
    };
  }

  /** `files`, its writes told as they answer to each watch of the writer's user that stands over the file written. */
  writes(files: FilesPort): FilesPort {
    const proxied = new Proxy(files, {
      get: (target, key) => {
        // The host's own members, on the host's own port, as a port of a class needs them.
        if (key !== "write") {
          const value: unknown = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (...args: Parameters<FilesPort["write"]>) => {
          const written = await target.write(...args);
          if (written.status === "written") this.#wrote(args[0], written.path);
          return written;
        };
      },
    });
    registerTreeWatches(proxied, {
      stamp: (scope) => this.currentStamp(scope),
      track: (scope, path) => {
        let paths = this.#tracked.get(scope.user);
        if (paths === undefined) {
          paths = new Set();
          this.#tracked.set(scope.user, paths);
        }
        if (paths.size < 2048) paths.add(path);
      },
    });
    return proxied;
  }

  /** A file written in this process, at its view `path`, told as a report to each watch of its user that stands over it: a target that is the file, a folder watched whole above it, or the folder it is in. */
  #wrote(scope: RunScope | UserScope, path: string): void {
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
    const over = (target: WatchTarget) => target.path === path || target.path === folder || (target.recursive === true && path.startsWith(target.path));
    const tracked = this.#tracked.get(scope.user)?.has(path) === true;
    for (const [key, watch] of this.#watches) {
      if ((JSON.parse(key) as string[])[0] !== scope.user) continue;
      const matchesTarget = watch.targets.some(over);
      if (!matchesTarget && !tracked) continue;
      watch.count += 1;
      if (!matchesTarget) continue;
      for (const ref of watch.told) {
        const pending = ref.deref();
        if (pending === undefined) watch.told.delete(ref);
        else pending.paths.add(path);
      }
    }
  }

  /** Stops every watch. */
  async close(): Promise<void> {
    this.#closed = true;
    const all = [...this.#watches.values()];
    this.#watches.clear();
    for (const watch of all) clearTimeout(watch.idle);
    await Promise.all(all.map(async (watch) => {
      await watch.opening;
      await watch.watcher?.stop(BACKGROUND_CONTEXT);
    }));
  }

  /** The counts of the watches named, where each is whole; none where one is not. Each stays a while longer for the check. */
  #stamp(keys: readonly string[]): string | undefined {
    const counts: number[] = [];
    for (const key of keys) {
      const watch = this.#watches.get(key);
      if (watch === undefined) return undefined;
      this.#keep(watch);
      if (!watch.whole) return undefined;
      counts.push(watch.count);
    }
    return counts.join(":");
  }

  /** Puts off the close of an idle watch: a check of its chat keeps it. */
  #keep(watch: Watch): void {
    if (watch.idleMs === undefined || watch.watcher === undefined) return;
    clearTimeout(watch.idle);
    watch.idle = setTimeout(() => void this.#drop(watch), watch.idleMs);
    watch.idle.unref?.();
  }

  /** Sets a watch where none stands and none is being set. */
  #open(key: string, scope: Scope | UserScope): void {
    if (this.#closed) return;
    const watch = this.#watch(key);
    if (watch.watcher !== undefined || watch.opening !== undefined) return;
    watch.opening = this.#set(key, scope, watch).finally(() => {
      watch.opening = undefined;
    });
  }

  /** The watch of a key, made where there is none yet. */
  #watch(key: string): Watch {
    let watch = this.#watches.get(key);
    if (watch === undefined) {
      watch = { whole: false, count: 0, said: new Set(), pins: new Set(), covers: new Set(), targets: [], told: new Set() };
      this.#watches.set(key, watch);
    }
    return watch;
  }

  async #set(key: string, scope: Scope | UserScope, watch: Watch): Promise<void> {
    const files = this.#files;
    const user = { user: scope.user };
    const settings = (await readSettingsOf([FILES] as const, { layers: () => files.layers(user) }, files, user, this.#log)).files;
    if (!settings.watch || files.watch === undefined) return;
    const shared = !("chat" in scope);
    const targets: WatchTarget[] = [];
    for (const layer of await files.layers(scope)) {
      if (shared !== (layer.level === "shipped" || layer.level === "global")) continue;
      targets.push({ path: layer.mount });
      for (const folder of Object.values(layer.folders)) if (folder !== undefined) targets.push({ path: `${layer.mount}${folder}/`, recursive: true });
    }
    const covers = new Set(watch.pins);
    for (const path of covers) targets.push({ path });
    let made: FileWatcher | Refused;
    try {
      made = await files.watch.call(files, scope, targets, (change) => {
        watch.count += 1;
        for (const ref of watch.told) {
          const pending = ref.deref();
          if (pending === undefined) watch.told.delete(ref);
          else if (change.kind === "paths") for (const path of change.paths) pending.paths.add(path);
          else pending.all = true;
        }
        if (change.kind === "paths") return;
        // Lost events or a stop: every file may have changed, and is read as before until a watch stands again.
        watch.whole = false;
        if (change.kind === "failed") this.#say(watch, STOPPED, scope, change.error.message);
        void this.#drop(watch).then(() => change.kind === "overflow" && this.#open(key, scope));
      });
    } catch (error) {
      this.#say(watch, NOT_SET, scope, error instanceof Error ? error.message : String(error));
      return;
    }
    if ("status" in made) {
      this.#say(watch, NOT_SET, scope, `${made.reason}: ${made.path}`);
      return;
    }
    if (this.#closed || this.#watches.get(key) !== watch) {
      await made.stop(BACKGROUND_CONTEXT);
      return;
    }
    if (made.mode === "polling" && !settings.watchPolling) {
      this.#say(watch, POLLING_OFF, scope, "polling");
      await made.stop(BACKGROUND_CONTEXT);
      return;
    }
    watch.watcher = made;
    watch.covers = covers;
    watch.targets = targets;
    watch.whole = true;
    if (settings.watchIdle !== undefined) watch.idleMs = settings.watchIdle;
    this.#keep(watch);
  }

  /** Stops a watch and forgets it, so that the next run of its chat sets it again; what it said stays said. */
  async #drop(watch: Watch): Promise<void> {
    clearTimeout(watch.idle);
    watch.whole = false;
    // Until a watch stands again, nothing is known of the pinned files: every run is told they may have changed.
    for (const ref of watch.told) {
      const pending = ref.deref();
      if (pending === undefined) watch.told.delete(ref);
      else pending.all = true;
    }
    const watcher = watch.watcher;
    watch.watcher = undefined;
    await watcher?.stop(BACKGROUND_CONTEXT);
  }

  #say(watch: Watch, words: string, scope: Scope | UserScope, cause: string): void {
    const key = `${words}\n${cause}`;
    if (watch.said.has(key)) return;
    watch.said.add(key);
    this.#log.info(words, { scope: JSON.stringify(scope), cause });
  }
}
