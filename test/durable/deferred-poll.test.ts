// Patched Pi Durable `GenerationTask` deferred polling lifecycle (`4.111`):
// - `turnGate` parks a woken `poll` after restart until resumed/approved
// - `deferredPolicy` (`maxWaitMs` / `pollIntervalMs`) cancels the remote handle and falls back to immediate `prepare`
// - `handle.expiresAt` triggers cancellation & fallback cleanly even if `cancelDeferred` rejects
// - crash/interrupted mid-poll resumes polling the existing handle rather than re-submitting a new request.
import { expect, test } from "bun:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, type AssistantMessage, type DeferredHandle } from "@earendil-works/pi-ai";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentDoc, createRegistry, defineExtension, defineSignal, GenerationTask, Harness, hook, MemoryStorage, type Conversation, type TaskId, UserEntry } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { obj } from "@earendil-works/pi-schema";
import { openSeatDatabase } from "../../src/durable/sqlite";

const GATE = defineSignal({ name: "test.gate", version: 1, schema: obj({}) });

async function openHarness(options: { now?: () => number; extension?: ReturnType<typeof defineExtension>; fauxOpts?: Parameters<typeof fauxProvider>[0] } = {}) {
  const faux = fauxProvider(options.fauxOpts ?? { provider: "faux", models: [{ id: "faux-1" }], deferred: { pendingFetches: 2, pollAfterMs: 1_000 } });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  if (options.extension !== undefined) registry.install(options.extension);
  let clock = 1_000;
  const reported: unknown[] = [];
  const harness = await Harness.open(
    new MemoryStorage(),
    {
      models,
      registry,
      now: options.now ?? (() => clock),
      onReport: (r) => reported.push(r),
      settings: () => ({
        retry: { enabled: true, maxRetries: 2, initialDelayMs: 0, backoffFactor: 1, maxDelayMs: 0 },
        compaction: { enabled: false },
        restartLimit: 5,
        stream: { deferred: true },
        extensions: options.extension !== undefined ? [defineExtension({ name: options.extension.name })] : [],
      }),
    },
    context,
  );
  harness.resume();
  const root: Conversation = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  return { harness, root, faux, models, reported, advance: (ms: number) => { clock += ms; } };
}

test("deferredPolicy maxWaitMs cancels the deferred handle (ignoring cancel errors) and falls back to an immediate attempt", async () => {
  let time = 1_000;
  const fallbackEvents: { attempt: number; waitedMs: number; reason: string }[] = [];
  let sawImmediate = false;
  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }], deferred: { pendingFetches: 10, pollAfterMs: 500 } });
  faux.setResponses([fauxAssistantMessage("Unused deferred"), fauxAssistantMessage("Immediate fallback answer.")]);
  const origCancel = faux.provider.cancelDeferred!;
  faux.provider.cancelDeferred = async (m, h, opts) => {
    await origCancel(m, h, opts);
    throw new Error("Simulated cancel transport hiccup");
  };
  const origStreamSimple = faux.provider.streamSimple;
  faux.provider.streamSimple = (m, ctx, opts) => {
    if (opts?.deferred === false || opts?.deferred === undefined) sawImmediate = true;
    return origStreamSimple(m, ctx, opts);
  };

  const ext = defineExtension({
    name: "test-fallback",
    hooks: [
      hook(GenerationTask, {
        deferredPolicy: () => ({ maxWaitMs: 800, pollIntervalMs: 300 }),
        onDeferredFallback: (info) => { fallbackEvents.push(info); },
      }),
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(ext);
  const harness = await Harness.open(
    new MemoryStorage(),
    {
      models,
      registry,
      now: () => time,
      settings: () => ({
        retry: { enabled: false },
        compaction: { enabled: false },
        restartLimit: 5,
        stream: { deferred: true },
        extensions: [defineExtension({ name: ext.name })],
      }),
    },
    context,
  );
  harness.resume();
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  await root.submit({ type: "input", content: [{ type: "text", text: "Hello" }] }, context);

  // First sleep (~300ms poll), then advance past maxWaitMs (800ms).
  await new Promise((r) => setTimeout(r, 40));
  time += 350;
  harness.resume();
  await new Promise((r) => setTimeout(r, 40));
  time += 600;
  harness.resume();
  await root.waitForIdle(context);

  expect(faux.state.cancelledDeferred).toHaveLength(1);
  expect(fallbackEvents).toHaveLength(1);
  expect(fallbackEvents[0]!.reason).toBe("wait");
  expect(sawImmediate).toBe(true);
  const view = await root.context(context);
  const last = view.messages.at(-1) as AssistantMessage | undefined;
  expect(last?.stopReason).toBe("stop");
  expect(last?.content[0]).toEqual({ type: "text", text: "Immediate fallback answer." });
  await harness.close(context);
});

test("turnGate parks poll phase with gated: true and clears after wake signal", async () => {
  let time = 1_000;
  let blockPoll = true;
  const turnsSeen: { attempt: number; poll?: true }[] = [];
  let waitTaskId: TaskId | undefined;

  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }], deferred: { pendingFetches: 0, pollAfterMs: 100 } });
  faux.setResponses([fauxAssistantMessage("Gated poll completed.")]);

  const ext = defineExtension({
    name: "test-poll-gate",
    hooks: [
      hook(GenerationTask, {
        beforeTurn: (turn, api) => {
          turnsSeen.push(turn);
          if (turn.poll === true && blockPoll) {
            waitTaskId = api.taskId;
            return { sleep: { signals: [GATE.key("allow")] } };
          }
          return undefined;
        },
      }),
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(ext);
  const harness = await Harness.open(
    new MemoryStorage(),
    {
      models,
      registry,
      now: () => time,
      settings: () => ({
        retry: { enabled: false },
        compaction: { enabled: false },
        restartLimit: 5,
        stream: { deferred: true },
        extensions: [defineExtension({ name: ext.name })],
      }),
    },
    context,
  );
  harness.resume();
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  await root.submit({ type: "input", content: [{ type: "text", text: "Check poll gate" }] }, context);

  // Advance past pollAfterMs so poll wakes and hits beforeTurn gate.
  await new Promise((r) => setTimeout(r, 30));
  time += 200;
  harness.resume();
  await new Promise((r) => setTimeout(r, 30));

  expect(faux.state.deferredFetchCount).toBe(0);
  expect(turnsSeen.some((t) => t.poll === true)).toBe(true);
  const tasks = (await harness.inspect(context)).tasks;
  expect(tasks).toHaveLength(1);
  expect((tasks[0]!.record.state.checkpoint as { phase: string; gated?: true }).phase).toBe("poll");
  expect((tasks[0]!.record.state.checkpoint as { gated?: true }).gated).toBe(true);

  // Release gate; poll executes and finishes.
  blockPoll = false;
  await harness.signal(waitTaskId as never, GATE, "allow", {}, context);
  await root.waitForIdle(context);
  expect(faux.state.deferredFetchCount).toBe(1);
  const last = (await root.context(context)).messages.at(-1) as AssistantMessage | undefined;
  expect(last?.content[0]).toEqual({ type: "text", text: "Gated poll completed." });
  await harness.close(context);
});

test("process crash mid-poll resumes polling the saved handle instead of re-sending the request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rph-durable-poll-"));
  try {
    const dbPath = join(dir, "durable.sqlite");
    let time = 1_000;
    const faux1 = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }], deferred: { pendingFetches: 1, pollAfterMs: 100 } });
    faux1.setResponses([fauxAssistantMessage("Should not matter")]);
    let requestCount = 0;
    const origStream1 = faux1.provider.streamSimple;
    faux1.provider.streamSimple = (m, c, o) => {
      requestCount += 1;
      return origStream1(m, c, o);
    };
    const models1 = createModels();
    models1.setProvider(faux1.provider);
    const h1 = await Harness.open(
      await SqliteStorage.open(openSeatDatabase(dbPath, { synchronous: "normal" })),
      {
        models: models1,
        registry: createRegistry(),
        now: () => time,
        settings: () => ({ retry: { enabled: true, maxRetries: 2, initialDelayMs: 0, backoffFactor: 1, maxDelayMs: 0 }, compaction: { enabled: false }, restartLimit: 5, stream: { deferred: true } }),
      },
      context,
    );
    h1.resume();
    const root1 = await h1.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
    await root1.submit({ type: "input", content: [{ type: "text", text: "Survive restart" }] }, context);
    await new Promise((r) => setTimeout(r, 40));
    expect(requestCount).toBe(1);
    // Close while sleeping in phase: "poll".
    await h1.close(context);

    // Reopen on same storage with a provider expecting fetchDeferred on the persisted handle.
    const { createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
    let restoredHandle: DeferredHandle | undefined;
    const faux2 = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    const models2 = createModels();
    faux2.provider.streamSimple = () => {
      throw new Error("Must NOT re-send streamSimple on restart mid-poll!");
    };
    faux2.provider.fetchDeferred = (model, handle) => {
      restoredHandle = handle;
      const s = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const msg: AssistantMessage = { ...fauxAssistantMessage("Recovered poll result."), model: model.id, api: model.api, provider: model.provider };
        s.push({ type: "done", reason: "stop", message: msg });
        s.end(msg);
      });
      return s;
    };
    models2.setProvider(faux2.provider);
    time += 200;
    const h2 = await Harness.open(
      await SqliteStorage.open(openSeatDatabase(dbPath, { synchronous: "normal" })),
      {
        models: models2,
        registry: createRegistry(),
        now: () => time,
        settings: () => ({ retry: { enabled: true, maxRetries: 2, initialDelayMs: 0, backoffFactor: 1, maxDelayMs: 0 }, compaction: { enabled: false }, restartLimit: 5, stream: { deferred: true } }),
      },
      context,
    );
    h2.resume();
    const root2 = await h2.conversation(root1.id, context);
    expect(root2).toBeDefined();
    if (root2 === undefined) throw new Error("root2 missing");
    await root2.waitForIdle(context);
    expect(restoredHandle).toBeDefined();
    const last = (await root2.context(context)).messages.at(-1) as AssistantMessage | undefined;
    expect(last?.content[0]).toEqual({ type: "text", text: "Recovered poll result." });
    await h2.close(context);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
