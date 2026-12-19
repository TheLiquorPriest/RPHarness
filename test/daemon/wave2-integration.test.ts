// PLAN §§2–4. End-to-end Wave 2 integration: default daemon mounts W7 /mcp with
// pluggable domain actions, W3 core + W4 tools run in the session worker, and
// shipped guidance supplies every newly added tool and gate wording.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createHost, type Principal } from "@earendil-works/chord";
import { nodeCompression } from "@earendil-works/chord/compression";
import { LATEST_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { ConversationContract, SessionContract, SessionKind } from "rp-harness/contracts";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { createRphModels } from "../../src/models/index.ts";
import { openSessionWorker } from "../../src/daemon/workers/session-runtime.ts";
import { guidanceText } from "../../src/tools/files/guidance-text.ts";
import { mcpResult } from "../../src/protocols/index.ts";

test("default daemon serves /mcp Streamable HTTP with pluggable host domain actions", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "w2-mcp-"));
  try {
    const daemon = await createRphDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      mcp: {
        namespace: "world",
        actions: [{
          name: "ping_ledger",
          description: "Check invented world ledger status.",
          inputSchema: { type: "object", properties: { region: { type: "string" } }, required: ["region"] },
          call: async (args) => mcpResult({ region: args.region, ok: true }),
        }],
      },
    });
    try {
      const mcpUrl = daemon.url + "/mcp";
      const init = await fetch(mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "initialize",
          params: { protocolVersion: LATEST_PROTOCOL_VERSION, clientInfo: { name: "test", version: "1" }, capabilities: {} },
        }),
      });
      assert.equal(init.status, 200);
      const sessionId = init.headers.get("Mcp-Session-Id");
      assert.ok(sessionId);
      const ready = await fetch(mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION, "Mcp-Session-Id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      });
      assert.equal(ready.status, 202);
      const boot = await fetch(mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION, "Mcp-Session-Id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rph_bootstrap", arguments: {} } }),
      });
      assert.equal(boot.status, 200);
      assert.equal((await boot.json()).result.structuredContent.version, "2.1.1");
      const called = await fetch(mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION, "Mcp-Session-Id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 3, method: "tools/call",
          params: { name: "rph_call", arguments: { action: "world.ping_ledger", arguments: { region: "harbor" } } },
        }),
      });
      assert.equal(called.status, 200);
      assert.deepEqual((await called.json()).result.structuredContent, { region: "harbor", ok: true });
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("shipped guidance covers W4 tools/gates and session-runtime mounts W3+W4 live pendingQuestions", async () => {
  const text = guidanceText();
  for (const tool of ["ask_user", "delegate_control", "delegate_wait", "window", "codemode", "tool_search"]) {
    assert.ok(text.tool(tool).length > 10, `missing guidance/.tools/${tool}.md`);
  }
  assert.ok(text.prompt("workflow-obligations", { missing: "outline" }).includes("outline"));
  assert.ok(text.prompt("tool-gates", {}, "approval_denied").length > 10);
  assert.ok(text.prompt("tool-gates", {}, "digest_mismatch").length > 10);

  const dir = await mkdtemp(join(tmpdir(), "w2-int-"));
  try {
    const faux = fauxProvider({ tokensPerSecond: 100000 });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("ask_user", { question: "Pick north or south?", choices: ["north", "south"] })], { stopReason: "toolUse" }),
      fauxAssistantMessage("heading north"),
    ]);
    const models = createRphModels();
    models.setProvider(faux.provider);
    const model = { provider: faux.provider.id, modelId: faux.models[0].id };
    const worker = await openSessionWorker(
      { id: "int-1", dbPath: join(dir, "session.sqlite"), dataDir: dir, model },
      ctx,
      { core: { models } },
    );
    const host = createHost<Principal>({
      address: SessionKind({ id: "int-1" }),
      principal: { kind: "worker", session: "int-1" },
      compression: nodeCompression,
      onError: console.error,
    });
    try {
      const loaded = await host.load([{ name: "rph.worker", facet: worker.facet }], ctx);
      assert.deepEqual(loaded.failed, []);
      const ref = await host.get(SessionContract, { id: "int-1" }, ctx);
      await ref.submit({ text: "which way?" }, ctx);
      for (let i = 0; i < 200 && ref.pendingQuestions.value.length === 0; i++) await delay(10);
      assert.equal(ref.pendingQuestions.value.length, 1);
      const q = ref.pendingQuestions.value[0];
      assert.equal(q.question, "Pick north or south?");
      assert.equal(await ref.answerQuestion({ taskId: q.taskId, key: q.key, answer: "north" }, ctx), true);
      for (let i = 0; i < 200 && !JSON.stringify(ref.view.value.entries.at(-1)?.model ?? []).includes("heading north"); i++) {
        await delay(10);
      }
      assert.match(JSON.stringify(ref.view.value.entries.at(-1)?.model ?? []), /heading north/);
      assert.equal(ref.pendingQuestions.value.length, 0);

      // Verify ConversationContract streams live child/fork views without polling entries().
      const lastEntryId = ref.view.value.entries.at(-1)!.id;
      const forked = await ref.fork({ entryId: lastEntryId }, ctx);
      const childRef = await host.get(ConversationContract, { id: "int-1", conversationId: forked.conversationId }, ctx);
      const watch = await childRef.view.watch(ctx);
      let sawForkReply = false;
      watch.start(async call => {
        if (call.kind === "value" && JSON.stringify(call.value.entries).includes("forked trail")) sawForkReply = true;
      });
      try {
        faux.appendResponses([fauxAssistantMessage("forked trail")]);
        await ref.submit({ conversationId: forked.conversationId, text: "take the ridge" }, ctx);
        for (let i = 0; i < 200 && !sawForkReply; i++) await delay(10);
        assert.equal(sawForkReply, true);
        assert.ok((childRef.contextInventory.value.tokens ?? 0) > 0);
      } finally {
        await watch.stop();
        childRef.release();
      }
      ref.release();
    } finally {
      await host.close(ctx);
      await worker.close(ctx);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
