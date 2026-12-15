// What the request hook does to Pi's context of a conversation before a request goes out (4.88):
// the opening laid as the one plain system message it is, first where it stands first, and not at
// all where it holds nothing; an update of the opening laid in the notices' words in its place, where
// pi-ai would lay its own; a result Pi made up for a call with none, and one Pi Durable ended as cut
// off, laid in the runner's words, and no block of Pi Durable's diagnostics laid at all; each message
// of the request with the entry it came from. The notices are the shipped file's. Every other text
// is invented.
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createInitialSystemMessage, getSystemMessageText, type Message, type SystemMessage, type Tool } from "@earendil-works/pi-ai";
import { type ContextView, type EntryRecord, SystemEntry } from "@earendil-works/pi-durable";
import type { JsonValue } from "../../src/contract";
import { joined } from "../../src/agents/attachments";
import { baselineLaid, madeUpWorded, type OpeningKey, projectRequest, requestLaid, updatesWorded } from "../../src/durable/context";
import { Seat } from "../../src/durable/seat";
import { entriesOf } from "../../src/durable/view";
import { parsePart } from "../../src/files/parts";
import { request, type Stage, stage, textOf } from "../harness/support";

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

/** A context as Pi derives it, each row an entry and what it contributes, the messages in their order (each row's, in order, where none are given). */
function viewOf(rows: { id: number; kind: string; model?: Message[]; data?: JsonValue }[], messages?: Message[]): ContextView {
  const entries = rows.map((row) => ({ id: row.id, conversationId: 1, kind: row.kind, ...(row.model !== undefined ? { model: row.model } : {}), ...(row.data !== undefined ? { data: row.data } : {}) })) as unknown as EntryRecord[];
  const contributions = rows.map((row) => row.model ?? []);
  return { head: undefined, entries, contributions, messages: messages ?? contributions.flat() };
}

const WORDS = { unfinished: ({ tool }: { tool: string }) => `Fixture: ${tool} was stopped.`, cutShort: ({ tool }: { tool: string }) => `Fixture: ${tool} was cut short.` };
const answerOf = (...ids: string[]): Message => ({ role: "assistant", content: ids.map((id) => ({ type: "toolCall" as const, id, name: "file_read", arguments: {} })), api: "rig", provider: "rig", model: "scripted", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: 0 });
const resultOf = (id: string, text: string): Message => ({ role: "toolResult", toolCallId: id, toolName: "file_read", content: [{ type: "text", text }], isError: false, timestamp: 0 });

test("the request is Pi's context laid as the runner laid it: its opening first, Pi's own words for a call cut off and their block of diagnostics nowhere, each message with the entry it came from", () => {
  const baseline: Message = { role: "system", content: "", toolsAdded: TOOLS, timestamp: 5 };
  const harness = "<harness>\nFixture: Pi's own words for the call.\n</harness>";
  const cut: Message = { role: "toolResult", toolCallId: "c-1", toolName: "file_read", content: [{ type: "text", text: harness }], isError: true, timestamp: 0 };
  const fitted: Message = { role: "toolResult", toolCallId: "c-2", toolName: "file_read", content: [{ type: "text", text: "Fixture log." }, { type: "text", text: harness }], isError: false, timestamp: 0 };
  const carried = resultOf("c-3", "Fixture: what Pi Durable kept for the cut call.");
  const view = viewOf([
    { id: 1, kind: "rph.input", model: [user("Go.")] },
    { id: 2, kind: "pi.system", model: [baseline] },
    { id: 3, kind: "pi.assistant", model: [answerOf("c-1", "c-2")] },
    { id: 4, kind: "pi.tool-result", model: [cut], data: { diagnostics: [{ severity: "error", code: "interrupted", message: "Fixture." }] } },
    { id: 5, kind: "pi.tool-result", model: [fitted], data: { diagnostics: [{ severity: "info", code: "image", message: "Fixture." }] } },
    { id: 6, kind: "rph.carried-work", model: [answerOf("c-3"), carried], data: { cut: [1] } },
  ]);
  const { messages, sources } = requestLaid(view, { first: true, opening: "Fixture keeper: you keep the log.", keyOf, notices: NOTICES, words: WORDS });
  expect<unknown>(messages[0]).toEqual(createInitialSystemMessage("Fixture keeper: you keep the log.", TOOLS));
  expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "toolResult", "toolResult", "assistant", "toolResult"]);
  expect(messages[3]).toMatchObject({ content: [{ type: "text", text: "Fixture: file_read was stopped." }], isError: true });
  expect(messages[4]).toMatchObject({ content: [{ type: "text", text: "Fixture log." }] });
  expect(messages[6]).toMatchObject({ content: [{ type: "text", text: "Fixture: file_read was stopped." }], isError: true });
  expect(JSON.stringify(messages)).not.toContain("<harness>");
  expect(sources.map((source) => (source === undefined ? undefined : "entry" in source ? Number(source.entry) : `of ${source.of}`))).toEqual([undefined, 1, 3, 4, 5, 6, 6]);
});

test("the writer's opening, which follows its prompt, is laid where Pi's baseline stands, and an update after it in the notices' words", () => {
  const view = viewOf([
    { id: 1, kind: "rph.input", model: [preset, user("I climb the stairs.")] },
    { id: 2, kind: "pi.system", model: [system(PARTS)] },
    { id: 3, kind: "pi.system", model: [system({ contract: null })] },
  ]);
  const { messages } = requestLaid(view, { first: false, keyOf, notices: NOTICES, words: WORDS });
  expect(messages.map((message) => message.role)).toEqual(["system", "user", "system", "system"]);
  expect<unknown>(messages[2]).toEqual(createInitialSystemMessage(getSystemMessageText(system(PARTS)), undefined));
  const lines = NOTICES?.format === "lines" ? NOTICES : undefined;
  expect(messages[3]).toMatchObject({ content: lines?.line("file_off", { path: ".prompts/reply-contract.md", part: "reply-contract" }) });
});

const openedStages: Stage[] = [];
afterEach(async () => {
  for (const s of openedStages.splice(0)) await s.close();
});

const KEEPER_DEF = "---\nname: keeper\ndescription: Fixture keeper.\nmodel: default\ntools: [todo, workflow]\nreads: [WRITING]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture keeper: you keep the lighthouse's log and answer between <reply> and </reply>.\n";
const WRITING_BASE = "# Writing notes\n\nFixture writing: keep sentences crisp and plain.\n";

test("sessions.openingChangedShare: below threshold keeps the cached opening and lays file_changed via Pi's SystemEntry after the briefing; above threshold remakes the opening with guidance_changed", async () => {
  const s = await stage({
    durable: true,
    files: { ".agents/keeper.md": KEEPER_DEF, "WRITING.md": WRITING_BASE },
    answers: [
      { pieces: [{ text: "<reply>Turn one.</reply>" }] },
      { pieces: [{ text: "<reply>Turn two.</reply>" }] },
      { pieces: [{ text: "<reply>Turn three.</reply>" }] },
    ],
  });
  openedStages.push(s);

  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const open1 = textOf(s.model.requests[0]!.messages[0]!);

  // Small edit (well below default 0.25 share): cached opening K holds byte-for-byte, no guidance_changed, Pi section update lays file_changed after the briefing.
  await writeFile(join(s.dir, "files", "WRITING.md"), `${WRITING_BASE}\nFixture small edit: name the tide.\n`);
  expect((await s.turn(request("t2", { lead: "keeper", parent: "t1" }))).outcome.status).toBe("released");
  const req2 = s.model.requests[1]!;
  expect(textOf(req2.messages[0]!)).toBe(open1);
  const all2 = req2.messages.map(textOf).join("\n");
  expect(all2).toContain("@global/WRITING.md was changed since this session opened.");
  expect(all2).toContain("Fixture small edit: name the tide.");
  expect(all2).not.toContain("Changed: @global/WRITING.md");
  expect(all2).not.toContain("Updated system prompt section");
  expect(all2).not.toContain("Removed system prompt section");

  // Large edit (> 0.25 of the new opening + declared tools): opening K is remade afresh and briefing emits guidance_changed.
  const large = `${WRITING_BASE}\n${"Fixture large addition: record every lantern wick and every ship's bell in full detail. ".repeat(140)}\n`;
  await writeFile(join(s.dir, "files", "WRITING.md"), large);
  expect((await s.turn(request("t3", { lead: "keeper", parent: "t2" }))).outcome.status).toBe("released");
  const req3 = s.model.requests[2]!;
  expect(textOf(req3.messages[0]!)).toContain("Fixture large addition:");
  const all3 = req3.messages.map(textOf).join("\n");
  expect(all3).toContain("Changed: @global/WRITING.md.");
  expect(all3).not.toContain("@global/WRITING.md was changed since this session opened.");
});

test("sessions.openingChangedShare: 0 remakes on every change including off parts; none (~) keeps K even on large changes until Apply now", async () => {
  // Share = 0: even switching a part off remakes K afresh.
  const s0 = await stage({
    durable: true,
    config: "sessions:\n  openingChangedShare: 0\n",
    files: { ".agents/keeper.md": KEEPER_DEF, "WRITING.md": WRITING_BASE },
    answers: [{ pieces: [{ text: "<reply>One.</reply>" }] }, { pieces: [{ text: "<reply>Two.</reply>" }] }],
  });
  openedStages.push(s0);
  expect((await s0.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  await writeFile(join(s0.dir, "files", "config.yml"), "sessions:\n  openingChangedShare: 0\nstack:\n  off: [WRITING]\n");
  expect((await s0.turn(request("t2", { lead: "keeper", parent: "t1" }))).outcome.status).toBe("released");
  expect(textOf(s0.model.requests[1]!.messages[0]!)).not.toContain("Fixture writing:");
  expect(s0.model.requests[1]!.messages.map(textOf).join("\n")).toContain("Switched off: @global/WRITING.md.");

  // Share = none (~): even a huge change keeps K cached until Apply now.
  const sNone = await stage({
    durable: true,
    config: "sessions:\n  openingChangedShare: ~\n",
    files: { ".agents/keeper.md": KEEPER_DEF, "WRITING.md": WRITING_BASE },
    answers: [
      { pieces: [{ text: "<reply>One.</reply>" }] },
      { pieces: [{ text: "<reply>Two.</reply>" }] },
      { pieces: [{ text: "<reply>Three.</reply>" }] },
    ],
  });
  openedStages.push(sNone);
  const first = request("t1", { lead: "keeper" });
  expect((await sNone.turn(first)).outcome.status).toBe("released");
  const open1 = textOf(sNone.model.requests[0]!.messages[0]!);
  const huge = `${WRITING_BASE}\n${"Fixture huge rewrite: keep the watch logs in triplicate across every season. ".repeat(140)}\n`;
  await writeFile(join(sNone.dir, "files", "WRITING.md"), huge);
  expect((await sNone.turn(request("t2", { lead: "keeper", parent: "t1" }))).outcome.status).toBe("released");
  expect(textOf(sNone.model.requests[1]!.messages[0]!)).toBe(open1);
  expect(sNone.model.requests[1]!.messages.map(textOf).join("\n")).toContain("@global/WRITING.md was changed since this session opened.");

  // Apply now remakes K = N afresh.
  await sNone.harness.definitions.apply(first.scope);
  expect((await sNone.turn(request("t3", { lead: "keeper", parent: "t2" }))).outcome.status).toBe("released");
  expect(textOf(sNone.model.requests[2]!.messages[0]!)).toContain("Fixture huge rewrite:");
  expect(sNone.model.requests[2]!.messages.map(textOf).join("\n")).not.toContain("@global/WRITING.md was changed since this session opened.");
});

test("sessions.openingChangedShare: switched-off parts count 0 in changed (laying file_off), workflows lay workflows_changed via Pi section update, and mid-run edits lay file_changed after work so far", async () => {
  let stageRef: Stage | undefined;
  const poke = {
    tier: "read" as const,
    description: "Fixture: edits WRITING.md mid-run.",
    run: async () => {
      await writeFile(join(stageRef!.dir, "files", "WRITING.md"), `${WRITING_BASE}\nFixture mid-run note: watch the barometer.\n`);
      return { content: [{ type: "text" as const, text: "Edited." }] };
    },
  };
  const midDef = KEEPER_DEF.replace("tools: [todo, workflow]", "tools: [todo, workflow, poke_file]");
  const wf1 = "---\ndescription: Fixture workflow one.\nwhen: when checking the lamp\n---\nCheck the lamp.\n";
  const wf2 = "---\ndescription: Fixture workflow two.\nwhen: when checking the foghorn\n---\nCheck the foghorn.\n";
  const s = await stage({
    durable: true,
    tools: { poke_file: poke },
    files: { ".agents/keeper.md": midDef, "WRITING.md": `${WRITING_BASE}\n${"Fixture long guide text. ".repeat(120)}\n`, ".workflows/lamp.md": wf1 },
    answers: [
      { pieces: [{ call: "poke_file", args: {}, id: "p-1" }] },
      { pieces: [{ text: "<reply>Turn one done.</reply>" }] },
      { pieces: [{ text: "<reply>Turn two done.</reply>" }] },
    ],
  });
  stageRef = s;
  openedStages.push(s);

  // Turn 1: Call 1 edits WRITING.md mid-run; Call 2 keeps the cached opening and gets file_changed after the work so far.
  expect((await s.turn(request("t1", { lead: "keeper" }))).outcome.status).toBe("released");
  const [call1, call2] = s.model.requests;
  const open1 = textOf(call1!.messages[0]!);
  expect(textOf(call2!.messages[0]!)).toBe(open1);
  expect(call2!.messages.slice(0, call1!.messages.length)).toEqual(call1!.messages);
  const afterWork = textOf(call2!.messages.at(-1)!);
  expect(afterWork).toContain("@global/WRITING.md was changed since this session opened.");
  expect(afterWork).toContain("Fixture mid-run note: watch the barometer.");
  expect(afterWork).not.toContain("Updated system prompt section");

  // Between Turn 1 and Turn 2: switch off WRITING (counts 0 in changed!) and add a workflow -> cached opening K holds, Pi section updates emit file_off + workflows_changed after the briefing (no duplicate workflow notice in the briefing).
  await writeFile(join(s.dir, "files", "config.yml"), "stack:\n  off: [WRITING]\n");
  await writeFile(join(s.dir, "files", ".workflows", "foghorn.md"), wf2);
  expect((await s.turn(request("t2", { lead: "keeper", parent: "t1" }))).outcome.status).toBe("released");
  const req3 = s.model.requests[2]!;
  expect(textOf(req3.messages[0]!)).toBe(open1);
  const all3 = req3.messages.map(textOf).join("\n");
  expect(all3).toContain("@global/WRITING.md has been switched off since this session opened.");
  expect(all3).toContain("The list of workflows in the opening block no longer stands.");
  expect(all3).toContain("foghorn");
  expect(all3.split("The list of workflows in the opening block no longer stands.").length - 1).toBe(1);
  expect(all3).not.toContain("Switched off:");
  expect(all3).not.toContain("Removed system prompt section");

  // Confirm Pi Durable stored SystemEntry records (baseline + update) in the conversation database.
  await s.harness.close();
  const dbFile = join(s.dir, "files", "chats", "wren-hale", "lighthouse", "rph.sqlite");
  const seat = await Seat.open({ file: dbFile, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, report: () => undefined });
  try {
    const convId = await seat.find("s1", BACKGROUND_CONTEXT);
    expect(convId).toBeDefined();
    const handle = await seat.harness.conversation(convId!, BACKGROUND_CONTEXT);
    const entries = await entriesOf(handle!, BACKGROUND_CONTEXT);
    const sysEntries = entries.filter((e) => e.kind === SystemEntry.kind);
    expect(sysEntries.length).toBeGreaterThanOrEqual(2);
  } finally {
    await seat.close();
  }
});

test("a writer projection carries its moved baseline, synthetic answer and request-only suffix separately", () => {
  const synthetic: Message = { ...resultOf("c1", "Missing."), details: { reason: "missing_result" } } as Message;
  const input = user("Go.");
  const assistant = answerOf("c1");
  const baseline = system(PARTS);
  const view = viewOf([
    { id: 1, kind: "rph.input", model: [input] },
    { id: 2, kind: "pi.assistant", model: [assistant] },
    { id: 3, kind: "pi.system", model: [baseline] },
  ], [input, assistant, synthetic, baseline]);
  const projection = projectRequest(view, { first: false, words: WORDS, notices: NOTICES, keyOf }, [user("After.")], 1);
  expect(projection.sources.map((s) => s && ("entry" in s ? s.entry : -s.of))).toEqual([1, 3, 2, -2, undefined]);
  expect(projection.history).toBe(4);
  expect(projection.messages.at(-1)).toEqual(user("After."));
  expect(view.messages).toHaveLength(4);
});

test("withdrawal removes a section from this request and its notices without changing the historic view", () => {
  const view = viewOf([
    { id: 1, kind: "pi.system", model: [system(PARTS, TOOLS)] },
    { id: 2, kind: "rph.input", model: [user("Go.")] },
    { id: 3, kind: "pi.system", model: [system({ contract: "Updated." })] },
  ]);
  const options = { first: true, words: WORDS, notices: NOTICES, keyOf };
  const current = { ...options, withdrawn: new Set(["contract"]) };
  const projected = projectRequest(view, current);
  expect(projected.messages).toHaveLength(2);
  expect(projected.messages[0]).toMatchObject({ toolsAdded: TOOLS });
  expect(JSON.stringify(projected.messages)).not.toContain(PARTS.contract);
  expect(JSON.stringify(projectRequest(view, options).messages)).toContain("Updated.");
  expect(() => projectRequest(view, { ...current, opening: PARTS.contract })).toThrow("stale");
});
