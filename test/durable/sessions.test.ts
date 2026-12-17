// A session of an earlier build on the seat (build 2's design, §4): a chat whose scene's session an
// earlier build kept in its file plays its next turn on a host that gives each chat a database. The file is only read: byte for byte it stays as it was, through that turn and every
// later one; the session's first new line carries it into the database whole, once, with its path,
// size and hash; the session goes on there, its earlier turns among its own, and a harness started
// again finds it there. Every text is invented.
import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createHarness } from "../../src/harness";
import { Seat } from "../../src/durable/seat";
import { PiSessionStore, SESSION_DOC } from "../../src/durable/session-record";
import { lineOf } from "../../src/sessions/file";
import { CHARACTER, CHAT, request, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

test("a missing index reads one bounded batch per page and orders the completed catalog by opening time", async () => {
  const s = (open = await stage({ durable: true, answers: [] }));
  for (let i = 1; i <= 5; i++) {
    const id = "pier" + i;
    const file = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", id, id + ".jsonl");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, lineOf({ type: "session", version: 1, id, user: USER, chat: CHAT, at: 1000 - i }));
  }
  const reads = spyOn(PiSessionStore.prototype, "read");
  try {
    const list = (after?: string) => s.harness.sessions.list(USER, CHAT, { limit: 2, after });
    let page = await list();
    expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
    expect(page.next).toBeTruthy();
    const ids = page.sessions.map(v => v.id);
    for (let n = 0; page.next && n < 10; n++) {
      page = await list(page.next);
      ids.push(...page.sessions.map(v => v.id));
    }
    expect(ids).toEqual(["pier5", "pier4", "pier3", "pier2", "pier1"]);
    expect(reads).toHaveBeenCalledTimes(5);
  } finally {
    reads.mockRestore();
  }
});

test("an earlier build's open session plays its next turns on the seat, its file byte for byte as it was, carried into the database once", async () => {
  const s = (open = await stage({
    durable: true,
    answers: [{ pieces: [{ text: "<reply>The causeway is dry.</reply>" }] }, { pieces: [{ text: "<reply>She crosses to the island.</reply>" }] }],
  }));
  const scope = request("t1").scope;
  const file = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "s1.jsonl");
  // Seed a Build 4 `.jsonl` session file on disk with turn 1.
  const legacy = [
    lineOf({ type: "session", version: 1, id: "s1", user: USER, chat: CHAT, at: 1000 }),
    lineOf({ type: "turn", id: "b4-t1", parent: null, turn: "t1", kind: "new", lead: "lead", at: 1001 }),
    lineOf({ type: "message", id: "b4-m1", parent: "b4-t1", turn: "t1", call: 1, text: "<reply>The tide is out.</reply>", stop: "stop", at: 1002 }),
    lineOf({ type: "spent", id: "b4-s1", parent: "b4-t1", turn: "t1", usage: { calls: 1, input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, ms: 10, at: 1003 }),
  ].join("");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, legacy, "utf8");
  const before = await readFile(file);

  // This build reads the Build 4 `.jsonl` session and plays turn 2 in Pi's record without touching the `.jsonl` file.
  expect((await s.turn(request("t2", { lead: "lead", carry: "continuing" }))).sink.text).toBe("The causeway is dry.");
  expect((await s.harness.sessions.get(scope))?.turns).toBe(2);
  expect((await s.harness.sessions.list(USER, CHAT)).sessions.map((one) => [one.id, one.turns])).toEqual([["s1", 2]]);
  await s.harness.close();
  expect(Buffer.compare(await readFile(file), before)).toBe(0);

  // Started again, the harness finds the session in Pi's record, and the `.jsonl` file is still byte-for-byte untouched.
  await s.restart(true);
  expect((await s.turn(request("t3", { lead: "lead", carry: "continuing" }))).sink.text).toBe("She crosses to the island.");
  expect((await s.harness.sessions.get(scope))?.turns).toBe(3);
  await s.harness.close();
  expect(Buffer.compare(await readFile(file), before)).toBe(0);

  // Pi's `rph.session` document snapshots the legacy file's path, size, and hash, and keeps turns 2 and 3 in Pi's turns index.
  const seat = await Seat.open({ file: join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite"), restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const doc = (await seat.harness.snapshot(SESSION_DOC, "s1", BACKGROUND_CONTEXT)) as { legacy?: { path: string; bytes: number; hash: string; text: string }; turnOrder?: string[] } | undefined;
    expect(doc?.legacy).toEqual({ path: "sessions/s1/s1.jsonl", bytes: before.length, hash: createHash("sha256").update(before).digest("hex"), text: before.toString("utf8") });
    expect(doc?.turnOrder).toEqual(["t2", "t3"]);
  } finally {
    await seat.close();
  }
});

test("a session begun on the seat lives in its chat's database alone, live while a turn works on it and not once it is done; the chat's next session lists it and finds its words with archive_search", async () => {
  // What the Sessions page would show of the first session while its turn's model is asked.
  let during: unknown;
  const s: Stage = (open = await stage({
    durable: true,
    modelAsked: async (asked) => {
      if (asked === 1) during = (await s.harness.sessions.get(request("t1").scope))?.live;
    },
    answers: [
      { pieces: [{ text: "<reply>The causeway floods at dusk.</reply>" }] },
      { pieces: [{ call: "archive_search", args: { query: "causeway" }, id: "find-1" }] },
      { pieces: [{ text: "<reply>She remembers the flooding.</reply>" }] },
    ],
  }));
  const folder = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions");
  expect((await s.turn(request("t1", { lead: "lead" }))).sink.text).toBe("The causeway floods at dusk.");
  const next = request("t2", { lead: "lead" });
  expect((await s.turn({ ...next, scope: { ...next.scope, session: "s2" } })).sink.text).toBe("She remembers the flooding.");

  expect(await Bun.file(join(folder, "s1", "s1.jsonl")).exists()).toBe(false);
  expect(await Bun.file(join(folder, "s2", "s2.jsonl")).exists()).toBe(false);
  const listed = (await s.harness.sessions.list(USER, CHAT)).sessions;
  expect(listed.map((one) => one.id).sort()).toEqual(["s1", "s2"]);
  expect(during).toBe(true);
  // Nothing works on them now: their chat's database is open still, waiting out durable.idleSeconds, and that holds neither's folder.
  expect(listed.map((one) => one.live)).toEqual([undefined, undefined]);
  const answered = JSON.stringify(s.model.requests[2]!.messages);
  expect(answered).toContain("sessions/s1/s1.jsonl#");
  expect(answered).toContain("The causeway floods at dusk.");
  // Nor once the harness has closed it.
  await s.restart(true);
  expect((await s.harness.sessions.list(USER, CHAT)).sessions.map((one) => one.live)).toEqual([undefined, undefined]);
});

test("a look at a session never played makes nothing: get, list and live ask the host only where its chat's database would be, and no file or folder is there after", async () => {
  const s = (open = await stage({ durable: true, answers: [] }));
  const port = s.env.durable!;
  const asked: unknown[] = [];
  const harness = createHarness({ ...s.env, durable: { file: (owner) => (asked.push(owner), port.file(owner)), earlierSessions: async () => [], earlier: (owner) => (asked.push(owner), port.earlier(owner)) } }, {});
  try {
    const none = { user: USER, chat: CHAT, session: "none" };
    expect(await harness.sessions.get(none)).toBeUndefined();
    expect((await harness.sessions.list(USER, CHAT)).sessions.map((one) => one.id)).not.toContain("none");
    // A session whose root the store does not hold is looked for in its chat's database, or in the database an earlier build kept of it, each only asked where it would be.
    expect(asked.every((owner) => [JSON.stringify({ user: USER, chat: CHAT }), JSON.stringify(none)].includes(JSON.stringify(owner)))).toBe(true);
    expect(await Bun.file(await port.earlier(none)).exists()).toBe(false);
    expect(await Bun.file(join(s.dir, "files", "chats", CHARACTER, CHAT, "rph.sqlite")).exists()).toBe(false);
    expect(await stat(join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "none")).then(() => true, () => false)).toBe(false);
  } finally {
    await harness.close();
  }
});
