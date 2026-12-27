// CONTRACT §§3.1,5.2,10.3. Pi Durable supplies the resolved tools for this
// request. Emit schema data only. The longer guides stay in tool_search.
import { section } from "@earendil-works/pi-durable";
import { ActorState, isActorToolMap } from "../../core/actors/state.js";
import { projectToolForRole } from "../../tools/projection.js";
function object(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
function properties(fields) {
    return Object.fromEntries(Object.keys(fields).sort().map(key => [key, compact(fields[key])]));
}
// Visit schema positions only. Property names and literal enum/const data
// can themselves be named "$id", "properties", or "additionalProperties".
function compact(value) {
    if (Array.isArray(value))
        return value.map(compact);
    if (!object(value))
        return value;
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
        const part = value[key];
        if (key === "$schema" || key === "$id" || (key === "additionalProperties" && part === false))
            continue;
        if (["properties", "patternProperties", "$defs", "definitions", "dependentSchemas"].includes(key) && object(part))
            result[key] = properties(part);
        else if (["const", "enum", "default", "examples"].includes(key))
            result[key] = part;
        else
            result[key] = compact(part);
    }
    return result;
}
function parameters(schema) {
    const fields = compact(schema);
    // The parameters envelope already implies object. Keep root unions,
    // definitions and constraints when a tool uses them.
    if (fields.type === "object")
        delete fields.type;
    fields.properties ??= {};
    return fields;
}
export const activeToolSection = section("z0.tools", async ({ agent, read, conversationId }, ctx) => {
    const actor = await read.snapshot(ActorState, conversationId, ctx);
    const policy = actor?.tools;
    const overrides = isActorToolMap(policy) ? policy : undefined;
    const tools = agent.tools.filter(tool => !tool.deferred && overrides?.[tool.name] !== "deferred" &&
        overrides?.[tool.name] !== "off").sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (!tools.length)
        return;
    return JSON.stringify(tools.map(tool => {
        const projected = projectToolForRole(tool, actor?.role ?? actor?.id);
        return {
            name: projected.name,
            summary: projected.description.trim().split(/\r?\n/, 1)[0].replace(/\s+/g, " "),
            parameters: parameters(projected.parameters),
        };
    }));
}, { tag: false });
//# sourceMappingURL=tools.js.map