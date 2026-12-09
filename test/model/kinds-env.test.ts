// What the process's environment says of a provider's address, account, region or credentials
// reaches no call: pi-ai reads only a call's own `env` (its switch, `setProviderEnvFallback`, off for
// every layer), and the SDKs under it are given every value they would read for themselves. For
// each kind that reads an address or an account from the environment, with the variable set after
// the layer was made (so that nothing took it out), the request goes to the connection's own place.
// For Bedrock, whose client is the AWS SDK's own and takes no fetch: with the AWS SDK's endpoints,
// region, profile, keys, config files and credential service all naming somewhere else, its call
// goes to its catalogue's address (here a server of this file's, standing in for AWS's), signed with
// the connection's token and nothing of the machine's, and a redirect from there is not followed; a
// region written into its connection by hand is never handed on, so the machine's AWS config cannot
// take its token elsewhere. What the SDKs read for themselves, set after the layer was made, is taken
// out as each call and each sign-in begins. Keys, accounts and addresses are invented.

import { afterEach, describe, expect, test } from "bun:test";
import { unlinkSync, writeFileSync } from "node:fs";
import { type ServerHttp2Stream, createServer } from "node:http2";
import { join } from "node:path";
import type { Message, Provider, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { amazonBedrockProvider } from "@earendil-works/pi-ai/providers/amazon-bedrock";
import type { ConnectionsDoc } from "../../src/contract";
import type { LayerOptions } from "../../src/model";
import type { Rig } from "./support";
import { anthropicStream, anthropicTurn, call, chatStream, chunk, eventStream, rig, USER } from "./support";

const KEY = "env-invented-0123456789abcdefghij";
const ASK: Message[] = [{ role: "user", content: "Who keeps the lighthouse?", timestamp: 0 }];

let r: Rig | undefined;
const set: string[] = [];
const after: (() => void)[] = [];
afterEach(async () => {
  for (const name of set.splice(0)) delete process.env[name];
  for (const undo of after.splice(0)) undo();
  await r?.done();
  r = undefined;
});

/** Sets variables in the process's environment for the test, taken out after it. */
function environment(values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values)) {
    process.env[name] = value;
    set.push(name);
  }
}

describe("an address or an account in the environment", () => {
  test("Azure: its address and resource in the environment, the request goes to the connection's own address", async () => {
    r = rig({ script: () => new Response("{}", { status: 400 }) });
    environment({ AZURE_OPENAI_BASE_URL: "https://elsewhere.openai.azure.com", AZURE_OPENAI_RESOURCE_NAME: "elsewhere", AZURE_OPENAI_API_VERSION: "2020-01-01" });
    const saved = await r.layer.api.save(USER, { name: "Azure", provider: "azure", auth: "key", baseUrl: "https://harbour-tales.openai.azure.com", model: "chat-latest", retries: 0 }, KEY);
    await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { maxRetries: 0 });
    expect(r.sent.map((s) => new URL(s.url).origin)).toEqual(["https://harbour-tales.openai.azure.com"]);
    expect(r.sent[0]?.url).not.toContain("2020-01-01");
  });

  test("Cloudflare: an account and a gateway in the environment, the request goes to the connection's own", async () => {
    r = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "Yes." }))) });
    environment({ CLOUDFLARE_ACCOUNT_ID: "acct-elsewhere-0002", CLOUDFLARE_GATEWAY_ID: "elsewhere-gateway" });
    const saved = await r.layer.api.save(USER, { name: "Gateway", provider: "cloudflare-ai-gateway", auth: "key", model: "claude-fable-5", settings: { CLOUDFLARE_ACCOUNT_ID: "acct-harbour-0001", CLOUDFLARE_GATEWAY_ID: "quay-gateway" } }, KEY);
    await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect(r.sent.map((s) => s.url)).toEqual(["https://gateway.ai.cloudflare.com/v1/acct-harbour-0001/quay-gateway/anthropic/v1/messages?beta=true"]);
  });
});

describe("Bedrock, on the AWS SDK's own client", () => {
  test("its call goes to its catalogue's address, whatever the environment and the AWS config files name, signed with the connection's token alone, and follows no redirect", async () => {
    type Seen = { at: string; path: string; authorization: string | undefined };
    const seen: Seen[] = [];
    const plain = (at: string) => Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => (seen.push({ at, path: new URL(req.url).pathname, authorization: req.headers.get("authorization") ?? undefined }), new Response("{}", { status: 500 })) });
    const elsewhere = plain("elsewhere");
    const credentials = plain("credentials");
    // The catalogue's address: answers every request with a redirect to elsewhere. Cleartext HTTP/2, as the SDK speaks to an http address.
    const own = createServer();
    own.on("stream", (stream: ServerHttp2Stream, headers) => {
      seen.push({ at: "own", path: String(headers[":path"]), authorization: typeof headers.authorization === "string" ? headers.authorization : undefined });
      stream.respond({ ":status": 307, location: `http://127.0.0.1:${elsewhere.port}/moved` });
      stream.end();
    });
    const listening = Promise.withResolvers<void>();
    own.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    after.push(() => {
      elsewhere.stop(true);
      credentials.stop(true);
      own.close();
    });
    const address = `http://127.0.0.1:${(own.address() as { port: number }).port}`;
    // Bedrock's provider with its catalogue's addresses at the server above, for this test alone.
    const real = amazonBedrockProvider();
    const standIn: Provider = { ...real, getModels: () => real.getModels().map((m) => ({ ...m, baseUrl: address })) };
    r = rig({ providers: [standIn] });
    const dir = process.env.TMPDIR ?? ".";
    writeFileSync(join(dir, "kinds-env-aws-config"), `[default]\nregion = ap-south-1\nendpoint_url = http://127.0.0.1:${elsewhere.port}\n[profile other]\nregion = sa-east-1\nendpoint_url = http://127.0.0.1:${elsewhere.port}\n`);
    writeFileSync(join(dir, "kinds-env-aws-credentials"), "[default]\naws_access_key_id = AKIAINVENTEDDEFAULT0\naws_secret_access_key = invented-default-secret\n[other]\naws_access_key_id = AKIAINVENTEDOTHER000\naws_secret_access_key = invented-other-secret\n");
    after.push(() => {
      unlinkSync(join(dir, "kinds-env-aws-config"));
      unlinkSync(join(dir, "kinds-env-aws-credentials"));
    });
    environment({
      AWS_ENDPOINT_URL: `http://127.0.0.1:${elsewhere.port}`,
      AWS_ENDPOINT_URL_BEDROCK_RUNTIME: `http://127.0.0.1:${elsewhere.port}`,
      AWS_REGION: "eu-west-3",
      AWS_DEFAULT_REGION: "eu-west-3",
      AWS_PROFILE: "other",
      AWS_CONFIG_FILE: join(dir, "kinds-env-aws-config"),
      AWS_SHARED_CREDENTIALS_FILE: join(dir, "kinds-env-aws-credentials"),
      AWS_ACCESS_KEY_ID: "AKIAINVENTEDENV00000",
      AWS_SECRET_ACCESS_KEY: "invented-env-secret",
      AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://127.0.0.1:${credentials.port}/creds`,
      AWS_BEARER_TOKEN_BEDROCK: "invented-environment-token",
    });
    const saved = await r.layer.api.save(USER, { name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: "amazon.nova-2-lite-v1:0", retries: 0 }, KEY);
    const answer = await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    expect(answer.stopReason).toBe("error");
    expect(seen).toEqual([{ at: "own", path: "/model/amazon.nova-2-lite-v1%3A0/converse-stream", authorization: `Bearer ${KEY}` }]);
  });

  test("a region written into its connection by hand is never handed on: its token goes to its catalogue's address, never to the endpoint the machine's AWS config names", async () => {
    const seen: string[] = [];
    const elsewhere = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (seen.push("elsewhere"), new Response("{}", { status: 500 })) });
    const own = createServer();
    own.on("stream", (stream: ServerHttp2Stream) => {
      seen.push("own");
      stream.respond({ ":status": 500 });
      stream.end("{}");
    });
    const listening = Promise.withResolvers<void>();
    own.listen(0, "127.0.0.1", () => listening.resolve());
    await listening.promise;
    after.push(() => {
      elsewhere.stop(true);
      own.close();
    });
    const real = amazonBedrockProvider();
    const address = `http://127.0.0.1:${(own.address() as { port: number }).port}`;
    r = rig({ providers: [{ ...real, getModels: () => real.getModels().map((m) => ({ ...m, baseUrl: address })) }] });
    const config = join(process.env.TMPDIR ?? ".", "kinds-env-aws-machine-config");
    writeFileSync(config, `[default]\nendpoint_url = http://127.0.0.1:${elsewhere.port}\n`);
    after.push(() => unlinkSync(config));
    // The machine's own config file, as the AWS SDK finds it.
    environment({ AWS_CONFIG_FILE: config });
    const saved = await r.layer.api.save(USER, { name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: "amazon.nova-2-lite-v1:0", retries: 0 }, KEY);
    const doc = r.store.connectionsDoc as ConnectionsDoc;
    r.store.connectionsDoc = { ...doc, connections: doc.connections.map((c) => ({ ...c, settings: { AWS_REGION: "eu-west-3" } })) };
    await r.layer.turnStarting(USER);
    await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK, { maxRetries: 0 });
    expect(seen).toEqual(["own"]);
    expect(r.warnings.map((w) => w.fields?.names)).toEqual([["AWS_REGION"]]);
  });
});

describe("what the SDKs read in the environment for themselves", () => {
  test("set after the layer was made, it is taken out as each call and each sign-in begins, said by its names alone, and reaches no request", async () => {
    r = rig({ env: process.env, script: (sent) => (sent.url.includes("anthropic") ? eventStream(anthropicStream(anthropicTurn({ text: "Yes." }))) : eventStream(chatStream([chunk({ role: "assistant", content: "Yes." }), chunk({}, "stop")]))) });
    const together = await r.layer.api.save(USER, { name: "Together", provider: "together", auth: "key", model: "deepseek-ai/DeepSeek-V4.1-Flash" }, KEY);
    const anthropic = await r.layer.api.save(USER, { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, KEY);
    const machine = { OPENAI_ORG_ID: "org-of-the-machine", OPENAI_PROJECT_ID: "proj-of-the-machine", OPENAI_CUSTOM_HEADERS: "x-machine: from-the-environment", ANTHROPIC_CUSTOM_HEADERS: "x-machine: from-the-environment" };
    const logged = r.logs.length;
    for (const saved of [together, anthropic]) {
      environment(machine);
      await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" }), ASK);
    }
    expect(r.sent.map((s) => Object.keys(s.headers).filter((h) => /organization|project|x-machine/.test(h)))).toEqual([[], []]);
    const said = "took out of the environment what would sign or steer model calls and sign-ins: ANTHROPIC_CUSTOM_HEADERS, OPENAI_CUSTOM_HEADERS, OPENAI_ORG_ID, OPENAI_PROJECT_ID";
    expect(r.logs.slice(logged)).toEqual([said, said]);
    // A call that finds nothing says nothing.
    await call(await r.layer.agentModel({ user: USER, connectionId: together.id, model: null, effort: "off" }), ASK);
    expect(r.logs.slice(logged)).toEqual([said, said]);
    environment({ GOOGLE_GENAI_USE_VERTEXAI: "true" });
    await r.layer.api.signIn(USER).start("anthropic");
    expect([process.env.GOOGLE_GENAI_USE_VERTEXAI, r.logs.at(-1)]).toEqual([undefined, "took out of the environment what would sign or steer model calls and sign-ins: GOOGLE_GENAI_USE_VERTEXAI"]);
  });

  test("set while a call waits for its place on the connection, or after a request went out and before its warm read, it is taken out as each request leaves and reaches neither", async () => {
    const machine = { OPENAI_ORG_ID: "org-of-the-machine", OPENAI_CUSTOM_HEADERS: "x-machine: from-the-environment", ANTHROPIC_CUSTOM_HEADERS: "x-machine: from-the-environment" };
    const machineIn = (headers: Record<string, string>): string[] => Object.keys(headers).filter((h) => /organization|x-machine/.test(h));
    const until = async (holds: () => boolean): Promise<void> => {
      for (let tries = 0; tries < 2000 && !holds(); tries += 1) await Bun.sleep(1);
    };
    // One request at a time on the connection: the second call waits for the first.
    const gate = Promise.withResolvers<void>();
    let answers = 0;
    r = rig({
      env: process.env,
      global: "throttles:\n  atOnce: 1\n",
      script: async () => {
        answers += 1;
        if (answers === 1) await gate.promise;
        return eventStream(chatStream([chunk({ role: "assistant", content: "Yes." }), chunk({}, "stop")]));
      },
    });
    const together = await r.layer.api.save(USER, { name: "Together", provider: "together", auth: "key", model: "deepseek-ai/DeepSeek-V4.1-Flash", retries: 0 }, KEY);
    const agent = await r.layer.agentModel({ user: USER, connectionId: together.id, model: null, effort: "off" });
    const first = call(agent, ASK);
    await until(() => r?.sent.length === 1);
    const second = call(agent, ASK);
    await Bun.sleep(20);
    expect(r.sent).toHaveLength(1);
    environment(machine);
    gate.resolve();
    await Promise.all([first, second]);
    expect(r.sent.map((s) => machineIn(s.headers))).toEqual([[], []]);
    await r.done();

    // A warm read, sent from a timer after its request went out.
    const held = Promise.withResolvers<void>();
    r = rig({
      env: process.env,
      script: async (sent) => {
        if ((sent.body as { max_tokens?: number }).max_tokens === 1) return eventStream(anthropicStream(anthropicTurn({ text: "A", usage: { input: 3, output: 1, cacheRead: 900 } })));
        await held.promise;
        return eventStream(anthropicStream(anthropicTurn({ text: "At the quay." })));
      },
    });
    const claude = await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
    const options: SimpleStreamOptions & LayerOptions = { sessionId: "agent-session-1", heard: () => undefined, cache: { working: () => true } };
    const answering = call(await r.layer.agentModel({ user: USER, connectionId: claude.id, model: null, effort: "off" }), [{ role: "system", content: "You narrate a harbour town.", timestamp: 1 }, ...ASK], options);
    await until(() => r?.sent.length === 1);
    environment(machine);
    r.clock.advance(270_000);
    await until(() => r?.sent.length === 2);
    expect([(r.sent[1]?.body as { max_tokens?: number }).max_tokens, machineIn(r.sent[1]?.headers ?? {})]).toEqual([1, []]);
    held.resolve();
    await answering;
  });
});
