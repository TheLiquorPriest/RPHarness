// A model an earlier pin of pi-ai listed and the pinned one no longer does keeps what it had: a
// connection on `claude-sonnet-4-5` (pi-ai 1.7.0 lists it, 1.8.0 does not) has the window, the longest
// reply and the inputs it had, told as an earlier catalogue's, and its call goes out as it did on
// 1.7.0 (`fixtures/carried-request.json`, made on 1.7.0 by `fixtures/make-carried-request.ts`), priced
// as that catalogue priced it. What the user entered for it governs, and a model the pinned catalogue lists takes the catalogue's. The
// table of carried models holds none the pinned catalogue lists. Every text is invented.
import { afterEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import table from "../../src/model/carried-models.json";
import type { Rig } from "./support";
import { anthropicStream, anthropicTurn, eventStream, rig, USER } from "./support";
import { carriedRequest, connectionOn, DROPPED } from "./fixtures/carried-request";
import kept from "./fixtures/carried-request.json";

const KEY = "sk-ant-api03-Ferry0123456789abcdefTide";

let r: Rig | undefined;
afterEach(async () => {
  await r?.done();
  r = undefined;
});

/** A rig whose Anthropic server answers every call. */
function anthropic(): Rig {
  r = rig({ script: () => eventStream(anthropicStream(anthropicTurn({ text: "A reef." }))) });
  return r;
}

test("a connection on a model the pinned catalogue dropped has the window, the longest reply, the inputs and the price it had on 1.7.0, told as an earlier catalogue's", async () => {
  const made = anthropic();
  const saved = await made.layer.api.save(USER, connectionOn(DROPPED), KEY);
  // pi-ai 1.7.0's entry: a window of 200,000, a reply of 64,000, text and pictures, $3 and $15 a million tokens.
  expect(await made.layer.api.limits(USER, saved.id)).toEqual({ contextWindow: { tokens: 200_000, from: "earlier" }, maxTokens: { tokens: 64_000, from: "earlier" }, pictures: { takes: true, from: "earlier" }, audio: null, video: null, cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, from: "earlier" }, asked: [] });
});

test("its call goes out as it did on pi-ai 1.7.0", async () => {
  expect(kept.piAi).toBe("1.7.0");
  const sent = await carriedRequest();
  expect(sent.piAi).not.toBe("1.7.0");
  expect(sent.body).toEqual(kept.body);
});

test("what the user entered for it governs", async () => {
  const made = anthropic();
  const saved = await made.layer.api.save(USER, { ...connectionOn(DROPPED), limits: { [DROPPED]: { contextWindow: 120_000, maxTokens: 8_000, pictures: false } } }, KEY);
  expect(await made.layer.api.limits(USER, saved.id)).toEqual({ contextWindow: { tokens: 120_000, from: "user" }, maxTokens: { tokens: 8_000, from: "user" }, pictures: { takes: false, from: "user" }, audio: null, video: null, cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, from: "earlier" }, asked: [] });
});

test("a model the pinned catalogue lists takes the catalogue's, and the table carries none it lists", async () => {
  const made = anthropic();
  const saved = await made.layer.api.save(USER, connectionOn("claude-opus-4-5"), KEY);
  const limits = await made.layer.api.limits(USER, saved.id);
  expect([limits.contextWindow?.from, limits.maxTokens?.from, limits.pictures?.from]).toEqual(["pi", "pi", "pi"]);

  const data = join(import.meta.dir, "..", "..", "node_modules", "@earendil-works", "pi-ai", "dist", "providers", "data");
  const listed = new Set<string>();
  for (const name of readdirSync(data)) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    for (const models of Object.values((await Bun.file(join(data, name)).json()) as Record<string, Record<string, { provider: string }>>)) {
      for (const [key, model] of Object.entries(models)) listed.add(`${model.provider} ${key}`);
    }
  }
  const carried = Object.entries(table.models as Record<string, Record<string, unknown>>).flatMap(([provider, models]) => Object.keys(models).map((key) => `${provider} ${key}`));
  expect(carried.length).toBeGreaterThan(0);
  expect(carried.filter((entry) => listed.has(entry))).toEqual([]);
});
