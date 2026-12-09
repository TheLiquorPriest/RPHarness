// Pi's verdict on a failed call (release 3.2.2's means, section 2.3): the model layer asks it once,
// of the answer as pi-ai gave it, and hands it on with what it knew of the failure, on the failed answer (`FACTS`). The
// run takes that verdict, whatever the words it is handed then say; an answer no layer told of is
// judged by the run on its own words. Every text is invented.
import { expect, test } from "bun:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { type AssistantMessageEventStream, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { type FailureFacts, withFacts } from "../../src/model/failure";
import { rigAgent, scriptedModel, user } from "./support";

const author = { id: "author", definition: "author" };

/** The stream with `facts` on the answer it fails with, as the model layer ends a failed call. */
function told(stream: AssistantMessageEventStream, facts: FailureFacts): AssistantMessageEventStream {
  const out = createAssistantMessageEventStream();
  void (async () => {
    for await (const event of stream) out.push(event.type === "error" ? { ...event, error: withFacts(event.error, facts, 0) } : event);
    const result = await stream.result();
    out.end(result.stopReason === "error" ? withFacts(result, facts, 0) : result);
  })();
  return out;
}

/** Words the layer may hand on for a provider's overflow: a status and nothing Pi knows as one. */
const REWORDED = "400: status code (no body)";

test("a failure the model layer judged an overflow is too long, though the words it hands on say nothing of one; untold, the same words are invalid", async () => {
  for (const heard of [true, false]) {
    const scripted = scriptedModel([{ pieces: [], end: { error: REWORDED } }], { id: "model-a" });
    const layer: StreamFn = async (model, context, options) => {
      const stream = await scripted.streamFn(model, context, options);
      return heard ? told(stream, { status: 400, overflow: true }) : stream;
    };
    const { runner, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: layer });
    const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
    expect([heard, outcome.status, outcome.broke?.failure]).toEqual([heard, "failed", heard ? "too-long" : "invalid"]);
  }
});

test("a failure the model layer judged no overflow is not too long, though the words it hands on read as one", async () => {
  const scripted = scriptedModel([{ pieces: [], end: { error: "prompt is too long" } }], { id: "model-a" });
  const layer: StreamFn = async (model, context, options) => told(await scripted.streamFn(model, context, options), { status: 400 });
  const { runner, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: layer });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect([outcome.status, outcome.broke?.failure]).toEqual(["failed", "invalid"]);
});
