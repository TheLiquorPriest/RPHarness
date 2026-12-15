// The gate this repository's patch gives Pi Durable 1.10.0 (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`):
// the generation's `beforeTurn`, asked at the top of each request's preparation, which may park the run before its
// request until a signal or a time, as a tool's gate parks a call; a wake, a registry change and an open ask it again.
// A current retry can be released once in the owner's writer. Pi still takes the original checkpoint through
// compaction and the next turn's gates, even after a restart.
// Tested as Pi tests its tool gates (a faux provider, a Harness on memory storage, a signal delivered from outside; SQLite
// storage where the Harness is opened a second time, as a restart does), so that a move of the pin that loses a hunk
// of the patch fails here. Every text is invented.
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, createModels, fauxAssistantMessage, fauxProvider, type Message } from "@earendil-works/pi-ai";
import { CompactionTask, type Conversation, createRegistry, defineExtension, defineSignal, GenerationTask, Harness, type HookApi, hook, LiveDoc, type LiveState, MemoryStorage, type Registry, section, type Storage, type TaskId } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { obj } from "@earendil-works/pi-schema";
// Bun's SQLite under Pi's storage, as the harness opens a seat; Pi's own tests open Node's.
import { copyInto, openSeatDatabase } from "../../src/durable/sqlite";

import { Rearm, reconcileGeneration } from "../../src/durable/recovery";
import { generationPin, type RetryDelay, retryNow } from "../../src/durable/retry";

const Go = defineSignal({ name: "test.go", version: 1, schema: obj({}) });

/** A gate that parks the run until `test.go` is delivered under `go`: the generation's task id is kept, so the test can deliver it. Every pass is counted. */
function goGate() {
  const seen: { taskId?: TaskId; passes: number } = { passes: 0 };
  const extension = defineExtension({
    name: "go-gate",
    hooks: [
      hook(GenerationTask, {
        beforeTurn: async (_turn: { attempt: number }, api: HookApi, ctx) => {
          seen.passes += 1;
          seen.taskId = api.taskId;
          return (await api.readSignal(Go, "go", ctx)) === undefined ? { sleep: { signals: [Go.key("go")] } } : undefined;
        },
      }),
    ],
  });
  return { seen, extension };
}

/** A chat on a faux model answering `text`, every request's messages kept, on `storage` (fresh memory where none). */
async function chat(registry: Registry, storage: Storage = new MemoryStorage(), now?: () => number) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const requests: Message[][] = [];
  const answer = (text: string) => (request: { messages: Message[] }) => {
    requests.push(request.messages);
    return fauxAssistantMessage(text);
  };
  const reports: unknown[] = [];
  const harness = await Harness.open(storage, { models, registry, now, settings: { steeringMode: "all", followUpMode: "all" }, onReport: ({ error }) => reports.push(error) }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  return { faux, harness, root, requests, answer, reports, storage };
}

/** Lets the scheduler run what it can now. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("untagged sections accept nonempty keys and emit only changes through reorder, removal and return", async () => {
  const registry = createRegistry();
  const part = section("a.b", async () => "a", { tag: false });
  const other = section("b", async () => "b");
  expect(() => registry.install({ name: "bad", sections: [section("", part.render, { tag: false })] })).toThrow();
  expect(() => registry.install({ name: "bad", sections: [section(part.key, part.render)] })).toThrow();
  registry.install({ name: "test", sections: [part, other] });
  const { faux, harness, root, requests, answer } = await chat(registry);
  try {
    faux.setResponses(Array(4).fill(answer("x")));
    for (const sections of [[part, other], [other, part], [other], [other, part]]) {
      registry.install({ name: "test", sections });
      expect((await (await root.submit({ type: "input", content: "x" }, context)).wait(context)).status).toBe("done");
    }
    const changes = requests.map((messages) => messages.flatMap((message) => message.role === "system" && message.sections !== undefined ? [message.sections] : []));
    expect(changes[0]).toEqual([{ "a.b": "a", b: "<b>\nb\n</b>" }]);
    expect(changes[1]).toEqual(changes[0]);
    expect(changes[2]?.at(-1)).toEqual({ "a.b": null });
    expect(changes[3]?.at(-1)).toEqual({ "a.b": "a" });
  } finally {
    await harness.close(context);
  }
});

const busy = fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 Service Unavailable" });

function retries() {
  const registry = createRegistry();
  registry.install(defineExtension({ name: "backoff", hooks: [hook(GenerationTask, {
    onFailedAttempt: () => ({ retry: true, delayMs: 60_000 }),
  })] }));
  return registry;
}

/** Observe the committed backoff, including when it landed before we subscribed. */
async function delayOf({ harness, root }: { harness: Harness; root: Conversation }, attempt: number): Promise<RetryDelay> {
  const watch = (await harness.watchDoc(LiveDoc, root.id, context))!;
  const seen = Promise.withResolvers<RetryDelay>();
  const read = (live: LiveState) => {
    const delay = live.generation?.retry;
    if (live.run && delay && live.generation?.attempt === attempt) {
      seen.resolve({ conversationId: root.id, taskId: live.run.taskId, submissionId: live.run.inputs[0]!, attempt, from: delay.from, at: delay.at });
    }
  };
  try {
    read(watch.value);
    watch.start(async call => { if (call.kind === "value") read(call.value); });
    return await seen.promise;
  } finally {
    await watch.stop();
  }
}

describe("the current generation's retry delay", () => {
  test("only the admitted attempt wakes, once, and a later failure keeps its own backoff", async () => {
    const c = await chat(retries());
    const other = await chat(retries());
    const { harness, root, faux } = c;
    try {
      let calls = 0;
      const fail = () => { calls++; return busy; };
      faux.setResponses([fail, fail, fail]);
      const submitted = await root.submit({ type: "input", content: "hello" }, context);
      const delay = await delayOf(c, 1);
      const press = (change: Partial<RetryDelay> = {}, state: "owned" | "held" | "unknown" = "owned") =>
        harness.commit(tx => retryNow(tx, harness, { ...delay, ...change }, () => state), context);
      const pin = () => harness.commit(tx => generationPin(tx, root.id), context);
      expect(await pin()).toEqual({ phase: "retry", ...delay });
      const before = await harness.getTask(delay.taskId, context);
      expect(before?.state).toMatchObject({ status: "sleeping", until: delay.at, checkpoint: { phase: "retry", attempt: 1, until: delay.at } });
      expect(delay.at - delay.from).toBe(60_000);
      expect(await press({}, "held")).toBeNull();
      expect(await press({}, "unknown")).toBeNull();
      expect(await press({ taskId: (delay.taskId + 1) as TaskId })).toBeNull();
      expect(await press({ submissionId: (delay.submissionId + 1) as typeof delay.submissionId })).toBeNull();
      expect(await press({ conversationId: (root.id + 1) as typeof root.id })).toBeNull();
      expect(await press({ attempt: 2 })).toBeNull();
      expect(await press({ from: delay.from + 1 })).toBeNull();
      expect(await press({ at: delay.at + 1 })).toBeNull();
      expect(await harness.commit(tx => retryNow(tx, other.harness, delay, () => "owned"), context)).toBeNull();
      await expect(harness.commit(async tx => {
        expect(await retryNow(tx, harness, delay, () => "owned")).toBe("now");
        expect(await retryNow(tx, harness, delay, () => "owned")).toBeNull();
        throw new Error("rollback");
      }, context)).rejects.toThrow("rollback");
      expect(await harness.getTask(delay.taskId, context)).toEqual(before);
      expect(harness.wake().at).toBe(delay.at);
      expect(calls).toBe(1);

      expect(await Promise.all([press(), press()])).toEqual(["now", null]);
      const next = await delayOf(c, 2);
      expect(await pin()).toEqual({ phase: "retry", ...next });
      expect(next.taskId).toBe(delay.taskId);
      expect(next.at - next.from).toBe(60_000);
      expect(await press()).toBeNull();
      expect(harness.wake().at).toBe(next.at);
      expect(calls).toBe(2);
      await root.abort(context);
      expect((await submitted.wait(context)).status).toBe("unanswered");
      expect(await pin()).toBeUndefined();
      expect(await press(next)).toBeNull();
      expect(calls).toBe(2);
    } finally {
      await harness.close(context);
      await other.harness.close(context);
    }
  });

  test("an interrupted backoff still performs the requested compaction before the next attempt", async () => {
    const registry = createRegistry();
    const steps: string[] = [];
    registry.install(defineExtension({ name: "compact", hooks: [
      hook(GenerationTask, { onFailedAttempt: () => ({ retry: true, delayMs: 60_000, compact: true }) }),
      hook(CompactionTask, { beforeCompact: ({ reason }) => { steps.push(reason); return { kind: "decline" }; } }),
    ] }));
    const c = await chat(registry);
    try {
      await c.root.configure({ compaction: { enabled: true, keepRecentTokens: 10, backgroundTokens: 0 } }, context);
      const overflow = fauxAssistantMessage([], { stopReason: "error", errorMessage: "prompt is too long: 33037 tokens > 32000 maximum" });
      c.faux.setResponses([fauxAssistantMessage("first"), overflow, () => { steps.push("request"); return fauxAssistantMessage("answered"); }]);
      expect((await (await c.root.submit({ type: "input", content: "hello" }, context)).wait(context)).status).toBe("done");
      const submission = await c.root.submit({ type: "input", content: "x".repeat(300) }, context);
      const delay = await delayOf(c, 1);
      expect(steps).toEqual([]);
      expect(await c.harness.commit(tx => retryNow(tx, c.harness, delay, () => "owned"), context)).toBe("now");
      expect((await submission.wait(context)).status).toBe("done");
      expect(steps).toEqual(["overflow", "request"]);
    } finally { await c.harness.close(context); }
  });

  test("an interrupted poll resumes with the same handle and no new submission", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-poll-"));
    const faux = fauxProvider({ deferred: { pollAfterMs: 1 } });
    const handles: string[] = [];
    const fetching = Promise.withResolvers<void>();
    const fetch = faux.provider.fetchDeferred!;
    faux.provider.fetchDeferred = (model, handle, options) => {
      handles.push(handle.id);
      if (handles.length > 1) return fetch(model, handle, options);
      const stream = createAssistantMessageEventStream();
      options?.signal?.addEventListener("abort", () => stream.end(fauxAssistantMessage([], { stopReason: "aborted" })), { once: true });
      fetching.resolve();
      return stream;
    };
    const models = createModels();
    models.setProvider(faux.provider);
    const open = async (file: string) => {
      const db = openSeatDatabase(join(dir, file), { synchronous: "normal" });
      const storage = await SqliteStorage.open(db);
      const harness = await Harness.open(storage, { models, registry: retries(), settings: { stream: { deferred: true } } }, context);
      const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
      return { harness, root, db };
    };
    let c = await open("poll.sqlite");
    try {
      faux.setResponses([fauxAssistantMessage("answered")]);
      const submitted = await c.root.submit({ type: "input", content: "hello" }, context);
      await fetching.promise;
      // A clean close clears the running reservation. Recover the durable cut from inside the fetch.
      await copyInto(c.db, join(dir, "restart.sqlite"));
      await c.harness.close(context);
      c = await open("restart.sqlite");
      c.harness.resume();
      const delay = await delayOf(c, 1);
      expect((await c.harness.getTask(delay.taskId, context))?.state).toMatchObject({
        status: "sleeping", checkpoint: { phase: "retry", poll: { handle: { id: handles[0] } } },
      });
      expect(await c.harness.commit(tx => retryNow(tx, c.harness, delay, () => "owned"), context)).toBe("now");
      expect((await (await c.harness.submission(submitted.id, context))!.wait(context)).status).toBe("done");
      expect(faux.state.callCount).toBe(1);
      expect(handles).toEqual([handles[0]!, handles[0]!]);
    } finally {
      await c.harness.close(context);
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a due retry keeps its deadline and advances normally", async () => {
    let now = 100;
    const c = await chat(retries(), new MemoryStorage(), () => now);
    const { harness, root, faux, requests, answer } = c;
    try {
      faux.setResponses([busy, answer("answered") as never]);
      const submitted = await root.submit({ type: "input", content: "hello" }, context);
      const delay = await delayOf(c, 1);
      expect(delay.at).toBe(60_100);
      expect(await harness.commit(tx => retryNow(tx, harness, delay, expected => {
        now = expected.at;
        return "owned";
      }), context)).toBeNull();
      harness.resume();
      expect((await submitted.wait(context)).status).toBe("done");
      expect(requests).toHaveLength(1);
    } finally { await harness.close(context); }
  });

  test("a release committed between opens survives restart, passes through the gate and never replays", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-retry-"));
    const open = async (registry: Registry) => chat(registry, await SqliteStorage.open(openSeatDatabase(join(dir, "retry.sqlite"), { synchronous: "normal" })));
    let c = await open(retries());
    try {
      c.faux.setResponses([busy]);
      const submitted = await c.root.submit({ type: "input", content: "hello" }, context);
      const delay = await delayOf(c, 1);
      await c.harness.close(context);
      c = await open(retries());
      const press = () => c.harness.commit(tx => retryNow(tx, c.harness, delay, () => "owned"), context);
      expect(c.harness.wake().at).toBe(delay.at);
      expect(await press()).toBe("now");
      expect(await press()).toBeNull();
      expect((await c.harness.snapshot(LiveDoc, c.root.id, context))?.generation?.retry).toMatchObject({ from: delay.from, at: delay.at });
      expect((await c.harness.getTask(delay.taskId, context))?.state).toMatchObject({
        status: "pending", checkpoint: { phase: "retry", attempt: 1, until: delay.at, retryNow: true },
      });
      await c.harness.close(context);

      const registry = retries();
      const gate = goGate();
      registry.install(gate.extension);
      c = await open(registry);
      c.faux.setResponses([c.answer("answered") as never]);
      expect(await press()).toBeNull();
      c.harness.resume();
      await settle();
      expect((await c.harness.snapshot(LiveDoc, c.root.id, context))?.generation).toMatchObject({ gate: "sleeping", attempt: 2 });
      expect(c.requests).toHaveLength(0);
      expect(await press()).toBeNull();
      expect(await c.harness.signal(delay.taskId, Go, "go", {}, context)).toBe("delivered");
      expect((await (await c.harness.submission(submitted.id, context))!.wait(context)).status).toBe("done");
      expect(c.requests).toHaveLength(1);
      expect(await press()).toBeNull();
      await c.harness.close(context);

      c = await open(retries());
      c.harness.resume();
      await c.root.waitForIdle(context);
      expect(await press()).toBeNull();
      expect(c.requests).toHaveLength(0);
      expect(c.harness.wake()).toEqual({ active: false });

      // Another submission in the same conversation. A committed abort mark wins even before abort runs.
      c.faux.setResponses([busy]);
      const stopped = await c.root.submit({ type: "input", content: "hello" }, context);
      const later = await delayOf(c, 1);
      expect(await press()).toBeNull();
      await c.harness.close(context);
      c = await open(retries());
      expect(await c.harness.abortTask(later.taskId, context)).toBe("marked");
      expect(await c.harness.getTask(later.taskId, context)).toMatchObject({ abortRequested: true, state: { status: "sleeping" } });
      expect(await c.harness.commit(tx => retryNow(tx, c.harness, later, () => "owned"), context)).toBeNull();
      expect((await (await c.harness.submission(stopped.id, context))!.wait(context)).status).toBe("unanswered");
      expect(c.requests).toHaveLength(0);
    } finally {
      await c.harness.close(context);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("beforeTurn", () => {
  test("parks a run before its first request, holding no process, and its signal lets it make the request", async () => {
    const gate = goGate();
    const registry = createRegistry();
    registry.install(gate.extension);
    const { faux, harness, root, requests, answer } = await chat(registry);
    faux.setResponses([answer("answered") as never]);
    const submission = await root.submit({ type: "input", content: "hello" }, context);
    await settle();
    expect(requests).toHaveLength(0);
    expect((await harness.snapshot(LiveDoc, root.id, context))?.generation?.gate).toBe("sleeping");
    expect(harness.wake().active).toBe(false);
    const task = gate.seen.taskId!;
    const wake = (authority: "held" | "owned" | "unknown", key = "go", id = task, claimed = submission.id, fail = false) =>
      harness.commit(tx => reconcileGeneration(tx, { kind: "generation", task: id, conversation: root.id },
        claimed, Go.name, key, () => authority, () => fail ? Promise.resolve("closed") : tx.signal(id, Go, key, {})), context);
    expect(await wake("owned", "stale")).toBe("pending");
    expect(await wake("owned", "go", (task + 1) as TaskId)).toBe("unknown");
    expect(await wake("owned", "go", task, (submission.id + 1) as typeof submission.id)).toBe("unknown");
    expect(await wake("unknown")).toBe("unknown");
    expect(await wake("held")).toBe("held");
    expect(await wake("owned", "go", task, submission.id, true)).toBe("unknown");
    expect((await harness.snapshot(LiveDoc, root.id, context))?.generation?.gate).toBe("sleeping");
    expect(requests).toHaveLength(0);
    const retry = new Rearm();
    const hold = Promise.withResolvers<void>();
    let count = 0;
    const resume = async () => {
      count++;
      retry.after(hold.promise, resume, () => count++);
      expect(await wake("owned")).toBe("poll");
    };
    hold.resolve();
    retry.after(hold.promise, resume, () => count++);
    await settle();
    expect(count).toBe(1);
    expect((await submission.wait(context)).status).toBe("done");
    expect(requests).toHaveLength(1);
    expect((await harness.snapshot(LiveDoc, root.id, context))?.generation).toBeUndefined();
    await harness.close(context);
  });

  test("a timed sleep is never a take-up, even with a matching signal", async () => {
    const registry = createRegistry();
    registry.install(defineExtension({ name: "deadline", hooks: [hook(GenerationTask, {
      beforeTurn: (_turn, api) => ({ sleep: { until: api.now() + 60_000, signals: [Go.key("go")] } }),
    })] }));
    const { harness, root, requests } = await chat(registry);
    try {
      const submitted = await root.submit({ type: "input", content: "fixture" }, context);
      await settle();
      const task = (await harness.snapshot(LiveDoc, root.id, context))!.run!.taskId;
      const result = await harness.commit(tx => reconcileGeneration(tx,
        { kind: "generation", task, conversation: root.id }, submitted.id, Go.name, "go",
        () => "owned", () => tx.signal(task, Go, "go", {})), context);
      expect(result).toBe("pending");
      const state = (await harness.getTask(task, context))!.state;
      if (state.status !== "sleeping") throw new Error("Expected a sleeping task");
      const delay = { conversationId: root.id, taskId: task, submissionId: submitted.id, attempt: 1, from: state.until! - 60_000, at: state.until! };
      expect(await harness.commit(tx => retryNow(tx, harness, delay, () => "owned"), context)).toBeNull();
      expect((await harness.getTask(task, context))?.state.status).toBe("sleeping");
      expect(requests).toHaveLength(0);
    } finally { await harness.close(context); }
  });

  test("asks its gates again at the Harness's next open, so the gates installed then decide", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-turn-gate-"));
    try {
      const file = join(dir, "session.sqlite");
      const parked = goGate();
      const first = createRegistry();
      first.install(parked.extension);
      const before = await chat(first, await SqliteStorage.open(openSeatDatabase(file, { synchronous: "normal" })));
      await before.root.submit({ type: "input", content: "hello" }, context);
      await settle();
      expect(before.requests).toHaveLength(0);
      await before.harness.close(context);

      // The next process installs a gate that passes.
      let asked = 0;
      const second = createRegistry();
      second.install(defineExtension({ name: "go-gate", hooks: [hook(GenerationTask, { beforeTurn: () => void (asked += 1) })] }));
      const after = await chat(second, await SqliteStorage.open(openSeatDatabase(file, { synchronous: "normal" })));
      after.faux.setResponses([after.answer("answered after the open") as never]);
      after.harness.resume();
      await after.root.waitForIdle(context);
      expect(asked).toBe(1);
      expect(after.requests).toHaveLength(1);
      await after.harness.close(context);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("asks its gates again when the registry changes", async () => {
    const gate = goGate();
    const registry = createRegistry();
    registry.install(gate.extension);
    const { harness, root } = await chat(registry);
    await root.submit({ type: "input", content: "hello" }, context);
    await settle();
    const passes = gate.seen.passes;
    registry.install(defineExtension({ name: "other" }));
    await settle();
    expect(gate.seen.passes).toBe(passes + 1);
    await harness.close(context);
  });

  test("places a steer submitted while the run is parked in the request the wake makes, answered by it", async () => {
    const gate = goGate();
    const registry = createRegistry();
    registry.install(gate.extension);
    const { faux, harness, root, requests, answer } = await chat(registry);
    faux.setResponses([answer("answered") as never]);
    const first = await root.submit({ type: "input", content: "hello" }, context);
    await settle();
    const steer = await root.submit({ type: "input", content: "and the tide", whenBusy: "steer" }, context);
    expect((await steer.status(context)).status).toBe("queued");
    await harness.signal(gate.seen.taskId!, Go, "go", {}, context);
    const [one, two] = [await first.wait(context), await steer.wait(context)];
    expect(requests).toHaveLength(1);
    expect(requests[0]!.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : message.content.map((part) => ("text" in part ? part.text : "")).join("")))).toEqual(["hello", "and the tide"]);
    expect(one.status).toBe("done");
    expect(two.status).toBe("done");
    expect(two.status === "done" && one.status === "done" ? two.answer : undefined).toBe(one.status === "done" ? one.answer : undefined);
    await harness.close(context);
  });

  test("ends a parked run at an abort, its input answered as aborted, its gate never passed", async () => {
    const gate = goGate();
    const registry = createRegistry();
    registry.install(gate.extension);
    const { harness, root, requests } = await chat(registry);
    const submission = await root.submit({ type: "input", content: "hello" }, context);
    await settle();
    await root.abort(context);
    const settled = await submission.wait(context);
    expect(settled.status === "unanswered" ? settled.reason : settled.status).toBe("aborted");
    expect(requests).toHaveLength(0);
    expect(await harness.signal(gate.seen.taskId!, Go, "go", {}, context)).toBe("closed");
    await harness.close(context);
  });

  test("lets a run with no beforeTurn hook make its request as before", async () => {
    const { faux, harness, root, requests, answer } = await chat(createRegistry());
    faux.setResponses([answer("answered") as never]);
    expect((await (await root.submit({ type: "input", content: "hello" }, context)).wait(context)).status).toBe("done");
    expect(requests).toHaveLength(1);
    await harness.close(context);
  });

  test("faults the run where a gate's sleep breaks a rule (no signal and no deadline), saying why, and makes no request", async () => {
    const registry = createRegistry();
    registry.install(defineExtension({ name: "broken", hooks: [hook(GenerationTask, { beforeTurn: () => ({ sleep: {} }) })] }));
    const { harness, root, requests } = await chat(registry);
    const settled = await (await root.submit({ type: "input", content: "hello" }, context)).wait(context);
    expect(settled.status === "unanswered" ? settled.reason : settled.status).toBe("faulted");
    expect(requests).toHaveLength(0);
    expect((await harness.snapshot(LiveDoc, root.id, context))?.runFailure?.detail).toContain("cannot sleep without until or signals");
    await harness.close(context);
  });
});
