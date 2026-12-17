// PLAN.md §4.4. Exercise Pi MCP's real pipe, oversized frame and OAuth hooks
// with invented service definitions, tokens and in-memory transports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { McpMessageTooLargeError, PipeTransport, type McpPipeHandlers } from "@earendil-works/pi-mcp";
import type { McpOAuthState } from "@earendil-works/pi-mcp/oauth";
import {
  configFingerprint, createMcpHttpHandler, createMcpStdioServer, McpClientManager, OwnerGate,
} from "../../src/protocols/index.ts";
import { fixture } from "./fixture.ts";

test("owner approvals bind the whole definition and do not revive after drift", () => {
  const gate = new OwnerGate();
  const config = { name: "stdio", transport: "stdio" as const, command: "demo", args: ["a", "b"], env: { A: "1" } };
  assert.equal(gate.enabled(config), false);
  for (const change of [{ command: "other" }, { args: ["b", "a"] }, { env: { A: "2" } }, { cwd: "/" }]) {
    const digest = gate.enable(config);
    assert.match(digest, /^[a-f0-9]{64}$/);
    const lifetime = gate.require(config);
    assert.equal(gate.enabled({ ...config, ...change }), false);
    assert.equal(lifetime.aborted, true);
    assert.equal(gate.enabled(config), false);
  }
  assert.equal(configFingerprint({ a: 1, b: 2 }), configFingerprint({ b: 2, a: 1 }));
});

test("PipeTransport coalesces discovery and stale deferred tools lose their connection", async () => {
  const config = { name: "office", transport: "pipe" as const, pipeId: "pipe-1" };
  const gate = new OwnerGate();
  let opened = 0;
  const manager = new McpClientManager(gate, [config], {
    async openPipe(id, handlers) {
      opened++;
      assert.equal(id, "pipe-1");
      const input = new PassThrough(), output = new PassThrough();
      output.on("data", handlers.onStdout);
      const server = createMcpStdioServer(fixture(), { input, output });
      return { write: data => input.write(data), exited: server.done,
        closeStdin: () => input.end(), close: () => server.close() };
    },
  });
  try {
    await assert.rejects(manager.discover(config.name), /connection_disabled/);
    assert.equal(opened, 0);
    gate.enable(config);
    const [tools, again] = await Promise.all([manager.discover(config.name), manager.discover(config.name)]);
    assert.equal(opened, 1);
    assert.equal(again, tools);
    const echo = tools.find(tool => tool.name === "mcp__office__desk_echo")!;
    assert.equal(echo.deferred, true);
    assert.equal(echo.namespace?.name, "mcp__office");
    const execute = () => echo.execute({ label: "blue" }, {} as never, BACKGROUND_CONTEXT);
    assert.deepEqual((await execute() as { output: unknown }).output, [{ type: "text", text: '{"echo":"blue"}' }]);
    manager.configure({ ...config, pipeId: "pipe-2" });
    assert.equal(manager.listServers()[0].enabled, false);
    await assert.rejects(execute(), /stale_tool/);
    await assert.rejects(manager.callTool("office", "desk.echo"), /connection_disabled/);
    assert.equal(opened, 1);
  } finally { await manager.close(); }
});

test("M1 discards the entire oversize line then resumes at the next frame", async () => {
  let handlers!: McpPipeHandlers;
  const exited = Promise.withResolvers<void>();
  const pipe = new PipeTransport({ maxMessageBytes: 64, async open(input) {
    handlers = input;
    return { write() {}, closeStdin: exited.resolve, close: exited.resolve, exited: exited.promise };
  } });
  const errors: Error[] = [], messages: unknown[] = [];
  pipe.onError(error => errors.push(error));
  pipe.onMessage(message => messages.push(message));
  await pipe.start();
  try {
    handlers.onStdout(Buffer.alloc(66, 65));
    handlers.onStdout(Buffer.from('{"jsonrpc":"2.0","id":1,"result":{}}\n{"jsonrpc":"2.0","id":2,"result":{}}\n'));
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof McpMessageTooLargeError);
    assert.deepEqual(messages, [{ jsonrpc: "2.0", id: 2, result: {} }]);
  } finally { await pipe.close(); }
});

test("M1 immediately releases pending manager calls without replay", async () => {
  const gate = new OwnerGate();
  const config = { name: "x", transport: "pipe" as const, pipeId: "x", maxMessageBytes: 64 };
  gate.enable(config);
  let sends = 0;
  const manager = new McpClientManager(gate, [config], {
    async openPipe(_id, handlers) {
      const exit = Promise.withResolvers<void>();
      return { write() { sends++; handlers.onStdout(Buffer.alloc(80, 65)); },
        closeStdin: exit.resolve, close: exit.resolve, exited: exit.promise };
    },
  });
  try {
    await assert.rejects(manager.discover("x"), McpMessageTooLargeError);
    assert.equal(sends, 1);
    assert.equal(manager.listServers()[0].state, "idle");
  } finally { await manager.close(); }
});

test("M2 routes refresh at sign-in and connection, plus protocol requests, through injected fetch", async () => {
  const gate = new OwnerGate();
  const url = "https://service.invalid/mcp", issuer = "https://identity.invalid";
  const config = { name: "x", transport: "http" as const, url, oauth: { clientId: "fixture" } };
  let state: McpOAuthState = {
    serverUrl: url, clientInformation: { client_id: "fixture" },
    tokens: { access_token: "old", token_type: "Bearer", refresh_token: "renew" }, tokensExpireAt: 1,
    discovery: { authorizationServerUrl: issuer, authorizationServerMetadata: {
      issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
      response_types_supported: ["code"], token_endpoint_auth_methods_supported: ["none"],
    } },
  };
  const handler = createMcpHttpHandler(fixture());
  let refreshes = 0;
  const manager = new McpClientManager(gate, [config], {
    oauth: () => ({ store: { load: () => state, save: value => { state = value; }, withRefreshLock: fn => fn() } }),
    async fetch(input, init) {
      if (String(input) === issuer + "/token") {
        assert.match(String(init?.body), /refresh_token/);
        return Response.json({ access_token: "fresh" + ++refreshes, refresh_token: "renew",
          token_type: "Bearer", expires_in: 7200 });
      }
      assert.equal(String(input), url);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fresh2");
      return handler(new Request(input, init));
    },
  });
  try {
    const signIn = () => manager.signIn("x", "http://127.0.0.1/callback");
    await assert.rejects(signIn(), /connection_disabled/);
    gate.enable(config);
    assert.deepEqual(await signIn(), { kind: "authorized" });
    assert.equal(refreshes, 1);
    state = { ...state, tokensExpireAt: 1 };
    assert.equal((await manager.discover("x")).length, 9);
    assert.equal(refreshes, 2);
    manager.configure({ ...config, url: "https://other.invalid/mcp" });
    await assert.rejects(signIn(), /connection_disabled/);
  } finally { await manager.close(); handler.close(); }
});
