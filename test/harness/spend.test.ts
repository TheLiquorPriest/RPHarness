// What a turn cost, by agent, by call and by part (task 4.87): one usage for each call, made once on
// the answer, which Pi Durable's ledger of each conversation (`pi.usage`) and every count of the
// harness (the call's record, its agent's, its run's, the day's) add alike. Cached and uncached
// tokens and their costs stay apart; a helper's spend is in its own conversation and never in its
// lead's tool answer; a call no price is known for is unpriced in every count and never free; a
// provider's bill holds for a sum only while every call in it was billed; and what an earlier build
// kept (a session file's mark of a turn, a day's book) is read on, so a total that spans the update
// is right. Every text, key and number is invented.
import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { AgentDoc, type Cursor, UsageDoc, type UsageState } from "@earendil-works/pi-durable";
import type { ConnectionInput, JsonValue, StorePort, TraceEvent, TraceRecord, Usage, UsageCost } from "../../src/contract";
import { Seat } from "../../src/durable/seat";
import { UsageBook } from "../../src/harness/usage";
import { addUsage, Budget, emptyUsage, usageSince } from "../../src/loop/budget";
import { lineOf } from "../../src/sessions/file";
import { FakeClock } from "../../src/testing/rig/clock";
import { anthropicStream, anthropicTurn, chatStream, chunk, configFiles } from "../model/support";
import { CHARACTER, CHAT, request, type Stage, stage, USER } from "./support";

let open: Stage | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

type Event<K extends TraceEvent["kind"]> = Extract<TraceEvent, { kind: K }>;
type Of<K extends TraceEvent["kind"]> = TraceRecord & { event: Event<K> };

const KEY = "sk-spend-0123456789abcdefghij";
const SONNET: ConnectionInput = { name: "Harbour", provider: "anthropic", auth: "key", model: "claude-sonnet-4-6" };
const CHIEF = "---\nname: chief\ndescription: Fixture lead of the spend's turns.\nmodel: default\ntools: [task, todo]\ngiven:\n  - prompt:*\n  - briefing\n---\nFixture chief: you run the turn and answer between <reply> and </reply>.\n";
const SCRIBE_SAYS = "Fixture scribe: read what you are handed.";
const SCRIBE = `---\nname: scribe\ndescription: Fixture reader of logs.\nmodel: default\ntools: []\n---\n${SCRIBE_SAYS}\n`;
const TASK = { id: "toolu_task", name: "task", input: { agent: "scribe", pieces: [{ brief: "Fixture brief: read the harbour log." }] } };
const TODO = { id: "toolu_todo", name: "todo", input: { items: [{ text: "count the gulls", done: false }] } };

/** A server's answer, streamed. */
function streamed(body: string | ReadableStream<Uint8Array>): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

/** A stage over a durable database whose server answers each request by who sent it: the scribe's by its own count, every other's (the chief's) by its. */
async function staged(answer: (who: "chief" | "scribe", n: number, init: RequestInit | undefined) => Response | Promise<Response>, config?: string, durable = true): Promise<Stage> {
  const counts = { chief: 0, scribe: 0 };
  const fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      const who = typeof init?.body === "string" && init.body.includes(SCRIBE_SAYS) ? "scribe" : "chief";
      return answer(who, (counts[who] += 1), init);
    },
    { preconnect: (): void => undefined },
  );
  return (open = await stage({ fetch, answers: [], durable, files: { ".agents/chief.md": CHIEF, ".agents/scribe.md": SCRIBE }, ...(config !== undefined ? { config } : {}) }));
}

async function connect(s: Stage, connection: ConnectionInput = SONNET): Promise<string> {
  const saved = await s.harness.models.save(USER, connection, KEY);
  await s.harness.models.setDefault(USER, saved.id);
  return saved.id;
}

/** Every conversation of the scene's database with a model configured, and the database's whole ledger (`usage()`), read once the harness let it go. */
async function ledgers(s: Stage): Promise<{ conversations: { tools?: string[]; usage: UsageState | undefined }[]; total: UsageState }> {
  const file = await s.env.durable!.file({ user: USER, chat: CHAT, session: "s1" });
  await s.restart(true);
  const seat = await Seat.open({ file, restartLimit: 5, progressMs: 100, persistWithinMs: 1000, readOnly: true, report: () => undefined });
  try {
    const conversations: { tools?: string[]; usage: UsageState | undefined }[] = [];
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await seat.harness.commit((tx) => tx.scanConversations({}, 500, cursor), BACKGROUND_CONTEXT);
      for (const record of page.items) {
        const agent = await seat.harness.snapshot(AgentDoc, record.id, BACKGROUND_CONTEXT);
        if (agent?.model !== undefined) conversations.push({ ...(Array.isArray(agent.tools) ? { tools: [...agent.tools] } : {}), usage: await seat.harness.snapshot(UsageDoc, record.id, BACKGROUND_CONTEXT) });
      }
      if (page.next === undefined) break;
      cursor = page.next;
    }
    return { conversations, total: await seat.harness.usage(BACKGROUND_CONTEXT) };
  } finally {
    await seat.close();
  }
}

/** A ledger's spend as one sum in pi-ai's form: what was sent fresh, written, read and written to the cache, and the cost with its marks. */
interface Spent {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  unpriced?: number;
  totalFromProvider?: boolean;
}

function ledgerSum(state: UsageState | undefined): Spent {
  const sum: Spent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const buckets = state === undefined ? [] : [...Object.values(state.models), ...Object.values(state.tools)];
  for (const [at, usage] of buckets.entries()) {
    const cost = usage.cost as { total: number; unpriced?: number; totalFromProvider?: boolean };
    sum.input += usage.input;
    sum.output += usage.output;
    sum.cacheRead += usage.cacheRead;
    sum.cacheWrite += usage.cacheWrite;
    sum.cost += cost.total;
    if (cost.unpriced !== undefined) sum.unpriced = (sum.unpriced ?? 0) + cost.unpriced;
    sum.totalFromProvider = (at === 0 || sum.totalFromProvider === true) && cost.totalFromProvider === true;
  }
  return sum;
}

/** The contract's usage in pi-ai's form: sent fresh is what was sent less what the cache read and wrote. */
function asLedger(usage: Usage): Spent {
  return { input: usage.input - usage.cacheRead - usage.cacheWrite, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite, cost: usage.cost?.total ?? 0 };
}

/** Each agent's calls, summed, by its handle. */
function byAgent(s: Stage): Map<string, Usage> {
  const sums = new Map<string, Usage>();
  for (const record of s.trace.of("call_ended") as Of<"call_ended">[]) {
    const id = record.agent?.id ?? "";
    const sum = sums.get(id) ?? emptyUsage();
    addUsage(sum, record.event.usage);
    sums.set(id, sum);
  }
  return sums;
}

function close(actual: Spent, expected: Spent): void {
  expect([actual.input, actual.output, actual.cacheRead, actual.cacheWrite]).toEqual([expected.input, expected.output, expected.cacheRead, expected.cacheWrite]);
  expect(actual.cost).toBeCloseTo(expected.cost, 12);
}

/** The chief's turn: it starts the scribe, which answers, then it replies; each call read and wrote the provider's cache. */
async function helped(): Promise<Stage> {
  const s = await staged((who, n) => {
    if (who === "scribe") return streamed(anthropicStream(anthropicTurn({ text: "The log is kept.", usage: { input: 300, output: 20, cacheWrite: 1_200 } })));
    return streamed(anthropicStream(anthropicTurn(n === 1 ? { tool: TASK, usage: { input: 1_000, output: 200, cacheRead: 4_000, cacheWrite: 500 } } : { text: "<reply>The log is kept.</reply>", usage: { input: 200, output: 50, cacheRead: 5_500 } })));
  });
  await connect(s);
  const { outcome } = await s.turn(request("t1", { lead: "chief" }));
  expect(outcome.status).toBe("released");
  return s;
}

test("a turn's cost is given by agent and by call, what the cache read and wrote apart from what was sent fresh, each at its own price", async () => {
  const s = await helped();
  const rate = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6")!.cost;
  const run = s.trace.records[0]!.run;
  const usage = await s.harness.usage.run(USER, run);
  const agents = new Map(usage?.agents.map(({ agent, usage }) => [agent.definition, usage]));
  expect([...agents.keys()].sort()).toEqual(["chief", "scribe"]);
  const chief = agents.get("chief")!;
  const scribe = agents.get("scribe")!;
  // The chief's two calls: sent 1,000 and 200 fresh, 9,500 read from the cache, 500 written to it.
  expect([chief.calls, chief.input, chief.cacheRead, chief.cacheWrite, chief.output]).toEqual([2, 11_200, 9_500, 500, 250]);
  expect(chief.cost?.input).toBeCloseTo((1_200 * rate.input) / 1e6, 12);
  expect(chief.cost?.cacheRead).toBeCloseTo((9_500 * rate.cacheRead) / 1e6, 12);
  expect(chief.cost?.cacheWrite).toBeCloseTo((500 * rate.cacheWrite) / 1e6, 12);
  expect(chief.cost?.output).toBeCloseTo((250 * rate.output) / 1e6, 12);
  expect([scribe.calls, scribe.input, scribe.cacheRead, scribe.cacheWrite, scribe.output]).toEqual([1, 1_500, 0, 1_200, 20]);
  expect(scribe.cost?.cacheWrite).toBeCloseTo((1_200 * rate.cacheWrite) / 1e6, 12);
  // Each agent's is the sum of its calls' records, and the run's of its agents'.
  for (const [id, sum] of byAgent(s)) {
    const kept = usage?.agents.find(({ agent }) => agent.id === id)?.usage;
    expect(kept && asLedger(kept)).toEqual(asLedger(sum));
  }
  expect(usage?.total.calls).toBe(3);
  expect(usage?.total.cost?.total).toBeCloseTo((chief.cost?.total ?? 0) + (scribe.cost?.total ?? 0), 12);
});

test("a helper's spend is counted once: in its own conversation, never in its lead's tool answer, and the database's whole is every call once, under the connection that served it", async () => {
  const s = await helped();
  const calls = byAgent(s);
  const connection = (await s.harness.models.list(USER)).connections[0]!.id;
  const { conversations, total } = await ledgers(s);
  // Pi keys each call by the model its conversation asked it of: the connection's, never its kind's.
  expect(Object.keys(total.models)).toEqual([`connection:${connection}/claude-sonnet-4-6`]);
  const chief = conversations.find((one) => one.tools?.includes("task") === true);
  expect(chief).toBeDefined();
  // The lead's tool answer carries no usage of the helper's: no bucket of its tools holds the task.
  expect(Object.keys(chief?.usage?.tools ?? {})).not.toContain("task");
  const all = emptyUsage();
  for (const sum of calls.values()) addUsage(all, sum);
  close(ledgerSum(total), asLedger(all));
});

test("every conversation's ledger is the sum of its own calls, tokens, cost and marks", async () => {
  const s = await helped();
  const calls = [...byAgent(s).values()].map(asLedger);
  const { conversations } = await ledgers(s);
  const kept = conversations.map((one) => ledgerSum(one.usage)).filter((sum) => sum.input + sum.output + sum.cacheRead + sum.cacheWrite > 0);
  const order = (a: Spent, b: Spent): number => a.input - b.input || a.cacheRead - b.cacheRead;
  expect(kept.length).toBe(calls.length);
  for (const [at, sum] of kept.sort(order).entries()) close(sum, calls.sort(order)[at]!);
});

test("a call its provider gave no count for, broken off in its answer, is counted alike in its record, its run and its conversation's ledger", async () => {
  const begun = new TextEncoder().encode(
    anthropicStream([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "<reply>The tide is out and the boats lie on the mud along the whole of the quay" } },
    ]),
  );
  const s = await staged(() => {
    let given = false;
    return streamed(
      new ReadableStream({
        async pull(controller) {
          if (!given) {
            given = true;
            controller.enqueue(begun);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
          controller.error(new Error("socket hang up"));
        },
      }),
    );
  }, "calls:\n  retries: 0\n");
  await connect(s);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("failed");
  const used = (s.trace.of("call_ended") as Of<"call_ended">[])[0]!.event.usage;
  expect(used.input).toBeGreaterThan(0);
  const { conversations } = await ledgers(s);
  close(ledgerSum(conversations[0]?.usage), asLedger(used));
});

test("a call the turn stopped while its answer streamed is on the trace, and counted alike in its record, its agent's and its conversation's ledger", async () => {
  const sent = Promise.withResolvers<void>();
  const begun = new TextEncoder().encode(
    anthropicStream([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-4-6", content: [], stop_reason: null, usage: { input_tokens: 1_000, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "<reply>The lamp is lit and the keeper climbs the stair to watch the" } },
    ]),
  );
  const s = await staged((_who, _n, init) => {
    let given = false;
    return streamed(
      new ReadableStream({
        async pull(controller) {
          if (!given) {
            given = true;
            controller.enqueue(begun);
            return;
          }
          // The piece has been read: the stream holds until the call is stopped.
          sent.resolve();
          const { promise, resolve } = Promise.withResolvers<void>();
          init?.signal?.addEventListener("abort", () => resolve(), { once: true });
          await promise;
          controller.error(new Error("aborted"));
        },
      }),
    );
  });
  await connect(s);
  const stop = new AbortController();
  const turn = s.turn(request("t1", { lead: "chief" }), undefined, stop.signal);
  await sent.promise;
  // Stopped once the piece has reached the trace, so something of the answer came back.
  while (s.trace.deltas.length === 0) await new Promise((resolve) => setImmediate(resolve));
  stop.abort();
  await turn;
  // The stopped call's own record holds what it spent, as its agent's does.
  const [ended] = s.trace.of("call_ended") as Of<"call_ended">[];
  expect(ended?.event.stop).toBe("aborted");
  // What its stream last said, nothing estimated in its place, and said to be of a call cut short.
  expect(ended?.event.cutShort).toBe(true);
  const used = (s.trace.of("agent_ended") as Of<"agent_ended">[])[0]!.event.usage;
  expect([used.calls, used.input, used.output]).toEqual([1, 1_000, 0]);
  expect(asLedger(ended!.event.usage)).toEqual(asLedger(used));
  const { conversations } = await ledgers(s);
  close(ledgerSum(conversations[0]?.usage), asLedger(used));
});

test("a call on a model nobody priced is unpriced in its record, its run, the day and its conversation's ledger, never free", async () => {
  const s = await staged((_who, n) =>
    streamed(
      chatStream(
        n === 1
          ? [chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: TODO.name, arguments: JSON.stringify(TODO.input) } }] }), { ...chunk({}, "tool_calls"), usage: { prompt_tokens: 900, completion_tokens: 30, total_tokens: 930 } }]
          : [chunk({ role: "assistant", content: "<reply>Seven gulls.</reply>" }), { ...chunk({}, "stop"), usage: { prompt_tokens: 1_000, completion_tokens: 10, total_tokens: 1_010 } }],
      ),
    ),
  );
  await connect(s, { name: "Harbour", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-7b" });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  for (const record of s.trace.of("call_ended") as Of<"call_ended">[]) expect(record.event.usage.cost).toBeUndefined();
  const run = await s.harness.usage.run(USER, s.trace.records[0]!.run);
  expect(run?.total.cost).toBeUndefined();
  expect((await s.harness.usage.day(USER)).cost).toBeUndefined();
  const { conversations } = await ledgers(s);
  expect(ledgerSum(conversations[0]?.usage).unpriced).toBe(2);
});

test("one call its provider billed and one reckoned on its price leave no count saying billed, in the run or the ledger", async () => {
  const s = await staged((_who, n) =>
    streamed(
      chatStream(
        n === 1
          ? [chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: TODO.name, arguments: JSON.stringify(TODO.input) } }] }), { ...chunk({}, "tool_calls"), usage: { prompt_tokens: 900, completion_tokens: 30, total_tokens: 930, cost: 0.0042, is_byok: false } }]
          : [chunk({ role: "assistant", content: "<reply>Seven gulls.</reply>" }), { ...chunk({}, "stop"), usage: { prompt_tokens: 1_000, completion_tokens: 10, total_tokens: 1_010 } }],
      ),
    ),
  );
  expect(openrouterProvider().getModels().find((m) => m.id === "~deepseek/deepseek-pro-latest")?.cost.input).toBeGreaterThan(0);
  await connect(s, { name: "Router", provider: "openrouter", auth: "key", model: "~deepseek/deepseek-pro-latest" });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const [billed, reckoned] = (s.trace.of("call_ended") as Of<"call_ended">[]).map((record) => record.event.usage);
  expect(billed?.cost?.totalFromProvider).toBe(true);
  expect(reckoned?.cost?.totalFromProvider).toBeUndefined();
  // The billed call's parts are the bill's: with the answer's share, laid as pi-ai's prices lay it, they add up to what was billed.
  const [first] = s.trace.of("call_ended") as Of<"call_ended">[];
  const cost = billed!.cost!;
  expect(first!.event.answerCost).toBeDefined();
  expect((first!.event.parts ?? []).reduce((n, part) => n + (part.cost ?? 0), 0) + (first!.event.answerCost ?? 0)).toBeCloseTo(cost.total, 12);
  const run = await s.harness.usage.run(USER, s.trace.records[0]!.run);
  expect(run?.total.cost?.totalFromProvider).toBeUndefined();
  const { conversations } = await ledgers(s);
  expect(ledgerSum(conversations[0]?.usage).totalFromProvider).toBe(false);
});

const billedCall = (total: number): Usage => ({ ...emptyUsage(), calls: 1, input: 10, output: 5, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total, totalFromProvider: true } });
const reckonedCall = (total: number): Usage => ({ ...emptyUsage(), calls: 1, input: 10, output: 5, cost: { input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, total } });

test("a sum counts the calls its providers billed, so a part of it billed throughout says so though the whole was not", () => {
  const before = emptyUsage();
  addUsage(before, reckonedCall(0.2));
  const used = { ...before, ...(before.cost !== undefined ? { cost: { ...before.cost } } : {}) };
  addUsage(used, billedCall(0.1));
  addUsage(used, billedCall(0.1));
  expect((used.cost as UsageCost & { billed?: number }).billed).toBe(2);
  expect(used.cost?.totalFromProvider).toBeUndefined();
  const since = usageSince(used, before);
  expect(since.calls).toBe(2);
  expect((since.cost as UsageCost & { billed?: number }).billed).toBe(2);
  expect(since.cost?.totalFromProvider).toBe(true);
});

test("a warm read on a model with no price, counted beside a priced call, leaves the count marked unpriced and holds no call against a limit on calls", () => {
  const budget = new Budget("agent", { calls: 1 });
  budget.end(reckonedCall(0.2), budget.begin());
  // The read's own call, which no limit on calls counts.
  budget.aside({ ...emptyUsage(), calls: 1, input: 4_000, cacheRead: 4_000, output: 1 });
  expect(budget.used.calls).toBe(1);
  expect(budget.used.input).toBe(4_010);
  expect(budget.used.cost?.unpriced).toBe(1);
});

/** A store of plain values by user, as a host keeps them. */
function memoryStore(): StorePort {
  const values = new Map<string, JsonValue>();
  const at = (user: string, key: string): string => `${user}\n${key}`;
  return {
    get: async ({ user }, key) => structuredClone(values.get(at(user, key))),
    set: async ({ user }, key, value) => void values.set(at(user, key), structuredClone(value)),
    update: async ({ user }, key, change) => {
      const next = change(structuredClone(values.get(at(user, key))));
      if (next === undefined) values.delete(at(user, key));
      else values.set(at(user, key), structuredClone(next));
      return next;
    },
    delete: async ({ user }, key) => void values.delete(at(user, key)),
    list: async ({ user }, prefix) => [...values.keys()].filter((key) => key.startsWith(at(user, prefix))).map((key) => key.slice(user.length + 1)),
    jobs: new Proxy({} as StorePort["jobs"], {
      get: () => {
        throw new Error("No job record is asked for here.");
      },
    }),
  };
}

const LOG = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const START = Date.parse("2026-05-01T12:30:00Z");

test("a picture drawn at its second try is kept in Pi's ledger under the connection and model that drew it, not as the tool's, and the books still agree", async () => {
  // A lead whose own folder lets it draw.
  const PAINTER = { ".agents/chief/agent.yml": 'description: "Fixture chief who draws."\n', ".agents/chief/config.yml": 'connection: "default"\n', ".agents/chief/tools.yml": 'tools:\n  picture_draw: "held"\n', ".agents/chief/permissions.yml": 'draw: "yes"\n', ".agents/chief/system-prompt.md": "Fixture chief: answer between <reply> and </reply>.\n" };
  const B64 = Buffer.from(new Uint8Array([0x89, 0x50, 0x4e, 0x47])).toString("base64");
  const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  let tries = 0;
  let chief = 0;
  const fetch = Object.assign(
    async (url: unknown) => {
      if (String(url).includes("openrouter")) {
        tries += 1;
        if (tries === 1) return json({ id: "gen-1", choices: [{ finish_reason: "error", message: { content: "" } }], usage: { prompt_tokens: 9, completion_tokens: 7 } });
        return json({ id: "gen-2", choices: [{ finish_reason: "stop", message: { content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${B64}` } }] } }], usage: { prompt_tokens: 9, completion_tokens: 1_290 } });
      }
      chief += 1;
      return streamed(anthropicStream(anthropicTurn(chief === 1 ? { tool: { id: "toolu_p", name: "picture_draw", input: { prompt: "a quay at dusk" } }, usage: { input: 1_000, output: 30 } } : { text: "<reply>Drawn.</reply>", usage: { input: 1_100, output: 10 } })));
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], durable: true, config: "calls:\n  retryWaitSeconds: 0\npictures:\n  connection: Shelf\n  model: google/gemini-2.5-flash-image\n", files: PAINTER }));
  await connect(s);
  const shelf = await s.harness.models.save(USER, { name: "Shelf", provider: "openrouter", auth: "key", model: "openai/gpt-4o" }, "sk-or-shelf-0123456789abcdefghij");
  const turn = s.turn(request("t1", { lead: "chief" }));
  let done = false;
  void turn.finally(() => (done = true));
  // The wait before the picture's second try is on the harness's clock.
  while (!done) {
    await Bun.sleep(5);
    s.clock.advance(5_000);
  }
  expect((await turn).outcome.status).toBe("released");
  expect(tries).toBe(2);
  const all = emptyUsage();
  for (const record of s.trace.records) {
    const event = record.event as { kind: string; usage?: Usage };
    if ((event.kind === "call_ended" || event.kind === "picture_drawn" || event.kind === "picture_failed") && event.usage !== undefined) addUsage(all, event.usage);
  }
  const { total } = await ledgers(s);
  expect(Object.keys(total.tools)).toEqual([]);
  expect(Object.keys(total.models)).toContain(`connection:${shelf.id}/google/gemini-2.5-flash-image`);
  close(ledgerSum(total), asLedger(all));
});

test("a call a stand-in carried for a connection that went is filed under the stand-in and the model it served", async () => {
  let removed: Promise<void> | undefined;
  let gone = "";
  let s: Stage | undefined;
  let n = 0;
  const fetch = Object.assign(
    async () => {
      n += 1;
      // The lead's connection is removed while its first call answers.
      if (n === 1) await (removed = s!.harness.models.remove(USER, gone));
      return streamed(anthropicStream(anthropicTurn(n === 1 ? { tool: TODO, usage: { input: 1_000, output: 200 } } : { text: "<reply>Seven.</reply>", usage: { input: 1_200, output: 20 } })));
    },
    { preconnect: (): void => undefined },
  );
  const LEAD = { ".agents/chief/agent.yml": 'description: "Fixture chief."\n', ".agents/chief/config.yml": 'connection: "Gull"\n', ".agents/chief/tools.yml": 'tools:\n  todo: "held"\n', ".agents/chief/system-prompt.md": "Fixture chief: answer between <reply> and </reply>.\n" };
  s = open = await stage({ fetch, answers: [], durable: true, files: LEAD });
  await connect(s);
  gone = (await s.harness.models.save(USER, { name: "Gull", provider: "anthropic", auth: "key", model: "claude-opus-4-6" }, KEY)).id;
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  await removed;
  expect(s.trace.of("connection_stand_in").length).toBeGreaterThan(0);
  const run = await s.harness.usage.run(USER, s.trace.records[0]!.run);
  expect(run?.connections?.map(({ connection, model, usage }) => [connection, model, usage.calls])).toEqual([
    ["Gull", "claude-opus-4-6", 1],
    ["Harbour", "claude-sonnet-4-6", 1],
  ]);
});

test("a call whose provider reported no usage counts what it said, nothing, with the harness's estimate beside it in its record, its run and the day", async () => {
  const s = await staged((_who, n) => streamed(chatStream(n === 1 ? [chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: TODO.name, arguments: JSON.stringify(TODO.input) } }] }), chunk({}, "tool_calls")] : [chunk({ role: "assistant", content: "<reply>Seven gulls.</reply>" }), { ...chunk({}, "stop"), usage: { prompt_tokens: 1_000, completion_tokens: 10, total_tokens: 1_010 } }])));
  await connect(s, { name: "Harbour", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "harbour-7b" });
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const [silent, counted] = (s.trace.of("call_ended") as Of<"call_ended">[]).map((record) => record.event.usage);
  expect([silent?.input, silent?.output]).toEqual([0, 0]);
  expect(silent?.estimated?.calls).toBe(1);
  expect(silent?.estimated?.input).toBeGreaterThan(0);
  expect(silent?.estimated?.output).toBeGreaterThan(0);
  expect(counted?.estimated).toBeUndefined();
  // The run's and the day's sums are what the providers said; the estimate goes beside them, a restart between.
  await s.restart(true);
  const run = await s.harness.usage.run(USER, s.trace.records[0]!.run);
  expect([run?.total.calls, run?.total.input, run?.total.estimated]).toEqual([2, 1_000, silent!.estimated]);
  const day = await s.harness.usage.day(USER);
  expect([day.calls, day.input, day.estimated]).toEqual([2, 1_000, silent!.estimated]);
});

test("a kept run keeps its pictures' output tokens", async () => {
  const clock = new FakeClock(START);
  const store = memoryStore();
  const book = new UsageBook({ store, clock, log: LOG, files: configFiles({ global: "", chats: {} }) });
  const lead = { id: "lead", definition: "lead" };
  const scope = { user: USER, chat: CHAT, session: "s1", turn: "t1" };
  const drew: Usage = { calls: 1, input: 12, cacheRead: 0, cacheWrite: 0, output: 1_024, imageOutput: 1_024 };
  book.begin("t1");
  let seq = 0;
  for (const event of [{ kind: "agent_started", definition: "lead", connection: "c", model: "m", session: "s1", given: [], operation: "lead" }, { kind: "agent_ended", status: "done", usage: drew }] as TraceEvent[]) book.record({ seq: (seq += 1), run: "t1", scope, at: clock.now(), agent: lead, event });
  book.end("t1");
  await book.settled();
  const again = new UsageBook({ store, clock, log: LOG, files: configFiles({ global: "", chats: {} }) });
  expect((await again.run(USER, "t1"))?.agents[0]?.usage.imageOutput).toBe(1_024);
});

test("a search by meaning's spend is kept in the day apart, priced at the price the user entered for its model, and counted in no cap", async () => {
  const fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      const input = (JSON.parse(String(init?.body)) as { input: string[] }).input;
      return new Response(JSON.stringify({ model: "fixture-embed", data: input.map((text, index) => ({ index, embedding: [text.length, index] })), usage: { prompt_tokens: 40, total_tokens: 40 } }), { status: 200, headers: { "content-type": "application/json" } });
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], config: "embedding:\n  connection: Shelf\n  model: fixture-embed\nlimits:\n  day:\n    tokens: 1\n" }));
  await s.harness.models.save(USER, { name: "Shelf", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "fixture-chat", limits: { "fixture-embed": { cost: { input: 0.02, output: 0 } } } }, KEY);
  expect((await s.harness.models.embed(USER, ["the harbour log", "the tide table"])).status).toBe("embedded");
  await s.harness.models.embed(USER, ["the gulls"]);
  const embeddings = await s.harness.usage.day(USER, "embeddings");
  expect(embeddings).toMatchObject({ calls: 2, input: 80, output: 0 });
  expect(embeddings.cost?.total).toBeCloseTo((80 * 0.02) / 1e6, 12);
  // No cap counts it: the day's spend of agents is untouched, under a cap of a single token.
  expect((await s.harness.usage.day(USER)).calls).toBe(0);
});

test("each request of a search by meaning is a call in the day: a try that failed and one refused for its length and split, each with what its answer said it spent", async () => {
  let n = 0;
  const fetch = Object.assign(
    async (_url: unknown, init?: RequestInit) => {
      n += 1;
      const input = (JSON.parse(String(init?.body)) as { input: string[] }).input;
      // The first try: the server is busy, and says nothing of what it spent.
      if (n === 1) return new Response(JSON.stringify({ error: { message: "busy" } }), { status: 503, headers: { "content-type": "application/json" } });
      // Two texts at once are refused for their length, and say what reading them cost.
      if (input.length > 1) return new Response(JSON.stringify({ error: { message: "input is too long" }, usage: { prompt_tokens: 7, total_tokens: 7 } }), { status: 413, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: [text.length, index] })), usage: { prompt_tokens: 20, total_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } });
    },
    { preconnect: (): void => undefined },
  );
  const s = (open = await stage({ fetch, answers: [], config: "calls:\n  retryWaitSeconds: 0\nembedding:\n  connection: Shelf\n  model: fixture-embed\n" }));
  await s.harness.models.save(USER, { name: "Shelf", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "fixture-chat" }, KEY);
  // The busy try, the try again, then the two texts refused together and sent one by one.
  // The wait before the try again is on the harness's clock: moved on until the search is answered.
  let answered = false;
  const searching = s.harness.models.embed(USER, ["the gulls"]).finally(() => (answered = true));
  while (!answered) {
    await Bun.sleep(1);
    s.clock.advance(0);
  }
  expect((await searching).status).toBe("embedded");
  expect((await s.harness.models.embed(USER, ["the harbour log", "the tide table"])).status).toBe("embedded");
  expect(n).toBe(5);
  expect(await s.harness.usage.day(USER, "embeddings")).toMatchObject({ calls: 5, input: 0 + 20 + 7 + 20 + 20 });
});

test("a day's book of the published build is read on: what it held counts with what this build adds, its calls unpriced and never free", async () => {
  const s = await staged((_who, n) => streamed(anthropicStream(anthropicTurn(n === 1 ? { tool: TODO, usage: { input: 1_000, output: 200 } } : { text: "<reply>Seven gulls.</reply>", usage: { input: 1_200, output: 20 } }))));
  // The published build's hour of spend: two calls, kept before costs were.
  const at = s.clock.now() - 3_600_000;
  const hour = new Date(Math.floor(at / 3_600_000) * 3_600_000).toISOString().slice(0, 13);
  await s.env.store.set({ user: USER }, `usage/hours/${hour}`, { spends: [{ at, in: "turn", calls: 2, input: 3_000, cacheRead: 0, cacheWrite: 0, output: 100 }] });
  // A harness started over the store it left, as the update starts one.
  await s.restart(true);
  await connect(s);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const rate = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6")!.cost;
  const day = await s.harness.usage.day(USER);
  expect([day.calls, day.input, day.output]).toEqual([4, 5_200, 320]);
  expect(day.cost?.unpriced).toBe(2);
  expect(day.cost?.total).toBeCloseTo((2_200 * rate.input + 220 * rate.output) / 1e6, 12);
});

test("a session file's mark of a turn as the published build wrote it is read on: a later run of the turn counts its limits on from it and carries its own cost alone", async () => {
  const s = await staged((_who, _n) => streamed(anthropicStream(anthropicTurn({ text: "<reply>Seven gulls.</reply>", usage: { input: 2_000, output: 100 } }))), "limits:\n  turn:\n    calls: 1\n", true);
  await connect(s);
  // Seed a Build 4 `.jsonl` session file with t1 halted at its call limit and a published spent mark: no cost, and no count of the limits apart.
  const folder = join(s.dir, "files", "chats", CHARACTER, CHAT, "sessions", "s1");
  await mkdir(folder, { recursive: true });
  const lines = [
    lineOf({ type: "session", version: 1, id: "s1", user: USER, chat: CHAT, at: 0 }),
    lineOf({ type: "opened", id: "o-1", parent: null, at: 0 }),
    lineOf({ type: "turn", id: "tr-1", parent: "o-1", at: 0, turn: "t1", kind: "new", lead: "chief" }),
    lineOf({ type: "spent", id: "sp-1", parent: "tr-1", at: 10, turn: "t1", usage: { calls: 1, input: 1_000, cacheRead: 0, cacheWrite: 0, output: 200 }, rounds: 1, ms: 10 }),
    lineOf({ type: "halted", id: "h-1", parent: "tr-1", at: 10, turn: "t1", cause: "limit", limit: { level: "turn", limit: "calls", used: 1, max: 1 }, shown: "", lead: { definition: "chief", connection: "Harbour", model: "claude-sonnet-4-6" }, from: "tr-1", whole: false }),
  ];
  await writeFile(join(folder, "s1.jsonl"), `${lines.join("\n")}\n`, "utf8");
  // Without extra calls, resuming counts on from the published `.jsonl` mark (1 call already used) and hits the 1-call limit immediately.
  expect((await s.turn(request("t1", { lead: "chief", resume: {} }))).outcome.status).toBe("limit");
  // Given 1 more call, the later run releases and carries its own priced cost alone.
  const later = (await s.turn(request("t1", { lead: "chief", resume: { more: { calls: 1 } } }))).outcome;
  expect(later.status).toBe("released");
  const second = (s.trace.of("call_ended") as Of<"call_ended">[]).at(-1)!.event.usage;
  expect(later.usage.calls).toBe(1);
  expect(later.usage.cost?.total).toBeCloseTo(second.cost?.total ?? 0, 12);
  expect(later.usage.cost?.unpriced).toBeUndefined();
});

// By part and by miss: the provider's own counts laid over the request's parts in the order it reads them.

test("each call's request is given by part as its provider counted it: the parts add up to what it was sent, read and wrote, and their costs to what its request cost", async () => {
  const s = await helped();
  for (const record of s.trace.of("call_ended") as Of<"call_ended">[]) {
    const { usage } = record.event;
    const { parts } = record.event;
    expect(parts?.length).toBeGreaterThan(0);
    const sum = (pick: (part: NonNullable<typeof parts>[number]) => number): number => (parts ?? []).reduce((n, part) => n + pick(part), 0);
    expect([sum((part) => part.tokens), sum((part) => part.cacheRead), sum((part) => part.cacheWrite)]).toEqual([usage.input, usage.cacheRead, usage.cacheWrite]);
    expect(sum((part) => part.cost ?? 0)).toBeCloseTo((usage.cost?.input ?? 0) + (usage.cost?.cacheRead ?? 0) + (usage.cost?.cacheWrite ?? 0), 12);
    // With the answer's share they add up to what the call cost.
    expect(sum((part) => part.cost ?? 0) + (record.event.answerCost ?? 0)).toBeCloseTo(usage.cost?.total ?? 0, 12);
    // The cache is a prefix: the opening is the first part read.
    expect(parts?.[0]?.part === "opening" || parts?.[0]?.part === "tools").toBe(true);
  }
});

test("a call that read less of its agent's front than the provider held after the last says how much it missed, what that cost, and that nothing it sent had changed", async () => {
  const rate = anthropicProvider().getModels().find((m) => m.id === "claude-sonnet-4-6")!.cost;
  const s = await staged((_who, n) =>
    // The first call writes 5,000 tokens to the cache; the second reads 3,000 of them.
    streamed(anthropicStream(anthropicTurn(n === 1 ? { tool: TODO, usage: { input: 200, output: 30, cacheWrite: 5_000 } } : { text: "<reply>Seven gulls.</reply>", usage: { input: 2_300, output: 10, cacheRead: 3_000 } }))),
  );
  await connect(s);
  expect((await s.turn(request("t1", { lead: "chief" }))).outcome.status).toBe("released");
  const cache = (s.trace.of("call_ended") as Of<"call_ended">[])[1]!.event.cache;
  expect(cache?.cold).toBeUndefined();
  expect(cache?.expected).toBe(5_000);
  expect(cache?.missed).toBe(2_000);
  expect(cache?.missCost).toBeCloseTo((2_000 * (rate.cacheWrite - rate.cacheRead)) / 1e6, 12);
  expect(cache?.differs).toBeUndefined();
});

test("a run's usage is told by the connection and model that served it", async () => {
  const s = await helped();
  const run = await s.harness.usage.run(USER, s.trace.records[0]!.run);
  const connections = run?.connections;
  expect(connections?.map(({ connection, model, usage }) => [connection, model, usage.calls])).toEqual([["Harbour", "claude-sonnet-4-6", 3]]);
});
