// An owner's tool from its manifest, and an MCP server's tool, can be reading tools (release 3.2.2's
// means, section 2.1): a manifest that says `reading: true`, and a tool its server marks
// `readOnlyHint: true`, are given `whole` and `into` by the harness; one that says neither is not.
// Every name and text is invented.
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, expect, test } from "bun:test";
import type { Server } from "bun";
import type { JsonValue, Log } from "../../src/contract";
import { ownerTools } from "../../src/external/tools";
import { McpServers } from "../../src/external/mcp/servers";
import type { Guidance } from "../../src/files/api";
import { parseManifest } from "../../src/files/manifest";
import { DEFAULT_SETTINGS } from "../../src/harness/settings";
import { Registry } from "../../src/tools";

const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const terms = { commandTimeout: 2_000, httpTimeout: 2_000, answerMax: 100_000, secrets: { wordsMost: DEFAULT_SETTINGS.model.wordsMost, secretFloor: DEFAULT_SETTINGS.model.secretFloor } };
/** The schema's own arguments, and those the harness added, of a tool as the registry holds it. */
const argumentsOf = (registry: Registry, name: string) => ({ added: registry.hold([name]).tools[0]?.added ?? [], properties: Object.keys((registry.hold([name]).tools[0]?.parameters["properties"] as Record<string, JsonValue> | undefined) ?? {}) });

let server: Server<undefined> | undefined;
afterEach(() => {
  server?.stop(true);
  server = undefined;
});

test("an owner's manifest that says reading: true is a reading tool, given whole and into; one that does not is not", async () => {
  const manifest = (name: string, reading: boolean) => parseManifest({ path: `.tools/${name}.json`, level: "global", text: JSON.stringify({ family: "fixture", address: "https://tide.invalid/fixture", ...(reading ? { reading: true } : {}) }) } as never, name).manifest!;
  const guidance = { manifests: async () => [manifest("tides", true), manifest("bell", false)], tool: async () => undefined } as unknown as Guidance;
  const owner = await ownerTools({ guidance, switches: undefined, shell: new NodeExecutionEnv({ cwd: process.cwd() }), words: () => undefined, terms, secret: async () => undefined });
  expect(owner.map((tool) => [tool.name, tool.reading === true])).toEqual([["tides", true], ["bell", false]]);
  const registry = new Registry([], [], owner);
  expect(argumentsOf(registry, "tides").added).toEqual(["whole", "into"]);
  expect(argumentsOf(registry, "bell")).toEqual({ added: [], properties: [] });
});

test("an MCP tool its server marks readOnlyHint: true is a reading tool, given whole and into; one it does not mark is not", async () => {
  const answer = (id: JsonValue, result: JsonValue) => Response.json({ jsonrpc: "2.0", id, result });
  server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      if (req.method !== "POST") return new Response(null, { status: 202 });
      const asked = (await req.json()) as { id?: JsonValue; method: string };
      if (asked.method === "initialize") return answer(asked.id ?? null, { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fixture-harbor", version: "1" } });
      if (asked.method === "tools/list") {
        const schema = { type: "object", properties: {} };
        return answer(asked.id ?? null, { tools: [{ name: "tide", inputSchema: schema, annotations: { readOnlyHint: true } }, { name: "bell", inputSchema: schema }] });
      }
      return new Response(null, { status: 202 });
    },
  });
  const servers = new McpServers({ switches: { state: async () => "on" }, secret: async () => undefined, log: quiet });
  const harbor = { name: "harbor", runs: { address: `http://localhost:${server.port}/mcp`, headers: {} }, env: {}, path: ".mcp/harbor.json", level: "global" as const };
  const tools = await servers.tools("fixture-user", [harbor], { tool: async () => undefined } as unknown as Guidance, { ...terms, startMs: 5_000, callMs: 5_000 }, () => undefined);
  await servers.close();
  expect(tools.map((tool) => [tool.name, tool.reading === true])).toEqual([["mcp__harbor__tide", true], ["mcp__harbor__bell", false]]);
  const registry = new Registry([], tools);
  expect(argumentsOf(registry, "mcp__harbor__tide").added).toEqual(["whole", "into"]);
  expect(argumentsOf(registry, "mcp__harbor__bell")).toEqual({ added: [], properties: [] });
});
