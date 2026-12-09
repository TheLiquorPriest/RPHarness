// A scene whose earlier build's database could not be read plays on (task 4.112), and a compaction
// among the turns it plays meanwhile summarizes only those turns: it never saw the earlier ones.
// Once that database is carried, its turns are joined before them, and the next turn carries the
// earlier turns' work as it was, the summary for the turns it stood for, and the turns it kept: the
// summary takes the place of no turn it never saw. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHARACTER, CHAT, type Stage, stageAt, USER } from "../harness/support";
import { carried, inOrder, played, said, turn } from "../sessions/support";

let open: Stage | undefined;
let dir: string | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

test("a summary written while a scene's earlier database could not be read takes the place of none of its turns once it is carried", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-carry-compaction-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const earlier = join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite");
  const whole = await Bun.file(earlier).bytes();
  await writeFile(earlier, "Fixture: not a database.");
  const s = (open = await stageAt(dir, {
    durable: true,
    config: "durable:\n  resumeJobs: false\ncompaction:\n  keepTurns: 2\n",
    answers: [played(5), played(6), played(7), said("Fixture summary: the fifth turn, played while the earlier ones could not be read."), played(8), played(9)],
  }));
  const at = (id: string, parent: string) => turn(id, { scope: { user: USER, chat: CHAT, session: "s1", turn: id }, parent });
  for (const [id, parent] of [["t5", "t2"], ["t6", "t5"], ["t7", "t6"]] as const) expect((await s.turn(at(id, parent))).outcome.status).toBe("released");
  await s.harness.sessions.compact({ user: USER, chat: CHAT, session: "s1" });
  expect((await s.turn(at("t8", "t7"))).outcome.status).toBe("released");
  // The summary stood for the fifth turn alone: the earlier turns were not there to see.
  expect(carried(s.model.requests[4]!)).not.toContain("Intent 5.");
  await s.harness.close();
  await writeFile(earlier, whole);
  await s.restart(true);
  expect(await s.harness.sessions.get({ user: USER, chat: CHAT, session: "s1" })).toMatchObject({ turns: 6 });
  expect((await s.turn(at("t9", "t8"))).outcome.status).toBe("released");
  const work = carried(s.model.requests.at(-1)!);
  // The earlier turns' work as it was, then the summary where the turn it stood for stood, then the turns after it: each once.
  expect(inOrder(work, ["Fixture ruling: the climb holds.", "Fixture ruling: the jump fails.", "## Turn 3, in short", "Fixture summary: the fifth turn", "Intent 6.", "Intent 7.", "Intent 8."])).toBe(true);
  expect(work.split("Fixture summary: the fifth turn").length).toBe(2);
  expect(work).not.toContain("Intent 5.");
});

test("a summary of two turns played while a scene's earlier database could not be read stands where they stood once it is carried", async () => {
  dir = await mkdtemp(join(tmpdir(), "rph-carry-compaction-"));
  await cp(join(import.meta.dir, "fixtures", "build-4-chat"), dir, { recursive: true });
  const earlier = join(dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1", "rph.sqlite");
  const whole = await Bun.file(earlier).bytes();
  await writeFile(earlier, "Fixture: not a database.");
  const s = (open = await stageAt(dir, {
    durable: true,
    config: "durable:\n  resumeJobs: false\ncompaction:\n  keepTurns: 2\n",
    answers: [played(5), played(6), played(7), played(8), said("Fixture summary: the fifth and sixth turns."), played(9), played(10)],
  }));
  const at = (id: string, parent: string) => turn(id, { scope: { user: USER, chat: CHAT, session: "s1", turn: id }, parent });
  for (const [id, parent] of [["t5", "t2"], ["t6", "t5"], ["t7", "t6"], ["t8", "t7"]] as const) expect((await s.turn(at(id, parent))).outcome.status).toBe("released");
  await s.harness.sessions.compact({ user: USER, chat: CHAT, session: "s1" });
  expect((await s.turn(at("t9", "t8"))).outcome.status).toBe("released");
  await s.harness.close();
  await writeFile(earlier, whole);
  await s.restart(true);
  expect((await s.turn(at("t10", "t9"))).outcome.status).toBe("released");
  const work = carried(s.model.requests.at(-1)!);
  expect(inOrder(work, ["Fixture ruling: the climb holds.", "Fixture ruling: the jump fails.", "## Turn 3 to turn 4, in short", "Fixture summary: the fifth and sixth turns.", "Intent 7.", "Intent 8.", "Intent 9."])).toBe(true);
  expect(work.split("Fixture summary: the fifth and sixth turns.").length).toBe(2);
  expect(work).not.toContain("Intent 5.");
  expect(work).not.toContain("Intent 6.");
});
