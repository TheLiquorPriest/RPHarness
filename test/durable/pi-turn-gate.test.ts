// The gate this repository's patch gives Pi Durable 1.10.0 (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`):
// the generation's `beforeTurn`, asked at the top of each request's preparation, which may park the run before its
// request until a signal or a time, as a tool's gate parks a call; a wake, a registry change and an open ask it again.
// Tested as Pi tests its tool gates (a faux provider, a Harness on memory storage, a signal delivered from outside; SQLite
// storage where the Harness is opened a second time, as a restart does), so that a move of the pin that loses a hunk
// of the patch fails here. Every text is invented.
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, type Message } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineSignal, GenerationTask, Harness, type HookApi, hook, LiveDoc, MemoryStorage, type Registry, section, type Storage, type TaskId } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { obj } from "@earendil-works/pi-schema";
// Bun's SQLite under Pi's storage, as the harness opens a seat; Pi's own tests open Node's.
import { openSeatDatabase } from "../../src/durable/sqlite";

import { Rearm, reconcileGeneration } from "../../src/durable/recovery";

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
async function chat(registry: Registry, storage: Storage = new MemoryStorage()) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const requests: Message[][] = [];
  const answer = (text: string) => (request: { messages: Message[] }) => {
    requests.push(request.messages);
    return fauxAssistantMessage(text);
  };
  const reports: unknown[] = [];
  const harness = await Harness.open(storage, { models, registry, settings: { steeringMode: "all", followUpMode: "all" }, onReport: ({ error }) => reports.push(error) }, context);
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
