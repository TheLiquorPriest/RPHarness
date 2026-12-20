// CONTRACT §1.3. Run inside the fresh consumer. Resolve from the actual ESM
// entry URLs because several Pi peers export only an import condition.
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const installed = new URL("./node_modules/rp-harness/", import.meta.url);
const names = ["rp-harness", "rp-harness/contracts", "rp-harness/helpers", "rp-harness/mcp",
  "rp-harness/sdk", "rp-harness/client", "rp-harness/ui"];
const [rph, contracts, helpers, mcp, sdk, client, ui] = await Promise.all(names.map(async name => {
  const url = import.meta.resolve(name);
  assert.ok(url.startsWith(installed.href + "dist/") && url.endsWith(".js"), url);
  return import(name);
}));
assert.strictEqual(sdk, client);
assert.strictEqual(rph.SessionContract, contracts.SessionContract);
assert.equal(realpathSync(helpers.SHIPPED_GUIDANCE), realpathSync(new URL("guidance/", installed)));
assert.equal(typeof mcp.isJsonRpcRequest, "function");
assert.equal(typeof ui.mountRphChat, "function");
const re2Named = helpers.compileLinearRegex("(?<k>[a-z]+)=(\\d+)", "g");
assert.equal(re2Named.ok, true);
assert.equal(helpers.replaceLinearRegex("a=1 b=2", re2Named.compiled, "$<k>:$2").output, "a:1 b:2");
const re2Evil = helpers.compileLinearRegex("(a+)+$", "");
assert.equal(re2Evil.ok, true);
assert.equal(re2Evil.compiled.test("a".repeat(50_000) + "!"), false);
assert.ok(readFileSync(new URL("dist/workers/re2.wasm", installed)).byteLength > 0);
assert.ok(readFileSync(new URL("dist/ui/re2.wasm", installed)).byteLength > 0);
const pkgVersionFull = process.argv[2];
const identity = contracts.metadata(fileURLToPath(installed), pkgVersionFull, "alpha");
assert.equal(identity.version, pkgVersionFull);
assert.equal(identity.type, "alpha");

const mux = await import("pi-multiplex");
const peers = {
  "@earendil-works/chord": ["createHost"],
  "@earendil-works/pi-durable": ["defineDoc", "defineDocFamily", "AgentDoc", "MemoryStorage", "createRegistry"],
  "@earendil-works/pi-schema": ["compile", "obj", "Validator"],
  "@earendil-works/pi-telemetry": ["NOOP_TELEMETRY_CONTEXT", "InMemoryTelemetryContext"],
};
for (const name of ["pi-multiplex", "rp-harness", "rp-harness/contracts"]) {
  const parent = import.meta.resolve(name);
  assert.equal(import.meta.resolve("./", parent), new URL("./", parent).href);
  const pkg = JSON.parse(readFileSync(new URL(import.meta.resolve(name.split("/")[0] + "/package.json")), "utf8"));
  for (const [peer, symbols] of Object.entries(peers)) {
    assert.equal(pkg.peerDependencies[peer], "1.10.0");
    const consumer = await import(peer);
    const local = await import(import.meta.resolve(peer, parent));
    assert.strictEqual(local, consumer, name + " resolved a second " + peer);
    for (const key of symbols) {
      assert.ok(consumer[key], key);
      assert.strictEqual(local[key], consumer[key], key);
    }
  }
}

// Storage is a type and defineDoc creates a fresh token for each definition.
// Use one real MemoryStorage to read both packages' tokens through Pi Durable.
const { Harness, MemoryStorage, GenerationTask } = await import("@earendil-works/pi-durable");
const { BACKGROUND_CONTEXT: ctx } = await import("@earendil-works/chord/context");
const { compile, Validator } = await import("@earendil-works/pi-schema");
assert.strictEqual(mux.MuxSeatsDocSchema, contracts.MuxSeatsDocSchema);
assert.strictEqual(contracts.MuxSeatsDocSchema, rph.MuxSeatsDocSchema);
const core = rph.createCoreSessionExtensions();
const storage = new MemoryStorage();
try {
  assert.strictEqual(core.registry.snapshot().task(GenerationTask.definition.name), GenerationTask);
  const harness = await Harness.open(storage, core.options, ctx);
  try {
    const root = await harness.root(ctx);
    const session = await core.bind(harness, root, ctx, { id: "studio", storage });
    assert.strictEqual(session.mux.source, storage);
    const actor = await harness.snapshot(rph.ActorState, root.id, ctx);
    const roster = await harness.snapshot(mux.MuxSeatsDocToken, "roster", ctx);
    const validator = compile(contracts.MuxSeatsDocSchema);
    assert.ok(validator instanceof Validator);
    assert.ok(validator.check(roster));
    assert.equal(roster.seats[actor.id].conversationId, root.id);
  } finally {
    await harness.close(ctx);
  }
} finally {
  core.close();
}

// Both entry points must find and ping the packaged worker from their own
// location. Keep this consumer independent of any ambient database URL.
const dataDir = fileURLToPath(new URL("./data", import.meta.url));
const pg = await rph.ensurePostgresConnection({ dataDir, databaseUrl: "" });
try {
  for (const entry of ["dist/daemon/index.js", "dist/rph-server.js"]) {
    const { createRphDaemon } = await import(new URL(entry, installed).href);
    const daemon = await createRphDaemon({ dataDir, pg, faux: true });
    try {
      assert.equal(daemon.status().workerMode, "prebuilt", entry);
      const { id } = await daemon.catalog.createSession({});
      const response = await fetch(daemon.url + "/api/v2/sessions/" + id + "/retry", {
        method: "POST", signal: AbortSignal.timeout(5000),
      });
      assert.deepEqual(await response.json(), { ok: true }, entry);
      assert.ok(daemon.status().workers[id].pid > 1, entry);
    } finally { await daemon.close(); }
  }
} finally { await pg.close(); }
