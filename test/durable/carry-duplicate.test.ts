// Two earlier databases of one root (task 4.112): a copy of a session's folder left beside it, as a
// user's backup might be. The one in the place the host's store names for the root is carried; the
// other is left as it lies, never opened to write, recorded as a duplicate of that root, and named in
// the chat's earlier databases and in a forget's `earlier`. Where the store names neither, the one
// last written is carried. The session reads as it would with one database. Every text is invented.
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionView } from "../../src/contract/harness";
import { Seat } from "../../src/durable/seat";
import { CHARACTER, CHAT, type Stage, stageAt, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-chat");
const SESSIONS = join("files", "chats", CHARACTER, CHAT, "sessions");
const s1 = { user: USER, chat: CHAT, session: "s1" };

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

const hashOf = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The fixture, with `s1`'s folder copied beside it as `s1-copy`; the copy's database's path and hash. */
async function laid(): Promise<{ copy: string; hash: string }> {
  dir = await mkdtemp(join(tmpdir(), "rph-carry-duplicate-"));
  await cp(FIXTURE, dir, { recursive: true });
  await cp(join(dir, SESSIONS, "s1"), join(dir, SESSIONS, "s1-copy"), { recursive: true });
  const copy = join(dir, SESSIONS, "s1-copy", "rph.sqlite");
  return { copy, hash: hashOf(copy) };
}

test("a copy of a session's folder beside it is recorded a duplicate of that session's root, never carried, and named where the user looks and in a forget", async () => {
  const { copy, hash } = await laid();
  const s = (open = await stageAt(dir!, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const lone = await s.harness.sessions.get(s1);
  const states = Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state]));
  expect(states["s1"]).toMatchObject({ carried: expect.any(Number) });
  expect(states["s1-copy"]).toEqual({ duplicate: { of: "s1", written: expect.any(Number) } });
  await s.restart(true);
  expect(await s.harness.sessions.get(s1)).toEqual(lone);
  expect(hashOf(copy)).toBe(hash);
  await s.harness.jobs.cancel(USER, "id-54");
  const planned = await s.harness.sessions.forget(s1, { plan: true });
  if (!("earlier" in planned)) throw new Error(`No plan: ${JSON.stringify(planned)}`);
  expect(planned.earlier).toContain(copy);
});

test("where the host's store names neither, the database last written is carried and the other is the duplicate", async () => {
  const { copy } = await laid();
  // The store's record of the session's root is lost; the copy was written after the original.
  await rm(join(dir!, "host", "user"), { recursive: true, force: true }).catch(() => undefined);
  const original = join(dir!, SESSIONS, "s1", "rph.sqlite");
  await utimes(original, new Date(1_000_000), new Date(1_000_000));
  await utimes(copy, new Date(2_000_000), new Date(2_000_000));
  const s = (open = await stageAt(dir!, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const states = Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state]));
  expect(states["s1-copy"]).toMatchObject({ carried: expect.any(Number) });
  expect(states["s1"]).toEqual({ duplicate: { of: "s1-copy", written: 1_000_000 } });
  expect((await s.harness.sessions.get(s1))?.turns).toBeGreaterThan(0);
});

test("where the database in the store's place cannot be read, its copy beside it is carried in its stead under the root it names, and the session reads once the broken one is removed", async () => {
  await laid();
  const whole = await stageAt(dir!, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] });
  const reads = await whole.harness.sessions.get(s1);
  await whole.close();
  await rm(dir!, { recursive: true, force: true });
  await laid();
  await writeFile(join(dir!, SESSIONS, "s1", "rph.sqlite"), "Fixture: not a database.");
  const s = (open = await stageAt(dir!, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const states = Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state]));
  expect(states["s1-copy"]).toMatchObject({ carried: expect.any(Number) });
  expect(states["s1"]).toMatchObject({ duplicate: { of: "s1-copy" } });
  expect(await s.harness.sessions.get(s1)).toEqual(reads);
  await s.harness.close();
  await rm(join(dir!, SESSIONS, "s1"), { recursive: true, force: true });
  await s.restart(true);
  expect(await s.harness.sessions.get(s1)).toEqual(reads);
});

test("where the host's store names the copy for the root, the copy alone is carried and the database the store does not name is its duplicate", async () => {
  await laid();
  const store = (await readdir(join(dir!, "host", "user"))).map((user) => join(dir!, "host", "user", user, "store", "durable", "roots", CHAT, "s1.json"))[0]!;
  await writeFile(store, '"s1-copy"');
  const s = (open = await stageAt(dir!, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const states = Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state]));
  expect(states["s1-copy"]).toMatchObject({ carried: expect.any(Number) });
  expect(states["s1"]).toMatchObject({ duplicate: { of: "s1-copy" } });
  expect((await s.harness.sessions.get(s1))?.turns).toBeGreaterThan(0);
});

test("a talk's copy written after it, the store naming neither, is carried under the talk it names itself, never its folder's name", async () => {
  await laid();
  await cp(join(dir!, SESSIONS, "talk-1"), join(dir!, SESSIONS, "talk-1-copy"), { recursive: true });
  for (const user of await readdir(join(dir!, "host", "user"))) await rm(join(dir!, "host", "user", user, "store", "durable", "roots", CHAT, "talk-1.json"), { force: true });
  await utimes(join(dir!, SESSIONS, "talk-1", "rph.sqlite"), new Date(1_000_000), new Date(1_000_000));
  await utimes(join(dir!, SESSIONS, "talk-1-copy", "rph.sqlite"), new Date(2_000_000), new Date(2_000_000));
  const s = (open = await stageAt(dir!, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const states = Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state]));
  expect(states["talk-1-copy"]).toMatchObject({ carried: expect.any(Number) });
  expect(states["talk-1"]).toMatchObject({ duplicate: { of: "talk-1-copy" } });
  await s.harness.close();
  const seat = await Seat.open({ file: join(dir!, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined, readOnly: true });
  try {
    expect(await seat.find("talk:talk-1:keeper", seat.own)).toBeDefined();
    expect(await seat.find("talk:talk-1-copy:keeper", seat.own)).toBeUndefined();
  } finally {
    await seat.close();
  }
});

const DURABLE = "durable:\n  resumeJobs: false\n";
const statesOf = async (s: Stage): Promise<Record<string, unknown>> => Object.fromEntries((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state]));

/** How `s1` reads from the fixture as it lies, the copy beside it. */
async function readsWhole(): Promise<SessionView | undefined> {
  await laid();
  const whole = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] });
  const reads = await whole.harness.sessions.get(s1);
  await whole.close();
  await rm(dir!, { recursive: true, force: true });
  return reads;
}

test("a good database put back in the store's place after its copy was carried in its stead stays the copy's duplicate: the one carried stays the one, and nothing is carried twice", async () => {
  const reads = await readsWhole();
  await laid();
  const original = join(dir!, SESSIONS, "s1", "rph.sqlite");
  const good = await Bun.file(original).bytes();
  await writeFile(original, "Fixture: not a database.");
  const s = (open = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] }));
  expect(await statesOf(s)).toMatchObject({ "s1-copy": { carried: expect.any(Number) }, s1: { duplicate: { of: "s1-copy" } } });
  await s.harness.close();
  await writeFile(original, good);
  await utimes(original, new Date(3_000_000), new Date(3_000_000));
  for (let open = 0; open < 2; open += 1) {
    await s.restart(true);
    expect(await statesOf(s)).toMatchObject({ "s1-copy": { carried: expect.any(Number) }, s1: { duplicate: { of: "s1-copy" } } });
    expect(await s.harness.sessions.get(s1)).toEqual(reads);
    expect(hashOf(original)).toBe(createHash("sha256").update(good).digest("hex"));
  }
});

for (const store of ["names the session's root", "names nothing"]) {
  test(`two copies of a session's folder and no original, the store ${store}: the one last written is carried, the other is its duplicate, and the session reads at its first read`, async () => {
    const reads = await readsWhole();
    await laid();
    await cp(join(dir!, SESSIONS, "s1"), join(dir!, SESSIONS, "s1-a"), { recursive: true });
    await rm(join(dir!, SESSIONS, "s1-copy"), { recursive: true, force: true });
    await cp(join(dir!, SESSIONS, "s1"), join(dir!, SESSIONS, "s1-b"), { recursive: true });
    await rm(join(dir!, SESSIONS, "s1"), { recursive: true, force: true });
    await utimes(join(dir!, SESSIONS, "s1-a", "rph.sqlite"), new Date(1_000_000), new Date(1_000_000));
    await utimes(join(dir!, SESSIONS, "s1-b", "rph.sqlite"), new Date(2_000_000), new Date(2_000_000));
    if (store === "names nothing") for (const user of await readdir(join(dir!, "host", "user"))) await rm(join(dir!, "host", "user", user, "store", "durable", "roots", CHAT, "s1.json"), { force: true });
    const s = (open = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] }));
    expect(await s.harness.sessions.get(s1)).toEqual(reads);
    expect(await statesOf(s)).toMatchObject({ "s1-b": { carried: expect.any(Number) }, "s1-a": { duplicate: { of: "s1-b", written: 1_000_000 } } });
    await s.restart(true);
    expect(await statesOf(s)).toMatchObject({ "s1-b": { carried: expect.any(Number) }, "s1-a": { duplicate: { of: "s1-b" } } });
    expect(await s.harness.sessions.get(s1)).toEqual(reads);
  });
}

test("a database that says it is another chat's, laid in this chat's folder, is never carried here nor opened to write, and is named in the chat's earlier databases with whose it says it is", async () => {
  const reads = await readsWhole();
  await laid();
  await rm(join(dir!, SESSIONS, "s1-copy"), { recursive: true, force: true });
  await cp(join(dir!, SESSIONS, "s1"), join(dir!, SESSIONS, "foreign"), { recursive: true });
  const foreign = join(dir!, SESSIONS, "foreign", "rph.sqlite");
  const db = new Database(foreign);
  db.run(`UPDATE entries SET record = replace(record, '\\"chat\\":\\"${CHAT}\\"', '\\"chat\\":\\"harbor\\"') WHERE id = (SELECT min(id) FROM entries WHERE json_extract(record, '$.kind') = 'rph.session')`);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  for (const suffix of ["-wal", "-shm"]) await rm(`${foreign}${suffix}`, { force: true });
  const hash = hashOf(foreign);
  const s = (open = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] }));
  for (let open = 0; open < 2; open += 1) {
    expect(await s.harness.sessions.get(s1)).toEqual(reads);
    expect((await statesOf(s))["foreign"]).toEqual({ foreign: { chat: "harbor" } });
    expect(hashOf(foreign)).toBe(hash);
    expect((await readdir(join(dir!, SESSIONS, "foreign"))).sort()).toEqual(["rph.sqlite", "turns"]);
    await s.restart(true);
  }
});
