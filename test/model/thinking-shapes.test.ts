// The thinking a call asks for, on every shape of body pi-ai makes that carries thinking beside its
// reply's ceiling, read from pi-ai's own body as it is sent: a budget is held back to the room less
// the answer's least (`calls.answerLeastTokens`); where that leaves less than the least room for
// thinking (`calls.thinkingLeastTokens`), the call goes without thinking, nothing else in its body
// asking for it, and the log says so once. Anthropic's own API and Bedrock's are held in
// calls.test.ts and budget-shape.test.ts. Every key and text is invented.
import { afterEach, expect, test } from "bun:test";
import type { ConnectionInput } from "../../src/contract";
import type { Rig } from "./support";
import { bodyOf, call, rig, USER } from "./support";

const KEY = "sk-fixture-0123456789abcdefghijklmnop";
const ASK = [{ role: "user" as const, content: "Where is Ilse?", timestamp: 1 }];
let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** The body a call at high effort, its room `room`, sends on `connection` under `global`, and what the log said of its thinking. */
async function sent(connection: ConnectionInput, room: number, global = ""): Promise<{ body: Record<string, unknown>; warned: number }> {
  const made = rig({ script: () => new Response("{}", { status: 400 }), global });
  r = made;
  const saved = await made.layer.api.save(USER, { ...connection, retries: 0 }, KEY);
  await call(await made.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "high" }), ASK, { reasoning: "high", maxTokens: room, maxRetries: 0 });
  const body = bodyOf(made.sent[0]!) as Record<string, unknown>;
  const warned = made.warnings.filter((warning) => warning.text.startsWith("A call went without thinking")).length;
  await made.done();
  r = undefined;
  return { body, warned };
}

const least = (tokens: number) => `calls:\n  answerLeastTokens: ${tokens}\n`;
/** The least room for thinking set to `tokens`. */
const thinkingLeast = (tokens: number) => `calls:\n  thinkingLeastTokens: ${tokens}\n`;

const GEMINI: ConnectionInput = { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" };
const OPENAI: ConnectionInput = { name: "OpenAI", provider: "openai", auth: "key", model: "gpt-5" };
const MISTRAL: ConnectionInput = { name: "Mistral", provider: "mistral", auth: "key", model: "magistral-medium-latest" };
const CLAUDE: ConnectionInput = { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" };
const ROUTER: ConnectionInput = { name: "Router", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" };

test("Google's: the budget within the ceiling is held back to it less the answer's least, where pi-ai's own would pass it; where that leaves less than the least room for thinking, no thinking", async () => {
  // pi-ai's own for high on this model is 24,576, beside a ceiling of 3,000.
  expect((await sent(GEMINI, 3_000)).body.generationConfig).toEqual({ maxOutputTokens: 3_000, thinkingConfig: { includeThoughts: true, thinkingBudget: 3_000 - 1_024 } });
  expect((await sent(GEMINI, 20_000, least(18_500))).body.generationConfig).toEqual({ maxOutputTokens: 20_000, thinkingConfig: { includeThoughts: true, thinkingBudget: 1_500 } });
  // 476 tokens for thinking: under the least room by default, within it where the least is set to 128.
  const none = await sent(GEMINI, 1_500);
  expect(none.body.generationConfig).toEqual({ maxOutputTokens: 1_500, thinkingConfig: { thinkingBudget: 0 } });
  expect(none.warned).toBe(1);
  expect((await sent(GEMINI, 1_500, thinkingLeast(128))).body.generationConfig).toEqual({ maxOutputTokens: 1_500, thinkingConfig: { includeThoughts: true, thinkingBudget: 476 } });
});

test("an effort beside the ceiling with no budget (OpenAI's Responses, Mistral's, a chat-completions server's, Anthropic's adaptive): sent as asked while the room leaves the least room for thinking beside the answer's least; where it leaves less, the provider's own form of no thinking", async () => {
  // At 3,000, 1,976 tokens are left for thinking; at 2,000, 976: under the least room by default.
  expect((await sent(OPENAI, 3_000)).body.reasoning).toEqual({ effort: "high", summary: "auto" });
  const openai = await sent(OPENAI, 2_000);
  expect([openai.body.reasoning, openai.body.include, openai.warned]).toEqual([undefined, undefined, 1]);
  expect((await sent(OPENAI, 2_000, thinkingLeast(976))).body.reasoning).toEqual({ effort: "high", summary: "auto" });
  expect((await sent(MISTRAL, 3_000)).body.reasoning_effort).toBe("high");
  const mistral = await sent(MISTRAL, 2_000);
  expect([mistral.body.reasoning_effort, mistral.warned]).toEqual(["none", 1]);
  expect((await sent(ROUTER, 3_000)).body.reasoning).toEqual({ effort: "high" });
  const router = await sent(ROUTER, 2_000);
  expect([router.body.reasoning, router.warned]).toEqual([{ effort: "none" }, 1]);
  expect((await sent(CLAUDE, 3_000)).body.output_config).toEqual({ effort: "high" });
  const claude = await sent(CLAUDE, 2_000);
  expect([claude.body.thinking, claude.body.output_config, claude.warned]).toEqual([{ type: "disabled" }, undefined, 1]);
});
