// The input this repository's patch gives Pi Durable 1.10.0 (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`) that
// starts no run of its own (`startsRun: false`): queued idle or busy, placed only with an input that starts a run, or by
// a continue. Tested as Pi tests its inbox (a faux provider, a Harness on memory storage, the inbox and the requests read
// back), so that a move of the pin that loses a hunk of the patch fails here. Every text is invented.
import { describe, expect, test } from "bun:test";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, type Message } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, GenerationTask, Harness, hook, InboxDoc, LiveDoc, MemoryStorage, type Registry, type SettledSubmissionRecord } from "@earendil-works/pi-durable";

/** The text of a user message. */
function textOf(message: Message): string {
  if (message.role !== "user") return "";
  return typeof message.content === "string" ? message.content : message.content.map((part) => ("text" in part ? part.text : "")).join("");
}

/** A chat on a faux model, each request's user messages kept; the first answer is held until `release` where `held`. */
async function chat(registry: Registry = createRegistry(), held = false) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const requests: string[][] = [];
  const { promise: released, resolve: release } = Promise.withResolvers<void>();
  const { promise: reached, resolve: reach } = Promise.withResolvers<void>();
  let n = 0;
  const step = async (request: { messages: Message[] }) => {
    n += 1;
    requests.push(request.messages.filter((message) => message.role === "user").map(textOf));
    if (held && n === 1) {
      reach();
      await released;
    }
    return fauxAssistantMessage(`answer ${n}`);
  };
  faux.setResponses(Array(6).fill(step) as never);
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings: { steeringMode: "all", followUpMode: "all" } }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  return { harness, root, requests, release, reached };
}

/** Lets the scheduler run what it can now. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/** The answer entry a settled input was answered with, or why it was not. */
function answerOf(settled: SettledSubmissionRecord): number | string {
  return settled.status === "done" && settled.type !== "write" ? settled.answer : settled.status === "unanswered" ? settled.reason : "";
}

describe("startsRun: false", () => {
  test("is queued in an idle conversation and starts nothing", async () => {
    const { harness, root, requests } = await chat();
    const note = await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    await settle();
    expect((await note.status(context)).status).toBe("queued");
    expect(requests).toHaveLength(0);
    expect((await harness.snapshot(LiveDoc, root.id, context))?.run).toBeUndefined();
    expect((await harness.snapshot(InboxDoc, root.id, context))?.items.map((item) => [item.mode, "startsRun" in item ? item.startsRun : undefined])).toEqual([["followUp", false]]);
    expect(harness.wake().active).toBe(false);
    await harness.close(context);
  });

  test("is placed before the next input that starts a run, both answered by that run's one answer", async () => {
    const { harness, root, requests } = await chat();
    const note = await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    const words = await root.submit({ type: "input", content: "light the lamp" }, context);
    const [a, b] = [await note.wait(context), await words.wait(context)];
    expect(requests).toEqual([["the oil came", "light the lamp"]]);
    expect(answerOf(a)).toBe(answerOf(b));
    await harness.close(context);
  });

  test("queued while a run works, is not placed when that run answers, and starts no run of its own", async () => {
    const { harness, root, requests, release, reached } = await chat(createRegistry(), true);
    const words = await root.submit({ type: "input", content: "light the lamp" }, context);
    await reached;
    const note = await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    release();
    await words.wait(context);
    await root.waitForIdle(context);
    expect(requests).toEqual([["light the lamp"]]);
    expect((await note.status(context)).status).toBe("queued");
    expect((await harness.snapshot(LiveDoc, root.id, context))?.run).toBeUndefined();
    await harness.close(context);
  });

  test("queued while a run works, rides with a follow-up queued after it into the next run, in the order queued", async () => {
    const { harness, root, requests, release, reached } = await chat(createRegistry(), true);
    await root.submit({ type: "input", content: "light the lamp" }, context);
    await reached;
    const note = await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    const next = await root.submit({ type: "input", content: "trim the wick" }, context);
    release();
    const [a, b] = [await note.wait(context), await next.wait(context)];
    expect(requests).toEqual([["light the lamp"], ["light the lamp", "the oil came", "trim the wick"]]);
    expect(answerOf(a)).toBe(answerOf(b));
    await harness.close(context);
  });

  test("queued after the follow-up a run answers with, waits for the run after that", async () => {
    const { harness, root, requests, release, reached } = await chat(createRegistry(), true);
    await root.submit({ type: "input", content: "light the lamp" }, context);
    await reached;
    const next = await root.submit({ type: "input", content: "trim the wick" }, context);
    const note = await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    release();
    await next.wait(context);
    await root.waitForIdle(context);
    expect(requests).toEqual([["light the lamp"], ["light the lamp", "trim the wick"]]);
    expect((await note.status(context)).status).toBe("queued");
    await harness.close(context);
  });

  test("is placed by a continue, which starts a run for its own reason", async () => {
    const { harness, root, requests } = await chat();
    await (await root.submit({ type: "input", content: "light the lamp" }, context)).wait(context);
    const note = await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    const resumed = await root.submit({ type: "continue" }, context);
    const [a, b] = [await note.wait(context), await resumed.wait(context)];
    expect(requests.at(-1)).toEqual(["light the lamp", "the oil came"]);
    expect(answerOf(a)).toBe(answerOf(b));
    await harness.close(context);
  });

  test("does not keep an answer's onYield continuation from being taken", async () => {
    let continued = 0;
    const registry = createRegistry();
    registry.install(defineExtension({ name: "go-on", hooks: [hook(GenerationTask, { onYield: () => (continued++ === 0 ? { kind: "continue", continue: "and once more" } : undefined) })] }));
    const { harness, root, requests, release, reached } = await chat(registry, true);
    const words = await root.submit({ type: "input", content: "light the lamp" }, context);
    await reached;
    await root.submit({ type: "input", content: "the oil came", startsRun: false }, context);
    release();
    await words.wait(context);
    expect(requests).toEqual([["light the lamp"], ["light the lamp", "and once more"]]);
    await harness.close(context);
  });

  test("takes no whenBusy but followUp, and no whenIdle", async () => {
    const { harness, root } = await chat();
    await expect(root.submit({ type: "input", content: "now", startsRun: false, whenBusy: "steer" } as never, context)).rejects.toThrow(TypeError);
    await expect(root.submit({ type: "input", content: "now", startsRun: false, whenIdle: "reject" } as never, context)).rejects.toThrow(TypeError);
    await harness.close(context);
  });
});
