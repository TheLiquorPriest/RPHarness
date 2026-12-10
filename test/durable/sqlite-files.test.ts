// What a chat's database and the telemetry file beside it leave on the disk: after a clean close only
// the database file, nothing of SQLite's log beside either (`node:sqlite` has no file control to turn
// off the persistent WAL the SQLite macOS ships keeps; Bun's node:sqlite clears it at every open, and Pi's
// adapter folds the log into the file at close); and after a process was killed, which leaves the log
// beside each file, the next open recovers what was committed and its clean close leaves the file alone
// again. The killed process is this file run again. Every text is invented.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { DurablePort, Log } from "../../src/contract";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { entriesOf } from "../../src/durable/view";
import { USER } from "../harness/support";

const SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal", telemetry: { keepDays: 7, queuedSpans: 10_000, sinkWaitMs: 10_000 } };
const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const OWNER = { user: USER, chat: "c-1", session: "s1" };
const LINES = "Fixture: the lamp was trimmed.\n";

/** Seats over a folder: a chat's database and its telemetry file beside it. */
function seatsIn(dir: string): Seats {
  const port: DurablePort = { file: async (owner) => join(dir, "chat" in owner ? owner.chat : `_${owner.session}`, "rph.sqlite"), earlierSessions: async () => [], earlier: async (owner) => join(dir, owner.chat ?? "_", "sessions", owner.session, "rph.sqlite") };
  const seats = new Seats(port, QUIET, SETTINGS);
  seats.roots = async () => [];
  seats.ancestors = async () => [];
  return seats;
}

/** What the chat's folder holds, by name. */
async function listed(dir: string): Promise<string[]> {
  return (await readdir(join(dir, "c-1"))).sort();
}

/** The entries the chat's session wrote, as the database holds them. */
async function writtenIn(seats: Seats): Promise<unknown[]> {
  const held = await seats.hold(OWNER, SETTINGS);
  try {
    const conversation = (await held.seat.harness.conversation((await held.seat.find("session:s1", BACKGROUND_CONTEXT))!, BACKGROUND_CONTEXT))!;
    return (await entriesOf(conversation, BACKGROUND_CONTEXT)).filter((entry) => entry.kind === "rph.session").map((entry) => entry.data);
  } finally {
    held.release();
  }
}

/** Writes the session's lines in the chat's database, as a turn does. */
async function write(seats: Seats): Promise<void> {
  const held = await seats.hold(OWNER, SETTINGS);
  try {
    const conversation = (await held.seat.harness.conversation(await held.seat.conversation("session:s1", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
    await (await conversation.submit({ type: "write", entry: { kind: "rph.session", data: { lines: LINES } } }, BACKGROUND_CONTEXT)).status(BACKGROUND_CONTEXT);
  } finally {
    held.release();
  }
}

if (process.env.SQLITE_FILES_CHILD !== undefined) {
  // The process that is killed: it writes, says so, and keeps the chat's database and its telemetry file open until it is killed.
  const seats = seatsIn(process.env.SQLITE_FILES_CHILD);
  await write(seats);
  process.stdout.write("written\n");
  setInterval(() => undefined, 60_000);
} else {
  test("a chat's database and the telemetry file beside it leave only themselves after a clean close, and what was written stands when they are opened again", async () => {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "rph-sqlite-files-"));
    try {
      const seats = seatsIn(dir);
      await write(seats);
      await seats.close();
      expect(await listed(dir)).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
      const again = seatsIn(dir);
      try {
        expect(await writtenIn(again)).toEqual([{ lines: LINES }]);
      } finally {
        await again.close();
      }
      expect(await listed(dir)).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a chat's database and its telemetry file a killed process left with their logs are recovered at the next open, and are left alone at its clean close", async () => {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "rph-sqlite-files-"));
    try {
      const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, SQLITE_FILES_CHILD: dir }, stdout: "pipe", stderr: "inherit" });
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
      // What the kill left: the logs of both files, which only SQLite's next open can fold in.
      expect(existsSync(join(dir, "c-1", "rph.sqlite-wal"))).toBe(true);
      expect(existsSync(join(dir, "c-1", "rph.sqlite.telemetry-wal"))).toBe(true);
      const seats = seatsIn(dir);
      try {
        expect(await writtenIn(seats)).toEqual([{ lines: LINES }]);
      } finally {
        await seats.close();
      }
      expect(await listed(dir)).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
