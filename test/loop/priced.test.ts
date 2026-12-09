// What an agent's run reckons a call cost where it estimates the call's tokens (its provider counted
// none): on the price of the model the call was sent to, as the model layer told it (`priced`), and
// not on the agent's own model, which a stand-in connection's model may have taken the place of.
// Everything here is invented.
import { expect, test } from "bun:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { AgentRef } from "../../src/contract";
import { AgentRunner, RunTrace } from "../../src/loop";
import type { LayerOptions } from "../../src/model/source";
import { FakeClock, scriptedModel } from "../../src/testing/rig";
import { scope, seated, terms, texts, TraceRecorder, user } from "./support";

const gm: AgentRef = { id: "gm-1", definition: "gm", parent: "lead" };

test("a call broken off with no count, sent to a model priced other than the agent's own, costs its estimated tokens at the price of the model it was sent to", async () => {
  const recorder = new TraceRecorder();
  const clock = new FakeClock(5_000);
  // The agent's own model is priced at nothing; the call goes to one priced at 3 and 15 a million. One call: the run does not make it again.
  const scripted = scriptedModel([{ pieces: [{ text: "The tide turns at the harbour wall, and the boats come in." }], end: "cut" }], { clock });
  const price = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
  const streamFn: StreamFn = (model, context, options) => {
    (options as (SimpleStreamOptions & LayerOptions) | undefined)?.heard?.({ kind: "priced", price });
    return scripted.streamFn(model, context, options);
  };
  const runner = new AgentRunner({ loop: await seated(clock), agent: gm, trace: new RunTrace(recorder, scope, "run-1", clock), model: scripted.model, streamFn, connection: "connection-a", session: "session-a", texts, terms, limits: { calls: 1 } });
  await clock.settle(runner.start({ messages: [user("Rule on the tide.")] }).done);
  const used = recorder.of("call_ended")[0]?.event;
  if (used?.kind !== "call_ended") throw new Error("no call ended");
  expect([used.usage.input > 0, used.usage.output > 0]).toEqual([true, true]);
  expect(used.usage.cost?.input).toBeCloseTo((used.usage.input * price.input) / 1e6, 12);
  expect(used.usage.cost?.output).toBeCloseTo((used.usage.output * price.output) / 1e6, 12);
});
