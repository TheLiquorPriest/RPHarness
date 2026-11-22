// What an agent that plays a character may hand on (§9.4, §13.4; series 1.2's plan, its section 7.3):
// an agent it starts plays the same character and holds only what that character may know, so the
// names its own call attaches are handed over only where it holds them or could read them itself. A
// stretch of the chat, a file and a slice of the prompt are withheld from the piece unless the
// caller's definition gives it the tool that reads such a thing, and its answer says so; a lore
// entry is read as the piece reads; a view of the host's is asked of the host with the character
// named. An agent that plays nobody hands on whatever it names, as before. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonObject } from "../../src/contract";
import type { Answer, Reply } from "../../src/testing/rig";
import { definition, type RecordedRequest, type Stage, stage, textOf } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LEAD = definition("lead", { model: "lead-model", tools: ["delegate"] }, "Fixture lead: you run the turn.");
const SAID = "Fixture chat: the keeper said the boat sank with all hands, which Wren was never told.";
const NOTES = "Fixture notes: the Author's plan for the storm, which no character has read.";
const BELL = "Fixture lore: the drowned bell rings in storms.";
const BRIEF = "Fixture view: the story's brief, as the host gives it.";
const NAMES = ["chat:history[-1:]", "file:persistent-workspace/plan.md", "lore:bell", "story:brief"];

function call(name: string, args: JsonObject, id: string): Reply {
  return { pieces: [{ call: name, args, id }] };
}
const says = (text: string): Reply => ({ pieces: [{ text }] });
const routed = (count: number, route: (request: RecordedRequest) => Reply): Answer[] => Array.from({ length: count }, () => route);
const answered = (request: RecordedRequest): boolean => request.messages.some((message) => message.role === "toolResult");
const brief = (request: RecordedRequest): string => textOf(request.messages[1] ?? { content: "" });
const all = (request: { messages: readonly Message[] }): string => request.messages.map((message) => textOf(message)).join("\n");

/** A turn in which the lead starts a character as Wren, and the character hands a piece of its own work the names. */
async function played(character: string): Promise<Stage> {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/character.md": character, "chats/wren-hale/lighthouse/persistent-workspace/plan.md": NOTES },
    messages: [{ role: "assistant", name: "Keeper", text: SAID }],
    lore: [{ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: BELL }],
    views: { "story:brief": BRIEF },
    models: {
      "lead-model": routed(2, (request) => (answered(request) ? says("Heard Wren.") : call("delegate", { agent: "character", brief: "Think about the storm.", plays: "Wren" }, "d-1"))),
      "character-model": routed(3, (request) => {
        if (brief(request).includes("Sort what you saw.")) return says("Sorted.");
        return answered(request) ? says("Done.") : call("task", { pieces: [{ brief: "Sort what you saw.", attach: NAMES }] }, "t-1");
      }),
    },
  }));
  expect((await (await s.play("Ask Wren about the storm.")).done).status).toBe("done");
  return s;
}

/** The piece's first request, and the answer its caller's `task` call was given. */
function pieceOf(s: Stage): { sent: string; answer: string } {
  const first = s.models["character-model"]!.requests.find((request) => brief(request).includes("Sort what you saw."))!;
  const result = s.trace.of("tool_ended").find((record) => record.event.callId === "t-1")!;
  return { sent: all(first), answer: textOf(result.event.result) };
}

test("an agent that plays a character hands a piece of its work only what it holds or could read itself: the chat and a file are withheld, a lore entry is read as the piece reads, and the host is told who hands its view on", async () => {
  const s = await played(definition("character", { model: "character-model", tools: ["task"] }, "Fixture character."));
  const { sent, answer } = pieceOf(s);

  // Neither the chat it never read nor a file it holds no tool to read reaches the piece, and the answer says why.
  expect(sent).not.toContain(SAID);
  expect(sent).not.toContain(NOTES);
  for (const name of ["chat:history[-1:]", "file:persistent-workspace/plan.md"]) expect(answer).toContain(`was not given ${name}: you play a character, and hand on only what you hold or could read yourself.`);
  // The lore is read as the piece reads it, which plays the same character.
  expect(sent).toContain(BELL);
  expect(answer).not.toContain("was not given lore:bell");
  // The host's view is the host's to give or keep: it is told which character hands it on.
  const told = s.told.flatMap((item) => (item.kind === "attachments" && item.agent.parent === "character-1" ? [item] : []));
  expect(told).toHaveLength(1);
  expect(told[0]?.moment.handedBy).toBe("Wren");
  expect(told[0]?.refs.filter((ref) => ref.from === "delegate").map((ref) => ref.ref)).toEqual(NAMES);
  // What the lead named for the character itself carries no such word: the lead plays nobody.
  const leads = s.told.flatMap((item) => (item.kind === "attachments" && item.agent.id === "character-1" ? [item] : []));
  expect(leads[0]?.moment.handedBy).toBeUndefined();
});

test("a character whose definition gives it the tools that read the chat and files hands them on", async () => {
  const s = await played(definition("character", { model: "character-model", tools: ["task", "chat_read", "file_read"] }, "Fixture character."));
  const { sent, answer } = pieceOf(s);
  expect(sent).toContain(SAID);
  expect(sent).toContain(NOTES);
  expect(answer).not.toContain("you play a character");
});

test("an agent that plays nobody hands a character whatever it names", async () => {
  const s = (open = await stage({
    files: { ".agents/lead.md": LEAD, ".agents/character.md": definition("character", { model: "character-model", tools: [] }, "Fixture character."), "chats/wren-hale/lighthouse/persistent-workspace/plan.md": NOTES },
    messages: [{ role: "assistant", name: "Keeper", text: SAID }],
    models: {
      "lead-model": routed(2, (request) => (answered(request) ? says("Heard Wren.") : call("delegate", { agent: "character", brief: "Think about the storm.", plays: "Wren", attach: ["chat:history[-1:]", "file:persistent-workspace/plan.md"] }, "d-1"))),
      "character-model": [says("The boat is gone.")],
    },
  }));
  expect((await (await s.play("Ask Wren about the storm.")).done).status).toBe("done");
  const sent = all(s.models["character-model"]!.requests[0]!);
  expect(sent).toContain(SAID);
  expect(sent).toContain(NOTES);
});
