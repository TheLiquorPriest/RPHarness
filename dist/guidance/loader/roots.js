const layers = ["session", "workspace", "global", "shipped"];
const builtins = new Set(layers);
export function fileRootsFor(guidance) {
    const roots = new Map();
    for (const name of layers) {
        const path = guidance[name];
        if (path)
            roots.set(name, path);
    }
    for (const [name, path] of Object.entries(guidance.roots ?? {})) {
        if (!name || builtins.has(name) || !path)
            throw new Error("invalid_guidance_root");
        roots.set(name, path);
    }
    return Object.fromEntries(roots);
}
// Extra roots overlay the built-ins in host declaration order, last wins.
export function layerOrder(roots) {
    const extra = Object.keys(roots).filter(name => !builtins.has(name)).reverse();
    return [...extra, ...layers].filter(name => Object.hasOwn(roots, name) && roots[name]);
}
//# sourceMappingURL=roots.js.map