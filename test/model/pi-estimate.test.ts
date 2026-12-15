// What this repository's patch gives pi-ai 1.10.0's estimate and its fitting of a reply's room
// (`patches/@earendil-works%2Fpi-ai@1.10.0.patch`, 4.86): the characters to a token and an image's characters, or its
// tokens, as options, a model's own (`Model.estimate`), the characters a message is estimated from
// (`estimateMessageChars`), the tokens of a number of characters (`estimateCharsTokens`), and the margins of a reply's
// room and the tokens left for an answer beside its thinking as options of a request. With none given, every number is
// pi-ai's as before. Tested as pi-ai tests them, so that a move of the pin that loses a hunk fails here. Every text is
// invented.
import { describe, expect, test } from "bun:test";
import { type Api, type AssistantMessage, type Message, type Model, normalizeContext, type SimpleStreamOptions, type Tool, type TranscriptContext } from "@earendil-works/pi-ai";
import { streamSimple as anthropicSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as bedrockSimple } from "@earendil-works/pi-ai/api/bedrock-converse-stream";
import { streamSimple as completionsSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { adjustMaxTokensForThinking, buildBaseOptions, clampMaxTokensToContext, clampThinkingBudgetToAnswerRoom, DEFAULT_CONTEXT_MARGIN } from "@earendil-works/pi-ai/api/simple-options";
import { DEFAULT_CHARS_PER_TOKEN, DEFAULT_IMAGE_CHARS, estimateCharsTokens, estimateContextTokens, estimateMessageChars, estimateMessageTokens, estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";

const TOOL: Tool = { name: "note", description: "Fixture: notes a line.", parameters: { type: "object", properties: { line: { type: "string" } }, required: ["line"] } as never };
const USER: Message = { role: "user", content: [{ type: "text", text: "a".repeat(35) }, { type: "image", data: "", mimeType: "image/png" }], timestamp: 1 };
const SYSTEM: Message = { role: "system", content: "s".repeat(70), toolsAdded: [TOOL], timestamp: 1 } as Message;
const ANSWER: Message = { role: "assistant", content: [{ type: "text", text: "t".repeat(7) }, { type: "thinking", thinking: "h".repeat(7) }, { type: "toolCall", id: "c-1", name: "note", arguments: { line: "x" } }], api: "fixture", provider: "fixture", model: "m", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse", timestamp: 1 } as AssistantMessage;

function model(api: Api, extra: Partial<Model<Api>> = {}): Model<Api> {
  return { id: "fixture-model", name: "Fixture", api, provider: "fixture", baseUrl: "http://127.0.0.1:9/v1", reasoning: true, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100_000, maxTokens: 50_000, ...extra } as Model<Api>;
}

/** The body a stream function builds for `context` under `options`, taken in `onPayload` before anything is sent. */
async function payloadOf(stream: (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => { result(): Promise<unknown> }, on: Model<Api>, context: TranscriptContext, options: SimpleStreamOptions): Promise<Record<string, unknown>> {
  let taken: Record<string, unknown> | undefined;
  await stream(on, context, {
    ...options,
    apiKey: "fixture-key",
    onPayload: (payload) => {
      taken = payload as Record<string, unknown>;
      throw new Error("Fixture: taken before sending.");
    },
  }).result();
  if (taken === undefined) throw new Error("No body was built.");
  return taken;
}

describe("the estimate", () => {
  test("with no options, every count is pi-ai's as before: 3.5 characters a token, an image 4,800 characters", () => {
    expect([DEFAULT_CHARS_PER_TOKEN, DEFAULT_IMAGE_CHARS]).toEqual([3.5, 4800]);
    expect(estimateTextTokens("a".repeat(35))).toBe(10);
    expect(estimateMessageTokens(USER)).toBe(Math.ceil((35 + 4800) / 3.5));
    const tools = JSON.stringify([TOOL]).length;
    expect(estimateMessageTokens(SYSTEM)).toBe(20 + Math.ceil(tools / 3.5));
    expect(estimateMessageTokens(ANSWER)).toBe(Math.ceil((7 + 7 + "note".length + JSON.stringify({ line: "x" }).length) / 3.5));
  });

  test("a message's characters, and its tokens at the characters to a token and the image's characters given", () => {
    const options = { charsPerToken: 2, imageChars: 100 };
    expect(estimateMessageChars(USER, options)).toBe(135);
    expect(estimateMessageTokens(USER, options)).toBe(Math.ceil(135 / 2));
    expect(estimateMessageChars(SYSTEM)).toBe(70 + JSON.stringify([TOOL]).length);
    expect(estimateMessageChars(ANSWER)).toBe(7 + 7 + "note".length + JSON.stringify({ line: "x" }).length);
    expect(estimateTextTokens("a".repeat(35), { charsPerToken: 7 })).toBe(5);
    // A value out of range takes the default.
    expect(estimateTextTokens("a".repeat(35), { charsPerToken: 0 })).toBe(10);
    expect(estimateMessageChars(USER, { imageChars: -1 })).toBe(35 + 4800);
  });

  test("a context's estimate takes the newest answer's usage and counts what follows at the options given", () => {
    const answered = { ...ANSWER, usage: { ...ANSWER.usage, input: 900, totalTokens: 900 } } as AssistantMessage;
    const after: Message = { role: "user", content: "b".repeat(40), timestamp: 2 };
    expect(estimateContextTokens([USER, answered, after], { charsPerToken: 4 }).tokens).toBe(900 + 10);
    expect(estimateContextTokens([USER, answered, after]).tokens).toBe(900 + Math.ceil(40 / 3.5));
  });

  test("an image given in tokens counts exactly those tokens beside its message's text, at every characters to a token; the characters of a message still count it as its characters", () => {
    const two: Message = { role: "toolResult", toolCallId: "c-1", toolName: "note", content: [{ type: "image", data: "", mimeType: "image/png" }, { type: "text", text: "a".repeat(35) }, { type: "image", data: "", mimeType: "image/png" }], isError: false, timestamp: 1 } as Message;
    // Ratios a connection's reports could give, where an image's characters at that ratio come back one token over.
    for (const charsPerToken of [1000 / 301, 3134 / 997, 7111 / 4093, 2.5, 3.2, 7]) {
      expect(estimateMessageTokens(USER, { charsPerToken, imageTokens: 1372 })).toBe(Math.ceil(35 / charsPerToken) + 1372);
      expect(estimateMessageTokens(two, { charsPerToken, imageTokens: 1372 })).toBe(Math.ceil(35 / charsPerToken) + 2 * 1372);
    }
    expect(estimateMessageTokens(USER, { charsPerToken: 1000 / 301, imageTokens: 0 })).toBe(11);
    // It stands over the image's characters; one not a whole number of 0 or more is passed over for them.
    expect(estimateMessageTokens(USER, { charsPerToken: 5, imageChars: 100, imageTokens: 7 })).toBe(7 + 7);
    expect(estimateMessageTokens(USER, { charsPerToken: 5, imageChars: 100, imageTokens: 1.5 })).toBe(Math.ceil(135 / 5));
    expect(estimateMessageChars(USER, { imageChars: 100, imageTokens: 7 })).toBe(135);
    // A context's estimate counts what follows the newest usage the same way.
    expect(estimateContextTokens([USER], { charsPerToken: 3134 / 997, imageTokens: 1372 }).tokens).toBe(Math.ceil(35 / (3134 / 997)) + 1372);
  });

  test("with no image tokens given, a message with images counts number for number as before: its text and its images' characters together, rounded up once", () => {
    const result: Message = { role: "toolResult", toolCallId: "c-1", toolName: "note", content: [{ type: "text", text: "a".repeat(35) }, { type: "image", data: "", mimeType: "image/png" }, { type: "image", data: "", mimeType: "image/png" }], isError: false, timestamp: 1 } as Message;
    for (const charsPerToken of [undefined, 1000 / 301, 3134 / 997, 2.5, 3.2]) {
      const r = charsPerToken ?? 3.5;
      for (const imageChars of [undefined, 0, 1372 * r, 100]) {
        const each = imageChars ?? 4800;
        const options = { ...(charsPerToken !== undefined ? { charsPerToken } : {}), ...(imageChars !== undefined ? { imageChars } : {}) };
        expect(estimateMessageTokens(USER, options)).toBe(Math.ceil((35 + each) / r));
        expect(estimateMessageTokens(result, options)).toBe(Math.ceil((35 + 2 * each) / r));
        expect(estimateContextTokens([USER, result], options).tokens).toBe(Math.ceil((35 + each) / r) + Math.ceil((35 + 2 * each) / r));
      }
    }
  });

  test("the tokens of a number of characters are a text's of that length", () => {
    for (const chars of [0, 1, 35, 4801]) {
      expect(estimateCharsTokens(chars)).toBe(estimateTextTokens("a".repeat(chars)));
      expect(estimateCharsTokens(chars, { charsPerToken: 3134 / 997 })).toBe(estimateTextTokens("a".repeat(chars), { charsPerToken: 3134 / 997 }));
    }
  });
});

describe("a reply's room", () => {
  // 35,000 characters: 10,000 tokens at 3.5.
  const context = normalizeContext({ messages: [{ role: "user", content: "c".repeat(35_000), timestamp: 1 }] });

  test("with no margin given, as before; with one, its numbers; with the model's estimate, its count", () => {
    expect(DEFAULT_CONTEXT_MARGIN).toEqual({ tokens: 4096, share: 0.15, leastReply: 32768 });
    // 100,000 less 10,000 less max(4,096, 1,500): the room is past the reply asked for, which stands.
    expect(clampMaxTokensToContext(model("anthropic-messages"), context, 50_000)).toBe(50_000);
    expect(clampMaxTokensToContext(model("anthropic-messages"), context, 90_000)).toBe(100_000 - 10_000 - 4096);
    // A share of a half keeps 5,000 tokens.
    expect(clampMaxTokensToContext(model("anthropic-messages"), context, 90_000, { share: 0.5 })).toBe(100_000 - 10_000 - 5000);
    // Where the share's margin leaves less than the least reply, only the fixed margin is kept and the reply is capped at the least.
    const small = model("anthropic-messages", { contextWindow: 20_000 });
    expect(clampMaxTokensToContext(small, context, 90_000)).toBe(20_000 - 10_000 - 4096);
    expect(clampMaxTokensToContext(small, context, 90_000, { tokens: 1000, leastReply: 2000 })).toBe(20_000 - 10_000 - 1500);
    expect(clampMaxTokensToContext(small, context, 90_000, { tokens: 1000, share: 0.5, leastReply: 8000 })).toBe(8000);
    // At 7 characters a token the input is 5,000 tokens.
    expect(clampMaxTokensToContext(model("anthropic-messages", { estimate: { charsPerToken: 7 } }), context, 95_000)).toBe(100_000 - 5000 - 4096);
  });

  test("the tokens left for an answer beside its thinking: 1,024 as before, or as given", () => {
    expect(clampThinkingBudgetToAnswerRoom(5000, 4000)).toBe(4000 - 1024);
    expect(clampThinkingBudgetToAnswerRoom(5000, 4000, 500)).toBe(3500);
    expect(adjustMaxTokensForThinking(undefined, 3000, "high")).toEqual({ maxTokens: 3000, thinkingBudget: 3000 - 1024 });
    expect(adjustMaxTokensForThinking(undefined, 3000, "high", undefined, 100)).toEqual({ maxTokens: 3000, thinkingBudget: 2900 });
  });

  test("a request's options carry both: the base options fit the room by the margin given and pass the answer's tokens on", () => {
    const base = buildBaseOptions(model("anthropic-messages"), context, { maxTokens: 90_000, contextMargin: { share: 0.5 }, minAnswerTokens: 300 });
    expect(base.maxTokens).toBe(100_000 - 10_000 - 5000);
    expect(base.minAnswerTokens).toBe(300);
  });

  test("on Anthropic's, Bedrock's and a chat-completions server's requests", async () => {
    const short = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 1 }] });
    const anthropic = await payloadOf(anthropicSimple as never, model("anthropic-messages", { maxTokens: 3000, contextWindow: 200_000 }), short, { reasoning: "high", minAnswerTokens: 100 });
    expect(anthropic["max_tokens"]).toBe(3000);
    expect(JSON.stringify(anthropic["thinking"])).toContain('"budget_tokens":2900');
    const zero = await payloadOf(anthropicSimple as never, model("anthropic-messages"), short, { reasoning: "high", thinkingBudgets: { high: 0 } });
    expect(zero["thinking"]).toMatchObject({ budget_tokens: 0 });
    const fitted = await payloadOf(anthropicSimple as never, model("anthropic-messages", { contextWindow: 40_000 }), context, { reasoning: "low", contextMargin: { tokens: 0, share: 0, leastReply: 0 } });
    expect(fitted["max_tokens"]).toBe(40_000 - 10_000);

    const bedrock = await payloadOf(bedrockSimple as never, model("bedrock-converse-stream", { id: "anthropic.claude-sonnet-4-5", maxTokens: 3000, contextWindow: 200_000 }), short, { reasoning: "high", minAnswerTokens: 100 });
    expect(JSON.stringify(bedrock)).toContain('"budget_tokens":2900');

    const chat = model("openai-completions", { maxTokens: 3000, compat: { thinkingFormat: "qwen-chat-template", supportsThinkingTokenBudget: true } as never });
    const completions = await payloadOf(completionsSimple as never, chat, short, { reasoning: "high", minAnswerTokens: 100 });
    expect(JSON.stringify(completions)).toContain("2900");
  });
});
