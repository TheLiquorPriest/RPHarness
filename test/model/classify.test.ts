// A rule's question classified on a connection of the user's (4.94), through pi-ai's own providers, their fetch
// scripted: the kinds that classify and their classifier models, read from pi's catalogue; what the provider receives
// (its address, the key in one header, no redirect followed, the question as given); how likely yes is, and the cost as
// OpenRouter bills it; a busy provider tried again under the user's terms, each try told; a response that answers
// nothing, billed and not tried again; what keeps a question from being put before any call (no key, a chat model, a
// provider that classifies nothing, a text past the window, a connection gone); and a provider of classifiers alone,
// offered as a kind that writes nothing, whose models are its classifiers, which no agent runs on and whose test is a
// classification; and a classification in Pi's telemetry, one model call under its connection, carrying nothing of the
// question or the text judged, through the harness's filter where it reaches a host's. Everything here is invented.

import { describe, expect, test } from "bun:test";
import { InMemoryTelemetryContext } from "@earendil-works/pi-telemetry";
import type { Provider } from "@earendil-works/pi-ai";
import { builtInProviders } from "../../src/model/kinds";
import { UnmadeCall } from "../../src/model/unmade";
import type { ClassifyEvent } from "../../src/model/classify";
import { CLASSIFIER_PART, type Rig, TEST_PROMPT, USER, bodyOf, failed, json, rig } from "./support";

const KEY = "sk-or-harbour-classify-0123456789";
const D1 = "~liquid/d1-latest";
/** A question as the harness puts one, the classifier's part's words its own. */
const ASK = { connection: "Router", model: D1, name: "fixture_question", instructions: "Fixture: is the gate open?", meansYes: "Fixture: yes, it is open.", meansNo: "Fixture: no, it is shut.", state: { text: "Fixture: the gate stands open." } };
/** The settings every try is made under here: no wait between tries. */
const GLOBAL = "calls:\n  retryWaitSeconds: 0\n";

/** System One's answer: how likely yes is, and what OpenRouter billed. */
const answered = (likely: number, cost = 0.0000009): Response => json({ id: "gen-fixture", answers: { fixture_question: { type: "noul", noul: likely } }, usage: { input_tokens: 40, output_tokens: 0, cost, is_byok: false } });

async function withRouter(r: Rig, key: string | null = KEY): Promise<void> {
  await r.layer.api.save(USER, { name: "Router", provider: "openrouter", auth: "key", model: "openai/gpt-4o" }, key);
}

describe("classify", () => {
  test("the kinds pi-ai classifies on are offered as such, and their classifier models are listed from pi's catalogue apart from the chat models", async () => {
    const r = rig();
    await withRouter(r);
    const offers = (await r.layer.api.list(USER)).providers;
    const classifying = offers.filter((p) => p.classifies).map((p) => p.id);
    for (const id of ["openai", "openrouter", "typesafe", "radius", "cloudflare-workers-ai"]) expect(classifying).toContain(id);
    expect(classifying).not.toContain("anthropic");
    const classifiers = (await r.layer.api.models(USER, null, "classifier")).map((m) => m.id);
    expect(classifiers).toContain(D1);
    expect((await r.layer.api.models(USER, null)).map((m) => m.id)).not.toContain(D1);
    await r.done();
  });

  test("a question goes to the connection's address with its key in one header, follows no redirect, is sent as given, and is answered with how likely yes is, its cost as OpenRouter billed it", async () => {
    const r = rig({ script: () => answered(0.82), global: GLOBAL });
    await withRouter(r);
    const spent: { model: string; total: number }[] = [];
    const result = await r.layer.classify!(ASK, { scope: { user: USER }, sessionId: "fixture-session", spent: (usage, model) => spent.push({ model, total: usage.cost.total }) });
    expect(result).toMatchObject({ status: "answered", connection: "Router", model: D1, probability: 0.82, tries: 1, usage: { calls: 1, input: 40, output: 0, cost: { total: 0.0000009, totalFromProvider: true } } });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.url).toBe("https://openrouter.ai/api/v1/systemone");
    expect(r.sent[0]!.redirect).toBe("error");
    expect(r.sent[0]!.headers["authorization"]).toBe(`Bearer ${KEY}`);
    expect(bodyOf(r.sent[0])).toEqual({ model: D1, state: ASK.state, questions: { fixture_question: { type: "noul", instructions: ASK.instructions, criteria: { true: ASK.meansYes, false: ASK.meansNo } } } });
    // What it spent is handed on in pi's own form, under the model it was asked of on the connection's provider.
    expect(spent).toHaveLength(1);
    expect(spent[0]!.model).toEndWith(`/${D1}`);
    expect(spent[0]!.total).toBe(0.0000009);
    await r.done();
  });

  test("a busy provider is tried again under the user's terms, each try told; pi-ai's own tries inside a request are none", async () => {
    let calls = 0;
    const r = rig({ script: () => (++calls === 1 ? failed(429, { error: { message: "slow down" } }) : answered(0.3)), global: GLOBAL });
    await withRouter(r);
    const told: ClassifyEvent[] = [];
    const result = await r.clock.settle(r.layer.classify!(ASK, { scope: { user: USER }, told: (event) => told.push(event) }));
    expect(result).toMatchObject({ status: "answered", probability: 0.3, tries: 2, usage: { calls: 2 } });
    expect(r.sent).toHaveLength(2);
    expect(told.filter((event) => event.kind === "try_failed")).toEqual([expect.objectContaining({ kind: "try_failed", connection: "Router", model: D1, status: 429, tries: 1, retried: true })]);
    await r.done();
  });

  test("a response that came whole and answered nothing is billed, counted and not tried again", async () => {
    const r = rig({ script: () => json({ answers: {}, usage: { input_tokens: 40, output_tokens: 0, cost: 0.0000009, is_byok: false } }), global: GLOBAL });
    await withRouter(r);
    const spent: number[] = [];
    const result = await r.layer.classify!(ASK, { scope: { user: USER }, spent: (usage) => spent.push(usage.cost.total) });
    expect(result).toMatchObject({ status: "failed", failure: { code: "no_answer", connection: "Router", model: D1, tries: 1 }, usage: { calls: 1, input: 40, cost: { total: 0.0000009 } } });
    expect(r.sent).toHaveLength(1);
    expect(spent).toEqual([0.0000009]);
    await r.done();
  });

  test("how likely yes is, past 0 to 1, is no answer: billed, counted, not tried again, and given back as it came", async () => {
    for (const likely of [1.5, -0.2]) {
      const r = rig({ script: () => answered(likely), global: GLOBAL });
      await withRouter(r);
      const result = await r.layer.classify!(ASK, { scope: { user: USER } });
      expect(result).toMatchObject({ status: "failed", failure: { code: "no_answer", connection: "Router", model: D1, tries: 1, probability: likely }, usage: { calls: 1, input: 40, cost: { total: 0.0000009 } } });
      expect(r.sent).toHaveLength(1);
      await r.done();
    }
  });

  test("what keeps a question from a classifier is found before any call: no key, a chat model named, a provider that classifies nothing, a text past its window, a connection gone", async () => {
    const r = rig({ script: () => answered(0.9), global: GLOBAL });
    await withRouter(r, null);
    const call = { scope: { user: USER } };
    expect(await r.layer.classify!(ASK, call)).toEqual({ status: "failed", failure: { code: "no_key", connection: "Router" }, tries: 0 });
    await withRouter(r);
    expect(await r.layer.classify!({ ...ASK, model: "openai/gpt-4o" }, call)).toEqual({ status: "failed", failure: { code: "unknown_model", connection: "Router", model: "openai/gpt-4o", apis: ["typesafe-system-one"] }, tries: 0 });
    expect(await r.layer.classifierCannot!(USER, { connection: "Router", model: "openai/gpt-4o" })).toMatchObject({ code: "unknown_model" });
    expect(await r.layer.classifierCannot!(USER, { connection: "Router", model: D1 })).toBeUndefined();
    const long = await r.layer.classify!({ ...ASK, state: { text: "x".repeat(300_000) } }, call);
    expect(long).toMatchObject({ status: "failed", failure: { code: "too_long", connection: "Router", model: D1, window: 65_536 }, tries: 0 });
    await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
    expect(await r.layer.classify!({ ...ASK, connection: "Claude" }, call)).toEqual({ status: "failed", failure: { code: "classifies_none", connection: "Claude", provider: "anthropic" }, tries: 0 });
    expect(await r.layer.classify!({ ...ASK, connection: "Gone" }, call)).toEqual({ status: "failed", failure: { code: "connection_gone", connection: "Gone" }, tries: 0 });
    expect(r.sent).toHaveLength(0);
    await r.done();
  });

  test("a provider of classifiers alone is offered as a kind that classifies and writes nothing: its classifier models are its classifiers and it has no chat models, no agent runs on it, and its test is a classification", async () => {
    const r = rig({ script: () => json({ answers: { fixture_question: { type: "noul", noul: 0.6 } }, usage: { input_tokens: 12, output_tokens: 0 } }) });
    expect((await r.layer.api.list(USER)).providers.find((p) => p.id === "typesafe")).toMatchObject({ classifies: true, writes: false, draws: false });
    const saved = await r.layer.api.save(USER, { name: "Safe", provider: "typesafe", auth: "key", model: "jev-latest" }, "ts-fixture-0123456789");
    // Its classifiers are its models under that sense alone: as chat models, with no sense given or with "chat", it has none.
    expect((await r.layer.api.models(USER, saved.id, "classifier")).map((m) => m.id)).toEqual(["jev-latest"]);
    expect({ none: await r.layer.api.models(USER, saved.id), chat: await r.layer.api.models(USER, saved.id, "chat") }).toEqual({ none: [], chat: [] });
    // Named where an agent's connection is asked, it is refused by its code.
    const refused = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null }).catch((error: unknown) => error);
    expect(refused instanceof UnmadeCall ? refused.unmade.code : refused).toBe("writes_none");
    const tested = await r.layer.api.test(USER, saved.id);
    expect(tested).toMatchObject({ ok: true, model: "jev-latest" });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(bodyOf(r.sent[0])).toEqual({ model: "jev-latest", state: { text: TEST_PROMPT }, questions: { [CLASSIFIER_PART.name]: { type: "noul", instructions: `Fixture: ${TEST_PROMPT}`, criteria: { true: CLASSIFIER_PART.meansYes, false: CLASSIFIER_PART.meansNo } } } });
    await r.done();
  });

  test("a question classified at the second try is one model call in Pi's telemetry, under its connection, with what both tries spent and nothing of the question or the text judged", async () => {
    let calls = 0;
    const r = rig({ script: () => (++calls === 1 ? failed(429, { error: { message: "slow down" } }) : answered(0.4)), global: GLOBAL });
    await withRouter(r);
    const connection = (await r.layer.api.list(USER)).connections.find((one) => one.name === "Router")!.id;
    const telemetry = new InMemoryTelemetryContext();
    const result = await r.clock.settle(telemetry.startSpan({ name: "fixture.call" }, (span) => r.layer.classify!(ASK, { scope: { user: USER }, telemetry: span })));
    expect(result).toMatchObject({ status: "answered", tries: 2 });
    const requests = telemetry.getSpans().filter((span) => span.name === "pi.ai.request");
    expect(requests.map((span) => [span.attributes["provider"], span.attributes["model"], span.attributes["stop"], span.attributes["usage.input"]])).toEqual([[`connection:${connection}`, D1, "stop", 40]]);
    const recorded = JSON.stringify({ spans: telemetry.getSpans(), metrics: telemetry.getMetrics() });
    for (const words of [ASK.instructions, ASK.meansYes, ASK.state.text]) expect(recorded).not.toContain(words);
    await r.done();
  });

  test("the test of a connection that only classifies is one model call in the host's telemetry, beneath the harness's span, through its filter, carrying nothing of what it asked", async () => {
    const telemetry = new InMemoryTelemetryContext();
    const r = rig({ script: () => json({ answers: { fixture_question: { type: "noul", noul: 0.6 } }, usage: { input_tokens: 12, output_tokens: 0 } }), telemetry });
    const saved = await r.layer.api.save(USER, { name: "Safe", provider: "typesafe", auth: "key", model: "jev-latest" }, "ts-fixture-0123456789");
    expect(await r.layer.api.test(USER, saved.id)).toMatchObject({ ok: true });
    const spans = telemetry.getSpans();
    const request = spans.find((span) => span.name === "pi.ai.request");
    expect(spans.some((parent) => parent.id === request?.parentId && parent.name === "rph.call" && parent.attributes["call.kind"] === "test")).toBe(true);
    // Only what pi-ai's schema declares of a request.
    expect(Object.keys(request?.attributes ?? {}).sort()).toEqual(["api", "cost.total", "model", "provider", "stop", "usage.cache_read", "usage.cache_write", "usage.input", "usage.output"]);
    expect(JSON.stringify({ spans, metrics: telemetry.getMetrics() })).not.toContain(TEST_PROMPT);
    await r.done();
  });

  test("a classifier newer than pi's catalogue, named with its API, is sent where its provider's catalogue classifiers of that API are, on every kind that classifies on it, as one call", async () => {
    const kinds: [provider: string, api: string, settings?: Record<string, string>][] = [
      ["typesafe", "typesafe-system-one"],
      ["opencode", "typesafe-system-one"],
      ["opencode-go", "typesafe-system-one"],
      ["vercel-ai-gateway", "typesafe-system-one"],
      ["openrouter", "typesafe-system-one"],
      ["radius", "pi-decision"],
      ["cloudflare-workers-ai", "cloudflare-workers-ai-system-one", { CLOUDFLARE_ACCOUNT_ID: "fixture-account" }],
    ];
    for (const [provider, api, settings] of kinds) {
      const r = rig({ script: () => answered(0.6), global: `${GLOBAL}  retries: 0\n  refusalRetries: 0\n` });
      const view = await r.layer.api.save(USER, { name: "Newer", provider, auth: "key", model: "", ...(settings !== undefined ? { settings } : {}) } as never, KEY);
      const listed = (await r.layer.api.models(USER, view.id, "classifier"))[0]!.id;
      const asked = (model: string) => r.layer.classify!({ ...ASK, connection: "Newer", model, api }, { scope: { user: USER } });
      await asked(listed);
      const newer = await asked("fixture-newer-1");
      expect({ provider, tries: newer.tries, calls: newer.usage?.calls, sent: r.sent.length, url: r.sent[1]?.url }).toEqual({ provider, tries: 1, calls: 1, sent: 2, url: r.sent[0]!.url });
      await r.done();
    }
  });

  test("a classifier with no address to be known, though pi's catalogue lists it, is not asked: nothing is sent, no call is counted, and the cause is the one a newer model's is", async () => {
    // TypeSafe's provider as pi gives it, but for its catalogue classifiers' addresses, emptied.
    const typesafe = builtInProviders().find((p) => p.id === "typesafe")!;
    const emptied: Provider = { ...typesafe, getAllModels: () => (typesafe.getAllModels?.() ?? []).map((m) => (m.type === "classifier" ? { ...m, baseUrl: "" } : m)) };
    const r = rig({ script: () => answered(0.6), global: GLOBAL, providers: [emptied] });
    await r.layer.api.save(USER, { name: "Safe", provider: "typesafe", auth: "key", model: "jev-latest" }, KEY);
    const result = await r.layer.classify!({ ...ASK, connection: "Safe", model: "jev-latest" }, { scope: { user: USER } });
    expect(result).toEqual({ status: "failed", failure: { code: "unknown_model", connection: "Safe", model: "jev-latest", apis: ["typesafe-system-one"] }, tries: 0 });
    expect(await r.layer.classifierCannot!(USER, { connection: "Safe", model: "jev-latest" })).toMatchObject({ code: "unknown_model" });
    expect(r.sent).toHaveLength(0);
    await r.done();
  });
});
