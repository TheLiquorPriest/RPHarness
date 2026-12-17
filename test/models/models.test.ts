// PLAN §§3,5. Invented provider responses exercise the real Pi attempt hook.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { classifyFailure, createCredentialStore, createRphModels, estimateMessageChars } from "../../src/models/index.ts";
import { ctx, seat } from "../core/session.ts";

test("credentials stay in the models port and A2 estimates learn cached input usage", async () => {
  const secrets = createCredentialStore();
  const models = createRphModels({ credentials: secrets, estimate: { imageTokens: 75 }, weight: 0.5 });
  const faux = fauxProvider({ provider: "red" });
  await secrets.modify("red", async () => ({ type: "api_key", key: "invented" }));
  models.setProvider({ ...faux.provider, auth: { apiKey: { name: "red",
    resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key } }) } } });
  assert.deepEqual(await secrets.list(), [{ providerId: "red", type: "api_key" }]);
  assert.equal((await models.getAuth("red"))?.auth.apiKey, "invented");
  assert.equal(await secrets.read("blue"), undefined);
  assert.doesNotMatch(JSON.stringify({ models, secrets }), /invented/);
  const key = "red/" + faux.models[0].id;
  const message = { role: "user" as const, content: "abcd".repeat(10), timestamp: 1 };
  const response = fauxAssistantMessage("a");
  response.usage = { ...response.usage, input: 8, cacheRead: 2, totalTokens: 10 };
  faux.setResponses([response]);
  const actual = await models.completeSimple(models.getModel("red", faux.models[0].id)!, { messages: [message] });
  assert.equal(models.unpricedTokens.get(key), actual.usage.totalTokens);
  const first = 40 / actual.usage.input;
  assert.equal(models.getModel("red", faux.models[0].id)?.estimate?.charsPerToken, first);
  models.calibration.observe(key, [message], { ...response.usage, input: 18 });
  assert.equal(models.getModel("red", faux.models[0].id)?.estimate?.charsPerToken, (first + 2) / 2);
  assert.equal(estimateMessageChars({ ...message, content: [{ type: "image", data: "", mimeType: "image/png" }] },
    models.calibration.estimate(key)), 75 * (first + 2) / 2);
});

test("D43 separates limits from refusal and D1a retries on the configured fallback", async () => {
  const failure = (errorMessage: string) => fauxAssistantMessage("", { stopReason: "error", errorMessage });
  assert.equal(classifyFailure(failure("429 insufficient_quota")), "limit");
  assert.equal(classifyFailure(failure("429 rate limit")), "rate_limit");
  assert.equal(classifyFailure(failure("reverse engineering or duplicating model outputs")), "refusal");
  assert.equal(classifyFailure(failure("context length exceeded")), "overflow");
  const fallback = { provider: "studio", modelId: "pen" };
  const session = await seat({ retry: { fallback, refusalRetries: 1 } });
  try {
    const seen: string[] = [];
    session.faux.setResponses(["a", "b", "c"].map((_, i) => (_context, _options, _state, model) => {
      seen.push(model.id);
      return i < 2 ? failure("refusal") : fauxAssistantMessage("done");
    }));
    const submission = await session.root.submit({ type: "input", content: "ink" }, ctx);
    assert.equal((await submission.wait(ctx)).status, "done");
    assert.deepEqual(seen, ["ink", "ink", "pen"]);
    assert.deepEqual((await session.root.agent(ctx)).model, fallback);
  } finally { await session.close(); }
});
