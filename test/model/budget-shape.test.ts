// A call's room is never passed on a connection whose body carries a thinking budget beside its
// reply's ceiling, whatever its kind: on Bedrock, for a Claude model that thinks to a budget, pi-ai
// puts the budget on top of the room it is given; the body as it goes is fitted by its shape, as
// Anthropic's API is (test/model/calls.test.ts holds Anthropic's own). Read from pi-ai's own body as
// the AWS SDK sends it. Every key and text is invented.
import { afterEach, expect, test } from "bun:test";
import { type ServerHttp2Stream, createServer } from "node:http2";
import type { Provider } from "@earendil-works/pi-ai";
import { amazonBedrockProvider } from "@earendil-works/pi-ai/providers/amazon-bedrock";
import type { Rig } from "./support";
import { call, rig, USER } from "./support";

const KEY = "bedrock-api-key-invented-0123456789";
const MODEL = "anthropic.claude-haiku-4-5-20251001-v1:0";
const ASK = [{ role: "user" as const, content: "Where is Ilse?", timestamp: 1 }];

let r: Rig | undefined;
const after: (() => void)[] = [];
afterEach(async () => {
  for (const undo of after.splice(0)) undo();
  await r?.done();
  r = undefined;
});

/** What a call at high effort, its room `room`, sends of its ceiling and its thinking (`maxTokens`/`budget_tokens`) under `global`, and what the log said. */
async function sentAt(room: number, global: string): Promise<{ pair: string; warned: string[]; fields: string }> {
  const bodies: string[] = [];
  const server = createServer();
  server.on("stream", (stream: ServerHttp2Stream) => {
    let body = "";
    stream.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8");
    });
    stream.on("end", () => {
      bodies.push(body);
      stream.respond({ ":status": 500 });
      stream.end("{}");
    });
  });
  const listening = Promise.withResolvers<void>();
  server.listen(0, "127.0.0.1", () => listening.resolve());
  await listening.promise;
  after.push(() => server.close());
  const real = amazonBedrockProvider();
  const address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const standIn: Provider = { ...real, getModels: () => real.getModels().map((m) => ({ ...m, baseUrl: address })) };
  r = rig({ providers: [standIn], global });
  const saved = await r.layer.api.save(USER, { name: "Bedrock", provider: "amazon-bedrock", auth: "key", model: MODEL, retries: 0 }, KEY);
  await call(await r.layer.agentModel({ user: USER, connectionId: saved.id, model: null, effort: "high" }), ASK, { reasoning: "high", maxTokens: room, maxRetries: 0 });
  const sent = JSON.parse(bodies[0] ?? "{}") as { inferenceConfig?: { maxTokens?: unknown }; additionalModelRequestFields?: { thinking?: { budget_tokens?: unknown } } };
  const warned = r.warnings.filter((warning) => warning.text.startsWith("A call went without thinking")).map((warning) => warning.text);
  await r.done();
  r = undefined;
  return { pair: `${String(sent.inferenceConfig?.maxTokens)}/${String(sent.additionalModelRequestFields?.thinking?.budget_tokens)}`, warned, fields: JSON.stringify(sent.additionalModelRequestFields ?? {}) };
}

const set = (high: number): string => `calls:\n  thinkingBudgets:\n    high: ${high}\n`;

test("on Bedrock, a Claude model that thinks to a budget: the budget fits within the call's room beside the answer's least, or the call goes without thinking", async () => {
  // pi-ai's own default budget, and one set, held within the room less the 1,024 the answer keeps.
  expect((await sentAt(20_000, "")).pair).toBe("20000/16384");
  expect((await sentAt(20_000, set(20_000))).pair).toBe("20000/18976");
  expect((await sentAt(20_000, `${set(20_000)}  answerLeastTokens: 1\n`)).pair).toBe("20000/19999");
  // 1,500 holds 476 beside the answer, under the least Bedrock's Claude takes: no thinking, and the log says so.
  const without = await sentAt(1_500, "");
  expect(without.pair).toBe("1500/undefined");
  // Nothing else of its body asks for thinking: its interleaved thinking's beta went with it.
  expect(without.fields).not.toContain("thinking");
  expect(without.warned).toEqual(["A call went without thinking: its room leaves no thinking budget its provider takes once the answer's least is kept."]);
});
