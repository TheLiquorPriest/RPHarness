// CONTRACT §8.2 #3. Black-box verification that durable ActorState.role,
// thinkingLevel, sampling, limits, and tools survive SessionWorker eviction
// and cold respawn, and that Selector.agent always uses state.role ?? state.id.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import type { StreamOptions } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createRphClient } from "../../src/client/index.ts";
import { createRphDaemon, ensurePostgresConnection } from "../../src/daemon/index.ts";
import { openSessionWorker } from "../../src/daemon/workers/session-runtime.ts";

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

test("durable ActorState role, thinkingLevel, sampling and limits survive worker eviction and cold respawn", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-actor-durable-"));
  const dataDir = join(dir, "data");
  const guidanceDir = join(dir, "guidance");
  await put(join(guidanceDir, ".agents/reviewer/PROMPT.md"), "ROLE_GUIDANCE_REVIEWER_V1");
  await put(join(guidanceDir, ".agents/actor-slug-42/PROMPT.md"), "WRONG_RAW_SLUG_PROMPT");
  await put(join(guidanceDir, ".agents/Visible Name/PROMPT.md"), "WRONG_DISPLAY_NAME_PROMPT");

  const pg = await ensurePostgresConnection({ dataDir, databaseUrl: "" });
  const daemon = await createRphDaemon({
    dataDir,
    pg,
    workerMode: "prebuilt",
    workerBundlePath: resolve(import.meta.dirname, "../../dist/workers/rph-worker.js"),
    faux: [
      { actor: "actor-slug-42", text: "before-restart" },
      { actor: "actor-slug-42", text: "after-restart" },
    ],
    hostGuidance: {
      async roots() { return { global: guidanceDir }; },
    },
  });

  try {
    const client = await createRphClient({ url: daemon.wsUrl });
    try {
      const created = await client.createSession({ kind: "session", title: "Durable Role Test" });
      let conversationId = 0;

      // Turn 1: ensure actor using actorId + role + sampling + limits + thinkingLevel + tools.
      const s1 = await client.openSession(created.id);
      try {
        const ensured = await s1.ensureActor({
          actorId: "actor-slug-42",
          role: "reviewer",
          name: "Visible Name",
          standing: true,
          thinkingLevel: "high",
          sampling: { temperature: 0.35, topP: 0.85, maxTokens: 512, seed: 7 },
          limits: { maxTurns: 4, maxOutputTokens: 256, minAnswerTokens: 16 },
          tools: { file_write: "off" },
        });
        conversationId = ensured.conversationId;
        assert.equal(ensured.id, "actor-slug-42");
        assert.equal(ensured.role, "reviewer");
        assert.equal(ensured.name, "Visible Name");
        assert.equal(ensured.standing, true);
        assert.equal(ensured.thinkingLevel, "high");
        assert.deepEqual(ensured.sampling, { temperature: 0.35, topP: 0.85, maxTokens: 512, seed: 7 });
        assert.deepEqual(ensured.limits, { maxTurns: 4, maxOutputTokens: 256, minAnswerTokens: 16 });

        await s1.submit({ conversationId, text: "first-prompt" });
        const deadline = Date.now() + 10_000;
        let entriesText = "";
        while (Date.now() < deadline) {
          const page = await s1.entries({ conversationId, limit: 20 });
          entriesText = page.items.map(e => JSON.stringify(e)).join("\n");
          if (entriesText.includes("before-restart")) break;
          await new Promise(r => setTimeout(r, 50));
        }
        assert.match(entriesText, /ROLE_GUIDANCE_REVIEWER_V1/);
        assert.doesNotMatch(entriesText, /WRONG_RAW_SLUG_PROMPT|WRONG_DISPLAY_NAME_PROMPT/);
      } finally {
        await s1.close();
      }

      // Evict / terminate the SessionWorker completely and prove 0 workers remain.
      await daemon.stopSession(created.id);
      assert.equal(daemon.status().activeWorkers, 0);

      // Worker-free Read Plane returns persisted role, thinkingLevel, sampling & limits with 0 worker spawns.
      const coldActors = await client.readActors({ id: created.id });
      assert.equal(daemon.status().activeWorkers, 0);
      const cold = coldActors.find(a => a.id === "actor-slug-42");
      assert.ok(cold);
      assert.equal(cold.role, "reviewer");
      assert.equal(cold.thinkingLevel, "high");
      assert.deepEqual(cold.sampling, { temperature: 0.35, topP: 0.85, maxTokens: 512, seed: 7 });
      assert.deepEqual(cold.limits, { maxTurns: 4, maxOutputTokens: 256, minAnswerTokens: 16 });

      // Update role guidance on disk and respawn a brand-new cold SessionWorker for Turn 2.
      await put(join(guidanceDir, ".agents/reviewer/PROMPT.md"), "ROLE_GUIDANCE_REVIEWER_V2");
      const s2 = await client.openSession(created.id);
      try {
        await s2.submit({ conversationId, text: "second-prompt" });
        const deadline = Date.now() + 10_000;
        let entriesText = "";
        while (Date.now() < deadline) {
          const page = await s2.entries({ conversationId, limit: 20 });
          entriesText = page.items.map(e => JSON.stringify(e)).join("\n");
          if (entriesText.includes("after-restart")) break;
          await new Promise(r => setTimeout(r, 50));
        }
        assert.match(entriesText, /ROLE_GUIDANCE_REVIEWER_V2/);
        assert.doesNotMatch(entriesText, /WRONG_RAW_SLUG_PROMPT|WRONG_DISPLAY_NAME_PROMPT/);
      } finally {
        await s2.close();
      }
    } finally {
      await client.close();
    }
  } finally {
    await daemon.close();
    await pg.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("ActorState sampling and limits propagate live into Pi AI StreamOptions across cold worker reopen", { timeout: 20_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-actor-stream-"));
  const dataDir = join(dir, "data");
  const dbPath = join(dir, "seat.sqlite");
  const sessionId = "actor-stream-session";
  const observed: StreamOptions[] = [];

  const { createRphModels } = await import("../../src/models/index.ts");
  async function runTurn(
    actors?: Parameters<typeof openSessionWorker>[2] extends infer E ? E extends { core?: { actors?: infer A } } ? A : never : never,
  ) {
    const models = createRphModels();
    const faux = fauxProvider({ tokensPerSecond: 100000, models: [{ id: "faux-s", name: "Faux Stream", reasoning: true }] });
    faux.setResponses([(_context, options) => {
      observed.push({ ...(options ?? {}) });
      return fauxAssistantMessage("stream-ok");
    }]);
    models.setProvider(faux.provider);
    const storage = await openNodeSqliteStorage(dbPath, { busyTimeoutMs: 30_000 });
    const worker = await openSessionWorker({
      id: sessionId,
      dataDir,
      dbPath,
      model: { provider: faux.provider.id, modelId: "faux-s" },
    }, ctx, { storage, core: { models, ...(actors ? { actors } : {}) } });
    try {
      const sub = await worker.submitInput({ content: "ping" }, ctx);
      const settled = await sub.wait(ctx);
      assert.equal(settled.status, "done");
    } finally {
      await worker.close(ctx);
    }
  }

  try {
    await runTurn([{
      id: "lead",
      role: "analyst",
      sampling: { temperature: 0.42, topP: 0.77, maxTokens: 600, seed: 99 },
      limits: { maxTurns: 3, maxOutputTokens: 300, minAnswerTokens: 20 },
    }]);
    // Second cold worker open from disk: zero reconfiguration, sampling & limits MUST still be applied to StreamOptions.
    await runTurn();
    assert.equal(observed.length, 2);
    for (const opts of observed) {
      assert.equal(opts.temperature, 0.42);
      assert.equal(opts.maxTokens, 300);
      assert.equal(opts.minAnswerTokens, 20);
      assert.equal(opts.samplingParams?.top_p, 0.77);
      assert.equal(opts.samplingParams?.seed, 99);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
