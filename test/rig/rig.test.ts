// The scripted-model rig stands where a real model does: an agent's runner, on a seat's loop, runs a
// turn on it, a tool call and all, and the rig keeps each request as it came. Its pieces come as the
// script splits them, at the times its waits set on the rig's clock or when a gate opens; an answer
// can end cut off half way or in an error; and a call's signal stops it like a provider's stream,
// unless the script says to go on regardless. The runner tries no call again here: what the rig
// gives is what each call ends with.

import { describe, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import { contentText } from "@earendil-works/pi-ai";
import type { JsonValue } from "../../src/contract";
import { callTerms, DEFAULT_SETTINGS } from "../../src/harness/settings";
import type { LoopTool } from "../../src/loop";
import type { Reply, ScriptedModel } from "../../src/testing/rig";
import { FakeClock, scriptedModel, scriptedSource } from "../../src/testing/rig";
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
