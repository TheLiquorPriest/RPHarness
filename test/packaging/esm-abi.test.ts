// CONTRACT §1.3. Exercise the artifacts from bun run build. Never rebuild here:
// daemon tests may be starting processes from the same dist tree concurrently.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync,
  symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

const root = resolve(import.meta.dirname, "../..");
const dist = join(root, "dist");
const targets = {
  ".": "index", "./contracts": "contracts/index", "./helpers": "helpers/index", "./mcp": "protocols/mcp/index",
  "./sdk": "client/index", "./client": "client/index", "./ui": "ui/index",
};
const workers = ["rph-worker", "codemode-worker", "pi-images-worker"];
const files = ["dist", "guidance", "patches", "LICENSE", "THIRD-PARTY-NOTICES.md", "README.md",
  "VERSION", "names.json", "CHANGELOG.md"];

test("every source has ESM, portable declarations and both maps, with browser-safe public entries", () => {
  for (const file of readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(file) || file.endsWith(".d.ts")) continue;
    for (const suffix of [".js", ".js.map", ".d.ts", ".d.ts.map"]) {
      const output = file.replace(/\.tsx?$/, suffix);
      assert.ok(statSync(join(dist, output)).size, output);
    }
  }
  const cli = join(dist, "cli/index.js");
  assert.equal(statSync(cli).mode & 0o777, 0o755);
  assert.match(readFileSync(cli, "utf8"), /^#!\/usr\/bin\/env node\r?\n/);
  assert.doesNotMatch(readFileSync(join(dist, "core/session/engine.d.ts"), "utf8"), /node_modules|pi-durable\/dist\//);
  const bundles = ["rph-server.js", ...workers.map(name => "workers/" + name + ".js")];
  for (const file of [...bundles, "rph-app.js", "workers/quickjs.wasm", "workers/photon_rs_bg.wasm", "workers/re2.wasm", "ui/re2.wasm"])
    assert.ok(statSync(join(dist, file)).size, file);
  for (const name of readdirSync(join(dist, "workers")))
    assert.ok(!existsSync(join(dist, name)), "duplicate worker asset: " + name);
  for (const relative of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    if (!relative.endsWith(".js")) continue;
    const file = relative.replaceAll("\\", "/");
    const js = readFileSync(join(dist, file), "utf8");
    assert.doesNotMatch(js, /\b(?:from|import|require|new URL)\s*\(?\s*["']\.\.?\/[^"'\n]+\.tsx?["']/g, file);
    if (bundles.includes(file)) assert.ok(!js.includes("esbuild"), file);
    if (/^(contracts|client|ui|helpers\/re2)\//.test(file) || file === "rph-app.js")
      assert.doesNotMatch(js, /\b(?:from|import|require)\s*\(?\s*["'](?:node|bun):/, file);
    if (/^helpers\//.test(file))
      assert.doesNotMatch(js, /^\s*import\b[^\n]*["'](?:node|bun):/m, file);
  }
});

test("bundled Pi workers execute QuickJS and decode an invented one-pixel PNG with the shipped WASM", async () => {
  const asset = (name: string) => join(dist, "workers", name);
  async function run(name: string, workerData: object) {
    const worker = new Worker(asset(name), { workerData });
    try { return (await once(worker, "message", { signal: AbortSignal.timeout(5000) }))[0]; }
    finally { await worker.terminate(); }
  }
  const answer = await run("codemode-worker.js", {
    code: "return 6 * 7", tools: [], globals: [], pendingNamespaces: [], store: {},
    wasm: await WebAssembly.compile(readFileSync(asset("quickjs.wasm"))),
    interrupt: new SharedArrayBuffer(4), interruptBudget: 1000,
  });
  assert.equal(answer.ok, true);
  assert.equal(answer.value, "42");
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const image = await run("pi-images-worker.js", {
    bytes: Buffer.from(data, "base64"), mimeType: "image/png", wasm: asset("photon_rs_bg.wasm"),
    limits: { maxWidth: 16, maxHeight: 16, maxBytes: 256 },
  });
  assert.equal(image.data, data);
});

test("a source-free tarball shares Pi peers, verifies metadata and boots both daemon entries and the CLI", { timeout: 20_000 }, () => {
  const temp = mkdtempSync(join(tmpdir(), "rph-esm-"));
  try {
    const cwd = join(temp, "consumer");
    const installed = join(cwd, "node_modules/rp-harness");
    mkdirSync(installed, { recursive: true });
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const pkgVersionFull = readFileSync(join(root, "VERSION"), "utf8").trim();
    const exports = {
      ...Object.fromEntries(Object.entries(targets).map(([key, entry]) =>
        [key, { types: "./dist/" + entry + ".d.ts", default: "./dist/" + entry + ".js" }])),
      "./package.json": "./package.json",
    };
    const bin = { rph: "./dist/cli/index.js" };
    assert.deepEqual(pkg.exports, exports);
    assert.deepEqual(pkg.bin, bin);
    assert.deepEqual(pkg.files, files);
    const archive = join(temp, pkg.name + "-" + pkg.version + ".tgz");
    execFileSync("bun", ["pm", "pack", "--destination", temp, "--quiet"], { cwd: root });
    execFileSync("tar", ["-xzf", archive, "-C", installed, "--strip-components=1"]);
    assert.ok(!existsSync(join(installed, "src")));
    // Install only declared runtime packages from the frozen install, offline.
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      const target = join(cwd, "node_modules", dep);
      mkdirSync(dirname(target), { recursive: true });
      symlinkSync(join(root, "node_modules", dep), target, "dir");
    }
    writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
    cpSync(join(import.meta.dirname, "consumer.mjs"), join(cwd, "consumer.mjs"));
    const env = { ...process.env, NODE_OPTIONS: "", NODE_PATH: "", RPH_GUIDANCE_DIR: "" };
    const options = { cwd, env, encoding: "utf8" } as const;
    // Node 22 needs this flag only for import.meta.resolve's second (parent URL) argument.
    execFileSync("node", ["--experimental-import-meta-resolve", "consumer.mjs", pkgVersionFull], options);
    if (process.versions.bun) execFileSync(process.execPath, ["consumer.mjs", pkgVersionFull], options);
    const version = execFileSync("node", ["node_modules/rp-harness/dist/cli/index.js", "--version"], options);
    assert.equal(version.trim(), pkg.version);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
