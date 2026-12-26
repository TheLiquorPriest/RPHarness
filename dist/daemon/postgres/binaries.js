// PLAN 2.1.1.10 (W1). Resolves PostgreSQL 16+ binaries without DBA setup:
// RPE_PG_BIN / RPH_PG_BIN -> system PG 16+ -> SHA-256-verified portable PG cache.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { meetsPgVectorMinimum } from "./pgvector.js";
import { withFileLock } from "./cache-lock.js";
import { installPgVectorCompanion, pgVectorCompanionSpec } from "./pgvector-bundle.js";
const execFileAsync = promisify(execFile);
export const PORTABLE_PG_VERSION = "17.12.0";
const PORTABLE_SPECS = {
    "darwin-arm64": {
        target: "aarch64-apple-darwin",
        url: `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PORTABLE_PG_VERSION}/postgresql-${PORTABLE_PG_VERSION}-aarch64-apple-darwin.tar.gz`,
        sha256: "2f752033b208f9a6a12ef64a9ee23bf19149cff160841980db1e221bf7d24809",
    },
    "darwin-x64": {
        target: "x86_64-apple-darwin",
        url: `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PORTABLE_PG_VERSION}/postgresql-${PORTABLE_PG_VERSION}-x86_64-apple-darwin.tar.gz`,
        sha256: "34ba0eca0f15776b4ab9a07b2decc6fb0b1910a57870ad7d7dacb7399b43c9bd",
    },
    "linux-x64": {
        target: "x86_64-unknown-linux-gnu",
        url: `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PORTABLE_PG_VERSION}/postgresql-${PORTABLE_PG_VERSION}-x86_64-unknown-linux-gnu.tar.gz`,
        sha256: "af316b6e42266ec0a153bdc9194e0b1b5f12c9ce4f0b13d9a96dfca77d9aaecc",
    },
    "linux-arm64": {
        target: "aarch64-unknown-linux-gnu",
        url: `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PORTABLE_PG_VERSION}/postgresql-${PORTABLE_PG_VERSION}-aarch64-unknown-linux-gnu.tar.gz`,
        sha256: "9b3ca376cbdecb297711f9b09bfe834ae0f7c231042de58b7cb4bb2c0a526301",
    },
    "win32-x64": {
        target: "x86_64-pc-windows-msvc",
        url: `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PORTABLE_PG_VERSION}/postgresql-${PORTABLE_PG_VERSION}-x86_64-pc-windows-msvc.tar.gz`,
        sha256: "11c843939c303aceb70ad79d4c3c27da4b7dec2ffb2d5022ec8edd501517b21b",
    },
    "win32-arm64": {
        target: "aarch64-pc-windows-msvc",
        url: `https://github.com/theseus-rs/postgresql-binaries/releases/download/${PORTABLE_PG_VERSION}/postgresql-${PORTABLE_PG_VERSION}-aarch64-pc-windows-msvc.tar.gz`,
        sha256: "65de60f8b27d64266483f1f34d49ea69d207984f7485210f110a3f75abdbfda1",
    },
};
const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);
async function probeBinDir(binDir, source) {
    const dir = resolve(binDir);
    const initdb = join(dir, exe("initdb"));
    const postgres = join(dir, exe("postgres"));
    const pgCtl = join(dir, exe("pg_ctl"));
    if (!existsSync(initdb) || !existsSync(postgres))
        return undefined;
    try {
        const { stdout } = await execFileAsync(postgres, ["--version"], { timeout: 10_000 });
        const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(stdout.trim());
        if (!match)
            return undefined;
        const major = Number(match[1]);
        if (!Number.isInteger(major) || major < 16)
            return undefined;
        return { binDir: dir, initdb, postgres, pgCtl, version: match[0], major, source };
    }
    catch {
        return undefined;
    }
}
function systemCandidates() {
    const dirs = new Set();
    for (const entry of (process.env.PATH ?? "").split(delimiter)) {
        if (entry.trim())
            dirs.add(entry.trim());
    }
    const extra = [
        "/opt/homebrew/opt/postgresql@18/bin",
        "/opt/homebrew/opt/postgresql@17/bin",
        "/opt/homebrew/opt/postgresql@16/bin",
        "/opt/homebrew/bin",
        "/usr/local/opt/postgresql@18/bin",
        "/usr/local/opt/postgresql@17/bin",
        "/usr/local/opt/postgresql@16/bin",
        "/usr/lib/postgresql/18/bin",
        "/usr/lib/postgresql/17/bin",
        "/usr/lib/postgresql/16/bin",
        "/Applications/Postgres.app/Contents/Versions/latest/bin",
    ];
    for (const dir of extra)
        dirs.add(dir);
    return [...dirs];
}
async function hasVector(binaries) {
    try {
        const { stdout } = await execFileAsync(join(binaries.binDir, exe("pg_config")), ["--sharedir"], { timeout: 3_000 });
        const control = await readFile(join(stdout.trim(), "extension", "vector.control"), "utf8");
        const version = /^\s*default_version\s*=\s*'([^']+)'/m.exec(control)?.[1];
        return Boolean(version && meetsPgVectorMinimum(version));
    }
    catch {
        return false; // Server-only installations may omit pg_config.
    }
}
export function defaultPgCacheDir() {
    return resolve(process.env.RPE_PG_CACHE_DIR ||
        process.env.RPH_PG_CACHE_DIR ||
        join(homedir(), ".local", "share", "rpe", "pg-bin"));
}
async function findExtractedBinDir(root) {
    if (existsSync(join(root, "bin", exe("postgres"))))
        return join(root, "bin");
    for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory())
            continue;
        const candidate = join(root, entry.name, "bin");
        if (existsSync(join(candidate, exe("postgres"))))
            return candidate;
    }
    return undefined;
}
export async function resolvePortablePostgres(cacheDir, onProgress) {
    const platformKey = `${process.platform}-${process.arch}`;
    const spec = PORTABLE_SPECS[platformKey];
    if (!spec) {
        throw new Error(`No portable PostgreSQL binary configured for ${platformKey}; set RPE_PG_BIN or DATABASE_URL`);
    }
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const installDir = join(cacheDir, `${PORTABLE_PG_VERSION}-${spec.target}`);
    const existing = await probeBinDir(join(installDir, "bin"), "portable");
    if (existing)
        return existing;
    const lockPath = join(cacheDir, `.lock-${PORTABLE_PG_VERSION}-${spec.target}`);
    return withFileLock(lockPath, async () => {
        const raced = await probeBinDir(join(installDir, "bin"), "portable");
        if (raced)
            return raced;
        const nonce = `${process.pid}-${randomBytes(4).toString("hex")}`;
        const archivePath = join(cacheDir, `.download-${nonce}.tar.gz`);
        const stageDir = join(cacheDir, `.extract-${nonce}`);
        try {
            onProgress?.({ phase: "downloading", message: `Downloading local PostgreSQL ${PORTABLE_PG_VERSION}…`, percent: 0 });
            const response = await fetch(spec.url, { redirect: "follow" });
            if (!response.ok || !response.body) {
                throw new Error(`Failed to download portable PostgreSQL (${response.status} ${response.statusText})`);
            }
            const total = Number(response.headers.get("content-length") ?? 0);
            const hash = createHash("sha256");
            let received = 0;
            let lastPercent = -1;
            const out = createWriteStream(archivePath, { mode: 0o600 });
            const reader = response.body.getReader();
            const source = new Readable({
                async read() {
                    try {
                        const { done, value } = await reader.read();
                        if (done) {
                            this.push(null);
                            return;
                        }
                        hash.update(value);
                        received += value.byteLength;
                        if (total > 0) {
                            const pct = Math.min(99, Math.floor((received / total) * 100));
                            if (pct !== lastPercent) {
                                lastPercent = pct;
                                onProgress?.({
                                    phase: "downloading",
                                    message: `Downloading local PostgreSQL ${PORTABLE_PG_VERSION}…`,
                                    percent: pct,
                                });
                            }
                        }
                        this.push(value);
                    }
                    catch (err) {
                        this.destroy(err instanceof Error ? err : new Error(String(err)));
                    }
                },
            });
            await pipeline(source, out);
            onProgress?.({ phase: "verifying", message: "Verifying PostgreSQL archive integrity…" });
            const digest = hash.digest("hex");
            if (digest !== spec.sha256) {
                throw new Error(`PostgreSQL binary SHA-256 mismatch: expected ${spec.sha256}, got ${digest}`);
            }
            onProgress?.({ phase: "extracting", message: "Preparing local PostgreSQL binaries…" });
            await mkdir(stageDir, { recursive: true, mode: 0o700 });
            await execFileAsync("tar", ["-xzf", archivePath, "-C", stageDir], { timeout: 120_000 });
            const extractedBin = await findExtractedBinDir(stageDir);
            if (!extractedBin)
                throw new Error("Downloaded PostgreSQL archive is missing bin/postgres");
            const extractedRoot = resolve(extractedBin, "..");
            if (process.platform !== "win32") {
                for (const name of ["initdb", "postgres", "pg_ctl"]) {
                    const p = join(extractedBin, name);
                    if (existsSync(p))
                        await chmod(p, 0o755).catch(() => { });
                }
            }
            await rm(installDir, { recursive: true, force: true });
            await rename(extractedRoot, installDir);
            const verified = await probeBinDir(join(installDir, "bin"), "portable");
            if (!verified)
                throw new Error(`Extracted PostgreSQL binaries at ${installDir} failed version check`);
            return verified;
        }
        finally {
            await rm(archivePath, { force: true }).catch(() => { });
            await rm(stageDir, { recursive: true, force: true }).catch(() => { });
        }
    });
}
let cachedResolution;
let cachedKey = "";
export async function resolvePostgresBinaries(options = {}) {
    const explicit = options.pgBinDir || process.env.RPE_PG_BIN || process.env.RPH_PG_BIN;
    const cacheDir = options.cacheDir ? resolve(options.cacheDir) : defaultPgCacheDir();
    const companionSpec = pgVectorCompanionSpec(options);
    const key = JSON.stringify([explicit, cacheDir, companionSpec, options.clusterMajor]);
    if (cachedResolution && cachedKey === key)
        return cachedResolution;
    const task = (async () => {
        options.onProgress?.({ phase: "resolving", message: "Locating PostgreSQL 16+…" });
        if (explicit) {
            const found = await probeBinDir(explicit, "env");
            if (!found)
                throw new Error(`PostgreSQL 16+ binaries not found at configured path: ${explicit}`);
            return found;
        }
        let system;
        for (const dir of systemCandidates()) {
            const found = await probeBinDir(dir, "system");
            if (!found || (options.clusterMajor && found.major !== options.clusterMajor))
                continue;
            if (await hasVector(found))
                return found;
            system ??= found;
        }
        // Never launch a different major against an existing data directory.
        if (options.clusterMajor && options.clusterMajor !== 17) {
            if (system)
                return system;
            throw new Error(`PostgreSQL ${options.clusterMajor} required for existing cluster`);
        }
        if (!companionSpec && system)
            return system;
        const binaries = await resolvePortablePostgres(cacheDir, options.onProgress);
        if (companionSpec) {
            const result = await installPgVectorCompanion(resolve(binaries.binDir, ".."), { companionSpec });
            if (!result.installed) {
                throw new Error(`Portable pgvector installation failed: ${result.reason}`);
            }
        }
        return binaries;
    })();
    cachedKey = key;
    cachedResolution = task;
    try {
        return await task;
    }
    catch (error) {
        if (cachedResolution === task)
            cachedResolution = undefined;
        throw error;
    }
}
//# sourceMappingURL=binaries.js.map