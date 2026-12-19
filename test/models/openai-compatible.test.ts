// PLAN §§3,5, 2.1.1.2. Real local HTTP /v1/chat/completions SSE end-to-end test
// for the native openai-compatible provider and bindHostModels routing.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createHost, defineFacet, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { HostModelsContract, ServerKind, type HostModelResolved } from "rp-harness/contracts";
import { bindHostModels } from "../../src/daemon/workers/host-bridge.ts";
import {
  builtinProviders,
  createCredentialStore,
  createRphModels,
  OPENAI_COMPATIBLE_PROVIDER,
} from "../../src/models/index.ts";

interface SeenRequest {
  method: string;
  url: string;
  authorization?: string;
  model?: string;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function startCompletionsServer() {
  const seen: SeenRequest[] = [];
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) as { model?: string } : {};
    seen.push({
      method: req.method ?? "",
      url: req.url ?? "",
      authorization: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
      model: body.model,
    });
    if (req.url !== "/v1/chat/completions") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `unexpected path: ${req.url}` } }));
      return;
    }
    const chunk = (delta: Record<string, string>, finish: string | null) =>
      `data: ${JSON.stringify({
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: 1,
        model: body.model ?? "unknown",
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.end(`${chunk({ role: "assistant", content: "Hello " }, null)}${chunk({ content: "from chat completions." }, null)}${chunk({}, "stop")}data: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    seen,
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}

function assistantText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  return content.filter(part => part.type === "text").map(part => part.text ?? "").join("");
}

test("native openai-compatible provider streams /v1/chat/completions with CredentialStore and options.apiKey", async () => {
  const server = await startCompletionsServer();
  try {
    const secrets = createCredentialStore();
    await secrets.modify(OPENAI_COMPATIBLE_PROVIDER, async () => ({ type: "api_key", key: "stored-compat-key" }));
    const models = createRphModels({ credentials: secrets });
    const provider = models.getProvider(OPENAI_COMPATIBLE_PROVIDER);
    assert.ok(provider);
    assert.equal(models.getModel(OPENAI_COMPATIBLE_PROVIDER, "custom-local-model"), undefined);

    const model = {
      id: "custom-local-model",
      provider: OPENAI_COMPATIBLE_PROVIDER,
      name: "Custom Local Model",
      api: "openai-completions" as const,
      baseUrl: server.baseUrl,
      reasoning: false,
      input: ["text" as const],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32_768,
      maxTokens: 2_048,
    };

    const fromStore = await models.streamSimple(model, {
      messages: [{ role: "user", content: "hi", timestamp: 1 }],
    }).result();
    assert.equal(fromStore.stopReason, "stop", fromStore.errorMessage ?? "");
    assert.equal(assistantText(fromStore.content), "Hello from chat completions.");

    const fromOption = await models.streamSimple(model, {
      messages: [{ role: "user", content: "hi again", timestamp: 2 }],
    }, { apiKey: "override-option-key" }).result();
    assert.equal(fromOption.stopReason, "stop", fromOption.errorMessage ?? "");
    assert.equal(assistantText(fromOption.content), "Hello from chat completions.");

    assert.equal(server.seen.length, 2);
    assert.equal(server.seen[0]?.method, "POST");
    assert.equal(server.seen[0]?.url, "/v1/chat/completions");
    assert.equal(server.seen[0]?.authorization, "Bearer stored-compat-key");
    assert.equal(server.seen[0]?.model, "custom-local-model");
    assert.equal(server.seen[1]?.url, "/v1/chat/completions");
    assert.equal(server.seen[1]?.authorization, "Bearer override-option-key");
  } finally {
    await server.close();
  }
});

test("bindHostModels routes openai-compatible and openai-completions models to /v1/chat/completions end-to-end", async () => {
  const server = await startCompletionsServer();
  const entries: Record<string, HostModelResolved> = {
    "keyless": {
      provider: "keyless", modelId: "local", targetProvider: "openai-compatible",
      baseUrl: server.baseUrl, authKind: "none",
    },
    "uuid-compat": {
      provider: "uuid-compat",
      targetProvider: "openai-compatible",
      modelId: "qwen-custom-72b",
      connectionName: "Local vLLM",
      api: "openai-completions",
      baseUrl: server.baseUrl,
      contextWindow: 131_072,
      maxTokens: 8_192,
      apiKey: "host-compat-key",
    },
    "openai-compatible": {
      provider: "openai-compatible",
      modelId: "llama-local-8b",
      baseUrl: server.baseUrl,
      apiKey: "direct-compat-key",
    },
    "uuid-completions-only": {
      provider: "uuid-completions-only",
      modelId: "mistral-custom",
      api: "openai-completions",
      baseUrl: server.baseUrl,
      apiKey: "inferred-compat-key",
    },
    "uuid-openai-chat": {
      provider: "uuid-openai-chat",
      targetProvider: "openai",
      modelId: "proxy-chat-model",
      api: "openai-completions",
      baseUrl: server.baseUrl,
      apiKey: "openai-chat-key",
    },
  };

  const models = createRphModels();
  for (const p of builtinProviders()) models.setProvider(p);
  const host = createHost<Principal>({ address: ServerKind({}), principal: { kind: "server" }, onError() {} });
  const facet = defineFacet(serverFacet => {
    serverFacet.serve(HostModelsContract, () => ({
      resolve: async ask => entries[ask.provider] ?? null,
      listProviders: async () => ["openai", OPENAI_COMPATIBLE_PROVIDER],
      listModels: async () => Object.values(entries),
      defaultModel: async () => null,
    }));
  });
  await host.load([{ name: "test.openai-compat", facet }], ctx);
  try {
    const bridge = bindHostModels(models, { id: "s1", dbPath: "/dev/null", dataDir: "/dev/null", hasHostModels: true }, () => host);
    bridge.registerAll(Object.values(entries));

    for (const [provider, expectedKey] of [
      ["keyless", undefined],
      ["uuid-compat", "host-compat-key"],
      ["openai-compatible", "direct-compat-key"],
      ["uuid-completions-only", "inferred-compat-key"],
      ["uuid-openai-chat", "openai-chat-key"],
    ] as const) {
      const info = entries[provider]!;
      const model = models.getModel(provider, info.modelId);
      assert.ok(model, `expected hydrated model for ${provider}/${info.modelId}`);
      assert.equal(model.api, "openai-completions");
      assert.notEqual(model.baseUrl, server.baseUrl);
      const result = await models.streamSimple(model, {
        messages: [{ role: "user", content: "hello", timestamp: 1 }],
      }).result();
      assert.equal(result.stopReason, "stop", `${provider}: ${result.errorMessage}`);
      assert.equal(assistantText(result.content), "Hello from chat completions.");
      const req = server.seen.at(-1);
      assert.equal(req?.url, "/v1/chat/completions");
      assert.equal(req?.authorization, expectedKey ? `Bearer ${expectedKey}` : undefined);
      assert.equal(req?.model, info.modelId);
    }

    assert.equal(server.seen.length, 5);
  } finally {
    await host.close(ctx);
    await server.close();
  }
});
