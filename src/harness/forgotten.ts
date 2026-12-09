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
