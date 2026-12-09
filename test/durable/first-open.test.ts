// The first open of a chat's database in a process reads the user's own `durable.*` settings, as
// every later open does (task 4.112): a read before any run has started opens it, and carries its
// earlier databases, with them. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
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
  const db = new DatabaseSync(copy);
  try {
    expect(db.prepare("pragma page_size").get()).toEqual({ page_size: 4096 });
  } finally {
    db.close();
  }
});

/** The collections a first open's carry made, as its last "was carried" line tells them, with `config` as the user's. */
async function collectedWith(config: string): Promise<number> {
  dir = await mkdtemp(join(tmpdir(), "rph-first-open-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const s = (open = await stageAt(dir, { durable: true, config, answers: [] }));
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ id: "s1" });
  const carried = s.logged.filter((line) => line.message.startsWith("An earlier build's database of a session was carried"));
  expect(carried.length).toBeGreaterThan(0);
  const collected = Math.max(...carried.map((line) => Number(line.fields?.["collected"])));
  await s.close();
  open = undefined;
  await rm(dir, { recursive: true, force: true });
  dir = undefined;
  return collected;
}

test("the room a carry may take is the user's: set to its least in the config, the carry gives memory back as it goes, where at the default it gives none back", async () => {
  expect(await collectedWith("durable:\n  resumeJobs: false\n")).toBe(0);
  expect(await collectedWith("durable:\n  resumeJobs: false\n  carryRoomBytes: 1048576\n")).toBeGreaterThan(0);
});
