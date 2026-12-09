// One database for a chat (task 4.112):
// every conversation of a chat's agents is in the chat's one database, beside its `sessions/`, its
// scenes' sessions, its standing sessions and its talks with all beneath them, and no root session of
// the chat has one of its own; while another process holds the chat's database, a turn in any session
// of the chat is refused at once with seat_held, played nowhere; and two talk threads of the chat with
// the same agent keep two conversations; a branched chat's database, the first time any work of it
// opens it, begins as a copy of its nearest ancestor's, unless the chat has earlier databases of its
// own to carry. The other process is this file run again. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { DurablePort, Log } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { CHARACTER, CHAT, request, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";

const OPTIONS = { restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined };

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [say]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\nstanding: true\ntools: []\n---\nFixture GM: rule on what you are asked.\n";
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: []\n---\nFixture keeper: you answer the player about the lighthouse.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/gm.md": GM, ".agents/keeper.md": KEEPER };

/** The chat's folder and its one database (design 5.1; RPE's place, as ruled), under a stage's folder. */
const CHAT_FOLDER = join("files", "chats", CHARACTER, CHAT);

if (process.env.CHAT_SEAT_CHILD !== undefined) {
  // The other process: it opens the chat's database, says so, and keeps it open until it is killed (held by the global object, so it is not collected).
  (globalThis as { kept?: Seat }).kept = await Seat.open({ file: process.env.CHAT_SEAT_CHILD, ...OPTIONS });
  process.stdout.write("open\n");
  setInterval(() => undefined, 60_000);
} else {
  let open: Stage | undefined;
  afterEach(async () => {
    await open?.close();
    open = undefined;
  });

  /** This file run again, holding `file` open until it is killed. */
  async function holder(file: string): Promise<Bun.Subprocess<"ignore", "pipe", "inherit">> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, CHAT_SEAT_CHILD: file }, stdout: "pipe", stderr: "inherit" });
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

  const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });

  test("two scenes' sessions, a standing session and a talk of one chat keep their work in the chat's one database, and no root session of the chat has one of its own", async () => {
    const s = (open = await stage({
      durable: true,
      files: FILES,
      answers: [
        { pieces: [{ call: "say", args: { to: "@gm", text: "Fixture words: rule on the climb.", wait: true }, id: "say-1" }] },
        { pieces: [{ text: "Fixture ruling: the climb holds." }] },
        { pieces: [{ text: "<reply>Fixture: she climbs.</reply>" }] },
        { pieces: [{ text: "<reply>Fixture: the storm reaches the cove.</reply>" }] },
        { pieces: [{ text: "Fixture: the lamp was lit at dusk." }] },
      ],
    }));
    expect((await s.turn(request("t1", { lead: "chief", scope: at("s1", "t1") }))).outcome.status).toBe("released");
    expect((await s.turn(request("t2", { lead: "chief", scope: at("s2", "t2") }))).outcome.status).toBe("released");
    await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: was the lamp lit?", new WatchedSink());
    await s.harness.close();
    expect(existsSync(join(s.dir, CHAT_FOLDER, "rph.sqlite"))).toBe(true);
    const sessions = join(s.dir, CHAT_FOLDER, "sessions");
    const own = (await readdir(sessions)).filter((session) => existsSync(join(sessions, session, "rph.sqlite")));
    expect(own).toEqual([]);
  });

  test("while another process holds the chat's database, a turn in any session of that chat is refused at once with seat_held, played nowhere", async () => {
    const s = (open = await stage({ durable: true, files: FILES, answers: [{ pieces: [{ text: "<reply>Fixture: never played.</reply>" }] }] }));
    const child = await holder(join(s.dir, CHAT_FOLDER, "rph.sqlite"));
    try {
      const { outcome } = await s.turn(request("t1", { lead: "chief", scope: at("s2", "t1") }));
      expect(outcome.status).toBe("failed");
      expect(JSON.stringify(outcome)).toContain("Another process has");
      expect(s.model.requests).toHaveLength(0);
    } finally {
      child.kill(9);
      await child.exited;
    }
  });

  test("two talk threads of one chat with the same agent keep two conversations: neither's next message holds the other's", async () => {
    const s = (open = await stage({
      durable: true,
      files: FILES,
      answers: [
        { pieces: [{ text: "Fixture: the lamp was lit at dusk." }] },
        { pieces: [{ text: "Fixture: the boat came at noon." }] },
        { pieces: [{ text: "Fixture: three nights running." }] },
        { pieces: [{ text: "Fixture: it left at one." }] },
      ],
    }));
    const one = { user: USER, chat: CHAT, session: "talk-1" };
    const two = { user: USER, chat: CHAT, session: "talk-2" };
    await s.harness.talk!(one, "keeper", "Fixture: was the lamp lit?", new WatchedSink());
    await s.harness.talk!(two, "keeper", "Fixture: did the boat come?", new WatchedSink());
    await s.harness.talk!(one, "keeper", "Fixture: how many nights?", new WatchedSink());
    await s.harness.talk!(two, "keeper", "Fixture: when did it leave?", new WatchedSink());
    const sent = (at: number) => s.model.requests[at]!.messages.map((message) => (typeof message.content === "string" ? message.content : textOf(message))).join("\n");
    expect(sent(2)).toContain("Fixture: the lamp was lit at dusk.");
    expect(sent(2)).not.toContain("Fixture: the boat came at noon.");
    expect(sent(3)).toContain("Fixture: the boat came at noon.");
    expect(sent(3)).not.toContain("Fixture: the lamp was lit at dusk.");
  });

  test("a branched chat's database, the first time any work of it opens it, begins as a copy of its nearest ancestor's, unless the chat has earlier databases of its own to carry", async () => {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "rph-branch-"));
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" };
    const quiet: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const port: DurablePort = { file: async (owner) => join(dir, "chat" in owner ? owner.chat : `_${owner.session}`, "rph.sqlite"), earlierSessions: async () => [], earlier: async (owner) => join(dir, owner.chat ?? "_", "sessions", owner.session, "rph.sqlite") };
    const seats = new Seats(port, quiet, settings);
    seats.roots = async (_user, chat) => (chat === "c-own" ? ["s-old"] : []);
    seats.ancestors = async ({ chat }) => (chat === "c-1" ? [] : ["c-1"]);
    try {
      const source = await seats.hold({ user: USER, chat: "c-1", session: "s1" }, settings);
      await (await source.seat.harness.conversation(await source.seat.conversation("session:s1", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!.submit({ type: "write", entry: { kind: "rph.session", data: { lines: "Fixture: before the branch.\n" } } }, BACKGROUND_CONTEXT);
      source.release();
      // A turn of the branch, its first work, opens its database: the source's, as it stood.
      const branch = await seats.hold({ user: USER, chat: "c-2", session: "s2" }, settings);
      expect(await branch.seat.find("session:s1", BACKGROUND_CONTEXT)).toBeDefined();
      branch.release();
      const own = await seats.hold({ user: USER, chat: "c-own", session: "s3" }, settings);
      expect(await own.seat.find("session:s1", BACKGROUND_CONTEXT)).toBeUndefined();
      own.release();
    } finally {
      await seats.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  /** What a process killed while it copies a database leaves at `making`: the copy as far as it went, and its hot journal. The killed process is a script run for it. */
  async function killedCopying(making: string): Promise<void> {
    const script = `const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(making)}); db.exec("PRAGMA journal_mode = DELETE"); db.exec("PRAGMA cache_size = 1"); db.exec("CREATE TABLE t (x BLOB)"); db.exec("BEGIN"); for (let n = 0; n < 200; n += 1) db.exec("INSERT INTO t VALUES (randomblob(4096))"); console.log("cut"); setInterval(() => undefined, 60000);`;
    await mkdir(dirname(making), { recursive: true });
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("cut")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    child.kill(9);
    await child.exited;
    expect([existsSync(making), existsSync(`${making}-journal`)]).toEqual([true, true]);
  }

  test("a kill during a branch's copy, or before its move into place, leaves nothing of the copy: the next open finds the branch's database whole, copied again, or makes it afresh where there is nothing to copy", async () => {
    const dir = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "rph-branch-"));
    const settings: SeatSettings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal", telemetry: { keepDays: 7, queuedSpans: 10_000, sinkWaitMs: 10_000 } };
    const quiet: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const fileOf = (chat: string): string => join(dir, chat, "rph.sqlite");
    const port: DurablePort = { file: async (owner) => ("chat" in owner ? fileOf(owner.chat) : join(dir, `_${owner.session}`, "rph.sqlite")), earlierSessions: async () => [], earlier: async (owner) => join(dir, owner.chat ?? "_", "sessions", owner.session, "rph.sqlite") };
    const seats = new Seats(port, quiet, settings);
    seats.roots = async () => [];
    // c-2 and c-4 were branched from c-1; c-3's source is gone, so there is nothing to copy.
    seats.ancestors = async ({ chat }) => (chat === "c-2" || chat === "c-4" ? ["c-1"] : []);
    const listed = async (chat: string): Promise<string[]> => (await readdir(join(dir, chat))).sort();
    /** Whether a chat's telemetry holds the source's mark, read from a copy of it. */
    const marked = (chat: string): boolean => {
      const copy = join(dir, `${chat}-telemetry-read.sqlite`);
      copyFileSync(`${fileOf(chat)}.telemetry`, copy);
      const db = new DatabaseSync(copy);
      try {
        return db.prepare("SELECT name FROM sqlite_master WHERE name = 'fixture_source'").get() !== undefined;
      } finally {
        db.close();
        rmSync(copy, { force: true });
      }
    };
    try {
      const source = await seats.hold({ user: USER, chat: "c-1", session: "s1" }, settings);
      await (await source.seat.harness.conversation(await source.seat.conversation("session:s1", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!.submit({ type: "write", entry: { kind: "rph.session", data: { lines: "Fixture: before the branch.\n" } } }, BACKGROUND_CONTEXT);
      source.release();
      // The source's telemetry, told apart from any other by a mark of the test's.
      const mark = new DatabaseSync(`${fileOf("c-1")}.telemetry`);
      mark.exec("CREATE TABLE fixture_source (x)");
      mark.close();
      // Killed in the copy: the copy as far as it went, and its journal.
      for (const chat of ["c-2", "c-3"]) await killedCopying(`${fileOf(chat)}.copying`);
      // Killed after the copy, before its move into place: the copy whole.
      await mkdir(join(dir, "c-4"), { recursive: true });
      expect(await seats.copy({ user: USER, chat: "c-1" }, `${fileOf("c-4")}.copying`)).toMatchObject({ copied: true });
      for (const [chat, copied] of [["c-2", true], ["c-3", false], ["c-4", true]] as const) {
        const branch = await seats.hold({ user: USER, chat, session: "s2" }, settings);
        try {
          expect((await branch.seat.find("session:s1", BACKGROUND_CONTEXT)) !== undefined).toBe(copied);
        } finally {
          branch.release();
        }
      }
      await seats.close();
      // Each branch's folder holds its database and the telemetry beside it, its own, begun at its first work (none of the source's records), and nothing of a copy.
      for (const chat of ["c-2", "c-3", "c-4"]) expect(await listed(chat)).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
      expect(marked("c-1")).toBe(true);
      for (const chat of ["c-2", "c-3", "c-4"]) expect(marked(chat)).toBe(false);
    } finally {
      await seats.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
