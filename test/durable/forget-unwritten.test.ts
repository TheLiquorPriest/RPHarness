// A forget whose removal the disk refuses (task 4.112, `SessionsApi.forget`): a disk too full for the
// removal itself. The forget answers that it took nothing, refused `unwritten` with the disk's own
// words, throws nothing, and the chat's database stays in use: once the disk takes writes again the
// session reads as before, and a forget takes it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { NodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
import { causeWords } from "../../src/model/words";
import { CHAT, request, type Stage, stage, USER } from "../harness/support";

let open: Stage | undefined;
const transaction = NodeSqliteDatabase.prototype.transaction;
afterEach(async () => {
  NodeSqliteDatabase.prototype.transaction = transaction;
  await open?.close();
  open = undefined;
});

test("a forget the disk refuses to write answers unwritten with the disk's words, takes nothing, and leaves the chat's database in use", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "<reply>Fixture: the lamp is lit.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const scope = { user: USER, chat: CHAT, session: "s1" };
  // From now, every commit of the chat's database is refused by a full disk.
  NodeSqliteDatabase.prototype.transaction = function <T>(this: NodeSqliteDatabase, callback: (inside: never) => Promise<T>): Promise<T> {
    return transaction.call(this, (async (inside: never) => {
      await callback(inside);
      throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    }) as never) as Promise<T>;
  } as typeof transaction;
  expect(await s.harness.sessions.forget(scope)).toEqual({ session: "s1", refused: "unwritten", cause: expect.stringContaining("database or disk is full") });
  NodeSqliteDatabase.prototype.transaction = transaction;
  expect(await s.harness.sessions.get(scope)).toMatchObject({ turns: 1 });
  expect(await s.harness.sessions.forget(scope)).toMatchObject({ session: "s1", done: true });
});

test("a forget whose note was kept before the disk refused its removal says so, and is finished when the chat's database next opens", async () => {
  const s = (open = await stage({ durable: true, files: { ".agents/keeper.md": "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\n---\nFixture keeper.\n" }, answers: [{ pieces: [{ text: "<reply>Fixture: the lamp is lit.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const scope = { user: USER, chat: CHAT, session: "s1" };
  // The forget's first commit, its note, is kept; every commit after it is refused by a full disk.
  let commits = 0;
  NodeSqliteDatabase.prototype.transaction = function <T>(this: NodeSqliteDatabase, callback: (inside: never) => Promise<T>): Promise<T> {
    commits += 1;
    if (commits === 1) return transaction.call(this, callback as never) as Promise<T>;
    return transaction.call(this, (async (inside: never) => {
      await callback(inside);
      throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    }) as never) as Promise<T>;
  } as typeof transaction;
  expect(await s.harness.sessions.forget(scope)).toEqual({ session: "s1", refused: "unwritten", cause: expect.stringContaining("database or disk is full"), kept: true });
  // While the disk stays full: asked again, the forget answers as it did, and a read of the session answers nothing of it; neither throws.
  expect(await s.harness.sessions.forget(scope)).toEqual({ session: "s1", refused: "unwritten", cause: expect.stringContaining("database or disk is full"), kept: true });
  expect(await s.harness.sessions.get(scope)).toBeUndefined();
  NodeSqliteDatabase.prototype.transaction = transaction;
  // Once the disk takes writes, the next open of the chat's database finishes it, with no restart.
  expect(await s.harness.sessions.get(scope)).toBeUndefined();
  expect(await s.harness.sessions.forget(scope)).toMatchObject({ session: "s1", refused: "none" });
});

test("the cause a full disk gives, where the rollback failed after it too, is the disk's own words first", () => {
  const full = Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
  const wrapped = new Error("A storage operation failed.", { cause: new AggregateError([full, new Error("cannot rollback - no transaction is active")], "A transaction failed and could not be rolled back.") });
  expect(causeWords(wrapped).split("\n")[0]).toBe("database or disk is full");
});
