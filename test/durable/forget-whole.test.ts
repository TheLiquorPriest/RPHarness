// A forget leaves nothing of the session behind (task 4.112). A scene's session whose every kind of
// record in its chat's database holds words no other session holds (a line of it and of a session
// whose root it is, what was carried of its lines, its lead's work, a talk thread's agent's, a job's,
// a run apart from any call, its input and its answer written as they came, the tool it offered,
// the question its call kept and its row of the same call in a row, a turn's batches, a picture's
// path) is forgotten, and so is a standing session with its records (its index, a stretch,
// an inbox item, a window and the text it keeps); some of each written over more than once, as a run
// leaves them. Then the chat's database's file and its log, read as bytes, hold those words nowhere,
// while the chat's other sessions read as before, a text a window of theirs shares with the forgotten
// one's among them; and a kill between the forget's steps is finished at the next open. Every text is
// invented.
import { afterEach, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDocFamily, type ConversationId, type JsonObject } from "@earendil-works/pi-durable";
import type { DurablePort, Log } from "../../src/contract";
import { CARRIED, carriedLinesKey } from "../../src/durable/carry";
import type { Owners } from "../../src/durable/forget";
import { Seat, sideKey } from "../../src/durable/seat";
import { Seats, type SeatSettings } from "../../src/durable/seats";
import { SESSION_LINES } from "../../src/durable/sessions";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { INDEX, ITEM, STRETCH, TEXT, WINDOW } from "../../src/durable/standing";
import { PICTURES, turnKey } from "../../src/durable/turns";
const LEGACY_TURNS = defineDocFamily<JsonObject, null>({ kind: "rph.turn", version: 1, scope: "session", family: true, initial: () => ({ batches: [] }), checkpointWhen: () => true });
import { entriesOf } from "../../src/durable/view";
import type { ToolGate } from "../../src/loop";
import { RunTrace } from "../../src/loop";
import { ASKED, QUESTION } from "../../src/loop/questions";
import { FakeClock } from "../../src/testing/rig";
import { rigAgent, said, terms, tool, TraceRecorder, user } from "../loop/support";

const context = BACKGROUND_CONTEXT;
const USER = "u-1";
const CHAT = "c-1";
const SETTINGS: SeatSettings = { progressMs: 0, persistWithinMs: 0, resumeJobs: true, synchronous: "normal", telemetry: { keepDays: 7, queuedSpans: 10_000, sinkWaitMs: 10_000 } };
const quiet: Log = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };

let dir: string | undefined;
let seats: Seats | undefined;

/** Words of one record of one session, held by no other. */
const words = (session: string, what: string): string => `Fixture-${session}-${what}-words`;
const KINDS = ["line", "sub-line", "carried-line", "lead", "talk", "job", "side-input", "side-answer", "tools", "question", "repeats", "batch", "picture", "item", "window-text", "handed"] as const;

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Appends a data entry to the conversation of `key`, made where there is none. */
async function wrote(seat: Seat, key: string, kind: string, data: JsonObject): Promise<void> {
  const id = await seat.conversation(key, context);
  await (await seat.harness.conversation(id, context))!.submit({ type: "write", entry: { kind, data } }, context);
}

/** A scene session `session` with every record a run of it leaves, written as the harness writes them; `sub`, a session whose root it is. */
async function scene(seat: Seat, session: string, sub: string): Promise<void> {
  await wrote(seat, `session:${session}`, SESSION_LINES, { lines: `${words(session, "line")}\n` });
  await wrote(seat, `session:${sub}`, SESSION_LINES, { lines: `${words(session, "sub-line")}\n` });
  await wrote(seat, carriedLinesKey(session), SESSION_LINES, { lines: `${words(session, "carried-line")}\n` });
  await wrote(seat, session, "rph.input", { text: words(session, "lead") });
  await wrote(seat, `talk:${session}:keeper`, "rph.input", { text: words(session, "talk") });
  await wrote(seat, `job:${session}-job`, "rph.input", { text: words(session, "job") });
  // A run apart from any call (a writer's), its answer stored as it came, piece by piece; first a call of a tool it offers (kept by its conversation), whose steps before it keep a question on the call's task, as one the user is asked, and whose run keeps its row of the same call in a row.
  const agent = { id: `${session}-writer`, definition: "writer" };
  const loop = await seat.teamLoops(session).own(agent);
  const ledger = tool("ledger", async () => said("Fixture: noted."), { description: words(session, "tools") });
  const gate: ToolGate = {
    before: async (call) => {
      await call.pass?.keep(`${ASKED}:${QUESTION}`, { ask: { id: call.pass.question(QUESTION), text: words(session, "question") }, scope: { user: USER, chat: CHAT, session } });
      return { remind: [] };
    },
    after: async (_call, result) => ({ result, remind: [] }),
  };
  const trace = new RunTrace(new TraceRecorder(), { user: USER, chat: CHAT, session, turn: "t1" }, `run-${session}`, new FakeClock());
  const answers = [{ pieces: [{ call: "ledger", args: { note: words(session, "repeats") }, id: `${session}-c1` }] }, { pieces: [{ text: words(session, "side-answer").slice(0, 12) }, { text: words(session, "side-answer").slice(12) }] }];
  const rig = await rigAgent(agent, answers, { loop, tools: [ledger], gate, trace, terms: { ...terms, repeats: 5 } });
  expect(await rig.runner.start({ messages: [user(words(session, "side-input"))] }).done).toMatchObject({ status: "done" });
  // A turn's batches and pictures, each written over as the turn goes.
  for (const n of [1, 2, 3]) {
    await seat.harness.commit(async (tx) => {
      (await tx.doc(LEGACY_TURNS, turnKey(session, "t1"), null)).batches = [{ id: `b-${n}`, text: words(session, "batch") }];
      (await tx.doc(PICTURES, turnKey(session, "t1"), null)).pictures = [{ path: `pictures/${words(session, "picture")}-${n}.png`, agent: "painter" }];
    }, context);
  }
}

/** A standing session's records: its index, a stretch with what it was handed, an inbox item written over, and its window keeping a text and one it shares. */
async function standing(seat: Seat, key: string, shared: string): Promise<void> {
  const session = `st-${key}`;
  await wrote(seat, `standing:${key}`, "rph.input", { text: words(session, "lead") });
  const own = words(session, "window-text");
  const handed = words(session, "handed");
  await seat.harness.commit(async (tx) => {
    for (const text of [own, shared, handed]) (await tx.doc(TEXT, sha(text), null)).text = text;
    const index = await tx.doc(INDEX, key, null);
    index.stretches = [`${key}-s1`];
    index.inbox = [`${key}-i1`];
    index.open = [];
    await tx.doc(STRETCH, `${key}-s1`, { from: 0, took: [`${key}-i1`], handed: { [`${key}-i1`]: sha(handed) } });
    (await tx.doc(WINDOW, `${key}-s1`, null)).kept = { things: [{ name: "a", textHash: sha(own) }, { name: "b", textHash: sha(shared) }] };
  }, context);
  for (const n of [1, 2, 3]) await seat.harness.commit(async (tx) => void ((await tx.doc(ITEM, `${key}-i1`, {})).text = `${words(session, "item")} ${n}`), context);
}

/** Everything a session's records read as: what a check that the chat's other sessions are as before compares. */
async function readOf(seat: Seat, session: string, sub: string, key: string): Promise<unknown> {
  const read = async (k: string): Promise<unknown> => {
    const id = await seat.find(k, context);
    return id === undefined ? undefined : (await entriesOf((await seat.harness.conversation(id as ConversationId, context))!, context)).map((entry) => [entry.kind, entry.data ?? null, entry.model ?? null]);
  };
  const out: Record<string, unknown> = {};
  for (const k of [`session:${session}`, `session:${sub}`, carriedLinesKey(session), session, `talk:${session}:keeper`, `job:${session}-job`, sideKey(session, `${session}-writer`), `standing:${key}`]) out[k] = await read(k);
  out["batches"] = await seat.harness.snapshot(LEGACY_TURNS, turnKey(session, "t1"), context);
  out["pictures"] = await seat.harness.snapshot(PICTURES, turnKey(session, "t1"), context);
  out["index"] = await seat.harness.snapshot(INDEX, key, context);
  out["stretch"] = await seat.harness.snapshot(STRETCH, `${key}-s1`, context);
  out["item"] = await seat.harness.snapshot(ITEM, `${key}-i1`, context);
  const window = await seat.harness.snapshot(WINDOW, `${key}-s1`, context);
  out["window"] = window;
  out["texts"] = await Promise.all(((window?.["kept"] as { things: { textHash: string }[] } | undefined)?.things ?? []).map((thing) => seat.harness.snapshot(TEXT, thing.textHash, context)));
  return out;
}

/** The chat's database's file and its log, read as bytes. */
function bytesOf(file: string): Buffer {
  return Buffer.concat([readFileSync(file), ...(statSync(`${file}-wal`, { throwIfNoEntry: false }) !== undefined ? [readFileSync(`${file}-wal`)] : [])]);
}

/** Which of a session's words the bytes hold. */
function heldOf(bytes: Buffer, session: string): string[] {
  return KINDS.filter((what) => bytes.includes(words(session, what)));
}

/** Each session's root and each job's session, as the host's store names them. */
const OWNERS: Owners = { roots: new Map([["s1", "s1"], ["s1-sub", "s1"], ["s2", "s2"], ["s2-sub", "s2"]]), jobs: new Map([["s1-job", "s1"], ["s2-job", "s2"]]), started: new Map() };

/** The chat's database under `at`, and the host's place of it. */
const fileOf = (at: string): string => join(at, "chats", CHAT, "rph.sqlite");
const portOf = (at: string): DurablePort => ({ file: async () => fileOf(at), earlierSessions: async () => [], earlier: async (owner) => join(at, "earlier", owner.session, "rph.sqlite") });

async function rig(): Promise<{ seats: Seats; file: string; owners: Owners }> {
  dir = await mkdtemp(join(process.env.TMPDIR!, "rph-forget-whole-"));
  const file = fileOf(dir);
  seats = new Seats(portOf(dir), quiet, SETTINGS);
  const owners = OWNERS;
  const held = await seats.hold({ user: USER, chat: CHAT, session: "s1" }, SETTINGS);
  try {
    await scene(held.seat, "s1", "s1-sub");
    await scene(held.seat, "s2", "s2-sub");
    await standing(held.seat, "gm", "Fixture shared text of two windows.");
    await standing(held.seat, "keeper", "Fixture shared text of two windows.");
    await held.seat.harness.commit(async (tx) => {
      const record = await tx.doc(CARRIED, "s1", null);
      Object.assign(record, { path: join(dir!, "earlier", "s1", "rph.sqlite"), bytes: 1, mtime: 1, at: 1, carried: { hash: "h", sessions: { s1: 1 }, keys: [] } });
    }, context);
  } finally {
    held.release();
  }
  return { seats, file, owners };
}

const never = new Promise<never>(() => undefined);

if (process.env.FORGET_KILL_CHILD !== undefined) {
  // The process to kill: it forgets s1 and stops where it is told, saying so. `removal`: in SQLite, pi durable's removal written and not committed; `removed`: the removal committed, the note not moved on; `folding`: the note moved on, the room not given back nor the log folded.
  const at = process.env.FORGET_KILL_CHILD;
  const where = process.env.FORGET_KILL_AT;
  const file = fileOf(at);
  let armed = false;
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
  const killing = new Seats(portOf(at), quiet, SETTINGS, async (options) => {
    const seat = await Seat.open(options);
    const forget = seat.harness.forget.bind(seat.harness);
    seat.harness.forget = (async (ids: Parameters<typeof forget>[0], how: Parameters<typeof forget>[1], ctx: Parameters<typeof forget>[2]) => {
      // The removal of what the note names, not its plan, nor the note's own.
      const removal = how?.plan !== true && (how?.documents ?? []).some((one) => one.kind !== "rph.forgetting");
      if (removal && where === "removal") armed = true;
      const result = await forget(ids, how, ctx);
      if (removal && where === "removed") {
        process.stdout.write("cut\n");
        await never;
      }
      return result;
    }) as typeof forget;
    const vacuum = seat.vacuum.bind(seat);
    seat.vacuum = async (whole) => {
      if (where === "folding") {
        process.stdout.write("cut\n");
        await never;
      }
      return vacuum(whole);
    };
    return seat;
  });
  await killing.forget({ user: USER, chat: CHAT, session: "s1" }, { plan: false, owners: OWNERS });
  process.stdout.write("done\n");
  setInterval(() => undefined, 60_000);
} else {
  afterEach(async () => {
    await seats?.close();
    seats = undefined;
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  test("a forgotten session's words and a forgotten standing session's are nowhere in the chat's database's file or its log, and the chat's other sessions read as before", async () => {
    const { seats, file, owners } = await rig();
    let held = await seats.hold({ user: USER, chat: CHAT, session: "s2" }, SETTINGS);
    const before = await readOf(held.seat, "s2", "s2-sub", "keeper");
    held.release();
    expect(heldOf(bytesOf(file), "s1")).toEqual([...KINDS].filter((what) => !["item", "window-text", "handed"].includes(what)));
    expect(heldOf(bytesOf(file), "st-gm")).toEqual(["lead", "item", "window-text", "handed"]);

    expect(await seats.forget({ user: USER, chat: CHAT, session: "s1" }, { plan: false, owners })).toMatchObject({ session: "s1", done: true });
    expect(await seats.forget({ user: USER, chat: CHAT, session: "st-gm" }, { plan: false, owners })).toMatchObject({ session: "st-gm", done: true });
    expect(heldOf(bytesOf(file), "s1")).toEqual([]);
    expect(heldOf(bytesOf(file), "st-gm")).toEqual([]);

    held = await seats.hold({ user: USER, chat: CHAT, session: "s2" }, SETTINGS);
    try {
      expect(await readOf(held.seat, "s2", "s2-sub", "keeper")).toEqual(before);
      // The forgotten session's carried earlier database is recorded forgotten, never carried again.
      expect(await held.seat.harness.snapshot(CARRIED, "s1", context)).toMatchObject({ forgotten: expect.any(Number) });
      expect(await held.seat.find("session:s1", context)).toBeUndefined();
    } finally {
      held.release();
    }
    await seats.close();
    expect(heldOf(bytesOf(file), "s1")).toEqual([]);
    expect(heldOf(bytesOf(file), "st-gm")).toEqual([]);
    // A question is kept on its call's task only while the call waits: once the call ended, only the room the forget gave back held it, the other session's too.
    expect(heldOf(bytesOf(file), "s2")).toEqual([...KINDS].filter((what) => !["item", "window-text", "handed", "question"].includes(what)));
    expect(bytesOf(file).includes("Fixture shared text of two windows.")).toBe(true);
  }, 30_000);

  /** This file run again over the rig, killed where `where` says once it says it stands there. */
  async function killed(at: string, where: string): Promise<void> {
    const child = Bun.spawn([process.execPath, import.meta.path], { env: { ...process.env, FORGET_KILL_CHILD: at, FORGET_KILL_AT: where }, stdout: "pipe", stderr: "inherit" });
    const reader = child.stdout.getReader();
    let heard = "";
    while (!heard.includes("cut") && !heard.includes("done")) {
      const { value, done } = await reader.read();
      if (done) break;
      heard += new TextDecoder().decode(value);
    }
    child.kill(9);
    await child.exited;
    expect(heard).toContain("cut");
  }

  for (const where of ["removal", "removed", "folding"] as const) {
    test(`a forget killed ${where === "removal" ? "in its removal, written and not committed" : where === "removed" ? "after its removal, before its note moved on" : "before the room was given back and the log folded"} is finished at the chat's next open: the session's words are nowhere, and the chat's other sessions read as before`, async () => {
      const { seats: rigged, file } = await rig();
      let held = await rigged.hold({ user: USER, chat: CHAT, session: "s2" }, SETTINGS);
      const before = await readOf(held.seat, "s2", "s2-sub", "keeper");
      held.release();
      await rigged.close();
      seats = undefined;
      await killed(dir!, where);
      const again = (seats = new Seats(portOf(dir!), quiet, SETTINGS));
      held = await again.hold({ user: USER, chat: CHAT, session: "s2" }, SETTINGS);
      try {
        expect(await readOf(held.seat, "s2", "s2-sub", "keeper")).toEqual(before);
        expect(await held.seat.find("session:s1", context)).toBeUndefined();
        expect(await held.seat.keysOf("rph.forgetting")).toEqual([]);
        expect(heldOf(bytesOf(file), "s1")).toEqual([]);
      } finally {
        held.release();
      }
      await again.close();
      expect(heldOf(bytesOf(file), "s1")).toEqual([]);
      // The telemetry beside the chat's database holds no text: the forget leaves it.
      expect((await readdir(join(dir!, "chats", CHAT))).sort()).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
    }, 30_000);
  }
}
