// His MCP servers' resources, read by an agent by the server's name and the resource's address
// (release 3.2.2's design of the outside tools, 4.91 (c)): three tools of the harness's own, named and
// shaped as Pi's coding agent names and shapes them (`list_mcp_resources`, `list_mcp_resource_templates`,
// `read_mcp_resource`, each taking `server`, and `cursor` or `uri`), so a model that knows them from
// there uses them unchanged. They are offered only while some server of the scope is switched on,
// running and offering resources; each call asks the server's own switch again. The lists answer as
// data (each resource with its server, `_meta`, icons and an MCP App's interfaces left out, as Pi's
// do); a read answers its text, cleaned of the server's secrets, and its pictures; a binary part is
// said in the file's words, since the files port keeps text alone. Every refusal is a line of the
// tool answers' file. Bounded by the server's switch, `mcp.callTimeoutSeconds` of silence (Pi re-arms
// it at each word of progress), `tools.maxAnswerBytes`, and the door.
//
// On Pi: pi-mcp's `McpClient` lists and reads (`listResourcesPage`, `listResources`, the templates', and
// `readResource`), on the servers `McpServers` keeps. Pi's coding agent has these three tools, but in
// its own extension with its own words; Pi Durable has nothing of them, so the harness's own tools
// stand on its names and shapes.

import { JSON_RPC_ERROR_CODES, McpConnectionClosedError, McpError, McpTimeoutError, type Resource, type ResourceTemplate } from "@earendil-works/pi-mcp";
import type { HostTool, JsonObject, JsonValue, ToolContent, ToolCtx, ToolResult } from "../../contract";
import type { Guidance } from "../../files/api";
import type { McpServer } from "../../files/mcp";
import { answer, argumentsOf, toolTextOf, type Words } from "../../tools/kit";
import { McpServers, type McpTerms } from "./servers";

/** The family the three tools are found under. */
const FAMILY = "mcp";

/** The protocol's code for a resource a server does not have. */
const NOT_FOUND = -32002;

/** What the tools of a scope's servers are made with. */
export interface ResourceToolsDeps {
  servers: McpServers;
  user: string;
  /** The scope's servers, as his files write them. */
  list: readonly McpServer[];
  guidance: Guidance;
  terms: McpTerms;
  words: Words;
}

/** An MCP App's interface, which only a host that renders it can use. */
function isAppResource(item: { uri?: string; uriTemplate?: string; mimeType?: string }): boolean {
  return (item.uri ?? item.uriTemplate ?? "").startsWith("ui://") || /;\s*profile\s*=\s*"?mcp-app"?/i.test(item.mimeType ?? "");
}

/** A listed resource or template as data: its server first, without `_meta`, icons or annotations. */
function listed(server: string, item: Resource | ResourceTemplate, clean: (text: string) => string): JsonObject {
  const out: JsonObject = { server };
  for (const [key, value] of Object.entries(item)) {
    if (key === "_meta" || key === "annotations" || key === "icons") continue;
    if (typeof value === "string") out[key] = clean(value);
    else if (typeof value === "number") out[key] = value;
  }
  return out;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The three tools, while some server of the scope is switched on, running and offering resources; none otherwise. */
export async function resourceTools(d: ResourceToolsDeps): Promise<HostTool[]> {
  const offering: McpServer[] = [];
  for (const server of d.list) {
    const reached = await d.servers.reach(d.user, server, d.terms);
    if ("client" in reached && reached.client.serverCapabilities?.resources !== undefined) offering.push(server);
  }
  if (offering.length === 0) return [];
  const names = offering.map((server) => server.name);

  /** The server a call names, reached; or the answer that says why not. */
  const serverOf = async (tool: string, name: unknown, ctx: ToolCtx) => {
    const server = d.list.find((one) => one.name === name);
    if (server === undefined) return answer(d.words("no_server", { tool, server: typeof name === "string" ? name : "", servers: names.join(", ") }), true);
    const reached = await d.servers.reach(ctx.scope.user, server, d.terms);
    if ("not" in reached) return answer(d.words("not_switched_on", { tool, name: server.name, kind: "mcp-server", ...(reached.not === "waiting" ? { waiting: true } : {}) }), true);
    if ("failed" in reached) return answer(d.words("server_failed", { tool, server: server.name }), true);
    if ("signIn" in reached) return answer(d.words("server_sign_in", { tool, server: server.name, ...reached.signIn }), true);
    if (reached.client.serverCapabilities?.resources === undefined) return answer(d.words("no_server", { tool, server: server.name, servers: names.join(", ") }), true);
    return { server, ...reached };
  };

  /** A request to a server, its failures in the file's words; a failure the file has no line for goes to the trace, cleaned. */
  const asking = async (tool: string, server: McpServer, clean: (text: string) => string, ctx: ToolCtx, ask: () => Promise<ToolResult>, uri?: string): Promise<ToolResult> => {
    try {
      return await ask();
    } catch (error) {
      if (ctx.signal.aborted) throw new Error("The call was stopped with its run.");
      // Its own switch went off on the way, or its sign-in no longer holds or waits for an origin's switch: said as a call's is.
      const refused = await d.servers.refused(ctx.scope.user, server, error, tool, d.words);
      if (refused !== undefined) return refused;
      if (error instanceof McpTimeoutError) return answer(d.words("server_silent", { tool, seconds: McpServers.callMs(server, d.terms) / 1000 }), true);
      if (error instanceof McpConnectionClosedError) return answer(d.words("server_stopped", { tool, server: server.name }), true);
      if (error instanceof McpError && error.code === NOT_FOUND && uri !== undefined) return answer(d.words("no_resource", { tool, server: server.name, uri: clean(uri) }), true);
      throw new Error(clean(`The MCP server ${server.name} failed ${tool}: ${errorText(error)}`));
    }
  };

  /**
   * A server's failure in a list of every server's, said as a call's is: silence and an end by their
   * lines, the server's own error (a JSON-RPC error it sent) by its own words cleaned, anything else by
   * the line `failed`. pi-mcp's own sentences never reach the model; its own errors of a result it could
   * not read bear the code `invalidRequest`, which is taken as its.
   */
  const failureOf = (tool: string, server: McpServer, clean: (text: string) => string, error: unknown): string => {
    if (error instanceof McpTimeoutError) return d.words("server_silent", { tool, seconds: McpServers.callMs(server, d.terms) / 1000 }) ?? "";
    if (error instanceof McpConnectionClosedError) return d.words("server_stopped", { tool, server: server.name }) ?? "";
    if (error instanceof McpError && error.code !== JSON_RPC_ERROR_CODES.invalidRequest) return clean(error.message);
    return d.words("failed", { tool }) ?? "";
  };

  const options = (ctx: ToolCtx, server: McpServer) => ({ signal: ctx.signal, timeoutMs: McpServers.callMs(server, d.terms) });

  /** A list of the resources, or of their templates: one page of one server, or every page of every server. */
  const lister = async (tool: string, key: "resources" | "resourceTemplates"): Promise<HostTool> => {
    const text = toolTextOf(await d.guidance.tool(tool));
    return {
      name: tool,
      family: FAMILY,
      tier: "external",
      reading: true,
      // It lists a server's resources, changing nothing: it may run beside the other calls of its answer.
      parallel: true,
      description: text?.description ?? "",
      parameters: argumentsOf({ server: { type: "string" }, cursor: { type: "string" } }, [], text),
      // Its words are its list as JSON: a program reads the same list as a value.
      dataSchema: { type: "object", properties: { server: { type: "string" }, [key]: { type: "array", items: { type: "object" } }, nextCursor: { type: "string" }, errors: { type: "array", items: { type: "object", properties: { server: { type: "string" }, error: { type: "string" } }, required: ["server", "error"] } } }, required: [key] },
      run: async (args, ctx) => {
        const given: JsonObject = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
        if (given["server"] !== undefined) {
          const reached = await serverOf(tool, given["server"], ctx);
          if (!("client" in reached)) return reached;
          const cursor = typeof given["cursor"] === "string" ? given["cursor"] : undefined;
          return asking(tool, reached.server, reached.clean, ctx, async () => {
            let items: (Resource | ResourceTemplate)[];
            let nextCursor: string | undefined;
            if (key === "resources") {
              const page = await reached.client.listResourcesPage(cursor, options(ctx, reached.server));
              items = page.resources;
              nextCursor = page.nextCursor;
            } else {
              const page = await reached.client.listResourceTemplatesPage(cursor, options(ctx, reached.server));
              items = page.resourceTemplates;
              nextCursor = page.nextCursor;
            }
            const data: JsonObject = { server: reached.server.name, [key]: items.filter((item) => !isAppResource(item)).map((item) => listed(reached.server.name, item, reached.clean)), ...(nextCursor !== undefined ? { nextCursor: reached.clean(nextCursor) } : {}) };
            return { content: [{ type: "text", text: JSON.stringify(data) }], data };
          });
        }
        const all: JsonValue[] = [];
        const errors: JsonValue[] = [];
        for (const server of offering) {
          const reached = await d.servers.reach(ctx.scope.user, server, d.terms);
          if (!("client" in reached)) continue;
          try {
            const items = key === "resources" ? await reached.client.listResources(options(ctx, server)) : await reached.client.listResourceTemplates(options(ctx, server));
            for (const item of items) if (!isAppResource(item)) all.push(listed(server.name, item, reached.clean));
          } catch (error) {
            if (ctx.signal.aborted) throw new Error("The call was stopped with its run.");
            errors.push({ server: server.name, error: failureOf(tool, server, reached.clean, error) });
          }
        }
        const data: JsonObject = { [key]: all, ...(errors.length > 0 ? { errors } : {}) };
        return { content: [{ type: "text", text: JSON.stringify(data) }], data };
      },
    };
  };

  const readText = toolTextOf(await d.guidance.tool("read_mcp_resource"));
  const reader: HostTool = {
    name: "read_mcp_resource",
    family: FAMILY,
    tier: "external",
    reading: true,
    // It reads a resource, changing nothing: it may run beside the other calls of its answer.
    parallel: true,
    description: readText?.description ?? "",
    parameters: argumentsOf({ server: { type: "string" }, uri: { type: "string" } }, ["server", "uri"], readText),
    run: async (args, ctx) => {
      const tool = "read_mcp_resource";
      const given: JsonObject = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
      const reached = await serverOf(tool, given["server"], ctx);
      if (!("client" in reached)) return reached;
      const uri = typeof given["uri"] === "string" ? given["uri"] : "";
      return asking(
        tool,
        reached.server,
        reached.clean,
        ctx,
        async () => {
          const read = await reached.client.readResource(uri, options(ctx, reached.server));
          const content: ToolContent[] = [];
          for (const part of read.contents) {
            if ("text" in part) content.push({ type: "text", text: reached.clean(part.text) });
            else if (part.mimeType?.startsWith("image/") === true) content.push({ type: "image", data: part.blob, mimeType: part.mimeType });
            else {
              const line = d.words("mcp_binary", { uri: reached.clean(part.uri), ...(part.mimeType !== undefined ? { mime: part.mimeType } : {}), bytes: Buffer.byteLength(part.blob, "base64") });
              if (line !== undefined) content.push({ type: "text", text: line });
            }
          }
          if (content.length === 0) return answer(d.words("empty_answer", { tool }));
          return { content, details: { server: reached.server.name, uri: reached.clean(uri) } };
        },
        uri,
      );
    },
  };
  return [await lister("list_mcp_resources", "resources"), await lister("list_mcp_resource_templates", "resourceTemplates"), reader];
}
