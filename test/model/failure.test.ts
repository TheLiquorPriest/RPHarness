// What broke a failed call, by what the layer knew of it and else by its words, and the wait before
// each try: grown each time, the provider's asked wait kept to where the settings say, never past the longest.
// A request the provider refused under its own policy, by its stop reason or its words, has a count of its own.
import { describe, expect, test } from "bun:test";
import { refusalCategory } from "../../src/model/call";
import { failureOf, refusedTokens, retried, retriesOf, retryWait, RETRIED_KINDS, type RetryTerms } from "../../src/model/failure";

describe("what broke a call", () => {
  test("by its status, then by its words", () => {
    expect(failureOf("The connection was closed or reset: The socket connection was closed unexpectedly.").kind).toBe("connection");
    expect(failureOf("The stream ended before the answer did.").kind).toBe("connection");
    expect(failureOf("anything", { unreached: true }).kind).toBe("connection");
    expect(failureOf("The model went silent: nothing came.", { silent: true }).kind).toBe("timeout");
    expect(failureOf("504: Gateway Timeout").kind).toBe("timeout");
    expect(failureOf("529: Overloaded (overloaded_error)")).toEqual({ kind: "overloaded", status: 529 });
    expect(failureOf("Rate limit reached for requests. Please try again in 6.5s.")).toEqual({ kind: "overloaded", asked: 6_500 });
    expect(failureOf("500: Internal server error (api_error)").kind).toBe("server");
    expect(failureOf("Something nobody names.").kind).toBe("other");
    // Never made again.
    expect(failureOf("429: You exceeded your current quota, please check your plan and billing details. (insufficient_quota)").kind).toBe("credit");
    expect(failureOf("402: Insufficient Balance").kind).toBe("credit");
    expect(failureOf("401: invalid x-api-key (authentication_error)").kind).toBe("key");
    expect(failureOf("400: tools.0.name: String should match pattern (invalid_request_error)").kind).toBe("invalid");
    expect(failureOf("400: prompt is too long: 210000 tokens > 200000 maximum", { overflow: true }).kind).toBe("too-long");
    expect(failureOf("This call comes to about 900 tokens, more than the 1 a minute it takes, so it was not made.", { unmade: true }).kind).toBe("unmade");
    // A status the server answered before its stream broke is no failure's status.
    expect(failureOf("The connection was closed or reset", { status: 200 })).toEqual({ kind: "connection" });
    expect(failureOf("Overloaded", { status: 529, asked: 20_000 })).toEqual({ kind: "overloaded", status: 529, asked: 20_000 });
  });

  // Invented words in the shape of a provider's.
  const EXPLAINED = "This request was blocked as it seems to violate the provider's Terms of Service restrictions on a fixture's misuse. To learn more, visit https://provider.invalid/terms.";

  test("a refusal under the provider's policy: by its stop reason first, else by its words, never the words of another kind", () => {
    expect(failureOf(EXPLAINED, { stop: "refusal", status: 200, category: "fixture" })).toEqual({ kind: "refused", category: "fixture" });
    expect(failureOf("Any words at all.", { stop: "refusal" }).kind).toBe("refused");
    expect(failureOf("Provider stopped with: sensitive", { stop: "sensitive" }).kind).toBe("refused");
    expect(failureOf("Provider finish_reason: content_filter", { stop: "content_filter" }).kind).toBe("refused");
    expect(failureOf("Provider stopped with: SAFETY", { stop: "SAFETY" }).kind).toBe("refused");
    // No stop reason reached the layer: the words alone.
    expect(failureOf(EXPLAINED)).toEqual({ kind: "refused" });
    expect(failureOf("The model refused to complete the request").kind).toBe("refused");
    expect(failureOf("400: Output blocked by content filtering policy (invalid_request_error)")).toEqual({ kind: "refused", status: 400 });
    expect(failureOf("Fixture provider prompt blocked: SAFETY").kind).toBe("refused");
    // A category is a refusal's alone; words of a refusal behind a status no refusal answers with are that status's.
    expect(failureOf("The stream ended before the answer did.", { stop: "end_turn", category: "fixture" })).toEqual({ kind: "connection" });
    expect(failureOf("403: request was blocked by the gateway").kind).toBe("key");
  });

  test("a refusal's category, read back from the end of an Anthropic stream to its last event, wherever its pieces split", () => {
    const stream = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"fixture"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Fixture thought."}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"refusal","stop_details":{"type":"refusal","category":"fixture","explanation":"Fixture words."}},"usage":{"output_tokens":3}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");
    const bytes = new TextEncoder().encode(stream);
    for (const size of [1, 7, 64, bytes.length]) {
      const pieces: Uint8Array[] = [];
      for (let at = 0; at < bytes.length; at += size) pieces.push(bytes.subarray(at, at + size));
      expect(refusalCategory(pieces)).toBe("fixture");
    }
    const none = new TextEncoder().encode(stream.replace('"category":"fixture",', '"category":null,'));
    expect(refusalCategory([none])).toBeUndefined();
    const ended = new TextEncoder().encode(stream.replace(/,"stop_details":\{[^}]*\}/, ""));
    expect(refusalCategory([ended])).toBeUndefined();
  });
});

describe("the wait before a try", () => {
  const terms: RetryTerms = { retries: 3, wait: 1_000, growth: 2, most: 5_000, asked: true, kinds: RETRIED_KINDS, refusals: 1 };

  test("grows each time and never passes the longest; the provider's asked wait is kept to where the settings say, up to the longest", () => {
    expect([0, 1, 2, 3].map((tried) => retryWait(terms, tried))).toEqual([1_000, 2_000, 4_000, 5_000]);
    expect(retryWait(terms, 0, 3_000)).toBe(3_000);
    expect(retryWait(terms, 0, 60_000)).toBe(5_000);
    expect(retryWait({ ...terms, asked: false }, 0, 3_000)).toBe(1_000);
    expect(retryWait({ ...terms, growth: 1 }, 2)).toBe(1_000);
  });

  test("only a kind a try can help, its switch on, with a try left", () => {
    expect(retried(terms, { kind: "connection" }, 2)).toBe(true);
    expect(retried(terms, { kind: "connection" }, 3)).toBe(false);
    expect(retried(terms, { kind: "connection" }, 0, 0)).toBe(false);
    expect(retried({ ...terms, kinds: ["server"] }, { kind: "connection" }, 0)).toBe(false);
    expect(retried({ ...terms, kinds: ["key", "credit"] }, { kind: "key" }, 0)).toBe(false);
  });

  test("a refusal by its own count, whatever the switches and its connection's count", () => {
    expect(retriesOf(terms, { kind: "refused" }, 5)).toBe(1);
    expect(retriesOf(terms, { kind: "connection" }, 5)).toBe(5);
    expect(retried({ ...terms, kinds: [] }, { kind: "refused" }, 0)).toBe(true);
    expect(retried(terms, { kind: "refused" }, 1)).toBe(false);
    expect(retried({ ...terms, refusals: 0 }, { kind: "refused" }, 0)).toBe(false);
  });
});

describe("a request too long for its model", () => {
  test("is known by Pi's verdict on its answer, whatever its status: a 400, a 429 and a 503 judged an overflow are too long; the same words with no verdict are their status's kind", () => {
    for (const [words, status] of [["400: Please reduce the length of the messages or completion.", 400], ["429: Prompt too long", 429], ["Too many tokens in the queue.", 503]] as const) {
      expect([words, failureOf(words, { status, overflow: true }).kind]).toEqual([words, "too-long"]);
    }
    expect(failureOf("400: Please reduce the length of the messages or completion.").kind).toBe("invalid");
    expect(failureOf("429: Prompt too long").kind).toBe("overloaded");
    expect(failureOf("Too many tokens in the queue.", { status: 503 }).kind).toBe("overloaded");
    // A refusal under the provider's policy is a refusal first.
    expect(failureOf("The request was blocked. Fixture words.", { stop: "refusal", overflow: true }).kind).toBe("refused");
  });

  test("its refusal's count, its model's most and how far past it, from each provider's words as the library gives them", () => {
    const cases: [string, ReturnType<typeof refusedTokens>][] = [
      ["prompt is too long: 213462 tokens > 200000 maximum", { count: 213_462, maximum: 200_000 }],
      ["This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.", { count: 130_000, maximum: 128_000 }],
      ["This model's maximum context length is 128000 tokens. However, you requested 140000 tokens (130000 in the messages, 10000 in the completion).", { count: 130_000, maximum: 128_000 }],
      ["Requested token count exceeds the model's maximum context length of 131072 tokens", { maximum: 131_072 }],
      ["Input length (265330) exceeds model's maximum context length (262144).", { count: 265_330, maximum: 262_144 }],
      ["The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)", { count: 1_196_265, maximum: 1_048_575 }],
      ["This model's maximum prompt length is 131072 but the request contains 537812 tokens", { count: 537_812, maximum: 131_072 }],
      ["This endpoint's maximum context length is 200000 tokens. However, you requested about 230000 tokens", { count: 230_000, maximum: 200_000 }],
      ["Input length 140000 exceeds the maximum allowed input length of 131072 tokens.", { count: 140_000, maximum: 131_072 }],
      ["The input (140000 tokens) is longer than the model's context length (131072 tokens).", { count: 140_000, maximum: 131_072 }],
      ["prompt token count of 140000 exceeds the limit of 128000", { count: 140_000, maximum: 128_000 }],
      ["Your request exceeded model token limit: 262144 (requested: 300000)", { count: 300_000, maximum: 262_144 }],
      ["Prompt has 140000 tokens, but the configured context size is 131072 tokens", { count: 140_000, maximum: 131_072 }],
      ["Prompt contains 140000 tokens and is too large for model with 131072 maximum context length", { count: 140_000, maximum: 131_072 }],
      ["Range of input length should be [1, 129024]", { maximum: 129_024 }],
      ["prompt too long; exceeded max context length by 1200 tokens", { past: 1_200 }],
    ];
    for (const [words, named] of cases) expect([words, refusedTokens(words)]).toEqual([words, named]);
  });

  test("a number written in groups of three is read whole whatever marks its groups; digits that go on after a mark in groups not of three name none", () => {
    for (const mark of [",", ".", " ", "\u00A0", "\u202F", "'", "\u2019", "_"]) {
      const words = `prompt is too long: 213${mark}462 tokens > 200${mark}000 maximum`;
      expect([words, refusedTokens(words)]).toEqual([words, { count: 213_462, maximum: 200_000 }]);
    }
    expect(refusedTokens("This model's maximum prompt length is 131.072 but the request contains 1,196,265 tokens")).toEqual({ count: 1_196_265, maximum: 131_072 });
    expect(refusedTokens("This model's maximum prompt length is 131.07 but the request contains 200 00 tokens")).toEqual({});
    expect(refusedTokens("prompt token count of 1,23 exceeds the limit of 12_8000")).toEqual({});
  });

  test("any white space, alone or in a run, marks groups as the named marks do; groups parted by marks that differ name none, and so does a number that could be a later group of one before it", () => {
    // A thin space, a figure space, an ideographic space, a tab, two spaces, a tab and a space: none of them named in the code.
    for (const mark of ["\u2009", "\u2007", "\u3000", "\t", "  ", "\t "]) {
      const words = `prompt is too long: 213${mark}462 tokens > 200${mark}000 maximum`;
      expect([JSON.stringify(mark), refusedTokens(words)]).toEqual([JSON.stringify(mark), { count: 213_462, maximum: 200_000 }]);
    }
    expect(refusedTokens("This model's maximum prompt length is 1,048.576 but the request contains 1.196,265 tokens")).toEqual({});
    expect(refusedTokens("This model's maximum prompt length is 131\u2009072 but the request contains 537 812\t000 tokens")).toEqual({ count: 537_812_000, maximum: 131_072 });
    // A number that begins with three digits or fewer, with digits before it parted only by marks or white space, could be a later group of a longer one: none.
    expect(refusedTokens("prompt is too long: 131, 462 tokens > 200000 maximum")).toEqual({ maximum: 200_000 });
    expect(refusedTokens("prompt is too long: 1,131 462 tokens > 200000 maximum")).toEqual({ maximum: 200_000 });
    expect(refusedTokens("prompt is too long: 1, 200 tokens > 200000 maximum")).toEqual({ maximum: 200_000 });
    // One that begins with four or more is no group of another: read whatever stands before it.
    expect(refusedTokens("Range of input length should be [1, 129024]")).toEqual({ maximum: 129_024 });
    expect(refusedTokens("prompt is too long: 7, 213462 tokens > 200000 maximum")).toEqual({ count: 213_462, maximum: 200_000 });
  });

  test("where a sentence parts the messages from the answer's room, the count is the messages', in either order; a number that is neither count nor most is not read", () => {
    const completionFirst = "This model's maximum context length is 128000 tokens. However, you requested 140000 tokens (10000 in the completion, 130000 in the messages).";
    expect(refusedTokens(completionFirst)).toEqual({ count: 130_000, maximum: 128_000 });
    const openRouter = "This endpoint's maximum context length is 200000 tokens. However, you requested about 230000 tokens (226000 of text input, 4000 in the output).";
    expect(refusedTokens(openRouter)).toEqual({ count: 226_000, maximum: 200_000 });
    // A request's id and the year it names are neither the request's tokens nor the model's most.
    expect(refusedTokens("Request req_2024 failed in 2025: prompt is too long: 213462 tokens > 200000 maximum")).toEqual({ count: 213_462, maximum: 200_000 });
  });

  test("a refusal that names no number gives none", () => {
    for (const words of [
      "prompt is too long",
      '413 {"error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}',
      "Your input exceeds the context window of this model",
      "litellm.ContextWindowExceededError: litellm.BadRequestError: Context Window exceeded for given call.",
      "Please reduce the length of the messages or completion",
      "the request exceeds the available context size, try increasing it",
      "tokens to keep from the initial prompt is greater than the context length",
      'github-copilot API error (413): {"message":"failed to parse request","code":""}',
      "invalid params, context window exceeds limit",
      "400 status code (no body)",
      '{"code":"1261","message":"Prompt too long"}',
      '{"code":"1261","message":"Prompt exceeds max length"}',
    ])
      expect([words, refusedTokens(words)]).toEqual([words, {}]);
  });
});
