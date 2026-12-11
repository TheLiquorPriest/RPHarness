// A shared front (plan 3.2 §5.4): whom a sub-agent plays is said in its brief (`delegate-brief.md`),
// so a definition's body need not name it, and two instances of one definition that play different
// characters are sent the same opening block and the same tools. A provider's cache keys on that
// front: an opening that named the character would be written once for every character.
import { afterEach, expect, test } from "bun:test";
import { definition, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate"] }, "Fixture lead: you run the turn.");
const CHARACTER_BODY = "Fixture character: speak as the one you are asked to play.";
const CAST = definition("character", { model: "character-model", tools: ["file_read"] }, CHARACTER_BODY);

test("two instances of one definition that play different characters share their opening and tools, and each brief says whom it plays", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/character.md": CAST },
    models: {
      "lead-model": [
        {
          pieces: [
            { call: "delegate", args: { agent: "character", brief: "Answer the knock.", plays: "Mara" }, id: "d-1" },
            { call: "delegate", args: { agent: "character", brief: "Answer the knock.", plays: "Wren" }, id: "d-2" },
          ],
        },
        { pieces: [{ text: "Settled." }] },
      ],
      "character-model": [{ pieces: [{ text: "Who is it?" }] }, { pieces: [{ text: "Come in." }] }],
    },
  }));

  const turn = await s.play("Someone knocks.");
  expect((await turn.done).status).toBe("done");

  const requests = s.models["character-model"]!.requests;
  expect(requests).toHaveLength(2);
  const [one, other] = requests;
  if (one === undefined || other === undefined) throw new Error("A character was never called.");

  // The front a cache keys on: the same system text, byte for byte, and the same tools as declared.
  const system = (request: typeof one) => textOf(request.messages[0] ?? { content: "" });
  expect(one.messages[0]?.role).toBe("system");
  expect(system(one)).toContain(CHARACTER_BODY);
  expect(system(other)).toBe(system(one));
  expect(JSON.stringify(other.tools)).toBe(JSON.stringify(one.tools));

  // Whom each plays is in its brief, and nowhere in its opening.
  const briefs = requests.map((request) => textOf(request.messages[1] ?? { content: "" }));
  expect(briefs.filter((brief) => brief.includes("You play Mara.\n\n## Your task\n\nAnswer the knock."))).toHaveLength(1);
  expect(briefs.filter((brief) => brief.includes("You play Wren.\n\n## Your task\n\nAnswer the knock."))).toHaveLength(1);
  expect(system(one)).not.toContain("Mara");
  expect(system(one)).not.toContain("Wren");
});

test("a brief for an agent that plays nobody carries no such line", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/character.md": CAST },
    models: {
      "lead-model": [{ pieces: [{ call: "delegate", args: { agent: "character", brief: "Answer the knock." }, id: "d-1" }] }, { pieces: [{ text: "Settled." }] }],
      "character-model": [{ pieces: [{ text: "Who is it?" }] }],
    },
  }));

  const turn = await s.play("Someone knocks.");
  expect((await turn.done).status).toBe("done");

  const [first] = s.models["character-model"]!.requests;
  const brief = textOf(first?.messages[1] ?? { content: "" });
  expect(brief.startsWith("You are working for the one that started you, on one turn of a roleplay.\n\n## Your task\n\nAnswer the knock.")).toBe(true);
  expect(brief).not.toContain("You play");
});
