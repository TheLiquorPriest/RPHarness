// What did not fit a call's tool, from pi-schema's own errors, by the check pi-ai runs before Pi runs
// a call (`check`, with pi-ai's options): each argument that did not fit, by its dotted path, whether
// the call left it out, and the arguments coerced as pi coerces them where they fit. And what the
// model is then told, in the file's words: each argument that did not fit, or that what it sent was
// not JSON at all, with the text it wrote. Twenty-two shapes of arguments, each answered as the line
// answered it, word for word. Everything here is invented.
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, type AssistantMessageEventStream, createAssistantMessageEventStream, type Model, parseToolCallArguments, type ToolCall } from "@earendil-works/pi-ai";
import { describe, expect, test } from "bun:test";
import { AgentRunner, type LoopTool, RunTrace } from "../../src/loop";
import { check } from "../../src/loop/check";
import type { JsonObject, JsonValue } from "../../src/contract";
import { request, stage } from "../harness/support";
import { FakeClock, said, scope, seated, scriptedModel, terms, texts, textOf, TraceRecorder, user } from "./support";

const author = { id: "author", definition: "author" };

/** A tool that takes three arguments, each of which a call can get wrong. */
const TIDE_SET: LoopTool = {
  name: "tide_set",
  description: "Fixture: sets the tide for a day.",
  parameters: { type: "object", properties: { day: { type: "integer" }, port: { type: "string" }, state: { enum: ["calm", "storm"] } }, required: ["day", "port", "state"] },
  run: async () => said("set"),
};

/** The text a model sent as its arguments, cut off: not JSON. */
const BROKEN = '{"day": 3, "port": "Gannet';

/** The file's `invalid` line, as a test's own: each argument that did not fit, or that what was sent was not JSON. */
const invalid = ({ tool, arguments: sent, misfits, unparsed }: { tool: string; arguments: string; parameters: string; misfits: { argument: string; missing: boolean }[]; unparsed?: true }): string =>
  unparsed === true ? `Fixture: ${tool} was sent no JSON: ${sent}` : `Fixture: ${tool} did not take ${misfits.map((m) => `${m.argument} (${m.missing ? "missing" : "does not fit"})`).join(", ")}`;

/** A model's answer that calls `tide_set` with `text` as its arguments, parsed as pi-ai's providers parse a finished call. */
function callWith(model: Model<string>, text: string): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  const parsed = parseToolCallArguments(text);
  const call: ToolCall = { type: "toolCall", id: "c-1", name: "tide_set", arguments: parsed.arguments, ...(parsed.argumentsError !== undefined ? { argumentsError: parsed.argumentsError } : {}) };
  const message: AssistantMessage = {
    role: "assistant",
    content: [call],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "toolUse",
    timestamp: 0,
  };
  queueMicrotask(() => {
    out.push({ type: "start", partial: message });
    out.push({ type: "toolcall_start", contentIndex: 0, partial: message });
    out.push({ type: "toolcall_delta", contentIndex: 0, delta: text, partial: message });
    out.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: message });
    out.push({ type: "done", reason: "toolUse", message });
    out.end(message);
  });
  return out;
}

describe("pi-schema's errors, as pi-ai's check finds them", () => {
  test("three arguments that do not fit: each named once, and whether the call left it out", () => {
    const checked = check(TIDE_SET.parameters, { day: "three", state: "fog" });
    expect("misfits" in checked ? checked.misfits.toSorted((a, b) => a.argument.localeCompare(b.argument)) : checked).toEqual([
      { argument: "day", missing: false },
      { argument: "port", missing: true },
      { argument: "state", missing: false },
    ]);
  });

  test("an argument within a list: named by its dotted path, the item's place in it", () => {
    const schema = { type: "object", properties: { stops: { type: "array", items: { type: "object", properties: { port: { type: "string" } }, required: ["port"] } } }, required: ["stops"] };
    expect(check(schema, { stops: [{ port: "Gannet" }, {}] })).toEqual({ misfits: [{ argument: "stops.1.port", missing: true }] });
  });

  test("arguments that are not an object name no argument: the line says so in its own words", () => {
    expect(check(TIDE_SET.parameters, "three")).toEqual({ misfits: [] });
  });

  test("arguments that fit come back as pi coerces them, and the call's own are left as the model wrote them", () => {
    const sent = { day: "3", port: "Gannet", state: "calm" };
    expect(check(TIDE_SET.parameters, sent)).toEqual({ args: { day: 3, port: "Gannet", state: "calm" } });
    expect(sent.day).toBe("3");
  });

  test("arguments that do not parse: pi-ai's parser gives an empty object and keeps the text the model wrote beside it", () => {
    const parsed = parseToolCallArguments(BROKEN);
    expect(parsed.arguments).toEqual({});
    expect(parsed.argumentsError).toBeDefined();
  });
});

describe("what the model is told, in the file's words", () => {
  test("a call whose arguments do not fit: each argument that did not fit, and whether it was left out", async () => {
    const clock = new FakeClock();
    const scripted = scriptedModel([{ pieces: [{ call: "tide_set", args: { day: "three", state: "fog" } }] }, { pieces: [{ text: "Noted." }] }], { clock });
    const runner = new AgentRunner({ loop: await seated(), agent: author, trace: new RunTrace(new TraceRecorder(), scope, "run-1", clock), model: scripted.model, streamFn: scripted.streamFn, connection: "connection-a", session: "session-a", texts: { ...texts, invalid }, terms, tools: [TIDE_SET] });

    await clock.settle(runner.start({ messages: [user("Set the tide.")] }).done);

    const told = textOf(scripted.requests[1]!.messages.at(-1)!);
    expect(told).toStartWith("Fixture: tide_set did not take ");
    expect(told.slice("Fixture: tide_set did not take ".length).split(", ").sort()).toEqual(["day (does not fit)", "port (missing)", "state (does not fit)"]);
  });

  test("a call whose arguments are not JSON: told so, with the text it sent, and no argument named as missing", async () => {
    const clock = new FakeClock();
    const scripted = scriptedModel([{ pieces: [{ text: "Noted." }] }], { clock });
    let first = true;
    const streamFn: StreamFn = (model, context, options) => {
      if (!first) return scripted.streamFn(model, context, options);
      first = false;
      return callWith(model, BROKEN);
    };
    const runner = new AgentRunner({ loop: await seated(), agent: author, trace: new RunTrace(new TraceRecorder(), scope, "run-1", clock), model: scripted.model, streamFn, connection: "connection-a", session: "session-a", texts: { ...texts, invalid }, terms, tools: [TIDE_SET] });

    const outcome = await clock.settle(runner.start({ messages: [user("Set the tide.")] }).done);

    expect(outcome.status).toBe("done");
    expect(textOf(scripted.requests[0]!.messages.at(-1)!)).toBe(`Fixture: tide_set was sent no JSON: ${BROKEN}`);
  });
});

describe("twenty-two shapes of arguments, as the line answered them", () => {
  /** A tool's schema with something of every kind a call can get wrong; another that takes what it is not told of. */
  const SCHEMA = {
    properties: {
      a: { type: "integer" },
      inner: { type: "object", properties: { n: { type: "integer" } }, required: ["n"] },
      u: { anyOf: [{ type: "string" }, { type: "integer" }] },
      e: { type: "string", enum: ["x", "y"] },
      list: { type: "array", items: { type: "integer" } },
      deep: { type: "object", properties: { more: { type: "object", properties: { k: { type: "boolean" } }, required: ["k"] } } },
    },
    required: ["a"],
    additionalProperties: false,
  };
  const LOOSE = { properties: { a: { type: "integer" } }, required: ["a"] };
  const LEAD = "---\nname: lead\ndescription: Fixture lead.\nmodel: default\ntools: [chart_mark, loose_mark, tool_search, tool_use]\ngiven: [prompt:*]\n---\nFixture lead: you run the turn.\n";
  /** The shipped `invalid` line for one of the tools of `SCHEMA`, with what did not fit. */
  const misfit = (tool: string, parts: string): string => `${tool} was not run: the arguments you sent do not fit what it takes. ${parts} It takes ${JSON.stringify({ type: "object", ...SCHEMA })}.`;
  const MARKED = "Marked.";
  /** Each shape: its call's id, the tool it calls, its arguments, and what the agent reads of it, word for word as the line gave it. */
  const SHAPES: [string, string, JsonValue, string][] = [
    ["missing", "chart_mark", {}, misfit("chart_mark", "a is missing.")],
    ["wrong-type", "chart_mark", { a: "five" }, misfit("chart_mark", "a does not fit.")],
    ["coercible", "chart_mark", { a: "5" }, MARKED],
    ["number-for-int", "chart_mark", { a: 5.5 }, MARKED],
    ["extra", "chart_mark", { a: 1, z: 2 }, misfit("chart_mark", "z does not fit.")],
    ["extra-loose", "loose_mark", { a: 1, z: 2 }, MARKED],
    ["nested-missing", "chart_mark", { a: 1, inner: {} }, misfit("chart_mark", "inner.n is missing.")],
    ["nested-wrong", "chart_mark", { a: 1, inner: { n: "x" } }, misfit("chart_mark", "inner.n does not fit.")],
    ["nested-not-object", "chart_mark", { a: 1, inner: 3 }, misfit("chart_mark", "inner does not fit.")],
    ["deep", "chart_mark", { a: 1, deep: { more: { k: "yes" } } }, misfit("chart_mark", "deep.more.k does not fit.")],
    ["union", "chart_mark", { a: 1, u: true }, MARKED],
    ["enum", "chart_mark", { a: 1, e: "z" }, misfit("chart_mark", "e does not fit; it takes one of x, y.")],
    ["array-item", "chart_mark", { a: 1, list: [1, "two"] }, misfit("chart_mark", "list.1 does not fit.")],
    ["array-not", "chart_mark", { a: 1, list: "1,2" }, misfit("chart_mark", "list.0 is missing.")],
    ["two-wrong", "chart_mark", { a: "x", e: "z" }, misfit("chart_mark", "a does not fit. e does not fit; it takes one of x, y.")],
    ["null", "chart_mark", { a: null }, MARKED],
    ["not-there", "kraken_call", { a: 1 }, "You hold no tool named kraken_call."],
    ["not-held", "buoy_set", { a: 1 }, "buoy_set is not in your own list of tools, but it is within your reach: call it through tool_use by that name, and tool_search tells you what it takes."],
    ["found-missing", "tool_use", { name: "buoy_set", args: {} }, misfit("buoy_set", "a is missing.")],
    ["found-wrong", "tool_use", { name: "buoy_set", args: { a: "five", z: 1 } }, misfit("buoy_set", "a does not fit. z does not fit.")],
    ["found-nested", "tool_use", { name: "buoy_set", args: { a: 1, inner: { n: "x" } } }, misfit("buoy_set", "inner.n does not fit.")],
    ["found-not-there", "tool_use", { name: "kraken_call", args: {} }, "There is no tool named kraken_call that you can use."],
  ];

  test("each shape in one answer: what the agent reads of each call is the line's, word for word, and the tool runs only with what fit, coerced as pi coerces it", async () => {
    const ran: JsonValue[] = [];
    const tool = (parameters: JsonObject) => ({ tier: "read" as const, description: "Fixture: marks the chart.", parameters, run: async (args: JsonValue) => (ran.push(args), said(MARKED)) });
    const s = await stage({
      files: { ".agents/lead.md": LEAD },
      tools: { chart_mark: tool(SCHEMA), loose_mark: tool(LOOSE), buoy_set: tool(SCHEMA) },
      answers: [{ pieces: SHAPES.map(([id, name, args]) => ({ call: name, args: args as JsonObject, id })) }, { pieces: [{ text: "<reply>Done.</reply>" }] }],
    });
    try {
      await s.turn(request("t1", { lead: "lead" }));
      const read = s.model.requests[1]!.messages;
      expect(SHAPES.map(([id]) => [id, textOf(read.find((message) => message.role === "toolResult" && message.toolCallId === id)!)])).toEqual(SHAPES.map(([id, , , text]) => [id, text]));
      expect(ran).toEqual([{ a: 5 }, { a: 5 }, { a: 1, z: 2 }, { a: 1, u: "true" }, { a: 0 }]);
    } finally {
      await s.close();
    }
  });
});
