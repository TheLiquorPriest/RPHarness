// Forgetting a session in its chat's database, and the press that compacts it (task 4.112; RPH's
// `.scratch/lead/4p-90/design.md`, section 5.4). A session's conversations are those its keys name
// (its lines and what was carried of them, a scene's lead, a talk thread's agents, a standing
// session's work, a job's anchor), and pi durable takes them out with everything owned beneath them
// (`Harness.forget`, the patch of the pinned package); what a branch made from them still sees stays.
// Nothing is forgotten while anything of the chat is at work, in this process (a hold of its seat by
// a run or a read) or in its database (a task not ended, a submission queued): the answer names the
// chat's sessions at work, and a prune tries again later.
//
// A forget is three steps that a kill may cut: first, in one commit, its keys are retired (no read
// finds the session again) and what is to be taken out is written down (`rph.forgetting`); then pi
// durable takes it out, in one transaction of its own; then the note is retired. A note a kill left
// is finished the next time the chat's database is opened. Afterwards the room is given back at once
// (`PRAGMA incremental_vacuum`: every chat's database is made with `auto_vacuum = INCREMENTAL`).
//
// The press that compacts the chat's database (`VACUUM`, its vacuum mode set incremental first, which
// converts a database made before) holds every agent of the chat while it runs, and is refused while
// any of them works, as a forget is.
import { defineDocFamily, type ConversationId, type Cursor, type JsonObject } from "@earendil-works/pi-durable";
import type { CompactView, ForgetView, Log, SeatUnkept } from "../contract";
import { KEYS, type Seat } from "./seat";
import { INDEX, ITEM, STRETCH, WINDOW, standingSession } from "./standing";

/** What a forget under way is to take out, by its session: finished at the chat's next open where a kill cut it. */
const FORGETTING = defineDocFamily<JsonObject, null>({
  kind: "rph.forgetting",
  version: 1,
  scope: "session",
  family: true,
  initial: () => ({}),
  checkpointWhen: () => true,
});

/** The session a conversation's key belongs to; none for one of no session's (an agent's run apart from any call). `jobs`: each job's session, by its id. */
function sessionOfKey(key: string, jobs: ReadonlyMap<string, string>): string | undefined {
  if (key.startsWith("carried:session:")) return key.slice("carried:session:".length);
  if (key.startsWith("session:")) return key.slice("session:".length);
  if (key.startsWith("standing:")) return standingSession(key.slice("standing:".length));
  if (key.startsWith("talk:")) {
    const rest = key.slice("talk:".length);
    const at = rest.lastIndexOf(":");
    return at > 0 ? rest.slice(0, at) : undefined;
  }
  if (key.startsWith("job:")) return jobs.get(key.slice("job:".length));
  if (key.startsWith("agent:") || key.startsWith("rig:")) return undefined;
  // A scene's lead is keyed by its session.
  return key;
}

/** Every keyed conversation of the chat's database: its key, its id, and its session. */
async function keyed(seat: Seat, jobs: ReadonlyMap<string, string>): Promise<{ key: string; id: ConversationId; session: string | undefined }[]> {
  const out: { key: string; id: ConversationId; session: string | undefined }[] = [];
  for (const key of await seat.keysOf(KEYS.definition.kind)) {
    const id = await seat.find(key, seat.own);
    if (id !== undefined) out.push({ key, id, session: sessionOfKey(key, jobs) });
  }
  return out;
}

/** The chat's sessions at work in its database: those whose conversations, or a conversation owned beneath one, have a task not ended or a submission queued. */
async function atWork(seat: Seat, conversations: readonly { id: ConversationId; session: string | undefined }[]): Promise<{ any: boolean; sessions: string[] }> {
  const inspected = await seat.harness.inspect(seat.own);
  const live = [...inspected.tasks.filter((task) => task.record.state.status !== "terminal").map((task) => task.record.conversationId), ...inspected.submissions.map((submission) => submission.conversationId)];
  if (live.length === 0) return { any: false, sessions: [] };
  const owner = new Map<ConversationId, ConversationId>();
  let cursor: Cursor | undefined;
  for (;;) {
    const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), seat.own);
    for (const record of page.items) if (record.owner !== undefined) owner.set(record.id, record.owner.conversationId);
    if (page.next === undefined) break;
    cursor = page.next;
  }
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

/** Finishes each forget a kill cut, from its note: what it was to take out is taken out, and the note retired. */
export async function finishForgets(seat: Seat): Promise<void> {
  for (const session of await seat.keysOf("rph.forgetting")) {
    const note = await seat.harness.snapshot(FORGETTING, session, seat.own);
    const ids = Array.isArray(note?.["conversations"]) ? (note["conversations"] as number[]) : [];
    if (ids.length > 0) await seat.harness.forget(ids as ConversationId[], undefined, seat.own);
    await seat.harness.commit(async (tx) => tx.retireDoc(FORGETTING, session), seat.own);
  }
}

/** What a forget is told of the chat and the session: who and which, its jobs' sessions by their ids, its sessions at work in this process, an earlier store of it not carried yet, and where to log. */
export interface ForgetOptions {
  user: string;
  chat: string;
  session: string;
  plan: boolean;
  jobs: ReadonlyMap<string, string>;
  working: readonly string[];
  uncarried?: SeatUnkept;
  log: Log;
}

/** Forgets the session in its chat's database on `seat`, or with `plan` answers what that would take and takes nothing. */
export async function forgetSession(seat: Seat, options: ForgetOptions): Promise<ForgetView> {
  const { session } = options;
  const extra = options.uncarried !== undefined ? { uncarried: options.uncarried } : {};
  const all = await keyed(seat, options.jobs);
  const mine = all.filter((one) => one.session === session);
  if (mine.length === 0) return { session, refused: "none", ...extra };
  const work = await atWork(seat, all);
  if (options.working.length > 0 || work.any) return { session, refused: "working", sessions: [...new Set([...options.working, ...work.sessions])].sort() };
  const ids = mine.map((one) => one.id);
  const planned = await seat.harness.forget(ids, { plan: true }, seat.own);
  if (planned.status === "unsupported") return { session, refused: "unsupported" };
  if (planned.status === "busy") return { session, refused: "working", sessions: [...work.sessions] };
  if (planned.status === "not_found") return { session, refused: "none", ...extra };
  const view = (done: boolean, footprint: { conversations: number; entries: number; bytes: number }): ForgetView => ({ session, conversations: footprint.conversations, entries: footprint.entries, bytes: footprint.bytes, done, ...extra });
  if (options.plan) return view(false, planned.footprint);
  // A standing session's own records go with it, its window's texts, shared by content, stay.
  const standing = mine.find((one) => one.key.startsWith("standing:"))?.key.slice("standing:".length);
  const index = standing !== undefined ? await seat.harness.snapshot(INDEX, standing, seat.own) : undefined;
  await seat.harness.commit(async (tx) => {
    for (const one of mine) await tx.retireDoc(KEYS, one.key);
    if (standing !== undefined && index !== undefined) {
      for (const stretch of index.stretches) {
        await tx.retireDoc(STRETCH, stretch);
        await tx.retireDoc(WINDOW, stretch);
      }
      for (const item of index.inbox) await tx.retireDoc(ITEM, item);
      await tx.retireDoc(INDEX, standing);
    }
    const note = await tx.doc(FORGETTING, session, null);
    note["conversations"] = ids.map((id) => id as number);
  }, seat.own);
  const done = await seat.harness.forget(ids, undefined, seat.own);
  await seat.harness.commit(async (tx) => tx.retireDoc(FORGETTING, session), seat.own);
  await seat.vacuum(false);
  const footprint = done.status === "forgotten" ? done.footprint : planned.footprint;
  options.log.info("A session was forgotten from its chat's database.", { user: options.user, chat: options.chat, session, conversations: footprint.conversations, entries: footprint.entries, bytes: footprint.bytes });
  return view(true, footprint);
}

/** Compacts the chat's database whole on `seat`, unless anything of the chat is at work. */
export async function compactChat(seat: Seat, options: { user: string; chat: string; working: readonly string[]; jobs: ReadonlyMap<string, string>; bytes: () => number; log: Log }): Promise<CompactView> {
  const work = await atWork(seat, await keyed(seat, options.jobs));
  if (options.working.length > 0 || work.any) return { refused: "working", sessions: [...new Set([...options.working, ...work.sessions])].sort() };
  const before = options.bytes();
  await seat.vacuum(true);
  const after = options.bytes();
  options.log.info("A chat's database was compacted.", { user: options.user, chat: options.chat, before, after });
  return { bytes: { before, after } };
}
