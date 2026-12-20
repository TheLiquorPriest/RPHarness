// CONTRACT-SPEC §3.1. Invented blocks exercise the Pi provider prefix boundaries.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { getSystemMessageText } from "@earendil-works/pi-ai/utils/text";
import { defineExtension, section } from "@earendil-works/pi-durable";
import { applyPromptBreakpoints, compileZonedPrompt, diffPromptZoneBreakdowns, PromptZoneViolationError,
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
  assert.deepEqual(out.breakdown.map(row => row.cacheBreakpointApplied), [true, false, false, false]);
  assert.deepEqual(out.systemBlocks.filter(s => s.cacheControl).map(s => s.id), ["b"]);
  assert.deepEqual(out.systemBlocks.map(s => s.id), ["first", "a", "b"]);
  assert.deepEqual(out.workingSetBlocks.map(s => s.id), ["zed", "article"]);
  assert.deepEqual(out.volatileBlocks.map(s => s.id), ["delta"]);
  const stateless = compileZonedPrompt(input, { provider: "anthropic", statelessWindow: true, estimate: { charsPerToken: 2 } });
  assert.deepEqual(stateless.breakdown.map(row => row.cacheBreakpointApplied), [true, false, true, false]);
  assert.deepEqual(stateless.systemBlocks.filter(s => s.cacheControl).map(s => s.id), ["b", "article"]);
  assert.deepEqual(stateless.workingSetBlocks, []);
  assert.deepEqual(stateless.volatileBlocks, []);
});

test("standing mode keeps systemBlocks strictly to z0+z1 while statelessWindow materializes z0..z3", () => {
  const input = [block("A", 0), block("B", 0), block("C", 1), block("D", 2), block("E", 3)];
  const hint = { type: "ephemeral" };
  for (const options of [{ provider: "anthropic" }, { provider: "custom", supportsEphemeralBreakpoints: true }]) {
    const standing = compileZonedPrompt(input, options);
    assert.deepEqual(standing.systemBlocks.map(s => s.id), ["A", "B", "C"]);
    assert.deepEqual(standing.systemBlocks.map(s => s.cacheControl), [undefined, hint, hint]);
    assert.deepEqual(standing.workingSetBlocks.map(s => s.id), ["D"]);
    assert.deepEqual(standing.volatileBlocks.map(s => s.id), ["E"]);
    assert.deepEqual(standing.breakdown.map(row => row.cacheBreakpointApplied), [true, true, false, false]);

    const stateless = compileZonedPrompt(input, { ...options, statelessWindow: true });
    assert.deepEqual(stateless.systemBlocks.map(s => s.cacheControl), [undefined, hint, hint, hint, undefined]);
    assert.deepEqual(stateless.breakdown.map(row => row.cacheBreakpointApplied), [true, true, true, false]);
  }
  const automatic = (provider: string, content: string) => {
    const out = compileZonedPrompt([...input.slice(0, -1), { ...input[4], content }], { provider });
    assert.ok(out.systemBlocks.every(segment => !("cacheControl" in segment)));
    return JSON.stringify([out.systemBlocks, out.breakdown[0].prefixHash, out.breakdown[1].prefixHash]);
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

test("multi-turn standing sessions keep messages[0] byte-identical to z0+z1 while z2 and z3 mutate", async () => {
  let tick = "tick-1";
  let workingItem = "index-v1";
  const s = await seat({
    promptMap: { items: [{ marker: "working-map", kind: "file", tokens: 3 }] },
    extensions: [
      ...createRphToolsExtensions({ harness: () => s.harness }),
      defineExtension({
        name: "test.live",
        sections: [
          section("rph.actor", () => "actor-identity-stable", { tag: false }),
          section("z2.at_hand", () => workingItem, { tag: false }),
          section("test.clock", () => tick, { tag: false }),
        ],
      }),
    ],
  });
  try {
    const faux = fauxProvider({ api: "anthropic-messages", provider: "local", tokensPerSecond: 100000 });
    s.models.setProvider(faux.provider);
    await s.root.configure({ model: { provider: "local", modelId: faux.models[0].id }, instructions: "fixed" }, ctx);
    const hint = { type: "ephemeral", ttl: "1h" };
    const captured: Array<{ systemText: string; userTexts: string[]; payload: { system: Array<{ type: string; text: string; cache_control?: unknown }>; messages: Array<{ role: string; content: Array<{ type: string; text: string; cache_control?: unknown }> }> } }> = [];
    faux.setResponses([
      async ({ messages }, options, _state, model) => {
        const initial = messages[0];
        assert.equal(initial.role, "system");
        const systemText = getSystemMessageText(initial);
        const userTexts = messages.slice(1).filter(m => m.role === "user").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content));
        const payload = {
          system: [{ type: "text", text: systemText, cache_control: hint }],
          messages: messages.slice(1).map(m => ({
            role: m.role,
            content: [{ type: "text", text: typeof m.content === "string" ? m.content : "ok", ...(m === messages.at(-1) ? { cache_control: hint } : {}) }],
          })),
        };
        await options!.onPayload!(payload, model);
        captured.push({ systemText, userTexts, payload });
        return fauxAssistantMessage("reply-1");
      },
      async ({ messages }, options, _state, model) => {
        const initial = messages[0];
        assert.equal(initial.role, "system");
        const systemText = getSystemMessageText(initial);
        const userTexts = messages.slice(1).filter(m => m.role === "user").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content));
        const payload = {
          system: [{ type: "text", text: systemText, cache_control: hint }],
          messages: messages.slice(1).map(m => ({
            role: m.role,
            content: [{ type: "text", text: typeof m.content === "string" ? m.content : "ok", ...(m === messages.at(-1) ? { cache_control: hint } : {}) }],
          })),
        };
        await options!.onPayload!(payload, model);
        captured.push({ systemText, userTexts, payload });
        return fauxAssistantMessage("reply-2");
      },
    ]);
    assert.equal((await (await s.root.submit({ type: "input", content: "turn-1" }, ctx)).wait(ctx)).status, "done");
    workingItem = "index-v2";
    tick = "tick-2";
    assert.equal((await (await s.root.submit({ type: "input", content: "turn-2" }, ctx)).wait(ctx)).status, "done");
    assert.equal(captured.length, 2);
    // messages[0] holds strictly z0 + z1 and stays byte-identical across turns despite z2/z3 mutations.
    assert.equal(captured[0].systemText, captured[1].systemText);
    assert.match(captured[0].systemText, /fixed/);
    assert.match(captured[0].systemText, /actor-identity-stable/);
    assert.doesNotMatch(captured[0].systemText, /working-map|index-v1|index-v2|tick-1|tick-2/);
    // z2 blocks emitted as append-only turn frames; z3 volatile text appears at the tail of each turn.
    assert.ok(captured[0].userTexts.some(t => t.includes("working-map") && t.includes("index-v1")));
    assert.ok(captured[0].userTexts.at(-1)!.includes("tick-1"));
    assert.ok(captured[1].userTexts.some(t => t.includes("index-v2")));
    assert.ok(captured[1].userTexts.at(-1)!.includes("tick-2"));
    // Turn 2 places <= 4 cache_control breakpoints across [end(z0), end(z1), last_settled_turn_prefix] and none on volatile tail.
    const t2 = captured[1].payload;
    assert.equal(t2.system.map(part => part.text).join(""), captured[1].systemText);
    assert.deepEqual(t2.system.map(part => part.cache_control), [hint, hint]);
    const msgMarks = t2.messages.map(m => m.content.filter(c => c.cache_control).length);
    assert.equal(msgMarks.at(-1), 0);
    assert.equal(msgMarks.slice(0, -1).reduce((a, b) => a + b, 0), 1);
    const totalMarks = t2.system.filter(p => p.cache_control).length + msgMarks.reduce((a, b) => a + b, 0);
    assert.ok(totalMarks <= 4 && totalMarks === 3);
  } finally { await s.close(); }
});

test("applyPromptBreakpoints caps ephemeral marks at <= 4 across z0, z1, settled history and tools", () => {
  const compiled = compileZonedPrompt([
    { id: "z0", zone: 0, slot: "z0", role: "system", content: "base-rules", volatility: "static" },
    { id: "z1", zone: 1, slot: "z1", role: "system", content: "stable-seat", volatility: "session_stable" },
    { id: "z2", zone: 2, slot: "z2", role: "user", content: "working-set", volatility: "working_set" },
    { id: "z3", zone: 3, slot: "z3", role: "user", content: "volatile-clock", volatility: "volatile" },
  ], { provider: "anthropic" });
  const payload: {
    system: Array<{ type: string; text: string; cache_control?: { type: string } }>;
    tools: Array<{ name: string; cache_control?: { type: string } }>;
    messages: Array<{ role: string; content: string | Array<{ type: string; text: string; cache_control?: { type: string } }> }>;
  } = {
    system: [{ type: "text", text: "base-rules\n\nstable-seat", cache_control: { type: "ephemeral" } }],
    tools: [{ name: "t1", cache_control: { type: "ephemeral" } }],
    messages: [
      { role: "user", content: "earlier-turn" },
      { role: "assistant", content: [{ type: "text", text: "earlier-reply" }] },
      { role: "user", content: [{ type: "text", text: "current-turn\n\nvolatile-clock", cache_control: { type: "ephemeral" } }] },
    ],
  };
  applyPromptBreakpoints(payload, compiled.systemBlocks, { provider: "anthropic" });
  assert.equal(payload.system.length, 2);
  assert.deepEqual(payload.system.map(p => Boolean(p.cache_control)), [true, true]);
  assert.equal(Boolean((payload.messages[1].content as Array<{ cache_control?: unknown }>)[0].cache_control), true);
  assert.equal(Boolean((payload.messages[2].content as Array<{ cache_control?: unknown }>)[0].cache_control), false);
  const count = payload.system.filter(p => p.cache_control).length +
    payload.tools.filter(t => t.cache_control).length +
    payload.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(c => c.cache_control).length;
  assert.ok(count <= 4);
});
