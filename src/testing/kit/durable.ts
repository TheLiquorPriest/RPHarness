// The kit's cases for the place of each chat's database and each root session's of no chat (task
// 4.112, `DurablePort`): where a host gives one, a chat's database has one absolute path, the same
// every time it is asked; a root session of no chat has its own, apart from it; an earlier build's
// database of each root session of a chat has the place it had then, one for each root session and
// apart from the chat's own; a seat opened at the chat's place keeps what it was given across a
// close; two root sessions of the chat held at once share the chat's one seat; the chat's store and
// a root session's of no chat, held by a seat, are each copied, for a backup, to a path the host
// names, the copy holding what was given; and an earlier build's database of a root session of the
// chat is carried into the chat's database at its open, read through a copy, and not again; and a
// session forgotten in the chat's database is found there no more, the chat's other sessions whole.
// Resumable: what going on with a turn reads from there (its lead's work, its ended batches) is found
// again after a close. And Pi Durable's own conformance suite for a storage (task 4.92,
// `registerStorageConformance`) is run on a database at the places the host gives, each case on a
// fresh one opened as a seat opens its own (`openSeatStore`, whatever the seat's adapter is): at a
// root session of no chat's place, a new session for each case, its folder removed after; and at the
// chat's place, on a file of the kit's own in the chat's folder beside the chat's database, never the
// chat's database itself, with that file, its `-wal` and its `-shm` removed after and the folder left
// as it was found, which the case holds. A host that gives no such place runs every agent in memory,
// and these cases ask nothing of it.

import { lstat, mkdtemp, readdir, rm, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { describe, expect, it, test } from "bun:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Storage } from "@earendil-works/pi-durable";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { openSeatStore, Seat, type SeatStoreOptions } from "../../durable/seat";
import { Seats } from "../../durable/seats";
import { DEFAULT_SETTINGS } from "../../harness/settings";
import type { KitContext } from "./context";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { KeptBatch } from "../../agents/team";
import { carriedLinesKey } from "../../durable/carry";
import { SESSION_LINES } from "../../durable/sessions";
import { turnBatches } from "../../durable/turns";
import { entriesOf, INPUT } from "../../durable/view";
import { emptyUsage } from "../../loop";

function seatAt(file: string): Promise<Seat> {
  return Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
}

export function durableCases(ctx: KitContext<"durable">): void {
  test("where the host gives a place for databases, a chat's database has one absolute path, the same each time it is asked", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const chat = { user: ctx.scope.user, chat: ctx.scope.chat };
    const path = await port.file(chat);
    expect(isAbsolute(path)).toBe(true);
    expect(await port.file(chat)).toBe(path);
  });

  test("where the host gives that place, the place an earlier build kept each root session's database is absolute, the same each time it is asked, one for each root session, and apart from the chat's own", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const owner = { user: ctx.scope.user, chat: ctx.scope.chat, session: ctx.scope.session };
    const path = await port.earlier(owner);
    expect(isAbsolute(path)).toBe(true);
    expect(await port.earlier(owner)).toBe(path);
    expect(path).toContain(ctx.scope.session);
    const other = await port.earlier({ ...owner, session: "kit-session-other" });
    expect(other).not.toBe(path);
    expect(other).toContain("kit-session-other");
    expect(await port.file({ user: ctx.scope.user, chat: ctx.scope.chat })).not.toBe(path);
  });

  test("where the host gives that place, the root sessions of a chat an earlier build kept a database of are found where they lie: one laid at the place an earlier build kept it is named, and none is named that is not there", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const chat = { user: ctx.scope.user, chat: ctx.scope.chat };
    const session = "kit-earlier-laid";
    expect(await port.earlierSessions(chat)).not.toContain(session);
    const path = await port.earlier({ ...chat, session });
    const seat = await seatAt(path);
    await seat.close();
    try {
      expect(await port.earlierSessions(chat)).toContain(session);
    } finally {
      await rm(dirname(path), { recursive: true, force: true });
    }
    expect(await port.earlierSessions(chat)).not.toContain(session);
  });

  test("where the host gives that place, a talk thread of no chat (the user's own, as a job of no chat is) has an absolute path of its own, apart from the chat's database and from any earlier place, and a seat opened there keeps what it was given", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const thread = { user: ctx.scope.user, session: "kit-talk-world" };
    const path = await port.file(thread);
    expect(isAbsolute(path)).toBe(true);
    expect(await port.file(thread)).toBe(path);
    expect(path).toContain("kit-talk-world");
    expect(await port.file({ user: ctx.scope.user, chat: ctx.scope.chat })).not.toBe(path);
    expect(await port.earlier({ ...thread, chat: ctx.scope.chat })).not.toBe(path);
    const seat = await seatAt(path);
    try {
      const made = await seat.conversation("talk:kit-agent", BACKGROUND_CONTEXT);
      const handle = (await seat.harness.conversation(made, BACKGROUND_CONTEXT))!;
      await handle.submit({ type: "write", entry: { kind: "kit.note", data: { note: "A world begins with its places." } } }, BACKGROUND_CONTEXT);
      const entries = await handle.entries({}, 10, undefined, BACKGROUND_CONTEXT);
      expect(entries.items.map((entry) => entry.data)).toContainEqual({ note: "A world begins with its places." });
    } finally {
      await seat.close();
    }
  });

  test("where the host gives that place, a seat opened at the chat's database keeps what it was given, and a seat opened again over it finds it", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const file = await port.file({ user: ctx.scope.user, chat: ctx.scope.chat });
    const first = await seatAt(file);
    const made = await first.conversation("kit-lead-seat", BACKGROUND_CONTEXT);
    const handle = (await first.harness.conversation(made, BACKGROUND_CONTEXT))!;
    await handle.submit({ type: "write", entry: { kind: "kit.note", data: { note: "The lamp was lit at dusk." } } }, BACKGROUND_CONTEXT);
    await first.close();
    const again = await seatAt(file);
    try {
      expect(await again.conversation("kit-lead-seat", BACKGROUND_CONTEXT)).toBe(made);
      const entries = await (await again.harness.conversation(made, BACKGROUND_CONTEXT))!.entries({}, 10, undefined, BACKGROUND_CONTEXT);
      expect(entries.items.map((entry) => entry.data)).toContainEqual({ note: "The lamp was lit at dusk." });
    } finally {
      await again.close();
    }
  });

  test("where the host gives that place, the chat's store and a root session's of no chat, each held by a seat, are copied to a path the host names, and each copy, a store with nothing beside it, holds what was given; a root session of no chat with no store has none to copy", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" as const };
    const quiet = (): void => undefined;
    const seats = new Seats(port, { debug: quiet, info: quiet, warn: quiet, error: quiet }, settings);
    const folder = await mkdtemp(join(tmpdir(), "rph-kit-copy-"));
    try {
      const alone = { user: ctx.scope.user, session: "kit-session-copy" };
      expect(await seats.copy(alone, join(folder, "none.sqlite"))).toEqual({ copied: false, reason: "none" });
      for (const [holder, store, key] of [
        [alone, alone, "kit-alone"],
        [{ user: ctx.scope.user, chat: ctx.scope.chat, session: "kit-session-copy" }, { user: ctx.scope.user, chat: ctx.scope.chat }, "kit-lead-copy"],
      ] as const) {
        const held = await seats.hold(holder, settings);
        const handle = (await held.seat.harness.conversation(await held.seat.conversation(key, BACKGROUND_CONTEXT), BACKGROUND_CONTEXT))!;
        await handle.submit({ type: "write", entry: { kind: "kit.note", data: { note: "The tide turned at noon." } } }, BACKGROUND_CONTEXT);
        const to = join(folder, `${key}.sqlite`);
        expect(await seats.copy(store, to)).toMatchObject({ copied: true });
        held.release();
        expect(existsSync(`${to}-wal`)).toBe(false);
        const copy = await seatAt(to);
        try {
          const made = await copy.find(key, BACKGROUND_CONTEXT);
          expect(made).toBeDefined();
          const entries = await (await copy.harness.conversation(made!, BACKGROUND_CONTEXT))!.entries({}, 10, undefined, BACKGROUND_CONTEXT);
          expect(entries.items.map((entry) => entry.data)).toContainEqual({ note: "The tide turned at noon." });
        } finally {
          await copy.close();
        }
      }
    } finally {
      await seats.close();
      await rm(folder, { recursive: true, force: true });
    }
  });

  test("where the host gives that place, two root sessions of the chat held at once share one seat, over the chat's database", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" as const };
    const quiet = (): void => undefined;
    const seats = new Seats(port, { debug: quiet, info: quiet, warn: quiet, error: quiet }, settings);
    try {
      const one = await seats.hold({ user: ctx.scope.user, chat: ctx.scope.chat, session: "kit-session-one" }, settings);
      const two = await seats.hold({ user: ctx.scope.user, chat: ctx.scope.chat, session: "kit-session-two" }, settings);
      expect(two.seat).toBe(one.seat);
      expect(seats.size).toBe(1);
      one.release();
      two.release();
    } finally {
      await seats.close();
    }
  });

  test("where the host gives that place, an earlier build's database of a root session of the chat is carried into the chat's database at its open, read through a copy, and not again at the next; the earlier file stays as it was", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const root = "kit-earlier";
    const earlierFile = await port.earlier({ user: ctx.scope.user, chat: ctx.scope.chat, session: root });
    const earlier = await seatAt(earlierFile);
    try {
      const made = await earlier.conversation(`session:${root}`, BACKGROUND_CONTEXT);
      await (await earlier.harness.conversation(made, BACKGROUND_CONTEXT))!.submit({ type: "write", entry: { kind: SESSION_LINES, data: { lines: "Kit: the beacon was lit at dusk.\n" } } }, BACKGROUND_CONTEXT);
    } finally {
      await earlier.close();
    }
    const before = await Bun.file(earlierFile).bytes();
    const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" as const };
    const quiet = (): void => undefined;
    const owner = { user: ctx.scope.user, chat: ctx.scope.chat, session: root };
    const read = async (): Promise<{ lines: unknown[]; at: number | undefined }> => {
      const seats = new Seats(port, { debug: quiet, info: quiet, warn: quiet, error: quiet }, settings);
      seats.roots = async () => [root];
      try {
        const held = await seats.hold(owner, settings);
        try {
          const id = await held.seat.find(carriedLinesKey(root), held.seat.own);
          const handle = id !== undefined ? await held.seat.harness.conversation(id, held.seat.own) : undefined;
          const lines = handle !== undefined ? (await entriesOf(handle, held.seat.own)).map((entry) => entry.data) : [];
          const state = (await seats.earlier(ctx.scope.user, ctx.scope.chat, settings)).find((one) => one.session === root)?.state;
          return { lines, at: state !== undefined && "carried" in state ? state.carried : undefined };
        } finally {
          held.release();
        }
      } finally {
        await seats.close();
      }
    };
    const first = await read();
    expect(first.lines).toEqual([{ lines: "Kit: the beacon was lit at dusk.\n" }]);
    expect(first.at).toBeDefined();
    expect(await read()).toEqual(first);
    expect(Buffer.compare(Buffer.from(await Bun.file(earlierFile).bytes()), Buffer.from(before))).toBe(0);
  });

  test("where the host gives that place, a session forgotten in the chat's database is found there no more, and the chat's other session is as it was", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const settings = { progressMs: 100, persistWithinMs: 1000, resumeJobs: true, synchronous: "normal" as const };
    const quiet = (): void => undefined;
    const seats = new Seats(port, { debug: quiet, info: quiet, warn: quiet, error: quiet }, settings);
    try {
      const held = await seats.hold({ user: ctx.scope.user, chat: ctx.scope.chat, session: "kit-forget-one" }, settings);
      try {
        for (const key of ["session:kit-forget-one", "session:kit-forget-two"]) {
          const made = await held.seat.conversation(key, BACKGROUND_CONTEXT);
          await (await held.seat.harness.conversation(made, BACKGROUND_CONTEXT))!.submit({ type: "write", entry: { kind: SESSION_LINES, data: { lines: `Kit: ${key}.\n` } } }, BACKGROUND_CONTEXT);
        }
      } finally {
        held.release();
      }
      const owner = { user: ctx.scope.user, chat: ctx.scope.chat, session: "kit-forget-one" };
      expect(await seats.forget(owner, { plan: false, owners: { roots: new Map(), jobs: new Map(), started: new Map() } })).toMatchObject({ session: "kit-forget-one", done: true });
      const again = await seats.hold(owner, settings);
      try {
        expect(await again.seat.find("session:kit-forget-one", BACKGROUND_CONTEXT)).toBeUndefined();
        const kept = await again.seat.find("session:kit-forget-two", BACKGROUND_CONTEXT);
        expect(kept).toBeDefined();
        const entries = await entriesOf((await again.seat.harness.conversation(kept!, BACKGROUND_CONTEXT))!, BACKGROUND_CONTEXT);
        expect(entries.map((entry) => entry.data)).toEqual([{ lines: "Kit: session:kit-forget-two.\n" }]);
      } finally {
        again.release();
      }
    } finally {
      await seats.close();
    }
  });

  test("resumable: where the host gives that place, a lead's work kept in the chat's database is found whole after the seat is closed and opened again, thinking and all, with no answer that failed in it", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const file = await port.file({ user: ctx.scope.user, chat: ctx.scope.chat });
    const asked: AgentMessage = { role: "user", content: "Light the lamp.", timestamp: 1 };
    const answer: AgentMessage = { role: "assistant", content: [{ type: "thinking", thinking: "The lamp is above the stair." }, { type: "toolCall", id: "kit-call-1", name: "kit_light", arguments: {} }], api: "kit", provider: "kit", model: "kit", usage: KIT_USAGE, stopReason: "toolUse", timestamp: 2 };
    const result: AgentMessage = { role: "toolResult", toolCallId: "kit-call-1", toolName: "kit_light", content: [{ type: "text", text: "The lamp is lit." }], isError: false, timestamp: 3 };
    const failed: AgentMessage = { ...answer, content: [], stopReason: "error", errorMessage: "Kit: the provider failed.", timestamp: 4 };
    const first = await seatAt(file);
    const made = await first.conversation("kit-lead-resume", BACKGROUND_CONTEXT);
    await (await first.harness.conversation(made, BACKGROUND_CONTEXT))!.submit({ type: "write", entry: { kind: INPUT, model: [asked, answer, result, failed] } }, BACKGROUND_CONTEXT);
    await first.close();
    const again = await seatAt(file);
    try {
      expect(await again.work(made, BACKGROUND_CONTEXT)).toEqual([asked, answer, result]);
    } finally {
      await again.close();
    }
  });

  test("resumable: where the host gives that place, a turn's ended batches kept in the chat's database are found after the seat is opened again by the run that goes on with it, and by no other", async () => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const file = await port.file({ user: ctx.scope.user, chat: ctx.scope.chat });
    const quiet = (): void => undefined;
    const log = { debug: quiet, info: quiet, warn: quiet, error: quiet };
    const batch: KeptBatch = { agent: "kit-piece", outcome: { agent: { id: "kit-piece", definition: "kit" }, status: "done", text: "Two lamps.", usage: KIT_USAGE_OUT }, result: { content: [{ type: "text", text: "Two lamps." }] } };
    const first = await seatAt(file);
    const kept = await turnBatches(first, "kit-session", "kit-turn", false, log);
    kept.batches.ended("kit-batch-1", "kit-call-1", batch);
    await kept.settled();
    await first.close();
    const again = await seatAt(file);
    try {
      expect((await turnBatches(again, "kit-session", "kit-turn", true, log)).batches.take("kit-batch-1", "kit-call-2")).toEqual(batch);
      const fresh = await turnBatches(again, "kit-session", "kit-turn", false, log);
      await fresh.settled();
      expect((await turnBatches(again, "kit-session", "kit-turn", true, log)).batches.take("kit-batch-1", "kit-call-2")).toBeUndefined();
    } finally {
      await again.close();
    }
  });

  // Pi's own cases for a storage, on a database at the places the host gives: what the host's disk does with SQLite (its locks, its journal, a rename) is held to Pi's contract where the host keeps its databases. Each case gets a database of its own, so a database one case made is never another's.
  let made = 0;
  const runner = { describe, expect, it: (name: string, run: () => Promise<void>) => it(name, run, 30_000) };

  registerStorageConformance(runner, "Pi's storage suite on a database at the place the host gives a root session of no chat", async (use) => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const file = await port.file({ user: ctx.scope.user, session: `kit-pi-storage-${++made}` });
    try {
      await onDatabase(storeAt(file, DEFAULT_SETTINGS.durable.ownPageBytes), use);
    } finally {
      await rm(dirname(file), { recursive: true, force: true });
    }
  });

  registerStorageConformance(runner, "Pi's storage suite on a database in the folder the host gives a chat's database, a file of the kit's own beside the chat's", async (use) => {
    const port = ctx.env.durable;
    if (port === undefined) return;
    const folder = dirname(await port.file({ user: ctx.scope.user, chat: ctx.scope.chat }));
    const file = join(folder, `kit-pi-storage-${++made}.sqlite`);
    const before = await folderPicture(folder);
    try {
      await onDatabase(storeAt(file, DEFAULT_SETTINGS.durable.pageBytes), use);
    } finally {
      await Promise.all([file, `${file}-wal`, `${file}-shm`].map((path) => rm(path, { force: true })));
      // A folder the case made, where the host makes the chat's on its first write, goes as it came; one that holds anything else stays, and the check below names it.
      if (before === undefined) await rmdir(folder).catch(() => undefined);
    }
    expect(await folderPicture(folder)).toEqual(before);
  });
}

/** How the kit opens a database for Pi's storage suite: as a seat opens a chat's (`Seats`), with the settings' defaults, and `pageBytes` as that kind of database is given. */
function storeAt(file: string, pageBytes: number | undefined): SeatStoreOptions {
  const kept = DEFAULT_SETTINGS.durable;
  return {
    file,
    synchronous: kept.synchronous,
    ...(pageBytes !== undefined ? { pageBytes } : {}),
    ...(kept.busyTimeout !== undefined ? { busyTimeoutMs: kept.busyTimeout } : {}),
    ...(kept.checkpointPages !== undefined ? { checkpointPages: kept.checkpointPages } : {}),
  };
}

/** A new database as a seat opens its own, handed to one of Pi's cases and closed after, whatever the case did. */
async function onDatabase(options: SeatStoreOptions, use: (storage: Storage) => Promise<void>): Promise<void> {
  const { db, storage } = await openSeatStore(options);
  try {
    await use(storage);
  } finally {
    await db.close();
  }
}

/** What a folder holds, as it lies: each entry's name, and for a file its size and time of change. None where the folder is not there. */
async function folderPicture(folder: string): Promise<string[] | undefined> {
  let names: string[];
  try {
    names = (await readdir(folder)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return Promise.all(
    names.map(async (name) => {
      const info = await lstat(join(folder, name));
      return info.isDirectory() ? `${name}/` : `${name} ${info.size} ${info.mtimeMs}`;
    }),
  );
}

/** A model call's usage, as pi gives it, and as RPH counts it. */
const KIT_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const KIT_USAGE_OUT = emptyUsage();
