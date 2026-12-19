// CONTRACT-SPEC §6.3. Invented ACP seat, real MCP relay and POSIX descendants.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { AcpClient, AcpPiBridge, AcpSeatDriver, OwnerGate, type AcpConfig, type AcpSeatFault,
  type AcpUpdate } from "../../src/protocols/index.ts";
import { fixture } from "./fixture.ts";
import { ctx, eventually } from "../tools/session.ts";

const config: AcpConfig = {
  name: "folio", transport: "acp", command: process.execPath,
  args: [fileURLToPath(new URL("./seat-child.ts", import.meta.url))],
  mcpServers: [{ name: "approved", command: "example", args: [], env: [] }],
};
const grace = 75;
const content = (text: string) => [{ type: "text" as const, text }];

async function withRunDir(prefix: string, run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try { await run(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

async function checkEndpoint(runDir: string, socket: string, expectedRoot?: string) {
  const normal = join(runDir, "acp-mcp-" + "0".repeat(20) + ".sock");
  const limit = process.platform === "darwin" ? 103 : 107;
  if (Buffer.byteLength(normal) <= limit) {
    assert.equal(dirname(socket), runDir);
    assert.match(basename(socket), /^acp-mcp-[a-f0-9]{20}\.sock$/);
    return socket;
  }
  assert.match(socket, /\/rph-acp-[^/]{6}\/s\.sock$/);
  assert.ok(Buffer.byteLength(socket) <= limit);
  if (expectedRoot) assert.equal(dirname(dirname(socket)), expectedRoot);
  assert.equal((await stat(dirname(socket))).mode & 0o777, 0o700);
  assert.equal((await stat(socket)).mode & 0o777, 0o600);
  return dirname(socket);
}

test("session/new and load reject unapproved servers before starting the executable", async () => {
  const gate = new OwnerGate();
  gate.enable(config);
  const client = new AcpClient(config, gate);
  const input = { cwd: process.cwd(), mcpServers: [{ name: "approved", command: "changed" }] };
  await assert.rejects(client.newSession(input), /connection_disabled/);
  await assert.rejects(client.loadSession({ ...input, sessionId: "one" }), /connection_disabled/);
  await assert.rejects(client.newSession({ cwd: "/elsewhere", mcpServers: config.mcpServers! }), /connection_disabled/);
  assert.equal(client.pid, undefined);
  await client.close();
});

async function mounted(runDir: string, load = false, drain?: Promise<void>) {
  const gate = new OwnerGate(), controller = new AbortController();
  const faults: AcpSeatFault[] = [], ready = Promise.withResolvers<AcpUpdate["update"]>();
  gate.enable(config);
  const seat = await AcpSeatDriver.mountSeat({
    gate, config, runDir, seatId: "desk", dispatcher: fixture(), reapGraceMs: grace, signal: controller.signal,
    sessionId: load ? "old" : undefined,
    callbacks: { onUpdate({ update }) { ready.resolve(update); return drain; } },
    onFault(fault) { faults.push(fault); },
  });
  return { gate, controller, seat, faults, ready: ready.promise };
}

function gone(pid: number) {
  assert.ok(Number.isInteger(pid) && Math.abs(pid) > 1);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}

test("a loaded ACP seat commits its reported provenance with the Pi Durable reply",
  { skip: process.platform === "win32" }, () => withRunDir("seat-", async runDir => {
  const gate = new OwnerGate(), registry = createRegistry();
  const harness = await Harness.open(new MemoryStorage(), { registry, models: createModels() }, ctx);
  let seat: AcpSeatDriver | undefined;
  try {
    const conversation = await harness.root(ctx);
    const bridge = new AcpPiBridge({ registry, harness, conversation, agent: config.name, sessionId: "old",
      onApproval: () => assert.fail("unexpected permission") });
    gate.enable(config);
    seat = await AcpSeatDriver.mountSeat({ gate, config, runDir, seatId: "desk", sessionId: "old",
      callbacks: bridge, dispatcher: fixture(), reapGraceMs: grace, onFault: fault => assert.fail(fault.message) });
    const { provenance } = await seat.prompt(content("write"));
    const message = (await conversation.entries({}, 1, undefined, ctx)).items[0].model?.[0];
    assert.ok(message?.role === "assistant");
    assert.equal(message.provider, "acp/folio");
    assert.equal(message.model, "loaded");
    assert.equal(message.providerThinkingLevel, "high");
    assert.equal(message.timestamp, provenance.timestamp);
  } finally {
    try { await seat?.close(); }
    finally { await harness.close(ctx); }
  }
}));

for (const deep of [false, true]) {
  const location = deep ? "/tmp when TMPDIR is 90 bytes" : "a short TMPDIR";
  test("parent EOF reaps the group and removes the fallback socket under " + location,
    { skip: process.platform === "win32", timeout: 4500 }, async () => {
    // Keep the child's TMPDIR independent of other tests, even on hosts with a deep temp root.
    const probe = join(tmpdir(), "acp-XXXXXX", "tmp", "rph-acp-XXXXXX", "s.sock");
    const base = await mkdtemp(join(Buffer.byteLength(probe) <= 103 ? tmpdir() : "/tmp", "acp-"));
    try {
      const dir = join(base, "x".repeat(108));
      const bytes = 90 - Buffer.byteLength(base) - 1;
      const temp = join(base, deep ? "é".repeat(Math.floor(bytes / 2)) + "x".repeat(bytes % 2) : "tmp");
      await mkdir(dir);
      await mkdir(temp);
      if (deep) assert.equal(Buffer.byteLength(temp), 90);
      await checkParentLoss(dir, temp, deep ? "/tmp" : temp);
      assert.deepEqual(await readdir(temp), []);
    } finally { await rm(base, { recursive: true, force: true }); }
  });
}

async function checkParentLoss(dir: string, temp: string, expectedRoot: string) {
  const host = spawn(process.execPath, ["-e", `
    (async () => {
      const { AcpSeatDriver, OwnerGate } = await import("./src/protocols/index.ts");
      const { fixture } = await import("./test/protocols/fixture.ts");
      const gate = new OwnerGate(), config = ${JSON.stringify(config)};
      gate.enable(config);
      let socket;
      const seat = await AcpSeatDriver.mountSeat({
        gate, config, seatId: "lost", runDir: process.argv.at(-1), dispatcher: fixture(),
        reapGraceMs: 75, onFault: () => process.exit(2),
        callbacks: { onUpdate({ update }) {
          if (update.socket) socket = update.socket;
          else if (update.grandchild) process.stdout.write(JSON.stringify([seat.pid, update.grandchild, socket]));
        } },
      });
      await seat.prompt([{ type: "text", text: "inspect" }]);
      await seat.prompt([{ type: "text", text: "wait" }]);
    })();
  `, dir], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, TMPDIR: temp } });
  let pid: number | undefined;
  try {
    const [data] = await Promise.race([
      once(host.stdout, "data"),
      once(host, "close").then(([code]) => assert.fail("ACP host exited before mounting (" + code + ")")),
    ]);
    const [leader, grandchild, socket] = JSON.parse(data.toString());
    pid = leader;
    const endpoint = await checkEndpoint(dir, socket, expectedRoot);
    const exited = once(host, "exit");
    host.kill("SIGKILL");
    await exited;
    await eventually(async () => {
      if ((await readdir(dir)).length) return;
      try { process.kill(-leader, 0); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; }
    });
    gone(leader);
    gone(grandchild);
    await assert.rejects(stat(endpoint), { code: "ENOENT" });
    pid = undefined;
  } finally {
    if (host.exitCode === null && !host.signalCode) host.kill("SIGKILL");
    if (pid && pid > 1) {
      try { process.kill(-pid, "SIGKILL"); } catch { /* Already gone. */ }
    }
  }
}

for (const op of ["inspect", "revoke", "abort", "auth", "quota", "exit", "invalid", "lost"]) {
  test("seat " + op + " cleans its jail, Unix socket and stubborn process group",
    { skip: process.platform === "win32", timeout: 4500 }, () => withRunDir("seat-", async runDir => {
    const drain = Promise.withResolvers<void>();
    let mountedSeat: Awaited<ReturnType<typeof mounted>> | undefined;
    try {
      const { gate, controller, seat, faults, ready } = mountedSeat =
        await mounted(runDir, op === "revoke", op === "auth" ? drain.promise : undefined);
      const pid = seat.pid!;
      const running = seat.prompt(content(op === "revoke" || op === "abort" ? "wait" : op));
      const rejected = op === "inspect" ? undefined : assert.rejects(running);
      const info = await ready;
      const grandchild = Number(info.grandchild);
      const before = performance.now();
      if (op === "inspect") {
        assert.equal(info.launch, info.cwd);
        assert.ok(String(info.cwd).startsWith(join(runDir, "acp-jail-desk-")));
        assert.deepEqual(info.files, []);
        assert.equal(info.mode, 0o700);
        const endpoint = await checkEndpoint(runDir, String(info.socket));
        assert.equal(info.isSocket, true);
        assert.equal(info.socketMode, 0o600);
        assert.equal(info.random, true);
        assert.equal(info.missing, 401);
        assert.equal(info.wrong, 401);
        assert.equal(info.reused, 401);
        assert.deepEqual(info.names, ["rph-seat", "approved"]);
        assert.deepEqual(info.result, { ok: true, principal: "desk" });
        const { provenance } = await running;
        assert.ok(Object.isFrozen(provenance));
        assert.ok(provenance.timestamp > 0);
        assert.deepEqual(provenance, { provider: "acp/folio", model: "ink", effort: "high",
          timestamp: provenance.timestamp });
        await seat.close();
        await assert.rejects(stat(endpoint), { code: "ENOENT" });
        assert.ok(performance.now() - before >= grace - 2);
        assert.deepEqual(faults, []);
      } else {
        if (op === "revoke") {
          assert.equal(seat.sessionId, "old");
          gate.revoke(config.name);
        }
        if (op === "abort") controller.abort();
        await rejected;
        const code = op === "auth" ? "auth_expired" : op === "quota" ? "quota_exceeded" :
          op === "exit" ? "process_exited" : op === "invalid" ? "execution_error" :
          op === "lost" ? "transport_lost" : "cancelled";
        assert.deepEqual(faults.map(f => [f.seatId, f.code, f.retryable]), [["desk", code, true]]);
        assert.ok(faults[0].at > 0 && faults[0].message);
      }
      await seat.dispose();
      gone(pid);
      gone(-pid);
      gone(grandchild);
      assert.deepEqual(await readdir(runDir), []);
    } finally {
      drain.resolve();
      await mountedSeat?.seat.close();
    }
  }));
}
