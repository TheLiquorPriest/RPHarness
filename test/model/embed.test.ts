import { describe, expect, test } from "bun:test";
import { type Sent, USER, bodyOf, failed, json, rig } from "./support";

const KEY = "sk-harbour-embed-0123456789";

// Invented: 76 characters.
const LONG = "The harbor master's ledger lists every boat that came in on the spring tide.";
const LOCAL = { name: "Local", provider: "openai-compatible", auth: "key", baseUrl: "http://127.0.0.1:8080/v1", model: "served-model" } as const;
const SPLIT = "A batch of texts was split in two for the embedding model, which refused it for its length.";
const CUT = "A text was cut to half for the embedding model, which refused it for its length.";

/** The settings that make embeddings on `Local`, one text of `inputTokens` tokens at most (none: each text whole). */
const GLOBAL = (inputTokens: number | undefined): string => `embedding:\n  connection: Local\n  model: served-embed\n  inputTokens: ${inputTokens ?? "~"}\n`;

/** What OpenAI's embeddings answer with to a text over the model's limit. */
const tooLong = (): Response => failed(400, { error: { message: "This model's maximum context length is 8 tokens, however you requested 24 tokens. Please reduce your input." } });

/** A scripted server that takes no text of more than `most` characters, and answers a request that holds one with `refuse`. */
function server(most: number, refuse: () => Response = tooLong): (sent: Sent) => Response {
  return (sent) => {
    const input = bodyOf(sent).input as string[];
    if (input.some((t) => t.length > most)) return refuse();
    return json({ model: "served-embed", data: input.map((t, index) => ({ index, embedding: [t.length, index] })) });
  };
}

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

  test("a text longer than one text may be is embedded from its start, with the others of its batch, and said in the log once; the text given stays whole; a text of exactly the most goes as it is", async () => {
    // Invented: one text far longer than the 16 characters (5 tokens at 3.2 characters each) the setting lets one text be.
    const texts = Object.freeze(["a quay", LONG, "sixteen chars!!!"]);
    const r = rig({ script: server(20), global: GLOBAL(5) });
    await r.layer.api.save(USER, LOCAL, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, texts))).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[6, 0], [16, 1], [16, 2]] });
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([["a quay", LONG.slice(0, 16), "sixteen chars!!!"]]);
    expect(texts[1]).toBe(LONG);
    const said = r.logs.filter((line) => line.includes("cut where it is sent"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("text 2 of 3");
    expect(said[0]).toContain(`${LONG.length} characters`);
    expect(said[0]).toContain("its first 16 characters were embedded");
    expect(said[0]).toContain('The setting "Tokens of one text embedded"');
    await r.done();
  });

  test("short texts go as they did: one request a batch, the texts whole, nothing said in the log", async () => {
    const r = rig({ script: server(20), global: `${GLOBAL(5)}  batch: 2\n` });
    await r.layer.api.save(USER, LOCAL, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, ["a quay", "a gull", "sixteen chars!!!"]))).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[6, 0], [6, 1], [16, 0]] });
    expect(r.sent.map((s) => bodyOf(s))).toEqual([{ model: "served-embed", input: ["a quay", "a gull"] }, { model: "served-embed", input: ["sixteen chars!!!"] }]);
    expect(r.logs).toEqual([]);
    await r.done();
  });

  test("a batch the model refuses for its length is split in two, each half sent in turn, and a text refused alone is cut to half until it is taken; the vectors come in order, the texts given stay whole, and the log says each step by place and size, a cut also by the opening of its text, a split by no text", async () => {
    const texts = Object.freeze(["a quay", LONG, "a gull", "a tide"]);
    const r = rig({ script: server(20), global: GLOBAL(undefined) });
    await r.layer.api.save(USER, LOCAL, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, texts))).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[6, 0], [19, 0], [6, 0], [6, 1]] });
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([["a quay", LONG, "a gull", "a tide"], ["a quay", LONG], ["a quay"], [LONG], [LONG.slice(0, 38)], [LONG.slice(0, 19)], ["a gull", "a tide"]]);
    expect(texts[1]).toBe(LONG);
    expect(r.logs).toEqual([SPLIT, SPLIT, CUT, CUT]);
    const place = { connection: "Local", model: "served-embed" };
    expect(r.logFields).toEqual([
      { ...place, from: 1, to: 4, of: 4, before: { texts: 4, characters: 18 + LONG.length }, after: [{ texts: 2, characters: 6 + LONG.length }, { texts: 2, characters: 12 }] },
      { ...place, from: 1, to: 2, of: 4, before: { texts: 2, characters: 6 + LONG.length }, after: [{ texts: 1, characters: 6 }, { texts: 1, characters: LONG.length }] },
      { ...place, place: 2, of: 4, beginning: LONG.slice(0, 60).trim(), before: { characters: LONG.length }, after: { characters: 38 } },
      { ...place, place: 2, of: 4, beginning: LONG.slice(0, 38).trim(), before: { characters: 38 }, after: { characters: 19 } },
    ]);
    // A cut says the opening of its text, as the carried line does, and no more; a split and every line's words say no text.
    expect(JSON.stringify([r.logs, r.logFields.slice(0, 2)])).not.toContain("harbor");
    await r.done();
  });

  test("a 400 or 422 whose words say the text is too long or too large, a 500 whose words speak of tokens, context or input length, and a 413 whatever it says are refusals for length", async () => {
    const refusals: [number, () => Response][] = [
      [400, tooLong],
      [400, () => failed(400, { error: { message: "request body too large" } })],
      [422, () => failed(422, { detail: "Input validation error: `inputs` must have less than 8 tokens" })],
      [413, () => new Response("", { status: 413 })],
      [500, () => failed(500, { error: "the input length exceeds the context length" })],
      [500, () => failed(500, { error: "This model's maximum context length is 8 tokens." })],
      [500, () => failed(500, { error: "input is too long for this model" })],
    ];
    for (const [status, refusal] of refusals) {
      const r = rig({ script: server(20, refusal), global: GLOBAL(undefined) });
      await r.layer.api.save(USER, LOCAL, KEY);
      expect(await r.clock.settle(r.layer.api.embed(USER, [LONG])), `status ${status}`).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[19, 0]] });
      expect(r.sent.map((s) => bodyOf(s).input)).toEqual([[LONG], [LONG.slice(0, 38)], [LONG.slice(0, 19)]]);
      await r.done();
    }
  });

  test("a 504 that took too long, a 500 that says only too long or too large, and a 502 or 503 that speak of tokens are no refusal for length: made again as a failed call is, and nothing is cut", async () => {
    const answers: [number, string][] = [
      [504, "The gateway took too long to answer."],
      [500, "The request took too long."],
      [500, "The input was too large."],
      [502, "This model's maximum context length is 8 tokens."],
      [503, "Too many tokens in the queue."],
    ];
    for (const [status, words] of answers) {
      const r = rig({ script: server(20, () => new Response(words, { status })), global: `calls:\n  retryWaitSeconds: 0\n${GLOBAL(undefined)}` });
      await r.layer.api.save(USER, LOCAL, KEY);
      const refused = await r.clock.settle(r.layer.api.embed(USER, [LONG]));
      expect(refused.status, `${status}: ${words}`).toBe("failed");
      expect(refused.status === "failed" && refused.words, `${status}: ${words}`).toContain(`made no embeddings: ${status}`);
      expect(r.sent.length, `${status}: ${words}`).toBeGreaterThan(1);
      expect(r.sent.map((s) => bodyOf(s).input)).toEqual(r.sent.map(() => [LONG]));
      expect(r.logs).toEqual([]);
      await r.done();
    }
    // A 504 that is answered the next time: the same text again, whole.
    let late = true;
    const r = rig({
      script: (sent) => {
        if (!late) return server(100)(sent);
        late = false;
        return new Response("The gateway took too long to answer.", { status: 504 });
      },
      global: `calls:\n  retryWaitSeconds: 0\n${GLOBAL(undefined)}`,
    });
    await r.layer.api.save(USER, LOCAL, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, [LONG]))).toMatchObject({ status: "embedded", vectors: [[LONG.length, 0]] });
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([[LONG], [LONG]]);
    expect(r.logs).toEqual([]);
    await r.done();
  });

  test("a refusal that is not for length fails as it did, at once and in the provider's words; a 429 that says tokens is a rate and is made again as it is", async () => {
    for (const refusal of [() => failed(401, { error: { message: "Incorrect API key provided." } }), () => failed(400, { error: { message: "The model `served-embed` does not exist." } })]) {
      const r = rig({ script: server(20, refusal), global: GLOBAL(undefined) });
      await r.layer.api.save(USER, LOCAL, KEY);
      const refused = await r.clock.settle(r.layer.api.embed(USER, [LONG]));
      expect(refused.status).toBe("failed");
      expect(refused.status === "failed" && refused.words).toContain('The connection "Local" made no embeddings:');
      expect(r.sent).toHaveLength(1);
      expect(r.logs).toEqual([]);
      await r.done();
    }
    let busy = true;
    const r = rig({
      script: (sent) => {
        if (!busy) return server(20)(sent);
        busy = false;
        return failed(429, { error: { message: "Too many tokens per minute." } });
      },
      global: `calls:\n  retryWaitSeconds: 0\n${GLOBAL(undefined)}`,
    });
    await r.layer.api.save(USER, LOCAL, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, ["a quay"]))).toEqual({ status: "embedded", connection: "Local", model: "served-embed", vectors: [[6, 0]] });
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([["a quay"], ["a quay"]]);
    expect(r.logs).toEqual([]);
    await r.done();
  });

  test("a text cut down to a single character and refused still fails in the provider's words; the cuts before it are said", async () => {
    const r = rig({ script: server(0), global: GLOBAL(undefined) });
    await r.layer.api.save(USER, LOCAL, KEY);
    const refused = await r.clock.settle(r.layer.api.embed(USER, ["abcdefgh"]));
    expect(refused.status).toBe("failed");
    expect(refused.status === "failed" && refused.words).toContain('The connection "Local" made no embeddings: 400');
    expect(refused.status === "failed" && refused.words).toContain("maximum context length");
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([["abcdefgh"], ["abcd"], ["ab"], ["a"]]);
    expect(r.logs).toEqual([CUT, CUT, CUT]);
    await r.done();
  });

  test("a text is cut where a character ends: never between the two halves of one that takes two", async () => {
    // "ab" and eight such characters are 18 units; half of them, 9, would end in the middle of the fourth.
    const text = `ab${"\u{1F600}".repeat(8)}`;
    const r = rig({ script: server(9), global: GLOBAL(undefined) });
    await r.layer.api.save(USER, LOCAL, KEY);
    expect(await r.clock.settle(r.layer.api.embed(USER, [text]))).toMatchObject({ status: "embedded", vectors: [[8, 0]] });
    expect(r.sent.map((s) => bodyOf(s).input)).toEqual([[text], [text.slice(0, 8)]]);
    expect(text.slice(0, 8).isWellFormed()).toBe(true);
    await r.done();
  });

  test("a request made again waits as the settings say on the layer's clock, a provider's asked wait kept to; a kind switched off is not made again; a connection's own count stands over calls.retries", async () => {
    /** A script that answers every request with `status`, keeping the time of each on the rig's clock (read once the rig is made). */
    const busy = (made: () => { clock: { now(): number } }, at: number[], status: number, headers: Record<string, string> = {}) => (): Response => {
      at.push(made().clock.now());
      return new Response(JSON.stringify({ error: { message: "The server is busy." } }), { status, headers: { "content-type": "application/json", ...headers } });
    };
    const grown: number[] = [];
    const one = rig({ script: busy(() => one, grown, 503), global: `calls:\n  retryWaitSeconds: 2\n  retryWaitGrowth: 3\n${GLOBAL(undefined)}` });
    await one.layer.api.save(USER, LOCAL, KEY);
    expect((await one.clock.settle(one.layer.api.embed(USER, ["a quay"]))).status).toBe("failed");
    expect(grown.map((t) => t - grown[0]!)).toEqual([0, 2_000, 8_000]);
    await one.done();

    const asked: number[] = [];
    const kept = rig({ script: busy(() => kept, asked, 429, { "retry-after": "7" }), global: `calls:\n  retryWaitSeconds: 1\n  retries: 1\n${GLOBAL(undefined)}` });
    await kept.layer.api.save(USER, LOCAL, KEY);
    await kept.clock.settle(kept.layer.api.embed(USER, ["a quay"]));
    expect(asked.map((t) => t - asked[0]!)).toEqual([0, 7_000]);
    await kept.done();

    const off: number[] = [];
    const switched = rig({ script: busy(() => switched, off, 503), global: `calls:\n  retryOn:\n    overloaded: false\n${GLOBAL(undefined)}` });
    await switched.layer.api.save(USER, LOCAL, KEY);
    expect((await switched.clock.settle(switched.layer.api.embed(USER, ["a quay"]))).status).toBe("failed");
    expect(off).toHaveLength(1);
    await switched.done();

    const own: number[] = [];
    const counted = rig({ script: busy(() => counted, own, 503), global: `calls:\n  retryWaitSeconds: 0\n  retries: 4\n${GLOBAL(undefined)}` });
    await counted.layer.api.save(USER, { ...LOCAL, retries: 1 }, KEY);
    expect((await counted.clock.settle(counted.layer.api.embed(USER, ["a quay"]))).status).toBe("failed");
    expect(own).toHaveLength(2);
    await counted.done();
  });
});
