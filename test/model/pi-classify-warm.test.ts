// What this repository's patch gives pi-ai 1.10.0 for keeping a cache warm and for a classifier's yes-or-no question
// (`patches/@earendil-works%2Fpi-ai@1.10.0.patch`, 4.94): `evaluateCacheWarming` takes the least saving a refresh must
// be reckoned to bring and the chance of a real request while idle as options, each pi-ai's own number where absent; and
// OpenAI's Decisions API is sent a bool question's meanings joined to its instructions as the caller gave them, with no
// words of pi-ai's; and a classification through `Models.classify` is observed as a request is, as a picture call has
// been since 4.87: a `pi.ai.request` span with its stop, usage and cost, and nothing of the question or the text judged.
// Tested as pi-ai tests them (for the span, a provider of the test's own and pi-telemetry's recorder in memory), so that
// a move of the pin that loses a hunk fails here. Every name, price and text is invented.
import { expect, test } from "bun:test";
import { type Api, CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY, CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS, type ClassifierApi, type ClassifierContext, type ClassifierModel, type ClassifierResult, evaluateCacheWarming, type Model } from "@earendil-works/pi-ai";
import { classify } from "@earendil-works/pi-ai/api/openai-decisions";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";

/** A model priced at 3 dollars a million in, 15 out, 0.3 read from the cache and 3.75 written to it. */
const PRICED = { id: "fixture-chat", name: "Fixture chat", api: "anthropic-messages", provider: "fixture", baseUrl: "https://fixture.invalid", reasoning: false, input: ["text"], cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, contextWindow: 200_000, maxTokens: 8_000 } as Model<Api>;

test("with no options, a refresh is judged by pi-ai's own least saving and idle chance", () => {
  // 20,000 tokens: a miss costs 0.069 dollars more than a read, a read 0.006 and a token: about 0.063 saved, past 0.05.
  const big = evaluateCacheWarming(PRICED, 20_000, "streaming");
  expect(big.action).toBe("warm");
  expect(big.expectedSavings).toBeCloseTo(0.063 - 0.000015, 6);
  expect(evaluateCacheWarming(PRICED, 10_000, "streaming").action).toBe("stop");
  expect(evaluateCacheWarming(PRICED, 20_000, "idle").continuationProbability).toBe(CACHE_WARMING_IDLE_CONTINUATION_PROBABILITY);
  expect(CACHE_WARMING_MINIMUM_EXPECTED_SAVINGS).toBe(0.05);
});

test("the least saving given decides in place of pi-ai's", () => {
  // About 0.0315 dollars saved: short of pi-ai's 0.05, past a least of 0.01; and short of a least of 0.07 at 20,000.
  expect(evaluateCacheWarming(PRICED, 10_000, "streaming", { minimumExpectedSavings: 0.01 }).action).toBe("warm");
  expect(evaluateCacheWarming(PRICED, 20_000, "streaming", { minimumExpectedSavings: 0.07 }).action).toBe("stop");
  // A least of nothing warms wherever a read costs less than a miss.
  expect(evaluateCacheWarming(PRICED, 100, "streaming", { minimumExpectedSavings: 0 }).action).toBe("warm");
});

test("the idle chance given decides in place of pi-ai's, and a streaming request's chance stays certain", () => {
  const idle = evaluateCacheWarming(PRICED, 20_000, "idle", { idleContinuationProbability: 0.9 });
  expect(idle.continuationProbability).toBe(0.9);
  expect(idle.expectedSavings).toBeCloseTo(0.9 * idle.missCost - idle.warmCost, 9);
  expect(idle.action).toBe("warm");
  expect(evaluateCacheWarming(PRICED, 20_000, "idle").action).toBe("stop");
  expect(evaluateCacheWarming(PRICED, 20_000, "streaming", { idleContinuationProbability: 0 }).continuationProbability).toBe(1);
});

const DECIDER: ClassifierModel<"openai-decisions"> = { type: "classifier", id: "fixture-decider", name: "Fixture decider", api: "openai-decisions", provider: "openai", baseUrl: "https://fixture.invalid/v1", input: ["text"], cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32_000 };

/** One question classified through OpenAI's Decisions API on a fetch that keeps the body it was sent. */
async function sentFor(criteria: { true: string; false: string }): Promise<{ body: { questions: { type: string; name: string; instructions: string }[] }; probability: number | undefined }> {
  let body: unknown;
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return Response.json({ answers: [{ name: "q", type: "predicate", probability: 0.75 }], usage: { input_tokens: 40, output_tokens: 0 } });
  }) as typeof globalThis.fetch;
  const result = await classify(DECIDER, { state: { text: "Fixture: the gate is open." }, questions: { q: { type: "bool", instructions: "Is the gate open?", criteria } } }, { apiKey: "sk-fixture", fetch, maxRetries: 0 });
  const answer = result.answers["q"];
  return { body: body as never, probability: answer?.type === "bool" ? answer.probability : undefined };
}

test("a bool question's meanings are joined to its instructions as given, with no words of pi-ai's", async () => {
  const { body, probability } = await sentFor({ true: "Yes - it is open.", false: "No - it is shut." });
  expect(body.questions).toEqual([{ type: "predicate", name: "q", instructions: "Is the gate open?\n\nYes - it is open.\nNo - it is shut." }]);
  expect(probability).toBe(0.75);
});

test("a meaning left empty is left out, and with neither the instructions go alone", async () => {
  expect((await sentFor({ true: "Yes - it is open.", false: "" })).body.questions[0]?.instructions).toBe("Is the gate open?\n\nYes - it is open.");
  expect((await sentFor({ true: "", false: "" })).body.questions[0]?.instructions).toBe("Is the gate open?");
});

const JUDGE: ClassifierModel<ClassifierApi> = { type: "classifier", id: "fixture-judge", name: "Fixture judge", api: "rig-classify", provider: "conn:7", baseUrl: "", input: ["text"], cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32_000 };
/** A question whose words, and the text it judges, no span may carry. */
const QUESTION: ClassifierContext = { state: { text: "Fixture: the harbour gate stands open." }, questions: { gate: { type: "bool", instructions: "Fixture: is the harbour gate open?", criteria: { true: "Fixture: it is.", false: "Fixture: it is not." } } } };
const ANSWERED: ClassifierResult = {
  api: "rig-classify",
  provider: "conn:7",
  model: "fixture-judge",
  answers: { gate: { type: "bool", probability: 0.9 } },
  usage: { input: 40, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 40, cost: { input: 0.000004, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.000004 } },
  responseId: "resp-7",
  stopReason: "stop",
  timestamp: 1,
};

/** Models whose classifier answers `answer`. */
function judging(answer: ClassifierResult) {
  const models = createModels();
  models.setProvider(createProvider({ id: "conn:7", name: "conn:7", auth: { apiKey: { name: "rig", resolve: async () => ({ auth: {} }) } }, models: [JUDGE], classifiers: { "rig-classify": { classify: async () => answer } } }));
  return models;
}

test("a classification is a request span of the caller's telemetry, with its stop, usage and cost and nothing of the question or the text judged, and its answer is the provider's", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const answer = await telemetry.startSpan({ name: "caller" }, (span) => judging(ANSWERED).classify(JUDGE, QUESTION, { telemetry: span }));
  expect(answer).toEqual(ANSWERED);
  const request = telemetry.getSpans().find((span) => span.name === "pi.ai.request");
  expect(request?.attributes).toMatchObject({ provider: "conn:7", model: "fixture-judge", api: "rig-classify", stop: "stop", "usage.input": 40, "usage.output": 0, "cost.total": 0.000004, "response.id": "resp-7" });
  expect(request?.status).toEqual({ status: "ok" });
  expect(telemetry.getMetrics().filter((metric) => metric.name === "pi.ai.cost").map((metric) => metric.value)).toEqual([0.000004]);
  const recorded = JSON.stringify({ spans: telemetry.getSpans(), metrics: telemetry.getMetrics() });
  for (const words of ["harbour gate", "Fixture: it is"]) expect(recorded).not.toContain(words);
});

test("a classification that failed, and one whose provider reported no usage, are spans with their stop and nothing spent", async () => {
  const telemetry = new InMemoryTelemetryContext();
  const { usage: _usage, ...unreported } = ANSWERED;
  await telemetry.startSpan({ name: "caller" }, (span) => judging({ ...unreported, answers: {}, stopReason: "error", errorMessage: "Fixture: the judge is busy." }).classify(JUDGE, QUESTION, { telemetry: span }));
  const request = telemetry.getSpans().find((span) => span.name === "pi.ai.request");
  expect(request?.attributes).toMatchObject({ stop: "error", "usage.input": 0, "cost.total": 0 });
  expect(request?.status).toEqual({ status: "error", error: { name: "provider_error", message: "Fixture: the judge is busy." } });
});

test("with no telemetry given, a classification answers as before", async () => {
  expect(await judging(ANSWERED).classify(JUDGE, QUESTION)).toEqual(ANSWERED);
});
