// What this repository's patch gives Pi Durable 1.10.0's compaction (`patches/@earendil-works%2Fpi-durable@1.10.0.patch`,
// 4.86): the hook for a failed attempt is asked before an overflow compacts, with whether a compaction would take it
// (`compactable`), and may ask for a compaction itself (`compact`), after its delay, as many times as it asks, one it
// asked for that places nothing letting the attempt go; a `beforeCompact` hook's summary may give the messages its entry
// contributes and data kept on it; and the threshold and the cut estimate as the model's `estimate` says. With no hook
// and no option, Pi compacts as before. Tested as Pi tests its generation (a faux provider, a Harness on memory
// storage, the run's entries read back), so that a move of the pin that loses a hunk fails here. Every text is invented.
import { describe, expect, test } from "bun:test";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { type AssistantMessage, createModels, fauxAssistantMessage, fauxProvider, type Message, type UserMessage } from "@earendil-works/pi-ai";
import { CompactionTask, type Conversation, createRegistry, defineExtension, type FailedAttempt, GenerationTask, Harness, type HarnessSettings, hook, MemoryStorage, type RetryDecision } from "@earendil-works/pi-durable";

const OVERFLOW = fauxAssistantMessage([], { stopReason: "error", errorMessage: "prompt is too long: 33037 tokens > 32000 maximum" });
/** Pi's own framing of a summary, which a hook's own messages replace. */
const FRAMING = "The conversation history before this point was compacted into the following summary";
const COMPACTING: HarnessSettings = { retry: { enabled: false }, compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 10, backgroundTokens: 0 } };

type Summary = { kind: "decline" } | { kind: "summary"; summary: string; model?: Message[]; data?: Record<string, string> } | undefined;

/** A chat on a faux model of a 4,000-token window, with the hooks given, every failure and compaction they were asked about kept. */
async function chat(hooks: { decide?: (failure: FailedAttempt) => RetryDecision | undefined; compact?: () => Summary }, settings: HarnessSettings = COMPACTING) {
  const faux = fauxProvider({ models: [{ id: "faux-1", contextWindow: 4_000, maxTokens: 500 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const asked: FailedAttempt[] = [];
  const compactions: { reason: string; at: number }[] = [];
  const decide = hooks.decide;
  const compact = hooks.compact;
  registry.install(
    defineExtension({
      name: "policy",
      hooks: [
        ...(decide === undefined ? [] : [hook(GenerationTask, { onFailedAttempt: async (failure) => (asked.push(failure), decide(failure)) })]),
        ...(compact === undefined ? [] : [hook(CompactionTask, { beforeCompact: async (compaction) => (compactions.push({ reason: compaction.reason, at: Date.now() }), compact()) })]),
      ],
    }),
  );
  const harness = await Harness.open(new MemoryStorage(), { models, registry, settings }, context);
  const root = await harness.root(context, { agent: { model: { provider: "faux", modelId: "faux-1" } } });
  harness.resume();
  return { faux, harness, root, asked, compactions };
}

/** Raw entries of a conversation, oldest first. */
async function allEntries(conversation: Conversation) {
  const page = await conversation.entries({}, 1000, undefined, context);
  return [...page.items].reverse();
}

/** Sends `text` and waits for its settling. */
async function said(root: Conversation, text: string) {
  return (await root.submit({ type: "input", content: text }, context)).wait(context);
}

/** Every request's messages as text, so that what each carried can be read. */
function recording(answer: AssistantMessage, requests: string[]) {
  return (request: { messages: readonly Message[] }) => {
    requests.push(JSON.stringify(request.messages));
    return answer;
  };
}

describe("compaction with no hook and no option", () => {
  test("an overflow compacts once in Pi's own words and the request goes again; refused again, the run ends on the provider's words", async () => {
    const requests: string[] = [];
    const once = await chat({});
    once.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, fauxAssistantMessage("Summary by Pi's own summarizer."), recording(fauxAssistantMessage("fits"), requests)]);
    expect((await said(once.root, "hello")).status).toBe("done");
    expect((await said(once.root, "x".repeat(300))).status).toBe("done");
    expect(requests[0]).toContain(FRAMING);
    expect((await allEntries(once.root)).filter((entry) => entry.kind === "pi.compaction").map((entry) => entry.data)).toEqual([{ reason: "overflow" }]);
    await once.harness.close(context);

    const twice = await chat({});
    twice.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, fauxAssistantMessage("Summary by Pi's own summarizer."), OVERFLOW, fauxAssistantMessage("never")]);
    expect((await said(twice.root, "hello")).status).toBe("done");
    expect(await said(twice.root, "x".repeat(300))).toMatchObject({ status: "unanswered", reason: "model_error", detail: OVERFLOW.errorMessage });
    await twice.harness.close(context);
  });

  test("the threshold estimates at pi-ai's default characters to a token where the model gives none", async () => {
    const plain = await chat({ compact: () => ({ kind: "summary", summary: "S" }) });
    plain.faux.setResponses([fauxAssistantMessage("first"), fauxAssistantMessage("second")]);
    expect((await said(plain.root, "hello")).status).toBe("done");
    // 2,000 characters are some 572 tokens at 3.5: under 4,000 less 1,000.
    expect((await said(plain.root, "x".repeat(2_000))).status).toBe("done");
    expect(plain.compactions).toEqual([]);
    await plain.harness.close(context);
  });
});

describe("onFailedAttempt before an overflow compacts", () => {
  test("is asked first, with `compactable`, and a retry it gives makes the next attempt with no compaction", async () => {
    const requests: string[] = [];
    const c = await chat({ decide: () => ({ retry: true, delayMs: 0 }), compact: () => ({ kind: "summary", summary: "never" }) });
    c.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, recording(fauxAssistantMessage("fits"), requests)]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect((await said(c.root, "x".repeat(300))).status).toBe("done");
    expect(c.asked.map((failure) => [failure.attempt, failure.overflow, failure.compactable])).toEqual([[1, true, true]]);
    expect(c.compactions).toEqual([]);
    expect(requests[0]).not.toContain(FRAMING);
    await c.harness.close(context);
  });

  test("`compact` compacts at once and goes on; asked again after one ran, it compacts again, one with nothing left to cut letting the attempt go", async () => {
    const c = await chat({ decide: () => ({ retry: true, delayMs: 0, compact: true }), compact: () => ({ kind: "summary", summary: "Fixture summary." }) });
    c.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, OVERFLOW, fauxAssistantMessage("fits")]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect((await said(c.root, "x".repeat(300))).status).toBe("done");
    // The first compaction summarized all but the newest input, so the second finds nothing to cut and is never shown to the hook.
    expect(c.asked.map((failure) => [failure.attempt, failure.compactable])).toEqual([[1, true], [2, false]]);
    expect(c.compactions.map((one) => one.reason)).toEqual(["overflow"]);
    expect((await allEntries(c.root)).filter((entry) => entry.kind === "pi.compaction")).toHaveLength(1);
    await c.harness.close(context);
  });

  test("`compact` after a delay compacts once the delay is over", async () => {
    // A real delay on purpose: the sleep is Pi's own, on its default timer, which this test holds to the hook's number.
    const failedAt: number[] = [];
    const c = await chat({ decide: () => (failedAt.push(Date.now()), { retry: true, delayMs: 40, compact: true }), compact: () => ({ kind: "summary", summary: "Fixture summary." }) });
    c.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, fauxAssistantMessage("fits")]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect((await said(c.root, "x".repeat(300))).status).toBe("done");
    expect(c.compactions).toHaveLength(1);
    expect(c.compactions[0]!.at - failedAt[0]!).toBeGreaterThanOrEqual(40);
    await c.harness.close(context);
  });

  test("a compaction it asked for that is declined lets the attempt go, where Pi's own would end the run", async () => {
    const c = await chat({ decide: () => ({ retry: true, delayMs: 0, compact: true }), compact: () => ({ kind: "decline" }) });
    c.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, fauxAssistantMessage("fits")]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect((await said(c.root, "x".repeat(300))).status).toBe("done");
    expect(c.compactions).toHaveLength(1);
    expect((await allEntries(c.root)).some((entry) => entry.kind === "pi.compaction")).toBe(false);
    await c.harness.close(context);
  });

  test("a compaction it asked for that fails ends the run on the provider's words", async () => {
    const c = await chat({ decide: () => ({ retry: true, delayMs: 0, compact: true }), compact: () => undefined });
    c.faux.setResponses([fauxAssistantMessage("first"), OVERFLOW, fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request" }), fauxAssistantMessage("never")]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect(await said(c.root, "x".repeat(300))).toMatchObject({ status: "unanswered", reason: "model_error", detail: OVERFLOW.errorMessage });
    await c.harness.close(context);
  });
});

describe("beforeCompact's summary and the model's estimate", () => {
  test("at the threshold the model's characters to a token decide; the summary entry holds the hook's own messages and data, its reason Pi's", async () => {
    const own: UserMessage = { role: "user", content: [{ type: "text", text: "# Earlier, in short\n\nFixture summary." }], timestamp: 1 };
    const requests: string[] = [];
    const c = await chat({ compact: () => ({ kind: "summary", summary: "Fixture summary.", model: [own], data: { of: "run", reason: "mine" } }) });
    // At 0.5 characters a token, 2,000 characters are 4,000 tokens: past 4,000 less 1,000.
    c.faux.getModel("faux-1")!.estimate = { charsPerToken: 0.5 };
    c.faux.setResponses([fauxAssistantMessage("first"), recording(fauxAssistantMessage("second"), requests)]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect((await said(c.root, "x".repeat(2_000))).status).toBe("done");
    expect(c.compactions.map((one) => one.reason)).toEqual(["threshold"]);
    const entry = (await allEntries(c.root)).find((one) => one.kind === "pi.compaction")!;
    expect(entry.model).toEqual([own]);
    expect(entry.data).toEqual({ of: "run", reason: "threshold" });
    expect(requests[0]).toContain("# Earlier, in short");
    expect(requests[0]).not.toContain(FRAMING);
    await c.harness.close(context);
  });

  test("a summary given with no messages is laid in Pi's own framing, as before", async () => {
    const requests: string[] = [];
    const c = await chat({ compact: () => ({ kind: "summary", summary: "Fixture summary." }) });
    c.faux.getModel("faux-1")!.estimate = { charsPerToken: 0.5 };
    c.faux.setResponses([fauxAssistantMessage("first"), recording(fauxAssistantMessage("second"), requests)]);
    expect((await said(c.root, "hello")).status).toBe("done");
    expect((await said(c.root, "x".repeat(2_000))).status).toBe("done");
    expect(requests[0]).toContain(JSON.stringify(`${FRAMING}:\n\n<summary>\nFixture summary.\n</summary>`).slice(1, -1));
    expect((await allEntries(c.root)).find((one) => one.kind === "pi.compaction")!.data).toEqual({ reason: "threshold" });
    await c.harness.close(context);
  });
});
