// What the request hook does to Pi's context of a conversation before a request goes out (4.88):
// the opening laid as the one plain system message it is, first where it stands first, and not at
// all where it holds nothing; an update of the opening laid in the notices' words in its place, where
// pi-ai would lay its own; and a result Pi made up for a call with none laid in the runner's words.
// The notices are the shipped file's. Every other text is invented.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInitialSystemMessage, type Message, type SystemMessage, type Tool } from "@earendil-works/pi-ai";
import { joined } from "../../src/agents/attachments";
import { baselineLaid, madeUpWorded, type OpeningKey, updatesWorded } from "../../src/durable/context";
import { parsePart } from "../../src/files/parts";

const NOTICES_TEXT = readFileSync(join(import.meta.dir, "..", "..", "guidance", ".prompts", "notices.md"), "utf8");
const NOTICES = parsePart({ status: "read", path: ".prompts/notices.md", level: "shipped", kind: "yours", text: NOTICES_TEXT, start: 1, end: 1, lines: 1, bytes: NOTICES_TEXT.length, hash: "", modified: 0 }, "notices", "prompts", []).part;

const TOOLS: Tool[] = [{ name: "file_read", description: "Fixture: reads a file.", parameters: { type: "object", properties: {} } }];
const PARTS = { "def:body": "Fixture keeper: you keep the light.", contract: "Fixture contract: reply between <reply> and </reply>.", skills: "Fixture skills: none listed." };
const KEYS: Record<string, OpeningKey> = { "def:body": { kind: "part", path: ".agents/keeper.md", part: "body", level: "chat" }, contract: { kind: "part", path: ".prompts/reply-contract.md", part: "reply-contract", level: "shipped" }, skills: { kind: "skills" } };
const keyOf = (key: string): OpeningKey | undefined => KEYS[key];

/** A system message as Pi writes it, its text in its sections. */
function system(sections: Record<string, string | null>, tools?: Tool[]): SystemMessage {
  return { role: "system", content: "", sections, ...(tools !== undefined ? { toolsAdded: tools } : {}), timestamp: 5 };
}

const user = (text: string): Message => ({ role: "user", content: text, timestamp: 0 });
const preset: Message = { role: "system", content: "Fixture preset: second person, present tense.", timestamp: 0 };

test("Pi's baseline is laid as the opening block it stands for: one system message of the parts' text as the opening joins them, and the tools, as the runner laid it before", () => {
  const [laid] = baselineLaid([system(PARTS, TOOLS), user("Go.")], true);
  expect<unknown>(laid).toEqual(createInitialSystemMessage(joined(Object.values(PARTS)), TOOLS));
});

test("after a compaction whose summary lays the prompt again first, with its own system messages, the opening is laid first all the same, and the prompt follows it as it was", () => {
  const messages: Message[] = [preset, user("I climb the stairs."), user("Fixture summary of the work."), system(PARTS, TOOLS), user("Go on.")];
  const laid = baselineLaid(messages, true);
  expect<unknown>(laid[0]).toEqual(createInitialSystemMessage(joined(Object.values(PARTS)), TOOLS));
  expect(laid.slice(1)).toEqual([preset, user("I climb the stairs."), user("Fixture summary of the work."), user("Go on.")]);
});

test("where the agent's opening comes after its prompt (the writer's), it stays where it was written", () => {
  const laid = baselineLaid([preset, system(PARTS), user("Go.")], false);
  expect(laid.map((message) => message.role)).toEqual(["system", "system", "user"]);
  expect<unknown>(laid[1]).toEqual(createInitialSystemMessage(joined(Object.values(PARTS)), undefined));
});

test("an empty baseline with no tool, as Pi writes after a compaction for an agent with no instructions, is laid as nothing", () => {
  expect(baselineLaid([user("Fixture summary."), system({}), user("Go on.")], true)).toEqual([user("Fixture summary."), user("Go on.")]);
});

test("a part of the opening changed after the cached start is laid in its place in the notices' words with its whole text, and nothing of the baseline moves", () => {
  const changed = "Fixture keeper: you keep the light, and name the hour in every entry.";
  const messages = updatesWorded([system(PARTS, TOOLS), user("Go."), system({ "def:body": changed })], keyOf, NOTICES);
  expect(messages[0]).toEqual(system(PARTS, TOOLS));
  expect(messages[2]).toEqual({ role: "system", content: `${NOTICES?.format === "lines" ? NOTICES.line("file_changed", { path: ".agents/keeper.md", part: "body" }) : ""}\n\n${changed}`, timestamp: 5 });
});

test("a part switched off is laid as its line; the skills' index changed, as its line and the index", () => {
  const [, , off, skills] = updatesWorded([system(PARTS), user("Go."), system({ contract: null }), system({ skills: "Fixture skills: the bell." })], keyOf, NOTICES);
  const lines = NOTICES?.format === "lines" ? NOTICES : undefined;
  expect(off).toMatchObject({ role: "system", content: lines?.line("file_off", { path: ".prompts/reply-contract.md", part: "reply-contract" }) });
  expect(skills).toMatchObject({ role: "system", content: `${lines?.line("skills_changed", { listed: true }) ?? ""}\n\nFixture skills: the bell.` });
});

test("Pi's pair for an order that changed is read as one update: no part it puts back is said to be switched off", () => {
  const messages = updatesWorded([system(PARTS), user("Go."), system({ "def:body": null, contract: null, skills: null }), system({ contract: PARTS.contract, "def:body": PARTS["def:body"], skills: PARTS.skills })], keyOf, NOTICES);
  const said = messages.slice(2).map((message) => (message.role === "system" && typeof message.content === "string" ? message.content : "")).join("\n");
  expect(said).not.toContain("switched off");
  expect(messages).toHaveLength(3);
});

test("an update that also changes the tools keeps its tool changes for pi-ai, and no update carries sections on to pi-ai", () => {
  const messages = updatesWorded([system(PARTS), user("Go."), { ...system({ "def:body": "Fixture keeper, changed." }), toolsAdded: TOOLS }], keyOf, NOTICES);
  expect(messages[2]).toMatchObject({ role: "system", toolsAdded: TOOLS });
  expect(messages.slice(1).some((message) => message.role === "system" && message.sections !== undefined)).toBe(false);
});

test("a result Pi made up for a call with no result is laid in the runner's words: cut short where its answer stopped at its length, stopped before it finished otherwise", () => {
  const made = (id: string): Message => ({ role: "toolResult", toolCallId: id, toolName: "file_read", content: [{ type: "text", text: "Tool result unavailable: history ends before this call completed." }], isError: true, details: { reason: "missing_result" }, timestamp: 0 });
  const answer = (id: string, stop: "length" | "toolUse"): Message => ({ role: "assistant", content: [{ type: "toolCall", id, name: "file_read", arguments: {} }], api: "rig", provider: "rig", model: "scripted", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: stop, timestamp: 0 });
  const laid = madeUpWorded([answer("c-1", "length"), made("c-1"), answer("c-2", "toolUse"), made("c-2")], { cutShort: ({ tool }) => `Fixture: ${tool} was cut short.`, unfinished: ({ tool }) => `Fixture: ${tool} was stopped.` });
  expect(laid[1]).toMatchObject({ content: [{ type: "text", text: "Fixture: file_read was cut short." }], isError: true });
  expect(laid[3]).toMatchObject({ content: [{ type: "text", text: "Fixture: file_read was stopped." }], isError: true });
  expect(madeUpWorded([answer("c-1", "length"), made("c-1")], {})[1]).toMatchObject({ content: [] });
});
