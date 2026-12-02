// A thread's agent after its definition changed (E1): each message's run makes its opening block from
// the files as they stand, and the first message after a change tells it, after the user's message,
// what changed since its last message; a message after with nothing changed tells it nothing more.
// Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { RunScope } from "../../src/contract";
import { CHAT, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const keeper = (words: string) => `---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\n---\nFixture keeper: ${words}\n`;
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const TOLD = "was made afresh from the files as they stand now. Changed: @global/.agents/keeper.md.";

test("a thread's agent whose definition changed since its last message answers under the new one and is told what changed, once", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": keeper("you answer about the lamp.") },
    answers: [{ pieces: [{ text: "Lit at dusk." }] }, { pieces: [{ text: "The bell rang twice." }] }, { pieces: [{ text: "Three nights." }] }],
  }));
  await s.harness.talk!(THREAD, "keeper", "Fixture: was the lamp lit?", new WatchedSink());
  await Bun.write(join(s.dir, "files", ".agents/keeper.md"), keeper("you answer about the fog bell."));
  await s.harness.talk!(THREAD, "keeper", "Fixture: and the bell?", new WatchedSink());
  await s.harness.talk!(THREAD, "keeper", "Fixture: how many nights?", new WatchedSink());
  const [first, second, third] = s.model.requests.map((request) => request.messages.map((message) => textOf(message)));

  expect(first![0]).toContain("you answer about the lamp.");
  expect(first!.some((text) => text.includes(TOLD))).toBe(false);
  // Its opening is the new definition's, and the notice follows the user's message.
  expect(second![0]).toContain("you answer about the fog bell.");
  expect(second![0]).not.toContain("you answer about the lamp.");
  const asked = second!.findIndex((text) => text.includes("Fixture: and the bell?"));
  const told = second!.findIndex((text) => text.includes(TOLD));
  expect(asked).toBeGreaterThan(0);
  expect(told).toBeGreaterThan(asked);
  // Nothing changed since: the notice stands in its work where it was given, and no other follows.
  expect(third!.filter((text) => text.includes(TOLD))).toHaveLength(1);
});
