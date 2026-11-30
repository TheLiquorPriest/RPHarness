// The `window` tool in whole turns (series 1.2's plan, its section 7.2), in RPH's shipped words: a
// lead lets go of a lore entry, a section of the briefing and a result in one call, and its next
// request holds their lines; it lists its window, brings a thing back whole and hands off; a
// sub-agent lets go of an item it was given; a writer lets go of its own calls' results, and of
// nothing it was started with; a lead hands a thing of its window to a sub-agent by
// its name; a host asks a turn to start with things let go; the session's compaction still
// works after a thing was let go; and the newest answer that holds a part of the reply draft whole
// goes by reply:<part>. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { PromptMessage, TurnOutcome, TurnRequest } from "../../src/contract";
import { type HostToolFixture, PROMPT, request, said, type Stage, stage, textOf, WatchedSink } from "../harness/support";
import { LEAD_FILE } from "../lead-file";
import { play, played as intended, turn } from "../sessions/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const LORE = "The drowned bell lies under the harbour; it rings in storms.";
const WORLD = "Fixture world: the storm is an hour off, and the boat is two days late.";
const TIDES = `Fixture tide table: ${"high water at six, low water at noon; ".repeat(12)}`.trim();
const NOTE = "Fixture note: the supply boat is two days late, held at the mainland by the gale.";
const NOTES = "chats/wren-hale/lighthouse/persistent-workspace/notes.md";
const chief = (tools: string, given = "prompt:*, briefing") => `---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [${tools}]\ngiven: [${given}]\n---\nFixture chief: you run the turn.\n`;
const SCOUT = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: [window]\n---\nFixture scout: you read what you are given.\n";
const TOOLS: Record<string, HostToolFixture> = { tide_table: { tier: "read", description: "Fixture: gives the tide table.", run: async () => said(TIDES) } };
/** The fixture prompt with an entry of the lore in it, after the card. */
const LORE_PROMPT: PromptMessage[] = [...PROMPT.slice(0, 2), { role: "system", content: `Fixture lore:\n${LORE}` }, ...PROMPT.slice(2)];
const BRIEFING = [{ name: "world", text: WORLD }];

/** Plays a turn whose prompt activated the bell's entry of the lore. */
async function played(s: Stage, req: TurnRequest): Promise<TurnOutcome> {
  await mkdir(join(s.dir, "host", "lore"), { recursive: true });
  await writeFile(join(s.dir, "host", "lore", "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: LORE }));
  await s.host.givePrompt(req.scope, { messages: req.prompt, activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell" }] });
  return s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal);
}

const call = (name: string, id: string, args: Record<string, unknown> = {}) => ({ pieces: [{ call: name, args: args as never, id }] });
const reply = { pieces: [{ text: "<reply>No boat tonight.</reply>" }] };

function all(request: { messages: readonly Message[] }): string {
  return request.messages.map((message) => textOf(message)).join("\n");
}

function answerTo(request: { messages: readonly Message[] }, id: string): string {
  const found = request.messages.find((message) => message.role === "toolResult" && message.toolCallId === id);
  return found === undefined ? "" : textOf(found);
}

test("a lead lets go of a lore entry, a section of the briefing and a result in one call: its next request holds their lines and not their text, the answer says what it spares and costs, and the trace holds a record of each", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("tide_table, window") },
    tools: TOOLS,
    answers: [call("tide_table", "c1"), call("window", "w1", { let_go: [{ name: "lore:bell" }, { name: "briefing:world" }, { name: "call:c1" }] }), reply],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT, briefing: BRIEFING }));

  expect(outcome.status).toBe("released");
  const [first, second, third] = s.model.requests;
  for (const text of [LORE, WORLD, TIDES]) expect(all(second!)).toContain(text);
  const sent = all(third!);
  for (const text of [LORE, WORLD, TIDES]) expect(sent).not.toContain(text);
  expect(sent).toMatch(/\[Let go: lore:bell, \d+ tokens, The drowned bell\. window \{"bring_back": \["lore:bell"\]\} brings it back whole, and lore_read \{"ids": \["bell"\]\} reads it\.\]/);
  expect(sent).toMatch(/\[Let go: briefing:world, \d+ tokens\. window \{"bring_back": \["briefing:world"\]\} brings it back whole\.\]/);
  expect(answerTo(third!, "c1")).toMatch(/^\[Let go: call:c1, \d+ tokens, the result of tide_table\. window \{"bring_back": \["call:c1"\]\} brings it back whole\.\]$/);
  // The opening block is what it was, byte for byte.
  expect(third!.messages[0]).toEqual(first!.messages[0]!);

  const answer = answerTo(third!, "w1");
  for (const name of ["lore:bell", "briefing:world", "call:c1"]) expect(answer).toMatch(new RegExp(`${name} is let go from your next call: its \\d+ tokens become a line of \\d+\\.`));
  expect(answer).toMatch(/From your next call each call is spared \d+ tokens \(\d+ at the cached weight of [\d.]+\), and that call writes \d+ tokens to the cache again, once \(\d+ at the write weight of 1\.25\)\./);

  const records = s.trace.of("window");
  expect(records.map((record) => [record.agent?.definition, record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["chief", "let_go", ["lore:bell"]],
    ["chief", "let_go", ["briefing:world"]],
    ["chief", "let_go", ["call:c1"]],
  ]);
  expect(records[0]!.event.costTokens).toBeGreaterThan(0);
  expect(records.slice(1).map((record) => record.event.costTokens)).toEqual([0, 0]);
});

test("the ledger lists what the window holds, each with its size and where it stands; bring_back makes one thing whole again", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("tide_table, window") },
    tools: TOOLS,
    answers: [call("tide_table", "c1"), call("window", "w0"), call("window", "w1", { let_go: [{ name: "lore:bell", note: "The bell rings in storms." }, { name: "briefing:world" }] }), call("window", "w2"), call("window", "w3", { bring_back: ["briefing:world"] }), reply],
  }));

  await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT, briefing: BRIEFING }));

  const requests = s.model.requests;
  const listed = answerTo(requests[2]!, "w0");
  expect(listed).toMatch(/^Your window as of your last request, \d+ tokens with your opening instructions and tools, holds \d+ things:/);
  expect(listed).toMatch(/\nlore:bell: a lore entry, The drowned bell, \d+ tokens, age 2, carried\./);
  expect(listed).toMatch(/\nbriefing:world: a section of the briefing, \d+ tokens, age 2, carried\./);
  expect(listed).toMatch(/\nbriefing:rest: a section of the briefing, \d+ tokens/);
  expect(listed).toMatch(/\nprompt:[^:]+: a slice of the prompt \(\w+\), \d+ tokens/);
  expect(listed).toMatch(/\ncall:c1: the result of tide_table, \d+ tokens, age 1, carried\./);
  const after = answerTo(requests[4]!, "w2");
  expect(after).toMatch(/\nlore:bell: a lore entry, The drowned bell, \d+ tokens, age 4, let go with your note\./);
  expect(after).toMatch(/\nbriefing:world: a section of the briefing, \d+ tokens, age 4, let go\./);
  expect(all(requests[4]!)).toContain("Your note: The bell rings in storms.");

  const back = requests[5]!;
  expect(answerTo(back, "w3")).toMatch(/^briefing:world comes back whole at your next call: its line of \d+ tokens becomes its \d+\.\nFrom your next call each call (is spared|carries) \d+ tokens/);
  expect(all(back)).toContain(WORLD);
  expect(all(back)).not.toContain(LORE);
  expect(s.trace.of("window").map((record) => record.event.action)).toEqual(["note", "let_go", "restore"]);
});

test("after a handoff the next request holds the opening block, the note and the things kept whole, and nothing else of the run", async () => {
  const note = "The boat is late; the tide table is all that matters now.";
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("tide_table, window") },
    tools: TOOLS,
    answers: [call("tide_table", "c1"), call("window", "w1", { handoff: { note, keep: ["call:c1", "nothing-of-mine"] } }), reply],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT, briefing: BRIEFING }));

  expect(outcome.status).toBe("released");
  const [first, , third] = s.model.requests;
  expect(third!.messages).toHaveLength(2);
  expect(third!.messages[0]).toEqual(first!.messages[0]!);
  expect(textOf(third!.messages[1]!)).toBe(`# Your handoff note\n\n${note}\n\n## call:c1\n\n${TIDES}`);
  expect(s.trace.of("window").map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([["handoff", ["call:c1"]]]);
  // The handoff's own call and its answer went with the rest; the answer is in the trace.
  const told = JSON.stringify(s.trace.of("tool_ended").find((record) => record.event.callId === "w1")?.event.result);
  expect(told).toContain("From your next call you go on in a fresh window: your opening instructions, your tools and your note, with call:c1 whole.");
  expect(told).toContain("nothing-of-mine is not in your window, so it is not kept.");
});

test("a sub-agent lets go of an item it was given, its note in its place", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("delegate", "prompt:*"), ".agents/scout.md": SCOUT, [NOTES]: NOTE },
    answers: [
      call("delegate", "d-1", { agent: "scout", brief: "Fixture: say when the boat comes.", attach: ["file:persistent-workspace/notes.md"] }),
      call("window", "w-1", { let_go: [{ name: "given:file:persistent-workspace/notes.md", note: "Two days late." }] }),
      { pieces: [{ text: "The boat is two days late." }] },
      reply,
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const [, scoutFirst, scoutSecond] = s.model.requests;
  expect(all(scoutFirst!)).toContain(NOTE);
  const brief = textOf(scoutSecond!.messages[1]!);
  expect(brief).not.toContain(NOTE);
  expect(brief).toContain("Fixture: say when the boat comes.");
  expect(brief).toMatch(/\[Let go: given:file:persistent-workspace\/notes\.md, \d+ tokens\. window \{"bring_back": \["given:file:persistent-workspace\/notes\.md"\]\} brings it back whole\. Your note: Two days late\.\]/);
  const records = s.trace.of("window");
  expect(records.map((record) => [record.agent?.definition, record.parent?.call, record.event.action])).toEqual([["scout", "d-1", "note"]]);
});

test("a lead hands a thing of its window to a sub-agent by its name, whole, though it let it go itself", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("tide_table, delegate, window"), ".agents/scout.md": SCOUT },
    tools: TOOLS,
    answers: [call("tide_table", "c1"), call("window", "w1", { let_go: [{ name: "call:c1" }] }), call("delegate", "d-1", { agent: "scout", brief: "Fixture: read the tides.", attach: ["call:c1"] }), { pieces: [{ text: "High water at six." }] }, reply],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT }));

  expect(outcome.status).toBe("released");
  const [, , leadThird, scout] = s.model.requests;
  expect(all(leadThird!)).not.toContain(TIDES);
  expect(textOf(scout!.messages[1]!)).toContain(TIDES);
  const told = s.told.filter((entry) => entry.kind === "attachments").map((entry) => entry.payload as { ref: string; own: boolean }[]);
  expect(told.flat().find((ref) => ref.ref === "call:c1")).toMatchObject({ own: true });
});

test("a host asks a turn to start with things let go: the lead's first request holds their lines, and a name its window does not hold is passed over", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": chief("window") }, answers: [reply] }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT, briefing: BRIEFING, letGo: ["lore:bell", "briefing:world", "lore:no-such-entry"] }));

  expect(outcome.status).toBe("released");
  const sent = all(s.model.requests[0]!);
  for (const text of [LORE, WORLD]) expect(sent).not.toContain(text);
  expect(sent).toContain("[Let go: lore:bell, ");
  expect(sent).toContain("[Let go: briefing:world, ");
  const records = s.trace.of("window");
  expect(records.map((record) => [record.event.action, record.event.items.map((item) => item.id), record.event.costTokens])).toEqual([
    ["let_go", ["lore:bell"], 0],
    ["let_go", ["briefing:world"], 0],
  ]);
});

test("an entry the prompt carries otherwise than an agent reads it is found by what the host says the prompt carries, and not found without it", async () => {
  // The entry as the lore keeps it, a macro in it; and as the chat application put it in the prompt, the macro resolved.
  const kept = "The drowned bell lies under {{user}}'s harbour; it rings in storms.";
  const carried = "The drowned bell lies under Marlow's harbour; it rings in storms.";
  const prompt: PromptMessage[] = [...PROMPT.slice(0, 2), { role: "system", content: `Fixture lore:\n${carried}` }, ...PROMPT.slice(2)];
  const play = async (id: string, said: { carried?: string }): Promise<string> => {
    const s = (open = await stage({ files: { ".agents/chief.md": chief("window") }, answers: [reply] }));
    const req = request(id, { lead: "chief", prompt, briefing: BRIEFING, letGo: ["lore:bell"] });
    await mkdir(join(s.dir, "host", "lore"), { recursive: true });
    await writeFile(join(s.dir, "host", "lore", "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: kept }));
    await s.host.givePrompt(req.scope, { messages: req.prompt, activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell", ...said }] });
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
    const sent = all(s.model.requests[0]!);
    await s.close();
    open = undefined;
    return sent;
  };

  // The host says nothing of how the prompt carries it: its text as read is not in the prompt, so the window holds no such thing.
  const unsaid = await play("t1", {});
  expect(unsaid).toContain(carried);
  expect(unsaid).not.toContain("[Let go: lore:bell, ");

  // The host says it: the entry is a thing of the window, and starts the turn as its line.
  const told = await play("t2", { carried });
  expect(told).not.toContain(carried);
  expect(told).toMatch(/\[Let go: lore:bell, \d+ tokens, The drowned bell\. /);
});

test("the session's compaction still works after a thing was let go: the earlier turns are summarized in what the session carries, and the section stays let go", async () => {
  const turned = (id: string, extra: Partial<TurnRequest> = {}) => request(id, { lead: "lead", carry: "continuing", ...extra });
  const intent = (n: number) => ({ pieces: [{ text: `<intent>Intent ${n}.</intent><reply>Reply ${n}.</reply>` }] });
  const s = (open = await stage({
    config: "compaction:\n  reserveTokens: 63999\n  keepTurns: 2\n",
    answers: [intent(1), intent(2), intent(3), { pieces: [{ text: "Fixture summary one: the tide was checked." }] }, intent(4)],
  }));
  let parent: string | undefined;
  for (const id of ["t1", "t2", "t3"]) {
    expect((await s.turn(turned(id, parent !== undefined ? { parent } : {}))).outcome.status).toBe("released");
    parent = id;
  }

  const { outcome } = await s.turn(turned("t4", { parent: "t3", briefing: BRIEFING, letGo: ["briefing:world"] }));

  expect(outcome.status).toBe("released");
  const fourth = s.model.requests[4]!;
  const sent = all(fourth);
  expect(sent).toContain("Fixture summary one: the tide was checked.");
  expect(sent).not.toContain("Intent 1.");
  expect(sent).not.toContain(WORLD);
  expect(sent).toContain("[Let go: briefing:world, ");
  expect(s.trace.of("compacted").map((record) => record.event.of)).toEqual(["turns"]);
  expect(s.trace.of("window").map((record) => record.event.items.map((item) => item.id))).toEqual([["briefing:world"]]);
});

test("a fork's own window holds its brief and its own calls only: it neither lists nor lets go of its caller's results or work, and its caller's request stays as it was", async () => {
  const given = "given:file:persistent-workspace/notes.md";
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("tide_table, task, window"), [NOTES]: NOTE },
    tools: TOOLS,
    answers: [
      call("tide_table", "c1"),
      call("task", "t1", { pieces: [{ brief: "Fixture: read the tides once more.", fork: true, attach: ["file:persistent-workspace/notes.md"] }] }),
      // The fork: it lists its window, asks to let its caller's result and work go, reads the tides itself, and lets go of its own result and of what its brief gave it.
      call("window", "f1"),
      call("window", "f2", { let_go: [{ name: "call:c1" }, { name: "work:c1..c1" }] }),
      call("tide_table", "f3"),
      call("window", "f4"),
      call("window", "f5", { let_go: [{ name: given }, { name: "call:f3" }] }),
      { pieces: [{ text: "High water at six." }] },
      reply,
    ],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT }));

  expect(outcome.status).toBe("released");
  const requests = s.model.requests;
  expect(requests).toHaveLength(9);
  // The caller's last request, the fork's six, and the caller's next.
  const [, callers, , second, third, , fifth, sixth, after] = requests;
  // Its window holds what its brief gave it and nothing of its caller's: not the result of the caller's call, nor the call that started it.
  expect(answerTo(second!, "f1")).toMatch(/^Your window as of your last request, \d+ tokens with your opening instructions and tools, holds 1 things:\ngiven:file:persistent-workspace\/notes\.md: an item given by name, \d+ tokens, age 1, carried\.$/);
  const asked = answerTo(third!, "f2");
  expect(asked).toContain("call:c1 is not in your window as of your last request");
  expect(asked).toContain("work:c1..c1 is not in your window as of your last request");
  // Its own calls are its window's: listed, and let go, as what its brief gave it is.
  const listed = answerTo(fifth!, "f4");
  expect(listed).toMatch(/\ncall:f3: the result of tide_table, \d+ tokens, age 1, carried\./);
  expect(listed).not.toContain("call:c1");
  expect(listed).not.toContain("call:t1");
  expect(answerTo(sixth!, "f5")).toMatch(/\ncall:f3 is let go from your next call: its \d+ tokens become a line of \d+\./);
  expect(answerTo(sixth!, "f3")).toMatch(/^\[Let go: call:f3, \d+ tokens, the result of tide_table\. /);
  expect(all(fifth!)).toContain(NOTE);
  expect(all(sixth!)).not.toContain(NOTE);
  expect(all(sixth!)).toContain(`[Let go: ${given}, `);
  // What it started from stands in every request of its own as its caller last sent it, byte for byte.
  for (const request of [second!, third!, fifth!, sixth!]) {
    expect(JSON.stringify(request.messages.slice(0, callers!.messages.length))).toBe(JSON.stringify(callers!.messages));
    expect(answerTo(request, "c1")).toBe(TIDES);
  }
  expect(answerTo(after!, "c1")).toBe(TIDES);
  expect(s.trace.of("window").map((record) => [record.agent?.parent, record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    [s.trace.of("agent_started").find((record) => record.event.operation === "lead")!.agent!.id, "let_go", [given]],
    [s.trace.of("agent_started").find((record) => record.event.operation === "lead")!.agent!.id, "let_go", ["call:f3"]],
  ]);
});

test("the ledger says of an entry inside a slice of the prompt that is let go that it is inside it, not carried: the request holds the slice's line alone", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("window") },
    answers: [call("window", "w1", { let_go: [{ name: "prompt:message[2]" }] }), call("window", "w2"), reply],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT }));

  expect(outcome.status).toBe("released");
  const [, second, third] = s.model.requests;
  // The slice is one line, and the entry's text went with it.
  expect(all(second!)).toContain("[Let go: prompt:message[2], ");
  expect(all(second!)).not.toContain(LORE);
  expect(all(second!)).not.toContain("[Let go: lore:bell, ");
  const listed = answerTo(third!, "w2");
  expect(listed).toMatch(/\nprompt:message\[2\]: a slice of the prompt \(other\), \d+ tokens, age 2, let go\./);
  expect(listed).toMatch(/\nlore:bell: a lore entry, The drowned bell, \d+ tokens, age 2, inside prompt:message\[2\], which is let go\./);
  expect(listed).not.toMatch(/\nlore:bell: [^\n]*carried/);
});

test("what a change spares is what the trace's record says where a thing holds another let go already: a slice let go after the entry in it spares what is left of it; brought back, the answer says the entry in it stays let go", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": chief("window") },
    answers: [call("window", "w1", { let_go: [{ name: "lore:bell" }] }), call("window", "w2", { let_go: [{ name: "prompt:message[2]" }] }), call("window", "w3", { bring_back: ["prompt:message[2]"] }), reply],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT }));

  expect(outcome.status).toBe("released");
  const requests = s.model.requests;
  const records = s.trace.of("window");
  expect(records.map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([
    ["let_go", ["lore:bell"]],
    ["let_go", ["prompt:message[2]"]],
    ["restore", ["prompt:message[2]"]],
  ]);
  const spared = records.map((record) => record.event.sparedTokens);
  // The slice, the entry's line in it: what it is said to hold and spare is what the record says.
  const slice = answerTo(requests[2]!, "w2");
  const [, held, line] = /^prompt:message\[2\] is let go from your next call: its (\d+) tokens become a line of (\d+)\./.exec(slice) ?? [];
  expect(Number(held) - Number(line)).toBe(spared[1]!);
  expect(slice).toContain(`From your next call each call is spared ${spared[1]} tokens`);
  // Brought back, the entry in it is still its line, and the answer says so.
  const back = answerTo(requests[3]!, "w3");
  expect(back).toMatch(/^prompt:message\[2\] comes back at your next call, with lore:bell inside it still let go: its line of \d+ tokens becomes its \d+\.\n/);
  expect(back).toContain(`From your next call each call carries ${-spared[2]!} tokens more`);
  expect(all(requests[3]!)).toContain("[Let go: lore:bell, ");
  expect(all(requests[3]!)).not.toContain(LORE);
  expect(all(requests[3]!)).toContain("Fixture lore:\n");
});

test("an entry of the lore the lead's window found no place for is handed to a sub-agent under prompt:kind(lore) as its line where the lead holds none of the prompt, and whole while it holds the prompt", async () => {
  // The entry as the lore keeps it, a macro in it; the prompt carries it with the macro resolved, and the host says nothing of that.
  const kept = "The drowned bell lies under {{user}}'s harbour; it rings in storms.";
  const carried = "The drowned bell lies under Marlow's harbour; it rings in storms.";
  const prompt: PromptMessage[] = [...PROMPT.slice(0, 2), { role: "system", content: `Fixture lore:\n${carried}` }, ...PROMPT.slice(2)];
  const scout = "---\nname: scout\ndescription: Fixture scout.\nmodel: default\ntools: []\ngiven: [prompt:kind(lore)]\n---\nFixture scout: you count what you are given.\n";
  const handed = async (id: string, first: ReturnType<typeof call>[]): Promise<{ lead: string; scout: string }> => {
    const s = (open = await stage({
      files: { ".agents/chief.md": chief("window, delegate", "prompt:*"), ".agents/scout.md": scout },
      answers: [...first, call("delegate", "d1", { agent: "scout", brief: "Count the bells." }), { pieces: [{ text: "One bell." }] }, reply],
    }));
    const req = request(id, { lead: "chief", prompt });
    await mkdir(join(s.dir, "host", "lore"), { recursive: true });
    await writeFile(join(s.dir, "host", "lore", "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: kept }));
    await s.host.givePrompt(req.scope, { messages: req.prompt, activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell" }] });
    expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");
    const requests = s.model.requests;
    const texts = { lead: all(requests[0]!), scout: all(requests[first.length + 1]!) };
    await s.close();
    open = undefined;
    return texts;
  };
  const line = /\[bell\] The drowned bell \(harbour-book\), \d+ tokens, let go by the lead\. lore_read \{"ids": \["bell"\]\} reads it whole\./;

  // The lead holds the prompt: the entry is somewhere in it, and is handed whole.
  const holding = await handed("t1", []);
  expect(holding.lead).toContain(carried);
  expect(holding.lead).not.toContain(kept);
  expect(holding.scout).toContain(kept);
  expect(holding.scout).not.toMatch(line);

  // The lead handed off keeping none of the prompt: wherever the entry stood, the lead holds it no more.
  const handedOff = await handed("t2", [call("window", "w1", { handoff: { note: "Fixture note: the bell is in the lore.", keep: [] } })]);
  expect(handedOff.scout).not.toContain(kept);
  expect(handedOff.scout).toMatch(line);
});

test("an entry the prompt does not carry as the host says it does is found by its text as read", async () => {
  const s = (open = await stage({ files: { ".agents/chief.md": chief("window") }, answers: [reply] }));
  const req = request("t1", { lead: "chief", prompt: LORE_PROMPT, letGo: ["lore:bell"] });
  await mkdir(join(s.dir, "host", "lore"), { recursive: true });
  await writeFile(join(s.dir, "host", "lore", "bell.json"), JSON.stringify({ id: "bell", source: "harbour-book", title: "The drowned bell", keys: ["bell"], text: LORE }));
  await s.host.givePrompt(req.scope, { messages: req.prompt, activated: [{ id: "bell", source: "harbour-book", title: "The drowned bell", carried: "Fixture: a rendering the prompt does not hold." }] });

  expect((await s.harness.answer(req, new WatchedSink(s.clock), new AbortController().signal)).status).toBe("released");

  const sent = all(s.model.requests[0]!);
  expect(sent).not.toContain(LORE);
  expect(sent).toMatch(/\[Let go: lore:bell, \d+ tokens, The drowned bell\. /);
});

test("a compaction of the session's earlier turns leaves a handoff that keeps what the session carries as it is: the next request still holds the note and the carried block, and nothing is summarized in their place", async () => {
  const note = `Fixture note: ${"the boat is two days late, and the tide turns at six; ".repeat(2200)}`.trim();
  const s = (open = await stage({
    // The lead's requests fit until its handoff note: after it, a call would not fit its model's window less the reserve.
    config: "compaction:\n  keepTurns: 2\n  reserveTokens: 34000\n",
    files: { ".agents/lead.md": LEAD_FILE.replace("tools: [", "tools: [window, ") },
    answers: [intended(1), intended(2), intended(3), call("window", "w1", { handoff: { note, keep: ["carry"] } }), intended(4)],
  }));
  await play(s, ["t1", "t2", "t3"]);

  const { outcome } = await s.turn(turn("t4", { parent: "t3" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Reply 4." });
  const [, , , first, after] = s.model.requests;
  expect(all(first!)).toContain("Intent 1.");
  // The fresh window: the note, and the block the session carries, whole, as the handoff laid them out.
  expect(after!.messages).toHaveLength(2);
  const fresh = textOf(after!.messages[1]!);
  expect(fresh).toStartWith(`# Your handoff note\n\n${note}\n\n## carry\n\n`);
  expect(fresh).toContain("Intent 1.");
  expect(s.trace.of("compacted")).toEqual([]);
});

test("with window-kept switched off, a handoff keeps what it names: the fresh window holds the note and each thing kept, whole, and the answer says what was kept", async () => {
  const note = "The boat is late; the tide table is all that matters now.";
  const s = (open = await stage({
    config: "stack:\n  off: [prompts/window-kept]\n",
    files: { ".agents/chief.md": chief("tide_table, window") },
    tools: TOOLS,
    answers: [call("tide_table", "c1"), call("window", "w1", { handoff: { note, keep: ["call:c1"] } }), call("window", "w2"), reply],
  }));

  const outcome = await played(s, request("t1", { lead: "chief", prompt: LORE_PROMPT, briefing: BRIEFING }));

  expect(outcome.status).toBe("released");
  const [first, , third, fourth] = s.model.requests;
  expect(third!.messages).toHaveLength(2);
  expect(third!.messages[0]).toEqual(first!.messages[0]!);
  expect(textOf(third!.messages[1]!)).toBe(`${note}\n\n${TIDES}`);
  // The handoff's own call and its answer went with the rest; the answer is in the trace.
  expect(JSON.stringify(s.trace.of("tool_ended").find((record) => record.event.callId === "w1")?.event.result)).toContain("From your next call you go on in a fresh window: your opening instructions, your tools and your note, with call:c1 whole.");
  expect(answerTo(fourth!, "w2")).toMatch(/\ncall:c1: the result of tide_table, \d+ tokens, age \d+, carried\./);
  expect(s.trace.of("window").map((record) => [record.event.action, record.event.items.map((item) => item.id)])).toEqual([["handoff", ["call:c1"]]]);
});

test("a writer whose definition lists window holds it: it lists the results of its own calls, lets one go, and cannot let go of the prompt or its brief, which it holds as its own work", async () => {
  const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [write_reply, reply_release]\ngiven: [prompt:*, briefing]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
  const WRITER = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: [tide_table, window]\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
  const s = (open = await stage({
    files: { ".agents/chief.md": LEAD, ".agents/scribe.md": WRITER },
    tools: TOOLS,
    answers: [
      call("write_reply", "r1", { brief: "Fixture brief: the boat is late." }),
      call("tide_table", "c1"),
      call("window", "w1"),
      call("window", "w2", { let_go: [{ name: "call:c1", note: "Fixture: high water at six." }, { name: "brief" }] }),
      { pieces: [{ text: "No boat tonight." }] },
      call("reply_release", "r2"),
      { pieces: [{ text: "Released." }] },
    ],
  }));

  const outcome = await played(s, request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  // The lead's first call, then the writer's: its first, after its tide table, after its list, and after its change, where it writes.
  const [, , , listed, written] = s.model.requests;
  // Its window lists the result of its own call, and nothing it was started with.
  expect(answerTo(listed!, "w1")).toContain("call:c1: the result of tide_table");
  expect(answerTo(listed!, "w1")).not.toContain("prompt:");
  // The result goes, the note in its place; the brief is no thing of its window.
  expect(answerTo(written!, "w2")).toContain("call:c1 is let go from your next call, your note in its place");
  expect(answerTo(written!, "w2")).toContain("brief is not in your window as of your last request");
  expect(all(written!)).not.toContain(TIDES);
  expect(all(written!)).toContain("Your note: Fixture: high water at six.");
  expect(all(written!)).toContain("Fixture brief: the boat is late.");
});

test("the newest answer that holds a part of the reply draft whole goes by reply:<part>: the list says how many changes reply_edit made to the part since, an older one is an earlier whole text, and reply:<part> is let go and brought back like any thing", async () => {
  const LEAD = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [window, write_reply, reply_edit, reply_release]\ngiven: [prompt:*]\nwriter: scribe\n---\nFixture chief: you run the turn.\n";
  const WRITER = "---\nname: scribe\ndescription: Fixture writer.\nmodel: default\ntools: []\ngiven: [prompt:*, brief]\n---\nFixture scribe: you write the reply.\n";
  const s = (open = await stage({
    files: { ".agents/chief.md": LEAD, ".agents/scribe.md": WRITER },
    answers: [
      call("write_reply", "w1", { part: "arrival", brief: "Fixture brief: Wren reaches the quay." }),
      { pieces: [{ text: "Wren reaches the quay." }] },
      call("reply_edit", "e1", { part: "arrival", old: "quay", new: "pier" }),
      call("window", "l1"),
      call("write_reply", "w2", { part: "arrival", brief: "Fixture brief: at dusk." }),
      { pieces: [{ text: "Wren reaches the pier at dusk." }] },
      call("window", "l2"),
      call("window", "g1", { let_go: [{ name: "reply:arrival" }] }),
      call("window", "b1", { bring_back: ["reply:arrival"] }),
      call("reply_release", "r1"),
      { pieces: [{ text: "Done." }] },
    ],
  }));

  const outcome = await played(s, request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const after = (id: string): string => answerTo(s.model.requests.find((req) => answerTo(req, id) !== "")!, id);
  expect(after("l1")).toContain("reply:arrival: the result of write_reply, the part arrival of the reply draft whole as it stood before reply_edit changed it (changes since: 1),");
  expect(after("l2")).toContain("call:w1: the result of write_reply, an earlier whole text of reply:arrival,");
  expect(after("l2")).toMatch(/reply:arrival: the result of write_reply, the part arrival of the reply draft whole, \d+ tokens/);
  expect(after("g1")).toContain("reply:arrival is let go from your next call");
  const letGo = s.model.requests.find((req) => answerTo(req, "g1") !== "")!;
  expect(answerTo(letGo, "w2")).toStartWith("[Let go: reply:arrival,");
  expect(after("b1")).toContain("reply:arrival comes back whole at your next call");
  expect(answerTo(s.model.requests.find((req) => answerTo(req, "b1") !== "")!, "w2")).toContain("Wren reaches the pier at dusk.");
});
