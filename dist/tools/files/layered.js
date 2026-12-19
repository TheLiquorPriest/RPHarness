// PLAN §§2–3,7 W4. Pi Durable supplies tool execution. Its single-root
// coding tools cannot resolve overlays or hide unreached paths across layers.
import { createHash } from "node:crypto";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join, matchesGlob, resolve, sep } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { layerOrder } from "../../guidance/loader/roots.js";
import { failure, guidanceText, result } from "./guidance-text.js";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const lockPrefix = ".rph-cas-";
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
export function createLayeredFileTools({ roots, unreached = [], allowedTopDirs, text = guidanceText(), findLimit }) {
    const order = layerOrder(roots);
    const names = new Set(order);
    const layerParam = opt(oneOf(order));
    const parsedRules = unreached.map(rule => typeof rule === "string" ? parseRule(rule, names) : rule);
    function visible(path, layer) {
        if (!names.has(layer) || !path || /[\\:\0]/.test(path) || path.normalize("NFC") !== path)
            return false;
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
    async function resolveLayerRoot(layer) {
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
            const peer = await realpath(resolve(roots[other])).catch(error => {
                if (missing(error))
                    return resolve(roots[other]);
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
    async function locate(layer, path, create = false) {
        if (!visible(path, layer))
            return;
        const resolved = await resolveLayerRoot(layer);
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
    async function read(path, only) {
        for (const layer of only ? [only] : order) {
            if (!roots[layer] || !visible(path, layer))
                continue;
            const target = await locate(layer, path);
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
    const file_read = defineTool({
        name: "file_read", description: text.tool("file_read"), replay: "safe",
        parameters: obj({ path: str(), layer: layerParam }), structuredOutputSchema: {},
        async execute({ path, layer }) {
            if (layer ? !visible(path, layer) : !order.some(l => visible(path, l)))
                return failure("missing");
            const found = await read(path, layer).catch(() => undefined);
            return found ? result(found) : failure("missing");
        },
    });
    const file_write = defineTool({
        name: "file_write", description: text.tool("file_write"), structuredOutputSchema: {},
        parameters: obj({ path: str(), text: str(), expectedDigest: opt(str()), layer: layerParam }),
        async execute({ path, text: body, expectedDigest, layer = order[0] }) {
            if (!layer || !roots[layer] || !visible(path, layer))
                return failure("missing");
            if (layer === "shipped")
                return failure("read_only");
            try {
                const target = await locate(layer, path, true);
                if (!target)
                    return failure("missing");
                // Exclusive staging serializes the compare and rename across workers.
                const staging = join(target, "..", lockPrefix + digest(target.toLowerCase()));
                const lock = await open(staging, "wx", 0o600);
                let moved = false;
                try {
                    if (expectedDigest !== undefined) {
                        const current = await read(path, layer) ?? await read(path);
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
    async function* walk(layer, root, childPeers, parent = "") {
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
            if (item.isDirectory())
                yield* walk(layer, root, childPeers, path);
            else if (item.isFile())
                yield path;
        }
    }
    const file_find = defineTool({
        name: "file_find", description: text.tool("file_find"), replay: "safe", structuredOutputSchema: {},
        parameters: obj({ glob: opt(str()), limit: opt(int({ minimum: 1 })) }),
        async execute({ glob = "**/*", limit = findLimit }, _api, ctx) {
            const found = new Map();
            search: for (const layer of order) {
                const resolved = await resolveLayerRoot(layer);
                if (!resolved)
                    continue;
                for await (const path of walk(layer, resolved.root, resolved.childPeers)) {
                    ctx.abortSignal?.throwIfAborted();
                    if (found.has(path) || !matches(path, glob))
                        continue;
                    if (!await locate(layer, path).catch(() => undefined))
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