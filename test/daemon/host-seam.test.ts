// PLAN §1, 2.1.1.2. Verifies release provenance, pure helpers, MCP protocol exports,
// Chord V8 IPC host facets (tools + receipt, models, guidance), acceptLink, and openLink parity.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileAsync = promisify(execFile);
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { createHost, defineFacet, memoryLinkPair, type Link, type Principal } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { connectRphDaemon } from "rp-harness/client";
import {
  HostGuidanceContract,
  HostModelsContract,
  HostToolsContract,
  installedIdentity,
  ServerKind,
  SessionContract,
  SessionKind,
  type HostGuidanceRoots,
  type HostToolCall,
} from "rp-harness/contracts";
import {
  AT_HAND_MARK,
  checkSettingValue,
  FileError,
  FIRST_MARK,
  HarnessClosed,
  hostDisk,
  machineEnv,
  marksOff,
  mergedConfig,
  mergedLineSet,
  movesOf,
  ownName,
  parseDefinition,
  placeOf,
  readList,
  renderTemplate,
  runPattern,
  sameFile,
  SETTINGS,
  SHIPPED_GUIDANCE,
  templateOf,
  wordingOf,
} from "rp-harness/helpers";
import {
  isJsonRpcRequest,
  JSON_RPC_ERROR_CODES,
  McpError,
  parseJsonRpcMessage,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "rp-harness/mcp";
import { createRphDaemon } from "../../src/daemon/index.ts";
import { until } from "../core/session.ts";
import { openSessionWorker } from "../../src/daemon/workers/session-runtime.ts";
import { createCoreSessionExtensions } from "../../src/core/index.ts";
import { bindHostModels } from "../../src/daemon/workers/host-bridge.ts";
import { builtinProviders, createRphModels } from "../../src/models/index.ts";

test("release provenance, pure helpers, and MCP exports match host expectations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-helpers-"));
  try {
    const commit = "a".repeat(40);
    await writeFile(join(dir, "VERSION"), "2.1.1.2.00\n");
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "rp-harness", version: "2.1.1" }));
    await writeFile(join(dir, "names.json"), await readFile(resolve("names.json"), "utf8"));
    await writeFile(join(dir, "CHANGELOG.md"), '## 2.1.1.2.00 "Tuckborough" (alpha), 18 Dec 2026\n\n### Added\n- Host seam.\n');
    await writeFile(join(dir, ".bun-tag"), `TheLiquorPriest-RPHarness-${commit.slice(0, 7)}\n`);
    const id = installedIdentity(dir, { version: "2.1.1.2.00", type: "alpha", commit, tag: "v2.1.1.2.00-alpha", tagCommit: commit });
    assert.deepEqual(id, {
      version: "2.1.1.2.00",
      type: "alpha",
      series: "Melian",
      release: "Barad Eithel",
      build: "Tuckborough",
      commit,
      tag: "v2.1.1.2.00-alpha",
    });

    assert.ok(SETTINGS.some(s => s.key === "compaction.reserveTokens"));
    assert.ok(SETTINGS.some(s => s.key === "tools.perCall"));
    assert.equal(checkSettingValue(SETTINGS.find(s => s.key === "calls.retries")!, 4).ok, true);
    assert.equal(checkSettingValue(SETTINGS.find(s => s.key === "calls.retries")!, -1).ok, false);
    assert.deepEqual(mergedConfig({ a: { x: 1, y: 2 } }, { a: { y: 3 } }), { a: { x: 1, y: 3 } });
    assert.ok(SHIPPED_GUIDANCE.length > 0);
    assert.equal(renderTemplate("Hello {{name}}", { name: "Alder" }).text, "Hello Alder");
    assert.equal(templateOf("{{#ok}}yes{{/ok}}")({ ok: true }).text, "yes");
    assert.equal(ownName("author", "brief"), "author/brief");
    assert.equal(wordingOf({ format: "lines" }, { format: "lines" }), "merged");
    assert.deepEqual(
      mergedLineSet({ names: ["a", "b"], lines: new Map([["a", "1"], ["b", "2"]]) }, { names: ["b", "c"], lines: new Map([["b", "2b"], ["c", "3"]]) }).names,
      ["a", "b", "c"],
    );
    assert.deepEqual(readList('["x","y"]'), ["x", "y"]);
    assert.equal(marksOff(`${FIRST_MARK}${AT_HAND_MARK}lore:1`), "lore:1");
    assert.equal(movesOf({ definitions: { old: "modern" } }).definition("old"), "modern");
    assert.equal(parseDefinition({ path: "a.md", text: "---\ndescription: Scout\ntier: fast\n---\nBody" }, "scout").definition?.tier, "fast");
    assert.equal(placeOf("openai", "https://api.example.test/v1/"), '["openai","https://api.example.test/v1"]');
    assert.equal(new HarnessClosed("talk", "").code, "harness_closed");
    assert.equal(new FileError("not_found", "missing").code, "not_found");

    const disk = hostDisk(machineEnv({ cwd: dir }), { flushFolders: false });
    const file = join(dir, "note.txt");
    await disk.replace(file, "lantern light", 0o644);
    const opened = await disk.opened(file);
    assert.ok(opened && opened !== "other");
    const info = await disk.info(file);
    assert.ok(info && sameFile(info, opened.info));
    const pat = runPattern(/lantern/, "lantern light", 1000);
    assert.ok("match" in pat && pat.match?.text === "lantern");

    const parsed = parseJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.equal(isJsonRpcRequest(parsed), true);
    assert.equal(typeof JSON_RPC_ERROR_CODES.methodNotFound, "number");
    assert.equal(new McpError(-32601, "missing").code, -32601);
    assert.ok(SUPPORTED_PROTOCOL_VERSIONS.length > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon serves HostTools/HostModels/HostGuidance over IPC and accepts custom Links (plugins + prebuilt)", { timeout: 20_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-host-ipc-"));
  const calls: HostToolCall[] = [];
  const workerBundlePath = resolve("dist/workers/rph-worker.js");
  try {
    const guidance = {
      shipped: SHIPPED_GUIDANCE, global: join(dir, "global"), workspace: join(dir, "workspace"),
      session: join(dir, "session"), roots: { review: join(dir, "review"), release: join(dir, "release") },
      unreached: ["release:public/hidden.txt"], allowedTopDirs: { release: ["public"] },
    } satisfies HostGuidanceRoots;
    for (const root of [guidance.session, ...Object.values(guidance.roots)]) {
      await mkdir(join(root, "public"), { recursive: true });
      await writeFile(join(root, "public/note.txt"), root === guidance.roots.release ? "published" : "draft");
    }
    await writeFile(join(guidance.roots.release, "internal.txt"), "restricted");
    await writeFile(join(guidance.roots.release, "public/hidden.txt"), "restricted");
    // Each daemon has its own database and workers. Keep the shared read-only
    // guidance in place until both modes have shut down, even on a failure.
    const modes = await Promise.allSettled((["plugins", "prebuilt"] as const).map(async workerMode => {
      const subDir = join(dir, workerMode);
      const daemon = await createRphDaemon({
        dataDir: subDir,
        listen: false,
        workerMode,
        ...(workerMode === "prebuilt" ? { workerBundlePath } : {}),
        faux: [{ calls: [
          { name: "file_read", args: { path: "public/note.txt" } },
          { name: "file_find", args: { glob: "**/*.txt" } },
        ] }, "Acknowledged"],
        hostTools: {
          definitions: async () => [{
            name: "world_patch",
            description: "Apply a test world patch.",
            inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
          }],
          invoke: async call => {
            calls.push(call);
            return {
              text: `Patched: ${String(call.args.note)}`,
              receipt: { changes: [42], summary: `Noted ${String(call.args.note)}` },
              structuredOutput: { ok: true, note: call.args.note },
            };
          },
        },
        hostModels: {
          resolve: async ask => ({ provider: ask.provider, modelId: ask.modelId, apiKey: "host-ephemeral-key", baseUrl: "https://models.invalid/v1" }),
          listProviders: async () => ["openai"],
        },
        hostGuidance: { roots: async () => guidance },
      });
      try {
        const client = await connectRphDaemon({
          reconnect: false,
          openLink: (): Link => {
            const [clientEnd, serverEnd] = memoryLinkPair();
            daemon.acceptLink(serverEnd, { kind: "owner" });
            return clientEnd;
          },
        });
        try {
          const created = await client.createSession({ kind: "assistant", title: `Bridge ${workerMode}`, scope: { chat: "chat-1" } });
          const session = await client.openSession(created.id);
          try {
            const ping = await session.ping({});
            assert.equal(ping.id, created.id);
            const sub = await session.submit({ text: "hello via custom link" });
            assert.ok(sub.id > 0);
            await until(async () => JSON.stringify(session.getSnapshot().view.entries.at(-1)?.model ?? []).includes("Acknowledged"));
            const results = session.getSnapshot().view.entries.filter(e => e.kind === "pi.tool-result");
            assert.equal(results.length, 2);
            for (const result of results) {
              assert.match(JSON.stringify(result.model), /release/);
              assert.doesNotMatch(JSON.stringify(result.model), /draft|internal\.txt|hidden\.txt/);
            }
            assert.match(JSON.stringify(results), /published/);
          } finally {
            await session.close();
          }
          // Verify IPC contracts directly over the server host
          const toolsRef = await daemon.hostInstance.get(HostToolsContract, {}, ctx);
          const modelsRef = await daemon.hostInstance.get(HostModelsContract, {}, ctx);
          const guidanceRef = await daemon.hostInstance.get(HostGuidanceContract, {}, ctx);
          try {
            const defs = await toolsRef.definitions({ sessionId: created.id, scope: { chat: "chat-1" } }, ctx);
            assert.equal(defs[0]?.name, "world_patch");
            const res = await toolsRef.invoke({
              sessionId: created.id,
              conversationId: 1,
              actorId: "lead",
              callId: "c1",
              tool: "world_patch",
              args: { note: workerMode },
            }, ctx);
            assert.deepEqual(res.receipt, { changes: [42], summary: `Noted ${workerMode}` });
            const resolved = await modelsRef.resolve({ sessionId: created.id, provider: "openai", modelId: "gpt-test" }, ctx);
            assert.equal(resolved?.apiKey, "host-ephemeral-key");
            const roots = await guidanceRef.roots({ sessionId: created.id }, ctx);
            assert.deepEqual(roots, guidance);
          } finally {
            toolsRef.release();
            modelsRef.release();
            guidanceRef.release();
          }
        } finally {
          await client.close();
        }
      } finally {
        await daemon.close();
      }
    }));
    for (const mode of modes) if (mode.status === "rejected") throw mode.reason;
    assert.equal(calls.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("host tools execute directly and inside codemode with receipts stored on durable entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-host-tool-exec-"));
  const serverHost = createHost<Principal>({ address: ServerKind({}), principal: { kind: "server" }, onError() {} });
  const workerHost = createHost<Principal>({ address: SessionKind({ id: "s1" }), principal: { kind: "worker", session: "s1" }, onError() {} });
  try {
    const [workerEnd, serverEnd] = memoryLinkPair();
    const serverFacet = defineFacet(server => {
      server.serve(HostToolsContract, () => ({
        definitions: async () => [{
          name: "world_note",
          description: "Record a world note.",
          inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
        }],
        invoke: async call => ({
          text: `Saved ${String(call.args.text)}`,
          receipt: { changes: [7], summary: `Saved ${String(call.args.text)}` },
          structuredOutput: { saved: call.args.text as string },
        }),
      }));
    });
    await serverHost.load([{ name: "test.server", facet: serverFacet }], ctx);
    serverHost.accept(serverEnd, { principal: { kind: "worker", session: "s1" }, trusted: true }, ctx);

    const faux = fauxProvider({ tokensPerSecond: 100000 });
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("world_note", { text: "direct-call" }), { stopReason: "toolUse" }),
      fauxAssistantMessage(fauxToolCall("codemode", { code: 'return await tools.world_note({ text: "codemode-call" });' }), { stopReason: "toolUse" }),
      fauxAssistantMessage("All done."),
    ]);
    const models = createRphModels();
    models.setProvider(faux.provider);

    const start = {
      id: "s1",
      dbPath: join(dir, "session.sqlite"),
      dataDir: dir,
      model: { provider: faux.provider.id, modelId: faux.models[0].id },
      hostTools: [{
        name: "world_note",
        description: "Record a world note.",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      }],
    };
    const runtime = await openSessionWorker(start, ctx, {
      core: { models },
      getHost: () => workerHost,
    });
    try {
      await workerHost.load([{ name: "rph.worker", facet: runtime.facet }], ctx);
      workerHost.connect(workerEnd, { principal: { kind: "server" }, trusted: true }, ctx);
      runtime.resume();

      const ref = await workerHost.get(SessionContract, { id: "s1" }, ctx);
      try {
        await ref.submit({ text: "Run direct and codemode host tools." }, ctx);
        const deadline = Date.now() + 8000;
        let page = await ref.entries({ limit: 50 }, ctx);
        while (Date.now() < deadline) {
          const done = page.items.some(e => e.model?.some(m => m.role === "assistant" && Array.isArray(m.content) && m.content.some(c => c.type === "text" && c.text.includes("All done."))));
          if (done) break;
          await new Promise(r => setTimeout(r, 40));
          page = await ref.entries({ limit: 50 }, ctx);
        }
        const toolResults = page.items.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");
        const direct = toolResults.find(m => m.toolName === "world_note");
        const cm = toolResults.find(m => m.toolName === "codemode");
        assert.deepEqual((direct as { details?: { receipt?: unknown } })?.details?.receipt, { changes: [7], summary: "Saved direct-call" });
        assert.deepEqual((cm as { details?: { receipts?: unknown[] } })?.details?.receipts, [{ changes: [7], summary: "Saved codemode-call" }]);
      } finally {
        ref.release();
      }
    } finally {
      await workerHost.close(ctx);
      await runtime.close(ctx);
    }
  } finally {
    await serverHost.close(ctx);
    await rm(dir, { recursive: true, force: true });
  }
});

test("connectRphDaemon sends WebSocket subprotocols to custom authenticator", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-ws-auth-"));
  try {
    let seenProtocol = "";
    const daemon = await createRphDaemon({
      dataDir: dir,
      host: "127.0.0.1",
      port: 0,
      authenticator: req => {
        const proto = req.headers.get("sec-websocket-protocol") ?? "";
        seenProtocol = proto;
        if (proto.includes("rpe.token.secret-token")) return { kind: "owner" };
        if (req.provenance.kind === "local" && !proto) return { kind: "owner" };
        return undefined;
      },
    });
    try {
      const client = await connectRphDaemon({
        url: daemon.url,
        subprotocols: ["rpe.chord", "rpe.token.secret-token"],
        reconnect: false,
      });
      try {
        const list = await client.listSessions({});
        assert.ok(Array.isArray(list));
        assert.match(seenProtocol, /rpe\.token\.secret-token/);
      } finally {
        await client.close();
      }
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("actor-routed FauxSteps deterministically answer concurrent ensured actors in prebuilt worker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-faux-actor-"));
  const workerBundlePath = resolve("dist/workers/rph-worker.js");
  try {
    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath,
      faux: [
        { actor: "gm", text: "GM ruling: the tide holds." },
        { actor: "author", text: "Author prose: the lantern burns." },
      ],
    });
    try {
      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [clientEnd, serverEnd] = memoryLinkPair();
          daemon.acceptLink(serverEnd, { kind: "owner" });
          return clientEnd;
        },
      });
      try {
        const created = await client.createSession({ kind: "session", title: "Concurrent Actors", scope: { chat: "c1" } });
        const session = await client.openSession(created.id);
        try {
          const author = await session.ensureActor({ id: "author", name: "author", standing: true });
          const gm = await session.ensureActor({ id: "gm", name: "gm", standing: true });
          await Promise.all([
            session.submit({ conversationId: author.conversationId, text: "Draft beat." }),
            session.submit({ conversationId: gm.conversationId, text: "Check tide." }),
          ]);
          const waitText = async (conversationId: number) => {
            for (let i = 0; i < 80; i++) {
              const page = await session.entries({ conversationId, limit: 20 });
              const found = page.items.flatMap(e => e.model ?? []).find(m => m.role === "assistant");
              if (found && Array.isArray(found.content)) {
                const txt = found.content.map(b => "text" in b && typeof b.text === "string" ? b.text : "").join("");
                if (txt) return txt;
              }
              await new Promise(r => setTimeout(r, 25));
            }
            return "";
          };
          const [authorText, gmText] = await Promise.all([
            waitText(author.conversationId),
            waitText(gm.conversationId),
          ]);
          assert.equal(authorText, "Author prose: the lantern burns.");
          assert.equal(gmText, "GM ruling: the tide holds.");
        } finally {
          await session.close();
        }
      } finally {
        await client.close();
      }
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("relative RPH_GUIDANCE_DIR and bundled rph-worker resolve beside the module from an unrelated cwd", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rph-cwd-"));
  const emptyCwd = join(dir, "empty-cwd");
  const appDir = join(dir, "app");
  const workersDir = join(appDir, "workers");
  try {
    await mkdir(emptyCwd, { recursive: true });
    await mkdir(workersDir, { recursive: true });
    await cp(resolve("guidance"), join(appDir, "guidance-harness"), { recursive: true });
    await cp(resolve("dist/workers/rph-worker.js"), join(workersDir, "rph-worker.js"));
    const probe = join(dir, "probe.mjs");
    await writeFile(probe, [
      `import { existsSync } from "node:fs";`,
      `import { SHIPPED_GUIDANCE } from ${JSON.stringify(new URL("../../src/helpers/settings/index.ts", import.meta.url).href)};`,
      `import { resolveShippedGuidanceDir } from ${JSON.stringify(new URL("../../src/guidance/loader/resolver.ts", import.meta.url).href)};`,
      `console.log(JSON.stringify({`,
      `  shipped: SHIPPED_GUIDANCE,`,
      `  resolved: resolveShippedGuidanceDir(),`,
      `  shippedExists: existsSync(SHIPPED_GUIDANCE),`,
      `  resolvedExists: existsSync(resolveShippedGuidanceDir()),`,
      `}));`,
    ].join("\n"));
    const { stdout } = await execFileAsync(process.execPath, [probe], {
      cwd: emptyCwd,
      env: { ...process.env, RPH_GUIDANCE_DIR: "../../../guidance/" },
    });
    const parsed = JSON.parse(stdout.trim()) as { shipped: string; resolved: string; shippedExists: boolean; resolvedExists: boolean };
    assert.equal(parsed.shippedExists, true);
    assert.equal(parsed.resolvedExists, true);
    assert.equal(parsed.shipped.startsWith(emptyCwd), false);
    assert.equal(parsed.resolved.startsWith(emptyCwd), false);

    // Also verify prebuilt worker in app/workers/rph-worker.js finds ../guidance-harness from emptyCwd.
    const daemon = await createRphDaemon({
      dataDir: join(dir, "data"),
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath: join(workersDir, "rph-worker.js"),
      faux: ["CWD independent reply."],
    });
    const prevCwd = process.cwd();
    try {
      process.chdir(emptyCwd);
      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [clientEnd, serverEnd] = memoryLinkPair();
          daemon.acceptLink(serverEnd, { kind: "owner" });
          return clientEnd;
        },
      });
      try {
        const created = await client.createSession({ kind: "chat", title: "CWD test" });
        const session = await client.openSession(created.id);
        try {
          await session.submit({ text: "ping" });
          let text = "";
          for (let i = 0; i < 80 && !text; i++) {
            const page = await session.entries({ limit: 10 });
            const found = page.items.flatMap(e => e.model ?? []).find(m => m.role === "assistant");
            if (found && Array.isArray(found.content)) {
              text = found.content.map(b => "text" in b && typeof b.text === "string" ? b.text : "").join("");
            }
            if (!text) await new Promise(r => setTimeout(r, 25));
          }
          assert.equal(text, "CWD independent reply.");
        } finally {
          await session.close();
        }
      } finally {
        await client.close();
      }
    } finally {
      process.chdir(prevCwd);
      await daemon.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("host model hydration supports connection UUIDs, unlisted models, native openai-compatible routing, and defaultModel", async () => {
  const connId = "7c3b1e298f87e38cb989e1eac1bd3496";
  const compatId = "compat-local-01";
  const models = createRphModels();
  for (const p of builtinProviders()) models.setProvider(p);

  const seen: Array<{ provider: string; api: string; id: string; baseUrl?: string; apiKey?: string; headers?: Record<string, string | null> }> = [];
  for (const id of ["deepseek", "openai-compatible"]) {
    const provider = models.getProvider(id)!;
    models.setProvider({ ...provider, streamSimple(model, _context, options) {
      seen.push({ provider: model.provider, api: model.api, id: model.id, baseUrl: model.baseUrl,
        apiKey: options?.apiKey, headers: options?.headers });
      const faux = fauxProvider({ tokensPerSecond: 100000 });
      faux.setResponses([fauxAssistantMessage(`routed:${model.provider}/${model.id}`)]);
      return faux.provider.streamSimple(faux.models[0]!, _context);
    } });
  }

  const host = createHost<Principal>({ address: ServerKind({}), principal: { kind: "server" }, onError() {} });
  const facet = defineFacet(server => {
    server.serve(HostModelsContract, () => ({
      resolve: async ask => {
        if (ask.provider === connId) {
          return {
            provider: connId,
            targetProvider: "deepseek",
            modelId: ask.modelId,
            connectionName: "Deepseek",
            contextWindow: 1000000,
            maxTokens: 384000,
            apiKey: "ephemeral-ds-key",
            headers: { "X-Custom": "alpha" },
          };
        }
        if (ask.provider === compatId) {
          return {
            provider: compatId,
            targetProvider: "openai-compatible",
            modelId: ask.modelId,
            connectionName: "Local vLLM",
            api: "openai-completions",
            baseUrl: "http://127.0.0.1:9999/v1",
            contextWindow: 131072,
            maxTokens: 8192,
            apiKey: "ephemeral-local-key",
          };
        }
        return null;
      },
      listProviders: async () => ["deepseek", "openai-compatible"],
      listModels: async () => [],
      defaultModel: async () => null,
    }));
  });
  await host.load([{ name: "test.models", facet }], ctx);
  try {
    const bridge = bindHostModels(models, { id: "s1", dbPath: "/dev/null", dataDir: "/dev/null", hasHostModels: true }, () => host);
    bridge.registerAll([
      {
        provider: connId,
        targetProvider: "deepseek",
        modelId: "deepseek-v4-flash",
        connectionName: "Deepseek",
        contextWindow: 1000000,
        maxTokens: 384000,
      },
      {
        provider: compatId,
        targetProvider: "openai-compatible",
        modelId: "qwen-custom-72b",
        connectionName: "Local vLLM",
        api: "openai-completions",
        contextWindow: 131072,
        maxTokens: 8192,
      },
    ]);

    const ds = models.getModel(connId, "deepseek-v4-flash");
    assert.ok(ds);
    assert.equal(ds.provider, connId);
    assert.equal(ds.id, "deepseek-v4-flash");
    assert.equal(ds.contextWindow, 1000000);
    assert.equal(ds.maxTokens, 384000);

    const compat = models.getModel(compatId, "qwen-custom-72b");
    assert.ok(compat);
    assert.equal(compat.provider, compatId);
    assert.equal(compat.baseUrl, "");

    const dsMsg = await models.streamSimple(ds, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }).result();
    assert.equal(dsMsg.stopReason, "stop");
    const compatMsg = await models.streamSimple(compat, { messages: [{ role: "user", content: "hi", timestamp: Date.now() }] }).result();
    assert.equal(compatMsg.stopReason, "stop");

    assert.equal(seen[0]?.provider, "deepseek");
    assert.equal(seen[0]?.id, "deepseek-v4-flash");
    assert.equal(seen[0]?.apiKey, "ephemeral-ds-key");
    assert.equal(seen[0]?.headers?.["X-Custom"], "alpha");
    assert.equal(seen[1]?.provider, "openai-compatible");
    assert.equal(seen[1]?.api, "openai-completions");
    assert.equal(seen[1]?.id, "qwen-custom-72b");
    assert.equal(seen[1]?.baseUrl, "http://127.0.0.1:9999/v1");
    assert.equal(seen[1]?.apiKey, "ephemeral-local-key");

    // Dynamic hydrate for a newly referenced model not in initial listModels.
    assert.equal(models.getModel(connId, "deepseek-v4-custom"), undefined);
    assert.equal(await bridge.hydrate({ provider: connId, modelId: "deepseek-v4-custom" }, ctx), true);
    assert.equal(models.getModel(connId, "deepseek-v4-custom")?.contextWindow, 1000000);
  } finally {
    await host.close(ctx);
  }

  // Verify createRphDaemon defaultModel & ConfigContract.listModels over a real prebuilt worker.
  const dir = await mkdtemp(join(tmpdir(), "rph-default-model-"));
  try {
    const daemon = await createRphDaemon({
      dataDir: dir,
      listen: false,
      workerMode: "prebuilt",
      workerBundlePath: resolve("dist/workers/rph-worker.js"),
      hostModels: {
        resolve: async ask => ({
          provider: ask.provider,
          targetProvider: "deepseek",
          modelId: ask.modelId,
          connectionName: "Deepseek",
          contextWindow: 1000000,
          maxTokens: 384000,
        }),
        listProviders: async () => ["deepseek"],
        listModels: async () => [{
          provider: connId,
          targetProvider: "deepseek",
          modelId: "deepseek-v4-flash",
          connectionName: "Deepseek",
          contextWindow: 1000000,
          maxTokens: 384000,
          efforts: ["minimal", "max"],
          apiKey: "private", headers: { secret: "private" }, baseUrl: "https://private.invalid", env: { key: "private" },
        }],
        defaultModel: async () => ({
          provider: connId,
          modelId: "deepseek-v4-flash",
          thinkingLevel: "medium",
        }),
      },
    });
    try {
      const client = await connectRphDaemon({
        reconnect: false,
        openLink: (): Link => {
          const [clientEnd, serverEnd] = memoryLinkPair();
          daemon.acceptLink(serverEnd, { kind: "owner" });
          return clientEnd;
        },
      });
      try {
        const listed = await client.listModels?.();
        assert.equal(listed?.length, 1);
        assert.equal(listed?.[0]?.provider, connId);
        assert.equal(listed?.[0]?.modelId, "deepseek-v4-flash");
        assert.equal(listed?.[0]?.connectionName, "Deepseek");
        assert.deepEqual(listed?.[0]?.efforts, ["minimal", "max"]);
        assert.doesNotMatch(JSON.stringify(listed), /private/);

        const row = await client.createSession({ kind: "chat", title: "Assistant default" });
        const session = await client.openSession(row.id);
        try {
          const agent = session.getSnapshot().view.docs["pi.agent"] as { model?: { provider: string; modelId: string }; thinkingLevel?: string } | undefined;
          assert.deepEqual(agent?.model, { provider: connId, modelId: "deepseek-v4-flash" });
          assert.equal(agent?.thinkingLevel, "max");
          const sessionModels = await session.listModels?.();
          assert.equal(sessionModels?.[0]?.connectionName, "Deepseek");
          await session.configure({ model: { provider: "connection:" + connId, modelId: "deepseek-v4-flash" }, thinkingLevel: "max" });
          assert.ok(await daemon.catalog.cloneSession(row, { id: "branch", scope: { chat: "two" } }));
          const branch = await client.openSession("branch");
          try {
            const doc = branch.getSnapshot().view.docs["pi.agent"];
            assert.deepEqual(doc?.model, { provider: connId, modelId: "deepseek-v4-flash" });
            assert.equal(doc?.thinkingLevel, "max");
            await branch.configure({ thinkingLevel: "minimal" });
            assert.equal(session.getSnapshot().view.docs["pi.agent"]?.thinkingLevel, "max");
          } finally { await branch.close(); }
        } finally {
          await session.close();
        }
      } finally {
        await client.close();
      }
    } finally {
      await daemon.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
