// What the harness keeps for a session outside its chat's database, and what a forget takes of it
// there (task 4.112, `SessionsApi.forget`). Through the host's store: each session's root
// (`durable/roots`), its place in the chat's index of its sessions, a talk thread's record (its
// words), a standing session's place in the chat's list and its lead's inbox, the chat's kept turns
// that the session played, what the rules remembered at those turns where nothing another session
// stands on needs it, each job's record (its brief and its report), and the values the chat's prompt
// parts were last rendered with by its agents (their briefs, its prompt, the owner's reasons). Spend stays: the day's hours
// and the kept runs are numbers and names, and what a forgotten session cost was still spent. What the
// host was told of them (their events, their trace, their streamed text) the host takes out of its
// own keeping when it is told the forget (`TurnEvents.forgotten`). The files of the tree are the
// host's: the forget names each folder of them that holds what it took (`foldersOf`), and removes
// none. Everything here is idempotent, so a forget a kill cut does it again whole at its finish.
import { fileName } from "../agents/team";
import type { Environment } from "../contract";
import { forgetRoots } from "../durable/sessions";
import { forgetFields, type HelperRan } from "../files/preview";
import { dropKeptTurns, keptTurns } from "../prompt/memory";
import { agentFileName, TRANSCRIPTS } from "./requests";
import type { SessionListing } from "../sessions/listing";
import { forgetStanding, standingAgentsOf } from "../standing/standing";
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

/** Each folder of the tree the taken sessions keep their files in, by the path the host's files port gives for it, each once. */
export async function foldersOf(files: Environment["files"], user: string, chat: string, sessions: ReadonlySet<string>): Promise<string[]> {
  const out = new Set<string>();
  for (const session of sessions) out.add((await files.places({ user, chat, session })).session);
  return [...out];
}

/**
 * Each file of the tree that belongs to the taken sessions and lies in a folder that stays: a
 * standing session's stretch is a piece of the run that woke it, so what its agent did, its
 * transcript and its kept requests, is written in that run's turn folder, a session's that stays
 * (`transcripts/<definition>-<handle>…`). Found before anything is taken, by its name, in every
 * transcripts folder of the chat; none under a folder the forget names already.
 */
export async function filesOf(env: Pick<Environment, "files" | "store">, user: string, chat: string, sessions: ReadonlySet<string>, folders: readonly string[]): Promise<string[]> {
  const agents = await standingAgentsOf(env.store, user, chat, sessions);
  const [first] = sessions;
  if (agents.length === 0 || first === undefined) return [];
  const names = agents.map(({ definition, handle }) => new RegExp(`^${`${definition}-${handle}`.replace(/[^A-Za-z0-9_-]/g, "-")}(-[0-9]+)?\\.`));
  const hits = [];
  for (const under of [TRANSCRIPTS, "queries/"]) {
    const found = await env.files.find({ user, chat, session: first }, { by: "glob", pattern: `**/${under}*`, limit: Number.POSITIVE_INFINITY });
    if (found.status === "found") hits.push(...found.hits);
  }
  return hits
    .filter((hit) => hit.type === "file" && !folders.some((folder) => hit.path.startsWith(folder)))
    .filter((hit) => names.some((name) => name.test(hit.path.slice(hit.path.lastIndexOf("/") + 1))))
    .map((hit) => hit.path)
    .sort();
}

/**
 * Each file of the tree that keeps an answer to one of `callIds`, outside the named folders: an
 * agent's answer kept whole is written in the turn folder of the run its caller was a piece of,
 * by the caller's call id (`cache/answers/<call>.md`), so a standing session's call answered in
 * another session's run lies in that session's folder.
 */
export async function answersOfCalls(files: Environment["files"], user: string, chat: string, session: string, callIds: readonly string[], folders: readonly string[]): Promise<string[]> {
  if (callIds.length === 0) return [];
  const names = new Set(callIds.map((id) => `${fileName(id)}.md`));
  const found = await files.find({ user, chat, session }, { by: "glob", pattern: "**/cache/answers/*", limit: Number.POSITIVE_INFINITY });
  if (found.status !== "found") return [];
  return found.hits.filter((hit) => hit.type === "file" && !folders.some((folder) => hit.path.startsWith(folder)) && names.has(hit.path.slice(hit.path.lastIndexOf("/") + 1))).map((hit) => hit.path).sort();
}

/** What a run's agent session says of itself at its start: its definition, its handle in that run, and the session and turn of the run that started it. */
export interface AgentStart {
  agent?: string;
  handle?: string;
  /** The session and turn of the run it ran in, whose turn folder holds its files. */
  ranIn?: { session: string; turn?: string };
}

/**
 * The files of the taken agents' sessions that lie in the turn folder of the run that started them,
 * where that folder is a session's that stays: each agent's transcripts and requests
 * (`transcripts/<definition>-<handle>…`) and its saved reads (`queries/<definition>-<handle>.…`).
 * A helper is its starter's: a standing session's helper ran in the run that woke it. Found by what
 * each session's start says of it (`AgentStart`); none under a folder the forget names already.
 */
export async function agentFilesOf(files: Environment["files"], user: string, chat: string, starts: readonly AgentStart[], folders: readonly string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const start of starts) {
    const ran = start.ranIn;
    if (start.agent === undefined || start.handle === undefined || ran?.turn === undefined) continue;
    const at = { user, chat, session: ran.session, turn: ran.turn };
    const folder = (await files.places(at)).turn;
    if (folder === undefined || folders.some((one) => folder.startsWith(one))) continue;
    const name = agentFileName({ id: start.handle, definition: start.agent });
    for (const under of [TRANSCRIPTS, "queries/"]) {
      const found = await files.find(at, { by: "list", path: `${folder}${under}`, limit: Number.POSITIVE_INFINITY });
      if (found.status !== "found") continue;
      for (const hit of found.hits) if (hit.type === "file" && hit.path.slice(hit.path.lastIndexOf("/") + 1).startsWith(`${name}.`)) out.add(hit.path);
    }
  }
  return [...out].sort();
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
