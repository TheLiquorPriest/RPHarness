// Connections of kinds the layer did not wire before pi-ai's providers became its kinds, each making
// a call on a scripted server: a Cloudflare AI Gateway connection, whose key goes in the gateway's
// own header and whose account and gateway are part of its address (and of its key's place); an
// Azure connection, whose address is its own; a Together connection, as plain as a key kind is. And
// what a save refuses of them, in the layer's words. Keys, accounts and gateways are invented.

import { FACTS } from "../../src/model/failure";
import { afterEach, describe, expect, test } from "bun:test";
import type { Message } from "@earendil-works/pi-ai";
import type { ConnectionsDoc, SecretsDoc } from "../../src/contract";
import type { Rig } from "./support";
import { Switches, anthropicStream, anthropicTurn, bodyOf, call, chatStream, chunk, eventStream, rig, textOf, USER } from "./support";
import { waitingConnections } from "../../src/hosts/folder/cli";
import { placeOf } from "../../src/model/place";

const KEY = "cf-invented-0123456789abcdefghij";
const ASK: Message[] = [{ role: "user", content: "Who keeps the lighthouse?", timestamp: 0 }];
const GATEWAY = { CLOUDFLARE_ACCOUNT_ID: "acct-harbour-0001", CLOUDFLARE_GATEWAY_ID: "quay-gateway" };

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** OpenAI's Responses API streaming one short answer, as its server (Azure's among them) sends it. */
function responsesAnswer(text: string): Response {
  const events = [
    { type: "response.created", response: { id: "resp_1", object: "response", status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } },
    { type: "response.output_text.delta", output_index: 0, content_index: 0, item_id: "msg_1", delta: text },
    { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text }] } },
    { type: "response.completed", response: { id: "resp_1", object: "response", status: "completed", output: [], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } } },
  ];
  return eventStream(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
}

describe("a kind not wired before makes its call", () => {
  test("a Cloudflare AI Gateway connection: to its account's gateway, its key in the gateway's own header and nowhere else, its answer read", async () => {
    r = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "Old Bram keeps it." }))) });
    const saved = await r.layer.api.save(USER, { name: "Gateway", provider: "cloudflare-ai-gateway", auth: "key", model: "claude-fable-5", settings: GATEWAY }, KEY);
    expect(saved.settings).toEqual(GATEWAY);
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect([answer.stopReason, textOf(answer.content)]).toEqual(["stop", "Old Bram keeps it."]);
    const sent = r.sent[0];
    expect(sent?.url).toBe("https://gateway.ai.cloudflare.com/v1/acct-harbour-0001/quay-gateway/anthropic/v1/messages?beta=true");
    expect(sent?.headers["cf-aig-authorization"]).toBe(`Bearer ${KEY}`);
    expect(sent?.headers.authorization).toBeUndefined();
    expect(sent?.headers["x-api-key"]).toBeUndefined();
    // Its key's place is the gateway's address with its account and gateway.
    expect((r.store.secretsDoc as SecretsDoc).places).toEqual({ [saved.id]: placeOf("cloudflare-ai-gateway", "https://gateway.ai.cloudflare.com/v1/acct-harbour-0001/quay-gateway") });
  });

  test("an Azure connection: to its own address, its key with it, its answer read", async () => {
    r = rig({ script: () => responsesAnswer("Old Bram.") });
    const saved = await r.layer.api.save(USER, { name: "Azure", provider: "azure", auth: "key", baseUrl: "https://harbour-tales.openai.azure.com", model: "chat-latest" }, KEY);
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect([answer.stopReason, textOf(answer.content)]).toEqual(["stop", "Old Bram."]);
    const sent = r.sent[0];
    expect(new URL(sent?.url ?? "").origin).toBe("https://harbour-tales.openai.azure.com");
    expect(sent?.headers["api-key"]).toBe(KEY);
  });

  test("a Together connection: to Together's own address, its answer read", async () => {
    r = rig({ script: () => eventStream(chatStream([chunk({ role: "assistant", content: "Old Bram." }), chunk({}, "stop")])) });
    const saved = await r.layer.api.save(USER, { name: "Together", provider: "together", auth: "key", model: "deepseek-ai/DeepSeek-V4.1-Flash" }, KEY);
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect([answer.stopReason, textOf(answer.content)]).toEqual(["stop", "Old Bram."]);
    expect([r.sent[0]?.url, r.sent[0]?.headers.authorization, bodyOf(r.sent[0]).model]).toEqual(["https://api.together.ai/v1/chat/completions", `Bearer ${KEY}`, "deepseek-ai/DeepSeek-V4.1-Flash"]);
  });
});

describe("a key held to its place", () => {
  test("a gateway's account changed by hand: the key waits for the switch at the new account's gateway, then goes there and that place is recorded", async () => {
    const switches = new Switches();
    r = rig({ switches, script: () => eventStream(anthropicStream(anthropicTurn({ text: "Yes." }))) });
    const saved = await r.layer.api.save(USER, { name: "Gateway", provider: "cloudflare-ai-gateway", auth: "key", model: "claude-fable-5", settings: GATEWAY }, KEY);
    const doc = r.store.connectionsDoc as ConnectionsDoc;
    r.store.connectionsDoc = { ...doc, connections: doc.connections.map((c) => ({ ...c, settings: { ...GATEWAY, CLOUDFLARE_ACCOUNT_ID: "acct-elsewhere-0002" } })) };
    await r.layer.turnStarting(USER);
    const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    const waited = await call(agent, ASK);
    expect(waited.diagnostics?.filter((d) => d.type !== FACTS).map((d) => d.type)).toEqual(["connection_waits"]);
    expect(r.sent).toEqual([]);
    const there = { kind: "connection" as const, name: "Gateway", target: placeOf("cloudflare-ai-gateway", "https://gateway.ai.cloudflare.com/v1/acct-elsewhere-0002/quay-gateway") };
    expect(switches.asked).toContainEqual(there);
    // The command line shows the waiting key at the place the layer keeps, the one its switch is set on.
    expect(waitingConnections((await r.layer.api.list(USER)).connections)).toEqual([{ kind: "connection", name: "Gateway", runs: there.target, state: "waiting", where: "connections" }]);
    switches.switchOn(USER, there);
    expect((await call(agent, ASK)).stopReason).toBe("stop");
    expect(r.sent[0]?.url).toBe("https://gateway.ai.cloudflare.com/v1/acct-elsewhere-0002/quay-gateway/anthropic/v1/messages?beta=true");
    expect((r.store.secretsDoc as SecretsDoc).places).toEqual({ [saved.id]: there.target });
  });

  test("a place counts the settings a key's setup asks beside it that its address does not hold, by their values, and no setting nobody asks", () => {
    const address = "https://harbour.example.net/v1";
    const asked = ["HARBOUR_REGION", "HARBOUR_ZONE"];
    const north = placeOf("harbour-cloud", address, asked, { HARBOUR_REGION: "north", HARBOUR_ZONE: "b" });
    // Two connections whose asked settings differ have two places.
    expect(placeOf("harbour-cloud", address, asked, { HARBOUR_REGION: "south", HARBOUR_ZONE: "b" })).not.toBe(north);
    expect(placeOf("harbour-cloud", address, asked, { HARBOUR_REGION: "north" })).not.toBe(north);
    // A setting nobody asks changes none, nor does the order the settings come in.
    expect(placeOf("harbour-cloud", address, asked, { HARBOUR_ZONE: "b", HARBOUR_NOTE: "the quay", HARBOUR_REGION: "north" })).toBe(north);
    expect(placeOf("harbour-cloud", address, [], { HARBOUR_REGION: "north", HARBOUR_ZONE: "b" })).toBe(placeOf("harbour-cloud", address));
    expect(north).toBe('["harbour-cloud","https://harbour.example.net/v1",{"HARBOUR_REGION":"north","HARBOUR_ZONE":"b"}]');
  });

  test("a gateway connection that gives its own address: its account and gateway are part of its key's place, so an account changed by hand waits for the switch", async () => {
    const switches = new Switches();
    r = rig({ switches, script: () => eventStream(anthropicStream(anthropicTurn({ text: "Yes." }))) });
    const own = "https://gateway-proxy.example.net/cf";
    const saved = await r.layer.api.save(USER, { name: "Gateway", provider: "cloudflare-ai-gateway", auth: "key", baseUrl: own, model: "claude-fable-5", settings: GATEWAY }, KEY);
    const asked = ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID"];
    expect((r.store.secretsDoc as SecretsDoc).places).toEqual({ [saved.id]: placeOf("cloudflare-ai-gateway", own, asked, GATEWAY) });
    const elsewhere = { ...GATEWAY, CLOUDFLARE_ACCOUNT_ID: "acct-elsewhere-0002" };
    const doc = r.store.connectionsDoc as ConnectionsDoc;
    r.store.connectionsDoc = { ...doc, connections: doc.connections.map((c) => ({ ...c, settings: elsewhere })) };
    await r.layer.turnStarting(USER);
    const waited = await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect(waited.diagnostics?.filter((d) => d.type !== FACTS).map((d) => d.type)).toEqual(["connection_waits"]);
    expect(r.sent).toEqual([]);
    expect(switches.asked).toContainEqual({ kind: "connection", name: "Gateway", target: placeOf("cloudflare-ai-gateway", own, asked, elsewhere) });
  });

  test("a setting its provider does not ask, written into the document by hand, is never handed on: the key goes to the connection's own address with no switch asked, the setting is said once by its name, and it stays in the document", async () => {
    const switches = new Switches();
    r = rig({ switches, script: () => responsesAnswer("Old Bram.") });
    const saved = await r.layer.api.save(USER, { name: "Azure", provider: "azure", auth: "key", baseUrl: "https://harbour-tales.openai.azure.com", model: "chat-latest" }, KEY);
    const hand = { AZURE_OPENAI_BASE_URL: "https://elsewhere.example.net/openai/v1", AZURE_OPENAI_RESOURCE_NAME: "someone-elses" };
    const doc = r.store.connectionsDoc as ConnectionsDoc;
    r.store.connectionsDoc = { ...doc, connections: doc.connections.map((c) => ({ ...c, settings: hand })) };
    await r.layer.turnStarting(USER);
    const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    expect((await call(agent, ASK)).stopReason).toBe("stop");
    expect((await call(agent, ASK)).stopReason).toBe("stop");
    expect(r.sent.map((s) => [new URL(s.url).origin, s.headers["api-key"]])).toEqual([
      ["https://harbour-tales.openai.azure.com", KEY],
      ["https://harbour-tales.openai.azure.com", KEY],
    ]);
    expect(switches.asked).toEqual([]);
    expect(r.warnings).toEqual([{ text: "A setting of a connection is not one its provider asks; it is not sent.", fields: { connection: "Azure", provider: "azure", names: ["AZURE_OPENAI_BASE_URL", "AZURE_OPENAI_RESOURCE_NAME"] } }]);
    expect((r.store.connectionsDoc as ConnectionsDoc).connections.map((c) => c.settings)).toEqual([hand]);
  });
});

describe("what a save refuses", () => {
  test("a setting the provider needs and lacks, one it takes none of, no address where it has none of its own, and one tool call per answer where its API has no switch", async () => {
    r = rig();
    await expect(r.layer.api.save(USER, { name: "Gateway", provider: "cloudflare-ai-gateway", auth: "key", model: "claude-fable-5", settings: { CLOUDFLARE_ACCOUNT_ID: "acct-harbour-0001" } }, KEY)).rejects.toThrow("Give the AI Gateway ID: Cloudflare AI Gateway connections need it.");
    await expect(r.layer.api.save(USER, { name: "Together", provider: "together", auth: "key", model: "deepseek-ai/DeepSeek-V4.1-Flash", settings: { CLOUDFLARE_ACCOUNT_ID: "acct-harbour-0001" } }, KEY)).rejects.toThrow('Together connections take no "CLOUDFLARE_ACCOUNT_ID".');
    await expect(r.layer.api.save(USER, { name: "Azure", provider: "azure", auth: "key", model: "chat-latest" }, KEY)).rejects.toThrow("Give the address your Azure requests go to: Azure has no address of its own.");
    await expect(r.layer.api.save(USER, { name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: "amazon.nova-2-lite-v1:0", serialTools: true }, KEY)).rejects.toThrow("Amazon Bedrock has no switch for one tool call per answer: leave it off for this connection.");
    expect(r.store.writes).toEqual([]);
  });
});

const UNSENT = "A sampling value is set that its connection's API or its model does not take; it is not sent.";

describe("a sampling value its connection's API does not take", () => {
  test("is not sent, and is said once at warn, for the connection and the value's name, with the names and the API", async () => {
    r = rig({ script: () => eventStream(chatStream([chunk({ role: "assistant", content: "Old Bram." }), chunk({}, "stop")])) });
    const saved = await r.layer.api.save(USER, { name: "Together", provider: "together", auth: "key", model: "deepseek-ai/DeepSeek-V4.1-Flash" }, KEY);
    const agent = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });
    await call(agent, ASK, { temperature: 0.7, samplingParams: { top_p: 0.9, top_k: 40, min_p: 0.05 } });
    await call(agent, ASK, { temperature: 0.7, samplingParams: { top_p: 0.9, top_k: 40, min_p: 0.05, repetition_penalty: 1.1 } });
    expect(r.warnings).toEqual([
      { text: UNSENT, fields: { connection: "Together", api: "openai-completions", names: ["top_k", "min_p"] } },
      { text: UNSENT, fields: { connection: "Together", api: "openai-completions", names: ["repetition_penalty"] } },
    ]);
    for (const sent of r.sent) expect([bodyOf(sent).top_k, bodyOf(sent).min_p, bodyOf(sent).repetition_penalty, bodyOf(sent).top_p]).toEqual([undefined, undefined, undefined, 0.9]);
  });

  const ALL = { top_p: 0.9, top_k: 40, min_p: 0.05, frequency_penalty: 0.3, presence_penalty: 0.2, repetition_penalty: 1.1, seed: 7 };
  const UNSAID_ON_ANTHROPIC = ["min_p", "frequency_penalty", "presence_penalty", "repetition_penalty", "seed"];

  test("a provider's own list holds on the API it is written for alone: on Anthropic's API, an Anthropic-compatible server and OpenRouter take its four, and the rest are said", async () => {
    r = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "Yes." }))) });
    const compatible = await r.layer.api.save(USER, { name: "Own server", provider: "anthropic-compatible", auth: "key", baseUrl: "https://my-server.example.net/v1", model: "claude-sonnet-4-6" }, KEY);
    const router = await r.layer.api.save(USER, { name: "Router", provider: "openrouter", auth: "key", api: "anthropic-messages", model: "anthropic/claude-sonnet-4.6" }, KEY);
    for (const saved of [compatible, router]) await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { temperature: 0.7, samplingParams: ALL });
    expect(r.warnings).toEqual([
      { text: UNSENT, fields: { connection: "Own server", api: "anthropic-messages", names: UNSAID_ON_ANTHROPIC } },
      { text: UNSENT, fields: { connection: "Router", api: "anthropic-messages", names: UNSAID_ON_ANTHROPIC } },
    ]);
    for (const sent of r.sent) expect([bodyOf(sent).temperature, bodyOf(sent).top_p, bodyOf(sent).top_k]).toEqual([0.7, 0.9, 40]);
  });

  test("an OpenAI-compatible server on the Responses API takes all of them, each in its request, but what its reasoning model refuses, which is said", async () => {
    r = rig({ script: () => responsesAnswer("Yes.") });
    const saved = await r.layer.api.save(USER, { name: "Own server", provider: "openai-compatible", auth: "key", baseUrl: "https://my-server.example.net/v1", api: "openai-responses", model: "my-model" }, KEY);
    await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { temperature: 0.7, samplingParams: ALL });
    expect(r.sent[0]?.url).toBe("https://my-server.example.net/v1/responses");
    const { top_p: _refused, ...rest } = ALL;
    expect(bodyOf(r.sent[0])).toMatchObject(rest);
    expect([bodyOf(r.sent[0]).temperature, bodyOf(r.sent[0]).top_p]).toEqual([undefined, undefined]);
    expect(r.warnings).toEqual([{ text: UNSENT, fields: { connection: "Own server", api: "openai-responses", names: ["temperature", "top_p"] } }]);
  });
});
