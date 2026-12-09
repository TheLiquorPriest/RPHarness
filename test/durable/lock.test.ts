// One process writes a root session's database at a time (the review of the seat, its findings 2
// and 11). While a process has it open, another process's open is refused at once with `seat_held`,
// to write or to read, and takes nothing over; once the first has gone, it opens. Within one process
// every harness that asks for the same database, however its path is written, is given the same seat.
// The other process is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DurablePort, Log } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { SeatHeld } from "../../src/durable/sqlite";
import { CHAT, request, stage, USER } from "../harness/support";

const OPTIONS = { restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined };

if (process.env.LOCK_RACE !== undefined) {
  // A process of a race: at the moment it is given it opens a database no process has made yet, says what came of it, holds it a moment and goes.
  await Bun.sleep(Math.max(0, Number(process.env.LOCK_RACE_AT) - Date.now()));
  try {
    const seat = await Seat.open({ file: process.env.LOCK_RACE, ...OPTIONS });
    process.stdout.write("opened\n");
    await Bun.sleep(300);
    await seat.close();
  } catch (error) {
    process.stdout.write(`${(error as { code?: string }).code ?? String(error)}\n`);
  }
} else if (process.env.LOCK_READ_LOOP !== undefined) {
  // A host that reads alone, looking at the chat back to back for the time it is given: each look opens the chat's database, and lets it go once done.
  const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal", idle: 600_000 };
  const port: DurablePort = { file: async () => process.env.LOCK_READ_LOOP!, earlierSessions: async () => [], earlier: async (owner) => join(process.env.LOCK_READ_LOOP!, "..", "sessions", owner.session, "rph.sqlite"), readOnly: true };
  const seats = new Seats(port, { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }, settings);
  const until = Date.now() + Number(process.env.LOCK_READ_FOR);
  let looks = 0;
  process.stdout.write("looking\n");
  while (Date.now() < until) {
    try {
      (await seats.hold({ user: USER, chat: CHAT, session: "s1" }, settings)).release();
      looks += 1;
    } catch {
      await Bun.sleep(1);
    }
  }
  await seats.close();
  process.stdout.write(`${looks}\n`);
} else if (process.env.LOCK_HOLD_FOR !== undefined) {
  // A host that reads alone, holding the database for the time it is given, then letting it go.
  const seat = await Seat.open({ file: process.env.LOCK_HOLD_FILE!, ...OPTIONS, readOnly: true });
  process.stdout.write("open\n");
  await Bun.sleep(Number(process.env.LOCK_HOLD_FOR));
  await seat.close();
} else if (process.env.LOCK_CHILD !== undefined) {
  // The other process: it opens the database, says so, and keeps it open until it is killed (held by the global object: a seat nothing holds is collected, and its database closed with it).
  (globalThis as { kept?: Seat }).kept = await Seat.open({ file: process.env.LOCK_CHILD, ...OPTIONS });
  process.stdout.write("open\n");
  setInterval(() => undefined, 60_000);
} else {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  test("two processes opening at once a database neither has made are each opened or refused with seat_held, never with SQLite's busy, and the database opens soundly after", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    for (let round = 0; round < 6; round += 1) {
      const file = join(dir, `race-${round}`, "rph.sqlite");
      const at = String(Date.now() + 700);
      const children = [0, 1].map(() => Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, LOCK_RACE: file, LOCK_RACE_AT: at }, stdout: "pipe", stderr: "inherit" }));
      const said = await Promise.all(children.map(async (child) => (await new Response(child.stdout).text()).trim()));
      // Both may be refused, where each found the other at it; never both opened.
      expect(said.filter((one) => one !== "opened" && one !== "seat_held")).toEqual([]);
      expect(said.filter((one) => one === "opened").length).toBeLessThanOrEqual(1);
      await (await Seat.open({ file, ...OPTIONS })).close();
    }
  }, 30_000);

  /** This file run again, holding `file` open until it is killed. */
  async function holder(file: string): Promise<Bun.Subprocess<"ignore", "pipe", "inherit">> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, LOCK_CHILD: file }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("open")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    return child;
  }

  test("while another process has a session's database open, an open here is refused at once with seat_held, to write or to read; once it has gone, the database opens", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const file = join(dir, "sessions", "s1", "rph.sqlite");
    const child = await holder(file);
    try {
      for (const readOnly of [false, true]) {
        const refused = await Seat.open({ file, ...OPTIONS, ...(readOnly ? { readOnly: true } : {}) }).then(
          () => undefined,
          (error: unknown) => error,
        );
        expect(refused).toBeInstanceOf(SeatHeld);
        expect((refused as SeatHeld).code).toBe("seat_held");
        expect((refused as SeatHeld).message).toContain("Another process has this session's database open");
      }
    } finally {
      child.kill(9);
      await child.exited;
    }
    const seat = await Seat.open({ file, ...OPTIONS });
    await seat.close();
  });

  test("a forget while another process holds the chat's database past the wait answers it refused as held, takes nothing and throws nothing", async () => {
    const s = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
    const file = await s.env.durable!.file({ user: USER, chat: CHAT });
    await s.restart(true);
    const child = await holder(file);
    try {
      expect(await s.harness.sessions.forget({ user: USER, chat: CHAT, session: "s1" })).toEqual({ session: "s1", refused: "held", code: "seat_held", path: expect.any(String) });
    } finally {
      child.kill(9);
      await child.exited;
    }
    expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 1 });
    await s.close();
  }, 30_000);

  test("a branch's first open waits for a reader of its source to let it go, and begins as its copy", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const log: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal", heldWaitMs: 2000 };
    const port: DurablePort = { file: async (owner) => join(dir!, "chat" in owner ? owner.chat! : "own", "rph.sqlite"), earlierSessions: async () => [], earlier: async (owner) => join(dir!, "earlier", owner.session, "rph.sqlite") };
    const made = new Seats(port, log, settings);
    (await made.hold({ user: USER, chat: "source", session: "s1" }, settings)).release();
    await made.close();
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, LOCK_HOLD_FOR: "300", LOCK_HOLD_FILE: join(dir, "source", "rph.sqlite") }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    await reader.read();
    reader.releaseLock();
    const seats = new Seats(port, log, settings);
    seats.ancestors = async () => ["source"];
    try {
      (await seats.hold({ user: USER, chat: "branch", session: "s1" }, settings)).release();
    } finally {
      await seats.close();
      await child.exited;
    }
    expect(existsSync(join(dir, "branch", "rph.sqlite"))).toBe(true);
  }, 30_000);

  test("a stop while a turn waits for another process's hold on its database ends the wait at once, and the turn stopped", async () => {
    const s = await stage({ durable: true, config: "durable:\n  readerWaitMs: 20000\n", files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }, { pieces: [{ text: "<reply>Never.</reply>" }] }] });
    expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
    const file = await s.env.durable!.file({ user: USER, chat: CHAT });
    await s.restart(true);
    const child = await holder(file);
    try {
      const stop = new AbortController();
      const began = Date.now();
      const turn = s.turn(request("t2", { lead: "keeper", parent: "t1" }), undefined, stop.signal);
      await Bun.sleep(300);
      stop.abort();
      expect((await turn).outcome.status).toBe("stopped");
      expect(Date.now() - began).toBeLessThan(5000);
    } finally {
      child.kill(9);
      await child.exited;
      await s.close();
    }
  }, 30_000);

  test("a wait for a database a stop ends is told by the code a stopped run carries, in no words of its own", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const log: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" };
    const port: DurablePort = { file: async (owner) => join(dir!, "chat" in owner ? owner.chat! : "own", "rph.sqlite"), earlierSessions: async () => [], earlier: async (owner) => join(dir!, "earlier", owner.session, "rph.sqlite") };
    const seats = new Seats(port, log, settings);
    const stop = new AbortController();
    stop.abort();
    try {
      const error = await seats.hold({ user: USER, chat: CHAT, session: "s1" }, settings, "step", stop.signal).then(() => undefined, (failed: unknown) => failed);
      expect(error).toMatchObject({ name: "AbortError", code: "stopped", message: "" });
    } finally {
      await seats.close();
    }
  });

  test("a turn whose scene's database another process holds fails in the refusal's words, played nowhere", async () => {
    const s = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [] });
    const asked = request("t1", { lead: "keeper" });
    const child = await holder(await s.env.durable!.file({ user: USER, chat: CHAT }));
    try {
      const { outcome } = await s.turn(asked);
      expect(outcome.status).toBe("failed");
      expect(JSON.stringify(outcome)).toContain("Another process has this session's database open");
      expect(s.model.requests).toHaveLength(0);
    } finally {
      child.kill(9);
      await child.exited;
    }
  });

  test("a host that only looks reads a played session from its database and changes nothing of it; beside a process that holds it, it still lists the chat's sessions, and answers one it cannot read now as the index saw it, saying seat_held", async () => {
    const s = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
    const file = await s.env.durable!.file({ user: USER, chat: CHAT });
    await s.restart("read");
    const before = await Bun.file(file).bytes();
    const scope = { user: USER, chat: CHAT, session: "s1" };
    expect((await s.harness.sessions.get(scope))?.turns).toBe(1);
    await s.restart("read");
    expect(await Bun.file(file).bytes()).toEqual(before);
    const child = await holder(file);
    try {
      const held = { code: "seat_held", path: expect.any(String) };
      expect(await s.harness.sessions.get(scope)).toMatchObject({ id: "s1", turns: 1, unkept: held });
      // The list is the chat's index: what it says needs nothing of the database, which no earlier build's stands beside.
      expect((await s.harness.sessions.list(USER, CHAT)).sessions).toEqual([expect.objectContaining({ id: "s1", turns: 1 })]);
    } finally {
      child.kill(9);
      await child.exited;
    }
  });

  test("a writer's open beside a host that reads alone, looking back to back, waits for a look to end and opens, said while it waits; it is not refused as held", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const file = join(dir, "rph.sqlite");
    const log: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal", heldWaitMs: 2000 };
    const port: DurablePort = { file: async () => file, earlierSessions: async () => [], earlier: async (owner) => join(dir!, "sessions", owner.session, "rph.sqlite") };
    const owner = { user: USER, chat: CHAT, session: "s1" };
    const made = new Seats(port, log, settings);
    (await made.hold(owner, settings)).release();
    await made.close();
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, LOCK_READ_LOOP: file, LOCK_READ_FOR: "4000" }, stdout: "pipe", stderr: "inherit" });
    const out = new Response(child.stdout).text();
    await Bun.sleep(500);
    try {
      for (let round = 0; round < 8; round += 1) {
        const seats = new Seats(port, log, settings);
        // The host's clock: what the run's view says the wait began at.
        seats.now = () => 4242;
        const told: (number | undefined)[] = [];
        const unwatch = seats.watchHeld(USER, CHAT, (since) => told.push(since));
        const held = await seats.hold(owner, settings);
        held.release();
        unwatch();
        await seats.close();
        // Where it waited, it was said, since the host's time it began, and then said to be over.
        if (told.length > 0) expect(told).toEqual([4242, undefined]);
        await Bun.sleep(50);
      }
    } finally {
      await child.exited;
    }
    // The reader looked all the while.
    expect(Number((await out).trim().split("\n").at(-1))).toBeGreaterThan(100);
  }, 30_000);

  test("the mark a writer killed while it waited left beside the database is gone once a writer opens it", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const file = join(dir, "rph.sqlite");
    const log: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal", heldWaitMs: 2000 };
    const port: DurablePort = { file: async () => file, earlierSessions: async () => [], earlier: async (owner) => join(dir!, "sessions", owner.session, "rph.sqlite") };
    const owner = { user: USER, chat: CHAT, session: "s1" };
    const made = new Seats(port, log, settings);
    (await made.hold(owner, settings)).release();
    await made.close();
    await writeFile(`${file}.writer-waiting`, "");
    const seats = new Seats(port, log, settings);
    (await seats.hold(owner, settings)).release();
    await seats.close();
    expect(existsSync(`${file}.writer-waiting`)).toBe(false);
  });

  test("two harnesses of one process asking for the same database, its path written two ways, are given one seat", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const real = join(dir, "chats", "lighthouse");
    await mkdir(join(real, "sessions", "s1"), { recursive: true });
    await symlink(real, join(dir, "linked"));
    const log: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" };
    const port = (folder: string): DurablePort => ({ file: async (owner) => ("chat" in owner ? join(dir!, folder, "rph.sqlite") : join(dir!, folder, "jobs", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(dir!, folder, "sessions", owner.session, "rph.sqlite") });
    const one = new Seats(port("chats/lighthouse"), log, settings);
    const two = new Seats(port("linked"), log, settings);
    const owner = { user: "reader", chat: "lighthouse", session: "s1" };
    const first = await one.hold(owner, settings);
    const second = await two.hold(owner, settings);
    expect(second.seat).toBe(first.seat);
    first.release();
    second.release();
    await one.close();
    await two.close();
  });
}
