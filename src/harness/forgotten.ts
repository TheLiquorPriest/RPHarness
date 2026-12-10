// What the harness keeps for a session outside its chat's database, and what a forget takes of it
// there (task 4.112, `SessionsApi.forget`). Through the host's store: each session's root
// (`durable/roots`), its place in the chat's index of its sessions, a talk thread's record (its
// words), a standing session's place in the chat's list and its lead's inbox, the chat's kept turns
// that the session played, what the rules remembered at those turns where nothing another session
// stands on needs it, each job's record (its brief and its report) with its record of its spend, and the values the chat's prompt
// parts were last rendered with by its agents (their briefs, its prompt, the owner's reasons). Spend stays: the day's hours
// and the kept runs are numbers and names, and what a forgotten session cost was still spent. What the
// host was told of them (their events, their trace, their streamed text) the host takes out of its
// own keeping when it is told the forget (`TurnEvents.forgotten`). The files of the tree are the
// host's: the forget names each folder of them that holds what it took (`foldersOf`), and removes
// none. Everything here is idempotent, so a forget a kill cut does it again whole at its finish.
import { fileName } from "../agents/team";
import type { Environment } from "../contract";
import { jobSpentKey } from "../jobs/run";
import { forgetRoots } from "../durable/sessions";
import { forgetFields, type HelperRan } from "../files/preview";
import { dropKeptTurns, keptTurns } from "../prompt/memory";
import { agentFileName, TRANSCRIPTS } from "./requests";
import type { SessionListing } from "../sessions/listing";
import { forgetStanding } from "../standing/standing";
import type { StretchRan } from "../standing/api";
import { forgetMemories } from "./sessions";
import { forgetTalks } from "./talk";

/** What a forget of the chat took: its sessions and its jobs. */
export interface Taken {
  sessions: ReadonlySet<string>;
  jobs: ReadonlySet<string>;
  /** The tree's folders and files of them, which the host removes (`ForgetTaken`). */
  folders?: readonly string[];
  files?: readonly string[];
  /** The taken helpers that ran in a kept session's run, whose part values go too (`forgetFields`). */
  helpers?: readonly HelperRan[];
}

/** What reaching the host's keeping needs, and what this process keeps of a session in memory to let go of. */
export interface Keeping {
  env: Pick<Environment, "store" | "events">;
  listing: SessionListing;
  /** Lets go of every copy this process keeps of the taken sessions: their files read, their state between turns, a standing session's record; the next read finds nothing of them. */
  inProcess?: (user: string, chat: string, sessions: ReadonlySet<string>) => void;
}

/**
 * The turns whose rules' memory goes with the taken sessions: each turn they played, as the chat's
 * kept turns name it, but those at or before the turn a session that stays was forked from one of
 * them at, which that session goes on from.
 */
async function memoryTurns(keeping: Keeping, user: string, chat: string, taken: Taken): Promise<string[]> {
  const kept = await keptTurns(keeping.env.store, user, chat);
  const stood = new Set<string>();
  for (const view of (await keeping.listing.all(user, chat)) ?? []) {
    const parent = view.parent;
    if (taken.sessions.has(view.id) || parent === undefined || "owner" in parent || parent.session === undefined || parent.turn === undefined || !taken.sessions.has(parent.session)) continue;
    const of = kept.filter((one) => one.session === parent.session);
    const at = of.findIndex((one) => one.turn === parent.turn);
    for (const one of of.slice(0, at + 1)) stood.add(one.turn);
  }
  return kept.filter((one) => taken.sessions.has(one.session) && !stood.has(one.turn)).map((one) => one.turn);
}

/** Takes, or with `plan` counts, what the host's store keeps for the taken sessions and jobs; answers how many records. */
async function inStore(keeping: Keeping, user: string, chat: string, taken: Taken, plan: boolean): Promise<number> {
  const { store } = keeping.env;
  let count = await forgetMemories(store, user, chat, await memoryTurns(keeping, user, chat, taken), taken.sessions, plan);
  count += await dropKeptTurns(store, user, chat, taken.sessions, plan);
  count += await forgetTalks(store, user, chat, taken.sessions, plan);
  count += await forgetStanding(store, user, chat, taken.sessions, plan);
  count += await forgetFields(store, user, chat, taken.sessions, plan, taken.helpers ?? []);
  count += await keeping.listing.drop(user, chat, taken.sessions, plan);
  for (const job of taken.jobs) {
    // Its record of its spend first, so a forget cut between the two finds the job by its record again.
    if ((await store.get({ user }, jobSpentKey(job))) !== undefined) {
      count += 1;
      if (!plan) await store.delete({ user }, jobSpentKey(job));
    }
    if ((await store.jobs.get({ user }, job)) === undefined) continue;
    count += 1;
    if (!plan) await store.jobs.delete({ user }, job);
  }
  // The roots last: a forget cut before them finds the rest by them again.
  count += await forgetRoots(store, user, chat, taken.sessions, plan);
  return count;
}

/** Whether the host's store keeps anything for the taken sessions and jobs. */
export async function heldOutside(keeping: Keeping, user: string, chat: string, taken: Taken): Promise<boolean> {
  return (await inStore(keeping, user, chat, taken, true)) > 0;
}

/** Takes out of the host's store what it keeps for the taken sessions and jobs, then tells the host, so that it takes out what it was told of them. */
export async function takeOutside(keeping: Keeping, user: string, chat: string, taken: Taken): Promise<void> {
  keeping.inProcess?.(user, chat, taken.sessions);
  await inStore(keeping, user, chat, taken, false);
  await keeping.env.events.forgotten?.({ user, chat }, { sessions: [...taken.sessions], jobs: [...taken.jobs], folders: [...(taken.folders ?? [])], files: [...(taken.files ?? [])] });
}

/** Each folder of the tree the taken sessions keep their files in, by the path the host's files port gives for it, each once: only one that is there and holds files (a standing session's or a job's, whose agents wrote in the folders of the runs that woke them, may have none). */
export async function foldersOf(files: Environment["files"], user: string, chat: string, sessions: ReadonlySet<string>): Promise<string[]> {
  const out = new Set<string>();
  for (const session of sessions) {
    const folder = (await files.places({ user, chat, session })).session;
    if (!out.has(folder) && (await holdsFiles(files, { user, chat, session }, folder))) out.add(folder);
  }
  return [...out];
}

/** Whether a folder of the tree is there and holds a file, however deep. */
async function holdsFiles(files: Environment["files"], at: { user: string; chat: string; session: string }, folder: string): Promise<boolean> {
  const found = await files.find(at, { by: "glob", path: folder, pattern: "**/*", limit: Number.POSITIVE_INFINITY });
  return found.status === "found" && found.hits.some((hit) => hit.type === "file");
}

/** One writer of files in a run's folder, as the harness recorded it: the run's folder, the name its files there begin with (`agentFileName`), and the session it belongs to. */
export interface FolderWriter {
  folder: string;
  name: string;
  session: string;
}

/** Where an agent's files under a run's folder lie, by what it wrote them as: its transcripts and kept requests, its saved reads and its gap checks' evidence. */
const QUERIES = "queries/";
const GAP_CHECKS = "gap-check-";
/** Where an answer kept whole lies under a run's folder, by its call's id (`fileName`): a helper's answer to its caller, a task's answers, a clipped or rescued answer and its pictures. */
const ANSWERS = ["cache/answers/", "cache/task/", "cache/results/"] as const;

/**
 * Every writer of files in a run's folder the chat's records name: each agent session's agent by
 * what its start says (`AgentStart`: its definition, its handle, the run it ran in), and each
 * standing session's stretch by what its record says (`StretchRan`).
 */
export async function writersOf(files: Environment["files"], user: string, chat: string, starts: readonly (AgentStart & { session: string })[], stretches: readonly { session: string; definition: string; ran: StretchRan }[]): Promise<FolderWriter[]> {
  const folderOf = async (ran: { session: string; turn?: string }): Promise<string> => {
    const places = await files.places({ user, chat, session: ran.session, ...(ran.turn !== undefined ? { turn: ran.turn } : {}) });
    return places.turn ?? places.session;
  };
  const out: FolderWriter[] = [];
  for (const start of starts) {
    if (start.agent === undefined || start.handle === undefined || start.ranIn === undefined) continue;
    out.push({ folder: await folderOf(start.ranIn), name: agentFileName({ id: start.handle, definition: start.agent }), session: start.session });
  }
  for (const one of stretches) out.push({ folder: await folderOf(one.ran), name: agentFileName({ id: one.ran.handle, definition: one.definition }), session: one.session });
  return out;
}

/** The name of the agent a gap check's evidence says ran it (`GapCheck.by`), as its files are named; none where it cannot be read. */
async function gapCheckBy(files: Environment["files"], at: { user: string; chat: string; session: string }, path: string): Promise<string | undefined> {
  const read = await files.read(at, path);
  if (read.status !== "read") return undefined;
  try {
    const by = (JSON.parse(read.text) as { by?: { id?: unknown; definition?: unknown } }).by;
    return typeof by?.id === "string" && typeof by.definition === "string" ? agentFileName({ id: by.id, definition: by.definition }) : undefined;
  } catch {
    return undefined;
  }
}

/** The run's folder a file under `under` of it lies in. */
function folderOfFile(path: string, under: string): string {
  return path.slice(0, path.lastIndexOf(`/${under}`) + 1);
}

/**
 * The files of the taken sessions' agents in folders that stay, named by who wrote them as the
 * harness recorded it, never by the shape of a name alone: each taken writer's transcripts and kept
 * requests, saved reads and gap checks' evidence in its run's folder. Where a writer that stays
 * writes there under the same name, none of them is named and the folder is given as
 * `unattributed`; so is each folder holding what an earlier build's standing session may have
 * written there, which no record of the session names (`legacy`: its definition and handle).
 */
export async function attributedFiles(files: Environment["files"], user: string, chat: string, writers: readonly FolderWriter[], taken: ReadonlySet<string>, folders: readonly string[], legacy: readonly { definition: string; handle: string }[]): Promise<{ files: string[]; unattributed: string[] }> {
  const [first] = taken;
  if (first === undefined) return { files: [], unattributed: [] };
  const at = { user, chat, session: first };
  const inTaken = (path: string): boolean => folders.some((one) => path.startsWith(one));
  const named = new Set<string>();
  const unsure = new Set<string>();
  for (const writer of writers) {
    if (!taken.has(writer.session) || inTaken(writer.folder)) continue;
    if (writers.some((other) => other.folder === writer.folder && other.name === writer.name && !taken.has(other.session))) {
      unsure.add(writer.folder);
      continue;
    }
    for (const under of [TRANSCRIPTS, QUERIES]) {
      const found = await files.find(at, { by: "list", path: `${writer.folder}${under}`, limit: Number.POSITIVE_INFINITY });
      if (found.status !== "found") continue;
      for (const hit of found.hits) {
        if (hit.type !== "file") continue;
        const base = hit.path.slice(hit.path.lastIndexOf("/") + 1);
        if (base.startsWith(`${writer.name}.`) || (under === QUERIES && base.startsWith(GAP_CHECKS) && (await gapCheckBy(files, at, hit.path)) === writer.name)) named.add(hit.path);
      }
    }
  }
  if (legacy.length > 0) {
    const shapes = legacy.map(({ definition, handle }) => new RegExp(`^${agentFileName({ id: handle, definition })}(-[0-9]+)?\\.`));
    for (const under of [TRANSCRIPTS, QUERIES]) {
      const found = await files.find(at, { by: "glob", pattern: `**/${under}*`, limit: Number.POSITIVE_INFINITY });
      if (found.status !== "found") continue;
      for (const hit of found.hits) {
        if (hit.type !== "file" || inTaken(hit.path) || named.has(hit.path)) continue;
        if (shapes.some((shape) => shape.test(hit.path.slice(hit.path.lastIndexOf("/") + 1)))) unsure.add(folderOfFile(hit.path, under));
      }
    }
  }
  return { files: [...named].sort(), unattributed: [...unsure].sort() };
}

/**
 * Each file of the tree that keeps an answer to one of the calls of what the forget takes
 * (`taken`), outside the named folders: an answer kept whole is written in the turn folder of the
 * run its caller was a piece of, by the caller's call id, so a standing session's call answered in
 * another session's run lies in that session's folder. One whose call is also a call of a
 * conversation that stays (`kept`: a fork of what is taken stands on its calls) is not named, and
 * its folder is given as `unattributed`.
 */
export async function answersOfCalls(files: Environment["files"], user: string, chat: string, session: string, taken: readonly string[], kept: ReadonlySet<string>, folders: readonly string[]): Promise<{ files: string[]; unattributed: string[] }> {
  if (taken.length === 0) return { files: [], unattributed: [] };
  const ids = [...new Set(taken)].map((id) => ({ id, name: fileName(id) }));
  const callOf = (base: string): string | undefined => ids.find(({ name }) => base === `${name}.md` || base.startsWith(`${name}.rescued.`) || base.startsWith(`${name}.picture-`))?.id;
  const named = new Set<string>();
  const unsure = new Set<string>();
  for (const under of ANSWERS) {
    const found = await files.find({ user, chat, session }, { by: "glob", pattern: `**/${under}*`, limit: Number.POSITIVE_INFINITY });
    if (found.status !== "found") continue;
    for (const hit of found.hits) {
      if (hit.type !== "file" || folders.some((folder) => hit.path.startsWith(folder))) continue;
      const call = callOf(hit.path.slice(hit.path.lastIndexOf("/") + 1));
      if (call === undefined) continue;
      if (kept.has(call)) unsure.add(folderOfFile(hit.path, under));
      else named.add(hit.path);
    }
  }
  return { files: [...named].sort(), unattributed: [...unsure].sort() };
}

/**
 * What is a staying session's stays, wherever it lies. Of the folders the forget would name whole
 * and the files it would name: a folder is named whole only where every file in it is what the
 * forget takes; otherwise its files are named one by one, and the folder is left. A file is a staying
 * session's where a writer of a session that stays wrote it, as the records say (its transcripts and
 * kept requests, saved reads and gap checks' evidence in its run's folder: `FolderWriter`), or where
 * it keeps whole the answer to a call of a conversation that stays (`kept`, by call id). Where a
 * writer that stays and a taken one write under one name in one folder, neither's files there are
 * named and that folder is given as `unattributed`.
 */
export async function stayingSplit(files: Environment["files"], at: { user: string; chat: string; session: string }, writers: readonly FolderWriter[], taken: ReadonlySet<string>, kept: ReadonlySet<string>, tree: { folders: readonly string[]; files: readonly string[] }): Promise<{ folders: string[]; files: string[]; unattributed: string[] }> {
  const staying = writers.filter((writer) => !taken.has(writer.session));
  const shared = new Set(staying.filter((writer) => writers.some((other) => other.folder === writer.folder && other.name === writer.name && taken.has(other.session))).map((writer) => `${writer.folder}\u0000${writer.name}`));
  const keptNames = [...kept].map((id) => fileName(id));
  const unsure = new Set<string>();
  const stays = async (path: string): Promise<boolean> => {
    const base = path.slice(path.lastIndexOf("/") + 1);
    for (const under of [TRANSCRIPTS, QUERIES]) {
      if (!path.includes(`/${under}`)) continue;
      const folder = folderOfFile(path, under);
      const by = under === QUERIES && base.startsWith(GAP_CHECKS) ? await gapCheckBy(files, at, path) : undefined;
      const writer = staying.find((one) => one.folder === folder && (by !== undefined ? by === one.name : base.startsWith(`${one.name}.`)));
      if (writer === undefined) continue;
      if (shared.has(`${writer.folder}\u0000${writer.name}`)) unsure.add(folder);
      return true;
    }
    for (const under of ANSWERS) if (path.includes(`/${under}`) && keptNames.some((name) => base === `${name}.md` || base.startsWith(`${name}.rescued.`) || base.startsWith(`${name}.picture-`))) return true;
    return false;
  };
  const outFolders: string[] = [];
  const outFiles: string[] = [];
  for (const folder of tree.folders) {
    const every = await files.find(at, { by: "glob", pattern: "**/*", path: folder, limit: Number.POSITIVE_INFINITY });
    const inside = every.status === "found" ? every.hits.filter((hit) => hit.type === "file").map((hit) => hit.path) : [];
    const theirs: string[] = [];
    for (const path of inside) if (!(await stays(path))) theirs.push(path);
    if (theirs.length === inside.length) outFolders.push(folder);
    else outFiles.push(...theirs);
  }
  for (const path of tree.files) if (!(await stays(path))) outFiles.push(path);
  return { folders: outFolders, files: outFiles.sort(), unattributed: [...unsure].sort() };
}

/** What a run's agent session says of itself at its start: its definition, its handle in that run, and the session and turn of the run that started it. */
export interface AgentStart {
  agent?: string;
  handle?: string;
  /** The session and turn of the run it ran in, whose turn folder holds its files. */
  ranIn?: { session: string; turn?: string };
}

/** Who a window's files name: its members as written (`@<key>` or a definition's name) and the writers of its lines. */
async function windowNames(files: Environment["files"], at: { user: string; chat: string; session: string }, folder: string): Promise<{ members: string[]; writers: string[] }> {
  const members: string[] = [];
  const writers: string[] = [];
  for (const file of ["record.jsonl", "said.jsonl", "versions.jsonl"]) {
    const read = await files.read(at, `${folder}${file}`);
    if (read.status !== "read") continue;
    for (const raw of read.text.split("\n")) {
      if (raw.trim() === "") continue;
      let line: Record<string, unknown>;
      try {
        line = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        continue;
      }
      for (const field of ["by", "from"]) if (typeof line[field] === "string") writers.push(line[field] as string);
      if (typeof line["owner"] === "string") members.push(line["owner"]);
      for (const field of ["writers", "readers"]) if (Array.isArray(line[field])) for (const one of line[field] as unknown[]) if (typeof one === "string") members.push(one);
      if (Array.isArray(line["add"])) for (const one of line["add"] as unknown[]) if (typeof one === "object" && one !== null && typeof (one as { who?: unknown }).who === "string") members.push((one as { who: string }).who);
    }
  }
  return { members, writers };
}

/**
 * What is shared with a session that stays, stays whole. A window goes whole only where every
 * member it names is the key of a forgotten session and every line in it was written by a
 * forgotten session; a member named by a definition's name is open to every agent of it in the
 * chat, so such a window is the chat's own and stays. Within a taken folder, a key that is not a
 * kept standing session's is the folder's own session's (its lead's, its helpers'); everyone (`*`)
 * is the turn's own. A taken folder that holds a window that stays is not named whole: every other
 * file of it is named instead. A chat-level window (`Places.windows`) goes whole only where every
 * member and every writer is a taken standing session's key. Answers the folders and files to name.
 */
export async function windowsOf(files: Environment["files"], user: string, chat: string, session: string, folders: readonly string[], keptKeys: ReadonlySet<string>, takenKeys: ReadonlySet<string>): Promise<{ folders: string[]; files: string[] }> {
  const at = { user, chat, session };
  const outFolders: string[] = [];
  const outFiles: string[] = [];
  const keptIn = (names: { members: string[]; writers: string[] }): boolean =>
    names.members.some((one) => one !== "*" && (!one.startsWith("@") || keptKeys.has(one.slice(1)))) || names.writers.some((one) => keptKeys.has(one));
  for (const folder of folders) {
    const found = await files.find(at, { by: "glob", pattern: "**/windows/*/record.jsonl", path: folder, limit: Number.POSITIVE_INFINITY });
    const staying: string[] = [];
    if (found.status === "found") {
      for (const hit of found.hits) {
        const window = hit.path.slice(0, hit.path.length - "record.jsonl".length);
        if (keptIn(await windowNames(files, at, window))) staying.push(window);
      }
    }
    if (staying.length === 0) {
      outFolders.push(folder);
      continue;
    }
    const every = await files.find(at, { by: "glob", pattern: "**/*", path: folder, limit: Number.POSITIVE_INFINITY });
    if (every.status === "found") for (const hit of every.hits) if (hit.type === "file" && !staying.some((window) => hit.path.startsWith(window))) outFiles.push(hit.path);
  }
  const chatWindows = (await files.places(at)).windows;
  if (chatWindows !== undefined && takenKeys.size > 0) {
    const found = await files.find(at, { by: "glob", pattern: "*/record.jsonl", path: chatWindows, limit: Number.POSITIVE_INFINITY });
    if (found.status === "found") {
      for (const hit of found.hits) {
        const window = hit.path.slice(0, hit.path.length - "record.jsonl".length);
        const names = await windowNames(files, at, window);
        const ours = (one: string): boolean => takenKeys.has(one.startsWith("@") ? one.slice(1) : one);
        if (names.members.length > 0 && names.members.every(ours) && names.writers.every(ours)) outFolders.push(window);
      }
    }
  }
  return { folders: outFolders, files: outFiles.sort() };
}
