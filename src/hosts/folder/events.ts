// What RPH tells the folder host (Appendix A `TurnEvents`), kept as lines of
// `host/chats/<chat>/events.jsonl` (a job of no chat's in its user's own records). The folder host has no views of its own to attach, so it
// resolves no attachment and only keeps the list, with the purpose named for it; a preview's list
// it does not keep, since nobody was given it. Dropping an agent's writes puts back each file
// that agent wrote this turn, as it was before the agent's first write, unless someone changed the
// file after the agent's last write; such a file is kept, and the record says so.
//
// A forget of sessions of a chat (`forgotten`) takes out of the host's own files every record of them
// it was told or traced: their lines and their jobs' lines of `events.jsonl` and `trace.jsonl`, the
// streamed text of each run those lines name (`deltas/<run>.jsonl`), and each session's folder of
// its own records (`sessions/<session>/`, its list of tools). `events.jsonl` and `trace.jsonl` are
// logs that only grow: each is written again whole without those lines (`HostDisk.replace`), in the
// file's turn among the lines appended to it (`HostDisk.one`), so no line is lost between. The job records are
// the store's, which the forget takes out through it. Its own records of the turns they played go too
// (the prompt it was given for each, and where the turn found it), whoever else's lines name the turn,
// with the lines of their agents' writes there; and the folders and files of the tree the forget
// names, exactly those.

import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import type { Clock, RunScope, Scope, TurnEvents } from "../../contract/index";
import type { Turn } from "../disk";
import type { Appender } from "./disk";
import { readLines, safeId, sha256 } from "./disk";
import { journalPath } from "./files";
import type { JournalLine } from "./shape";
import { journalLine } from "./shape";
import type { Site } from "./site";
import { deltasPath, tracePath } from "./trace";
import { locate } from "./view";

/** Where a run's events are kept: its chat's records, or its user's for a job of no chat. */
export function eventsPath(site: Site, scope: RunScope): string {
  return join(site.recordsOf(scope), "events.jsonl");
}

/** The kinds of line only a turn tells, of its own session: the session that played the turn. */
const TURN_OWN = new Set(["intent", "released", "ended"]);
/** A turn's own records, which are its session's: the prompt the host was given for it, and where the turn found it in that prompt. */
const TURN_OWN_FILES = ["prompt.json", "located.json"];

/** Whether a line of the host's events or trace is of the forgotten sessions or jobs: by the session its scope names, or by the job it tells of. */
function ofForgotten(value: unknown, sessions: ReadonlySet<string>, jobs: ReadonlySet<string>): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { scope, job, event } = value as { scope?: { session?: unknown }; job?: { id?: unknown }; event?: { job?: { id?: unknown } } };
  if (typeof scope?.session === "string" && sessions.has(scope.session)) return true;
  const id = job?.id ?? event?.job?.id;
  return typeof id === "string" && jobs.has(id);
}

export function folderEvents(site: Site, clock: Clock, appender: Appender): TurnEvents {
  const disk = site.disk;
  /** Removes a file in its turn; nothing there is no failure. */
  const removeFile = (path: string): Promise<void> => disk.one(path, () => disk.remove(path, true));

  /** Keeps an event in the order told: in the file's turn taken now, or in `turn`, taken by its door. */
  async function keep(scope: RunScope, kind: string, fields: Record<string, unknown>, turn?: Turn): Promise<void> {
    await appender.append(eventsPath(site, scope), { at: clock.now(), scope, kind, ...fields }, turn);
  }

  return {
    intent: (scope, text) => keep(scope, "intent", { text }),

    async attachments(scope, agent, refs, moment) {
      if (moment.preview === true) return [];
      await keep(scope, "attachments", { agent, refs: refs.map((r) => ({ ref: r.ref, from: r.from, own: r.own })), ...(moment.purpose !== undefined ? { purpose: moment.purpose } : {}) });
      return [];
    },

    consent: (scope, grant) => keep(scope, "consent", { grant }),

    gapCheck: (scope, check) => keep(scope, "gapCheck", { check }),

    dropStaged(scope, agent) {
      // Its files and its event take their turns in the place it was asked in.
      return site.disk.inOrder(async (place) => {
        site.check(scope);
        const plan = scope.turn === undefined ? { back: [], paths: [] } : await backPlan(site, scope, scope.turn, (line) => line.agent.id === agent.id);
        const [event, ...back] = await place.turns([eventsPath(site, scope), ...plan.back.map((b) => b.disk)]);
        const { restored, kept } = await putBack(site, plan, back);
        await keep(scope, "dropStaged", { agent, restored, kept }, event);
      });
    },

    ruleFired: (scope, firing) => keep(scope, "ruleFired", { firing }),

    // A folder keeps every suggestion it is handed: it has no list of open ones to fill.
    suggestion: async (scope, agent, suggestion) => {
      const id = randomUUID();
      await keep(scope, "suggestion", { id, agent, suggestion });
      return { kept: true, id };
    },

    released: (scope, release) => keep(scope, "released", { release }),

    ended: (scope, outcome) => keep(scope, "ended", { outcome }),

    job: (scope, job) => keep(scope, "job", { job }),

    picture: (scope, picture) => keep(scope, "picture", { picture }),

    async forgotten(scope, taken) {
      const first = taken.sessions[0];
      if (first === undefined) return;
      const at = { ...scope, session: first };
      site.check(at);
      const sessions = new Set(taken.sessions);
      const jobs = new Set(taken.jobs);
      const records = site.chatRecords(scope.chat);
      const told = await appender.rewrite(eventsPath(site, at), (value) => !ofForgotten(value, sessions, jobs));
      const traced = await appender.rewrite(tracePath(site, at), (value) => !ofForgotten(value, sessions, jobs));
      const runs = new Set(traced.flatMap((value) => (typeof value === "object" && value !== null && typeof (value as { run?: unknown }).run === "string" ? [(value as { run: string }).run] : [])));
      for (const run of runs) await removeFile(deltasPath(site, at, run));
      for (const session of sessions) await disk.removeFolder(join(records, "sessions", safeId("session", session)));
      // Its own records of their turns. A turn no line that stays names goes whole. A turn a taken session played (its `intent`, `released` or `ended` is a taken session's, and none that stays has one) has its own records go, whoever else's lines name it: the prompt it was given and where it found it. Of the journal of the agents' writes in a turn, what an agent of a session that stays wrote stays, known by that session's lines naming the turn; a taken session's agent's go.
      const turnOf = (value: unknown): string | undefined => {
        const turn = typeof value === "object" && value !== null ? (value as { scope?: { turn?: unknown } }).scope?.turn : undefined;
        return typeof turn === "string" ? turn : undefined;
      };
      const played = (value: unknown): boolean => TURN_OWN.has(String((value as { kind?: unknown }).kind));
      const agentOf = (value: unknown): string | undefined => {
        const id = typeof value === "object" && value !== null ? (value as { agent?: { id?: unknown } }).agent?.id : undefined;
        return typeof id === "string" ? id : undefined;
      };
      const remaining = await readLines(disk, eventsPath(site, at));
      for (const turn of new Set(told.flatMap((value) => turnOf(value) ?? []))) {
        const folder = site.turnRecords(scope.chat, turn);
        const staying = remaining.filter((value) => turnOf(value) === turn);
        if (staying.length === 0) {
          await disk.removeFolder(folder);
          continue;
        }
        const takenLines = told.filter((value) => turnOf(value) === turn);
        const own = takenLines.some(played) && !staying.some(played);
        if (own) for (const name of TURN_OWN_FILES) await removeFile(join(folder, name));
        const kept = new Set(staying.flatMap((value) => agentOf(value) ?? []));
        const takenAgents = new Set(takenLines.flatMap((value) => agentOf(value) ?? []));
        await appender.rewrite(journalPath(site, scope.chat, turn), (value) => {
          const id = agentOf(value);
          return id !== undefined && kept.has(id) ? true : own ? false : id === undefined || !takenAgents.has(id);
        });
      }
      // The tree: exactly the folders and files the forget named, each inside the chat's folder.
      const base = await site.chatFolder(at);
      const inside = (path: string): string | undefined => {
        const full = resolve(base, path);
        return full.startsWith(`${base}${sep}`) ? full : undefined;
      };
      for (const folder of taken.folders) {
        const full = inside(folder);
        if (full !== undefined) await disk.removeFolder(full);
      }
      for (const file of taken.files) {
        const full = inside(file);
        if (full !== undefined) await removeFile(full);
      }
    },
  };
}

/** What a put back puts back: each file found, with its text before the first write and its hash after the last; and every path the journal names, in its order (one found nowhere a write may go is kept). */
export interface BackPlan {
  back: { path: string; disk: string; is: "file" | "folder" | "none"; before: string | Uint8Array | null; after: string | null }[];
  paths: string[];
}

/**
 * What the journal of a turn says agents wrote there, of the writes `which` picks, each file found
 * where it is now; nothing is changed. `putBack` puts it back in the files' turns.
 */
export async function backPlan(site: Site, scope: Scope, turn: string, which: (line: JournalLine) => boolean): Promise<BackPlan> {
  const plan: BackPlan = { back: [], paths: [] };
  const journal = journalPath(site, scope.chat, turn);
  const writes = new Map<string, { before: string | Uint8Array | null; after: string | null }>();
  for (const [i, raw] of (await readLines(site.disk, journal)).entries()) {
    const line = journalLine(`${journal} line ${i + 1}`, raw);
    if (!which(line)) continue;
    const seen = writes.get(line.path);
    // Bytes that were no text are kept in base64, and put back as the bytes they were.
    if (seen === undefined) writes.set(line.path, { before: line.base64 === true && line.before !== null ? Buffer.from(line.before, "base64") : line.before, after: line.after });
    else seen.after = line.after;
  }
  const loc = await site.location(scope);
  for (const [path, w] of writes) {
    plan.paths.push(path);
    const lookup = await locate(site.disk, loc, path);
    if (lookup.ok) plan.back.push({ path, disk: lookup.at.disk, is: lookup.at.is, before: w.before, after: w.after });
  }
  return plan;
}

/** Puts back each file of `plan` in its turn (`turns`, one for each of `plan.back`, in order) as it was before the first write, unless someone changed it after the last, when it is kept. */
export async function putBack(site: Site, plan: BackPlan, turns: readonly Turn[]): Promise<{ restored: string[]; kept: string[] }> {
  const done = new Set<string>();
  for (const [i, w] of plan.back.entries()) {
    const back = await turns[i]!.run(async () => {
      const data = w.is === "file" ? await site.disk.bytes(w.disk) : undefined;
      const now = data === undefined ? null : sha256(data);
      if (now !== w.after) return false;
      if (w.before === null) await site.disk.remove(w.disk, true);
      else await site.disk.replace(w.disk, w.before);
      return true;
    });
    if (back) done.add(w.path);
  }
  return { restored: plan.paths.filter((path) => done.has(path)), kept: plan.paths.filter((path) => !done.has(path)) };
}
