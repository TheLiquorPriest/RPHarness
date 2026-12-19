// PLAN §§2–3,7 W4. Pi Durable tool registrations need descriptions at assembly.
// The host may supply layered guidance instead of the shipped Markdown reader.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { copyJson } from "@earendil-works/chord/json";
import { resolveShippedGuidanceDir } from "../../guidance/loader/resolver.js";
export function fill(template, fields) {
    const values = { nl: "\n", ...fields };
    return template.replace(/\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/g, (_, flag, key, body) => Boolean(values[key]) === (flag === "#") ? body : "")
        .replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (_, double, single) => Object.hasOwn(values, double ?? single) ? String(values[double ?? single]) : "");
}
export function guidanceText(...roots) {
    const dirs = [...new Set(roots.filter((r) => typeof r === "string" && r.length > 0))];
    if (!dirs.length)
        dirs.push(resolveShippedGuidanceDir());
    const cache = new Map();
    function read(kind, name) {
        if (!/^[\w.-]+$/.test(name))
            throw new Error("invalid_template");
        const key = `${kind}/${name}`;
        const saved = cache.get(key);
        if (saved !== undefined)
            return saved;
        for (const root of dirs) {
            const path = join(root, kind, name + ".md");
            try {
                const body = readFileSync(path, "utf8").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
                cache.set(key, body);
                return body;
            }
            catch (cause) {
                if (cause.code !== "ENOENT")
                    throw cause;
            }
        }
        cache.set(key, "");
        return "";
    }
    return {
        tool(name) {
            return read(".tools", name);
        },
        prompt(name, fields = {}, line) {
            const body = read(".prompts", name);
            const value = line === undefined ? body :
                body.split("\n").find(row => row.startsWith(line + ":"))?.slice(line.length + 1).trimStart();
            return fill(value ?? "", fields);
        },
    };
}
// Keep the same JSON shape in the transcript and in nested Pi calls.
export function result(value, isError = false) {
    const structuredOutput = copyJson(value, { omitUndefinedProperties: true });
    return { structuredOutput, isError, output: [{ type: "text", text: JSON.stringify(structuredOutput) }] };
}
export function failure(code) { return result({ code }, true); }
//# sourceMappingURL=guidance-text.js.map