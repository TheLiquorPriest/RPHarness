// PLAN.md §4.5. Invented ACP stdio agent with a real Pi Durable harness.
// Only inspect the agy preset. No real CLI login or model inference is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, LiveDoc, MemoryStorage, type TaskId } from "@earendil-works/pi-durable";
import { ApprovalSignal } from "../../src/daemon/workers/session-runtime.ts";
import { AcpClient, AcpPiBridge, createAgyAcpConfig, OwnerGate,
  type AcpConfig, type AcpPrompt } from "../../src/protocols/index.ts";
import type { PendingApproval } from "../../src/contracts/index.ts";

const config: AcpConfig = {
  name: "fixture", transport: "acp", command: process.execPath,
  args: [fileURLToPath(new URL("./fixture.ts", import.meta.url)), "mock-acp"],
};
const prompt: AcpPrompt = { sessionId: "one", prompt: [{ type: "text", text: "stamp" }] };

test("D48 launches agy acp directly with the requested argv and no login adapter", () => {
  assert.deepEqual(createAgyAcpConfig(), { name: "agy", transport: "acp", command: "agy", args: ["acp"] });
  assert.deepEqual(createAgyAcpConfig({ binaryPath: "custom-agy", cwd: "/example", extraArgs: ["--example"] }),
    { name: "agy", transport: "acp", command: "custom-agy", args: ["acp", "--example"], cwd: "/example" });
});

test("ACP requires owner enable and rejects changed options before spawn", async () => {
  const gate = new OwnerGate();
  const client = new AcpClient(config, gate);
  try {
    await assert.rejects(client.initialize(), /connection_disabled/);
    gate.enable({ ...config, args: ["other"] } as AcpConfig);
    await assert.rejects(client.initialize(), /connection_disabled/);
    gate.enable(config);
    await assert.rejects(client.newSession({ cwd: process.cwd(), mcpServers: [
      { name: "other", command: "example", args: [], env: [] },
    ] }), /connection_disabled/);
    assert.equal(client.pid, undefined);
  } finally { await client.close(); }
});

test("ACP load, prompt updates, fail-closed permission, cancellation and process group cleanup", async () => {
  const gate = new OwnerGate();
  gate.enable(config);
  const events: string[] = [];
  const waiting = Promise.withResolvers<void>();
  const client = new AcpClient(config, gate, {
    onUpdate({ update }) {
      events.push(update.sessionUpdate);
      if (update.toolCallId === "wait") waiting.resolve();
    },
  });
  let pid: number | undefined;
  try {
    const agent = await client.initialize();
    assert.equal(agent.agentCapabilities.loadSession, true);
    assert.equal(agent.protocolVersion, 1);
    pid = client.pid;
    assert.ok(pid);
    assert.equal((await client.newSession()).sessionId, "one");
    const loaded = await client.loadSession({ sessionId: "one", cwd: process.cwd(), mcpServers: [] });
    assert.equal(loaded.loaded, "one");
    assert.equal((await client.prompt(prompt)).stopReason, "refusal");
    assert.deepEqual(events, ["agent_message_chunk", "agent_thought_chunk", "agent_message_chunk", "tool_call"]);
    const immediate = client.prompt(prompt);
    await client.cancel("one");
    assert.equal((await immediate).stopReason, "cancelled");
    const running = client.prompt({ sessionId: "one", prompt: [{ type: "text", text: "wait" }] });
    await waiting.promise;
    await assert.rejects(client.prompt(prompt), /session_busy/);
    await client.cancel("one");
    assert.equal((await running).stopReason, "cancelled");
    gate.disable(config.name);
    await assert.rejects(client.prompt(prompt), /acp_closed/);
  } finally { await client.close(); }
  if (pid && process.platform !== "win32") assert.throws(() => process.kill(-pid!, 0), { code: "ESRCH" });
});

test("ACP parks on the worker ApprovalSignal, streams pi.live and commits the complete reply once", async () => {
  const registry = createRegistry();
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels() }, ctx);
  const conversation = await harness.root(ctx);
  let pending = Promise.withResolvers<PendingApproval>();
  const bridge = new AcpPiBridge({ registry, harness, conversation, sessionId: "one", agent: "fixture",
    onApproval: approval => pending.resolve(approval) });
  const gate = new OwnerGate();
  gate.enable(config);
  const client = new AcpClient(config, gate, bridge);
  try {
    await client.loadSession({ sessionId: "one", cwd: process.cwd(), mcpServers: [] });
    assert.equal((await conversation.entries({}, 10, undefined, ctx)).items.length, 0);
    const running = client.prompt(prompt);
    const approval = await pending.promise;
    const id = approval.taskId as TaskId;
    let task = await harness.getTask(id, ctx);
    while (task && ["pending", "running"].includes(task.state.status)) {
      await setImmediate();
      task = await harness.getTask(id, ctx);
    }
    assert.equal(task?.state.status, "sleeping");
    assert.deepEqual(task.state.signals, [ApprovalSignal.key(approval.key)]);
    const live = await harness.snapshot(LiveDoc, conversation.id, ctx);
    assert.deepEqual(live?.generation?.message?.content, [
      { type: "thinking", thinking: "ink" }, { type: "text", text: "A" },
    ]);
    assert.equal(await harness.signal(id, ApprovalSignal, approval.key,
      { digest: approval.digest, approved: true }, ctx), "delivered");
    assert.equal((await running).stopReason, "end_turn");
    assert.equal((await harness.snapshot(LiveDoc, conversation.id, ctx))?.generation, undefined);
    const entries = (await conversation.entries({ order: "ascending" }, 10, undefined, ctx)).items;
    assert.deepEqual(entries.map(e => e.kind), ["rph.acp.event", "rph.acp.event", "rph.acp.event", "pi.assistant"]);
    assert.deepEqual(entries[3].model?.[0].content, [
      { type: "thinking", thinking: "ink" }, { type: "text", text: "A 🌲" },
    ]);

    await bridge.onUpdate({ sessionId: "one", update: { sessionUpdate: "tool_call", toolCallId: "first" } });
    await bridge.onUpdate({ sessionId: "one", update: { sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "after tool" } } });
    await bridge.onEnd("one", { stopReason: "end_turn" });
    assert.equal((await conversation.entries({}, 1, undefined, ctx)).items[0].kind, "pi.assistant");

    pending = Promise.withResolvers<PendingApproval>();
    const wrong = client.prompt(prompt);
    const next = await pending.promise;
    assert.notEqual(next.key, approval.key);
    assert.equal(await harness.signal(next.taskId as TaskId, ApprovalSignal, next.key,
      { digest: approval.digest, approved: true }, ctx), "delivered");
    assert.equal((await wrong).stopReason, "refusal");

    pending = Promise.withResolvers<PendingApproval>();
    const interrupted = client.prompt(prompt);
    const last = await pending.promise;
    await client.cancel("one");
    assert.equal((await interrupted).stopReason, "cancelled");
    assert.equal((await harness.waitForTask(last.taskId as TaskId, ctx)).state.outcome.status, "aborted");
    assert.equal((await harness.snapshot(LiveDoc, conversation.id, ctx))?.generation, undefined);
  } finally {
    await client.close();
    await harness.close(ctx);
  }
});
