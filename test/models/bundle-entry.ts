// PLAN §2.1. Single-file offline entry. Inspect exactly what Pi dispatches.
import assert from "node:assert/strict";
import { createHost, defineFacet, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { HostModelsContract, ServerKind, type HostModelResolved } from "rp-harness/contracts";
import { bindHostModels } from "../../src/daemon/workers/host-bridge.ts";
import { builtinProviders, createRphModels } from "../../src/models/index.ts";

const models = createRphModels();
for (const provider of builtinProviders()) models.setProvider(provider);
for (const id of ["openai-codex", "anthropic", "github-copilot"]) {
  const auth = await models.getProvider(id)!.auth!.oauth!.toAuth({ type: "oauth", access: "example", refresh: "", expires: 0 });
  assert.equal(auth.apiKey, "example", id);
}
const aws = models.getProvider("amazon-bedrock")!;
// The real AWS adapter rejects custom fetch before issuing a request.
const result = await aws.stream(models.getModels(aws.id)[0]!, { messages: [] } as never, {
  fetch: Object.assign(() => assert.fail("unexpected request"), { preconnect: fetch.preconnect }),
}).result();
assert.match(result.errorMessage!, /Custom fetch is not supported by the Amazon Bedrock adapter/);

const host = createHost<Principal>({ address: ServerKind({}), principal: { kind: "server" }, onError: error => assert.fail(JSON.stringify(error)) });
const connections = new Map<string, HostModelResolved>();
const facet = defineFacet(server => server.serve(HostModelsContract, () => ({
  resolve: async ask => connections.get(ask.provider) ?? null,
  listProviders: async () => [], listModels: async () => [], defaultModel: async () => null,
})));
await host.load([{ name: "offline", facet }], ctx);
try {
  const bridge = bindHostModels(models, { id: "s", dbPath: "", dataDir: "", hasHostModels: true }, () => host);
  for (const [targetProvider, auth] of [
    ["openai-codex", { authKind: "oauth", apiKey: "example", headers: { "X-Client": "test" } }],
    ["github-copilot", { authKind: "oauth", apiKey: "example", baseUrl: "https://enterprise.invalid" }],
    ["cloudflare-workers-ai", { authKind: "env", env: { CLOUDFLARE_ACCOUNT_ID: "test" } }],
    ["amazon-bedrock", { authKind: "env", env: { AWS_REGION: "us-east-1" } }],
    ["openai-compatible", { authKind: "none", baseUrl: "https://local.invalid" }],
  ] as const) {
    const provider = "test-" + targetProvider;
    const modelId = models.getModels(targetProvider)[0]?.id ?? "local";
    const info: HostModelResolved = { provider, modelId, targetProvider, ...auth };
    connections.set(provider, info);
    const native = models.getProvider(targetProvider)!;
    models.setProvider({ ...native, streamSimple(model, _context, options) {
      assert.equal(model.provider, targetProvider);
      if (info.baseUrl) assert.equal(model.baseUrl, info.baseUrl);
      if (info.apiKey) assert.equal(options?.apiKey, info.apiKey);
      if (info.headers) assert.equal(options?.headers?.["X-Client"], "test");
      if (info.env) assert.deepEqual(options?.env, info.env);
      throw new Error("offline dispatch verified");
    } });
    assert.ok(await bridge.hydrate({ provider: "connection:" + provider, modelId }));
    const model = models.getModel("connection:" + provider, modelId)!;
    assert.equal(model.provider, provider);
    assert.equal((await models.getAuth(model))?.source, auth.authKind);
    const reply = await models.streamSimple(model, { messages: [] }).result();
    assert.match(reply.errorMessage!, /offline dispatch verified/, targetProvider + ": " + reply.errorMessage);
  }
} finally { await host.close(ctx); }
