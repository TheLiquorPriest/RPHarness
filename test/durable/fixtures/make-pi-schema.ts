// Makes the fixture of a root session's database as the pi durable this checkout pins writes it:
// one scripted turn on the folder host (a lead that delegates to a sub-agent, which asks the author,
// and messages it), so the database holds a scene's conversation, a sub-agent's owned by a call,
// pi's and RPH's tasks and RPH's documents. It is kept as `pi-schema-<version>/rph.sqlite`, the
// version being the SQLite schema of that pi durable (`CURRENT_SQLITE_SCHEMA_VERSION`), so the file
// says which schema it holds; `pi-schema.test.ts` opens it on a later pi durable. Every text is
// invented. Not a test the gate runs: made by hand, with the pin of the schema it is to hold, by
// `bun test ./test/durable/fixtures/make-pi-schema.ts`.
import { test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { CHARACTER, CHAT, request, stageAt } from "../../harness/support";
import { FIXTURE_ANSWERS, FIXTURE_FILES } from "./pi-schema-turn";

test("the fixture database of this pi durable's schema is made", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-fixture-"));
  const s = await stageAt(dir, { durable: true, files: FIXTURE_FILES, answers: FIXTURE_ANSWERS });
  try {
    const { outcome } = await s.turn(request("t1", { lead: "chief" }));
    if (outcome.status !== "released") throw new Error(`The fixture's turn ended ${outcome.status}.`);
    await s.harness.close();
    const to = join(import.meta.dir, `pi-schema-${CURRENT_SQLITE_SCHEMA_VERSION}`);
    await mkdir(to, { recursive: true });
    await copyFile(join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite"), join(to, "rph.sqlite"));
  } finally {
    await s.close();
    await rm(dir, { recursive: true, force: true });
  }
});
