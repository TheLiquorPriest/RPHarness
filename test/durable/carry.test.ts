// A chat as the build users have wrote it (RPH 1.2.2.4.03: the fixture `build-4-chat`, made by that
// build's own code, `fixtures/make-build-4-chat.ts`), started over by this build (task 4.112, "A
// chat's database"; RPH's `.scratch/lead/4p-90/design.md`, sections 5.1 and 5.3). Every session of
// it is listed, read and gone on from: a turn after the attempt shown again carries that attempt's
// line, a swipe of a turn that build wrote carries the line before it, the standing session's next
// stretch begins from its own work with the owner's payload, the talk's next message holds its
// thread, the job the close cut off is taken up, and the turn kept to be gone on with goes on whole.
// The chat's every root session is in the chat's one database from its first hold, and a second start
// carries nothing again; an earlier database that cannot be read is said with its cause and carried
// once it can be; an earlier database an earlier build wrote to again after it was carried has the
// lines it gained carried, once; a carry cut off in the middle of a root's commit leaves none of that
// root, and the next open carries it whole; and no earlier file of the chat's sessions is changed by any of it,
// byte for byte. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { carriedLinesKey } from "../../src/durable/carry";
import { Seat } from "../../src/durable/seat";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import type { DurablePort, Log } from "../../src/contract";
import { entriesOf } from "../../src/durable/view";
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
    return db.query("SELECT key_value AS key, record FROM documents WHERE kind = ? ORDER BY key_value").all(kind) as { key: string; record: string }[];
  } finally {
    db.close();
    await rm(copy, { force: true });
  }
}

const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });

test("every session of the chat the build users have wrote is listed and read as it was, and the turn it kept is offered whole", async () => {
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

test("a turn after the attempt shown again carries that attempt's line, and a swipe of a turn the build users have wrote carries only the line before it", async () => {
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

test("the standing session's next stretch begins from its own work and takes the owner's payload that waited", async () => {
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

test("the job the close cut off is taken up from its own work, the talk's next message holds its thread, and the turn kept to be gone on with goes on whole", async () => {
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

test("the chat's every earlier root session is carried into the chat's one database at its first hold, and a second start carries nothing again", async () => {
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

test("an earlier database that cannot be read is said with its cause where the player looks, its chat plays on, and it is carried once it can be read", async () => {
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

/** How many pieces of `session`'s lines the chat's database holds as carried, read from a copy of it, so nothing of the stage's is touched. */
async function carriedPieces(dir: string, session: string): Promise<number> {
  const copy = join(dir, "read-copy.sqlite");
  await cp(join(dir, CHAT_DATABASE), copy);
  const seat = await Seat.open({ file: copy, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const id = await seat.find(carriedLinesKey(session), BACKGROUND_CONTEXT);
    const handle = id !== undefined ? await seat.harness.conversation(id, BACKGROUND_CONTEXT) : undefined;
    return handle !== undefined ? (await entriesOf(handle, BACKGROUND_CONTEXT)).filter((entry) => entry.kind === "rph.session").length : 0;
  } finally {
    await seat.close();
    await rm(copy, { force: true });
  }
}

test("an earlier database an earlier build wrote to again after it was carried has the lines it gained carried at the chat's next open, once", async () => {
  const { s, dir } = await started([]);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  const before = await carriedPieces(dir, "s1");
  expect(before).toBeGreaterThan(0);
  // As an earlier build would, a piece of the session's lines written into its own database after the carry.
  const earlier = await Seat.open({ file: join(dir, SESSIONS, "s1", "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const handle = (await earlier.harness.conversation((await earlier.find("session:s1", BACKGROUND_CONTEXT))!, BACKGROUND_CONTEXT))!;
    await handle.submit({ type: "write", entry: { kind: "rph.session", data: { lines: "" } } }, BACKGROUND_CONTEXT);
  } finally {
    await earlier.close();
  }
  await s.restart(true);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  expect(await carriedPieces(dir, "s1")).toBe(before + 1);
  await s.restart(true);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  expect(await carriedPieces(dir, "s1")).toBe(before + 1);
});

test("a carry cut off in the middle of a root's commit leaves none of that root in the chat's database, and the next open carries it whole, once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  open = undefined;
  try {
    await cp(FIXTURE, dir, { recursive: true });
    const chat = join(dir, "files", "chats", CHARACTER, CHAT);
    const port: DurablePort = { file: async (owner) => ("chat" in owner ? join(chat, "rph.sqlite") : join(dir, "jobs", owner.session, "rph.sqlite")), earlier: async (owner) => join(chat, "sessions", owner.session, "rph.sqlite") };
    const quiet: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
    const owner = { user: USER, chat: CHAT, session: "s1" };
    // The first commit of the first root (the job's) is cut off after it wrote all it holds, as a kill at its end would.
    let cut = true;
    const seats = new Seats(port, quiet, settings, async (options) => {
      const seat = await Seat.open(options);
      const commit = seat.harness.commit.bind(seat.harness);
      seat.harness.commit = (async (change: Parameters<typeof commit>[0], context: Parameters<typeof commit>[1], more?: Parameters<typeof commit>[2]) => {
        if (!cut) return commit(change, context, more);
        cut = false;
        return commit(async (tx) => {
          await change(tx);
          throw new Error("Fixture: the process was killed.");
        }, context, more);
      }) as typeof commit;
      return seat;
    });
    seats.roots = async () => ROOTS;
    let held = await seats.hold(owner, settings);
    expect(held.untold?.().map((one) => one.session)).toEqual(["id-53"]);
    expect(await held.seat.find("job:id-54", held.seat.own)).toBeUndefined();
    expect(await held.seat.find(carriedLinesKey("id-53"), held.seat.own)).toBeUndefined();
    held.release();
    await seats.close();
    const again = new Seats(port, quiet, settings);
    again.roots = async () => ROOTS;
    held = await again.hold(owner, settings);
    try {
      expect(held.untold?.()).toEqual([]);
      expect(await held.seat.find("job:id-54", held.seat.own)).toBeDefined();
      const records = await again.earlier(USER, CHAT, settings);
      expect(records.map((record) => [record.session, "carried" in record.state])).toEqual(ROOTS.map((root) => [root, true]));
    } finally {
      held.release();
      await again.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a talk that is the first run after the chat's database is opened tells on its own trace the earlier database that could not be carried", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  const standing = join(dir, SESSIONS, "st-gm", "rph.sqlite");
  await writeFile(standing, "Fixture: not a database.");
  // No job goes on by itself, so the talk is the first run after the open.
  const s = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [{ pieces: [{ text: "Fixture: the logbook is in the lamp room." }] }] });
  open = { stage: s, dir };
  await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: where is the logbook?", new WatchedSink());
  const told = s.trace.records.filter((record) => record.event.kind === "session" && record.event.change === "unkept");
  expect(told.map((record) => [record.event, s.trace.records.find((one) => one.run === record.run && one.event.kind === "run_started")?.event])).toEqual([
    [expect.objectContaining({ session: "st-gm", code: "seat_uncarried", path: standing }), expect.objectContaining({ run: "talk" })],
  ]);
});

test("a turn that is the first to open a chat whose earlier databases are carried says how far the carry is on its trace, before its first record, as the chat's own record of the carry tells it, root by root from its start to its end", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  // No job goes on by itself, so the turn opens the chat first.
  const s = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [{ pieces: [{ text: "<reply>Fixture: she climbs back down.</reply>" }] }] });
  open = { stage: s, dir };
  expect((await s.turn(request("t5", { lead: "lead", scope: at("s1", "t5"), parent: "t2", carry: "continuing" }))).outcome.status).toBe("released");
  const bytes = (root: string): number => Bun.file(join(dir, SESSIONS, root, "rph.sqlite")).size;
  const steps = [...ROOTS.map((root, done) => ({ root, of: 5, done, bytes: bytes(root) })), { root: "talk-1", of: 5, done: 5, bytes: bytes("talk-1") }];
  const carries = s.trace.records.filter((record) => record.event.kind === "carry");
  const own = carries.filter((record) => record.agent === undefined);
  expect(own.map((record) => [record.seq, record.scope.session, record.event])).toEqual(steps.map((step, n) => [n + 1, step.root, { kind: "carry", ...step }]));
  expect(new Set(own.map((record) => record.run)).size).toBe(1);
  const turn = s.trace.records.filter((record) => record.run !== own[0]!.run && record.scope.turn === "t5");
  expect(turn.filter((record) => record.event.kind === "carry").map((record) => record.event)).toEqual(steps.map((step) => ({ kind: "carry", ...step })));
  // Told before the turn's first record, which waited for the chat's database.
  expect(turn.findIndex((record) => record.event.kind === "run_started")).toBe(steps.length);
  // Nothing waits on it once it is done.
  expect(s.harness.live.running(USER).every((view) => view.waiting === undefined)).toBe(true);
});

test("a host that reads alone, over a chat whose earlier databases are not carried yet, answers what it can read and says of each that it stands uncarried until a host that writes opens the chat", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  // No job record, so nothing of the first harness's opens the chat before the reader comes.
  for (const job of new Bun.Glob("host/user/*/jobs/*.json").scanSync({ cwd: dir, absolute: true })) await rm(job);
  const before = await hashes(dir, SESSIONS);
  const s = await stageAt(dir, { durable: true, answers: [] });
  open = { stage: s, dir };
  await s.restart("read");
  const at = (root: string) => join(dir, SESSIONS, root, "rph.sqlite");
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ id: "s1", unkept: { code: "seat_carry_pending", path: at("s1") } });
  expect((await s.harness.sessions.standing(USER, CHAT))[0]).toMatchObject({ key: "gm", unkept: { code: "seat_carry_pending", path: at("st-gm") } });
  expect((await s.harness.sessions.earlier(USER, CHAT)).map((one) => [one.session, one.state])).toEqual(ROOTS.map((root) => [root, { uncarried: { code: "seat_carry_pending", path: at(root) } }]));
  // Nothing was made, and nothing of the earlier files changed.
  await s.harness.close();
  expect(await Bun.file(join(dir, CHAT_DATABASE)).exists()).toBe(false);
  const after = await hashes(dir, SESSIONS);
  expect([...before].filter(([path, hash]) => after.get(path) !== hash).map(([path]) => path)).toEqual([]);
});
