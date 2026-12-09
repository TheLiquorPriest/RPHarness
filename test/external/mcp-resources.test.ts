// His MCP servers' resources (4.91 (c)): the three tools are offered while a server of his is switched
// on, running and offering resources, and none otherwise; the lists answer as data, each resource with
// its server; a read answers its text with the server's secrets taken out, a binary part in the file's
// line, a resource the server does not have in another; a server that is not his, or is switched off
// since, is refused in the file's lines (never their wording). Every server, name and value is invented.
// The server is a real process: what is held is how the harness meets it.
import { afterEach, expect, test } from "bun:test";
import type { HostTool, SwitchesPort, SwitchState } from "../../src/contract";
import { resourceTools } from "../../src/external/mcp/resources";
import { dataMisfit } from "../../src/loop/check";
import { McpServers, type McpTerms } from "../../src/external/mcp/servers";
import type { Guidance } from "../../src/files/api";
import type { McpServer } from "../../src/files/mcp";
import { alive, ctx, FIXTURE_SERVER, lineOf, quiet, secrets, textOf, toolNamed, USER, words } from "./support";

const SECRET = "fixture-secret-value-7731";
const guidance = { tool: async () => undefined } as unknown as Guidance;
const terms: McpTerms = { commandTimeout: 5_000, httpTimeout: 5_000, answerMax: 1 << 20, secrets, startMs: 10_000, callMs: 5_000 };
const harbor: McpServer = { name: "harbor", runs: { command: FIXTURE_SERVER }, env: { FIXTURE_SECRET: [{ secret: "harbor-key" }] }, path: ".tools/mcp.json", level: "global" };

let servers: McpServers | undefined;
let state: SwitchState = "on";
const children: number[] = [];
afterEach(async () => {
  await servers?.close();
  servers = undefined;
  state = "on";
  for (const pid of children.splice(0)) if (alive(pid)) process.kill(pid, "SIGKILL");
});

async function offered(server: McpServer = harbor, given: McpTerms = terms): Promise<{ resources: HostTool[]; tools: HostTool[] }> {
  const switches: SwitchesPort = { state: async () => state };
  servers = new McpServers({ switches, secret: async (_user, name) => (name === "harbor-key" ? SECRET : undefined), log: quiet });
  const tools = await servers.tools(USER, [server], guidance, given, words);
  if (state === "on") children.push((JSON.parse(textOf(await toolNamed(tools, "pids").run({}, ctx()))) as { child: number }).child);
  return { resources: await resourceTools({ servers, user: USER, list: [server], guidance, terms: given, words }), tools };
}

/** The harbor, started with these flags. */
const flagged = (...flags: string[]): McpServer => ({ ...harbor, runs: { command: [FIXTURE_SERVER, ...flags].join(" ") } });

test("the three tools are offered while a server of his offers resources, as reading tools of the family mcp; none while it waits", async () => {
  const { resources } = await offered();
  expect(resources.map((tool) => [tool.name, tool.family, tool.reading === true])).toEqual([
    ["list_mcp_resources", "mcp", true],
    ["list_mcp_resource_templates", "mcp", true],
    ["read_mcp_resource", "mcp", true],
  ]);
  await servers?.close();
  state = "waiting";
  expect((await offered()).resources).toEqual([]);
});

test("the lists answer as data, every resource with its server, the secrets taken out", async () => {
  const { resources } = await offered();
  const all = JSON.parse(textOf(await toolNamed(resources, "list_mcp_resources").run({}, ctx())));
  expect(all).toEqual({ resources: [{ server: "harbor", uri: "fixture://tide", name: "tide", mimeType: "text/plain" }, { server: "harbor", uri: "fixture://chart", name: "chart", mimeType: "application/octet-stream" }] });
  const page = JSON.parse(textOf(await toolNamed(resources, "list_mcp_resources").run({ server: "harbor" }, ctx())));
  expect(page.server).toBe("harbor");
  expect(page.resources.length).toBe(2);
  const templates = JSON.parse(textOf(await toolNamed(resources, "list_mcp_resource_templates").run({ server: "harbor" }, ctx())));
  expect(templates).toEqual({ server: "harbor", resourceTemplates: [{ server: "harbor", uriTemplate: "fixture://tide/{day}", name: "tide by day" }] });
});

test("a read answers the resource's text with the secret taken out, a binary part in its line, and one the server lacks in another", async () => {
  const { resources } = await offered();
  const read = toolNamed(resources, "read_mcp_resource");
  expect(textOf(await read.run({ server: "harbor", uri: "fixture://tide" }, ctx()))).toBe("High water at noon. [secret]");
  expect(lineOf(await read.run({ server: "harbor", uri: "fixture://chart" }, ctx()))).toEqual(["mcp_binary", { uri: "fixture://chart", mime: "application/octet-stream", bytes: 13 }]);
  const missing = await read.run({ server: "harbor", uri: "fixture://reef" }, ctx());
  expect(lineOf(missing)).toEqual(["no_resource", { tool: "read_mcp_resource", server: "harbor", uri: "fixture://reef" }]);
  expect(missing.error).toBe(true);
});

test("a server that is not his is refused, naming those that offer resources; one switched off since is refused as off", async () => {
  const { resources } = await offered();
  const read = toolNamed(resources, "read_mcp_resource");
  expect(lineOf(await read.run({ server: "lighthouse", uri: "fixture://tide" }, ctx()))).toEqual(["no_server", { tool: "read_mcp_resource", server: "lighthouse", servers: "harbor" }]);
  state = "off";
  expect(lineOf(await read.run({ server: "harbor", uri: "fixture://tide" }, ctx()))).toEqual(["not_switched_on", { tool: "read_mcp_resource", name: "harbor", kind: "mcp-server" }]);
});

test("one server's resources are listed a page at a time, the next page by its cursor; every server's whole", async () => {
  const { resources } = await offered(flagged("--paged"));
  const list = toolNamed(resources, "list_mcp_resources");
  const first = JSON.parse(textOf(await list.run({ server: "harbor" }, ctx())));
  expect(first).toEqual({ server: "harbor", resources: [{ server: "harbor", uri: "fixture://tide", name: "tide", mimeType: "text/plain" }], nextCursor: "page-2" });
  const second = JSON.parse(textOf(await list.run({ server: "harbor", cursor: first.nextCursor }, ctx())));
  expect(second).toEqual({ server: "harbor", resources: [{ server: "harbor", uri: "fixture://chart", name: "chart", mimeType: "application/octet-stream" }] });
  expect(JSON.parse(textOf(await list.run({}, ctx()))).resources.map((one: { name: string }) => one.name)).toEqual(["tide", "chart"]);
});

test("each list gives a program the list its words hold, as data that fits the tool's schema: one server's page, every server's, and one with a server's failure", async () => {
  const fits = async (tool: HostTool, args: Record<string, string>) => {
    const result = await tool.run(args, ctx());
    return [tool.name, result.data !== undefined && dataMisfit(tool.dataSchema!, result.data) === undefined, result.data === undefined ? undefined : JSON.stringify(result.data) === textOf(result)];
  };
  const { resources } = await offered(flagged("--paged"));
  for (const name of ["list_mcp_resources", "list_mcp_resource_templates"]) {
    expect(await fits(toolNamed(resources, name), { server: "harbor" })).toEqual([name, true, true]);
    expect(await fits(toolNamed(resources, name), {})).toEqual([name, true, true]);
  }
  await servers?.close();
  const refusing = await offered(flagged("--refuse-resources"));
  expect(await fits(toolNamed(refusing.resources, "list_mcp_resources"), {})).toEqual(["list_mcp_resources", true, true]);
});

test("in a list of every server's resources, a server's failure is said as a call's is: silence by its line, its own error by its own words cleaned", async () => {
  const silent = await offered(flagged("--hush-resources"), { ...terms, callMs: 300 });
  expect(JSON.parse(textOf(await toolNamed(silent.resources, "list_mcp_resources").run({}, ctx())))).toEqual({ resources: [], errors: [{ server: "harbor", error: words("server_silent", { tool: "list_mcp_resources", seconds: 0.3 }) }] });
  await servers?.close();
  const refusing = await offered(flagged("--refuse-resources"));
  expect(JSON.parse(textOf(await toolNamed(refusing.resources, "list_mcp_resources").run({}, ctx())))).toEqual({ resources: [], errors: [{ server: "harbor", error: "the harbor's list is closed to [secret]" }] });
});

test("a page's cursor is cleaned as everything else of the page is", async () => {
  const { resources } = await offered(flagged("--paged", "--keyed-cursor"));
  const first = JSON.parse(textOf(await toolNamed(resources, "list_mcp_resources").run({ server: "harbor" }, ctx())));
  expect(first.nextCursor).toBe("page-2-[secret]");
});

test("a list and a read whose time is past what a timer can wait answer, and are not given up at once", async () => {
  const { resources } = await offered(harbor, { ...terms, callMs: 3_000_000_000 });
  expect(JSON.parse(textOf(await toolNamed(resources, "list_mcp_resources").run({ server: "harbor" }, ctx()))).resources.length).toBe(2);
  expect(textOf(await toolNamed(resources, "read_mcp_resource").run({ server: "harbor", uri: "fixture://tide" }, ctx()))).toBe("High water at noon. [secret]");
});
