// A reader (series 1.2's plan, its section 7.4): a reading tool asked with a question reads its
// sources whole and hands them, with the question, to an agent of the definition `tools.reader`
// names; the reader answers once, its answer comes back in place of the text, and no handle is
// left. A host's tool hands a reader its own whole answer through `ToolCtx.reader`. A reader's own
// question is answered with why not, and where no reader's definition is in force the tool says so
// and reads nothing into the asker's window. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import type { JsonObject, JsonValue } from "../../src/contract";
import { gateToolSchemas, keptName } from "../../src/harness/gate";
import type { HeldTool } from "../../src/tools/registry";
import { LEDGER, LEDGER_PATH, PLACE } from "../harness/door-support";
import { request, said, type Stage, stage, textOf } from "../harness/support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

const CHIEF = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [lore_read, chat_read, file_read, agent_message, tide_table]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
const READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [lore_read]\n---\nFixture reader: answer the question from what you are handed.\n";
const FILES = { ".agents/chief.md": CHIEF, ".agents/reader.md": READER };

const ENTRIES = [
  { id: "e-1", source: "harbour", title: "The harbour wardens", keys: ["warden"], text: "Three wardens keep the harbour.\nOsric Vane owes the reeve forty marks for the lost barge." },
  { id: "e-2", source: "harbour", title: "The reeve's ledger", keys: ["ledger"], text: "The ledger lists every debt.\nVane's debt falls due at midwinter." },
];

/** The stage's lore, as its folder host keeps it. */
async function lore(s: Stage): Promise<void> {
  const folder = join(s.dir, "host", "lore");
  await mkdir(folder, { recursive: true });
  for (const entry of ENTRIES) await Bun.write(join(folder, `${entry.id}.json`), JSON.stringify(entry));
}

/** The answer to the last tool call a request carries. */
function lastResult(messages: readonly Message[]): string {
  const result = messages.filter((message) => message.role === "toolResult").at(-1);
  return result === undefined ? "" : textOf(result);
}

/** Everything a request's messages say, as one text. */
function allOf(messages: readonly Message[]): string {
  return messages.map((message) => textOf(message)).join("\n");
}

test("lore_read asked a question starts one reader, hands it the entries whole by name, gives its answer in place of the entries, and leaves no handle", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      { pieces: [{ call: "lore_read", args: { ids: ["e-1", "e-2", "e-9"], question: "Who owes the reeve, and when is it due?" }, id: "r-1" }] },
      { pieces: [{ text: "Osric Vane owes forty marks, due at midwinter." }] },
      { pieces: [{ call: "agent_message", args: { agent: "reader-1", message: "And the barge?" }, id: "m-1" }] },
      { pieces: [{ text: "<reply>Vane pays at midwinter or loses his post.</reply>" }] },
    ],
  }));
  await lore(s);

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome).toMatchObject({ status: "released", reply: "Vane pays at midwinter or loses his post." });
  const requests = s.model.requests;
  expect(requests).toHaveLength(4);
  // The reader holds its own definition's tools, and starts from the question with both entries whole, each under its id.
  expect(requests[1]!.tools.map((tool) => tool.name)).toEqual(["lore_read"]);
  const brief = textOf(requests[1]!.messages.at(-1)!);
  expect(brief).toContain("## Your task\n\nWho owes the reeve, and when is it due?");
  expect(brief).toContain("### e-1\n\n");
  expect(brief).toContain("Osric Vane owes the reeve forty marks for the lost barge.");
  expect(brief).toContain("### e-2\n\n");
  expect(brief).toContain("Vane's debt falls due at midwinter.");
  // The asker reads the reader's answer and what could not be read, and none of the entries' text.
  const answer = lastResult(requests[2]!.messages);
  expect(answer).toStartWith("reader-1 read what you asked about and answers:\n\nOsric Vane owes forty marks, due at midwinter.");
  expect(answer).toContain("There is no lore entry e-9.");
  expect(allOf(requests[2]!.messages)).not.toContain("for the lost barge");
  expect(allOf(requests[3]!.messages)).not.toContain("for the lost barge");
  // One reader, started by the call, for a reader's work, handed the two entries by the caller.
  const started = s.trace.of("agent_started").filter((record) => record.event.operation === "reader");
  expect(started).toHaveLength(1);
  expect(started[0]).toMatchObject({ agent: { id: "reader-1", definition: "reader" }, parent: { call: "r-1" } });
  expect(started[0]!.event.sent?.map((item) => [item.name, item.from])).toEqual([
    ["e-1", "caller"],
    ["e-2", "caller"],
  ]);
  // It left no handle: a message to it finds nobody.
  expect(lastResult(requests[3]!.messages)).toBe("No agent you started this turn goes by reader-1.");
});

test("a host's tool hands its whole answer to a reader with the caller's question, and returns what the reader answers", async () => {
  const table = Array.from({ length: 40 }, (_, at) => `Day ${at + 1}: high water at ${(at * 7) % 24}h, ${at === 16 ? "a spring tide that floods the lower quay" : "an ordinary tide"}.`).join("\n");
  const s = (open = await stage({
    files: FILES,
    tools: {
      tide_table: {
        tier: "read",
        description: "Fixture: the month's tides.",
        parameters: { type: "object", properties: { question: { type: "string" } } },
        run: async (args: JsonValue, ctx) => {
          const question = typeof args === "object" && args !== null && !Array.isArray(args) ? args["question"] : undefined;
          return typeof question === "string" && ctx.reader !== undefined ? ctx.reader(question, [{ name: "tide table", text: table }]) : said(table);
        },
      },
    },
    answers: [
      { pieces: [{ call: "tide_table", args: { question: "Which day floods the lower quay?" }, id: "t-1" }] },
      { pieces: [{ text: "Day 17, the spring tide." }] },
      { pieces: [{ text: "<reply>The quay floods on the seventeenth.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const requests = s.model.requests;
  expect(requests).toHaveLength(3);
  const brief = textOf(requests[1]!.messages.at(-1)!);
  expect(brief).toContain("Which day floods the lower quay?");
  expect(brief).toContain("### tide table\n\n");
  expect(brief).toContain("Day 40: high water");
  expect(lastResult(requests[2]!.messages)).toBe("reader-1 read what you asked about and answers:\n\nDay 17, the spring tide.");
  expect(allOf(requests[2]!.messages)).not.toContain("Day 40: high water");
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(1);
});

test("a reader's own question is handed to nobody, and it is told why", async () => {
  const s = (open = await stage({
    files: FILES,
    answers: [
      { pieces: [{ call: "lore_read", args: { ids: ["e-1"], question: "What does Vane owe?" }, id: "r-1" }] },
      { pieces: [{ call: "lore_read", args: { ids: ["e-2"], question: "When is it due?" }, id: "r-2" }] },
      { pieces: [{ text: "Forty marks." }] },
      { pieces: [{ text: "<reply>Forty marks, Vane owes.</reply>" }] },
    ],
  }));
  await lore(s);

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));

  expect(outcome.status).toBe("released");
  const requests = s.model.requests;
  expect(requests).toHaveLength(4);
  // The reader's question started no second reader, and its call was answered with why.
  expect(lastResult(requests[2]!.messages)).toBe("lore_read handed your question to nobody: a question is answered by a reader, and you are given none (a reader has none of its own). Call it again without the question and read it yourself.");
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(1);
  expect(lastResult(requests[3]!.messages)).toStartWith("reader-1 read what you asked about and answers:\n\nForty marks.");
});

test("with no reader's definition in force, or none named, a question is answered with why and nothing is read into the asker's window", async () => {
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF },
    answers: [{ pieces: [{ call: "lore_read", args: { ids: ["e-1"], question: "What does Vane owe?" }, id: "r-1" }] }, { pieces: [{ text: "<reply>Nobody could say.</reply>" }] }],
  }));
  await lore(s);

  await s.turn(request("t1", { lead: "chief" }));

  const answer = lastResult(s.model.requests[1]!.messages);
  expect(answer).toBe("Your question was handed to nobody: there is no agent definition named reader to answer it. Call the tool again without the question and read it yourself.");
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(0);
  await s.close();

  const none = (open = await stage({
    files: FILES,
    config: "tools:\n  reader: ~\n",
    answers: [{ pieces: [{ call: "file_read", args: { path: "@global/.agents/chief.md", question: "What does the chief hold?" }, id: "f-1" }] }, { pieces: [{ text: "<reply>Nobody could say.</reply>" }] }],
  }));

  await none.turn(request("t1", { lead: "chief" }));

  expect(lastResult(none.model.requests[1]!.messages)).toBe("Your question was handed to nobody: no agent is set to answer questions here. Call the tool again without the question and read it yourself.");
  expect(allOf(none.model.requests[1]!.messages)).not.toContain("Fixture chief: you run the turn.\n---");
});

test("a reader is confined to its handed source paths on file_read and file_find, and sees neither into nor question on file_read", async () => {
  const CONFINED_READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [file_read, file_find]\n---\nFixture reader: answer from what you are handed.\n";
  const SECRET = "Fixture secret vault code: amber-lantern-49.";
  const FACT = "Fixture ledger shelf 7, line 23: a crate of rope and tar.";
  const s = (open = await stage({
    files: {
      ".agents/chief.md": CHIEF,
      ".agents/reader.md": CONFINED_READER,
      [`${PLACE}ledger.md`]: LEDGER,
      [`${PLACE}secret.md`]: SECRET,
      "WORLD.md": "Fixture world secret: sunken tower.\n",
    },
    answers: [
      { pieces: [{ call: "file_read", args: { path: LEDGER_PATH, question: "What is on shelf 7, line 23?" }, id: "q-1" }] },
      (req) => {
        const kept = /file_read reads a part of it at (\S+?)\.\]/.exec(allOf(req.messages))?.[1] ?? "";
        const at = LEDGER.split("\n").indexOf(FACT) + 1;
        return {
          pieces: [
            // Attempt to read a sibling file outside handed paths -> must be refused.
            { call: "file_read", args: { path: "persistent-workspace/secret.md" } as JsonObject, id: "bad-read" },
            // Attempt to list a directory outside handed paths -> must be refused.
            { call: "file_find", args: { by: "list", path: "persistent-workspace" } as JsonObject, id: "bad-list" },
            // Grep with path omitted for secret word -> must stay confined to handed paths (zero secret hits).
            { call: "file_find", args: { by: "grep", pattern: "amber-lantern-49" } as JsonObject, id: "omit-secret" },
            // Grep with path omitted for text inside the handed source -> must find it in the handed source.
            { call: "file_find", args: { by: "grep", pattern: "shelf 7, line 23" } as JsonObject, id: "omit-hit" },
            // Read the handed cache/given path directly -> allowed.
            { call: "file_read", args: { path: kept, start: at, end: at } as JsonObject, id: "ok-read" },
          ],
        };
      },
      { pieces: [{ text: "A crate of rope and tar." }] },
      { pieces: [{ text: "<reply>Shelf 7 holds rope and tar.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Shelf 7 holds rope and tar." });

  const readerReq = s.model.requests[1]!;
  // Reader has no `window`, so `into` is omitted from both file tools, and `question` is omitted from `file_read`.
  const readerFileRead = readerReq.tools.find((t) => t.name === "file_read")!;
  const readerFileFind = readerReq.tools.find((t) => t.name === "file_find")!;
  const readProps = Object.keys((readerFileRead.parameters as { properties: Record<string, unknown> }).properties);
  const findProps = Object.keys((readerFileFind.parameters as { properties: Record<string, unknown> }).properties);
  expect(readProps).not.toContain("into");
  expect(readProps).not.toContain("question");
  expect(findProps).not.toContain("into");

  const readerAfter = s.model.requests[2]!;
  const answerOf = (id: string): string => {
    const found = readerAfter.messages.find((m) => m.role === "toolResult" && m.toolCallId === id);
    return found === undefined ? "" : textOf(found);
  };
  const keptPath = /file_read reads a part of it at (\S+?)\.\]/.exec(allOf(readerReq.messages))?.[1] ?? "";
  expect(keptPath).toContain("cache/given/");
  // Out-of-scope file_read and file_find refused, naming the handed path(s), never leaking secret text.
  expect(answerOf("bad-read")).toContain("outside the files you can see");
  expect(answerOf("bad-read")).toContain(keptPath);
  expect(answerOf("bad-read")).not.toContain("amber-lantern-49");
  expect(answerOf("bad-list")).toContain("outside the files you can see");
  expect(answerOf("bad-list")).toContain(keptPath);
  // Path-omitted grep never walks chat root and never sees secret.md, yet finds matches inside the handed source.
  expect(answerOf("omit-secret")).toBe("Nothing found.");
  expect(answerOf("omit-hit")).toContain("shelf 7, line 23");
  expect(answerOf("omit-hit")).not.toContain("secret.md");
  // Handed source read succeeds.
  expect(answerOf("ok-read")).toContain(FACT);
});

test("a >400-char raw-JSON reader source name hashes cleanly under 100 bytes without ENAMETOOLONG and doors properly", async () => {
  const CONFINED_READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [file_read, file_find]\n---\nFixture reader: answer from what you are handed.\n";
  const longQuery = `tide_table ${JSON.stringify({ harbour: "Gannet Rock", filter: "x".repeat(420), include: ["soundings", "beacons", "shoals"] })}`;
  expect(longQuery.length).toBeGreaterThan(450);
  const FACT = "Fixture ledger shelf 7, line 23: a crate of rope and tar.";
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/reader.md": CONFINED_READER },
    tools: {
      tide_table: {
        tier: "read",
        description: "Fixture: large tide table.",
        parameters: { type: "object", properties: { question: { type: "string" } } },
        run: async (args: JsonValue, ctx) => {
          const q = typeof args === "object" && args !== null && !Array.isArray(args) ? args["question"] : undefined;
          return typeof q === "string" && ctx.reader !== undefined ? ctx.reader(q, [{ name: longQuery, text: LEDGER }]) : said(LEDGER);
        },
      },
    },
    answers: [
      { pieces: [{ call: "tide_table", args: { question: "What is on shelf 7, line 23?" }, id: "t-long" }] },
      (req) => {
        const kept = /file_read reads a part of it at (\S+?)\.\]/.exec(allOf(req.messages))?.[1] ?? "";
        const at = LEDGER.split("\n").indexOf(FACT) + 1;
        return { pieces: [{ call: "file_read", args: { path: kept, start: at, end: at }, id: "p-long" }] };
      },
      { pieces: [{ text: "A crate of rope and tar." }] },
      { pieces: [{ text: "<reply>Rope and tar on shelf 7.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Rope and tar on shelf 7." });

  const readerReq = s.model.requests[1]!;
  // Doored properly (never dumped whole into reader prompt due to ENAMETOOLONG).
  expect(allOf(readerReq.messages)).not.toContain(FACT);
  const kept = /file_read reads a part of it at (\S+?)\.\]/.exec(allOf(readerReq.messages))?.[1] ?? "";
  expect(kept).toContain("cache/given/");
  expect(basename(kept).length).toBeLessThan(100);
  expect(basename(kept)).toMatch(/-[0-9a-f]{12}\.md$/);
  // Deterministic & collision-free helper check.
  const a = keptName("cache/given/", longQuery);
  const b = keptName("cache/given/", `${longQuery} `);
  expect(a).toBe(keptName("cache/given/", longQuery));
  expect(a).not.toBe(b);
  expect(basename(a).length).toBeLessThan(100);
});

test("a confined reader can read its own spilled file_find output in queries/ while still refusing other files and path traversals", async () => {
  const CONFINED_READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [file_read, file_find]\n---\nFixture reader: answer from what you are handed.\n";
  // Many matching lines so file_find's own answer crosses the door and spills to queries/reader-<id>...file_find.md.
  const BIG_LOG = Array.from({ length: 120 }, (_, i) => `marker-line-${i + 1}: Fixture harbor bearing entry number ${i + 1} with sounding notes along the breakwater.`).join("\n");
  const s = (open = await stage({
    files: {
      ".agents/chief.md": CHIEF,
      ".agents/reader.md": CONFINED_READER,
      [`${PLACE}big.md`]: BIG_LOG,
      [`${PLACE}secret.md`]: "Fixture secret code: crimson-compass-88.",
    },
    config: "results:\n  doorTokens: 300\n",
    answers: [
      { pieces: [{ call: "file_read", args: { path: "persistent-workspace/big.md", question: "What is on marker-line-95?" }, id: "q-big" }] },
      () => ({
        pieces: [{ call: "file_find", args: { by: "grep", pattern: "marker-line-" } as JsonObject, id: "r-find" }],
      }),
      (req) => {
        const findOut = req.messages.find((m) => m.role === "toolResult" && m.toolCallId === "r-find");
        const findText = findOut === undefined ? "" : textOf(findOut);
        const spilled = /(\S*queries\/\S+\.md)/.exec(findText)?.[1] ?? "";
        return {
          pieces: [
            // Reading its own spilled queries/ file succeeds.
            { call: "file_read", args: { path: spilled, start: 95, end: 95 } as JsonObject, id: "r-read-spill" },
            // Path traversal and sibling secret remain refused.
            { call: "file_read", args: { path: `${spilled}/../../../../../persistent-workspace/secret.md` } as JsonObject, id: "r-traversal" },
            { call: "file_read", args: { path: "sessions/s1/turns/t1/queries/lead-chief.other.file_find.md" } as JsonObject, id: "r-other-query" },
          ],
        };
      },
      { pieces: [{ text: "Line 95 is marker-line-95." }] },
      { pieces: [{ text: "<reply>Marker line 95 recorded.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Marker line 95 recorded." });

  const readerAfter = s.model.requests[3]!;
  const answerOf = (id: string): string => {
    const found = readerAfter.messages.find((m) => m.role === "toolResult" && m.toolCallId === id);
    return found === undefined ? "" : textOf(found);
  };
  const findResult = s.model.requests[2]!.messages.find((m) => m.role === "toolResult" && m.toolCallId === "r-find");
  const findSpilled = /(\S*queries\/\S+\.md)/.exec(findResult === undefined ? "" : textOf(findResult))?.[1] ?? "";
  expect(findSpilled).toContain("queries/reader-");
  expect(answerOf("r-read-spill")).toContain("marker-line-95:");
  expect(answerOf("r-traversal")).toContain("outside the files you can see");
  expect(answerOf("r-other-query")).toContain("outside the files you can see");
});

test("gateToolSchemas strips question from every tool's properties and required when isReader is true", () => {
  const sample = (name: string, required: string[]): HeldTool => ({
    name,
    family: "fixture",
    tier: "read",
    from: "rph",
    reading: true,
    added: ["into"],
    description: "Fixture tool.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, question: { type: "string" }, into: { type: "object" } },
      required,
    },
    run: async () => ({ content: [] }),
  });
  const gated = gateToolSchemas([sample("file_read", ["path"]), sample("chat_read", ["question"]), sample("custom_read", ["path", "question", "into"])], { reachesWindow: false, isReader: true });
  for (const tool of gated) {
    const props = Object.keys((tool.parameters["properties"] ?? {}) as Record<string, unknown>);
    const req = (tool.parameters["required"] ?? []) as string[];
    expect(props).not.toContain("question");
    expect(props).not.toContain("into");
    expect(req).not.toContain("question");
    expect(req).not.toContain("into");
  }
  expect(gated[1]!.parameters["required"]).toBeUndefined();
  expect(gated[2]!.parameters["required"]).toEqual(["path"]);
});

test("chat_read with question reads up to 50 messages in one reader call while non-question chat_read keeps perCall cap", async () => {
  const CONFINED_READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [file_read, file_find]\n---\nFixture reader: answer from what you are handed.\n";
  const CHAT_25 = Array.from({ length: 25 }, (_, i) => ({ id: `m-${i}`, role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant", name: i % 2 === 0 ? "Traveler" : "Wren", text: `Fixture chat line number ${i}: tide mark ${i}.` }));
  const s = (open = await stage({
    chat: CHAT_25,
    files: { ".agents/chief.md": CHIEF, ".agents/reader.md": CONFINED_READER },
    config: "tools:\n  perCall: 10\n",
    answers: [
      {
        pieces: [
          { call: "chat_read", args: { from: 0, to: 21 }, id: "plain-read" },
          { call: "chat_read", args: { from: 0, to: 21, question: "What is tide mark 21?" }, id: "q-read" },
        ],
      },
      { pieces: [{ text: "Tide mark 21 is present." }] },
      { pieces: [{ text: "<reply>Tide mark 21 confirmed.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Tide mark 21 confirmed." });

  // Reader received all 22 messages (#0 to #21) in one call, not truncated at 10.
  const readerReq = s.model.requests[1]!;
  expect(allOf(readerReq.messages)).toContain("tide mark 21");
  // Final chief request sees plain chat_read capped at 10 (#0 to #9) while reader-backed chat_read covers #0 to #21.
  const chiefAfter = s.model.requests[2]!;
  const plainRes = chiefAfter.messages.find((m) => m.role === "toolResult" && m.toolCallId === "plain-read");
  const qRes = chiefAfter.messages.find((m) => m.role === "toolResult" && m.toolCallId === "q-read");
  expect(plainRes === undefined ? "" : textOf(plainRes)).toContain("Messages #0 to #9 of 25. One read gives at most 10.");
  expect(qRes === undefined ? "" : textOf(qRes)).toContain("Messages #0 to #21 of 25.");
  expect(qRes === undefined ? "" : textOf(qRes)).not.toContain("at most 10");
});

test("tools.readerMinTokens short-circuits small sources inline with zero reader calls and preserves missing lines", async () => {
  const s = (open = await stage({
    files: FILES,
    config: "tools:\n  readerMinTokens: 500\n",
    answers: [
      { pieces: [{ call: "lore_read", args: { ids: ["e-1", "e-2", "e-9"], question: "Who owes the reeve?" }, id: "r-small" }] },
      { pieces: [{ text: "<reply>Vane owes forty marks at midwinter.</reply>" }] },
    ],
  }));
  await lore(s);

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Vane owes forty marks at midwinter." });
  // Zero reader calls spawned: only 2 model requests total (lead Call 1 + lead Call 2).
  expect(s.model.requests).toHaveLength(2);
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(0);
  const res = lastResult(s.model.requests[1]!.messages);
  expect(res).toContain("### e-1\n\n");
  expect(res).toContain("Osric Vane owes the reeve forty marks for the lost barge.");
  expect(res).toContain("### e-2\n\n");
  expect(res).toContain("Vane's debt falls due at midwinter.");
  expect(res).toContain("There is no lore entry e-9.");
});

test("tools.readerInTasks: false strips question in unkept task pieces and returns sources inline, while lead and delegate still use reader", async () => {
  const CHIEF_WITH_TEAM = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [task, delegate, lore_read]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
  const HELPER = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [lore_read]\n---\nFixture helper: read what is asked.\n";
  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF_WITH_TEAM, ".agents/helper.md": HELPER, ".agents/reader.md": READER },
    config: "tools:\n  readerInTasks: false\n",
    answers: [
      // Lead Call 1: runs an unkept task piece and a delegate.
      { pieces: [{ call: "task", args: { agent: "helper", pieces: [{ brief: "Check e-1." }] }, id: "t-1" }] },
      // Helper (unkept task piece) Call 1: passes `question` anyway despite schema stripping.
      { pieces: [{ call: "lore_read", args: { ids: ["e-1"], question: "What does Vane owe?" }, id: "h-q" }] },
      // Helper Call 2: finishes after getting raw source directly (no reader spawned).
      { pieces: [{ text: "Helper saw forty marks directly." }] },
      // Lead Call 2: delegates to helper, which IS allowed to use reader.
      { pieces: [{ call: "delegate", args: { agent: "helper", brief: "Check e-2 via reader." }, id: "d-1" }] },
      // Delegate helper Call 1: uses `question`.
      { pieces: [{ call: "lore_read", args: { ids: ["e-2"], question: "When is it due?" }, id: "d-q" }] },
      // Reader Call 1: answers delegate's question.
      { pieces: [{ text: "Midwinter." }] },
      // Delegate helper Call 2: finishes.
      { pieces: [{ text: "Delegate heard midwinter." }] },
      // Lead Call 3: replies.
      { pieces: [{ text: "<reply>Forty marks at midwinter.</reply>" }] },
    ],
  }));
  await lore(s);

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Forty marks at midwinter." });

  // Unkept task piece had `question` stripped from `lore_read` schema.
  const taskHelperReq = s.model.requests[1]!;
  const taskLoreProps = Object.keys((taskHelperReq.tools.find((t) => t.name === "lore_read")!.parameters as { properties: Record<string, unknown> }).properties);
  expect(taskLoreProps).not.toContain("question");
  // When it passed `question` anyway, it received the raw source text inline with zero reader spawned.
  expect(lastResult(s.model.requests[2]!.messages)).toContain("Osric Vane owes the reeve forty marks for the lost barge.");
  expect(lastResult(s.model.requests[2]!.messages)).not.toContain("read what you asked about");

  // Delegate kept `question` in its schema and spawned exactly 1 reader.
  const delegateReq = s.model.requests[4]!;
  const delegateLoreProps = Object.keys((delegateReq.tools.find((t) => t.name === "lore_read")!.parameters as { properties: Record<string, unknown> }).properties);
  expect(delegateLoreProps).toContain("question");
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(1);
});

test("tools.readerInlineTokens runs single-shot tool-less inline readers up to the threshold and doors + enforces tools.readerMaxCalls above it", async () => {
  const CONFINED_READER = "---\nname: reader\ndescription: Fixture reader.\nmodel: default\ntools: [file_read, file_find]\n---\nFixture reader: answer from what you are handed.\n";
  const FACT = "Fixture ledger shelf 7, line 23: a crate of rope and tar.";
  // Case A: ~7k-token LEDGER <= readerInlineTokens: 32000 (above results.doorTokens: 6000) -> laid whole inline, tools: [], calls: 1.
  const inlineStage = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/reader.md": CONFINED_READER, [`${PLACE}ledger.md`]: LEDGER },
    config: "tools:\n  readerInlineTokens: 32000\n  readerMaxCalls: 6\n",
    answers: [
      { pieces: [{ call: "file_read", args: { path: LEDGER_PATH, question: "What is on shelf 7, line 23?" }, id: "q-inline" }] },
      { pieces: [{ text: "A crate of rope and tar." }] },
      { pieces: [{ text: "<reply>Rope and tar on shelf 7.</reply>" }] },
    ],
  }));
  const inlineOut = await inlineStage.turn(request("t1", { lead: "chief" }));
  expect(inlineOut.outcome).toMatchObject({ status: "released", reply: "Rope and tar on shelf 7." });
  const inlineReaderReq = inlineStage.model.requests[1]!;
  expect(inlineReaderReq.tools).toEqual([]);
  expect(allOf(inlineReaderReq.messages)).toContain(FACT);
  expect(allOf(inlineReaderReq.messages)).not.toContain("cache/given/");
  await inlineStage.close();
  open = undefined;

  // Case B: LEDGER (~7k tokens) > readerInlineTokens: 1000 -> doored to cache/given/, keeps tools, capped at readerMaxCalls: 2 cleanly.
  const cappedStage = (open = await stage({
    files: { ".agents/chief.md": CHIEF, ".agents/reader.md": CONFINED_READER, [`${PLACE}ledger.md`]: LEDGER },
    config: "tools:\n  readerInlineTokens: 1000\n  readerMaxCalls: 2\n",
    answers: [
      { pieces: [{ call: "file_read", args: { path: LEDGER_PATH, question: "Find every shelf entry." }, id: "q-cap" }] },
      // Reader Call 1: tool call.
      () => ({ pieces: [{ call: "file_find", args: { by: "grep", pattern: "shelf 7" } as JsonObject, id: "r-c1" }] }),
      // Reader Call 2: tool call (hits readerMaxCalls: 2 before Call 3).
      () => ({ pieces: [{ call: "file_find", args: { by: "grep", pattern: "shelf 8" } as JsonObject, id: "r-c2" }] }),
      // Lead receives the clean limit result and still finishes the turn.
      { pieces: [{ text: "<reply>The reader stopped at its call limit.</reply>" }] },
    ],
  }));
  const cappedOut = await cappedStage.turn(request("t1", { lead: "chief" }));
  expect(cappedOut.outcome).toMatchObject({ status: "released", reply: "The reader stopped at its call limit." });
  const cappedReaderReq = cappedStage.model.requests[1]!;
  expect(cappedReaderReq.tools.map((t) => t.name)).toEqual(["file_read", "file_find"]);
  expect(allOf(cappedReaderReq.messages)).toContain("cache/given/");
  const readerCalls = cappedStage.trace.of("call_started").filter((r) => r.agent?.definition === "reader");
  expect(readerCalls).toHaveLength(2);
});

test("tools.readersAtOnce caps concurrent active reader runs without leaking slots", async () => {
  let active = 0;
  let peak = 0;
  const s = (open = await stage({
    files: FILES,
    config: "limits:\n  turn:\n    agentsAtOnce: 8\n  chat:\n    agentsAtOnce: 8\ntools:\n  readersAtOnce: 2\n",
    answers: [
      {
        pieces: [
          { call: "lore_read", args: { ids: ["e-1"], question: "Q1" }, id: "q-1" },
          { call: "lore_read", args: { ids: ["e-2"], question: "Q2" }, id: "q-2" },
          { call: "lore_read", args: { ids: ["e-1"], question: "Q3" }, id: "q-3" },
          { call: "lore_read", args: { ids: ["e-2"], question: "Q4" }, id: "q-4" },
        ],
      },
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Bun.sleep(25);
        active -= 1;
        return { pieces: [{ text: "Answer." }] };
      },
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Bun.sleep(25);
        active -= 1;
        return { pieces: [{ text: "Answer." }] };
      },
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Bun.sleep(25);
        active -= 1;
        return { pieces: [{ text: "Answer." }] };
      },
      async () => {
        active += 1;
        peak = Math.max(peak, active);
        await Bun.sleep(25);
        active -= 1;
        return { pieces: [{ text: "Answer." }] };
      },
      { pieces: [{ text: "<reply>All four answered.</reply>" }] },
    ],
  }));
  await lore(s);

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "All four answered." });
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(4);
  expect(peak).toBeLessThanOrEqual(2);
  expect(peak).toBe(2);
});

test("tools.readersPerStretch falls back to direct source text once a piece reaches its reader cap", async () => {
  const s = (open = await stage({
    files: FILES,
    config: "tools:\n  readersPerStretch: 2\n",
    answers: [
      { pieces: [{ call: "lore_read", args: { ids: ["e-1"], question: "First question?" }, id: "r-1" }] },
      { pieces: [{ text: "First answer." }] },
      { pieces: [{ call: "lore_read", args: { ids: ["e-2"], question: "Second question?" }, id: "r-2" }] },
      { pieces: [{ text: "Second answer." }] },
      { pieces: [{ call: "lore_read", args: { ids: ["e-1"], question: "Third question?" }, id: "r-3" }] },
      { pieces: [{ text: "<reply>Got two readers and one direct read.</reply>" }] },
    ],
  }));
  await lore(s);

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Got two readers and one direct read." });
  expect(s.trace.of("agent_started").filter((record) => record.event.operation === "reader")).toHaveLength(2);
  const thirdResult = lastResult(s.model.requests[5]!.messages);
  expect(thirdResult).not.toContain("read what you asked about");
  expect(thirdResult).not.toContain("Reader limit");
  expect(thirdResult).toContain("Osric Vane owes the reeve forty marks for the lost barge.");
});

test("tools.readerInTasks: false with tools.readerInlineTokens: 32000 strips task/delegate from unkept task pieces and raises their door floor while keeping lead doored at 6000", async () => {
  const CHIEF_TEAM = "---\nname: chief\ndescription: Fixture lead.\nmodel: default\ntools: [task, delegate, big_read]\ngiven: [prompt:*]\n---\nFixture chief: you run the turn.\n";
  const HELPER_TEAM = "---\nname: helper\ndescription: Fixture helper.\nmodel: default\ntools: [task, delegate, big_read]\n---\nFixture helper: read what is asked.\n";
  // ~10,000 tokens at 4 chars/token (~40,000 chars): above results.doorTokens (6000) and below tools.readerInlineTokens (32000).
  const LAST_LINE = "FINAL-SOUNDING-LINE-500: Breakwater depth fourteen fathoms at low spring tide.";
  const BIG_PAYLOAD = [
    ...Array.from({ length: 499 }, (_, i) => `Sounding line ${String(i + 1).padStart(3, "0")}: Fixture harbour channel depth survey record along the outer jetty.`),
    LAST_LINE,
  ].join("\n");
  expect(BIG_PAYLOAD.length).toBeGreaterThan(36_000);

  const s = (open = await stage({
    files: { ".agents/chief.md": CHIEF_TEAM, ".agents/helper.md": HELPER_TEAM, ".agents/reader.md": READER },
    config: "results:\n  doorTokens: 6000\ntools:\n  readerInTasks: false\n  readerInlineTokens: 32000\n",
    tools: {
      big_read: {
        tier: "read",
        description: "Fixture: large harbour soundings payload.",
        parameters: { type: "object", properties: {} },
        run: async () => said(BIG_PAYLOAD),
      },
    },
    answers: [
      // Lead Call 1: reads big_read directly -> must door at 6000 tokens.
      { pieces: [{ call: "big_read", args: {}, id: "lead-big" }] },
      // Lead Call 2: spawns unkept task piece -> helper gets task/delegate stripped & 32k door floor.
      { pieces: [{ call: "task", args: { agent: "helper", pieces: [{ brief: "Read the soundings whole." }] }, id: "lead-task" }] },
      // Helper Call 1: calls big_read -> must receive whole ~10,000-token payload inline (not doored!).
      { pieces: [{ call: "big_read", args: {}, id: "helper-big" }] },
      // Helper Call 2: returns the last line it saw inline.
      { pieces: [{ text: "Saw fourteen fathoms on line 500." }] },
      // Lead Call 3: replies.
      { pieces: [{ text: "<reply>Fourteen fathoms at low spring tide.</reply>" }] },
    ],
  }));

  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome).toMatchObject({ status: "released", reply: "Fourteen fathoms at low spring tide." });

  // Lead still holds task and delegate and doors its ~10,000-token big_read result at 6,000 tokens.
  const leadTools = s.model.requests[0]!.tools.map((t) => t.name);
  expect(leadTools).toContain("task");
  expect(leadTools).toContain("delegate");
  const leadBigResult = lastResult(s.model.requests[1]!.messages);
  expect(leadBigResult).not.toContain(LAST_LINE);
  expect(leadBigResult).toContain("queries/");

  // Unkept task piece has task and delegate stripped and receives the ~10,000-token big_read whole inline.
  const helperTools = s.model.requests[2]!.tools.map((t) => t.name);
  expect(helperTools).not.toContain("task");
  expect(helperTools).not.toContain("delegate");
  expect(helperTools).toContain("big_read");
  const helperBigResult = lastResult(s.model.requests[3]!.messages);
  expect(helperBigResult).toContain(LAST_LINE);
  expect(helperBigResult).not.toContain("queries/");
});
