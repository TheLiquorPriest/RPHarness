// Runs a fixture maker with an earlier pi-ai: every import of `@earendil-works/pi-ai` in this
// checkout is resolved in the pi-ai under the folder given (a folder whose `node_modules` holds the
// earlier pi-ai), so the model layer sends its requests as that pi-ai would. pi-ai's export map sends
// every subpath `./x` to `./dist/x.js`, which the paths below follow; its own imports stay in that copy.
//
//   bun test/model/fixtures/earlier-pi-ai.ts <folder> <fixture maker>
import { tmpdir } from "node:os";
import { join } from "node:path";

const [from, maker] = process.argv.slice(2);
if (from === undefined || maker === undefined) throw new Error("Give the folder that holds the earlier pi-ai, and the fixture maker.");
const project = join(import.meta.dir, "..", "..", "..");
const root = join(from, "node_modules", "@earendil-works", "pi-ai");
const tsconfig = join(tmpdir(), "earlier-pi-ai.tsconfig.json");
await Bun.write(tsconfig, JSON.stringify({ extends: join(project, "tsconfig.json"), compilerOptions: { baseUrl: project, paths: { "@earendil-works/pi-ai": [join(root, "dist", "index.js")], "@earendil-works/pi-ai/*": [join(root, "dist", "*.js")] } } }));
const run = Bun.spawnSync([process.execPath, "test", "--tsconfig-override", tsconfig, maker], { cwd: project, stdout: "inherit", stderr: "inherit" });
process.exit(run.exitCode);
