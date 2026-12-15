// What this repository's patch gives pi-ai 1.10.0 (`patches/@earendil-works%2Fpi-ai@1.10.0.patch`): a caller's own
// decision and sleep on both of pi-ai's engines of retries (`retryAssistantCall`, for an answer of any kind that says
// why it stopped, and `retryProviderRequest`), and its list of usage limits no retry helps, exported alone
// (`isProviderLimitError`). Tested as pi-ai tests them, so that a move of the pin that loses a hunk fails here.
// Every text is invented.
import { describe, expect, test } from "bun:test";
import { type AssistantMessage, fauxAssistantMessage, isProviderLimitError, isRetryableAssistantError, type ProviderRequestFailure, retryAssistantCall } from "@earendil-works/pi-ai";
import { retryProviderRequest } from "@earendil-works/pi-ai/utils/provider-retry";

const INVALID = fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request" });
const OVERLOADED = fauxAssistantMessage([], { stopReason: "error", errorMessage: "529 Overloaded" });
const POLICY = { enabled: true, maxRetries: 3, baseDelayMs: 1 };

/** A `produce` that answers each scripted message in turn, counting its calls. */
function scripted(messages: readonly AssistantMessage[]) {
  const state = { calls: 0 };
  const produce = async (): Promise<AssistantMessage> => messages[state.calls++] ?? fauxAssistantMessage("past the script");
  return { state, produce };
}

/** A sleep that waits for nothing and keeps each wait it was asked for. */
function kept() {
  const waits: number[] = [];
  const sleep = async (ms: number, signal: AbortSignal | undefined): Promise<void> => {
    waits.push(ms);
    signal?.throwIfAborted();
  };
  return { waits, sleep };
}

describe("retryAssistantCall", () => {
  test("retries what the caller decides, after its delays, on its sleep, numbering each retry from 1", async () => {
    const { state, produce } = scripted([INVALID, INVALID, fauxAssistantMessage("done")]);
    const { waits, sleep } = kept();
    const asked: number[] = [];
    const scheduled: number[] = [];
    const result = await retryAssistantCall(produce, POLICY, undefined, {
      decide: (_response, attempt) => {
        asked.push(attempt);
        return attempt * 1000;
      },
      sleep,
      onRetryScheduled: (_attempt, _max, delayMs) => {
        scheduled.push(delayMs);
      },
    });
    expect(result.stopReason).toBe("stop");
    expect(state.calls).toBe(3);
    expect(asked).toEqual([1, 2]);
    expect(waits).toEqual([1000, 2000]);
    expect(scheduled).toEqual([1000, 2000]);
  });

  test("returns the failure at once where the caller decides none, though pi-ai's test would retry it", async () => {
    const { state, produce } = scripted([OVERLOADED, fauxAssistantMessage("never")]);
    const result = await retryAssistantCall(produce, POLICY, undefined, { decide: () => undefined });
    expect(result.errorMessage).toBe("529 Overloaded");
    expect(state.calls).toBe(1);
  });

  test("is still bounded by maxRetries, and asks nothing past it", async () => {
    const { state, produce } = scripted([INVALID, INVALID, INVALID]);
    const asked: number[] = [];
    await retryAssistantCall(produce, { ...POLICY, maxRetries: 1 }, undefined, { decide: (_r, attempt) => (asked.push(attempt), 0), sleep: kept().sleep });
    expect(state.calls).toBe(2);
    expect(asked).toEqual([1]);
  });

  test("ends aborted where the caller's sleep rejects on the signal", async () => {
    const controller = new AbortController();
    const { produce } = scripted([INVALID, fauxAssistantMessage("never")]);
    const result = await retryAssistantCall(produce, POLICY, controller.signal, {
      decide: () => 0,
      sleep: async (_ms, signal) => {
        controller.abort();
        signal?.throwIfAborted();
      },
    });
    expect(result.stopReason).toBe("aborted");
  });

  test("keeps pi-ai's own test and backoff where the caller decides nothing", async () => {
    const { state, produce } = scripted([INVALID, fauxAssistantMessage("never")]);
    expect((await retryAssistantCall(produce, POLICY, undefined)).errorMessage).toBe("Invalid request");
    expect(state.calls).toBe(1);
  });
});

describe("isProviderLimitError", () => {
  test("says a usage, quota or plan limit was reached, which isRetryableAssistantError never retries", () => {
    for (const words of ["429 insufficient_quota: You exceeded your current quota", "Monthly usage limit reached", "Monthly Google AI Ultra allowance reached", "fixture is not available on the Google AI Ultra plan", '{"error":{"code":"1308","message":"limit"}}']) {
      expect(isProviderLimitError(words)).toBe(true);
      expect(isRetryableAssistantError(fauxAssistantMessage([], { stopReason: "error", errorMessage: words }))).toBe(false);
    }
    expect(isProviderLimitError("529 Overloaded")).toBe(false);
  });
});

/** An error as the SDKs throw a non-2xx response: its status and its headers. */
function statusError(status: number, headers: Record<string, string> = {}): Error {
  return Object.assign(new Error(`${status} status code`), { status, headers: new Headers(headers) });
}

describe("retryProviderRequest", () => {
  test("asks the caller about every failed attempt, with its status and headers, and sleeps its delay", async () => {
    const failures: ProviderRequestFailure[] = [];
    const { waits, sleep } = kept();
    const thrown = [statusError(503, { "retry-after": "120" }), new TypeError("fetch failed")];
    let calls = 0;
    const result = await retryProviderRequest(
      async () => {
        const error = thrown[calls++];
        if (error !== undefined) throw error;
        return "answered";
      },
      { maxRetries: 2, decide: (failure, index) => (failures.push(failure), 10 + index), sleep },
    );
    expect(result).toBe("answered");
    expect(failures.map((failure) => [failure.status, failure.headers["retry-after"]])).toEqual([
      [503, "120"],
      [undefined, undefined],
    ]);
    expect(waits).toEqual([10, 11]);
  });

  test("fails with the attempt's own error where the caller decides none, and never with pi-ai's words on a long asked wait", async () => {
    const error = statusError(429, { "retry-after": "600" });
    await expect(retryProviderRequest(async () => Promise.reject(error), { maxRetries: 3, decide: () => undefined })).rejects.toBe(error);
    const { waits, sleep } = kept();
    let calls = 0;
    await retryProviderRequest(
      async () => {
        if (calls++ === 0) throw error;
        return "answered";
      },
      { maxRetries: 1, maxRetryDelayMs: 60_000, decide: () => 600_000, sleep },
    );
    expect(waits).toEqual([600_000]);
  });
});
