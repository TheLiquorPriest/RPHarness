// The first open of a chat's database in a process reads the user's own `durable.*` settings, as
// every later open does (task 4.112): a read before any run has started opens it, and carries its
// earlier databases, with them. Every text is invented.
import { afterEach, expect, spyOn, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync } from "node:fs";
import { cp, link, mkdir, mkdtemp, open as claim, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initializeWriter, observeWriter, type DurablePort, type WriterHold } from "../../src";
import { StandingAdmissions } from "../../src/durable/forget-admission";
import { openSeatStore, Seat } from "../../src/durable/seat";
import { Seats } from "../../src/durable/seats";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { CHARACTER, CHAT, type Stage, stage, stageAt, USER } from "../harness/support";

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

async function reservation(chat?: string) {
  const s = open = await stage({ durable: true, answers: [] });
  const port = s.host.durable!;
  const session = "fresh";
  const where = chat === undefined ? { user: USER, session } : { user: USER, chat };
  const path = await port.file(where);
  await mkdir(dirname(path), { recursive: true });
  const file = await claim(path, "wx", 0o600);
  const { dev, ino } = await file.stat({ bigint: true }).finally(() => file.close());
  const scope = { user: USER, host: "harbour", generation: "g1", principal: "keeper",
    grant: { space: "account", kind: "owner", id: "keeper", rev: "one", digest: "first" } };
  const enrollment = { scope, chat, session, store: "book", writer: "primary", attempt: "initial",
    earlier: false, history: [], barred: true, file: { dev, ino } };
  const hold: WriterHold = { current: () => structuredClone(enrollment), original: () => undefined };
  const stop = new AbortController();
  const start = (disk: DurablePort = port, current = hold.current) => initializeWriter(disk, { current }, stop.signal);
  return { s, port, path, where, hold, stop, enrollment, start };
}

for (const chat of [CHAT, undefined]) test(`exclusive initialization and independent recovery of a new ${chat ? "chat" : "chatless"} store`, async () => {
  const { s, port, path, where, enrollment, hold, stop, start } = await reservation(chat);
  const { session, store, writer, attempt, scope, file } = enrollment;
  const { signal } = stop;
  await expect(observeWriter(port, hold, signal)).rejects.toThrow();
  const opening = spyOn(Seat, "open"), scanning = spyOn(SqliteStorage.prototype, "scanTasks");
  const commits = spyOn(SqliteStorage.prototype, "commit");
  try {
    await start();
    expect(opening).not.toHaveBeenCalled();
    expect(scanning).not.toHaveBeenCalled();
    expect(commits).not.toHaveBeenCalled();
  } finally { opening.mockRestore(); scanning.mockRestore(); commits.mockRestore(); }
  expect(await stat(path, { bigint: true })).toMatchObject(file);
  for (const suffix of ["-wal", "-shm", "-journal"]) expect(existsSync(path + suffix)).toBe(false);
  const before = await readFile(path);
  expect(before.length).toBeGreaterThan(0);
  await expect(start()).rejects.toThrow();
  expect(await readFile(path)).toEqual(before);
  const observed = await observeWriter(port, hold, signal);
  const seats = new Seats(port, s.host.log, DEFAULT_SETTINGS.durable);
  seats.guardRecovery({ acquire: async () => undefined, inventory: () => "ready", seat: () => observed.writer });
  const pending = () => observed.pending(scope.generation, undefined, 1, 65536, signal);
  try {
    expect(await pending()).toEqual({ items: [], done: true });
    expect(observed.writer.current()).toEqual({ user: USER, chat, session, generation: scope.generation, store, writer, attempt });
    expect(await readFile(path)).toEqual(before);
    const { db, storage } = await openSeatStore({ file: path, readOnly: true, inspect: true });
    try {
      expect(await db.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
      expect(await db.get("PRAGMA auto_vacuum")).toEqual({ auto_vacuum: 2 });
    } finally { await storage.close(BACKGROUND_CONTEXT); }
    const held = await seats.hold({ user: USER, chat, session }, seats.latest);
    try {
      await expect(start()).rejects.toMatchObject({ code: "seat_held" });
      expect(await pending()).toEqual({ items: [], done: true });
    } finally { await held.letGo(); }
    let excluded = false;
    seats.beforeClose = async () => {
      await expect(start()).rejects.toMatchObject({ code: "seat_held" });
      excluded = true;
    };
    await seats.close(true);
    expect(excluded).toBe(true);
    expect(await pending()).toEqual({ items: [], done: true });
    expect((await s.harness.sessions.copyStore(where, join(s.dir, "archive.sqlite"))).copied).toBe(true);
  } finally { observed.close(); await seats.close(true); }
});

test("a Seat opening the same empty file wins the interlock, as does a cold archive", async () => {
  const { s, port, path, where, start, enrollment } = await reservation(CHAT);
  let opening = false, copying = false;
  const seats = new Seats(port, s.host.log, DEFAULT_SETTINGS.durable, async options => {
    expect((await stat(path)).size).toBe(0);
    await expect(start()).rejects.toMatchObject({ code: "seat_held" });
    opening = true;
    return Seat.open(options);
  });
  const owner = { user: USER, chat: CHAT, session: enrollment.session };
  try {
    const held = await seats.hold(owner, seats.latest);
    await held.letGo();
    await seats.letGo(owner);
    expect(opening).toBe(true);
    seats.standingAdmissions = new StandingAdmissions();
    seats.checkStandingCopy = async () => {
      await expect(start()).rejects.toMatchObject({ code: "seat_held" });
      copying = true;
    };
    expect((await seats.copy(where, join(s.dir, "copy.sqlite"))).copied).toBe(true);
    expect(copying).toBe(true);
  } finally { await seats.close(true); }
});

test("only the exact live first enrollment can initialize its empty file", async () => {
  const { port, path, start, enrollment: e, stop, hold } = await reservation(CHAT);
  const bad: Partial<NonNullable<ReturnType<WriterHold["current"]>>>[] = [
    { barred: false }, { earlier: true }, { earlier: undefined }, { history: ["prior"] }, { attempt: undefined },
    { scope: { ...e.scope, user: "other" } }, { scope: { ...e.scope, grant: { ...e.scope.grant, rev: "" } } },
    { chat: undefined }, { writer: "" }, { store: "" }, { file: { ...e.file, ino: e.file.ino + 1n } },
  ];
  for (const change of bad) await expect(start(port, () => ({ ...e, ...change }))).rejects.toThrow();
  const implicit = { ...e };
  Reflect.deleteProperty(implicit, "chat");
  await expect(start(port, () => implicit)).rejects.toThrow();
  await expect(start({ ...port, readOnly: true })).rejects.toThrow();
  await expect(start(port, () => undefined)).rejects.toThrow();
  await expect(start({ ...port, earlierSessions: async () => ["prior"] })).rejects.toThrow();
  const changed = { ...port, async earlierSessions() { changed.file = port.file.bind(port); return []; } };
  await expect(start(changed)).rejects.toThrow();
  const missing = path + ".missing";
  await expect(start({ ...port, file: async () => missing })).rejects.toThrow();
  expect(existsSync(missing)).toBe(false);
  let calls = 0;
  await expect(start({ ...port, file: async () => ++calls === 1 ? path : missing })).rejects.toThrow();
  for (const change of [{ writer: "next" }, { attempt: "next" }, { store: "another" },
    { session: "new" }, { scope: { ...e.scope, generation: "new" } },
    { scope: { ...e.scope, grant: { ...e.scope.grant, digest: "new" } } }]) {
    let first = true;
    await expect(start(port, () => {
      if (!first) return { ...e, ...change };
      first = false;
      return hold.current();
    })).rejects.toThrow();
  }
  stop.abort(new Error("cancelled"));
  await expect(start()).rejects.toThrow("cancelled");
  expect((await stat(path)).size).toBe(0);
});

test("a reservation never adopts data, aliases or preexisting SQLite sidecars", async () => {
  const { port, path, start } = await reservation();
  const alias = path + ".alias";
  await link(path, alias);
  await expect(start()).rejects.toThrow();
  await rm(alias);
  await symlink(path, alias);
  await expect(start({ ...port, file: async () => alias })).rejects.toThrow();
  for (const ext of ["-wal", "-journal", "-shm"]) {
    await writeFile(path + ext, "kept");
    await expect(start()).rejects.toThrow();
    expect(await readFile(path + ext, "utf8")).toBe("kept");
    await rm(path + ext);
    await symlink(path + ".missing", path + ext);
    await expect(start()).rejects.toThrow();
    await rm(path + ext);
  }
  expect((await stat(path)).size).toBe(0);
  await writeFile(path, "prior");
  await expect(start()).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("prior");
});

test("a reserved inode lost before creation cannot initialize a replacement", async () => {
  const { path, port, start } = await reservation(CHAT);
  await expect(start({ ...port, async earlierSessions() {
    await rename(path, path + ".old");
    await writeFile(path, "", { flag: "wx" });
    return [];
  } })).rejects.toThrow();
  expect((await stat(path)).size).toBe(0);
  expect((await stat(path + ".old")).size).toBe(0);
});

test("the final closed-file lookup cannot endorse a replacement or alter its content", async () => {
  const { path, port, start } = await reservation();
  await expect(start({ ...port, async file() {
    if ((await stat(path)).size) {
      await rename(path, path + ".original");
      await writeFile(path, "replacement", { flag: "wx" });
    }
    return path;
  } })).rejects.toThrow();
  expect(await readFile(path, "utf8")).toBe("replacement");
  expect((await stat(path + ".original")).size).toBeGreaterThan(0);
});

test("withdrawal inside Pi's schema transaction denies commit and leaves the file unissued", async () => {
  const { path, start, enrollment } = await reservation();
  const original = SqliteStorage.open.bind(SqliteStorage);
  const opening = spyOn(SqliteStorage, "open").mockImplementation(async db => {
    const operation = original(db);
    queueMicrotask(() => { enrollment.barred = false; });
    return operation;
  });
  try {
    await expect(start()).rejects.toThrow("unavailable");
    expect(opening).toHaveBeenCalledTimes(1);
  } finally { opening.mockRestore(); }
  const db = new DatabaseSync(path, { readOnly: true });
  try { expect(db.prepare("SELECT name FROM sqlite_master").all()).toEqual([]); }
  finally { db.close(); }
  enrollment.barred = true;
  await expect(start()).rejects.toThrow();
});

test("creation excludes writers, copies, inspection and a second initializer through the final close", async () => {
  const { s, path, port, where, hold, start, stop, enrollment } = await reservation(CHAT);
  const seats = new Seats(port, s.host.log, DEFAULT_SETTINGS.durable);
  const owner = { user: USER, chat: CHAT, session: enrollment.session };
  const archive = join(s.dir, "refused.sqlite");
  const original = SqliteStorage.prototype.close;
  const closed = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const closing = spyOn(SqliteStorage.prototype, "close").mockImplementation(async function(this: SqliteStorage, context) {
    await original.call(this, context);
    closed.resolve();
    await finish.promise;
  });
  const making = start();
  try {
    await Promise.race([closed.promise, making.then(() => { throw new Error("early"); })]);
    await expect(start()).rejects.toThrow();
    await expect(observeWriter(port, hold, stop.signal)).rejects.toThrow();
    await expect(seats.hold(owner, seats.latest)).rejects.toThrow();
    await expect(seats.holdHistory(owner, enrollment.store, () => true)).rejects.toThrow();
    await expect(seats.copy(where, archive)).rejects.toThrow();
    expect(existsSync(archive)).toBe(false);
    stop.abort(new Error("cancelled"));
  } finally {
    finish.resolve();
    closing.mockRestore();
    await seats.close(true);
  }
  await expect(making).rejects.toThrow("cancelled");
  expect((await stat(path)).size).toBeGreaterThan(0);
  const observed = await observeWriter(port, hold, new AbortController().signal);
  observed.close();
});
