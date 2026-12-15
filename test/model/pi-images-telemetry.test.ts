// What this repository's patch gives pi-ai 1.10.0 (`patches/@earendil-works%2Fpi-ai@1.10.0.patch`): a picture call
// through `Models.generateImages` is observed as a request is, so the caller's telemetry holds a `pi.ai.request` span
// of it with its stop, its usage and its cost, a failed one with its error; and its answer is the provider's, as
// before. Tested as pi-ai tests its telemetry (a provider of the test's own, pi-telemetry's recorder in memory), so
// that a move of the pin that loses the hunk fails here. Every text and number is invented.
import { expect, test } from "bun:test";
import type { AssistantImages, ImageApi, ImageModel } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";

const PAINTER: ImageModel<ImageApi> = { type: "image", id: "painter", name: "painter", api: "rig-images", provider: "conn:9", baseUrl: "", input: ["text"], output: ["image"], cost: { input: 1, output: 30, cacheRead: 0, cacheWrite: 0 } };

/** Models whose painter answers `answer`. */
function painted(answer: AssistantImages) {
  const models = createModels();
  models.setProvider(createProvider({ id: "conn:9", name: "conn:9", auth: { apiKey: { name: "rig", resolve: async () => ({ auth: {} }) } }, models: [PAINTER], images: { "rig-images": { generateImages: async () => answer } } }));
  return models;
}

const DRAWN: AssistantImages = {
  api: "rig-images",
  provider: "conn:9",
  model: "painter",
  output: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
  responseId: "resp-1",
  usage: { input: 12, output: 1_024, cacheRead: 0, cacheWrite: 0, totalTokens: 1_036, imageOutput: 1_024, cost: { input: 0.000012, output: 0.03072, cacheRead: 0, cacheWrite: 0, total: 0.030732 } },
  stopReason: "stop",
  timestamp: 1,
};

test("a picture call is a request span of the caller's telemetry, with its stop, usage and cost, and its answer is the provider's", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const answer = await telemetry.startSpan({ name: "caller" }, (span) => painted(DRAWN).generateImages(PAINTER, { input: [{ type: "text", text: "a lighthouse at dusk" }] }, { telemetry: span }));
  expect(answer).toEqual(DRAWN);
  const request = telemetry.getSpans().find((span) => span.name === "pi.ai.request");
  expect(request?.attributes).toMatchObject({ provider: "conn:9", model: "painter", api: "rig-images", stop: "stop", "usage.input": 12, "usage.output": 1_024, "cost.total": 0.030732, "response.id": "resp-1" });
  expect(request?.status).toEqual({ status: "ok" });
  expect(telemetry.getMetrics().filter((metric) => metric.name === "pi.ai.cost").map((metric) => metric.value)).toEqual([0.030732]);
});

test("a picture call that failed, and one whose provider reported no usage, are spans with their stop and nothing spent", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const { usage: _usage, ...unreported } = DRAWN;
  await telemetry.startSpan({ name: "caller" }, (span) => painted({ ...unreported, output: [], stopReason: "error", errorMessage: "Fixture: the painter is busy." }).generateImages(PAINTER, { input: [{ type: "text", text: "a gull" }] }, { telemetry: span }));
  const request = telemetry.getSpans().find((span) => span.name === "pi.ai.request");
  expect(request?.attributes).toMatchObject({ stop: "error", "usage.input": 0, "cost.total": 0 });
  expect(request?.status).toEqual({ status: "error", error: { name: "provider_error", message: "Fixture: the painter is busy." } });
});

test("with no telemetry given, a picture call answers as before", async () => {
  expect(await painted(DRAWN).generateImages(PAINTER, { input: [{ type: "text", text: "a boat" }] })).toEqual(DRAWN);
});
