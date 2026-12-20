import { mapping, parseFrontmatter, parseYaml } from "../templates/render.js";
export function spellings(path) {
    if (!/^\.?(agents|rules|tools|skills|workflows)\//.test(path))
        return [path];
    const plain = path.replace(/^\./, "");
    return [plain, "." + plain];
}
// A revision returns an immutable map. Index its keys once, even when the
// resolver and the file tools share that revision.
const indexes = new WeakMap();
export function indexOverlay(files) {
    const cached = indexes.get(files);
    if (cached)
        return cached;
    const index = new Map();
    for (const path of Object.keys(files))
        index.set(path.replace(/^(?:\.?\/)+/, ""), files[path]);
    indexes.set(files, index);
    return index;
}
function merge(base, overlay) {
    const merged = { ...base };
    for (const [name, value] of Object.entries(overlay)) {
        if (value === null)
            delete merged[name];
        else
            Object.defineProperty(merged, name, { enumerable: true, configurable: true, writable: true,
                value: mapping(value) ? merge(mapping(base[name]) ? base[name] : {}, value) : value });
    }
    return merged;
}
export const suppressed = Object.freeze({ disabled: true, body: "", header: Object.freeze({}) });
export function parseEntry(path, entry, disk = false) {
    const yaml = /\.ya?ml$/.test(path);
    const parsed = entry.off ? suppressed : yaml ? { header: parseYaml(entry.content), body: "", disabled: false }
        : parseFrontmatter(entry.content);
    const { header, body } = parsed;
    const disabled = parsed.disabled || header.off === true || header.disabled === true || header.enabled === false;
    const enable = entry.off === false || header.off === false || header.disabled === false || header.enabled === true;
    const mode = entry.mode ?? header.mode;
    // Existing disk config mappings inherit keys across ranks. Explicit replace
    // clears that inheritance, and unspecified host entries replace by default.
    const append = mode === "append" || (mode === undefined && disk && /(^|\/)config\.ya?ml$/.test(path));
    if (header.mode === "append" || header.mode === "replace")
        delete header.mode;
    for (const key of ["off", "enabled", "disabled"])
        if (typeof header[key] === "boolean")
            delete header[key];
    return { header, body, disabled, enable, append, yaml };
}
export function compose(base, next) {
    if (next.disabled || (base?.disabled && !next.enable))
        return base ? { ...base, disabled: true } : suppressed;
    const inherited = next.append ? base : undefined;
    const previous = inherited?.body ?? "";
    const body = previous && next.body
        ? previous.replace(/\n+$/, "") + "\n\n" + next.body.replace(/^\n+/, "")
        : previous || next.body;
    const header = next.yaml || inherited ? merge(inherited?.header ?? {}, next.header) : next.header;
    return { header, body, disabled: false };
}
// JSON flow mappings are also YAML. Keep the colon separator and nested
// arrays unambiguous for both the guidance parser and external YAML readers.
export function serialize(file, yaml) {
    if (!yaml && !Object.keys(file.header).length)
        return file.body;
    const mapping = JSON.stringify(file.header, null, 2);
    return yaml ? mapping : "---\n" + mapping + "\n---\n" + file.body;
}
//# sourceMappingURL=composition.js.map