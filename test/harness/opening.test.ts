// An agent's opening block (§5.2, §10.2), made by one builder for every agent and listed whole by
// `definitions.stack`: the stack's opening parts, the reply contract for a lead, each family guide,
// each held tool's description, the skills' index for an agent that can call `skill_load` (by holding
// it or by reaching it through `tool_use`, §6.8, R-65), what the definition's `opening:` names, and
// the briefing's parts with the situations that add them. A file of part 7 is the briefing's alone. A
// pin is handed at each run's start, told to the host as a pin. Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { joined } from "../../src/agents/attachments";
import type { AttachmentRef, StackPart } from "../../src/contract";
import { DEFAULT_SETTINGS } from "../../src/harness";
import { lines } from "../../src/harness/means";
import { guidanceChangedLine } from "../../src/harness/opening";
import { loadGuidance } from "../../src/files";
import { request, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const SKILL = "---\nname: fixture-tides\ndescription: Fixture - load it when the tide matters.\n---\nFixture body of fixture-tides.\n";
const lead = (outOfReach: string) => `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [tool_use]\n${outOfReach}given: [prompt:*]\n---\nFixture chief: you run the turn.\n`;

/** The lead's opening block on its first call, under a definition with the given `out_of_reach:` line. */
async function openingWith(outOfReach: string): Promise<string> {
  const s = (open = await stage({ files: { ".agents/chief.md": lead(outOfReach), ".skills/fixture-tides/SKILL.md": SKILL }, answers: [{ pieces: [{ text: "<reply>The tide turns.</reply>" }] }] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const text = textOf(s.model.requests[0]!.messages[0]!);
  await s.close();
  open = undefined;
  return text;
}

test("a definition holding tool_use and not skill_load is given the skills' index; with skills out of its reach it is not", async () => {
  expect(await openingWith("")).toContain("fixture-tides");
  expect(await openingWith("out_of_reach: [skills]\n")).not.toContain("fixture-tides");
});

test("a lead whose definition changed between turns has its opening block made afresh at its next turn, its tools declared again and its briefing naming the file; a turn after with nothing changed keeps that block", async () => {
  const chief = (words: string, tools: string) => `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\ngiven: [prompt:*, briefing]\n---\nFixture chief: ${words}\n`;
  const reply = { pieces: [{ text: "<reply>The tide turns.</reply>" }] };
  const s = (open = await stage({ files: { ".agents/chief.md": chief("the old words.", "file_read") }, answers: [reply, reply, reply] }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  await Bun.write(join(s.dir, "files", ".agents/chief.md"), chief("the new words.", "file_read, file_find"));
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t3", { lead: "chief", parent: "t2" }))).outcome.status).toBe("released");
  const [first, second, third] = s.model.requests;
  const names = (at: typeof first) => at!.tools.map((tool) => tool.name);

  expect(textOf(first!.messages[0]!)).toContain("the old words.");
  expect(names(first)).not.toContain("file_find");
  const made = textOf(second!.messages[0]!);
  expect(made).toContain("the new words.");
  expect(made).not.toContain("the old words.");
  expect(names(second)).toContain("file_find");
  expect(textOf(second!.messages.at(-1)!)).toContain("was made again from them as they stand now. Changed: @global/.agents/chief.md.");
  // Nothing changed since: the block stands and nothing is said of it.
  expect(textOf(third!.messages[0]!)).toBe(made);
  expect(textOf(third!.messages.at(-1)!)).not.toContain("made again from them");
});

const CHAT = "chats/wren-hale/lighthouse/";
const ALL = "Fixture rule for all: keep to the log.";
const SWIPE = "Fixture swipe: play the moment another way.";
const FILES_GUIDE = "Fixture files guide: read a file before you write it.";
const AGENTS_GUIDE = "Fixture agents guide: brief whom you start.";
const PLAN = "Fixture plan: the boat is two days late.";
const STYLE = "Fixture style: short sentences.";
const CHIEF = (extra = "") => `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [file_read, delegate, skill_load]\nreads: [ALL-AGENTS, SWIPE]\ngiven: [prompt:*, briefing]\n${extra}---\nFixture chief: you run the turn.\n`;
const KEEPER = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [file_read]\nreads: [ALL-AGENTS]\n---\nFixture keeper: keep the books.\n";
const TREE = {
  ".agents/chief.md": CHIEF(),
  ".agents/keeper.md": KEEPER,
  "ALL-AGENTS.md": `${ALL}\n`,
  "SWIPE.md": `${SWIPE}\n`,
  "config.yml": "stack:\n  added:\n    swipe: [SWIPE]\n    regenerate: [SWIPE]\n",
  ".tools/files.md": `---\ndescription: Fixture guide to the file tools.\n---\n${FILES_GUIDE}\n`,
  ".tools/agents.md": `---\ndescription: Fixture guide to the team.\n---\n${AGENTS_GUIDE}\n`,
  ".skills/fixture-tides/SKILL.md": SKILL,
};
const RELEASE = { pieces: [{ text: "<reply>Wren counts the candles.</reply>" }] };

/** The text of an opening block as `definitions.stack` lists its parts: every part in the opening that is given, but the tools' descriptions. */
const openingText = (parts: readonly StackPart[]): string => joined(parts.flatMap((part) => (part.where === "opening" && part.kind !== "description" && part.left === undefined && part.text !== undefined ? [part.text] : [])));

test("the Author's stack lists the reply contract, each family guide, each held tool's description and the skills list with their files, and SWIPE.md with the situations that add it", async () => {
  const s = (open = await stage({ files: TREE, answers: [] }));
  const parts = await s.harness.definitions.stack(request("t1").scope, "chief");
  expect(parts.map((part) => [part.where, part.kind, part.part, part.path])).toEqual([
    ["opening", "instruction", "ALL-AGENTS", "@global/ALL-AGENTS.md"],
    ["opening", "definition", "agents/chief", "@global/.agents/chief.md"],
    ["opening", "contract", "prompts/reply-contract", "@shipped/.prompts/reply-contract.md"],
    ["opening", "guide", "tools/files", "@global/.tools/files.md"],
    ["opening", "guide", "tools/agents", "@global/.tools/agents.md"],
    ["opening", "guide", "tools/skills", "@shipped/.tools/skills.md"],
    ["opening", "guide", "prompts/own-folder", "@shipped/.prompts/own-folder.md"],
    ["opening", "description", "tools/file_read", "@shipped/.tools/file_read.md"],
    ["opening", "description", "tools/delegate", "@shipped/.tools/delegate.md"],
    ["opening", "description", "tools/skill_load", "@shipped/.tools/skill_load.md"],
    ["opening", "skills", "prompts/skills", "@shipped/.prompts/skills.md"],
    ["briefing", "instruction", "SWIPE", "@global/SWIPE.md"],
  ]);
  for (const part of parts) expect(part.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(parts.find((part) => part.part === "tools/files")?.text).toBe(FILES_GUIDE);
  expect(parts.find((part) => part.kind === "skills")?.text).toContain("fixture-tides");
  expect(parts.find((part) => part.part === "tools/file_read")?.text).toStartWith("Reads a file, or some of its lines.");
  expect(parts.find((part) => part.part === "SWIPE")).toMatchObject({ text: SWIPE, situations: ["swipe", "regenerate"] });
});

test("the lead's first request and a sub-agent's first request hold exactly the parts their definitions.stack lists, in that order", async () => {
  const s = (open = await stage({
    files: TREE,
    answers: [{ pieces: [{ call: "delegate", args: { agent: "keeper", brief: "Keep the books for this turn." }, id: "d-1" }] }, { pieces: [{ text: "The books are kept." }] }, RELEASE],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const scope = request("t1").scope;
  const [lead, keeper] = s.model.requests;
  const chief = await s.harness.definitions.stack(scope, "chief");
  expect(textOf(lead!.messages[0]!)).toBe(openingText(chief));
  // Each held tool's description is what its declaration carries.
  for (const part of chief.filter((p) => p.kind === "description")) expect(lead!.tools.find((tool) => `tools/${tool.name}` === part.part)?.description).toBe(part.text!);
  const kept = await s.harness.definitions.stack(scope, "keeper");
  expect(kept.map((part) => part.kind)).toEqual(["instruction", "definition", "guide", "guide", "description"]);
  expect(textOf(keeper!.messages[0]!)).toBe(openingText(kept));
});

test("an agent its host gives a folder of its own and that holds a file tool is told the folder in its opening, in its definition's own words where it has them; one with no file tool, or no folder, is told nothing", async () => {
  const OWN_KEEPER = "---\ndescription: Fixture keeper's wording of its folder.\nformat: lines\n---\nown_folder: Fixture keeper's shelf is {{path}}.\n";
  const BARE = "---\nname: bare\ndescription: Fixture agent with no file tool.\nmodel: default\ntools: [todo]\n---\nFixture bare.\n";
  const files = { ...TREE, ".agents/bare.md": BARE, ".prompts/keeper/own-folder.md": OWN_KEEPER };
  const scope = request("t1").scope;
  const s = (open = await stage({ files, answers: [] }));
  const said = async (agent: string): Promise<string | undefined> => (await s.harness.definitions.stack(scope, agent)).find((part) => part.part === "prompts/own-folder")?.text;
  expect(await said("chief")).toBe("Your own folder is workspace/agents/chief/. What you keep there lasts from one turn and session to the next: keep in it what a later turn will want, and name each file for what it holds.");
  expect(await said("keeper")).toBe("Fixture keeper's shelf is workspace/agents/keeper/.");
  expect(await said("bare")).toBeUndefined();
  await s.close();
  open = undefined;
  // A host that gives no folder of its own: no line, whatever the agent holds.
  const none = (open = await stage({
    files,
    answers: [],
    filesPort: (inner) => ({
      ...inner,
      places: async (at, agent) => {
        const { own: _own, ...rest } = await inner.places(at, agent);
        return rest;
      },
    }),
  }));
  for (const agent of ["chief", "keeper"]) expect((await none.harness.definitions.stack(scope, agent)).some((part) => part.part === "prompts/own-folder")).toBe(false);
});

test("a definition whose reads: names SWIPE: its opening block holds no SWIPE.md, and a swipe's briefing holds it once", async () => {
  const s = (open = await stage({ files: TREE, answers: [RELEASE] }));
  expect((await s.turn(request("t1", { lead: "chief", kind: "swipe" }))).outcome.status).toBe("released");
  const sent = s.model.requests[0]!.messages.map((message) => textOf(message));
  expect(sent[0]).not.toContain(SWIPE);
  expect(sent.join("\n").split(SWIPE)).toHaveLength(2);
  expect(sent.find((text) => text.includes(SWIPE))).toStartWith("# Briefing for this turn");
});

const AFTER_SWIPE = "Fixture workflow: look again at what the swiped reply missed.";
const WORKFLOW = `---\nsituations: [swipe]\nmodes: [fixture]\n---\n${AFTER_SWIPE}\n`;

test("a workflow whose situations hold is handed to the lead's briefing whole, without its header; on another turn it is not", async () => {
  const s = (open = await stage({ files: { ...TREE, ".workflows/after-swipe.md": WORKFLOW }, answers: [RELEASE, RELEASE] }));
  expect((await s.turn(request("t1", { lead: "chief", kind: "swipe" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "chief" }))).outcome.status).toBe("released");
  const [swiped, plain] = s.model.requests.map((call) => call.messages.map((message) => textOf(message)));
  expect(swiped![0]).not.toContain(AFTER_SWIPE);
  expect(swiped!.find((text) => text.includes(AFTER_SWIPE))).toStartWith("# Briefing for this turn");
  expect(swiped!.join("\n")).not.toContain("modes:");
  expect(plain!.join("\n")).not.toContain(AFTER_SWIPE);
});

test("what an agent is handed is counted as its requests carry it: the opening part by part and whole, each declared tool and the list, a briefing's parts listed with their situations and not counted; with its session open, what the kept block and list come to", async () => {
  const s = (open = await stage({ files: { ...TREE, ".workflows/after-swipe.md": WORKFLOW }, answers: [RELEASE] }));
  const scope = request("t1").scope;
  const perToken = DEFAULT_SETTINGS.tokens.charsPerToken;
  const [handed, stack, declared] = await Promise.all([s.harness.definitions.handed(scope, "chief"), s.harness.definitions.stack(scope, "chief"), s.harness.definitions.declared(scope, "chief")]);
  const opening = openingText(stack);
  expect(handed.opening.chars).toBe(opening.length);
  expect(handed.opening.tokens).toBe(Math.ceil(opening.length / perToken));
  // A held tool's description is counted with its tool, not in the opening.
  expect(handed.opening.parts.some((part) => part.kind === "description")).toBe(false);
  expect(handed.opening.parts.find((part) => part.part === "agents/chief")).toMatchObject({ where: "opening", chars: stack.find((part) => part.part === "agents/chief")!.text!.length });
  expect(handed.opening.parts.filter((part) => part.where === "briefing").map((part) => [part.kind, part.part, part.situations])).toEqual([
    ["instruction", "SWIPE", ["swipe", "regenerate"]],
    ["workflow", "workflows/after-swipe", ["swipe"]],
  ]);
  expect(handed.tools.list.map((tool) => tool.name)).toEqual(declared.tools.map((tool) => tool.name));
  expect(handed.tools.list.find((tool) => tool.name === "file_read")).toMatchObject({ family: "files", chars: JSON.stringify(declared.tools.find((tool) => tool.name === "file_read")).length });
  expect(handed.tools).toMatchObject({ tokens: declared.tokens, most: declared.most });
  expect(handed.total).toBe(handed.opening.tokens + handed.tools.tokens);
  expect(handed.kept).toBeUndefined();

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const sent = s.model.requests[0]!;
  expect((await s.harness.definitions.handed(scope, "chief")).kept).toEqual({ opening: Math.ceil(textOf(sent.messages[0]!).length / perToken), tools: (await s.harness.definitions.declared(scope, "chief")).tokens });
});

test("a given item marked for the opening is in the Author's opening block once; later turns do not ask the host for it again", async () => {
  const drawn = "Fixture drawn layer: three rooms and a stair.";
  const s = (open = await stage({
    files: { ...TREE, ".agents/chief.md": CHIEF("opening: [map:drawn]\n") },
    events: (inner) => ({
      ...inner,
      attachments: async (scope, agent, refs, moment) => [...(await inner.attachments(scope, agent, refs, moment)), ...refs.filter((ref) => ref.ref === "map:drawn").map((ref) => ({ name: ref.ref, text: drawn }))],
    }),
    answers: [RELEASE, RELEASE],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "chief" }))).outcome.status).toBe("released");
  for (const call of s.model.requests) {
    const sent = call.messages.map((message) => textOf(message));
    expect(sent[0]!.split(drawn)).toHaveLength(2);
    expect(sent.slice(1).join("\n")).not.toContain(drawn);
  }
  const told = s.told.filter((told) => told.kind === "attachments").flatMap((told) => (told.payload as AttachmentRef[]).filter((ref) => ref.ref === "map:drawn").map((ref) => ref.from));
  expect(told).toEqual(["opening"]);
  const parts = await s.harness.definitions.stack(request("t2").scope, "chief");
  expect(parts.find((part) => part.kind === "given")).toEqual({ kind: "given", part: "map:drawn", path: "@global/.agents/chief.md", level: "global", where: "opening" });
});

test("what a definition's opening names is handed once, in its opening block, to a one-off sub-agent as to a lead and a standing session's stretch", async () => {
  const drawn = "Fixture drawn layer: three rooms and a stair.";
  const def = (name: string, header: string) => `---\nname: ${name}\ndescription: Fixture ${name}.\nmodel: default\n${header}opening: [map:drawn]\n---\nFixture ${name}: do as you are asked.\n`;
  const s = (open = await stage({
    files: { ...TREE, ".agents/chief.md": def("chief", "tools: [delegate, say]\ngiven: [prompt:*]\n"), ".agents/scout.md": def("scout", "tools: []\n"), ".agents/warden.md": def("warden", "standing: true\ntools: []\n") },
    events: (inner) => ({
      ...inner,
      attachments: async (scope, agent, refs, moment) => [...(await inner.attachments(scope, agent, refs, moment)), ...refs.filter((ref) => ref.ref === "map:drawn").map((ref) => ({ name: ref.ref, text: drawn }))],
    }),
    answers: [
      { pieces: [{ call: "delegate", args: { agent: "scout", brief: "Fixture brief: look at the stair." }, id: "d-1" }] },
      { pieces: [{ text: "Fixture scout: the stair is clear." }] },
      { pieces: [{ call: "say", args: { to: "@warden", text: "Fixture words: keep the door.", wait: true }, id: "s-1" }] },
      { pieces: [{ text: "Fixture warden: the door is kept." }] },
      RELEASE,
    ],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.model.requests).toHaveLength(5);
  for (const call of s.model.requests) {
    const sent = call.messages.map((message) => textOf(message));
    expect(sent[0]!.split(drawn)).toHaveLength(2);
    expect(sent.slice(1).join("\n")).not.toContain(drawn);
  }
  const told = s.told.filter((told) => told.kind === "attachments").flatMap((told) => (told.payload as AttachmentRef[]).filter((ref) => ref.ref === "map:drawn").map((ref) => ref.from));
  expect(told).toEqual(["opening", "opening", "opening"]);
});

test("a pinned file is told to the host with from pin, and the definition view's given holds no pin; deleted in the middle of a session, the lead's next run logs it as a file pinned for the lead and is handed nothing for it", async () => {
  const s = (open = await stage({
    files: { ...TREE, [`${CHAT}config.yml`]: "stack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: chief }\n", [`${CHAT}persistent-workspace/plan.md`]: `${PLAN}\n` },
    answers: [RELEASE, RELEASE],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.model.requests[0]!.messages.map((message) => textOf(message)).at(-1)).toContain(PLAN);
  const told = s.told.filter((told) => told.kind === "attachments").flatMap((told) => (told.payload as AttachmentRef[]).map((ref) => [ref.ref, ref.from]));
  expect(told).toEqual([["file:persistent-workspace/plan.md", "pin"]]);
  expect(s.trace.of("agent_started")[0]?.event.given).toEqual(["prompt:*", "briefing", "file:persistent-workspace/plan.md"]);
  expect((await s.harness.definitions.list(request("t1").scope)).find((view) => view.name === "chief")?.given).toEqual(["prompt:*", "briefing"]);

  await rm(join(s.dir, "files", CHAT, "persistent-workspace/plan.md"));
  expect((await s.turn(request("t2", { lead: "chief" }))).outcome.status).toBe("released");
  expect(s.model.requests[1]!.messages.map((message) => textOf(message)).join("\n")).not.toContain(PLAN);
  expect(s.logged).toContainEqual(expect.objectContaining({ message: "A file pinned for an agent cannot be handed.", fields: expect.objectContaining({ agent: "chief", file: "persistent-workspace/plan.md" }) }));
  expect(s.trace.of("agent_started")[1]?.event.given).toEqual(["prompt:*", "briefing"]);
});

test("the writer write_reply starts is handed whole a file pinned for it and a file its definition's given: names; its system text is the block definitions.stack lists for it; its agent_started record names exactly what its request holds", async () => {
  const narrator = "---\nname: narrator\ndescription: Fixture narrator.\nmodel: default\ntools: []\nreads: [ALL-AGENTS]\ngiven: [prompt:*, brief, file:persistent-workspace/style.md]\n---\nFixture narrator: write the reply from the brief.\n";
  const s = (open = await stage({
    files: {
      ...TREE,
      ".agents/chief.md": "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*, briefing]\nwriter: narrator\n---\nFixture chief: you run the turn.\n",
      ".agents/narrator.md": narrator,
      [`${CHAT}config.yml`]: "stack:\n  pins:\n    - { file: persistent-workspace/plan.md, agent: narrator }\n",
      [`${CHAT}persistent-workspace/plan.md`]: `${PLAN}\n`,
      [`${CHAT}persistent-workspace/style.md`]: `${STYLE}\n`,
    },
    answers: [{ pieces: [{ call: "write_reply", args: { brief: "Fixture brief: the boat is late." } }] }, { pieces: [{ text: "The boat has not come." }] }, { pieces: [{ call: "reply_release", args: {} }] }, { pieces: [{ text: "Released." }] }],
  }));
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const writer = s.model.requests[1]!.messages.map((message) => textOf(message));
  const parts = await s.harness.definitions.stack(request("t1").scope, "narrator");
  expect(writer).toContain(openingText(parts));
  const given = writer.find((text) => text.includes(PLAN));
  expect(given).toContain(STYLE);
  const started = s.trace.of("agent_started").find((record) => record.agent?.definition === "narrator");
  expect(started?.event.given).toEqual(["prompt:*", "file:persistent-workspace/style.md", "file:persistent-workspace/plan.md", "brief"]);
  const told = s.told.filter((told) => told.kind === "attachments").flatMap((told) => (told.payload as AttachmentRef[]).map((ref) => [ref.ref, ref.from]));
  expect(told).toEqual([
    ["file:persistent-workspace/style.md", "definition"],
    ["file:persistent-workspace/plan.md", "pin"],
  ]);
});

const NIGHT = (when: string) => `---\nwhen: ${when}\nphases:\n  trim: Trim the wick.\n  watch: Watch the harbor.\n---\nFixture night watch.\n`;

test("the workflows' index is in the opening of an agent whose fixed list holds workflow and of no other; changed during a session, the lead's opening holds still and its briefing says so with the index as it stands", async () => {
  const holder = CHIEF().replace("tools: [file_read, delegate, skill_load]", "tools: [file_read, delegate, skill_load, workflow]");
  const s = (open = await stage({ files: { ...TREE, ".agents/chief.md": holder, ".workflows/night-watch.md": NIGHT("the lamp is kept through a storm"), ".workflows/quiet.md": "---\nsituations: [swipe]\n---\nFixture quiet.\n" }, answers: [RELEASE, RELEASE] }));
  const scope = request("t1").scope;
  const [chief, keeper] = await Promise.all([s.harness.definitions.stack(scope, "chief"), s.harness.definitions.stack(scope, "keeper")]);
  const index = chief.find((part) => part.kind === "workflows");
  expect(index).toMatchObject({ part: "prompts/workflows", where: "opening" });
  expect(index?.text).toContain("night-watch: the lamp is kept through a storm");
  expect(index?.text).toContain("trim, watch");
  // A workflow with no `when:` is not listed.
  expect(index?.text).not.toContain("quiet");
  expect(keeper.some((part) => part.kind === "workflows")).toBe(false);

  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  await Bun.write(join(s.dir, "files", ".workflows/night-watch.md"), NIGHT("the lamp is kept through a calm"));
  expect((await s.turn(request("t2", { lead: "chief", parent: "t1" }))).outcome.status).toBe("released");
  const [first, second] = s.model.requests.map((call) => call.messages.map((message) => textOf(message)));
  expect(first![0]).toContain("the lamp is kept through a storm");
  expect(second![0]).toBe(first![0]!);
  const briefing = second!.find((text) => text.startsWith("# Briefing for this turn"))!;
  expect(briefing).toContain("The list of workflows in the opening block no longer stands.");
  expect(briefing).toContain("night-watch: the lamp is kept through a calm");
  expect(first!.find((text) => text.startsWith("# Briefing for this turn"))).not.toContain("list of workflows");
});

test("guidance_changed names the files that changed, and those switched off, once each in its sentence, however many; a sentence of none is not said", async () => {
  const s = (open = await stage({ answers: [] }));
  const notices = await loadGuidance(s.env.files, request("t1").scope).part("notices");
  const three = guidanceChangedLine({ changed: [".agents/a.md", ".agents/b.md", ".agents/c.md"], off: [".rules/x.md", ".rules/y.md", ".rules/z.md"] }, lines(notices));
  expect(three.split("Changed:")).toHaveLength(2);
  expect(three.split("Switched off:")).toHaveLength(2);
  expect(three).toContain("Changed: .agents/a.md, .agents/b.md, .agents/c.md.");
  expect(three).toContain("Switched off: .rules/x.md, .rules/y.md, .rules/z.md.");
  const none = guidanceChangedLine({ changed: [], off: [], skills: true }, lines(notices));
  expect(none).not.toContain("Changed:");
  expect(none).not.toContain("Switched off:");
  expect(none).toContain("The list of skills changed too.");
});
