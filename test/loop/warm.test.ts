// A warm read as an agent's run records it (series 1.2's plan, its section 5.1): each request tells
// the model layer what the run knows for the cache and whether its agent still works; a warm read
// the layer tells of is traced as work of its own under the handle `<agent>-warm`, with the
// operation `warm`, one call with what the read used, and none of the agent's own records is
// touched; a read that failed is traced as failed; and a request that cannot be replayed is traced
// once as told. Everything here is invented.
import { expect, test } from "bun:test";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { AgentRef } from "../../src/contract";
import { AgentRunner, RunTrace } from "../../src/loop";
import type { AgentLimits } from "../../src/loop/types";
import type { CacheShape, LayerEvent, LayerOptions } from "../../src/model/source";
import { FakeClock, scriptedModel } from "../../src/testing/rig";
import { scope, seated, terms, texts, TraceRecorder, user } from "./support";

const gm: AgentRef = { id: "gm-1", definition: "gm", parent: "lead" };

/** An agent on a scripted model whose stream function, as the model layer does, keeps what each request said for the cache and tells its run `told` as its first request goes out. */
async function rigged(told: readonly LayerEvent[], cache?: () => Pick<CacheShape, "inPlay" | "front">, limits?: AgentLimits): Promise<{ runner: AgentRunner; recorder: TraceRecorder; shapes: CacheShape[] }> {
  const recorder = new TraceRecorder();
  const clock = new FakeClock(5_000);
  const scripted = scriptedModel([{ pieces: [{ text: "Ruled." }], usage: { input: 100, output: 5 } }], { clock });
  const shapes: CacheShape[] = [];
  const streamFn: StreamFn = (model, context, options) => {
    const layered = options as (SimpleStreamOptions & LayerOptions) | undefined;
    if (layered?.cache !== undefined) shapes.push(layered.cache);
    for (const event of told) layered?.heard?.(event);
    return scripted.streamFn(model, context, options);
  };
  const runner = new AgentRunner({ loop: await seated(), agent: gm, trace: new RunTrace(recorder, scope, "run-1", clock), model: scripted.model, streamFn, connection: "connection-a", session: "session-a", texts, terms, ...(cache !== undefined ? { cache } : {}), ...(limits !== undefined ? { limits } : {}) });
  return { runner, recorder, shapes };
}

test("each request tells the layer what the run knows for the cache, and whether its agent still works: yes while its work is under way, no once it has ended", async () => {
  const { runner, shapes } = await rigged([], () => ({ inPlay: true, front: ["The lore of the harbour."] }));
  const work = runner.start({ messages: [user("Rule on the jump.")] });
  await work.done;
  expect(shapes).toHaveLength(1);
  expect({ inPlay: shapes[0]?.inPlay, front: shapes[0]?.front }).toEqual({ inPlay: true, front: ["The lore of the harbour."] });
  // Asked after the work ended, as a warm read falling due then would ask.
  expect(shapes[0]?.working?.()).toBe(false);

  let during: boolean | undefined;
  const live = await rigged([]);
  const scripted = scriptedModel([{ pieces: [{ text: "Ruled." }] }]);
  const asking: StreamFn = (model, context, options) => {
    during = (options as LayerOptions | undefined)?.cache?.working?.();
    return scripted.streamFn(model, context, options);
  };
  const runner2 = new AgentRunner({ loop: await seated(), agent: gm, trace: new RunTrace(live.recorder, scope, "run-2", new FakeClock()), model: scripted.model, streamFn: asking, connection: "connection-a", session: "session-a", texts, terms });
  await runner2.start({ messages: [user("Rule on the jump.")] }).done;
  expect(during).toBe(true);
});

test("a warm read is traced as work of its own under the agent's warm handle, one call with what it used, and the agent's own call stays as it was", async () => {
  const { runner, recorder } = await rigged([{ kind: "warm", model: "scripted", usage: { input: 3, cacheRead: 900, cacheWrite: 0, output: 1 }, ms: 40, after: 270_000 }]);
  const outcome = await runner.start({ messages: [user("Rule on the jump.")] }).done;
  const warm = recorder.records.filter((record) => record.agent?.id === "gm-1-warm");
  expect(warm.map((record) => record.event.kind)).toEqual(["agent_started", "call_started", "call_ended", "agent_ended"]);
  expect(warm[0]).toMatchObject({ agent: { id: "gm-1-warm", definition: "gm", parent: "gm-1" }, event: { operation: "warm", model: "scripted", connection: "connection-a", session: "session-a", given: [] } });
  expect(warm[1]?.event).toMatchObject({ call: 1, sinceLast: 270_000 });
  // Kept as a call's usage is: what was sent holds what the cache answered of it.
  const read = { calls: 1, input: 903, cacheRead: 900, cacheWrite: 0, output: 1 };
  expect(warm[2]?.event).toMatchObject({ call: 1, stop: "stop", usage: read, ms: 40 });
  expect(warm[3]?.event).toMatchObject({ status: "done", usage: read });
  // The agent's own work: one call, its own usage, nothing of the read in it.
  expect(outcome.usage).toMatchObject({ calls: 1, input: 100, cacheRead: 0, output: 5 });
  expect(recorder.of("call_ended").filter((record) => record.agent?.id === "gm-1")).toHaveLength(1);
});

test("a warm read on a priced model carries what it cost on its call and on its work, as a call's usage does", async () => {
  const cost = { input: 0.000009, output: 0.000015, cacheRead: 0.00027, cacheWrite: 0, total: 0.000294 };
  const { runner, recorder } = await rigged([{ kind: "warm", model: "scripted", usage: { input: 3, cacheRead: 900, cacheWrite: 0, output: 1 }, cost, ms: 40, after: 270_000 }]);
  await runner.start({ messages: [user("Rule on the jump.")] }).done;
  const warm = recorder.records.filter((record) => record.agent?.id === "gm-1-warm");
  const read = { calls: 1, input: 903, cacheRead: 900, cacheWrite: 0, output: 1, cost };
  expect(warm[2]?.event).toMatchObject({ kind: "call_ended", usage: read });
  expect(warm[3]?.event).toMatchObject({ kind: "agent_ended", usage: read });
});

test("a warm read's tokens count against a limit on tokens sent as a call's do, the cache's at its weight, and a limit on the agent's calls is not spent on it", async () => {
  const { runner } = await rigged([{ kind: "warm", model: "scripted", usage: { input: 3, cacheRead: 50_000, cacheWrite: 0, output: 1 }, ms: 40, after: 270_000 }], undefined, { calls: 3, tokensIn: 100_000 });
  await runner.start({ messages: [user("Rule on the jump.")] }).done;
  const left = runner.left();
  // One call was the agent's own; the read is none of its calls.
  expect(left.calls).toBe(2);
  // Sent: the agent's own 100, and the read's 3 with its 50,000 from the cache at the cached weight. Never more left than before the read.
  expect(left.tokensIn).toBeLessThan(100_000 - 100 - 3);
  expect(left.tokensIn).toBeGreaterThan(100_000 - 100 - 50_003);
});

test("a warm read that failed is traced as failed with the layer's words, and a request that cannot be replayed is traced as told", async () => {
  const { runner, recorder } = await rigged([
    { kind: "warm", model: "scripted", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, ms: 12, after: 270_000, error: "529 The provider is overloaded." },
    { kind: "warm_unmade", why: "unreplayable" },
  ]);
  await runner.start({ messages: [user("Rule on the jump.")] }).done;
  const warm = recorder.records.filter((record) => record.agent?.id === "gm-1-warm");
  expect(warm[2]?.event).toMatchObject({ kind: "call_ended", stop: "error", error: "529 The provider is overloaded." });
  expect(warm[3]?.event).toMatchObject({ kind: "agent_ended", status: "failed" });
  expect(recorder.of("warm_unmade").map((record) => [record.agent?.id, record.event.why])).toEqual([["gm-1", "unreplayable"]]);
});

test("a read's reckoning is traced as the read's own work where it is made, before its records, and as the agent's where it is let go; a read that could not be reckoned, as told", async () => {
  const reckoning = { tokens: 28_000, counted: "estimated" as const, warmCost: 0.0084, missCost: 0.105, least: 0.05 };
  const { runner, recorder } = await rigged([
    { kind: "warm_judged", made: true, savings: 0.0966, ...reckoning },
    { kind: "warm", model: "scripted", usage: { input: 3, cacheRead: 28_000, cacheWrite: 0, output: 1 }, ms: 40, after: 270_000 },
    { kind: "warm_judged", made: false, savings: 0.01, ...reckoning, tokens: 4_000 },
    { kind: "warm_unjudged", why: "unpriced" },
  ]);
  await runner.start({ messages: [user("Rule on the jump.")] }).done;
  expect(recorder.of("warm_judged").map((record) => [record.agent?.id, record.agent?.parent, record.event.made])).toEqual([
    ["gm-1-warm", "gm-1", true],
    ["gm-1", "lead", false],
  ]);
  const warm = recorder.records.filter((record) => record.agent?.id === "gm-1-warm").map((record) => record.event.kind);
  expect(warm).toEqual(["warm_judged", "agent_started", "call_started", "call_ended", "agent_ended"]);
  expect(recorder.of("warm_unjudged").map((record) => [record.agent?.id, record.event.why])).toEqual([["gm-1", "unpriced"]]);
});
