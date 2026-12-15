// The hook this repository's patch gives Pi Durable 1.10.0 (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`):
// the generation's `onFailedAttempt`, asked about every failed attempt before Pi's own retry policy, an overflow before
// it compacts (`pi-compaction.test.ts` holds that part), whose answer makes the next attempt after its delay and under
// its input, or ends the run. Tested as Pi tests its generation
// (a faux provider, a Harness on memory storage, the run's entries read back), so that a move of the pin that loses
// a hunk of the patch fails here. A request the host died during is held through a real restart: the storage stops
// answering under a generation that is streaming, as a process that dies does, and a new Harness opens it. Every text is
// invented.
import { describe, expect, test } from "bun:test";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type AssistantMessage, createModels, fauxAssistantMessage, fauxProvider, type Message } from "@earendil-works/pi-ai";
import { type Conversation, createRegistry, defineExtension, type FailedAttempt, GenerationTask, Harness, type HarnessSettings, hook, LiveDoc, MemoryStorage, type RetryDecision, type Storage } from "@earendil-works/pi-durable";

const ERROR_503 = fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 Service Unavailable" });
const INVALID = fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request" });

/** A chat on a faux model, with the `onFailedAttempt` hook given (none: no extension), every failure it was asked about kept. */
async function chat(decide: ((failure: FailedAttempt) => RetryDecision | undefined | Promise<RetryDecision | undefined>) | undefined, settings: HarnessSettings = {}) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const asked: FailedAttempt[] = [];
  if (decide !== undefined) {
    registry.install(defineExtension({ name: "policy", hooks: [hook(GenerationTask, { onFailedAttempt: async (failure) => { asked.push(failure); return decide(failure); } })] }));
  }
  const reports: unknown[] = [];
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings, onReport: ({ error }) => reports.push(error) }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  return { faux, harness, root, asked, reports };
}

/** Raw entries of a conversation, oldest first. */
async function allEntries(conversation: Conversation) {
  const page = await conversation.entries({}, 1000, undefined, context);
  return [...page.items].reverse();
}

describe("onFailedAttempt", () => {
  test("leaves Pi's policy in force when no hook answers", async () => {
    const { faux, harness, root, asked } = await chat(() => undefined, { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } });
    faux.setResponses([ERROR_503, fauxAssistantMessage("recovered")]);
    harness.resume();
    const settled = await (await root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(settled.status).toBe("done");
    expect(asked.map((failure) => [failure.attempt, failure.message?.errorMessage, failure.overflow])).toEqual([[1, "503 Service Unavailable", false]]);
    expect((await allEntries(root)).map((entry) => entry.kind)).toEqual(["pi.user", "pi.assistant", "pi.assistant"]);
    await harness.close(context);
  });

  test("makes another attempt Pi's policy would not, after the hook's delay, under the hook's input", async () => {
    // A real delay on purpose: the sleep is Pi's own, on its default timer, which this test holds to the hook's number.
    const { faux, harness, root } = await chat(() => ({ retry: true, delayMs: 40, input: [{ type: "text", text: "Go on from where it stopped." }] }), { retry: { enabled: false } });
    const sent: { at: number; last: string | undefined }[] = [];
    const record = (answer: AssistantMessage) => (context_: { messages: readonly Message[] }) => {
      const last = context_.messages.at(-1);
      sent.push({ at: Date.now(), last: last?.role === "user" && typeof last.content !== "string" ? last.content.map((part) => (part.type === "text" ? part.text : "")).join("") : typeof last?.content === "string" ? last.content : undefined });
      return answer;
    };
    faux.setResponses([record(INVALID), record(fauxAssistantMessage("answered"))]);
    harness.resume();
    const settled = await (await root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(settled.status).toBe("done");
    expect(sent.map((one) => one.last)).toEqual(["hi", "Go on from where it stopped."]);
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(40);
    const entries = await allEntries(root);
    expect(entries.map((entry) => entry.kind)).toEqual(["pi.user", "pi.assistant", "pi.user", "pi.assistant"]);
    expect((entries[1]!.model![0] as AssistantMessage).stopReason).toBe("error");
    await harness.close(context);
  });

  test("ends the run at once where the hook says no, though Pi's policy would try again", async () => {
    const { faux, harness, root } = await chat(() => ({ retry: false }), { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } });
    faux.setResponses([ERROR_503, fauxAssistantMessage("never")]);
    harness.resume();
    const settled = await (await root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(settled).toMatchObject({ status: "unanswered", reason: "model_error", detail: "503 Service Unavailable" });
    expect(faux.state.callCount).toBe(1);
    await harness.close(context);
  });

  test("is asked about an answer its provider ended as aborted while the run was not, and can try it again", async () => {
    const { faux, harness, root, asked } = await chat((failure) => (failure.attempt === 1 ? { retry: true, delayMs: 0 } : undefined), { retry: { enabled: false } });
    faux.setResponses([fauxAssistantMessage("cut", { stopReason: "aborted" }), fauxAssistantMessage("answered")]);
    harness.resume();
    const settled = await (await root.submit({ type: "input", content: "hi" }, context)).wait(context);
    expect(settled.status).toBe("done");
    expect(asked.map((failure) => failure.message?.stopReason)).toEqual(["aborted"]);
    await harness.close(context);
  });

  test("is asked about an overflow that compaction cannot take, saying so, and Pi's policy never retries one", async () => {
    const overflow = fauxAssistantMessage([], { stopReason: "error", errorMessage: "prompt is too long: 33037 tokens > 32000 maximum" });
    const asked = await chat(() => ({ retry: true, delayMs: 0 }), { retry: { enabled: false }, compaction: { enabled: false } });
    asked.faux.setResponses([overflow, fauxAssistantMessage("fits")]);
    asked.harness.resume();
    expect((await (await asked.root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("done");
    expect(asked.asked.map((failure) => [failure.overflow, failure.compactable])).toEqual([[true, false]]);
    await asked.harness.close(context);

    const policy = await chat(undefined, { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 }, compaction: { enabled: false } });
    policy.faux.setResponses([overflow, fauxAssistantMessage("never")]);
    policy.harness.resume();
    expect((await (await policy.root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("unanswered");
    expect(policy.faux.state.callCount).toBe(1);
    await policy.harness.close(context);
  });

  test("takes a delay that is no finite number of 0 or more as no answer, and reports it", async () => {
    const { faux, harness, root, reports } = await chat(() => ({ retry: true, delayMs: Number.NaN }), { retry: { enabled: false } });
    faux.setResponses([ERROR_503, fauxAssistantMessage("never")]);
    harness.resume();
    expect((await (await root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("unanswered");
    expect(reports.some((error) => error instanceof RangeError && error.message.includes("onFailedAttempt"))).toBe(true);
    await harness.close(context);
  });

  test("keeps the backoff the hook asked for durably, in the live document, as Pi's own", async () => {
    const retry = { at: 321, error: "503" };
    const migrated = LiveDoc.definition.migrate?.({ generation: { attempt: 2, retry }, compactions: [{ retry }] }, 3);
    expect(migrated?.generation?.retry).toEqual({ ...retry, from: 321 });
    expect(migrated?.compactions?.[0]?.retry).toEqual({ ...retry, from: 321 });
    const { faux, harness, root } = await chat(() => ({ retry: true, delayMs: 60_000 }), { retry: { enabled: false } });
    faux.setResponses([ERROR_503, fauxAssistantMessage("never")]);
    harness.resume();
    const submitted = await root.submit({ type: "input", content: "hi" }, context);
    let live = await harness.snapshot(LiveDoc, root.id, context);
    // Pi's own tests wait so for a live state (`waitFor`, test/chat-support.ts): no event says the backoff was committed.
    for (let tries = 0; tries < 200 && live?.generation?.retry === undefined; tries += 1) {
      await Bun.sleep(5);
      live = await harness.snapshot(LiveDoc, root.id, context);
    }
    expect(live?.generation?.retry?.error).toBe("503 Service Unavailable");
    expect((live?.generation?.retry?.at ?? 0) - (live?.generation?.retry?.from ?? 0)).toBe(60_000);
    expect((live?.generation?.retry?.at ?? 0) - Date.now()).toBeGreaterThan(50_000);
    await root.abort(context);
    expect((await submitted.wait(context)).status).toBe("unanswered");
    await harness.close(context);
  });
  test("is asked once about a request the host died during, with `interrupted`, and what it answers is appended before the next attempt", async () => {
    const storage = new MemoryStorage();
    // The first host: its model streams a long answer slowly, each piece stored at once; then it dies, every later call on its storage hanging, so it writes nothing more.
    let dead = false;
    const dying = new Proxy(storage, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => (dead ? new Promise(() => {}) : value.apply(target, args));
      },
    }) as Storage;
    const open = async (store: Storage, decide?: (failure: FailedAttempt) => RetryDecision) => {
      const faux = fauxProvider({ tokensPerSecond: 20, tokenSize: { min: 1, max: 1 } });
      const models = createModels();
      models.setProvider(faux.provider);
      const registry = createRegistry();
      const asked: FailedAttempt[] = [];
      if (decide !== undefined) registry.install(defineExtension({ name: "policy", hooks: [hook(GenerationTask, { onFailedAttempt: (failure) => (asked.push(failure), decide(failure)) })] }));
      const harness = await Harness.open(store, { models, registry, settings: { retry: { enabled: false }, progress: { persistWithinMs: 0 } } }, context);
      const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
      return { faux, harness, root, asked };
    };
    const first = await open(dying, () => ({ retry: false }));
    first.faux.setResponses([fauxAssistantMessage("z".repeat(400))]);
    first.harness.resume();
    const id = (await first.root.submit({ type: "input", content: "hi" }, context)).id;
    // No event says a piece was stored: wait for it as Pi's own tests do (`waitFor`), then let the stored commit land.
    for (let tries = 0; tries < 400 && (await first.harness.snapshot(LiveDoc, first.root.id, context))?.generation?.message === undefined; tries += 1) await Bun.sleep(5);
    await Bun.sleep(50);
    dead = true;

    const second = await open(storage, () => ({ retry: true, delayMs: 0, input: [{ type: "text", text: "Go on from the restart." }] }));
    const sent: (string | undefined)[] = [];
    second.faux.setResponses([
      (request) => {
        const last = request.messages.at(-1);
        sent.push(last?.role === "user" && typeof last.content !== "string" ? last.content.map((part) => (part.type === "text" ? part.text : "")).join("") : undefined);
        return fauxAssistantMessage("answered");
      },
    ]);
    second.harness.resume();
    const settled = await (await second.harness.submission(id, context))!.wait(context);
    expect(settled.status).toBe("done");
    expect(second.asked.map((failure) => [failure.attempt, failure.interrupted, failure.overflow, failure.compactable, failure.message?.stopReason])).toEqual([[1, true, false, false, "aborted"]]);
    expect(first.asked).toEqual([]);
    expect(sent).toEqual(["Go on from the restart."]);
    const entries = await allEntries(second.root);
    expect(entries.map((entry) => entry.kind)).toEqual(["pi.user", "pi.assistant", "pi.user", "pi.assistant"]);
    expect((entries[1]!.model![0] as AssistantMessage).stopReason).toBe("aborted");
    await second.harness.close(context);
  });
});
