// PLAN §§2–3,7 W4. Pi Durable supplies tool execution. Its single-root
// coding tools cannot resolve overlays or hide unreached paths across layers.
import { createHash } from "node:crypto";
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join, matchesGlob, resolve, sep } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { failure, guidanceText, result, type TextProvider } from "./guidance-text.ts";

const layers = ["chat", "world", "user", "shipped"] as const;
type Layer = typeof layers[number];
export type FileOptions = {
  roots: Partial<Record<Layer, string>>;
  unreached?: readonly (string | ((path: string) => boolean))[];
  text?: TextProvider;
  findLimit?: number;
};
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const lockPrefix = ".rph-cas-";

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}
async function stat(path: string) {
  try { return await lstat(path); }
  catch (error) { if (!missing(error)) throw error; }
}
function matches(path: string, glob: string) {
  // Include dotfiles in broad exclusions too.
  return matchesGlob(path, glob) || matchesGlob(path.replace(/(^|\/)\./g, "$1_"), glob);
}

export function createLayeredFileTools({ roots, unreached = [], text = guidanceText(), findLimit }: FileOptions) {
  const order = layers.filter(layer => roots[layer]);
  function visible(path: string) {
    if (!path || /[\\:\0]/.test(path) || path.normalize("NFC") !== path) return false;
    let prefix = "";
    for (const part of path.split("/")) {
      if (!part || part === "." || part === ".." || part.toLowerCase().startsWith(lockPrefix)) return false;
      prefix = prefix ? prefix + "/" + part : part;
      if (unreached.some(rule => typeof rule === "string"
        ? matches(prefix.toLowerCase(), rule.toLowerCase()) ||
          (rule.endsWith("/**") && matches(prefix.toLowerCase(), rule.slice(0, -3).toLowerCase()))
        : rule(prefix) || rule(prefix.toLowerCase()))) return false;
    }
    return true;
  }

  // Reject aliases (including symlinks and case aliases) component by
  // component. A write may never target another layer through nested roots.
  async function locate(layer: Layer, path: string, create = false) {
    const root = await realpath(resolve(roots[layer]!)).catch(error => {
      if (!missing(error)) throw error;
    });
    if (!root) return;
    if (create) for (const other of order) {
      if (other === layer) continue;
      const peer = await realpath(resolve(roots[other]!)).catch(error => {
        if (missing(error)) return resolve(roots[other]!);
        throw error;
      });
      if (root === peer || root.startsWith(peer + sep) || peer.startsWith(root + sep)) return;
    }
    const parts = path.split("/");
    let current = root;
    for (const part of parts.slice(0, -1)) {
      current = join(current, part);
      if (create) await mkdir(current).catch(error => {
        if (error.code !== "EEXIST") throw error;
      });
      const dir = await stat(current);
      if (!dir) return;
      if (!dir.isDirectory() || await realpath(current) !== current) throw new Error("missing");
    }
    const target = join(current, parts.at(-1)!);
    const file = await stat(target);
    if (!file) return create ? target : undefined;
    if (!file.isFile() || file.nlink !== 1 || await realpath(target) !== target) throw new Error("missing");
    return target;
  }
  async function read(path: string, only?: Layer) {
    for (const layer of only ? [only] : order) {
      if (!roots[layer]) continue;
      const target = await locate(layer, path);
      if (!target) continue;
      const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const bytes = await handle.readFile();
        return { layer, digest: digest(bytes), text: bytes.toString("utf8") };
      } finally { await handle.close(); }
    }
  }

  const file_read = defineTool({
    name: "file_read", description: text.tool("file_read"), replay: "safe",
    parameters: obj({ path: str(), layer: opt(oneOf(layers)) }), structuredOutputSchema: {},
    async execute({ path, layer }) {
      if (!visible(path)) return failure("missing");
      const found = await read(path, layer).catch(() => undefined);
      return found ? result(found) : failure("missing");
    },
  });
  const file_write = defineTool({
    name: "file_write", description: text.tool("file_write"), structuredOutputSchema: {},
    parameters: obj({ path: str(), text: str(), expectedDigest: opt(str()), layer: opt(oneOf(layers)) }),
    async execute({ path, text: body, expectedDigest, layer = order[0] }) {
      if (!visible(path) || !roots[layer]) return failure("missing");
      if (layer === "shipped") return failure("read_only");
      try {
        const target = await locate(layer, path, true);
        if (!target) return failure("missing");
        // Exclusive staging serializes the compare and rename across workers.
        const staging = join(target, "..", lockPrefix + digest(target.toLowerCase()));
        const lock = await open(staging, "wx", 0o600);
        let moved = false;
        try {
          if (expectedDigest !== undefined) {
            const current = await read(path, layer) ?? await read(path);
            if (expectedDigest !== current?.digest) return failure("digest_mismatch");
          }
          await lock.writeFile(body);
          await rename(staging, target);
          moved = true;
          return result({ layer, digest: digest(body) });
        } finally {
          await lock.close();
          if (!moved) await unlink(staging);
        }
      } catch (cause) {
        return failure((cause as NodeJS.ErrnoException).code === "EEXIST" ? "digest_mismatch" : "missing");
      }
    },
  });

  async function* walk(root: string, parent = ""): AsyncGenerator<string> {
    const dir = await opendir(join(root, parent)).catch(error => {
      if (!missing(error)) throw error;
    });
    if (!dir) return;
    for await (const item of dir) {
      const path = parent ? parent + "/" + item.name : item.name;
      if (!visible(path)) continue;
      if (item.isDirectory()) yield* walk(root, path);
      else if (item.isFile()) yield path;
    }
  }
  const file_find = defineTool({
    name: "file_find", description: text.tool("file_find"), replay: "safe", structuredOutputSchema: {},
    parameters: obj({ glob: opt(str()), limit: opt(int({ minimum: 1 })) }),
    async execute({ glob = "**/*", limit = findLimit }, _api, ctx) {
      const found = new Map<string, Layer>();
      search: for (const layer of order) {
        for await (const path of walk(roots[layer]!)) {
          ctx.abortSignal?.throwIfAborted();
          if (found.has(path) || !matches(path, glob)) continue;
          if (!await locate(layer, path).catch(() => undefined)) continue;
          found.set(path, layer);
          if (found.size === limit) break search;
        }
      }
      return result({ files: Array.from(found, ([path, layer]) => ({ path, layer })) });
    },
  });
  return [file_read, file_write, file_find];
}
