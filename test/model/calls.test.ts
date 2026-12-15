// What a call sends its provider: the room it may write in (its thinking within it), the effort as
// the provider takes it (`off` none; a level as pi-ai's, or the nearest the model takes; `auto` and
// `inherit` the connection's own, else the provider's default), the sampling parameters the
// provider takes and none it would refuse, one tool per answer when the connection asks it, and the
// prompt cache as `calls.cacheRetention` says. And what a failed call says: the provider's words with
// the status first, never a key or a header's value the layer holds, cut to `calls.maxFailureChars`, and
// what to do when the connection can't be used; pi-ai never tries again on its own, and the layer
// tries again as the connection or `calls.retries` says, after `calls.retryWaitSeconds`, doubling.

import { afterEach, describe, expect, test } from "bun:test";
import type { AssistantMessage, Message, Provider, SimpleStreamOptions, Tool } from "@earendil-works/pi-ai";
import { type FailureFacts, factsOn, FACTS } from "../../src/model/failure";
import { isContextOverflow, normalizeContext } from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import type { ConnectionInput, UserScope } from "../../src/contract";
import type { LayerEvent, LayerOptions, ModelEffort } from "../../src/model";
import { callFetch } from "../../src/model/call";
import { promptTokens } from "../../src/model/tokens";
import type { Rig, Script } from "./support";
import { anthropicStream, anthropicTurn, bodyOf, call, chatStream, chunk, eventStream, failed, MemoryStore, rig, textOf, USER } from "./support";

const ANTHROPIC_KEY = "sk-ant-api03-Ilse0123456789abcdefOkoro";
const SERVER_KEY = "sk-proxy-0123456789abcdefghijklmnop";
const LOOKUP: Tool = { name: "lookup", description: "Looks a thing up.", parameters: { type: "object", properties: { what: { type: "string" } } } };
/** Every sampling parameter, as a preset sets them: `temperature` apart, as pi's loop passes it. */
const EVERY: SimpleStreamOptions = { temperature: 0.7, samplingParams: { top_p: 0.9, top_k: 40, min_p: 0.05, frequency_penalty: 0.3, presence_penalty: 0.2, repetition_penalty: 1.1, seed: 7, stop: ["THE END"] } };
const ASK: Message[] = [
  { role: "system", content: "You narrate a harbour town.", toolsAdded: [LOOKUP], timestamp: 1 },
  { role: "user", content: "Where is Ilse?", timestamp: 1 },
];

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** The body a call on a connection sent, the agent asking `effort`, the call asking `options`, the settings as `global` sets them. */
async function bodyFor(script: Script, connection: ConnectionInput, key: string | undefined, effort: ModelEffort | undefined, options: SimpleStreamOptions = {}, global?: string): Promise<Record<string, unknown>> {
  r = rig({ script, ...(global !== undefined ? { global } : {}) });
  const saved = await r.layer.api.save(USER, connection, key);
  const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, ...(effort !== undefined ? { effort } : {}) });
  const answer = await call(agent, ASK, { ...options, ...(agent.thinkingLevel !== "off" ? { reasoning: agent.thinkingLevel } : {}) });
  expect(answer.errorMessage).toBeUndefined();
  return bodyOf(r.sent[0]);
}

const anthropicAnswer: Script = () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." })));
const claude = (model: string, more: Partial<ConnectionInput> = {}): ConnectionInput => ({ name: "Claude", provider: "anthropic", auth: "key", model, ...more });

describe("an Anthropic call", () => {
  test("with reasoning off takes the sampling Anthropic has, in its names, and none it hasn't; one tool per answer where the connection asks it", async () => {
    const body = await bodyFor(anthropicAnswer, claude("claude-sonnet-4-5", { serialTools: true }), ANTHROPIC_KEY, "off", { ...EVERY, maxTokens: 3000 });
    expect(body).toMatchObject({ model: "claude-sonnet-4-5", max_tokens: 3000, temperature: 0.7, top_p: 0.9, top_k: 40, stop_sequences: ["THE END"], thinking: { type: "disabled" }, tool_choice: { type: "auto", disable_parallel_tool_use: true } });
    for (const refused of ["min_p", "frequency_penalty", "presence_penalty", "repetition_penalty", "seed", "stop"]) expect(Object.keys(body)).not.toContain(refused);
    expect((body.tools as { name: string }[]).map((t) => t.name)).toEqual(["lookup"]);
  });

  test("that thinks to a budget keeps its thinking within the room it was given, and drops what thinking refuses", async () => {
    const body = await bodyFor(anthropicAnswer, claude("claude-sonnet-4-5"), ANTHROPIC_KEY, "high", { ...EVERY, maxTokens: 20_000 });
    expect(body.max_tokens).toBe(20_000);
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 16_384, display: "summarized" });
    for (const refused of ["temperature", "top_p", "top_k"]) expect(Object.keys(body)).not.toContain(refused);
    expect(body.stop_sequences).toEqual(["THE END"]);
  });

  test("on a model that chooses how long to think takes the level asked, or the nearest it has", async () => {
    expect((await bodyFor(anthropicAnswer, claude("claude-opus-4-7"), ANTHROPIC_KEY, "xhigh")).output_config).toEqual({ effort: "xhigh" });
    await r?.done();
    // claude-sonnet-4-6 has no `xhigh`: the nearest level it has is asked for.
    expect(await bodyFor(anthropicAnswer, claude("claude-sonnet-4-6"), ANTHROPIC_KEY, "xhigh")).toMatchObject({ thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "max" } });
  });

  test("`auto` and `inherit` take the connection's own effort, and with none the provider's default: no word of thinking at all", async () => {
    expect((await bodyFor(anthropicAnswer, claude("claude-opus-4-7", { effort: "low" }), ANTHROPIC_KEY, "auto")).output_config).toEqual({ effort: "low" });
    await r?.done();
    expect((await bodyFor(anthropicAnswer, claude("claude-opus-4-7", { effort: "low" }), ANTHROPIC_KEY, "inherit")).output_config).toEqual({ effort: "low" });
    await r?.done();
    const plain = await bodyFor(anthropicAnswer, claude("claude-opus-4-7"), ANTHROPIC_KEY, undefined);
    expect(Object.keys(plain)).not.toContain("thinking");
    expect(Object.keys(plain)).not.toContain("output_config");
  });

  test("a call and a passed request carry the retention the setting gives, whatever the loop asks", async () => {
    const marks = (body: Record<string, unknown>): unknown => (body.system as { cache_control?: unknown }[])[0]?.cache_control;
    // Short where nothing is set, pi-ai's own default, even where the loop asks for another.
    expect(marks(await bodyFor(anthropicAnswer, claude("claude-sonnet-4-5"), ANTHROPIC_KEY, "off", { cacheRetention: "long" }))).toEqual({ type: "ephemeral" });
    await r?.done();
    expect(marks(await bodyFor(anthropicAnswer, claude("claude-sonnet-4-5"), ANTHROPIC_KEY, "off", {}, "calls:\n  cacheRetention: long\n"))).toEqual({ type: "ephemeral", ttl: "1h" });
    await r?.done();
    const none = await bodyFor(anthropicAnswer, claude("claude-sonnet-4-5"), ANTHROPIC_KEY, "off", { cacheRetention: "long" }, "calls:\n  cacheRetention: none\n");
    expect(JSON.stringify(none)).not.toContain("cache_control");
    await r?.done();
    // A request passed through keeps a prompt as the setting says, and as it says from the next request on.
    const made = rig({ script: anthropicAnswer, global: "calls:\n  cacheRetention: long\n" });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const passed = async (): Promise<Record<string, unknown>> => {
      let ended = "";
      await made.layer.api.pass(USER, { connection: saved.id, body: { messages: [{ role: "system", content: "You summarize harbour gossip." }, { role: "user", content: "What happened at the mill?" }], max_tokens: 64 } }, { content: () => undefined, reasoning: () => undefined, finish: () => (ended = "finished"), error: (e) => (ended = e.code) }, new AbortController().signal);
      expect(ended).toBe("finished");
      return bodyOf(made.sent.at(-1));
    };
    expect(marks(await passed())).toEqual({ type: "ephemeral", ttl: "1h" });
    made.configs.global = "calls:\n  cacheRetention: none\n";
    expect(JSON.stringify(await passed())).not.toContain("cache_control");
  });
});

describe("a chat-completions call", () => {
  const chatAnswer: Script = () => eventStream(chatStream([chunk({ role: "assistant", content: "At the quay." }), chunk({}, "stop")]));

  test("to an OpenAI-compatible server takes every sampling parameter, and asks one tool per answer where the connection asks it", async () => {
    const body = await bodyFor(chatAnswer, { name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model", serialTools: true }, SERVER_KEY, "medium", EVERY);
    expect(r?.sent[0]?.url).toBe("http://127.0.0.1:8080/v1/chat/completions");
    expect(body).toMatchObject({ model: "served-model", temperature: 0.7, top_p: 0.9, top_k: 40, min_p: 0.05, frequency_penalty: 0.3, presence_penalty: 0.2, repetition_penalty: 1.1, seed: 7, stop: ["THE END"], parallel_tool_calls: false, reasoning_effort: "medium" });
  });

  test("to Groq leaves out what Groq refuses", async () => {
    const body = await bodyFor(chatAnswer, { name: "Groq", provider: "groq", auth: "key", model: "llama-3.3-70b-versatile" }, "gsk_0123456789abcdefghij", "off", EVERY);
    expect(body).toMatchObject({ temperature: 0.7, top_p: 0.9, frequency_penalty: 0.3, presence_penalty: 0.2, seed: 7, stop: ["THE END"] });
    for (const refused of ["top_k", "min_p", "repetition_penalty"]) expect(Object.keys(body)).not.toContain(refused);
  });

  test("leaves nothing listening on its caller's signal once it has ended, so a run's signal, which outlives its calls, keeps none of them", async () => {
    r = rig({ script: chatAnswer });
    const saved = await r.layer.api.save(USER, { name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" }, SERVER_KEY);
    const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    // Every listener for "abort" put on a signal while the calls go, less those taken off; one on a signal that ended has done its work.
    const listening = new Set<{ signal: AbortSignal; listener: unknown }>();
    const { addEventListener: add, removeEventListener: remove } = AbortSignal.prototype;
    AbortSignal.prototype.addEventListener = function (this: AbortSignal, type: string, listener: unknown, ...rest: unknown[]) {
      if (type === "abort") listening.add({ signal: this, listener });
      return (add as (...a: unknown[]) => void).call(this, type, listener, ...rest);
    } as typeof add;
    AbortSignal.prototype.removeEventListener = function (this: AbortSignal, type: string, listener: unknown, ...rest: unknown[]) {
      for (const held of listening) if (type === "abort" && held.signal === this && held.listener === listener) listening.delete(held);
      return (remove as (...a: unknown[]) => void).call(this, type, listener, ...rest);
    } as typeof remove;
    try {
      const run = new AbortController();
      for (let i = 0; i < 3; i++) expect((await call(agent, ASK, { signal: run.signal })).errorMessage).toBeUndefined();
      expect([...listening].filter((held) => !held.signal.aborted).map((held) => String(held.listener))).toEqual([]);
    } finally {
      AbortSignal.prototype.addEventListener = add;
      AbortSignal.prototype.removeEventListener = remove;
    }
  });
});

/** The words a call on an Anthropic connection ends in when its API answers as `script` does, the settings as `global` sets them, the rig's clock run through every wait. */
async function anthropicFailure(script: Script, global?: string): Promise<string> {
  const made = rig({ script, ...(global !== undefined ? { global } : {}) });
  r = made;
  const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
  const answer = await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK));
  expect(answer.stopReason).toBe("error");
  return answer.errorMessage ?? "";
}

/** The words a call on an OpenAI-compatible server, sent with `headers`, ends in when it answers as `script` does, the rig's clock run through every wait. */
async function serverFailure(script: Script, headers?: Record<string, string>): Promise<string> {
  const made = rig({ script });
  r = made;
  const saved = await made.layer.api.save(USER, { name: "Proxy", provider: "openai-compatible", auth: "key", baseUrl: "https://proxy.example.com/v1", model: "served-model", ...(headers ? { headers } : {}) }, SERVER_KEY);
  const answer = await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK));
  expect(answer.stopReason).toBe("error");
  return answer.errorMessage ?? "";
}

/** A stream that sends `head` and then breaks as a socket closing does. */
function brokenStream(head: string, why: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(head));
      controller.error(new Error(why));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const STARTED = anthropicStream(anthropicTurn({ text: "The mill" }).slice(0, 3));

describe("a failed call", () => {
  test("leads with the provider's status, then its own words and their kind", async () => {
    expect(await anthropicFailure(() => failed(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }))).toBe("529: Overloaded (overloaded_error)");
    await r?.done();
    expect(await serverFailure(() => failed(429, { error: { message: "You exceeded your current quota, please check your plan and billing details.", type: "insufficient_quota", code: "insufficient_quota" } }))).toBe("429: You exceeded your current quota, please check your plan and billing details. (insufficient_quota)");
  });

  test("says how a stream ended early or dropped in the middle: never made again here once something of its answer came, and made again as a broken connection when it dropped before", async () => {
    expect(await anthropicFailure(() => eventStream(STARTED))).toContain("stream ended");
    expect(r?.sent.length).toBe(1);
    await r?.done();
    // The socket closed before any piece of the answer was read.
    expect(await anthropicFailure(() => brokenStream(STARTED, "The socket connection was closed unexpectedly."))).toContain("The connection was closed or reset");
    expect(r?.sent.length).toBe(3);
  });
});

describe("a call that failed before any piece of its answer came", () => {
  const rateLimited = (): Response => failed(429, { type: "error", error: { type: "rate_limit_error", message: "Rate limited" } });

  test("a 429, then a good answer: one answer, begun once, from the second request, a second after the first", async () => {
    const made = rig({ script: (_sent, index) => (index === 0 ? rateLimited() : eventStream(anthropicStream(anthropicTurn({ text: "At the quay." })))) });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    const began = made.clock.now();
    const { kinds, answer } = await made.clock.settle(
      (async () => {
        const stream = await agent.streamFn(agent.model, normalizeContext({ messages: ASK }), {});
        const seen: string[] = [];
        for await (const event of stream) seen.push(event.type);
        return { kinds: seen, answer: await stream.result() };
      })(),
    );
    expect([answer.stopReason, answer.content]).toEqual(["stop", [{ type: "text", text: "At the quay." }]]);
    expect(kinds.filter((k) => k === "start").length).toBe(1);
    expect(made.sent.length).toBe(2);
    expect(made.clock.now() - began).toBe(1_000);
  });

  test("a server out of reach, a 5xx, a 429: made again as many times as the connection says, 2 when it says nothing, each wait twice the last", async () => {
    expect(await anthropicFailure(() => failed(503, { type: "error", error: { type: "api_error", message: "Service Unavailable" } }))).toBe("503: Service Unavailable (api_error)");
    expect([r?.sent.length, (r?.clock.now() ?? 0) - 1_000_000]).toEqual([3, 3_000]);
    await r?.done();
    await anthropicFailure(() => {
      throw new TypeError("Unable to connect. Is the computer able to access the url?");
    });
    expect(r?.sent.length).toBe(3);
    await r?.done();
    const made = rig({ script: rateLimited });
    r = made;
    const once = await made.layer.api.save(USER, claude("claude-sonnet-4-5", { retries: 1 }), ANTHROPIC_KEY);
    const never = await made.layer.api.save(USER, claude("claude-sonnet-4-5", { retries: 0 }), ANTHROPIC_KEY);
    for (const id of [once.id, never.id]) await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: id, model: null, effort: "off" }), ASK));
    expect(made.sent.length).toBe(2 + 1);
  });

  test("a call that failed before anything came waits the set first wait, then twice it, and is made again as many times as its connection says, or as calls.retries says where it says nothing", async () => {
    const at: number[] = [];
    const made: Rig = rig({
      script: () => {
        at.push(made.clock.now());
        return rateLimited();
      },
      global: "calls:\n  retryWaitSeconds: 3\n  retries: 3\n",
    });
    r = made;
    const unsaid = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: unsaid.id, model: null, effort: "off" }), ASK));
    // Three tries again, after 3, 6 and 12 seconds.
    expect(at.map((t) => t - at[0]!)).toEqual([0, 3_000, 9_000, 21_000]);
    // A connection's own count stands over the setting.
    at.length = 0;
    const once = await made.layer.api.save(USER, claude("claude-sonnet-4-5", { name: "Claude once", retries: 1 }), ANTHROPIC_KEY);
    await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: once.id, model: null, effort: "off" }), ASK));
    expect(at.map((t) => t - at[0]!)).toEqual([0, 3_000]);
    // Changed in the file, the setting holds from the next call.
    at.length = 0;
    made.configs.global = "calls:\n  retryWaitSeconds: 0\n  retries: 1\n";
    await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: unsaid.id, model: null, effort: "off" }), ASK));
    expect(at.map((t) => t - at[0]!)).toEqual([0, 0]);
  });

  test("a refusal that no second try changes is never made again, nor is a call stopped while it waits", async () => {
    await anthropicFailure(() => failed(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
    expect(r?.sent.length).toBe(1);
    await r?.done();
    const made = rig({ script: rateLimited });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const stop = new AbortController();
    const calling = call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { signal: stop.signal });
    await made.clock.idle();
    expect(made.clock.pending).toBe(1);
    stop.abort(new Error("The reply was stopped."));
    expect([(await calling).stopReason, (await calling).errorMessage]).toEqual(["aborted", "The reply was stopped."]);
    expect([made.sent.length, made.clock.pending]).toEqual([1, 0]);
  });

  test("Pi's verdict is asked of the answer as pi-ai gave it, before its words are cut, and handed on with the facts: an overflow phrase past the cut still makes it too long", async () => {
    // Some 2,500 characters of a provider's notes before the phrase: past the 2,000 the layer keeps of failure words.
    const message = `${"Fixture provider notes. ".repeat(105)}This endpoint's maximum context length is 128000 tokens.`;
    const made = rig({ script: () => failed(400, { error: { message, code: 400 } }) });
    r = made;
    const saved = await made.layer.api.save(USER, { name: "Proxy", provider: "openai-compatible", auth: "key", baseUrl: "https://proxy.example.com/v1", model: "served-model" }, SERVER_KEY);
    const heard: LayerEvent[] = [];
    const options: SimpleStreamOptions & LayerOptions = { retries: 0, heard: (event) => heard.push(event) };
    const answer = await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, options));
    // The words the run is handed are cut before the phrase: judged on them, it would be no overflow.
    expect(answer.errorMessage ?? "").not.toContain("maximum context length");
    expect(isContextOverflow(answer)).toBe(false);
    expect(factsOn(answer)).toEqual({ status: 400, overflow: true });
  });

  test("a refusal's category, which pi-ai's answer does not carry, is read from Anthropic's own events and handed on with the facts; one that names none hands on none", async () => {
    for (const category of ["fixture", null]) {
      const events = [
        { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 1 } } },
        { type: "message_delta", delta: { stop_reason: "refusal", stop_details: { type: "refusal", category, explanation: "Fixture words." } }, usage: { output_tokens: 3 } },
        { type: "message_stop" },
      ];
      const made = rig({ script: () => eventStream(anthropicStream(events)) });
      r = made;
      const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
      const heard: LayerEvent[] = [];
      const options: SimpleStreamOptions & LayerOptions = { retries: 0, heard: (event) => heard.push(event) };
      const answer = await made.clock.settle(call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, options));
      expect(factsOn(answer)).toEqual({ status: 200, stop: "refusal", ...(category !== null ? { category } : {}) });
      await made.done();
      r = undefined;
    }
  });

  test("a 5xx or a 429 whose words Pi calls an overflow is a request too long for its model: never made again here", async () => {
    for (const status of [500, 429]) {
      await anthropicFailure(() => failed(status, { type: "error", error: { type: "api_error", message: "prompt is too long: 210000 tokens > 200000 maximum" } }));
      expect([status, r?.sent.length]).toEqual([status, 1]);
      await r?.done();
    }
  });

  test("a provider's asked wait (Retry-After) is waited for, up to the longest wait, where the settings keep to it; a run that makes its calls again itself has the call made once, and is told what broke it", async () => {
    let status = 429;
    const asked = (): Response => new Response(JSON.stringify({ type: "error", error: { type: status === 429 ? "rate_limit_error" : "overloaded_error", message: status === 429 ? "Rate limited" : "Service unavailable" } }), { status, headers: { "content-type": "application/json", "retry-after": "7" } });
    const at: number[] = [];
    let failing = 0;
    const made: Rig = rig({
      script: () => {
        at.push(made.clock.now());
        if (failing === 0) return eventStream(anthropicStream(anthropicTurn({ text: "At the quay." })));
        failing -= 1;
        return asked();
      },
    });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    let last: AssistantMessage | undefined;
    const sent = async (options: SimpleStreamOptions = {}): Promise<number[]> => {
      at.length = 0;
      failing = 1;
      last = await made.clock.settle(call(agent, ASK, options));
      return at.map((t) => t - at[0]!);
    };
    expect(await sent()).toEqual([0, 7_000]);
    // On a 503/overloaded response, Retry-After longer than maxRetryWaitSeconds is clamped to maxRetryWaitSeconds.
    status = 503;
    made.configs.global = "calls:\n  maxRetryWaitSeconds: 3\n";
    expect(await sent()).toEqual([0, 3_000]);
    status = 429;
    made.configs.global = "calls:\n  retryWaitAsAsked: false\n";
    expect(await sent()).toEqual([0, 1_000]);
    // Its kind switched off, it is never made again.
    made.configs.global = "calls:\n  retryOn:\n    overloaded: false\n";
    expect(await sent()).toEqual([0]);
    made.configs.global = "";
    const heard: LayerEvent[] = [];
    const once: SimpleStreamOptions & LayerOptions = { retries: 0, heard: (event) => heard.push(event) };
    expect(await sent(once)).toEqual([0]);
    expect(heard.filter((event) => event.kind !== "cache" && event.kind !== "priced")).toEqual([]);
    expect(last === undefined ? undefined : factsOn(last)).toEqual({ status: 429, asked: 7_000 });
  });

  test("long-Retry-After 429 triggers shared per-connection cooldown circuit breaker, fast-failing sibling calls with 0 network spam, bypassing on credential change, and evicting on expiry", async () => {
    const LONG_WAIT_SECONDS = 2209;
    let mode: "quota" | "ok" = "quota";
    let requests = 0;
    const made: Rig = rig({
      script: () => {
        requests += 1;
        if (mode === "quota") {
          return new Response(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit. Please try again later." } }), {
            status: 429,
            headers: { "content-type": "application/json", "retry-after": String(LONG_WAIT_SECONDS) },
          });
        }
        return eventStream(anthropicStream(anthropicTurn({ text: "Harbour clear." })));
      },
    });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });

    // First call hits network once, classifies as credit (no retries), and arms the shared cooldown.
    const first = await made.clock.settle(call(agent, ASK));
    expect(first.stopReason).toBe("error");
    expect(first.errorMessage).toContain("exceed your account's rate limit");
    expect(requests).toBe(1);
    expect(factsOn(first)).toMatchObject({ status: 429, asked: LONG_WAIT_SECONDS * 1_000 });

    // 5 sibling calls on the same (user, connection, credential) fail fast with 0 network requests and call_unmade.
    made.clock.advance(5_000);
    for (let i = 0; i < 5; i += 1) {
      const sibling = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
      const heard: LayerEvent[] = [];
      const fast = await made.clock.settle(call(sibling, ASK, { heard: (event) => heard.push(event) } as SimpleStreamOptions & LayerOptions));
      expect(fast.stopReason).toBe("error");
      expect(fast.errorMessage).toContain("exceed your account's rate limit");
      expect(factsOn(fast)).toMatchObject({ status: 429, unmade: true, asked: LONG_WAIT_SECONDS * 1_000 - 5_000 });
      expect(heard).toContainEqual({ kind: "call_unmade" });
    }
    expect(requests).toBe(1);

    // Switching API key on the same connection immediately bypasses the old credential's cooldown.
    mode = "ok";
    await made.layer.api.save(USER, { ...claude("claude-sonnet-4-5"), id: saved.id }, "sk-ant-fixture-rotated-key-2");
    const rotated = await made.clock.settle(call(agent, ASK));
    expect(rotated.stopReason).toBe("stop");
    expect(requests).toBe(2);

    // Switching back to the original key while still inside its cooldown still short-circuits (0 extra requests).
    await made.layer.api.save(USER, { ...claude("claude-sonnet-4-5"), id: saved.id }, ANTHROPIC_KEY);
    const stillCooled = await made.clock.settle(call(agent, ASK));
    expect(stillCooled.stopReason).toBe("error");
    expect(factsOn(stillCooled)).toMatchObject({ status: 429, unmade: true });
    expect(requests).toBe(2);

    // Advancing past the cooldown expiry evicts the entry so the original credential hits the network again.
    made.clock.advance(LONG_WAIT_SECONDS * 1_000);
    const afterExpiry = await made.clock.settle(call(agent, ASK));
    expect(afterExpiry.stopReason).toBe("stop");
    expect(requests).toBe(3);
  });

  test("a call stopped before its request went out tells its run it was no call; one whose request went out does not", async () => {
    const made = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))) });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    const heard: LayerEvent[] = [];
    const stop = new AbortController();
    stop.abort(new Error("The job was cancelled."));
    const stopped: SimpleStreamOptions & LayerOptions = { signal: stop.signal, heard: (event) => heard.push(event) };
    expect((await made.clock.settle(call(agent, ASK, stopped))).stopReason).toBe("aborted");
    expect([heard.filter((event) => event.kind !== "priced"), made.sent.length]).toEqual([[{ kind: "call_unmade" }], 0]);
    heard.length = 0;
    const sent: SimpleStreamOptions & LayerOptions = { heard: (event) => heard.push(event) };
    expect((await made.clock.settle(call(agent, ASK, sent))).stopReason).toBe("stop");
    expect([heard.filter((event) => event.kind !== "cache" && event.kind !== "priced"), made.sent.length]).toEqual([[], 1]);
    // As it went, its run was told what it asked of the provider's cache: the setting's short lifetime, Anthropic's own five minutes for marks that name none.
    expect(heard.find((event) => event.kind === "cache")).toMatchObject({ kind: "cache", asked: "short", lifetime: 300_000 });
  });

  test("never holds a key or a header's value, even where the provider repeats one", async () => {
    const refused = await serverFailure(() => failed(401, { error: { message: `Incorrect API key provided: ${SERVER_KEY}.`, type: "invalid_request_error", code: "invalid_api_key" } }));
    expect(refused.startsWith("401: Incorrect API key provided: [secret]")).toBe(true);
    expect(r?.sent[0]?.headers.authorization).toBe(`Bearer ${SERVER_KEY}`);
    await r?.done();
    const gateway = "gw-token-Okoro0123456789abcdef";
    expect(await serverFailure(() => failed(401, { error: { message: `Unknown gateway token ${gateway}.`, type: "invalid_request_error" } }), { "x-gateway-token": gateway })).toBe("401: Unknown gateway token [secret]. (invalid_request_error)");
    expect(r?.sent[0]?.headers["x-gateway-token"]).toBe(gateway);
  });
});

describe("each size is its setting", () => {
  test("a set value changes the test's room, the list read and the words' length", async () => {
    const made = rig({ script: anthropicAnswer, global: "calls:\n  testRoomTokens: 32\n" });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    expect((await made.layer.api.test(USER, saved.id)).ok).toBe(true);
    made.configs.global = "calls:\n  testRoomTokens: 48\n";
    expect((await made.layer.api.test(USER, saved.id)).ok).toBe(true);
    expect(made.sent.map((sent) => bodyOf(sent).max_tokens)).toEqual([32, 48]);
    await made.done();

    // A list a little over one mebibyte: past `maxModelListMiB: 1`, refused in words that name the setting; read under 2.
    const list = JSON.stringify({ data: [{ id: "served-model", name: "x".repeat(1024 * 1024) }] });
    const listed = rig({ script: () => new Response(list, { status: 200, headers: { "content-type": "application/json" } }), global: "calls:\n  maxModelListMiB: 1\n" });
    r = listed;
    const server = await listed.layer.api.save(USER, { name: "Proxy", provider: "openai-compatible", auth: "key", baseUrl: "https://proxy.example.com/v1", model: "served-model" }, SERVER_KEY);
    await expect(listed.layer.api.models(USER, server.id)).rejects.toThrow('The server didn\'t list its models: its answer is larger than 1 MB, more than is read. The setting "Most of a model list read" on the Settings page says how much of it is read.');
    listed.configs.global = "calls:\n  maxModelListMiB: 2\n";
    expect(await listed.layer.api.models(USER, server.id)).toEqual([{ id: "served-model", name: "x".repeat(1024 * 1024) }]);
    await listed.done();

    // The words of a failure are cut where the setting says.
    expect(await anthropicFailure(() => failed(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), "calls:\n  maxFailureChars: 10\n")).toBe("401: inval…");
  });
});

describe("a call its connection can't make", () => {
  test("says what to do, and sends nothing", async () => {
    const made = rig();
    r = made;
    const keyless = await made.layer.api.save(USER, claude("claude-sonnet-4-5"));
    const unnamed = await made.layer.api.save(USER, { name: "No model", provider: "anthropic", auth: "key" }, ANTHROPIC_KEY);
    const answer = async (connectionId: string): Promise<string | undefined> => (await call(await made.layer.agentModel({ user: USER, connectionId, model: null, effort: "off" }), ASK)).errorMessage;
    expect(await answer(keyless.id)).toBe('The connection "Claude" has no key: add one on the Connections page.');
    // Its answer says why by its code too.
    expect((await call(await made.layer.agentModel({ user: USER, connectionId: keyless.id, model: null, effort: "off" }), ASK)).diagnostics?.filter((d) => d.type !== FACTS).map((d) => [d.type, d.details])).toEqual([["no_key", { connection: "Claude" }]]);
    await expect(made.layer.agentModel({ user: USER, connectionId: unnamed.id, model: null })).rejects.toThrow('The connection "No model" names no model');
    // A connection named that is no longer there: the default stands in, with its own model.
    expect((await made.layer.agentModel({ user: USER, connectionId: "gone", model: null })).model.id).toBe("claude-sonnet-4-5");
    await made.layer.api.setDefault(USER, null);
    await expect(made.layer.agentModel({ user: USER, connectionId: null, model: null })).rejects.toThrow("There is no default connection");
    await expect(made.layer.agentModel({ user: USER, connectionId: "gone", model: null })).rejects.toThrow('The connection "gone" this agent runs on is no longer there, and there is no default connection to run it on instead');
    // A connection taken away after its agent's model was made, with no default to stand in: the call says so.
    const agent = await made.layer.agentModel({ user: USER, connectionId: unnamed.id, model: "claude-sonnet-4-5" });
    await made.layer.api.remove(USER, unnamed.id);
    expect((await call(agent, ASK)).errorMessage).toBe(`The connection "${unnamed.id}" this agent runs on is no longer there, and there is no default connection to run it on instead: add one, or pick another for this agent, on the Connections page.`);
    expect(made.sent).toEqual([]);
  });

  test("a definition naming a removed connection runs on the default's model, and the trace names the stand-in", async () => {
    r = rig({ script: anthropicAnswer });
    const standIn = await r.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    await r.layer.api.setDefault(USER, standIn.id);
    const named = await r.layer.api.save(USER, { name: "Harbour", provider: "openai-compatible", auth: "none", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-local" });
    const agent = await r.layer.agentModel({ user: USER, connectionId: named.id, model: null, effort: "off" });
    await r.layer.api.remove(USER, named.id);
    const heard: LayerEvent[] = [];
    const options: SimpleStreamOptions & LayerOptions = { heard: (event) => heard.push(event) };
    expect((await call(agent, ASK, options)).errorMessage).toBeUndefined();
    expect(heard.filter((event) => event.kind !== "cache" && event.kind !== "priced")).toEqual([{ kind: "connection_stand_in", named: named.id, used: "Claude" }]);
    expect(r.sent.map((sent) => [new URL(sent.url).host, bodyOf(sent).model])).toEqual([["api.anthropic.com", "claude-sonnet-4-5"]]);
  });

  test("stopped before it began ends as stopped, and sends nothing", async () => {
    r = rig({ script: anthropicAnswer });
    const saved = await r.layer.api.save(USER, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    const stop = new AbortController();
    stop.abort(new Error("The reply was stopped."));
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { signal: stop.signal });
    expect([answer.stopReason, answer.errorMessage]).toEqual(["aborted", "The reply was stopped."]);
    expect(r.sent).toEqual([]);
  });
});

describe("a tool's answer that holds no words", () => {
  test("an emptied answer and a picture-only answer carry the file's lines on each API, and pi-ai's own words are in no request", async () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const asked: Message[] = [
      { role: "user", content: "Look up the tide and the chart.", timestamp: 1 },
      { role: "assistant", content: [{ type: "toolCall", id: "call_1", name: "lookup", arguments: { what: "tide" } }, { type: "toolCall", id: "call_2", name: "lookup", arguments: { what: "chart" } }], api: "openai-completions", provider: "fixture", model: "fixture-model", usage, stopReason: "toolUse", timestamp: 1 },
      { role: "toolResult", toolCallId: "call_1", toolName: "lookup", content: [], isError: false, timestamp: 1 },
      { role: "toolResult", toolCallId: "call_2", toolName: "lookup", content: [{ type: "image", data: "Zml4dHVyZQ==", mimeType: "image/png" }], isError: false, timestamp: 1 },
    ];
    const connections: [ConnectionInput, string][] = [
      [claude("claude-sonnet-4-5"), ANTHROPIC_KEY],
      [{ name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" }, SERVER_KEY],
      [{ name: "OpenAI", provider: "openai", auth: "key", model: "gpt-5" }, "sk-proj-0123456789abcdefghijklmn"],
    ];
    for (const [connection, key] of connections) {
      const made = rig({ script: () => failed(400, { error: { message: "Fixture refusal." } }) });
      r = made;
      made.texts.emptyAnswer = (tool) => `Fixture: ${tool} gave nothing.`;
      made.texts.picturesAnswer = (tool) => `Fixture: ${tool} gave pictures.`;
      const saved = await made.layer.api.save(USER, connection, key);
      await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), asked);
      const sent = made.sent[0]?.text ?? "";
      expect([connection.provider, sent.includes("Fixture: lookup gave nothing."), sent.includes("Fixture: lookup gave pictures.")]).toEqual([connection.provider, true, true]);
      for (const own of ["(no tool output)", "(see attached image)"]) expect(sent).not.toContain(own);
      await made.done();
      r = undefined;
    }
  });
});

/** A user the host does not serve: both his documents' reads fail, as a host refuses one. */
const STRANGER = "lamp-stranger";

/** A store that refuses the stranger and counts each user's reads of his secrets, which a desk reads once. */
class RefusingStore extends MemoryStore {
  readonly secretReads: string[] = [];
  override async loadConnections(scope: UserScope): Promise<unknown> {
    if (scope.user === STRANGER) throw new Error("Fixture: no such user here.");
    return super.loadConnections(scope);
  }
  override async loadSecrets(scope: UserScope): Promise<unknown> {
    this.secretReads.push(scope.user);
    if (scope.user === STRANGER) throw new Error("Fixture: no such user here.");
    return super.loadSecrets(scope);
  }
}

describe("each user's desk", () => {
  test("a user name the host refuses leaves no desk: the store is asked again each time; a served user's desk stays", async () => {
    const store = new RefusingStore();
    r = rig({ store });
    for (let n = 0; n < 2; n += 1) {
      await r.layer.api.list(STRANGER).catch(() => undefined);
      await r.layer.api.list(USER);
    }
    expect(store.secretReads.filter((user) => user === STRANGER).length).toBe(2);
    expect(store.secretReads.filter((user) => user === USER).length).toBe(1);
  });
});

describe("a call that ends on the model's own message", () => {
  test("a narrator's call with a prefill: on Anthropic the prefill is the last message; on DeepSeek it carries `prefix: true` and goes to the prefix path; elsewhere it goes as sent", async () => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const prefilled: Message[] = [
      { role: "system", content: "You narrate a harbour town.", timestamp: 1 },
      { role: "user", content: "The bell rings.", timestamp: 1 },
      { role: "assistant", content: [{ type: "text", text: "Wren looks up at the tower and" }], api: "openai-completions", provider: "fixture", model: "fixture-model", usage, stopReason: "stop", timestamp: 1 },
    ];
    const chatAnswer: Script = () => eventStream(chatStream([chunk({ role: "assistant", content: " counts the strokes." }), chunk({}, "stop")]));
    const sentFor = async (script: Script, connection: ConnectionInput, key: string): Promise<{ url: string; last: Record<string, unknown> }> => {
      const made = rig({ script });
      r = made;
      const saved = await made.layer.api.save(USER, connection, key);
      expect((await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), prefilled)).errorMessage).toBeUndefined();
      const last = (bodyOf(made.sent[0]).messages as Record<string, unknown>[]).at(-1) ?? {};
      await made.done();
      r = undefined;
      return { url: made.sent[0]?.url ?? "", last };
    };
    const anthropic = await sentFor(anthropicAnswer, claude("claude-sonnet-4-5"), ANTHROPIC_KEY);
    expect([anthropic.last.role, textOf(anthropic.last.content)]).toEqual(["assistant", "Wren looks up at the tower and"]);
    const deepseek = await sentFor(chatAnswer, { name: "DeepSeek", provider: "deepseek", auth: "key", model: "deepseek-chat" }, "sk-0123456789abcdefghijklmn");
    expect(deepseek).toEqual({ url: "https://api.deepseek.com/beta/chat/completions", last: { role: "assistant", content: "Wren looks up at the tower and", prefix: true } });
    const local = await sentFor(chatAnswer, { name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" }, SERVER_KEY);
    expect(local).toEqual({ url: "http://127.0.0.1:8080/v1/chat/completions", last: { role: "assistant", content: "Wren looks up at the tower and" } });
  });
});

describe("a number of thinking tokens the user set, on Anthropic's API and on a chat-completions server's", () => {
  /**
   * What a call at high effort on a model that thinks to a number sends of its room and its thinking
   * (`max_tokens`/`budget_tokens`), under the settings `global`, its room bound by the call's own
   * (the model's longest reply 64,000), or by the model's longest reply.
   */
  const sentAt = async (bound: "call" | "model", room: number, global: string): Promise<string> => {
    const made = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))), global });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-haiku-4-5", bound === "model" ? { limits: { "claude-haiku-4-5": { maxTokens: room } } } : {}), ANTHROPIC_KEY);
    await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "high" }), ASK, { reasoning: "high", ...(bound === "call" ? { maxTokens: room } : {}) });
    const body = bodyOf(made.sent[0]!) as { max_tokens: unknown; thinking?: { budget_tokens?: unknown } };
    await made.done();
    r = undefined;
    return `${String(body.max_tokens)}/${String(body.thinking?.budget_tokens)}`;
  };
  const set = (high: number): string => `calls:\n  thinkingBudgets:\n    high: ${high}\n`;

  test("under the call's own room and under the model's longest reply: sent as set where the room holds it beside what a reply keeps, under the least a provider takes or not; held back to what the room holds; where that is under the least, the thinking gives way and the call goes without it, its whole room the answer's", async () => {
    for (const bound of ["call", "model"] as const) {
      // Held in full: 6,000 at 7,025, and 900 (under the least) at 3,000.
      expect([bound, await sentAt(bound, 7_025, set(6_000))]).toEqual([bound, "7025/6000"]);
      expect([bound, await sentAt(bound, 3_000, set(900))]).toEqual([bound, "3000/900"]);
      // Held back to what the room holds beside the 1,024 a reply keeps.
      expect([bound, await sentAt(bound, 3_000, set(6_000))]).toEqual([bound, "3000/1976"]);
      expect([bound, await sentAt(bound, 20_000, set(20_000))]).toEqual([bound, "20000/18976"]);
      // 1,500 holds 476, under the least: the call goes without thinking, for 6,000 and for 900 alike, never with pi-ai's own budget on top of its room.
      const unset = await sentAt(bound, 1_500, "");
      expect([bound, unset]).toEqual([bound, "1500/undefined"]);
      expect([bound, await sentAt(bound, 1_500, set(6_000))]).toEqual([bound, unset]);
      expect([bound, await sentAt(bound, 1_500, set(900))]).toEqual([bound, unset]);
    }
  });

  test("the tokens kept for the answer beside its thinking are the user's (`calls.answerLeastTokens`), in the harness's fitting and in pi-ai's: the budget is held back to the room less them, fewer or more than pi-ai's own 1,024", async () => {
    const kept = (least: number): string => `${set(20_000)}  answerLeastTokens: ${least}\n`;
    expect(await sentAt("call", 20_000, set(20_000))).toBe("20000/18976");
    expect(await sentAt("call", 20_000, kept(2_000))).toBe("20000/18000");
    expect(await sentAt("call", 20_000, kept(500))).toBe("20000/19500");
    // A budget the room holds beside them is sent as set, whatever they are.
    expect(await sentAt("call", 7_025, `${set(6_000)}  answerLeastTokens: 1000\n`)).toBe("7025/6000");
  });

  test("at its edges: the answer keeps one token at the least, its budget always below its room; where the answer's least leaves no budget a provider takes, the call goes without thinking within its room, and the log says so once", async () => {
    const kept = (least: number, budget = ""): string => `${budget === "" ? "calls:\n" : budget}  answerLeastTokens: ${least}\n`;
    // None is not taken: the answer keeps the default.
    expect(await sentAt("call", 20_000, kept(0, set(20_000)))).toBe("20000/18976");
    expect(await sentAt("call", 20_000, kept(1, set(20_000)))).toBe("20000/19999");
    // 19,500 leaves 500, under the least a provider takes, with a budget set and without one.
    expect(await sentAt("call", 20_000, kept(19_500, set(20_000)))).toBe("20000/undefined");
    const made = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "At the quay." }))), global: kept(19_500) });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-haiku-4-5"), ANTHROPIC_KEY);
    const model = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "high" });
    await call(model, ASK, { reasoning: "high", maxTokens: 20_000 });
    await call(model, ASK, { reasoning: "high", maxTokens: 20_000 });
    const bodies = made.sent.map((sent) => bodyOf(sent) as { max_tokens: unknown; thinking?: { type?: unknown; budget_tokens?: unknown } });
    expect(bodies.map((body) => [body.max_tokens, body.thinking?.budget_tokens])).toEqual([[20_000, undefined], [20_000, undefined]]);
    expect(made.warnings.filter((warning) => warning.text.startsWith("A call went without thinking")).map((warning) => warning.fields)).toEqual([{ connection: "Claude", model: "claude-haiku-4-5", room: 20_000, answerLeastTokens: 19_500, thinkingLeastTokens: 1024 }]);
  });

  test("on a chat-completions server that takes a thinking budget: the answer keeps one token at the least, and the budget stays within the call's room", async () => {
    const real = openrouterProvider();
    const ID = "~deepseek/deepseek-flash-latest";
    const budgeted: Provider = { ...real, getModels: () => real.getModels().map((m) => (m.id === ID ? { ...m, compat: { ...m.compat, supportsThinkingTokenBudget: true } } : m)) };
    const at = async (global: string): Promise<string> => {
      const made = rig({ providers: [budgeted], script: () => eventStream(chatStream([chunk({ role: "assistant", content: "At the quay." }), chunk({}, "stop")])), global });
      r = made;
      const saved = await made.layer.api.save(USER, { name: "Router", provider: "openrouter", auth: "key", model: ID }, "sk-or-v1-0123456789abcdefghijklmnop");
      await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "high" }), ASK, { reasoning: "high", maxTokens: 20_000 });
      const body = bodyOf(made.sent[0]!) as { max_tokens?: unknown; max_completion_tokens?: unknown; thinking_token_budget?: unknown };
      await made.done();
      r = undefined;
      return `${String(body.max_tokens ?? body.max_completion_tokens)}/${String(body.thinking_token_budget)}`;
    };
    expect(await at(`${set(20_000)}  answerLeastTokens: 0\n`)).toBe("20000/18976");
    expect(await at(`${set(20_000)}  answerLeastTokens: 1\n`)).toBe("20000/19999");
    // 500 tokens left for thinking: under the least room for thinking by default, so none goes; within it where that least is 500.
    expect(await at("calls:\n  answerLeastTokens: 19500\n")).toBe("20000/undefined");
    expect(await at("calls:\n  answerLeastTokens: 19500\n  thinkingLeastTokens: 500\n")).toBe("20000/500");
  });
});

describe("the wait a refused call's response asked for", () => {
  test("is handed on with the facts on every kind beside Anthropic's: Google's, read where the layer's own fetch sees its response, and a chat-completions server's", async () => {
    const asked = (body: unknown): Script => () => new Response(JSON.stringify(body), { status: 429, headers: { "content-type": "application/json", "retry-after": "7" } });
    const facts = async (connection: ConnectionInput, key: string, script: Script): Promise<FailureFacts | undefined> => {
      const made = rig({ script });
      r = made;
      const saved = await made.layer.api.save(USER, connection, key);
      const answer = await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { retries: 0 } as SimpleStreamOptions & LayerOptions);
      await made.done();
      r = undefined;
      return factsOn(answer);
    };
    expect(await facts({ name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, SERVER_KEY, asked({ error: { code: 429, message: "Resource has been exhausted.", status: "RESOURCE_EXHAUSTED" } }))).toEqual({ status: 429, asked: 7_000 });
    expect(await facts({ name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" }, SERVER_KEY, asked({ error: { message: "Rate limited" } }))).toEqual({ status: 429, asked: 7_000 });
  });
});

describe("Mistral's wait for a response's headers", () => {
  test("is as long as a timer can be: pi-ai's own sixty seconds no longer end a call that waits on its model", async () => {
    // pi-ai waits for Mistral's headers on a timer of the process's own (`AbortSignal.timeout`), which no clock of the test's moves: the wait it asks for is read where it is asked.
    const waits: number[] = [];
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms: number): AbortSignal => {
      waits.push(ms);
      return timeout.call(AbortSignal, ms);
    };
    try {
      r = rig({ script: () => eventStream(chatStream([chunk({ role: "assistant", content: "Yes." }), chunk({}, "stop")])) });
      const saved = await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "ministral-14b-latest" }, SERVER_KEY);
      await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    } finally {
      AbortSignal.timeout = timeout;
    }
    expect(waits).toEqual([2_147_483_647]);
  });
});

describe("the room a reply is given, fitted to the request as the harness counts it", () => {
  const WINDOW = 100_000;
  const answer: Script = () => eventStream(chatStream([chunk({ role: "assistant", content: "At the quay." }), chunk({}, "stop")]));
  const local = (pictures: boolean): ConnectionInput => ({ name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model", limits: { "served-model": { contextWindow: WINDOW, maxTokens: WINDOW, pictures } } });
  // About 5,100 tokens at 3.2 characters a token: more than the margin in tokens, so a whole share of it is more than that margin, and 15% of it is less.
  const LONG: Message[] = [{ role: "user", content: "Fixture tide table, harbour of the bell. ".repeat(400), timestamp: 1 }];
  const CHART: Message[] = [{ role: "user", content: [{ type: "text", text: "Look at this chart." }, { type: "image", data: "aGFyYm91cg==", mimeType: "image/png" }], timestamp: 1 }];

  /** What a call of `messages` sent under the settings `global`: the room its reply was given, and the rest of its body. */
  const sent = async (messages: Message[], global: string, pictures = false): Promise<{ room: number; rest: string }> => {
    const made = rig({ script: answer, global });
    r = made;
    const saved = await made.layer.api.save(USER, local(pictures), SERVER_KEY);
    await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), messages);
    const { max_tokens, max_completion_tokens, ...rest } = bodyOf(made.sent[0]!) as Record<string, unknown>;
    await made.done();
    r = undefined;
    return { room: Number(max_tokens ?? max_completion_tokens), rest: JSON.stringify(rest) };
  };
  const calls = (lines: string): string => `calls:\n${lines}`;

  test("at the settings' defaults, the window less the request at the harness's count (3.2 characters a token) and 4,096 tokens", async () => {
    const base = await sent(LONG, "");
    expect(base.room).toBe(WINDOW - promptTokens(LONG, 3.2, 1372) - 4096);
  });

  test("each margin setting moves the room as it says, and nothing else of the request", async () => {
    const base = await sent(LONG, "");
    const counted = WINDOW - 4096 - base.room;
    // `calls.roomMarginTokens`: the least margin.
    expect(await sent(LONG, calls("  roomMarginTokens: 5000\n"))).toEqual({ room: base.room - 904, rest: base.rest });
    // `calls.roomMarginShare`: the margin as a share of the request, here the whole of it, the larger of the two.
    const whole = await sent(LONG, calls("  roomMarginShare: 1\n"));
    expect(whole).toEqual({ room: WINDOW - 2 * counted, rest: base.rest });
    // `calls.roomMarginLeastReply`: where the share leaves the reply less than it, only the margin in tokens is kept, and the reply has at most it.
    const least = WINDOW - 2 * counted + 200;
    expect(await sent(LONG, calls(`  roomMarginShare: 1\n  roomMarginLeastReply: ${least}\n`))).toEqual({ room: least, rest: base.rest });
    // It moves nothing where the share leaves the reply more than it.
    expect(await sent(LONG, calls(`  roomMarginLeastReply: ${least}\n`))).toEqual(base);
    // `calls.answerLeastTokens` moves no room of a call that does not think.
    expect(await sent(LONG, calls("  answerLeastTokens: 2000\n"))).toEqual(base);
  });

  test("a picture counts as `tokens.pictureTokens` in the request the room is fitted to, and moves nothing where the request holds none", async () => {
    const base = await sent(CHART, "", true);
    expect(await sent(CHART, "tokens:\n  pictureTokens: 2000\n", true)).toEqual({ room: base.room - 628, rest: base.rest });
    expect(await sent(LONG, "tokens:\n  pictureTokens: 2000\n")).toEqual(await sent(LONG, ""));
  });
});

test("the final Pi payload and the mock fetch are separate evidence stages", async () => {
  const events: string[] = [];
  let serialized: string | undefined;
  const evidence: import("../../src/evidence/request").WireEvidence = {
    async check(body) { events.push("check"); expect(body === serialized).toBeTrue(); },
    async payload(body) { serialized = JSON.stringify(body); events.push("payload"); expect(body).toMatchObject({ max_tokens: 3000 }); },
    async transport(body) { events.push("transport"); expect(JSON.parse(String(body))).toMatchObject({ max_tokens: 3000 }); },
    async response() { events.push("response"); },
    async repeat() { throw new Error("unexpected"); },
  };
  await bodyFor(anthropicAnswer, claude("claude-sonnet-4-5"), ANTHROPIC_KEY, "off", { maxTokens: 3000, ...{ evidence } });
  expect(events).toEqual(["payload", "check", "transport", "response"]);
});

test("a refused preflight makes no request and a lost transport checkpoint disposes a late response", async () => {
  let count = 0;
  const pending = Promise.withResolvers<Response>();
  const cancelled = Promise.withResolvers<void>();
  const fetch = Object.assign(async () => { count++; return pending.promise; }, { preconnect() {} });
  const hooks: import("../../src/evidence/request").WireEvidence = {
    async check() { throw new Error("stale"); },
    async transport() { throw new Error("interrupted"); },
    async payload() {}, async response() {}, async repeat() { throw new Error("duplicate"); },
  };
  const before = {};
  await expect(callFetch(fetch, before, () => {}, undefined, hooks)("https://garden.invalid")).rejects.toThrow("stale");
  expect(before).toEqual({ evidence: "blocked" });
  expect(count).toBe(0);
  hooks.check = async () => {};
  const after = {};
  await expect(callFetch(fetch, after, () => {}, undefined, hooks)("https://garden.invalid")).rejects.toThrow("interrupted");
  expect(after).toEqual({ evidence: "uncertain" });
  pending.resolve(new Response(new ReadableStream({ cancel() { cancelled.resolve(); } })));
  await cancelled.promise;
  expect(count).toBe(1);
});

test("Pi cannot retry or downgrade after evidence checkpoint loss", async () => {
  r = rig({ script: anthropicAnswer });
  const saved = await r.layer.api.save(USER, claude("claude-sonnet-4-5", { retries: 2 }), ANTHROPIC_KEY);
  const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null });
  let retries = 0;
  const evidence = {
    async check() {}, async payload() {}, async response() {},
    async transport() { throw new Error("503"); },
    async repeat() { retries++; throw new Error("unexpected"); },
  };
  const answer = await call(agent, ASK, { maxTokens: 3000, ...{ evidence } });
  expect(answer.stopReason).toBe("error");
  expect(answer.diagnostics).toContainEqual(expect.objectContaining({ type: "rph.evidence", details: { state: "uncertain" } }));
  expect(factsOn(answer)?.unreached).toBeUndefined();
  expect(factsOn(answer)?.unmade).toBeUndefined();
  expect(retries).toBe(0);
  expect(r.sent).toHaveLength(1);
});

test("a lost SDK response after dispatch is uncertain and cannot trigger a second attempt", async () => {
  for (const stage of ["fetch", "response"]) {
    const cancelled = Promise.withResolvers<void>();
    const made = rig({ script: () => {
      if (stage === "fetch") throw new Error("503");
      return new Response(new ReadableStream({ cancel() { cancelled.resolve(); } }), { headers: { "content-type": "text/event-stream" } });
    } });
    r = made;
    const saved = await made.layer.api.save(USER, claude("claude-sonnet-4-5", { retries: 2 }), ANTHROPIC_KEY);
    const agent = await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null });
    const events: string[] = [];
    const evidence = {
      async check() { events.push("checked"); },
      async payload() { events.push("payload"); },
      async transport() { events.push("transport"); },
      async response() { events.push("response"); throw new Error("interrupted"); },
      async repeat() { events.push("repeat"); throw new Error("duplicate"); },
    };
    const answer = await call(agent, ASK, { maxTokens: 3000, ...{ evidence } });
    expect(answer.diagnostics).toContainEqual(expect.objectContaining({ type: "rph.evidence", details: { state: "uncertain" } }));
    expect(factsOn(answer)?.unreached).toBeUndefined();
    expect(factsOn(answer)?.unmade).toBeUndefined();
    expect(events).toEqual(["payload", "checked", "transport", ...(stage === "response" ? ["response"] : [])]);
    expect(made.sent).toHaveLength(1);
    if (stage === "response") await cancelled.promise;
    await made.done();
    r = undefined;
  }
});
