// Deferred calls in the model layer (`4.111 (a), (d), (e)`): capability comes strictly from
// pi-ai's underlying provider (`fetchDeferred`), `buildBaseOptions` forwards `deferred` only when
// set, `connectionProvider` forwards `fetchDeferred`/`cancelDeferred` while keeping non-deferred and
// unsupported calls byte-identical on the wire, and poll errors keep secrets out.
import { afterEach, expect, test } from "bun:test";
import { createAssistantMessageEventStream, createModels, fauxAssistantMessage, fauxProvider, normalizeContext, type AssistantMessage, type DeferredHandle, type Message, type Model, type Api, type Provider } from "@earendil-works/pi-ai";
import { buildBaseOptions } from "@earendil-works/pi-ai/api/simple-options";
import { createProvider } from "@earendil-works/pi-ai/models";
import { kindOf } from "../../src/model/kinds";
import { supportsDeferred } from "../../src/model/provider";
import { call, chatStream, chunk, eventStream, type Rig, rig, USER } from "./support";

const ASK: Message[] = [{ role: "user", content: "Report on the tide.", timestamp: 1 }];

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

test("buildBaseOptions forwards deferred only when set and leaves it absent otherwise", () => {
  const model: Model<Api> = { id: "m1", name: "m1", api: "openai-completions", provider: "openai", baseUrl: "https://api.openai.com/v1", reasoning: false, input: ["text"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
  const context = normalizeContext({ messages: ASK });
  const omitted = buildBaseOptions(model, context, {});
  expect("deferred" in omitted).toBe(false);
  const included = buildBaseOptions(model, context, { deferred: { window: "1h" } });
  expect(included.deferred).toEqual({ window: "1h" });
});

test("supportsDeferred reads pi-ai's provider directly without a harness provider list", () => {
  const models = createModels();
  const groq = kindOf("groq");
  expect(groq).toBeDefined();
  expect(supportsDeferred(models, groq!)).toBe(false);
  const faux = fauxProvider({ provider: "groq", models: [{ id: "faux-1" }] });
  models.setProvider(faux.provider);
  expect(supportsDeferred(models, groq!)).toBe(true);
  models.setProvider(fauxProvider({ provider: "amazon-bedrock", models: [{ id: "faux-2" }] }).provider);
  expect(supportsDeferred(models, kindOf("amazon-bedrock")!)).toBe(false);
});

test("fauxProvider deferred stream, poll, and cancel flow through connectionProvider and redact poll errors", async () => {
  const faux = fauxProvider({ provider: "xai", api: "openai-responses", models: [{ id: "faux-1" }], tokenSize: { min: 1, max: 1 }, deferred: { pendingFetches: 1, pollAfterMs: 25 } });
  faux.setResponses([fauxAssistantMessage("High water at noon.")]);
  const secret = "xai-secret-value-987654321";
  const errFaux = fauxProvider({ provider: "groq", models: [{ id: "faux-2" }], tokenSize: { min: 1, max: 1 } });
  const errProvider: Provider = {
    ...errFaux.provider,
    fetchDeferred: (model) => {
      const s = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const msg: AssistantMessage = { ...fauxAssistantMessage("", { stopReason: "error", errorMessage: `Denied key ${secret}` }), model: model.id, api: model.api, provider: model.provider };
        s.push({ type: "error", reason: "error", error: msg });
        s.end(msg);
      });
      return s;
    },
  };
  r = rig({ providers: [faux.provider, errProvider] });
  const saved = await r.layer.api.save(USER, { name: "xAI", provider: "xai", auth: "key", model: "faux-1" }, secret);
  const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });

  // Submit with deferred: true — returns a deferred handle cleanly without treating it as an error or empty stop.
  const first = await call(agent, ASK, { deferred: { window: "1h" } });
  expect(first.stopReason).toBe("deferred");
  expect(first.deferred).toBeDefined();
  const handle = first.deferred as DeferredHandle;

  // Poll once through user's Models (connectionProvider.fetchDeferred) -> still deferred.
  const pi = r.layer.models!(USER);
  const pending = await pi.fetchDeferred(agent.model, handle);
  expect(pending.stopReason).toBe("deferred");

  // Second poll resolves with final message.
  const done = await pi.fetchDeferred(agent.model, handle);
  expect(done.stopReason).toBe("stop");
  expect(done.content[0]).toEqual({ type: "text", text: "High water at noon." });

  // Cancel is forwarded cleanly to the underlying provider.
  await pi.cancelDeferred(agent.model, handle);
  expect(faux.state.cancelledDeferred).toHaveLength(1);
  expect(faux.state.cancelledDeferred[0]?.id).toBe(handle.id);

  const errSaved = await r.layer.api.save(USER, { name: "Groq", provider: "groq", auth: "key", model: "faux-2" }, secret);
  const errAgent = await r.layer.agentModel({ user: USER, connectionId: errSaved.id, model: null, effort: "off" });
  const errPolled = await pi.fetchDeferred(errAgent.model, handle);
  expect(errPolled.stopReason).toBe("error");
  expect(errPolled.errorMessage).not.toContain(secret);
});

test("custom createProvider deferred fixture supports totalFromProvider billing and unpriced handling while non-supporting providers keep 0 wire bytes changed", async () => {
  let seenDeferredOption: unknown;
  const custom = createProvider({
    id: "mistral",
    name: "Mistral Deferred",
    baseUrl: "https://api.mistral.ai",
    auth: { apiKey: { name: "Key", resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key ?? "" } }) } },
    models: [{ id: "mistral-large-latest", name: "Mistral Large", api: "mistral-conversations", provider: "mistral", baseUrl: "https://api.mistral.ai", reasoning: false, input: ["text"], cost: { input: 2, output: 6, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
    api: {
      stream: () => createAssistantMessageEventStream(),
      streamSimple: (model, _ctx, opts) => {
        seenDeferredOption = opts?.deferred;
        const s = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const msg: AssistantMessage = {
            role: "assistant",
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: "deferred",
            deferred: { provider: model.provider, modelId: model.id, api: model.api, id: "batch_42", pollAfterMs: 10 },
            timestamp: 1,
          };
          s.push({ type: "done", reason: "stop", message: msg });
          s.end(msg);
        });
        return s;
      },
      fetchDeferred: (model, handle) => {
        const s = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const billed = handle.id === "batch_42";
          const msg: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text: "Completed asynchronously." }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 100,
              output: 20,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 120,
              cost: billed ? { input: 0.0001, output: 0.00006, cacheRead: 0, cacheWrite: 0, total: 0.00016, totalFromProvider: true } : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 },
            },
            stopReason: "stop",
            timestamp: 2,
          };
          s.push({ type: "done", reason: "stop", message: msg });
          s.end(msg);
        });
        return s;
      },
    },
  });

  r = rig({
    providers: [custom],
    script: () => eventStream(chatStream([chunk({ role: "assistant", content: "Immediate." }), chunk({}, "stop")])),
  });
  const mistral = await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-large-latest" }, "sk-mistral-0123456789abcdef");
  const mistralAgent = await r.layer.agentModel({ user: USER, connectionId: mistral.id, model: null, effort: "off" });
  const deferredAns = await call(mistralAgent, ASK, { deferred: { window: "24h" } });
  expect(seenDeferredOption).toEqual({ window: "24h" });
  expect(deferredAns.stopReason).toBe("deferred");

  const pi = r.layer.models!(USER);
  const billedAns = await pi.fetchDeferred(mistralAgent.model, deferredAns.deferred!);
  expect(billedAns.usage.cost.total).toBe(0.00016);
  expect(billedAns.usage.cost.totalFromProvider).toBe(true);
  const unpricedAns = await pi.fetchDeferred(mistralAgent.model, { ...deferredAns.deferred!, id: "batch_unpriced" });
  expect(unpricedAns.usage.cost.unpriced).toBe(1);

  // An unsupported provider ignores deferred and produces byte-identical wire payloads.
  const compat = await r.layer.api.save(USER, { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "served-1" });
  const compatAgent = await r.layer.agentModel({ user: USER, connectionId: compat.id, model: null, effort: "off" });
  await call(compatAgent, ASK, {});
  await call(compatAgent, ASK, { deferred: true });
  expect(r.sent).toHaveLength(2);
  expect(r.sent[1]!.text).toBe(r.sent[0]!.text);
});
