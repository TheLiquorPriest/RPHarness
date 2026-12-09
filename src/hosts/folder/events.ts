// What RPH tells the folder host (Appendix A `TurnEvents`), kept as lines of
// `host/chats/<chat>/events.jsonl` (a job of no chat's in its user's own records). The folder host has no views of its own to attach, so it
// resolves no attachment and only keeps the list, with the purpose named for it; a preview's list
// it does not keep, since nobody was given it. Dropping an agent's writes puts back each file
// that agent wrote this turn, as it was before the agent's first write, unless someone changed the
// file after the agent's last write; such a file is kept, and the record says so.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Clock, RunScope, Scope, TurnEvents } from "../../contract/index";
import type { Turn } from "../disk";
import { readLines, sha256 } from "./disk";
import { journalPath } from "./files";
import type { JournalLine } from "./shape";
import { journalLine } from "./shape";
import type { Site } from "./site";
import { locate } from "./view";

/** Where a run's events are kept: its chat's records, or its user's for a job of no chat. */
export function eventsPath(site: Site, scope: RunScope): string {
  return join(site.recordsOf(scope), "events.jsonl");
}

export function folderEvents(site: Site, clock: Clock): TurnEvents {
  /** Keeps an event in the order told: in the file's turn taken now, or in `turn`, taken by its door. */
  async function keep(scope: RunScope, kind: string, fields: Record<string, unknown>, turn?: Turn): Promise<void> {
    const path = eventsPath(site, scope);
    const append = () => site.disk.append(path, `${JSON.stringify({ at: clock.now(), scope, kind, ...fields })}\n`);
    await (turn !== undefined ? turn.run(append) : site.disk.one(path, append));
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
