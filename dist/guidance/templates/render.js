export function mapping(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}
function field(scope, name) {
    if (name === ".")
        return scope[0];
    const keys = name.split(".");
    let value = scope.find(item => mapping(item) && Object.hasOwn(item, keys[0]));
    for (const key of keys) {
        if (!mapping(value) || !Object.hasOwn(value, key))
            return;
        value = value[key];
    }
    return value;
}
export function renderTemplate(template, vars = {}) {
    const root = [];
    const stack = [{ name: "", children: root }];
    const text = template.replace(/^[ \t]*(\{\{[#^/!][^{}\n]*\}\})[ \t]*\r?(?:\n|$)/gm, "$1");
    let last = 0;
    for (const match of text.matchAll(/\{\{\s*([#^/!]?)\s*([^{}]*?)\s*\}\}/g)) {
        const [, op, name] = match;
        const children = stack.at(-1).children;
        children.push(text.slice(last, match.index));
        last = match.index + match[0].length;
        if (op === "!")
            continue;
        if (op === "/") {
            if (stack.length === 1 || stack.pop().name !== name)
                throw new Error("template_close");
        }
        else if (op) {
            const block = { name, children: [], inverted: op === "^" };
            children.push(block);
            stack.push(block);
        }
        else
            children.push({ name });
    }
    if (stack.length !== 1)
        throw new Error("template_open");
    root.push(text.slice(last));
    function render(parts, scope) {
        return parts.map(part => {
            if (typeof part === "string")
                return part;
            const value = field(scope, part.name);
            if (!part.children)
                return value == null ? "" : String(value);
            const present = Array.isArray(value) ? value.length > 0 : !!value;
            if (part.inverted)
                return present ? "" : render(part.children, scope);
            if (!present)
                return "";
            return (Array.isArray(value) ? value : [value]).map(item => render(part.children, [item, ...scope])).join("");
        }).join("");
    }
    return render(root, [vars]);
}
// The installed Pi packages have no YAML loader. Accept data only, never
// constructors, executable tags or alias expansion. Fail on malformed indentation.
function split(text, separator) {
    let quote = "", depth = 0, at = 0;
    const parts = [];
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (quote === '"' && ch === "\\")
                i++;
            else if (ch === quote)
                quote = "";
        }
        else if ((ch === "'" || ch === '"') && (!i || /[\s[:,{]/.test(text[i - 1])))
            quote = ch;
        else if ("[{".includes(ch))
            depth++;
        else if ("]}".includes(ch))
            depth--;
        else if (!depth && ch === separator) {
            if (separator === "#" && i && !/\s/.test(text[i - 1]))
                continue;
            if (separator === ":" && text[i + 1] && !/\s/.test(text[i + 1]))
                continue;
            parts.push(text.slice(at, i).trim());
            at = i + 1;
            if (separator !== ",")
                break;
        }
    }
    parts.push(text.slice(at).trim());
    return parts;
}
function scalar(text) {
    if (text[0] === '"')
        return JSON.parse(text);
    if (text[0] === "'" && text.endsWith("'"))
        return text.slice(1, -1).replaceAll("''", "'");
    if (/^(?:null|~|)$/i.test(text))
        return null;
    if (/^(true|false)$/i.test(text))
        return text.toLowerCase() === "true";
    if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text))
        return Number(text);
    if (/^[!&*]/.test(text))
        throw new Error("yaml_tag");
    if (text.startsWith("[") || text.startsWith("{")) {
        const list = text[0] === "[";
        if (!text.endsWith(list ? "]" : "}"))
            throw new Error("yaml_flow");
        const parts = split(text.slice(1, -1), ",").filter(Boolean);
        if (list)
            return parts.map(scalar);
        return Object.fromEntries(parts.map(item => {
            const [key, value] = split(item, ":");
            if (value === undefined)
                throw new Error("yaml_flow_pair");
            return [String(scalar(key)), scalar(value)];
        }));
    }
    return text;
}
export function parseYaml(source) {
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    let cursor = 0;
    function next() {
        while (cursor < lines.length) {
            const raw = lines[cursor];
            const content = split(raw.trim(), "#")[0];
            if (content && content !== "---" && content !== "...") {
                if (/^ *\t/.test(raw))
                    throw new Error("yaml_tab");
                return { indent: raw.length - raw.trimStart().length, content };
            }
            cursor++;
        }
    }
    function block(indent) {
        const sequence = /^-(?:\s|$)/.test(next().content);
        const list = [];
        const fields = new Map();
        for (let row = next(); row && row.indent >= indent; row = next()) {
            if (row.indent !== indent || sequence !== /^-(?:\s|$)/.test(row.content))
                throw new Error("yaml_indent");
            const line = row.content;
            const [key, value] = sequence ? ["", line.slice(1).trim()] : split(line, ":");
            if (value === undefined)
                throw new Error("yaml_pair");
            let item;
            if (sequence && split(value, ":").length > 1) {
                const offset = indent + line.indexOf(value, 1);
                lines[cursor] = " ".repeat(offset) + line.slice(offset - indent);
                item = block(offset);
            }
            else {
                cursor++;
                if (/^[|>][-+]?$/.test(value)) {
                    const body = [];
                    while (cursor < lines.length && (!lines[cursor].trim() || lines[cursor].search(/\S/) > indent))
                        body.push(lines[cursor++]);
                    const width = body.find(s => s.trim())?.search(/\S/) ?? 0;
                    let text = body.map(s => s.slice(width)).join("\n");
                    if (value[0] === ">")
                        text = text.replace(/(\S)\n(?=\S)/g, "$1 ");
                    item = value[1] === "+" ? text : text.trimEnd() + (value[1] === "-" ? "" : "\n");
                }
                else if (value)
                    item = scalar(value);
                else {
                    const child = next();
                    item = child && child.indent > indent ? block(child.indent) : null;
                }
            }
            if (sequence)
                list.push(item);
            else {
                const name = /^['"]/.test(key) ? String(scalar(key)) : key;
                if (!name || fields.has(name))
                    throw new Error("yaml_key");
                fields.set(name, item);
            }
        }
        return sequence ? list : Object.fromEntries(fields);
    }
    const first = next();
    if (!first)
        return {};
    const result = first.content.startsWith("{") ? scalar(lines.slice(cursor).join("\n").trim()) : block(first.indent);
    if (!mapping(result))
        throw new Error("yaml_mapping");
    return result;
}
export function parseFrontmatter(source) {
    const text = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const match = /^---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m.exec(text);
    if (text.startsWith("---\n") && !match)
        throw new Error("frontmatter_open");
    const header = match?.index === 0 ? parseYaml(match[1]) : {};
    const body = match?.index === 0 ? text.slice(match[0].length) : text;
    return { header, body, disabled: header.off === true || header.disabled === true ||
            header.enabled === false || /^<!--\s*disabled\s*-->$/i.test(body.trim()) };
}
//# sourceMappingURL=render.js.map