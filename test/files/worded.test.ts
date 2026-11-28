// A definition's own wording (series 1.2's build 3, item 6): `<prompts>/<definition>/<name>.md`,
// `<tools>/<definition>/<name>.md` and `<rules>/<definition>/<name>.md`. Read as that definition
// (`Guidance.as`), its own file at any level stands over the general file at any level, and among
// each the nearer level's; its own part of lines merges line by line over the general one; its own
// rule stands in place of the rule of that name for it alone, in its stack and in a run's rules;
// `stack.off` names its own file, which then leaves the general one in force; and the tree lists the
// files under their names, `examples/` kept as it is. Every text is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { AgentRef } from "../../src/contract/index";
import { createFacts, loadGuidance } from "../../src/files/index";
import type { Bench } from "./support";
import { author, bench, scope } from "./support";
import * as helpers from "rp-harness/helpers";

let b: Bench | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

const character: AgentRef = { id: "character-1", definition: "character", parent: "lead-1" };

/** A part's text as the read gives it: a template rendered, or a part of lines' line. */
async function toolText(as: string | undefined, name: string): Promise<string | undefined> {
  if (b === undefined) throw new Error("No bench.");
  const guidance = loadGuidance(b.host.files, scope);
  const part = await (as === undefined ? guidance : guidance.as(as)).tool(name);
  return part?.format === "template" ? part.render().text.trim() : undefined;
}

describe("a definition's own wording", () => {
  test("with no file of its own, a definition reads the general file itself, so what it is given is byte for byte what every agent is", async () => {
    b = await bench({ shipped: { ".tools/task.md": "Shipped task.\n", ".prompts/tool-notices.md": "---\nformat: lines\n---\nfailed: {{tool}} failed.\n" } });
    const guidance = loadGuidance(b.host.files, scope);

    expect(await guidance.as("character").tool("task")).toBe((await guidance.tool("task"))!);
    expect(await guidance.as("character").part("tool-notices")).toBe((await guidance.part("tool-notices"))!);
    expect(await guidance.as("character").layered("tools", "task")).toEqual((await guidance.layered("tools", "task"))!);
  });

  test("its own file at any level stands over the general file at any level, for it alone", async () => {
    b = await bench({ shipped: { ".tools/task.md": "Shipped task.\n", ".tools/character/task.md": "Shipped task, in the character's words.\n" }, global: { ".tools/task.md": "His own task, for the Author.\n" } });

    expect(await toolText("character", "task")).toBe("Shipped task, in the character's words.");
    expect(await toolText("author", "task")).toBe("His own task, for the Author.");
    expect(await toolText(undefined, "task")).toBe("His own task, for the Author.");
  });

  test("among its own files, and among the general ones, the nearer level's stands", async () => {
    b = await bench({
      shipped: { ".tools/window.md": "Shipped window.\n", ".tools/character/window.md": "Shipped window, the character's.\n" },
      global: { ".tools/window.md": "His window.\n", ".tools/character/window.md": "His window, the character's.\n" },
    });

    expect(await toolText("character", "window")).toBe("His window, the character's.");
    expect(await toolText("gm", "window")).toBe("His window.");
  });

  test("its own part of lines merges line by line over the general one: each line it has stands, the rest are the general file's", async () => {
    b = await bench({
      shipped: {
        ".prompts/tool-notices.md": "---\nformat: lines\n---\nnot_held: {{tool}} is not one of your tools.\nfailed: {{tool}} failed.\n",
        ".prompts/character/tool-notices.md": "---\nformat: lines\n---\nfailed: You cannot do that: {{tool}} did not work.\nsaid: Someone outside the story says: {{words}}\n",
      },
    });
    const guidance = loadGuidance(b.host.files, scope);
    const own = await guidance.as("character").part("tool-notices");
    const general = await guidance.part("tool-notices");
    if (own?.format !== "lines" || general?.format !== "lines") throw new Error("Both are parts of lines.");

    expect(own.line("not_held", { tool: "map_edit" })).toBe("map_edit is not one of your tools.");
    expect(own.line("failed", { tool: "map_edit" })).toBe("You cannot do that: map_edit did not work.");
    expect(own.line("said", { words: "the lamp is lit" })).toBe("Someone outside the story says: the lamp is lit");
    expect(own.names).toEqual(["not_held", "failed", "said"]);
    expect(general.line("failed", { tool: "map_edit" })).toBe("map_edit failed.");
    expect(general.line("said", { words: "x" })).toBeUndefined();
  });

  test("its own template stands whole", async () => {
    b = await bench({ shipped: { ".prompts/delegate-brief.md": "You are working for the Author.\n\n{{task}}\n", ".prompts/character/delegate-brief.md": "This is a moment of your life.\n\n{{task}}\n" } });
    const own = await loadGuidance(b.host.files, scope).as("character").part("delegate-brief");

    expect(own?.format === "template" ? own.render({ task: "The tide comes in." }).text : "").toBe("This is a moment of your life.\n\nThe tide comes in.\n");
  });

  test("its own rule stands in place of the rule of that name for it alone: in its stack, and among a run's rules", async () => {
    const always = (text: string) => `---\ndescription: Consent.\nagents: all\n---\n${text}\n`;
    const pattern = (text: string) => `---\ndescription: Guessing.\nagents: all\nscope: [thinking]\ncondition: 'I (?:might|could) guess'\ninterrupt: never\n---\n${text}\n`;
    b = await bench({
      shipped: {
        ".agents/character.md": "---\nname: character\ndescription: Fixture character.\ntools: []\nreads: [rules]\n---\nYou are them.\n",
        ".agents/author.md": "---\nname: author\ndescription: Fixture author.\ntools: []\nreads: [rules]\n---\nYou run the turn.\n",
        ".rules/consent.md": always("Ask the Author before you invent."),
        ".rules/guessing.md": pattern("An agent does not guess."),
      },
      chat: { "rules/character/consent.md": always("Do not make up what you would not know; ask."), "rules/character/guessing.md": pattern("You do not know that; find out.") },
    });
    const guidance = loadGuidance(b.host.files, scope);

    const texts = async (agent: string) => (await guidance.stack(agent)).entries.flatMap((entry) => (entry.kind === "rule" && entry.text !== undefined ? [entry.text.trim()] : []));
    expect(await texts("character")).toEqual(["Do not make up what you would not know; ask."]);
    expect(await texts("author")).toEqual(["Ask the Author before you invent."]);

    const run = await guidance.ruleRun({ facts: createFacts(b.host.facts, () => ({})), patternTime: 50 });
    const written = { call: 1, piece: "thinking" as const, text: "", thinking: "I could guess the name" };
    expect(run.stream(character).check({ ...written, agent: character })).toMatchObject({ text: "You do not know that; find out.\n", firing: { rule: "guessing" } });
    expect(run.stream(author).check({ ...written, agent: author })).toMatchObject({ text: "An agent does not guess.\n", firing: { rule: "guessing" } });
  });

  test("`stack.off` names its own file, by kind, definition and name: switched off, the general file is in force for it", async () => {
    b = await bench({ shipped: { ".tools/task.md": "Shipped task.\n", ".tools/character/task.md": "The character's task.\n" }, global: { "config.yml": "stack:\n  off: [tools/character/task]\n" } });

    expect(await toolText("character", "task")).toBe("Shipped task.");
  });

  test("the tree lists its own files under `<definition>/<name>`, and `examples/` holds examples, never a definition's files", async () => {
    b = await bench({ shipped: { ".tools/character/task.md": "The character's task.\n", ".rules/examples/sample.md": "---\ndescription: Sample.\nagents: all\n---\nSample.\n", ".prompts/examples/frame.md": "Not a part.\n" } });
    const guidance = loadGuidance(b.host.files, scope);

    expect((await guidance.layered("tools", "character/task"))?.path).toBe("@shipped/.tools/character/task.md");
    expect(await guidance.as("examples").part("frame")).toBeUndefined();
    const listed = (await guidance.rules()).map((rule) => [rule.name, rule.why ?? "in force"]);
    expect(listed).toEqual([["sample", "example"]]);
  });
});

describe("the rule a host reads by (`rp-harness/helpers`)", () => {
  test("over the same files, the exported ownName, wordingOf and mergedLineSet give what Guidance.as gives: the general file, its own whole, and its own lines over the general ones", async () => {
    b = await bench({
      shipped: {
        ".prompts/answers.md": "---\nformat: lines\n---\nkept: Kept as {{what}}.\nnone: Nothing kept.\n",
        ".prompts/frame.md": "The general frame of {{who}}.\n",
        ".tools/task.md": "The general task.\n",
      },
      global: {
        ".prompts/character/answers.md": "---\nformat: lines\n---\nkept: Held in mind as {{what}}.\nforgot: Let go of {{what}}.\n",
        ".prompts/character/frame.md": "A moment of {{who}}'s life.\n",
      },
    });
    const guidance = loadGuidance(b.host.files, scope);
    const as = guidance.as("character");
    const wordings: string[] = [];
    for (const [kind, name] of [["prompts", "answers"], ["prompts", "frame"], ["tools", "task"]] as const) {
      const read = (n: string) => (kind === "prompts" ? guidance.part(n) : guidance.tool(n));
      const [general, own, worded] = await Promise.all([read(name), read(helpers.ownName("character", name)), kind === "prompts" ? as.part(name) : as.tool(name)]);
      const wording = helpers.wordingOf(general, own);
      wordings.push(wording);
      const fields = { what: "the bell", who: "Wren" };
      if (wording === "merged") {
        if (general?.format !== "lines" || own?.format !== "lines" || worded?.format !== "lines") throw new Error("A merge is of two parts of lines.");
        const merged = helpers.mergedLineSet(general, own);
        expect(worded.names).toEqual(merged.names);
        for (const line of merged.names) expect(worded.line(line, fields)).toBe((own.lines.has(line) ? own : general).line(line, fields));
        continue;
      }
      const expected = wording === "own" ? own : general;
      expect(worded?.format === "template" ? worded.render(fields).text : undefined).toBe(expected?.format === "template" ? expected.render(fields).text : undefined);
      expect(worded?.source.path).toBe(expected?.source.path);
    }
    expect(wordings).toEqual(["merged", "own", "general"]);
  });
});
