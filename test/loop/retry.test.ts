// A model call that failed is made again where trying again can help, whenever in the call it broke
// (the owner's word of 18 Nov): what the broken call produced leaves the transcript (no tool runs
// from a call that did not end whole), a reply some of which was shown goes on from where it ends as
// one reply with nothing twice, the broken call is booked, each try is a call against the limits, and
// a failure no try can help is never made again.
import { describe, expect, test } from "bun:test";
import { callTerms, DEFAULT_SETTINGS, type Settings } from "../../src/harness/settings";
import { TagReply } from "../../src/reply";
import { type AssistantMessageEventStream, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type FailureFacts, withFacts } from "../../src/model/failure";
import { FakeClock, type Reply, replyMissing, rigAgent, said, scriptedModel, SinkRecorder, textOf, tool, user } from "./support";

/** The stream with `facts` on the answer it fails with, as the model layer ends a failed call on a connection. */
function withLayerFacts(stream: AssistantMessageEventStream, facts: FailureFacts): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of stream) out.push(event.type === "error" ? { ...event, error: withFacts(event.error, facts, 0) } : event);
    const result = await stream.result();
    out.end(result.stopReason === "error" ? withFacts(result, facts, 0) : result);
  })();
  return out;
}

const author = { id: "author", definition: "author" };
const tags = { reply: "reply", intent: "intent" };
const RESET = "The connection was closed or reset: The socket connection was closed unexpectedly.";

describe("a call that broke off", () => {
  test("after some of the reply was shown: the next try goes on from where it ends, one reply with nothing twice, released, the broken call booked", async () => {
    const sink = new SinkRecorder();
    const reply = new TagReply({ tags, sink, heldSentences: 0, tailSentences: DEFAULT_SETTINGS.tailSentences });
    const missing = replyMissing(() => reply.released, "Fixture rule: the turn is ending with no reply. Write it now.");
    const lines: unknown[] = [];
    const broke: Reply = { pieces: [{ thinking: "She is afraid." }, { text: "<reply>The hall is dark. Her candle gutters. " }, { wait: 10 }], end: { error: RESET } };
    const again: Reply = { pieces: [{ text: "<reply>Her candle gutters. Something moves; the cold reaches her first.</reply>" }] };
    const texts = { continueAfterRule: () => "", continueAfterBreak: (fields: object) => (lines.push(fields), "[Go on from the break]") };
    const { runner, recorder, clock, scripted } = await rigAgent(author, [broke, again], { channel: reply, runEnd: missing, texts });

    const outcome = await clock.settle(runner.start({ messages: [user("She enters the hall.")] }).done);

    expect(outcome.status).toBe("done");
    expect(sink.text).toBe("The hall is dark. Her candle gutters. Something moves; the cold reaches her first.");
    expect(reply.released).toBe(true);
    expect(missing.fired).toBe(0);
    expect(lines).toEqual([{ shown: "The hall is dark. Her candle gutters. ", form: { tags: true }, tags }]);
    // Nothing of the broken call went out again: its thinking and its text left the transcript.
    const second = scripted.requests[1];
    expect(second?.messages.map((message) => textOf(message)).slice(-2)).toEqual(["She enters the hall.", "[Go on from the break]"]);
    expect(second?.messages.some((message) => message.role === "assistant")).toBe(false);
    // After the first wait, a second.
    expect((second?.at ?? 0) - 10).toBe(1_000);
    const [first] = recorder.of("call_ended").map((record) => record.event);
    expect([first?.stop, first?.error]).toEqual(["error", RESET]);
    expect(first?.usage.input).toBeGreaterThan(0);
    expect(first?.usage.output).toBeGreaterThan(0);
    expect(outcome.usage.calls).toBe(2);
  });

  test("in the middle of a tool call's arguments: no tool runs from it, and the call is made again as it was", async () => {
    let runs = 0;
    const lookup = tool("lookup", async () => {
      runs += 1;
      return said("The hall is north.");
    });
    const broke: Reply = { pieces: [{ thinking: "Where is it?" }, { callBegun: "lookup", written: '{"note":"the ha' }], end: "cut" };
    const { runner, clock, scripted, recorder } = await rigAgent(author, [broke, { pieces: [{ call: "lookup", args: { note: "hall" } }] }, { pieces: [{ text: "North." }] }], { tools: [lookup] });

    const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);

    expect([outcome.status, outcome.text, runs]).toEqual(["done", "North.", 1]);
    expect(scripted.requests[1]?.messages).toEqual(scripted.requests[0]?.messages ?? []);
    expect(recorder.of("call_failed").map((record) => [record.event.at, record.event.failure, record.event.retried])).toEqual([["tool-call", "connection", true]]);
  });

  test("each time, until its tries are used up: the work fails in the last failure's words, each wait twice the last", async () => {
    const cut: Reply = { pieces: [{ text: "The hall" }], end: "cut" };
    const { runner, clock, scripted, recorder } = await rigAgent(author, [cut, cut, cut]);

    const outcome = await clock.settle(runner.start({ messages: [user("She enters the hall.")] }).done);

    expect([outcome.status, outcome.error, outcome.failure, outcome.broke]).toEqual(["failed", "The stream ended before the answer did.", "model", { failure: "connection", tries: 3 }]);
    expect(scripted.requests.map((request) => request.at)).toEqual([0, 1_000, 3_000]);
    expect(outcome.usage.calls).toBe(3);
    expect(recorder.of("call_failed").map((record) => [record.event.at, record.event.tries, record.event.retried, record.event.wait])).toEqual([
      ["text", 1, true, 1_000],
      ["text", 2, true, 2_000],
      ["text", 3, false, undefined],
    ]);
  });

  test("each try is a call against the limits: at a limit, the work ends there", async () => {
    const { runner, clock, scripted } = await rigAgent(author, [{ pieces: [], end: { error: "529: Overloaded (overloaded_error)" } }, { pieces: [{ text: "Never." }] }], { limits: { calls: 1 } });

    const outcome = await clock.settle(runner.start({ messages: [user("She enters the hall.")] }).done);

    expect([outcome.status, outcome.limit?.limit, scripted.requests.length]).toEqual(["limit", "calls", 1]);
  });

  test("a failure no try can help is never made again", async () => {
    for (const error of ["401: invalid x-api-key (authentication_error)", "402: Insufficient Balance", "429: You exceeded your current quota, please check your plan and billing details. (insufficient_quota)", "400: tools.0.name: String should match pattern (invalid_request_error)"]) {
      const { runner, clock, scripted } = await rigAgent(author, [{ pieces: [], end: { error } }, { pieces: [{ text: "Never." }] }]);
      const outcome = await clock.settle(runner.start({ messages: [user("She enters the hall.")] }).done);
      expect([outcome.status, outcome.error, scripted.requests.length]).toEqual(["failed", error, 1]);
    }
  });
});

describe("as the settings say", () => {
  const terms = (model: Partial<Settings["model"]>) => callTerms({ ...DEFAULT_SETTINGS, model: { ...DEFAULT_SETTINGS.model, ...model } });
  const cut: Reply = { pieces: [], end: "cut" };

  test("the waits grow as set and never pass the longest; a provider's asked wait is kept to; a kind switched off is never made again", async () => {
    const grown = await rigAgent(author, [cut, cut, cut, cut], { terms: terms({ retries: 3, retryWait: 1_000, retryGrowth: 3, retryMost: 5_000 }) });
    await grown.clock.settle(grown.runner.start({ messages: [user("Go.")] }).done);
    expect(grown.scripted.requests.map((request) => request.at)).toEqual([0, 1_000, 4_000, 9_000]);

    const busy: Reply = { pieces: [], end: { error: "429: Rate limit reached for requests. Please try again in 6.5s. (rate_limit_error)" } };
    const asked = await rigAgent(author, [busy, { pieces: [{ text: "Here." }] }]);
    const answered = await asked.clock.settle(asked.runner.start({ messages: [user("Go.")] }).done);
    expect([answered.status, asked.scripted.requests.map((request) => request.at)]).toEqual(["done", [0, 6_500]]);

    const off = await rigAgent(author, [cut, { pieces: [{ text: "Never." }] }], { terms: terms({ retryOn: { ...DEFAULT_SETTINGS.model.retryOn, connection: false } }) });
    const failed = await off.clock.settle(off.runner.start({ messages: [user("Go.")] }).done);
    expect([failed.status, off.scripted.requests.length]).toEqual(["failed", 1]);
  });
});

describe("in Pi's one run of the conversation", () => {
  const cut: Reply = { pieces: [], end: "cut" };

  test("a connection's own count of retries stands over calls.retries for an agent's call, as the model layer tells it on the failed answer", async () => {
    for (const [own, sent, status] of [
      [0, 1, "failed"],
      [3, 4, "done"],
    ] as const) {
      const clock = new FakeClock();
      const scripted = scriptedModel([cut, cut, cut, { pieces: [{ text: "Here." }] }], { clock, id: "model-of-author" });
      const streamFn: typeof scripted.streamFn = async (model, context, options) => withLayerFacts(await scripted.streamFn(model, context, options), { retries: own });
      const { runner } = await rigAgent(author, [], { clock, model: scripted.model, streamFn });
      const outcome = await clock.settle(runner.start({ messages: [user("Go.")] }).done);
      expect([own, outcome.status, scripted.requests.length]).toEqual([own, status, sent]);
    }
  });

  test("a stop inside the wait before a try ends the work at once, and no request goes out after it", async () => {
    const terms = callTerms({ ...DEFAULT_SETTINGS, model: { ...DEFAULT_SETTINGS.model, retryWait: 60_000 } });
    const { runner, clock, scripted, recorder } = await rigAgent(author, [cut, { pieces: [{ text: "Never." }] }], { terms });
    const work = runner.start({ messages: [user("Go.")] });
    // The first try has failed and the wait before the next is told; the clock has not moved.
    for (let turns = 0; turns < 100 && recorder.of("call_failed").length === 0; turns += 1) {
      await clock.idle();
      clock.advance(0);
    }
    expect(recorder.of("call_failed").map((record) => [record.event.retried, record.event.wait])).toEqual([[true, 60_000]]);
    work.stop();
    const outcome = await clock.settle(work.done);
    expect([outcome.status, scripted.requests.length, clock.now() < 60_000]).toEqual(["stopped", 1, true]);
  });
});

describe("a request the provider refused under its own policy", () => {
  // Invented words in the shape of a provider's.
  const WORDS = "This request was blocked as it seems to violate the provider's Terms of Service. Fixture words.";
  const refused: Reply = { pieces: [{ thinking: "Fixture thought." }], end: { error: WORDS, stop: "refusal" } };

  test("is made again as it is once by default, whatever the other retry settings, then the work fails as refused, the request kept", async () => {
    const kept: unknown[] = [];
    const keep = (call: number, _messages: unknown, _opening: unknown, _tools: unknown, refusal?: unknown) => (refusal !== undefined ? (kept.push(refusal), `kept/refused-${call}.json`) : undefined);
    const terms = callTerms({ ...DEFAULT_SETTINGS, model: { ...DEFAULT_SETTINGS.model, retries: 0, retryOn: { ...DEFAULT_SETTINGS.model.retryOn, other: false } } });
    const { runner, clock, scripted, recorder } = await rigAgent(author, [refused, refused, { pieces: [{ text: "Never." }] }], { terms, keep });

    const outcome = await clock.settle(runner.start({ messages: [user("She enters the hall.")] }).done);

    expect([outcome.status, outcome.error, outcome.broke, scripted.requests.length]).toEqual(["failed", WORDS, { failure: "refused", tries: 2, connection: "connection-a" }, 2]);
    expect(recorder.of("call_failed").map((record) => [record.event.failure, record.event.tries, record.event.retries, record.event.retried, record.event.kept])).toEqual([
      ["refused", 1, 1, true, "kept/refused-1.json"],
      ["refused", 2, 1, false, "kept/refused-2.json"],
    ]);
    expect(kept).toEqual([0, 1].map(() => ({ words: WORDS, connection: "connection-a", model: scripted.model.id })));
    // The same request went again, nothing of the refused answer in it.
    expect(scripted.requests[1]?.messages).toEqual(scripted.requests[0]?.messages ?? []);
  });

  test("with its tries spent, goes on the connection for refusals, and every later call of the agent goes there", async () => {
    const clock = new FakeClock();
    const other = scriptedModel([{ pieces: [{ call: "lookup", args: { note: "hall" } }] }, { pieces: [{ text: "North." }] }], { clock, id: "model-b" });
    const lookup = tool("lookup", async () => said("The hall is north."));
    let asked = 0;
    const fallback = async () => (asked++, { model: other.model, streamFn: other.streamFn, connection: "connection-b", thinkingLevel: "off" as const });
    const { runner, scripted, recorder } = await rigAgent(author, [refused, refused], { clock, fallback, tools: [lookup] });

    const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);

    expect([outcome.status, outcome.text, asked, scripted.requests.length, other.requests.length]).toEqual(["done", "North.", 1, 2, 2]);
    expect(other.requests[0]?.messages).toEqual(scripted.requests[0]?.messages ?? []);
    expect(recorder.of("call_fallback").map((record) => record.event)).toEqual([{ kind: "call_fallback", call: 2, failure: "refused", from: { connection: "connection-a", model: scripted.model.id }, to: { connection: "connection-b", model: "model-b" } }]);
    expect(recorder.of("call_started").map((record) => record.event.connection)).toEqual(["connection-a", "connection-a", "connection-b", "connection-b"]);
  });

  test("refused there too, or with no connection to be had, the work fails as refused, counting every try", async () => {
    const clock = new FakeClock();
    const other = scriptedModel([refused, refused], { clock, id: "model-b" });
    const again = await rigAgent(author, [refused, refused], { clock, fallback: async () => ({ model: other.model, streamFn: other.streamFn, connection: "connection-b" }) });
    const twice = await clock.settle(again.runner.start({ messages: [user("Go.")] }).done);
    expect([twice.status, twice.broke]).toEqual(["failed", { failure: "refused", tries: 4, connection: "connection-b" }]);

    const gone = await rigAgent(author, [refused, refused], { fallback: async () => ({ error: "No such connection." }) });
    const ended = await gone.clock.settle(gone.runner.start({ messages: [user("Go.")] }).done);
    expect([ended.status, ended.broke?.failure]).toEqual(["failed", "refused"]);
    expect(gone.recorder.of("call_fallback").map((record) => record.event)).toEqual([{ kind: "call_fallback", call: 2, failure: "refused", from: { connection: "connection-a", model: gone.scripted.model.id }, error: "No such connection." }]);
  });
});
