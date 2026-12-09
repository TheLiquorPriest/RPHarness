// The user's permissions per lane (§6.8 l.765): `host/permissions.json` gives each lane Auto,
// Confirm or Never, by chat, `*` for every chat (and for a job of no chat), a chat's own entry first:
//
//   { "*": { "world": "confirm", "external": "never" }, "<chat>": { "world": "auto" } }
//
// A lane it names nowhere is Auto (Appendix D.1). A Confirm is kept by writing its question to
// `asks/<name>.json` in the chat's records (the host's own folder for a run of no chat), its name a
// digest of RPH's id of it (`questionFile`), the id inside; the host's own way of answering (its
// command line, `rph-folder answer <id>`, or a test) writes `answers/<name>.json` beside it, `{ "go": true }` or `{ "go": false, "reason": "…" }`, which the
// process that keeps the question reads as it comes and hands to the harness (`answering`). A
// question settled (answered, or taken down) is removed with its answer. A question told again (a
// restart) is the one question, and is looked for again.

import { join } from "node:path";
import type { ApprovalAnswer, ApprovalsPort, Harness, LanePermission, Log, RunScope } from "../../contract/index";
import { isRecord } from "../../contract/json";
import { readJson, sha256, writeJson } from "./disk";
import type { Site } from "./site";

/** How often an answer is looked for. */
const LOOK_MS = 100;

const PERMISSIONS: readonly LanePermission[] = ["auto", "confirm", "never"];

/** The folder a run's questions are asked in: its chat's records, or the host's own for a run of no chat; the scope checked first. */
export function asksBase(site: Site, scope: RunScope): string {
  if (scope.chat === undefined) {
    site.serves(scope);
    return site.host;
  }
  site.check(scope);
  return site.chatRecords(scope.chat);
}

/** The folder host's questions: its port, and the means to hand the answers it finds to a harness. */
export interface FolderApprovals extends ApprovalsPort {
  /** Hands each answer found beside a question this process keeps to `harness`, from now on: what reads a question's answer and delivers it. */
  answering(harness: Pick<Harness, "approvals">): void;
}

/** The name a question's files are kept under: a digest of its id, which may be longer than a file's name. */
export function questionFile(id: string): string {
  return sha256(id).slice(0, 32);
}

export function folderApprovals(site: Site, log: Log): FolderApprovals {
  let deliver: Pick<Harness, "approvals"> | undefined;
  /** The questions this process looks for an answer to, by id. */
  const looking = new Set<string>();
  /** Looks for the answer to a question until it is settled, and hands what it finds to the harness. */
  const look = async (base: string, user: string, id: string): Promise<void> => {
    const answered = join(base, "answers", `${questionFile(id)}.json`);
    while (looking.has(id)) {
      const raw: unknown = await readJson(site.disk, answered);
      if (isRecord(raw) && typeof raw.go === "boolean" && deliver !== undefined) {
        const said: ApprovalAnswer = raw.go ? { go: true } : { go: false, ...(typeof raw.reason === "string" && raw.reason.trim() !== "" ? { reason: raw.reason } : {}) };
        await site.disk.one(answered, () => site.disk.remove(answered, true));
        const delivered = await deliver.approvals.answer(user, id, said).catch((error: unknown) => {
          log.warn("An answer to a question could not be handed to the harness.", { question: id, error: error instanceof Error ? error.message : String(error) });
          return undefined;
        });
        // An answer to a question that no longer waits ends the looking: nothing more will come of it.
        if (delivered !== undefined && !delivered.answered) looking.delete(id);
      }
      await Bun.sleep(LOOK_MS);
    }
  };
  return {
    answering(harness) {
      deliver = harness;
    },

    async permission(scope, lane) {
      asksBase(site, scope);
      const raw: unknown = await readJson(site.disk, join(site.host, "permissions.json"));
      if (!isRecord(raw)) return "auto";
      for (const key of scope.chat === undefined ? ["*"] : [scope.chat, "*"]) {
        const lanes = raw[key];
        const set = isRecord(lanes) ? lanes[lane] : undefined;
        const found = PERMISSIONS.find((p) => p === set);
        if (found !== undefined) return found;
      }
      return "auto";
    },

    async asked(scope, ask) {
      const base = asksBase(site, scope);
      const file = join(base, "asks", `${questionFile(ask.id)}.json`);
      await site.disk.one(file, async () => {
        await site.disk.folder(join(base, "answers"));
        await writeJson(site.disk, file, ask);
      });
      if (!looking.has(ask.id)) {
        looking.add(ask.id);
        void look(base, scope.user, ask.id);
      }
      return undefined;
    },

    async settled(scope, id, _how) {
      const base = asksBase(site, scope);
      looking.delete(id);
      const files = [join(base, "asks", `${questionFile(id)}.json`), join(base, "answers", `${questionFile(id)}.json`)];
      await site.disk.inOrder(async (place) => {
        const turns = await place.turns(files);
        for (const [i, file] of files.entries()) await turns[i]!.run(() => site.disk.remove(file, true));
      });
    },
  };
}
