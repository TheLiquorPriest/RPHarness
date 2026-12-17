// The folder host's small durable store: each of a user's values a JSON file in his own folder,
// under `host/user/<hash>/store/` (the folder is named by a hash of his name, `Site.userFolder`),
// its key's segments as folders (`jobs/9f2c` is `host/user/<hash>/store/jobs/9f2c.json`), so two
// users' values under one key never meet. A scope of a user the host does not serve is refused, as
// at every other port. Changes to one key run one at a time. Its typed part for the job records
// (`jobs.ts`) is kept in `host/user/<hash>/jobs/`.

import { join } from "node:path";
import type { JsonValue, StorePort, UserScope } from "../../contract/index";
import { readJson, writeJson } from "./disk";
import { folderJobs } from "./jobs";
import type { Site } from "./site";

const SEGMENT = /^[A-Za-z0-9._-]+$/;

export function folderStore(site: Site): StorePort {
  const disk = site.disk;

  async function fileOf(scope: UserScope, key: string): Promise<string> {
    const segments = key.split("/");
    if (segments.some((s) => !SEGMENT.test(s) || s === "." || s === "..")) throw new Error(`${JSON.stringify(key)} is not a store key: segments of letters, digits, ".", "_" and "-", joined by "/".`);
    return `${join(await site.userFolder(scope), "store", ...segments)}.json`;
  }

  async function keys(folder: string, prefix: string, wanted = ""): Promise<string[]> {
    const out: string[] = [];
    for (const d of (await disk.list(folder)) ?? []) {
      if (d.kind === "directory") {
        const path = `${prefix}${d.name}/`;
        if (path.startsWith(wanted) || wanted.startsWith(path)) out.push(...await keys(join(folder, d.name), path, wanted));
      }
      else if (d.kind === "file" && d.name.endsWith(".json") && SEGMENT.test(d.name)) out.push(`${prefix}${d.name.slice(0, -".json".length)}`);
    }
    return out;
  }

  // Each member is async, so a refused scope or a key that is none is a rejection, as a failed write is.
  return {
    get: async (scope, key) => (await readJson(disk, await fileOf(scope, key))) as JsonValue | undefined,

    // Each change takes its place as it is asked, before its file is found, so changes of one key run in the order asked.
    set: (scope, key, value) =>
      disk.inOrder(async (place) => {
        const file = await fileOf(scope, key);
        await place.one(file, () => writeJson(disk, file, value));
      }),

    update: (scope, key, change) =>
      disk.inOrder(async (place) => {
        const file = await fileOf(scope, key);
        return place.one(file, async () => {
          const next = change((await readJson(disk, file)) as JsonValue | undefined);
          if (next === undefined) await disk.remove(file, true);
          else await writeJson(disk, file, next);
          return next;
        });
      }),

    delete: (scope, key) =>
      disk.inOrder(async (place) => {
        const file = await fileOf(scope, key);
        await place.one(file, () => disk.remove(file, true));
      }),

    list: async (scope, prefix, page) => {
      const root = join(await site.userFolder(scope), "store");
      const values = (await keys(root, "", prefix))
        .filter(k => k.startsWith(prefix) && (!page?.after || k > page.after));
      return page ? values.sort().slice(0, page.limit) : values;
    },

    // The job records are a typed part, kept in a folder of their own beside `store/`, so no plain key reaches them.
    jobs: folderJobs(site),
  };
}
