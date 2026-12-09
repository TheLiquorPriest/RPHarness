// The read the Agents page draws its grid from (`definitions.skills`, series 1.2.1's design of
// agents, item 5): each definition by each skill in force, its mode as its general run reads it,
// what says so (the entry of its files' `skills` that decides it, by the skill's own entry or by
// `*`: a file of the user's as `setting`, a whole file's header as `header`; else nothing), and the
// rules in force for that definition that name the skill. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { DefinitionSkill } from "../../src/contract";
import { CHARACTER, CHAT, request, type Stage, stage } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const skill = (name: string) => `---\nname: ${name}\ndescription: Fixture - ${name}.\n---\nFixture body of ${name}.\n`;
const CHAT_DIR = `chats/${CHARACTER}/${CHAT}`;

test("each definition by each skill gives its mode, what says so in the order a run reads it, the file and line that decide it, and the rules for it that name the skill", async () => {
  const s = (open = await stage({
    files: {
      ".agents/chief.md": '---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [skill_load]\nskills: { "*": when, fixture-knots: always }\ngiven: [prompt:*, briefing]\n---\nFixture chief.\n',
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [skill_load]\n---\nFixture gm.\n",
      ".skills/fixture-tides/SKILL.md": skill("fixture-tides"),
      ".skills/fixture-knots/SKILL.md": skill("fixture-knots"),
      ".skills/fixture-ropes/SKILL.md": skill("fixture-ropes"),
      ".rules/tides-at-start.md": "---\ndescription: Fixture - the tides at the GM's start.\nagents: [gm]\nat: run-start\nskills: [fixture-tides]\n---\n",
      ".rules/ropes-always.md": "---\ndescription: Fixture - the ropes for everyone.\nagents: all\nskills: [fixture-ropes]\n---\n",
      ".agents/gm/skills.yml": 'skills:\n  fixture-tides: "when"\n  "*": "listed"\n',
      ".agents/chief/skills.yml": 'skills:\n  fixture-ropes: "off"\n',
      // The chat's own entry stands over the global one for the tides; the global `*` holds for the GM's other skills.
      [`${CHAT_DIR}/agents/gm/skills.yml`]: 'skills:\n  fixture-tides: "off"\n',
    },
    answers: [],
  }));

  const read = await s.harness.definitions.skills(request("t1").scope);
  const cell = (definition: string, name: string): DefinitionSkill | undefined => read.find((one) => one.definition === definition && one.skill === name);

  // The chief: its own file's entry, then the header's entry, then the header's `*`.
  expect(cell("chief", "fixture-ropes")).toEqual({ definition: "chief", skill: "fixture-ropes", mode: "off", from: { by: "setting", entry: "fixture-ropes", level: "global", path: "@global/.agents/chief/skills.yml", line: 2 }, rules: [{ name: "ropes-always", path: "@global/.rules/ropes-always.md", level: "global", trigger: "always" }], phases: [] });
  expect(cell("chief", "fixture-knots")).toMatchObject({ mode: "always", from: { by: "header", entry: "fixture-knots", level: "global" }, rules: [] });
  expect(cell("chief", "fixture-tides")).toMatchObject({ mode: "when", from: { by: "header", entry: "*", level: "global" }, rules: [] });
  // The GM: the chat's file decides its tides; the global `*` the rest; a rule for it names the tides.
  expect(cell("gm", "fixture-tides")).toEqual({ definition: "gm", skill: "fixture-tides", mode: "off", from: { by: "setting", entry: "fixture-tides", level: "chat", path: "agents/gm/skills.yml", line: 2 }, rules: [{ name: "tides-at-start", path: "@global/.rules/tides-at-start.md", level: "global", trigger: "moment" }], phases: [] });
  expect(cell("gm", "fixture-knots")).toMatchObject({ mode: "listed", from: { by: "setting", entry: "*", level: "global", path: "@global/.agents/gm/skills.yml", line: 3 } });
  // A definition no header or file of its own speaks for: every skill listed, as before there were modes.
  expect(read.filter((one) => one.definition !== "chief" && one.definition !== "gm").every((one) => one.mode === "listed" && one.from.by === "default")).toBe(true);
});

test("for a definition whose fixed list holds workflow, each skill names the phases of the workflows in force that give it whole; for one that does not hold it, none", async () => {
  const s = (open = await stage({
    files: {
      ".agents/chief.md": "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [skill_load, workflow]\ngiven: [prompt:*, briefing]\n---\nFixture chief.\n",
      ".agents/gm.md": "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [skill_load]\n---\nFixture gm.\n",
      ".skills/fixture-tides/SKILL.md": skill("fixture-tides"),
      ".skills/fixture-knots/SKILL.md": skill("fixture-knots"),
      ".workflows/full-tide.md": "---\nwhen: Fixture - the whole tide.\nphases:\n  gather: Fixture - gather.\n  moment: { line: Fixture - the moment., skills: [fixture-tides] }\n---\nFixture workflow.\n",
    },
    answers: [],
  }));
  const read = await s.harness.definitions.skills(request("t1").scope);
  const cell = (definition: string, name: string): DefinitionSkill | undefined => read.find((one) => one.definition === definition && one.skill === name);
  expect(cell("chief", "fixture-tides")?.phases).toEqual([{ workflow: "full-tide", phase: "moment", path: "@global/.workflows/full-tide.md", level: "global" }]);
  expect(cell("chief", "fixture-knots")?.phases).toEqual([]);
  expect(cell("gm", "fixture-tides")?.phases).toEqual([]);
  expect((await s.harness.definitions.workflows(request("t1").scope)).map((w) => [w.name, w.when, w.phases.map((p) => p.name)])).toEqual([["full-tide", "Fixture - the whole tide.", ["gather", "moment"]]]);
});
