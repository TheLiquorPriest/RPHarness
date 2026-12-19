// CONTRACT-SPEC §6.1. A real Pi Durable nested call waits for an invented
// MCP service, which then swaps its catalog on the same NDJSON pipe.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness, MemoryStorage, type TaskId } from "@earendil-works/pi-durable";
import { STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { bindMcpManagerToRegistry, McpClientManager, McpSession, OwnerGate } from "../../src/protocols/index.ts";
import { ndjson, object } from "../../src/protocols/rpc.ts";
import { call, ctx, done, eventually } from "../tools/session.ts";
import { fixture } from "./fixture.ts";

test("an approved namespace wakes a parked call, refreshes in place and disappears on revoke", async () => {
  const gate = new OwnerGate(), registry = createRegistry();
  const config = { name: "desk", transport: "pipe" as const, pipeId: "fixture" };
  const namespace = "mcp__desk", name = namespace + "__desk_echo";
  const extension = () => registry.snapshot().extension(namespace);
  const allowList = Promise.withResolvers<void>(), started = Promise.withResolvers<TaskId>();
  let opens = 0, lists = 0, dispatcher = fixture(1);
  let server!: ReturnType<typeof ndjson>;
  const manager = new McpClientManager(gate, [config], {
    async openPipe(_id, handlers) {
      opens++;
      const input = new PassThrough(), output = new PassThrough(), session = new McpSession();
      output.on("data", handlers.onStdout);
      server = ndjson({ input, output }, async message => {
        if (object(message) && message.method === "tools/list") {
          lists++;
          await allowList.promise;
        }
        return dispatcher.dispatch(message, session);
      }, () => session.close());
      return { write: data => input.write(data), closeStdin: () => input.end(), close: server.close, exited: server.done };
    },
  });
  const detach = bindMcpManagerToRegistry(manager, registry);
  registry.install({ name: "fixture", tools: [{
    name: "invoke", description: "Call the invented service.", parameters: { type: "object" },
    async execute(_args, api, context) {
      const task = await api.executeTool(name, { label: "blue" }, context, { namespace, wait: false });
      started.resolve(task.taskId);
      const result = await task.result(context);
      return { output: [{ type: "text", text: String(result.structuredOutput) }], isError: result.isError };
    },
  }] });
  const models = createModels(), faux = fauxProvider({ tokensPerSecond: 100000 });
  models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { registry, models }, ctx);
  try {
    await assert.rejects(manager.discover("desk"), /connection_disabled/);
    assert.equal(opens, 0);
    assert.equal(extension(), undefined);
    gate.enable(config);
    const ready = manager.discover("desk");
    assert.equal(extension()?.namespaces?.[0].pending, true);
    const root = await harness.root(ctx, { agent: { model: { provider: faux.provider.id, modelId: faux.models[0].id } } });
    harness.resume();
    faux.setResponses([call("invoke", {}), done]);
    const turn = await root.submit({ type: "input", content: "example" }, ctx);
    const id = await started.promise;
    await eventually(async () => (await harness.getTask(id, ctx))?.state.status === "sleeping" ? true : undefined);
    allowList.resolve();
    const initial = await ready;
    assert.equal(extension()?.namespaces?.[0].pending, false);
    assert.equal(extension()?.tools?.find(t => t.name === name)?.deferred, true);
    assert.equal((await turn.wait(ctx)).status, "done");
    const output = (await root.context(ctx)).messages.find(m => m.role === "toolResult");
    assert.deepEqual(output?.content, [{ type: "text", text: '{"echo":"blue"}' }]);
    const old = initial.find(t => t.remoteName === "shelf.book_0")!;
    assert.ok(old);
    dispatcher = fixture(2);
    await server.send({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
    await eventually(async () => extension()?.tools?.find(t => t.name.endsWith("__shelf_book_1")));
    assert.equal((await manager.discover("desk")).length, initial.length + 1);
    assert.equal(lists, 2);
    assert.equal(opens, 1);
    await assert.rejects(old.execute({}, {} as never, ctx), /stale_tool/);
    gate.revoke("desk");
    assert.equal(extension(), undefined);
    await server.done;
    assert.equal(manager.listServers()[0].state, "idle");
    gate.enable(config);
    await manager.discover("desk");
    server.close();
    await server.done;
    assert.equal(extension(), undefined);
  } finally {
    allowList.resolve();
    detach();
    await manager.close();
    await harness.close(ctx);
  }
});

test("stateless subscription precedes discovery, coalesces a burst and cannot revive a revoked catalog", async () => {
  const config = { name: "lab", transport: "pipe", protocol: STATELESS_PROTOCOL_VERSION, pipeId: "lab" } as const;
  const registry = createRegistry(), gate = new OwnerGate();
  const exited = Promise.withResolvers<void>(), refreshing = Promise.withResolvers<void>();
  const requests: string[] = [];
  let send!: (fields: object) => void;
  let lists = 0, finish!: () => void;
  const change = { method: "notifications/tools/list_changed" };
  const manager = new McpClientManager(gate, [config], {
    async openPipe(_id, handlers) {
      send = fields => handlers.onStdout(Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...fields }) + "\n"));
      return { exited: exited.promise, close: exited.resolve, closeStdin: exited.resolve, write(data) {
        const { method, id, params } = JSON.parse(String(data));
        requests.push(method);
        if (method === "server/discover") send({ id, result: { supportedVersions: [config.protocol],
          capabilities: { tools: { listChanged: true } } } });
        if (method === "subscriptions/listen") send({ method: "notifications/subscriptions/acknowledged",
          params: { notifications: params.notifications, _meta: { "io.modelcontextprotocol/subscriptionId": id } } });
        if (method === "tools/list") {
          const name = "version" + ++lists;
          finish = () => send({ id, result: { tools: [{ name, inputSchema: { type: "object" } }] } });
          if (lists === 1) { send(change); send(change); }
          if (lists <= 2) finish();
          else refreshing.resolve();
        }
      } };
    },
  });
  gate.enable(config);
  const detach = bindMcpManagerToRegistry(manager, registry);
  try {
    const tools = await manager.discover("lab");
    assert.deepEqual(requests, ["server/discover", "subscriptions/listen", "tools/list", "tools/list"]);
    assert.equal(tools[0].remoteName, "version2");
    assert.equal(registry.snapshot().tools()[0].tool, tools[0]);
    send(change);
    await refreshing.promise;
    gate.revoke("lab");
    finish();
    await manager.close();
    assert.equal(registry.snapshot().installed().length, 0);
  } finally {
    detach();
    await manager.close();
  }
});
