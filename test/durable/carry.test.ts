// A chat as the build users have wrote it (RPH 1.2.2.4.03: the fixture `build-4-chat`, made by that
// build's own code, `fixtures/make-build-4-chat.ts`), started over by this build (task 4.112, "A
// chat's database"). Every session of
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
import { DatabaseSync } from "node:sqlite";
import { chmod, cp, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { carriedLinesKey } from "../../src/durable/carry";
import { Seat } from "../../src/durable/seat";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import type { DurablePort, Log, SeatUnkept } from "../../src/contract";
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
  const db = new DatabaseSync(copy);
  try {
    return db.prepare("SELECT key_value AS key, record FROM documents WHERE kind = ? ORDER BY key_value").all(kind) as { key: string; record: string }[];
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
  // The chat's folder: its database and the telemetry beside it, one for the chat; none made beside an earlier database, and nothing of a carry's copies.
  const listed = async (): Promise<string[]> => (await readdir(join(dir, "files", "chats", CHARACTER, CHAT))).filter((name) => name.startsWith("rph.")).sort();
  expect(await listed()).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
  for (const root of ROOTS) expect((await readdir(join(dir, SESSIONS, root))).filter((name) => name.endsWith(".telemetry"))).toEqual([]);
  await s.restart(true);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  expect(await documents(dir, "rph.carried")).toEqual(first);
  expect(await listed()).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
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
    const port: DurablePort = { file: async (owner) => ("chat" in owner ? join(chat, "rph.sqlite") : join(dir, "jobs", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(chat, "sessions", owner.session, "rph.sqlite") };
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

test("a host that reads alone, beside a process that holds the chat's database, lists the chat's sessions and answers each as the chat's index saw it, saying it cannot be read now; the earlier databases say the same", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  const s = await stageAt(dir, { durable: true, answers: [] });
  open = { stage: s, dir };
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.restart("read");
  const file = join(dir, CHAT_DATABASE);
  // Another process holds the chat's database, as a host that writes does.
  const child = Bun.spawn([process.execPath, "-e", `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("PRAGMA locking_mode = EXCLUSIVE"); db.exec("BEGIN EXCLUSIVE"); db.exec("COMMIT"); console.log("held"); setInterval(() => undefined, 60000);`], { stdout: "pipe", stderr: "inherit" });
  try {
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("held")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    const held = { code: "seat_held", path: file };
    const { sessions } = await s.harness.sessions.list(USER, CHAT);
    expect(sessions.map((view) => [view.id, view.unkept?.code])).toEqual([...sessions].map((view) => [view.id, ROOTS.includes(view.id) ? "seat_held" : undefined]));
    expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ id: "s1", turns: 2, unkept: held });
    expect((await s.harness.sessions.earlier(USER, CHAT)).map((one): unknown => [one.session, one.state])).toEqual(ROOTS.map((root) => [root, { uncarried: held }]));
  } finally {
    child.kill(9);
    await child.exited;
  }
});

test("a session whose earlier database cannot be read is answered as the chat's index saw it, saying why; a turn played on it meanwhile reads after its earlier turns, under one header, once that database is carried", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  const earlier = join(dir, SESSIONS, "s1", "rph.sqlite");
  const whole = await Bun.file(earlier).bytes();
  await writeFile(earlier, "Fixture: not a database.");
  const s = await stageAt(dir, { durable: true, answers: [{ pieces: [{ call: "fixture_lamp", args: { while: "the old lines wait" }, id: "f-1" }] }, { pieces: [{ text: "<reply>Fixture: she climbs on.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: the gallery holds.</reply>" }] }] });
  open = { stage: s, dir };
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ id: "s1", kind: "scene", turns: 2, unkept: { code: "seat_uncarried", path: earlier } });
  expect((await s.turn(request("t5", { lead: "lead", scope: at("s1", "t5"), parent: "t2", carry: "continuing" }))).outcome.status).toBe("released");
  await s.harness.close();
  await writeFile(earlier, whole);
  await s.restart(true);
  const got = await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" });
  expect(got).toMatchObject({ id: "s1", turns: 3 });
  expect(got?.unkept).toBeUndefined();
  expect((await s.turn(request("t6", { lead: "lead", scope: at("s1", "t6"), parent: "t5", carry: "continuing" }))).outcome.status).toBe("released");
  // The turn after it carries the earlier turns' work, then the work of the turn played while they could not be read.
  const after = carried(s.model.requests[2]!);
  const order = ["Fixture ruling: the climb holds.", "Fixture ruling: the jump fails.", "the old lines wait"].map((line) => after.indexOf(line));
  expect(order.every((place) => place >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
});

test("an earlier database whose root session the host's store does not name is found where it lies, carried, and its session read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  await cp(FIXTURE, dir, { recursive: true });
  for (const key of new Bun.Glob("host/user/*/store/durable/roots/lighthouse/s2.json").scanSync({ cwd: dir, absolute: true })) await rm(key);
  const s = await stageAt(dir, { durable: true, answers: [] });
  open = { stage: s, dir };
  expect(await s.harness.resumable(at("s2", "t4"))).toMatchObject({ cause: "stopped", whole: true });
  const got = await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s2" });
  expect(got?.unkept).toBeUndefined();
  expect(got?.turns).toBeGreaterThan(0);
  await s.harness.close();
  expect((await documents(dir, "rph.carried")).map((doc) => doc.key)).toEqual(ROOTS);
});

/** Seats over a laid fixture, as a harness's are, with the log they write to. */
function seatsOver(dir: string, log: Log, settings: SeatSettings = SEAT_SETTINGS): Seats {
  const chats = join(dir, "files", "chats", CHARACTER);
  const port: DurablePort = { file: async (owner) => ("chat" in owner ? join(chats, owner.chat, "rph.sqlite") : join(dir, "jobs", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(chats, owner.chat!, "sessions", owner.session, "rph.sqlite") };
  const seats = new Seats(port, log, settings);
  seats.roots = async (_user, chat) => (chat === CHAT ? ROOTS : []);
  return seats;
}

const SEAT_SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal" };
const OWNER = { user: USER, chat: CHAT, session: "s1" };

/** A log that counts the carry's tries of each root that failed, and its carries. */
function counting(): { log: Log; failed: string[]; carried: string[] } {
  const failed: string[] = [];
  const carried: string[] = [];
  const log: Log = {
    debug: () => undefined,
    info: (message, fields) => {
      if (message.startsWith("An earlier build's database of a session was carried")) carried.push(String((fields as { session?: string } | undefined)?.session));
    },
    warn: (message, fields) => {
      if (message.startsWith("An earlier build's database of a session could not be carried")) failed.push(String((fields as { session?: string } | undefined)?.session));
    },
    error: () => undefined,
  };
  return { log, failed, carried };
}

/** Everything the chat's database carried of a session's lines, read from a copy of it. */
async function carriedText(dir: string, session: string): Promise<string> {
  const copy = join(dir, "read-copy.sqlite");
  await cp(join(dir, CHAT_DATABASE), copy);
  const seat = await Seat.open({ file: copy, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const id = await seat.find(carriedLinesKey(session), BACKGROUND_CONTEXT);
    const handle = id !== undefined ? await seat.harness.conversation(id, BACKGROUND_CONTEXT) : undefined;
    return handle !== undefined ? (await entriesOf(handle, BACKGROUND_CONTEXT)).map((entry) => String((entry.data as { lines?: string } | undefined)?.lines ?? "")).join("") : "";
  } finally {
    await seat.close();
    await rm(copy, { force: true });
  }
}

/** Each name in a folder, with the SHA-256 of its bytes where it is a file. */
async function listing(folder: string): Promise<[string, string][]> {
  const entries = (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  return Promise.all(entries.map(async (entry) => [entry.name, entry.isFile() ? createHash("sha256").update(await Bun.file(join(folder, entry.name)).bytes()).digest("hex") : "folder"] as [string, string]));
}

test("an earlier database that could not be carried is tried again only once its file changes, or once the harness starts again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  try {
    await cp(FIXTURE, dir, { recursive: true });
    const earlier = join(dir, SESSIONS, "s1", "rph.sqlite");
    await writeFile(earlier, "Fixture: not a database.");
    const told = counting();
    const seats = seatsOver(dir, told.log);
    const open = async (): Promise<void> => {
      (await seats.hold(OWNER, SEAT_SETTINGS)).release();
      await seats.letGo(OWNER);
    };
    await open();
    expect(told.failed).toEqual(["s1"]);
    // Opened again, its file as it was: not tried.
    await open();
    expect(told.failed).toEqual(["s1"]);
    expect((await seats.earlier(USER, CHAT, SEAT_SETTINGS)).find((one) => one.session === "s1")?.state).toMatchObject({ uncarried: { code: "seat_uncarried", path: earlier } });
    await seats.letGo(OWNER);
    // Its file changed: tried again.
    await writeFile(earlier, "Fixture: not a database either.");
    await open();
    expect(told.failed).toEqual(["s1", "s1"]);
    await seats.close();
    // The harness started again: tried again, once.
    const again = seatsOver(dir, told.log);
    for (let n = 0; n < 2; n += 1) {
      (await again.hold(OWNER, SEAT_SETTINGS)).release();
      await again.letGo(OWNER);
    }
    expect(told.failed).toEqual(["s1", "s1", "s1"]);
    await again.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a branched chat opened before the chat it was branched from begins as that chat carried, and the earlier databases are as they were", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  try {
    await cp(FIXTURE, dir, { recursive: true });
    const before = await hashes(dir, SESSIONS);
    const seats = seatsOver(dir, counting().log);
    seats.ancestors = async ({ chat }) => (chat === "c-2" ? [CHAT] : []);
    const branch = { user: USER, chat: "c-2", session: "s1" };
    const held = await seats.hold(branch, SEAT_SETTINGS);
    try {
      expect(await held.seat.find(carriedLinesKey("s1"), held.seat.own)).toBeDefined();
      expect(await held.seat.find("standing:gm", held.seat.own)).toBeDefined();
    } finally {
      held.release();
    }
    await seats.close();
    const after = await hashes(dir, SESSIONS);
    expect([...before].filter(([path, hash]) => after.get(path) !== hash).map(([path]) => path)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a carry the disk refuses mid-way says each root it could not carry with the disk's own words, where the chat's database cannot hold them too, and carries them once it can", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  const transaction = NodeSqliteDatabase.prototype.transaction;
  try {
    await cp(FIXTURE, dir, { recursive: true });
    const file = join(dir, CHAT_DATABASE);
    // From the chat's database's third commit on, the disk is full: each commit writes and is refused.
    let commits = 0;
    NodeSqliteDatabase.prototype.transaction = function <T>(this: NodeSqliteDatabase, callback: (transaction: never) => Promise<T>): Promise<T> {
      if ((this as unknown as { database: { location(): string | null } }).database.location() !== file) return transaction.call(this, callback as never) as Promise<T>;
      commits += 1;
      if (commits < 3) return transaction.call(this, callback as never) as Promise<T>;
      return transaction.call(this, (async (inside: never) => {
        await callback(inside);
        throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
      }) as never) as Promise<T>;
    } as typeof transaction;
    const seats = seatsOver(dir, counting().log);
    const held = await seats.hold(OWNER, SEAT_SETTINGS);
    const untold = held.untold?.() ?? [];
    held.release();
    expect(untold.length).toBeGreaterThan(0);
    for (const one of untold) {
      expect(one.unkept).toMatchObject({ code: "seat_uncarried", cause: "database or disk is full" });
      expect(seats.uncarriedNow(USER, CHAT, one.session)).toMatchObject({ code: "seat_uncarried", cause: "database or disk is full" });
    }
    await seats.close();
    NodeSqliteDatabase.prototype.transaction = transaction;
    const again = seatsOver(dir, counting().log);
    const whole = await again.hold(OWNER, SEAT_SETTINGS);
    try {
      expect((await again.earlier(USER, CHAT, SEAT_SETTINGS)).map((one) => [one.session, "carried" in one.state])).toEqual(ROOTS.map((root) => [root, true]));
    } finally {
      whole.release();
      await again.close();
    }
  } finally {
    NodeSqliteDatabase.prototype.transaction = transaction;
    await rm(dir, { recursive: true, force: true });
  }
});

test("a carry refused by a failure that storage wrapped says the failure beneath first, in its own words, and the wrapper's after", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  const transaction = NodeSqliteDatabase.prototype.transaction;
  try {
    await cp(FIXTURE, dir, { recursive: true });
    const file = join(dir, CHAT_DATABASE);
    // From the chat's database's third commit on, a file-size limit refuses each write, beneath a transaction's own failure.
    let commits = 0;
    NodeSqliteDatabase.prototype.transaction = function <T>(this: NodeSqliteDatabase, callback: (transaction: never) => Promise<T>): Promise<T> {
      if ((this as unknown as { database: { location(): string | null } }).database.location() !== file) return transaction.call(this, callback as never) as Promise<T>;
      commits += 1;
      if (commits < 3) return transaction.call(this, callback as never) as Promise<T>;
      return transaction.call(this, (async (inside: never) => {
        await callback(inside);
        throw new Error("A transaction failed and could not be rolled back.", { cause: Object.assign(new Error("EFBIG: file too large, write"), { code: "EFBIG" }) });
      }) as never) as Promise<T>;
    } as typeof transaction;
    const seats = seatsOver(dir, counting().log);
    const held = await seats.hold(OWNER, SEAT_SETTINGS);
    const untold = held.untold?.() ?? [];
    held.release();
    expect(untold.length).toBeGreaterThan(0);
    for (const one of untold) expect(one.unkept).toMatchObject({ code: "seat_uncarried", cause: "EFBIG: file too large, write\nA transaction failed and could not be rolled back." });
    await seats.close();
  } finally {
    NodeSqliteDatabase.prototype.transaction = transaction;
    await rm(dir, { recursive: true, force: true });
  }
});

test("an earlier database a killed process left with its log is carried with what its log held, from a copy; its folder, read-only, keeps every file as it was, byte for byte and name for name; and it is carried and told once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-carry-"));
  const folder = join(dir, SESSIONS, "s1");
  try {
    await cp(FIXTURE, dir, { recursive: true });
    // A process writes a piece of the session's lines into its earlier database and is killed before it folds its log in.
    const file = join(folder, "rph.sqlite");
    const script = `const { Seat } = await import(${JSON.stringify(join(import.meta.dir, "..", "..", "src", "durable", "seat.ts"))}); const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context"); const seat = await Seat.open({ file: ${JSON.stringify(file)}, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined }); const handle = await seat.harness.conversation(await seat.find("session:s1", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT); await handle.submit({ type: "write", entry: { kind: "rph.session", data: { lines: "Fixture: a line only the log holds.\\n" } } }, BACKGROUND_CONTEXT); globalThis.kept = seat; console.log("written"); setInterval(() => undefined, 60000);`;
    const child = Bun.spawn([process.execPath, "-e", script], { cwd: join(import.meta.dir, "..", ".."), stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("written")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    child.kill(9);
    await child.exited;
    expect(heard).toContain("written");
    expect((await Bun.file(`${file}-wal`).exists()) && (await Bun.file(`${file}-wal`).size) > 0).toBe(true);
    const before = await listing(folder);
    // Read-only: the folder and every file in it.
    for (const [name, hash] of before) if (hash !== "folder") await chmod(join(folder, name), 0o444);
    await chmod(folder, 0o555);
    const told = counting();
    const seats = seatsOver(dir, told.log);
    const held = await seats.hold(OWNER, SEAT_SETTINGS);
    expect(held.untold?.()).toEqual([]);
    held.release();
    await seats.letGo(OWNER);
    (await seats.hold(OWNER, SEAT_SETTINGS)).release();
    await seats.close();
    expect(told.carried).toEqual(ROOTS);
    expect(told.failed).toEqual([]);
    expect(await carriedText(dir, "s1")).toContain("Fixture: a line only the log holds.");
    expect(await listing(folder)).toEqual(before);
  } finally {
    await chmod(folder, 0o755).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a root the published build played a turn on after it was carried has the lines it gained carried, and is told carried in part where the user looks: in the session's reads, on the root among the earlier databases, once on the trace of the run that opened the chat, and in the log", async () => {
  const { s, dir } = await started([{ pieces: [{ text: "<reply>Fixture: the lamp holds.</reply>" }] }, { pieces: [{ text: "<reply>Fixture: the lamp holds again.</reply>" }] }]);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 2 });
  await s.harness.close();
  // The user went back to the published build and played a turn on s1: its database as that build left it (`fixtures/make-build-4-chat-again.ts`).
  const earlier = join(dir, SESSIONS, "s1", "rph.sqlite");
  await cp(join(import.meta.dir, "fixtures", "build-4-chat-again", "s1", "rph.sqlite"), earlier);
  await s.restart(true);
  // A code and its facts: the lines it carried, by session; no sentence of the harness's in it.
  const inPart: SeatUnkept = { code: "seat_carried_in_part", path: earlier, lines: { s1: expect.any(Number) as unknown as number } };
  const logLine = "An earlier database was written again after it was carried into its chat's database; the lines it gained were carried, and what else it gained was not.";
  expect((await s.turn(request("t6", { lead: "chief", scope: at("s2", "t6"), parent: "t4" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t7", { lead: "chief", scope: at("s2", "t7"), parent: "t6" }))).outcome.status).toBe("released");
  // Told once, on the trace of the run that opened the chat.
  const told = s.trace.records.map((record) => record.event).filter((event) => event.kind === "session" && "code" in event && event.code === "seat_carried_in_part");
  expect(told).toEqual([expect.objectContaining({ change: "unkept", code: inPart.code, path: earlier })]);
  expect(s.trace.records.find((record) => record.event === told[0])?.run).toEqual(s.trace.records.find((record) => record.event.kind === "run_started")?.run);
  // The lines it gained are read: the turn it played is the session's third.
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 3, unkept: inPart });
  expect((await s.harness.sessions.earlier(USER, CHAT)).find((one) => one.session === "s1")?.state).toEqual({ carried: expect.any(Number), inPart });
  expect(s.logged.filter((line) => line.message === logLine)).toEqual([expect.objectContaining({ level: "warn" })]);
  // Opened again, nothing is carried or told again, and it is still said.
  await s.restart(true);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 3, unkept: inPart });
  expect(s.logged.filter((line) => line.message === logLine)).toHaveLength(1);
});
