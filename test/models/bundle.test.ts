// PLAN §2.1. Exercise Pi's lazy loaders in a single deployment file, offline.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("bundled Pi OAuth flows and Bedrock resolve without sibling modules", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-bundle-"));
  try {
    const entry = resolve(import.meta.dirname, "bundle-entry.ts");
    const outdir = join(dir, "isolated");
    execFileSync("bun", ["-e", `
      const build = await Bun.build({ entrypoints: [process.argv[1]], outdir: process.argv[2], target: "node" });
      if (!build.success) throw new AggregateError(build.logs);
    `, entry, outdir]);
    assert.deepEqual(await readdir(outdir), ["bundle-entry.js"]);
    // TMPDIR may itself be below a checkout. Deny ambient package resolution.
    const flags = process.versions.bun ? ["--no-install", "-e", `
      import { isBuiltin } from "node:module";
      Bun.plugin({ name: "isolated", setup(b) {
        b.onResolve({ filter: /^[^./]/ }, ({ path }) => {
          if (!isBuiltin(path)) throw new Error("external module " + path);
        });
      } });
      await import("./bundle-entry.js");
    `] : ["--permission", "--allow-fs-read=" + outdir, "bundle-entry.js"];
    execFileSync(process.execPath, flags, {
      cwd: outdir, env: { ...process.env, NODE_PATH: "", HOME: dir },
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
