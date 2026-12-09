// What a call cost (the contract's `Usage.cost`): a call on a model whose price is known carries the
// cost pi-ai reckons of it, in US dollars, on its record and in its agent's and its run's sums; a
// call on a model nobody priced carries none, and where priced and unpriced calls are summed the
// unpriced ones are counted apart. Every text and key is invented.
import { afterEach, expect, test } from "bun:test";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { TraceRecord, Usage } from "../../src/contract";
import { addUsage, emptyUsage } from "../../src/loop/budget";
import { anthropicStream, anthropicTurn, chatStream, chunk } from "../model/support";
import { request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

type Ended = TraceRecord & { event: Extract<TraceRecord["event"], { kind: "call_ended" | "agent_ended" }> };

/** A turn of the lead's two calls (a note on its list, then the reply) on one connection, over a server that answers as `answer` writes each. */
async function played(connection: Parameters<Stage["harness"]["models"]["save"]>[1], answer: (n: number) => string): Promise<Stage> {
  let n = 0;
  const fetch = Object.assign(async () => new Response(answer((n += 1)), { status: 200, headers: { "content-type": "text/event-stream" } }), { preconnect: (): void => undefined });
  const s = (open = await stage({ fetch, answers: [] }));
  const saved = await s.harness.models.save(USER, connection, "sk-cost-0123456789abcdefghij");
  await s.harness.models.setDefault(USER, saved.id);
  expect((await s.turn(request("t1", { lead: "lead" }))).outcome.status).toBe("released");
  return s;
}

const CALL = { id: "toolu_1", name: "todo", input: { items: [{ text: "look at the sea", done: false }] } };

test("a call on a model pi's catalogue prices carries what pi-ai reckons it cost, and its agent's record sums them", async () => {
  const model = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6");
  if (model === undefined) throw new Error("pi lists no claude-sonnet-4-6");
  const s = await played({ name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, (n) =>
    anthropicStream(anthropicTurn(n === 1 ? { tool: CALL, usage: { input: 1_000, output: 200, cacheRead: 4_000, cacheWrite: 500 } } : { text: "<reply>The sea is grey.</reply>", usage: { input: 2_000, output: 100 } })),
  );
  const ended = s.trace.of("call_ended") as Ended[];
  const first = ended[0]?.event.usage;
  const rate = model.cost;
  // Tokens sent that the cache neither read nor wrote, written, read from the cache, written to it: each at its own price a million.
  expect(first?.cost?.input).toBeCloseTo((1_000 * rate.input) / 1e6, 12);
  expect(first?.cost?.output).toBeCloseTo((200 * rate.output) / 1e6, 12);
  expect(first?.cost?.cacheRead).toBeCloseTo((4_000 * rate.cacheRead) / 1e6, 12);
  expect(first?.cost?.cacheWrite).toBeCloseTo((500 * rate.cacheWrite) / 1e6, 12);
  expect(first?.cost?.totalFromProvider).toBeUndefined();
  expect(first?.cost?.unpriced).toBeUndefined();
  const total = (first?.cost?.total ?? 0) + (ended[1]?.event.usage.cost?.total ?? 0);
  expect(total).toBeGreaterThan(0);
  const agent = (s.trace.of("agent_ended") as Ended[])[0]?.event.usage;
  expect(agent?.calls).toBe(2);
  expect(agent?.cost?.total).toBeCloseTo(total, 12);
  expect(agent?.cost?.unpriced).toBeUndefined();
});

test("a call on a model nobody priced carries no cost, and neither does its agent's record", async () => {
  const s = await played({ name: "Harbour", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-7b" }, (n) =>
    chatStream(n === 1 ? [chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: CALL.name, arguments: JSON.stringify(CALL.input) } }] }), chunk({}, "tool_calls")] : [chunk({ role: "assistant", content: "<reply>The sea is grey.</reply>" }), chunk({}, "stop")]),
  );
  for (const record of s.trace.of("call_ended") as Ended[]) expect(record.event.usage.cost).toBeUndefined();
  expect((s.trace.of("agent_ended") as Ended[])[0]?.event.usage.cost).toBeUndefined();
});

test("priced and unpriced calls summed: the cost of the priced ones, the unpriced counted apart, billed only where every priced one was billed", () => {
  const priced = (total: number, billed?: true): Usage => ({ ...emptyUsage(), calls: 1, input: 10, output: 5, cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total, ...(billed ? { totalFromProvider: true } : {}) } });
  const unpriced: Usage = { ...emptyUsage(), calls: 1, input: 10, output: 5 };
  const sum = emptyUsage();
  addUsage(sum, unpriced);
  expect(sum.cost).toBeUndefined();
  addUsage(sum, priced(0.2));
  addUsage(sum, unpriced);
  addUsage(sum, priced(0.1));
  expect(sum.calls).toBe(4);
  expect(sum.cost).toEqual({ input: 0.15000000000000002, output: 0.15000000000000002, cacheRead: 0, cacheWrite: 0, total: 0.30000000000000004, unpriced: 2 });
  const billed = emptyUsage();
  addUsage(billed, priced(0.2, true));
  addUsage(billed, priced(0.1, true));
  expect(billed.cost?.totalFromProvider).toBe(true);
  addUsage(billed, priced(0.1));
  expect(billed.cost?.totalFromProvider).toBeUndefined();
  // A sum of sums keeps what each counted apart.
  const whole = emptyUsage();
  addUsage(whole, sum);
  addUsage(whole, billed);
  expect([whole.calls, whole.cost?.unpriced]).toEqual([7, 2]);
});
