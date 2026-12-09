// A model call the layer makes for no run (a request passed through, a connection's test) where the
// host keeps telemetry: the harness opens a span of its own on the host's context (`rph.call`) and
// pi-ai's span of the call (`pi.ai.request`) is beneath it, naming the connection. Where the host keeps
// none, nothing is made and the call goes on as before. Everything here is invented.

import { afterEach, expect, test } from "bun:test";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import { type Rig, chatStream, chunk, eventStream, forever, rig, USER } from "./support";

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

const ANSWER = () => eventStream(chatStream([chunk({ role: "assistant", content: "The tide is in." }), { ...chunk({}, "stop"), usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 } }]));

/** A layer whose one connection answers every call, the host's telemetry `telemetry`. */
async function made(telemetry?: InMemoryTelemetryContext): Promise<{ r: Rig; connection: string }> {
  r = rig({ script: ANSWER, ...(telemetry !== undefined ? { telemetry } : {}) });
  const saved = await r.layer.api.save(USER, { name: "Quay", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" });
  return { r, connection: saved.id };
}

/** A request passed through on the connection, ended as it ends. */
async function passed(rig: Rig): Promise<string> {
  let said = "";
  await rig.layer.api.pass(USER, { connection: null, body: { model: "any", stream: true, messages: [{ role: "user", content: "And the tide?" }] } }, { content: (piece) => (said += piece), reasoning: () => {}, finish: () => {}, error: (e) => (said = `failed: ${e.code}`) }, forever());
  return said;
}

/** pi-ai's spans of the calls, each with its provider, and whether its parent is the harness's span of the given kind. */
function requests(telemetry: InMemoryTelemetryContext, kind: string): [unknown, boolean][] {
  const spans = telemetry.getSpans();
  return spans.filter((span) => span.name === "pi.ai.request").map((span) => [span.attributes["provider"], spans.some((parent) => parent.id === span.parentId && parent.name === "rph.call" && parent.attributes["call.kind"] === kind)]);
}

test("a request passed through is one model call in the host's telemetry, beneath the harness's span, under its connection; with no telemetry of the host's it goes as before", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const observed = await made(telemetry);
  expect(await passed(observed.r)).toBe("The tide is in.");
  expect(requests(telemetry, "pass")).toEqual([[`connection:${observed.connection}`, true]]);
  await observed.r.done();
  const bare = await made();
  expect(await passed(bare.r)).toBe("The tide is in.");
});

test("a connection's test is one model call in the host's telemetry, beneath the harness's span, under its connection; with no telemetry of the host's it goes as before", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const observed = await made(telemetry);
  expect(await observed.r.layer.api.test(USER, observed.connection)).toMatchObject({ ok: true });
  expect(requests(telemetry, "test")).toEqual([[`connection:${observed.connection}`, true]]);
  await observed.r.done();
  const bare = await made();
  expect(await bare.r.layer.api.test(USER, bare.connection)).toMatchObject({ ok: true });
});
