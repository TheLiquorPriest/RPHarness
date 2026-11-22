// What every model call's request holds, by part (series 1.2's plan, its section 4): each call's
// start record gives its request by part, in characters and tokens, and the parts add up to the
// whole request the model layer was handed: the opening block, the tools, the frame, the chat's
// prompt by the host's own kinds, the briefing by the host's named blocks, each item given by name,
// and within the agent's own work what it said, its calls and their results, each by its tool.
// Everything here is invented.
import { afterEach, expect, test } from "bun:test";
import { contentText } from "@earendil-works/pi-ai";
import type { PromptMessage, RequestPart } from "../../src/contract";
import type { GivenMessage } from "../../src/hosts/folder";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { type RecordedRequest, request, said, type Stage, stage, WatchedSink } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const PLAN = "Fixture plan: the supply boat is two days late.";
const SCENE = "Fixture scene: the lamp room, an hour before the storm.";
const CAST = "Fixture cast: Wren Hale, keeper of the light.";
const TIDES = "Fixture tides: high water at nine.";
const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [tide_table]\ngiven: [prompt:*, briefing, file:persistent-workspace/plan.md]\n---\nFixture chief: you run the turn.\n";

/** The prompt as the chat application flagged it: its preset, a lore entry, and the history. */
const GIVEN: GivenMessage[] = [
  { role: "system", content: "Fixture preset: write in the second person, present tense.", kind: "other" },
  { role: "system", content: "Fixture lore: the lamp burns whale oil, and Wren keeps a spare wick.", kind: "lore" },
  { role: "assistant", content: "The lamp turns above you; the sea is loud tonight.", kind: "history", source: { id: "m-1", index: 0 } },
  { role: "user", content: "I ask Wren whether the supply boat came.", kind: "history", source: { id: "m-2", index: 1 } },
];
const PROMPT: PromptMessage[] = GIVEN.map(({ role, content }) => ({ role, content }));

/** A request's characters as its parts count them: each message's text, thinking and calls, a system message's sections with its text, and the tools as declared. */
function requestChars(sent: RecordedRequest): number {
  let chars = sent.tools.length > 0 ? JSON.stringify(sent.tools).length : 0;
  for (const message of sent.messages) {
    if (message.role === "assistant") {
      for (const block of message.content) chars += block.type === "text" ? block.text.length : block.type === "thinking" ? block.thinking.length : block.name.length + JSON.stringify(block.arguments).length;
    } else chars += contentText(message.content).length + (message.role === "system" ? Object.values(message.sections ?? {}).reduce((sum, text) => sum + (text?.length ?? 0), 0) : 0);
  }
  return chars;
}

function find(parts: readonly RequestPart[] | undefined, part: RequestPart["part"], name?: string): RequestPart | undefined {
  return parts?.find((each) => each.part === part && each.name === name);
}

test("each call's start gives its request by part, adding up to the whole request; the second carries the first call's result under results, by its tool", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, "chats/wren-hale/lighthouse/persistent-workspace/plan.md": `${PLAN}\n` },
    tools: { tide_table: { tier: "read", description: "Fixture: the day's tides.", run: async () => said(TIDES) } },
    answers: [{ pieces: [{ call: "tide_table", args: {} }] }, { pieces: [{ text: "<reply>No boat tonight; the tide is wrong.</reply>" }] }],
  }));
  const req = request("t1", { lead: "chief", prompt: PROMPT, briefing: [{ name: "scene", text: SCENE }, { name: "cast", text: CAST }] });
  await s.host.givePrompt(req.scope, { messages: GIVEN });
  const outcome = await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal);
  expect(outcome.status).toBe("released");

  const started = s.trace.of("call_started").map((record) => record.event);
  expect(started).toHaveLength(2);
  const ratio = DEFAULT_SETTINGS.tokens.charsPerToken;
  for (const [at, event] of started.entries()) {
    const parts = event.parts ?? [];
    // The parts add up to the whole request the model was sent, and each one's tokens are its characters at the ratio.
    expect(parts.reduce((sum, part) => sum + part.chars, 0)).toBe(requestChars(s.model.requests[at]!));
    for (const part of parts) expect(part.tokens).toBe(Math.ceil(part.chars / ratio));
    expect(find(parts, "opening")?.tokens).toBe(event.openingTokens);
    expect(find(parts, "tools")?.tokens).toBe(event.toolTokens);
    // The frame, the chat's prompt by the host's own kinds, the briefing by its named blocks, the item given by name.
    expect(find(parts, "frame")?.chars).toBeGreaterThan(0);
    expect(find(parts, "prompt", "other")?.chars).toBe(String(GIVEN[0]!.content).length);
    expect(find(parts, "prompt", "lore")?.chars).toBe(String(GIVEN[1]!.content).length);
    expect(find(parts, "prompt", "history")?.chars).toBe(String(GIVEN[2]!.content).length + String(GIVEN[3]!.content).length);
    expect(find(parts, "briefing", "scene")?.chars).toBe(SCENE.length);
    expect(find(parts, "briefing", "cast")?.chars).toBe(CAST.length);
    expect(find(parts, "briefing")?.chars).toBeGreaterThan(0);
    expect(find(parts, "given", "file:persistent-workspace/plan.md")?.chars).toBe(PLAN.length);
  }
  // The first call holds none of the agent's own work; the second, its call and that call's result, by the tool.
  expect(started[0]!.parts?.some((part) => part.part === "calls" || part.part === "results")).toBe(false);
  const second = started[1]!.parts;
  const result = s.model.requests[1]!.messages.find((message) => message.role === "toolResult");
  expect(find(second, "calls", "tide_table")?.chars).toBe("tide_table".length + JSON.stringify({}).length);
  expect(find(second, "results", "tide_table")?.chars).toBe(result === undefined ? -1 : contentText(result.content).length);
  expect(contentText(result?.content ?? [])).toContain(TIDES);
  // How long since the lead's last request ended: none on its first.
  expect(started[0]!.sinceLast).toBeUndefined();
  expect(started[1]!.sinceLast).toBe(0);
});
