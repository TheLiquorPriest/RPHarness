// Forgetting a session in its chat's database (task 4.112, `SessionsApi.forget`), and the press that
// compacts the chat's database (`SessionsApi.compactStore`). A plan says what a forget would take and
// takes nothing; a forget takes the session's conversations and nothing of the chat's other sessions,
// which go on; the room it held is given back at once; nothing is forgotten or compacted while
// anything of the chat is at work, and the answer names the chat's sessions at work; a session an
// earlier build kept in a database its chat's could not carry is said so. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FORGET_KEPT } from "../../src/durable/forget";
import { CHARACTER, CHAT, piForgetAnswers, request, type Stage, stage, stageAt, USER } from "../harness/support";

const CHAT_DATABASE = join("files", "chats", CHARACTER, CHAT, "rph.sqlite");
const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
const reply = (text: string) => ({ pieces: [{ text: `<reply>${text}</reply>` }] });

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** The chat's database's free pages, keys, and session documents, read from a copy of it once the harness has closed. */
async function readBack(s: Stage): Promise<{ free: number; keys: string[]; sessions: string[] }> {
  const copy = join(s.dir, "read-copy.sqlite");
  await cp(join(s.dir, CHAT_DATABASE), copy);
  const db = new DatabaseSync(copy);
  try {
    const free = (db.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count;
    const keys = (db.prepare("SELECT key_value FROM documents WHERE kind = 'rph.key' AND retired_at IS NULL ORDER BY key_value").all() as { key_value: string }[]).map((row) => row.key_value);
    const sessions = (db.prepare("SELECT key_value FROM documents WHERE kind = 'rph.session' AND retired_at IS NULL ORDER BY key_value").all() as { key_value: string }[]).map((row) => row.key_value);
    return { free, keys, sessions };
  } finally {
    db.close();
    await rm(copy, { force: true });
  }
}

test("a plan takes nothing; a forget takes the session's conversations and nothing of the chat's other session, which goes on, and gives back the room at once", async () => {
  const answers = piForgetAnswers();
  const s = (open = await stage({ durable: true, answers: [reply("Fixture: the tide is out."), reply("Fixture: the storm reaches the cove."), reply("Fixture: the storm passes.")] }));
  expect((await s.turn(request("t1", { lead: "lead", scope: at("s1", "t1") }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead", scope: at("s2", "t2") }))).outcome.status).toBe("released");
  const planned = await s.harness.sessions.forget(at("s1", "t1"), { plan: true });
  expect(planned).toMatchObject({ session: "s1", done: false });
  expect((planned as { conversations: number }).conversations).toBeGreaterThan(0);
  expect((planned as { bytes: number }).bytes).toBeGreaterThan(0);
  expect((await s.harness.sessions.get(at("s1", "t1")))?.turns).toBe(1);
  expect(await s.harness.sessions.forget(at("s1", "t1"))).toEqual({ ...planned, done: true, rewrite: { ms: expect.any(Number), before: expect.any(Number), after: expect.any(Number) } });
  // Pi kept no conversation of the session through an entry, which would keep its documents.
  expect(answers.filter((answer) => answer.status === "forgotten" && answer.conversations.length > 0)).toEqual([expect.objectContaining({ kept: [] })]);
  expect(await s.harness.sessions.forget(at("s1", "t1"))).toEqual({ session: "s1", refused: "none", earlier: [] });
  expect((await s.turn(request("t3", { lead: "lead", scope: at("s2", "t3"), parent: "t2", carry: "continuing" }))).outcome.status).toBe("released");
  expect((await s.harness.sessions.get(at("s2", "t3")))?.turns).toBe(2);
  await s.harness.close();
  const back = await readBack(s);
  expect(back.keys.filter((key) => key === "s1" || key.endsWith(":s1"))).toEqual([]);
  expect(back.keys).toContain("s2");
  expect(back.sessions).not.toContain("s1");
  expect(back.sessions).toContain("s2");
  expect(back.free).toBe(0);
});

test("where Pi keeps conversations of a forgotten session because a fork stands on them, the forget says so once in the log at error, and answers as it does", async () => {
  // Pi's answer stood in: its first conversation kept through an entry, as for one a conversation that stays forks from.
  piForgetAnswers((answer) => (answer.status === "forgotten" && answer.conversations.length > 0 ? { ...answer, kept: [{ id: answer.conversations[0]!, keepThrough: 1 as never }] } : answer));
  const s = (open = await stage({ durable: true, answers: [reply("Fixture: the tide is out.")] }));
  expect((await s.turn(request("t1", { lead: "lead", scope: at("s1", "t1") }))).outcome.status).toBe("released");
  expect(await s.harness.sessions.forget(at("s1", "t1"))).toMatchObject({ session: "s1", done: true, rewrite: { ms: expect.any(Number), before: expect.any(Number), after: expect.any(Number) } });
  expect(s.logged.filter((line) => line.message === FORGET_KEPT)).toEqual([{ level: "error", message: FORGET_KEPT, fields: { session: "s1", conversations: 1 } }]);
});

test("nothing is forgotten or compacted while anything of the chat is at work: the answer names the chat's sessions at work, and nothing is taken", async () => {
  let during: unknown[] = [];
  const s: Stage = (open = await stage({
    durable: true,
    modelAsked: async (asked) => {
      if (asked === 2) during = [await s.harness.sessions.forget(at("s1", "t1")), await s.harness.sessions.compactStore(USER, CHAT)];
    },
    answers: [reply("Fixture: the tide is out."), reply("Fixture: the storm reaches the cove.")],
  }));
  expect((await s.turn(request("t1", { lead: "lead", scope: at("s1", "t1") }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead", scope: at("s2", "t2") }))).outcome.status).toBe("released");
  expect(during).toEqual([
    { session: "s1", refused: "working", sessions: ["s2"], jobs: [] },
    { refused: "working", sessions: ["s2"], jobs: [] },
  ]);
  expect((await s.harness.sessions.get(at("s1", "t1")))?.turns).toBe(1);
});

test("the press compacts the chat's database whole, refused where the chat has none", async () => {
  const s = (open = await stage({ durable: true, answers: [reply("Fixture: the tide is out."), reply("Fixture: the storm reaches the cove.")] }));
  expect(await s.harness.sessions.compactStore(USER, CHAT)).toEqual({ refused: "none" });
  expect((await s.turn(request("t1", { lead: "lead", scope: at("s1", "t1") }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "lead", scope: at("s2", "t2") }))).outcome.status).toBe("released");
  // The telemetry beside the chat's database holds no text: the forget and the press leave it, with every record it held.
  const folder = dirname(await s.env.durable!.file({ user: USER, chat: CHAT }));
  const telemetry = join(folder, "rph.sqlite.telemetry");
  await s.harness.close();
  const kept = rowsOf(telemetry);
  expect(Object.values(kept).some((rows) => rows > 0)).toBe(true);
  await s.restart(true);
  expect(await s.harness.sessions.forget(at("s1", "t1"))).toMatchObject({ done: true });
  const compacted = await s.harness.sessions.compactStore(USER, CHAT);
  if (!("bytes" in compacted)) throw new Error(`Not compacted: ${JSON.stringify(compacted)}`);
  expect(compacted.bytes.before).toBeGreaterThan(0);
  expect(compacted.bytes.after).toBeLessThanOrEqual(compacted.bytes.before);
  expect((await s.harness.sessions.get(at("s2", "t2")))?.turns).toBe(1);
  await s.harness.close();
  expect((await readdir(folder)).filter((name) => name.startsWith("rph.")).sort()).toEqual(["rph.sqlite", "rph.sqlite.telemetry"]);
  // Every record it held stands: the harness's own open and close may add to it, never take from it.
  const now = rowsOf(telemetry);
  for (const [table, rows] of Object.entries(kept)) expect(now[table]).toBeGreaterThanOrEqual(rows);
});

/** The rows of each table of a database, read from a copy of it, so the file read is never touched. */
function rowsOf(path: string): Record<string, number> {
  const copy = `${path}.read-copy`;
  copyFileSync(path, copy);
  const db = new DatabaseSync(copy);
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((row) => row.name);
    return Object.fromEntries(tables.map((table) => [table, (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n]));
  } finally {
    db.close();
    rmSync(copy, { force: true });
  }
}

test("a forget of a session that stands only in an earlier database its chat could not carry records that database forgotten, answers it uncarried and names it, and it is never carried after", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const standing = join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "st-gm", "rph.sqlite");
  const whole = await readFile(standing);
  await writeFile(standing, "Fixture: not a database.");
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  await s.harness.jobs.cancel(USER, "id-54");
  const scope = { user: USER, chat: CHAT, session: "st-gm" };
  const uncarried = { code: "seat_uncarried", path: standing };
  expect(await s.harness.sessions.forget(scope, { plan: true })).toMatchObject({ session: "st-gm", done: false, earlier: [standing], uncarried });
  expect(await s.harness.sessions.forget(scope)).toMatchObject({ session: "st-gm", done: true, earlier: [standing], uncarried });
  const stateOf = async () => (await s.harness.sessions.earlier(USER, CHAT)).find((one) => one.session === "st-gm")?.state;
  // The folder host removed the session's folder, the earlier database in it with it.
  expect(existsSync(standing)).toBe(false);
  // Put back whole, the earlier database is still never carried: what was forgotten stays forgotten.
  await mkdir(dirname(standing), { recursive: true });
  await writeFile(standing, whole);
  await s.restart(true);
  expect(await stateOf()).toEqual({ forgotten: expect.any(Number) });
  expect((await s.harness.sessions.standing(USER, CHAT)).map((view) => view.key)).not.toContain("gm");
  expect(await s.harness.sessions.forget(scope)).toEqual({ session: "st-gm", refused: "none", earlier: [standing] });
});

test("a forget of a session whose earlier build's database stands names that database, which the folder host removes with the session's folder; after it none is named", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const earlier = join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s2", "rph.sqlite");
  const s = (open = await stageAt(dir, { durable: true, config: "durable:\n  resumeJobs: false\n", answers: [] }));
  const scope = { user: USER, chat: CHAT, session: "s2" };
  // The job the close cut off is the chat at work until it ends: the refusal names its session, and the job itself, which a host stops.
  expect(await s.harness.sessions.forget(scope, { plan: true })).toEqual({ session: "s2", refused: "working", sessions: ["id-53"], jobs: ["id-54"] });
  await s.harness.jobs.cancel(USER, "id-54");
  expect(await s.harness.sessions.forget(scope, { plan: true })).toMatchObject({ session: "s2", done: false, earlier: [earlier] });
  expect(await s.harness.sessions.forget(scope)).toMatchObject({ session: "s2", done: true, earlier: [earlier] });
  // The folder host removed the session's folder, its earlier database with it: none is named after.
  expect(existsSync(earlier)).toBe(false);
  expect(await s.harness.sessions.forget(scope)).toEqual({ session: "s2", refused: "none", earlier: [] });
});
