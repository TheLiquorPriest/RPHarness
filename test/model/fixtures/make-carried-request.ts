// Keeps the request a connection on `claude-sonnet-4-5` sent its provider on pi-ai 1.7.0, the last
// that listed it (`carried-request.ts`), as `carried-request.json`: `carried.test.ts` holds that the
// pinned pi-ai sends the same. Made once, by hand, with pi-ai 1.7.0 in a folder's `node_modules`:
//
//   bun test/model/fixtures/earlier-pi-ai.ts <that folder> ./test/model/fixtures/make-carried-request.ts
//
// Not a test the gate runs.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { carriedRequest } from "./carried-request";

test("the request on a model pi-ai 1.7.0 lists is kept as 1.7.0 sends it", async () => {
  const sent = await carriedRequest();
  expect(sent.piAi).toBe("1.7.0");
  await Bun.write(join(import.meta.dir, "carried-request.json"), `${JSON.stringify(sent, null, 2)}\n`);
});
