// Where the folder host keeps each user's two documents of the model layer (§13.2), in his own folder
// (`Site.userFolder`, named by a hash of his name): the connections in
// `host/user/<hash>/models/connections.json`, the secrets in `host/user/<hash>/secrets/secrets.json`,
// a file only its owner may read in a folder only its owner may enter (§16). A scope of a user the host
// does not serve is refused, as at every other port. Each document is written whole, one write at a time.

import { join } from "node:path";
import type { ModelsPort, UserScope } from "../../contract/index";
import { readJson, writeJson } from "./disk";
import type { Site } from "./site";

export function folderModels(site: Site): ModelsPort {
  const disk = site.disk;
  const connectionsOf = async (scope: UserScope): Promise<string> => join(await site.userFolder(scope), "models", "connections.json");
  const secretsFolderOf = async (scope: UserScope): Promise<string> => join(await site.userFolder(scope), "secrets");

  return {
    loadConnections: async (scope) => (await readJson(site.disk, await connectionsOf(scope))) ?? null,
    saveConnections: (scope, doc) =>
      disk.inOrder(async (place) => {
        const file = await connectionsOf(scope);
        await place.one(file, () => writeJson(disk, file, doc));
      }),
    loadSecrets: async (scope) => (await readJson(site.disk, join(await secretsFolderOf(scope), "secrets.json"))) ?? null,
    saveSecrets: (scope, doc) =>
      disk.inOrder(async (place) => {
        const folder = await secretsFolderOf(scope);
        const file = join(folder, "secrets.json");
        // The folder is made only its owner may enter, and the file only he may read, each from its making on (a file written whole is a new file each time); a folder that was there before is made his alone too.
        await place.one(file, async () => {
          await disk.folder(folder, 0o700);
          await disk.mode(folder, 0o700);
          await writeJson(disk, file, doc, 0o600);
        });
      }),
  };
}
