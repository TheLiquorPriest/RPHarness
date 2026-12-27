// CONTRACT §1.3. Keep the library unbundled so hosts share Pi's peer instances.
// Only the daemon, isolated workers and browser app ship as standalone bundles.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { relative, resolve } from "node:path";
import { build as esbuild } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "dist");
const dist = (file: string) => resolve(outDir, file);
const nodeBundles = {
  "rph-server.js": "src/daemon/index.ts",
  "workers/rph-worker.js": "src/daemon/workers/prebuilt-worker-entry.ts",
  "workers/codemode-worker.js": "src/tools/codemode/worker.ts",
  "workers/pi-images-worker.js": "src/tools/images/worker.ts",
};
const entries = ["index", "contracts/index", "helpers/index", "protocols/mcp/index", "protocols/acp/index", "client/index", "ui/index", "cli/index"];
const required = [
  ...entries.flatMap(entry => [".js", ".js.map", ".d.ts", ".d.ts.map"].map(ext => entry + ext)),
  ...Object.keys(nodeBundles), "rph-app.js", "workers/quickjs.wasm", "workers/photon_rs_bg.wasm",
  "workers/re2.wasm", "ui/re2.wasm",
];

// tsc rewrites imports, but leaves asset and lazy-loader paths alone. Keep
// these relative to the deployed file. Fail if a referenced literal moves.
function relocate(file: string, paths: Record<string, string>) {
  let source = readFileSync(dist(file), "utf8");
  for (const [from, to] of Object.entries(paths)) {
    const literal = JSON.stringify(from);
    if (!source.includes(literal)) throw new Error(`${file} no longer references ${from}`);
    source = source.replaceAll(literal, JSON.stringify(to));
  }
  writeFileSync(dist(file), source);
}

function verify() {
  for (const file of required) {
    const stat = statSync(dist(file));
    if (!stat.isFile() || !stat.size) throw new Error("Missing build artifact: " + file);
  }
  const parser = new Bun.Transpiler({ loader: "js", target: "node" });
  const files = readdirSync(outDir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  let bytes = 0;
  for (const entry of files) {
    const path = resolve(entry.parentPath, entry.name);
    bytes += statSync(path).size;
    if (!entry.name.endsWith(".js")) continue;
    const file = relative(outDir, path).replaceAll("\\", "/");
    const source = readFileSync(path, "utf8");
    const bundled = file === "rph-server.js" || file.startsWith("workers/");
    const browser = file === "rph-app.js" || /^(contracts|client|ui|helpers)\//.test(file);
    if (bundled && source.includes("esbuild")) throw new Error(file + " bundled esbuild");
    for (const { path: specifier, kind } of parser.scanImports(source.replace(/^#!.*/, ""))) {
      if (/^\.\.?\//.test(specifier) && /\.tsx?(?:[?#]|$)/.test(specifier))
        throw new Error(file + " imports TypeScript: " + specifier);
      if (browser && (isBuiltin(specifier) || /^(node|bun):/.test(specifier)))
        throw new Error(file + " imports a runtime builtin: " + specifier);
      if (bundled && kind === "import-statement" && (!isBuiltin(specifier) || specifier.startsWith("bun:")))
        throw new Error(file + " has an external import: " + specifier);
    }
  }
  console.log(`build OK: dist/ ${files.length} files, ${bytes} bytes`);
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(dist("workers"), { recursive: true });
mkdirSync(dist("ui"), { recursive: true });
const vectorAssets = resolve(root, "assets/pgvector");
if (existsSync(vectorAssets)) cpSync(vectorAssets, dist("pgvector"), { recursive: true });

// Stage the WASM runtimes before compiling their entry points. Resolve
// QuickJS from Pi Codemode itself, including on non-hoisted installs.
const codemode = createRequire(import.meta.resolve("@earendil-works/pi-codemode"));
copyFileSync(codemode.resolve("quickjs-wasi/quickjs.wasm"), dist("workers/quickjs.wasm"));
copyFileSync(new URL(import.meta.resolve("@earendil-works/pi-images/pi-images.wasm")), dist("workers/photon_rs_bg.wasm"));
const re2 = createRequire(import.meta.url).resolve("re2-wasm/build/wasm/re2.wasm");
copyFileSync(re2, dist("workers/re2.wasm"));
copyFileSync(re2, dist("ui/re2.wasm"));

const run = { cwd: root, stdio: "inherit" } as const;
execFileSync("./node_modules/.bin/tsc", ["-p", "tsconfig.build.json"], run);
const cli = dist("cli/index.js");
writeFileSync(cli, readFileSync(cli, "utf8").replace(/^#!.*/, "#!/usr/bin/env node"));
chmodSync(cli, 0o755);
relocate("cli/commands/host.js", { "../../daemon/workers/prebuilt-worker-entry.ts": "../../workers/rph-worker.js" });
relocate("daemon/index.js", {
  "./workers/plugin-supervisor.ts": "./workers/plugin-supervisor.js",
});
relocate("daemon/http/server.js", { "./rph-app.js": "../../rph-app.js", "./ui-bundle.ts": "./ui-bundle.js" });
relocate("daemon/http/ui-bundle.js", { "../../ui/standalone/entry.tsx": "../../ui/standalone/entry.js" });
relocate("daemon/workers/plugin-supervisor.js", { "./session-worker.ts": "./session-worker.js" });

for (const [file, entry] of Object.entries(nodeBundles)) {
  execFileSync("bun", ["build", entry, "--target=node", "--format=esm", "--outfile", dist(file)], run);
}
relocate("rph-server.js", {
  "./workers/plugin-supervisor.ts": "./daemon/workers/plugin-supervisor.js",
  "./ui-bundle.ts": "./daemon/http/ui-bundle.js",
});

await esbuild({
  entryPoints: [resolve(root, "src/ui/standalone/entry.tsx")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  outfile: dist("rph-app.js"),
  minify: true,
});
verify();
