// PLAN.md §4.4. Real Pi MCP clients cross child stdio and loopback HTTP
// with the same invented domain backend on both protocol revisions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { createHost, defineFacet, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { nodeCompression } from "@earendil-works/chord/compression";
import { Authenticators, createHttp, Http } from "@earendil-works/chord/http";
import { STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { createMcpHttpHandler, McpClientManager, OwnerGate, resourceUri,
  type McpConnection } from "../../src/protocols/index.ts";
import { fixture } from "./fixture.ts";

for (const version of ["2025-11-25", STATELESS_PROTOCOL_VERSION] as const) {
  for (const transport of ["stdio", "http"] as const) {
    test(transport + " " + version + " lists and invokes all operations and pinned resources", async () => {
      const handler = createMcpHttpHandler(fixture(), request =>
        request.headers.get("x-test") === "owner" ? "desk" : undefined);
      let server: Server | undefined;
      const requests: { method?: string; session?: string; version?: string }[] = [];
      let config: McpConnection;
      if (transport === "http") {
        server = createServer((req, res) => {
          requests.push({ method: req.method, session: req.headers["mcp-session-id"] as string,
            version: req.headers["mcp-protocol-version"] as string });
          void handler.node(req, res);
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const addr = server.address();
        assert.ok(addr && typeof addr === "object");
        config = { name: "remote", transport, url: "http://127.0.0.1:" + addr.port + "/mcp",
          headers: { "x-test": "owner" } };
      } else {
        config = { name: "remote", transport, command: process.execPath,
          env: { TMPDIR: process.env.TMPDIR!, PATH: process.env.PATH! },
          args: [fileURLToPath(new URL("./fixture.ts", import.meta.url)), "mock-mcp"] };
      }
      if (version === STATELESS_PROTOCOL_VERSION) config.protocol = version;
      const gate = new OwnerGate();
      gate.enable(config);
      const manager = new McpClientManager(gate, [config]);
      const call = async (name: string, args = {}) =>
        (await manager.callTool("remote", name, args)).structuredContent;
      try {
        const tools = await manager.discover("remote");
        assert.deepEqual(tools.map(t => t.remoteName), [
          "rph_bootstrap", "rph_discover", "rph_describe", "rph_guidance", "rph_call", "rph_read",
          "rph_resume", "rph_approval_status", "desk.echo",
        ]);
        assert.deepEqual(await call("rph_bootstrap"), { ok: true, principal: transport === "http" ? "desk" : null });
        assert.deepEqual(await call("rph_discover", { query: "desk" }),
          { actions: [{ name: "desk.echo", description: "Echo a label." }] });
        const described = await call("rph_describe", { action: "desk.echo" });
        assert.equal((described as { name: string }).name, "desk.echo");
        assert.deepEqual(await call("rph_guidance"), { version: "draft" });
        assert.deepEqual(await call("rph_resume", { id: 7 }), { resumed: 7 });
        assert.deepEqual(await call("rph_approval_status"), { pending: true });
        const args = { label: "leaf" };
        assert.deepEqual(await call("desk.echo", args), { echo: "leaf" });
        assert.deepEqual(await call("rph_call", { action: "desk.echo", arguments: args }), { echo: "leaf" });
        await assert.rejects(call("desk.echo", { label: 5 }), /invalid_params/);
        await assert.rejects(call("rph_call", { action: "missing" }), /invalid_params/);
        const { resources: [{ uri }] } = await manager.listResources("remote");
        assert.match(uri, /^rph:\/\//);
        const expected = { contents: [{ uri, text: "owl" }] };
        assert.deepEqual(await manager.readResource("remote", uri), expected);
        assert.deepEqual(await call("rph_read", { uri }), expected);
        await assert.rejects(manager.readResource("remote", resourceUri({ key: "k/1", revision: "v0" })),
          /resource_missing/);
        await assert.rejects(call("rph_read", { uri: "rph://k/1" }), /invalid_params/);
      } finally {
        await manager.close();
        handler.close();
        if (server) {
          server.closeAllConnections();
          await new Promise<void>(resolve => server!.close(() => resolve()));
        }
      }
      if (transport === "http") {
        if (version === STATELESS_PROTOCOL_VERSION) {
          assert.ok(requests.length > 12 && requests.every(r =>
            !r.session && r.method === "POST" && r.version === version));
        } else {
          assert.equal(requests[0].session, undefined);
          const session = requests[1].session;
          assert.ok(session && requests.slice(1).every(r => r.session === session && r.version === version));
          assert.equal(requests.at(-1)?.method, "DELETE");
        }
      }
    });
  }
}

test("340 host actions page without collisions and route the last tool by both names", async () => {
  const handler = createMcpHttpHandler(fixture(339));
  const gate = new OwnerGate();
  const config = { transport: "http" as const, name: "test", url: "https://example.invalid/mcp" };
  gate.enable(config);
  const manager = new McpClientManager(gate, [config], { fetch: (url, init) => handler(new Request(url, init)) });
  try {
    const tools = await manager.discover("test");
    assert.equal(new Set(tools.map(tool => tool.name)).size, 348);
    const action = "shelf.book_338";
    const discovery = await manager.callTool("test", "rph_discover", { query: action });
    assert.deepEqual(discovery.structuredContent, { actions: [{ name: action }] });
    assert.deepEqual((await manager.callTool("test", action)).structuredContent, { index: 338 });
    assert.deepEqual((await manager.callTool("test", "rph_call", { action })).structuredContent, { index: 338 });
  } finally { await manager.close(); handler.close(); }
});

test("Chord mounts authenticated MCP routes using its own principal", async () => {
  const handler = createMcpHttpHandler(fixture());
  const errors: unknown[] = [];
  const host = createHost<Principal>({ compression: nodeCompression, onError: error => errors.push(error) });
  const http = createHttp(host, { listen: { host: "127.0.0.1", port: 0 }, onError: error => errors.push(error) }, ctx);
  const facet = defineFacet((_server, plugin) => {
    plugin.contribute(Authenticators, () => ({ kind: "owner" }));
    plugin.contribute(Http, { routes: handler.chord(principal => principal.kind) });
  });
  const gate = new OwnerGate();
  const manager = new McpClientManager(gate);
  try {
    await host.load([{ name: "mcp", facet }, { name: "http", facet: http.facet }], ctx);
    const { port } = await http.listening(ctx);
    const config = { name: "chord", transport: "http" as const, url: "http://127.0.0.1:" + port + "/mcp" };
    gate.enable(config);
    manager.configure(config);
    assert.deepEqual((await manager.callTool("chord", "rph_bootstrap")).structuredContent,
      { ok: true, principal: "owner" });
    assert.deepEqual(errors, []);
  } finally {
    await manager.close();
    handler.close();
    await http.close(ctx);
    await host.close(ctx);
  }
});

test("HTTP SSE, owner binding, revision checks, malformed input and expiry", async () => {
  const handler = createMcpHttpHandler(fixture(), request => request.headers.get("x-user") ?? undefined);
  const post = (body: unknown, extra = {}, method = "POST") => handler(new Request("http://localhost/mcp", {
    method, headers: { "content-type": "application/json", "x-user": "a", ...extra },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  }));
  try {
    const ping = { jsonrpc: "2.0", method: "ping", id: 7 };
    assert.equal((await post(ping, { "x-user": "" })).status, 401);
    assert.equal((await post(ping, { origin: "https://other.invalid" })).status, 403);
    assert.equal((await post(ping)).status, 400);
    const init = await post({ ...ping, method: "initialize", params: {
      protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "desk", version: "1" },
    } });
    const id = init.headers.get("mcp-session-id")!;
    assert.ok(id);
    const headers = { "Mcp-Session-Id": id, "Mcp-Protocol-Version": "2025-11-25" };
    assert.equal((await post(ping, { ...headers, "x-user": "b" })).status, 404);
    assert.equal((await post(ping, { ...headers, "Mcp-Protocol-Version": "invalid" })).status, 400);
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, headers)).status, 202);
    const response = await post(ping, { ...headers, accept: "text/event-stream" });
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    assert.match(await response.text(), /data: .*"id":7,"result":\{\}/);
    assert.equal((await post({}, headers, "DELETE")).status, 204);
    assert.equal((await post(ping, headers)).status, 404);
    const v = STATELESS_PROTOCOL_VERSION;
    const mismatch = await post({ ...ping, method: "server/discover", params: {
      _meta: { "io.modelcontextprotocol/protocolVersion": v },
    } }, { "Mcp-Protocol-Version": v, "Mcp-Method": "tools/list" });
    assert.equal(mismatch.status, 400);
    assert.match(await mismatch.text(), /-32020/);
  } finally { handler.close(); }
});
