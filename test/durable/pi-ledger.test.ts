// The ledger this repository's patch gives Pi Durable 1.10.0 (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`, with
// the type of `cost.unpriced` in `patches/@earendil-works%2Fpi-ai@1.10.0.patch`): each conversation's `pi.usage` keeps a
// call's spend under the model the attempt was requested on, whatever names its answer gives (an answer, a tool round,
// a failed try, an overflow and its summary, a piece stored before a restart); counts the calls no price was known
// for and keeps a provider's own total only while every call summed has one; records a run's stopped attempt as its
// stream last gave it, not the piece stored before; and exports its writers, so an application keeps a conversation's
// ledger whole for a request no generation made. Where none of it is used, the ledger is as before. Tested as Pi tests
// its generation (a provider of the test's own, a Harness on memory storage, the ledger read back), so that a move of
// the pin that loses a hunk fails here. Every text and number is invented.
import { describe, expect, test } from "bun:test";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type Api, type AssistantMessage, createAssistantMessageEventStream, type Model, type Usage } from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { addUsage, type ConversationId, createRegistry, defineExtension, defineTask, GenerationTask, Harness, type HarnessSettings, hook, hookTask, LiveDoc, MemoryStorage, recordUsage, type Storage, UsageDoc, type UsageState } from "@earendil-works/pi-durable";

/** One answer of the script: its text, its tool calls, how it ends, what it spent; `pieces` streams its text a letter at a time until `held` lets it end. */
interface Scripted {
  text?: string;
  calls?: string[];
  stop?: AssistantMessage["stopReason"];
  error?: string;
  usage: { input: number; output: number; total?: number; billed?: true; unpriced?: true };
  held?: Promise<void>;
}

function usageOf(given: Scripted["usage"]): Usage {
  const total = given.total ?? 0;
  return { input: given.input, output: given.output, cacheRead: 0, cacheWrite: 0, totalTokens: given.input + given.output, cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total, ...(given.billed ? { totalFromProvider: true } : {}), ...(given.unpriced ? { unpriced: 1 } : {}) } };
}

const MODEL: Model<Api> = { id: "m", name: "m", api: "rig", provider: "conn:1", baseUrl: "", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 2_000, maxTokens: 400 };

/**
 * A chat on model `m` of provider `conn:1`, whose answers name the provider of their API (`kind`), as a provider that
 * streams through another's module does; `answers` are taken in order. The stream ends as pi-ai's do when its signal
 * aborts: an `aborted` message with what came so far and what it spent.
 */
async function chat(answers: Scripted[], settings: HarnessSettings = {}, store: Storage = new MemoryStorage(), extra: Parameters<typeof defineExtension>[0] | undefined = undefined, named = "kind") {
  const sent: number[] = [];
  const stream = (_model: Model<Api>, _context: unknown, options?: { signal?: AbortSignal }) => {
    const out = createAssistantMessageEventStream();
    const answer = answers.shift() ?? { text: "done", usage: { input: 1, output: 1 } };
    sent.push(answer.usage.input);
    const content: AssistantMessage["content"] = [{ type: "text", text: "" }];
    const made: AssistantMessage = { role: "assistant", content, api: "rig", provider: named, model: "m", usage: usageOf({ input: answer.usage.input, output: 0 }), stopReason: answer.calls !== undefined ? "toolUse" : (answer.stop ?? "stop"), timestamp: 1 };
    void (async () => {
      out.push({ type: "start", partial: made });
      for (const letter of answer.text ?? "") {
        (content[0] as { text: string }).text += letter;
        out.push({ type: "text_delta", contentIndex: 0, delta: letter, partial: made });
        if (answer.held !== undefined) await Promise.race([answer.held, new Promise((resolve) => setImmediate(resolve))]);
      }
      if (answer.held !== undefined) await Promise.race([answer.held, new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }))]);
      made.usage = usageOf(answer.usage);
      if (options?.signal?.aborted === true) {
        const stopped = { ...made, stopReason: "aborted" as const, errorMessage: "Request was aborted" };
        out.push({ type: "error", reason: "aborted", error: stopped });
        out.end(stopped);
        return;
      }
      for (const [at, name] of (answer.calls ?? []).entries()) content.push({ type: "toolCall", id: `call-${sent.length}-${at}`, name, arguments: {} });
      if (made.stopReason === "error") {
        made.errorMessage = answer.error ?? "503 Service Unavailable";
        out.push({ type: "error", reason: "error", error: made });
      } else out.push({ type: "done", reason: made.stopReason as "stop" | "length" | "toolUse", message: made });
      out.end(made);
    })();
    return out;
  };
  const models = createModels();
  models.setProvider(createProvider({ id: "conn:1", name: "conn:1", auth: { apiKey: { name: "rig", resolve: async () => ({ auth: {} }) } }, models: [MODEL], api: { stream, streamSimple: stream } }));
  const registry = createRegistry();
  if (extra !== undefined) registry.install(defineExtension(extra));
  const harness = await Harness.open(store, { models, registry, settings: { retry: { enabled: false }, compaction: { enabled: false }, ...settings } }, context);
  const root = await harness.root(context, { agent: { model: { provider: "conn:1", modelId: "m" } } });
  harness.resume();
  return { harness, root, sent };
}

async function ledger(harness: Harness, root: { id: ConversationId }): Promise<UsageState["models"]> {
  return (await harness.snapshot(UsageDoc, root.id, context))?.models ?? {};
}

function counts(usage: UsageState["models"][string] | undefined): number[] | undefined {
  return usage === undefined ? undefined : [usage.input, usage.output, usage.cost.total];
}

describe("the key", () => {
  test("an answer, a tool round and a failed try are kept under the model asked, not the names their answers give", async () => {
    const { harness, root } = await chat([{ calls: ["echo"], usage: { input: 100, output: 10, total: 1 } }, { stop: "error", usage: { input: 0, output: 0 } }, { text: "answered", usage: { input: 200, output: 20, total: 2 } }], { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } }, undefined, {
      name: "tools",
      tools: [{ name: "echo", description: "echo", parameters: { type: "object" }, replay: "safe", execute: async () => ({ output: [{ type: "text", text: "e" }] }) }],
    });
    expect((await (await root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("done");
    const models = await ledger(harness, root);
    expect(Object.keys(models)).toEqual(["conn:1/m"]);
    expect(counts(models["conn:1/m"])).toEqual([300, 30, 3]);
    await harness.close(context);
  });

  test("an answer an `onYield` hook's task waits for is kept under the model asked", async () => {
    const WAIT = defineTask<null, { phase: "end" }, null>({ name: "test.wait", version: 1, initial: () => ({ phase: "end" }), phases: { end: async (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx) }, abort: async (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx) });
    const { harness, root } = await chat([{ text: "answered", usage: { input: 50, output: 5, total: 1 } }], {}, undefined, { name: "yield", tasks: [WAIT], hooks: [hook(GenerationTask, { onYield: async () => ({ kind: "tasks", tasks: [hookTask(WAIT, null)] }) })] });
    expect((await (await root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("done");
    expect(Object.keys(await ledger(harness, root))).toEqual(["conn:1/m"]);
    await harness.close(context);
  });

  test("an overflow, and the summary Pi makes of it, are kept under the model asked", async () => {
    const big = "x".repeat(900);
    const { harness, root } = await chat(
      [
        { text: "one", usage: { input: 300, output: 5, total: 1 } },
        { text: "two", usage: { input: 600, output: 5, total: 1 } },
        { stop: "error", error: "prompt is too long: 5000 tokens > 2000 maximum", usage: { input: 0, output: 0 } },
        { text: "the summary", usage: { input: 400, output: 40, total: 1 } },
        { text: "three", usage: { input: 300, output: 5, total: 1 } },
      ],
      { compaction: { enabled: true, reserveTokens: 200, keepRecentTokens: 100, backgroundTokens: 0 } },
    );
    for (const _ of [1, 2, 3]) await (await root.submit({ type: "input", content: big }, context)).wait(context);
    const models = await ledger(harness, root);
    expect(Object.keys(models)).toEqual(["conn:1/m"]);
    expect(counts(models["conn:1/m"])).toEqual([1_600, 55, 4]);
    await harness.close(context);
  });

  test("a piece stored before a restart is kept under the model its attempt asked", async () => {
    const storage = new MemoryStorage();
    let dead = false;
    const dying = new Proxy(storage, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => (dead ? new Promise(() => {}) : value.apply(target, args));
      },
    }) as Storage;
    const never = new Promise<void>(() => {});
    const first = await chat([{ text: "z".repeat(50), usage: { input: 700, output: 1 }, held: never }], { progress: { partialIntervalMs: 1, persistWithinMs: 0 } }, dying);
    const id = (await first.root.submit({ type: "input", content: "hi" }, context)).id;
    for (let tries = 0; tries < 400 && (await first.harness.snapshot(LiveDoc, first.root.id, context))?.generation?.message === undefined; tries += 1) await Bun.sleep(5);
    await Bun.sleep(20);
    dead = true;
    const second = await chat([{ text: "answered", usage: { input: 10, output: 1 } }], { retry: { enabled: true, maxRetries: 1, baseDelayMs: 0 } }, storage);
    expect((await (await second.harness.submission(id, context))!.wait(context)).status).toBe("done");
    const models = await ledger(second.harness, second.root);
    expect(Object.keys(models)).toEqual(["conn:1/m"]);
    // The stored piece counted the input its provider gave at the stream's start.
    expect(models["conn:1/m"]?.input).toBe(710);
    await second.harness.close(context);
  });

  test("answers that name the model asked are kept under it, as before", async () => {
    const { harness, root } = await chat([{ text: "answered", usage: { input: 50, output: 5, total: 1 } }], {}, undefined, undefined, "conn:1");
    expect((await (await root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("done");
    expect(counts((await ledger(harness, root))["conn:1/m"])).toEqual([50, 5, 1]);
    await harness.close(context);
  });
});

describe("a stopped attempt", () => {
  test("a run stopped while its answer streams records the answer as its stream last gave it, with all it spent", async () => {
    const held = Promise.withResolvers<void>();
    const { harness, root } = await chat([{ text: "the keeper climbs the stair", usage: { input: 1_000, output: 50, total: 2 }, held: held.promise }], { progress: { partialIntervalMs: 1, persistWithinMs: 0 } });
    const submitted = await root.submit({ type: "input", content: "hi" }, context);
    for (let tries = 0; tries < 400 && (await harness.snapshot(LiveDoc, root.id, context))?.generation?.message === undefined; tries += 1) await Bun.sleep(5);
    await root.abort(context);
    await submitted.wait(context);
    const models = await ledger(harness, root);
    expect(counts(models["conn:1/m"])).toEqual([1_000, 50, 2]);
    const entries = [...(await root.entries({}, 100, undefined, context)).items].reverse();
    const stopped = entries.find((entry) => entry.kind === "pi.assistant")?.model?.[0] as AssistantMessage | undefined;
    expect(stopped?.stopReason).toBe("aborted");
    expect(stopped?.usage.output).toBe(50);
    await harness.close(context);
  });

  test("an answer whose stream ended before the run's stop landed, its classification cut by the stop, is recorded once, as it ended", async () => {
    let stopping: Promise<void> | undefined;
    let chatted: Awaited<ReturnType<typeof chat>> | undefined;
    const extra = {
      name: "stop",
      hooks: [
        hook(GenerationTask, {
          // The stop lands while the answer is classified, before the commit that would record it.
          afterResponse: async () => {
            stopping = chatted!.root.abort(context);
            await Bun.sleep(30);
          },
        }),
      ],
    };
    chatted = await chat([{ text: "the lamp", stop: "aborted", usage: { input: 900, output: 30, total: 2 } }], {}, undefined, extra);
    const submitted = await chatted.root.submit({ type: "input", content: "hi" }, context);
    await submitted.wait(context);
    await stopping;
    expect(counts((await ledger(chatted.harness, chatted.root))["conn:1/m"])).toEqual([900, 30, 2]);
    const entries = [...(await chatted.root.entries({}, 100, undefined, context)).items].filter((entry) => entry.kind === "pi.assistant");
    expect(entries.length).toBe(1);
    await chatted.harness.close(context);
  });

  test("a run stopped before any piece of its answer was stored still records the attempt", async () => {
    const held = Promise.withResolvers<void>();
    // A long pause between pieces: nothing is stored before the stop.
    const { harness, root } = await chat([{ usage: { input: 1_000, output: 0, total: 1 }, held: held.promise }], { progress: { partialIntervalMs: 60_000, persistWithinMs: 60_000 } });
    const submitted = await root.submit({ type: "input", content: "hi" }, context);
    for (let tries = 0; tries < 400 && (await harness.snapshot(LiveDoc, root.id, context))?.generation === undefined; tries += 1) await Bun.sleep(5);
    await root.abort(context);
    await submitted.wait(context);
    expect(counts((await ledger(harness, root))["conn:1/m"])).toEqual([1_000, 0, 1]);
    await harness.close(context);
  });
});

describe("the marks", () => {
  test("the calls no price was known for are counted, and a bucket with none has no count", async () => {
    const marked = await chat([{ calls: ["echo"], usage: { input: 10, output: 1, unpriced: true } }, { text: "a", usage: { input: 20, output: 1, unpriced: true } }], {}, undefined, {
      name: "tools",
      tools: [{ name: "echo", description: "echo", parameters: { type: "object" }, replay: "safe", execute: async () => ({ output: [{ type: "text", text: "e" }] }) }],
    });
    await (await marked.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect((await ledger(marked.harness, marked.root))["conn:1/m"]?.cost.unpriced).toBe(2);
    await marked.harness.close(context);
    const plain = await chat([{ text: "a", usage: { input: 20, output: 1, total: 1 } }]);
    await (await plain.root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect((await ledger(plain.harness, plain.root))["conn:1/m"]?.cost).not.toHaveProperty("unpriced");
    await plain.harness.close(context);
  });

  test("a provider's own total holds for a bucket only while every call in it has one", async () => {
    const bucket = async (billed: boolean[]) => {
      const { harness, root } = await chat(billed.map((one) => ({ text: "a", usage: { input: 10, output: 1, total: 1, ...(one ? { billed: true as const } : {}) } })));
      for (const _ of billed) await (await root.submit({ type: "input", content: "hi" }, context)).wait(context);
      const cost = (await ledger(harness, root))["conn:1/m"]?.cost;
      await harness.close(context);
      return cost?.totalFromProvider;
    };
    expect(await bucket([true, false])).toBeUndefined();
    expect(await bucket([false, true])).toBeUndefined();
    expect(await bucket([true, true])).toBe(true);
  });
});

describe("the writers", () => {
  test("an application records a request no generation made in a conversation's ledger in Pi's own shape", async () => {
    const { harness, root } = await chat([{ text: "a", usage: { input: 10, output: 1, total: 1 } }]);
    await (await root.submit({ type: "input", content: "hi" }, context)).wait(context);
    const read = usageOf({ input: 0, output: 1, total: 0.5 });
    read.cacheRead = 4_000;
    await harness.commit((tx) => recordUsage(tx, root.id, "models", "conn:1/m", read), context);
    expect((await ledger(harness, root))["conn:1/m"]).toMatchObject({ input: 10, cacheRead: 4_000, output: 2, cost: { total: 1.5 } });
    const sum = usageOf({ input: 1, output: 1, total: 1, billed: true });
    addUsage(sum, usageOf({ input: 2, output: 2, total: 2, unpriced: true }));
    expect([sum.input, sum.cost.total, sum.cost.unpriced, sum.cost.totalFromProvider]).toEqual([3, 3, 1, undefined]);
    await harness.close(context);
  });
});
