// One process writes a root session's database at a time (the review of the seat, its findings 2
// and 11). While a process has it open, another process's open is refused at once with `seat_held`,
// to write or to read, and takes nothing over; once the first has gone, it opens. Within one process
// every harness that asks for the same database, however its path is written, is given the same seat.
// The other process is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DurablePort, Log } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { SeatHeld } from "../../src/durable/sqlite";
import { CHAT, request, stage, USER } from "../harness/support";

const OPTIONS = { restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined };

if (process.env.LOCK_CHILD !== undefined) {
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

  test("a turn whose scene's database another process holds fails in the refusal's words, played nowhere", async () => {
    const s = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [] });
    const asked = request("t1", { lead: "keeper" });
    const child = await holder(await s.env.durable!.earlier({ user: USER, chat: CHAT, session: asked.scope.session }));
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

  test("a host that only looks reads a played session from its database and changes nothing of it; beside a process that holds it, it is refused with seat_held", async () => {
    const s = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }] });
    expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
    const file = await s.env.durable!.earlier({ user: USER, chat: CHAT, session: "s1" });
    await s.restart("read");
    const before = await Bun.file(file).bytes();
    const scope = { user: USER, chat: CHAT, session: "s1" };
    expect((await s.harness.sessions.get(scope))?.turns).toBe(1);
    await s.restart("read");
    expect(await Bun.file(file).bytes()).toEqual(before);
    const child = await holder(file);
    try {
      const refused = await s.harness.sessions.get(scope).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect((refused as SeatHeld | undefined)?.code).toBe("seat_held");
    } finally {
      child.kill(9);
      await child.exited;
    }
  });

  test("two harnesses of one process asking for the same database, its path written two ways, are given one seat", async () => {
    dir = await mkdtemp(join(tmpdir(), "rph-lock-"));
    const real = join(dir, "chats", "lighthouse");
    await mkdir(join(real, "sessions", "s1"), { recursive: true });
    await symlink(real, join(dir, "linked"));
    const log: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" };
    const port = (folder: string): DurablePort => ({ file: async (owner) => ("chat" in owner ? join(dir!, folder, "rph.sqlite") : join(dir!, folder, "jobs", owner.session, "rph.sqlite")), earlier: async (owner) => join(dir!, folder, "sessions", owner.session, "rph.sqlite") });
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
