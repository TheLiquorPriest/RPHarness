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
// Built on Pi: the watch is Pi's (`FileWatcher`, `FileChange`); the harness keeps only what it reads
// again by them.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { FilesPort, FileWatcher, Log, Refused, Scope, UserScope, WatchTarget } from "../contract";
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
}

const NOT_SET = "The files of guidance could not be watched; they are read again before each of an agent's requests.";
const STOPPED = "The watch on the files of guidance stopped; they are read again before each of an agent's requests.";
const POLLING_OFF = "The files of guidance can only be watched by looking at them again and again, which is switched off; they are read again before each of an agent's requests.";

export class Watches {
  readonly #files: FilesPort;
  readonly #log: Log;
  readonly #watches = new Map<string, Watch>();
  #closed = false;

  constructor(files: FilesPort, log: Log) {
    this.#files = files;
    this.#log = log;
  }

  /**
   * A reader of `scope`'s guidance kept by the watches: each call reads again only where a watch of
   * the user's or the chat's files is not whole, or reported a change since the last read; else it
   * gives what the last read gave. Making it sets the scope's watches where they do not stand.
   */
  fresh<T>(scope: Scope, read: () => Promise<T>): () => Promise<T> {
    const shared = JSON.stringify([scope.user]);
    const own = JSON.stringify([scope.user, scope.chat]);
    const keys = [shared, own];
    if (this.#files.watch !== undefined) {
      this.#open(shared, { user: scope.user });
      this.#open(own, { user: scope.user, chat: scope.chat, session: scope.session });
    }
    let last: { stamp: string; value: T } | undefined;
    return async () => {
      // The stamp is taken before the read, so that a change made while it reads moves it and the next call reads again.
      const stamp = this.#stamp(keys);
      if (stamp !== undefined && last !== undefined && last.stamp === stamp) return last.value;
      const value = await read();
      last = stamp === undefined ? undefined : { stamp, value };
      return value;
    };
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
    const known = this.#watches.get(key);
    if (known !== undefined && (known.watcher !== undefined || known.opening !== undefined)) return;
    const watch: Watch = known ?? { whole: false, count: 0, said: new Set() };
    this.#watches.set(key, watch);
    watch.opening = this.#set(key, scope, watch).finally(() => {
      watch.opening = undefined;
    });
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
    let made: FileWatcher | Refused;
    try {
      made = await files.watch.call(files, scope, targets, (change) => {
        watch.count += 1;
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
    watch.whole = true;
    if (settings.watchIdle !== undefined) watch.idleMs = settings.watchIdle;
    this.#keep(watch);
  }

  /** Stops a watch and forgets it, so that the next run of its chat sets it again; what it said stays said. */
  async #drop(watch: Watch): Promise<void> {
    clearTimeout(watch.idle);
    watch.whole = false;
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
