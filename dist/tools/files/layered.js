// CONTRACT §§2.6, 3.3, 5.2, 8.2. Pi Durable supplies tool execution and Pi Schema
// validates calls. Its single-root tools cannot resolve revisioned overlays
// or hide unreached paths across layers.
import { createHash } from "node:crypto";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join, matchesGlob, resolve, sep } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { compose, indexOverlay, parseEntry, serialize, spellings } from "../../guidance/loader/composition.js";
import { layerOrder } from "../../guidance/loader/roots.js";
import { DelegationScopeDoc } from "../../core/delegation/manager.js";
import { failure, guidanceText, result } from "./guidance-text.js";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const lockPrefix = ".rph-cas-";
function permitted(path, paths) {
    if (paths === undefined)
        return true;
    if (/[\\:\0]/.test(path) || path.split("/").some(p => !p || p === "." || p === ".."))
        return false;
    return paths.some(prefix => path === prefix || path.startsWith(prefix + "/"));
}
function missing(error) {
    return error.code === "ENOENT";
}
async function stat(path) {
    try {
        return await lstat(path);
    }
    catch (error) {
        if (!missing(error))
            throw error;
    }
}
function matches(path, glob) {
    // Include dotfiles in broad exclusions too.
    return matchesGlob(path, glob) || matchesGlob(path.replace(/(^|\/)\./g, "$1_"), glob);
}
function parseRule(rule, names) {
    const split = rule.search(/[:/]/);
    const head = rule.slice(0, split);
    if (split > 0 && names.has(head))
        return { layer: head, glob: rule.slice(split + 1) };
    return { glob: rule };
}
function insidePeer(target, peers) {
    return peers.some(peer => target === peer || target.startsWith(peer + sep));
}
export function createLayeredFileTools({ roots, overlay, unreached = [], allowedTopDirs, text = guidanceText(), findLimit }) {
    const order = layerOrder(roots);
    const overlayRoots = order.filter(name => !["global", "workspace", "session", "overlay"].includes(name));
    const diskNames = new Set(order);
    const names = overlay ? new Set([...order, "overlay"]) : diskNames;
    const layerParam = opt(oneOf([...names]));
    const rules = (layers) => unreached.map(rule => typeof rule === "string" ? parseRule(rule, layers) : rule);
    const diskRules = rules(diskNames);
    const overlayRules = overlay ? rules(names) : diskRules;
    async function currentOverlay(ctx) {
        const files = await overlay?.getFiles(undefined, ctx);
        return files && indexOverlay(files);
    }
    function visible(path, layer) {
        if (!names.has(layer) || !path || /[\\:\0]/.test(path) || path.normalize("NFC") !== path)
            return false;
        const parsedRules = layer === "overlay" ? overlayRules : diskRules;
        const parts = path.split("/");
        if (allowedTopDirs && Object.hasOwn(allowedTopDirs, layer)) {
            const top = parts[0].toLowerCase();
            if (!allowedTopDirs[layer].some(allowed => allowed.toLowerCase() === top))
                return false;
        }
        let prefix = "";
        for (const part of parts) {
            if (!part || part === "." || part === ".." || part.toLowerCase().startsWith(lockPrefix))
                return false;
            prefix = prefix ? prefix + "/" + part : part;
            const lower = prefix.toLowerCase();
            if (parsedRules.some(rule => {
                if (typeof rule === "function")
                    return rule(prefix) || rule(lower);
                if (rule.layer && rule.layer !== layer)
                    return false;
                const glob = rule.glob.toLowerCase();
                return matches(lower, glob) || (glob.endsWith("/**") && matches(lower, glob.slice(0, -3)));
            }))
                return false;
        }
        return true;
    }
    async function resolveLayerRoot(layer, active) {
        if (active && !overlayRoots.includes(layer))
            return;
        const root = await realpath(resolve(roots[layer])).catch(error => {
            if (!missing(error))
                throw error;
        });
        if (!root)
            return;
        const childPeers = [];
        for (const other of order) {
            if (other === layer)
                continue;
            // Keep nested peer paths out of walks without probing inactive roots.
            const path = resolve(roots[other]);
            const peer = active && !overlayRoots.includes(other) ? path : await realpath(path).catch(error => {
                if (missing(error))
                    return path;
                throw error;
            });
            if (root === peer)
                return;
            if (peer.startsWith(root + sep))
                childPeers.push(peer);
        }
        return { root, childPeers };
    }
    // Reject aliases (including symlinks and case aliases) component by component.
    // An outer layer may never read, walk, or write into a deeper peer layer's root,
    // while an inner layer may write freely inside its own root.
    async function locate(layer, path, active, create = false) {
        if (!visible(path, layer))
            return;
        const resolved = await resolveLayerRoot(layer, active);
        if (!resolved)
            return;
        const { root, childPeers } = resolved;
        const parts = path.split("/");
        let current = root;
        for (const part of parts.slice(0, -1)) {
            current = join(current, part);
            if (insidePeer(current, childPeers))
                return;
            if (create)
                await mkdir(current).catch(error => {
                    if (error.code !== "EEXIST")
                        throw error;
                });
            const dir = await stat(current);
            if (!dir)
                return;
            const real = await realpath(current);
            if (!dir.isDirectory() || real !== current || insidePeer(real, childPeers))
                throw new Error("missing");
        }
        const target = join(current, parts.at(-1));
        if (insidePeer(target, childPeers))
            return;
        const file = await stat(target);
        if (!file)
            return create ? target : undefined;
        const real = await realpath(target);
        if (!file.isFile() || file.nlink !== 1 || real !== target || insidePeer(real, childPeers))
            throw new Error("missing");
        return target;
    }
    async function readDisk(path, layers, active) {
        for (const layer of layers) {
            if (!roots[layer] || !visible(path, layer))
                continue;
            const target = await locate(layer, path, active);
            if (!target)
                continue;
            const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
            try {
                const bytes = await handle.readFile();
                return { layer, digest: digest(bytes), text: bytes.toString("utf8") };
            }
            finally {
                await handle.close();
            }
        }
    }
    function overlayEntry(files, path, paths) {
        for (const name of spellings(path).reverse()) {
            const marker = files.get(name + ".disabled");
            if (marker && !marker.off)
                return { name, disabled: true };
            const entry = files.get(name);
            if (entry && !permitted(name, paths))
                return { name, disabled: true };
            if (entry)
                return { name, disabled: entry.off === true, entry };
        }
    }
    async function read(path, only, files, paths) {
        if (!files)
            return readDisk(path, only ? [only] : order, false);
        const match = overlayEntry(files, path, paths);
        if (match?.disabled || path.endsWith(".disabled"))
            return;
        if (match && (!only || only === "overlay") && visible(path, "overlay") && visible(match.name, "overlay")) {
            const next = parseEntry(match.name, match.entry);
            if (next.disabled)
                return;
            let body = match.entry.content;
            if (next.append) {
                let base;
                for (const name of spellings(path).reverse()) {
                    if (!permitted(name, paths))
                        continue;
                    base = await readDisk(name, ["shipped"], true);
                    if (base)
                        break;
                }
                const inherited = base && compose(undefined, parseEntry(path, { content: base.text }, true));
                const merged = compose(inherited, next);
                if (merged.disabled)
                    return;
                body = serialize(merged, next.yaml);
            }
            return { layer: "overlay", digest: digest(body), text: body };
        }
        if (only === "overlay")
            return;
        return readDisk(path, only ? [only] : overlayRoots, true);
    }
    const file_read = defineTool({
        name: "file_read", description: text.tool("file_read"), replay: "safe", executionMode: "parallel",
        parameters: obj({ path: str(), layer: layerParam }), structuredOutputSchema: {},
        async execute({ path, layer }, api, ctx) {
            const paths = (await api.snapshot(DelegationScopeDoc, api.conversationId, ctx))?.allowedPaths;
            if (!permitted(path, paths))
                return failure("path_forbidden");
            if (layer ? !visible(path, layer) : ![...names].some(l => visible(path, l)))
                return failure("missing");
            const files = await currentOverlay(ctx);
            const found = await read(path, layer, files, paths).catch(error => {
                if (!missing(error) && error.message !== "missing")
                    throw error;
            });
            return found ? result(found) : failure("missing");
        },
    });
    const file_write = defineTool({
        name: "file_write", description: text.tool("file_write"), structuredOutputSchema: {},
        parameters: obj({ path: str(), text: str(), expectedDigest: opt(str()), layer: layerParam }),
        async execute({ path, text: body, expectedDigest, layer }, api, ctx) {
            const paths = (await api.snapshot(DelegationScopeDoc, api.conversationId, ctx))?.allowedPaths;
            if (!permitted(path, paths))
                return failure("path_forbidden");
            const files = await currentOverlay(ctx);
            layer ??= files ? "overlay" : order[0];
            if (!layer || !visible(path, layer))
                return failure("missing");
            if (files && layer === "overlay")
                return failure("read_only");
            if (!roots[layer])
                return failure("missing");
            if (layer === "shipped")
                return failure("read_only");
            try {
                const target = await locate(layer, path, !!files, true);
                if (!target)
                    return failure("missing");
                // Exclusive staging serializes the compare and rename across workers.
                const staging = join(target, "..", lockPrefix + digest(target.toLowerCase()));
                const lock = await open(staging, "wx", 0o600);
                let moved = false;
                try {
                    if (expectedDigest !== undefined) {
                        const current = await read(path, layer, files, paths) ?? await read(path, undefined, files, paths);
                        if (expectedDigest !== current?.digest)
                            return failure("digest_mismatch");
                    }
                    await lock.writeFile(body);
                    await rename(staging, target);
                    moved = true;
                    return result({ layer, digest: digest(body) });
                }
                finally {
                    await lock.close();
                    if (!moved)
                        await unlink(staging);
                }
            }
            catch (cause) {
                return failure(cause.code === "EEXIST" ? "digest_mismatch" : "missing");
            }
        },
    });
    async function* walk(layer, root, childPeers, paths, parent = "") {
        const dirPath = parent ? join(root, parent) : root;
        if (parent && insidePeer(dirPath, childPeers))
            return;
        const dir = await opendir(dirPath).catch(error => {
            if (!missing(error))
                throw error;
        });
        if (!dir)
            return;
        for await (const item of dir) {
            const path = parent ? parent + "/" + item.name : item.name;
            const full = join(root, path);
            if (insidePeer(full, childPeers) || !visible(path, layer))
                continue;
            const allowed = permitted(path, paths);
            if (item.isDirectory() && (allowed || paths?.some(prefix => prefix.startsWith(path + "/"))))
                yield* walk(layer, root, childPeers, paths, path);
            else if (item.isFile() && allowed)
                yield path;
        }
    }
    const file_find = defineTool({
        name: "file_find", description: text.tool("file_find"), replay: "safe", executionMode: "parallel", structuredOutputSchema: {},
        parameters: obj({ glob: opt(str()), limit: opt(int({ minimum: 1 })) }),
        async execute({ glob = "**/*", limit = findLimit }, api, ctx) {
            const paths = (await api.snapshot(DelegationScopeDoc, api.conversationId, ctx))?.allowedPaths;
            if (paths?.length === 0)
                return failure("path_forbidden");
            if (paths !== undefined) {
                if (glob.startsWith("/") || glob.split("/").includes("..") || /[\\:\0]/.test(glob))
                    return failure("path_forbidden");
                const prefix = glob.split(/[?*\[({!@+]/, 1)[0];
                if (prefix && !permitted(prefix.replace(/\/$/, ""), paths) && !paths.some(path => path.startsWith(prefix)))
                    return failure("path_forbidden");
            }
            const found = new Map();
            const files = await currentOverlay(ctx);
            if (files)
                for (const path of files.keys()) {
                    ctx.abortSignal?.throwIfAborted();
                    if (!permitted(path, paths) || path.endsWith(".disabled") || !visible(path, "overlay") || !matches(path, glob))
                        continue;
                    const match = overlayEntry(files, path, paths);
                    if (!match || match.name !== path || match.disabled || parseEntry(path, match.entry).disabled)
                        continue;
                    found.set(path, "overlay");
                    if (found.size === limit)
                        break;
                }
            search: for (const layer of files ? overlayRoots : order) {
                if (found.size === limit)
                    break;
                const resolved = await resolveLayerRoot(layer, !!files);
                if (!resolved)
                    continue;
                for await (const path of walk(layer, resolved.root, resolved.childPeers, paths)) {
                    ctx.abortSignal?.throwIfAborted();
                    if (found.has(path) || !matches(path, glob))
                        continue;
                    if (files) {
                        if (path.endsWith(".disabled"))
                            continue;
                        const match = overlayEntry(files, path, paths);
                        if (match && (match.disabled || visible(match.name, "overlay")))
                            continue;
                    }
                    if (!await locate(layer, path, !!files).catch(error => {
                        if (!missing(error) && error.message !== "missing")
                            throw error;
                    }))
                        continue;
                    found.set(path, layer);
                    if (found.size === limit)
                        break search;
                }
            }
            return result({ files: Array.from(found, ([path, layer]) => ({ path, layer })) });
        },
    });
    return [file_read, file_write, file_find];
}
//# sourceMappingURL=layered.js.map