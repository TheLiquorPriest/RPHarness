// CONTRACT-SPEC §3.1. Invented blocks exercise the Pi provider prefix boundaries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { getSystemMessageText } from "@earendil-works/pi-ai/utils/text";
import { defineExtension, section } from "@earendil-works/pi-durable";
import { compileZonedPrompt, diffPromptZoneBreakdowns, PromptZoneViolationError,
  type PromptCacheZone, type PromptZoneBlock } from "../../src/prompts/index.ts";
import { createRphToolsExtensions } from "../../src/tools/window/tools.ts";
import { ctx, seat } from "../core/session.ts";

const ranks = ["static", "session_stable", "working_set", "volatile"] as const;
function block(id: string, zone: PromptCacheZone, orderIndex?: number): PromptZoneBlock {
  return { id, zone, orderIndex, slot: id, role: "system", content: id, volatility: ranks[zone] };
}

test("each zone admits precisely its volatility rank and lower ranks", () => {
  for (const zone of [0, 1, 2, 3] as const) {
    for (const [rank, volatility] of ranks.entries()) {
      const input = { ...block("test", zone), volatility };
      if (rank <= zone) assert.deepEqual(compileZonedPrompt([input]).blocks, [input]);
      else assert.throws(() => compileZonedPrompt([input]), error =>
        error instanceof PromptZoneViolationError && error.blockId === input.id &&
        error.zone === zone && error.volatility === volatility);
    }
  }
});

test("zone order is stable by explicit or original index and ID, with calibrated counts", () => {
  const input = Object.freeze([block("delta", 3), block("b", 0), block("a", 0, 1),
    block("first", 0, 0), block("zed", 2), block("article", 2)]);
  const out = compileZonedPrompt(input, { provider: "anthropic", estimate: { charsPerToken: 2 } });
  assert.deepEqual(out.breakdown.map(row => row.blockIds), [["first", "a", "b"], [], ["zed", "article"], ["delta"]]);
  assert.deepEqual(out.breakdown.map(row => row.estimatedTokens), [5, 0, 6, 3]);
  assert.equal(out.totalEstimatedTokens, 14);
  assert.equal(out.breakdown[0].prefixHash, out.breakdown[1].prefixHash);
  assert.deepEqual(out.breakdown.map(row => row.cacheBreakpointApplied), [true, false, true, false]);
  assert.deepEqual(out.systemBlocks.filter(s => s.cacheControl).map(s => s.id), ["b", "article"]);
});

test("only the final block of a supported, nonvolatile zone receives an ephemeral hint", () => {
  const input = [block("A", 0), block("B", 0), block("C", 1), block("D", 2), block("E", 3)];
  for (const options of [{ provider: "anthropic" }, { provider: "custom", supportsEphemeralBreakpoints: true }]) {
    const out = compileZonedPrompt(input, options);
    const hint = { type: "ephemeral" };
    assert.deepEqual(out.systemBlocks.map(s => s.cacheControl), [undefined, hint, hint, hint, undefined]);
    assert.deepEqual(out.breakdown.map(row => row.cacheBreakpointApplied), [true, true, true, false]);
  }
  const automatic = (provider: string, content: string) => {
    const out = compileZonedPrompt([...input.slice(0, -1), { ...input[4], content }], { provider });
    assert.ok(out.systemBlocks.every(segment => !("cacheControl" in segment)));
    return JSON.stringify(out.systemBlocks.slice(0, -1));
  };
  assert.equal(automatic("openai", "one"), automatic("gemini", "two"));
  assert.equal(automatic("openai", "one"), automatic("openai", "three"));
  assert.ok(input.every(b => !("cacheControl" in b)));
});

test("cumulative SHA-256 isolates the first changed block, including same-ID edits and deletions", () => {
  const input = [block("A", 0), block("B", 1), block("C", 1), block("D", 2), block("E", 3)];
  const prev = compileZonedPrompt(input);
  assert.equal(diffPromptZoneBreakdowns(prev.breakdown, compileZonedPrompt(input).breakdown), undefined);
  for (const [index, changed] of input.entries()) {
    const next = compileZonedPrompt(input.map((b, i) => i === index ? { ...b, content: "é\n\u0000" } : b));
    for (const row of next.breakdown) {
      assert.match(row.prefixHash, /^[0-9a-f]{64}$/);
      assert.equal(row.prefixHash === prev.breakdown[row.zone].prefixHash, row.zone < changed.zone);
    }
    const diff = diffPromptZoneBreakdowns(prev.breakdown, next.breakdown);
    assert.equal(diff?.zone, changed.zone);
    assert.deepEqual(diff?.blockIds, [changed.id]);
    assert.deepEqual(diffPromptZoneBreakdowns(structuredClone(prev), structuredClone(next)), diff);
  }
  const removed = compileZonedPrompt(input.slice(0, -1));
  assert.deepEqual(diffPromptZoneBreakdowns(prev.breakdown, removed.breakdown)?.blockIds, ["E"]);
  const split = (a: string, b: string) => compileZonedPrompt([
    { ...input[1], content: a }, { ...input[2], content: b },
  ]).breakdown[1].prefixHash;
  assert.notEqual(split("x", "yz"), split("xy", "z"));
});

test("Pi generation orders the baseline only and refines native checkpoints without changing text or TTL", async () => {
  const s = await seat({ promptMap: { items: [{ marker: "index", kind: "file", tokens: 3 }] },
    extensions: [...createRphToolsExtensions({ harness: () => s.harness }),
      defineExtension({ name: "test.live", sections: [section("test.clock", () => "tick", { tag: false })] })] });
  try {
    const faux = fauxProvider({ api: "anthropic-messages", provider: "local", tokensPerSecond: 100000 });
    s.models.setProvider(faux.provider);
    await s.root.configure({ model: { provider: "local", modelId: faux.models[0].id }, instructions: "fixed" }, ctx);
    const hint = { type: "ephemeral", ttl: "1h" };
    let prompt = "";
    const payload = { system: [{ type: "text", text: "", cache_control: hint }],
      messages: [{ role: "user", content: [{ type: "text", text: "turn", cache_control: hint }] }] };
    faux.setResponses([async ({ messages }, options, _state, model) => {
      const initial = messages[0];
      assert.equal(initial.role, "system");
      prompt = getSystemMessageText(initial);
      payload.system[0].text = prompt;
      await options!.onPayload!(payload, model);
      return fauxAssistantMessage("ok");
    }]);
    const record = await (await s.root.submit({ type: "input", content: "turn" }, ctx)).wait(ctx);
    assert.equal(record.status, "done");
    assert.match(prompt, /fixed[\s\S]*index[\s\S]*tick$/);
    assert.equal(payload.system.map(part => part.text).join(""), prompt);
    assert.deepEqual(payload.system.map(part => part.cache_control), [hint, hint, undefined]);
    assert.ok(!("cache_control" in payload.messages[0].content[0]));
  } finally { await s.close(); }
});
