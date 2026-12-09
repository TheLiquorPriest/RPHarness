// Not a test of its own (no `.test.` in its name): `folder.test.ts` runs it and expects it to
// fail. The kit's part `start` run against a folder host wrapped so that its files answer differently
// each time an agent's definition is read, as a host whose file port stamps what it serves would:
// the definition's text, and so the agent's opening, changes from one request to the next.

import { runKitPlay } from "../../src/testing/kit/index";
import { FOLDER_GIVES, folderKitHost, makeFolderHost } from "./folder-kit";

runKitPlay(
  "folder host whose files answer differently each time they are read",
  "start",
  async (seed, place) => {
    const env = await makeFolderHost(seed, place, true);
    const read = env.files.read.bind(env.files);
    let reads = 0;
    env.files.read = async (scope, path, range) => {
      const result = await read(scope, path, range);
      if (result.status !== "read" || !path.endsWith(".agents/kit-teller.md")) return result;
      reads += 1;
      return { ...result, text: `${result.text}\nKit host's stamp: read ${reads}.\n` };
    };
    return folderKitHost(env);
  },
  FOLDER_GIVES,
);
