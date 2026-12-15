// Forgetting a session in its chat's database, and the press that compacts it (task 4.112). A forget leaves nothing of the session behind: every
// conversation the harness made for its work and every record it kept for it or for a turn of it.
// The session is a root session, and with it go the sessions whose root it is (the host's store names
// each session's root), and every job any of them started, with the job's own session, however deep
// (`takenBy`: a job's record names the session it was started in; one an earlier build kept, by the
// turn it names): their lines and what was carried of them (`session:<id>`,
// `carried:session:<id>`), a scene's lead (keyed by its session), a talk thread's agents
// (`talk:<thread>:<agent>`), a standing session's work (`standing:<key>`), a job's anchor
// (`job:<id>`), the runs apart from any call (`agent:<session>:<agent>`: the writer, a judge, a tag
// check, a compaction's save and summary); every conversation owned beneath them goes with them in
// pi durable's removal, and what a branch made from one still sees stays. Its records go in the same
// step, every incarnation, live or retired: the keys of its conversations, its turns' batches and
// pictures (`<session>:<turn>`), its jobs' records, a standing session's index, stretches, inbox,
// windows and the texts no other session's window or stretch names, and the record of its earlier
// database's carry, which a record that it was forgotten replaces, so no carry brings it back. A
// conversation an earlier commit of this build's line made apart from any call before its key named
// its session (`agent:<agent>`) is not found by a forget; no build that made one was given out.
//
// What is deleted is overwritten with zeros, not only unlinked (SQLite's `secure_delete`, on for every
// database the harness opens), and then the database is rewritten whole (`VACUUM`) and its log folded
// into it and emptied (`wal_checkpoint(TRUNCATE)`), so neither the database's file nor its log holds
// what was forgotten. `secure_delete` alone does not reach every copy: when SQLite rebuilds a page to
// make room (a page split or a balance as other rows are written), the cells it moved away stay as
// bytes in the page's unallocated gap between its cell pointers and its cell content, in no row and
// in no freeblock, and a later delete of the moved cell zeroes only the cell where it then lies. A
// session forked from another and played on leaves the forgotten turns' words in such gaps. Only a
// rewrite of every page takes them out, so a forget costs about what the press costs: its answer says
// how long the rewrite took and the database's size with its log before and after (`rewrite`).
//
// Nothing is forgotten while anything of the chat is at work, in this process (a hold of its seat by
// a run or a read) or in its database (a task not ended, a submission queued): the answer names the
// chat's sessions at work, and a prune tries again later.
//
// A forget is steps a kill may cut, each finished from a note (`rph.forgetting`, by the session) that
// holds ids and keys alone: first, in one commit, the keys of the session's conversations are retired
// (no read finds it again) and the note written, `taking`; then pi durable takes everything out in
// one transaction of its own; then, in one commit, the note is `folding` and the record that each
// earlier database of what it took was forgotten written (one its chat could not carry among them,
// so that it is never carried); then what the harness kept for them outside the database is taken
// out (`ForgetHooks.outside`); then the database is rewritten whole and the log folded; then the note
// is taken out. A rewrite and a fold another connection refuses leave the note: the forget answers
// `unfolded` and does not throw, and they are made at the first of the chat's database closing, the
// next forget or press of the chat, and its next open (`finishForgets`), as a kill's are.
//
// The press that compacts the chat's database (`VACUUM`, its vacuum mode set incremental first, which
// converts a database made before) holds every agent of the chat while it runs, and is refused while
// any of them works, as a forget is.
import { statSync } from "node:fs";
import { defineDocFamily, InboxDoc, type ConversationId, type Cursor, type JsonObject, type SessionDocumentAddress, type SubmissionId } from "@earendil-works/pi-durable";
import type { CompactView, ForgetView, Log, SeatUnkept } from "../contract";
import { CARRIED, CARRYING, type CarriedRecord } from "./carry";
import { useStanding } from "./forget-intent";
import { StandingRefusal, type StandingReader } from "./forget-standing";
import { JOBS } from "./jobs";
import { LEFT_SAID } from "./said";
import { KEYS, type Seat, TOOLS } from "./seat";
import { isStoredSessionDoc, SESSION_DOC } from "./session-record";
import { INDEX, ITEM, STRETCH, TEXT, WINDOW, standingSession } from "./standing";
import { readStoredRunRecords, TRACE_CHUNK, TRACE_RUN, TRACE_TURN } from "./trace";
import { PICTURES } from "./turns";
import { entriesOf } from "./view";

/** The ids of every call the conversations' answers made. */
async function callIdsOf(seat: Seat, conversations: readonly ConversationId[]): Promise<string[]> {
  const ids: string[] = [];
  for (const id of conversations) {
    const conversation = await seat.harness.conversation(id, seat.own);
    if (conversation === undefined) continue;
    for (const entry of await entriesOf(conversation, seat.own)) {
      if (entry.kind !== "pi.assistant") continue;
      const message = entry.model?.[0];
      if (message?.role !== "assistant") continue;
      for (const part of message.content) if (part.type === "toolCall") ids.push(part.id);
    }
  }
  return ids;
}

/** Every conversation of the chat's database but `taken`: those that stay. */
async function stayingConversations(seat: Seat, taken: readonly ConversationId[]): Promise<ConversationId[]> {
  const out: ConversationId[] = [];
  const gone = new Set(taken);
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), seat.own);
    for (const record of page.items) if (!gone.has(record.id)) out.push(record.id);
    if (page.next === undefined) return out;
    cursor = page.next;
  }
}

/** The log's line for a forget whose rewrite and fold could not be made now. */
export const FORGET_UNFOLDED = "A forgotten session is out of its chat's database, but the database could not be rewritten and its log folded now, so the log may still hold what was taken. It is tried again when the chat's database closes, at the next forget or press of the chat, and at its next open.";

/** The log's line for a forget of which Pi kept conversations through an entry, because a conversation that stays forks from them: their words, and their own documents, are still in the chat's database. */
export const FORGET_KEPT = "A session was forgotten, and conversations of it that a fork stands on were kept, so their words are still in the chat's database.";

/** A forget under way, by its session: its step, and what it takes out. */
const FORGETTING = defineDocFamily<JsonObject, null>({
  kind: "rph.forgetting",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
});

/** An unfinished root removal may still own this key. */
export async function rootForgetPending(seat: Seat, reader: StandingReader) {
  return (await reader.keys(seat, FORGETTING.definition.kind, 1)).items.length !== 0;
}

/** A forget's note (`rph.forgetting`): ids and keys alone. `earlier`: the records of the earlier databases of the sessions it takes, carried or not, as the records that they were forgotten keep them. `sessions` and `jobs`: what it takes, whose records outside the database go too. */
interface Note {
  step: "taking" | "folding";
  conversations: number[];
  documents: SessionDocumentAddress[];
  earlier?: { session: string; path: string; bytes: number; mtime: number }[];
  sessions?: string[];
  jobs?: string[];
  /** The tree's folders and files of what it takes (`ForgetTaken`), for the host to remove when the forget is finished. */
  folders?: string[];
  files?: string[];
  /** The taken helpers that ran in a kept session's run: their handles, and that run's session and turn, by which their part values are found. */
  helpers?: { handle: string; session: string; turn: string }[];
}

/** What finishing a forget is told: the clock, where to log, and what takes out of the host's keeping what the harness kept for the sessions and jobs it took, outside the database (none: nothing is kept there). */
export interface ForgetHooks {
  now: () => number;
  log: Log;
  outside?: (taken: TakenOutside) => Promise<void>;
}

/** What a forget hands to be taken outside the database: its sessions and jobs, the tree's folders and files of them, and the taken helpers that ran in a kept session's run. */
export interface TakenOutside {
  sessions: string[];
  jobs: string[];
  folders: string[];
  files: string[];
  helpers: { handle: string; session: string; turn: string }[];
}

/** Each session's root, by the session (the host's store); each job's own session, and the session it was started in where its record names one, by the job's id. */
export interface Owners {
  roots: ReadonlyMap<string, string>;
  jobs: ReadonlyMap<string, string>;
  started: ReadonlyMap<string, string>;
}

/** What a forget of `session` takes: the session, the sessions whose root it is, and every job any of those started with the job's own session, and so on, however deep (a job's job); a job is its starter's work. */
export function takenBy(session: string, owners: Owners): { sessions: Set<string>; jobs: Set<string> } {
  const sessions = new Set([session]);
  const jobs = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const [one, root] of owners.roots) {
      if (sessions.has(root) && !sessions.has(one)) {
        sessions.add(one);
        grew = true;
      }
    }
    for (const [job, starter] of owners.started) {
      if (!sessions.has(starter) || jobs.has(job)) continue;
      jobs.add(job);
      const own = owners.jobs.get(job);
      if (own !== undefined) sessions.add(own);
      grew = true;
    }
  }
  return { sessions, jobs };
}

/** The root session a conversation's key belongs to; none for one of no session's. */
function rootOfKey(key: string, owners: Owners): string | undefined {
  const root = (session: string | undefined): string | undefined => (session === undefined ? undefined : (owners.roots.get(session) ?? session));
  if (key.startsWith("carried:session:")) return root(key.slice("carried:session:".length));
  if (key.startsWith("session:")) return root(key.slice("session:".length));
  if (key.startsWith("standing:")) return standingSession(key.slice("standing:".length));
  if (key.startsWith("talk:")) {
    const rest = key.slice("talk:".length);
    const at = rest.lastIndexOf(":");
    return at > 0 ? root(rest.slice(0, at)) : undefined;
  }
  if (key.startsWith("job:")) return root(owners.jobs.get(key.slice("job:".length)));
  if (key.startsWith("agent:")) {
    const rest = key.slice("agent:".length);
    const at = rest.indexOf(":");
    return at > 0 ? root(rest.slice(0, at)) : undefined;
  }
  if (key.startsWith("rig:")) return undefined;
  // A scene's lead is keyed by its session.
  return root(key);
}

/**
 * Every keyed conversation of the chat's database that stands: its key, its id, and its root
 * session. A helper is its starter's: a conversation another owns (a helper's, a helper's helper, a
 * fork's, a kept agent's) belongs to the session of the conversation at the top of its owners,
 * whatever run's session its own key names (a standing session's helper is keyed under the run that
 * woke it).
 */
async function keyed(seat: Seat, owners: Owners): Promise<{ key: string; id: ConversationId; session: string | undefined }[]> {
  const found: { key: string; id: ConversationId }[] = [];
  for (const key of await seat.keysOf(KEYS.definition.kind)) {
    const id = await seat.find(key, seat.own);
    if (id !== undefined) found.push({ key, id });
  }
  const owner = await ownersOfConversations(seat);
  const keyOf = new Map(found.map((one) => [one.id, one.key]));
  return found.map(({ key, id }) => {
    let top = id;
    const seen = new Set<ConversationId>();
    while (owner.has(top) && !seen.has(top)) {
      seen.add(top);
      top = owner.get(top)!;
    }
    const topKey = keyOf.get(top) ?? key;
    return { key, id, session: rootOfKey(topKey, owners) };
  });
}

/** The conversation that owns each owned conversation of the chat's database. */
async function ownersOfConversations(seat: Seat): Promise<Map<ConversationId, ConversationId>> {
  const owner = new Map<ConversationId, ConversationId>();
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), seat.own);
    for (const record of page.items) if (record.owner !== undefined) owner.set(record.id, record.owner.conversationId);
    if (page.next === undefined) break;
    cursor = page.next;
  }
  return owner;
}

/** `roots` and every conversation owned beneath one of them, however deep. */
async function ownedBeneath(seat: Seat, roots: readonly ConversationId[]): Promise<ConversationId[]> {
  const owner = await ownersOfConversations(seat);
  const taken = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, by] of owner) {
      if (taken.has(by) && !taken.has(id)) {
        taken.add(id);
        grew = true;
      }
    }
  }
  return [...taken];
}

/** Passive queued `InboxDoc` submission IDs on `conversation` (e.g. `wake: false` standing inbox payloads waiting while idle). */
async function passiveQueuedIds(seat: Seat, conversation: ConversationId): Promise<Set<SubmissionId>> {
  const inbox = await seat.harness.snapshot(InboxDoc, conversation, seat.own);
  const out = new Set<SubmissionId>();
  for (const item of inbox?.items ?? []) {
    if (item.mode !== "write" && item.startsRun === false) out.add(item.id);
  }
  return out;
}

/** The chat's sessions at work in its database: those whose conversations, or a conversation owned beneath one, have a task not ended or an active (non-passive) submission queued. */
async function atWork(seat: Seat, conversations: readonly { id: ConversationId; session: string | undefined }[]): Promise<{ any: boolean; sessions: string[] }> {
  const inspected = await seat.harness.inspect(seat.own);
  const taskConvs = inspected.tasks.filter((task) => task.record.state.status !== "terminal").map((task) => task.record.conversationId);
  const passiveCache = new Map<ConversationId, Set<SubmissionId>>();
  const activeSubConvs: ConversationId[] = [];
  for (const submission of inspected.submissions) {
    if (submission.status === "queued") {
      let passive = passiveCache.get(submission.conversationId);
      if (passive === undefined) {
        passive = await passiveQueuedIds(seat, submission.conversationId);
        passiveCache.set(submission.conversationId, passive);
      }
      if (passive.has(submission.id)) continue;
    }
    activeSubConvs.push(submission.conversationId);
  }
  const live = [...taskConvs, ...activeSubConvs];
  if (live.length === 0) return { any: false, sessions: [] };
  const owner = await ownersOfConversations(seat);
  const sessionOf = new Map(conversations.map((one) => [one.id, one.session]));
  const sessions = new Set<string>();
  for (let id of live) {
    const seen = new Set<ConversationId>();
    while (!sessionOf.has(id) && owner.has(id) && !seen.has(id)) {
      seen.add(id);
      id = owner.get(id)!;
    }
    const session = sessionOf.get(id);
    if (session !== undefined) sessions.add(session);
  }
  return { any: true, sessions: [...sessions].sort() };
}

/** Withdraws any passive queued `InboxDoc` submissions on `conversations` so Pi Durable's `forget()` can remove idle standing sessions with unread payloads. */
async function withdrawPassiveSubmissions(seat: Seat, conversations: readonly ConversationId[]): Promise<void> {
  for (const id of conversations) {
    for (const subId of await passiveQueuedIds(seat, id)) {
      await seat.withdraw(subId);
    }
  }
}

/** The texts a document names by their SHA-256 (a window's things, a stretch's handed items), as the hex it is kept under. */
function hashesIn(value: unknown, into: Set<string>): void {
  for (const hash of JSON.stringify(value ?? null).match(/\b[0-9a-f]{64}\b/g) ?? []) into.add(hash);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
}

/** Every record of the chat's database kept for the sessions `taken` holds or for a turn of theirs, at its address, live or retired: what a forget takes out beside their conversations. `carried`: those of them whose earlier database's carry has a record. */
async function recordsOf(seat: Seat, taken: ReadonlySet<string>, keys: readonly string[], conversations: readonly ConversationId[], owners: Owners, carried: readonly string[]): Promise<SessionDocumentAddress[]> {
  const out: SessionDocumentAddress[] = keys.map((key) => ({ kind: KEYS.definition.kind, key }));
  const ours = (one: string): boolean => taken.has(one) || taken.has(owners.roots.get(one) ?? one);
  // The tools its conversations offered, by each one's id, and any left-turn `rph.said` docs keyed by `<conversation>:<turn>`.
  const mine = new Set(conversations.map(String));
  for (const key of await seat.keysOf(TOOLS.definition.kind, true)) if (mine.has(key)) out.push({ kind: TOOLS.definition.kind, key });
  for (const key of await seat.keysOf(LEFT_SAID.definition.kind, true)) {
    const at = key.indexOf(":");
    if (at > 0 && mine.has(key.slice(0, at))) out.push({ kind: LEFT_SAID.definition.kind, key });
  }
  // Their turns' pictures (and any legacy `rph.turn` batch docs left by an earlier build), by `<session>:<turn>`.
  for (const kind of ["rph.turn", PICTURES.definition.kind]) {
    for (const key of await seat.keysOf(kind, true)) {
      const at = key.indexOf(":");
      if (at > 0 && ours(key.slice(0, at))) out.push({ kind, key });
    }
  }
  for (const key of await seat.keysOf(JOBS.definition.kind, true)) {
    const of = owners.jobs.get(key);
    if (of !== undefined && ours(of)) out.push({ kind: JOBS.definition.kind, key });
  }
  for (const one of carried) out.push({ kind: CARRIED.definition.kind, key: one });
  // The notes of their earlier databases' carries, retired once each was whole.
  for (const one of await seat.keysOf(CARRYING.definition.kind, true)) if (taken.has(one)) out.push({ kind: CARRYING.definition.kind, key: one });
  // Pi session records (`rph.session` session documents) for every forgotten session.
  for (const one of await seat.keysOf(SESSION_DOC.definition.kind, true)) if (ours(one)) out.push({ kind: SESSION_DOC.definition.kind, key: one });
  // Durable trace records (`rph.trace-run`, `rph.trace-turn`) belonging to forgotten sessions.
  // Match by attached conversation IDs when present (a standing stretch woken by `s1`'s turn has
  // `scope.session = "s1"` while its conversations belong to the standing session, and vice versa),
  // falling back to `scope.session` (or owner `spoke` addressed directly to a forgotten standing key)
  // for agentless/hostWord runs.
  const standingKeys = new Set(keys.filter((key) => key.startsWith("standing:")).map((key) => key.slice("standing:".length)));
  const forgottenRuns = new Set<string>();
  const forgottenConvNums = new Set<number>(conversations.map((id) => id as number));
  for (const run of await seat.keysOf(TRACE_RUN.definition.kind, true)) {
    const doc = await seat.harness.snapshot(TRACE_RUN, run, seat.own);
    const agents = doc?.["agents"];
    const convs =
      typeof agents === "object" && agents !== null && !Array.isArray(agents)
        ? Object.values(agents).filter((v): v is number => typeof v === "number")
        : [];
    const scope = doc?.["scope"] as { session?: unknown } | undefined;
    let ownerSpokeToForgotten = false;
    if (convs.length === 0 && standingKeys.size > 0) {
      const records = (await readStoredRunRecords(seat, run, doc)) as { event?: { kind?: unknown; from?: unknown; to?: unknown; window?: unknown } }[];
      ownerSpokeToForgotten =
        records.length > 0 &&
        records.every((r) => r.event?.kind === "spoke" && r.event.from === "owner" && r.event.window !== true && typeof r.event.to === "string" && standingKeys.has(r.event.to));
    }
    const belongs = convs.length > 0 ? convs.every((c) => forgottenConvNums.has(c)) : ownerSpokeToForgotten || (typeof scope?.session === "string" && ours(scope.session));
    if (belongs) {
      forgottenRuns.add(run);
      out.push({ kind: TRACE_RUN.definition.kind, key: run });
    }
  }
  if (forgottenRuns.size > 0) {
    for (const chunkKey of await seat.keysOf(TRACE_CHUNK.definition.kind, true)) {
      const sep = chunkKey.lastIndexOf(":");
      const run = sep >= 0 ? chunkKey.slice(0, sep) : chunkKey;
      if (forgottenRuns.has(run)) out.push({ kind: TRACE_CHUNK.definition.kind, key: chunkKey });
    }
    for (const turn of await seat.keysOf(TRACE_TURN.definition.kind, true)) {
      const doc = await seat.harness.snapshot(TRACE_TURN, turn, seat.own);
      const runs = Array.isArray(doc?.["runs"]) ? doc["runs"].filter((r): r is string => typeof r === "string") : [];
      if (runs.length > 0 && runs.every((r) => forgottenRuns.has(r))) {
        out.push({ kind: TRACE_TURN.definition.kind, key: turn });
      }
    }
  }
  // A standing session's records: its index, and what it names.
  const standing = keys.filter((key) => key.startsWith("standing:")).map((key) => key.slice("standing:".length));
  if (standing.length > 0) {
    const stretches = new Set<string>();
    const items = new Set<string>();
    const mine = new Set<string>();
    for (const key of standing) {
      out.push({ kind: INDEX.definition.kind, key });
      const index = await seat.harness.snapshot(INDEX, key, seat.own);
      for (const one of index?.stretches ?? []) stretches.add(one);
      for (const one of [...(index?.inbox ?? []), ...(index?.open ?? [])]) items.add(one);
    }
    for (const stretch of stretches) {
      const record = await seat.harness.snapshot(STRETCH, stretch, seat.own);
      for (const one of strings(record?.["took"])) items.add(one);
      hashesIn(record?.["handed"], mine);
      hashesIn(await seat.harness.snapshot(WINDOW, stretch, seat.own), mine);
      out.push({ kind: STRETCH.definition.kind, key: stretch }, { kind: WINDOW.definition.kind, key: stretch });
    }
    for (const item of items) out.push({ kind: ITEM.definition.kind, key: item });
    // A text is kept once for every window that names it: one another session's window or stretch names stays.
    if (mine.size > 0) {
      for (const stretch of await seat.keysOf(WINDOW.definition.kind)) {
        if (stretches.has(stretch)) continue;
        const others = new Set<string>();
        hashesIn(await seat.harness.snapshot(WINDOW, stretch, seat.own), others);
        hashesIn((await seat.harness.snapshot(STRETCH, stretch, seat.own))?.["handed"], others);
        for (const hash of others) mine.delete(hash);
      }
      for (const hash of mine) out.push({ kind: TEXT.definition.kind, key: hash });
    }
  }
  return out;
}

/**
 * Takes out what the note names, then what the harness kept for its sessions and jobs outside the
 * database, rewrites the database whole and folds its log, and takes the note out, from the step it
 * stands at. Answers how long the rewrite took, in milliseconds; none where nothing was taken out of
 * the database (nothing to rewrite); or `unfolded`, where the rewrite and the fold could not be made
 * (another connection reads the database): the note stays, and the fold is tried again
 * (`finishForgets`).
 */
async function finish(seat: Seat, session: string, note: Note, hooks: ForgetHooks): Promise<{ ms?: number } | "unfolded"> {
  const removing = note.conversations.length > 0 || note.documents.length > 0;
  if (note.step === "taking") {
    if (removing) {
      // Those already gone (a forget a kill cut after its removal) are passed over: pi durable answers an unknown one as none to take.
      const conversations: ConversationId[] = [];
      for (const id of note.conversations) if ((await seat.harness.conversation(id as ConversationId, seat.own)) !== undefined) conversations.push(id as ConversationId);
      await withdrawPassiveSubmissions(seat, conversations);
      const taken = await seat.harness.forget(conversations, { documents: note.documents }, seat.own);
      if (taken.status !== "forgotten") throw new Error(`pi durable did not take the session's records out: ${taken.status}.`);
      if (taken.kept.length > 0) hooks.log.error(FORGET_KEPT, { session, conversations: taken.kept.length });
    }
    await seat.harness.commit(async (tx) => {
      (await tx.doc(FORGETTING, session, null))["step"] = "folding";
      for (const { session: one, ...earlier } of note.earlier ?? []) {
        const forgotten: CarriedRecord = { ...earlier, at: hooks.now(), forgotten: hooks.now() };
        const doc = await tx.doc(CARRIED, one, null);
        for (const [key, value] of Object.entries(forgotten)) doc[key] = value;
      }
    }, seat.own);
  }
  await hooks.outside?.({ sessions: note.sessions ?? [session], jobs: note.jobs ?? [], folders: note.folders ?? [], files: note.files ?? [], helpers: note.helpers ?? [] });
  let ms: number | undefined;
  if (removing) {
    const began = performance.now();
    let folded = false;
    let cause: string | undefined;
    try {
      folded = await seat.vacuum(true);
    } catch (error) {
      cause = error instanceof Error ? error.message : String(error);
    }
    if (!folded) {
      hooks.log.warn(FORGET_UNFOLDED, { ...(seat.chat !== undefined ? { chat: seat.chat } : {}), session, ...(cause !== undefined ? { cause } : {}) });
      return "unfolded";
    }
    ms = performance.now() - began;
  }
  // The note goes, and the log that took its removal is folded too: it holds ids and keys alone.
  await seat.harness.forget([], { documents: [{ kind: FORGETTING.definition.kind, key: session }] }, seat.own);
  await seat.vacuum(false);
  return ms !== undefined ? { ms } : {};
}

/**
 * Finishes each forget not yet whole, from its note, at the step it stood at: one a kill cut, or one
 * whose fold could not be made yet. Run at each open of the chat's database, when it closes, and
 * before each forget and press of it. One that cannot be finished now stays, said in the log, and
 * is tried again at the next of them.
 */
export async function finishForgets(seat: Seat, hooks: ForgetHooks): Promise<void> {
  for (const session of await seat.keysOf(FORGETTING.definition.kind)) {
    const note = await seat.harness.snapshot(FORGETTING, session, seat.own);
    if (note !== undefined) await finish(seat, session, note as unknown as Note, hooks);
  }
}

/** What a forget is told of the chat and the session: who and which, each session's root and each job's sessions, what it takes, its sessions at work in this process, the earlier databases of what it takes, an earlier store of it not carried yet, whether the host's keeping holds anything of what it takes, and how to finish. */
export interface ForgetOptions extends ForgetHooks {
  user: string;
  chat: string;
  session: string;
  /** Told once the forget's note is kept, with the tree's folders and files it names: from then on the forget is finished at the next open, whatever fails after. */
  noted?: (tree: { folders: string[]; files: string[] }) => void;
  plan: boolean;
  owners: Owners;
  /** What it takes (`takenBy`). */
  taken: { sessions: ReadonlySet<string>; jobs: ReadonlySet<string> };
  working: readonly string[];
  /** The earlier builds' databases that still hold records of the sessions it takes, by the session, where their files stand. */
  earlier: ReadonlyMap<string, string>;
  uncarried?: SeatUnkept;
  /** Whether the host's store keeps anything for what it takes. */
  outsideHolds: boolean;
  /** The folders of the tree that hold files of what it takes, by the paths the host gave; named whole where `treeOf` is not given. */
  folders: string[];
  /** The files of what it takes that lie in folders that stay, by the paths the host gave. */
  files: string[];
  /** The folders of the tree that may still hold files of what it takes, which it could not attribute to it for certain (`ForgetTaken.unattributed`). */
  unattributed?: string[];
  /** The tree's folders and files of what it takes, by the calls these conversations made (`taken`) and those of the conversations that stay (`kept`): a folder named whole only where every file in it is what it takes, else its files one by one, a staying session's left; and the files that keep answers to the calls it takes outside those folders (an agent's answer kept whole in the turn's folder of the run it was a piece of, by its caller's call id), those of `kept` not named, their folders given as `unattributed`. */
  treeOf?: (taken: readonly string[], kept: ReadonlySet<string>) => Promise<{ folders: string[]; files: string[]; unattributed: string[] }>;
  /** The taken helpers that ran in a kept session's run (`Note.helpers`). */
  helpers?: { handle: string; session: string; turn: string }[];
  /** The chat's database's size in bytes with its log, as it stands. */
  bytes: () => number;
}

/** Forgets the session in its chat's database on `seat`, with every session and job it takes (`takenBy`), or with `plan` answers what that would take and takes nothing. */
export async function forgetSession(seat: Seat, options: ForgetOptions): Promise<ForgetView> {
  try {
    return await useStanding(seat, [], () => forgetRoot(seat, options));
  } catch (error) {
    if (error instanceof StandingRefusal) return working(options.session, [options.session], options.owners);
    throw error;
  }
}

async function forgetRoot(seat: Seat, options: ForgetOptions): Promise<ForgetView> {
  const { session } = options;
  const taken = options.taken.sessions;
  const paths = [...options.earlier.values()];
  // Another earlier database of a root it takes, left as it lies as a duplicate, holds its records too: named with the rest.
  for (const one of await seat.keysOf(CARRIED.definition.kind)) {
    const record = await seat.harness.snapshot(CARRIED, one, seat.own);
    const path = record?.["path"];
    if (typeof record?.["duplicate"] === "string" && taken.has(record["duplicate"]) && typeof path === "string" && !paths.includes(path) && statSync(path, { throwIfNoEntry: false })?.isFile() === true) paths.push(path);
  }
  const extra = options.uncarried !== undefined ? { uncarried: options.uncarried } : {};
  // A forget a kill cut or whose fold could not be made is finished first.
  if (!options.plan) await finishForgets(seat, options);
  const all = await keyed(seat, options.owners);
  const mine = all.filter((one) => one.session !== undefined && taken.has(one.session));
  const mineIds = new Set<ConversationId>(mine.map((one) => one.id));
  // Include all forked conversations tracked by `rph.session` and `rph.standing` documents for forgotten sessions.
  for (const one of taken) {
    const snap = await seat.harness.snapshot(SESSION_DOC, one, seat.own);
    if (isStoredSessionDoc(snap)) for (const id of snap.conversations) mineIds.add(id as ConversationId);
  }
  const keys = (await seat.keysOf(KEYS.definition.kind, true)).filter((key) => {
    const root = rootOfKey(key, options.owners);
    return root !== undefined && taken.has(root);
  });
  for (const key of keys) {
    if (!key.startsWith("standing:")) continue;
    const index = await seat.harness.snapshot(INDEX, key.slice("standing:".length), seat.own);
    const convs = (index as { conversations?: unknown } | undefined)?.conversations;
    if (Array.isArray(convs)) for (const id of convs) if (typeof id === "number") mineIds.add(id as ConversationId);
  }
  // Their earlier databases, carried or not: the record that each was forgotten takes the place of the carry's record, so that none is carried again.
  const earlier: NonNullable<Note["earlier"]> = [];
  const recorded: string[] = [];
  for (const one of taken) {
    const carried = await seat.harness.snapshot(CARRIED, one, seat.own);
    if (carried !== undefined && typeof carried["path"] === "string") recorded.push(one);
    if (carried?.["forgotten"] !== undefined) continue;
    if (typeof carried?.["path"] === "string" && carried["carried"] !== undefined) earlier.push({ session: one, path: carried["path"], bytes: Number(carried["bytes"]), mtime: Number(carried["mtime"]) });
    else {
      const path = options.earlier.get(one);
      const stat = path !== undefined ? statSync(path, { throwIfNoEntry: false }) : undefined;
      if (path !== undefined && stat !== undefined) earlier.push({ session: one, path, bytes: stat.size, mtime: stat.mtimeMs });
    }
  }
  // Every conversation they own, however deep, keyed or not: a helper's, a helper's helper, a fork's, a kept agent's.
  const ids = await ownedBeneath(seat, [...mineIds]);
  const documents = await recordsOf(seat, taken, keys, ids, options.owners, recorded.filter((one) => earlier.some((record) => record.session === one)));
  if (mineIds.size === 0 && documents.length === 0 && earlier.length === 0 && !options.outsideHolds) return { session, refused: "none", earlier: paths, ...extra };
  const work = await atWork(seat, all);
  if (options.working.length > 0 || work.any) return working(session, [...options.working, ...work.sessions], options.owners);
  let footprint = { conversations: 0, entries: 0, bytes: 0 };
  if (ids.length > 0 || documents.length > 0) {
    const planned = await seat.harness.forget(ids, { plan: true, documents }, seat.own);
    if (planned.status === "unsupported") return { session, refused: "unsupported" };
    if (planned.status === "busy") {
      // Passive queued inbox payloads (`wake: false`) on idle standing conversations make Pi's `forget(plan)`
      // report `busy` even though `atWork()` confirmed no active tasks or waking submissions exist.
      const direct = await seat.planFootprint(ids, documents);
      if (direct === undefined) return working(session, work.sessions, options.owners);
      footprint = direct;
    } else if (planned.status === "forgotten" || planned.status === "planned") {
      footprint = { conversations: planned.footprint.conversations, entries: planned.footprint.entries, bytes: planned.footprint.bytes };
    }
  }
  const sessions = [...taken];
  const jobs = [...options.taken.jobs];
  // The tree's folders and files of what it takes, split by the calls it takes and those of what stays: found while it still holds the calls.
  const tree = options.treeOf !== undefined ? await options.treeOf(await callIdsOf(seat, ids), new Set(await callIdsOf(seat, await stayingConversations(seat, ids)))) : { folders: options.folders, files: [], unattributed: [] };
  const folders = tree.folders;
  const files = [...new Set([...options.files, ...tree.files])].sort();
  const unattributed = [...new Set([...(options.unattributed ?? []), ...tree.unattributed])].sort();
  const counts = { session, ...footprint, sessions, jobs, folders, files, unattributed };
  if (options.plan) return { ...counts, done: false, earlier: paths, ...extra };
  const note: Note = { step: "taking", conversations: ids.map((id) => id as number), documents, ...(earlier.length > 0 ? { earlier } : {}), sessions, jobs, folders, files, helpers: options.helpers ?? [] };
  await seat.harness.commit(async (tx) => {
    for (const one of mine) await tx.retireDoc(KEYS, one.key);
    const doc = await tx.doc(FORGETTING, session, null);
    for (const [key, value] of Object.entries(note)) doc[key] = JSON.parse(JSON.stringify(value)) as JsonObject;
  }, seat.own);
  options.noted?.({ folders, files });
  const before = options.bytes();
  const finished = await finish(seat, session, note, options);
  const rewrite = finished !== "unfolded" && finished.ms !== undefined ? { ms: Math.round(finished.ms), before, after: options.bytes() } : undefined;
  options.log.info("A session was forgotten from its chat's database.", { user: options.user, chat: options.chat, session, ...footprint, ...(rewrite !== undefined ? { rewriteMs: rewrite.ms, before, after: rewrite.after } : {}) });
  return { ...counts, done: true, earlier: paths, ...(rewrite !== undefined ? { rewrite } : {}), ...(finished === "unfolded" ? { unfolded: true as const } : {}), ...extra };
}

/** A forget refused while the chat is at work: its sessions at work, and the jobs whose own sessions those are, by their ids, which a host stops. */
function working(session: string, at: readonly string[], owners: Owners): { session: string; refused: "working"; sessions: string[]; jobs: string[] } {
  const sessions = [...new Set(at)].sort();
  const jobs = [...owners.jobs].flatMap(([id, own]) => (sessions.includes(own) ? [id] : [])).sort();
  return { session, refused: "working", sessions, jobs };
}

type CompactOptions = ForgetHooks & { user: string; chat: string; working: readonly string[]; owners: Owners; bytes: () => number };

/** Compacts the chat's database whole on `seat`, unless anything of the chat is at work; a forget not yet whole is finished first. */
export async function compactChat(seat: Seat, options: CompactOptions): Promise<CompactView> {
  try {
    return await useStanding(seat, [], () => compact(seat, options));
  } catch (error) {
    if (error instanceof StandingRefusal) return { refused: "working", sessions: [], jobs: [] };
    throw error;
  }
}

async function compact(seat: Seat, options: CompactOptions): Promise<CompactView> {
  const work = await atWork(seat, await keyed(seat, options.owners));
  if (options.working.length > 0 || work.any) {
    const { sessions, jobs } = working("", [...options.working, ...work.sessions], options.owners);
    return { refused: "working", sessions, jobs };
  }
  await finishForgets(seat, options);
  const before = options.bytes();
  await seat.vacuum(true);
  const after = options.bytes();
  options.log.info("A chat's database was compacted.", { user: options.user, chat: options.chat, before, after });
  return { bytes: { before, after } };
}
