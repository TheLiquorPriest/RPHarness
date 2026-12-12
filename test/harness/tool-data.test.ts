// What a tool's answer gives a program beside its words (`ToolResult.data`, Pi's `structuredOutput`):
// on the model's own call the model reads the words alone, and the data goes to Pi beside them, checked
// against the tool's `dataSchema`; data that does not fit is dropped and the model's answer stands, the
// log saying so once for the tool; RPH's own tools that list or find things give, on real answers, data
// that fits their own schemas. Everything here is invented.
import { afterEach, expect, spyOn, test } from "bun:test";
import type { JsonObject, JsonValue, SearchHit, StoresPort, ToolResult, WebSearchPort } from "../../src/contract";
import { SeatWork } from "../../src/durable/work";
import { LEAD_FILE } from "../lead-file";
import { CHAT, type ChatFixture, type HostToolFixture, request, type Stage, stage, textOf, USER } from "./support";

let open: Stage | undefined;
let watching: { mockRestore(): void } | undefined;
afterEach(async () => {
  watching?.mockRestore();
  watching = undefined;
  await open?.close();
  open = undefined;
});

/** The data each call's answer carried to Pi, by the call's id, as the seat handed it on: none where it was dropped. */
function dataHanded(): Map<string, JsonValue | undefined> {
  const handed = new Map<string, JsonValue | undefined>();
  const after = SeatWork.prototype.after;
  watching = spyOn(SeatWork.prototype, "after").mockImplementation(async function (this: SeatWork, ...args: Parameters<typeof after>) {
    const made = await after.apply(this, args);
    handed.set(args[0], made.structuredOutput);
    return made;
  });
  return handed;
}

/** The answer a call got, as the model read it in a later request. */
function answerTo(s: Stage, callId: string): string {
  for (const req of s.model.requests) {
    const found = req.messages.find((message) => message.role === "toolResult" && message.toolCallId === callId);
    if (found !== undefined) return textOf(found);
  }
  return "";
}

const TIDES = { type: "object", properties: { high: { type: "array", items: { type: "string" } } }, required: ["high"] };

/** A host's tool giving the tides as words and as data; `data` is what it gives a program, under `schema`. */
function tideTable(data: JsonValue | undefined, schema: JsonObject = TIDES): HostToolFixture {
  return {
    tier: "read",
    family: "tides",
    description: "Fixture: gives the day's high waters.",
    dataSchema: schema,
    run: async (): Promise<ToolResult> => ({ content: [{ type: "text", text: "High water at six and at half past six." }], ...(data !== undefined ? { data } : {}) }),
  };
}

const MISFIT = "A tool's data did not fit the schema the tool declares for it and was left out; the words of its answer went to the model as they were.";

test("a host's tool that gives data, called by the model: the model reads its words alone, and the data goes to Pi beside them, which takes it, nothing said", async () => {
  const handed = dataHanded();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, tide_table]") },
    tools: { tide_table: tideTable({ high: ["06:00", "18:30"] }) },
    answers: [{ pieces: [{ call: "tide_table", args: {}, id: "t-1" }] }, { pieces: [{ text: "<reply>Six, and half past six.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(answerTo(s, "t-1")).toBe("High water at six and at half past six.");
  expect(JSON.stringify(s.model.requests.at(-1)!.messages)).not.toContain("18:30");
  expect(handed.get("t-1")).toEqual({ high: ["06:00", "18:30"] });
  expect(s.logged.filter((line) => line.level === "warn")).toEqual([]);
});

const SHAPES: [string, JsonValue | undefined][] = [
  ["that does not fit its schema", { high: [6, 18] }],
  ["missing from an answer that is not an error", undefined],
];

for (const [shape, data] of SHAPES) {
  test(`a host's tool whose data is ${shape}, called twice by the model: the model reads its words as they are, the data is dropped, and the log says so once for the tool, Pi's own report kept back`, async () => {
    const handed = dataHanded();
    const s = (open = await stage({
      durable: true,
      files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, tide_table]") },
      tools: { tide_table: tideTable(data) },
      answers: [{ pieces: [{ call: "tide_table", args: {}, id: "t-1" }] }, { pieces: [{ call: "tide_table", args: {}, id: "t-2" }] }, { pieces: [{ text: "<reply>Six, and half past six.</reply>" }] }],
    }));
    expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
    for (const id of ["t-1", "t-2"]) {
      expect(answerTo(s, id)).toBe("High water at six and at half past six.");
      expect(handed.get(id)).toBeUndefined();
    }
    const toolResults = s.model.requests.at(-1)!.messages.filter((message) => message.role === "toolResult");
    expect(toolResults.map((message) => message.role === "toolResult" && message.isError)).toEqual([false, false]);
    expect(s.logged.filter((line) => line.level === "warn").map((line) => [line.message, line.fields])).toEqual([[MISFIT, { tool: "tide_table", at: data === undefined ? "" : "/high/0", kind: data === undefined ? "required" : "type" }]]);
  });
}

test("a host's tool whose data does not fit, found and carried through tool_use: the model reads its words, not a failure, and the log says so once", async () => {
  const s = (open = await stage({
    durable: true,
    tools: { tide_table: tideTable({ high: [6, 18] }) },
    answers: [{ pieces: [{ call: "tool_use", args: { name: "tide_table", args: {} }, id: "u-1" }] }, { pieces: [{ text: "<reply>Six, and half past six.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const read = s.model.requests.at(-1)!.messages.find((message) => message.role === "toolResult" && message.toolCallId === "u-1");
  expect(read?.role === "toolResult" ? [textOf(read), read.isError] : undefined).toEqual(["High water at six and at half past six.", false]);
  expect(s.logged.filter((line) => line.level === "warn").map((line) => line.message)).toEqual([MISFIT]);
});

/** Schemas no data can be checked by, each with data of the shape it means and where in it the check finds it no schema. */
const UNREAD: [string, JsonObject, JsonValue, string][] = [
  ["a pattern that is no expression", { type: "string", pattern: "(" }, "six", ""],
  ["items that are no schema", { type: "array", items: 5 }, ["six"], "/items"],
  ["a pattern of properties that is no expression", { type: "object", patternProperties: { "(": { type: "string" } } }, { high: "six" }, ""],
  ["properties that are no schemas", { type: "object", properties: 5 }, { high: 6 }, "/properties"],
  ["required that is no list", { type: "object", required: "high" }, {}, "/required"],
];

for (const [label, schema, data, at] of UNREAD) {
  for (const carried of [false, true]) {
    test(`a host's tool whose data schema is ${label}, called twice ${carried ? "through tool_use" : "as the model's own"}: the model reads its words as they are, the data is left out, and the log says once that the schema could not be read`, async () => {
      const handed = dataHanded();
      const call = (id: string): { call: string; args: Record<string, JsonValue>; id: string } => (carried ? { call: "tool_use", args: { name: "tide_table", args: {} }, id } : { call: "tide_table", args: {}, id });
      const s = (open = await stage({
        durable: true,
        files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, tide_table]") },
        tools: { tide_table: tideTable(data, schema) },
        answers: [{ pieces: [call("t-1")] }, { pieces: [call("t-2")] }, { pieces: [{ text: "<reply>Six, and half past six.</reply>" }] }],
      }));
      expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
      const results = s.model.requests.at(-1)!.messages.filter((message) => message.role === "toolResult");
      expect(results.map((message) => (message.role === "toolResult" ? [message.toolCallId, textOf(message), message.isError] : []))).toEqual([
        ["t-1", "High water at six and at half past six.", false],
        ["t-2", "High water at six and at half past six.", false],
      ]);
      if (!carried) expect([handed.get("t-1"), handed.get("t-2")]).toEqual([undefined, undefined]);
      expect(s.logged.filter((line) => line.level === "warn").map((line) => [line.message, line.fields])).toEqual([[MISFIT, { tool: "tide_table", at, kind: "schema" }]]);
    });
  }
}

test("the trace keeps none of a tool's data: it went to Pi, and no record of the run holds it", async () => {
  const handed = dataHanded();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, tide_table]") },
    tools: { tide_table: tideTable({ high: ["fixture-marker-only-in-the-data"] }) },
    answers: [{ pieces: [{ call: "tide_table", args: {}, id: "t-1" }] }, { pieces: [{ text: "<reply>Six.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  expect(handed.get("t-1")).toEqual({ high: ["fixture-marker-only-in-the-data"] });
  expect(JSON.stringify(s.trace.records)).not.toContain("fixture-marker-only-in-the-data");
  expect(JSON.stringify(s.told)).not.toContain("fixture-marker-only-in-the-data");
});

test("the window gives its list as data on an answer whose words give the list, and on any other answer the lines it said", async () => {
  const handed = dataHanded();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, window]") },
    answers: [
      { pieces: [{ call: "window", args: {}, id: "w-1" }] },
      { pieces: [{ call: "window", args: { handoff: { note: "Fixture note: the lamp is lit." } }, id: "w-2" }] },
      { pieces: [{ text: "<reply>The lamp is lit.</reply>" }] },
    ],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  const list = handed.get("w-1");
  expect(typeof list === "object" && list !== null && !Array.isArray(list) ? Object.keys(list).sort() : []).toEqual(["items", "tokens"]);
  const other = handed.get("w-2");
  expect(typeof other === "object" && other !== null && !Array.isArray(other) ? Object.keys(other) : []).toEqual(["lines"]);
  const said = typeof other === "object" && other !== null && !Array.isArray(other) && Array.isArray(other["lines"]) ? other["lines"] : [];
  expect(said.length).toBeGreaterThan(0);
  expect(s.logged.filter((line) => line.level === "warn")).toEqual([]);
});

const CHAT_PATH: ChatFixture[] = [
  { id: "m1", role: "user", name: "Reader", text: "I climb the stairs to the lamp room." },
  { id: "m2", role: "assistant", name: "Wren Hale", text: "Wren is already up there, polishing the brass." },
];

test("RPH's own tools that find or list things give data that fits their own schemas on real answers: a search of the tools, the files, the chat, the lore, the archive and the web, and the window's list", async () => {
  const handed = dataHanded();
  const web: WebSearchPort = { enabled: async () => true, search: async (): Promise<SearchHit[]> => [{ ref: "https://example.test/storms", title: "Fixture storm table", snippet: "Gales on the fourth night.", how: "words" }] };
  const stores: StoresPort = {
    list: async () => [{ name: "logbook", line: "Fixture logbook." }],
    search: async () => [{ ref: "logbook:1", title: "Fixture log entry", snippet: "The lamp was lit at dusk.", how: "meaning" }],
    read: async () => undefined,
  };
  const calls: [string, string, JsonValue][] = [
    ["d-1", "tool_search", { words: "tide" }],
    ["d-2", "file_find", { by: "list" }],
    ["d-3", "chat_search", { query: "brass" }],
    ["d-4", "lore_search", { query: "lamp" }],
    ["d-5", "archive_search", { query: "lamp" }],
    ["d-6", "web_search", { query: "storm" }],
    ["d-7", "window", {}],
  ];
  const s = (open = await stage({
    durable: true,
    chat: CHAT_PATH,
    web,
    stores,
    files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, window]") },
    tools: { tide_table: tideTable({ high: [] }) },
    answers: [...calls.map(([id, call, args]) => ({ pieces: [{ call, args: args as Record<string, JsonValue>, id }] })), { pieces: [{ text: "<reply>All found.</reply>" }] }],
  }));
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  for (const [id, name] of calls) {
    expect([name, answerTo(s, id) !== "", handed.get(id) !== undefined]).toEqual([name, true, true]);
  }
  expect(s.logged.filter((line) => line.level === "warn")).toEqual([]);
});

test("aborting an in-flight dataSchema tool emits zero schema misfit warnings", async () => {
  const started = Promise.withResolvers<void>();
  const s = (open = await stage({
    durable: true,
    files: { ".agents/lead.md": LEAD_FILE.replace(/^tools: \[(.*)\]$/m, "tools: [$1, tide_table]") },
    tools: {
      tide_table: {
        tier: "read",
        family: "tides",
        description: "Fixture: waits until aborted.",
        dataSchema: TIDES,
        run: async (_args, ctx) => {
          started.resolve();
          await new Promise<void>((resolve) => {
            if (ctx.signal.aborted) return resolve();
            ctx.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          return { content: [] };
        },
      },
    },
    answers: [{ pieces: [{ call: "tide_table", args: {}, id: "t-abort" }] }],
  }));
  const running = s.turn(request("t1", { lead: "lead" }));
  await started.promise;
  await s.harness.live.stopTurn(USER, CHAT, "t1");
  const { outcome } = await running;
  expect(outcome.status).toBe("stopped");
  expect(s.logged.filter((line) => line.level === "warn" && line.message.includes("did not fit the schema"))).toEqual([]);
});
