// PLAN §2.1. A test-only child of the real Chord worker exposes process group
// cleanup to the test without adding a command or test RPC to the daemon.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.argv[2] !== "--discover") {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], { stdio: "ignore" });
  writeFileSync(join(tmpdir(), "w2-child-" + process.pid), String(child.pid));
}
if (process.argv[2] === "--prebuilt" || process.argv[2] === "--discover")
  await import("../../src/daemon/workers/prebuilt-worker-entry.ts");
else await import("../../src/daemon/workers/session-worker.ts");
