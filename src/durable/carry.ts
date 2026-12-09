// The carry of an earlier build's databases into a chat's one database (task 4.112; RPH's
// `.scratch/lead/4p-90/design.md`, section 5.3). Until this build, each root session of a chat (a
// scene's session, a standing session `st-<key>`, a talk thread, a job of the chat) had a database of
// its own, at the place `DurablePort.earlier` names. Each time a chat's database is opened, before
// anything runs on it, every earlier root of the chat the host's store names is looked at, and one
// not carried yet is carried: what the chat goes on from, and nothing more.
//
// An earlier database is never opened to write. It is copied (`VACUUM INTO`, held alone for the copy,
// a second process refused) to a file of the harness's own beside the chat's database, which pi
// durable opens and moves to its schema where it is behind; the copy is read, and removed. From it:
//
// - each session's lines (`session:<id>`, its `rph.session` pieces) as they stand, into the
//   conversation `carried:session:<id>`, which the session's reader reads before the session's own;
// - a standing session's work (`standing:<key>`, every entry, the places its records name kept by
//   the entries they name) and its records whole (its index, its stretches, its inbox, its windows
//   and their texts);
// - a talk thread's agent's work (`talk:<agent>`, every entry), under `talk:<thread>:<agent>`;
// - each scene session's lead's work as its conversation rebuilds it (one input holding the work, and
//   the messages given to it that no request carried), so a turn kept to be gone on with goes on whole,
//   and each turn's batches and pictures;
// - a job's run the earlier build left live: a new `rph.job` task holding the batches its task there
//   had kept, and its first agent's work as above, so the job is taken up as one a restart cut off.
//
// A sub-agent's work, a kept agent's, and the conversations of a run apart from any call are not
// carried: nothing goes on from them after a restart.
//
// All of one earlier root is written in one commit of the chat's database, with its record
// (`rph.carried`, by the root): the earlier database's path, its size and time, its SHA-256, the
// schema it stood at, the sessions whose lines it held (with how many pieces) and the standing keys,
// and when. A kill in the middle leaves none of it, and the next open carries it again; what a kill
// left of a copy is removed at the next open, never read. A root whose database could not be read is
// recorded `uncarried` with its cause, whole, in a commit of its own, and tried again the next time
// the chat's database is opened; the chat plays on. A carried root's database that changed after it
// was carried (an earlier build ran on it since) has the lines it gained carried, once. A host that
// opens databases to read alone carries nothing: what is not carried yet is said so where it is read
// (`seat_carry_pending`), never read as empty.
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { defineDocFamily, type Conversation, type ConversationId, type EntryDraft, type EntryRecord, type JsonObject, type TaskId, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { DurablePort, JsonValue, Log, SeatUnkept } from "../contract";
import { errorWords } from "../model/words";
import { JOBS, jobTask } from "./jobs";
import { schemaVersion } from "./schema";
import { Seat } from "./seat";
import { copyDatabase, BunSqliteDatabase } from "./sqlite";
import { INDEX, ITEM, STRETCH, TEXT, WINDOW } from "./standing";
import { PICTURES, TURNS } from "./turns";
import { entriesOf, INPUT, QUEUED, rebuilt, unplaced, VIEW, type Item } from "./view";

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
  /** The earlier database, its size and modification time in milliseconds when it was read. */
  path: string;
  bytes: number;
  mtime: number;
  /** When it was carried, or last tried. */
  at: number;
  /** Carried: its SHA-256, the schema it stood at, the sessions whose lines it held with how many pieces, and its standing keys. */
  carried?: { hash: string; version?: number; sessions: Record<string, number>; keys: string[] };
  /** Not carried yet: why, as the code and its data. */
  uncarried?: SeatUnkept;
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
}

/** A root of the chat whose earlier database is recorded not carried, after this open's carry. */
export interface Uncarried {
  session: string;
  unkept: SeatUnkept;
}

/** Carries every earlier root of the chat not carried yet into the chat's database on `seat`; answers those still not carried. */
export async function carryEarlier(seat: Seat, options: CarryOptions): Promise<Uncarried[]> {
  const out: Uncarried[] = [];
  // What a carry a kill cut off left of its copies is removed, never read: the chat's database is held alone, so no other carry of it is under way.
  for (const name of readdirSync(options.folder)) if (name.startsWith("rph.carry-")) rmSync(join(options.folder, name), { force: true, recursive: true });
  for (const root of options.roots) {
    const path = await options.port.earlier({ user: options.user, chat: options.chat, session: root });
    if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) continue;
    const { size, mtimeMs } = statSync(path);
    const known = recordOf(await seat.harness.snapshot(CARRIED, root, seat.own));
    if (known?.carried !== undefined && known.bytes === size && known.mtime === mtimeMs) continue;
    try {
      const hash = await hashOf(path);
      if (known?.carried !== undefined && known.carried.hash === hash) {
        await write(seat, root, { ...known, bytes: size, mtime: mtimeMs });
        continue;
      }
      await carryRoot(seat, options, root, path, size, mtimeMs, hash, known?.carried);
    } catch (error) {
      const cause = errorWords(error);
      const unkept: SeatUnkept = { code: "seat_uncarried", path, cause };
      // A root carried once whose later lines could not be read keeps its record as it stood: what was carried stands.
      if (known?.carried === undefined) {
        await write(seat, root, { path, bytes: size, mtime: mtimeMs, at: options.now(), uncarried: unkept });
        out.push({ session: root, unkept });
      }
      options.log.warn("An earlier build's database of a session could not be carried into its chat's database; the chat plays on, and the carry is tried again the next time the chat's database is opened.", { user: options.user, chat: options.chat, session: root, path, cause });
    }
  }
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

/** The SHA-256 of a file, read as it stands. */
async function hashOf(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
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
 * its rebuild and pi durable's own context read as that work; then what was given to it that no
 * request carried.
 */
async function copyWork(tx: Tx, to: ConversationId, entries: readonly EntryRecord[]): Promise<void> {
  const work = rebuilt(entries);
  if (work.length > 0) await tx.appendEntry(to, { kind: INPUT, model: work as EntryRecord["model"] & object });
  const waiting = new Set(unplaced(entries).map(({ id }) => id));
  for (const entry of entries) {
    const id = isObject(entry.data) ? entry.data["id"] : undefined;
    if (entry.kind === QUEUED && typeof id === "string" && waiting.has(id)) await tx.appendEntry(to, draftOf(entry, new Places()));
  }
}

/** One earlier root carried, in one commit: as the header says; `before`, what an earlier carry of it took, where its database changed since. */
async function carryRoot(seat: Seat, options: CarryOptions, root: string, path: string, bytes: number, mtime: number, hash: string, before: CarriedRecord["carried"] | undefined): Promise<void> {
  const copy = join(options.folder, `rph.carry-${root.replace(/[^A-Za-z0-9_-]/g, "-")}.sqlite`);
  removeCopy(copy);
  try {
    copyDatabase(path, copy);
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
      await carryFrom(seat, earlier, options, root, keys, { path, bytes, mtime, hash, ...(version !== undefined ? { version } : {}) }, before);
    } finally {
      await earlier.close();
    }
  } finally {
    removeCopy(copy);
  }
}

async function carryFrom(seat: Seat, earlier: Seat, options: CarryOptions, root: string, keys: Map<string, string[]>, file: { path: string; bytes: number; mtime: number; hash: string; version?: number }, before: CarriedRecord["carried"] | undefined): Promise<void> {
  const from = earlier.own;
  const own = seat.own;
  const conversations = keys.get("rph.key") ?? [];
  const conversationOf = async (key: string, whole = true): Promise<EntryRecord[] | undefined> => {
    const id = await earlier.find(key, from);
    const handle = id !== undefined ? await earlier.harness.conversation(id, from) : undefined;
    return handle !== undefined ? (whole ? entriesOf(handle, from) : lastWork(earlier, handle, from)) : undefined;
  };
  const free = async (key: string): Promise<boolean> => (await seat.find(key, own)) === undefined;

  // The sessions whose lines it held, each with its pieces; what an earlier carry took of each is not taken again.
  const lines = new Map<string, EntryRecord[]>();
  for (const key of conversations) {
    if (!key.startsWith("session:")) continue;
    const pieces = (await conversationOf(key))?.filter((entry) => entry.kind === "rph.session") ?? [];
    lines.set(key.slice("session:".length), pieces.slice(before?.sessions[key.slice("session:".length)] ?? 0));
  }
  const sessions: Record<string, number> = { ...(before?.sessions ?? {}) };
  for (const [session, pieces] of lines) sessions[session] = (sessions[session] ?? 0) + pieces.length;
  const standingKeys = conversations.filter((key) => key.startsWith("standing:")).map((key) => key.slice("standing:".length));

  // Read whole before the commit: the work of each conversation carried, and the records beside them.
  const work = new Map<string, EntryRecord[]>();
  const docs: { token: typeof TURNS | typeof PICTURES | typeof ITEM | typeof WINDOW | typeof TEXT | typeof STRETCH; key: string; value: Readonly<JsonObject> }[] = [];
  const index = new Map<string, Readonly<JsonObject>>();
  let job: { id: string; batches: unknown; entries: EntryRecord[] } | undefined;
  if (before === undefined) {
    for (const key of conversations) {
      const carriedTo = targetOf(key, root, lines);
      if (carriedTo === undefined || !(await free(carriedTo))) continue;
      // A standing session's and a talk's whole work; a lead's as it last began afresh, which is all its rebuild reads.
      const entries = await conversationOf(key, key.startsWith("standing:") || key.startsWith("talk:"));
      if (entries !== undefined) work.set(key, entries);
    }
    for (const [kind, token] of [["rph.turn", TURNS], ["rph.turn-pictures", PICTURES], ["rph.inbox", ITEM], ["rph.stretch-window", WINDOW], ["rph.window-text", TEXT], ["rph.stretch", STRETCH]] as const) {
      for (const key of keys.get(kind) ?? []) {
        if ((await seat.harness.snapshot(token, key, own)) !== undefined) continue;
        const value = await earlier.harness.snapshot(token, key, from);
        if (value !== undefined) docs.push({ token, key, value });
      }
    }
    for (const key of standingKeys) {
      const value = await earlier.harness.snapshot(INDEX, key, from);
      if (value !== undefined && work.has(`standing:${key}`)) index.set(key, value as unknown as JsonObject);
    }
    for (const id of keys.get("rph.job") ?? []) {
      const kept = await earlier.harness.snapshot(JOBS, id, from);
      const task = kept !== undefined ? await earlier.harness.getTask(kept.task as TaskId, from) : undefined;
      const state = task?.state;
      if (kept === undefined || state === undefined || state.status === "terminal" || state.status === "completing" || !(await free(`job:${id}`))) continue;
      const handle = await earlier.harness.conversation(kept.conversation as ConversationId, from);
      job = { id, batches: isObject(state.checkpoint) ? state.checkpoint["batches"] : [], entries: handle !== undefined ? await lastWork(earlier, handle, from) : [] };
    }
  }
  const task = job !== undefined ? jobTask(seat) : undefined;
  // Read before the commit: nothing is read but through its transaction inside it.
  const carriedTo = new Map<string, ConversationId | undefined>();
  for (const session of lines.keys()) carriedTo.set(session, await seat.find(carriedLinesKey(session), own));

  await seat.harness.commit(async (tx) => {
    for (const [session, pieces] of lines) {
      if (pieces.length === 0) continue;
      const to = carriedTo.get(session) ?? (await seat.keyIn(tx, carriedLinesKey(session)));
      for (const piece of pieces) await tx.appendEntry(to, draftOf(piece, new Places()));
    }
    const places = new Map<string, Places>();
    for (const [key, entries] of work) {
      const to = await seat.keyIn(tx, targetOf(key, root, lines)!);
      if (key.startsWith("standing:") || key.startsWith("talk:")) places.set(key, await copyEntries(tx, to, entries));
      else await copyWork(tx, to, entries);
    }
    for (const { token, key, value } of docs) {
      let kept: Readonly<JsonObject> = value;
      if (token === STRETCH) {
        // Its start and its last entry, as places in its session's work, kept by the entries they name.
        const at = [...index.entries()].find(([, one]) => Array.isArray(one["stretches"]) && (one["stretches"] as unknown[]).includes(key))?.[0];
        const moved = at !== undefined ? places.get(`standing:${at}`) : undefined;
        if (moved === undefined) continue;
        kept = { ...value, ...(typeof value["from"] === "number" ? { from: moved.atOrBefore(value["from"]) } : {}), ...(typeof value["last"] === "number" ? { last: moved.atOrBefore(value["last"]) } : {}) };
      }
      put((await tx.doc(token as typeof TURNS, key, (token === ITEM || token === STRETCH ? {} : null) as never)) as JsonObject, kept);
    }
    for (const [key, value] of index) put((await tx.doc(INDEX, key, null)) as unknown as JsonObject, value);
    if (job !== undefined && task !== undefined) {
      const anchor = await seat.keyIn(tx, `job:${job.id}`);
      const made = await tx.createTask(task, { job: job.id, batches: (Array.isArray(job.batches) ? job.batches : []) as never }, { ownership: { kind: "conversation" }, conversationId: anchor });
      const owned = await tx.createConversation({ ownership: { kind: "task", taskId: made } });
      await copyWork(tx, owned.id, job.entries);
      const doc = await tx.doc(JOBS, job.id, { task: made, conversation: owned.id });
      doc.task = made;
      doc.conversation = owned.id;
    }
    const record: CarriedRecord = { path: file.path, bytes: file.bytes, mtime: file.mtime, at: options.now(), carried: { hash: file.hash, ...(file.version !== undefined ? { version: file.version } : {}), sessions, keys: [...new Set([...(before?.keys ?? []), ...standingKeys])] } };
    put(await tx.doc(CARRIED, root, null), plain(record));
  }, own);
  options.log.info("An earlier build's database of a session was carried into its chat's database.", { user: options.user, chat: options.chat, session: root, path: file.path, bytes: file.bytes, sessions: Object.keys(sessions), keys: standingKeys });
}

/** Where an earlier conversation's work is carried in the chat's database, by its key; none for one that is not carried. */
function targetOf(key: string, root: string, lines: ReadonlyMap<string, unknown>): string | undefined {
  if (key.startsWith("standing:")) return key;
  if (key.startsWith("talk:")) return `talk:${root}:${key.slice("talk:".length)}`;
  // A scene session's lead: its conversation is keyed by the session.
  if (lines.has(key)) return key;
  return undefined;
}
