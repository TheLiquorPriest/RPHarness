// The skills in force (§5.4: only names and descriptions sit in the prompt; the body is loaded when
// asked): an agent that holds skill_load is shown each by its name and description, the lead in its
// opening block and a sub-agent in its instructions, laid out by RPH's own skills part. A skill
// switched off is not shown, one replaced is shown as the nearer file has it, and a change in the
// middle of a session reaches the lead in its next briefing.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { parseTemplate } from "../../src/files";
import { SHIPPED_GUIDANCE } from "../../src/harness/shipped";
import { request, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [delegate, skill_load]\ngiven: [prompt:*, briefing]\n---\nFixture chief: you run the turn.\n";
const GM = "---\nname: gm\ndescription: Fixture GM.\nmodel: default\ntools: [skill_load]\n---\nFixture gm: rule on what you are asked.\n";
const SCRIBE = "---\nname: scribe\ndescription: Fixture scribe.\nmodel: default\ntools: []\n---\nFixture scribe: write it down.\n";
const skill = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\nFixture body of ${name}.\n`;
const FILES = {
  ".agents/chief.md": CHIEF,
  ".agents/gm.md": GM,
  ".agents/scribe.md": SCRIBE,
  ".skills/fixture-tides/SKILL.md": skill("fixture-tides", "Fixture - load it when the tide matters."),
  ".skills/fixture-knots/SKILL.md": skill("fixture-knots", "Fixture - load it when a rope is tied."),
  "chats/wren-hale/lighthouse/skills/fixture-knots/SKILL.md": skill("fixture-knots", "Fixture - the chat's own knots."),
};

/** The lead delegates to the GM and the scribe, each answers, and the lead replies. */
const ANSWERS = [
  {
    pieces: [
      { call: "delegate", args: { agent: "gm", brief: "Rule on the tide." }, id: "d-1" },
      { call: "delegate", args: { agent: "scribe", brief: "Note the tide." }, id: "d-2" },
    ],
  },
  { pieces: [{ text: "Low tide at dusk." }] },
  { pieces: [{ text: "Noted." }] },
  { pieces: [{ text: "<reply>The tide is low.</reply>" }] },
];

/** Each agent's first request's instructions (its first message, the system prompt), by its definition. */
function instructionsBy(s: Stage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const started of s.trace.of("agent_started")) {
    const asked = s.model.requests.find((r) => textOf(r.messages[0]!).startsWith(`Fixture ${started.agent?.definition}:`));
    if (asked !== undefined) out[started.agent!.definition] = textOf(asked.messages[0]!);
  }
  return out;
}

test("the skills in force are listed by name and description in the lead's opening block and in the instructions of a sub-agent that holds skill_load; one replaced shows as the nearer file has it", async () => {
  const s = (open = await stage({ files: FILES, answers: ANSWERS }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const by = instructionsBy(s);
  for (const agent of ["chief", "gm"]) {
    expect(by[agent]).toContain("- fixture-tides: Fixture - load it when the tide matters.");
    expect(by[agent]).toContain("- fixture-knots: Fixture - the chat's own knots.");
    expect(by[agent]).not.toContain("load it when a rope is tied");
  }
  // The scribe holds no skill_load: it is shown no list it could not load from.
  expect(by["scribe"]).toBe("Fixture scribe: write it down.");
});

test("a skill switched off is listed for no agent", async () => {
  const s = (open = await stage({ files: FILES, config: "stack:\n  off:\n    - skills/fixture-tides\n", answers: ANSWERS }));

  await s.turn(request("t1", { lead: "chief" }));

  const by = instructionsBy(s);
  for (const agent of ["chief", "gm"]) {
    expect(by[agent]).not.toContain("fixture-tides");
    expect(by[agent]).toContain("- fixture-knots: Fixture - the chat's own knots.");
  }
});

test("a skill switched off in the middle of a session: under default openingChangedShare the opening stays cached and skills_changed is laid after the briefing; with openingChangedShare 0 the opening is made afresh and the briefing says the list changed", async () => {
  // Default sessions.openingChangedShare (0.25): switching off one short skill is below the share, so the opening stays cached and a skills_changed update is laid after the briefing.
  const cached = (open = await stage({ files: FILES, answers: [{ pieces: [{ text: "<reply>Calm.</reply>" }] }, { pieces: [{ text: "<reply>Still calm.</reply>" }] }] }));
  await cached.turn(request("t1", { lead: "chief" }));
  const opening = textOf(cached.model.requests[0]!.messages[0]!);
  expect(opening).toContain("fixture-tides");
  expect(textOf(cached.model.requests[0]!.messages.at(-1)!)).not.toContain("The list of skills changed too.");

  await Bun.write(`${cached.dir}/files/config.yml`, "stack:\n  off:\n    - skills/fixture-tides\n");
  await cached.turn(request("t2", { lead: "chief", parent: "t1" }));

  expect(textOf(cached.model.requests[1]!.messages[0]!)).toBe(opening);
  const update = textOf(cached.model.requests[1]!.messages.at(-1)!);
  expect(update).toContain("The list of skills in the opening block no longer stands.");
  expect(update).toContain("- fixture-knots: Fixture - the chat's own knots.");
  expect(update).not.toContain("fixture-tides");
  await cached.close();
  open = undefined;

  // sessions.openingChangedShare: 0: any opening change remakes the opening block afresh and tells the briefing the list changed.
  const fresh = (open = await stage({ files: FILES, config: "sessions:\n  openingChangedShare: 0\n", answers: [{ pieces: [{ text: "<reply>Calm.</reply>" }] }, { pieces: [{ text: "<reply>Still calm.</reply>" }] }] }));
  await fresh.turn(request("t1", { lead: "chief" }));
  expect(textOf(fresh.model.requests[0]!.messages[0]!)).toContain("fixture-tides");
  expect(textOf(fresh.model.requests[0]!.messages.at(-1)!)).not.toContain("The list of skills changed too.");

  await Bun.write(`${fresh.dir}/files/config.yml`, "sessions:\n  openingChangedShare: 0\nstack:\n  off:\n    - skills/fixture-tides\n");
  await fresh.turn(request("t2", { lead: "chief", parent: "t1" }));

  const made = textOf(fresh.model.requests[1]!.messages[0]!);
  expect(made).toContain("- fixture-knots: Fixture - the chat's own knots.");
  expect(made).not.toContain("fixture-tides");
  expect(textOf(fresh.model.requests[1]!.messages.at(-1)!)).toContain("The list of skills changed too.");
});

/** The skills part's body before there were modes: what every agent with no `skills:` and no setting was given, byte for byte. */
const INDEX_BEFORE = "## Skills\n\nThese skills are in force. skill_load gives a skill's whole text by its name.\n\n{{#skills}}\n- {{name}}: {{description}}\n{{/skills}}\n";

test("with no skills: header and no setting, the skills part lays the list out byte for byte as it did before there were modes, and gives no skill whole", async () => {
  const shipped = await Bun.file(join(SHIPPED_GUIDANCE, ".prompts", "skills.md")).text();
  const body = shipped.slice(shipped.indexOf("\n---\n", 4) + "\n---\n".length);
  const at = { path: "@shipped/.prompts/skills.md", firstLine: 1 };
  const now = parseTemplate(body, at).template!;
  const before = parseTemplate(INDEX_BEFORE, at).template!;
  const skills = [
    { name: "fixture-tides", description: "Fixture - load it when the tide matters." },
    { name: "fixture-knots", description: "Fixture - the chat's own knots." },
  ];
  expect(now.render({ listed: true, skills }).text).toBe(before.render({ skills }).text);

  const s = (open = await stage({ files: FILES, answers: ANSWERS }));
  await s.turn(request("t1", { lead: "chief" }));
  const chief = instructionsBy(s)["chief"]!;
  expect(chief.endsWith(before.render({ skills: [skills[1]!, skills[0]!] }).text.trimEnd()) || chief.endsWith(before.render({ skills }).text.trimEnd())).toBe(true);
  expect(chief).not.toContain("## The skill");
});

test("each skill stands before an agent as its files' entry for it, then their *, else listed say, his own file's over the header's: listed in the index, always whole after it (for an agent with no skill_load too), off and when neither", async () => {
  const files = {
    ...FILES,
    // The chief's header makes every skill when; his own file lists the tides by name.
    ".agents/chief.md": CHIEF.replace("given:", 'skills: { "*": when }\ngiven:'),
    ".agents/chief/skills.yml": 'skills:\n  fixture-tides: "listed"\n',
    // The GM's header makes both always and the rest off; his file's entry for the tides (when) stands over the header's, and the header's knots (always) over his file's * (listed).
    ".agents/gm.md": GM.replace("tools:", 'skills: { "*": off, fixture-tides: always, fixture-knots: always }\ntools:'),
    ".agents/gm/skills.yml": 'skills:\n  fixture-tides: "when"\n  "*": "listed"\n',
    // The scribe holds no skill_load; its header's tides (always) stand over his file's * (off), and his file's * over the header's *.
    ".agents/scribe.md": SCRIBE.replace("tools:", 'skills: { "*": always, fixture-tides: always }\ntools:'),
    ".agents/scribe/skills.yml": 'skills:\n  "*": "off"\n',
  };
  const s = (open = await stage({ files, answers: ANSWERS }));
  await s.turn(request("t1", { lead: "chief" }));
  const by = instructionsBy(s);

  expect(by["chief"]).toContain("These skills are in force. skill_load gives a skill's whole text by its name.\n\n- fixture-tides: Fixture - load it when the tide matters.");
  expect(by["chief"]).not.toContain("fixture-knots");
  expect(by["chief"]).not.toContain("## The skill");

  expect(by["gm"]).not.toContain("## Skills");
  expect(by["gm"]).not.toContain("fixture-tides");
  expect(by["gm"]).toContain("## The skill fixture-knots\n\nFixture body of fixture-knots.");

  expect(by["scribe"]).toBe("Fixture scribe: write it down.\n\n## The skill fixture-tides\n\nFixture body of fixture-tides.");
});

test("a skill in brief is laid out by its brief after the list, from the header or his own file, with the load line only for an agent that holds skill_load; one with no brief is laid out by its description", async () => {
  const files = {
    ...FILES,
    ".skills/fixture-charts/SKILL.md": "---\nname: fixture-charts\ndescription: Fixture - load it when a chart is read.\nbrief: Fixture brief - the reef's charts; load them whole to plot a course.\n---\nFixture body of fixture-charts.\n",
    // The GM's header puts the charts in brief; his own file puts the tides, which have no brief, in brief too.
    ".agents/gm.md": GM.replace("tools:", "skills: { fixture-charts: brief }\ntools:"),
    ".agents/gm/skills.yml": 'skills:\n  fixture-tides: "brief"\n',
    // The scribe holds no skill_load: its brief has no load line.
    ".agents/scribe.md": SCRIBE.replace("tools:", 'skills: { "*": off, fixture-charts: brief }\ntools:'),
  };
  const s = (open = await stage({ files, answers: ANSWERS }));
  await s.turn(request("t1", { lead: "chief" }));
  const by = instructionsBy(s);

  expect(by["gm"]).toContain(
    "- fixture-knots: Fixture - the chat's own knots.\n\n## The skill fixture-charts, in brief\n\nFixture brief - the reef's charts; load them whole to plot a course.\n\nskill_load gives the skill fixture-charts whole.\n\n## The skill fixture-tides, in brief\n\nFixture - load it when the tide matters.\n\nskill_load gives the skill fixture-tides whole.",
  );
  expect(by["gm"]).not.toContain("- fixture-charts:");
  expect(by["gm"]).not.toContain("Fixture body of");
  // The lead's charts are listed as before.
  expect(by["chief"]).toContain("- fixture-charts: Fixture - load it when a chart is read.");
  expect(by["chief"]).not.toContain("in brief");

  expect(by["scribe"]).toBe("Fixture scribe: write it down.\n\n## The skill fixture-charts, in brief\n\nFixture brief - the reef's charts; load them whole to plot a course.");
});
