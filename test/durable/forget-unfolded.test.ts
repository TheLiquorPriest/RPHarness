// A forget whose fold cannot be made (task 4.112, `SessionsApi.forget`): another connection reads the
// chat's database, so it cannot be rewritten nor its log folded. The forget does not throw once what
// it took is out: it answers so (`unfolded`), says it in the log, keeps its note, and the fold is
// made at the first of these that can: the chat's database closing, the next forget or press of the
// chat, the next open. Until then the log may hold the forgotten words; after it, nothing does. A
// reader that holds a database the harness holds alone cannot be made here, so the stand-in is a
// rewrite and a fold refused as a reader refuses them. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORGET_UNFOLDED as UNFOLDED } from "../../src/durable/forget";
import { Seat } from "../../src/durable/seat";
import { CHAT, request, type Stage, stageAt, USER } from "../harness/support";

const reply = (text: string) => ({ pieces: [{ text: `<reply>${text}</reply>` }] });
const at = (session: string, turn: string) => ({ user: USER, chat: CHAT, session, turn });
// The word only s1 held: its third reply, after the turn s2 was forked at.
const WORDS = ["ZQ1-t3-mark"];

/** While `refused`, every rewrite and fold of a chat's database is refused, as a reader of it refuses them. */
const fold = { refused: false };
const open = Seat.open.bind(Seat);
Seat.open = async (options) => {
  const seat = await open(options);
  const vacuum = seat.vacuum.bind(seat);
  seat.vacuum = async (whole) => (fold.refused && whole ? false : vacuum(whole));
  return seat;
};

let dir: string | undefined;
let stage: Stage | undefined;
afterEach(async () => {
  fold.refused = false;
  await stage?.close();
  stage = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

/** The chat's database, its log and its shared memory, as bytes: which of the forgotten session's words they hold. */
function held(file: string): string[] {
  const bytes = Buffer.concat([file, `${file}-wal`, `${file}-shm`].filter((one) => existsSync(one)).map((one) => readFileSync(one)));
  return WORDS.filter((word) => bytes.includes(word));
}

/** s1 plays three turns, s2 is forked from it at the second and plays one; then s1 is forgotten while no fold can be made. */
async function forgottenUnfolded(): Promise<{ s: Stage; file: string }> {
  dir = await mkdtemp(join(tmpdir(), "rph-forget-unfolded-"));
  const s = (stage = await stageAt(dir, { durable: true, answers: [reply("ZQ1-t1-mark"), reply("ZQ1-t2-mark"), reply("ZQ1-t3-mark"), reply("ZQ2-b1-mark"), reply("Fixture: the tide turns.")] }));
  await s.turn(request("t1", { lead: "lead", scope: at("s1", "t1") }));
  await s.turn(request("t2", { lead: "lead", scope: at("s1", "t2"), parent: "t1", carry: "continuing" }));
  await s.turn(request("t3", { lead: "lead", scope: at("s1", "t3"), parent: "t2", carry: "continuing" }));
  await s.harness.sessions.fork(at("s1", "t2"), { user: USER, chat: CHAT, session: "s2" });
  await s.turn(request("b1", { lead: "lead", scope: at("s2", "b1"), parent: "t2", carry: "continuing" }));
  fold.refused = true;
  const view = await s.harness.sessions.forget(at("s1", "t3"));
  expect(view).toMatchObject({ session: "s1", done: true, unfolded: true });
  expect(view).not.toHaveProperty("rewrite");
  expect(s.logged.some((line) => line.level === "warn" && line.message === UNFOLDED)).toBe(true);
  return { s, file: await s.env.durable!.file({ user: USER, chat: CHAT }) };
}

test("a forget whose fold cannot be made answers unfolded, and the fold is made as the chat's database closes", async () => {
  const { s, file } = await forgottenUnfolded();
  fold.refused = false;
  await s.harness.close();
  expect(held(file)).toEqual([]);
});

test("a forget whose fold cannot be made has it made at the next forget of the chat", async () => {
  const { s, file } = await forgottenUnfolded();
  fold.refused = false;
  expect(await s.harness.sessions.forget(at("s9", "x1"))).toMatchObject({ refused: "none" });
  await s.turn(request("t9", { lead: "lead", scope: at("s3", "t9") }));
  expect(await s.harness.sessions.forget(at("s3", "t9"))).toMatchObject({ session: "s3", done: true });
  expect(held(file)).toEqual([]);
});

test("a forget whose fold cannot be made has it made at the next press", async () => {
  const { s, file } = await forgottenUnfolded();
  fold.refused = false;
  expect(await s.harness.sessions.compactStore(USER, CHAT)).toMatchObject({ bytes: expect.any(Object) });
  expect(held(file)).toEqual([]);
});

test("a forget whose fold cannot be made, still refused at the close, has it made at the next open", async () => {
  const { s, file } = await forgottenUnfolded();
  await s.harness.close();
  fold.refused = false;
  await s.restart(true);
  expect(await s.harness.sessions.get(at("s2", "b1"))).toMatchObject({ id: "s2" });
  expect(held(file)).toEqual([]);
});
