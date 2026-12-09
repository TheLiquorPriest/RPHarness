// What RPH tells the folder host (Appendix A `TurnEvents`), kept as lines of
// `host/chats/<chat>/events.jsonl` (a job of no chat's in its user's own records). The folder host has no views of its own to attach, so it
// resolves no attachment and only keeps the list, with the purpose named for it; a preview's list
// it does not keep, since nobody was given it. Dropping an agent's writes puts back each file
// that agent wrote this turn, as it was before the agent's first write, unless someone changed the
// file after the agent's last write; such a file is kept, and the record says so.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { Clock, RunScope, Scope, TurnEvents } from "../../contract/index";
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
  async function keep(scope: RunScope, kind: string, fields: Record<string, unknown>): Promise<void> {
    await site.disk.append(eventsPath(site, scope), `${JSON.stringify({ at: clock.now(), scope, kind, ...fields })}\n`);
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

    async dropStaged(scope, agent) {
      site.check(scope);
      const { restored, kept } = scope.turn === undefined ? { restored: [], kept: [] } : await putBack(site, scope, scope.turn, (line) => line.agent.id === agent.id);
      await keep(scope, "dropStaged", { agent, restored, kept });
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

/**
 * Puts back what the journal of a turn says agents wrote there, of the writes `which` picks: each
 * file as it was before the first of them, unless someone changed it after the last, when it is kept.
 */
export async function putBack(site: Site, scope: Scope, turn: string, which: (line: JournalLine) => boolean): Promise<{ restored: string[]; kept: string[] }> {
  const restored: string[] = [];
  const kept: string[] = [];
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
    const lookup = await locate(site.disk, loc, path);
    if (!lookup.ok) {
      kept.push(path);
      continue;
    }
    const at = lookup.at;
    const done = await site.disk.one(at.disk, async () => {
      const data = at.is === "file" ? await site.disk.bytes(at.disk) : undefined;
      const now = data === undefined ? null : sha256(data);
      if (now !== w.after) return false;
      if (w.before === null) await site.disk.remove(at.disk, true);
      else await site.disk.replace(at.disk, w.before);
      return true;
    });
    (done ? restored : kept).push(path);
  }
  return { restored, kept };
}
