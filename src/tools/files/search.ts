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
    parameters: obj({
      words: opt(str({ minLength: 1 })),
      query: opt(str({ minLength: 1 })),
      guide: opt(str({ minLength: 1 })),
      limit: opt(int({ minimum: 1 })),
      schemas: opt(bool()),
    }),
    structuredOutputSchema: {},
    async execute({ words, query, guide, limit = DEFAULT_TOOL_SEARCH_LIMIT, schemas }, api, ctx) {
      const agent = await api.agent(ctx);
      const deferredNames = new Set(agent.deferred.map(t => t.name));
      const byName = new Map<string, ToolRegistration>();
      for (const tool of agent.callable) if (!byName.has(tool.name)) byName.set(tool.name, tool);
      for (const tool of agent.deferred) if (!byName.has(tool.name)) byName.set(tool.name, tool);
      const allTools = [...byName.values()];

      const searchTerm = (words ?? query)?.trim();
      const explicitGuide = guide?.trim();
      const implicitMatch = !explicitGuide && searchTerm
        ? (/^([\w.-]+)\s+guide$/i.exec(searchTerm) ?? /^guide\s+([\w.-]+)$/i.exec(searchTerm))
        : null;
      const implicitCandidate = implicitMatch?.[1];
      const implicitBody = implicitCandidate && /^[\w.-]+$/.test(implicitCandidate)
        ? text.tool(implicitCandidate + ".guide")
        : "";
      const guideTarget = explicitGuide || (implicitBody ? implicitCandidate : undefined);

      if (guideTarget) {
        const safe = /^[\w.-]+$/.test(guideTarget);
        const guideBody = safe ? (text.tool(guideTarget + ".guide") || text.tool(guideTarget)) : "";
        const matchedTool = byName.get(guideTarget);
        const addTools = matchedTool && deferredNames.has(matchedTool.name) ? [matchedTool.name] : [];
        if (guideBody || matchedTool || explicitGuide) {
          return {
            ...result({
              guide: guideTarget,
              ...(guideBody ? { text: guideBody } : { found: false }),
              ...(matchedTool ? {
                tool: {
                  name: matchedTool.name,
                  ...(matchedTool.namespace ? { family: matchedTool.namespace.name } : {}),
                  description: matchedTool.description,
                  inputSchema: matchedTool.parameters,
                },
              } : {}),
            }),
            ...(addTools.length ? { control: { addTools } } : {}),
          };
        }
      }

      if (!searchTerm) return result({ matches: [] });
      const catalog = catalogOf(allTools);
      const found = searchCatalog(catalog, searchTerm, limit);
      const tokens = searchTerm.toLowerCase().split(/[\s,:/]+/).filter(Boolean);
      const exact: typeof found = [];
      const seen = new Set<string>();
      for (const tok of tokens) {
        const hit = catalog.tools.find(t => t.name.toLowerCase() === tok);
        if (hit && !seen.has(hit.name)) {
          seen.add(hit.name);
          exact.push(hit);
        }
      }
      for (const item of found) {
        if (!seen.has(item.name)) {
          seen.add(item.name);
          exact.push(item);
        }
      }
      const matches = exact.slice(0, limit);
      const addTools = matches.filter(t => deferredNames.has(t.name)).map(t => t.name);
      return {
        ...result({
          matches: schemas
            ? matches
            : matches.map(({ name, description, namespace }) => ({
                name,
                ...(namespace ? { family: namespace } : {}),
                description,
              })),
        }),
        ...(addTools.length ? { control: { addTools } } : {}),
      };
    },
  });
}
