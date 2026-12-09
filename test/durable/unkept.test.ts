// A session's database that cannot be opened for a run is told, not hidden: its trace holds a
// `session` record (`change: "unkept"`) with the failure's code and its data, once. Nothing else of
// the run changes: a turn reads the session's lines from the same database, so it fails as it did; a
// job runs with nothing of it kept there. Each code on a turn: the copy of a database of an earlier
// build that could not be made (`seat_copy_failed`), such a database on a host that reads alone
// (`seat_behind`), one pi durable refused to move on (`seat_migration_refused`), and any other failed
// open (`seat_unopened`); and one on a job. The fixture database (pi durable 1.7.0's schema) is copied
// out before it is opened. Every text is invented.
import { constants, Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import type { JobView, SeatUnkept } from "../../src/contract";
import { SHIPPED_GUIDANCE } from "../../src/helpers";
import { createHarness } from "../../src/index";
import { emptyUsage } from "../../src/loop/budget";
import { scriptedModel } from "../../src/testing/rig";
import { CHARACTER, CHAT, request, type Stage, stage, USER, WatchedSink } from "../harness/support";
import { FIXTURE_FILES } from "./fixtures/pi-schema-turn";

const FIXTURE = join(import.meta.dir, "fixtures", "pi-schema-2", "rph.sqlite");
const ANSWER = [{ pieces: [{ text: "<reply>She climbs back to the near ledge.</reply>" }] }];
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";

/** The folder of a session of the stage's chat. */
function folderOf(s: Stage, session: string): string {
  return join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", session);
}

/** The fixture, copied to the session's place: its database's path. */
async function laid(s: Stage, session = "s1"): Promise<string> {
  await mkdir(folderOf(s, session), { recursive: true });
  const file = join(folderOf(s, session), "rph.sqlite");
  await copyFile(FIXTURE, file);
  return file;
}

/** A folder standing where a file is written, with something in it: nothing removes it. */
async function blocked(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "kept.txt"), "not the harness's");
}

/** The schema a database nothing holds stands at. */
function versionOf(file: string): number | undefined {
  const db = new Database(file);
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  try {
    return db.query<{ version: number }, []>("SELECT version FROM durable_schema WHERE singleton = 1").get()?.version;
  } finally {
    db.close();
  }
}

/** What the trace told of sessions not kept, as their records hold it. */
function unkept(s: Stage): ({ session: string; turn?: string } & SeatUnkept)[] {
  return s.trace.of("session").flatMap((record) => {
    const event = record.event;
    if (event.change !== "unkept") return [];
    const { kind: _kind, change: _change, ...rest } = event;
    return [rest];
  });
}

/** A line of the shipped `.prompts/tool-notices.md`, as written. */
async function shipped(name: string): Promise<string> {
  const file = await Bun.file(join(SHIPPED_GUIDANCE, ".prompts", "tool-notices.md")).text();
  const line = file.split("\n").find((one) => one.startsWith(`${name}: `));
  if (line === undefined) throw new Error(`The shipped tool notices have no ${name}.`);
  return line.slice(name.length + 2);
}

/** A line with its fields put in. */
function filled(line: string, fields: Record<string, string>): string {
  return line.replace(/\{\{(\w+)\}\}/g, (_, name: string) => fields[name] ?? "");
}

test("a database of an earlier build whose copy cannot be made: the turn's trace says seat_copy_failed with the copy and the cause", async () => {
  const s = await stage({ durable: true, files: FIXTURE_FILES, answers: ANSWER });
  const file = await laid(s);
  await blocked(join(folderOf(s, "s1"), "rph.schema-2.sqlite.copying"));

  const { outcome } = await s.turn(request("t2", { lead: "chief" }));

  // The session's lines are in the same database: the turn fails, as it did before it said why.
  expect(outcome.status).toBe("failed");
  const told = unkept(s);
  expect(told).toEqual([{ session: "s1", turn: "t2", code: "seat_copy_failed", path: file, to: join(folderOf(s, "s1"), "rph.schema-2.sqlite"), cause: expect.any(String) }]);
  // Why, in its shipped line.
  expect(outcome.error).toEqual({ code: "failed", detail: filled(await shipped("session_copy_failed"), { path: file, cause: told[0]!.cause! }) });
  expect(versionOf(file)).toBe(2);
});

test("a database of an earlier build on a host that reads alone: the turn's trace says seat_behind with both schemas", async () => {
  const s = await stage({ durable: true, files: FIXTURE_FILES, answers: ANSWER });
  const file = await laid(s);
  await s.restart("read");

  const { outcome } = await s.turn(request("t2", { lead: "chief" }));

  expect(outcome.status).toBe("failed");
  expect(unkept(s)).toEqual([{ session: "s1", turn: "t2", code: "seat_behind", path: file, version: 2, current: CURRENT_SQLITE_SCHEMA_VERSION }]);
  expect(outcome.error).toEqual({ code: "failed", detail: filled(await shipped("session_behind"), { path: file, version: "2", current: String(CURRENT_SQLITE_SCHEMA_VERSION) }) });
  expect(versionOf(file)).toBe(2);
});

test("a database pi durable refuses to move on: the turn's trace says seat_migration_refused with pi durable's own refusal, and its copy stands", async () => {
  const s = await stage({ durable: true, files: FIXTURE_FILES, answers: ANSWER });
  const file = await laid(s);
  // A key an earlier build kept with a lone surrogate, as a JSON literal: plain text cannot keep it.
  const db = new Database(file);
  db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0);
  db.run(`UPDATE documents SET key_value = '"\\ud800"' WHERE id = (SELECT min(id) FROM documents)`);
  db.close();

  const { outcome } = await s.turn(request("t2", { lead: "chief" }));

  // The session's lines are in the same database: the turn fails, as it did before it said why.
  expect(outcome.status).toBe("failed");
  const told = unkept(s);
  expect(told).toEqual([{ session: "s1", turn: "t2", code: "seat_migration_refused", path: file, version: 2, current: CURRENT_SQLITE_SCHEMA_VERSION, cause: expect.stringContaining("lone surrogate") }]);
  expect(outcome.error).toEqual({ code: "failed", detail: filled(await shipped("session_refused"), { path: file, cause: told[0]!.cause! }) });
  expect(versionOf(file)).toBe(2);
  expect(versionOf(join(folderOf(s, "s1"), "rph.schema-2.sqlite"))).toBe(2);
});

test("any other database that cannot be opened: the turn's trace says seat_unopened with the failure's own words", async () => {
  const s = await stage({ durable: true, files: FIXTURE_FILES, answers: ANSWER });
  const file = join(folderOf(s, "s1"), "rph.sqlite");
  await blocked(file);

  const { outcome } = await s.turn(request("t2", { lead: "chief" }));

  // The session's lines are in the same database: the turn fails, as it did before it said why.
  expect(outcome.status).toBe("failed");
  expect(unkept(s)).toEqual([{ session: "s1", turn: "t2", code: "seat_unopened", path: file, cause: expect.any(String) }]);
});

test("a job whose session's database cannot be opened runs unkept, and its trace says so", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [{ pieces: [{ text: "Counted three." }] }] });
  // The stage's first id is the job's session.
  const file = await laid(s, "id-1");
  await blocked(join(folderOf(s, "id-1"), "rph.schema-2.sqlite.copying"));

  await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: "Count the bells in the tower." });
  await s.trace.seen(() => s.trace.of("job").some((record) => (record.event.job as JobView).state === "done"));

  expect(unkept(s)).toEqual([{ session: "id-1", code: "seat_copy_failed", path: file, to: join(folderOf(s, "id-1"), "rph.schema-2.sqlite"), cause: expect.any(String) }]);
  expect(versionOf(file)).toBe(2);
});

test("a job a restart cut off that cannot be gone on with because its database cannot be opened is kept as interrupted, its view saying why", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [] });
  const file = await laid(s, "s9");
  await blocked(join(folderOf(s, "s9"), "rph.schema-2.sqlite.copying"));
  // A process that ended without closing left the job kept as running.
  const cut: JobView = { id: "cut-1", agent: "keeper", brief: "Count the bells in the tower.", state: "running", scope: { user: USER, chat: CHAT, session: "s9" }, startedBy: "user", started: 0, usage: emptyUsage() };
  await s.env.store.jobs.set(cut.scope, cut);
  const again = createHarness(s.env, { models: { agentModel: async () => scriptedModel([], { clock: s.clock }).agentModel() }, ids: () => "again" });
  try {
    expect(await again.jobs!.get(USER, "cut-1")).toMatchObject({
      state: "interrupted",
      stoppedBy: { by: "engine", reason: "restart" },
      unkept: { code: "seat_copy_failed", path: file, to: join(folderOf(s, "s9"), "rph.schema-2.sqlite"), cause: expect.any(String) },
    });
  } finally {
    await again.close();
  }
  expect(versionOf(file)).toBe(2);
});

test("a talk whose session's database is behind on a host that reads alone fails in its line, and its own trace says why", async () => {
  const s = await stage({ durable: true, files: { ".agents/keeper.md": KEEPER }, answers: [] });
  const file = await laid(s, "talk-1");
  await s.restart("read");
  const sink = new WatchedSink(s.clock);

  await s.harness.talk!({ user: USER, chat: CHAT, session: "talk-1" }, "keeper", "Fixture: was the lamp lit?", sink);

  expect(sink.errors).toEqual([{ code: "failed", detail: filled(await shipped("session_behind"), { path: file, version: "2", current: String(CURRENT_SQLITE_SCHEMA_VERSION) }) }]);
  expect(unkept(s)).toEqual([{ session: "talk-1", code: "seat_behind", path: file, version: 2, current: CURRENT_SQLITE_SCHEMA_VERSION }]);
  // The talk's run that could not begin: begun, told why, and ended failed.
  const run = s.trace.of("session")[0]!.run;
  expect(s.trace.records.filter((record) => record.run === run).map((record) => record.event.kind)).toEqual(["run_started", "session", "run_ended"]);
  expect(versionOf(file)).toBe(2);
});
