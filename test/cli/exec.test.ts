// PLAN §§4,6. Invented sessions, real Chord workers and Pi's offline provider.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { promisify } from "node:util";
import { createHost, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { openSessionClient, SessionKind, type RphExecEvent } from "rp-harness/client";
import { runCli } from "../../src/cli/index.ts";
import { followTurn } from "../../src/cli/commands/exec.ts";
import { openSessionWorker } from "../../src/daemon/workers/session-runtime.ts";
import { createRphModels } from "../../src/models/index.ts";

const bin = "src/cli/index.ts";
async function scratch(run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "w6-cli-"));
  try { await run(dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

async function cli(...args: string[]) {
  let out = "", err = "";
  const stdout = new PassThrough(), stderr = new PassThrough();
  stdout.on("data", s => out += s);
  stderr.on("data", s => err += s);
  const code = await runCli(args, { stdout, stderr });
  return { code, out, err };
}

function replay(out: string) {
  assert(out.endsWith("\n"));
  const events: RphExecEvent[] = out.slice(0, -1).split("\n").map(line => JSON.parse(line));
  assert.equal(events[0].type, "session_started");
  assert(events[0].sessionId);
  assert.equal(events.filter(e => e.type === "delta").map(e => e.text).join(""), "Lanterns lit");
  assert(events.some(e => e.type === "task_graph"));
  assert(events.some(e => e.type === "usage"));
  assert.deepEqual(events.at(-1), { type: "done", text: "Lanterns lit" });
  return events[0].sessionId;
}

test("exec emits strict NDJSON with or without a prompt, run prints text", () => scratch(async dir => {
  const args = ["exec", "--json", "--data-dir", dir, "--faux", "Lanterns lit"];
  const result = await cli(...args);
  assert.equal(result.code, 0, result.out);
  const id = replay(result.out);
  const child = await promisify(execFile)(process.execPath, [bin, ...args, "--prompt", "Dusk"], { timeout: 10000 });
  replay(child.stdout);
  const run = await cli("run", "Next", "--session", id, "--data-dir", dir, "--faux", "Bright");
  assert.deepEqual(run, { code: 0, out: "Bright\n", err: "" });
}));

test("help, version, unknown commands and typed failure", async () => {
  assert.match((await cli("--help")).out, /exec --json/);
  assert.equal((await cli("--version")).out, "2.1.1\n");
  const invalid = await cli("unknown");
  assert.equal(invalid.code, 1);
  assert.equal(JSON.parse(invalid.err).code, "unknown_command");
  const failed = await cli("exec", "--json", "--url", "bad", "Test");
  assert.equal(failed.code, 3);
  assert.equal(JSON.parse(failed.out).type, "error");
});

test("real Pi tool parks at approval then question, with no second submission", () => scratch(async dataDir => {
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  faux.setResponses([fauxAssistantMessage(fauxToolCall("tool_search", { query: "ask_user" }),
    { stopReason: "toolUse" }), fauxAssistantMessage(fauxToolCall("ask_user", { question: "Which path?" }),
    { stopReason: "toolUse" }), fauxAssistantMessage("East")]);
  const models = createRphModels();
  models.setProvider(faux.provider);
  const id = "crossroads";
  const worker = await openSessionWorker({ id, dataDir, dbPath: join(dataDir, "session.sqlite"),
    model: { provider: faux.provider.id, modelId: faux.models[0].id } }, ctx,
    { core: { models }, tools: { requiresApproval: () => true } });
  const host = createHost<Principal>({ address: SessionKind({ id }), onError: console.error, principal: { kind: "worker", session: id } });
  try {
    await host.load([{ name: "rph.worker", facet: worker.facet }], ctx);
    const client = await openSessionClient(host, id);
    const events: RphExecEvent[] = [];
    const emit = (event: RphExecEvent) => events.push(event);
    try {
      assert.equal(await followTurn(client, "Go", emit, AbortSignal.timeout(3000)), 2);
      assert.equal(events.at(-1)?.type, "approval_required");
      const tool = events.find(event => event.type === "tool_start");
      assert(tool && tool.tool === "tool_search");
      assert.deepEqual(tool.args, { query: "ask_user" });
      assert.equal(await followTurn(client, "", emit, AbortSignal.timeout(3000), async () => true), 2);
      assert(events.some(event => event.type === "tool_end" && event.taskId === tool.taskId));
      assert.equal(events.at(-1)?.type, "error");
      assert.match(JSON.stringify(events.at(-1)), /question_required.*Which path/);
      assert.equal(client.getSnapshot().view.entries.filter(entry => entry.kind === "pi.user").length, 1);
    } finally { await client.close(); }
  } finally { await host.close(ctx); await worker.close(ctx); }
}));

test("migrate indexes a real Pi SQLite seat at the legacy filename", () => scratch(async dir => {
  const db = await openNodeSqliteStorage(join(dir, "rph.sqlite"));
  await db.close(ctx);
  const result = await cli("migrate", dir, "--json");
  assert.equal(result.code, 0, result.out);
  assert.deepEqual(JSON.parse(result.out), { discovered: 1, indexed: 1, imported: 1, skipped: 0, errors: [] });
}));

test("serve publishes a usable daemon, accepts remote exec and closes on SIGTERM", () => scratch(async dir => {
  const child = spawn(process.execPath, [bin, "serve", "--port", "0", "--print-json", "--data-dir", dir,
    "--worker-mode", "prebuilt", "--faux", "Lanterns lit"], { stdio: ["ignore", "pipe", "inherit"] });
  const exit = once(child, "exit");
  const guard = setTimeout(() => child.kill("SIGKILL"), 10000);
  try {
    const lines = createInterface({ input: child.stdout });
    const { url, pid } = JSON.parse((await once(lines, "line"))[0]);
    assert.equal(pid, child.pid);
    assert.equal((await fetch(url + "/api/v2/health")).status, 200);
    const result = await cli("exec", "--json", "--url", url, "Signal", "--timeout-ms", "4000");
    assert.equal(result.code, 0, result.out);
    replay(result.out);
    child.kill("SIGTERM");
    assert.deepEqual(await exit, [0, null]);
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
    clearTimeout(guard);
  }
}));

for (const command of ["mcp-serve", "acp-serve"]) {
  test(command + " uses clean stdio and exits after EOF", () => scratch(async dir => {
    const acp = command === "acp-serve";
    const child = spawn(process.execPath, [bin, command, "--data-dir", dir, ...acp ? ["--faux", "Harbor"] : []],
      { stdio: ["pipe", "pipe", "inherit"] });
    const exit = once(child, "exit");
    const guard = setTimeout(() => child.kill("SIGKILL"), 10000);
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const read = async () => JSON.parse((await lines.next()).value!);
    function send(method: string, params: unknown, id?: number) {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n");
    }
    try {
      send("initialize", acp ? { protocolVersion: 1 } :
        { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } }, 1);
      assert.equal((await read()).id, 1);
      if (acp) {
        send("session/new", { cwd: dir, mcpServers: [] }, 2);
        const { sessionId } = (await read()).result;
        send("session/prompt", { sessionId, prompt: [{ type: "text", text: "Where?" }] }, 3);
        assert.equal((await read()).params.update.content.text, "Harbor");
        assert.equal((await read()).result.stopReason, "end_turn");
      } else {
        send("notifications/initialized", {});
        send("tools/call", { name: "rph_bootstrap" }, 2);
        assert.deepEqual((await read()).result.structuredContent.sessions, []);
      }
      child.stdin.end();
      assert.deepEqual(await exit, [0, null]);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill();
      await exit;
      clearTimeout(guard);
    }
  }));
}
