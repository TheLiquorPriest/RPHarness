// An answer its provider cut to fit (release 3.2.2's means, section 2.3): a stop at its length with
// nothing written, its request at the model's window, as Pi judges it. It leaves the live work as it
// ends, whether its request is sent again or not. Every text is invented.
import { expect, test } from "bun:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { FakeClock, rigAgent, scriptedModel, user } from "./support";

const keeper = { id: "keeper", definition: "keeper" };

test("with no point to make room, a request cut to fit ends the work too long, and the work gone on with holds nothing of the cut answer", async () => {
  const clock = new FakeClock();
  const scripted = scriptedModel([{ pieces: [], end: "length", usage: { input: 64_000, output: 0 } }, { pieces: [{ text: "Fixture: rope and tar." }] }], { clock, contextWindow: 64_000, id: "model-a" });
  const { runner } = await rigAgent(keeper, [], { clock, model: scripted.model, streamFn: scripted.streamFn });
  const first = await clock.settle(runner.start({ messages: [user("Fixture: count the crates.")] }).done);
  expect([first.status, first.broke?.failure]).toEqual(["failed", "too-long"]);
  const next = await clock.settle(runner.start({ message: "Fixture: go on." }).done);
  expect(next.status).toBe("done");
  expect(scripted.requests[1]!.messages.map((message) => message.role)).toEqual(["user", "user"]);
});

test("a request cut to fit whose tries are spent is recorded failed with its provider's own reason for the stop, where the answer gave one", async () => {
  const clock = new FakeClock();
  const scripted = scriptedModel([{ pieces: [], end: "length", usage: { input: 64_000, output: 0 } }], { clock, contextWindow: 64_000, id: "model-a" });
  // The provider's own reason for the stop, as pi-ai keeps it on the answer.
  const streamFn: typeof scripted.streamFn = async (model, context, options) => {
    const events = await scripted.streamFn(model, context, options);
    const out = createAssistantMessageEventStream();
    void (async () => {
      // The rig ends an answer cut to fit as the model layer's stream does: the failed call it is.
      for await (const event of events) out.push(event.type === "error" ? { ...event, error: { ...event.error, rawStopReason: "max_tokens" } } : event);
    })();
    return out;
  };
  const { runner, recorder } = await rigAgent(keeper, [], { clock, model: scripted.model, streamFn });
  const done = await clock.settle(runner.start({ messages: [user("Fixture: count the crates.")] }).done);
  expect([done.status, done.broke?.failure]).toEqual(["failed", "too-long"]);
  expect(recorder.of("call_failed").map((record) => [record.event.failure, record.event.retried, record.event.stop])).toEqual([["too-long", false, "max_tokens"]]);
});
