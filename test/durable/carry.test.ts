// A chat as the build users have wrote it (RPH 1.2.2.4.03: the fixture `build-4-chat`, made by that
// build's own code, `fixtures/make-build-4-chat.ts`), started over by this build (task 4.112, "A
// chat's database"; RPH's `.scratch/lead/4p-90/design.md`, sections 5.1 and 5.3). Every session of
// it is listed, read and gone on from: a turn after the attempt shown again carries that attempt's
// line, a swipe of a turn that build wrote carries the line before it, the standing session's next
// stretch begins from its own work with the owner's payload, the talk's next message holds its
// thread, the job the close cut off is taken up, and the turn kept to be gone on with goes on whole.
// No earlier file of the chat's sessions is changed by any of it, byte for byte. And, marked until the
// carry is built (4.112's fifth commit), since the chat's seat reads only the chat's one database:
// every session of it as above, the chat's every root session in the chat's one database from its
// first hold, a second start carrying nothing again, and an earlier database that cannot be read said
// with its cause and carried once it can be. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { Answer } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, type Stage, stageAt, textOf, USER, WatchedSink } from "../harness/support";
import { carried } from "../sessions/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-chat");
/** The chat's sessions' folder, under the stage's folder. */
const SESSIONS = join("files", "chats", CHARACTER, CHAT, "sessions");
/** Where this build keeps the chat's one database: beside the chat's `sessions/` (design 5.1; RPE's place, as ruled). */
const CHAT_DATABASE = join("files", "chats", CHARACTER, CHAT, "rph.sqlite");
/** The earlier build's root sessions of the chat, each with a database of its own. */
const ROOTS = ["id-53", "s1", "s2", "st-gm", "talk-1"];

let open: { stage: Stage; dir: string } | undefined;
afterEach(async () => {
  await open?.stage.close();
  if (open !== undefined) await rm(open.dir, { recursive: true, force: true });
  open = undefined;
});

/** Each file under `under` of the folder, by its path under the folder, and the SHA-256 of its bytes. */
async function hashes(dir: string, under: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else out.set(relative(dir, path), createHash("sha256").update(await Bun.file(path).bytes()).digest("hex"));
    }
  };
  await walk(join(dir, under));
  return out;
}

/** The fixture laid in a folder of its own, and a stage over it as this build would start there; with the hashes of the earlier sessions' files as laid. */
async function started(answers: Answer[]): Promise<{ s: Stage; dir: string; before: Map<string, string> }> {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  const before = await hashes(dir, SESSIONS);
  const s = await stageAt(dir, { durable: true, answers });
  open = { stage: s, dir };
  return { s, dir, before };
}

/** Everything a request held, as text. */
function sent(s: Stage, at: number): string {
  return s.model.requests[at]!.messages.map((message) => (typeof message.content === "string" ? message.content : textOf(message))).join("\n");
}

/** The chat's database's documents of `kind`, by key, read from a copy of it, so nothing of the stage's is touched. */
async function documents(dir: string, kind: string): Promise<{ key: string; record: string }[]> {
  const copy = join(dir, "read-copy.sqlite");
  await cp(join(dir, CHAT_DATABASE), copy);
  const db = new Database(copy);
  try {
    return db.query("SELECT key_value AS key, record FROM documents WHERE kind = ? ORDER BY key_value").all(JSON.stringify(kind)) as { key: string; record: string }[];
  } finally {
    db.close();
    await rm(copy, { force: true });
  }
}

const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });

test.failing("every session of the chat the build users have wrote is listed and read as it was, and the turn it kept is offered whole (fails from the chat's seat until the carry, 4.112)", async () => {
  const { s } = await started([]);
  const { sessions } = await s.harness.sessions.list(USER, CHAT);
  expect(sessions.map((view) => view.id).sort()).toEqual(["id-53", "s0", "s1", "s2", "st-gm", "talk-1"]);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s0" })).toMatchObject({ kind: "scene", turns: 1 });
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ kind: "scene", turns: 2 });
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "talk-1" })).toMatchObject({ kind: "talk", turns: 2 });
  const [gm] = await s.harness.sessions.standing(USER, CHAT);
  expect(gm).toMatchObject({ key: "gm", stretches: 3, waiting: { payloads: 1 } });
  expect(await s.harness.resumable(at("s2", "t4"))).toMatchObject({ cause: "stopped", whole: true });
});

test.failing("a turn after the attempt shown again carries that attempt's line, and a swipe of a turn the build users have wrote carries only the line before it (fails from the chat's seat until the carry, 4.112)", async () => {
  const { s } = await started([{ pieces: [{ text: "<reply>Fixture: she climbs back down.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: she stays on the gallery.</reply>" }] }]);
  expect((await s.turn(request("t5", { lead: "lead", scope: at("s1", "t5"), parent: "t2", carry: "continuing" }))).outcome.status).toBe("released");
  const after = carried(s.model.requests[0]!);
  expect(after).toContain("Fixture ruling: the climb holds.");
  expect(after).toContain("Fixture ruling: the jump fails.");
  expect(after).not.toContain("Fixture ruling: the rope holds.");
  expect((await s.turn(request("t2c", { lead: "lead", scope: at("s1", "t2c"), parent: "t1", carry: "continuing" }))).outcome.status).toBe("released");
  const swiped = carried(s.model.requests[1]!);
  expect(swiped).toContain("Fixture ruling: the climb holds.");
  expect(swiped).not.toContain("Fixture ruling: the jump fails.");
  expect(swiped).not.toContain("Fixture ruling: the rope holds.");
});

test.failing("the standing session's next stretch begins from its own work and takes the owner's payload that waited (fails from the chat's seat until the carry, 4.112)", async () => {
  const { s } = await started([
    { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the climb back down.", wait: true }, id: "say-5" }] },
    { pieces: [{ text: "Fixture ruling: the climb down holds." }] },
    { pieces: [{ text: "<reply>Fixture: she climbs back down.</reply>" }] },
  ]);
  expect((await s.turn(request("t5", { lead: "chief", scope: at("s1", "t5"), parent: "t2" }))).outcome.status).toBe("released");
  const gm = sent(s, 1);
  expect(gm).toContain("Fixture ruling: the climb holds.");
  expect(gm).toContain("Fixture words: rule on the climb back down.");
  expect(gm).toContain("Fixture payload: the far ledge crumbles at dawn.");
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "gm", stretches: 4, waiting: { words: 0, payloads: 0 } });
});

test.failing("the job the close cut off is taken up from its own work, the talk's next message holds its thread, and the turn kept to be gone on with goes on whole (fails from the chat's seat until the carry, 4.112)", async () => {
  const { s } = await started([
    { pieces: [{ text: "Fixture: counted the rest, nine bells." }] },
    { pieces: [{ text: "Fixture: the logbook is in the lamp room." }] },
    { pieces: [{ text: "<reply>Fixture: the storm passes.</reply>" }] },
  ]);
  const listed = await s.harness.jobs!.list({ user: USER });
  expect(listed.jobs.map((job) => job.state)).toEqual(["running"]);
  await s.trace.seen((record) => record.event.kind === "job" && record.event.job.state === "done");
  expect(sent(s, 0)).toContain("Fixture: counted three bells so far.");
  await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: where is the logbook?", new WatchedSink());
  expect(sent(s, 1)).toContain("Fixture: was the lamp lit last night?");
  expect(sent(s, 1)).toContain("Fixture: three nights running.");
  const { outcome } = await s.turn(request("t4", { lead: "chief", scope: at("s2", "t4"), parent: "t3", resume: {} }));
  expect(outcome).toMatchObject({ status: "released", reply: "Fixture: the storm passes.", resumed: { after: "stopped" } });
  expect(s.trace.of("resumed").flatMap((record) => ("run" in record.event ? [record.event.whole] : []))).toEqual([undefined]);
});

test("no earlier file of the chat's sessions is changed by the chat's first hold and the turns after it, byte for byte", async () => {
  const { s, dir, before } = await started([
    { pieces: [{ text: "<reply>Fixture: the lamp holds.</reply>" }] },
    { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the climb back down.", wait: true }, id: "say-5" }] },
    { pieces: [{ text: "Fixture ruling: the climb down holds." }] },
    { pieces: [{ text: "<reply>Fixture: she climbs back down.</reply>" }] },
  ]);
  expect((await s.turn(request("t6", { lead: "chief", scope: at("s2", "t6"), parent: "t4" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t5", { lead: "chief", scope: at("s1", "t5"), parent: "t2" }))).outcome.status).toBe("released");
  await s.harness.close();
  const after = await hashes(dir, SESSIONS);
  expect([...before].filter(([path, hash]) => after.get(path) !== hash).map(([path]) => path)).toEqual([]);
  // Nothing is made beside an earlier database either: no copy kept before pi moved it on, no log of SQLite's left open.
  for (const root of ROOTS) expect((await readdir(join(dir, SESSIONS, root))).filter((name) => name.startsWith("rph.") && name !== "rph.sqlite")).toEqual([]);
});

test.failing("the chat's every earlier root session is carried into the chat's one database at its first hold, and a second start carries nothing again (fails until the carry, 4.112)", async () => {
  const { s, dir } = await started([]);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  const first = await documents(dir, "rph.carried");
  expect(first.map((doc) => doc.key)).toEqual(ROOTS);
  await s.restart(true);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  expect(await documents(dir, "rph.carried")).toEqual(first);
});

test.failing("an earlier database that cannot be read is said with its cause where the player looks, its chat plays on, and it is carried once it can be read (fails until the carry, 4.112)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  const standing = join(dir, SESSIONS, "st-gm", "rph.sqlite");
  const whole = await Bun.file(standing).bytes();
  // The copy the test lays is broken as a disk can break a file; the fixture itself is never touched.
  await writeFile(standing, "Fixture: not a database.");
  const s = await stageAt(dir, { durable: true, answers: [{ pieces: [{ text: "<reply>Fixture: the lamp holds.</reply>" }] }] });
  open = { stage: s, dir };
  expect((await s.turn(request("t6", { lead: "chief", scope: at("s2", "t6"), parent: "t4" }))).outcome.status).toBe("released");
  expect(s.trace.records.map((record) => record.event)).toContainEqual(expect.objectContaining({ kind: "session", change: "unkept", code: "seat_uncarried", path: standing }));
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "gm", unkept: { code: "seat_uncarried", path: standing } });
  await s.harness.close();
  await writeFile(standing, whole);
  await s.restart(true);
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "gm", stretches: 3 });
  expect((await s.harness.sessions.standing(USER, CHAT))[0]?.unkept).toBeUndefined();
  await s.harness.close();
  expect((await documents(dir, "rph.carried")).map((doc) => doc.key)).toEqual(ROOTS);
});
