// A host's copy of a chat's store, for its backup (`SessionsApi.copyStore`, patch 1.2.1.2.01; task
// 4.112). While a turn's tool call runs, the copy is made through the seat that holds the store and
// holds every commit made up to then: a plain database, no `-wal` beside it, sound, that a harness
// over it reads the session's turns from. A store no seat holds is copied from its file. A chat with
// no store answers that there is none, and none is made for it. An earlier build's store of a root
// session is copied by its earlier place, and stays byte for byte as it was. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { DatabaseSync } from "node:sqlite";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CHAT, gate, request, said, type Stage, stage, USER } from "../harness/support";

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [tide_table]\n---\nFixture keeper.\n";
const OWNER = { user: USER, chat: CHAT };
const SESSION = { ...OWNER, session: "s1" };
const FIXTURE = join(import.meta.dir, "fixtures", "pi-schema-2", "rph.sqlite");

let open: Stage[] = [];
let dir: string | undefined;
afterEach(async () => {
  for (const one of open) await one.close();
  open = [];
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** A folder of the host's own for its copies. */
async function backups(): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), "rph-backup-"));
  return dir;
}

/** Whether the copy is a sound plain database. */
function sound(file: string): { check: unknown; mode: unknown } {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return { check: (db.prepare("PRAGMA integrity_check").get() as { integrity_check: unknown }).integrity_check, mode: (db.prepare("PRAGMA journal_mode").get() as { journal_mode: unknown }).journal_mode };
  } finally {
    db.close();
  }
}

/** The session's turns as a harness over `copy` (put where the chat's store is kept) reads them. */
async function turnsOver(copy: string): Promise<number | undefined> {
  const other = await stage({ durable: true, answers: [] });
  open.push(other);
  const file = await other.env.durable!.file(OWNER);
  await mkdir(dirname(file), { recursive: true });
  await copyFile(copy, file);
  return (await other.harness.sessions.get(SESSION))?.turns;
}

test("a copy taken while a turn's tool call runs holds everything committed before it, opens as a sound plain store, and leaves the turn to finish", async () => {
  const running = gate();
  const finish = gate();
  let calls = 0;
  const s = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER },
    tools: {
      tide_table: {
        tier: "read",
        description: "Fixture: the tide table, slow the second time.",
        run: async () => {
          calls += 1;
          if (calls === 2) {
            running.open();
            await finish.opened;
          }
          return said("Low water at noon.");
        },
      },
    },
    answers: [
      { pieces: [{ call: "tide_table", args: {}, id: "a-1" }] },
      { pieces: [{ text: "<reply>Low water at noon.</reply>" }] },
      { pieces: [{ call: "tide_table", args: {}, id: "a-2" }] },
      { pieces: [{ text: "<reply>Still low at noon.</reply>" }] },
    ],
  });
  open.push(s);
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const second = s.turn(request("t2", { lead: "keeper", parent: "t1" }));
  await running.opened;
  const copy = join(await backups(), "s1.sqlite");
  const copied = await s.harness.sessions.copyStore(OWNER, copy);
  expect(copied).toEqual({ copied: true, bytes: Bun.file(copy).size });
  finish.open();
  expect((await second).outcome.status).toBe("released");
  expect(existsSync(`${copy}-wal`)).toBe(false);
  expect(existsSync(`${copy}-shm`)).toBe(false);
  expect(sound(copy)).toEqual({ check: "ok", mode: "delete" });
  // The first turn, whole, and the second as far as its lines were written when the copy was taken: it had begun.
  expect(await turnsOver(copy)).toBe(2);
});

test("a store no seat holds is copied from its file, which nothing then holds", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "<reply>The lamp is lit.</reply>" }] }, { pieces: [{ text: "<reply>Still lit.</reply>" }] }] });
  open.push(s);
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  // Started again: no seat of this process holds it.
  await s.restart(true);
  expect(s.harness.kept().find((one) => one.name === "Session databases open")?.count).toBe(0);
  const copy = join(await backups(), "s1.sqlite");
  expect(await s.harness.sessions.copyStore(OWNER, copy)).toEqual({ copied: true, bytes: Bun.file(copy).size });
  expect(sound(copy)).toEqual({ check: "ok", mode: "delete" });
  expect(await turnsOver(copy)).toBe(1);
  // The store is let go after: the next turn plays on it.
  expect((await s.turn(request("t2", { lead: "keeper", parent: "t1" }))).outcome.status).toBe("released");
});

test("a chat with no store answers that there is none, and none is made; so does a root session with no earlier store", async () => {
  const s = await stage({ durable: true, answers: [] });
  open.push(s);
  const copy = join(await backups(), "never.sqlite");
  expect(await s.harness.sessions.copyStore(OWNER, copy)).toEqual({ copied: false, reason: "none" });
  expect(existsSync(copy)).toBe(false);
  expect(existsSync(await s.env.durable!.file(OWNER))).toBe(false);
  const never = { ...OWNER, session: "never-played", earlier: true } as const;
  expect(await s.harness.sessions.copyStore(never, copy)).toEqual({ copied: false, reason: "none" });
  expect(existsSync(copy)).toBe(false);
  expect(existsSync(dirname(await s.env.durable!.earlier(never)))).toBe(false);
});

test("an earlier build's store of a root session is copied by its earlier place, whole, and stays byte for byte as it was", async () => {
  const s = await stage({ durable: true, answers: [] });
  open.push(s);
  const earlier = await s.env.durable!.earlier(SESSION);
  await mkdir(dirname(earlier), { recursive: true });
  await copyFile(FIXTURE, earlier);
  const before = await readFile(earlier);
  const copy = join(await backups(), "s1-earlier.sqlite");
  expect(await s.harness.sessions.copyStore({ ...SESSION, earlier: true }, copy)).toEqual({ copied: true, bytes: Bun.file(copy).size });
  expect(sound(copy)).toEqual({ check: "ok", mode: "delete" });
  expect(Buffer.compare(await readFile(earlier), before)).toBe(0);
  expect(existsSync(await s.env.durable!.file(OWNER))).toBe(false);
});

test("a host with no place for stores has none to copy", async () => {
  const s = await stage({ durable: false, answers: [] });
  open.push(s);
  expect(await s.harness.sessions.copyStore(OWNER, join(await backups(), "s1.sqlite"))).toEqual({ copied: false, reason: "none" });
});
