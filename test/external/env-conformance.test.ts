// Pi Durable's own conformance cases for an environment (`registerEnvConformance`), held on the
// environment the harness runs a user's commands, hooks and rules' commands through, and copies an
// earlier build's database with: Pi's `NodeExecutionEnv` (`src/harness/index.ts`, the folder host's
// tools, `src/durable/schema.ts`). Pi runs these cases on that class under Node and with no patch;
// the harness runs it under Bun, inside RPE's one bundled file, and with the patch that gives `exec`
// a command's input, which this suite does not reach and the tests of outside commands hold. Each
// case gets a fresh empty folder of its own under the test's temporary folder, removed after.
//
// `listFiles` is off: the method is optional to an environment and `NodeExecutionEnv` has none. An
// environment of the harness's own over a host's files, which task 4.103 builds, runs the suite with
// it on.
import { describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { registerEnvConformance } from "@earendil-works/pi-durable/testing";

registerEnvConformance({ describe, expect, it }, "Pi Durable's environment of this machine, as the harness makes it, under Bun", async (use) => {
  const dir = await mkdtemp(join(tmpdir(), "rph-env-conformance-"));
  try {
    await use(new NodeExecutionEnv({ cwd: dir }));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
