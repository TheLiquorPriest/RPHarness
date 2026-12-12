// What broke a failed call, by what the layer knew of it and else by its words, and the wait before
// each try: grown each time, the provider's asked wait kept to where the settings say, never past the longest.
// A request the provider refused under its own policy, by its stop reason or its words, has a count of its own.
import { describe, expect, test } from "bun:test";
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

  describe("a limit", () => {
    /** The user's terms as shipped: a provider's asked wait kept to, up to a minute. */
    const TERMS: RetryTerms = { retries: 2, wait: 1000, growth: 2, most: 60_000, asked: true, kinds: RETRIED_KINDS, refusals: 1 };
    /** Google's per-minute quota, in its own words. */
    const GOOGLE_MINUTE = "Quota exceeded for quota metric 'Generate Content API requests per minute' and limit 'GenerateContent request limit per minute for a region' of service 'generativelanguage.googleapis.com'";
    /** Google's free tier's quota, which asks its wait. */
    const GOOGLE_FREE = "You exceeded your current quota, please check your plan and billing details. ... Please retry in 23.4s.";
    // Each as the layer hands it on, its status leading its words; the texts of 9a to 9i are invented in the shape of each provider's.
    const CASES: readonly [string, number, string, string, number | undefined][] = [
      ["1 Google per-minute quota", 429, GOOGLE_MINUTE, "overloaded", undefined],
      ["1b the same, as Google's body brings it", 429, JSON.stringify({ error: { code: 429, message: GOOGLE_MINUTE, status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "23s" }] } }), "overloaded", 23_000],
      ["2 Google exhausted", 429, "Resource has been exhausted (e.g. check quota).", "overloaded", undefined],
      ["3 Google free tier, a wait asked", 429, GOOGLE_FREE, "overloaded", 23_400],
      ["4 OpenAI insufficient_quota", 429, "You exceeded your current quota, please check your plan and billing details. (insufficient_quota)", "credit", undefined],
      ["5 OpenAI tokens per minute", 429, "Rate limit reached for gpt-5 in organization org-x on tokens per min (TPM): Limit 30000, Used 29000, Requested 2000. Please try again in 2s.", "overloaded", 2_000],
      ["6 Anthropic per minute", 429, "This request would exceed your organization's rate limit of 400,000 input tokens per minute", "overloaded", undefined],
      ["7 OpenRouter per day", 429, "Rate limit exceeded: free-models-per-day", "overloaded", undefined],
      ["8 OpenRouter credits", 402, "This request requires more credits, or fewer max_tokens.", "credit", undefined],
      ["9a z.ai 1308", 429, '{"error":{"code":"1308","message":"Usage limit reached for 5 hour."}}', "credit", undefined],
      ["9b OpenCode GoUsageLimitError", 429, '{"type":"error","error":{"type":"GoUsageLimitError","message":"Rolling usage limit reached."}}', "credit", undefined],
      ["9c OpenCode FreeUsageLimitError", 429, '{"type":"error","error":{"type":"FreeUsageLimitError","message":"Free usage limit reached."}}', "credit", undefined],
      ["9d a monthly limit", 429, "Monthly usage limit reached. Enable usage of your available balance to continue.", "credit", undefined],
      ["9e the available balance", 403, "Your available balance is too low.", "credit", undefined],
      ["9f out of budget", 429, "The key is out of budget.", "credit", undefined],
      ["9g ChatGPT's shared limit, its reset past the longest wait", 429, '{"error":{"type":"usage_limit_reached","code":"subscription_sharing_usage_limit_exceeded","resets_in_seconds":7200}}', "credit", 7_200_000],
      ["9h ChatGPT Business's limit", 429, '{"error":{"code":"subscription_sharing_workplace_individual_usage_limit_exceeded"}}', "credit", undefined],
      ["9i billing named by a server's fault", 500, "The billing service is unavailable.", "server", undefined],
    ];

    test("is credit only where it names a limit and asks no wait within the longest kept; a quota that ends within a minute is a busy provider", () => {
      for (const [name, status, text, kind, asked] of CASES) {
        const failure = failureOf(`${status}: ${text}`, { status }, TERMS);
        expect([name, failure.kind, failure.asked]).toEqual([name, kind, asked]);
        expect([name, retried(TERMS, failure, 0)]).toEqual([name, kind === "overloaded" || kind === "server"]);
      }
    });

    test("asking a wait longer than the longest kept, or under settings that keep to no asked wait, is credit", () => {
      const named = '429: {"error":{"code":"1308","message":"Usage limit reached. Please retry after 30 seconds."}}';
      expect(failureOf(named, { status: 429 }, TERMS).kind).toBe("overloaded");
      for (const terms of [{ ...TERMS, most: 10_000 }, { ...TERMS, asked: false }, undefined]) {
        expect(failureOf(`429: ${GOOGLE_FREE}`, { status: 429 }, terms).kind).toBe("credit");
        expect(failureOf(named, { status: 429 }, terms).kind).toBe("credit");
      }
      // A provider's own header is a wait asked as its words are.
      expect(failureOf("429: Monthly usage limit reached.", { status: 429, asked: 5_000 }, TERMS).kind).toBe("overloaded");
    });

    test("a named limit asking six minutes in Go's form is a busy provider where waits up to ten minutes are kept to, and credit where only one is", () => {
      const named = '429: {"error":{"code":"1308","message":"Usage limit reached. Please try again in 6m0s."}}';
      expect(failureOf(named, { status: 429 }, { ...TERMS, most: 600_000 })).toMatchObject({ kind: "overloaded", asked: 360_000 });
      expect(failureOf(named, { status: 429 }, { ...TERMS, most: 60_000 })).toMatchObject({ kind: "credit", asked: 360_000 });
    });

    test("a 429 with Retry-After longer than maxRetryWaitSeconds classifies as credit even with generic rate-limit words, while short or un-asked 429 stays overloaded", () => {
      const accountLimit = "429: This request would exceed your account's rate limit. Please try again later. (rate_limit_error)";
      const long429 = failureOf(accountLimit, { status: 429, asked: 2_209_000 }, TERMS);
      expect(long429).toEqual({ kind: "credit", status: 429, asked: 2_209_000 });
      expect(retried(TERMS, long429, 0)).toBe(false);
      // Short Retry-After within terms.most stays overloaded and retried.
      const short429 = failureOf(accountLimit, { status: 429, asked: 15_000 }, TERMS);
      expect(short429).toEqual({ kind: "overloaded", status: 429, asked: 15_000 });
      expect(retried(TERMS, short429, 0)).toBe(true);
      // Un-asked 429 stays overloaded and retried.
      const unasked429 = failureOf(accountLimit, { status: 429 }, TERMS);
      expect(unasked429).toEqual({ kind: "overloaded", status: 429 });
      expect(retried(TERMS, unasked429, 0)).toBe(true);
      // Cooldown short-circuit (unmade: true with status 429) stays credit even once remaining asked <= terms.most.
      const cooled = failureOf(accountLimit, { status: 429, asked: 10_000, unmade: true }, TERMS);
      expect(cooled).toEqual({ kind: "credit", status: 429, asked: 10_000 });
      expect(retried(TERMS, cooled, 0)).toBe(false);
    });
  });

  test("a wait asked in a sentence: one number and unit, a run of them in Go's form or in words, summed; one not read for certain is none", () => {
    const asked = (wait: string): number | undefined => failureOf(`429: Rate limit reached. Please try again in ${wait}.`).asked;
    for (const [wait, ms] of [
      ["6.124s", 6_124],
      ["436ms", 436],
      ["20 seconds", 20_000],
      ["6m0s", 360_000],
      ["1m26.4s", 86_400],
      ["7h12m0s", 25_920_000],
      ["1h0m0.5s", 3_600_500],
      ["2m30s500ms", 150_500],
      ["1 minute 30 seconds", 90_000],
      ["1 minute and 30 seconds", 90_000],
      ["2 hours", 7_200_000],
      ["1 hour, 5 minutes", 3_900_000],
    ] as const) expect([wait, asked(wait)]).toEqual([wait, ms]);
    for (const wait of ["30s 1m", "1m1m", "5 months", "a moment"]) expect([wait, asked(wait)]).toEqual([wait, undefined]);
    expect(failureOf("429: Slow down. Retry after 1m26.4s").asked).toBe(86_400);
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
