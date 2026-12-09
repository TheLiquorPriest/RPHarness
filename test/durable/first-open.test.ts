// The first open of a chat's database in a process reads the user's own `durable.*` settings, as
// every later open does (task 4.112): a read before any run has started opens it, and carries its
// earlier databases, with them. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHARACTER, CHAT, type Stage, stageAt, USER } from "../harness/support";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

test("a read that opens a chat's database first in the process makes it with the user's page size", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-first-open-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n  pageBytes: 4096\n", answers: [] }));
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ id: "s1" });
  await s.harness.close();
  const file = join(dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite");
  const copy = join(dir, "copy.sqlite");
  copyFileSync(file, copy);
  const db = new Database(copy);
  try {
    expect(db.query("pragma page_size").get()).toEqual({ page_size: 4096 });
  } finally {
    db.close();
  }
});
