// A carry killed (task 4.112): a process carries the chat of the fixture `build-4-chat` and is
// killed, once while a root's commit is under way in SQLite (its rows written, not committed), and
// once between two roots; and, its carry in commits of one record each, between two commits of one
// root and in one of them. The next open, in another process, finds each root carried whole or not at
// all, carries the rest, leaves no copy of a carry behind (one a kill left is made again, never read
// as it stands), and every earlier file is as it was, by its hash. The killed process is this file
// run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { DurablePort, Log } from "../../src/contract";
import { carriedLinesKey } from "../../src/durable/carry";
import { Seat } from "../../src/durable/seat";
import { Seats, type HeldSeat, type SeatSettings } from "../../src/durable/seats";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { INDEX } from "../../src/durable/standing";
import { entriesOf } from "../../src/durable/view";
import { CHARACTER, CHAT, USER } from "../harness/support";

const FIXTURE = join(import.meta.dir, "fixtures", "build-4-chat");
const ROOTS = ["id-53", "s1", "s2", "st-gm", "talk-1"];
const SETTINGS: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: false, synchronous: "normal", telemetry: { keepDays: 7, queuedSpans: 10_000, sinkWaitMs: 10_000 } };
const QUIET: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
const OWNER = { user: USER, chat: CHAT, session: "s1" };

/** The chat's folder under a laid fixture. */
const chatOf = (dir: string): string => join(dir, "files", "chats", CHARACTER, CHAT);

function portOf(dir: string): DurablePort {
  const chat = chatOf(dir);
  return { file: async (owner) => ("chat" in owner ? join(chat, "rph.sqlite") : join(dir, "jobs", owner.session, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(chat, "sessions", owner.session, "rph.sqlite") };
}

/** Seats over a laid fixture, with its roots. */
function seatsOf(dir: string, open?: ConstructorParameters<typeof Seats>[3], settings: SeatSettings = SETTINGS): Seats {
  const seats = open !== undefined ? new Seats(portOf(dir), QUIET, settings, open) : new Seats(portOf(dir), QUIET, settings);
  seats.roots = async () => ROOTS;
  return seats;
}

const never = new Promise<never>(() => undefined);

if (process.env.CARRY_KILL_CHILD !== undefined) {
  // The process to kill: it carries the chat, in commits of the size it is told (none: the setting's default), and stops where it is told, saying so.
  const dir = process.env.CARRY_KILL_CHILD;
  const settings: SeatSettings = process.env.CARRY_KILL_BYTES !== undefined ? { ...SETTINGS, carryCommitBytes: Number(process.env.CARRY_KILL_BYTES) } : SETTINGS;
  const [where, nth] = (process.env.CARRY_KILL_AT ?? "").split(":") as ["commit" | "between", string];
  const at = Number(nth);
  const file = join(chatOf(dir), "rph.sqlite");
  let commits = 0;
  let armed = false;
  // In SQLite: once the carry's commit is armed, its transaction on the chat's database stops after its rows are written, before COMMIT.
  const transaction = NodeSqliteDatabase.prototype.transaction;
  NodeSqliteDatabase.prototype.transaction = function <T>(this: NodeSqliteDatabase, callback: (transaction: never) => Promise<T>): Promise<T> {
    if (!armed || (this as unknown as { database: { location(): string | null } }).database.location() !== file) return transaction.call(this, callback as never) as Promise<T>;
    armed = false;
    return transaction.call(this, (async (inside: never) => {
      const result = await callback(inside);
      process.stdout.write("cut\n");
      return never.then(() => result);
    }) as never) as Promise<T>;
  } as typeof transaction;
  const seats = seatsOf(dir, async (options) => {
    const seat = await Seat.open(options);
    const commit = seat.harness.commit.bind(seat.harness);
    seat.harness.commit = (async (change: Parameters<typeof commit>[0], context: Parameters<typeof commit>[1], more?: Parameters<typeof commit>[2]) => {
      commits += 1;
      if (where === "commit" && commits === at) armed = true;
      const result = await commit(change, context, more);
      if (where === "between" && commits === at) {
        process.stdout.write("cut\n");
        await never;
      }
      return result;
    }) as typeof commit;
    return seat;
  }, settings);
  await seats.hold(OWNER, settings);
  process.stdout.write("done\n");
  setInterval(() => undefined, 60_000);
} else {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  /** The fixture laid in a folder of its own. */
  async function laid(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "rph-carry-kill-"));
    dirs.push(dir);
    await cp(FIXTURE, dir, { recursive: true });
    return dir;
  }

  /** Each earlier file, by its path under the folder, and its SHA-256. */
  async function hashes(dir: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const sessions = join(chatOf(dir), "sessions");
    for await (const path of new Bun.Glob("**/*").scan({ cwd: sessions, onlyFiles: true, dot: true })) out.set(relative(dir, join(sessions, path)), createHash("sha256").update(await Bun.file(join(sessions, path)).bytes()).digest("hex"));
    return out;
  }

  /** What the chat's database holds of the carry: each session's carried pieces, the standing session's stretches, the talk's entries, the job's anchor, and each root's state. */
  async function summary(held: HeldSeat, seats: Seats): Promise<unknown> {
    const { seat } = held;
    const count = async (key: string): Promise<number> => {
      const id = await seat.find(key, seat.own);
      const handle = id !== undefined ? await seat.harness.conversation(id, seat.own) : undefined;
      return handle !== undefined ? (await entriesOf(handle, seat.own)).length : -1;
    };
    const pieces: Record<string, number> = {};
    for (const root of ROOTS) pieces[root] = await count(carriedLinesKey(root));
    return {
      pieces,
      stretches: ((await seat.harness.snapshot(INDEX, "gm", seat.own))?.stretches ?? []).length,
      standing: await count("standing:gm"),
      talk: await count("talk:talk-1:keeper"),
      job: (await seat.find("job:id-54", seat.own)) !== undefined,
      roots: (await seats.earlier(USER, CHAT, SETTINGS)).map((one) => [one.session, "carried" in one.state]),
    };
  }

  /** The chat carried in this process, whole: what it holds, and the chat's folder once it is closed (no copy of a carry left). */
  async function carried(dir: string): Promise<{ held: unknown; listed: string[] }> {
    const seats = seatsOf(dir);
    const held = await seats.hold(OWNER, SETTINGS);
    let summed: unknown;
    try {
      summed = await summary(held, seats);
    } finally {
      held.release();
      await seats.close();
    }
    return { held: summed, listed: (await readdir(chatOf(dir))).sort() };
  }

  /** This file run again over `dir`, killed where `at` says once it says it stands there. */
  async function killed(dir: string, at: string, bytes?: number): Promise<void> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, CARRY_KILL_CHILD: dir, CARRY_KILL_AT: at, ...(bytes !== undefined ? { CARRY_KILL_BYTES: String(bytes) } : {}) }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("cut") && !heard.includes("done")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    child.kill(9);
    await child.exited;
    expect(heard).toContain("cut");
  }

  test("a process killed while a root's commit is under way, or between two roots, leaves each root carried whole or not at all; the next open in another process carries the rest, leaves no copy behind, and every earlier file is as it was", async () => {
    const whole = await carried(await laid());
    // The chat's database, the telemetry beside it, its sessions' folder: nothing of a carry's copies, and no telemetry made for them.
    expect(whole.listed).toEqual(["rph.sqlite", "rph.sqlite.telemetry", "sessions"]);
    // The second root's commit, its rows written in SQLite and not committed; and the moment after the second root's commit, before the third's copy.
    for (const at of ["commit:2", "between:2"]) {
      const dir = await laid();
      const before = await hashes(dir);
      await killed(dir, at);
      const after = await carried(dir);
      expect(after).toEqual(whole);
      const now = await hashes(dir);
      expect([...before].filter(([path, hash]) => now.get(path) !== hash).map(([path]) => path)).toEqual([]);
    }
  }, 30_000);

  test("a process killed between two commits of one root's carry, or in one of them, leaves that root not carried; the next open takes out what it left, carries it whole, and holds what an uncut carry holds", async () => {
    const whole = await carried(await laid());
    // In commits of one record each: the first root (the job's, whose record and live job are its last commit) takes eight, the second twenty-six. In each of the first root's commits, written and not committed, and the moment after each; in the second root's first commit; after the second root's sixth (the fourteenth) and in its tenth.
    const first = Array.from({ length: 8 }, (_, n) => [`commit:${n + 1}`, `between:${n + 1}`]).flat();
    for (const at of [...first, "commit:9", "between:14", "commit:18"]) {
      const dir = await laid();
      const before = await hashes(dir);
      await killed(dir, at, 0);
      const after = await carried(dir);
      expect(after).toEqual(whole);
      const now = await hashes(dir);
      expect([...before].filter(([path, hash]) => now.get(path) !== hash).map(([path]) => path)).toEqual([]);
    }
  }, 180_000);
}
