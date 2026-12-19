// PLAN §1, 2.1.1.2. Pure zero-Pi template, wording, definition, attachment-mark,
// list-parsing, and moved-name helpers shared by hosts.
import { parseFrontmatter } from "../../guidance/templates/render.js";
const PATH_RE = /^(?:\.|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/;
const TAG_RE = /\{\{(.*?)\}\}/g;
function isObject(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isEmpty(v) {
    if (v === undefined || v === null || v === false || v === "" || v === 0 || Number.isNaN(v))
        return true;
    if (Array.isArray(v))
        return v.length === 0;
    if (isObject(v))
        return Object.hasOwn(v, ".") ? isEmpty(v["."]) : Object.keys(v).length === 0;
    return false;
}
function textOf(v) {
    if (typeof v === "string")
        return v;
    if (typeof v === "number" || typeof v === "boolean")
        return String(v);
    if (Array.isArray(v))
        return v.map(textOf).filter(s => s !== "").join(", ");
    if (isObject(v))
        return Object.hasOwn(v, ".") ? textOf(v["."]) : "";
    return "";
}
function lookup(path, contexts) {
    if (path === ".")
        return contexts[contexts.length - 1];
    const [head = "", ...rest] = path.split(".");
    for (let i = contexts.length - 1; i >= 0; i--) {
        const c = contexts[i];
        if (!isObject(c) || !Object.hasOwn(c, head) || c[head] === undefined)
            continue;
        let v = c[head];
        for (const name of rest) {
            if (!isObject(v) || !Object.hasOwn(v, name))
                return undefined;
            v = v[name];
        }
        return v;
    }
    return undefined;
}
function tokenizeLine(line, lineNo, path, problems) {
    const out = [];
    const pushText = (s) => {
        if (!s)
            return;
        if (s.includes("{{"))
            problems.push({ path, line: lineNo, message: "Unclosed `{{` on this line." });
        out.push({ kind: "text", text: s });
    };
    let last = 0;
    for (const m of line.matchAll(TAG_RE)) {
        const idx = m.index ?? 0;
        pushText(line.slice(last, idx));
        last = idx + m[0].length;
        const inner = (m[1] ?? "").trim();
        const sigil = inner[0];
        const kind = sigil === "#" ? "open" : sigil === "^" ? "inverted" : sigil === "/" ? "close" : undefined;
        const field = kind === undefined ? inner : inner.slice(1).trim();
        if (PATH_RE.test(field)) {
            out.push(kind === undefined ? { kind: "field", path: field } : { kind, path: field });
        }
        else {
            problems.push({ path, line: lineNo, message: `Invalid template tag \`${m[0]}\`.` });
            out.push({ kind: "text", text: m[0] });
        }
    }
    pushText(line.slice(last));
    return out;
}
function renderNodes(nodes, contexts, out, missing) {
    for (const node of nodes) {
        if (node.type === "text")
            out.push(node.text);
        else if (node.type === "field") {
            const v = lookup(node.path, contexts);
            if (v === undefined)
                missing.add(node.path);
            else
                out.push(textOf(v));
        }
        else {
            const v = lookup(node.path, contexts);
            const empty = isEmpty(v);
            if (node.inverted) {
                if (empty)
                    renderNodes(node.children, contexts, out, missing);
            }
            else if (!empty) {
                if (Array.isArray(v))
                    for (const item of v)
                        renderNodes(node.children, [...contexts, item], out, missing);
                else
                    renderNodes(node.children, [...contexts, v], out, missing);
            }
        }
    }
}
export function templateOf(text, at = { path: "" }) {
    const problems = [];
    let broken = false;
    const root = [];
    const open = [];
    const firstLine = at.firstLine ?? 1;
    const into = () => open[open.length - 1]?.children ?? root;
    const addText = (s) => {
        if (!s)
            return;
        const list = into();
        const last = list[list.length - 1];
        if (last?.type === "text")
            last.text += s;
        else
            list.push({ type: "text", text: s });
    };
    const lines = text.split("\n");
    lines.forEach((line, i) => {
        const lineNo = firstLine + i;
        const toks = tokenizeLine(line, lineNo, at.path, problems);
        const tags = toks.filter(t => t.kind !== "text");
        const alone = tags.length === 1 && tags[0]?.kind !== "field" && toks.every(t => t.kind !== "text" || /^[ \t]*$/.test(t.text));
        for (const t of toks) {
            if (t.kind === "text") {
                if (!alone)
                    addText(t.text);
            }
            else if (t.kind === "field") {
                into().push({ type: "field", path: t.path, line: lineNo });
            }
            else if (t.kind === "open" || t.kind === "inverted") {
                const block = { type: "block", path: t.path, inverted: t.kind === "inverted", line: lineNo, children: [] };
                into().push(block);
                open.push({ path: t.path, line: lineNo, children: block.children });
            }
            else {
                const top = open[open.length - 1];
                if (!top || top.path !== t.path) {
                    broken = true;
                    problems.push({ path: at.path, line: lineNo, message: `Unexpected closing tag \`{{/${t.path}}}\`.` });
                }
                else
                    open.pop();
            }
        }
        if (!alone && i < lines.length - 1)
            addText("\n");
    });
    for (const block of open) {
        broken = true;
        problems.push({ path: at.path, line: block.line, message: `Unclosed block \`${block.path}\`.` });
    }
    if (broken)
        return () => ({ missing: [], problems });
    return (fields = {}) => {
        const out = [];
        const missing = new Set();
        renderNodes(root, [fields], out, missing);
        return { text: out.join(""), missing: [...missing], problems };
    };
}
export function renderTemplate(text, fields = {}, at = { path: "" }) {
    return templateOf(text, at)(fields);
}
// ---------------------------------------------------------------- wording
export function ownName(definition, name) {
    return `${definition}/${name}`;
}
export function wordingOf(general, own) {
    if (own === undefined)
        return "general";
    return own.format === "lines" && general?.format === "lines" ? "merged" : "own";
}
export function mergedLineSet(general, own) {
    const lines = new Map(general.lines);
    for (const [name, line] of own.lines)
        lines.set(name, line);
    return { names: [...general.names, ...own.names.filter(name => !general.lines.has(name))], lines };
}
// ---------------------------------------------------------------- marks & lists
export const FIRST_MARK = "first:";
export const AT_HAND_MARK = "at-hand:";
export function firstOff(ref) {
    return ref.startsWith(FIRST_MARK) ? ref.slice(FIRST_MARK.length) : ref;
}
export function marksOff(ref) {
    const first = firstOff(ref);
    return first.startsWith(AT_HAND_MARK) ? first.slice(AT_HAND_MARK.length) : first;
}
export function readList(value) {
    if (Array.isArray(value))
        return value;
    if (typeof value !== "string")
        return undefined;
    const text = value.trim();
    if (!text.startsWith("[") || !text.endsWith("]"))
        return undefined;
    try {
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? parsed : undefined;
    }
    catch {
        return undefined;
    }
}
function globOf(pattern) {
    return new RegExp(`^${pattern.split("*").map(p => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.*)")}$`);
}
function filled(to, runs) {
    const pieces = to.split("*");
    if (pieces.length - 1 !== runs.length)
        return to;
    return pieces.reduce((out, piece, at) => (at === 0 ? piece : `${out}${runs[at - 1] ?? ""}${piece}`), "");
}
function ownEntry(table, name) {
    return table !== undefined && Object.hasOwn(table, name) ? table[name] : undefined;
}
function chainOf(table, steps = () => true) {
    const circles = [];
    if (table !== undefined) {
        const order = new Map(Object.keys(table).map((key, at) => [key, at]));
        const done = new Set();
        for (const start of order.keys()) {
            const path = [];
            let at = start;
            while (at !== undefined && order.has(at) && !done.has(at) && !path.includes(at)) {
                path.push(at);
                const next = table[at] ?? at;
                at = next === at ? undefined : next;
            }
            if (at !== undefined && path.includes(at)) {
                circles.push(path.slice(path.indexOf(at)).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)));
            }
            for (const one of path)
                done.add(one);
        }
    }
    const inCircle = new Set(circles.flat());
    const end = (name) => {
        let at = name;
        let taken = 0;
        for (let to = ownEntry(table, at); to !== undefined && to !== at && !inCircle.has(at) && steps(at, to); to = ownEntry(table, at)) {
            at = to;
            taken += 1;
        }
        return { to: at, steps: taken };
    };
    const before = (name) => Object.keys(table ?? {})
        .flatMap((from, at) => {
        const ends = from === name ? undefined : end(from);
        return ends !== undefined && ends.to === name && ends.steps > 0 ? [{ from, steps: ends.steps, at }] : [];
    })
        .sort((a, b) => a.steps - b.steps || b.at - a.at)
        .map(one => one.from);
    return { end, before, circles, inCircle };
}
export function movesOf(moved) {
    const windows = moved?.windows;
    const definitions = chainOf(moved?.definitions);
    const skills = chainOf(moved?.skills);
    const families = chainOf(moved?.families);
    const names = chainOf(windows, (from, to) => !from.includes("*") && !to.includes("*"));
    const patterns = Object.entries(windows ?? {}).flatMap(([from, into]) => from.includes("*") ? [[from, into, globOf(from)]] : []);
    const definition = (name) => definitions.end(name).to;
    const session = (written) => {
        const body = written.slice(1);
        const colon = body.indexOf(":");
        const of = colon < 0 ? body : body.slice(0, colon);
        return of.includes("*") ? written : `@${definition(of)}${colon < 0 ? "" : body.slice(colon)}`;
    };
    const window = (name) => names.end(name).to;
    const windowPattern = (start) => {
        let at = start;
        const used = new Set();
        while (!names.inCircle.has(at)) {
            const to = used.has(at) ? undefined : ownEntry(windows, at);
            if (to !== undefined) {
                if (to === at)
                    break;
                used.add(at);
                at = to;
                continue;
            }
            const glob = patterns.find(([from, , pat]) => !used.has(from) && !names.inCircle.has(from) && pat.test(at));
            if (!glob)
                break;
            used.add(glob[0]);
            at = filled(glob[1], glob[2].exec(at)?.slice(1) ?? []);
        }
        return at;
    };
    return {
        definition,
        skill: name => skills.end(name).to,
        family: name => families.end(name).to,
        window,
        pattern: pattern => (pattern.startsWith("@") ? session(pattern) : windowPattern(pattern)),
        address: to => (to.startsWith("@") ? session(to) : window(to)),
        member: who => (who.startsWith("@") ? session(who) : who === "*" ? who : definition(who)),
        formerly: name => definitions.before(name),
        skillFormerly: name => skills.before(name),
        windowFormerly: name => names.before(name),
        circles: [...definitions.circles, ...skills.circles, ...families.circles, ...names.circles],
        added: { tools: new Set(moved?.added?.tools ?? []), families: new Set(moved?.added?.families ?? []) },
        none: [moved?.definitions, moved?.skills, moved?.families, windows].every(t => t === undefined || Object.keys(t).length === 0)
            && (moved?.added?.tools ?? []).length === 0 && (moved?.added?.families ?? []).length === 0,
    };
}
export const NO_MOVES = movesOf(undefined);
// ---------------------------------------------------------------- definitions
export const DEFINITION_FIELDS = [
    "name", "description", "tier", "lane", "profile", "connection", "model", "effort",
    "tools", "out_of_reach", "reads", "given", "opening", "starts", "purposes",
    "skills", "speaks", "standing", "writer", "limits", "sampling", "disabled", "enabled",
];
function stringList(value) {
    if (!Array.isArray(value))
        return undefined;
    return value.filter((v) => typeof v === "string" && v.trim() !== "");
}
export function parseDefinition(file, name, _rest = [], _allDefs, moves = NO_MOVES) {
    const problems = [];
    try {
        const parsed = parseFrontmatter(file.text);
        const h = parsed.header;
        const mapList = (raw, fn) => {
            const list = stringList(raw);
            return list ? (fn ? list.map(fn) : list) : undefined;
        };
        const definition = {
            name: moves.definition(name),
            ...(typeof h.description === "string" ? { description: h.description } : {}),
            ...(typeof h.tier === "string" ? { tier: h.tier } : {}),
            ...(typeof h.lane === "string" ? { lane: h.lane } : {}),
            ...(typeof h.profile === "string" ? { profile: h.profile } : {}),
            ...(typeof h.standing === "boolean" ? { standing: h.standing } : {}),
            ...(typeof h.writer === "string" ? { writer: moves.definition(h.writer) } : {}),
            ...(mapList(h.tools) ? { tools: mapList(h.tools) } : {}),
            ...(mapList(h.out_of_reach) ? { outOfReach: mapList(h.out_of_reach) } : {}),
            ...(mapList(h.reads) ? { reads: mapList(h.reads) } : {}),
            ...(mapList(h.given) ? { given: mapList(h.given) } : {}),
            ...(mapList(h.starts, s => moves.definition(s)) ? { starts: mapList(h.starts, s => moves.definition(s)) } : {}),
            ...(isObject(h.limits) ? { limits: h.limits } : {}),
            header: h,
            body: parsed.body,
            disabled: parsed.disabled,
        };
        return { definition, problems };
    }
    catch (error) {
        problems.push({ path: file.path, message: error instanceof Error ? error.message : String(error) });
        return { problems };
    }
}
//# sourceMappingURL=index.js.map