// What broke a failed call, by what the layer knew of it and else by its words, and the wait before
// each try: grown each time, the provider's asked wait kept to where the settings say, never past the longest.
// A request the provider refused under its own policy, by its stop reason or its words, has a count of its own.
import { describe, expect, test } from "bun:test";
import { refusalCategory } from "../../src/model/call";
import { failureOf, retried, retriesOf, retryWait, RETRIED_KINDS, type RetryTerms } from "../../src/model/failure";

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
    expect(failureOf("400: prompt is too long: 210000 tokens > 200000 maximum").kind).toBe("too-long");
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
