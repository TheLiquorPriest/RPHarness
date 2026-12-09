// The scripted-model rig stands where a real model does: an agent's runner, on a seat's loop, runs a
// turn on it, a tool call and all, and the rig keeps each request as it came. Its pieces come as the
// script splits them, at the times its waits set on the rig's clock or when a gate opens; an answer
// can end cut off half way or in an error; and a call's signal stops it like a provider's stream,
// unless the script says to go on regardless. The runner tries no call again here: what the rig
// gives is what each call ends with. And the scripted model is a provider on pi-ai: an answer that
// comes through pi-ai's `Models` is, event for event and record for record, what its script says,
// written out here kind by kind; a call waited for that never comes is refused, in words, after a
// bound of real time; a price given is reckoned by pi-ai and none marks each call unpriced; an answer
// the script makes of the request says the layer's events to the run; a source keeps models that
// share an id apart; and models that answer as one provider are told apart only by a route.

import { describe, expect, test } from "bun:test";
import type { AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream, Message, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { contentText, normalizeContext } from "@earendil-works/pi-ai";
import type { JsonValue } from "../../src/contract";
import { callTerms, DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { LoopTool } from "../../src/loop";
import type { LayerEvent, LayerOptions } from "../../src/model/source";
import type { Gate, PushedPiece, Reply, ScriptedModel } from "../../src/testing/rig";
import { FakeClock, gate, rigModels, scriptedModel, scriptedSource } from "../../src/testing/rig";
import { rigAgent, type Rigged, TraceRecorder, user } from "../loop/support";

const agent = { id: "finder", definition: "finder" };
/** No call is made again: each ends as the rig ends it. */
const once = callTerms({ ...DEFAULT_SETTINGS, model: { ...DEFAULT_SETTINGS.model, retries: 0 } });

/** A tool that answers from a list of things in the house, and keeps what it was asked. */
function lookupTool(asked: JsonValue[]): LoopTool {
  return {
    name: "lookup",
    description: "Looks up where a thing in the house is.",
    parameters: { type: "object", properties: { what: { type: "string" } }, required: ["what"] },
    run: async (args) => {
      asked.push(args);
      return { content: [{ type: "text", text: "under the mat" }] };
    },
  };
}

/** The text pieces the agent's calls streamed, in order, as its trace carries them. */
function heard(recorder: TraceRecorder): string[] {
  return recorder.deltas.flatMap((delta) => (delta.text !== undefined ? [delta.text] : []));
}

/** How each of the agent's calls ended, as its trace keeps it. */
function ends(recorder: TraceRecorder): { stop: string; error?: string }[] {
  return recorder.of("call_ended").map(({ event }) => ({ stop: event.stop, ...(event.error !== undefined ? { error: event.error } : {}) }));
}

function textIn(message: Message | undefined): string {
  return message === undefined || message.role === "system" ? "" : typeof message.content === "string" ? message.content : contentText(message.content);
}

/** An agent on `model`, on a seat in memory, its calls made once. */
function on(model: ScriptedModel, extra: Parameters<typeof rigAgent>[2] = {}): Promise<Rigged> {
  return rigAgent(agent, [], { model: model.model, streamFn: model.streamFn, clock: model.clock, terms: once, ...extra });
}

describe("a turn on a scripted model, run by an agent's runner on a seat", () => {
  test("calls a tool, reads its result in the next answer, and every request is kept as it was sent", async () => {
    const clock = new FakeClock();
    const second = (request: { index: number; messages: Message[] }): Reply => {
      const result = request.messages.findLast((m) => m.role === "toolResult");
      return { pieces: [{ text: "They are " }, { text: `${textIn(result)}.` }], usage: { input: 240, cacheRead: 200, output: 9 } };
    };
    const model = scriptedModel([{ pieces: [{ thinking: "The keys first." }, { text: "Let me look." }, { call: "lookup", args: { what: "keys" }, id: "call_keys" }], usage: { input: 120, output: 30, reasoning: 6 } }, second], { clock });
    const asked: JsonValue[] = [];
    const { runner, recorder } = await on(model, { instructions: "You find things in the house.", thinkingLevel: "medium", session: "session-house", tools: [lookupTool(asked)] });
    const outcome = await clock.settle(runner.start({ messages: [user("Where are the keys?")] }).done);

    expect(asked).toEqual([{ what: "keys" }]);
    expect(heard(recorder)).toEqual(["Let me look.", "They are ", "under the mat."]);
    expect(outcome).toMatchObject({ status: "done", text: "They are under the mat." });
    expect(recorder.of("call_ended").at(-1)?.event.usage).toMatchObject({ cacheRead: 200, output: 9 });
    expect(model.left).toBe(0);

    const [first, then] = model.requests;
    expect(model.requests.length).toBe(2);
    expect(first?.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(first?.tools.map((t) => t.name)).toEqual(["lookup"]);
    expect(first?.options).toMatchObject({ reasoning: "medium", sessionId: "session-house" });
    expect(then?.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "toolResult"]);
    expect(then?.messages[2]).toMatchObject({ role: "assistant", stopReason: "toolUse", content: [{ type: "thinking", thinking: "The keys first." }, { type: "text", text: "Let me look." }, { type: "toolCall", id: "call_keys", name: "lookup", arguments: { what: "keys" } }] });
    expect(then?.messages[3]).toMatchObject({ role: "toolResult", toolCallId: "call_keys", toolName: "lookup", content: [{ type: "text", text: "under the mat" }] });
    expect(first?.pushed.map((p) => [p.kind, p.text])).toEqual([
      ["thinking", "The keys first."],
      ["text", "Let me look."],
      ["call", '{"what":"keys"}'],
    ]);
  });

  test("records the sampling and room a call was asked with", async () => {
    const model = scriptedModel([{ pieces: [{ text: "Yes." }] }]);
    const { runner } = await on(model, { thinkingLevel: "high", streamFn: (m, context, options) => model.streamFn(m, context, { ...options, temperature: 0.7, maxTokens: 900, samplingParams: { top_p: 0.9, stop: ["THE END"] } }) });
    await model.clock.settle(runner.start({ messages: [user("Ready?")] }).done);
    expect(model.requests[0]?.options).toMatchObject({ temperature: 0.7, maxTokens: 900, samplingParams: { top_p: 0.9, stop: ["THE END"] }, reasoning: "high" });
  });
});

describe("the pieces of an answer", () => {
  test("come at the times the script's waits set on the rig's clock, and not before", async () => {
    const clock = new FakeClock();
    const model = scriptedModel([{ pieces: [{ text: "The tide" }, { wait: 40 }, { text: " turns." }] }], { clock });
    const { runner, recorder } = await on(model);
    const run = runner.start({ messages: [user("What does the tide do?")] }).done;
    await clock.idle();
    expect(heard(recorder)).toEqual(["The tide"]);
    clock.advance(39);
    await clock.idle();
    expect(heard(recorder)).toEqual(["The tide"]);
    clock.advance(1);
    await clock.settle(run);
    expect(heard(recorder)).toEqual(["The tide", " turns."]);
    expect(model.requests[0]?.pushed.map((p) => p.at)).toEqual([0, 40]);
    expect(clock.now()).toBe(40);
  });

  test("hold at a gate until the test opens it", async () => {
    const model = scriptedModel([]);
    const held = model.gate();
    model.add({ pieces: [{ text: "Wait" }, { hold: held }, { text: "ed." }] });
    const { runner, recorder } = await on(model);
    const run = runner.start({ messages: [user("Well?")] }).done;
    await model.clock.idle();
    expect(heard(recorder)).toEqual(["Wait"]);
    held.open();
    await model.clock.settle(run);
    expect(heard(recorder)).toEqual(["Wait", "ed."]);
  });
});

describe("an answer that stops half way", () => {
  test("cut off by its stream: the call ends on an error, with what had come kept", async () => {
    const model = scriptedModel([{ pieces: [{ text: "The tide came in " }, { text: "over the" }], end: "cut" }]);
    const { runner, recorder } = await on(model);
    const outcome = await model.clock.settle(runner.start({ messages: [user("Tell me about the tide.")] }).done);
    expect(ends(recorder)).toEqual([{ stop: "error", error: "The stream ended before the answer did." }]);
    expect(heard(recorder).join("")).toBe("The tide came in over the");
    expect(outcome.status).toBe("failed");
    expect(model.requests.length).toBe(1);
  });

  test("ended by a provider's error, in its words", async () => {
    const model = scriptedModel([{ pieces: [{ text: "The" }], end: { error: "529: Overloaded (overloaded_error)" } }]);
    const { runner, recorder } = await on(model);
    await model.clock.settle(runner.start({ messages: [user("Tell me about the tide.")] }).done);
    expect(ends(recorder)).toEqual([{ stop: "error", error: "529: Overloaded (overloaded_error)" }]);
  });

  test("stopped by the call's signal: no piece after it, the run ends as stopped, and its wait is let go", async () => {
    const clock = new FakeClock();
    const model = scriptedModel([{ pieces: [{ text: "The tide" }, { wait: 100 }, { text: " turns." }] }], { clock });
    const { runner, recorder } = await on(model);
    const work = runner.start({ messages: [user("What does the tide do?")] });
    await clock.idle();
    work.stop();
    const outcome = await clock.settle(work.done);
    clock.advance(1_000);
    await clock.idle();
    expect(heard(recorder)).toEqual(["The tide"]);
    expect(outcome.status).toBe("stopped");
    expect(model.requests[0]?.pushed.map((p) => p.text)).toEqual(["The tide"]);
    expect(clock.pending).toBe(0);
  });

  test("told to ignore the signal, it goes on sending after the stop, for a test of who holds that back", async () => {
    const clock = new FakeClock();
    const model = scriptedModel([{ pieces: [{ text: "The tide" }, { wait: 100 }, { text: " turns." }], ignoreAbort: true }], { clock });
    const { runner } = await on(model);
    const work = runner.start({ messages: [user("What does the tide do?")] });
    await clock.idle();
    work.stop();
    await clock.settle(work.done);
    clock.advance(100);
    await clock.idle();
    expect(model.requests[0]?.pushed.map((p) => [p.text, p.at])).toEqual([
      ["The tide", 0],
      [" turns.", 100],
    ]);
  });
});

describe("the script", () => {
  test("a call it has no answer for ends in words that say so", async () => {
    const model = scriptedModel([{ pieces: [{ call: "lookup", args: { what: "keys" } }] }]);
    const { runner, recorder } = await on(model, { tools: [lookupTool([])] });
    await model.clock.settle(runner.start({ messages: [user("Where are the keys?")] }).done);
    expect(ends(recorder).at(-1)).toEqual({ stop: "error", error: "The script has no answer for call 2." });
  });

  test("a rig of scripted models answers an agent's choice by the model it names, and refuses one no script names or one that names another user", async () => {
    const author = scriptedModel([{ pieces: [{ text: "Hm." }] }], { id: "author", contextWindow: 200_000 });
    const source = scriptedSource({ author }, "reader");
    const chosen = await source.agentModel({ user: "reader", connectionId: null, model: "author", effort: "high" });
    expect([chosen.model.id, chosen.thinkingLevel, chosen.limits.contextWindow?.tokens]).toEqual(["author", "high", 200_000]);
    expect(chosen.streamFn).toBe(author.streamFn);
    await expect(source.agentModel({ user: "reader", connectionId: null, model: "gm" })).rejects.toThrow('No scripted model is named "gm".');
    await expect(source.agentModel({ user: "someone-else", connectionId: null, model: "author" })).rejects.toThrow('The scripted models are made for the user "reader", and this choice names "someone-else".');
    // Every choice asked for is kept, the refused ones too, for a test to read.
    expect(source.asked.map((choice) => [choice.user, choice.model])).toEqual([["reader", "author"], ["reader", "gm"], ["someone-else", "author"]]);
  });

  test("work that waits on what no timer brings is said to, rather than left hanging", async () => {
    const model = scriptedModel([]);
    model.add({ pieces: [{ hold: model.gate() }] });
    const { runner } = await on(model);
    const work = runner.start({ messages: [user("Well?")] });
    await expect(model.clock.settle(work.done)).rejects.toThrow("The work waits on something no timer will bring");
    work.stop();
  });
});

/** What a stream gave: its events without their partial messages, and the message it ended with. */
async function played(stream: AssistantMessageEventStream): Promise<{ events: unknown[]; result: AssistantMessage }> {
  const events: unknown[] = [];
  for await (const event of stream) {
    const { partial: _partial, message: _message, error, ...rest } = event as AssistantMessageEvent & { partial?: unknown; message?: unknown; error?: AssistantMessage };
    events.push({ ...rest, ...(error !== undefined ? { error: { stopReason: error.stopReason, errorMessage: error.errorMessage } } : {}) });
  }
  return { events, result: await stream.result() };
}

/** Lets every callback already waiting run, the rig's clock where it is. */
async function turns(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

const ASKED: TranscriptContext = normalizeContext({ messages: [{ role: "system", content: "Fixture: you find things in the house.", timestamp: 0 }, { role: "user", content: "Where are the keys?", timestamp: 0 }] });

/** What every answer here ends with: the model's own names, the rig's clock at 0, no usage given but where the script gives it, and no price. */
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 } };
function answered(content: unknown[], stopReason: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { role: "assistant", content, api: "scripted", provider: "rig", model: "scripted", usage: NO_USAGE, stopReason, timestamp: 0, ...extra };
}

describe("the scripted model as a provider on pi-ai", () => {
  // Each kind of answer, what the test does while it is played, and what the script says comes through pi-ai's `Models`: its events, the message it ends with, and the pieces the request kept, each at its time on the rig's clock.
  const kinds: [string, (g: Gate) => Reply, (clock: FakeClock, g: Gate, stop: AbortController) => Promise<void>, { events: unknown[]; result: Record<string, unknown>; pushed: Omit<PushedPiece, "wall">[] }][] = [
    [
      "text in the script's split, thinking with its signature, a call and a usage",
      () => ({ pieces: [{ thinking: "The keys", signature: "sig-1" }, { thinking: " first." }, { text: "Let me " }, { text: "look." }, { call: "lookup", args: { what: "keys" } }], usage: { input: 120, output: 30, cacheRead: 900, cacheWrite: 40 } }),
      async () => undefined,
      {
        events: [
          { type: "start" },
          { type: "thinking_start", contentIndex: 0 },
          { type: "thinking_delta", contentIndex: 0, delta: "The keys" },
          { type: "thinking_delta", contentIndex: 0, delta: " first." },
          { type: "thinking_end", contentIndex: 0, content: "The keys first." },
          { type: "text_start", contentIndex: 1 },
          { type: "text_delta", contentIndex: 1, delta: "Let me " },
          { type: "text_delta", contentIndex: 1, delta: "look." },
          { type: "text_end", contentIndex: 1, content: "Let me look." },
          { type: "toolcall_start", contentIndex: 2 },
          { type: "toolcall_delta", contentIndex: 2, delta: '{"what":"keys"}' },
          { type: "toolcall_end", contentIndex: 2, toolCall: { type: "toolCall", id: "call_1_1", name: "lookup", arguments: { what: "keys" } } },
          { type: "done", reason: "toolUse" },
        ],
        result: answered(
          [
            { type: "thinking", thinking: "The keys first.", thinkingSignature: "sig-1" },
            { type: "text", text: "Let me look." },
            { type: "toolCall", id: "call_1_1", name: "lookup", arguments: { what: "keys" } },
          ],
          "toolUse",
          { usage: { ...NO_USAGE, input: 120, output: 30, cacheRead: 900, cacheWrite: 40, totalTokens: 1_090 } },
        ),
        pushed: [
          { kind: "thinking", text: "The keys", at: 0 },
          { kind: "thinking", text: " first.", at: 0 },
          { kind: "text", text: "Let me ", at: 0 },
          { kind: "text", text: "look.", at: 0 },
          { kind: "call", text: '{"what":"keys"}', at: 0 },
        ],
      },
    ],
    [
      "a wait on the rig's clock",
      () => ({ pieces: [{ text: "Under " }, { wait: 5_000 }, { text: "the mat." }] }),
      async (clock) => {
        await turns();
        clock.advance(5_000);
      },
      {
        events: [{ type: "start" }, { type: "text_start", contentIndex: 0 }, { type: "text_delta", contentIndex: 0, delta: "Under " }, { type: "text_delta", contentIndex: 0, delta: "the mat." }, { type: "text_end", contentIndex: 0, content: "Under the mat." }, { type: "done", reason: "stop" }],
        result: answered([{ type: "text", text: "Under the mat." }], "stop"),
        pushed: [
          { kind: "text", text: "Under ", at: 0 },
          { kind: "text", text: "the mat.", at: 5_000 },
        ],
      },
    ],
    [
      "a hold at a gate",
      (g) => ({ pieces: [{ text: "Under " }, { hold: g }, { text: "the mat." }] }),
      async (_clock, g) => {
        await turns();
        g.open();
      },
      {
        events: [{ type: "start" }, { type: "text_start", contentIndex: 0 }, { type: "text_delta", contentIndex: 0, delta: "Under " }, { type: "text_delta", contentIndex: 0, delta: "the mat." }, { type: "text_end", contentIndex: 0, content: "Under the mat." }, { type: "done", reason: "stop" }],
        result: answered([{ type: "text", text: "Under the mat." }], "stop"),
        pushed: [
          { kind: "text", text: "Under ", at: 0 },
          { kind: "text", text: "the mat.", at: 0 },
        ],
      },
    ],
    [
      "an error in the provider's words, with its own stop",
      () => ({ pieces: [{ text: "Under" }], end: { error: "529 Overloaded", stop: "overloaded" } }),
      async () => undefined,
      {
        events: [{ type: "start" }, { type: "text_start", contentIndex: 0 }, { type: "text_delta", contentIndex: 0, delta: "Under" }, { type: "error", reason: "error", error: { stopReason: "error", errorMessage: "529 Overloaded" } }],
        result: answered([{ type: "text", text: "Under" }], "error", { errorMessage: "529 Overloaded", rawStopReason: "overloaded" }),
        pushed: [{ kind: "text", text: "Under", at: 0 }],
      },
    ],
    [
      "a stream cut off in the middle of a call",
      () => ({ pieces: [{ text: "Let me look." }, { callBegun: "lookup", written: '{"what":' }], end: "cut" }),
      async () => undefined,
      {
        events: [
          { type: "start" },
          { type: "text_start", contentIndex: 0 },
          { type: "text_delta", contentIndex: 0, delta: "Let me look." },
          { type: "text_end", contentIndex: 0, content: "Let me look." },
          { type: "toolcall_start", contentIndex: 1 },
          { type: "toolcall_delta", contentIndex: 1, delta: '{"what":' },
          { type: "error", reason: "error", error: { stopReason: "error", errorMessage: "The stream ended before the answer did." } },
        ],
        // The call begun is kept as far as it was written: its name, and no arguments, since what was written of them is no whole value.
        result: answered(
          [
            { type: "text", text: "Let me look." },
            { type: "toolCall", id: "call_1_1", name: "lookup", arguments: {} },
          ],
          "error",
          { errorMessage: "The stream ended before the answer did." },
        ),
        pushed: [
          { kind: "text", text: "Let me look.", at: 0 },
          { kind: "call", text: '{"what":', at: 0 },
        ],
      },
    ],
    [
      "a stop at a hold",
      (g) => ({ pieces: [{ text: "Under " }, { hold: g }, { text: "the mat." }] }),
      async (_clock, _g, stop) => {
        await turns();
        stop.abort();
      },
      {
        events: [{ type: "start" }, { type: "text_start", contentIndex: 0 }, { type: "text_delta", contentIndex: 0, delta: "Under " }, { type: "error", reason: "aborted", error: { stopReason: "aborted", errorMessage: "The call was stopped." } }],
        result: answered([{ type: "text", text: "Under " }], "aborted", { errorMessage: "The call was stopped." }),
        pushed: [{ kind: "text", text: "Under ", at: 0 }],
      },
    ],
  ];
  for (const [kind, reply, meanwhile, expected] of kinds) {
    test(`an answer comes through pi-ai's models as the script says, event for event and record for record: ${kind}`, async () => {
      const clock = new FakeClock();
      const g = gate();
      const stop = new AbortController();
      const model = scriptedModel([reply(g)], { clock, contextWindow: 64_000, maxTokens: 4_000 });
      const answer = played(rigModels([model]).streamSimple(model.model, ASKED, { signal: stop.signal, sessionId: "session-house", cache: { inPlay: true, front: ["Where are the keys?"] } } as SimpleStreamOptions & LayerOptions));
      await meanwhile(clock, g, stop);
      const { events, result } = await answer;
      expect<unknown>({ events, result }).toEqual({ events: expected.events, result: expected.result });
      // The request is kept as it came: the context, no tools, the options the run gave, and each piece the script pushed.
      expect<unknown>(model.requests.map(({ pushed, ...request }) => ({ ...request, pushed: pushed.map(({ wall: _wall, ...piece }) => piece) }))).toEqual([
        { index: 0, model: "scripted", messages: ASKED.messages, tools: [], options: { sessionId: "session-house", cache: { inPlay: true, front: ["Where are the keys?"] } }, at: 0, pushed: expected.pushed },
      ]);
    });
  }

  test("a call that never comes is waited for a bound of real time, then refused in words that say which call and how many came", async () => {
    const model = scriptedModel([{ pieces: [{ text: "Here." }] }], { receivedWithinMs: 20 });
    await played(rigModels([model]).streamSimple(model.model, ASKED));
    expect((await model.received(1)).index).toBe(0);
    await expect(model.received(2)).rejects.toThrow("The scripted model waited 20 ms for call 2, and it did not come: 1 came.");
    await expect(model.received((request) => request.model === "other")).rejects.toThrow("The scripted model waited 20 ms for a call that matches, and it did not come: 1 came.");
  });

  test("a scripted model given a price has each call's usage priced by pi-ai's reckoning, and its run told the call is priced; one given none marks each call unpriced", async () => {
    const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
    const usage = { input: 1_000, output: 200, cacheRead: 10_000, cacheWrite: 500 };
    const priced = scriptedModel([{ pieces: [{ text: "Here." }], usage }], { cost: price });
    const told: LayerEvent[] = [];
    const { result } = await played(rigModels([priced]).streamSimple(priced.model, ASKED, { heard: (event: LayerEvent) => told.push(event) } as SimpleStreamOptions));
    const cost = result.usage.cost;
    expect([cost.input, cost.output, cost.cacheRead, cost.cacheWrite, cost.total, cost.totalFromProvider, cost.unpriced]).toEqual([0.003, 0.003, 0.003, 0.001875, cost.input + cost.output + cost.cacheRead + cost.cacheWrite, false, undefined]);
    expect(told).toEqual([{ kind: "priced", price }]);
    expect(priced.agentModel().limits.cost).toEqual({ ...price, from: "user" });

    const unpriced = scriptedModel([{ pieces: [{ text: "Here." }], usage }]);
    const plain = await played(rigModels([unpriced]).streamSimple(unpriced.model, ASKED));
    expect(plain.result.usage.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 });
    expect(unpriced.agentModel().limits.cost).toBeNull();
  });

  test("an answer the script makes of the request says the layer's events to the run, as a connection's stream does", async () => {
    const told: LayerEvent[] = [];
    const model = scriptedModel([(_request, call) => (call?.heard?.({ kind: "connection_stand_in", named: "Fixture gone", used: "Fixture default" }), { pieces: [{ text: "Here." }] })]);
    await played(rigModels([model]).streamSimple(model.model, ASKED, { heard: (event: LayerEvent) => told.push(event) } as SimpleStreamOptions));
    expect(told).toEqual([{ kind: "connection_stand_in", named: "Fixture gone", used: "Fixture default" }]);
  });

  test("a source keeps models that share an id apart, each a provider of its own name, and a call through its models reaches the one the agent was given", async () => {
    const gm = scriptedModel([{ pieces: [{ text: "Ruled." }] }]);
    const scribe = scriptedModel([{ pieces: [{ text: "Written." }] }]);
    const source = scriptedSource({ gm, scribe }, "reader");
    const chosen = await source.agentModel({ user: "reader", connectionId: null, model: "scribe" });
    expect([chosen.model.provider, chosen.model.id]).toEqual(["rig:scribe", "scripted"]);
    const { result } = await played(source.models!("reader").streamSimple(chosen.model, ASKED));
    expect(contentText(result.content)).toBe("Written.");
    expect([gm.requests.length, scribe.requests.length]).toEqual([0, 1]);
  });

  test("two models that answer as one provider are refused, unless a route says which answers each call; a call the route gives to none ends in its words", async () => {
    const gm = scriptedModel([{ pieces: [{ text: "Ruled." }] }]);
    const scribe = scriptedModel([{ pieces: [{ text: "Written." }] }]);
    expect(() => rigModels([gm, scribe])).toThrow('2 scripted models answer as the provider "rig"');
    const route = (context: TranscriptContext) => {
      const opening = textIn(context.messages[0]) || (context.messages[0]?.role === "system" ? String(context.messages[0].content) : "");
      return opening.includes("scribe") ? scribe : opening.includes("keeper") ? "Fixture: no agent here is a keeper." : gm;
    };
    const listed = rigModels([gm, scribe], route);
    const asked = (opening: string) => played(listed.streamSimple(gm.model, normalizeContext({ messages: [{ role: "system", content: opening, timestamp: 0 }, { role: "user", content: "Well?", timestamp: 0 }] })));
    expect(contentText((await asked("Fixture: you are the scribe.")).result.content)).toBe("Written.");
    expect(contentText((await asked("Fixture: you are the gm.")).result.content)).toBe("Ruled.");
    expect((await asked("Fixture: you are the keeper.")).result).toMatchObject({ stopReason: "error", errorMessage: "Fixture: no agent here is a keeper." });
  });
});
