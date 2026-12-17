// PLAN §§3–4,7 W4. Use Pi Codemode discovery with Pi Durable's resolved
// agent, retaining structured descriptors for scripts and deferred MCP tools.
import { searchCatalog, type DiscoveryCatalog } from "@earendil-works/pi-codemode/discovery";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { DEFAULT_TOOL_SEARCH_LIMIT } from "@earendil-works/pi-durable/tool-search";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { guidanceText, result } from "./guidance-text.ts";

export function catalogOf(tools: readonly ToolRegistration[]): DiscoveryCatalog {
  const namespaces = new Map(tools.flatMap(t => t.namespace ? [[t.namespace.name, t.namespace] as const] : []));
  return {
    namespaces: [...namespaces.values()],
    tools: tools.map(t => ({
      name: t.name, description: t.description, namespace: t.namespace?.name,
      inputSchema: t.parameters as Record<string, unknown>,
      outputSchema: t.structuredOutputSchema as Record<string, unknown> | undefined,
    })),
  };
}

export function createToolSearchTool(text = guidanceText()) {
  return defineTool({
    name: "tool_search", description: text.tool("tool_search"), replay: "safe", callers: ["model"],
    parameters: obj({ query: str({ minLength: 1 }), limit: opt(int({ minimum: 1 })), schemas: opt(bool()) }),
    structuredOutputSchema: {},
    async execute({ query, limit = DEFAULT_TOOL_SEARCH_LIMIT, schemas }, api, ctx) {
      const catalog = catalogOf((await api.agent(ctx)).deferred);
      const matches = searchCatalog(catalog, query, limit);
      const addTools = matches.map(t => t.name);
      return {
        ...result({ matches: schemas ? matches : matches.map(({ name, description }) => ({ name, description })) }),
        control: { addTools },
      };
    },
  });
}
