import type { Harness, Tx } from "@earendil-works/pi-durable";

/** Pin the first placed submission, generation task, failed attempt and original delay with the command's revision. */
export type RetryDelay = Parameters<Harness["interruptGenerationRetry"]>[1];

/**
 * Called inside the admitted control writer before other table writes. Recheck the exact live owner,
 * claim, attempt, holds and cancellation synchronously after Pi has read its records. An unavailable
 * delay grants no permission to start a request or restart a stretch.
 */
export async function retryNow(tx: Tx, harness: Harness, delay: RetryDelay,
  check: (expected: RetryDelay) => "owned" | "held" | "unknown"): Promise<"now" | null> {
  const expected = Object.freeze({ ...delay });
  return await harness.interruptGenerationRetry(tx, expected, () => check(expected) === "owned") ? "now" : null;
}
