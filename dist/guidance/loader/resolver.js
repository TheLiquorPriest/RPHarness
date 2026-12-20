// CONTRACT §§3.3, 8.2. Pi Durable renders sections on demand. RPH orders
// guidance by specificity and watches disk identity or host revisions.
import { existsSync, watch } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mapping, renderTemplate } from "../templates/render.js";
import { compose, indexOverlay, parseEntry, spellings, suppressed } from "./composition.js";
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
    const here = dirname(fileURLToPath(import.meta.url));
    // Workers run from dist/ or dist/workers/, the unbundled loader from
    // {src,dist}/guidance/loader/. Both compiled code and host overlays can
    // be named guidance, so check for the shipped room template.
    for (let dir = here, depth = 0; depth < 10; depth++) {
        for (const folder of ["guidance-harness", "guidance"]) {
            const candidate = join(dir, folder);
            if (existsSync(join(candidate, ".prompts", "inbox.md")))
                return candidate;
        }
        const parent = dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    return resolve(here, "../../../guidance");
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
        return [[file]];
    const rows = new Set(["_all", tier && "_tier." + tier, lane && "_lane." + lane, agent].filter(Boolean));
    return [...rows].map(row => {
        const suffix = "/" + row + "/" + file;
        return [".agents" + suffix, ...(profile ? [".profiles/" + profile + suffix] : [])];
    });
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
const disabled = { content: "", off: true };
async function readCandidate(readEntry, path) {
    // A dotted entry (including its marker) wins only over its own fallback.
    // Never replay legacy paths as a separate, later layer.
    const versions = await Promise.all(spellings(path).map(async (name) => {
        const [entry, marker] = await Promise.all([readEntry(name), readEntry(name + ".disabled")]);
        return marker && !marker.off ? disabled : entry;
    }));
    return { path, entry: versions.at(-1) ?? versions[0] };
}
export function createGuidanceResolver(layers = {}, options = {}) {
    const paths = fileRootsFor({ ...layers, shipped: layers.shipped ?? resolveShippedGuidanceDir() });
    const roots = layerOrder(paths).reverse().map(name => ({ name, path: resolve(paths[name]) }));
    const shipped = roots.filter(root => root.name === "shipped");
    const overlays = new Map();
    const pending = new Map();
    let generation = 0;
    // Until an optional provider declines, even watch probes are shipped-only.
    let watchDisk = !options.overlay;
    const listeners = new Set();
    const cache = new Map();
    const stamps = new Map();
    const stamp = (path) => stat(path).then(s => [s.dev, s.ino, s.mtimeMs, s.ctimeMs, s.size].join(":"), () => undefined);
    const watchers = new Map();
    let timer;
    let interval;
    let checking = false;
    function clearFiles() {
        cache.clear();
        for (const overlay of overlays.values())
            overlay.resolved.clear();
    }
    function settle() {
        clearFiles();
        stamps.clear();
        clearTimeout(timer);
        if (!listeners.size)
            return;
        // Wait through the rename/write pair and a second quiet interval. macOS
        // can coalesce notifications for a replaced directory into one early event.
        timer = setTimeout(() => {
            clearFiles();
            timer = setTimeout(() => {
                clearFiles();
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
            await Promise.all((watchDisk ? roots : shipped).map(async ({ name, path: root }) => {
                const token = await stat(root).then(s => s.dev + ":" + s.ino, () => undefined);
                const prior = watchers.get(root);
                if (!listeners.size || (!watchDisk && name !== "shipped") || prior?.token === token)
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
    function setDiskWatch(enabled) {
        if (watchDisk === enabled)
            return;
        watchDisk = enabled;
        clearFiles();
        stamps.clear();
        if (!enabled)
            for (const [path, { watcher }] of watchers) {
                if (path === shipped[0]?.path)
                    continue;
                watcher.close();
                watchers.delete(path);
            }
        if (enabled && listeners.size)
            void checkRoots();
    }
    function reset() {
        generation++;
        pending.clear();
        overlays.clear();
        clearFiles();
        stamps.clear();
        clearTimeout(timer);
        setDiskWatch(!options.overlay);
    }
    function close() {
        listeners.clear();
        clearInterval(interval);
        interval = undefined;
        reset();
        for (const { watcher } of watchers.values())
            watcher.close();
        watchers.clear();
    }
    function load(root, file) {
        if (!listeners.size || (!watchDisk && root !== shipped[0]?.path))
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
    function overlayFor(actorRole, ctx) {
        const key = actorRole ?? "*";
        const inFlight = pending.get(key);
        if (inFlight)
            return inFlight;
        const prior = overlays.get(key);
        const version = generation;
        const request = options.overlay.fetch({ actorRole, knownRevision: prior?.revision }, ctx).then(reply => {
            if (version !== generation)
                return;
            if (!reply) {
                overlays.delete(key);
                setDiskWatch(!overlays.size);
                return;
            }
            setDiskWatch(false);
            if (reply.unchanged) {
                if (!prior || reply.revision !== prior.revision)
                    throw new Error("guidance_overlay_revision");
                return prior;
            }
            const current = { revision: reply.revision, files: indexOverlay(reply.files), resolved: new Map() };
            overlays.set(key, current);
            return current;
        }).finally(() => { if (pending.get(key) === request)
            pending.delete(key); });
        pending.set(key, request);
        return request;
    }
    async function resolveLayers(ranks, overlay) {
        const readers = (overlay ? shipped : roots).map(({ path: root }) => async (path) => {
            const content = await load(root, path);
            return content === undefined ? undefined : { content };
        });
        if (overlay)
            readers.push(async (path) => overlay.files.get(path));
        const layers = await Promise.all(readers.map(async (readEntry, index) => {
            const disk = !overlay || index < shipped.length;
            const [config, entries] = await Promise.all([
                ranks[0][0] === "config.yml" ? undefined : readCandidate(readEntry, "config.yml"),
                Promise.all(ranks.map(rank => Promise.all(rank.map(path => readCandidate(readEntry, path))))),
            ]);
            const settings = config?.entry && parseEntry("config.yml", config.entry);
            const stack = settings && !settings.disabled && settings.header.stack;
            const off = new Set(mapping(stack) && Array.isArray(stack.off)
                ? stack.off.filter(name => typeof name === "string").map(name => name.replace(/^\./, "")) : []);
            return { disk, off, entries };
        }));
        let result;
        for (let rank = 0; rank < ranks.length; rank++) {
            for (const { disk, off, entries } of layers) {
                for (const { path, entry } of entries[rank]) {
                    const key = path.replace(/^\./, "");
                    const source = off.has(key) || off.has(key.replace(/\.(md|ya?ml)$/, "")) ? disabled : entry;
                    if (source)
                        result = compose(result, parseEntry(path, source, disk));
                }
            }
        }
        return result?.disabled ? suppressed : result;
    }
    async function resolveFile(file, selector = {}) {
        const ranks = candidates(file, selector);
        if (!options.overlay)
            return resolveLayers(ranks);
        const version = generation;
        const overlay = await overlayFor(selector.agent);
        if (version !== generation)
            return resolveFile(file, selector);
        if (!overlay) {
            const value = await resolveLayers(ranks);
            return version === generation ? value : resolveFile(file, selector);
        }
        const key = JSON.stringify([file, selector.tier, selector.lane, selector.profile]);
        let result = overlay.resolved.get(key);
        if (!result) {
            result = resolveLayers(ranks, overlay).catch(error => {
                if (overlay.resolved.get(key) === result)
                    overlay.resolved.delete(key);
                throw error;
            });
            overlay.resolved.set(key, result);
        }
        const value = await result;
        return version === generation ? value : resolveFile(file, selector);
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
        hasActiveOverlay: () => overlays.size > 0,
        async refreshOverlay(actorRole, ctx) {
            return !!options.overlay && !!await overlayFor(actorRole, ctx);
        },
        invalidateOverlay(revision) {
            reset();
            options.overlay?.invalidate?.(revision);
            for (const listener of listeners)
                listener();
            return true;
        },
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