// His MCP servers as the harness keeps them (§5.4, P15, §16): one started by its command line and one
// reached at its address, each with a secret named in his file. What a call is answered with, in the
// file's lines (never their wording); a secret taken out of everything that leaves; a call past its
// time, an answer past the read limit and a server that dies, each said and the server started again;
// a server waiting for its switch, and one switched off. Every server, name and value is invented.
// The servers are real processes and the limits are real time: what is held is how the harness meets
// them, so no clock of the tests' own stands in.
import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Server } from "bun";
import type { HostTool, JsonValue, SwitchesPort } from "../../src/contract";
import { createMcpToolName, McpMessageTooLargeError, StdioTransport } from "@earendil-works/pi-mcp";
import { McpServers, type McpTerms } from "../../src/external/mcp/servers";
import type { Guidance, PromptPart } from "../../src/files/api";
import { type McpServer, parseMcp } from "../../src/files/mcp";
import { Registry } from "../../src/tools";
import { toolState } from "../../src/tools/search/reach";
import { alive, ctx, ends, FIXTURE_SERVER, lineOf, quiet, secrets, textOf, toolNamed, USER, words } from "./support";

const SECRET = "fixture-secret-value-7731";
const ON: SwitchesPort = { state: async () => "on" };
const guidance = { tool: async () => undefined } as unknown as Guidance;
const terms = (more: Partial<McpTerms> = {}): McpTerms => ({ commandTimeout: 5_000, httpTimeout: 5_000, answerMax: 1 << 20, secrets, startMs: 10_000, callMs: 5_000, ...more });

const started = (name = "harbor"): McpServer => ({ name, runs: { command: FIXTURE_SERVER }, env: { FIXTURE_SECRET: [{ secret: "harbor-key" }] }, path: ".tools/mcp.json", level: "global" });

let servers: McpServers | undefined;
let http: Server<undefined> | undefined;
const leftChildren: number[] = [];
afterEach(async () => {
  await servers?.close();
  servers = undefined;
  http?.stop(true);
  http = undefined;
  for (const pid of leftChildren.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
});

function keep(switches: SwitchesPort = ON, secret: (name: string) => string | undefined = (name) => (name === "harbor-key" ? SECRET : undefined)): McpServers {
  servers = new McpServers({ switches, secret: async (_user, name) => secret(name), log: quiet });
  return servers;
}

/** Its pids, and the child it left in its group remembered for the end of the test. */
async function pidsOf(tools: readonly HostTool[]): Promise<{ server: number; child: number }> {
  const pids = JSON.parse(textOf(await toolNamed(tools, "pids").run({}, ctx()))) as { server: number; child: number };
  leftChildren.push(pids.child);
  return pids;
}

test("a server started by its command line: its tools listed under its family, a call answered", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms(), words);
  expect(tools.every((tool) => tool.family === "harbor" && tool.tier === "external" && tool.switchable?.kind === "mcp-server" && tool.switchable.target === FIXTURE_SERVER)).toBe(true);
  expect(tools.length).toBe(9);
  const echoed = await toolNamed(tools, "echo").run({ tide: "high" }, ctx());
  expect(textOf(echoed)).toBe('{"tide":"high"}');
  expect(echoed.error).toBeUndefined();
  await pidsOf(tools);
});

test("its secret reaches it by its variable, nothing else of the harness's environment does, and the secret is taken out of its answer", async () => {
  process.env["FIXTURE_LEAK"] = "fixture-leak";
  try {
    const tools = await keep().tools(USER, [started()], guidance, terms(), words);
    expect(textOf(await toolNamed(tools, "env").run({}, ctx()))).toBe("secret=[secret] leak=none");
    await pidsOf(tools);
  } finally {
    delete process.env["FIXTURE_LEAK"];
  }
});

test("a call its server refuses fails, with the secret taken out of the failure's words", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms(), words);
  const refused = await toolNamed(tools, "refuse").run({}, ctx()).then(
    () => "answered",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(refused).toContain("[secret]");
  expect(refused).not.toContain(SECRET);
  await pidsOf(tools);
});

test("a call stopped with its run ends as stopped", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms(), words);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 200);
  await expect(toolNamed(tools, "slow").run({ ms: 3_000 }, ctx(stop.signal))).rejects.toThrow();
  await pidsOf(tools);
});

test("a server of Pi's shape, as his file writes it: its variable names its secret with text around it, and its own timeout stands over mcp.callTimeoutSeconds", async () => {
  const text = JSON.stringify({ mcpServers: { harbor: { command: process.execPath, args: [join(import.meta.dir, "fixtures", "mcp-server.ts")], env: { FIXTURE_SECRET: "Bearer ${harbor-key}" }, timeout: 0.3 } } });
  const { servers: read, problems } = parseMcp({ status: "read", path: ".tools/mcp.json", level: "global", kind: "yours", text, start: 1, end: 1, lines: 1, bytes: Buffer.byteLength(text), hash: "0".repeat(64), modified: 0 });
  expect(problems).toEqual([]);
  const server = read[0]?.server;
  if (server === undefined) throw new Error("The server was not read.");
  const tools = await keep().tools(USER, [server], guidance, terms({ callMs: 60_000 }), words);
  expect(textOf(await toolNamed(tools, "env").run({}, ctx()))).toBe("secret=Bearer [secret] leak=none");
  expect(lineOf(await toolNamed(tools, "slow").run({ ms: 2_000 }, ctx()))).toEqual(["server_silent", { tool: toolNamed(tools, "slow").name, seconds: 0.3 }]);
  await pidsOf(tools);
});

test("the folder a server starts in is part of what its switch allows: a server with none keeps its line as its target, and one whose folder changed waits again", async () => {
  expect(McpServers.target(started())).toBe(FIXTURE_SERVER);
  const inTools: McpServer = { ...started(), runs: { command: FIXTURE_SERVER, cwd: import.meta.dir } };
  expect(McpServers.target(inTools)).toBe(`${FIXTURE_SERVER} (in ${import.meta.dir})`);
  const allowed = new Set([McpServers.target(inTools)]);
  const switches: SwitchesPort = { state: async (_user, thing) => (allowed.has(thing.target) ? "on" : "waiting") };
  const tools = await keep(switches).tools(USER, [inTools], guidance, terms(), words);
  expect(textOf(await toolNamed(tools, "echo").run({ tide: "high" }, ctx()))).toBe('{"tide":"high"}');
  await pidsOf(tools);
  const moved: McpServer = { ...started(), runs: { command: FIXTURE_SERVER, cwd: join(import.meta.dir, "fixtures") } };
  expect((await servers?.tools(USER, [moved], guidance, terms(), words))?.map((tool) => [tool.name, tool.switchable?.target])).toEqual([["mcp__harbor", `${FIXTURE_SERVER} (in ${join(import.meta.dir, "fixtures")})`]]);
});

test("a call whose server sends nothing for mcp.callTimeoutSeconds is given up and said", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms({ callMs: 300 }), words);
  const slow = await toolNamed(tools, "slow").run({ ms: 2_000 }, ctx());
  expect(lineOf(slow)).toEqual(["server_silent", { tool: toolNamed(tools, "slow").name, seconds: 0.3 }]);
  expect(slow.error).toBe(true);
  await pidsOf(tools);
});

test("a server that dies in a call is said, and is started again at the next call", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms(), words);
  const first = await pidsOf(tools);
  const died = await toolNamed(tools, "die").run({}, ctx());
  expect(lineOf(died)).toEqual(["server_stopped", { tool: toolNamed(tools, "die").name, server: "harbor" }]);
  expect(died.error).toBe(true);
  const again = await pidsOf(tools);
  expect(again.server).not.toBe(first.server);
  expect(textOf(await toolNamed(tools, "echo").run({ bell: 1 }, ctx()))).toBe('{"bell":1}');
});

test("an answer past tools.maxAnswerBytes stops the server, said as stopped, and the next call starts it again", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms({ answerMax: 64 * 1024 }), words);
  const first = await pidsOf(tools);
  const big = await toolNamed(tools, "big").run({ bytes: 256 * 1024 }, ctx());
  expect(lineOf(big)).toEqual(["server_stopped", { tool: toolNamed(tools, "big").name, server: "harbor" }]);
  expect((await pidsOf(tools)).server).not.toBe(first.server);
});

test("closing ends every server", async () => {
  const kept = keep();
  const tools = await kept.tools(USER, [started()], guidance, terms(), words);
  const { server } = await pidsOf(tools);
  await kept.close();
  expect(await ends(server)).toBe(true);
});

test("a server's tool whose name another tool already holds is held too, under Pi's name with its hash, and a name of the former form finds its tool", async () => {
  const held = "mcp__harbor__echo";
  const tools = await keep().tools(USER, [started()], guidance, terms(), words, (name) => name === held);
  const echo = createMcpToolName("harbor", "echo", () => true);
  expect(echo).not.toBe(held);
  expect(tools.map((tool) => tool.name)).toContain(echo);
  const host: HostTool = { name: held, family: "fixture", tier: "read", description: "The host's own echo.", parameters: { type: "object", properties: {} }, run: async () => ({ content: [] }) };
  const registry = new Registry([], [host], tools);
  expect([registry.has(held), registry.has(echo)]).toEqual([true, true]);
  expect(registry.hold(["harbor_parts"]).tools.map((tool) => tool.name)).toEqual(["mcp__harbor__parts"]);
  await pidsOf(tools);
});

test("a server's tool reads its guide under its old name, and never a guide under a name another tool bears as its own", async () => {
  const guide = (text: string) => ({ format: "template", header: {}, render: () => ({ text }) }) as unknown as PromptPart;
  const guides: Record<string, PromptPart> = { harbor_echo: guide("The harbor's echo, by its old guide."), harbor_parts: guide("The host's own harbor_parts.") };
  const reading = { tool: async (name: string) => guides[name] } as unknown as Guidance;
  const tools = await keep().tools(USER, [started()], reading, terms(), words, (name) => name === "harbor_parts");
  expect([toolNamed(tools, "echo").description, toolNamed(tools, "parts").description === "The host's own harbor_parts."]).toEqual(["The harbor's echo, by its old guide.", false]);
  await pidsOf(tools);
});

test("a server waiting for its switch stands as one tool that runs nothing; one switched off gives none", async () => {
  const waiting = await keep({ state: async () => "waiting" }).tools(USER, [started()], guidance, terms(), words);
  expect(waiting.length).toBe(1);
  expect(waiting[0]?.name).toBe("mcp__harbor");
  expect(waiting[0]?.family).toBe("harbor");
  expect(lineOf(await (waiting[0] as HostTool).run({}, ctx()))[0]).toBe("not_switched_on");
  await servers?.close();
  expect(await keep({ state: async () => "off" }).tools(USER, [started()], guidance, terms(), words)).toEqual([]);
});

test("a server whose secret is not set is not started and offers no tools", async () => {
  const warned: string[] = [];
  servers = new McpServers({ switches: ON, secret: async () => undefined, log: { ...quiet, warn: (message, data) => warned.push(`${message} ${JSON.stringify(data)}`) } });
  expect(await servers.tools(USER, [started()], guidance, terms(), words)).toEqual([]);
  expect(warned.join("\n")).toContain("FIXTURE_SECRET");
});

/** A server reached at an address: one POST a message, JSON back; a stream asked for by GET is refused, as the protocol lets it be. */
function serveAt(answer: (method: string, params: Record<string, JsonValue>, headers: Headers) => unknown, before?: (req: Request) => Response | undefined): string {
  http = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const early = before?.(req);
      if (early !== undefined) return early;
      if (req.method === "GET") return new Response(null, { status: 405 });
      if (req.method !== "POST") return new Response(null, { status: 200 });
      const asked = (await req.json()) as { id?: JsonValue; method: string; params?: Record<string, JsonValue> };
      if (asked.id === undefined) return new Response(null, { status: 202 });
      const result = answer(asked.method, asked.params ?? {}, req.headers);
      return Response.json(result === undefined ? { jsonrpc: "2.0", id: asked.id, error: { code: -32601, message: "Not offered." } } : { jsonrpc: "2.0", id: asked.id, result });
    },
  });
  return `http://localhost:${http.port}/mcp`;
}

const reached = (address: string): McpServer => ({ name: "beacon", runs: { address, headers: { "x-fixture-key": [{ secret: "beacon-key" }] } }, env: {}, path: ".tools/mcp.json", level: "global" });

test("fragmented oversized stdio emits one typed error and recovers at the next line before self-exit", async () => {
  const transport = new StdioTransport({
    command: process.execPath,
    args: ["-e", `for (let i = 0; i < 4; i++) await Bun.write(Bun.stdout, "x".repeat(65536));
      await Bun.write(Bun.stdout, '\\n{"jsonrpc":"2.0","method":"ok"}\\n');`],
    inheritEnv: false,
    maxMessageBytes: 64,
  });
  const errors: Error[] = [];
  const messages: unknown[] = [];
  const closed = Promise.withResolvers<void>();
  transport.onError((error) => errors.push(error));
  transport.onMessage((message) => messages.push(message));
  transport.onClose(() => closed.resolve());
  try {
    await transport.start();
    await closed.promise;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(McpMessageTooLargeError);
    expect(errors[0]).toMatchObject({ maxMessageBytes: 64 });
    expect(messages).toEqual([{ jsonrpc: "2.0", method: "ok" }]);
  } finally {
    await transport.close();
  }
});

test("a server reached at its address is sent its secret as its header, and the secret is taken out of the answer", async () => {
  const address = serveAt((method, params, headers) => {
    if (method === "initialize") return { protocolVersion: params["protocolVersion"] ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fixture-beacon", version: "1" } };
    if (method === "tools/list") return { tools: [
      { name: "other", inputSchema: { type: "object", properties: { list: { type: "array", items: { type: "object", properties: { "bad key": { type: "string" } } } } } } },
      { name: "light", inputSchema: { type: "object", properties: {} } },
    ] };
    if (method === "tools/call") return { content: [{ type: "text", text: `key=${headers.get("x-fixture-key") ?? "none"}` }] };
    return undefined;
  });
  const tools = await keep(ON, (name) => (name === "beacon-key" ? SECRET : undefined)).tools(USER, [reached(address)], guidance, terms(), words);
  expect(tools).toHaveLength(1);
  expect(textOf(await toolNamed(tools, "light").run({}, ctx()))).toBe("key=[secret]");
});

test("an address that answers with a redirect is not followed: the server is not reached, and why is kept for the list", async () => {
  const address = serveAt(() => undefined, (req) => (req.method === "POST" ? new Response(null, { status: 307, headers: { location: "http://localhost:1/elsewhere" } }) : undefined));
  const server = reached(address);
  const kept = keep(ON, (name) => (name === "beacon-key" ? SECRET : undefined));
  expect(await kept.tools(USER, [server], guidance, terms(), words)).toEqual([]);
  expect(kept.problem(USER, server)).toBeDefined();
});

test("a call whose server reports its progress goes on past mcp.callTimeoutSeconds, its progress shown in the live view", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms({ callMs: 400 }), words);
  const updates: JsonValue[] = [];
  const slow = await toolNamed(tools, "slow").run({ steps: 4, ms: 250, progress: true }, ctx(new AbortController().signal, (partial) => updates.push(partial.details ?? null)));
  expect(textOf(slow)).toBe("done");
  expect(updates).toEqual([1, 2, 3, 4].map((progress) => ({ server: "harbor", progress, total: 4, message: `step ${progress}` })));
  await pidsOf(tools);
});

test("closing ends the server's whole process group, what it started with it", async () => {
  const kept = keep();
  const tools = await kept.tools(USER, [started()], guidance, terms(), words);
  const { server, child } = await pidsOf(tools);
  await kept.close();
  expect(await ends(server)).toBe(true);
  expect(await ends(child)).toBe(true);
});

test("a server that dies takes what it started with it", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms(), words);
  const { child } = await pidsOf(tools);
  expect(lineOf(await toolNamed(tools, "die").run({}, ctx()))[0]).toBe("server_stopped");
  expect(await ends(child)).toBe(true);
  await pidsOf(tools);
});

test("each part of an answer as the model can take it: text, a picture and an embedded text as themselves; sound, a resource only named and data that is neither in their lines", async () => {
  const tools = await keep().tools(USER, [started()], guidance, terms(), words);
  const parts = await toolNamed(tools, "parts").run({}, ctx());
  const tool = toolNamed(tools, "parts").name;
  expect(parts.content).toEqual([
    { type: "text", text: "a part" },
    { type: "image", data: Buffer.from("fixture image").toString("base64"), mimeType: "image/png" },
    { type: "text", text: words("mcp_audio", { tool, mime: "audio/wav" }) ?? "" },
    { type: "text", text: words("mcp_resource_link", { name: "tide", uri: "fixture://tide", server: "harbor", read: "read_mcp_resource", mime: "text/plain", description: "The tide table." }) ?? "" },
    { type: "text", text: "an embedded note" },
    { type: "image", data: Buffer.from("fixture embedded image").toString("base64"), mimeType: "image/png" },
    { type: "text", text: words("mcp_binary", { uri: "fixture://chart.bin", bytes: 13, mime: "application/octet-stream" }) ?? "" },
  ]);
  await pidsOf(tools);
});

test("a resource a server names while it offers no resources is said with its address and no tool to read it, not given as data", async () => {
  const server: McpServer = { ...started(), runs: { command: `${FIXTURE_SERVER} --no-resources` } };
  const tools = await keep().tools(USER, [server], guidance, terms(), words);
  const parts = await toolNamed(tools, "parts").run({}, ctx());
  expect(parts.content[3]).toEqual({ type: "text", text: words("mcp_resource_link", { name: "tide", uri: "fixture://tide", server: "harbor", mime: "text/plain", description: "The tide table." }) ?? "" });
  await pidsOf(tools);
});

/** The server, started by its command line with these flags. */
const flagged = (...flags: string[]): McpServer => ({ ...started(), runs: { command: [FIXTURE_SERVER, ...flags].join(" ") } });

test("a server is kept by exactly what its switch allows: the same line in another folder is another server, answered from its own folder", async () => {
  const servers = keep();
  const inHere: McpServer = { ...started(), runs: { command: FIXTURE_SERVER, cwd: import.meta.dir } };
  const inFixtures: McpServer = { ...started(), runs: { command: FIXTURE_SERVER, cwd: join(import.meta.dir, "fixtures") } };
  const here = await servers.tools(USER, [inHere], guidance, terms(), words);
  expect(textOf(await toolNamed(here, "where").run({}, ctx()))).toBe(import.meta.dir);
  const there = await servers.tools(USER, [inFixtures], guidance, terms(), words);
  expect(textOf(await toolNamed(there, "where").run({}, ctx()))).toBe(join(import.meta.dir, "fixtures"));
  await pidsOf(here);
  await pidsOf(there);
});

test("a call's, a server's own and a start's time past what a timer can wait is held to the longest it can, not given up at once", async () => {
  const long = 3_000_000_000;
  const tools = await keep().tools(USER, [started()], guidance, terms({ callMs: long, startMs: long }), words);
  expect(tools.length).toBe(9);
  expect(textOf(await toolNamed(tools, "slow").run({ ms: 300 }, ctx()))).toBe("done");
  await pidsOf(tools);
  await servers?.close();
  const own = await keep().tools(USER, [{ ...started(), timeout: long / 1000 }], guidance, terms(), words);
  expect(textOf(await toolNamed(own, "slow").run({ ms: 300 }, ctx()))).toBe("done");
  await pidsOf(own);
});

test("a server's description of a tool and its schema reach the model with its secrets taken out", async () => {
  const tools = await keep().tools(USER, [flagged("--keyed")], guidance, terms(), words);
  const echo = toolNamed(tools, "echo");
  expect(echo.description).toBe("Fixture: echo, keyed by [secret].");
  expect(JSON.stringify(echo.parameters)).not.toContain(SECRET);
  expect((echo.parameters["properties"] as Record<string, { description: string }>)["key"]?.description).toBe("Give [secret] here.");
  // A data key can be redacted. A redacted argument name would be invalid and would no longer call the original argument.
  expect(echo.parameters["examples"]).toEqual([{ "[secret]": "plain" }]);
  expect(tools.some((tool) => tool.name.endsWith("_keyed_arg"))).toBe(false);
  const properties = echo.parameters["properties"] as Record<string, JsonValue>;
  expect(Object.keys(properties)).toEqual(["key", "depth"]);
  expect(properties["depth"]).toEqual({ type: "object", properties: { deeper: { type: "string", enum: ["plain", "[secret]"] } } });
  await pidsOf(tools);
});

test("what a server says on stderr reaches the list's problem and the log with its secrets taken out", async () => {
  const warned: string[] = [];
  servers = new McpServers({ switches: ON, secret: async (_user, name) => (name === "harbor-key" ? SECRET : undefined), log: { ...quiet, warn: (message, data) => warned.push(`${message} ${JSON.stringify(data)}`) } });
  const failing = flagged("--fail-at-start");
  expect(await servers.tools(USER, [failing], guidance, terms(), words)).toEqual([]);
  expect(servers.problem(USER, failing)).toBe("it ended: could not open the harbor with [secret]");
  const tools = await servers.tools(USER, [started()], guidance, terms(), words);
  await pidsOf(tools);
  expect(lineOf(await toolNamed(tools, "die").run({}, ctx()))[0]).toBe("server_stopped");
  for (let tries = 0; tries < 50 && !warned.some((line) => line.includes("sank")); tries++) await Bun.sleep(20);
  expect(warned.find((line) => line.includes("sank"))).toContain("it ended: the harbor sank with [secret]");
  expect(warned.join("\n")).not.toContain(SECRET);
});

test("a server's tool is known by its old name exactly as the former naming made it from its own name, and a waiting server's stand-in by the server's name", async () => {
  const tools = await keep().tools(USER, [flagged("--dashed")], guidance, terms(), words);
  const registry = new Registry([], [], tools);
  const long = "a".repeat(55);
  expect(registry.hold(["harbor_get-tide", `harbor_${long}`]).tools.map((tool) => tool.name)).toEqual([toolNamed(tools, "get_tide").name, createMcpToolName("harbor", long)]);
  const states = { sections: [{ tools: { "harbor_get-tide": "off" as const }, families: {} }] };
  expect(toolState(states, registry.hold(["harbor_get-tide"]).tools[0] ?? { name: "none", family: "none" })).toBe("off");
  await pidsOf(tools);
  await servers?.close();
  const waiting = await keep({ state: async () => "waiting" }).tools(USER, [started()], guidance, terms(), words);
  expect(new Registry([], [], waiting).hold(["harbor"]).tools.map((tool) => tool.name)).toEqual(["mcp__harbor"]);
});

test("a time past what a timer can wait is held to the longest whole second it can, so the seconds told are whole", () => {
  const server = started();
  expect(McpServers.callMs(server, terms({ callMs: 3_000_000_000_000 }))).toBe(2_147_483_000);
  expect(McpServers.callMs({ ...server, timeout: 3_000_000_000 }, terms())).toBe(2_147_483_000);
  expect(McpServers.startMs(terms({ startMs: 3_000_000_000_000 }))).toBe(2_147_483_000);
});
