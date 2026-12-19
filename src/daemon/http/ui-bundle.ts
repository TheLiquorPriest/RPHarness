// PLAN §4. Builds the standalone Preact web bundle on demand in source installs.
// Loaded through a dynamic URL from server.ts so prebuilt daemon bundles carry no esbuild.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

let cached: Promise<Uint8Array> | undefined;

export function buildStandaloneBundle(): Promise<Uint8Array> {
  return cached ??= (async () => {
    const entry = fileURLToPath(new URL("../../ui/standalone/entry.tsx", import.meta.url));
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      jsx: "automatic",
      jsxImportSource: "preact",
      write: false,
      minify: false,
    });
    const output = result.outputFiles?.[0];
    if (!output) throw new Error("standalone_bundle_empty");
    return new Uint8Array(output.contents);
  })().catch(error => {
    cached = undefined;
    throw error;
  });
}
