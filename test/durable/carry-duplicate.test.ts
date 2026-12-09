// Two earlier databases of one root (task 4.112): a copy of a session's folder left beside it, as a
// user's backup might be. The one in the place the host's store names for the root is carried; the
// other is left as it lies, never opened to write, recorded as a duplicate of that root, and named in
// the chat's earlier databases and in a forget's `earlier`. Where the store names neither, the one
// last written is carried. The session reads as it would with one database. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cp, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  expect(states["s1-copy"]).toEqual({ duplicate: { of: "s1" } });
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
  expect(states["s1"]).toEqual({ duplicate: { of: "s1-copy" } });
  expect((await s.harness.sessions.get(s1))?.turns).toBeGreaterThan(0);
});
