// What each root session's database holds at work or waiting (task 4.89, its design's 10.2, the first
// gap): the seat over it tells, each time that changes, the runs at work or waiting on it, each with
// what it is (a turn's, a job's, a talk's, a piece's) and what it waits on; the harness keeps that
// list in the host's store, beside the session's other records, so a host's read of what waits
// (`LiveApi.waiting`) finds it with the database closed, after a restart too. A run listed at work
// in a database no seat of this process has open was cut off by a restart: it waits to be taken up.
// The list is set right at the database's next open, from what pi durable finds under way.
import type { JsonValue, Log, StorePort, WaitOn, WaitView } from "../contract";
import { chatSegment, idOfSegment, keySegment, NO_CHAT } from "../keys";
import type { RunEntry } from "./seat";
import type { SeatOwner } from "./seats";

/** Where the store keeps each root session's list, by its chat (`_` for none). */
const RUNS = "durable/runs";

function runsKey(owner: SeatOwner): string {
  return `${RUNS}/${chatSegment(owner.chat)}/${keySegment(owner.session)}`;
}

/** The root sessions' lists of what is at work or waits on their databases, in the host's store. */
export class RunRecords {
  readonly #store: StorePort;
  readonly #log: Log;
  /** Each root session's writes, one after another, the latest list written last. */
  readonly #chains = new Map<string, Promise<void>>();

  constructor(store: StorePort, log: Log) {
    this.#store = store;
    this.#log = log;
  }

  /** Keeps the root session's list as it stands now, after any write of it before: none at work or waiting removes it. Settles once it is kept (or could not be, which is logged). */
  keep(owner: SeatOwner, entries: readonly RunEntry[]): Promise<void> {
    const key = runsKey(owner);
    const value = JSON.parse(JSON.stringify(entries)) as JsonValue;
    const before = this.#chains.get(key) ?? Promise.resolve();
    const written = before
      .then(() => (entries.length === 0 ? this.#store.delete({ user: owner.user }, key) : this.#store.set({ user: owner.user }, key, value)))
      .catch((error: unknown) => this.#log.warn("What is at work or waiting in a database could not be written to the host's store; until that database is next opened, a read of what waits may not show it.", { session: owner.session, error: error instanceof Error ? error.message : String(error) }));
    this.#chains.set(key, written);
    void written.finally(() => {
      if (this.#chains.get(key) === written) this.#chains.delete(key);
    });
    return written;
  }

  /** Settles once every list told so far is kept: what a close waits for, so nothing is written after it. */
  async settled(): Promise<void> {
    while (this.#chains.size > 0) await Promise.all(this.#chains.values());
  }

  /**
   * What waits of the user's, of one chat where `chat` is given, as the lists kept say: a run listed
   * at work on a database `open` says no seat of this process has open waits to be taken up; one at
   * work on a database open here works, and is not listed.
   */
  async waiting(user: string, chat: string | undefined, open: (owner: SeatOwner) => boolean): Promise<WaitView[]> {
    await Promise.all(this.#chains.values());
    const prefix = chat === undefined ? `${RUNS}/` : `${RUNS}/${chatSegment(chat)}/`;
    const out: WaitView[] = [];
    // A run is listed once: a job whose agent stands has its own session's stretch as its work.
    const listed = new Set<string>();
    for (const key of await this.#store.list({ user }, prefix)) {
      const [chatPart, sessionPart] = key.slice(`${RUNS}/`.length).split("/");
      if (chatPart === undefined || sessionPart === undefined) continue;
      const owner: SeatOwner = { user, ...(chatPart !== NO_CHAT ? { chat: idOfSegment(chatPart) } : {}), session: idOfSegment(sessionPart) };
      const kept = await this.#store.get({ user }, key);
      if (!Array.isArray(kept)) continue;
      const here = open(owner);
      for (const entry of kept as unknown as RunEntry[]) {
        const wait = waitOf(entry, here);
        if (wait === undefined || listed.has(entry.run)) continue;
        listed.add(entry.run);
        out.push({ run: entry.run, scope: entry.scope, what: entry.what, agent: entry.agent, wait, since: entry.since });
      }
    }
    return out.sort((a, b) => a.since - b.since);
  }
}

/** What a run listed waits on: what its list says, or, for one listed at work on a database no seat of this process has open, to be taken up. */
function waitOf(entry: RunEntry, open: boolean): WaitOn | undefined {
  return entry.wait ?? (open ? undefined : { on: "taken-up" });
}
