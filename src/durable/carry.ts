// The carry of an earlier build's databases into a chat's one database (task 4.112). Until this
// build, each root session of a chat (a scene's session, a standing session `st-<key>`, a talk
// thread, a job of the chat) had a database of its own, at the place `DurablePort.earlier` names.
// Each time a chat's database is opened, before anything runs on it, every earlier root of the chat
// is looked at (those the host's port finds where they lie, and those its store names), and one not
// carried yet is carried: what the chat goes on from, and nothing more.
//
// An earlier database is never opened. It is copied byte for byte, with its `-wal` and `-shm` where a
// killed process left them, to a file of the harness's own beside the chat's database (`copyEarlier`),
// which alone is opened: its log folded into it, then pi durable moves it to its schema where it is
// behind; the copy is read, and removed. The earlier files and their folder stay as they were, and
// need not be writable. From the copy:
//
// - each session's lines (`session:<id>`, its `rph.session` pieces) as they stand, into the
//   conversation `carried:session:<id>`, which the session's reader reads before the session's own;
// - a standing session's work (`standing:<key>`, every entry, the places its records name kept by
//   the entries they name) and its records whole (its index, its stretches, its inbox, its windows
//   and their texts);
// - a talk thread's agent's work (`talk:<agent>`, every entry), under `talk:<thread>:<agent>`;
// - each scene session's lead's work as its conversation rebuilds it (one input holding the work, and
//   the messages given to it that no request carried), so a turn kept to be gone on with goes on whole,
//   and each turn's batches and pictures, kept by the root and the turn;
// - a job's run the earlier build left live: a new `rph.job` task holding the batches its task there
//   had kept, and its first agent's work as above, so the job is taken up as one a restart cut off.
//
// A sub-agent's work, a kept agent's, and the conversations of a run apart from any call are not
// carried: nothing goes on from them after a restart.
//
// A root is written in commits of about `durable.carryCommitBytes`, read a page of about as much at a
// time, each commit with a note of what it made (`rph.carrying`); its record (`rph.carried`, by the
// root: the earlier database's path, the size and time of its file and of its `-wal`, the SHA-256 of
// both, the schema it stood at, the sessions whose lines it held with how many pieces, the standing
// keys, and when) comes in the last, and so does anything of it that can run, a job left live: until
// that record stands, nothing of the root runs. A kill before it leaves a half carry, which the next
// open takes out (stopping first anything in it that runs, so the removal is never refused) and
// carries again; what a kill left of a copy is removed at the next open, never read. A root whose
// database could not be read is recorded `uncarried` with its cause, whole (where the chat's own
// database cannot be written, as on a full disk, it is told all the same, and held in this process),
// and tried again once each time the process starts, and whenever its file or its `-wal` changes
// size or time; the chat plays on. A carried root's database that changed after it was carried (an
// earlier build ran on it since) has the lines it gained carried, once. A host that opens databases
// to read alone carries nothing: what is not carried yet is said so where it is read
// (`seat_carry_pending`), never read as empty.
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { defineDocFamily, type Conversation, type ConversationId, type Cursor, type EntryDraft, type EntryRecord, type JsonObject, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { CarryProgress, DurablePort, JsonValue, Log, SeatUnkept } from "../contract";
import { errorWords } from "../model/words";
import { JOBS, jobTask } from "./jobs";
import { schemaVersion } from "./schema";
import { KEYS, Seat } from "./seat";
import { copyEarlier, BunSqliteDatabase } from "./sqlite";
import { INDEX, ITEM, STRETCH, TEXT, WINDOW } from "./standing";
import { PICTURES, TURNS, turnKey } from "./turns";
import { cutPlaces, entriesOf, INPUT, QUEUED, rebuilt, unplaced, VIEW, type Item } from "./view";

/** What the chat's database keeps of each earlier root, by the root: carried, or why not yet. */
export const CARRIED = defineDocFamily<JsonObject, null>({
  kind: "rph.carried",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
});

/** An earlier root's record in the chat's database (`rph.carried`). */
export interface CarriedRecord {
  /** The earlier database, its size and modification time in milliseconds when it was read, and its `-wal`'s where one stood. */
  path: string;
  bytes: number;
  mtime: number;
  wal?: { bytes: number; mtime: number };
  /** When it was carried, or last tried. */
  at: number;
  /** Carried: its SHA-256, the schema it stood at, the sessions whose lines it held with how many pieces, and its standing keys. */
  carried?: { hash: string; version?: number; sessions: Record<string, number>; keys: string[] };
  /** Not carried yet: why, as the code and its data. */
  uncarried?: SeatUnkept;
  /** Carried, then written again by an earlier build and carried in part (`seat_carried_in_part`): the lines it gained were carried, and what else it gained was not. */
  inPart?: SeatUnkept;
  /** The session was forgotten (when, in milliseconds since 1970): its earlier database is never carried again. */
  forgotten?: number;
}

/** An earlier build's database of a root session not carried yet, read by a host that opens databases to read alone, which carries nothing (`seat_carry_pending`). */
export class SeatCarryPending extends Error {
  readonly code = "seat_carry_pending";
  readonly path: string;

  constructor(path: string) {
    super(`The earlier database ${path} is not carried into its chat's database yet; a host that writes must open the chat first.`);
    this.name = "SeatCarryPending";
    this.path = path;
  }
}

/** The conversation a session's carried lines are kept in. */
export function carriedLinesKey(session: string): string {
  return `carried:session:${session}`;
}

/** What a carry is told: where the earlier databases are, the chat, its roots, where to make its copies, and how to open them. */
export interface CarryOptions {
  port: DurablePort;
  user: string;
  chat: string;
  roots: readonly string[];
  /** The chat's database's folder, where each copy is made and removed. */
  folder: string;
  log: Log;
  now: () => number;
  progressMs: number;
  persistWithinMs: number;
  /** About how many bytes of an earlier database's records one commit of its carry writes (`durable.carryCommitBytes`). */
  commitBytes: number;
  /** Told at each root carried, from the carry's start to its end. */
  progress?: (progress: CarryProgress) => void;
  /** The earlier files this process has tried and could not carry: one is tried again here only where it changed since. */
  tried: Set<string>;
  /** The cause of a failure, whole: where the chat's own storage failed, what it failed on. */
  causeOf: (error: unknown) => string;
}

/** The size and time of an earlier database's file and of its `-wal`: what marks it changed. */
interface Mark {
  bytes: number;
  mtime: number;
  wal?: { bytes: number; mtime: number };
}

function markOf(path: string): Mark {
  const { size, mtimeMs } = statSync(path);
  const wal = statSync(`${path}-wal`, { throwIfNoEntry: false });
  return { bytes: size, mtime: mtimeMs, ...(wal !== undefined ? { wal: { bytes: wal.size, mtime: wal.mtimeMs } } : {}) };
}

function sameMark(record: CarriedRecord, mark: Mark): boolean {
  return record.bytes === mark.bytes && record.mtime === mark.mtime && record.wal?.bytes === mark.wal?.bytes && record.wal?.mtime === mark.wal?.mtime;
}


/** A root of the chat whose earlier database this open's carry could not carry, or carried in part. */
export interface Uncarried {
  session: string;
  unkept: SeatUnkept;
}

/** The cause of `seat_carried_in_part`, and its log line. */
const IN_PART = "An earlier database was written again after it was carried into its chat's database; the lines it gained were carried, and what else it gained was not.";

/** Carries every earlier root of the chat not carried yet into the chat's database on `seat`; answers those still not carried, and those carried in part. */
export async function carryEarlier(seat: Seat, options: CarryOptions): Promise<Uncarried[]> {
  const out: Uncarried[] = [];
  // What a carry a kill cut off left of its copies is removed, never read: the chat's database is held alone, so no other carry of it is under way.
  for (const name of readdirSync(options.folder)) if (name.startsWith("rph.carry-")) rmSync(join(options.folder, name), { force: true, recursive: true });
  // The roots to look at: each whose earlier database stands, was not forgotten, and is not carried as it stands now; one that could not be carried, only where it changed or this process has not tried it.
  const roots: { root: string; path: string; mark: Mark; known: CarriedRecord | undefined }[] = [];
  for (const root of options.roots) {
    const path = await options.port.earlier({ user: options.user, chat: options.chat, session: root });
    if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) continue;
    const mark = markOf(path);
    const known = recordOf(await seat.harness.snapshot(CARRIED, root, seat.own));
    // A session forgotten is never carried back.
    if (known?.forgotten !== undefined) continue;
    if (known?.carried !== undefined && sameMark(known, mark)) continue;
    if (known?.uncarried !== undefined && sameMark(known, mark) && options.tried.has(path)) continue;
    roots.push({ root, path, mark, known });
  }
  let done = 0;
  for (const { root, path, mark, known } of roots) {
    options.progress?.({ root, of: roots.length, done, bytes: mark.bytes });
    options.tried.add(path);
    try {
      // What a carry of it a kill cut left is taken out first; the lines it appended to carried lines that stood stay, and are not carried again.
      const appended = await cleaned(seat, root);
      const inPart = await carryRoot(seat, options, root, path, mark, known?.carried, appended);
      if (inPart !== undefined) out.push({ session: root, unkept: inPart });
    } catch (error) {
      const cause = options.causeOf(error);
      const unkept: SeatUnkept = { code: "seat_uncarried", path, cause };
      // A root carried once whose later lines could not be read keeps its record as it stood: what was carried stands.
      if (known?.carried === undefined) {
        // Recorded where the chat's database can be written; told all the same where it cannot.
        await write(seat, root, { path, ...mark, at: options.now(), uncarried: unkept }).catch(() => undefined);
        out.push({ session: root, unkept });
      }
      options.log.warn("An earlier build's database of a session could not be carried into its chat's database; the chat plays on, and the carry is tried again once the earlier database has changed, and once at each start.", { user: options.user, chat: options.chat, session: root, path, cause });
    }
    done += 1;
  }
  const last = roots.at(-1);
  if (last !== undefined) options.progress?.({ root: last.root, of: roots.length, done, bytes: last.mark.bytes });
  return out;
}

/** The chat's earlier roots' records, by the root, read from its database on `seat`. */
export async function carriedRecords(seat: Seat, roots: readonly string[]): Promise<Map<string, CarriedRecord>> {
  const out = new Map<string, CarriedRecord>();
  for (const root of roots) {
    const record = recordOf(await seat.harness.snapshot(CARRIED, root, seat.own));
    if (record !== undefined) out.set(root, record);
  }
  return out;
}

function recordOf(value: Readonly<JsonObject> | undefined): CarriedRecord | undefined {
  if (value === undefined || typeof value["path"] !== "string") return undefined;
  return value as unknown as CarriedRecord;
}

async function write(seat: Seat, root: string, record: CarriedRecord): Promise<void> {
  await seat.harness.commit(async (tx) => put(await tx.doc(CARRIED, root, null), plain(record)), seat.own);
}

function plain<T>(value: T): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

/** A document's draft made `value`: its fields set, and those `value` lacks taken out. */
function put(draft: JsonObject, value: Readonly<JsonObject>): void {
  for (const key of Object.keys(draft)) if (!(key in value)) delete draft[key];
  for (const [key, field] of Object.entries(value)) draft[key] = JSON.parse(JSON.stringify(field)) as JsonValue;
}

/** A kind or a key as a database's `documents` table holds it: a JSON string in pi durable 1.7.0's schema, the text itself in later ones. */
function stored(value: string): string {
  if (!value.startsWith('"')) return value;
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "string" ? parsed : value;
  } catch {
    return value;
  }
}

/** The session-scoped documents of a database, by kind, their keys as stored: read before pi durable opens it. */
function documentKeys(file: string): Map<string, string[]> {
  const db = new Database(file, { readonly: true });
  try {
    const rows = db.query("SELECT kind, key_value FROM documents WHERE scope_kind = 'session' AND retired_at IS NULL ORDER BY id").all() as { kind: string; key_value: string }[];
    const out = new Map<string, string[]>();
    for (const row of rows) {
      const kind = stored(row.kind);
      const key = stored(row.key_value);
      out.set(kind, [...(out.get(kind) ?? []), key]);
    }
    return out;
  } finally {
    db.close();
  }
}

/** The files a copy may leave beside itself: its log, and the copy pi durable keeps before it moves one on. */
function removeCopy(copy: string): void {
  for (const suffix of ["", "-wal", "-shm", ".copying"]) rmSync(`${copy}${suffix}`, { force: true });
  for (let version = 1; version <= 99; version += 1) {
    const kept = copy.replace(/\.sqlite$/, `.schema-${version}.sqlite`);
    for (const suffix of ["", ".copying"]) rmSync(`${kept}${suffix}`, { force: true });
  }
}

/** The places an earlier conversation's records name, kept: each entry's new id by its old one. */
class Places {
  readonly #ids = new Map<number, number>();
  readonly #old: number[] = [];

  set(old: number, made: number): void {
    this.#ids.set(old, made);
    this.#old.push(old);
  }

  get(old: number): number | undefined {
    return this.#ids.get(old);
  }

  /** The new place of the newest entry at or before `old`: what a record that names a place by "after this entry" names now; 0 where none was. */
  atOrBefore(old: number): number {
    let found = 0;
    for (const one of this.#old) if (one <= old) found = this.#ids.get(one)!;
    return found;
  }
}

/** An entry of an earlier conversation as a draft of the new one, its places kept. */
function draftOf(entry: EntryRecord, places: Places): EntryDraft {
  const data = entry.kind === VIEW && isObject(entry.data) && Array.isArray(entry.data["items"]) ? { ...entry.data, items: (entry.data["items"] as Item[]).map((item) => ("e" in item ? { e: places.get(item.e) ?? item.e, i: item.i } : item)) } : entry.data;
  return {
    kind: entry.kind,
    ...(entry.model !== undefined ? { model: entry.model } : {}),
    ...(data !== undefined ? { data: data as JsonValue } : {}),
    ...(entry.head !== undefined ? { head: entry.head === entry.id ? ("self" as const) : ((places.get(entry.head) ?? entry.head) as EntryRecord["id"]) } : {}),
    ...(entry.edits !== undefined ? { edits: entry.edits.map((edit) => ({ ...edit, target: (places.get(edit.target) ?? edit.target) as EntryRecord["id"] })) } : {}),
  };
}

function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What an agent's work is rebuilt from, read from the newest entry back, never the whole of a long
 * conversation: the entries since its agent last began afresh on it (its last record marked `fresh`;
 * all of them where it never did), and those the last record of its work names by place, oldest first.
 */
async function lastWork(seat: Seat, handle: Conversation, context: Context): Promise<EntryRecord[]> {
  const found: EntryRecord[] = [];
  let cursor: Parameters<Conversation["entries"]>[2];
  for (;;) {
    const page = await handle.entries({ order: "descending" }, 200, cursor, context);
    let fresh = false;
    for (const entry of page.items) {
      found.push(entry);
      if (entry.kind === VIEW && isObject(entry.data) && entry.data["fresh"] === true) {
        fresh = true;
        break;
      }
    }
    if (fresh || page.next === undefined) break;
    cursor = page.next;
  }
  const have = new Set(found.map((entry) => entry.id as number));
  const last = found.find((entry) => entry.kind === VIEW);
  const items = last !== undefined && isObject(last.data) && Array.isArray(last.data["items"]) ? (last.data["items"] as Item[]) : [];
  const missing = [...new Set(items.flatMap((item) => ("e" in item && !have.has(item.e) ? [item.e] : [])))];
  if (missing.length > 0) {
    const named = await seat.harness.commit(async (tx) => Promise.all(missing.map((id) => tx.entry(id as EntryRecord["id"]))), context);
    for (const entry of named) if (entry !== undefined) found.push(entry);
  }
  return found.sort((a, b) => a.id - b.id);
}

/** Every entry of `from`, in order, appended to `to` in `tx`: their places kept. */
async function copyEntries(tx: Tx, to: ConversationId, entries: readonly EntryRecord[]): Promise<Places> {
  const places = new Places();
  for (const entry of entries) places.set(entry.id, (await tx.appendEntry(to, draftOf(entry, places))).id);
  return places;
}

/**
 * An agent's work as its conversation rebuilds it, written as one input of its messages, which both
 * its rebuild and pi durable's own context read as that work, with the places of the results pi
 * durable had ended as cut off (`cut`), so that its rebuild answers them in the runner's words as
 * the earlier build would; then what was given to it that no request carried.
 */
async function copyWork(tx: Tx, to: ConversationId, entries: readonly EntryRecord[]): Promise<void> {
  const work = rebuilt(entries);
  const cut = cutPlaces(work);
  if (work.length > 0) await tx.appendEntry(to, { kind: INPUT, model: work as EntryRecord["model"] & object, ...(cut.length > 0 ? { data: { cut } } : {}) });
  const waiting = new Set(unplaced(entries).map(({ id }) => id));
  for (const entry of entries) {
    const id = isObject(entry.data) ? entry.data["id"] : undefined;
    if (entry.kind === QUEUED && typeof id === "string" && waiting.has(id)) await tx.appendEntry(to, draftOf(entry, new Places()));
  }
}

/** One earlier root carried: as the header says; `before`, what an earlier carry of it took, where its database changed since. Answers, where it was carried in part, that. */
async function carryRoot(seat: Seat, options: CarryOptions, root: string, path: string, mark: Mark, before: CarriedRecord["carried"] | undefined, appended: Record<string, number>): Promise<SeatUnkept | undefined> {
  const copy = join(options.folder, `rph.carry-${root.replace(/[^A-Za-z0-9_-]/g, "-")}.sqlite`);
  removeCopy(copy);
  try {
    const hash = copyEarlier(path, copy);
    // The same bytes as were carried: only its mark is new.
    if (before !== undefined && before.hash === hash) {
      const known = recordOf(await seat.harness.snapshot(CARRIED, root, seat.own))!;
      await write(seat, root, { ...known, bytes: mark.bytes, mtime: mark.mtime, ...(mark.wal !== undefined ? { wal: mark.wal } : {}) });
      return undefined;
    }
    const keys = documentKeys(copy);
    const db = new Database(copy, { readonly: true });
    let version: number | undefined;
    try {
      version = await schemaVersion(new BunSqliteDatabase(db));
    } finally {
      db.close();
    }
    const earlier = await Seat.open({ file: copy, ownCopy: true, restartLimit: Number.POSITIVE_INFINITY, progressMs: options.progressMs, persistWithinMs: options.persistWithinMs, takenUp: () => true, report: () => undefined });
    try {
      return await carryFrom(seat, earlier, options, root, keys, { path, ...mark, hash, ...(version !== undefined ? { version } : {}) }, before, appended);
    } finally {
      await earlier.close();
    }
  } finally {
    removeCopy(copy);
  }
}

/**
 * What a carry of a root under way has written so far (`rph.carrying`, by the root), written in each
 * of its commits with what that commit wrote: the conversations it made, the records it wrote, and
 * the pieces of lines it appended to a session's carried lines that stood before it. Ids and keys
 * alone. Retired in the commit that writes the root's record; one that stands at an open is what a
 * kill left half carried: what it made is taken out, and the root carried again.
 */
export const CARRYING = defineDocFamily<JsonObject, null>({
  kind: "rph.carrying",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
});

/** A carry's note (`rph.carrying`). */
interface CarryNote {
  made: number[];
  documents: { kind: string; key: string }[];
  appended: Record<string, number>;
}

function noteOf(value: Readonly<JsonObject> | undefined): CarryNote | undefined {
  if (value === undefined || !Array.isArray(value["made"])) return undefined;
  return value as unknown as CarryNote;
}

/**
 * What a kill left of a carry of `root` half done, taken out (`rph.carrying`): the conversations it
 * made with what they own, the records it wrote, and its note; answers the pieces of lines it had
 * appended to carried lines that stood before it, which stay, by session.
 */
async function cleaned(seat: Seat, root: string): Promise<Record<string, number>> {
  const note = noteOf(await seat.harness.snapshot(CARRYING, root, seat.own));
  if (note === undefined) return {};
  const made: ConversationId[] = [];
  for (const id of note.made) if ((await seat.harness.conversation(id as ConversationId, seat.own)) !== undefined) made.push(id as ConversationId);
  const documents = [...note.documents, { kind: CARRYING.definition.kind, key: root }];
  let taken = await seat.harness.forget(made, { documents }, seat.own);
  if (taken.status === "busy") {
    // Nothing of a half carry may run: what does in what it made, or beneath it, is stopped and waited for, and the removal asked again.
    for (const id of await liveUnder(seat, made)) {
      await seat.harness.abortTask(id, seat.own);
      await seat.harness.waitForTask(id, seat.own).catch(() => undefined);
    }
    taken = await seat.harness.forget(made, { documents }, seat.own);
  }
  if (taken.status !== "forgotten") throw new Error(`What a cut-off carry of ${root} left could not be taken out: ${taken.status}.`);
  return { ...note.appended };
}

/** The tasks not ended in `conversations`, or in any conversation owned beneath one of them. */
async function liveUnder(seat: Seat, conversations: readonly ConversationId[]): Promise<TaskId[]> {
  const under = new Set<ConversationId>(conversations);
  let cursor: Cursor | undefined;
  const owners = new Map<ConversationId, ConversationId>();
  for (;;) {
    const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), seat.own);
    for (const record of page.items) if (record.owner !== undefined) owners.set(record.id, record.owner.conversationId);
    if (page.next === undefined) break;
    cursor = page.next;
  }
  // Ownership points from a newer conversation to an older one: a pass in id order closes it.
  for (const [id, owner] of [...owners].sort((a, b) => a[0] - b[0])) if (under.has(owner)) under.add(id);
  return (await seat.harness.inspect(seat.own)).tasks.filter((task) => task.record.state.status !== "terminal" && under.has(task.record.conversationId)).map((task) => task.record.id as TaskId);
}

/**
 * The writes of a carry, made in commits of about `bound` bytes each (`durable.carryCommitBytes`):
 * each commit writes its note beside what it writes, and the last the root's record, the note
 * retired. What it holds in memory is a commit's writes and ids.
 */
class Commits {
  readonly #seat: Seat;
  readonly #root: string;
  readonly #bound: number;
  #writes: ((tx: Tx, note: CarryNote) => Promise<void>)[] = [];
  #bytes = 0;
  readonly #note: CarryNote;
  /** Commits made, and the bytes of what they carried. */
  made = 0;

  constructor(seat: Seat, root: string, bound: number, appended: Record<string, number>) {
    this.#seat = seat;
    this.#root = root;
    this.#bound = bound;
    this.#note = { made: [], documents: [], appended: { ...appended } };
  }

  /** Adds a write of about `bytes` bytes; commits what is gathered once it reaches the bound. */
  async add(bytes: number, write: (tx: Tx, note: CarryNote) => Promise<void>): Promise<void> {
    this.#writes.push(write);
    this.#bytes += bytes;
    if (this.#bytes >= this.#bound) await this.flush();
  }

  /** Commits what is gathered, with the note; `last`, with the root's record written and the note retired. */
  async flush(last?: (tx: Tx, note: CarryNote) => Promise<void>): Promise<void> {
    if (this.#writes.length === 0 && last === undefined) return;
    const writes = this.#writes;
    this.#writes = [];
    this.#bytes = 0;
    const committed = this.#note;
    const note = await this.#seat.harness.commit(async (tx) => {
      // Built afresh in each try of the commit: only what it commits is noted.
      const now: CarryNote = { made: [...committed.made], documents: [...committed.documents], appended: { ...committed.appended } };
      for (const write of writes) await write(tx, now);
      if (last !== undefined) {
        await last(tx, now);
        await tx.retireDoc(CARRYING, this.#root);
      } else put(await tx.doc(CARRYING, this.#root, null), plain(now));
      return now;
    }, this.#seat.own);
    committed.made = note.made;
    committed.documents = note.documents;
    committed.appended = note.appended;
    this.made += 1;
  }
}

/** A conversation of the chat's database a carry writes to: made under `key` by the commit that first writes to it, or one that stood. */
class Target {
  id: ConversationId | undefined;
  readonly key: string;

  constructor(key: string, id?: ConversationId) {
    this.key = key;
    this.id = id;
  }

  /** Its id in `tx`, made there (and noted) where there is none yet. */
  async in(seat: Seat, tx: Tx, note: CarryNote): Promise<ConversationId> {
    if (this.id === undefined) {
      this.id = await seat.keyIn(tx, this.key);
      note.made.push(this.id as number);
      note.documents.push({ kind: KEYS.definition.kind, key: this.key });
    }
    return this.id;
  }
}

/** The size of a draft as a commit holds it, about. */
function sizeOf(value: unknown): number {
  return JSON.stringify(value ?? null).length;
}

/** Each entry of the conversation `id` of `seat`, oldest first, a page at a time. */
async function* pagesOf(seat: Seat, id: ConversationId, context: Context, bound: number): AsyncGenerator<EntryRecord> {
  const handle = await seat.harness.conversation(id, context);
  if (handle === undefined) return;
  let cursor: Parameters<Conversation["entries"]>[2];
  // A page of about `bound` bytes: as many entries as the last page's held, each at least one, and at most 200.
  let limit = 1;
  for (;;) {
    const page = await handle.entries({ order: "ascending" }, limit, cursor, context);
    const bytes = page.items.reduce((sum, entry) => sum + sizeOf(entry.model) + sizeOf(entry.data), 0);
    limit = page.items.length === 0 ? 1 : Math.max(1, Math.min(200, Math.floor((bound * page.items.length) / Math.max(1, bytes))));
    yield* page.items;
    if (page.next === undefined) return;
    cursor = page.next;
  }
}

/** One earlier root's carry, in commits of a bounded size: as the header says; `before`, what an earlier carry of it took, where its database changed since; `appended`, the pieces of lines a carry a kill cut had appended, by session. */
async function carryFrom(seat: Seat, earlier: Seat, options: CarryOptions, root: string, keys: Map<string, string[]>, file: Mark & { path: string; hash: string; version?: number }, before: CarriedRecord["carried"] | undefined, appended: Record<string, number>): Promise<SeatUnkept | undefined> {
  const from = earlier.own;
  const own = seat.own;
  const conversations = keys.get("rph.key") ?? [];
  const free = async (key: string): Promise<boolean> => (await seat.find(key, own)) === undefined;
  const commits = new Commits(seat, root, options.commitBytes, appended);
  /** What enters only with the root's record: anything of it that can run. */
  const last: ((tx: Tx, note: CarryNote) => Promise<void>)[] = [];

  // Each session's lines: the pieces an earlier carry, or one a kill cut, took are not taken again.
  const sessions: Record<string, number> = { ...(before?.sessions ?? {}) };
  for (const key of conversations) {
    if (!key.startsWith("session:")) continue;
    const session = key.slice("session:".length);
    const id = await earlier.find(key, from);
    if (id === undefined) continue;
    const skip = (before?.sessions[session] ?? 0) + (appended[session] ?? 0);
    const target = new Target(carriedLinesKey(session), await seat.find(carriedLinesKey(session), own));
    const stood = target.id !== undefined;
    let n = 0;
    for await (const piece of pagesOf(earlier, id, from, options.commitBytes)) {
      if (piece.kind !== "rph.session") continue;
      n += 1;
      if (n <= skip) continue;
      const draft = draftOf(piece, new Places());
      await commits.add(sizeOf(draft), async (tx, note) => {
        await tx.appendEntry(await target.in(seat, tx, note), draft);
        if (stood) note.appended[session] = (note.appended[session] ?? 0) + 1;
      });
    }
    sessions[session] = Math.max(n, sessions[session] ?? 0);
  }
  const standingKeys = conversations.filter((key) => key.startsWith("standing:")).map((key) => key.slice("standing:".length));

  if (before === undefined) {
    // Each conversation's work: a standing session's and a talk's whole, entry by entry, its places kept; a lead's as it last began afresh, which is all its rebuild reads.
    const places = new Map<string, Places>();
    for (const key of conversations) {
      const carriedTo = targetOf(key, root, sessions);
      if (carriedTo === undefined || !(await free(carriedTo))) continue;
      const id = await earlier.find(key, from);
      if (id === undefined) continue;
      const target = new Target(carriedTo);
      if (key.startsWith("standing:") || key.startsWith("talk:")) {
        const moved = new Places();
        places.set(key, moved);
        for await (const entry of pagesOf(earlier, id, from, options.commitBytes)) {
          await commits.add(sizeOf(entry.model) + sizeOf(entry.data), async (tx, note) => {
            moved.set(entry.id, (await tx.appendEntry(await target.in(seat, tx, note), draftOf(entry, moved))).id);
          });
        }
        // A conversation with no entry is made all the same: its key names it.
        if (target.id === undefined) await commits.add(0, async (tx, note) => void (await target.in(seat, tx, note)));
      } else {
        const handle = await earlier.harness.conversation(id, from);
        const entries = handle !== undefined ? await lastWork(earlier, handle, from) : [];
        await commits.add(entries.reduce((sum, entry) => sum + sizeOf(entry.model) + sizeOf(entry.data), 0), async (tx, note) => copyWork(tx, await target.in(seat, tx, note), entries));
      }
    }
    // What a stretch's record names by place is read from the places its work was written to: all of it written first.
    await commits.flush();
    // The records beside them, each read as it is written.
    const index = new Map<string, Readonly<JsonObject>>();
    for (const key of standingKeys) {
      const value = await earlier.harness.snapshot(INDEX, key, from);
      if (value !== undefined && places.has(`standing:${key}`)) index.set(key, value as unknown as JsonObject);
    }
    for (const [kind, token] of [["rph.turn", TURNS], ["rph.turn-pictures", PICTURES], ["rph.inbox", ITEM], ["rph.stretch-window", WINDOW], ["rph.window-text", TEXT], ["rph.stretch", STRETCH]] as const) {
      for (const key of keys.get(kind) ?? []) {
        // A turn's records are kept by the root session they are for, which the earlier database was.
        const to = token === TURNS || token === PICTURES ? turnKey(root, key) : key;
        if ((await seat.harness.snapshot(token, to, own)) !== undefined) continue;
        let value = await earlier.harness.snapshot(token, key, from);
        if (value === undefined) continue;
        if (token === STRETCH) {
          // Its start and its last entry, as places in its session's work, kept by the entries they name.
          const at = [...index.entries()].find(([, one]) => Array.isArray(one["stretches"]) && (one["stretches"] as unknown[]).includes(key))?.[0];
          const moved = at !== undefined ? places.get(`standing:${at}`) : undefined;
          if (moved === undefined) continue;
          value = { ...value, ...(typeof value["from"] === "number" ? { from: moved.atOrBefore(value["from"]) } : {}), ...(typeof value["last"] === "number" ? { last: moved.atOrBefore(value["last"]) } : {}) };
        }
        const kept = value;
        await commits.add(sizeOf(kept), async (tx, note) => {
          put((await tx.doc(token as typeof TURNS, to, (token === ITEM || token === STRETCH ? {} : null) as never)) as JsonObject, kept);
          note.documents.push({ kind, key: to });
        });
      }
    }
    for (const [key, value] of index) {
      await commits.add(sizeOf(value), async (tx, note) => {
        put((await tx.doc(INDEX, key, null)) as unknown as JsonObject, value);
        note.documents.push({ kind: INDEX.definition.kind, key });
      });
    }
    // A job's run the earlier build left live: a new task of the job, holding the batches its task there had kept, made in the last commit.
    for (const id of keys.get("rph.job") ?? []) {
      const kept = await earlier.harness.snapshot(JOBS, id, from);
      const task = kept !== undefined ? await earlier.harness.getTask(kept.task as TaskId, from) : undefined;
      const state = task?.state;
      if (kept === undefined || state === undefined || state.status === "terminal" || state.status === "completing" || !(await free(`job:${id}`))) continue;
      const handle = await earlier.harness.conversation(kept.conversation as ConversationId, from);
      const entries = handle !== undefined ? await lastWork(earlier, handle, from) : [];
      const batches = isObject(state.checkpoint) ? state.checkpoint["batches"] : [];
      const definition = jobTask(seat);
      const anchor = new Target(`job:${id}`);
      // A live job's task can run: it enters with the root's record, in the last commit, so no half carry holds it.
      last.push(async (tx, note) => {
        const made = await tx.createTask(definition, { job: id, batches: (Array.isArray(batches) ? batches : []) as never }, { ownership: { kind: "conversation" }, conversationId: await anchor.in(seat, tx, note) });
        const owned = await tx.createConversation({ ownership: { kind: "task", taskId: made } });
        await copyWork(tx, owned.id, entries);
        const doc = await tx.doc(JOBS, id, { task: made, conversation: owned.id });
        doc.task = made;
        doc.conversation = owned.id;
        note.documents.push({ kind: JOBS.definition.kind, key: id });
      });
    }
  }
  // Written again after it was carried: what it gained besides its lines cannot be joined to a chat's database that went its own way since, and is left; that is said, and stays said.
  const inPart: SeatUnkept | undefined = before !== undefined ? { code: "seat_carried_in_part", path: file.path, cause: IN_PART } : undefined;
  // The root's record, last, the note retired with it: until it stands, the root is not carried.
  const record: CarriedRecord = { path: file.path, bytes: file.bytes, mtime: file.mtime, ...(file.wal !== undefined ? { wal: file.wal } : {}), at: options.now(), carried: { hash: file.hash, ...(file.version !== undefined ? { version: file.version } : {}), sessions, keys: [...new Set([...(before?.keys ?? []), ...standingKeys])] }, ...(inPart !== undefined ? { inPart } : {}) };
  await commits.flush(async (tx, note) => {
    for (const write of last) await write(tx, note);
    put(await tx.doc(CARRIED, root, null), plain(record));
  });
  const fields = { user: options.user, chat: options.chat, session: root, path: file.path, bytes: file.bytes, sessions: Object.keys(sessions), keys: standingKeys, commits: commits.made };
  if (inPart !== undefined) options.log.warn(IN_PART, fields);
  else options.log.info("An earlier build's database of a session was carried into its chat's database.", fields);
  return inPart;
}

/** Where an earlier conversation's work is carried in the chat's database, by its key; none for one that is not carried. */
function targetOf(key: string, root: string, lines: Readonly<Record<string, unknown>>): string | undefined {
  if (key.startsWith("standing:")) return key;
  if (key.startsWith("talk:")) return `talk:${root}:${key.slice("talk:".length)}`;
  // A scene session's lead: its conversation is keyed by the session.
  if (Object.hasOwn(lines, key)) return key;
  return undefined;
}
