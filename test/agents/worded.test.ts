// A definition's own wording reaching its agent (series 1.2's build 3, item 6): an agent whose
// definition has its own files (`.tools/gm/file_read.md`, `.tools/gm/agents.md`,
// `.prompts/gm/delegate-brief.md`) is declared its tool with that wording, its description and its
// argument's, the tool's name the same; its opening carries its own family guide and its brief its
// own frame. Another agent of the same turn is given the general files, byte for byte as a turn with
// no such files gives them. Every text is invented.
import { expect, test } from "bun:test";
import type { RecordedRequest } from "../../src/testing/rig";
import { definition, stage, textOf } from "./support";

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate"] }, "Fixture lead: you run the turn.");
const GM = definition("gm", { model: "gm-model", tools: ["file_read", "task"] }, "Fixture GM: you rule on what you are asked.");
const SCOUT = definition("scout", { model: "scout-model", tools: ["file_read", "task"] }, "Fixture scout: you look once.");

const OWN_FILE_READ = "---\narguments:\n  path: Where the page you turn to lies.\n---\nYou turn to a page you have kept, and read it again.\n";
const OWN_GUIDE = "---\ndescription: Fixture guide, in the GM's own words.\n---\nWhen many things want your attention, you give each its own part of you.\n";
const OWN_FRAME = "This is a moment of your own.\n\n{{task}}\n";

/** A declared tool's arguments, by name, each its schema as declared. */
function argumentsOf(parameters: unknown): Record<string, unknown> {
  if (typeof parameters !== "object" || parameters === null || !("properties" in parameters)) return {};
  const { properties } = parameters;
  return typeof properties === "object" && properties !== null ? { ...properties } : {};
}

/** What an argument's schema says it is. */
function described(schema: unknown): unknown {
  return typeof schema === "object" && schema !== null && "description" in schema ? schema.description : undefined;
}

/** A turn in which the lead starts the GM, then the scout, each of which answers at once; `files` lie over the shipped ones. */
async function played(files: Record<string, string>): Promise<{ gm: RecordedRequest; scout: RecordedRequest }> {
  const s = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/gm.md": GM, ".agents/scout.md": SCOUT, ...files },
    models: {
      "lead-model": [
        { pieces: [{ call: "delegate", args: { agent: "gm", brief: "Rule on the jump to the far ledge." }, id: "d-1" }] },
        { pieces: [{ call: "delegate", args: { agent: "scout", brief: "Look at the far ledge." }, id: "d-2" }] },
        { pieces: [{ text: "Settled." }] },
      ],
      "gm-model": [{ pieces: [{ text: "Too far." }] }],
      "scout-model": [{ pieces: [{ text: "Wet." }] }],
    },
  });
  try {
    expect(await (await s.play("She eyes the far ledge.")).done).toMatchObject({ status: "done" });
    return { gm: s.models["gm-model"]!.requests[0]!, scout: s.models["scout-model"]!.requests[0]! };
  } finally {
    await s.close();
  }
}

test("an agent's tool declaration, its opening and its brief carry its definition's own wording, and another agent's carry the general files, as a turn without them gives them", async () => {
  const plain = await played({});
  const worded = await played({ ".tools/gm/file_read.md": OWN_FILE_READ, ".tools/gm/agents.md": OWN_GUIDE, ".prompts/gm/delegate-brief.md": OWN_FRAME });

  // The GM's declaration of file_read: its own description and its own words for `path`, under the tool's own name; the rest of the schema as it was.
  const own = worded.gm.tools.find((tool) => tool.name === "file_read")!;
  const general = plain.gm.tools.find((tool) => tool.name === "file_read")!;
  expect(own.description).toBe("You turn to a page you have kept, and read it again.");
  expect(described(argumentsOf(own.parameters)["path"])).toBe("Where the page you turn to lies.");
  expect(Object.keys(argumentsOf(own.parameters))).toEqual(Object.keys(argumentsOf(general.parameters)));
  expect(worded.gm.tools.map((tool) => tool.name)).toEqual(plain.gm.tools.map((tool) => tool.name));
  // Its opening holds its own guide to the agents' tools, and its brief its own frame.
  const opening = textOf(worded.gm.messages[0]!);
  expect(opening).toContain("When many things want your attention, you give each its own part of you.");
  expect(opening).not.toContain("delegate takes the definition's name as `agent`");
  expect(textOf(plain.gm.messages[0]!)).toContain("delegate takes the definition's name as `agent`");
  const brief = worded.gm.messages.filter((message) => message.role === "user").map(textOf).join("\n");
  expect(brief).toContain("This is a moment of your own.\n\nRule on the jump to the far ledge.");
  expect(brief).not.toContain("You are working for the lead");

  // The scout reads the general files: its request is byte for byte the one a turn with no such files makes.
  expect(JSON.stringify(worded.scout.messages)).toBe(JSON.stringify(plain.scout.messages));
  expect(JSON.stringify(worded.scout.tools)).toBe(JSON.stringify(plain.scout.tools));
});
