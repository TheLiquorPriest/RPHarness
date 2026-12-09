// A root session's database closed cleanly is its one file: SQLite removes its WAL and shared memory
// files at the last clean close (Bun's node:sqlite turns off the persistent WAL that the SQLite macOS
// ships keeps), and what was written stands when it is opened again. A new database has the page size
// it was made with. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Seat } from "../../src/durable/seat";
import { entriesOf } from "../../src/durable/view";

let dir: string | undefined;
afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

test("a seat closed cleanly leaves its database file alone, 1 KB a page, and what it wrote stands when it is opened again", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-sqlite-"));
  const file = join(dir, "sessions", "s1", "rph.sqlite");
  const options = { file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, pageBytes: 1024, report: () => undefined };
  const seat = await Seat.open(options);
  const conversation = (await seat.harness.conversation(await seat.conversation("notes", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
  await (await conversation.submit({ type: "write", entry: { kind: "rph.fixture", data: { text: "Fixture: the lamp was trimmed." } } }, BACKGROUND_CONTEXT)).status(BACKGROUND_CONTEXT);
  await seat.close();
  expect(await readdir(join(dir, "sessions", "s1"))).toEqual(["rph.sqlite"]);
  const db = new DatabaseSync(file, { readOnly: true });
  expect(db.prepare("PRAGMA page_size").get()).toEqual({ page_size: 1024 });
  db.close();

  const again = await Seat.open(options);
  try {
    const kept = (await again.harness.conversation(await again.conversation("notes", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
    expect((await entriesOf(kept, BACKGROUND_CONTEXT)).filter((entry) => entry.kind === "rph.fixture").map((entry) => entry.data)).toEqual([{ text: "Fixture: the lamp was trimmed." }]);
  } finally {
    await again.close();
  }
});
