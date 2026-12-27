// CONTRACT §5.2. Pi Durable resolves AgentDoc.tools before ToolTask hooks.
// Seat overrides can narrow that selection. Discovery and the invocation
// guard use the same policy, including when the registry changes.
import type { Context } from "@earendil-works/chord/context";
import { comparableName, findToolNamed, renderToolSignature } from "@earendil-works/pi-codemode";
import { searchCatalog, type DiscoveryCatalog } from "@earendil-works/pi-codemode/discovery";
import { AgentDoc, defineExtension, defineTool, hook, ToolTask, type Agent, type AgentState,
  type ConversationId, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { DEFAULT_TOOL_SEARCH_LIMIT } from "@earendil-works/pi-durable/tool-search";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { ActorState } from "../../core/actors/state.ts";
import { projectToolForRole } from "../projection.ts";
import { guidanceText, result } from "./guidance-text.ts";

export type SeatToolAllowlist = Readonly<Record<string, "on" | "off" | "deferred">>;
type GetAllowlist = (id: ConversationId, ctx: Context) =>
  SeatToolAllowlist | undefined | Promise<SeatToolAllowlist | undefined>;
const seatPolicy = Symbol("rph.seat.tools");
export const TOOL_FORBIDDEN = "tool_forbidden";

// An absent override inherits the agent's selection. An explicit Pi list,
// including an empty one, instead selects exactly the names it contains.
export function isToolAllowedForSeat(toolName: string, allowlist?: SeatToolAllowlist): boolean {
  return !allowlist || !Object.hasOwn(allowlist, toolName) || allowlist[toolName] !== "off";
}

export function filterToolsByAllowlist<T extends { readonly name: string }>(
  tools: readonly T[], allowlist?: SeatToolAllowlist,
): T[] {
  return tools.filter(tool => isToolAllowedForSeat(tool.name, allowlist));
}

function selection(tools: AgentState["tools"], allowlist?: SeatToolAllowlist) {
  const names = new Set(Array.isArray(tools) ? tools : tools?.remove);
  return (name: string) => isToolAllowedForSeat(name, allowlist) &&
    (Array.isArray(tools) ? names.has(name) : !names.has(name));
}

export function createToolAllowlistGuardExtension(getAllowlist?: GetAllowlist) {
  const guard = hook(ToolTask, {
    async beforeTool(call, api, ctx) {
      if (getAllowlist && !isToolAllowedForSeat(call.name, await getAllowlist(api.conversationId, ctx)))
        return { block: TOOL_FORBIDDEN };
    },
    async afterTool(call, outcome, api, ctx) {
      const added = outcome.control?.addTools;
      const rejected = outcome.diagnostics?.some(d =>
        d.code === "tool_unavailable" || d.code === "blocked" || d.code === "invalid_arguments");
      if (!added?.length && !rejected) return;
      const tools = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.tools;
      const allowed = selection(tools, await getAllowlist?.(api.conversationId, ctx));
      // Pi rejects an unoffered name before beforeTool. Normalize both that
      // path and our block, preserving a machine-readable nested diagnostic.
      if (rejected && !allowed(call.name)) {
        const code = TOOL_FORBIDDEN;
        return { isError: true, details: { code }, output: [{ type: "text", text: JSON.stringify({ code }) }],
          ...(call.parent ? { diagnostics: [{ severity: "error" as const, code, message: code }] } : {}) };
      }
      // Pi addTools can widen AgentDoc.tools. No tool may use that control
      // to undo an exclusion, even if the seat changed during the call.
      if (added?.length) return { ...outcome, control: {
        ...outcome.control, addTools: added.filter(allowed),
      } };
    },
  });
  return Object.assign(defineExtension({ name: "rph.seat.tools", hooks: [guard] }), { [seatPolicy]: getAllowlist });
}

export async function seatTools(api: ToolExecutionApi, ctx: Context) {
  const agent = await api.agent(ctx);
  const guard = agent.extensions.find((ext): ext is typeof ext & { [seatPolicy]: GetAllowlist } =>
    seatPolicy in ext && typeof ext[seatPolicy] === "function");
  const [allowlist, state, actor] = await Promise.all([guard?.[seatPolicy](api.conversationId, ctx),
    api.snapshot(AgentDoc, api.conversationId, ctx), api.snapshot(ActorState, api.conversationId, ctx)]);
  const allowed = selection(state?.tools, allowlist);
  // Project before either tool_search or codemode builds its discovery catalog.
  const select = (items: Agent["tools"]) => items.filter(t => allowed(t.name)).map(t => projectToolForRole(t, actor?.role ?? actor?.id));
  const selected: Agent = {
    ...agent,
    callable: select(agent.callable), deferred: select(agent.deferred), tools: select(agent.tools),
  };
  // The proxy stops at the first missing namespace segment. Resolve that
  // segment only on failure, without publishing excluded names to QuickJS.
  function forbiddenBinding(path: string) {
    const name = path.replaceAll(".", "__");
    const wanted = comparableName(name);
    return !allowed(name) || api.registry.tools().some(({ tool }) => !allowed(tool.name) &&
      (comparableName(tool.name) === wanted || tool.name.split("__").some((_, i, parts) =>
        comparableName(parts.slice(0, i + 1).join("__")) === wanted)));
  }
  return { agent: selected, allowed, forbiddenBinding };
}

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
      const { agent, allowed } = await seatTools(api, ctx);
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
      const requested = explicitGuide || implicitMatch?.[1];
      if (requested) {
        // Model-only tools such as window have guides too, even though
        // they never belong in the catalog exposed to scripts.
        const matchedTool = findToolNamed(allTools, requested) ?? findToolNamed(agent.tools, requested);
        const guideTarget = matchedTool?.name ?? requested;
        const family = allTools.some(t => t.namespace?.name === guideTarget || t.name.startsWith(guideTarget + "_"));
        if ((!matchedTool && !family) || !allowed(guideTarget) || !/^[\w.-]+$/.test(guideTarget))
          return result(explicitGuide ? { found: false } : { matches: [] });
        const guideBody = text.tool(guideTarget + ".guide") || (explicitGuide ? text.tool(guideTarget) : "");
        const addTools = matchedTool && deferredNames.has(matchedTool.name) ? [matchedTool.name] : [];
        if (guideBody || explicitGuide) {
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
                  signature: renderToolSignature(catalogOf([matchedTool]).tools[0]),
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
        const hit = findToolNamed(catalog.tools, tok);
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
