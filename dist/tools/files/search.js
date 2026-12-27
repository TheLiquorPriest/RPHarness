import { comparableName, findToolNamed, renderToolSignature } from "@earendil-works/pi-codemode";
import { searchCatalog } from "@earendil-works/pi-codemode/discovery";
import { AgentDoc, defineExtension, defineTool, hook, ToolTask } from "@earendil-works/pi-durable";
import { DEFAULT_TOOL_SEARCH_LIMIT } from "@earendil-works/pi-durable/tool-search";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { ActorState } from "../../core/actors/state.js";
import { projectToolForRole } from "../projection.js";
import { guidanceText, result } from "./guidance-text.js";
const seatPolicy = Symbol("rph.seat.tools");
export const TOOL_FORBIDDEN = "tool_forbidden";
// An absent override inherits the agent's selection. An explicit Pi list,
// including an empty one, instead selects exactly the names it contains.
export function isToolAllowedForSeat(toolName, allowlist) {
    return !allowlist || !Object.hasOwn(allowlist, toolName) || allowlist[toolName] !== "off";
}
export function filterToolsByAllowlist(tools, allowlist) {
    return tools.filter(tool => isToolAllowedForSeat(tool.name, allowlist));
}
function selection(tools, allowlist) {
    const names = new Set(Array.isArray(tools) ? tools : tools?.remove);
    return (name) => isToolAllowedForSeat(name, allowlist) &&
        (Array.isArray(tools) ? names.has(name) : !names.has(name));
}
export function createToolAllowlistGuardExtension(getAllowlist) {
    const guard = hook(ToolTask, {
        async beforeTool(call, api, ctx) {
            if (getAllowlist && !isToolAllowedForSeat(call.name, await getAllowlist(api.conversationId, ctx)))
                return { block: TOOL_FORBIDDEN };
        },
        async afterTool(call, outcome, api, ctx) {
            const added = outcome.control?.addTools;
            const rejected = outcome.diagnostics?.some(d => d.code === "tool_unavailable" || d.code === "blocked" || d.code === "invalid_arguments");
            if (!added?.length && !rejected)
                return;
            const tools = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.tools;
            const allowed = selection(tools, await getAllowlist?.(api.conversationId, ctx));
            // Pi rejects an unoffered name before beforeTool. Normalize both that
            // path and our block, preserving a machine-readable nested diagnostic.
            if (rejected && !allowed(call.name)) {
                const code = TOOL_FORBIDDEN;
                return { isError: true, details: { code }, output: [{ type: "text", text: JSON.stringify({ code }) }],
                    ...(call.parent ? { diagnostics: [{ severity: "error", code, message: code }] } : {}) };
            }
            // Pi addTools can widen AgentDoc.tools. No tool may use that control
            // to undo an exclusion, even if the seat changed during the call.
            if (added?.length)
                return { ...outcome, control: {
                        ...outcome.control, addTools: added.filter(allowed),
                    } };
        },
    });
    return Object.assign(defineExtension({ name: "rph.seat.tools", hooks: [guard] }), { [seatPolicy]: getAllowlist });
}
export async function seatTools(api, ctx) {
    const agent = await api.agent(ctx);
    const guard = agent.extensions.find((ext) => seatPolicy in ext && typeof ext[seatPolicy] === "function");
    const [allowlist, state, actor] = await Promise.all([guard?.[seatPolicy](api.conversationId, ctx),
        api.snapshot(AgentDoc, api.conversationId, ctx), api.snapshot(ActorState, api.conversationId, ctx)]);
    const allowed = selection(state?.tools, allowlist);
    // Project before either tool_search or codemode builds its discovery catalog.
    const select = (items) => items.filter(t => allowed(t.name)).map(t => projectToolForRole(t, actor?.role ?? actor?.id));
    const selected = {
        ...agent,
        callable: select(agent.callable), deferred: select(agent.deferred), tools: select(agent.tools),
    };
    // The proxy stops at the first missing namespace segment. Resolve that
    // segment only on failure, without publishing excluded names to QuickJS.
    function forbiddenBinding(path) {
        const name = path.replaceAll(".", "__");
        const wanted = comparableName(name);
        return !allowed(name) || api.registry.tools().some(({ tool }) => !allowed(tool.name) &&
            (comparableName(tool.name) === wanted || tool.name.split("__").some((_, i, parts) => comparableName(parts.slice(0, i + 1).join("__")) === wanted)));
    }
    return { agent: selected, allowed, forbiddenBinding };
}
export function catalogOf(tools) {
    const namespaces = new Map(tools.flatMap(t => t.namespace ? [[t.namespace.name, t.namespace]] : []));
    return {
        namespaces: [...namespaces.values()],
        tools: tools.map(t => ({
            name: t.name, description: t.description, namespace: t.namespace?.name,
            inputSchema: t.parameters,
            outputSchema: t.structuredOutputSchema,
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
            const byName = new Map();
            for (const tool of agent.callable)
                if (!byName.has(tool.name))
                    byName.set(tool.name, tool);
            for (const tool of agent.deferred)
                if (!byName.has(tool.name))
                    byName.set(tool.name, tool);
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
            if (!searchTerm)
                return result({ matches: [] });
            const catalog = catalogOf(allTools);
            const found = searchCatalog(catalog, searchTerm, limit);
            const tokens = searchTerm.toLowerCase().split(/[\s,:/]+/).filter(Boolean);
            const exact = [];
            const seen = new Set();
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
//# sourceMappingURL=search.js.map