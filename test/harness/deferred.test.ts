// End-to-end Harness deferred execution (`4.111`):
// - Detached background jobs (and spawned helpers unless overridden by `deferred: off` in config.yml) defer when eligible & enabled
// - Work owed by a standing session (`live.tell` with no open turn) defers cleanly
// - Turns, inline turn helpers, and `talk` threads NEVER defer even when `calls.deferred: true`
// - `connections.<name>.deferred` overrides `calls.deferred` in both directions
// - Deferred wait excludes from job time limits (`limits.seconds`), and timeout past `calls.deferredWaitSeconds` cancels, falls back immediately, counts 1 call, and prices at standard rate.
import { expect, test } from "bun:test";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type DeferredHandle,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import { createProvider } from "@earendil-works/pi-ai/models";
import type { ConnectionInput, JsonObject, JobView, RunScope } from "../../src/contract";
import type { Stage } from "./support";
import { CHAT, request, stage, USER, WatchedSink } from "./support";

const KEY = "sk-test-0123456789abcdef";
const SCOPE = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
const THREAD: RunScope = { user: USER, chat: CHAT, session: "talk-1" };
const OVER: Record<string, boolean> = { done: true, failed: true, stopped: true, limit: true, interrupted: true, cancelled: true };

const CONNECTION: ConnectionInput = { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-large-latest" };
const NOOP_FETCH: typeof globalThis.fetch = Object.assign(async () => new Response("", { status: 404 }), { preconnect: (): void => undefined });

const LEAD = "---\nname: author\ndescription: Fixture lead.\nmodel: default\ntools: [delegate]\ngiven:\n  - prompt:*\n---\nFixture author.\n";
const WORKER = "---\nname: worker\ndescription: Fixture background worker.\nmodel: default\ntools: [delegate]\n---\nFixture worker: summarize or delegate.\n";
const HELPER_INHERIT = "---\nname: sub-inherit\ndescription: Fixture helper inheriting deferred.\nmodel: default\ntools: []\n---\nFixture helper A.\n";
const HELPER_OFF = "---\nname: sub-off\ndescription: Fixture helper opting out.\nmodel: default\ntools: []\n---\nFixture helper B.\n";
const WATCH = "---\nname: watch\ndescription: Fixture standing watch.\nmodel: default\nstanding: true\ntools: []\n---\nFixture watch: record the bell.\n";
const TALKER = "---\nname: keeper\ndescription: Fixture talker.\nmodel: default\ntools: []\n---\nFixture keeper.\n";

interface RouteSpec {
  pending?: number;
  pollAfterMs?: number;
  billed?: boolean;
  onPrompt: (promptText: string, seenDeferred: unknown) => {
    text?: string;
    toolCall?: { id: string; name: string; arguments: JsonObject };
  };
}

function makeScriptedMistral(spec: RouteSpec): {
  provider: Provider;
  calls: { prompt: string; deferred: unknown }[];
  fetches: number[];
  cancels: () => number;
} {
  const calls: { prompt: string; deferred: unknown }[] = [];
  const fetches: number[] = [];
  let cancelCount = 0;
  let seq = 0;
  const handles = new Map<string, { promptText: string; fetchesLeft: number; model: Model<string> }>();

  const answerFor = (model: Model<string>, promptText: string, isDeferred: boolean): AssistantMessage => {
    const step = spec.onPrompt(promptText, isDeferred);
    const content: AssistantMessage["content"] = step.toolCall
      ? [{ type: "toolCall", id: step.toolCall.id, name: step.toolCall.name, arguments: step.toolCall.arguments }]
      : [{ type: "text", text: step.text ?? "Fixture reply." }];
    return {
      role: "assistant",
      content,
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 1_000,
        output: 100,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 1_100,
        cost: {
          input: 0.002,
          output: 0.006,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0.008,
          ...(isDeferred && spec.billed ? { totalFromProvider: true as const } : {}),
        },
      },
      stopReason: step.toolCall ? "toolUse" : "stop",
      timestamp: Date.now(),
    };
  };

  const provider = createProvider({
    id: "mistral",
    name: "Mistral Harness Fixture",
    baseUrl: "https://api.mistral.ai",
    auth: { apiKey: { name: "Key", resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key ?? "" } }) } },
    models: [{ id: "mistral-large-latest", name: "Mistral Large", api: "mistral-conversations", provider: "mistral", baseUrl: "https://api.mistral.ai", reasoning: false, input: ["text"], cost: { input: 2, output: 60, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
    api: {
      stream: () => createAssistantMessageEventStream(),
      streamSimple: (model, context, options) => {
        const promptText = context.messages
          .map((m) => (typeof m.content === "string" ? m.content : m.content.filter((c): c is { type: "text"; text: string } => c.type === "text").map((c) => c.text).join("\n")))
          .join("\n");
        calls.push({ prompt: promptText, deferred: options?.deferred });
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          if (options?.deferred !== undefined && options.deferred !== false) {
            const id = `job-${++seq}`;
            handles.set(id, { promptText, fetchesLeft: spec.pending ?? 0, model });
            const handle: DeferredHandle = {
              id,
              provider: model.provider,
              api: model.api,
              modelId: model.id,
              pollAfterMs: spec.pollAfterMs ?? 150,
            };
            const msg: AssistantMessage = {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "deferred",
              deferred: handle,
              timestamp: Date.now(),
            };
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
            return;
          }
          const msg = answerFor(model, promptText, false);
          if (msg.content[0]?.type === "text") {
            stream.push({ type: "text_start", contentIndex: 0, partial: msg });
            stream.push({ type: "text_delta", contentIndex: 0, delta: msg.content[0].text, partial: msg });
            stream.push({ type: "text_end", contentIndex: 0, content: msg.content[0].text, partial: msg });
          }
          stream.push({ type: "done", reason: msg.stopReason === "toolUse" ? "toolUse" : "stop", message: msg });
          stream.end(msg);
        });
        return stream;
      },
      fetchDeferred: (model, handle) => {
        fetches.push(Date.now());
        const entry = handles.get(handle.id);
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          if (entry === undefined || entry.fetchesLeft > 0) {
            if (entry !== undefined) entry.fetchesLeft -= 1;
            const msg: AssistantMessage = {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "deferred",
              deferred: { ...handle, pollAfterMs: spec.pollAfterMs ?? 150 },
              timestamp: Date.now(),
            };
            stream.push({ type: "done", reason: "stop", message: msg });
            stream.end(msg);
            return;
          }
          const msg = answerFor(entry.model, entry.promptText, true);
          stream.push({ type: "done", reason: msg.stopReason === "toolUse" ? "toolUse" : "stop", message: msg });
          stream.end(msg);
        });
        return stream;
      },
      cancelDeferred: async (_model, handle) => {
        cancelCount += 1;
        handles.delete(handle.id);
      },
    },
  });

  return { provider, calls, fetches, cancels: () => cancelCount };
}

async function connect(s: Stage): Promise<string> {
  const saved = await s.harness.models.save(USER, CONNECTION, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  return saved.id;
}

async function startJob(s: Stage, agent: string, brief: string, limits?: JobView["limits"]): Promise<string> {
  const started = await s.harness.jobs.start(SCOPE, { agent, brief, ...(limits !== undefined ? { limits } : {}) });
  if ("refused" in started) throw new Error(`Job refused: ${JSON.stringify(started)}`);
  return started.id;
}

function isDeferring(s: Stage): boolean {
  const started = s.trace.of("call_deferred").length;
  const ended = s.trace.of("call_ended").filter((r) => r.event.deferred !== undefined).length + s.trace.of("call_deferred_fallback").length;
  return started > ended;
}

async function waitForJob(s: Stage, id: string, advanceMs = 150): Promise<JobView> {
  for (let i = 0; i < 500; i += 1) {
    const view = await s.harness.jobs.get(USER, id);
    if (view !== undefined && OVER[view.state] === true) return view;
    // Advance the fake clock only while a deferred poll has paused the job's clock so heavy CPU load during non-deferred work never trips a tight job timer.
    if (isDeferring(s)) await s.clock.advance(advanceMs);
    await new Promise((res) => setTimeout(res, 10));
  }
  const last = await s.harness.jobs.get(USER, id);
  throw new Error(`Job ${id} did not finish: state=${last?.state}`);
}

test("turns and talk never defer; background jobs and inheriting helpers defer, pause job clock, and respect config.yml off override", async () => {
  const { provider, calls } = makeScriptedMistral({
    pending: 1,
    pollAfterMs: 150,
    billed: false,
    onPrompt: (promptText) => {
      if (promptText.includes("I ask Wren whether the supply boat came.")) {
        if (promptText.includes("Helper B done.")) return { text: "<reply>Turn completed cleanly.</reply>" };
        return { toolCall: { id: "td-1", name: "delegate", arguments: { agent: "sub-off", brief: "Inline turn helper." } } };
      }
      if (promptText.includes("Subtask for Helper A.")) return { text: "Helper A done." };
      if (promptText.includes("Subtask for Helper B.") || promptText.includes("Inline turn helper.")) return { text: "Helper B done." };
      if (promptText.includes("Hello keeper")) return { text: "Talk reply." };
      if (!promptText.includes("Helper A done.")) {
        return { toolCall: { id: "d-1", name: "delegate", arguments: { agent: "sub-inherit", brief: "Subtask for Helper A." } } };
      }
      if (!promptText.includes("Helper B done.")) {
        return { toolCall: { id: "d-2", name: "delegate", arguments: { agent: "sub-off", brief: "Subtask for Helper B." } } };
      }
      return { text: "Job completed." };
    },
  });

  const s = await stage({
    drafted: true,
    durable: true,
    fetch: NOOP_FETCH,
    providers: [provider],
    config: JSON.stringify({
      reply: { form: "tags" },
      calls: { deferred: true, deferredWindow: "24h", deferredWaitSeconds: 10 },
      jobs: { run: { seconds: 0.2 } },
    }),
    files: {
      ".agents/author.md": LEAD,
      ".agents/worker.md": WORKER,
      ".agents/sub-inherit.md": HELPER_INHERIT,
      ".agents/sub-off.md": HELPER_OFF,
      ".agents/sub-off/config.yml": "deferred: \"off\"\n",
      ".agents/keeper.md": TALKER,
    },
    answers: [],
  });
  await connect(s);

  // 1. Foreground turn + inline helper NEVER defer.
  const turn = await s.turn(request("t1"));
  expect(turn.outcome.status).toBe("released");
  expect(calls.every((c) => c.deferred === undefined)).toBe(true);

  // 2. Talk thread NEVER defers.
  const talkSink = new WatchedSink(s.clock);
  await s.harness.talk!(THREAD, "keeper", "Hello keeper", talkSink);
  expect(calls.every((c) => c.deferred === undefined)).toBe(true);
  calls.length = 0;

  // 3. Background job: worker + sub-inherit defer (`{ window: "24h" }`), sub-off does NOT defer (`undefined`).
  // Also job waits > 300ms per call across polls while job limit is 200ms -> clock paused during deferred wait!
  const jobId = await startJob(s, "worker", "Task run step: delegate both helpers.");
  const view = await waitForJob(s, jobId, 160);
  expect(view.state).toBe("done");
  expect(view.report).toBe("Job completed.");

  const deferredCalls = s.trace.of("call_deferred");
  expect(deferredCalls.length).toBeGreaterThanOrEqual(2);
  expect(deferredCalls.every((r) => r.agent?.definition === "worker" || r.agent?.definition === "sub-inherit")).toBe(true);
  expect(calls.filter((c) => c.deferred !== undefined).length).toBeGreaterThanOrEqual(2);
  expect(calls.some((c) => c.prompt.includes("Subtask for Helper B.") && c.deferred === undefined)).toBe(true);

  // Mixed run: sub-off (1 immediate call, $0.008) + worker/sub-inherit (4 unpriced deferred calls, $0, unpriced: 4).
  const runUsage = await s.harness.usage.run(USER, jobId);
  expect(runUsage?.total.calls).toBe(view.usage.calls);
  expect(view.usage.cost).toEqual({ input: 0.002, output: 0.006, cacheRead: 0, cacheWrite: 0, total: 0.008, unpriced: 4 });
  expect(runUsage?.total.cost).toEqual(view.usage.cost);
}, 30_000);

test("standing session work owed (`live.tell`, no open turn) defers when calls.deferred is true", async () => {
  const { provider, calls } = makeScriptedMistral({
    pending: 0,
    pollAfterMs: 100,
    billed: true,
    onPrompt: () => ({ text: "Watch noted the bell." }),
  });

  const s = await stage({
    drafted: true,
    durable: true,
    fetch: NOOP_FETCH,
    providers: [provider],
    config: JSON.stringify({
      calls: { deferred: true, deferredWindow: "1h", deferredWaitSeconds: 10 },
    }),
    files: { ".agents/watch.md": WATCH },
    answers: [],
  });
  await connect(s);

  expect(await s.harness.live.tell(USER, CHAT, "@watch", "The night watch tolls.")).toBe("woken");
  for (let i = 0; i < 500; i += 1) {
    const view = (await s.harness.sessions.standing(USER, CHAT)).find((one) => one.key === "watch");
    if (view?.state === "idle" && view.stretches >= 1) break;
    if (isDeferring(s)) await s.clock.advance(120);
    await new Promise((res) => setTimeout(res, 10));
  }

  expect(calls.some((c) => (c.deferred as { window?: string } | undefined)?.window === "1h")).toBe(true);
  expect(s.trace.of("call_deferred").length).toBe(1);
  expect(s.trace.of("call_ended")[0]?.event.usage.cost?.totalFromProvider).toBe(true);
}, 30_000);

test("connections.<connection>.deferred overrides calls.deferred in both directions", async () => {
  const offRun = makeScriptedMistral({ onPrompt: () => ({ text: "Conn off." }) });
  const s1 = await stage({
    drafted: true,
    durable: true,
    fetch: NOOP_FETCH,
    providers: [offRun.provider],
    config: JSON.stringify({
      calls: { deferred: true },
      connections: { Mistral: { deferred: "off" } },
    }),
    files: { ".agents/worker.md": WORKER },
    answers: [],
  });
  await connect(s1);
  const j1 = await startJob(s1, "worker", "Job with conn off.");
  expect((await waitForJob(s1, j1)).state).toBe("done");
  expect(offRun.calls[0]?.deferred).toBeUndefined();
  expect(s1.trace.of("call_deferred")).toHaveLength(0);

  const onRun = makeScriptedMistral({ pending: 0, pollAfterMs: 100, onPrompt: () => ({ text: "Conn on." }) });
  const s2 = await stage({
    drafted: true,
    durable: true,
    fetch: NOOP_FETCH,
    providers: [onRun.provider],
    config: JSON.stringify({
      calls: { deferred: false },
      connections: { Mistral: { deferred: "on" } },
    }),
    files: { ".agents/worker.md": WORKER },
    answers: [],
  });
  await connect(s2);
  const j2 = await startJob(s2, "worker", "Job with conn on.");
  expect((await waitForJob(s2, j2, 120)).state).toBe("done");
  expect(onRun.calls[0]?.deferred).toBe(true);
  expect(s2.trace.of("call_deferred")).toHaveLength(1);
}, 30_000);

test("background job exceeding calls.deferredWaitSeconds cancels, emits call_deferred_fallback, counts 1 call, and bills standard catalog rate", async () => {
  const { provider, calls, cancels } = makeScriptedMistral({
    pending: 20,
    pollAfterMs: 250,
    onPrompt: () => ({ text: "Immediate fallback completed." }),
  });

  const s = await stage({
    drafted: true,
    durable: true,
    fetch: NOOP_FETCH,
    providers: [provider],
    config: JSON.stringify({
      calls: { deferred: true, deferredWaitSeconds: 1, deferredPollSeconds: 1 },
    }),
    files: { ".agents/worker.md": WORKER },
    answers: [],
  });
  await connect(s);

  const jobId = await startJob(s, "worker", "Fallback job.");
  const view = await waitForJob(s, jobId, 300);

  expect(view.state).toBe("done");
  expect(view.report).toBe("Immediate fallback completed.");
  expect(cancels()).toBe(1);
  expect(calls.map((c) => c.deferred)).toEqual([true, undefined]);
  expect(view.usage.calls).toBe(1);
  // Priced at standard catalog rate on fallback (`0.008`), never unpriced!
  expect(view.usage.cost?.total).toBeCloseTo(0.008, 8);
  expect(view.usage.cost?.unpriced).toBeUndefined();
  expect(s.trace.of("call_deferred")).toHaveLength(1);
  expect(s.trace.of("call_deferred_fallback")).toHaveLength(1);
  expect(s.trace.of("call_ended")[0]?.event.deferred).toMatchObject({ fallback: true });
}, 30_000);
