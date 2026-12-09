// Two earlier databases of one root (task 4.112): a copy of a session's folder left beside it, as a
// user's backup might be. The one in the place the host's store names for the root is carried; the
// other is left as it lies, never opened to write, recorded as a duplicate of that root, and named in
// the chat's earlier databases and in a forget's `earlier`. Where the store names neither, the one
// last written is carried. The session reads as it would with one database. A session is carried
// once, ever: a database of a session carried already, from whatever folder, is its duplicate, whatever
// is added, removed or put back between opens. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { SessionView } from "../../src/contract/harness";
import { carriedLinesKey } from "../../src/durable/carry";
import { entriesOf } from "../../src/durable/view";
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

const CHAT_DATABASE = join("files", "chats", CHARACTER, CHAT, "rph.sqlite");

/** How many pieces of `s1`'s lines the chat's database holds as carried, read from a copy of it, so nothing of the stage's is touched. */
async function piecesOfS1(): Promise<number> {
  const copy = join(dir!, "read-copy.sqlite");
  await cp(join(dir!, CHAT_DATABASE), copy);
  const seat = await Seat.open({ file: copy, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const id = await seat.find(carriedLinesKey("s1"), BACKGROUND_CONTEXT);
    const handle = id !== undefined ? await seat.harness.conversation(id, BACKGROUND_CONTEXT) : undefined;
    return handle !== undefined ? (await entriesOf(handle, BACKGROUND_CONTEXT)).filter((entry) => entry.kind === "rph.session").length : 0;
  } finally {
    await seat.close();
    await rm(copy, { force: true });
  }
}

/** The earlier databases of `s1` (its own folder's and its copies'), by folder, as the chat tells their states. */
async function s1States(s: Stage): Promise<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(await statesOf(s)).filter(([root]) => root === "s1" || root.startsWith("s1-")));
}

test("a good database put back after its copy was carried in its stead, then the copy's folder removed, stays a duplicate of what was carried: the session is carried once", async () => {
  const reads = await readsWhole();
  await laid();
  const original = join(dir!, SESSIONS, "s1", "rph.sqlite");
  const good = await Bun.file(original).bytes();
  await writeFile(original, "Fixture: not a database.");
  const s = (open = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] }));
  expect(await s1States(s)).toMatchObject({ "s1-copy": { carried: expect.any(Number) }, s1: { duplicate: { of: "s1-copy" } } });
  await s.harness.close();
  const once = await piecesOfS1();
  expect(once).toBeGreaterThan(0);
  await writeFile(original, good);
  await s.restart(true);
  expect(await s1States(s)).toMatchObject({ "s1-copy": { carried: expect.any(Number) }, s1: { duplicate: { of: "s1-copy" } } });
  await s.harness.close();
  await rm(join(dir!, SESSIONS, "s1-copy"), { recursive: true, force: true });
  for (let again = 0; again < 2; again += 1) {
    await s.restart(true);
    expect(await s1States(s)).toEqual({ s1: { duplicate: { of: "s1-copy", written: expect.any(Number) } } });
    expect(await s.harness.sessions.get(s1)).toEqual(reads);
    await s.harness.close();
    expect(await piecesOfS1()).toBe(once);
  }
});

test("two copies and no original, one carried, then the original put back where the store expects it: the original is a duplicate of what was carried, and the session is carried once", async () => {
  const reads = await readsWhole();
  await laid();
  const saved = join(dir!, "saved-s1");
  await cp(join(dir!, SESSIONS, "s1"), saved, { recursive: true });
  await cp(join(dir!, SESSIONS, "s1"), join(dir!, SESSIONS, "s1-a"), { recursive: true });
  await rm(join(dir!, SESSIONS, "s1-copy"), { recursive: true, force: true });
  await cp(join(dir!, SESSIONS, "s1"), join(dir!, SESSIONS, "s1-b"), { recursive: true });
  await rm(join(dir!, SESSIONS, "s1"), { recursive: true, force: true });
  await utimes(join(dir!, SESSIONS, "s1-a", "rph.sqlite"), new Date(1_000_000), new Date(1_000_000));
  await utimes(join(dir!, SESSIONS, "s1-b", "rph.sqlite"), new Date(2_000_000), new Date(2_000_000));
  const s = (open = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] }));
  expect(await s1States(s)).toMatchObject({ "s1-b": { carried: expect.any(Number) }, "s1-a": { duplicate: { of: "s1-b" } } });
  await s.harness.close();
  const once = await piecesOfS1();
  await cp(saved, join(dir!, SESSIONS, "s1"), { recursive: true });
  for (let again = 0; again < 2; again += 1) {
    await s.restart(true);
    expect(await s1States(s)).toMatchObject({ "s1-b": { carried: expect.any(Number) }, "s1-a": { duplicate: { of: "s1-b" } }, s1: { duplicate: { of: "s1-b" } } });
    expect(await s.harness.sessions.get(s1)).toEqual(reads);
    await s.harness.close();
    expect(await piecesOfS1()).toBe(once);
  }
});

const ACTS = ["a copy added", "the carried folder removed", "the original put back"] as const;
const orders = (left: readonly (typeof ACTS)[number][]): (typeof ACTS)[number][][] => (left.length === 0 ? [[]] : left.flatMap((act) => orders(left.filter((other) => other !== act)).map((rest) => [act, ...rest])));

for (const order of orders(ACTS)) {
  test(`a session is carried once whatever is done between opens: ${order.join(", then ")}`, async () => {
    const reads = await readsWhole();
    await laid();
    await rm(join(dir!, SESSIONS, "s1-copy"), { recursive: true, force: true });
    const saved = join(dir!, "saved-s1");
    await cp(join(dir!, SESSIONS, "s1"), saved, { recursive: true });
    const s = (open = await stageAt(dir!, { durable: true, config: DURABLE, answers: [] }));
    expect(await s1States(s)).toMatchObject({ s1: { carried: expect.any(Number) } });
    await s.harness.close();
    const once = await piecesOfS1();
    expect(once).toBeGreaterThan(0);
    const carriedIn = "s1";
    for (const act of order) {
      if (act === "a copy added") await cp(saved, join(dir!, SESSIONS, "s1-copy"), { recursive: true });
      else if (act === "the carried folder removed") await rm(join(dir!, SESSIONS, carriedIn), { recursive: true, force: true });
      else {
        await rm(join(dir!, SESSIONS, "s1"), { recursive: true, force: true });
        await cp(saved, join(dir!, SESSIONS, "s1"), { recursive: true });
      }
      await s.restart(true);
      const states = await s1States(s);
      // The one carried stays the one; every other database of the session is its duplicate.
      for (const [root, state] of Object.entries(states)) {
        if (root === carriedIn) expect(state).toMatchObject({ carried: expect.any(Number) });
        else expect(state).toMatchObject({ duplicate: { of: carriedIn } });
      }
      expect(await s.harness.sessions.get(s1)).toEqual(reads);
      await s.harness.close();
      expect(await piecesOfS1()).toBe(once);
    }
  });
}
