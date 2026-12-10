// Deferred execution on AgentRunner + Seat (`4.111`):
// - Eligible runs (`deferred: true` + `calls.deferred: true`) defer & poll without counting intermediate polls
// - Pricing: `totalFromProvider: true` bills as reported (`billed: true`), otherwise zero cost & `unpriced: 1` (never standard full price)
// - Fallback past `calls.deferredWaitSeconds` cancels deferred handle, emits `call_deferred_fallback`, sends immediate (0 wire diff), counts 1 logical call, and prices normally
// - Time limits (`limits.seconds`, `limits.callSeconds`) exclude deferred wait time
// - Restart mid-poll via SQLite Seat parks poll at `beforeTurn` gate until resumed, then finishes & counts once
// - Ineligible runs (`deferred` unset) never send `deferred` on the wire even when `calls.deferred: true`.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, type AssistantMessage, type DeferredHandle } from "@earendil-works/pi-ai";
import { createProvider } from "@earendil-works/pi-ai/models";
import { UsageDoc } from "@earendil-works/pi-durable";
import type { AgentRef } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { DEFAULT_SETTINGS, callTerms, type Settings } from "../../src/harness/settings";
import { AgentRunner, RunTrace } from "../../src/loop";
import { FakeClock } from "../../src/testing/rig";
import { type Rig, rig, USER } from "../model/support";
import { scope, texts, TraceRecorder, user } from "./support";

const JOB_AGENT: AgentRef = { id: "worker-1", definition: "worker", job: "job-1" };

const opened: { close(): Promise<void> }[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const one of opened.splice(0)) await one.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function globalYaml(opts: { deferred?: boolean; waitMs?: number; pollMs?: number; window?: "15m" | "1h" | "24h" } = {}): string {
  return JSON.stringify({
    calls: {
      deferred: opts.deferred ?? true,
      deferredWaitSeconds: Math.max(1, Math.ceil((opts.waitMs ?? 10_000) / 1000)),
      ...(opts.pollMs !== undefined ? { deferredPollSeconds: Math.max(1, Math.ceil(opts.pollMs / 1000)) } : {}),
      ...(opts.window !== undefined ? { deferredWindow: opts.window } : {}),
    },
  });
}

function deferredSettings(overrides: Partial<Settings["model"]> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    model: {
      ...DEFAULT_SETTINGS.model,
      deferred: true,
      deferredWait: 10_000,
      deferredPoll: 200,
      ...overrides,
    },
  };
}

function makeCustomProvider(opts: {
  billed?: boolean;
  onStream?: (deferred: unknown) => void;
  pendingCount?: number;
  pollAnswer?: string;
}) {
  const handles = new Map<string, { pending: number; cancelled: boolean }>();
  let nextId = 0;
  let cancelled = 0;
  const provider = createProvider({
    id: "mistral",
    name: "Mistral Deferred Fixture",
    baseUrl: "https://api.mistral.ai",
    auth: { apiKey: { name: "Key", resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key ?? "" } }) } },
    models: [{ id: "mistral-large-latest", name: "Mistral Large", api: "mistral-conversations", provider: "mistral", baseUrl: "https://api.mistral.ai", reasoning: false, input: ["text"], cost: { input: 10, output: 30, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000, maxTokens: 4096 }],
    api: {
      stream: () => createAssistantMessageEventStream(),
      streamSimple: (model, _ctx, options) => {
        opts.onStream?.(options?.deferred);
        const s = createAssistantMessageEventStream();
        queueMicrotask(() => {
          if (options?.deferred !== undefined && options.deferred !== false) {
            const id = `batch-${++nextId}`;
            handles.set(id, { pending: opts.pendingCount ?? 1, cancelled: false });
            const msg: AssistantMessage = {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "deferred",
              deferred: { provider: model.provider, modelId: model.id, api: model.api, id, pollAfterMs: 200 },
              timestamp: 1,
            };
            s.push({ type: "done", reason: "stop", message: msg });
            s.end(msg);
          } else {
            const msg: AssistantMessage = {
              role: "assistant",
              content: [{ type: "text", text: opts.pollAnswer ?? "Immediate reply." }],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 1100, cost: { input: 0.01, output: 0.003, cacheRead: 0, cacheWrite: 0, total: 0.013 } },
              stopReason: "stop",
              timestamp: 1,
            };
            s.push({ type: "done", reason: "stop", message: msg });
            s.end(msg);
          }
        });
        return s;
      },
      fetchDeferred: (model, handle) => {
        const s = createAssistantMessageEventStream();
        queueMicrotask(() => {
          const state = handles.get(handle.id);
          if (!state || state.cancelled) {
            const err: AssistantMessage = {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "error",
              errorMessage: "Cancelled handle",
              timestamp: 2,
            };
            s.push({ type: "error", reason: "error", error: err });
            s.end(err);
            return;
          }
          if (state.pending > 0) {
            state.pending -= 1;
            const again: AssistantMessage = {
              role: "assistant",
              content: [],
              api: model.api,
              provider: model.provider,
              model: model.id,
              usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
              stopReason: "deferred",
              deferred: handle,
              timestamp: 2,
            };
            s.push({ type: "done", reason: "stop", message: again });
            s.end(again);
            return;
          }
          const msg: AssistantMessage = {
            role: "assistant",
            content: [{ type: "text", text: opts.pollAnswer ?? "Deferred reply." }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 1000,
              output: 100,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 1100,
              // When not billed, deliberate standard catalog cost (0.013) MUST be zeroed and marked unpriced: 1 by Runner (`4.111 (d)`).
              cost: opts.billed ? { input: 0.005, output: 0.0015, cacheRead: 0, cacheWrite: 0, total: 0.0065, totalFromProvider: true } : { input: 0.01, output: 0.003, cacheRead: 0, cacheWrite: 0, total: 0.013 },
            },
            stopReason: "stop",
            timestamp: 2,
          };
          s.push({ type: "done", reason: "stop", message: msg });
          s.end(msg);
        });
        return s;
      },
      cancelDeferred: async (_model, handle) => {
        const state = handles.get(handle.id);
        if (state) state.cancelled = true;
        cancelled += 1;
      },
    },
  });
  return { provider, cancelledCount: () => cancelled };
}

test("eligible run defers, excludes wait from limits.seconds and limits.callSeconds, counts 1 call, and marks non-totalFromProvider as unpriced: 1", async () => {
  const clock = new FakeClock(1_000);
  const { provider } = makeCustomProvider({ billed: false, pendingCount: 1, pollAnswer: "Quiet midnight entry." });
  const settings = deferredSettings({ deferred: true, deferredWait: 5_000, deferredPoll: 200, deferredWindow: "1h" });
  const r: Rig = rig({ providers: [provider], global: globalYaml({ deferred: true, waitMs: 5_000, window: "1h" }) });
  opened.push({ close: () => r.done() });
  const saved = await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-large-latest" }, "sk-test-0123456789abcdef");
  const agentModel = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });

  const seat = await Seat.open({ memory: true, models: () => r.layer.models!(USER), clock, restartLimit: 5, progressMs: 100, persistWithinMs: 100, report: () => undefined });
  opened.push({ close: () => seat.close() });
  const convId = await seat.side("job-side");
  const loop = await seat.loop(convId, { fresh: true }, seat.own);
  const recorder = new TraceRecorder();
  let clockPaused = 0;
  let clockResumed = 0;
  const runner = new AgentRunner({
    loop,
    agent: JOB_AGENT,
    trace: new RunTrace(recorder, scope, "run-def-1", clock),
    model: agentModel.model,
    streamFn: agentModel.streamFn,
    next: agentModel.next,
    canDefer: agentModel.canDefer,
    connection: "Mistral",
    session: "job-session",
    terms: callTerms(settings),
    texts,
    deferred: true,
    pauseClock: () => {
      clockPaused += 1;
      return () => { clockResumed += 1; };
    },
    limits: { time: 150, callTime: 100, calls: 1 },
  });

  const work = runner.start({ messages: [user("Write background note.")] });
  const outcome = await clock.settle(work.done);

  expect(outcome.status).toBe("done");
  expect(outcome.text).toBe("Quiet midnight entry.");
  expect(outcome.usage.calls).toBe(1);
  expect(outcome.usage.input).toBe(1000);
  expect(outcome.usage.output).toBe(100);
  // All calls in this run are unpriced (deferred without totalFromProvider): RPH Usage omits cost (never $0/free), while Pi's ledger marks total: 0, unpriced: 1.
  expect(outcome.usage.cost).toBeUndefined();
  expect(clockPaused).toBe(1);
  expect(clockResumed).toBe(1);

  expect(recorder.kinds()).toEqual(["agent_started", "call_started", "call_deferred", "call_ended", "agent_ended"]);
  const started = recorder.of("call_started")[0]!.event;
  expect(started.deferred).toBe("1h");
  const ended = recorder.of("call_ended")[0]!.event;
  expect(ended.deferred).toEqual({ waitedMs: expect.any(Number) });
  expect(ended.deferred?.waitedMs).toBeGreaterThanOrEqual(400);
  expect(ended.usage.cost).toBeUndefined();
  const ledger = await seat.harness.snapshot(UsageDoc, convId, seat.own);
  const entry = Object.values(ledger?.models ?? {})[0];
  expect(entry?.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, unpriced: 1 });
});

test("totalFromProvider: true deferred answer preserves provider bill (`billed: 1`)", async () => {
  const clock = new FakeClock(1_000);
  const { provider } = makeCustomProvider({ billed: true, pendingCount: 0, pollAnswer: "Provider-billed answer." });
  const settings = deferredSettings();
  const r = rig({ providers: [provider], global: globalYaml({ deferred: true }) });
  opened.push({ close: () => r.done() });
  const saved = await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-large-latest" }, "sk-test-0123456789abcdef");
  const agentModel = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });

  const seat = await Seat.open({ memory: true, models: () => r.layer.models!(USER), clock, restartLimit: 5, progressMs: 100, persistWithinMs: 100, report: () => undefined });
  opened.push({ close: () => seat.close() });
  const recorder = new TraceRecorder();
  const runner = new AgentRunner({
    loop: await seat.loop(await seat.side("job-billed"), { fresh: true }, seat.own),
    agent: JOB_AGENT,
    trace: new RunTrace(recorder, scope, "run-def-2", clock),
    model: agentModel.model,
    streamFn: agentModel.streamFn,
    canDefer: agentModel.canDefer,
    connection: "Mistral",
    session: "job-session-2",
    terms: callTerms(settings),
    texts,
    deferred: true,
  });

  const work = runner.start({ messages: [user("Summarize.") ] });
  const outcome = await clock.settle(work.done);
  expect(outcome.status).toBe("done");
  expect(outcome.usage.cost?.total).toBeCloseTo(0.0065, 8);
  expect(outcome.usage.cost?.totalFromProvider).toBe(true);
  expect(recorder.of("call_ended")[0]!.event.deferred).toMatchObject({ billed: true });
});

test("past calls.deferredWaitSeconds, deferred cancels, falls back immediate with 0 deferred option, counts 1 call, and bills standard price", async () => {
  const clock = new FakeClock(1_000);
  const seenOptions: unknown[] = [];
  const { provider, cancelledCount } = makeCustomProvider({ pendingCount: 10, onStream: (d) => seenOptions.push(d), pollAnswer: "Immediate fallback text." });
  const settings = deferredSettings({ deferred: true, deferredWait: 400, deferredPoll: 200 });
  const r = rig({ providers: [provider], global: globalYaml({ deferred: true, waitMs: 1_000 }) });
  opened.push({ close: () => r.done() });
  const saved = await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-large-latest" }, "sk-test-0123456789abcdef");
  const agentModel = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });

  const seat = await Seat.open({ memory: true, models: () => r.layer.models!(USER), clock, restartLimit: 5, progressMs: 100, persistWithinMs: 100, report: () => undefined });
  opened.push({ close: () => seat.close() });
  const recorder = new TraceRecorder();
  const runner = new AgentRunner({
    loop: await seat.loop(await seat.side("job-fb"), { fresh: true }, seat.own),
    agent: JOB_AGENT,
    trace: new RunTrace(recorder, scope, "run-def-fb", clock),
    model: agentModel.model,
    streamFn: agentModel.streamFn,
    canDefer: agentModel.canDefer,
    connection: "Mistral",
    session: "job-session-fb",
    terms: callTerms(settings),
    texts,
    deferred: true,
    limits: { calls: 1 },
  });

  const work = runner.start({ messages: [user("Try deferred then fall back.")] });
  const outcome = await clock.settle(work.done);

  expect(outcome.status).toBe("done");
  expect(outcome.text).toBe("Immediate fallback text.");
  expect(cancelledCount()).toBe(1);
  expect(seenOptions).toEqual([true, undefined]);
  expect(outcome.usage.calls).toBe(1);
  // Priced normally at standard rates on fallback!
  expect(outcome.usage.cost?.total).toBeCloseTo(0.013, 6);
  expect(outcome.usage.cost?.unpriced).toBeUndefined();
  expect(recorder.kinds()).toEqual(["agent_started", "call_started", "call_deferred", "call_deferred_fallback", "call_ended", "agent_ended"]);
  expect(recorder.of("call_ended")[0]!.event.deferred).toMatchObject({ fallback: true });
});

test("ineligible run (turn, deferred omitted) never sends deferred option even when calls.deferred is true", async () => {
  const clock = new FakeClock(1_000);
  const seenOptions: unknown[] = [];
  const { provider } = makeCustomProvider({ onStream: (d) => seenOptions.push(d), pollAnswer: "Turn reply." });
  const settings = deferredSettings({ deferred: true, deferredWindow: "24h" });
  const r = rig({ providers: [provider], global: globalYaml({ deferred: true, window: "24h" }) });
  opened.push({ close: () => r.done() });
  const saved = await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-large-latest" }, "sk-test-0123456789abcdef");
  const agentModel = await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "off" });

  const seat = await Seat.open({ memory: true, models: () => r.layer.models!(USER), clock, restartLimit: 5, progressMs: 100, persistWithinMs: 100, report: () => undefined });
  opened.push({ close: () => seat.close() });
  const recorder = new TraceRecorder();
  const runner = new AgentRunner({
    loop: await seat.loop(await seat.side("turn-1"), { fresh: true }, seat.own),
    agent: { id: "lead-1", definition: "author" },
    trace: new RunTrace(recorder, scope, "run-turn", clock),
    model: agentModel.model,
    streamFn: agentModel.streamFn,
    canDefer: agentModel.canDefer,
    connection: "Mistral",
    session: "turn-session",
    terms: callTerms(settings),
    texts,
    // deferred not set -> foreground turn!
  });

  const outcome = await clock.settle(runner.start({ messages: [user("Player speaks.")] }).done);
  expect(outcome.status).toBe("done");
  expect(seenOptions).toEqual([undefined]);
  expect(recorder.of("call_started")[0]!.event.deferred).toBeUndefined();
  expect(recorder.kinds()).toEqual(["agent_started", "call_started", "call_ended", "agent_ended"]);
});

test("SQLite Seat restart mid-poll parks poll at gate until resumed, then completes and counts call once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rph-seat-def-"));
  dirs.push(dir);
  const dbPath = join(dir, "seat.sqlite");
  const clock = new FakeClock(1_000);
  const settings = deferredSettings({ deferred: true, deferredWait: 5_000, deferredPoll: 100 });

  // Process 1: fauxProvider accepts deferred request and waits pending.
  const faux1 = fauxProvider({ provider: "groq", models: [{ id: "faux-1" }], tokenSize: { min: 1, max: 1 }, deferred: { pendingFetches: 5, pollAfterMs: 100 } });
  faux1.setResponses([fauxAssistantMessage("Pending...")]);
  const r1 = rig({ providers: [faux1.provider], global: globalYaml({ deferred: true }) });
  const saved1 = await r1.layer.api.save(USER, { name: "Groq", provider: "groq", auth: "key", model: "faux-1" }, "gsk_0123456789abcdef");
  const model1 = await r1.layer.agentModel({ user: USER, connectionId: saved1.id, model: null, effort: "off" });

  const seat1 = await Seat.open({ file: dbPath, models: () => r1.layer.models!(USER), clock, restartLimit: 5, progressMs: 100, persistWithinMs: 100, report: () => undefined });
  const convId = await seat1.conversation("job-restart", seat1.own);
  const about1 = { run: "run-rst-1", what: "job" as const, scope, agent: JOB_AGENT };
  const rec1 = new TraceRecorder();
  const runner1 = new AgentRunner({
    loop: await seat1.loop(convId, { fresh: true }, seat1.own, () => about1),
    agent: JOB_AGENT,
    trace: new RunTrace(rec1, scope, "run-rst-1", clock),
    model: model1.model,
    streamFn: model1.streamFn,
    canDefer: model1.canDefer,
    connection: "Groq",
    session: "job-rst",
    terms: callTerms(settings),
    texts,
    deferred: true,
  });
  void runner1.start({ messages: [user("Run before restart.")] });
  for (let i = 0; i < 50; i++) {
    const tasks = (await seat1.harness.inspect(seat1.own)).tasks;
    if (rec1.kinds().includes("call_deferred") && tasks.some((t) => (t.record.state.checkpoint as { phase?: string } | undefined)?.phase === "poll")) break;
    await new Promise((res) => setTimeout(res, 10));
  }
  expect(rec1.kinds()).toContain("call_deferred");
  // Close Process 1 mid-poll.
  await seat1.close();
  await r1.done();

  // Process 2: reopen SQLite Seat, advance past pollAt before Seat.run claims it, verify poll waits until resumed, then finishes.
  let pollCalledInProcess2 = 0;
  const faux2 = fauxProvider({ provider: "groq", models: [{ id: "faux-1" }], tokenSize: { min: 1, max: 1 } });
  faux2.provider.fetchDeferred = (model, _handle: DeferredHandle) => {
    pollCalledInProcess2 += 1;
    const s = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const msg: AssistantMessage = { ...fauxAssistantMessage("Finished after restart."), model: model.id, api: model.api, provider: model.provider };
      s.push({ type: "done", reason: "stop", message: msg });
      s.end(msg);
    });
    return s;
  };
  const r2 = rig({ providers: [faux2.provider], global: globalYaml({ deferred: true }) });
  const saved2 = await r2.layer.api.save(USER, { name: "Groq", provider: "groq", auth: "key", model: "faux-1" }, "gsk_0123456789abcdef");
  const model2 = await r2.layer.agentModel({ user: USER, connectionId: saved2.id, model: null, effort: "off" });
  await clock.advance(200);
  const seat2 = await Seat.open({ file: dbPath, models: () => r2.layer.models!(USER), clock, restartLimit: 5, progressMs: 100, persistWithinMs: 100, report: () => undefined });
  // Even though pollAt elapsed, poll must wait at beforeTurn gate until taken up.
  await new Promise((res) => setTimeout(res, 40));
  expect(pollCalledInProcess2).toBe(0);

  const rec2 = new TraceRecorder();
  const about2 = { run: "run-rst-2", what: "job" as const, scope, agent: JOB_AGENT };
  const runner2 = new AgentRunner({
    loop: await seat2.loop(convId, { fresh: false }, seat2.own, () => about2),
    agent: JOB_AGENT,
    trace: new RunTrace(rec2, scope, "run-rst-2", clock),
    model: model2.model,
    streamFn: model2.streamFn,
    canDefer: model2.canDefer,
    connection: "Groq",
    session: "job-rst",
    terms: callTerms(settings),
    texts,
    deferred: true,
  });
  const outcome2 = await clock.settle(runner2.start({ resume: true }).done);
  expect(pollCalledInProcess2).toBe(1);
  expect(outcome2.status).toBe("done");
  expect(outcome2.text).toBe("Finished after restart.");
  expect(outcome2.usage.calls).toBe(1);
  expect(outcome2.usage.cost).toBeUndefined();
  expect(rec2.kinds()).toEqual(["agent_started", "call_started", "call_ended", "agent_ended"]);

  await seat2.close();
  await r2.done();
});
