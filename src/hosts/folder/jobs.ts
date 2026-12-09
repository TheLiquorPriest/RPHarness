// The folder host's job records, the store's typed part for them: each of a user's jobs a JSON file in
// his own folder, `host/user/<hash>/jobs/<started>~<id>.json`, the file's name beginning with the
// time the job started, zero-padded, so the latest comes first by the names alone and a page is read
// as a page: the records a page does not return are not opened. Another user's folder is never
// reached: a scope of a user the host does not serve is refused, as at every other port.

import { join } from "node:path";
import type { JobPage, JobQuery, JobRecords, JobView, JsonValue, UserScope } from "../../contract/index";
import type { HostDisk } from "../disk";
import { readJson, writeJson } from "./disk";
import type { Site } from "./site";

/** The digits a start's time is written in: more than any clock counts to. */
const WIDTH = 16;
const ID = /^[A-Za-z0-9._-]+$/;
const SUFFIX = ".json";

/** The name of a job's file, without its ending: its start's time, a `~` no id holds, and its id. */
function stemOf(job: Pick<JobView, "id" | "started">): string {
  return `${String(Math.max(0, Math.floor(job.started))).padStart(WIDTH, "0")}~${job.id}`;
}

function checked(id: string): string {
  if (!ID.test(id)) throw new Error(`${JSON.stringify(id)} is not a job id: letters, digits, ".", "_" and "-".`);
  return id;
}

/** The stems of the records in a folder, the latest started first. */
async function stems(disk: HostDisk, folder: string): Promise<string[]> {
  return ((await disk.list(folder)) ?? [])
    .map((entry) => entry.name)
    .filter((name) => name.endsWith(SUFFIX) && name.includes("~"))
    .map((name) => name.slice(0, -SUFFIX.length))
    .sort()
    .reverse();
}

async function read(disk: HostDisk, folder: string, stem: string): Promise<JobView | undefined> {
  return (await readJson(disk, join(folder, `${stem}${SUFFIX}`))) as JobView | undefined;
}

export function folderJobs(site: Site): JobRecords {
  const disk = site.disk;
  const folderOf = async (scope: UserScope): Promise<string> => join(await site.userFolder(scope), "jobs");

  return {
    async get(scope, id) {
      const folder = await folderOf(scope);
      const wanted = `~${checked(id)}`;
      const stem = (await stems(disk, folder)).find((s) => s.endsWith(wanted));
      return stem === undefined ? undefined : read(disk, folder, stem);
    },

    set(scope, job) {
      return disk.inOrder(async (place) => {
        const folder = await folderOf(scope);
        checked(job.id);
        const file = join(folder, `${stemOf(job)}${SUFFIX}`);
        await place.one(file, () => writeJson(disk, file, job as unknown as JsonValue));
      });
    },

    async list(scope, query: JobQuery): Promise<JobPage> {
      const folder = await folderOf(scope);
      const all = await stems(disk, folder);
      const { cursor } = query;
      const from = cursor === undefined ? 0 : all.findIndex((s) => s < cursor);
      const jobs: JobView[] = [];
      let last: string | undefined;
      let more = false;
      for (const stem of from < 0 ? [] : all.slice(from)) {
        if (query.limit !== undefined && jobs.length >= query.limit) {
          more = true;
          break;
        }
        last = stem;
        const job = await read(disk, folder, stem);
        if (job === undefined) continue;
        if (query.chat !== undefined && job.scope.chat !== query.chat) continue;
        if (query.states !== undefined && !query.states.includes(job.state)) continue;
        jobs.push(job);
      }
      return { jobs, ...(more && last !== undefined ? { next: last } : {}) };
    },

    prune(scope, before) {
      return disk.inOrder(async (place) => {
        const folder = await folderOf(scope);
        const files = (await stems(disk, folder)).filter((stem) => Number(stem.slice(0, stem.indexOf("~"))) < before).map((stem) => join(folder, `${stem}${SUFFIX}`));
        const turns = await place.turns(files);
        for (const [i, file] of files.entries()) await turns[i]!.run(() => disk.remove(file, true));
        return files.length;
      });
    },

    delete(scope, id) {
      return disk.inOrder(async (place) => {
        const folder = await folderOf(scope);
        const wanted = `~${checked(id)}`;
        const files = (await stems(disk, folder)).filter((s) => s.endsWith(wanted)).map((stem) => join(folder, `${stem}${SUFFIX}`));
        const turns = await place.turns(files);
        for (const [i, file] of files.entries()) await turns[i]!.run(() => disk.remove(file, true));
      });
    },
  };
}
