// A tool file that leaves arguments out of what its reader is handed (`leaves_out:`): the general file
// of a host's tool leaves `who` out, and one definition's own file of it, which does not, gives its
// words. An agent that reads the general file is declared the tool without `who`, shown it without
// `who` by tool_search, and a call that sends `who` anyway runs without it, its answer saying so; the
// definition with its own file is handed `who` with its own words. A required argument and a name
// the tool does not take are problems of the file, and the required one is handed all the same.
// Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import type { JsonValue } from "../../src/contract";
import { request, said, type Stage, stage, textOf, USER, CHAT } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A lead of the fixture: it holds `tools` and gives the reply. */
function lead(name: string, tools: readonly string[]): string {
  return `---\nname: ${name}\ndescription: Fixture lead ${name}.\nmodel: default\ntools: [${tools.join(", ")}]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture: you are ${name}, and you give the reply.\n`;
}

const HOST_WHO = "Host words: the one the ward is for, when you play several.";
const OWN_WHO = "Whose ward it is, among those you play.";

/** The host's tool: `mark` it must be given, `who` it may be. */
function ward(ran: JsonValue[]) {
  return {
    tier: "read" as const,
    family: "wards",
    description: "Fixture: sets a ward on a door.",
    parameters: { properties: { mark: { type: "string" }, who: { type: "string", description: HOST_WHO } }, required: ["mark"] },
    run: async (args: JsonValue) => {
      ran.push(args);
      return said("Ward set.");
    },
  };
}

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, callId: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

/** A declared tool's arguments, by name, each its schema as declared. */
function argumentsIn(parameters: unknown): Record<string, unknown> {
  if (typeof parameters !== "object" || parameters === null || !("properties" in parameters)) return {};
  const { properties } = parameters;
  return typeof properties === "object" && properties !== null ? { ...properties } : {};
}

/** The arguments a request declares a tool with, by name. */
function declaredArguments(s: Stage, at: number, tool: string): Record<string, unknown> {
  return argumentsIn(s.model.requests[at]?.tools.find((one) => one.name === tool)?.parameters);
}

const SCOPE = { user: USER, chat: CHAT, session: "s1" };

test("the general file leaves who out of the tool for its readers, in the schema, the words, tool_search and a call that sends it anyway; a definition's own file hands it with its words", async () => {
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    files: {
      ".agents/teller.md": lead("teller", ["ward", "tool_search", "tool_use"]),
      ".agents/gm.md": lead("gm", ["ward", "tool_search", "tool_use"]),
      ".agents/scout.md": lead("scout", ["tool_search", "tool_use"]),
      ".tools/ward.md": "---\nleaves_out: [who]\narguments:\n  mark: The mark to set.\n---\nSets a ward on a door.\n",
      ".tools/gm/ward.md": `---\narguments:\n  who: ${OWN_WHO}\n---\nYou set a ward for one of those you play.\n`,
    },
    tools: { ward: ward(ran) },
    answers: [
      // The teller reads the general file.
      { pieces: [{ call: "tool_search", args: { guide: "ward" }, id: "t-guide" }] },
      { pieces: [{ call: "ward", args: { mark: "ash", who: "Bram" }, id: "t-call" }] },
      { pieces: [{ text: "<reply>The ward holds.</reply>" }] },
      // The GM reads its own file.
      { pieces: [{ call: "tool_search", args: { guide: "ward" }, id: "g-guide" }] },
      { pieces: [{ call: "ward", args: { mark: "salt", who: "Bram" }, id: "g-call" }] },
      { pieces: [{ text: "<reply>Bram's ward holds.</reply>" }] },
      // The scout finds the tool by searching, and calls it through tool_use.
      { pieces: [{ call: "tool_search", args: { words: "ward door" }, id: "s-search" }] },
      { pieces: [{ call: "tool_use", args: { name: "ward", args: { mark: "iron", who: "Bram" } }, id: "s-use" }] },
      { pieces: [{ text: "<reply>Iron on the door.</reply>" }] },
    ],
  }));

  expect((await s.turn(request("t1", { lead: "teller" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t2", { lead: "gm" }))).outcome.status).toBe("released");
  expect((await s.turn(request("t3", { lead: "scout" }))).outcome.status).toBe("released");

  // The schema and its words: the teller is declared ward without who; the GM with who, in its own file's words.
  expect(Object.keys(declaredArguments(s, 0, "ward"))).toEqual(["mark"]);
  expect(JSON.stringify(s.model.requests[0]?.tools)).not.toContain(HOST_WHO);
  expect(Object.keys(declaredArguments(s, 3, "ward"))).toEqual(["mark", "who"]);
  expect(declaredArguments(s, 3, "ward")["who"]).toMatchObject({ description: OWN_WHO });

  // tool_search's view: the guide laid out from the declaration names who for the GM alone; a search's find for the scout takes no who.
  expect(answerTo(s, "t-guide")).toContain("mark");
  expect(answerTo(s, "t-guide")).not.toMatch(/\bwho\b/);
  expect(answerTo(s, "g-guide")).toContain("- who (optional), string");
  expect(answerTo(s, "s-search")).toContain("ward");
  expect(answerTo(s, "s-search")).not.toMatch(/\bwho\b/);

  // A call that sends who anyway runs without it, and its answer says so; the GM's call keeps it.
  expect(ran).toEqual([{ mark: "ash" }, { mark: "salt", who: "Bram" }, { mark: "iron" }]);
  expect(answerTo(s, "t-call")).toStartWith("Ward set.");
  expect(answerTo(s, "t-call")).toEndWith("ward ran without who: it takes no such argument from you, so what you sent there was left out.");
  expect(answerTo(s, "s-use")).toContain("ward ran without who");
  expect(answerTo(s, "g-call")).toBe("Ward set.");

  // What the host is shown of each lead's fixed list counts the tool as each is handed it.
  const [teller, gm] = await Promise.all([s.harness.definitions.declared(SCOPE, "teller"), s.harness.definitions.declared(SCOPE, "gm")]);
  expect(JSON.stringify(teller.tools)).not.toMatch(/\bwho\b/);
  expect(JSON.stringify(gm.tools)).toContain(OWN_WHO);
  expect(teller.tokens).toBeLessThan(gm.tokens);
  expect(await s.harness.problems(SCOPE)).toEqual([]);
});

test("a required argument and a name the tool does not take cannot be left out: each is a problem of the file, and the required one is handed", async () => {
  const ran: JsonValue[] = [];
  const s = (open = await stage({
    files: {
      ".agents/teller.md": lead("teller", ["ward"]),
      ".tools/ward.md": "---\nleaves_out: [mark, colour]\n---\nSets a ward on a door.\n",
    },
    tools: { ward: ward(ran) },
    answers: [],
  }));

  const problems = (await s.harness.problems(SCOPE)).filter((problem) => problem.path.endsWith(".tools/ward.md"));
  expect(problems.map((problem) => [problem.line, problem.message])).toEqual([
    [2, "`leaves_out:` names mark, which ward must be given, so an agent that reads this file is handed it all the same."],
    [2, "`leaves_out:` names colour, and ward takes no argument of that name, so it leaves nothing out there."],
  ]);
  const declared = await s.harness.definitions.declared(SCOPE, "teller");
  expect(Object.keys(argumentsIn(declared.tools.find((tool) => tool.name === "ward")?.parameters))).toEqual(["mark", "who"]);
});
