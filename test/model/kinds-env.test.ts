// What the process's environment says of a provider's address, account, region or credentials
// reaches no call: pi-ai reads only a call's own `env` (its switch, `setProviderEnvFallback`, off for
// every layer), and the SDKs under it are given every value they would read for themselves. For
// each kind that reads an address or an account from the environment, with the variable set after
// the layer was made (so that nothing took it out), the request goes to the connection's own place.
// For Bedrock, whose client is the AWS SDK's own and takes no fetch: with the AWS SDK's endpoints,
// region, profile, keys, config files and credential service all naming somewhere else, its call
// goes to its catalogue's address (here a server of this file's, standing in for AWS's), signed with
// the connection's token and nothing of the machine's, and a redirect from there is not followed.
// Keys, accounts and addresses are invented.

import { afterEach, describe, expect, test } from "bun:test";
import { unlinkSync, writeFileSync } from "node:fs";
import { type ServerHttp2Stream, createServer } from "node:http2";
import { join } from "node:path";
import type { Message, Provider } from "@earendil-works/pi-ai";
import { amazonBedrockProvider } from "@earendil-works/pi-ai/providers/amazon-bedrock";
import type { Rig } from "./support";
import { anthropicStream, anthropicTurn, call, eventStream, rig, USER } from "./support";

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
});
