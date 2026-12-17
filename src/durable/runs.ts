// What each database holds at work or waiting (task 4.89, its design's 10.2, the first gap): the
// seat over it tells, each time that changes, the runs at work or waiting on it, each with what it is
// (a turn's, a job's, a talk's, a piece's) and what it waits on; the harness keeps that list in the
// host's store, so a host's read of what waits (`LiveApi.waiting`) finds it with the database
// closed, after a restart too. A database is a chat's (task 4.112), which every root session of the
// chat is kept in, or a root session's of no chat: its list is the chat's, whichever of its sessions
// opened it. A run listed at work in a database no seat of this process has open was cut off by a
// restart: it waits to be taken up. The list is set right at the database's next open, from what pi
// durable finds under way.
import { existsSync } from "node:fs";
import type { DurablePort, JsonValue, Log, StorePort, WaitOn, WaitView } from "../contract";
import { chatSegment, idOfSegment, keySegment, NO_CHAT } from "../keys";
import type { RunEntry } from "./seat";
import { placeOf, type SeatOwner } from "./seats";

/** Where the store keeps each database's list: a chat's at `<chat>/_`, a root session's of no chat at `_/<session>`. */
const RUNS = "durable/runs";
/** Where the store keeps, for each database, the runs the owner stopped while RPH's close left them, its database shut: the next open ends them. */
const STOPS = "durable/stops";

/** The segment of a database's key past its chat's: `_` for a chat's own, else the root session of no chat. */
function databaseOf(owner: SeatOwner): string {
  return `${chatSegment(owner.chat)}/${owner.chat !== undefined ? NO_CHAT : keySegment(owner.session)}`;
}

function runsKey(owner: SeatOwner): string {
  return `${RUNS}/${databaseOf(owner)}`;
}

/** The stops a store's record holds: each names its conversation and its run. */
function stopsIn(value: JsonValue | undefined): { conversation: number; run: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one) => (typeof one === "object" && one !== null && !Array.isArray(one) && typeof one["conversation"] === "number" && typeof one["run"] === "string" ? [{ conversation: one["conversation"], run: one["run"] }] : []));
}

function stopsKey(owner: SeatOwner): string {
  return `${STOPS}/${databaseOf(owner)}`;
}

/** Whether the owner holds a run listed (his pause of it, or of its session), as the hub holds it now. */
export type HeldBy = (user: string, entry: RunEntry) => Promise<boolean>;

/** The databases' lists of what is at work or waits on them, in the host's store: each owner given is read as its database's (its chat's, or its own of no chat). */
export class RunRecords {
  activity?: import("./activity").Activity;
  // An observer cannot infer interruption from its own lack of a local seat.
  interrupted?: (owner: SeatOwner, run: string) => boolean;
  readonly #store: StorePort;
  readonly #log: Log;
  /** Where each database is, to know a list whose database the host has removed. */
  readonly #port: DurablePort | undefined;
  /** Each database's list's writes, one after another, the latest list written last. */
  readonly #chains = new Map<string, Promise<void>>();
  /** The lists whose last write the store refused: logged once, until one is kept. */
  readonly #failing = new Set<string>();
  #heldBy: HeldBy | undefined;
  /** The harness has closed: an owner's stop that comes after it keeps nothing here. */
  #closed = false;
  /** The runs stopped at the next open, by their ids, by their lists' keys: left out of every list written after, so none says the run waits. */
  readonly #stops = new Map<string, Set<string>>();

  constructor(store: StorePort, log: Log, port?: DurablePort) {
    this.#store = store;
    this.#log = log;
    this.#port = port;
  }

  /** The owner's holds, laid over every list written: a run he holds is listed held by his pause, one he let go is not. */
  holds(heldBy: HeldBy): void {
    this.#heldBy = heldBy;
  }

  /** `work` on the root session's list, after every write of it before. */
  #chained<T>(owner: SeatOwner, key: string, work: () => Promise<T>): Promise<T> {
    if (this.#port?.readOnly) return Promise.reject(new Error("read-only"));
    const finish = this.activity?.begin(owner.user, "pendingWrites");
    key = JSON.stringify([owner.user, key]);
    const done = (this.#chains.get(key) ?? Promise.resolve()).then(work).finally(finish);
    const settled = done.then(
      () => undefined,
      () => undefined,
    );
    this.#chains.set(key, settled);
    void settled.then(() => {
      if (this.#chains.get(key) === settled) this.#chains.delete(key);
    });
    return done;
  }

  /** `entries` with the owner's holds laid over them. */
  async #overlaid(user: string, entries: readonly RunEntry[]): Promise<RunEntry[]> {
    const heldBy = this.#heldBy;
    if (heldBy === undefined) return entries.map((entry) => ({ ...entry }));
    const out: RunEntry[] = [];
    for (const entry of entries) {
      if (await heldBy(user, entry)) out.push({ ...entry, wait: { on: "hold", reason: "paused" } });
      else if (entry.wait?.on === "hold" && entry.wait.reason === "paused") {
        const { wait: _let, ...rest } = entry;
        out.push(rest);
      } else out.push({ ...entry });
    }
    return out;
  }

  /** Writes a list, none at work or waiting removing it: whether the store kept it. A refusal is logged once, until a list is kept again. */
  async #write(owner: SeatOwner, key: string, all: readonly RunEntry[]): Promise<boolean> {
    const stopped = this.#stops.get(JSON.stringify([owner.user, key]));
    const entries = stopped === undefined ? all : all.filter((entry) => !stopped.has(entry.run));
    try {
      const value = JSON.parse(JSON.stringify(await this.#overlaid(owner.user, entries))) as JsonValue;
      if (entries.length === 0) await this.#store.delete({ user: owner.user }, key);
      else await this.#store.set({ user: owner.user }, key, value);
      this.#failing.delete(key);
      return true;
    } catch (error) {
      if (!this.#failing.has(key)) this.#log.warn("What is at work or waiting in a database could not be written to the host's store; until that database is next opened, a read of what waits may not show it.", { session: owner.session, error: error instanceof Error ? error.message : String(error) });
      this.activity?.uncertain(owner.user);
      this.#failing.add(key);
      return false;
    }
  }

  /** The host nominates an interrupted run. Only the original store key,
   * scope and conversation can identify it, and a stop or pause wins. */
  async interruptedTalk(owner: SeatOwner, run: string, agent: string, limit: number) {
    if (!this.#port || this.#port.readOnly || this.#closed || !existsSync(await placeOf(this.#port, owner))) return;
    const key = runsKey(owner);
    await this.#chains.get(JSON.stringify([owner.user, key]));
    const kept = await this.#store.get({ user: owner.user }, key);
    if (!Array.isArray(kept) || kept.length > limit) return;
    const matches = (kept as unknown as RunEntry[]).filter(e => e?.scope?.session === owner.session && e.what === "talk");
    const entry = matches[0];
    if (!entry || matches.length !== 1 || entry.scope.user !== owner.user || entry.scope.chat !== owner.chat ||
        entry.scope.turn !== undefined || entry.run !== run || entry.agent?.definition !== agent ||
        !Number.isSafeInteger(entry.conversation) || (entry.wait && entry.wait.on !== "taken-up") ||
        await this.#heldBy?.(owner.user, entry) || (await this.stopsOf(owner)).has(entry.conversation)) return;
    return entry.conversation;
  }

  /** Keeps the list of the database of `owner`'s seat as it stands now, after any write of it before: none at work or waiting removes it. Answers whether the store kept it; one it refused is logged, and is the seat's to write again. */
  keep(owner: SeatOwner, entries: readonly RunEntry[]): Promise<boolean> {
    const key = runsKey(owner);
    return this.#chained(owner, key, () => this.#write(owner, key, entries));
  }

  /** Lets go of the list of the database of `owner`'s seat, which the host has removed: nothing of it waits. */
  forget(owner: SeatOwner): Promise<boolean> {
    const key = runsKey(owner);
    return this.#chained(owner, key, () => this.#write(owner, key, []));
  }

  /** The owner's holds changed on the database of `owner`'s seat: its list is written again with them laid over it, settled once kept. */
  async holdsChanged(owner: SeatOwner): Promise<void> {
    const key = runsKey(owner);
    await this.#chained(owner, key, async () => {
      const kept = await this.#store.get({ user: owner.user }, key);
      if (Array.isArray(kept) && kept.length > 0) await this.#write(owner, key, kept as unknown as RunEntry[]);
    });
  }

  /**
   * The owner stopped `run`, on `conversation`, while RPH's close was leaving it, its database shut or
   * shutting: kept so that the database's next open ends that run, and no other, before anything can
   * take it up, and listed as waiting no more. Settles once kept; one the store refuses is logged.
   */
  stopAtOpen(owner: SeatOwner, conversation: number, run: string): Promise<boolean> {
    if (this.#closed || this.#port?.readOnly) return Promise.resolve(false);
    const key = runsKey(owner);
    const stopKey = JSON.stringify([owner.user, key]);
    const stopped = this.#stops.get(stopKey) ?? new Set<string>();
    stopped.add(run);
    this.#stops.set(stopKey, stopped);
    return this.#chained(owner, key, async () => {
      try {
        const kept = stopsIn(await this.#store.get({ user: owner.user }, stopsKey(owner)));
        if (!kept.some((one) => one.run === run)) await this.#store.set({ user: owner.user }, stopsKey(owner), [...kept, { conversation, run }]);
      } catch (error) {
        stopped.delete(run);
        if (stopped.size === 0 && this.#stops.get(stopKey) === stopped) this.#stops.delete(stopKey);
        this.#log.warn("The owner's stop of a run left at a close could not be written to the host's store; the next start may take that run up.", { session: owner.session, conversation, error: error instanceof Error ? error.message : String(error) });
        return false;
      }
      const listed = await this.#store.get({ user: owner.user }, key).catch(() => undefined);
      if (Array.isArray(listed)) await this.#write(owner, key, listed as unknown as RunEntry[]);
      return true;
    });
  }

  /** The runs the owner stopped while a close left them, of the database of `owner`'s seat, by their conversations: what its open ends first, each only while its conversation's run is that run. */
  async stopsOf(owner: SeatOwner): Promise<ReadonlyMap<number, ReadonlySet<string>>> {
    await this.#chains.get(JSON.stringify([owner.user, runsKey(owner)]));
    const stops = new Map<number, Set<string>>();
    for (const { conversation, run } of stopsIn(await this.#store.get({ user: owner.user }, stopsKey(owner)))) stops.set(conversation, (stops.get(conversation) ?? new Set<string>()).add(run));
    return stops;
  }

  /** The stops of the database of `owner`'s seat were ended at its open: let go. */
  clearStops(owner: SeatOwner): Promise<void> {
    this.#stops.delete(JSON.stringify([owner.user, runsKey(owner)]));
    return this.#chained(owner, runsKey(owner), async () => {
      await this.#store.delete({ user: owner.user }, stopsKey(owner)).catch((error: unknown) => this.#log.warn("The record of the owner's stop of a run could not be cleared from the host's store after the run was ended; it is cleared at a later open.", { session: owner.session, error: error instanceof Error ? error.message : String(error) }));
    });
  }

  /** Settles once every list told so far is kept: what a close waits for, so nothing is written after it. */
  async settled(): Promise<void> {
    while (this.#chains.size > 0) await Promise.all(this.#chains.values());
  }

  /** The harness's close is done, once everything told is kept: an owner's stop after it is kept no more (`stopAtOpen`). */
  async close(): Promise<void> {
    await this.settled();
    this.#closed = true;
  }

  /**
   * What waits of the user's, of one chat where `chat` is given, as the lists kept say: a run listed
   * at work on a database `open` says no seat of this process has open waits to be taken up; one at
   * work on a database open here works, and is not listed. A list whose database the host has removed
   * is let go: nothing of it waits.
   */
  async waiting(user: string, chat: string | undefined, open: (owner: SeatOwner) => boolean): Promise<WaitView[]> {
    const prefix = chat === undefined ? `${RUNS}/` : `${RUNS}/${chatSegment(chat)}/`;
    await Promise.all([...this.#chains].flatMap(([id, settled]) => {
      const [account, key] = JSON.parse(id) as [string, string];
      return account === user && key.startsWith(prefix) ? [settled] : [];
    }));
    const out: WaitView[] = [];
    // A run is listed once: a job whose agent stands has its own session's stretch as its work.
    const listed = new Set<string>();
    for (const key of await this.#store.list({ user }, prefix)) {
      const owner = ownerOf(user, key.slice(`${RUNS}/`.length));
      if (owner === undefined) continue;
      const kept = await this.#store.get({ user }, key);
      if (!Array.isArray(kept)) continue;
      const here = open(owner);
      if (!here && this.#port !== undefined && !existsSync(await placeOf(this.#port, owner))) {
        if (!this.#port.readOnly) await this.forget(owner);
        continue;
      }
      for (const entry of kept as unknown as RunEntry[]) {
        const interrupted = !here && (this.interrupted?.(owner.chat === undefined ? owner : { ...owner, session: entry.scope.session }, entry.run) ?? !this.#port?.readOnly);
        const wait = waitOf(entry, !interrupted);
        if (wait === undefined || listed.has(entry.run)) continue;
        listed.add(entry.run);
        out.push({ run: entry.run, scope: entry.scope, what: entry.what, agent: entry.agent, wait, since: entry.since });
      }
    }
    return out.sort((a, b) => a.since - b.since);
  }
}

/** The database a list's key names, past its prefix: a chat's (`<chat>/_`), or a root session's of no chat (`_/<session>`). */
function ownerOf(user: string, rest: string): SeatOwner | undefined {
  const [chatPart, sessionPart] = rest.split("/");
  if (chatPart === undefined || sessionPart === undefined) return undefined;
  if (chatPart !== NO_CHAT) return sessionPart === NO_CHAT ? { user, chat: idOfSegment(chatPart), session: "" } : undefined;
  return { user, session: idOfSegment(sessionPart) };
}

/** What a run listed waits on: what its list says, or, for one listed at work on a database no seat of this process has open, to be taken up. */
function waitOf(entry: RunEntry, open: boolean): WaitOn | undefined {
  return entry.wait ?? (open ? undefined : { on: "taken-up" });
}
