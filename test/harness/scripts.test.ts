// The harness's one sandbox for scripts in code mode (`src/harness/scripts.ts`, 4.96): found from the installed packages
// or from the two places a host's build gives, and ended with the harness, a script that spins with it. Every script is
// invented.
import { describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Scripts } from "../../src/harness/scripts";

const required = createRequire(import.meta.url);

describe("the sandbox for scripts", () => {
  test("runs a script from the installed packages, and from the places a host's build gives", async () => {
    const module = required.resolve("quickjs-wasi/quickjs.wasm");
    const worker = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-codemode"))), "runtime", "worker.js");
    for (const scripts of [new Scripts(), new Scripts({ module, worker })]) {
      const result = await scripts.sandbox()!.execute(`return 6 * 7;`);
      expect(result.ok ? result.value : result.error).toBe(42);
      await scripts.close();
    }
  });

  test("its close ends a script that spins, at once, and makes no more", async () => {
    const scripts = new Scripts();
    const run = scripts.sandbox()!.start(`while (true) {}`, { startedAt: 0, seed: 1, onCall: () => {} });
    await scripts.close();
    const result = await run.result;
    expect(result.ok ? undefined : result.error.kind).toBe("aborted");
    expect(scripts.sandbox()).toBeUndefined();
  });
});
