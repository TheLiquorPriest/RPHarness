// CONTRACT §§2–5,7–9. Invented content, Pi's scripted provider, real Chord,
// a disposable PostgreSQL daemon, and a worker with native structured input.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createHost, defineFacet, type Principal } from "@earendil-works/chord";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { connectRphDaemon, createInMemoryTelemetryCollector, createRphDaemon, createRphModels, createToolSearchTool,
  getSupportedThinkingLevels, HostModelsContract, probePgVector, ServerKind, SessionContract, SessionKind,
  type HostModelAuth, type HostModelResolved, type RefusalReceipt } from "../../src/index.ts";
import { bindHostModels } from "../../src/daemon/workers/host-bridge.ts";
import { openSessionWorker } from "../../src/daemon/workers/session-runtime.ts";
import { ctx, until } from "../core/session.ts";

const oauth = { kind: "oauth", provider: "studio", accountId: "invented", accessToken: "access",
  refreshToken: "refresh", expiresAt: 4102444800000, deviceId: "device" } as const;

test("daemon reports the PG probe, publishes safe models and protects live artifact branches", { timeout: 30000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "rph-stage-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const info = { provider: "studio", modelId: "ink" };
  const resolved: HostModelResolved = { ...info, auth: oauth, apiKey: "secret", headers: { sample: "value" },
    authKind: "oauth", env: { REGION: "local" }, baseUrl: "https://example.invalid", fallback: info };
  const daemon = await createRphDaemon({ dataDir, hostModels: { listModels: async () => [resolved], resolve: async () => resolved },
    faux: [
      { calls: [{ name: "artifact_create", args: { id: "page", kind: "draft", text: "first" } }] },
      { calls: [{ name: "artifact_revise", args: { id: "page", revision: 2, text: "second" } }] },
      { calls: [{ name: "artifact_lock", args: { id: "page", revision: 3 } }] },
      { calls: [{ name: "artifact_read", args: { id: "page" } }, { name: "artifact_list", args: {} }] }, "finished",
    ] });
  try {
    await until(async () => daemon.status().ready);
    const api = daemon.url + "/api/v2/";
    const health = async () => (await fetch(api + "health")).json() as Promise<ReturnType<typeof daemon.status>>;
    const state = await health();
    assert.deepEqual([state.ok, state.ready, state.storage.postgres, state.activeWorkers], [true, true, true, 0]);
    assert.deepEqual(state.storage.pgvector, await probePgVector(daemon.pg.sql));
    assert.deepEqual(daemon.status().storage.pgvector, state.storage.pgvector);
    const client = await connectRphDaemon({ url: daemon.url });
    try {
      assert.deepEqual(await client.listModels!(), [info]);
      const { id } = await client.createSession({});
      const session = await client.openSession(id);
      try {
        assert.deepEqual(await session.listModels!(), [info]);
        assert.equal((await health()).activeWorkers, 1);
        await session.setWorkflow({ required: [{ id: "page", kind: "draft", mustLock: true }] });
        await session.submit({ text: "Write." });
        await until(async () => JSON.stringify(session.getSnapshot().view.entries.at(-1)?.model).includes("finished"));
        const tools = session.getSnapshot().view.entries.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");
        assert.equal(tools.length, 5);
        assert.ok(tools.every(m => !m.isError));
        const read = (key: string) => client.readMultiplexView({ id: key, viewerSeatId: "lead" });
        const [page] = (await read(id))!.artifacts;
        assert.deepEqual([page.revision, page.locked, page.parts[0].content], [4, true, "second"]);
        assert.equal((await session.readArtifact({ id: "page", revision: 2 }))?.text, "first");
        assert.equal((await session.listArtifacts({})).obligations[0].satisfied, true);
        assert.equal((await session.mutateArtifact({ action: "revise", id: "page", text: "third", revision: 4 })).error, "locked");
        const childId = (await session.fork({ mode: "cow" })).sessionId!;
        const remove = () => fetch(api + "sessions/" + id, { method: "DELETE" });
        const conflict = await remove();
        assert.equal(conflict.status, 409);
        assert.deepEqual(await conflict.json(), { ok: false, error: "session_has_live_branches" });
        assert.deepEqual((await read(childId))?.artifacts, [page]);
        const child = await client.openSession(childId);
        try {
          const leaf = (await child.fork({ mode: "cow" })).sessionId!;
          await child.discardBranch({});
          await assert.rejects(daemon.catalog.deleteSession(id), { code: "session_has_live_branches" });
          assert.deepEqual((await read(leaf))?.artifacts, [page]);
          assert.equal(await daemon.catalog.deleteSession(leaf), true);
        } finally { await child.close(); }
      } finally { await session.close(); }
      assert.equal((await fetch(api + "sessions/" + id, { method: "DELETE" })).status, 200);
    } finally { await client.close(); }
  } finally { await daemon.close(); }
});

test("host resolution preserves credentials, stable device ID and exact capabilities", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "rph-device-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const server = createHost<Principal>({ address: ServerKind({}), principal: { kind: "server" }, onError: console.error });
  let auth: HostModelAuth = oauth;
  const info = { provider: "route", targetProvider: "studio", modelId: "unlisted", api: "faux" };
  try {
    await server.load([{ name: "host", facet: defineFacet(host => host.serve(HostModelsContract, () => ({
      resolve: async ask => ask.provider === "route" ? { ...info, auth } : null, listModels: async () => [info],
      listProviders: async () => ["route"], defaultModel: async () => info,
    }))) }], ctx);
    const start = { id: "studio", dataDir };
    const models = createRphModels();
    const faux = fauxProvider({ provider: "studio", models: [{ id: "other", reasoning: true, maxTokens: 777 }] });
    models.setProvider(faux.provider);
    const bridge = bindHostModels(models, start, () => server);
    assert.ok(await bridge.hydrate(info, ctx));
    const model = models.getModel(info.provider, info.modelId)!;
    assert.deepEqual(getSupportedThinkingLevels(model), ["off"]);
    assert.deepEqual(model.input, ["text"]);
    assert.notEqual(model.maxTokens, 777);
    for (auth of [oauth, { kind: "api_key", apiKey: "invented" }, { kind: "env", env: { A: "a" } }, { kind: "none" }] as const) {
      assert.deepEqual(await models.resolveModelAuth("route"), auth);
      assert.equal((await models.getAuth(model))?.source, auth.kind);
    }
    const id = bridge.getDeviceId();
    assert.match(id, /^[\da-f-]{36}$/);
    assert.equal(bindHostModels(createRphModels(), { ...start, id: "next" }).getDeviceId(), id);
    models.setProvider({ ...faux.provider, auth: { ...faux.provider.auth, oauth: {
      name: "studio",
      async login(interaction, options) {
        interaction.notify({ type: "device_code", userCode: "123", verificationUri: "https://example.invalid" });
        return { type: "oauth", deviceId: options?.getDeviceId?.(), access: "local", refresh: "next", expires: oauth.expiresAt };
      },
      async refresh() { throw new Error("unexpected_refresh"); },
      async toAuth(credential) { return { apiKey: credential.access }; },
    } } });
    const steps: string[] = [];
    await bridge.signIns("studio", { notify: step => steps.push(step.type), async prompt() { throw new Error("unexpected_prompt"); } });
    assert.deepEqual(steps, ["device_code", "complete"]);
    assert.deepEqual(await models.resolveModelAuth("studio"), { kind: "oauth", provider: "studio",
      deviceId: id, accessToken: "local", refreshToken: "next", expiresAt: oauth.expiresAt });
  } finally { await server.close(ctx); }
});

test("worker fits images before admission, clamps effort and enforces seat tools with scoped spans", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "rph-input-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const id = "gallery";
  const models = createRphModels(), telemetry = createInMemoryTelemetryCollector();
  const faux = fauxProvider({ tokensPerSecond: 100000, models: [
    { id: "gallery", input: ["text", "image"] }, { id: "reasoner", reasoning: true },
  ] });
  faux.getModel().inputLimits = { images: { resize: { maxWidth: 16, maxHeight: 8, maxBytes: 256 } } };
  models.setProvider(faux.provider);
  faux.setResponses([fauxAssistantMessage([fauxToolCall("tool_search", { guide: "erase" }), fauxToolCall("erase", {})],
    { stopReason: "toolUse" }), fauxAssistantMessage("finished")]);
  const model = { provider: faux.provider.id, modelId: faux.getModel().id };
  const worker = await openSessionWorker({ id, dataDir, model, thinkingLevel: "max",
    hostTools: [{ name: "erase", description: "Erase", inputSchema: { type: "object" } }] }, ctx, {
    storage: new MemoryStorage(), core: { models, actors: [{ id: "lead", agent: { tools: [createToolSearchTool()] } }] },
    options: (_, defaults) => ({ ...defaults, telemetry }),
  });
  const host = createHost<Principal>({ address: SessionKind({ id }), principal: { kind: "worker", session: id }, onError: console.error });
  try {
    await host.load([{ name: "worker", facet: worker.facet }], ctx);
    const ref = await host.get(SessionContract, { id }, ctx);
    try {
      assert.equal(ref.view.value.docs["pi.agent"]?.thinkingLevel, "off");
      await ref.configure({ thinkingLevel: "high" }, ctx);
      assert.equal(ref.view.value.docs["pi.agent"]?.thinkingLevel, "off");
      await ref.configure({ model: { ...model, modelId: "reasoner" }, thinkingLevel: "max" }, ctx);
      assert.equal(ref.view.value.docs["pi.agent"]?.thinkingLevel, "high");
      await ref.configure({ model }, ctx);
      assert.equal(ref.view.value.docs["pi.agent"]?.thinkingLevel, "off");
      const data = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAAHElEQVR4nO3BAQEAAACCIP+vbkhAAQAAAAAAbwYYIAAB9mAlHQAAAABJRU5ErkJggg==";
      const sub = await worker.submitInput({ content: [{ type: "image", mimeType: "image/png", data }] }, ctx);
      assert.equal((await sub.wait(ctx)).status, "done");
      const messages = (await ref.entries({}, ctx)).items.flatMap(e => e.model ?? []);
      const user = messages.find(m => m.role === "user")!;
      const image = typeof user.content !== "string" && user.content[0];
      assert.ok(image && image.type === "image");
      const png = Buffer.from(image.data, "base64");
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [16, 8]);
      const results = messages.filter(m => m.role === "toolResult");
      assert.match(JSON.stringify(results.find(m => m.toolName === "tool_search")?.content), /found.*false/);
      assert.match(JSON.stringify(results.find(m => m.toolName === "erase")?.content), /tool_forbidden/);
      for (const name of ["rph.model.call", "rph.tool.call"]) {
        const spans = telemetry.getSpans().filter(s => s.name === name);
        assert.equal(spans.length, 2);
        assert.ok(spans.every(s => s.attributes.sessionId === id && s.attributes.seatId === "lead"));
      }
    } finally { ref.release(); }
  } finally { await host.close(ctx); await worker.close(ctx); }
});

for (const reason of ["policy_refusal", "rate_limited"]) test("host fallback with a redacted receipt for " + reason, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "rph-retry-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const host = createHost<Principal>({ address: ServerKind({}), principal: { kind: "server" }, onError: console.error });
  const models = createRphModels(), receipts: RefusalReceipt[] = [];
  const faux = fauxProvider({ provider: "studio", tokensPerSecond: 100000, models: [{ id: "ink" }, { id: "pen" }] });
  models.setProvider(faux.provider);
  const model = { provider: "route", modelId: "ink" }, fallback = { provider: "reserve", modelId: "pen" };
  const seen: string[] = [];
  faux.setResponses([(_context, options, _, m) => {
    seen.push(m.id, options?.apiKey ?? "");
    return fauxAssistantMessage("", { stopReason: "error", errorMessage: reason });
  }, (_context, _options, _, m) => { seen.push(m.id); return fauxAssistantMessage("done"); }]);
  try {
    await host.load([{ name: "host", facet: defineFacet(server => server.serve(HostModelsContract, () => ({
      resolve: async ask => ({ provider: ask.provider, modelId: ask.modelId, targetProvider: "studio", auth: oauth,
        ...(ask.provider === model.provider && { fallback }) }),
      listModels: async () => [model], listProviders: async () => ["route"], defaultModel: async () => model,
    }))) }], ctx);
    const worker = await openSessionWorker({ id: "retry", dataDir, model, hasHostModels: true }, ctx, {
      storage: new MemoryStorage(), getHost: () => host,
      core: { models, retry: { onReceipt(receipt) { receipts.push(receipt); } } },
    });
    try {
      worker.resume();
      const sub = await worker.submitInput({ content: "Example." }, ctx);
      assert.equal((await sub.wait(ctx)).status, "done");
      assert.deepEqual(seen, ["ink", "access", "pen"]);
      assert.deepEqual(receipts.map(r => [r.provider, r.fallbackProvider, r.reason]), [["route", "reserve", reason]]);
      assert.match(JSON.stringify(receipts[0].preservedRequest), /Example/);
      assert.doesNotMatch(JSON.stringify(receipts), /refreshToken|accessToken/);
    } finally { await worker.close(ctx); }
  } finally { await host.close(ctx); }
});
