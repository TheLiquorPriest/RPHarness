// Pi's verdict on a failed call (release 3.2.2's means, section 2.3): the model layer asks it once,
// of the answer as pi-ai gave it, and hands it on with what it knew of the failure (`call_facts`). The
// run takes that verdict, whatever the words it is handed then say; an answer no layer told of is
// judged by the run on its own words. Every text is invented.
import { expect, test } from "bun:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { LayerOptions } from "../../src/model/source";
import { rigAgent, scriptedModel, user } from "./support";

const author = { id: "author", definition: "author" };

/** Words the layer may hand on for a provider's overflow: a status and nothing Pi knows as one. */
const REWORDED = "400: status code (no body)";

test("a failure the model layer judged an overflow is too long, though the words it hands on say nothing of one; untold, the same words are invalid", async () => {
  for (const told of [true, false]) {
    const scripted = scriptedModel([{ pieces: [], end: { error: REWORDED } }], { id: "model-a" });
    const layer: StreamFn = (model, context, options) => {
      if (told) (options as LayerOptions | undefined)?.heard?.({ kind: "call_facts", facts: { status: 400, overflow: true } });
      return scripted.streamFn(model, context, options);
    };
    const { runner, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: layer });
    const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
    expect([told, outcome.status, outcome.broke?.failure]).toEqual([told, "failed", told ? "too-long" : "invalid"]);
  }
});

test("a failure the model layer judged no overflow is not too long, though the words it hands on read as one", async () => {
  const scripted = scriptedModel([{ pieces: [], end: { error: "prompt is too long" } }], { id: "model-a" });
  const layer: StreamFn = (model, context, options) => {
    (options as LayerOptions | undefined)?.heard?.({ kind: "call_facts", facts: { status: 400 } });
    return scripted.streamFn(model, context, options);
  };
  const { runner, clock } = await rigAgent(author, [], { model: scripted.model, streamFn: layer });
  const outcome = await clock.settle(runner.start({ messages: [user("Where is the hall?")] }).done);
  expect([outcome.status, outcome.broke?.failure]).toEqual(["failed", "invalid"]);
});
