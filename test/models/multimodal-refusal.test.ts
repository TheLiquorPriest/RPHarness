// CONTRACT §§4,8.1. Invented Pi providers, offline wire responses and a
// disposable Pi Durable session for the actual retry and reopen path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvider, type Api, type Model, type ImageModel, type ClassifierModel } from "@earendil-works/pi-ai";
import * as images from "@earendil-works/pi-ai/api/pi-image";
import * as decisions from "@earendil-works/pi-ai/api/pi-decision";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { bool, obj } from "@earendil-works/pi-schema";
import { builtinProviders, classifyProviderFailure, createCredentialStore, createRphModels, getSupportedThinkingLevels,
  MODEL_FIELD_EXHAUSTIVENESS, RefusalReceiptDoc, resolveModelInfo, type RefusalReceipt } from "../../src/models/index.ts";
import { createInMemoryTelemetryCollector } from "../../src/telemetry/index.ts";
import { ctx, seat } from "../core/session.ts";

test("OAuth steps retain installation identity and the full credential without ambient discovery", async () => {
  const credentials = createCredentialStore();
  const models = createRphModels({ credentials });
  const provider = "offline";
  const { provider: native } = fauxProvider({ provider });
  const deviceId = crypto.randomUUID();
  const expires = Date.now() + 3600000;
  const steps: string[] = [];
  models.setProvider({ ...native, auth: {
    apiKey: { name: "offline", async resolve({ ctx, credential }) {
      assert.equal(await ctx.env("PATH"), undefined);
      assert.equal(await ctx.fileExists(import.meta.filename), false);
      return { auth: { apiKey: credential?.key }, env: credential?.env };
    } },
    oauth: { name: "offline",
      async login(interaction, options) {
        assert.equal(options?.getDeviceId?.(), deviceId);
        interaction.notify({ type: "auth_url", url: "https://example.invalid/authorize" });
        assert.equal(await interaction.prompt({ type: "select", message: "choose", options: [{ id: "a", label: "A" }] }), "a");
        interaction.notify({ type: "device_code", userCode: "code", verificationUri: "https://example.invalid/device" });
        assert.equal(await interaction.prompt({ type: "manual_code", message: "code" }), "code");
        return { type: "oauth", access: "invented-access", refresh: "invented-refresh", expires, deviceId, accountId: "user" };
      },
      async refresh() { throw new Error("unexpected_refresh"); },
      async toAuth(credential) { return { apiKey: credential.access }; },
    },
  } });
  assert.deepEqual(await models.resolveModelAuth(provider), { kind: "none" });
  await credentials.modify(provider, async () => ({ type: "api_key", env: { REGION: "local" } }));
  assert.deepEqual(await models.resolveModelAuth(provider), { kind: "env", env: { REGION: "local" } });
  await credentials.modify(provider, async () => ({ type: "api_key", key: "invented" }));
  assert.deepEqual(await models.resolveModelAuth(provider), { kind: "api_key", apiKey: "invented" });
  await models.signIns(provider, { getDeviceId: () => deviceId, notify(step) { steps.push(step.type); },
    async prompt(step) { steps.push(step.type); return step.prompt.type === "select" ? "a" : "code"; } });
  assert.deepEqual(steps, ["authorize_url", "prompt_code", "device_code", "prompt_code", "complete"]);
  assert.deepEqual(await models.resolveModelAuth(provider), { kind: "oauth", provider, accessToken: "invented-access",
    refreshToken: "invented-refresh", expiresAt: expires, accountId: "user", deviceId });
  for (const builtin of builtinProviders()) models.setProvider(builtin);
  for (const id of ["openai-codex", "anthropic", "github-copilot"]) {
    await credentials.modify(id, async () => ({ type: "oauth", access: "invented-access", refresh: "invented-refresh", expires: 0 }));
    assert((await models.getAvailable(id)).length > 0, id);
  }
  assert.doesNotMatch(JSON.stringify({ models, credentials }), /invented-access|invented-refresh/);
});

test("Pi catalog projection and structured chat classification follow the requested model", async () => {
  const telemetry = createInMemoryTelemetryCollector();
  const models = createRphModels({ telemetry, sessionId: "s", seatId: "left" });
  const faux = fauxProvider({ provider: "art", tokensPerSecond: 100000 });
  models.setProvider(faux.provider);
  const model: Model<Api> = { ...faux.getModel(), reasoning: true,
    thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, max: "max" } };
  const map: Record<keyof Model<Api>, true> = MODEL_FIELD_EXHAUSTIVENESS;
  assert(Object.keys(model).every(key => Object.hasOwn(map, key)));
  const info = resolveModelInfo(model);
  assert.deepEqual(info.efforts, getSupportedThinkingLevels(model));
  assert.equal(info.defaultEffort, "high");
  assert.deepEqual([info.contextWindow, info.maxTokens, info.reasoning, info.supportsImages, info.supportsAudio,
    info.supportsVideo, info.cost], [model.contextWindow, model.maxTokens, true, true, false, false, model.cost]);
  const request = { schema: obj({ active: bool() }), context: { messages: [] } };
  faux.setResponses([(_context, options) => {
    assert.equal(options?.reasoning, "high");
    return fauxAssistantMessage('{"active":true}');
  }, fauxAssistantMessage('{"active":"true"}'),
    fauxAssistantMessage(fauxToolCall("judge", { active: false }), { stopReason: "toolUse" })]);
  const result = await models.classify(model, request, { reasoning: "low" });
  const active: boolean = result.output.active;
  assert(active && result.usage.output > 0);
  await assert.rejects(models.classify(model, request), /invalid_classification_output/);
  const judged = await models.classify(model, { ...request, tool: { name: "judge", description: "Judge" } });
  assert.equal(judged.output.active, false);
  assert.deepEqual(telemetry.getSpans().map(s => s.attributes.effort), ["high", "high", "high"]);
});

test("configured embeddings and native Pi decision and image dispatch share auth and terminal usage", async () => {
  const telemetry = createInMemoryTelemetryCollector();
  const credentials = createCredentialStore();
  const provider = "pictures";
  await credentials.modify(provider, async () => ({ type: "api_key", key: "invented-key" }));
  const models = createRphModels({ credentials, telemetry, sessionId: "album", seatId: "artist" });
  const base = { ...fauxProvider({ provider }).getModel(), baseUrl: "https://example.invalid/" };
  const image: ImageModel<string> = { ...base, type: "image", api: "pi-image", output: ["image"] };
  const classifier: ClassifierModel<string> = { ...base, type: "classifier", api: "pi-decision" };
  const native = createProvider({ id: provider, models: [image, classifier],
    auth: { apiKey: { name: "key", resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key } }) } },
    images: { "pi-image": images }, classifiers: { "pi-decision": decisions } });
  const usage = { ...fauxAssistantMessage("").usage, input: 5, output: 1, cacheRead: 3, cacheWrite: 2, totalTokens: 11,
    cost: { input: 0.2, output: 0.1, cacheRead: 0, cacheWrite: 0, total: 0.3, totalFromProvider: true } };
  models.setProvider({ ...native, async embed(model, input, opts) {
    assert.equal(opts.auth.apiKey, "invented-key");
    assert.equal(model.id, "vector");
    assert.deepEqual(input, ["invented prose"]);
    return { embeddings: [[1, 2]], usage };
  } });
  const embedding = { ...base, id: "vector" };
  assert.deepEqual((await models.embed(embedding, ["invented prose"], { dimensions: 2 })).embeddings, [[1, 2]]);
  await assert.rejects(models.embed(embedding, ["invented prose"], { dimensions: 3 }), /invalid_embeddings/);
  const output = [{ type: "image", mimeType: "image/png", data: "YWJj" }];
  const answers = { active: { type: "bool", probability: 0.75 } };
  const offline = Object.assign(async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer invented-key");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, base.id);
    if (String(url).endsWith("/image")) {
      assert.equal(body.options.size, "1K");
      return Response.json({ output, usage });
    }
    assert.equal(body.context.questions.active.type, "bool");
    return Response.json({ answers, usage });
  }, { preconnect: fetch.preconnect });
  assert.deepEqual((await models.generateImages(image, { input: [{ type: "text", text: "invented prose" }] },
    { fetch: offline, size: "1K" })).output, output);
  assert.deepEqual((await models.classify(classifier, { state: {}, questions: {
    active: { type: "bool", instructions: "Check", criteria: { true: "yes", false: "no" } },
  } }, { fetch: offline })).answers, answers);
  const spans = telemetry.getSpans();
  assert.deepEqual(spans.map(s => s.attributes.stopReason), ["stop", "error", "stop", "stop"]);
  for (const span of spans.filter(s => s.attributes.stopReason === "stop")) {
    assert.equal(span.name, "rph.model.call");
    assert.deepEqual(span.attributes, { provider, sessionId: "album", seatId: "artist",
      modelId: span === spans[0] ? "vector" : base.id, effort: "off", stopReason: "stop",
      inputTokens: 5, outputTokens: 1, cacheReadTokens: 3, cacheWriteTokens: 2, costUsd: 0.3,
      durationMs: span.attributes.durationMs });
  }
  assert.doesNotMatch(JSON.stringify(spans), /invented|YWJj|authorization/);
});

test("stream events, deferred polling and cancellation reach Pi once each", async () => {
  const telemetry = createInMemoryTelemetryCollector();
  const models = createRphModels({ telemetry });
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  const model = faux.getModel();
  models.setProvider(faux.provider);
  faux.setResponses(["immediate", "later", "cancel"].map(s => fauxAssistantMessage(s)));
  const stream = models.stream(model, { messages: [] });
  const events = [];
  for await (const event of stream) events.push(event.type);
  assert.equal(events.at(-1), "done");
  const submit = async () => {
    const reply = await models.streamSimple(model, { messages: [] }, { deferred: true }).result();
    assert.equal(telemetry.getSpans().at(-1)?.attributes.stopReason, "deferred");
    return reply.deferred!;
  };
  assert.equal((await models.streamDeferred(model, await submit()).result()).stopReason, "stop");
  const handle = await submit();
  await models.cancelDeferred(model, handle);
  assert.deepEqual(faux.state.cancelledDeferred, [handle]);
  assert.deepEqual(telemetry.getSpans().map(s => s.attributes.stopReason), ["stop", "deferred", "stop", "deferred", "stop"]);
  assert(!JSON.stringify(telemetry.getSpans()).includes(handle.id));
});

test("failure reasons preserve Pi overflow, quota and cancellation semantics", () => {
  assert.equal(classifyProviderFailure({ status: 403, code: "content_filter" }), "policy_refusal");
  assert.equal(classifyProviderFailure({ status: 429 }, "Too many requests"), "rate_limited");
  assert.equal(classifyProviderFailure(new Error("401 token expired")), "auth_expired");
  assert.equal(classifyProviderFailure("context_length_exceeded"), "context_overflow");
  assert.equal(classifyProviderFailure({ code: "ECONNRESET" }), "transient_network");
  assert.equal(classifyProviderFailure("unknown"), "other");
  assert.equal(classifyProviderFailure("429 insufficient_quota"), "other");
  assert.equal(classifyProviderFailure(fauxAssistantMessage("", { stopReason: "aborted", errorMessage: "refusal" })), "other");
});

test("refusal and rate-limit fallback store distinct conversation receipts without transport credentials", async () => {
  const receipts: [RefusalReceipt, string][] = [];
  const session = await seat({ retry: { fallback: { provider: "studio", modelId: "pen" },
    onReceipt(receipt, key) { receipts.push([receipt, key]); } } });
  try {
    const errors = ["request refused", "429 rate limit"];
    for (const error of errors) {
      await session.root.configure({ model: { provider: "studio", modelId: "ink" } }, ctx);
      session.faux.setResponses([async (context, opts, _state, model) => {
        if (error === errors[1]) await opts?.onPayload?.({ messages: context.messages, authorization: "invented-private",
          headers: { Cookie: "invented-private" }, nested: { refresh_token: "invented-private" } }, model);
        return fauxAssistantMessage("", { stopReason: "error", errorMessage: error + " Bearer invented-private" });
      }, fauxAssistantMessage("accepted")]);
      const submission = await session.root.submit({ type: "input", content: "invented input" }, ctx);
      assert.equal((await submission.wait(ctx)).status, "done");
      assert.equal((await session.root.agent(ctx)).model?.modelId, "pen");
    }
    assert.deepEqual(receipts.map(([r]) => r.reason), ["policy_refusal", "rate_limited"]);
    const { root, harness } = await session.reopen();
    for (const [receipt, key] of receipts) {
      assert.deepEqual(await harness.snapshot(RefusalReceiptDoc, root.id, key, ctx), receipt);
      assert.deepEqual([receipt.provider, receipt.modelId, receipt.fallbackProvider, receipt.fallbackModelId, receipt.attempt],
        ["studio", "ink", "studio", "pen", 1]);
      assert.match(JSON.stringify(receipt.preservedRequest), /invented input/);
      assert.doesNotMatch(JSON.stringify(receipt), /invented-private/);
    }
  } finally { await session.close(); }
});
