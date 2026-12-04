import { describe, expect, test } from "bun:test";
import { USER, bodyOf, failed, json, rig } from "./support";

const KEY = "sk-harbour-embed-0123456789";

describe("embed", () => {
  test("with no embedding connection, embed answers that none is set; naming a connection whose provider offers none is reported", async () => {
    const r = rig();
    await r.layer.api.save(USER, { name: "Claude", provider: "anthropic", auth: "key", model: "claude-sonnet-4-5" }, KEY);
    expect(await r.layer.api.embed(USER, ["a quay"])).toMatchObject({ status: "none" });
    r.configs.global = "embedding:\n  connection: Claude\n  model: any\n";
    const named = await r.layer.api.embed(USER, ["a quay"]);
    expect(named.status).toBe("failed");
    expect(named.status === "failed" && named.words).toContain("offers no embeddings");
    expect(r.sent).toHaveLength(0);
    expect((await r.layer.api.list(USER)).providers.filter((p) => p.embeds).map((p) => p.id)).toEqual(["openai", "google", "mistral", "openai-compatible"]);
    await r.done();
  });

  test("on scripted OpenAI-compatible, Google and Mistral servers, texts come back as vectors in order and in batches; a 429 is tried again; no key is in failure words", async () => {
    let busy = true;
    const r = rig({
      script: (sent) => {
        if (sent.url.includes(":batchEmbedContents")) return json({ embeddings: (bodyOf(sent).requests as unknown[]).map((_, i) => ({ values: [i, 0.5] })) });
        if (sent.url.startsWith("https://api.mistral.ai")) return failed(401, { message: `bad key ${KEY}` });
        if (busy) {
          busy = false;
          return failed(429, { error: { message: "slow down" } });
        }
        const input = bodyOf(sent).input as string[];
        // Given back out of order: the layer puts them in order by index.
        return json({ model: "served-embed", data: input.map((t, index) => ({ index, embedding: [t.length, index] })).reverse(), usage: { total_tokens: 3 } });
      },
      global: "calls:\n  retryWaitSeconds: 0\nembedding:\n  connection: Local\n  model: served-embed\n  batch: 2\n",
    });
    await r.layer.api.save(USER, { name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" }, KEY);
    const local = await r.clock.settle(r.layer.api.embed(USER, ["a", "bb", "ccc"]));
    expect(local).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[1, 0], [2, 1], [3, 0]] });
    expect(r.sent.map((s) => [s.url, s.redirect, s.headers.authorization])).toEqual([
      ["http://127.0.0.1:8080/v1/embeddings", "error", `Bearer ${KEY}`],
      ["http://127.0.0.1:8080/v1/embeddings", "error", `Bearer ${KEY}`],
      ["http://127.0.0.1:8080/v1/embeddings", "error", `Bearer ${KEY}`],
    ]);

    await r.layer.api.save(USER, { name: "Gemini", provider: "google", auth: "key", model: "gemini-2.5-flash" }, KEY);
    r.configs.global = "embedding:\n  connection: Gemini\n  model: gemini-embedding-001\n";
    expect(await r.layer.api.embed(USER, ["x", "y"])).toEqual({ status: "embedded", connection: "Gemini", model: "gemini-embedding-001", vectors: [[0, 0.5], [1, 0.5]] });
    expect(r.sent.at(-1)?.url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents?key=${KEY}`);

    await r.layer.api.save(USER, { name: "Mistral", provider: "mistral", auth: "key", model: "mistral-small-latest" }, KEY);
    r.configs.global = "embedding:\n  connection: Mistral\n  model: mistral-embed\n";
    const refused = await r.layer.api.embed(USER, ["x"]);
    expect(r.sent.at(-1)?.url).toBe("https://api.mistral.ai/v1/embeddings");
    expect(refused.status).toBe("failed");
    expect(refused.status === "failed" && refused.words).not.toContain(KEY);
    await r.done();
  });

  test("a text longer than one text may be is embedded from its start, with the others of its batch, and said in the log once; the text given stays whole; a model that refuses a text as too long is answered with the setting to change", async () => {
    // Invented: one text far longer than the 16 characters (5 tokens at 3.2 characters each) the setting lets one text be.
    const long = "The harbor master's ledger lists every boat that came in on the spring tide.";
    const texts = Object.freeze(["a quay", long, "a gull"]);
    const r = rig({
      script: (sent) => {
        const input = bodyOf(sent).input as string[];
        if (input.some((t) => t.length > 20)) return failed(400, { error: { message: "This model's maximum context length is 8 tokens, however you requested 24 tokens. Please reduce your input." } });
        return json({ model: "served-embed", data: input.map((t, index) => ({ index, embedding: [t.length, index] })) });
      },
      global: "embedding:\n  connection: Local\n  model: served-embed\n  inputTokens: 5\n",
    });
    await r.layer.api.save(USER, { name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" }, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, texts))).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[6, 0], [16, 1], [6, 2]] });
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([["a quay", long.slice(0, 16), "a gull"]]);
    expect(texts[1]).toBe(long);
    const said = r.logs.filter((line) => line.includes("cut where it is sent"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("text 2 of 3");
    expect(said[0]).toContain(`${long.length} characters`);
    expect(said[0]).toContain("its first 16 characters were embedded");
    expect(said[0]).toContain('The setting "Tokens of one text embedded"');

    r.configs.global = "embedding:\n  connection: Local\n  model: served-embed\n  inputTokens: ~\n";
    const refused = await r.clock.settle(r.layer.api.embed(USER, texts));
    expect(refused.status).toBe("failed");
    expect(refused.status === "failed" && refused.words).toContain('The setting "Tokens of one text embedded" on the Settings page says how many tokens of one text are sent');
    expect(refused.status === "failed" && refused.words).toContain('set it to what the model "served-embed" takes, or lower');
    await r.done();
  });
});
