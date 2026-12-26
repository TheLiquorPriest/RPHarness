// CONTRACT-SPEC §7.2. Pi Durable has no native PostgreSQL extension installer.
// Only the portable tree is ours to change. Publish vector.control last so a
// new extension isn't discoverable until the library and every script are in place.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { withFileLock } from "./cache-lock.js";
import { meetsPgVectorMinimum, PORTABLE_PGVECTOR_VERSION } from "./pgvector.js";
const exec = promisify(execFile);
const registry = "https://ghcr.io/v2/homebrew/core/pgvector/blobs/sha256:";
const pgdg = "https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/pgvector/postgresql-17-pgvector_0.8.7-2.pgdg22.04%2B1_";
// Homebrew/homebrew-core c2d668e149392c421d9881b55605373bc6ccc2af,
// Formula/p/pgvector.rb. Its 0.8.7 bottles contain both PG17 and PG18.
// Intel macOS needs a configured PG17 companion (no 0.8.7 bottle).
export const PGVECTOR_PLATFORMS = {
    "darwin-arm64": {
        library: "vector.dylib", sha256: "01dc0c82b633a46b651ca07ef6f46e2ebee35d73bc690163ac58b0514fc3e0d1",
        directorySha256: "369b59899e225d681f4746061b3f042fe88f103db4d05efe7e5fc084e06c6ee5",
    },
    "darwin-x64": { library: "vector.dylib" },
    "linux-x64": {
        library: "vector.so", sha256: "c19b2990a748acfd11ece70fff7024b52baa1a27e72de3958467a3d97810b044",
        directorySha256: "fefc8be0ffeeab74a7031a367cf11d826d1796a322bbe4bb5c3669df0e77578d",
        deb: { url: pgdg + "amd64.deb", expectedSha256: "b193e61064e9b9d3535c7ab6b12ce0db004418ef2f7e48f8addc61f6c0bad9f7" },
    },
    "linux-arm64": {
        library: "vector.so", sha256: "069cd51a35f872f1baa4e4cc14e11f37732f92e0c7bad8e95b75358f6316d333",
        directorySha256: "c42a2afe3f10598e4a86b09f9bf8016aacefd5c7fc72c3fc21793ec152041de7",
        deb: { url: pgdg + "arm64.deb", expectedSha256: "32585a7231734cc022086c44d94e1f7fe27600596eb32186fa673ed3064453ab" },
    },
};
const nativePlatform = (process.platform + "-" + process.arch);
export function pgVectorCompanionSpec(options = {}) {
    if (options.companionSpec)
        return options.companionSpec;
    const key = options.platform ?? nativePlatform;
    const platform = PGVECTOR_PLATFORMS[key];
    if (!platform)
        return;
    // §10.1. The PG17 files come from the pinned PGDG packages on Linux
    // and the pinned bottle on macOS. Pin the extracted manifests separately.
    if ("directorySha256" in platform) {
        const here = dirname(fileURLToPath(import.meta.url));
        const root = basename(here) === "postgres" ? resolve(here, "../../..")
            : resolve(here, basename(here) === "workers" ? "../.." : "..");
        for (const base of ["dist", "assets"]) {
            const directory = join(root, base, "pgvector", key);
            if (existsSync(directory))
                return { directory, expectedSha256: platform.directorySha256 };
        }
    }
    const expectedSha256 = options.expectedSha256 ?? process.env.RPH_PGVECTOR_SHA256 ?? "";
    const { RPH_PGVECTOR_ARCHIVE: archive, RPH_PGVECTOR_DIR: directory, RPH_PGVECTOR_BASE_URL: base } = process.env;
    if (archive)
        return { archive, expectedSha256 };
    if (directory)
        return { directory, expectedSha256 };
    if (base !== undefined) {
        if (!base)
            return;
        const file = "pgvector-" + PORTABLE_PGVECTOR_VERSION + "-pg17-" + key + ".tar.gz";
        return { url: base.replace(/\/+$/, "") + "/" + file, expectedSha256 };
    }
    // PGDG's Jammy builds also work with pre-2.38 glibc. Extract only,
    // without running package scripts or installing anything system-wide.
    if ("deb" in platform && existsSync("/usr/bin/dpkg-deb"))
        return platform.deb;
    if ("sha256" in platform)
        return { url: registry + platform.sha256, expectedSha256: platform.sha256 };
}
async function download(url) {
    const signal = AbortSignal.timeout(30_000);
    const headers = new Headers();
    if (url.startsWith(registry)) {
        // Anonymous public package pull. Never send registry headers to a mirror.
        const auth = await fetch("https://ghcr.io/token?service=ghcr.io&scope=repository:homebrew/core/pgvector:pull", { signal });
        if (!auth.ok)
            throw new Error("pgvector registry unavailable (" + auth.status + ")");
        const identity = await auth.json();
        if (!identity || typeof identity !== "object" || !("token" in identity) || typeof identity.token !== "string") {
            throw new Error("pgvector registry unavailable");
        }
        headers.set("Authorization", "Bearer " + identity.token);
    }
    const response = await fetch(url, { signal, headers });
    if (!response.ok || !response.body)
        throw new Error("pgvector download failed (" + response.status + ")");
    return response.body;
}
function verify(actual, expected) {
    if (actual !== expected)
        throw new Error("pgvector SHA-256 mismatch: expected " + expected + ", got " + actual);
}
async function unpack(spec, stage, expected) {
    if ("directory" in spec)
        return realpath(spec.directory);
    const source = "archive" in spec ? createReadStream(spec.archive) : await download(spec.url);
    const archive = join(stage, "bundle");
    const hash = createHash("sha256");
    await pipeline(source, async function* (chunks) {
        for await (const bytes of chunks) {
            hash.update(bytes);
            yield bytes;
        }
    }, createWriteStream(archive, { mode: 0o600 }));
    verify(hash.digest("hex"), expected);
    const root = join(stage, "unpacked");
    await mkdir(root);
    if ("url" in spec && spec.url.startsWith(pgdg)) {
        await exec("/usr/bin/dpkg-deb", ["--extract", archive, root], { timeout: 10_000 });
    }
    else {
        await exec("tar", ["-xzf", archive, "-C", root], { timeout: 10_000 });
    }
    return root;
}
async function targetLayout(root) {
    const pgConfig = join(root, "bin", "pg_config");
    let lib = join(root, "lib");
    let share = join(root, "share");
    if (existsSync(pgConfig)) {
        const { stdout } = await exec(pgConfig, ["--pkglibdir", "--sharedir"], { timeout: 3_000 });
        const [pkglibdir, sharedir] = stdout.trim().split(/\r?\n/);
        if (![lib, join(lib, "postgresql")].includes(pkglibdir) || ![share, join(share, "postgresql")].includes(sharedir)) {
            throw new Error("pg_config reported directories outside the portable PostgreSQL layout");
        }
        lib = pkglibdir;
        share = sharedir;
    }
    else {
        if (existsSync(join(lib, "postgresql")))
            lib = join(lib, "postgresql");
        if (existsSync(join(share, "postgresql")))
            share = join(share, "postgresql");
    }
    return { lib, extension: join(share, "extension") };
}
async function sourceLayout(root, library) {
    const bottle = join(root, "pgvector/0.8.7");
    if (existsSync(join(bottle, "lib/postgresql@17", library))) {
        return { lib: join(bottle, "lib/postgresql@17"), extension: join(bottle, "share/postgresql@17/extension") };
    }
    if (existsSync(join(root, "usr/lib/postgresql/17/lib", library))) {
        return { lib: join(root, "usr/lib/postgresql/17/lib"), extension: join(root, "usr/share/postgresql/17/extension") };
    }
    const candidates = [root];
    for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory())
            candidates.push(join(root, entry.name));
    }
    for (const dir of candidates) {
        const lib = [join(dir, "lib"), join(dir, "lib/postgresql"), dir].find(d => existsSync(join(d, library)));
        const extension = ["share/extension", "share/postgresql/extension", "extension", ""]
            .map(d => join(dir, d)).find(d => existsSync(join(d, "vector.control")));
        if (lib && extension)
            return { lib, extension };
    }
    throw new Error("Missing pgvector " + library + " or vector.control");
}
const control = "vector.control";
const script = /^vector--[0-9.]+(?:--[0-9.]+)?\.sql$/;
async function filesFor(layout, library, scripts) {
    const { lib, extension } = layout;
    const sql = scripts ?? (await readdir(extension)).filter(name => script.test(name)).sort();
    const paths = [join(lib, library), ...sql.map(name => join(extension, name)), join(extension, control)];
    for (const file of paths) {
        const info = await lstat(file);
        if (!info.isFile() || !info.size || await realpath(file) !== file)
            throw new Error("Invalid pgvector file: " + basename(file));
    }
    return paths;
}
// Directory pins hash a sorted SHA-256 manifest ("<hex>  <basename>\n").
// Only these files are installed. The same digest covers either PG layout.
async function manifest(files) {
    const lines = [];
    for (const file of files) {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(file))
            hash.update(chunk);
        lines.push(hash.digest("hex") + "  " + basename(file) + "\n");
    }
    return createHash("sha256").update(lines.sort().join("")).digest("hex");
}
export async function pgVectorDirectorySha256(directory, platform = nativePlatform) {
    const { library } = PGVECTOR_PLATFORMS[platform];
    return manifest(await filesFor(await sourceLayout(await realpath(directory), library), library));
}
async function versionOf(controlFile) {
    const text = await readFile(controlFile, "utf8");
    const version = /^\s*default_version\s*=\s*'([^']+)'/m.exec(text)?.[1];
    if (!version || !meetsPgVectorMinimum(version))
        throw new Error("pgvector requires version >= " + PORTABLE_PGVECTOR_VERSION);
    return version;
}
// Keep older upgrade scripts in place. Only recheck the files covered by the
// pinned archive, so a previous installation cannot cause repeated downloads.
async function cachedVersion(receipt, expected, target, library, directory) {
    const [pin, digest, ...scripts] = (await readFile(receipt, "utf8")).trim().split("\n");
    if (pin !== expected || !digest || !scripts.every(name => script.test(name)))
        return;
    if (directory && digest !== pin)
        return;
    const version = await versionOf(join(target.extension, control));
    if (!scripts.includes("vector--" + version + ".sql"))
        return;
    if (await manifest(await filesFor(target, library, scripts)) === digest)
        return version;
}
async function publish(stage, files) {
    const previous = new Map();
    try {
        for (const [target, source] of files) {
            const info = await lstat(target).catch(error => {
                if (error.code !== "ENOENT")
                    throw error;
            });
            if (info && !info.isFile())
                throw new Error("Invalid pgvector destination: " + basename(target));
            const backup = info ? join(stage, "previous-" + basename(target)) : undefined;
            if (backup)
                await link(target, backup);
            await rename(source, target);
            previous.set(target, backup);
        }
    }
    catch (error) {
        for (const [target, backup] of [...previous].reverse()) {
            if (backup)
                await rename(backup, target);
            else
                await rm(target, { force: true });
        }
        throw error;
    }
}
export async function installPgVectorCompanion(pgRoot, options = {}) {
    try {
        const spec = pgVectorCompanionSpec(options);
        const platform = PGVECTOR_PLATFORMS[options.platform ?? nativePlatform];
        if (!spec || !platform)
            return { installed: false, reason: "companion_not_configured" };
        const expected = spec.expectedSha256?.toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(expected))
            throw new Error("pgvector requires an expected SHA-256 digest");
        const root = await realpath(pgRoot);
        const { library } = platform;
        return await withFileLock(join(root, ".pgvector.lock"), async () => {
            const target = await targetLayout(root);
            const receipt = join(root, ".pgvector.sha256");
            if ("url" in spec || ("directory" in spec && "directorySha256" in platform && expected === platform.directorySha256)) {
                const version = await cachedVersion(receipt, expected, target, library, "directory" in spec).catch(() => undefined);
                if (version)
                    return { installed: true, version };
            }
            const stage = await mkdtemp(join(root, ".pgvector-"));
            try {
                const source = await sourceLayout(await unpack(spec, stage, expected), library);
                const files = new Map();
                for (const path of await filesFor(source, library)) {
                    const name = basename(path);
                    const staged = join(stage, name);
                    await copyFile(path, staged);
                    files.set(join(name === library ? target.lib : target.extension, name), staged);
                }
                const digest = await manifest([...files.values()]);
                if ("directory" in spec)
                    verify(digest, expected);
                const version = await versionOf(join(stage, control));
                if (!files.has(join(target.extension, "vector--" + version + ".sql")))
                    throw new Error("Missing pgvector install script");
                const dirs = new Set([join(root, "lib"), join(root, "share"), target.lib, dirname(target.extension), target.extension]);
                for (const dir of dirs) {
                    if (!existsSync(dir))
                        await mkdir(dir);
                    if (await realpath(dir) !== dir)
                        throw new Error("Invalid pgvector destination directory");
                }
                const stamp = join(stage, "receipt");
                const scripts = [...files.keys()].map(file => basename(file)).filter(name => script.test(name));
                await writeFile(stamp, [expected, digest, ...scripts].join("\n") + "\n", { mode: 0o600 });
                files.set(receipt, stamp);
                await publish(stage, files);
                return { installed: true, version };
            }
            finally {
                await rm(stage, { recursive: true, force: true });
            }
        }, 30_000);
    }
    catch (error) {
        return { installed: false, reason: error instanceof Error ? error.message : String(error) };
    }
}
//# sourceMappingURL=pgvector-bundle.js.map