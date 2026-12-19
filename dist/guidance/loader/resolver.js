// PLAN §§2–3. Pi renders sections on demand. RPH supplies the ordered file
// layers and watches directory identity as well as FSEvents content changes.
import { existsSync, watch } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mapping, parseFrontmatter, parseYaml, renderTemplate } from "../templates/render.js";
import { fileRootsFor, layerOrder } from "./roots.js";
export function resolveShippedGuidanceDir() {
    const env = process.env.RPH_GUIDANCE_DIR;
    if (env) {
        if (env.startsWith("file:"))
            return fileURLToPath(env);
        if (isAbsolute(env))
            return env;
        if (import.meta.url?.startsWith("file:")) {
            const beside = fileURLToPath(new URL(env, import.meta.url));
            if (existsSync(beside))
                return beside;
        }
        return resolve(env);
    }
    const here = import.meta.url?.startsWith("file:") ? dirname(fileURLToPath(import.meta.url)) : process.cwd();
    // Workers run from dist/ or dist/workers/, the unbundled loader from
    // {src,dist}/guidance/loader/. Both compiled code and host overlays can
    // be named guidance, so check for the shipped room template.
    for (const path of [
        resolve(here, "../guidance-harness"),
        join(here, "guidance-harness"),
        resolve(here, "../guidance"),
        join(here, "guidance"),
        resolve(here, "../../guidance"),
        resolve(here, "../../../guidance"),
    ]) {
        if (existsSync(join(path, ".prompts", "inbox.md")))
            return path;
    }
    return resolve("guidance");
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
function candidates(file, selector) {
    for (const name of [file, ...Object.values(selector)]) {
        if (name && (name.includes("\\") || name.split("/").some(part => !part || part === ".." || part === ".")))
            throw new Error("guidance_path");
    }
    const { agent, tier, lane, profile } = selector;
    if (Object.values(selector).some(value => value?.includes("/")))
        throw new Error("guidance_selector");
    if (!agent)
        return [file];
    const rows = ["_all", tier && "_tier." + tier, lane && "_lane." + lane, agent].filter(Boolean);
    const roots = [".agents", ...(profile ? [".profiles/" + profile] : [])];
    return roots.flatMap(root => rows.map(row => root + "/" + row + "/" + file));
}
function missing(error) {
    return ["ENOENT", "ENOTDIR"].includes(error.code ?? "");
}
async function read(root, file) {
    try {
        const path = await realpath(join(root, file));
        const rel = relative(await realpath(root), path);
        if (rel === ".." || rel.startsWith(".." + sep))
            throw new Error("guidance_path");
        return await readFile(path, "utf8");
    }
    catch (error) {
        if (!missing(error))
            throw error;
    }
}
export function createGuidanceResolver(layers = {}) {
    const paths = fileRootsFor({ ...layers, shipped: layers.shipped ?? resolveShippedGuidanceDir() });
    const roots = layerOrder(paths).reverse().map(name => ({ name, path: resolve(paths[name]) }));
    const listeners = new Set();
    const cache = new Map();
    const stamps = new Map();
    const stamp = (path) => stat(path).then(s => [s.dev, s.ino, s.mtimeMs, s.ctimeMs, s.size].join(":"), () => undefined);
    const watchers = new Map();
    let timer;
    let interval;
    let checking = false;
    function settle() {
        cache.clear();
        stamps.clear();
        clearTimeout(timer);
        if (!listeners.size)
            return;
        // Wait through the rename/write pair and a second quiet interval. macOS
        // can coalesce notifications for a replaced directory into one early event.
        timer = setTimeout(() => {
            cache.clear();
            timer = setTimeout(() => {
                cache.clear();
                for (const listener of listeners)
                    listener();
            }, 80);
        }, 40);
    }
    async function checkRoots() {
        if (checking)
            return;
        checking = true;
        try {
            // An immediate write to the new inode can precede FSEvents attaching
            // to it. Check only the paths read since the last invalidation.
            await Promise.all([...stamps].map(async ([path, prior]) => {
                const latest = await stamp(path);
                if (stamps.get(path) === prior && await prior !== latest)
                    settle();
            }));
            await Promise.all(roots.map(async ({ path: root }) => {
                const token = await stat(root).then(s => s.dev + ":" + s.ino, () => undefined);
                const prior = watchers.get(root);
                if (!listeners.size || prior?.token === token)
                    return;
                prior?.watcher.close();
                watchers.delete(root);
                if (token) {
                    try {
                        const watcher = watch(root, { recursive: true, persistent: false }, settle);
                        watchers.set(root, { token, watcher });
                        watcher.on("error", () => {
                            watcher.close();
                            if (watchers.get(root)?.watcher === watcher)
                                watchers.delete(root);
                            settle();
                        });
                    }
                    catch { /* May disappear between stat and watch. Recheck on the next pass. */ }
                }
                settle();
            }));
        }
        finally {
            checking = false;
        }
    }
    function close() {
        listeners.clear();
        clearInterval(interval);
        interval = undefined;
        clearTimeout(timer);
        for (const { watcher } of watchers.values())
            watcher.close();
        watchers.clear();
        cache.clear();
        stamps.clear();
    }
    function load(root, file) {
        if (!listeners.size)
            return read(root, file);
        const key = join(root, file);
        let item = cache.get(key);
        if (!item) {
            stamps.set(key, stamp(key));
            item = read(root, file).catch(error => { cache.delete(key); throw error; });
            cache.set(key, item);
        }
        return item;
    }
    async function resolveFile(file, selector = {}) {
        const paths = candidates(file, selector);
        const yaml = /\.ya?ml$/.test(file);
        const layers = await Promise.all(roots.map(async ({ name, path: root }) => {
            const local = name === "shipped" || name === "global" ? paths
                : paths.map(path => path.replace(/^\.(agents|rules|tools|skills|workflows)\//, "$1/"));
            const [config, files] = await Promise.all([
                file === "config.yml" ? undefined : load(root, "config.yml"),
                Promise.all(local.map(async (path) => Promise.all([load(root, path), load(root, path + ".disabled")]))),
            ]);
            const stack = config && parseYaml(config).stack;
            const off = mapping(stack) && Array.isArray(stack.off) ? stack.off : [];
            return { files, off };
        }));
        let result;
        for (const { files, off } of layers) {
            if (paths.some(path => off.includes(path.replace(/^\./, "").replace(/\.(md|ya?ml)$/, ""))))
                return { disabled: true, body: "", header: {} };
            for (const [source, marker] of files) {
                if (marker !== undefined)
                    result = { disabled: true, body: "", header: {} };
                else if (source !== undefined) {
                    if (!yaml)
                        result = parseFrontmatter(source);
                    else {
                        const header = merge(result?.header ?? {}, parseYaml(source));
                        result = { body: "", header, disabled: header.disabled === true || header.enabled === false };
                    }
                }
            }
        }
        return result;
    }
    async function prompt(name, vars = {}, line) {
        const file = await resolveFile(".prompts/" + name + ".md");
        if (!file || file.disabled)
            return;
        const source = line === undefined ? file.body : file.body.split("\n")
            .find(row => row.startsWith(line + ":"))?.slice(line.length + 1).trimStart();
        return source === undefined ? undefined : renderTemplate(source, vars).trim();
    }
    return { resolve: resolveFile, prompt, close,
        watch(listener) {
            listeners.add(listener);
            if (!interval) {
                void checkRoots();
                interval = setInterval(checkRoots, 250);
                interval.unref();
            }
            return () => { listeners.delete(listener); if (!listeners.size)
                close(); };
        },
    };
}
//# sourceMappingURL=resolver.js.map