// PLAN §§2.1,4. Build standalone prebuilt deployment entries into dist/:
// rph-server.js (daemon), rph-worker.js (session worker), and rph-app.js (browser SPA).
// Verifies zero esbuild in server/worker bundles and zero Node builtins in the browser app.
import { mkdir, readFile, stat } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { build as esbuild } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "dist");

async function checkNodeBundle(path: string, label: string) {
  const source = await readFile(path, "utf8");
  if (source.includes("esbuild/lib/main")) {
    throw new Error(`${label} unexpectedly bundled esbuild`);
  }
  for (const match of source.matchAll(/^import .*?from "(.+?)";$/gm)) {
    if (!isBuiltin(match[1])) {
      throw new Error(`${label} has external non-builtin import: ${match[1]}`);
    }
  }
  return (await stat(path)).size;
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const serverOut = resolve(outDir, "rph-server.js");
  const workerOut = resolve(outDir, "rph-worker.js");
  const appOut = resolve(outDir, "rph-app.js");

  execFileSync("bun", [
    "build",
    resolve(root, "src/daemon/index.ts"),
    "--target=node",
    "--format=esm",
    "--outfile",
    serverOut,
  ], { stdio: "inherit" });

  execFileSync("bun", [
    "build",
    resolve(root, "src/daemon/workers/prebuilt-worker-entry.ts"),
    "--target=node",
    "--format=esm",
    "--outfile",
    workerOut,
  ], { stdio: "inherit" });

  await esbuild({
    entryPoints: [resolve(root, "src/ui/standalone/entry.tsx")],
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "preact",
    outfile: appOut,
    minify: true,
  });

  const serverBytes = await checkNodeBundle(serverOut, "dist/rph-server.js");
  const workerBytes = await checkNodeBundle(workerOut, "dist/rph-worker.js");
  const appSource = await readFile(appOut, "utf8");
  for (const match of appSource.matchAll(/from\s*["'](node:[^"']+)["']/g)) {
    throw new Error(`dist/rph-app.js contains Node builtin import: ${match[1]}`);
  }
  const appBytes = (await stat(appOut)).size;

  console.log(
    `build OK: dist/rph-server.js (${(serverBytes / 1024).toFixed(1)} KB), ` +
    `dist/rph-worker.js (${(workerBytes / 1024).toFixed(1)} KB), ` +
    `dist/rph-app.js (${(appBytes / 1024).toFixed(1)} KB)`,
  );
}

await main();
