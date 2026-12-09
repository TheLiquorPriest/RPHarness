// What a call cost (the contract's `Usage.cost`): a call on a model whose price is known carries the
// cost pi-ai reckons of it, in US dollars, on its record and in its agent's, its run's and its job's
// sums; a call its provider gave no count for costs what its estimated tokens cost; a call on a model
// nobody priced (a catalogue's 0 throughout is no price) carries none, unless its provider billed
// it; and where priced and unpriced calls are summed the unpriced ones are counted apart. Every text
// and key is invented.
import { afterEach, expect, test } from "bun:test";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { JobView, RunStatus, TraceRecord, Usage } from "../../src/contract";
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
async function played(connection: Parameters<Stage["harness"]["models"]["save"]>[1], answer: (n: number) => string | ReadableStream<Uint8Array>, status: RunStatus = "released", config?: string): Promise<{ s: Stage; usage: Usage | undefined }> {
  let n = 0;
  const fetch = Object.assign(async () => new Response(answer((n += 1)), { status: 200, headers: { "content-type": "text/event-stream" } }), { preconnect: (): void => undefined });
  const s = (open = await stage({ fetch, answers: [], ...(config !== undefined ? { config } : {}) }));
  const saved = await s.harness.models.save(USER, connection, "sk-cost-0123456789abcdefghij");
  await s.harness.models.setDefault(USER, saved.id);
  const { outcome } = await s.turn(request("t1", { lead: "lead" }));
  expect(outcome.status).toBe(status);
  return { s, usage: outcome.usage };
}

/** The cost of a usage, as its parts and total, for an approximate comparison. */
function costOf(usage: Usage | undefined): number[] | undefined {
  const cost = usage?.cost;
  return cost === undefined ? undefined : [cost.input, cost.output, cost.cacheRead, cost.cacheWrite, cost.total];
}

const CALL = { id: "toolu_1", name: "todo", input: { items: [{ text: "look at the sea", done: false }] } };

test("a call on a model pi's catalogue prices carries what pi-ai reckons it cost, and its agent's record and its turn's outcome sum them", async () => {
  const model = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6");
  if (model === undefined) throw new Error("pi lists no claude-sonnet-4-6");
  const { s, usage } = await played({ name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, (n) =>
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
  // The turn's outcome: its run's sum, the cost with it.
  expect(usage?.calls).toBe(2);
  expect(costOf(usage)).toEqual(costOf(agent));
});

test("a job's record and its end carry what its calls cost", async () => {
  const keeper = "---\nname: keeper\ndescription: Fixture keeper of the tower's records.\nmodel: default\ntools: [todo]\n---\nFixture keeper: you count what you are asked to count.\n";
  const fetch = Object.assign(async () => new Response(anthropicStream(anthropicTurn({ text: "Counted seven.", usage: { input: 1_000, output: 200 } })), { status: 200, headers: { "content-type": "text/event-stream" } }), { preconnect: (): void => undefined });
  const s = (open = await stage({ fetch, answers: [], files: { ".agents/keeper.md": keeper } }));
  const saved = await s.harness.models.save(USER, { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, "sk-cost-0123456789abcdefghij");
  await s.harness.models.setDefault(USER, saved.id);
  const started = await s.harness.jobs!.start(request("t1").scope, { agent: "keeper", brief: "Count the boats in the harbour." });
  if ("refused" in started) throw new Error(started.refused);
  await s.trace.seen(() => s.trace.of("job").some((record) => record.event.job.state === "done"));
  const call = (s.trace.of("call_ended") as Ended[])[0]?.event.usage;
  expect(call?.cost?.total).toBeGreaterThan(0);
  const ended = s.trace.of("job").map((record) => record.event.job as JobView).find((job) => job.state === "done");
  expect(costOf(ended?.usage)).toEqual(costOf(call));
  expect(costOf((await s.harness.jobs!.get(USER, started.id))?.usage)).toEqual(costOf(call));
});

test("a priced call its provider gave no count for, broken off in its answer, costs what its estimated tokens cost on its price", async () => {
  const model = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6");
  if (model === undefined) throw new Error("pi lists no claude-sonnet-4-6");
  // The answer begins with no count of what it was sent, writes a piece, and the connection breaks before the count of what it wrote.
  const begun = new TextEncoder().encode(
    anthropicStream([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "<reply>The sea is grey and the boat has not come, and the harbour wall is wet with spray all along" } },
    ]),
  );
  const broken = (): ReadableStream<Uint8Array> => {
    let given = false;
    return new ReadableStream({
      async pull(controller) {
        if (!given) {
          given = true;
          controller.enqueue(begun);
          return;
        }
        // Broken once the piece has been read through: an error ends a stream with what it still holds unread.
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.error(new Error("socket hang up"));
      },
    });
  };
  const { s } = await played({ name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" }, broken, "failed", "calls:\n  retries: 0\n");
  const used = (s.trace.of("call_ended") as Ended[])[0]?.event.usage;
  // Its tokens estimated, sent and written; each at its price a million, as pi-ai reckons it.
  expect([used?.input ?? 0, used?.output ?? 0].every((tokens) => tokens > 0)).toBe(true);
  expect(used?.cost?.input).toBeCloseTo(((used?.input ?? 0) * model.cost.input) / 1e6, 12);
  expect(used?.cost?.output).toBeCloseTo(((used?.output ?? 0) * model.cost.output) / 1e6, 12);
  expect(used?.cost?.total).toBeCloseTo((used?.cost?.input ?? 0) + (used?.cost?.output ?? 0), 12);
});

test("a later run of a turn carries its own part of what its calls cost, not its earlier runs'", async () => {
  const { s, usage } = await played(
    { name: "Anthropic", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" },
    (n) => anthropicStream(anthropicTurn(n === 1 ? { tool: CALL, usage: { input: 1_000, output: 200 } } : { text: "<reply>The sea is grey.</reply>", usage: { input: 2_000, output: 100 } })),
    "limit",
    "limits:\n  turn:\n    calls: 1\n",
  );
  const later = (await s.turn(request("t1", { lead: "lead", resume: { more: { calls: 1 } } }))).outcome;
  expect(later.status).toBe("released");
  const [first, second] = (s.trace.of("call_ended") as Ended[]).map((record) => record.event.usage);
  expect(costOf(usage)).toEqual(costOf(first));
  expect(later.usage?.calls).toBe(1);
  expect(later.usage?.cost?.total).toBeCloseTo(second?.cost?.total ?? 0, 12);
  expect(later.usage?.cost?.unpriced).toBeUndefined();
});

test("a provider's bill for a call whose tokens were estimated stands over the reckoning of them", async () => {
  // OpenRouter bills the call and counts none of its tokens, then the connection breaks.
  const begun = new TextEncoder().encode(
    `data: ${JSON.stringify(chunk({ role: "assistant", content: "<reply>The sea is grey and the boat has not come, and the harbour wall is wet" }))}\n\n` +
      `data: ${JSON.stringify({ ...chunk({}), choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cost: 0.0042, is_byok: false } })}\n\n`,
  );
  const broken = (): ReadableStream<Uint8Array> => {
    let given = false;
    return new ReadableStream({
      async pull(controller) {
        if (!given) {
          given = true;
          controller.enqueue(begun);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.error(new Error("socket hang up"));
      },
    });
  };
  const { s } = await played({ name: "OpenRouter", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-flash-latest" }, broken, "failed", "calls:\n  retries: 0\n");
  const used = (s.trace.of("call_ended") as Ended[])[0]?.event.usage;
  // Its tokens were estimated; its cost is the bill.
  expect([used?.input ?? 0, used?.output ?? 0].every((tokens) => tokens > 0)).toBe(true);
  expect(used?.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0042, totalFromProvider: true, billed: 1 });
});

test("a model a catalogue lists at 0 throughout is unpriced: its call carries no cost, unless its provider billed it, whose bill is its cost", async () => {
  const answer = (cost?: number) => (): string =>
    chatStream([chunk({ role: "assistant", content: "<reply>The sea is grey.</reply>" }), { ...chunk({}, "stop"), usage: { prompt_tokens: 1_000, completion_tokens: 20, total_tokens: 1_020, ...(cost !== undefined ? { cost, is_byok: false } : {}) } }]);
  const router = { name: "OpenRouter", provider: "openrouter", auth: "key", model: "auto" } as const;
  const unbilled = await played(router, answer(), "released");
  for (const record of unbilled.s.trace.of("call_ended") as Ended[]) expect(record.event.usage.cost).toBeUndefined();
  expect(unbilled.usage?.cost).toBeUndefined();
  await open?.close();
  open = undefined;
  const billed = await played(router, answer(0.0042), "released");
  expect((billed.s.trace.of("call_ended") as Ended[])[0]?.event.usage.cost).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0042, totalFromProvider: true, billed: 1 });
});

test("a call on a model nobody priced carries no cost, and neither does its agent's record", async () => {
  const { s } = await played({ name: "Harbour", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-7b" }, (n) =>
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
