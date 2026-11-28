// Where the Assistant's talk meets build 3's other work: a talk thread's agent is worded by its own
// definition's files (its tools as declared), its always-loaded skills stand in its opening on every
// message, and a rule `at: run-start` for it gives its text with the first call of each message's
// run, after the message, as often as its `repeat:` lets it. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { RunScope } from "../../src/contract";
import { CHAT, type Stage, stage, textOf, USER, WatchedSink } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo]\nskills: { fixture-tides: always }\n---\nFixture keeper: you answer the user about the lighthouse.\n";
const OWN_TODO = "---\ndescription: Fixture - the keeper's own words for todo.\narguments:\n  items: Fixture - the keeper's list.\n---\nFixture: the keeper keeps a list of the lamp's chores.\n";
const TIDES = "---\nname: fixture-tides\ndescription: Fixture - the tides.\n---\nFixture body of fixture-tides: high water comes twice a day.\n";
const rule = (repeat: string): string => `---\ndescription: Fixture - the log before each run of the keeper.\nagents: [keeper]\nat: run-start\nrepeat: ${repeat}\n---\nFixture: read the lamp log first.\n`;
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const BUILDING: RunScope = { user: USER, session: "talk-world" };

for (const [repeat, fires] of [
  ["once per turn", [1, 1]],
  ["once per session", [1, 0]],
] as const) {
  test(`a talk's agent is given its own wording and its always skill on every message, and a run-start rule ${repeat} with each message's first call as its repeat lets it`, async () => {
    const s = (open = await stage({
      durable: true,
      files: { ".agents/keeper.md": KEEPER, ".tools/keeper/todo.md": OWN_TODO, ".skills/fixture-tides/SKILL.md": TIDES, ".rules/log-first.md": rule(repeat) },
      answers: [{ pieces: [{ text: "Lit at dusk." }] }, { pieces: [{ text: "Twice." }] }],
    }));
    for (const scope of [THREAD]) {
      await s.harness.talk!(scope, "keeper", "Fixture: was the lamp lit?", new WatchedSink());
      await s.harness.talk!(scope, "keeper", "Fixture: how often?", new WatchedSink());
    }
    expect(s.model.requests).toHaveLength(2);
    s.model.requests.forEach((sent, at) => {
      // Its opening holds the skill whole, as the definition's `skills:` says, on each message.
      expect(textOf(sent.messages[0]!)).toContain("Fixture body of fixture-tides: high water comes twice a day.");
      // Its tool is declared in its own words.
      expect(sent.tools.find((tool) => tool.name === "todo")?.description).toContain("Fixture: the keeper keeps a list of the lamp's chores.");
      // The rule's text comes after this message's own words, in this run's first call.
      const told = sent.messages.map((message) => textOf(message)).join("\n");
      const asked = at === 0 ? "Fixture: was the lamp lit?" : "Fixture: how often?";
      expect(told.lastIndexOf("Fixture: read the lamp log first.") > told.indexOf(asked)).toBe(fires[at] === 1);
    });
  });
}

test("a thread of no chat's agent is given its own wording and its always skill from the global level", async () => {
  const s = (open = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER, ".tools/keeper/todo.md": OWN_TODO, ".skills/fixture-tides/SKILL.md": TIDES },
    answers: [{ pieces: [{ text: "Start with the places." }] }],
  }));
  await s.harness.talk!(BUILDING, "keeper", "Fixture: how do I start a world?", new WatchedSink());
  const [sent] = s.model.requests;
  expect(textOf(sent!.messages[0]!)).toContain("Fixture body of fixture-tides");
  expect(sent!.tools.find((tool) => tool.name === "todo")?.description).toContain("Fixture: the keeper keeps a list of the lamp's chores.");
});
