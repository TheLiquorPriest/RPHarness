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
import { keptName } from "../../src/harness/gate";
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
