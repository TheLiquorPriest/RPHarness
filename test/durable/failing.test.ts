// A session's database that fails (the review of the seat, its finding 3). A seat whose storage
// pi durable reports failed is let go and closed, so the next hold opens the database again rather
// than being given the dead one; and a session whose database cannot be opened holds its lines,
// says so once, and writes them, in order, with the first write that lands, as a session file does.
// Every text is invented.
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Log } from "../../src/contract";
import { Seat, type SeatOptions } from "../../src/durable/seat";
import { type SeatSettings, Seats } from "../../src/durable/seats";
import { CHAT, request, stage, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n";
const HELD = "The session file could not be written; its lines are held, and go out with the next write that lands.";
const LANDED = "The session file is written again; the lines it held went out late.";

test("a seat whose storage pi durable reports failed is let go and closed: the next hold opens the database again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-failing-"));
  try {
    const reports: SeatOptions["report"][] = [];
    const warned: string[] = [];
    const log: Log = { debug: () => undefined, info: () => undefined, warn: (message) => void warned.push(message), error: () => undefined };
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" };
    const seats = new Seats({ file: async (owner) => ("chat" in owner ? join(dir, "rph.sqlite") : join(dir, "jobs", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(dir, "sessions", owner.session, "rph.sqlite") }, log, settings, (options) => {
      reports.push(options.report);
      return Seat.open(options);
    });
    const owner = { user: USER, chat: CHAT, session: "s1" };
    const first = await seats.hold(owner, settings);
    first.release();
    // What pi durable says once when the Session's storage fails.
    reports[0]!({ kind: "storage_failed", error: new Error("Fixture: the disk went away.") } as unknown as Parameters<SeatOptions["report"]>[0]);
    expect(warned).toEqual(["pi durable reported a failure in a chat's database."]);
    const second = await seats.hold(owner, settings);
    expect(second.seat).not.toBe(first.seat);
    expect(reports).toHaveLength(2);
    // The new seat works: it finds and makes conversations as the first did.
    expect(await second.seat.find("session:s1", BACKGROUND_CONTEXT)).toBeUndefined();
    expect(await second.seat.conversation("session:s1", BACKGROUND_CONTEXT)).toBeDefined();
    second.release();
    await seats.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a session whose database cannot be opened plays its turn, its reply standing, holds its lines, says so once, and writes them in order with the next turn that opens it", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "<reply>The tide is out.</reply>" }] }, { pieces: [{ text: "<reply>The tide turns.</reply>" }] }] });
  const file = await s.env.durable!.file({ user: USER, chat: CHAT });
  // A folder where the database would be: SQLite cannot open it.
  await mkdir(file, { recursive: true });
  const first = await s.turn(request("t1", { lead: "keeper" }));
  // Its reply stands in the chat; a run whose lines are still not written ends failed after it, as on a session file.
  expect(first.outcome).toMatchObject({ released: true, status: "failed" });
  expect(s.logged.filter((line) => line.message === HELD)).toHaveLength(1);
  expect(s.logged.filter((line) => line.message === LANDED)).toHaveLength(0);
  await rmdir(file);
  const second = await s.turn(request("t2", { lead: "keeper", parent: "t1" }));
  expect(second.outcome.status).toBe("released");
  expect(s.logged.filter((line) => line.message === HELD)).toHaveLength(1);
  expect(s.logged.filter((line) => line.message === LANDED)).toHaveLength(1);
  // Read again from the database alone, after a restart: both turns, in order.
  await s.restart(true);
  const session = await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" });
  expect(session?.turns).toBe(2);
});
